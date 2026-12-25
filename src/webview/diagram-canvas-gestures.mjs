// Pure geometry and state helpers behind the Diagram Studio canvas's gestures: drag thresholds, drawn
// boxes, selection handles, connection spots, connector targets, connector bends, the inline text
// editor's frame, pen smoothing, quick-create ranking, library drops and cheap preview pages. Positions
// are page units unless a name says screen.

import { boundsBox, distanceToPolyline, hitNode, isConnector, isNode, nearestPort, nodeBounds, nodePorts, objectRotation, pointsBounds, rotatePoint, roundUnits, snapToGrid } from './diagram-geometry.mjs';
import { lockedObject, visibleDiagramPage } from './diagram-layers.mjs';
import { boundsOf, connectorGeometry } from './diagram-routing.mjs';
import { connectorLabelBox } from './diagram-render.mjs';
import { classicShapeRefs, listPacks, resolveShape, searchShapes, shapeGeometry, shapeParams, shapeRef } from './diagram-packs.mjs';
import { containerFrame, containerPaintOrder, hitsContainerFrame, preferContainerFrame, selectionRoot } from './diagram-containers.mjs';

/** Screen pixels the pointer must travel before a press becomes a drag. */
export const canvasDragThreshold = 3;

/** Whether the pointer moved from `start` to `point` (screen) far enough to start a drag. */
export function canvasPastThreshold(start, point, threshold = canvasDragThreshold) {
  return Math.hypot(point[0] - start[0], point[1] - start[1]) >= threshold;
}

/** A delta constrained to its dominant axis (Shift while moving). */
export function canvasAxisLock([dx, dy]) {
  return Math.abs(dx) >= Math.abs(dy) ? [dx, 0] : [0, dy];
}

/** The normalised `[x, y, width, height]` spanned by two corner points. */
export function canvasRectFrom(a, b) {
  return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1])];
}

/**
 * The box a drawing drag from `start` to `point` makes: `square` keeps equal sides (Shift),
 * `fromCenter` grows it around the start point (Alt). Sizes are at least `minSize`.
 */
export function canvasDrawBox(start, point, { square = false, fromCenter = false, minSize = 1 } = {}) {
  let dx = point[0] - start[0];
  let dy = point[1] - start[1];
  if (square) {
    const side = Math.max(Math.abs(dx), Math.abs(dy));
    dx = (dx < 0 ? -1 : 1) * side;
    dy = (dy < 0 ? -1 : 1) * side;
  }
  const width = Math.max(minSize, Math.abs(dx) * (fromCenter ? 2 : 1));
  const height = Math.max(minSize, Math.abs(dy) * (fromCenter ? 2 : 1));
  const x = fromCenter ? start[0] - width / 2 : dx < 0 ? start[0] - width : start[0];
  const y = fromCenter ? start[1] - height / 2 : dy < 0 ? start[1] - height : start[1];
  return [x, y, width, height].map(roundUnits);
}

const handleFractions = Object.freeze({
  nw: [0, 0], n: [0.5, 0], ne: [1, 0], e: [1, 0.5], se: [1, 1], s: [0.5, 1], sw: [0, 1], w: [0, 0.5],
});
const handleAngles = Object.freeze({ e: 0, se: 45, s: 90, sw: 135, w: 180, nw: 225, n: 270, ne: 315 });
const resizeCursors = Object.freeze(['ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize']);

/** The CSS resize cursor for `handle` on a box turned by `rotation` degrees. */
export function canvasResizeCursor(handle, rotation = 0) {
  const angle = (((handleAngles[handle] ?? 0) + rotation) % 180 + 180) % 180;
  return resizeCursors[Math.round(angle / 45) % 4];
}

/**
 * Selection chrome for a screen-space frame `{x, y, width, height, rotation}` (an unrotated box turned
 * about its centre): `{corners, handles: [{id, x, y, cursor}], rotate: {x, y, stem: [x, y]} | null}`.
 * Side handles hide when that side is shorter than `minSide`; corner handles always show. With
 * `sides: 'horizontal'` (text, whose height follows its lines) only the east and west side handles
 * show, always, and they come last so they paint above the corners they may overlap.
 */
export function canvasSelectionHandles(frame, { minSide = 36, rotate = true, rotateOffset = 26, resize = true, sides = 'auto' } = {}) {
  const { x, y, width, height } = frame;
  const rotation = frame.rotation ?? 0;
  const center = [x + width / 2, y + height / 2];
  const at = ([fx, fy]) => rotatePoint([x + fx * width, y + fy * height], center, rotation);
  const corners = [[0, 0], [1, 0], [1, 1], [0, 1]].map(at);
  const horizontal = sides === 'horizontal';
  const shown = ([id]) => {
    if (id.length === 2) return true;
    if (horizontal) return id === 'e' || id === 'w';
    return (id === 'n' || id === 's') ? width >= minSide : height >= minSide;
  };
  const entries = Object.entries(handleFractions).filter(shown);
  if (horizontal) entries.sort(([a], [b]) => b.length - a.length);
  const handles = !resize ? [] : entries.map(([id, fraction]) => {
    const [hx, hy] = at(fraction);
    return { id, x: hx, y: hy, cursor: canvasResizeCursor(id, rotation) };
  });
  let handle = null;
  if (rotate) {
    const [sx, sy] = at([0.5, 0]);
    const [rx, ry] = rotatePoint([x + width / 2, y - rotateOffset], center, rotation);
    handle = { x: rx, y: ry, stem: [sx, sy] };
  }
  return { corners, handles, rotate: handle };
}

const cardinals = Object.freeze([['east', 0], ['south', 90], ['west', 180], ['north', 270]]);

/** The compass direction (`north|east|south|west`) closest to a vector. */
export function canvasCardinal([dx, dy]) {
  const angle = ((Math.atan2(dy, dx) * 180 / Math.PI) + 360) % 360;
  return cardinals[Math.round(angle / 90) % 4][0];
}

/**
 * The four quick-connect spots of a node: `[{side, direction, point, normal}]` with the side's midpoint,
 * its outward unit normal (rotation applied) and the page direction a new shape goes in.
 */
export function canvasSides(object) {
  const ports = object.kind === 'shape' && object.shape?.startsWith('services.') ? nodePorts(object) : [];
  const [x, y, width, height] = object.box;
  const rotation = objectRotation(object);
  const center = [x + width / 2, y + height / 2];
  return [['north', [0.5, 0], [0, -1]], ['east', [1, 0.5], [1, 0]], ['south', [0.5, 1], [0, 1]], ['west', [0, 0.5], [-1, 0]]]
    .map(([side, [fx, fy], normal]) => {
      const port = ports.find(item => item.id === side);
      if (port) return { side, direction: canvasCardinal([port.dx, port.dy]), point: [port.x, port.y], normal: [port.dx, port.dy] };
      const point = rotatePoint([x + fx * width, y + fy * height], center, rotation);
      const [nx, ny] = rotatePoint(normal, [0, 0], rotation);
      return { side, direction: canvasCardinal([nx, ny]), point, normal: [nx, ny] };
    });
}

/**
 * The node a connector end dropped at `point` attaches to, topmost first: `{id, end, port, point}`. A
 * port within `portRadius` snaps (`end` is `[id, port]`, `point` the port), a point on or inside the
 * outline (within `tolerance`) attaches automatically (`end` is the id). Null over empty canvas.
 * `exclude` skips ids, and so does `locked(id)` when it returns true.
 */
export function canvasConnectorTarget(page, point, { exclude = [], tolerance = 4, portRadius = 12, locked } = {}) {
  const visible = visibleDiagramPage(page);
  const skip = new Set(exclude);
  for (let index = visible.order.length - 1; index >= 0; index--) {
    const id = visible.order[index];
    const object = visible.objects[id];
    if (!isNode(object) || skip.has(id) || (locked && locked(id))) continue;
    const [left, top, right, bottom] = nodeBounds(object);
    const reach = Math.max(portRadius, tolerance);
    if (point[0] < left - reach || point[0] > right + reach || point[1] < top - reach || point[1] > bottom + reach) continue;
    const port = nearestPort(object, point, portRadius);
    if (port) return { id, end: [id, port.id], port: port.id, point: [port.x, port.y] };
    if (hitNode(object, point, tolerance)) return { id, end: id, port: 'auto', point: null };
  }
  return null;
}

const pathData = new WeakMap();

// Points and bounds of a connector geometry or an ink object, computed once per value.
function pathOf(value) {
  if (!pathData.has(value)) {
    const points = value.chunks ? value.chunks.flat() : value.points.map(({ x, y }) => [x, y]);
    pathData.set(value, { points, bounds: pointsBounds(points) });
  }
  return pathData.get(value);
}

function nearRect([left, top, right, bottom], [x, y], reach) {
  return x >= left - reach && x <= right + reach && y >= top - reach && y <= bottom + reach;
}

function nearPath(value, point, reach) {
  const { points, bounds } = pathOf(value);
  return nearRect(bounds, point, reach) && distanceToPolyline(point, points) <= reach;
}

function hitsDrawn(page, id, object, point, tolerance, labelBox) {
  if (isNode(object)) return hitNode(object, point, tolerance);
  if (isConnector(object)) {
    const geometry = connectorGeometry(page, id);
    if (!geometry) return false;
    if (nearPath(geometry, point, tolerance + (object.style?.strokeWidth ?? 1) / 2)) return true;
    const box = object.text?.trim() ? labelBox(page, id) : null;
    return Boolean(box) && nearRect([box.x, box.y, box.x + box.width, box.y + box.height], point, tolerance);
  }
  return object?.kind === 'ink' && nearPath(object, point, tolerance + (object.style?.strokeWidth ?? 2) / 2);
}

/**
 * The topmost visible object drawn under a page point, like the routing module's `hitTest` except that
 * connector labels are hit where `labelBox(page, id)` says they are drawn (by default the render
 * module's `connectorLabelBox`, which wraps long labels and moves crowded ones off the path) rather
 * than at a one-line estimate on the path, which can cover the shapes beside a long label.
 */
export function canvasHitTest(page, point, { tolerance = 4, includeLocked = false, groups = false, labelBox = connectorLabelBox } = {}) {
  const visible = visibleDiagramPage(page);
  const order = containerPaintOrder(visible);
  let frame = null;
  for (let index = order.length - 1; index >= 0; index--) {
    const id = order[index];
    if (hitsContainerFrame(page, id, point, tolerance)) {
      if (includeLocked || !lockedObject(page, id)) frame = preferContainerFrame(page, frame, id);
      continue;
    }
    if (!hitsDrawn(page, id, visible.objects[id], point, tolerance, labelBox)) continue;
    if (!includeLocked && lockedObject(page, id)) continue;
    return groups ? selectionRoot(page, id) : id;
  }
  return frame && groups ? selectionRoot(page, frame) : frame;
}

/**
 * Bend handles for a connector whose pins are `[start, ...bends, end]` (page points): `bends` at each
 * bend (`index` into the bends) and `inserts` halfway along each pin segment (`index` where a new bend
 * goes). `project` maps a point onto the drawn path (curves and elbows) and defaults to identity.
 */
export function canvasBendHandles(pins, project = point => point) {
  const bends = pins.slice(1, -1).map(([x, y], index) => ({ index, x, y }));
  const inserts = [];
  for (let index = 0; index < pins.length - 1; index++) {
    const [a, b] = [pins[index], pins[index + 1]];
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 24) continue;
    const [x, y] = project([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
    inserts.push({ index, x, y });
  }
  return { bends, inserts };
}

function roundPoint(point) {
  return [roundUnits(point[0]), roundUnits(point[1])];
}

/** The bends with bend `index` moved to `point`. */
export function canvasMoveBend(bends, index, point) {
  return bends.map((bend, at) => (at === index ? roundPoint(point) : bend));
}

/** The bends with a new bend inserted at `index`. */
export function canvasInsertBend(bends, index, point) {
  return [...bends.slice(0, index), roundPoint(point), ...bends.slice(index)];
}

/** The bends without bend `index`. */
export function canvasRemoveBend(bends, index) {
  return bends.filter((_, at) => at !== index);
}

function distanceToSegment([px, py], [ax, ay], [bx, by]) {
  const [dx, dy] = [bx - ax, by - ay];
  const length = dx * dx + dy * dy;
  const t = length ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / length)) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/** The bends without those lying (within `tolerance`) on the straight line between their neighbours. */
export function canvasPruneBends(start, bends, end, tolerance = 2) {
  const kept = [];
  bends.forEach((bend, index) => {
    const previous = kept.at(-1) ?? start;
    const next = bends[index + 1] ?? end;
    if (distanceToSegment(bend, previous, next) > tolerance) kept.push(bend);
  });
  return kept;
}

/**
 * A pen stroke with its corners rounded by `iterations` passes of Chaikin corner cutting. The first
 * and last points stay where the stroke started and ended.
 */
export function canvasSmooth(points, iterations = 2) {
  let line = points.slice();
  for (let pass = 0; pass < iterations && line.length > 2; pass++) {
    const next = [line[0]];
    for (let index = 0; index < line.length - 1; index++) {
      const [ax, ay] = line[index];
      const [bx, by] = line[index + 1];
      if (index > 0) next.push([ax * 0.75 + bx * 0.25, ay * 0.75 + by * 0.25]);
      if (index < line.length - 2) next.push([ax * 0.25 + bx * 0.75, ay * 0.25 + by * 0.75]);
    }
    next.push(line.at(-1));
    line = next;
  }
  return line;
}

/** Douglas-Peucker simplification of a pen stroke, keeping its first and last points. */
export function canvasSimplify(points, tolerance = 0.75) {
  if (points.length < 3) return points.slice();
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [first, last] = stack.pop();
    let worst = -1;
    let distance = tolerance;
    for (let index = first + 1; index < last; index++) {
      const value = distanceToSegment(points[index], points[first], points[last]);
      if (value > distance) {
        distance = value;
        worst = index;
      }
    }
    if (worst > 0) {
      keep[worst] = 1;
      stack.push([first, worst], [worst, last]);
    }
  }
  return points.filter((_, index) => keep[index]);
}

const textDefaults = Object.freeze({
  text: { textAlign: 'left', verticalAlign: 'top' },
  shape: { textAlign: 'center', verticalAlign: 'middle' },
});

/**
 * Where an object's text sits, for the inline editor: `{box, rotation, center, textAlign, verticalAlign,
 * fontSize, fontFamily, fontWeight, fontStyle, lineHeight}` with `box` the unrotated page box of the text
 * area and `center` the point it turns about. Null for objects without editable text.
 */
export function canvasTextFrame(object) {
  if (!isNode(object)) return null;
  const style = object.style ?? {};
  const [x, y, width, height] = object.box;
  let box;
  let defaults;
  if (object.kind === 'text') {
    const inset = Object.hasOwn(style, 'fill') || Object.hasOwn(style, 'stroke') ? Math.min(4, width / 4, height / 4) : 0;
    box = [x + inset, y + inset, width - inset * 2, height - inset * 2];
    defaults = textDefaults.text;
  } else {
    const local = shapeGeometry(shapeRef(object), width, height, shapeParams(object))?.textBox ?? { x: 0, y: 0, width, height };
    box = [x + local.x, y + local.y, local.width, local.height];
    defaults = textDefaults.shape;
  }
  return {
    box, rotation: objectRotation(object), center: [x + width / 2, y + height / 2],
    textAlign: ['left', 'center', 'right'].includes(style.textAlign) ? style.textAlign : defaults.textAlign,
    verticalAlign: ['top', 'middle', 'bottom'].includes(style.verticalAlign) ? style.verticalAlign : defaults.verticalAlign,
    fontSize: Number.isFinite(style.fontSize) && style.fontSize > 0 ? style.fontSize : 14,
    fontFamily: ['sans', 'serif', 'mono', 'hand'].includes(style.fontFamily) ? style.fontFamily : 'sans',
    fontWeight: style.fontWeight === 'bold' ? 'bold' : 'normal',
    fontStyle: style.fontStyle === 'italic' ? 'italic' : 'normal',
    lineHeight: 1.2,
  };
}

/**
 * A text object's box after editing, fitted to a laid-out text `{width, height}`: the height always
 * follows the text; with `autoWidth` the width does too. `inset` is the padding inside the box.
 */
export function canvasFitTextBox(box, layout, { autoWidth = false, inset = 0, minWidth = 24, minHeight = 16 } = {}) {
  const width = autoWidth ? Math.max(minWidth, Math.ceil(layout.width + inset * 2 + 2)) : box[2];
  const height = Math.max(minHeight, Math.ceil(layout.height + inset * 2));
  return [roundUnits(box[0]), roundUnits(box[1]), width, height];
}

/** How close to the text limit the inline editor starts showing its character counter. */
export const canvasTextCounterMargin = 196;

/**
 * The inline editor's character counter for `length` characters out of `limit`: hidden until the
 * text is within `canvasTextCounterMargin` of the limit, then reads "3,950 / 4,096"; `full` once
 * nothing more fits.
 */
export function canvasTextCounter(length, limit) {
  const format = (value) => value.toLocaleString('en-US');
  return { visible: length >= limit - canvasTextCounterMargin, text: `${format(length)} / ${format(limit)}`, full: length >= limit };
}

/**
 * Whether replacing `value.slice(start, end)` with `inserted` keeps the text within `limit`
 * characters. An edit that does not lengthen the text is always allowed, so text already past the
 * limit can still be shortened.
 */
export function canvasTextFits(value, start, end, inserted, limit) {
  const next = value.length - (end - start) + inserted.length;
  return next <= limit || next <= value.length;
}

/**
 * The inline editor's box for text `content` units tall in the text area `box`: it grows to hold
 * the text, keeping the top, middle or bottom of the area in place as `verticalAlign` anchors it.
 */
export function canvasEditorRect(box, content, verticalAlign) {
  const extra = Math.max(0, content - box[3]);
  let shift = 0;
  if (verticalAlign === 'middle') shift = extra / 2;
  else if (verticalAlign === 'bottom') shift = extra;
  return [box[0], box[1] - shift, box[2], box[3] + extra];
}

const quickDefaults = Object.freeze(['rect', 'roundedRect', 'ellipse', 'diamond', 'text', 'flowchart.decision',
  'flowchart.data', 'flowchart.database', 'flowchart.document', 'annotation.sticky']);
const textItem = Object.freeze({ ref: 'text', name: 'Text', category: 'text' });
const textWords = Object.freeze(['text', 'label', 'words', 'type', 'caption', 'title']);

function quickItem(ref) {
  if (ref === 'text') return textItem;
  const shape = resolveShape(ref);
  return shape ? Object.freeze({ ref: shape.ref, name: shape.name, category: shape.category }) : null;
}

/**
 * The quick-create list for `query`: with an empty query the recent shapes then common defaults, else
 * the best shape matches (and `Text` when the query asks for it). Version 1 diagrams only offer the
 * classic shapes and text. `[{ref, name, category}]`, at most `limit`.
 */
export function canvasQuickCreateItems(query, { recents = [], version = 2, limit = 8, hidden = [] } = {}) {
  const allowed = ref => version >= 2 || ref === 'text' || Object.hasOwn(classicShapeRefs, ref);
  const hiddenIds = new Set(hidden);
  const visible = listPacks().filter(pack => !hiddenIds.has(pack.id));
  const words = String(query ?? '').trim().toLowerCase();
  let refs;
  if (!words) refs = [...recents, ...quickDefaults];
  else {
    const found = searchShapes(words, { packs: visible });
    const wantsText = textWords.some(word => word.startsWith(words) || words.startsWith(word));
    refs = wantsText && 'text'.startsWith(words) ? ['text', ...found] : wantsText ? [...found, 'text'] : found;
  }
  const seen = new Set();
  const items = [];
  for (const ref of refs) {
    const item = allowed(ref) ? quickItem(ref) : null;
    if (!item || seen.has(item.ref) || (ref !== 'text' && hiddenIds.has(resolveShape(ref)?.pack))) continue;
    seen.add(item.ref);
    items.push(item);
    if (items.length >= limit) break;
  }
  return items;
}

/** The default `[width, height]` a new shape of `ref` gets. */
export function canvasShapeSize(ref) {
  if (ref === 'text') return [160, 28];
  const size = resolveShape(ref)?.size;
  return size ? [size[0], size[1]] : [140, 60];
}

/** The box a shape `ref` dropped at `point` gets: centred on the point, its corner on the grid when `grid`. */
export function canvasDropBox(ref, point, { grid = 0 } = {}) {
  const [width, height] = canvasShapeSize(ref);
  const x = snapToGrid(point[0] - width / 2, grid);
  const y = snapToGrid(point[1] - height / 2, grid);
  return [roundUnits(x), roundUnits(y), width, height];
}

/**
 * A preview of `page` with transaction operations applied without validation: `putObject`,
 * `removeObject` and `setOrder` for `pageId`; other operations are ignored. Unchanged pages are returned as is.
 */
export function canvasApplyOps(page, pageId, operations) {
  let objects = null;
  let order = page.order;
  for (const operation of operations) {
    if (operation.page !== pageId) continue;
    if (operation.op === 'putObject') {
      objects ??= { ...page.objects };
      objects[operation.id] = operation.object;
    } else if (operation.op === 'removeObject') {
      objects ??= { ...page.objects };
      delete objects[operation.id];
    } else if (operation.op === 'setOrder') {
      order = operation.order;
    }
  }
  return objects || order !== page.order ? { ...page, objects: objects ?? page.objects, order } : page;
}

/**
 * The frame selection chrome surrounds: one node's own box and rotation (`single`), else the unrotated
 * bounds of everything selected. `connector` is true when the selection is one connector. Null when
 * nothing selected has bounds.
 */
export function canvasSelectionFrame(page, ids) {
  if (!ids.length) return null;
  if (ids.length === 1) {
    const object = page.objects[ids[0]];
    const frame = containerFrame(page, ids[0]);
    if (frame && isNode(page.objects[frame])) {
      return { box: [...page.objects[frame].box], rotation: objectRotation(page.objects[frame]), single: false, connector: false };
    }
    if (isNode(object)) return { box: [...object.box], rotation: objectRotation(object), single: true, connector: false };
    if (isConnector(object)) {
      const bounds = boundsOf(page, ids);
      return bounds ? { box: boundsBox(bounds), rotation: 0, single: true, connector: true } : null;
    }
  }
  const bounds = boundsOf(page, ids);
  return bounds ? { box: boundsBox(bounds), rotation: 0, single: false, connector: false } : null;
}

/** The connectors with an end on any of `ids` (and the members of groups among them). */
export function canvasAttachedConnectors(page, ids) {
  const nodes = new Set();
  const visit = id => {
    const object = page.objects[id];
    if (!object || nodes.has(id)) return;
    nodes.add(id);
    if (object.kind === 'group') object.members.forEach(visit);
  };
  ids.forEach(visit);
  return page.order.filter(id => {
    const object = page.objects[id];
    return isConnector(object) && (nodes.has(object.from[0]) || nodes.has(object.to[0]));
  });
}

/** Whether a screen point lies within `bounds` grown by `margin` (for culling and hover tests). */
export function canvasInBounds([x, y], bounds, margin = 0) {
  return x >= bounds[0] - margin && x <= bounds[2] + margin && y >= bounds[1] - margin && y <= bounds[3] + margin;
}

/** Whether two `[left, top, right, bottom]` bounds overlap. */
export function canvasOverlaps(a, b) {
  return a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];
}

/** The screen-space frame of a page box under view `{x, y, zoom}`. */
export function canvasScreenFrame(view, [x, y, width, height], rotation = 0) {
  return { x: (x - view.x) * view.zoom, y: (y - view.y) * view.zoom, width: width * view.zoom, height: height * view.zoom, rotation };
}
