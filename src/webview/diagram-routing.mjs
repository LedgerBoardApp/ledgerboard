import { has, limits, requireDiagram } from './diagram-document.mjs';
import { lockedObject, parentGroups, visibleDiagramPage } from './diagram-layers.mjs';
import { packRegistryVersion, resolveShape, shapeRef } from './diagram-packs.mjs';
import { boundsBox, boxCenter, containsBounds, defaultNodeSize, distanceToPolyline, facingSide, hitNode, isConnector, isNode, kindName, localToWorld, nodeBounds, nodeEndpoint, nodeOutline, normalizeBox, objectLabel, objectRotation, pointsBounds, polygonIntersectsBounds, polylineIntersectsBounds, readingOrder, rotatePoint, roundUnits, snapBounds, snapResizeBox, unionBounds, worldToLocal } from './diagram-geometry.mjs';
import { containerFrame, containerName, containerOf, containerPaintOrder, hitsContainerFrame, preferContainerFrame, selectionRoot } from './diagram-containers.mjs';

// Connector routing and page-level geometry queries: connector paths, bounds, hit testing, rectangle
// selection and snapping against the other objects of a page. Results are cached per page object, so
// callers get fresh values after every committed edit (transactions always produce new page objects).

const routingNamespace = 'app.ledgerboard.routing';
const clearance = 8;
const routingClearances = [clearance, 4, 1];
const searchMargin = 160;
const gridObstacleLimit = 20;
const checkLimit = 300_000;
const bucketSize = 256;
const bucketLimit = 64;
const curveSteps = 16;
const fallbackStub = 20;
const roundedStub = 24;
const defaultFontSize = 14;
const epsilon = 1e-9;
// A self-loop reaches out half the node's smaller side, within these bounds.
const loopReach = Object.freeze({ min: 12, max: 48 });
// Connectors that would draw over each other are spread `bundleSpacing` apart. When one is labelled the
// spread widens to the tallest label plus `labelGap` (the renderer's halo padding and clearance on both
// labels), so labels at their middles clear each other, as far as the bound ends can stay within the
// middle `bundleShare` of the sides they slide along, and never beyond `maxBundleSpacing`.
export const connectorLaneSpacing = 12;
const bundleSpacing = connectorLaneSpacing;
const maxBundleSpacing = 120;
const nearBundleTolerance = 20;
const labelGap = 14;
const bundleShare = 0.8;
// The renderer's connector label metrics: line height and wrap width, and an average glyph advance, in
// ems, for estimating them without a text measurer.
const labelLineHeight = 1.2;
const labelWrap = 240;
const labelAdvance = 0.6;
const labelPadding = 4;
const sideVectors = Object.freeze({ north: [0, -1], east: [1, 0], south: [0, 1], west: [-1, 0] });
const sideCycle = Object.freeze(['north', 'east', 'south', 'west']);
const routings = new Set(['straight', 'elbow', 'curve']);

export function routesAroundObstacles(object) {
  return object.extensions?.[routingNamespace] === true;
}

/** `straight`, `elbow` or `curve`: the style's routing, else `elbow` for legacy obstacle-routed connectors. */
export function connectorRouting(object) {
  const routing = object.style?.routing;
  if (routings.has(routing)) return routing;
  return routesAroundObstacles(object) ? 'elbow' : 'straight';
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

function lead(point, end, toward, box, side, distance) {
  if (!box) return point;
  let port = side ?? end[1];
  if (port === 'center') {
    const dx = toward[0] - point[0];
    const dy = toward[1] - point[1];
    port = Math.abs(dx) >= Math.abs(dy) ? (dx >= 0 ? 'east' : 'west') : (dy >= 0 ? 'south' : 'north');
  }
  const [left, top, right, bottom] = box;
  if (distance !== undefined && sideVectors[port]) {
    const [dx, dy] = sideVectors[port];
    const edge = port === 'north' ? top : port === 'south' ? bottom : port === 'east' ? right : left;
    const length = Math.max(distance, Math.abs(edge - point[dx ? 0 : 1]));
    return [bounded(point[0] + dx * length), bounded(point[1] + dy * length)];
  }
  if (port === 'north') return [point[0], top];
  if (port === 'south') return [point[0], bottom];
  if (port === 'east') return [right, point[1]];
  return [left, point[1]];
}

function roundedDistances(points, sides, maximum = roundedStub) {
  const from = sideVectors[sides[0]];
  const to = sideVectors[sides[1]];
  let distance = maximum;
  if (from && to && (from[0] === -to[0] && from[1] === -to[1])) {
    const axis = from[0] ? 0 : 1;
    const gap = (points.at(-1)[axis] - points[0][axis]) * from[axis];
    if (gap > 0) distance = Math.min(distance, gap / 2);
  }
  return [distance, distance];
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

/**
 * Orthogonal routing around the page's nodes, with a work budget shared by every connector routed
 * through one router. The returned function takes a connector, its pinned points (ends and bends)
 * and optionally the sides `[from, to]` its ends leave from; it returns the path or null.
 */
export function createObstacleRouter(page) {
  const entries = Object.entries(page.objects).filter(([, object]) => isNode(object))
    .map(([id, object]) => {
      const [left, top, right, bottom] = nodeBounds(object);
      return [id, [left, top, right, bottom]];
    });
  const obstacles = new Map();
  function boxesFor(space) {
    if (!obstacles.has(space)) {
      obstacles.set(space, new Map(entries.map(([id, [left, top, right, bottom]]) =>
        [id, [left - space, top - space, right + space, bottom + space].map(bounded)])));
    }
    return obstacles.get(space);
  }
  const wideEntries = [...boxesFor(clearance)];
  const buckets = new Map();
  const wide = [];
  for (const entry of wideEntries) {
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
  const parents = parentGroups(page);
  const ancestors = object => {
    const frames = new Set();
    for (const end of [object.from, object.to]) {
      if (typeof end[0] !== 'string') continue;
      const seen = new Set([end[0]]);
      for (let parent = parents.get(end[0]); parent !== undefined && !seen.has(parent); parent = parents.get(parent)) {
        seen.add(parent);
        const frame = containerFrame(page, parent);
        if (frame) frames.add(frame);
      }
    }
    return frames;
  };
  function clear(a, b, boxes) {
    for (const box of boxes) {
      if (--remaining < 0 || intersects(a, b, box)) return false;
    }
    return true;
  }
  function nearby(a, b, omit, frames, space) {
    const left = Math.min(a[0], b[0]) - searchMargin;
    const top = Math.min(a[1], b[1]) - searchMargin;
    const right = Math.max(a[0], b[0]) + searchMargin;
    const bottom = Math.max(a[1], b[1]) + searchMargin;
    const keys = bucketArea(left, top, right, bottom);
    const lists = keys ? [wide, ...keys.map(key => buckets.get(key)).filter(Boolean)] : [wideEntries];
    const boxes = new Map();
    for (const list of lists) {
      for (const [id, box] of list) {
        if (--remaining < 0) return null;
        if (id !== omit && !frames.has(id) && box[0] <= right && box[1] <= bottom && box[2] >= left && box[3] >= top) boxes.set(id, boxesFor(space).get(id));
      }
    }
    return [...boxes.values()];
  }
  function stubClear(a, b, own, frames, space) {
    if (samePoint(a, b)) return true;
    const boxes = nearby(a, b, own, frames, space);
    return boxes && clear(a, b, boxes);
  }
  function leg(a, b, frames, sides, rounded, space) {
    const boxes = nearby(a, b, undefined, frames, space);
    if (!boxes) return null;
    if ((a[0] === b[0] || a[1] === b[1]) && clear(a, b, boxes)) return [a, b];
    if (samePoint(a, b)) return null;
    const elbows = [[b[0], a[1]], [a[0], b[1]]];
    if (rounded && sides[0] && sides[1]) {
      const [from, to] = sides;
      const horizontal = from === 'east' || from === 'west';
      if (horizontal === (to === 'east' || to === 'west')) {
        const axis = horizontal ? 0 : 1;
        const middle = bounded((a[axis] + b[axis]) / 2);
        if (middle !== a[axis] && middle !== b[axis]) {
          const first = horizontal ? [middle, a[1]] : [a[0], middle];
          const second = horizontal ? [middle, b[1]] : [b[0], middle];
          if (clear(a, first, boxes) && clear(first, second, boxes) && clear(second, b, boxes)) return compact([a, first, second, b]);
        }
      }
    }
    for (const elbow of elbows) {
      if (clear(a, elbow, boxes) && clear(elbow, b, boxes)) return compact([a, elbow, b]);
    }
    return remaining > 0 && boxes.length <= gridObstacleLimit ? gridPath(a, b, boxes, clear) : null;
  }
  return (object, points, sides = [], rounded = false) => {
    if (remaining <= 0) return null;
    const first = points[0];
    const last = points.at(-1);
    const frames = ancestors(object);
    const attempts = object.style?.routing === 'elbow' || rounded ? routingClearances : [clearance];
    for (const space of attempts) {
      if (remaining <= 0) break;
      const distances = rounded ? roundedDistances(points, sides, Math.min(roundedStub, space * 3)) : [];
      const boxes = boxesFor(space);
      const from = lead(first, object.from, points[1], boxes.get(object.from[0]), sides[0], distances[0]);
      const to = lead(last, object.to, points.at(-2), boxes.get(object.to[0]), sides[1], distances[1]);
      if (!stubClear(first, from, object.from[0], frames, space) || !stubClear(to, last, object.to[0], frames, space)) continue;
      const anchors = [from, ...points.slice(1, -1), to];
      const result = samePoint(first, from) ? [first] : [first, from];
      let found = true;
      for (let index = 1; index < anchors.length; index++) {
        const path = leg(anchors[index - 1], anchors[index], frames, sides, rounded && anchors.length === 2, space);
        if (!path) { found = false; break; }
        result.push(...path.slice(1));
      }
      if (!found) continue;
      if (!samePoint(result.at(-1), last) || result.length < 2) result.push(last);
      return result;
    }
    return null;
  };
}

function endReference(page, end) {
  if (typeof end[0] !== 'string') return end;
  const node = page.objects[end[0]];
  if (!isNode(node)) return null;
  if (end[1] === 'auto' || end[1] === 'center') return boxCenter(node.box);
  const { x, y } = nodeEndpoint(node, end[1]);
  return [x, y];
}

function resolveEnd(page, end, toward, routing) {
  if (typeof end[0] !== 'string') return { x: end[0], y: end[1], dx: 0, dy: 0 };
  const node = page.objects[end[0]];
  // Floating ends of orthogonal connectors leave from the middle of the side facing the other end,
  // which keeps elbows tidy; straight and curved floating ends meet the outline on the centre line.
  const port = routing === 'elbow' && end[1] === 'auto' ? facingSide(node, toward) : end[1];
  return nodeEndpoint(node, port, toward);
}

function selfLoop(object) {
  return typeof object.from[0] === 'string' && object.from[0] === object.to[0];
}

// `center` ends of a self-loop are placed like `auto` ones: a loop drawn from the centre would cross its node.
function loopFree(port) {
  return port === 'auto' || port === 'center';
}

function average(points) {
  return [0, 1].map(axis => points.reduce((sum, point) => sum + point[axis], 0) / points.length);
}

/** The side of the node's unrotated box that an end leaves through. */
function localSide(node, { dx, dy }) {
  const [x, y] = rotatePoint([dx, dy], [0, 0], -objectRotation(node));
  if (Math.abs(x) >= Math.abs(y)) return x >= 0 ? 'east' : 'west';
  return y >= 0 ? 'south' : 'north';
}

/**
 * The corner of the node's unrotated box a self-loop wraps, as signs `[sx, sy]`: toward the middle of its
 * bends, else of its fixed ends, else the north-east corner.
 */
function loopCorner(node, object, fixed) {
  const references = object.bends?.length ? object.bends : fixed.filter(Boolean).map(({ x, y }) => [x, y]);
  if (!references.length) return [1, -1];
  const [x, y] = worldToLocal(node, average(references));
  // Half a unit of slack keeps rounding noise from flipping a centred reference.
  return [x < node.box[2] / 2 - 0.5 ? -1 : 1, y > node.box[3] / 2 + 0.5 ? 1 : -1];
}

/** The corners (pushed out by `reach`) a loop without bends passes between its ends, or a bump off one side. */
function loopWaypoints(node, [start, end], [sx, sy], reach) {
  const [, , width, height] = node.box;
  const outward = ({ x, y, dx, dy }, [ax, ay] = [0, 0]) => [roundUnits(x + dx * reach + ax), roundUnits(y + dy * reach + ay)];
  if (start.x === end.x && start.y === end.y) {
    const across = [-start.dy * reach / 2, start.dx * reach / 2];
    return [outward(start, across), outward(start, across.map(value => -value))];
  }
  const from = sideCycle.indexOf(localSide(node, start));
  const to = sideCycle.indexOf(localSide(node, end));
  if (from === to) return [outward(start), outward(end)];
  // Corner k joins side k to the next side clockwise; opposite sides go round the preferred corner.
  const clockwise = (to - from + 4) % 4;
  const preferred = sx > 0 ? (sy < 0 ? 0 : 1) : (sy > 0 ? 2 : 3);
  const viaClockwise = clockwise === 1 || (clockwise === 2 && (preferred === from || preferred === (from + 1) % 4));
  const corners = viaClockwise
    ? Array.from({ length: clockwise }, (_, k) => (from + k) % 4)
    : Array.from({ length: 4 - clockwise }, (_, k) => (from + 3 - k) % 4);
  const points = [[width + reach, -reach], [width + reach, height + reach], [-reach, height + reach], [-reach, -reach]];
  return corners.map(k => localToWorld(node, points[k]).map(roundUnits));
}

/**
 * A self-loop leaves one side of its node and re-enters the adjacent side round a corner, reaching out
 * half the node's smaller side (further for each earlier loop on the same ports, `nest`). Free ends sit
 * beside that corner: `from` on the east or west side and `to` on the north or south side, unless the
 * other end is fixed to one of those.
 */
function loopLayout(node, object, nest) {
  const [, , width, height] = node.box;
  const fixed = [object.from[1], object.to[1]].map(port => (loopFree(port) ? null : nodeEndpoint(node, port)));
  const [sx, sy] = loopCorner(node, object, fixed);
  const reach = Math.min(loopReach.max, Math.max(loopReach.min, Math.min(width, height) / 2)) + nest * bundleSpacing;
  const sidePoint = horizontal => {
    const along = Math.min((horizontal ? height : width) / 2, reach / 2);
    const local = horizontal
      ? [sx > 0 ? width : 0, sy < 0 ? along : height - along]
      : [sx > 0 ? width - along : along, sy < 0 ? 0 : height];
    // The end keeps the side it was placed on even where a slanted outline (a diamond) faces another way.
    const [dx, dy] = rotatePoint(horizontal ? [sx, 0] : [0, sy], [0, 0], objectRotation(node));
    return { ...nodeEndpoint(node, 'auto', localToWorld(node, local)), dx, dy };
  };
  const horizontal = end => localSide(node, end) === 'east' || localSide(node, end) === 'west';
  const [from, to] = fixed;
  const fromHorizontal = from ? horizontal(from) : !to || !horizontal(to);
  const ends = [from ?? sidePoint(fromHorizontal), to ?? sidePoint(!fromHorizontal)];
  const waypoints = object.bends?.length ? object.bends : loopWaypoints(node, ends, [sx, sy], reach);
  return { ends, pins: [[ends[0].x, ends[0].y], ...waypoints, [ends[1].x, ends[1].y]] };
}

/** Resolved ends and pinned points (ends and bends, or a self-loop's corners) of one connector, or null. */
function connectorLayout(page, object, routing, nest = 0) {
  if (selfLoop(object)) {
    const node = page.objects[object.from[0]];
    return isNode(node) ? loopLayout(node, object, nest) : null;
  }
  const fromReference = endReference(page, object.from);
  const toReference = endReference(page, object.to);
  if (!fromReference || !toReference) return null;
  const bends = object.bends ?? [];
  const ends = [
    resolveEnd(page, object.from, bends[0] ?? toReference, routing),
    resolveEnd(page, object.to, bends.at(-1) ?? fromReference, routing),
  ];
  return { ends, pins: pinsOf(ends, object) };
}

/**
 * Both ends of a connector as `{x, y, dx, dy}` (page position and the unit direction leaving the node;
 * zero for free ends), or null when an end's node is missing. `auto` and `center` ends orient toward the
 * nearest bend, else toward the other end; a self-loop's ends sit on adjacent sides. `connectorGeometry`
 * also spreads connectors that would draw over each other.
 */
export function connectorEnds(page, object, routing = connectorRouting(object)) {
  return connectorLayout(page, object, routing)?.ends ?? null;
}

function pinsOf(ends, object) {
  return [[ends[0].x, ends[0].y], ...(object.bends ?? []), [ends[1].x, ends[1].y]];
}

/** Where the line through `origin` along `direction` crosses the node's outline nearest `origin`, or null. */
function outlineCrossing(node, origin, direction) {
  const outline = nodeOutline(node);
  let best = null;
  for (let index = 0; index < outline.length; index++) {
    const [ax, ay] = outline[index];
    const [bx, by] = outline[(index + 1) % outline.length];
    const ex = bx - ax;
    const ey = by - ay;
    const denominator = direction[0] * ey - direction[1] * ex;
    if (Math.abs(denominator) < epsilon) continue;
    const qx = ax - origin[0];
    const qy = ay - origin[1];
    const along = (qx * ey - qy * ex) / denominator;
    const across = (qx * direction[1] - qy * direction[0]) / denominator;
    if (across >= -epsilon && across <= 1 + epsilon && (best === null || Math.abs(along) < Math.abs(best))) best = along;
  }
  return best === null ? null : [origin[0] + direction[0] * best, origin[1] + direction[1] * best];
}

/**
 * Moves one end of a spread connector `offset` along `normal`. Free ends move straight; `auto` ends of
 * straight and curved connectors stay on the outline where the shifted line meets it; other bound ends
 * slide along their side and keep the direction they leave in.
 */
function shiftEnd(objects, spec, end, other, normal, offset, routing) {
  let point = [end.x + normal[0] * offset, end.y + normal[1] * offset];
  if (typeof spec[0] === 'string') {
    if (spec[1] === 'auto' && routing !== 'elbow') {
      point = outlineCrossing(objects[spec[0]], point, [other.x - end.x, other.y - end.y]) ?? point;
    } else {
      const tangent = [-end.dy, end.dx];
      const sign = tangent[0] * normal[0] + tangent[1] * normal[1] < 0 ? -offset : offset;
      point = [end.x + tangent[0] * sign, end.y + tangent[1] * sign];
    }
  }
  return { ...end, x: roundUnits(point[0]), y: roundUnits(point[1]) };
}

/** Line lengths, in characters, of `line` word-wrapped greedily at `perLine` characters like the renderer. */
function wrappedLengths(line, perLine) {
  if (line.length <= perLine) return [line.length];
  const lengths = [];
  let current = null;
  for (const word of line.split(' ')) {
    const candidate = current === null ? word.length : current + 1 + word.length;
    if (candidate <= perLine) {
      current = candidate;
      continue;
    }
    if (current !== null) lengths.push(current);
    let rest = word.length;
    for (; rest > perLine; rest -= perLine) lengths.push(perLine);
    current = rest;
  }
  lengths.push(current);
  return lengths;
}

const labelExtents = new WeakMap();

/** The estimated `[width, height]` of a connector's label text, hard line breaks and wrapping included. */
function labelExtent(object) {
  if (!labelExtents.has(object)) {
    const size = object.style?.fontSize ?? defaultFontSize;
    const advance = size * labelAdvance;
    const perLine = Math.max(1, Math.floor(labelWrap / advance));
    const lengths = object.text.split(/\r\n|\r|\n/).flatMap(line => wrappedLengths(line, perLine));
    labelExtents.set(object, [Math.max(...lengths) * advance, lengths.length * size * labelLineHeight]);
  }
  return labelExtents.get(object);
}

function labelHeight(object) {
  return object.text?.trim() ? labelExtent(object)[1] : 0;
}

/**
 * How far `point` can move either way along `direction` and stay within the middle `bundleShare` of the
 * node's outline extent in that direction.
 */
function sideRoom(node, point, direction) {
  let [low, high] = [Infinity, -Infinity];
  for (const [x, y] of nodeOutline(node)) {
    const along = (x - point.x) * direction[0] + (y - point.y) * direction[1];
    low = Math.min(low, along);
    high = Math.max(high, along);
  }
  return Math.min(high, -low) - ((high - low) * (1 - bundleShare)) / 2;
}

/**
 * The distance between neighbouring connectors of a bundle: `bundleSpacing`, widened to fit the tallest
 * label plus `labelGap` (at most `maxBundleSpacing`), but only as far as every bound end stays within the
 * middle `bundleShare` of the side it moves along, and never below `bundleSpacing`.
 */
function bundleGap(objects, layouts, ids, normal) {
  const tallest = Math.max(...ids.map(id => labelHeight(objects[id])));
  if (!tallest) return bundleSpacing;
  let gap = Math.min(tallest + labelGap, maxBundleSpacing);
  for (const id of ids) {
    const object = objects[id];
    layouts.get(id).ends.forEach((end, k) => {
      const [node, port] = k ? object.to : object.from;
      if (typeof node !== 'string') return;
      const direction = port === 'auto' && connectorRouting(object) !== 'elbow' ? normal : [-end.dy, end.dx];
      gap = Math.min(gap, (2 * sideRoom(objects[node], end, direction)) / (ids.length - 1));
    });
  }
  return Math.max(gap, bundleSpacing);
}

/** Spreads connectors `ids` (sorted) that join the same two points symmetrically about their shared line. */
function spread(objects, layouts, ids) {
  const [p, q] = [...layouts.get(ids[0]).pins].sort((a, b) => (String(a) < String(b) ? -1 : 1));
  const normal = unit([p[1] - q[1], q[0] - p[0]]);
  if (!normal) return;
  const gap = bundleGap(objects, layouts, ids, normal);
  ids.forEach((id, index) => {
    const object = objects[id];
    const offset = (index - (ids.length - 1) / 2) * gap;
    const { ends } = layouts.get(id);
    const moved = ends.map((end, k) => shiftEnd(objects, k ? object.to : object.from, end, ends[1 - k], normal, offset, connectorRouting(object)));
    layouts.set(id, { ends: moved, pins: moved.map(({ x, y }) => [x, y]) });
  });
}

function loopKey(object) {
  const ports = [object.from[1], object.to[1]].map(port => (loopFree(port) ? 'auto' : String(port)));
  return `${object.from[0]}|${ports.sort().join('|')}`;
}

let layoutCache = new WeakMap();
let bundleCache = new WeakMap();
let routingPackVersion = -1;

function refreshRoutingPacks() {
  const version = packRegistryVersion();
  if (version === routingPackVersion) return;
  routingPackVersion = version;
  layoutCache = new WeakMap();
  bundleCache = new WeakMap();
  elbowCache = new WeakMap();
  geometryCache = new WeakMap();
}

function nodePair(object) {
  const [from, to] = [object.from[0], object.to[0]];
  return typeof from === 'string' && typeof to === 'string' && from !== to ? [from, to].sort().join('|') : null;
}

function nearPins(first, second) {
  const a = first.pins;
  const b = second.pins;
  const close = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]) <= nearBundleTolerance;
  return (close(a[0], b[0]) && close(a.at(-1), b.at(-1))) || (close(a[0], b.at(-1)) && close(a.at(-1), b[0]));
}

/**
 * Layouts of the connectors in `objects` by ID (null where a node is missing), cached against `key` (the
 * page, or the object record itself). Connectors without bends that join the same two points, in either
 * direction, are spread apart (further when labelled); labelled connectors between the same nodes also
 * share lanes when their endpoints are close. Self-loops on the same ports nest, so none hides another.
 * IDs set the order, so paint order does not move them.
 */
function connectorLayouts(objects, key = objects) {
  refreshRoutingPacks();
  if (!layoutCache.has(key)) {
    const page = { objects };
    const layouts = new Map();
    const loops = new Map();
    const groups = [];
    const exactGroups = new Map();
    const pairGroups = new Map();
    for (const id of Object.keys(objects).filter(key => isConnector(objects[key])).sort()) {
      const object = objects[id];
      const plain = !object.bends?.length;
      const loop = selfLoop(object);
      const key = loop && plain ? loopKey(object) : undefined;
      const nest = key === undefined ? 0 : loops.get(key) ?? 0;
      if (key !== undefined) loops.set(key, nest + 1);
      const layout = connectorLayout(page, object, connectorRouting(object), nest);
      layouts.set(id, layout);
      if (!layout || !plain || loop) continue;
      const exact = layout.pins.map(String).sort().join('|');
      const pair = nodePair(object);
      const labelled = Boolean(object.text?.trim());
      const matching = new Set();
      const exactGroup = exactGroups.get(exact);
      if (exactGroup) matching.add(exactGroup);
      if (pair) {
        for (const group of pairGroups.get(pair) ?? []) {
          if (group !== exactGroup && (group.labelled || labelled) && group.ids.some(other => nearPins(layouts.get(other), layout))) matching.add(group);
        }
      }
      const found = [...matching];
      const group = found[0] ?? { ids: [], exact: new Set(), pairs: new Set(), labelled: false };
      if (!found.length) groups.push(group);
      for (const other of found.slice(1)) {
        group.ids.push(...other.ids);
        for (const value of other.exact) group.exact.add(value);
        for (const value of other.pairs) group.pairs.add(value);
        group.labelled ||= other.labelled;
        groups.splice(groups.indexOf(other), 1);
        for (const value of other.pairs) pairGroups.set(value, pairGroups.get(value).filter(item => item !== other));
      }
      group.ids.push(id);
      group.exact.add(exact);
      if (pair) group.pairs.add(pair);
      group.labelled ||= labelled;
      for (const value of group.exact) exactGroups.set(value, group);
      for (const value of group.pairs) {
        const list = pairGroups.get(value) ?? [];
        if (!list.includes(group)) list.push(group);
        pairGroups.set(value, list);
      }
    }
    const members = new Map();
    for (const group of groups) {
      if (group.ids.length < 2) continue;
      const ids = group.ids.sort();
      spread(objects, layouts, ids);
      const bundle = Object.freeze([...ids]);
      for (const id of ids) members.set(id, bundle);
    }
    layoutCache.set(key, layouts);
    bundleCache.set(key, members);
  }
  return layoutCache.get(key);
}

/** The connectors routed in the same lane group as `id`, including itself, in stable ID order. */
export function connectorBundle(page, id) {
  const scope = visibleDiagramPage(page);
  connectorLayouts(scope.objects, scope);
  return bundleCache.get(scope)?.get(id) ?? [id];
}

/** The renderer's lane gap for `ids` and a unit `normal`, including room for their labels. */
export function connectorBundleGap(page, ids, normal) {
  const scope = visibleDiagramPage(page);
  const layouts = connectorLayouts(scope.objects, scope);
  const available = ids.filter(id => layouts.get(id));
  return available.length > 1 ? bundleGap(scope.objects, layouts, available, normal) : bundleSpacing;
}

function sideOf({ dx, dy }) {
  if (!dx && !dy) return undefined;
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? 'east' : 'west';
  return dy >= 0 ? 'south' : 'north';
}

function offsetPoint(point, side, distance) {
  if (!side) return point;
  const [dx, dy] = sideVectors[side];
  return [bounded(point[0] + dx * distance), bounded(point[1] + dy * distance)];
}

/** An orthogonal path through the pins that ignores obstacles, used when obstacle routing gives up. */
function orthogonalPath(pins, sides, rounded = false) {
  const distances = rounded ? roundedDistances(pins, sides) : [fallbackStub, fallbackStub];
  const anchors = [pins[0], offsetPoint(pins[0], sides[0], distances[0]), ...pins.slice(1, -1),
    offsetPoint(pins.at(-1), sides[1], distances[1]), pins.at(-1)];
  const result = [anchors[0]];
  let horizontal = sides[0] !== 'north' && sides[0] !== 'south';
  for (const next of anchors.slice(1)) {
    const last = result.at(-1);
    if (last[0] !== next[0] && last[1] !== next[1]) result.push(horizontal ? [next[0], last[1]] : [last[0], next[1]]);
    const before = result.at(-1);
    result.push(next);
    horizontal = before[1] !== next[1];
  }
  return compact(result);
}

function boundaryPin(page, end) {
  if (typeof end[0] !== 'string' || !Array.isArray(end[1]) || !isNode(page.objects[end[0]])
    || containerFrame(page, end[0]) !== end[0]) return null;
  const [x, y] = end[1];
  const axis = (x === 0 || x === 1) && y > 0 && y < 1 ? 1 : (y === 0 || y === 1) && x > 0 && x < 1 ? 0 : -1;
  return axis < 0 ? null : { axis, frame: page.objects[end[0]] };
}

function boundaryPath(page, object, points) {
  if (points.length !== 4 || object.bends?.length || typeof object.from[0] !== 'string' || typeof object.to[0] !== 'string') return points;
  const from = boundaryPin(page, object.from), to = boundaryPin(page, object.to);
  if (!from && !to || from && to && from.axis !== to.axis) return points;
  const { axis } = from ?? to;
  const along = 1 - axis;
  const first = points[0], last = points.at(-1);
  const tolerance = Math.min(0.5, Math.max(from?.frame.box[axis + 2] ?? 0, to?.frame.box[axis + 2] ?? 0) * 0.0005 + 0.01);
  if (Math.abs(first[axis] - last[axis]) > tolerance || Math.abs(first[along] - last[along]) < 1
    || points[1][axis] !== first[axis] || points[2][axis] !== last[axis] || points[1][along] !== points[2][along]) return points;
  // File anchors use 0.001 steps; join a sub-unit rounding difference along the boundary, not at the other shape.
  const coordinate = from && to ? roundUnits((first[axis] + last[axis]) / 2) : (from ? last : first)[axis];
  const at = point => point.map((value, index) => index === axis ? coordinate : value);
  return [at(first), at(last)];
}

let elbowCache = new WeakMap();

function elbowRoutes(scope) {
  refreshRoutingPacks();
  if (!elbowCache.has(scope)) {
    const routes = new Map();
    const layouts = connectorLayouts(scope.objects, scope);
    let route;
    for (const id of scope.order) {
      const object = scope.objects[id];
      if (!isConnector(object) || connectorRouting(object) !== 'elbow') continue;
      const layout = layouts.get(id);
      if (!layout) continue;
      route ??= createObstacleRouter(scope);
      const { ends, pins } = layout;
      const sides = ends.map(sideOf);
      const styled = object.style?.routing === 'elbow';
      const rounded = (object.style?.cornerRadius ?? 0) > 0;
      if (rounded && pins.length === 2 && (typeof object.from[0] !== 'string' || typeof object.to[0] !== 'string')) {
        routes.set(id, { points: pins, fallback: false });
        continue;
      }
      const points = route(object, pins, sides, rounded);
      // Legacy obstacle-routed connectors keep their v1 paths and fallback (straight lines through the
      // pins); styled elbows drop collinear joints and use an ordinary orthogonal path if there is no room.
      const fallback = styled ? orthogonalPath(pins, sides, rounded) : pins;
      const next = points ? (styled ? compact(points) : points) : fallback;
      routes.set(id, { points: styled ? boundaryPath(scope, object, next) : next,
        fallback: !points && !styled, ...(!points && styled ? { unavailable: true } : {}) });
    }
    elbowCache.set(scope, routes);
  }
  return elbowCache.get(scope);
}

/** Obstacle routes of the page's visible elbow connectors: `id -> {points: [[x, y]...], fallback, unavailable?}`. */
export function connectorRoutes(page) {
  return elbowRoutes(visibleDiagramPage(page));
}

function unit([x, y]) {
  const length = Math.hypot(x, y);
  return length > epsilon ? [x / length, y / length] : null;
}

function curveSegments(pins, ends) {
  const last = pins.length - 1;
  const tangents = pins.map((point, index) => {
    if (index === 0) return unit([ends[0].dx, ends[0].dy]) ?? unit([pins[1][0] - point[0], pins[1][1] - point[1]]);
    if (index === last) return unit([-ends[1].dx, -ends[1].dy]) ?? unit([point[0] - pins[index - 1][0], point[1] - pins[index - 1][1]]);
    return unit([pins[index + 1][0] - pins[index - 1][0], pins[index + 1][1] - pins[index - 1][1]]);
  });
  return pins.slice(1).map((end, index) => {
    const start = pins[index];
    const reach = Math.hypot(end[0] - start[0], end[1] - start[1]) / 3;
    const [ax, ay] = tangents[index] ?? [0, 0];
    const [bx, by] = tangents[index + 1] ?? [0, 0];
    return [start, [roundUnits(start[0] + ax * reach), roundUnits(start[1] + ay * reach)],
      [roundUnits(end[0] - bx * reach), roundUnits(end[1] - by * reach)], end];
  });
}

function flattenCurve(segments) {
  const points = [segments[0][0]];
  for (const [a, b, c, d] of segments) {
    for (let step = 1; step <= curveSteps; step++) {
      const t = step / curveSteps;
      const u = 1 - t;
      const weights = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
      points.push([0, 1].map(axis => roundUnits(weights[0] * a[axis] + weights[1] * b[axis] + weights[2] * c[axis] + weights[3] * d[axis])));
    }
  }
  return compact(points);
}

function format([x, y]) {
  return `${roundUnits(x)} ${roundUnits(y)}`;
}

/** SVG path for an elbow: only explicit positive radii round its bends; old paths remain polyline data. */
export function roundedConnectorPath(points, radius) {
  if (!points.length) return '';
  const path = `M${format(points[0])}`;
  if (!(radius > 0) || points.length < 3) return `${path}${points.slice(1).map(point => ` L${format(point)}`).join('')}`;
  let data = path;
  let last = points[0];
  for (let index = 1; index < points.length - 1; index++) {
    const [a, b, c] = points.slice(index - 1, index + 2);
    const before = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const after = Math.hypot(c[0] - b[0], c[1] - b[1]);
    if (!before || !after || Math.abs((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0])) < epsilon) {
      if (!samePoint(last, b)) data += ` L${format(b)}`;
      last = b;
      continue;
    }
    const amount = Math.min(radius, index === 1 ? before : before / 2, index === points.length - 2 ? after : after / 2);
    const start = [b[0] - (b[0] - a[0]) * amount / before, b[1] - (b[1] - a[1]) * amount / before];
    const end = [b[0] + (c[0] - b[0]) * amount / after, b[1] + (c[1] - b[1]) * amount / after];
    if (!samePoint(last, start)) data += ` L${format(start)}`;
    data += ` Q${format(b)} ${format(end)}`;
    last = end;
  }
  return samePoint(last, points.at(-1)) ? data : `${data} L${format(points.at(-1))}`;
}

function angleBetween(from, to) {
  return Math.atan2(to[1] - from[1], to[0] - from[0]);
}

function headAngle(tip, candidates) {
  const other = candidates.find(point => !samePoint(point, tip));
  return other ? angleBetween(other, tip) : 0;
}

function positionAlong(points, fraction) {
  let total = 0;
  for (let index = 1; index < points.length; index++) total += Math.hypot(points[index][0] - points[index - 1][0], points[index][1] - points[index - 1][1]);
  let remaining = Math.min(1, Math.max(0, fraction)) * total;
  for (let index = 1; index < points.length; index++) {
    const a = points[index - 1];
    const b = points[index];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (!length) continue;
    if (remaining <= length || index === points.length - 1) {
      const t = Math.min(1, remaining / length);
      return { x: roundUnits(a[0] + (b[0] - a[0]) * t), y: roundUnits(a[1] + (b[1] - a[1]) * t), angle: angleBetween(a, b) };
    }
    remaining -= length;
  }
  return { x: points[0][0], y: points[0][1], angle: 0 };
}

function labelAnchor(points, object, routing) {
  const position = object.style?.labelPosition;
  // Self-loops are new in version 2, so they take the halfway point: the far side of the loop.
  if (position === undefined && routing !== 'curve' && !selfLoop(object)) {
    // The v1 rule: the middle of the middle segment, so existing diagrams keep their label placement.
    const middle = Math.floor((points.length - 1) / 2);
    const a = points[middle];
    const b = points[middle + 1];
    return { x: roundUnits((a[0] + b[0]) / 2), y: roundUnits((a[1] + b[1]) / 2), angle: samePoint(a, b) ? 0 : angleBetween(a, b) };
  }
  return positionAlong(points, position ?? 0.5);
}

let geometryCache = new WeakMap();
const pointArrays = new WeakMap();

function freezePoint(x, y, angle) {
  return Object.freeze(angle === undefined ? { x, y } : { x, y, angle });
}

function buildGeometry(scope, id, object) {
  const routing = connectorRouting(object);
  const layout = connectorLayouts(scope.objects, scope).get(id);
  if (!layout) return null;
  const { ends, pins } = layout;
  let points = pins;
  let path;
  let routed = false;
  let fallback = false;
  let unavailable = false;
  let startControl;
  let endControl;
  if (routing === 'curve') {
    const segments = curveSegments(pins, ends);
    points = flattenCurve(segments);
    path = `M${format(pins[0])}${segments.map(([, b, c, d]) => ` C${format(b)} ${format(c)} ${format(d)}`).join('')}`;
    startControl = segments[0][1];
    endControl = segments.at(-1)[2];
  } else if (routing === 'elbow') {
    const route = elbowRoutes(scope).get(id);
    ({ points, fallback } = route);
    unavailable = route.unavailable === true;
    routed = true;
  }
  path ??= roundedConnectorPath(points, routing === 'elbow' ? object.style?.cornerRadius : 0);
  const start = points[0];
  const end = points.at(-1);
  const label = labelAnchor(points, object, routing);
  const geometry = Object.freeze({
    id, routing,
    points: Object.freeze(points.map(([x, y]) => freezePoint(x, y))),
    path,
    start: freezePoint(start[0], start[1], headAngle(start, [startControl ?? points[1], ...points.slice(1)])),
    end: freezePoint(end[0], end[1], headAngle(end, [endControl ?? points.at(-2), ...points.slice(0, -1).reverse()])),
    label: freezePoint(label.x, label.y, label.angle),
    routed, fallback, ...(unavailable ? { routeUnavailable: true } : {}),
  });
  pointArrays.set(geometry, { points, bounds: pointsBounds(points) });
  return geometry;
}

/**
 * The drawable geometry of connector `id`: `{id, routing, points: [{x, y}...], path, start, end, label,
 * routed, fallback}`. `points` is the polyline (curves flattened) for hit testing and bounds; `path` is
 * SVG path data (cubic segments for curves). `start`/`end` carry `angle`, the direction (radians) an
 * arrowhead at that end points; `label` is the label anchor with the path direction there. `routed`
 * marks elbow connectors and `fallback` warns for legacy obstacle routing; styled elbows expose
 * `routeUnavailable` only when their ordinary path could not avoid a shape. Null for unknown ids, objects
 * that are not connectors and connectors whose nodes are missing. Connectors on hidden layers are
 * computed against the whole page.
 */
export function connectorGeometry(page, id) {
  refreshRoutingPacks();
  const visible = visibleDiagramPage(page);
  const scope = has(visible.objects, id) ? visible : page;
  const object = has(scope.objects, id) ? scope.objects[id] : undefined;
  if (!isConnector(object)) return null;
  if (!geometryCache.has(scope)) geometryCache.set(scope, new Map());
  const cache = geometryCache.get(scope);
  if (!cache.has(id)) cache.set(id, buildGeometry(scope, id, object));
  return cache.get(id);
}

function geometryData(geometry) {
  if (!pointArrays.has(geometry)) {
    const points = geometry.points.map(({ x, y }) => [x, y]);
    pointArrays.set(geometry, { points, bounds: pointsBounds(points) });
  }
  return pointArrays.get(geometry);
}

/** The point at `fraction` (0..1) of a connector geometry's length, with the path direction there. */
export function pathPosition(geometry, fraction) {
  return positionAlong(geometryData(geometry).points, fraction);
}

/** The position on a connector geometry closest to `point`: `{fraction, x, y, distance}`. */
export function nearestPathPosition(geometry, [px, py]) {
  const { points } = geometryData(geometry);
  let total = 0;
  let best = { along: 0, x: points[0][0], y: points[0][1], distance: Math.hypot(px - points[0][0], py - points[0][1]) };
  for (let index = 1; index < points.length; index++) {
    const [ax, ay] = points[index - 1];
    const [bx, by] = points[index];
    const dx = bx - ax;
    const dy = by - ay;
    const length = Math.hypot(dx, dy);
    if (length) {
      const t = Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / (length * length)));
      const x = ax + dx * t;
      const y = ay + dy * t;
      const distance = Math.hypot(px - x, py - y);
      if (distance < best.distance) best = { along: total + length * t, x, y, distance };
    }
    total += length;
  }
  return {
    fraction: total ? Math.round(best.along / total * 1000) / 1000 : 0,
    x: roundUnits(best.x), y: roundUnits(best.y), distance: best.distance,
  };
}

const inkCache = new WeakMap();

function inkData(object) {
  if (!inkCache.has(object)) {
    const points = object.chunks.flat();
    inkCache.set(object, { points, bounds: pointsBounds(points) });
  }
  return inkCache.get(object);
}

/**
 * Page bounds of object `id` in `objects`, a page's (or visible page's) object record; connectors use
 * their pinned points (ends, bends and self-loop corners) unless `routes` gives an elbow route.
 */
export function objectBounds(objects, id, seen = new Set(), routes) {
  const object = objects[id];
  if (seen.has(id) || !object) return null;
  seen.add(id);
  if (isNode(object)) return nodeBounds(object);
  if (isConnector(object)) {
    const points = routes?.get(id)?.points ?? connectorLayouts(objects).get(id)?.pins;
    return points ? pointsBounds(points) : null;
  }
  if (object.kind === 'ink') return inkData(object).bounds;
  return unionBounds(object.members.map(member => objectBounds(objects, member, seen, routes)));
}

function collectBounds(page, objects, ids) {
  const seen = new Set();
  const visit = id => {
    const object = objects[id];
    if (seen.has(id) || !object) return null;
    seen.add(id);
    if (isNode(object)) return nodeBounds(object);
    if (isConnector(object)) {
      const geometry = connectorGeometry(page, id);
      return geometry && geometryData(geometry).bounds;
    }
    if (object.kind === 'ink') return inkData(object).bounds;
    return unionBounds(object.members.map(visit));
  };
  return unionBounds(ids.map(visit));
}

/** Page bounds `[left, top, right, bottom]` of objects (groups included), rotation and routes aware. */
export function boundsOf(page, ids) {
  return collectBounds(page, page.objects, ids);
}

export function pageBounds(page) {
  const visible = visibleDiagramPage(page);
  return collectBounds(page, visible.objects, visible.order);
}

// The box a connector label is drawn in, estimated like the bundle spacing: wrapped lines plus padding.
function labelBounds(object, label) {
  const [width, height] = labelExtent(object);
  const halfWidth = width / 2 + labelPadding;
  const halfHeight = height / 2 + labelPadding;
  return [label.x - halfWidth, label.y - halfHeight, label.x + halfWidth, label.y + halfHeight];
}

function labelHit(object, label, point, tolerance) {
  return nearBounds(labelBounds(object, label), point, tolerance);
}

function nearBounds([left, top, right, bottom], [x, y], reach) {
  return x >= left - reach && x <= right + reach && y >= top - reach && y <= bottom + reach;
}

function hitsObject(page, id, object, point, tolerance) {
  if (isNode(object)) return hitNode(object, point, tolerance);
  if (isConnector(object)) {
    const geometry = connectorGeometry(page, id);
    if (!geometry) return false;
    const { points, bounds } = geometryData(geometry);
    const reach = tolerance + (object.style?.strokeWidth ?? 1) / 2;
    if (nearBounds(bounds, point, reach) && distanceToPolyline(point, points) <= reach) return true;
    return Boolean(object.text?.trim()) && labelHit(object, geometry.label, point, tolerance);
  }
  if (object.kind === 'ink') {
    const { points, bounds } = inkData(object);
    const reach = tolerance + (object.style?.strokeWidth ?? 2) / 2;
    return nearBounds(bounds, point, reach) && distanceToPolyline(point, points) <= reach;
  }
  return false;
}

/**
 * The top visible object under a page point: shapes by filled outline (stroke only when unfilled and
 * empty), text by box, connectors by path or label, ink by stroke. Locked objects are skipped unless
 * `includeLocked`; with `groups` the outermost group containing the hit object is returned.
 */
export function hitTest(page, point, { tolerance = 4, includeLocked = false, groups = false } = {}) {
  const visible = visibleDiagramPage(page);
  const order = containerPaintOrder(visible);
  let frame = null;
  for (let index = order.length - 1; index >= 0; index--) {
    const id = order[index];
    if (hitsContainerFrame(page, id, point, tolerance)) {
      if (includeLocked || !lockedObject(page, id)) frame = preferContainerFrame(page, frame, id);
      continue;
    }
    if (!hitsObject(page, id, visible.objects[id], point, tolerance)) continue;
    if (!includeLocked && lockedObject(page, id)) continue;
    return groups ? selectionRoot(page, id) : id;
  }
  return frame && groups ? selectionRoot(page, frame) : frame;
}

function rectBounds([x, y, width, height]) {
  return [Math.min(x, x + width), Math.min(y, y + height), Math.max(x, x + width), Math.max(y, y + height)];
}

function overlaps(a, b) {
  return a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];
}

function leafInRect(page, id, object, rect, contain) {
  let points;
  let bounds;
  if (isNode(object)) {
    bounds = nodeBounds(object);
    if (contain || !overlaps(bounds, rect)) return contain && containsBounds(rect, bounds);
    return polygonIntersectsBounds(nodeOutline(object), rect);
  }
  if (isConnector(object)) {
    const geometry = connectorGeometry(page, id);
    if (!geometry) return false;
    ({ points, bounds } = geometryData(geometry));
  } else if (object.kind === 'ink') {
    ({ points, bounds } = inkData(object));
  } else {
    return false;
  }
  if (contain) return containsBounds(rect, bounds);
  return overlaps(bounds, rect) && polylineIntersectsBounds(points, rect);
}

/**
 * Visible leaf objects (not groups) inside a page rectangle `[x, y, width, height]` (negative sizes
 * allowed), in paint order. `mode` is `intersect` (any overlap) or `contain` (wholly inside).
 */
export function objectsInRect(page, rect, { mode = 'intersect', includeLocked = false } = {}) {
  const bounds = rectBounds(rect);
  const visible = visibleDiagramPage(page);
  return visible.order.filter(id => leafInRect(page, id, visible.objects[id], bounds, mode === 'contain')
    && (includeLocked || !lockedObject(page, id)));
}

function groupLeaves(page, id, seen = new Set()) {
  if (seen.has(id)) return [];
  seen.add(id);
  const object = page.objects[id];
  return object?.kind === 'group' ? object.members.flatMap(member => groupLeaves(page, member, seen)) : [id];
}

/**
 * The selection a marquee makes: objects in the rectangle, folded into their outermost groups. In
 * `contain` mode a group is selected only when all of its visible members are inside.
 */
export function marqueeSelect(page, rect, mode = 'contain', { includeLocked = false } = {}) {
  const hits = new Set(objectsInRect(page, rect, { mode, includeLocked }));
  const visible = visibleDiagramPage(page);
  const chosen = new Set();
  const result = [];
  for (const id of visible.order) {
    if (!hits.has(id)) continue;
    const root = selectionRoot(page, id);
    if (chosen.has(root)) continue;
    chosen.add(root);
    if (root !== id && mode === 'contain'
      && !groupLeaves(page, root).every(leaf => hits.has(leaf) || !has(visible.objects, leaf))) continue;
    result.push(root);
  }
  return result;
}

/** `ids` plus every member of the groups among them. */
export function expandGroups(page, ids) {
  const result = new Set();
  const visit = id => {
    const object = page.objects[id];
    if (result.has(id) || !object) return;
    result.add(id);
    if (object.kind === 'group') object.members.forEach(visit);
  };
  ids.forEach(visit);
  return result;
}

const targetCache = new WeakMap();

function snapTargets(page) {
  if (!targetCache.has(page)) {
    const visible = visibleDiagramPage(page);
    targetCache.set(page, visible.order.filter(id => isNode(visible.objects[id])).map(id => [id, nodeBounds(visible.objects[id])]));
  }
  return targetCache.get(page);
}

function otherBounds(page, ids, within) {
  const moving = expandGroups(page, ids);
  return snapTargets(page).filter(([id, bounds]) => !moving.has(id) && (!within || overlaps(bounds, within)))
    .map(([, bounds]) => bounds);
}

/**
 * Snaps a move of `movingIds` by `delta` to the visible shapes of the page (optionally only those
 * overlapping `within` bounds, such as the viewport) and the grid: `{dx, dy, guides}` (see `snapBounds`).
 */
export function snapMove(page, movingIds, delta, { grid = 0, threshold = 6, guides = true, within } = {}) {
  const bounds = boundsOf(page, movingIds);
  if (!bounds) return { dx: delta[0], dy: delta[1], guides: [] };
  return snapBounds(bounds, delta, otherBounds(page, movingIds, within), { grid, threshold, guides });
}

/** Snaps a resized `box` of `ids` against the page's other shapes and the grid (see `snapResizeBox`). */
export function snapResize(page, ids, box, handle, { within, ...options } = {}) {
  return snapResizeBox(box, handle, otherBounds(page, ids, within), options);
}

function layoutBox(object) {
  return objectRotation(object) ? boundsBox(nodeBounds(object)) : object.box;
}

/** A free spot for a new node: right of `nearId` when given, else below every existing object. */
export function placeNode(page, { nearId, width = defaultNodeSize.width, height = defaultNodeSize.height } = {}) {
  const boxes = Object.values(page.objects).filter(isNode).map(layoutBox);
  const fits = ([x, y]) => boxes.every(([bx, by, bw, bh]) => x + width + 20 <= bx || bx + bw + 20 <= x
    || y + height + 20 <= by || by + bh + 20 <= y);
  const near = nearId && isNode(page.objects[nearId]) ? layoutBox(page.objects[nearId]) : null;
  if (near) {
    for (const [dx, dy] of [[near[2] + 80, 0], [0, near[3] + 60], [-(width + 80), 0], [0, -(height + 60)]]) {
      const candidate = [near[0] + dx, near[1] + dy];
      if (fits(candidate)) return normalizeBox([...candidate, width, height]);
    }
  }
  const bounds = pageBounds(page);
  return normalizeBox(bounds ? [bounds[0], bounds[3] + 60, width, height] : [0, 0, width, height]);
}

// A free spot keeps this far from everything; the search looks this many steps out each way.
const spotClearance = 20;
const spotRings = 20;

// Everything on a page that takes space, hidden layers included: shape bodies, connector paths and
// labels, and pen strokes. Paths carry their points so only the strokes themselves block.
function spotObstacles(page) {
  const obstacles = [];
  for (const [id, object] of Object.entries(page.objects)) {
    if (isNode(object)) {
      obstacles.push({ bounds: nodeBounds(object) });
    } else if (isConnector(object)) {
      const geometry = connectorGeometry(page, id);
      if (!geometry) continue;
      obstacles.push(geometryData(geometry));
      if (object.text?.trim()) obstacles.push({ bounds: labelBounds(object, geometry.label) });
    } else if (object.kind === 'ink') {
      obstacles.push(inkData(object));
    }
  }
  return obstacles;
}

function blocks({ bounds, points }, area) {
  const overlapping = bounds[0] < area[2] && area[0] < bounds[2] && bounds[1] < area[3] && area[1] < bounds[3];
  return overlapping && (!points || polylineIntersectsBounds(points, area));
}

/**
 * The nearest box of `size` (`[width, height]`) around page point `near` that keeps `clearance` from
 * every shape, connector path and label, pen stroke and `avoid` box (`[x, y, width, height]`).
 * Candidates step half a box (plus clearance) at a time in rings out from `near`, nearest first and
 * clockwise from east among equals; past the last ring the box goes below everything. Returns a box.
 */
export function findFreeSpot(page, size = [defaultNodeSize.width, defaultNodeSize.height], { near = [0, 0], avoid = [], clearance = spotClearance } = {}) {
  const [, , width, height] = normalizeBox([0, 0, ...size]);
  const obstacles = [...spotObstacles(page), ...avoid.map(box => ({ bounds: rectBounds(box) }))];
  const stepX = (width + clearance) / 2;
  const stepY = (height + clearance) / 2;
  const candidates = [];
  for (let i = -spotRings; i <= spotRings; i++) {
    for (let j = -spotRings; j <= spotRings; j++) {
      const dx = i * stepX;
      const dy = j * stepY;
      const box = normalizeBox([near[0] + dx - width / 2, near[1] + dy - height / 2, width, height]);
      const area = [box[0] - clearance, box[1] - clearance, box[0] + width + clearance, box[1] + height + clearance];
      candidates.push({ box, area, distance: dx * dx + dy * dy, angle: (Math.atan2(dy, dx) + 2 * Math.PI) % (2 * Math.PI) });
    }
  }
  candidates.sort((a, b) => a.distance - b.distance || a.angle - b.angle);
  const reach = unionBounds(candidates.map(({ area }) => area));
  const nearby = obstacles.filter(obstacle => blocks({ bounds: obstacle.bounds }, reach));
  const free = candidates.find(({ area }) => !nearby.some(obstacle => blocks(obstacle, area)));
  if (free) return free.box;
  const bottom = obstacles.reduce((lowest, { bounds }) => Math.max(lowest, bounds[3]), -Infinity);
  return normalizeBox([near[0] - width / 2, bottom + clearance, width, height]);
}

function endLabel(objects, end) {
  return typeof end[0] === 'string' ? objectLabel(objects[end[0]], end[0]) : `point ${end[0]}, ${end[1]}`;
}

/** Own searchable fields, shared by Outline and diagram find; a pack ref is not a display name. */
export function outlineText(object) {
  if (!object) return [];
  const fields = [object.name, object.text, object.description].filter(value => typeof value === 'string' && value.trim());
  if (isNode(object)) {
    const name = resolveShape(shapeRef(object))?.name;
    if (name) fields.push(name);
  }
  return [...new Set(fields)];
}

function outlineEntry(objects, id) {
  const object = objects[id];
  return { id, kind: object.kind, kindName: kindName(object), label: objectLabel(object, id),
    connections: [], searchText: outlineText(object) };
}

/** Outline entries: shapes in reading order with their connections, then connectors, pen strokes and groups. */
export function outlineEntries(page) {
  const routes = connectorRoutes(page);
  page = visibleDiagramPage(page);
  const { objects } = page;
  const order = readingOrder(page);
  const rank = new Map(order.map((id, index) => [id, index]));
  // Connectors follow the shapes they leave, then enter; free geometry keeps paint order.
  const position = id => {
    const object = objects[id];
    if (!isConnector(object)) return [Infinity, Infinity];
    return [object.from, object.to].map(end => rank.get(end[0]) ?? Infinity);
  };
  const sorted = page.order.filter(id => !isNode(objects[id]))
    .map((id, index) => ({ id, index, key: position(id) }))
    .sort((a, b) => a.key[0] - b.key[0] || a.key[1] - b.key[1] || a.index - b.index)
    .map(({ id }) => id);
  const connectors = sorted.filter(id => isConnector(objects[id]));
  const byShape = new Map();
  for (const edge of connectors) {
    const object = objects[edge];
    const directed = object.kind === 'arrow';
    const add = (shape, connection) => {
      if (!byShape.has(shape)) byShape.set(shape, []);
      byShape.get(shape).push(connection);
    };
    if (typeof object.from[0] === 'string') add(object.from[0], { id: edge, direction: directed ? 'to' : 'with', other: endLabel(objects, object.to), label: object.text ?? '' });
    if (typeof object.to[0] === 'string') add(object.to[0], { id: edge, direction: directed ? 'from' : 'with', other: endLabel(objects, object.from), label: object.text ?? '' });
  }
  const shapesInOrder = order.map(id => ({ ...outlineEntry(objects, id), connections: byShape.get(id) ?? [] }));
  const others = sorted.map(id => {
    const object = objects[id];
    const entry = outlineEntry(objects, id);
    if (isConnector(object)) {
      entry.ends = [endLabel(objects, object.from), endLabel(objects, object.to)];
      if (routes.get(id)?.fallback) entry.routeFallback = true;
      if (routes.get(id)?.unavailable) entry.routeCrosses = true;
    }
    return entry;
  });
  const entries = [...shapesInOrder, ...others];
  const containers = new Set(page.order.filter(id => containerOf(objects[id])));
  if (!containers.size) return entries;
  const parents = parentGroups(page);
  const frameIds = new Set([...containers].map(id => containerFrame(page, id)));
  const parentOf = id => {
    const object = objects[id];
    if (isConnector(object) && !parents.has(id)) {
      const ends = [object.from[0], object.to[0]];
      if (!ends.every(end => typeof end === 'string')) return undefined;
      const chain = new Set();
      const seen = new Set();
      for (let parent = parents.get(ends[0]); parent !== undefined && !seen.has(parent); parent = parents.get(parent)) {
        seen.add(parent);
        if (containers.has(parent)) chain.add(parent);
      }
      const other = new Set();
      for (let parent = parents.get(ends[1]); parent !== undefined && !other.has(parent); parent = parents.get(parent)) {
        other.add(parent);
        if (chain.has(parent)) return parent;
      }
      return undefined;
    }
    return parents.get(id);
  };
  const byId = new Map(entries.map(entry => [entry.id, entry]));
  for (const id of containers) {
    const entry = byId.get(id);
    if (entry) {
      entry.label = containerName(page, id);
      entry.kindName = 'Container';
      entry.searchText = [...new Set([...entry.searchText, ...outlineText(objects[containerFrame(page, id)])])];
    }
  }
  const children = new Map();
  for (const entry of entries) {
    if (frameIds.has(entry.id)) continue;
    const parent = parentOf(entry.id);
    if (parent && containers.has(parent)) {
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent).push(entry.id);
    } else if (parent && page.objects[parent]?.kind === 'group') {
      let ancestor = parent;
      const seen = new Set();
      while (ancestor !== undefined && !seen.has(ancestor) && !containers.has(ancestor)) {
        seen.add(ancestor);
        ancestor = parents.get(ancestor);
      }
      if (ancestor && containers.has(ancestor)) {
        if (!children.has(parent)) children.set(parent, []);
        children.get(parent).push(entry.id);
      }
    }
  }
  const nested = new Set([...children.values()].flat());
  const roots = entries.filter(entry => !frameIds.has(entry.id) && !nested.has(entry.id));
  const rankOf = new Map(entries.map((entry, index) => [entry.id, index]));
  const entryPosition = id => {
    const own = rankOf.get(id) ?? Infinity;
    const frame = containerFrame(page, id);
    const members = objects[id]?.kind === 'group' ? objects[id].members : [];
    return Math.min(own, frame ? rankOf.get(frame) ?? Infinity : Infinity, ...members.map(entryPosition));
  };
  roots.sort((a, b) => entryPosition(a.id) - entryPosition(b.id));
  for (const list of children.values()) list.sort((a, b) => entryPosition(a) - entryPosition(b));
  const result = [];
  const seen = new Set();
  const append = (id, depth, parent) => {
    if (seen.has(id) || frameIds.has(id) || !byId.has(id)) return;
    seen.add(id);
    const entry = byId.get(id);
    result.push({ ...entry, depth, ...(parent ? { parent } : {}) });
    for (const member of children.get(id) ?? []) append(member, depth + 1, id);
  };
  for (const entry of roots) append(entry.id, 0);
  for (const entry of entries) if (!seen.has(entry.id)) append(entry.id, 0);
  return result;
}

export function describeEntry(entry) {
  const kind = entry.kindName ?? kindName(entry);
  const name = entry.label.startsWith(kind) ? entry.label : `${kind} ${entry.label}`;
  if (entry.ends) return `${name}, from ${entry.ends[0]} to ${entry.ends[1]}${entry.routeFallback ? ', obstacle route unavailable' : entry.routeCrosses ? ', this line may cross a shape' : ''}`;
  if (!entry.connections.length) return name;
  const parts = entry.connections.map(connection => `${connection.direction} ${connection.other}${connection.label ? ` (${connection.label})` : ''}`);
  return `${name}, connected ${parts.join('; ')}`;
}
