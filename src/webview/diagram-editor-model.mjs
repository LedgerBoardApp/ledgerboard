import { has, limits, requireDiagram, shapes } from './diagram-document.mjs';
import { applyTransaction, pageMetadata } from './diagram-transaction.mjs';
import { lockedInSelection, shiftOrder, visibleDiagramPage } from './diagram-layers.mjs';
import { diagramTemplatePage, symbolOf } from './diagram-catalog.mjs';
import { createObstacleRouter, routesAroundObstacles, withConnectorRoute } from './diagram-routing.mjs';

export const objectKinds = Object.freeze({
  rect: 'Rectangle',
  roundedRect: 'Rounded rectangle',
  ellipse: 'Ellipse',
  diamond: 'Diamond',
  text: 'Text',
  line: 'Line',
  arrow: 'Arrow',
  ink: 'Pen stroke',
  group: 'Group',
});
export const defaultNodeSize = Object.freeze({ width: 140, height: 60 });
export const lightTheme = Object.freeze({
  background: '#ffffff', fill: '#ffffff', stroke: '#17202a', text: '#17202a',
  fontFamily: 'Segoe UI, Helvetica, Arial, sans-serif',
});
export const historyLimit = 200;
const zoomRange = [0.1, 4];

export function roundUnits(value) {
  const bounded = Math.min(limits.coordinate, Math.max(-limits.coordinate, Number(value) || 0));
  const rounded = Math.round(bounded * 100) / 100;
  return rounded === 0 ? 0 : rounded;
}

export function isNode(object) {
  return shapes.includes(object?.kind);
}

export function isConnector(object) {
  return object?.kind === 'arrow' || object?.kind === 'line';
}

export function createDiagram({ id, title = 'Untitled diagram' }) {
  const document = {
    version: 1, id, title, tickets: [],
    pages: { p1: { name: 'Page 1', objects: {}, order: [] } },
    pageOrder: ['p1'],
  };
  applyTransaction(document, []);
  return document;
}

export function nextObjectId(page, prefix) {
  let index = 1;
  while (has(page.objects, `${prefix}${index}`)) index++;
  return `${prefix}${index}`;
}

function pageOf(document, pageId) {
  requireDiagram(has(document.pages, pageId), `Unknown page ${pageId}`);
  return document.pages[pageId];
}

function objectOf(page, id) {
  requireDiagram(has(page.objects, id), `Unknown object ${id}`);
  return page.objects[id];
}

export function addPageEdit(document, template) {
  requireDiagram(document.pageOrder.length < limits.pages, `A diagram can have at most ${limits.pages} pages`);
  let number = 1;
  while (has(document.pages, `p${number}`)) number++;
  const id = `p${number}`;
  const page = template ? diagramTemplatePage(template) : { name: `Page ${number}`, objects: {}, order: [] };
  return {
    operations: [{ op: 'putPage', id, page }, { op: 'setPageOrder', order: [...document.pageOrder, id] }],
    pageId: id, select: [],
  };
}

export function renamePageEdit(document, id, name) {
  const page = pageOf(document, id);
  const value = String(name).trim().slice(0, limits.text);
  requireDiagram(value, 'Enter a page name');
  return { operations: value === page.name ? [] : [{ op: 'setPageMetadata', id, metadata: { ...pageMetadata(page), name: value } }], select: [] };
}

export function reorderPageEdit(document, id, step) {
  const order = shiftOrder(document.pageOrder, id, step);
  return { operations: order === document.pageOrder ? [] : [{ op: 'setPageOrder', order }], select: [] };
}

export function removePageEdit(document, id) {
  pageOf(document, id);
  requireDiagram(document.pageOrder.length > 1, 'Keep at least one page');
  const index = document.pageOrder.indexOf(id);
  const order = document.pageOrder.filter(page => page !== id);
  return {
    operations: [{ op: 'removePage', id }, { op: 'setPageOrder', order }],
    pageId: order[Math.min(index, order.length - 1)], select: [],
  };
}

export function portPoint(box, port) {
  const [x, y, width, height] = box;
  const points = {
    north: [x + width / 2, y], east: [x + width, y + height / 2],
    south: [x + width / 2, y + height], west: [x, y + height / 2],
  };
  return (points[port] ?? [x + width / 2, y + height / 2]).map(roundUnits);
}

export function endPoint(objects, end) {
  return typeof end[0] === 'string' ? portPoint(objects[end[0]].box, end[1]) : end;
}

function center(box) {
  return [box[0] + box[2] / 2, box[1] + box[3] / 2];
}

export function facingPort(box, toward) {
  const [cx, cy] = center(box);
  const dx = toward[0] - cx;
  const dy = toward[1] - cy;
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? 'east' : 'west';
  return dy >= 0 ? 'south' : 'north';
}

function connectorPoints(objects, object) {
  return [endPoint(objects, object.from), ...(object.bends ?? []), endPoint(objects, object.to)];
}

const routesByPage = new WeakMap();

export function connectorRoutes(page) {
  const visible = visibleDiagramPage(page);
  if (!routesByPage.has(visible)) {
    const routes = new Map();
    let route;
    for (const id of visible.order) {
      const object = visible.objects[id];
      if (!isConnector(object) || !routesAroundObstacles(object)) continue;
      route ??= createObstacleRouter(visible);
      const pins = connectorPoints(visible.objects, object);
      const points = route(object, pins);
      routes.set(id, { points: points ?? pins, fallback: !points });
    }
    routesByPage.set(visible, routes);
  }
  return routesByPage.get(visible);
}

export function objectBounds(objects, id, seen = new Set(), routes) {
  const object = objects[id];
  if (seen.has(id) || !object) return null;
  seen.add(id);
  let points;
  if (isNode(object)) {
    points = [object.box.slice(0, 2), [object.box[0] + object.box[2], object.box[1] + object.box[3]]];
  } else if (isConnector(object)) {
    points = routes?.get(id)?.points ?? connectorPoints(objects, object);
  } else if (object.kind === 'ink') {
    points = object.chunks.flat();
  } else {
    points = object.members.map(member => objectBounds(objects, member, seen, routes)).filter(Boolean)
      .flatMap(bounds => [bounds.slice(0, 2), bounds.slice(2)]);
  }
  if (!points.length) return null;
  const xs = points.map(point => point[0]);
  const ys = points.map(point => point[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

export function unionBounds(list) {
  const present = list.filter(Boolean);
  if (!present.length) return null;
  return [
    Math.min(...present.map(bounds => bounds[0])), Math.min(...present.map(bounds => bounds[1])),
    Math.max(...present.map(bounds => bounds[2])), Math.max(...present.map(bounds => bounds[3])),
  ];
}

export function pageBounds(page) {
  const visible = visibleDiagramPage(page);
  const routes = connectorRoutes(page);
  return unionBounds(visible.order.map(id => objectBounds(visible.objects, id, new Set(), routes)));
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

function withText(object, text) {
  const next = { ...object };
  const value = typeof text === 'string' ? text.slice(0, limits.text) : '';
  if (value.trim()) next.text = value;
  else delete next.text;
  return next;
}

function appendToOrder(page, ids) {
  return [...page.order, ...ids];
}

/** A free spot for a new node: right of `nearId` when given, else below every existing object. */
export function placeNode(page, { nearId, width = defaultNodeSize.width, height = defaultNodeSize.height } = {}) {
  const boxes = Object.values(page.objects).filter(isNode).map(object => object.box);
  const fits = ([x, y]) => boxes.every(([bx, by, bw, bh]) => x + width + 20 <= bx || bx + bw + 20 <= x
    || y + height + 20 <= by || by + bh + 20 <= y);
  const near = nearId && isNode(page.objects[nearId]) ? page.objects[nearId].box : null;
  if (near) {
    for (const [dx, dy] of [[near[2] + 80, 0], [0, near[3] + 60], [-(width + 80), 0], [0, -(height + 60)]]) {
      const candidate = [near[0] + dx, near[1] + dy];
      if (fits(candidate)) return normalizeBox([...candidate, width, height]);
    }
  }
  const bounds = pageBounds(page);
  return normalizeBox(bounds ? [bounds[0], bounds[3] + 60, width, height] : [0, 0, width, height]);
}

export function addNodeEdit(document, pageId, { kind = 'rect', box, text, nearId, extensions } = {}) {
  requireDiagram(shapes.includes(kind), 'Unsupported node shape');
  const page = pageOf(document, pageId);
  const id = nextObjectId(page, kind === 'text' ? 't' : 'n');
  const object = withText({ kind, box: box ? normalizeBox(box) : placeNode(page, { nearId }), ...(extensions ? { extensions } : {}) }, text);
  return {
    operations: [{ op: 'putObject', page: pageId, id, object }, { op: 'setOrder', page: pageId, order: appendToOrder(page, [id]) }],
    select: [id],
  };
}

function endpointFor(objects, target, other) {
  if (typeof target === 'string') {
    requireDiagram(isNode(objects[target]), `${target} is not a shape`);
    const toward = typeof other === 'string' ? center(objects[other].box) : other;
    return [target, facingPort(objects[target].box, toward)];
  }
  return target.map(roundUnits);
}

export function connectEdit(document, pageId, { kind = 'arrow', from, to, text }) {
  requireDiagram(kind === 'arrow' || kind === 'line', 'Unsupported connector');
  const page = pageOf(document, pageId);
  requireDiagram(!(typeof from === 'string' && from === to), 'A connector needs two different shapes');
  const id = nextObjectId(page, 'e');
  const object = withText({
    kind, from: endpointFor(page.objects, from, to), to: endpointFor(page.objects, to, from),
  }, text);
  // Arrows go behind the shapes they join.
  return {
    operations: [
      { op: 'putObject', page: pageId, id, object },
      { op: 'setOrder', page: pageId, order: [id, ...page.order] },
    ],
    select: [id],
  };
}

export function reconnectEdit(document, pageId, id, key, target) {
  requireDiagram(key === 'from' || key === 'to', 'Unknown connector end');
  const page = pageOf(document, pageId);
  const object = objectOf(page, id);
  requireDiagram(isConnector(object), `${id} is not a connector`);
  requireDiagram(!lockedInSelection(page, [id]), 'Unlock the connector to edit it');
  const otherKey = key === 'from' ? 'to' : 'from';
  const other = object[otherKey];
  const otherTarget = typeof other[0] === 'string' ? other[0] : other;
  requireDiagram(target !== otherTarget, 'A connector needs two different shapes');
  const next = { ...object, [key]: endpointFor(page.objects, target, otherTarget) };
  if (typeof other[0] === 'string') {
    next[otherKey] = endpointFor(page.objects, other[0], typeof target === 'string' ? target : next[key]);
  }
  return { operations: [{ op: 'putObject', page: pageId, id, object: next }], select: [id] };
}

export function connectorRouteEdit(document, pageId, id, avoid, bends) {
  const page = pageOf(document, pageId);
  const object = objectOf(page, id);
  requireDiagram(isConnector(object), `${id} is not a connector`);
  requireDiagram(!lockedInSelection(page, [id]), 'Unlock the connector to edit it');
  const next = withConnectorRoute(object, avoid, bends);
  return { operations: next === object ? [] : [{ op: 'putObject', page: pageId, id, object: next }], select: [id] };
}

function expandGroups(objects, ids) {
  const result = new Set();
  const visit = id => {
    if (result.has(id) || !objects[id]) return;
    result.add(id);
    if (objects[id].kind === 'group') objects[id].members.forEach(visit);
  };
  ids.forEach(visit);
  return result;
}

function shift(point, dx, dy) {
  return [roundUnits(point[0] + dx), roundUnits(point[1] + dy)];
}

/** Moves nodes, ink and free connector geometry; bound ends follow their shapes. */
export function moveEdit(document, pageId, ids, dx, dy) {
  const page = pageOf(document, pageId);
  requireDiagram(!lockedInSelection(page, ids), 'Unlock the selection to move it');
  const selected = expandGroups(page.objects, ids);
  const bounds = unionBounds([...selected].map(id => objectBounds(page.objects, id)));
  if (!bounds) return { operations: [], select: [...ids] };
  const x = roundUnits(Math.min(limits.coordinate - bounds[2], Math.max(-limits.coordinate - bounds[0], dx)));
  const y = roundUnits(Math.min(limits.coordinate - bounds[3], Math.max(-limits.coordinate - bounds[1], dy)));
  if (!x && !y) return { operations: [], select: [...ids] };
  const operations = [];
  for (const id of selected) {
    const object = page.objects[id];
    let next = null;
    if (isNode(object)) {
      next = { ...object, box: [...shift(object.box, x, y), object.box[2], object.box[3]] };
    } else if (isConnector(object)) {
      next = { ...object };
      for (const key of ['from', 'to']) {
        if (typeof object[key][0] !== 'string') next[key] = shift(object[key], x, y);
      }
      if (object.bends) next.bends = object.bends.map(point => shift(point, x, y));
    } else if (object.kind === 'ink') {
      next = { ...object, chunks: object.chunks.map(chunk => chunk.map(point => shift(point, x, y))) };
    }
    if (next) operations.push({ op: 'putObject', page: pageId, id, object: next });
  }
  return { operations, select: [...ids] };
}

export function resizeEdit(document, pageId, id, box) {
  const page = pageOf(document, pageId);
  const object = objectOf(page, id);
  requireDiagram(isNode(object), `${id} cannot be resized`);
  requireDiagram(!lockedInSelection(page, [id]), 'Unlock the shape to resize it');
  return { operations: [{ op: 'putObject', page: pageId, id, object: { ...object, box: normalizeBox(box) } }], select: [id] };
}

export function setLabelEdit(document, pageId, id, text) {
  const page = pageOf(document, pageId);
  const object = objectOf(page, id);
  requireDiagram(!lockedInSelection(page, [id]), 'Unlock the selection to edit it');
  const next = withText(object, text);
  return { operations: has(object, 'text') === has(next, 'text') && object.text === next.text
    ? [] : [{ op: 'putObject', page: pageId, id, object: next }], select: [id] };
}

/** Removes objects, every connector bound to a removed shape, and empty groups. */
export function removeEdit(document, pageId, ids) {
  const page = pageOf(document, pageId);
  const removed = expandGroups(page.objects, ids.filter(id => has(page.objects, id)));
  let changed = true;
  while (changed) {
    changed = false;
    for (const [id, object] of Object.entries(page.objects)) {
      if (removed.has(id)) continue;
      const bound = isConnector(object) && [object.from[0], object.to[0]].some(target => removed.has(target));
      const empty = object.kind === 'group' && object.members.every(member => removed.has(member));
      if (bound || empty) {
        removed.add(id);
        changed = true;
      }
    }
  }
  if (!removed.size) return { operations: [], select: [] };
  requireDiagram(!lockedInSelection(page, [...removed]), 'Unlock the selection and its connectors to delete it');
  const operations = [...removed].map(id => ({ op: 'removeObject', page: pageId, id }));
  for (const [id, object] of Object.entries(page.objects)) {
    if (object.kind === 'group' && !removed.has(id) && object.members.some(member => removed.has(member))) {
      requireDiagram(!lockedInSelection(page, [id]), 'Unlock the affected group to delete its members');
      operations.push({ op: 'putObject', page: pageId, id,
        object: { ...object, members: object.members.filter(member => !removed.has(member)) } });
    }
  }
  operations.push({ op: 'setOrder', page: pageId, order: page.order.filter(id => !removed.has(id)) });
  return { operations, select: [] };
}

export function inkEdit(document, pageId, points) {
  const page = pageOf(document, pageId);
  const cleaned = [];
  for (const point of points) {
    const next = point.map(roundUnits);
    const last = cleaned.at(-1);
    if (!last || last[0] !== next[0] || last[1] !== next[1]) cleaned.push(next);
  }
  if (!cleaned.length) return { operations: [], select: [] };
  const chunks = [];
  for (let i = 0; i < cleaned.length; i += limits.chunk) chunks.push(cleaned.slice(i, i + limits.chunk));
  const id = nextObjectId(page, 'k');
  return {
    operations: [
      { op: 'putObject', page: pageId, id, object: { kind: 'ink', chunks } },
      { op: 'setOrder', page: pageId, order: appendToOrder(page, [id]) },
    ],
    select: [id],
  };
}

export function setTitleEdit(document, title) {
  const metadata = Object.fromEntries(['tickets', 'description', 'extensions']
    .filter(key => has(document, key)).map(key => [key, document[key]]));
  const value = String(title).slice(0, limits.text).trim() || 'Untitled diagram';
  return { operations: value === document.title ? [] : [{ op: 'setMetadata', metadata: { ...metadata, title: value } }], select: [] };
}

export function createHistory() {
  return { undo: [], redo: [] };
}

/** Applies one committed edit and records its inverse; a host never applies an inverse to another revision. */
export function commitEdit(history, document, operations) {
  const result = applyTransaction(document, operations);
  history.undo.push(result.inverse);
  if (history.undo.length > historyLimit) history.undo.shift();
  history.redo.length = 0;
  return result.document;
}

function replay(from, to, document) {
  const operations = from.pop();
  if (!operations) return null;
  const result = applyTransaction(document, operations);
  to.push(result.inverse);
  return result.document;
}

export function undoEdit(history, document) {
  return replay(history.undo, history.redo, document);
}

export function redoEdit(history, document) {
  return replay(history.redo, history.undo, document);
}

export function objectLabel(object, id) {
  const label = [object.name, object.text].map(value => (value ?? '').trim()).find(Boolean);
  return label || `${objectKinds[object.kind]} ${id}`;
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

function endLabel(objects, end) {
  return typeof end[0] === 'string' ? objectLabel(objects[end[0]], end[0]) : `point ${end[0]}, ${end[1]}`;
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
  const shapesInOrder = order.map(id => ({
    id, kind: objects[id].kind, label: objectLabel(objects[id], id),
    connections: byShape.get(id) ?? [],
  }));
  const others = sorted.map(id => {
    const object = objects[id];
    const entry = { id, kind: object.kind, label: objectLabel(object, id), connections: [] };
    if (isConnector(object)) {
      entry.ends = [endLabel(objects, object.from), endLabel(objects, object.to)];
      if (routes.get(id)?.fallback) entry.routeFallback = true;
    }
    return entry;
  });
  return [...shapesInOrder, ...others];
}

export function describeEntry(entry) {
  const kind = objectKinds[entry.kind];
  const name = entry.label.startsWith(kind) ? entry.label : `${kind} ${entry.label}`;
  if (entry.ends) return `${name}, from ${entry.ends[0]} to ${entry.ends[1]}${entry.routeFallback ? ', obstacle route unavailable' : ''}`;
  if (!entry.connections.length) return name;
  const parts = entry.connections.map(connection => `${connection.direction} ${connection.other}${connection.label ? ` (${connection.label})` : ''}`);
  return `${name}, connected ${parts.join('; ')}`;
}

function styleAttributes(object, theme, kind) {
  const style = object.style ?? {};
  const attrs = {
    fill: kind === 'open' ? 'none' : style.fill ?? (kind === 'text' ? 'none' : theme.fill),
    stroke: kind === 'text' ? style.stroke ?? 'none' : style.stroke ?? theme.stroke,
    'stroke-width': String(style.strokeWidth ?? (kind === 'ink' ? 2 : 1)),
  };
  if (has(style, 'opacity')) attrs.opacity = String(style.opacity);
  if (style.dash === 'dashed') attrs['stroke-dasharray'] = '8 5';
  if (style.dash === 'dotted') attrs['stroke-dasharray'] = '2 4';
  if (kind === 'ink' || kind === 'open') {
    attrs['stroke-linecap'] = 'round';
    attrs['stroke-linejoin'] = 'round';
  }
  return attrs;
}

function pointList(points) {
  return points.map(point => `${roundUnits(point[0])},${roundUnits(point[1])}`).join(' ');
}

function labelElement(text, x, y, object, theme) {
  const size = object.style?.fontSize ?? 14;
  const lines = text.split('\n');
  return {
    tag: 'text',
    attrs: {
      x: String(roundUnits(x)), y: String(roundUnits(y - (lines.length - 1) * size * 0.6)),
      'text-anchor': 'middle', 'dominant-baseline': 'middle', 'font-size': String(size),
      'font-family': theme.fontFamily, fill: theme.text,
    },
    children: lines.map((line, index) => ({
      tag: 'tspan', attrs: { x: String(roundUnits(x)), dy: index ? String(roundUnits(size * 1.2)) : '0' }, text: line,
    })),
  };
}

function nodeShape(object) {
  const [x, y, width, height] = object.box;
  if (object.kind === 'ellipse') {
    return { tag: 'ellipse', attrs: { cx: String(roundUnits(x + width / 2)), cy: String(roundUnits(y + height / 2)), rx: String(roundUnits(width / 2)), ry: String(roundUnits(height / 2)) } };
  }
  if (object.kind === 'diamond') {
    return { tag: 'polygon', attrs: { points: pointList([[x + width / 2, y], [x + width, y + height / 2], [x + width / 2, y + height], [x, y + height / 2]]) } };
  }
  const attrs = { x: String(x), y: String(y), width: String(width), height: String(height) };
  if (object.kind === 'roundedRect') attrs.rx = String(roundUnits(Math.min(12, width / 4, height / 4)));
  return { tag: 'rect', attrs };
}

function arrowHead(points, object, theme) {
  const tip = points.at(-1);
  const before = points.findLast(point => point[0] !== tip[0] || point[1] !== tip[1]) ?? tip;
  const angle = Math.atan2(tip[1] - before[1], tip[0] - before[0]);
  const size = 10 + (object.style?.strokeWidth ?? 1) * 2;
  const wing = side => [tip[0] - size * Math.cos(angle + side * 0.45), tip[1] - size * Math.sin(angle + side * 0.45)];
  return { tag: 'polygon', attrs: { points: pointList([tip, wing(1), wing(-1)]), fill: object.style?.stroke ?? theme.stroke, stroke: 'none' } };
}

/**
 * Describes one page as plain element records `{tag, attrs, text?, children?}` in paint order.
 * Text is data, never markup. `interactive` adds transparent hit targets for thin strokes.
 */
export function sceneElements(page, theme = lightTheme, { interactive = false } = {}) {
  const routes = connectorRoutes(page);
  page = visibleDiagramPage(page);
  return page.order.flatMap(id => {
    const object = page.objects[id];
    const children = [];
    const attrs = { 'data-object-id': id };
    if (isNode(object)) {
      const shape = nodeShape(object);
      Object.assign(shape.attrs, styleAttributes(object, theme, object.kind === 'text' ? 'text' : 'shape'));
      if (object.kind === 'text' && interactive) shape.attrs.fill = 'transparent';
      if (object.kind !== 'text' || interactive) children.push(shape);
      const symbol = symbolOf(object);
      let labelOffset = 0;
      if (symbol) {
        const [x, y, width, height] = object.box;
        const size = Math.min(20, width / 4, height / 2);
        const left = object.text ? x + size / 3 : x + (width - size) / 2;
        children.push({ tag: 'path', attrs: {
          d: symbol.path, transform: `translate(${left} ${y + (height - size) / 2}) scale(${size / 20})`,
          fill: 'none', stroke: object.style?.stroke ?? theme.stroke, 'stroke-width': '1.5', 'stroke-linecap': 'round',
        } });
        labelOffset = size / 2;
      }
      if (object.text) {
        const [cx, cy] = center(object.box);
        children.push(labelElement(object.text, cx + labelOffset, cy, object, theme));
      }
    } else if (isConnector(object)) {
      const route = routes.get(id);
      const points = route?.points ?? connectorPoints(page.objects, object);
      if (interactive) children.push({ tag: 'polyline', attrs: { points: pointList(points), fill: 'none', stroke: 'transparent', 'stroke-width': '14', class: 'diagram-hit' } });
      const stroke = styleAttributes(object, theme, 'open');
      if (route?.fallback) {
        attrs['data-route-fallback'] = 'true';
        stroke['stroke-dasharray'] = '3 6';
        children.push({ tag: 'title', text: 'Obstacle route unavailable; showing the authored path' });
        const middle = Math.floor((points.length - 1) / 2);
        const [a, b] = [points[middle], points[middle + 1]];
        children.push(labelElement('!', (a[0] + b[0]) / 2, (a[1] + b[1]) / 2 + 12, object, theme));
      }
      children.push({ tag: 'polyline', attrs: { points: pointList(points), ...stroke } });
      const head = object.style?.arrowhead ?? (object.kind === 'arrow' ? 'end' : 'none');
      if (head === 'end') children.push(arrowHead(points, object, theme));
      if (object.text) {
        const middle = Math.floor((points.length - 1) / 2);
        const [a, b] = [points[middle], points[middle + 1]];
        children.push(labelElement(object.text, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2 - 12, object, theme));
      }
    } else if (object.kind === 'ink') {
      const points = object.chunks.flat();
      if (interactive) children.push({ tag: 'polyline', attrs: { points: pointList(points), fill: 'none', stroke: 'transparent', 'stroke-width': '14', class: 'diagram-hit' } });
      children.push(points.length === 1
        ? { tag: 'circle', attrs: { cx: String(points[0][0]), cy: String(points[0][1]), r: '1.5', fill: object.style?.stroke ?? theme.stroke } }
        : { tag: 'polyline', attrs: { points: pointList(points), ...styleAttributes(object, theme, 'ink'), fill: 'none' } });
    } else {
      return [];
    }
    return [{ tag: 'g', attrs, children }];
  });
}

function escapeXml(value) {
  return String(value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ud800-\udfff\ufffe\uffff]/gu, '\uFFFD')
    .replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
}

export function serializeElement(element) {
  const attrs = Object.entries(element.attrs ?? {}).map(([key, value]) => ` ${key}="${escapeXml(value)}"`).join('');
  const content = (element.text !== undefined ? escapeXml(element.text) : '')
    + (element.children ?? []).map(serializeElement).join('');
  return `<${element.tag}${attrs}>${content}</${element.tag}>`;
}

function svgFrame(page, padding) {
  const bounds = pageBounds(page) ?? [0, 0, 1, 1];
  return [bounds[0] - padding, bounds[1] - padding, bounds[2] - bounds[0] + padding * 2,
    bounds[3] - bounds[1] + padding * 2].map(value => Number(value.toFixed(2)));
}

function svgPageRecord(page, title, description, theme, [x, y, width, height]) {
  return {
    tag: 'svg',
    attrs: { xmlns: 'http://www.w3.org/2000/svg', viewBox: `${x} ${y} ${width} ${height}`, width: String(width), height: String(height), role: 'img' },
    children: [
      { tag: 'title', text: title },
      ...(description ? [{ tag: 'desc', text: description }] : []),
      { tag: 'rect', attrs: { x: String(x), y: String(y), width: String(width), height: String(height), fill: theme.background } },
      ...sceneElements(page, theme),
    ],
  };
}

function svgSource(root) {
  return `<?xml version="1.0" encoding="UTF-8"?>\n${serializeElement(root)}\n`;
}

/** A standalone SVG document for one page, with no scripts, links or external references. */
export function sceneSvg(document, pageId, { theme = lightTheme, padding = 20 } = {}) {
  const page = pageOf(document, pageId);
  return svgSource(svgPageRecord(page, document.title, page.description ?? document.description, theme, svgFrame(page, padding)));
}

export function scenePngPlan(document, pageId, { scale = 1, background = 'white' } = {}) {
  requireDiagram([0.5, 1, 2, 3].includes(scale), 'Choose a supported PNG scale.');
  requireDiagram(background === 'white' || background === 'transparent', 'Choose a supported PNG background.');
  const page = pageOf(document, pageId);
  const frame = svgFrame(page, 20);
  const width = Math.ceil(frame[2] * scale);
  const height = Math.ceil(frame[3] * scale);
  requireDiagram(width <= 4096 && height <= 4096 && width * height <= 8 * 1024 * 1024,
    'This page is too large for PNG at that scale. Choose a smaller scale or export SVG.');
  const theme = background === 'transparent' ? { ...lightTheme, background: 'none' } : lightTheme;
  return { width, height, svg: svgSource(svgPageRecord(page, document.title, page.description ?? document.description, theme, frame)) };
}

export function allPagesSvg(document, { theme = lightTheme, padding = 20 } = {}) {
  let width = 300;
  let height = 0;
  const children = [{ tag: 'title', text: document.title }];
  for (const id of document.pageOrder) {
    const page = document.pages[id];
    const record = svgPageRecord(page, page.name, page.description, theme, svgFrame(page, padding));
    width = Math.max(width, Number(record.attrs.width));
    children.push({
      tag: 'text', attrs: { x: String(padding), y: String(height + 22), fill: theme.text, 'font-family': theme.fontFamily },
      text: page.name,
    });
    record.attrs.y = String(height + 32);
    children.push(record);
    height += Number(record.attrs.height) + 32 + padding;
  }
  children.splice(1, 0, { tag: 'rect', attrs: { width: String(width), height: String(height), fill: theme.background } });
  return svgSource({
    tag: 'svg', attrs: { xmlns: 'http://www.w3.org/2000/svg', viewBox: `0 0 ${width} ${height}`, width: String(width), height: String(height), role: 'img' },
    children,
  });
}

export function diagramFileName(title, extension = '.ledger.json') {
  const stem = String(title).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  return `${stem || 'diagram'}${extension}`;
}
