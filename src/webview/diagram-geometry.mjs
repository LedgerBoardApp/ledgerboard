import { limits, requireDiagram, shapes } from './diagram-document.mjs';
import { packRegistryVersion, resolveShape, shapeGeometry, shapeGeometryOf, shapeParams } from './diagram-packs.mjs';

// Pure, connector-agnostic geometry for diagram objects: outlines, ports, bounds, hit primitives,
// transform math and snapping. Boxes are `[x, y, width, height]` (unrotated); bounds are
// `[left, top, right, bottom]`; rotations are degrees, clockwise on screen (SVG convention).

export const objectKinds = Object.freeze({
  rect: 'Rectangle',
  roundedRect: 'Rounded rectangle',
  ellipse: 'Ellipse',
  diamond: 'Diamond',
  text: 'Text',
  shape: 'Shape',
  line: 'Line',
  arrow: 'Arrow',
  ink: 'Pen stroke',
  group: 'Group',
});
export const defaultNodeSize = Object.freeze({ width: 140, height: 60 });
export const resizeHandles = Object.freeze(['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']);

const zoomRange = [0.1, 4];
const epsilon = 1e-9;
const ellipseSegments = 32;
const cornerSegments = 4;
// Side ports: fractions of the box, then the outward direction.
const sides = Object.freeze({
  north: [0.5, 0, 0, -1], east: [1, 0.5, 1, 0], south: [0.5, 1, 0, 1], west: [0, 0.5, -1, 0],
});
const handleSigns = Object.freeze({
  n: [0, -1], ne: [1, -1], e: [1, 0], se: [1, 1], s: [0, 1], sw: [-1, 1], w: [-1, 0], nw: [-1, -1],
});
const axes = Object.freeze({ x: [0, 2], y: [1, 3] });
const outlineCache = new WeakMap();

export function roundUnits(value) {
  const bounded = Math.min(limits.coordinate, Math.max(-limits.coordinate, Number(value) || 0));
  const rounded = Math.round(bounded * 100) / 100;
  return rounded === 0 ? 0 : rounded;
}

function clean(value) {
  return Math.abs(value) < epsilon ? 0 : value;
}

export function isNode(object) {
  return shapes.includes(object?.kind) || object?.kind === 'shape';
}

export function isConnector(object) {
  return object?.kind === 'arrow' || object?.kind === 'line';
}

export function normalizeBox(box) {
  const [x, y, width, height] = box.map(roundUnits);
  const left = width < 0 ? x + width : x;
  const top = height < 0 ? y + height : y;
  const w = Math.max(1, Math.abs(width));
  const h = Math.max(1, Math.abs(height));
  return [
    roundUnits(Math.min(left, limits.coordinate - w)), roundUnits(Math.min(top, limits.coordinate - h)),
    roundUnits(w), roundUnits(h),
  ];
}

export function boxCenter([x, y, width, height]) {
  return [x + width / 2, y + height / 2];
}

export function objectRotation(object) {
  const rotation = isNode(object) ? Number(object.rotation ?? 0) : 0;
  return Number.isFinite(rotation) ? rotation : 0;
}

export function normalizeAngle(degrees) {
  const value = Math.round((((Number(degrees) || 0) % 360) + 360) % 360 * 100) / 100;
  return value >= 360 ? 0 : value;
}

export function rotatePoint([x, y], [cx, cy], degrees) {
  if (!degrees) return [x, y];
  const radians = degrees * Math.PI / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const dx = x - cx;
  const dy = y - cy;
  return [cx + dx * cos - dy * sin, cy + dx * sin + dy * cos];
}

function rotateVector(vector, degrees) {
  return rotatePoint(vector, [0, 0], degrees).map(clean);
}

/** Maps a point in the node's unrotated box (origin top-left) to page coordinates. */
export function localToWorld(object, [x, y]) {
  return rotatePoint([object.box[0] + x, object.box[1] + y], boxCenter(object.box), objectRotation(object));
}

export function worldToLocal(object, point) {
  const [x, y] = rotatePoint(point, boxCenter(object.box), -objectRotation(object));
  return [x - object.box[0], y - object.box[1]];
}

export function thumbnailIconInfo(page, id) {
  const object = page.objects[id];
  if (object?.kind !== 'shape') return null;
  const definition = resolveShape(object.shape);
  if (!definition?.geometry?.some(path => path.icon || path.svg)) return null;
  const geometry = shapeGeometry(object.shape, object.box[2], object.box[3], shapeParams(object));
  const paths = new Set();
  let bounds = null;
  const add = (x, y, right, bottom) => {
    bounds = bounds ? [Math.min(bounds[0], x), Math.min(bounds[1], y), Math.max(bounds[2], right), Math.max(bounds[3], bottom)] : [x, y, right, bottom];
  };
  for (const [index, path] of definition.geometry.entries()) {
    const image = geometry?.paths[index]?.image;
    if (path.svg && image) { add(image.x, image.y, image.x + image.width, image.y + image.height); continue; }
    const transform = geometry?.paths[index]?.transform;
    if (!path.icon || !transform) continue;
    paths.add(geometry.paths[index].d);
    const [vx, vy, width, height] = path.icon.viewBox;
    const x = transform.x + vx * transform.scale;
    const y = transform.y + vy * transform.scale;
    add(x, y, x + width * transform.scale, y + height * transform.scale);
  }
  if (!bounds) return null;
  const cx = (bounds[0] + bounds[2]) / 2;
  const cy = (bounds[1] + bounds[3]) / 2;
  return { id, paths, bounds, cx, cy, center: localToWorld(object, [cx, cy]), extent: Math.max(bounds[2] - bounds[0], bounds[3] - bounds[1]) };
}

function cornerRadius(object) {
  if (object.kind !== 'rect' && object.kind !== 'roundedRect') return 0;
  const [, , width, height] = object.box;
  const radius = object.style?.cornerRadius ?? (object.kind === 'roundedRect' ? Math.min(12, width / 4, height / 4) : 0);
  return Math.max(0, Math.min(radius, width / 2, height / 2));
}

function localOutline(object) {
  const [, , width, height] = object.box;
  const pack = object.kind === 'shape' ? shapeGeometryOf(object) : undefined;
  if (pack?.outline?.length >= 3) return pack.outline;
  if (object.kind === 'ellipse') {
    return Array.from({ length: ellipseSegments }, (_, index) => {
      const angle = index / ellipseSegments * 2 * Math.PI;
      return [width / 2 * (1 + Math.cos(angle)), height / 2 * (1 + Math.sin(angle))];
    });
  }
  if (object.kind === 'diamond') return [[width / 2, 0], [width, height / 2], [width / 2, height], [0, height / 2]];
  const radius = cornerRadius(object);
  if (!radius) return [[0, 0], [width, 0], [width, height], [0, height]];
  const corners = [[width - radius, radius, -90], [width - radius, height - radius, 0], [radius, height - radius, 90], [radius, radius, 180]];
  return corners.flatMap(([cx, cy, start]) => Array.from({ length: cornerSegments + 1 }, (_, step) => {
    const angle = (start + 90 * step / cornerSegments) * Math.PI / 180;
    return [cx + radius * Math.cos(angle), cy + radius * Math.sin(angle)];
  }));
}

/** The node's perimeter as a page-space polygon (rotation applied), for hit testing and `auto` ends. */
export function nodeOutline(object) {
  const registered = object.kind === 'shape' && resolveShape(object.shape) !== undefined;
  const key = `${object.kind}|${object.shape}|${registered}|${object.box}|${object.rotation}|${object.style?.cornerRadius}|${packRegistryVersion()}`;
  const cached = outlineCache.get(object);
  if (cached?.key === key) return cached.outline;
  const outline = localOutline(object).map(point => localToWorld(object, point));
  outlineCache.set(object, { key, outline });
  return outline;
}

function localPorts(object) {
  const pack = object.kind === 'shape' ? shapeGeometryOf(object) : undefined;
  if (pack?.ports?.length) return pack.ports;
  const [, , width, height] = object.box;
  return Object.entries(sides).map(([id, [fx, fy, dx, dy]]) => ({ id, x: fx * width, y: fy * height, dx, dy }));
}

/** Connection points in page coordinates: `{id, x, y, dx, dy}` with a unit outward direction. */
export function nodePorts(object) {
  const rotation = objectRotation(object);
  return localPorts(object).map(({ id, x, y, dx, dy }) => {
    const [px, py] = localToWorld(object, [x, y]).map(roundUnits);
    const [vx, vy] = rotateVector([dx, dy], rotation);
    return { id, x: px, y: py, dx: vx, dy: vy };
  });
}

/** The side (`north|east|south|west`) of a node's unrotated box that faces a page point. */
export function facingSide(object, toward) {
  const center = boxCenter(object.box);
  const [x, y] = rotatePoint(toward, center, -objectRotation(object));
  const dx = x - center[0];
  const dy = y - center[1];
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? 'east' : 'west';
  return dy >= 0 ? 'south' : 'north';
}

function nearestSide(object, [x, y]) {
  const [, , width, height] = object.box;
  const distances = [['north', y], ['east', width - x], ['south', height - y], ['west', x]];
  return distances.reduce((best, next) => (next[1] < best[1] ? next : best))[0];
}

/** Where the ray from the node's centre toward `toward` leaves its outline (the centre when degenerate). */
export function perimeterPoint(object, toward) {
  const [cx, cy] = boxCenter(object.box);
  const dx = toward[0] - cx;
  const dy = toward[1] - cy;
  let reach = 0;
  if (Math.hypot(dx, dy) > epsilon) {
    const outline = nodeOutline(object);
    for (let index = 0; index < outline.length; index++) {
      const [ax, ay] = outline[index];
      const [bx, by] = outline[(index + 1) % outline.length];
      const ex = bx - ax;
      const ey = by - ay;
      const denominator = dx * ey - dy * ex;
      if (Math.abs(denominator) < epsilon) continue;
      const qx = ax - cx;
      const qy = ay - cy;
      const along = (qx * ey - qy * ex) / denominator;
      const across = (qx * dy - qy * dx) / denominator;
      // The farthest crossing keeps concave outlines (stars, clouds) from catching an inner notch.
      if (along > reach && across >= -epsilon && across <= 1 + epsilon) reach = along;
    }
  }
  return [roundUnits(cx + dx * reach), roundUnits(cy + dy * reach)];
}

export function anchorPoint(object, [fx, fy]) {
  return localToWorld(object, [fx * object.box[2], fy * object.box[3]]).map(roundUnits);
}

/** The `[fx, fy]` anchor (fractions of the unrotated box, 0.001 steps) nearest to a page point. */
export function anchorFor(object, point) {
  const [x, y] = worldToLocal(object, point);
  return [x / object.box[2], y / object.box[3]]
    .map(value => Math.round(Math.min(1, Math.max(0, value)) * 1000) / 1000);
}

/** The closest connection point within `maxDistance`, with its `distance`, or null. */
export function nearestPort(object, point, maxDistance = Infinity) {
  let best = null;
  for (const port of nodePorts(object)) {
    const distance = Math.hypot(port.x - point[0], port.y - point[1]);
    if (distance <= maxDistance && (!best || distance < best.distance)) best = { ...port, distance };
  }
  return best;
}

/**
 * Resolves a node port (`north|east|south|west|center|auto`, a pack port id or an `[fx, fy]` anchor) to
 * `{x, y, dx, dy}`: the rounded page position and the unit direction a connector leaves it.
 * `toward` orients `center` and `auto` ends.
 */
export function nodeEndpoint(object, port, toward) {
  const rotation = objectRotation(object);
  const center = boxCenter(object.box);
  const result = ([x, y], [dx, dy]) => {
    const [vx, vy] = rotateVector([dx, dy], rotation);
    return { x: roundUnits(x), y: roundUnits(y), dx: vx, dy: vy };
  };
  const sideResult = (point, side) => result(point, sides[side].slice(2));
  if (Array.isArray(port)) {
    const local = [port[0] * object.box[2], port[1] * object.box[3]];
    return sideResult(localToWorld(object, local), nearestSide(object, local));
  }
  if (port === 'auto') {
    if (toward && object.kind === 'shape' && object.shape?.startsWith('services.')) {
      const side = facingSide(object, toward);
      const service = localPorts(object).find(candidate => candidate.id === side);
      if (service) return result(localToWorld(object, [service.x, service.y]), [service.dx, service.dy]);
    }
    const point = perimeterPoint(object, toward ?? center);
    return sideResult(point, nearestSide(object, worldToLocal(object, point)));
  }
  const named = port !== 'center' && localPorts(object).find(candidate => candidate.id === port);
  if (named) return result(localToWorld(object, [named.x, named.y]), [named.dx, named.dy]);
  return sideResult(center, facingSide(object, toward ?? center));
}

/**
 * A connector end's position on `page`; free ends have no direction; ends on missing nodes are null.
 * `toward` (a page point, or the other connector end) orients `auto` and `center` ends.
 */
export function endpointPosition(page, end, toward) {
  if (typeof end[0] !== 'string') return { x: end[0], y: end[1], dx: 0, dy: 0 };
  const object = page.objects[end[0]];
  if (!isNode(object)) return null;
  if (typeof toward?.[0] === 'string') {
    const other = page.objects[toward[0]];
    toward = isNode(other) ? boxCenter(other.box) : undefined;
  }
  return nodeEndpoint(object, end[1], toward);
}

export function endPoint(objects, end, toward) {
  if (typeof end[0] !== 'string') return end;
  const position = endpointPosition({ objects }, end, toward);
  return position && [position.x, position.y];
}

/** A port position: on a v1 `[x, y, width, height]` box, or on a node object (rotation and packs aware). */
export function portPoint(target, port) {
  if (!Array.isArray(target)) {
    const { x, y } = nodeEndpoint(target, port);
    return [x, y];
  }
  const [x, y, width, height] = target;
  const [fx, fy] = sides[port] ?? [0.5, 0.5];
  return [x + fx * width, y + fy * height].map(roundUnits);
}

export function facingPort(box, toward) {
  return facingSide({ kind: 'rect', box }, toward);
}

export function pointsBounds(points) {
  if (!points.length) return null;
  let [left, top] = points[0];
  let [right, bottom] = points[0];
  for (const [x, y] of points) {
    if (x < left) left = x;
    if (x > right) right = x;
    if (y < top) top = y;
    if (y > bottom) bottom = y;
  }
  return [left, top, right, bottom];
}

/** Axis-aligned page bounds of a node, rotation included. */
export function nodeBounds(object) {
  const [x, y, width, height] = object.box;
  return objectRotation(object) ? pointsBounds(nodeOutline(object)) : [x, y, x + width, y + height];
}

export function unionBounds(list) {
  let result = null;
  for (const bounds of list) {
    if (!bounds) continue;
    result = result ? [
      Math.min(result[0], bounds[0]), Math.min(result[1], bounds[1]),
      Math.max(result[2], bounds[2]), Math.max(result[3], bounds[3]),
    ] : [...bounds];
  }
  return result;
}

export function boundsBox([left, top, right, bottom]) {
  return [left, top, right - left, bottom - top];
}

export function boxBounds([x, y, width, height]) {
  return [x, y, x + width, y + height];
}

export function containsBounds(outer, inner) {
  return inner[0] >= outer[0] && inner[1] >= outer[1] && inner[2] <= outer[2] && inner[3] <= outer[3];
}

export function clampZoom(zoom) {
  return Math.min(zoomRange[1], Math.max(zoomRange[0], Number.isFinite(zoom) ? zoom : 1));
}

/** Returns a viewport `{x,y,zoom}` whose origin and scale show `bounds` centred in `width`×`height` pixels. */
export function fitView(bounds, width, height, padding = 40) {
  if (!bounds || width <= 0 || height <= 0) return { x: -padding, y: -padding, zoom: 1 };
  const contentWidth = Math.max(1, bounds[2] - bounds[0]);
  const contentHeight = Math.max(1, bounds[3] - bounds[1]);
  const zoom = clampZoom(Math.min((width - padding * 2) / contentWidth, (height - padding * 2) / contentHeight, 1));
  return {
    x: bounds[0] - (width / zoom - contentWidth) / 2,
    y: bounds[1] - (height / zoom - contentHeight) / 2,
    zoom,
  };
}

export function pointInPolygon([x, y], polygon) {
  let inside = false;
  for (let index = 0, previous = polygon.length - 1; index < polygon.length; previous = index++) {
    const [xi, yi] = polygon[index];
    const [xj, yj] = polygon[previous];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function distanceToSegment([px, py], [ax, ay], [bx, by]) {
  const dx = bx - ax;
  const dy = by - ay;
  const length = dx * dx + dy * dy;
  const t = length ? Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / length)) : 0;
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}

export function distanceToPolyline(point, points, closed = false) {
  if (points.length === 1) return Math.hypot(point[0] - points[0][0], point[1] - points[0][1]);
  let best = Infinity;
  const count = closed ? points.length : points.length - 1;
  for (let index = 0; index < count; index++) {
    best = Math.min(best, distanceToSegment(point, points[index], points[(index + 1) % points.length]));
  }
  return best;
}

/** Whether a page point hits a node: filled outlines by area, unfilled ones (`fill: none`, no text) by stroke. */
export function hitNode(object, point, tolerance = 0) {
  const reach = tolerance + (object.style?.strokeWidth ?? 1) / 2;
  const [left, top, right, bottom] = nodeBounds(object);
  if (point[0] < left - reach || point[0] > right + reach || point[1] < top - reach || point[1] > bottom + reach) return false;
  const outline = nodeOutline(object);
  const filled = object.kind === 'text' || object.style?.fill !== 'none' || Boolean(object.text?.trim());
  return (filled && pointInPolygon(point, outline)) || distanceToPolyline(point, outline, true) <= reach;
}

function segmentInBounds([x0, y0], [x1, y1], [left, top, right, bottom]) {
  let enter = 0;
  let leave = 1;
  const dx = x1 - x0;
  const dy = y1 - y0;
  for (const [p, q] of [[-dx, x0 - left], [dx, right - x0], [-dy, y0 - top], [dy, bottom - y0]]) {
    if (p === 0) {
      if (q < 0) return false;
      continue;
    }
    const r = q / p;
    if (p < 0) enter = Math.max(enter, r);
    else leave = Math.min(leave, r);
    if (enter > leave) return false;
  }
  return true;
}

export function polylineIntersectsBounds(points, bounds, closed = false) {
  if (points.length === 1) return segmentInBounds(points[0], points[0], bounds);
  const count = closed ? points.length : points.length - 1;
  for (let index = 0; index < count; index++) {
    if (segmentInBounds(points[index], points[(index + 1) % points.length], bounds)) return true;
  }
  return false;
}

export function polygonIntersectsBounds(polygon, bounds) {
  return polylineIntersectsBounds(polygon, bounds, true) || pointInPolygon([bounds[0], bounds[1]], polygon);
}

/**
 * Resizes an unrotated box by dragging `handle` (`n ne e se s sw w nw`) by a page-space `delta`.
 * The opposite handle (or the centre with `fromCenter`) stays fixed on screen, also for rotated boxes;
 * sizes never fall below `minSize` and the box never flips.
 */
export function resizeBox(box, handle, delta, { rotation = 0, keepAspect = false, fromCenter = false, minSize = 1 } = {}) {
  requireDiagram(Object.hasOwn(handleSigns, handle), `Unknown resize handle ${handle}`);
  const [hx, hy] = handleSigns[handle];
  const [x, y, width, height] = box;
  const [dx, dy] = rotatePoint(delta, [0, 0], -rotation);
  const factor = fromCenter ? 2 : 1;
  let w = width + hx * dx * factor;
  let h = height + hy * dy * factor;
  if (keepAspect) {
    let scale;
    if (hx && hy) scale = Math.abs(w / width - 1) >= Math.abs(h / height - 1) ? w / width : h / height;
    else scale = hx ? w / width : h / height;
    scale = Math.max(scale, minSize / width, minSize / height);
    w = width * scale;
    h = height * scale;
  } else {
    w = Math.max(minSize, w);
    h = Math.max(minSize, h);
  }
  const center = [x + width / 2, y + height / 2];
  let next = center;
  if (!fromCenter) {
    const anchor = rotatePoint([center[0] - hx * width / 2, center[1] - hy * height / 2], center, rotation);
    const offset = rotatePoint([-hx * w / 2, -hy * h / 2], [0, 0], rotation);
    next = [anchor[0] - offset[0], anchor[1] - offset[1]];
  }
  return normalizeBox([next[0] - w / 2, next[1] - h / 2, w, h]);
}

/** The absolute rotation after dragging the rotate handle from `from` to `to` around `center`. */
export function rotateAngle(center, from, to, { snap = false, step = 15, base = 0 } = {}) {
  const angle = ([x, y]) => Math.atan2(y - center[1], x - center[0]) * 180 / Math.PI;
  let degrees = base + angle(to) - angle(from);
  if (snap && step > 0) degrees = Math.round(degrees / step) * step;
  return normalizeAngle(degrees);
}

export function transformPoint([x, y], from, to) {
  const sx = from[2] ? to[2] / from[2] : 1;
  const sy = from[3] ? to[3] / from[3] : 1;
  return [roundUnits(to[0] + (x - from[0]) * sx), roundUnits(to[1] + (y - from[1]) * sy)];
}

/** Maps a box inside the `from` box to the matching box inside `to` (both `[x, y, width, height]`). */
export function transformBox(box, from, to) {
  const [x, y] = transformPoint(box, from, to);
  const sx = from[2] ? to[2] / from[2] : 1;
  const sy = from[3] ? to[3] / from[3] : 1;
  return normalizeBox([x, y, box[2] * sx, box[3] * sy]);
}

/** Resizes several boxes as one unit; returns the new boxes in the same order. */
export function groupResize(boxes, handle, delta, options = {}) {
  const from = boundsBox(unionBounds(boxes.map(boxBounds)));
  const to = resizeBox(from, handle, delta, { ...options, rotation: 0 });
  return boxes.map(box => transformBox(box, from, to));
}

export function snapToGrid(value, grid) {
  return grid > 0 ? Math.round(value / grid) * grid : value;
}

export function snapPoint(point, { grid = 0 } = {}) {
  return point.map(value => roundUnits(snapToGrid(value, grid)));
}

function axisLines(bounds, axis) {
  const [lo, hi] = axes[axis];
  return [bounds[lo], (bounds[lo] + bounds[hi]) / 2, bounds[hi]];
}

function shiftBounds(bounds, dx, dy) {
  return [bounds[0] + dx, bounds[1] + dy, bounds[2] + dx, bounds[3] + dy];
}

function overlapsOn(a, b, axis) {
  const [lo, hi] = axes[axis];
  return a[lo] < b[hi] && b[lo] < a[hi];
}

function closer(offset, best) {
  return best === null || Math.abs(offset) < Math.abs(best);
}

function alignmentOffset(moved, others, axis, threshold) {
  const mine = axisLines(moved, axis);
  let best = null;
  for (const other of others) {
    const theirs = axisLines(other, axis);
    for (let i = 0; i < 3; i++) {
      for (let j = 0; j < 3; j++) {
        // Edges align with edges and centres with centres; mixed pairs are mostly noise.
        if ((i === 1) !== (j === 1)) continue;
        const offset = theirs[j] - mine[i];
        if (Math.abs(offset) <= threshold && closer(offset, best)) best = offset;
      }
    }
  }
  return best;
}

function spacingOffset(moved, others, axis, threshold) {
  const [lo, hi] = axes[axis];
  const row = others.filter(other => overlapsOn(other, moved, axis === 'x' ? 'y' : 'x'));
  const nearest = (list, test, key, pick) => list.filter(test).reduce((best, other) => (!best || pick(other[key], best[key]) ? other : best), null);
  const before = nearest(row, other => other[hi] <= moved[lo] + threshold, hi, (a, b) => a > b);
  const after = nearest(row, other => other[lo] >= moved[hi] - threshold, lo, (a, b) => a < b);
  const candidates = [];
  if (before && after && after[lo] - before[hi] >= moved[hi] - moved[lo]) {
    const gap = (after[lo] - before[hi] - (moved[hi] - moved[lo])) / 2;
    candidates.push({ offset: before[hi] + gap - moved[lo], pairs: [[before, null], [null, after]] });
  }
  const beforeBefore = before && nearest(row, other => other !== before && other[hi] <= before[lo], hi, (a, b) => a > b);
  if (beforeBefore) {
    const gap = before[lo] - beforeBefore[hi];
    candidates.push({ offset: before[hi] + gap - moved[lo], pairs: [[beforeBefore, before], [before, null]] });
  }
  const afterAfter = after && nearest(row, other => other !== after && other[lo] >= after[hi], lo, (a, b) => a < b);
  if (afterAfter) {
    const gap = afterAfter[lo] - after[hi];
    candidates.push({ offset: after[lo] - gap - moved[hi], pairs: [[null, after], [after, afterAfter]] });
  }
  let best = null;
  for (const candidate of candidates) {
    if (Math.abs(candidate.offset) <= threshold && (!best || Math.abs(candidate.offset) < Math.abs(best.offset))) best = candidate;
  }
  return best;
}

function alignmentGuides(final, others, axis, lines = [0, 1, 2], mixed = false) {
  const cross = axes[axis === 'x' ? 'y' : 'x'];
  const mine = axisLines(final, axis);
  const guides = [];
  for (const i of lines) {
    const matches = others.filter(other => axisLines(other, axis)
      .some((line, j) => (mixed || (i === 1) === (j === 1)) && Math.abs(line - mine[i]) < 0.01));
    if (!matches.length) continue;
    const span = [final, ...matches];
    guides.push({
      axis, at: roundUnits(mine[i]), kind: i === 1 ? 'center' : 'edge',
      from: roundUnits(Math.min(...span.map(bounds => bounds[cross[0]]))),
      to: roundUnits(Math.max(...span.map(bounds => bounds[cross[1]]))),
    });
  }
  return guides;
}

function spacingGuides(final, pairs, axis) {
  const [lo, hi] = axes[axis];
  const cross = axes[axis === 'x' ? 'y' : 'x'];
  return pairs.map(([first, second]) => {
    const a = first ?? final;
    const b = second ?? final;
    const at = (Math.max(a[cross[0]], b[cross[0]]) + Math.min(a[cross[1]], b[cross[1]])) / 2;
    return { axis, at: roundUnits(at), from: roundUnits(a[hi]), to: roundUnits(b[lo]), kind: 'spacing' };
  });
}

/**
 * Snaps a move of `bounds` by `delta` to the edges and centres of `others` (all bounds), to equal spacing
 * between neighbours, then to the grid. Returns the adjusted `{dx, dy}` and guides to draw:
 * `edge`/`center` guides are lines perpendicular to `axis` at `at`, spanning `from`..`to` on the other
 * axis; `spacing` guides are gaps along `axis` from `from` to `to`, drawn at `at` on the other axis.
 */
export function snapBounds(bounds, delta, others, { grid = 0, threshold = 6, guides = true } = {}) {
  const moved = shiftBounds(bounds, delta[0], delta[1]);
  const chosen = {};
  for (const axis of ['x', 'y']) {
    let offset = alignmentOffset(moved, others, axis, threshold);
    let pairs = null;
    const spacing = spacingOffset(moved, others, axis, threshold);
    if (spacing && closer(spacing.offset, offset)) ({ offset, pairs } = spacing);
    if (offset === null && grid > 0) offset = snapToGrid(moved[axes[axis][0]], grid) - moved[axes[axis][0]];
    chosen[axis] = { offset: offset ?? 0, pairs };
  }
  const dx = roundUnits(delta[0] + chosen.x.offset);
  const dy = roundUnits(delta[1] + chosen.y.offset);
  if (!guides) return { dx, dy, guides: [] };
  const final = shiftBounds(bounds, dx, dy);
  return {
    dx, dy,
    guides: ['x', 'y'].flatMap(axis => (chosen[axis].pairs
      ? spacingGuides(final, chosen[axis].pairs, axis) : alignmentGuides(final, others, axis))),
  };
}

/**
 * Snaps the edges a resize `handle` moves (on an unrotated `box`) to other objects' edges and centres,
 * or to the grid. With `keepAspect` only the closer snap is kept and the other side follows the ratio.
 */
export function snapResizeBox(box, handle, others, { grid = 0, threshold = 6, guides = true, keepAspect = false, minSize = 1 } = {}) {
  requireDiagram(Object.hasOwn(handleSigns, handle), `Unknown resize handle ${handle}`);
  const signs = handleSigns[handle];
  const edges = boxBounds(box);
  const offsets = [0, 0];
  const snapped = [false, false];
  ['x', 'y'].forEach((axis, index) => {
    if (!signs[index]) return;
    const value = edges[axes[axis][signs[index] > 0 ? 1 : 0]];
    let best = null;
    for (const other of others) {
      for (const line of axisLines(other, axis)) {
        if (Math.abs(line - value) <= threshold && closer(line - value, best)) best = line - value;
      }
    }
    snapped[index] = best !== null;
    if (best === null && grid > 0) best = snapToGrid(value, grid) - value;
    offsets[index] = best ?? 0;
  });
  if (keepAspect && offsets[0] && offsets[1]) offsets[Math.abs(offsets[0]) <= Math.abs(offsets[1]) ? 1 : 0] = 0;
  const next = [...edges];
  const applied = [false, false];
  ['x', 'y'].forEach((axis, index) => {
    if (!signs[index] || !offsets[index]) return;
    const edge = axes[axis][signs[index] > 0 ? 1 : 0];
    const trial = [...next];
    trial[edge] += offsets[index];
    if (trial[axes[axis][1]] - trial[axes[axis][0]] < minSize) return;
    next[edge] = trial[edge];
    applied[index] = true;
  });
  if (keepAspect) {
    const ratio = box[2] / box[3];
    const driven = applied.indexOf(true);
    if (driven >= 0) {
      const follower = 1 - driven;
      const size = driven === 0 ? (next[2] - next[0]) / ratio : (next[3] - next[1]) * ratio;
      const [lo, hi] = axes[follower === 0 ? 'x' : 'y'];
      if (signs[follower] > 0) next[hi] = next[lo] + size;
      else if (signs[follower] < 0) next[lo] = next[hi] - size;
      else {
        const middle = (next[lo] + next[hi]) / 2;
        next[lo] = middle - size / 2;
        next[hi] = middle + size / 2;
      }
    }
  }
  const result = normalizeBox(boundsBox(next));
  if (!guides) return { box: result, guides: [] };
  const final = boxBounds(result);
  const list = [];
  ['x', 'y'].forEach((axis, index) => {
    if (signs[index] && snapped[index]) list.push(...alignmentGuides(final, others, axis, [signs[index] > 0 ? 2 : 0], true));
  });
  return { box: result, guides: list };
}

/** The human name of an object's kind: the pack shape's name for `shape` objects. */
export function kindName(object) {
  if (object.kind === 'shape') return resolveShape(object.shape)?.name ?? objectKinds.shape;
  return objectKinds[object.kind] ?? object.kind;
}

const generatedId = /^[a-z][a-z0-9]{7}$/;

/** A person-facing name: the object's name or text, else its kind (with the id only when the id is readable). */
export function objectLabel(object, id) {
  const label = [object.name, object.text].map(value => (value ?? '').trim()).find(Boolean);
  if (label) return label;
  return generatedId.test(id) ? kindName(object) : `${kindName(object)} ${id}`;
}

/** Shapes in reading order: rows top to bottom, then left to right within a row. */
export function readingOrder(page) {
  const nodes = Object.keys(page.objects).filter(id => isNode(page.objects[id]))
    .sort((a, b) => page.objects[a].box[1] - page.objects[b].box[1] || page.objects[a].box[0] - page.objects[b].box[0]
      || (a < b ? -1 : 1));
  const rows = [];
  for (const id of nodes) {
    const [, y, , height] = page.objects[id].box;
    const row = rows.at(-1);
    if (row && y + height / 2 <= row.bottom) {
      row.ids.push(id);
      row.bottom = Math.max(row.bottom, y + height);
    } else {
      rows.push({ ids: [id], bottom: y + height });
    }
  }
  return rows.flatMap(row => row.ids.sort((a, b) => page.objects[a].box[0] - page.objects[b].box[0] || (a < b ? -1 : 1)));
}
