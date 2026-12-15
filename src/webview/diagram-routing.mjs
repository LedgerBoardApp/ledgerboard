import { limits, requireDiagram } from './diagram-document.mjs';

const routingNamespace = 'app.ledgerboard.routing';
const clearance = 8;
const searchMargin = 160;
const gridObstacleLimit = 20;
const checkLimit = 300_000;
const bucketSize = 256;
const bucketLimit = 64;

export function routesAroundObstacles(object) {
  return object.extensions?.[routingNamespace] === true;
}

export function withConnectorRoute(object, avoid, bends) {
  requireDiagram(bends.length <= limits.chunk && bends.every(point => point.length === 2
    && point.every(value => Number.isFinite(value) && Math.abs(value) <= limits.coordinate
      && Number(value.toFixed(2)) === value)),
  `Waypoints must be x, y pairs within +/-${limits.coordinate}, with at most two decimal places (${limits.chunk} pairs maximum)`);
  if (avoid === routesAroundObstacles(object) && JSON.stringify(bends) === JSON.stringify(object.bends ?? [])) return object;
  const next = { ...object };
  if (bends.length) next.bends = bends;
  else delete next.bends;
  const extensions = { ...object.extensions };
  if (avoid) extensions[routingNamespace] = true;
  else delete extensions[routingNamespace];
  if (Object.keys(extensions).length) next.extensions = extensions;
  else delete next.extensions;
  return next;
}

function bounded(value) {
  return Math.min(limits.coordinate, Math.max(-limits.coordinate, Math.round(value * 100) / 100));
}

function lead(point, end, toward, box) {
  if (!box) return point;
  let port = end[1];
  if (port === 'center') {
    const dx = toward[0] - point[0];
    const dy = toward[1] - point[1];
    port = Math.abs(dx) >= Math.abs(dy) ? (dx >= 0 ? 'east' : 'west') : (dy >= 0 ? 'south' : 'north');
  }
  const [left, top, right, bottom] = box;
  if (port === 'north') return [point[0], top];
  if (port === 'south') return [point[0], bottom];
  if (port === 'east') return [right, point[1]];
  return [left, point[1]];
}

function samePoint(a, b) {
  return a[0] === b[0] && a[1] === b[1];
}

function compact(points) {
  const result = [];
  for (const point of points) {
    const last = result.at(-1);
    if (last && samePoint(point, last)) continue;
    const before = result.at(-2);
    if (before && [0, 1].some(axis => before[axis] === last[axis] && last[axis] === point[axis])) result.pop();
    result.push(point);
  }
  return result;
}

function intersects(a, b, [left, top, right, bottom]) {
  if (a[0] === b[0]) {
    return a[0] > left && a[0] < right && Math.max(a[1], b[1]) > top && Math.min(a[1], b[1]) < bottom;
  }
  return a[1] > top && a[1] < bottom && Math.max(a[0], b[0]) > left && Math.min(a[0], b[0]) < right;
}

function gridPath(a, b, boxes, clear) {
  const sorted = values => [...new Set(values)].sort((x, y) => x - y);
  // Keep the search inside the area used to pick obstacles; outside it, obstacles may be absent.
  const inside = (value, axis) => value >= Math.min(a[axis], b[axis]) - searchMargin
    && value <= Math.max(a[axis], b[axis]) + searchMargin;
  const xs = sorted([a[0], b[0], ...boxes.flatMap(([l, , r]) => [l, r]).filter(value => inside(value, 0))]);
  const ys = sorted([a[1], b[1], ...boxes.flatMap(([, t, , bottom]) => [t, bottom]).filter(value => inside(value, 1))]);
  const width = xs.length;
  const index = ([x, y]) => ys.indexOf(y) * width + xs.indexOf(x);
  const point = cell => [xs[cell % width], ys[Math.floor(cell / width)]];
  const start = index(a);
  const target = index(b);
  const previous = new Int32Array(width * ys.length).fill(-1);
  previous[start] = start;
  const queue = [start];
  for (let cursor = 0; cursor < queue.length; cursor++) {
    const cell = queue[cursor];
    if (cell === target) {
      const path = [b];
      for (let step = target; step !== start;) {
        step = previous[step];
        path.push(point(step));
      }
      return compact(path.reverse());
    }
    const x = cell % width;
    const y = Math.floor(cell / width);
    const origin = point(cell);
    const neighbors = [
      x > 0 ? cell - 1 : -1, x < width - 1 ? cell + 1 : -1,
      y > 0 ? cell - width : -1, y < ys.length - 1 ? cell + width : -1,
    ];
    for (const next of neighbors) {
      if (next >= 0 && previous[next] === -1 && clear(origin, point(next), boxes)) {
        previous[next] = cell;
        queue.push(next);
      }
    }
  }
  return null;
}

function bucketArea(left, top, right, bottom) {
  const [x0, y0, x1, y1] = [left, top, right, bottom].map(value => Math.floor(value / bucketSize));
  if ((x1 - x0 + 1) * (y1 - y0 + 1) > bucketLimit) return null;
  const keys = [];
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) keys.push(`${x}:${y}`);
  }
  return keys;
}

/** Render-only routing, with a work budget shared by the opted-in connectors on a page. */
export function createObstacleRouter(page) {
  const entries = Object.entries(page.objects).filter(([, object]) => object.box)
    .map(([id, { box: [x, y, w, h] }]) => [id, [x - clearance, y - clearance, x + w + clearance, y + h + clearance].map(bounded)]);
  const obstacles = new Map(entries);
  const buckets = new Map();
  const wide = [];
  for (const entry of entries) {
    const keys = bucketArea(...entry[1]);
    if (!keys) {
      wide.push(entry);
      continue;
    }
    for (const key of keys) {
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push(entry);
    }
  }
  let remaining = checkLimit;
  function clear(a, b, boxes) {
    for (const box of boxes) {
      if (--remaining < 0 || intersects(a, b, box)) return false;
    }
    return true;
  }
  function nearby(a, b, omit) {
    const left = Math.min(a[0], b[0]) - searchMargin;
    const top = Math.min(a[1], b[1]) - searchMargin;
    const right = Math.max(a[0], b[0]) + searchMargin;
    const bottom = Math.max(a[1], b[1]) + searchMargin;
    const keys = bucketArea(left, top, right, bottom);
    const lists = keys ? [wide, ...keys.map(key => buckets.get(key)).filter(Boolean)] : [entries];
    const boxes = new Set();
    for (const list of lists) {
      for (const [id, box] of list) {
        if (--remaining < 0) return null;
        if (id !== omit && box[0] <= right && box[1] <= bottom && box[2] >= left && box[3] >= top) boxes.add(box);
      }
    }
    return [...boxes];
  }
  function stubClear(a, b, own) {
    if (samePoint(a, b)) return true;
    const boxes = nearby(a, b, own);
    return boxes && clear(a, b, boxes);
  }
  function leg(a, b) {
    const boxes = nearby(a, b);
    if (!boxes) return null;
    if ((a[0] === b[0] || a[1] === b[1]) && clear(a, b, boxes)) return [a, b];
    if (samePoint(a, b)) return null;
    for (const elbow of [[b[0], a[1]], [a[0], b[1]]]) {
      if (clear(a, elbow, boxes) && clear(elbow, b, boxes)) return compact([a, elbow, b]);
    }
    return remaining > 0 && boxes.length <= gridObstacleLimit ? gridPath(a, b, boxes, clear) : null;
  }
  return (object, points) => {
    if (remaining <= 0) return null;
    const first = points[0];
    const last = points.at(-1);
    const from = lead(first, object.from, points[1], obstacles.get(object.from[0]));
    const to = lead(last, object.to, points.at(-2), obstacles.get(object.to[0]));
    if (!stubClear(first, from, object.from[0]) || !stubClear(to, last, object.to[0])) return null;
    const anchors = [from, ...points.slice(1, -1), to];
    const result = samePoint(first, from) ? [first] : [first, from];
    for (let index = 1; index < anchors.length; index++) {
      const path = leg(anchors[index - 1], anchors[index]);
      if (!path) return null;
      result.push(...path.slice(1));
    }
    if (!samePoint(result.at(-1), last) || result.length < 2) result.push(last);
    return result;
  };
}
