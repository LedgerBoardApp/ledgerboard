import { has, limits, limitsV2, nodeKinds, requireDiagram, shapes, validateDiagram } from './diagram-document.mjs';
import { applyTransaction, pageMetadata } from './diagram-transaction.mjs';
import { lockedInSelection, lockedObject, objectLayer, parentGroups, rootGroup, shiftOrder, visibleDiagramPage } from './diagram-layers.mjs';
import { classicShapeRefs, resolveShape, shapeGeometryOf, shapeRef } from './diagram-packs.mjs';
import { diagramSymbol, diagramTemplatePage, symbolOptions } from './diagram-catalog.mjs';
import { boundsBox, boxCenter, defaultNodeSize, endPoint, facingPort, isConnector, isNode, nodeBounds, normalizeAngle, normalizeBox, objectRotation, pointsBounds, rotatePoint, roundUnits, transformPoint, unionBounds } from './diagram-geometry.mjs';
import { boundsOf, expandGroups, findFreeSpot, placeNode, withConnectorRoute } from './diagram-routing.mjs';
import { layoutText } from './diagram-render.mjs';
import { containerBounds, containerDefaults, containerFits, containerFrame, containerId, containerMembershipTarget, containerNamespace, containerOf, containerOperations, selectionRoot } from './diagram-containers.mjs';
import { diagramLayout } from './diagram-layout.mjs';
import { cleanDiagramConnectors, tidyDiagram } from './diagram-tidy.mjs';

// Pure edit builders for the diagram editor. Each returns `{operations, select}` for `commitEdit`;
// an edit of locked or hidden objects returns no operations and a `reason` (`locked` or `hidden`),
// text longer than `textLimit` is refused the same way with `too-long`, and programmer errors
// (unknown pages or objects, wrong kinds, invalid values) throw.

export const historyLimit = 200;

const routingNamespace = 'app.ledgerboard.routing';
const symbolNamespace = 'app.ledgerboard.symbol';
const idLetters = 'abcdefghijklmnopqrstuvwxyz';
const idCharacters = `${idLetters}0123456789`;
const clipError = 'The clipboard does not hold a diagram selection';
const connectorStyle = new Set(['arrowhead', 'arrowStart', 'arrowEnd', 'routing', 'labelPosition']);
const nodeStyle = new Set(['fill', 'cornerRadius', 'verticalAlign']);
const textStyle = new Set(['textColor', 'fontSize', 'fontFamily', 'fontWeight', 'fontStyle', 'textAlign']);
const routings = ['straight', 'elbow', 'curve'];
// Alignment modes: the bounds axis (0 = x, 1 = y) and the fraction along it.
const alignments = Object.freeze({
  left: [0, 0], center: [0, 0.5], right: [0, 1], top: [1, 0], middle: [1, 0.5], bottom: [1, 1],
});
const distributionAxes = Object.freeze({ horizontal: 0, x: 0, vertical: 1, y: 1 });
const arrangements = ['front', 'back', 'forward', 'backward'];
const directions = Object.freeze({ north: [0, -1], east: [1, 0], south: [0, 1], west: [-1, 0] });
// Quick-connect spacing matches `placeNode`.
const quickGap = [80, 60];
const quickClearance = 20;

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function same(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function pageOf(document, pageId) {
  requireDiagram(has(document.pages, pageId), `Unknown page ${pageId}`);
  return document.pages[pageId];
}

function objectOf(page, id) {
  requireDiagram(has(page.objects, id), `Unknown object ${id}`);
  return page.objects[id];
}

function put(page, id, object) {
  return { op: 'putObject', page, id, object };
}

function setOrder(page, order) {
  return { op: 'setOrder', page, order };
}

function noop(select, reason) {
  return reason ? { operations: [], select, reason } : { operations: [], select };
}

function changeOperations(pageId, changes) {
  return [...changes].map(([id, object]) => put(pageId, id, object));
}

function withFit(document, pageId, edit, force = [], skip = [], grow = true) {
  if (!edit.operations.length && !force.length) return edit;
  const page = pageOf(document, pageId);
  const existing = new Map();
  const operations = [...edit.operations];
  for (const [index, operation] of operations.entries()) {
    if (operation.op === 'putObject') existing.set(operation.id, index);
  }
  for (const operation of containerOperations(page, operations, { force, skip, grow })) {
    if (existing.has(operation.id)) operations[existing.get(operation.id)] = { ...operation, page: pageId };
    else operations.push({ ...operation, page: pageId });
  }
  return { ...edit, operations };
}

function orderedMembers(page, ids) {
  const members = new Set(ids);
  return [...page.order.filter(id => members.has(id)), ...[...members].filter(id => !page.order.includes(id))];
}

function groupChanges(page, pageId, changes) {
  const operations = [];
  for (const [id, members] of changes) {
    if (same(page.objects[id]?.members, members)) continue;
    operations.push(put(pageId, id, { ...page.objects[id], members }));
  }
  return operations;
}

function selectionUnits(page, ids) {
  const chosen = new Set(ids.filter(id => has(page.objects, id)).map(id => selectionRoot(page, id)));
  const parents = parentGroups(page);
  for (const id of chosen) {
    const seen = new Set([id]);
    for (let parent = parents.get(id); parent !== undefined && !seen.has(parent); parent = parents.get(parent)) {
      seen.add(parent);
      if (chosen.has(parent)) { chosen.delete(id); break; }
    }
  }
  return [...chosen];
}

function setMembership(page, pageId, ids, target) {
  const parents = parentGroups(page);
  const groups = new Map();
  const selected = new Set(ids);
  const members = (id, list) => {
    if (!groups.has(id)) groups.set(id, new Set(page.objects[id].members));
    const current = groups.get(id);
    for (const member of list) if (selected.has(member)) current.delete(member);
    return current;
  };
  for (const id of ids) {
    const parent = parents.get(id);
    if (parent !== undefined && parent !== target) members(parent, [id]);
  }
  if (target !== undefined) {
    const current = members(target, []);
    for (const id of ids) current.add(id);
  }
  const sorted = new Map();
  for (const [id, set] of groups) {
    const memberIds = [...page.order.filter(member => set.has(member)), ...[...set].filter(member => !page.order.includes(member))];
    sorted.set(id, memberIds);
  }
  return groupChanges(page, pageId, sorted);
}

function membershipReason(page, ids, target) {
  if (target !== undefined && !containerOf(page.objects[target])) return 'unknown-container';
  if (target !== undefined && (hiddenIds(page, [target, containerFrame(page, target)]).length
    || lockedObject(page, target) || lockedObject(page, containerFrame(page, target)))) {
    return hiddenIds(page, [target, containerFrame(page, target)]).length ? 'hidden' : 'locked';
  }
  for (const id of ids) {
    const parent = parentGroups(page).get(id);
    if (parent !== undefined && hiddenIds(page, [parent]).length) return 'hidden';
    if (id === target || (target !== undefined && expandGroups(page, [id]).has(target))) return 'container-cycle';
  }
  return undefined;
}

function containerCreation(pageId, take, id, object) {
  if (object.kind !== 'shape' || !resolveShape(object.shape)?.container) return [];
  object.style = { fill: 'none', ...object.style };
  const group = take('g');
  return [put(pageId, group, { kind: 'group', members: [id], extensions: {
    [containerNamespace]: { frame: id, fit: false, pad: containerDefaults.pad },
  } })];
}

function autoMembership(document, pageId, page, ids, operations) {
  const effective = { ...page, objects: { ...page.objects } };
  for (const operation of operations) {
    if (operation.op === 'putObject') effective.objects[operation.id] = operation.object;
  }
  const parents = parentGroups(page);
  const targets = new Map();
  for (const id of selectionUnits(effective, ids)) {
    const current = parents.get(id);
    const target = containerMembershipTarget(effective, id) ?? undefined;
    if (target === current) continue;
    if (current !== undefined && !containerOf(page.objects[current])) continue;
    if (target === undefined && current !== undefined && membershipReason(page, [id], current)) continue;
    targets.set(id, target);
  }
  const updates = new Map();
  for (const [id, target] of targets) {
    const current = parents.get(id);
    const group = (key) => {
      if (!updates.has(key)) updates.set(key, new Set(page.objects[key].members));
      return updates.get(key);
    };
    if (current !== undefined) group(current).delete(id);
    if (target !== undefined) group(target).add(id);
  }
  const result = [...operations];
  for (const [id, members] of updates) {
    result.push(put(pageId, id, { ...page.objects[id], members: orderedMembers(page, members) }));
  }
  return result;
}

function hiddenIds(page, ids) {
  const visible = visibleDiagramPage(page);
  return visible === page ? [] : ids.filter(id => has(page.objects, id) && !has(visible.objects, id));
}

/**
 * Why an edit of `ids` must not run: `locked` when an object, its group or its layer is locked (with
 * `deep`, also any member of a selected group), `hidden` when an object is on a hidden layer, else undefined.
 */
export function editBlocker(page, ids, { deep = true } = {}) {
  if (deep ? lockedInSelection(page, ids) : ids.some(id => lockedObject(page, id))) return 'locked';
  return hiddenIds(page, ids).length ? 'hidden' : undefined;
}

/** A uniformly random index below `length` (at most 256): bytes that would favour low indexes are discarded. */
function randomIndex(length) {
  const source = globalThis.crypto;
  if (!source?.getRandomValues) return Math.floor(Math.random() * length);
  const limit = 256 - (256 % length);
  const byte = new Uint8Array(1);
  do source.getRandomValues(byte); while (byte[0] >= limit);
  return byte[0] % length;
}

/**
 * A fresh object ID of 8 characters, `[a-z][a-z0-9]{7}`. `random` is an optional source of numbers in
 * `[0, 1)` for deterministic callers; otherwise Web Crypto picks each character.
 */
export function newObjectId(page, { random, taken } = {}) {
  for (let attempt = 0; attempt < 32; attempt++) {
    let id = '';
    for (let index = 0; index < 8; index++) {
      const alphabet = index ? idCharacters : idLetters;
      const pick = random ? Math.min(alphabet.length - 1, Math.floor(random() * alphabet.length)) : randomIndex(alphabet.length);
      id += alphabet[pick];
    }
    if (!has(page.objects, id) && !taken?.has(id)) return id;
  }
  throw new Error('Could not allocate a new object ID');
}

/** The first free readable ID with `prefix`, as version 1 documents use. */
export function nextObjectId(page, prefix) {
  let index = 1;
  while (has(page.objects, `${prefix}${index}`)) index++;
  return `${prefix}${index}`;
}

/** Allocates the IDs of one edit: readable prefixes for version 1 documents unless `random` is given. */
function idAllocator(document, page, random) {
  const taken = new Set();
  return prefix => {
    let id;
    if (document.version === 1 && !random) {
      let index = 1;
      while (has(page.objects, `${prefix}${index}`) || taken.has(`${prefix}${index}`)) index++;
      id = `${prefix}${index}`;
    } else {
      id = newObjectId(page, { random, taken });
    }
    taken.add(id);
    return id;
  };
}

function prefixFor(object) {
  if (object.kind === 'text') return 't';
  if (isConnector(object)) return 'e';
  if (object.kind === 'ink') return 'k';
  return object.kind === 'group' ? 'g' : 'n';
}

/** The longest text (UTF-16 code units) a label, title or name can hold in `document`'s version. */
export function textLimit(document) {
  return (document?.version >= 2 ? limitsV2 : limits).text;
}

// Labels are stored as typed, so non-blank text must fit whole; blank text clears the label.
function tooLong(document, text) {
  return typeof text === 'string' && text.length > textLimit(document) && text.trim() !== '';
}

function withText(object, text) {
  const next = { ...object };
  const value = typeof text === 'string' ? text : '';
  if (value.trim()) next.text = value;
  else delete next.text;
  return next;
}

function withoutExtension(object, key) {
  if (object.extensions?.[key] === undefined) return object;
  const extensions = { ...object.extensions };
  delete extensions[key];
  const next = { ...object };
  if (Object.keys(extensions).length) next.extensions = extensions;
  else delete next.extensions;
  return next;
}

function withStyle(object, style) {
  const next = { ...object };
  if (Object.keys(style).length) next.style = style;
  else delete next.style;
  return next;
}

/** Validates one object for the document version beside stand-in shapes `s` and `t`; errors name the field. */
function checkObject(version, object) {
  const stand = { kind: 'rect', box: [0, 0, 1, 1] };
  try {
    validateDiagram({
      version, id: 'probe', title: '', tickets: [], pageOrder: ['p'],
      pages: { p: { name: 'p', objects: { s: stand, t: stand, o: object }, order: ['s', 't', 'o'] } },
    });
  } catch (error) {
    throw new Error(error.message.replace('pages.p.objects.o.', ''));
  }
}

/** Validates style values for the document version; errors name the offending key as `style.key`. */
function checkStyle(version, style) {
  checkObject(version, { kind: 'ink', chunks: [[[0, 0]]], style });
}

/** Validates a connector's ends (ports, anchors and points) for the document version. */
function checkEnds(version, { kind, from, to }) {
  const end = (value, stand) => (typeof value[0] === 'string' ? [stand, value[1]] : value);
  checkObject(version, { kind, from: end(from, 's'), to: end(to, 't') });
}

/** A style patch with numbers in 0.01 steps; `null` (or undefined) values remove a key. */
function stylePatch(document, patch) {
  requireDiagram(isRecord(patch), 'style: expected an object');
  const values = Object.fromEntries(Object.entries(patch)
    .map(([key, value]) => [key, typeof value === 'number' ? Math.round(value * 100) / 100 : value ?? null]));
  checkStyle(document.version, Object.fromEntries(Object.entries(values).filter(([, value]) => value !== null)));
  return values;
}

/** A validated style for a new object, or undefined when empty. */
function newStyle(document, style) {
  if (style === undefined) return undefined;
  const values = Object.fromEntries(Object.entries(stylePatch(document, style)).filter(([, value]) => value !== null));
  return Object.keys(values).length ? values : undefined;
}

function styleApplies(object, key) {
  if (isConnector(object)) return !nodeStyle.has(key);
  if (isNode(object)) return !connectorStyle.has(key);
  return object.kind === 'ink' && !connectorStyle.has(key) && !nodeStyle.has(key) && !textStyle.has(key);
}

function restyled(object, patch) {
  const keys = Object.keys(patch).filter(key => styleApplies(object, key));
  if (!keys.length) return object;
  const style = { ...object.style };
  // The legacy `arrowhead` cannot coexist meaningfully with explicit heads: translate it first.
  if (has(style, 'arrowhead') && (keys.includes('arrowStart') || keys.includes('arrowEnd'))) {
    const head = style.arrowhead === 'end' ? 'triangle' : 'none';
    if (head !== (object.kind === 'arrow' ? 'triangle' : 'none')) style.arrowEnd = head;
    delete style.arrowhead;
  }
  for (const key of keys) {
    if (patch[key] === null) delete style[key];
    else style[key] = patch[key];
  }
  const next = withStyle(object, style);
  return keys.includes('routing') ? withoutExtension(next, routingNamespace) : next;
}

/**
 * Sets (or with `null` removes) style keys on the objects and the leaves of the groups in `ids`. Keys
 * that do not apply to a kind are skipped: connector keys on shapes, `fill`, `cornerRadius` and
 * `verticalAlign` on connectors, and text keys on pen strokes. Values are validated for the version.
 */
export function styleEdit(document, pageId, ids, patch) {
  const page = pageOf(document, pageId);
  const values = stylePatch(document, patch);
  const select = [...ids];
  const blocker = editBlocker(page, ids);
  if (blocker) return noop(select, blocker);
  const targets = new Set();
  for (const id of ids) {
    const frame = containerFrame(page, id);
    if (frame && containerOf(page.objects[id])) targets.add(frame);
    else for (const member of expandGroups(page, [id])) targets.add(member);
  }
  const operations = [];
  for (const id of page.order) {
    if (!targets.has(id)) continue;
    const next = restyled(page.objects[id], values);
    if (!same(next, page.objects[id])) operations.push(put(pageId, id, next));
  }
  return { operations, select };
}

function freePoints(object) {
  if (isNode(object)) return [object.box.slice(0, 2), [object.box[0] + object.box[2], object.box[1] + object.box[3]]];
  if (object.kind === 'ink') return object.chunks.flat();
  if (!isConnector(object)) return [];
  return [...[object.from, object.to].filter(end => typeof end[0] !== 'string'), ...(object.bends ?? [])];
}

function mapPoints(object, map) {
  if (object.kind === 'ink') return { ...object, chunks: object.chunks.map(chunk => chunk.map(map)) };
  const next = { ...object };
  for (const key of ['from', 'to']) {
    if (typeof object[key][0] !== 'string') next[key] = map(object[key]);
  }
  if (object.bends) next.bends = object.bends.map(map);
  return next;
}

/**
 * Applies `node` to the selected nodes and `point` to selected free geometry (free connector ends,
 * bends, ink). An unselected connector whose two ends are both on selected nodes carries its bends
 * along, so routed paths keep their shape. Returns the changed objects by ID, in paint order.
 */
function transformSelection(page, ids, point, node) {
  const moving = expandGroups(page, ids);
  const changes = new Map();
  for (const id of page.order) {
    const object = page.objects[id];
    let next;
    if (moving.has(id)) {
      if (isNode(object)) next = node(object);
      else if (object.kind !== 'group') next = mapPoints(object, point);
    } else if (isConnector(object) && object.bends && moving.has(object.from[0]) && moving.has(object.to[0])) {
      next = { ...object, bends: object.bends.map(point) };
    }
    if (next && !same(next, object)) changes.set(id, next);
  }
  return changes;
}

/** Limits a move so every moved coordinate stays within the document's coordinate range. */
function clampDelta(page, ids, dx, dy) {
  const bounds = unionBounds([...expandGroups(page, ids)].map(id => pointsBounds(freePoints(page.objects[id]))));
  if (!bounds) return [0, 0];
  return [
    roundUnits(Math.min(limits.coordinate - bounds[2], Math.max(-limits.coordinate - bounds[0], Number(dx) || 0))),
    roundUnits(Math.min(limits.coordinate - bounds[3], Math.max(-limits.coordinate - bounds[1], Number(dy) || 0))),
  ];
}

function translate(page, ids, dx, dy) {
  const shift = ([x, y]) => [roundUnits(x + dx), roundUnits(y + dy)];
  return transformSelection(page, ids, shift, object => ({ ...object, box: [...shift(object.box), object.box[2], object.box[3]] }));
}

/**
 * Moves nodes, ink and free connector geometry by `dx`, `dy` (or one `[dx, dy]` argument); groups move
 * as a unit and bound connector ends follow their shapes. Unchanged objects produce no operations.
 */
export function moveEdit(document, pageId, ids, dx, dy, options = {}) {
  if (dy && typeof dy === 'object' && !Array.isArray(dy)) { options = dy; dy = undefined; }
  if (Array.isArray(dx)) [dx, dy] = dx;
  const membership = options.membership !== false;
  const page = pageOf(document, pageId);
  const select = [...ids];
  const blocker = editBlocker(page, ids);
  if (blocker) return noop(select, blocker);
  const moving = [...new Set(ids.map(id => containerFrame(page, id) === id ? containerId(page, id) : id))];
  const [x, y] = clampDelta(page, moving, dx, dy);
  if (!x && !y) return noop(select);
  let operations = changeOperations(pageId, translate(page, moving, x, y));
  if (membership) operations = autoMembership(document, pageId, page, moving, operations);
  const skip = moving.filter(id => containerOf(page.objects[id]));
  return withFit(document, pageId, { operations, select }, [], skip, membership);
}

/**
 * Resizes one node to `box`, or maps a selection (groups included) from its bounds box — or `from` —
 * onto `box`: node centres and free geometry scale, rotations are kept. A single non-node ID throws.
 */
export function resizeEdit(document, pageId, ids, box, { from } = {}) {
  const page = pageOf(document, pageId);
  const list = typeof ids === 'string' ? [ids] : [...ids];
  if (typeof ids === 'string') {
    const object = objectOf(page, ids);
    requireDiagram(isNode(object) || object.kind === 'group', `${ids} cannot be resized`);
  }
  const select = [...list];
  const blocker = editBlocker(page, list);
  if (blocker) return noop(select, blocker);
  const target = normalizeBox(box);
  if (list.length === 1) {
    const id = list[0];
    const owner = containerId(page, id);
    if (owner) {
      const frame = containerFrame(page, owner);
      const object = page.objects[frame];
      const operations = same(object.box, target) ? [] : [put(pageId, frame, { ...object, box: target })];
      const group = page.objects[owner];
      if (operations.length && containerFits(group)) {
        operations.push(put(pageId, owner, { ...group, extensions: {
          ...group.extensions, [containerNamespace]: { ...containerOf(group), fit: false },
        } }));
      }
      return withFit(document, pageId, { operations, select });
    }
  }
  if (list.length === 1 && isNode(page.objects[list[0]])) {
    const object = page.objects[list[0]];
    return withFit(document, pageId, { operations: same(object.box, target) ? [] : [put(pageId, list[0], { ...object, box: target })], select });
  }
  const bounds = boundsOf(page, list);
  const source = from ?? (bounds && boundsBox(bounds));
  if (!source) return noop(select);
  const sx = source[2] ? target[2] / source[2] : 1;
  const sy = source[3] ? target[3] / source[3] : 1;
  const node = object => {
    // A rotated box scales along its own axes by the stretch the page-space scale gives them.
    const radians = objectRotation(object) * Math.PI / 180;
    const cos = Math.cos(radians);
    const sin = Math.sin(radians);
    const width = object.box[2] * Math.hypot(sx * cos, sy * sin);
    const height = object.box[3] * Math.hypot(sx * sin, sy * cos);
    const [cx, cy] = transformPoint(boxCenter(object.box), source, target);
    return { ...object, box: normalizeBox([cx - width / 2, cy - height / 2, width, height]) };
  };
  return withFit(document, pageId, { operations: changeOperations(pageId, transformSelection(page, list, point => transformPoint(point, source, target), node)), select });
}

function withRotation(object, degrees) {
  const next = { ...object, rotation: normalizeAngle(degrees) };
  if (!next.rotation) delete next.rotation;
  return next;
}

/**
 * Sets the rotation of the nodes in `ids` (groups included) to `degrees`, or with `relative` turns the
 * whole selection by `degrees` around its centre. Rotation needs a version 2 document.
 */
export function rotateEdit(document, pageId, ids, degrees, { relative = false } = {}) {
  requireDiagram(document.version >= 2, 'Rotation needs a version 2 diagram');
  const page = pageOf(document, pageId);
  const select = [...ids];
  const blocker = editBlocker(page, ids);
  if (blocker) return noop(select, blocker);
  if (!relative) {
    const single = ids.length === 1 ? containerFrame(page, ids[0]) : undefined;
    if (single) {
      const frame = page.objects[single];
      const next = withRotation(frame, degrees);
      const owner = containerId(page, ids[0]);
      const group = page.objects[owner];
      const operations = same(next, frame) ? [] : [put(pageId, single, next)];
      if (operations.length && containerFits(group)) {
        operations.push(put(pageId, owner, { ...group, extensions: {
          ...group.extensions, [containerNamespace]: { ...containerOf(group), fit: false },
        } }));
      }
      return withFit(document, pageId, { operations, select });
    }
    return withFit(document, pageId, { operations: changeOperations(pageId, transformSelection(page, ids, point => point, object => withRotation(object, degrees))), select });
  }
  const bounds = boundsOf(page, ids);
  if (!bounds || !normalizeAngle(degrees)) return noop(select);
  const center = boxCenter(boundsBox(bounds));
  const spin = point => rotatePoint(point, center, degrees).map(roundUnits);
  const node = object => {
    const [cx, cy] = rotatePoint(boxCenter(object.box), center, degrees);
    const [, , width, height] = object.box;
    return withRotation({ ...object, box: normalizeBox([cx - width / 2, cy - height / 2, width, height]) },
      objectRotation(object) + degrees);
  };
  return withFit(document, pageId, { operations: changeOperations(pageId, transformSelection(page, ids, spin, node)), select });
}

/** Selection units that a translation can move, with their page bounds. */
function movableItems(page, ids) {
  const movable = object => object.kind === 'group' || freePoints(object).length > 0;
  return [...new Set(ids)].filter(id => has(page.objects, id) && movable(page.objects[id]))
    .map(id => [id, boundsOf(page, [id])]).filter(([, bounds]) => bounds);
}

function translateEach(page, moves) {
  const changes = new Map();
  for (const [id, dx, dy] of moves) {
    const [x, y] = clampDelta(page, [id], dx, dy);
    if (!x && !y) continue;
    for (const [key, object] of translate(page, [id], x, y)) changes.set(key, object);
  }
  return changes;
}

/**
 * Aligns each selection unit (object or group) to the selection's bounds: `left`, `center`, `right`
 * (horizontal) or `top`, `middle`, `bottom` (vertical). Needs at least two movable units.
 */
export function alignEdit(document, pageId, ids, mode) {
  requireDiagram(has(alignments, mode), `Unknown alignment ${mode}`);
  const page = pageOf(document, pageId);
  const select = [...ids];
  const blocker = editBlocker(page, ids);
  if (blocker) return noop(select, blocker);
  const items = movableItems(page, ids);
  if (items.length < 2) return noop(select);
  const [axis, fraction] = alignments[mode];
  const edge = bounds => bounds[axis] + (bounds[axis + 2] - bounds[axis]) * fraction;
  const reference = edge(unionBounds(items.map(([, bounds]) => bounds)));
  const moves = items.map(([id, bounds]) => {
    const delta = reference - edge(bounds);
    return axis ? [id, 0, delta] : [id, delta, 0];
  });
  return withFit(document, pageId, { operations: changeOperations(pageId, translateEach(page, moves)), select });
}

/**
 * Spaces three or more selection units evenly along `horizontal` (`x`) or `vertical` (`y`): the first
 * and last units (by centre) stay, and the gaps between neighbours become equal.
 */
export function distributeEdit(document, pageId, ids, axis) {
  requireDiagram(has(distributionAxes, axis), `Unknown distribution axis ${axis}`);
  const page = pageOf(document, pageId);
  const select = [...ids];
  const blocker = editBlocker(page, ids);
  if (blocker) return noop(select, blocker);
  const items = movableItems(page, ids);
  if (items.length < 3) return noop(select);
  const at = distributionAxes[axis];
  items.sort((a, b) => (a[1][at] + a[1][at + 2]) - (b[1][at] + b[1][at + 2]));
  const size = bounds => bounds[at + 2] - bounds[at];
  const first = items[0][1];
  const last = items.at(-1)[1];
  const gap = (last[at + 2] - first[at] - items.reduce((sum, [, bounds]) => sum + size(bounds), 0)) / (items.length - 1);
  let cursor = first[at + 2] + gap;
  const moves = items.slice(1, -1).map(([id, bounds]) => {
    const delta = cursor - bounds[at];
    cursor += size(bounds) + gap;
    return at ? [id, 0, delta] : [id, delta, 0];
  });
  return withFit(document, pageId, { operations: changeOperations(pageId, translateEach(page, moves)), select });
}

/** Lays out a selection, or the page when empty; the complete proposal is one undoable transaction. */
export function layoutEdit(document, pageId, ids = [], options = {}) {
  return diagramLayout(document, pageId, ids, options);
}

/** Tidy selected nodes, or the page when empty; a single undo step, with no entry for a no-op. */
export function tidyEdit(document, pageId, ids = [], options = {}) {
  return tidyDiagram(document, pageId, ids, options);
}

/** Clean selected connectors or those incident to selected nodes; an empty selection cleans the page. */
export function cleanConnectorsEdit(document, pageId, ids = [], options = {}) {
  return cleanDiagramConnectors(document, pageId, ids, options);
}

/**
 * Groups the selection. IDs that share one parent group form a nested group inside it; otherwise their
 * outermost groups are grouped. Needs two or more units; selects the new group.
 */
export function groupEdit(document, pageId, ids, { random } = {}) {
  const page = pageOf(document, pageId);
  const select = [...ids];
  const present = [...new Set(ids)].filter(id => has(page.objects, id));
  const blocker = editBlocker(page, present, { deep: false });
  if (blocker) return noop(select, blocker);
  const parents = parentGroups(page);
  const units = [...new Set(present.map(id => containerFrame(page, id) === id ? containerId(page, id) : id))];
  const parent = parents.get(units[0]);
  const shared = units.every(id => parents.get(id) === parent);
  const members = shared ? units : [...new Set(present.map(id => rootGroup(page, id) === id || containerId(page, rootGroup(page, id)) ? id : rootGroup(page, id)))];
  if (members.length < 2) return noop(select);
  const rank = new Map(page.order.map((id, index) => [id, index]));
  members.sort((a, b) => rank.get(a) - rank.get(b));
  const id = idAllocator(document, page, random)('g');
  const operations = [put(pageId, id, { kind: 'group', members })];
  if (shared && parent !== undefined) {
    const outer = page.objects[parent];
    const grouped = new Set(members);
    const position = outer.members.findIndex(member => grouped.has(member));
    const kept = outer.members.filter(member => !grouped.has(member));
    kept.splice(position, 0, id);
    operations.push(put(pageId, parent, { ...outer, members: kept }));
  }
  operations.push(setOrder(pageId, [...page.order, id]));
  return withFit(document, pageId, { operations, select: [id] });
}

/** Wraps a selection in a real frame and group; `exact` keeps scoped members instead of lifting ordinary groups. */
export function wrapContainerEdit(document, pageId, ids, { random, pad = containerDefaults.pad, exact = false, allocate } = {}) {
  requireDiagram(document.version >= 2, 'Containers need a version 2 diagram');
  requireDiagram(Number.isFinite(pad) && pad >= 0 && pad <= 500 && Number(pad.toFixed(2)) === pad,
    'Container padding must be from 0 to 500 in increments of 0.01');
  const page = pageOf(document, pageId);
  const select = [...ids];
  const units = exact ? [...new Set(ids)] : selectionUnits(page, ids);
  if (!units.length) return noop(select);
  const blocker = editBlocker(page, units);
  if (blocker) return noop(select, blocker);
  const bounds = containerBounds(page, units);
  if (!bounds) return noop(select);
  const parents = parentGroups(page);
  const parent = parents.get(units[0]);
  const shared = units.every(id => parents.get(id) === parent);
  const take = allocate ?? idAllocator(document, page, random);
  const frame = take('n');
  const id = take('g');
  const box = [bounds[0] - pad, bounds[1] - pad - containerDefaults.header,
    bounds[2] - bounds[0] + 2 * pad, bounds[3] - bounds[1] + 2 * pad + containerDefaults.header];
  const node = { kind: 'shape', shape: 'basic.frame', box: normalizeBox(box), style: { fill: 'none' } };
  const group = { kind: 'group', members: [frame, ...orderedMembers(page, units)], extensions: { [containerNamespace]: { frame, fit: true, pad } } };
  const operations = [put(pageId, frame, node), put(pageId, id, group)];
  const changed = new Map();
  for (const member of units) {
    const old = parents.get(member);
    if (old !== undefined && old !== (shared ? parent : undefined)) {
      if (!changed.has(old)) changed.set(old, new Set(page.objects[old].members));
      changed.get(old).delete(member);
    }
  }
  if (shared && parent !== undefined) {
    if (!changed.has(parent)) changed.set(parent, new Set(page.objects[parent].members));
    const set = changed.get(parent);
    for (const member of units) set.delete(member);
    set.add(id);
  }
  for (const [old, members] of changed) {
    const order = orderedMembers(page, members);
    if (shared && old === parent) {
      order.splice(order.indexOf(id), 1);
      const position = page.objects[old].members.findIndex(member => units.includes(member));
      order.splice(Math.max(0, position), 0, id);
    }
    operations.push(put(pageId, old, { ...page.objects[old], members: order }));
  }
  const at = Math.min(...units.map(member => page.order.indexOf(member)).filter(index => index >= 0));
  const order = [...page.order];
  order.splice(Math.max(0, at), 0, frame);
  order.push(id);
  operations.push(setOrder(pageId, order));
  return withFit(document, pageId, { operations, select: [id] }, [id]);
}

/** Explicit keyboard/panel equivalent of dropping `ids` into `target`. */
export function moveIntoContainerEdit(document, pageId, ids, target, { exact = false } = {}) {
  const page = pageOf(document, pageId);
  const select = [...ids];
  if (target === undefined) return noop(select, 'unknown-container');
  const units = exact ? [...new Set(ids)] : selectionUnits(page, ids);
  if (!units.length) return noop(select);
  const blocker = editBlocker(page, units);
  if (blocker) return noop(select, blocker);
  const reason = membershipReason(page, units, target);
  if (reason) return noop(select, reason);
  const operations = setMembership(page, pageId, units, target);
  return withFit(document, pageId, { operations, select });
}

/** Removes selection units from their direct containers, leaving their contents and frames intact. */
export function removeFromContainerEdit(document, pageId, ids) {
  const page = pageOf(document, pageId);
  const select = [...ids];
  const units = selectionUnits(page, ids);
  const parents = parentGroups(page);
  const targets = units.filter(id => containerOf(page.objects[parents.get(id)]));
  if (!targets.length) return noop(select);
  const blocker = editBlocker(page, targets);
  if (blocker) return noop(select, blocker);
  const reason = membershipReason(page, targets);
  if (reason) return noop(select, reason);
  return withFit(document, pageId, { operations: setMembership(page, pageId, targets), select });
}

/** Enables or disables automatic fitting; enabling it immediately fits in the same undo step. */
export function setContainerFitEdit(document, pageId, id, fit = true) {
  requireDiagram(typeof fit === 'boolean', 'Fit to contents must be a boolean');
  const page = pageOf(document, pageId);
  const owner = containerId(page, id);
  if (!owner) return noop([id], 'unknown-container');
  const group = page.objects[owner];
  const blocker = editBlocker(page, [owner], { deep: false })
    ?? (lockedObject(page, containerFrame(page, owner)) ? 'locked' : undefined);
  if (blocker) return noop([id], blocker);
  const data = containerOf(group);
  const operations = data.fit === fit ? [] : [put(pageId, owner, { ...group, extensions: {
    ...group.extensions, [containerNamespace]: { ...data, fit },
  } })];
  return withFit(document, pageId, { operations, select: [id] }, fit ? [owner] : []);
}

/** Dissolves the groups in `ids`; their members join any enclosing group. Selects the freed members. */
export function ungroupEdit(document, pageId, ids) {
  const page = pageOf(document, pageId);
  const groups = [...new Set(ids)].filter(id => has(page.objects, id) && page.objects[id].kind === 'group');
  if (!groups.length) return noop([...ids]);
  const blocker = editBlocker(page, groups, { deep: false });
  if (blocker) return noop([...ids], blocker);
  const parentOf = new Map(parentGroups(page));
  const membersOf = new Map();
  const removed = new Set();
  const freed = new Set();
  for (const group of groups) {
    const members = membersOf.get(group) ?? page.objects[group].members;
    const parent = parentOf.get(group);
    if (parent !== undefined) {
      const list = membersOf.get(parent) ?? page.objects[parent].members;
      const at = list.indexOf(group);
      membersOf.set(parent, [...list.slice(0, at), ...members, ...list.slice(at + 1)]);
    }
    for (const member of members) {
      if (parent === undefined) parentOf.delete(member);
      else parentOf.set(member, parent);
    }
    membersOf.delete(group);
    removed.add(group);
    members.forEach(member => freed.add(member));
  }
  const operations = [...removed].map(id => ({ op: 'removeObject', page: pageId, id }));
  for (const [id, members] of membersOf) operations.push(put(pageId, id, { ...page.objects[id], members }));
  operations.push(setOrder(pageId, page.order.filter(id => !removed.has(id))));
  return withFit(document, pageId, { operations, select: [...freed].filter(id => !removed.has(id)) });
}

/**
 * Moves each selected object one step in paint order past the next object it can overlap: one on the
 * same layer that is not a group (groups have no paint order). Selected objects never pass each other.
 */
function stepOrder(page, moving, step) {
  const order = [...page.order];
  const layerOf = id => objectLayer(page, page.objects[id]).id;
  for (let index = step > 0 ? order.length - 1 : 0; index >= 0 && index < order.length; index -= step) {
    const id = order[index];
    if (!moving.has(id)) continue;
    let target = -1;
    for (let scan = index + step; scan >= 0 && scan < order.length; scan += step) {
      const other = order[scan];
      if (moving.has(other)) break;
      if (page.objects[other].kind !== 'group' && layerOf(other) === layerOf(id)) {
        target = scan;
        break;
      }
    }
    if (target < 0) continue;
    order.splice(index, 1);
    order.splice(target, 0, id);
  }
  return order;
}

/** Changes paint order: `front`, `back`, `forward` or `backward`; groups move with their members. */
export function arrangeEdit(document, pageId, ids, action) {
  requireDiagram(arrangements.includes(action), `Unknown arrangement ${action}`);
  const page = pageOf(document, pageId);
  const select = [...ids];
  const blocker = editBlocker(page, ids);
  if (blocker) return noop(select, blocker);
  const moving = expandGroups(page, ids);
  let order;
  if (action === 'front' || action === 'back') {
    const block = page.order.filter(id => moving.has(id));
    const rest = page.order.filter(id => !moving.has(id));
    order = action === 'front' ? [...rest, ...block] : [...block, ...rest];
  } else {
    order = stepOrder(page, moving, action === 'forward' ? 1 : -1);
  }
  return { operations: same(order, page.order) ? [] : [setOrder(pageId, order)], select };
}

/**
 * Locks the objects in `ids`, or unlocks them together with their groups and members so the whole
 * selection becomes editable. Layer locks are separate. Needs a version 2 document.
 */
export function lockEdit(document, pageId, ids, locked = true) {
  requireDiagram(document.version >= 2, 'Locking objects needs a version 2 diagram');
  const page = pageOf(document, pageId);
  const select = [...ids];
  if (hiddenIds(page, ids).length) return noop(select, 'hidden');
  const targets = locked ? new Set(ids) : expandGroups(page, ids);
  if (!locked) {
    const parents = parentGroups(page);
    for (const id of [...targets]) {
      for (let parent = parents.get(id); parent !== undefined && !targets.has(parent); parent = parents.get(parent)) targets.add(parent);
    }
  }
  const operations = [];
  for (const id of page.order) {
    const object = page.objects[id];
    if (!targets.has(id) || (object.locked === true) === locked) continue;
    const next = { ...object };
    if (locked) next.locked = true;
    else delete next.locked;
    operations.push(put(pageId, id, next));
  }
  return { operations, select };
}

/**
 * The clipboard text for the visible objects in `ids`: a versioned JSON payload with the selected
 * objects, their group members and the connectors between them. Ends bound to shapes outside the
 * selection become free points, so the payload is self-contained. Null when nothing is copied.
 */
export function copyPayload(document, pageId, ids) {
  const page = pageOf(document, pageId);
  const visible = visibleDiagramPage(page);
  const chosen = expandGroups(page, ids.filter(id => has(visible.objects, id))
    .map(id => containerFrame(page, id) === id ? containerId(page, id) : id));
  for (const id of visible.order) {
    const object = page.objects[id];
    if (isConnector(object) && chosen.has(object.from[0]) && chosen.has(object.to[0])) chosen.add(id);
  }
  if (!chosen.size) return null;
  const order = page.order.filter(id => chosen.has(id));
  const objects = {};
  for (const id of order) {
    let object = page.objects[id];
    if (isConnector(object)) {
      const ends = {};
      for (const [key, other] of [['from', 'to'], ['to', 'from']]) {
        const end = object[key];
        if (typeof end[0] === 'string' && !chosen.has(end[0])) ends[key] = endPoint(page.objects, end, object[other]);
      }
      object = { ...object, ...ends };
    }
    objects[id] = object;
  }
  return JSON.stringify({ ledgerdraw: 'clip', v: 1, objects, order });
}

function readClip(payload) {
  if (typeof payload !== 'string') return payload;
  try {
    return JSON.parse(payload);
  } catch {
    return undefined;
  }
}

function centredBox([x, y], [width, height]) {
  return normalizeBox([x - width / 2, y - height / 2, width, height]);
}

/**
 * Pastes clipboard text: a `copyPayload` selection gets fresh IDs (connectors and groups inside it stay
 * connected), loses `locked`, and moves by `offset` or centres on `at`; other text becomes a text
 * object. Selects the pasted top-level objects.
 */
export function pasteEdit(document, pageId, payload, { offset = [0, 0], at, random } = {}) {
  const page = pageOf(document, pageId);
  const clip = readClip(payload);
  if (clip?.ledgerdraw !== 'clip') {
    if (typeof payload !== 'string' || !payload.trim()) return noop([]);
    return addNodeEdit(document, pageId, { kind: 'text', text: payload, box: at && centredBox(at, [defaultNodeSize.width, defaultNodeSize.height]), random });
  }
  requireDiagram(clip.v === 1 && isRecord(clip.objects) && Array.isArray(clip.order)
    && clip.order.length === Object.keys(clip.objects).length, clipError);
  const take = idAllocator(document, page, random);
  const ids = new Map();
  for (const id of clip.order) {
    requireDiagram(typeof id === 'string' && has(clip.objects, id) && isRecord(clip.objects[id]) && !ids.has(id), clipError);
    ids.set(id, take(prefixFor(clip.objects[id])));
  }
  const rename = value => ids.get(value) ?? value;
  const objects = {};
  for (const [id, fresh] of ids) {
    const object = structuredClone(clip.objects[id]);
    delete object.locked;
    for (const key of ['from', 'to']) {
      if (Array.isArray(object[key]) && typeof object[key][0] === 'string') object[key] = [rename(object[key][0]), object[key][1]];
    }
    if (Array.isArray(object.members)) object.members = object.members.map(rename);
    const data = containerOf(object);
    if (data) object.extensions = { ...object.extensions, [containerNamespace]: { ...data, frame: rename(data.frame) } };
    objects[fresh] = object;
  }
  const order = [...ids.values()];
  const probe = { name: 'clip', objects, order };
  try {
    validateDiagram({ version: document.version, id: 'probe', title: '', tickets: [], pages: { clip: probe }, pageOrder: ['clip'] });
  } catch (error) {
    throw new Error(`${clipError}: ${error.message.replace('pages.clip.', '')}`);
  }
  let [dx, dy] = offset;
  const bounds = at && boundsOf(probe, order);
  if (bounds) [dx, dy] = boxCenter(boundsBox(bounds)).map((value, axis) => at[axis] - value);
  [dx, dy] = clampDelta(probe, order, dx, dy);
  const moved = dx || dy ? translate(probe, order, dx, dy) : new Map();
  const members = new Set(order.flatMap(id => objects[id].members ?? []));
  const containers = order.filter(id => containerOf(objects[id]));
  const select = order.filter(id => !members.has(id));
  let operations = [...order.map(id => put(pageId, id, moved.get(id) ?? objects[id])), setOrder(pageId, [...page.order, ...order])];
  if (!containers.length) operations = autoMembership(document, pageId, page, select, operations);
  return withFit(document, pageId, {
    operations, select,
  }, [], containers);
}

/** Copies the selection and pastes it `offset` away; locked objects can be duplicated, hidden ones not. */
export function duplicateEdit(document, pageId, ids, offset = [16, 16], { random } = {}) {
  const page = pageOf(document, pageId);
  if (hiddenIds(page, ids).length) return noop([...ids], 'hidden');
  const payload = copyPayload(document, pageId, ids);
  return payload ? pasteEdit(document, pageId, payload, { offset, random }) : noop([...ids]);
}

function nodeObject(document, page, { kind, shape, box, size, nearId, text, style, rotation, extensions }) {
  const [width, height] = size ?? [defaultNodeSize.width, defaultNodeSize.height];
  const object = { kind, ...(kind === 'shape' ? { shape } : {}), box: box ? normalizeBox(box) : placeNode(page, { nearId, width, height }) };
  if (rotation !== undefined) {
    requireDiagram(document.version >= 2, 'Rotation needs a version 2 diagram');
    const angle = normalizeAngle(rotation);
    if (angle) object.rotation = angle;
  }
  const values = newStyle(document, style);
  if (values) object.style = values;
  if (extensions) object.extensions = extensions;
  return withText(object, text);
}

/**
 * Adds a node: a classic kind, or on version 2 a pack shape (`kind: 'shape'` with `shape`). Without a
 * `box` it is placed beside `nearId` or below the drawing, at the pack shape's default size.
 */
export function addNodeEdit(document, pageId, { kind = 'rect', shape, box, text, nearId, extensions, style, rotation, random } = {}) {
  requireDiagram((document.version >= 2 ? nodeKinds : shapes).includes(kind), 'Unsupported node shape');
  requireDiagram(kind !== 'shape' || typeof shape === 'string', 'A pack shape needs a shape reference');
  if (tooLong(document, text)) return noop([], 'too-long');
  const page = pageOf(document, pageId);
  const size = kind === 'shape' ? resolveShape(shape)?.size : undefined;
  const object = nodeObject(document, page, { kind, shape, box, size, nearId, text, style, rotation, extensions });
  const take = idAllocator(document, page, random);
  const id = take(prefixFor(object));
  const groups = containerCreation(pageId, take, id, object);
  const select = [groups[0]?.id ?? id];
  let operations = [put(pageId, id, object), ...groups, setOrder(pageId, [...page.order, id, ...groups.map(item => item.id)])];
  operations = autoMembership(document, pageId, page, select, operations);
  return withFit(document, pageId, { operations, select });
}

/** `{id}`, `{id, port}` or `{point}` for a connector end given as an ID, `[id, port]` or `[x, y]`. */
function endTarget(page, end) {
  if (typeof end === 'string') return { id: end };
  requireDiagram(Array.isArray(end) && end.length === 2, 'A connector end is a shape ID, [shape, port] or [x, y]');
  return typeof end[0] === 'string' ? { id: end[0], port: end[1] } : { point: end.map(roundUnits) };
}

function requireShape(page, target) {
  if (target.id !== undefined) requireDiagram(has(page.objects, target.id) && isNode(page.objects[target.id]), `${target.id} is not a shape`);
}

function towardOf(page, target) {
  return target.point ?? boxCenter(page.objects[target.id].box);
}

/** The stored end: a bare ID connects `auto` on version 2 and to the facing side on version 1. */
function storedEnd(document, page, target, other) {
  if (target.point) return target.point;
  if (target.port === undefined) {
    return [target.id, document.version >= 2 ? 'auto' : facingPort(page.objects[target.id].box, towardOf(page, other))];
  }
  const port = Array.isArray(target.port)
    ? target.port.map(value => Math.round(Math.min(1, Math.max(0, value)) * 1000) / 1000) : target.port;
  return [target.id, port];
}

function arrowReaches(page, start, goal, skip) {
  const next = new Map();
  for (const [id, object] of Object.entries(page.objects)) {
    if (id === skip || object.kind !== 'arrow' || typeof object.from[0] !== 'string' || typeof object.to[0] !== 'string') continue;
    if (!next.has(object.from[0])) next.set(object.from[0], []);
    next.get(object.from[0]).push(object.to[0]);
  }
  const seen = new Set([start]);
  const queue = [start];
  for (let index = 0; index < queue.length; index++) {
    if (queue[index] === goal) return true;
    for (const target of next.get(queue[index]) ?? []) {
      if (!seen.has(target)) {
        seen.add(target);
        queue.push(target);
      }
    }
  }
  return false;
}

// Version 1 connectors join two different shapes and arrows never close a cycle; version 2 allows both,
// so a retry or a self-transition can be drawn as an arrow.
function requireDistinct(document, start, end) {
  if (document.version >= 2) return;
  requireDiagram(start.id === undefined || start.id !== end.id, 'A connector needs two different shapes');
}

function requireAcyclic(document, page, object, skip) {
  if (document.version >= 2 || object.kind !== 'arrow' || typeof object.from[0] !== 'string' || typeof object.to[0] !== 'string') return;
  requireDiagram(!arrowReaches(page, object.to[0], object.from[0], skip), 'Arrows cannot form a cycle; connect with a line instead');
}

/** Paint order with a new connector just below the lowest shape it joins (appended when it joins none). */
function connectorOrder(page, id, bound) {
  const positions = bound.map(node => page.order.indexOf(node)).filter(index => index >= 0);
  if (!positions.length) return [...page.order, id];
  const at = Math.min(...positions);
  return [...page.order.slice(0, at), id, ...page.order.slice(at)];
}

function connectorObject(document, page, { kind = 'arrow', from, to, text, style }) {
  requireDiagram(kind === 'arrow' || kind === 'line', 'Unsupported connector');
  const start = endTarget(page, from);
  const end = endTarget(page, to);
  requireDistinct(document, start, end);
  requireShape(page, start);
  requireShape(page, end);
  const object = { kind, from: storedEnd(document, page, start, end), to: storedEnd(document, page, end, start) };
  checkEnds(document.version, object);
  const values = newStyle(document, style);
  if (document.version >= 2 && values?.routing === 'elbow' && values.cornerRadius === undefined) values.cornerRadius = 8;
  if (values) object.style = values;
  requireAcyclic(document, page, object);
  return { object: withText(object, text), bound: [...new Set([start.id, end.id].filter(id => id !== undefined))] };
}

/**
 * Connects two ends, each a shape ID, `[shape, port]` (side, `auto`, `center`, `[fx, fy]` anchor or pack
 * port) or a free `[x, y]` point. On version 1 documents arrows cannot close a cycle and both ends need
 * different shapes; version 2 allows cycles and self-loops. The connector is painted just below the
 * shapes it joins. Connecting to a hidden shape is a no-op; locked shapes can be connected.
 */
export function connectEdit(document, pageId, { kind = 'arrow', from, to, text, style, random } = {}) {
  const page = pageOf(document, pageId);
  if (tooLong(document, text)) return noop([], 'too-long');
  const { object, bound } = connectorObject(document, page, { kind, from, to, text, style });
  if (hiddenIds(page, bound).length) return noop([], 'hidden');
  const id = idAllocator(document, page, random)('e');
  return { operations: [put(pageId, id, object), setOrder(pageId, connectorOrder(page, id, bound))], select: [id] };
}

/**
 * Moves one end (`from` or `to`) of a connector to `target` (same forms as `connectEdit`). On version 1
 * documents a bound other end turns to face the new target, as it always has.
 */
export function reconnectEdit(document, pageId, id, key, target) {
  requireDiagram(key === 'from' || key === 'to', 'Unknown connector end');
  const page = pageOf(document, pageId);
  const object = objectOf(page, id);
  requireDiagram(isConnector(object), `${id} is not a connector`);
  const select = [id];
  const blocker = editBlocker(page, [id]);
  if (blocker) return noop(select, blocker);
  const otherKey = key === 'from' ? 'to' : 'from';
  const next = endTarget(page, target);
  const other = endTarget(page, object[otherKey]);
  requireDistinct(document, next, other);
  requireShape(page, next);
  if (next.id !== undefined && hiddenIds(page, [next.id]).length) return noop(select, 'hidden');
  const updated = { ...object, [key]: storedEnd(document, page, next, other) };
  if (document.version === 1 && other.id !== undefined) {
    updated[otherKey] = [other.id, facingPort(page.objects[other.id].box, towardOf(page, next))];
  }
  checkEnds(document.version, updated);
  requireAcyclic(document, page, updated, id);
  return { operations: same(updated, object) ? [] : [put(pageId, id, updated)], select };
}

/**
 * Sets a connector's routing and bends (default: its current bends). `routing` is `straight`, `elbow`
 * or `curve` (version 2 stores `style.routing`; version 1 stores `elbow` as obstacle routing), or the
 * legacy boolean obstacle-routing flag.
 */
export function connectorRouteEdit(document, pageId, id, routing, bends) {
  const page = pageOf(document, pageId);
  const object = objectOf(page, id);
  requireDiagram(isConnector(object), `${id} is not a connector`);
  const select = [id];
  const blocker = editBlocker(page, [id]);
  if (blocker) return noop(select, blocker);
  const points = bends ?? object.bends ?? [];
  let next;
  if (typeof routing === 'boolean') {
    next = withConnectorRoute(object, routing, points);
    // An explicit style routing would override the flag.
    if (next.style?.routing !== undefined) {
      const style = { ...next.style };
      delete style.routing;
      next = withStyle(next, style);
    }
  } else {
    requireDiagram(routings.includes(routing), `Unknown connector routing ${routing}`);
    if (document.version === 1) {
      requireDiagram(routing !== 'curve', 'Curved connectors need a version 2 diagram');
      next = withConnectorRoute(object, routing === 'elbow', points);
    } else {
      next = restyled(withConnectorRoute(object, false, points), { routing: routing === 'straight' ? null : routing });
    }
  }
  return { operations: same(next, object) ? [] : [put(pageId, id, next)], select };
}

/** The node fields for shape `ref`: classic kinds stay classic; pack shapes need version 2 unless they are legacy symbols. */
function shapeFields(document, ref) {
  if (ref === 'text') return { kind: 'text' };
  const shape = resolveShape(ref);
  requireDiagram(shape, `Unknown shape ${ref}`);
  const size = shape.size;
  if (has(classicShapeRefs, shape.ref)) return { kind: shape.ref, size };
  if (document.version >= 2) return { kind: 'shape', shape: shape.ref, size };
  const legacy = diagramSymbol(shape.id)?.shape === shape.ref ? symbolOptions(shape.id, { version: 1 }) : undefined;
  requireDiagram(legacy, `${shape.name} needs a version 2 diagram`);
  return { kind: legacy.kind, extensions: legacy.extensions, size };
}

function insertNode(document, pageId, fields, { box, connectFrom, connector = {}, text, style, rotation, random }) {
  const page = pageOf(document, pageId);
  if (connectFrom !== undefined) {
    requireShape(page, { id: connectFrom });
    if (hiddenIds(page, [connectFrom]).length) return noop([], 'hidden');
  }
  if (tooLong(document, text) || tooLong(document, connector.text)) return noop([], 'too-long');
  const take = idAllocator(document, page, random);
  const object = nodeObject(document, page, { ...fields, box, nearId: connectFrom, text, style, rotation });
  const id = take(prefixFor(object));
  const operations = [put(pageId, id, object)];
  const groups = containerCreation(pageId, take, id, object);
  operations.push(...groups);
  let order = page.order;
  if (connectFrom !== undefined) {
    const view = { ...page, objects: { ...page.objects, [id]: object } };
    const edge = connectorObject(document, view, { ...connector, from: connectFrom, to: id });
    const edgeId = take('e');
    operations.push(put(pageId, edgeId, edge.object));
    order = connectorOrder(page, edgeId, [connectFrom]);
  }
  operations.push(setOrder(pageId, [...order, id, ...groups.map(item => item.id)]));
  const select = [groups[0]?.id ?? id];
  const joined = autoMembership(document, pageId, page, select, operations);
  return withFit(document, pageId, { operations: joined, select });
}

/**
 * Inserts shape `ref` (a classic kind, `text`, or a pack shape such as `flowchart.decision`) at its
 * default size: in `box`, centred on `at`, in the free spot nearest the page point `near` (see
 * `findFreeSpot`), or placed beside `connectFrom` (else below the drawing). With `connectFrom`, a
 * connector (`connector`: `{kind, style, text}`) joins the two. Selects the shape.
 */
export function insertShapeEdit(document, pageId, { ref, at, near, box, connectFrom, connector, text, style, rotation, random } = {}) {
  const { size, ...fields } = shapeFields(document, ref);
  const extent = size ?? [defaultNodeSize.width, defaultNodeSize.height];
  const spot = box ?? (at ? centredBox(at, extent) : near && findFreeSpot(pageOf(document, pageId), extent, { near }));
  return insertNode(document, pageId, { ...fields, size: extent }, {
    box: spot, connectFrom, connector, text, style, rotation, random,
  });
}

function cloneFields(object) {
  const symbol = object.extensions?.[symbolNamespace];
  return {
    kind: object.kind, ...(object.kind === 'shape' ? { shape: object.shape } : {}),
    ...(symbol === undefined ? {} : { extensions: { [symbolNamespace]: symbol } }),
    size: object.box.slice(2),
  };
}

/**
 * Adds a shape on the `north`, `east`, `south` or `west` side of node `fromId` and connects it: a copy
 * of that node's shape, size and style unless `ref` (and `style`) say otherwise. The new shape slides
 * sideways past occupied space when it can. Selects the new shape.
 */
export function quickConnectEdit(document, pageId, fromId, direction, { ref, text, style, connector, random } = {}) {
  requireDiagram(has(directions, direction), `Unknown direction ${direction}`);
  const page = pageOf(document, pageId);
  const source = page.objects[fromId];
  requireShape(page, { id: fromId });
  const { size, ...fields } = ref === undefined ? cloneFields(source) : shapeFields(document, ref);
  const [width, height] = size ?? [defaultNodeSize.width, defaultNodeSize.height];
  const bounds = nodeBounds(source);
  const [cx, cy] = boxCenter(boundsBox(bounds));
  const [ux, uy] = directions[direction];
  const x = ux > 0 ? bounds[2] + quickGap[0] : ux < 0 ? bounds[0] - quickGap[0] - width : cx - width / 2;
  const y = uy > 0 ? bounds[3] + quickGap[1] : uy < 0 ? bounds[1] - quickGap[1] - height : cy - height / 2;
  const visible = visibleDiagramPage(page);
  const others = visible.order.filter(id => isNode(visible.objects[id])).map(id => nodeBounds(visible.objects[id]));
  const free = ([left, top]) => others.every(([ol, ot, or, ob]) => left + width + quickClearance <= ol
    || or + quickClearance <= left || top + height + quickClearance <= ot || ob + quickClearance <= top);
  const step = ux ? height + quickClearance : width + quickClearance;
  const spot = [0, 1, -1, 2, -2, 3, -3].map(k => (ux ? [x, y + k * step] : [x + k * step, y])).find(free) ?? [x, y];
  return insertNode(document, pageId, fields, {
    box: [...spot, width, height], connectFrom: fromId, connector, text,
    style: style ?? (ref === undefined ? source.style : undefined), random,
  });
}

// The smallest whole height in `[floor, ceiling]` (`floor` itself when it fits) at which `fits` holds,
// or null. Doubling then bisection keeps the number of text layouts logarithmic.
function smallestFit(fits, floor, ceiling) {
  if (fits(floor)) return floor;
  if (floor >= ceiling) return null;
  let low = floor;
  let high;
  for (let step = 1; ; step *= 2) {
    high = Math.min(ceiling, Math.floor(floor) + step);
    if (fits(high)) break;
    if (high === ceiling) return null;
    low = high;
  }
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    if (fits(middle)) high = middle;
    else low = middle;
  }
  return high;
}

// A labelled shape resized to the smallest height from `floor` up at which its label fits, keeping its
// vertical middle so ports on the sides (and the connectors there) stay put. Labels are measured as the
// renderer lays them out: in the shape's text box (the whole box for unknown pack shapes), wrapped on
// version 2 and one line per hard break on version 1. Unchanged when no height in range fits.
function fittedNode(document, object, floor, measure) {
  const [x, y, width, height] = object.box;
  const style = object.style ?? {};
  const font = { fontSize: style.fontSize, fontFamily: style.fontFamily, fontWeight: style.fontWeight, fontStyle: style.fontStyle };
  const fits = size => {
    const box = shapeGeometryOf({ ...object, box: [x, y, width, size] })?.textBox ?? { width, height: size };
    const wrap = document.version >= 2 ? box.width : undefined;
    return layoutText(object.text, { ...font, width: wrap }, measure).height <= box.height + 0.01;
  };
  const middle = y + height / 2;
  const ceiling = Math.floor(Math.min(limits.coordinate, 2 * (limits.coordinate - Math.abs(middle))));
  const size = smallestFit(fits, floor, ceiling);
  return size === null || size === height ? object : { ...object, box: normalizeBox([x, middle - size / 2, width, size]) };
}

function fitsLabel(object) {
  return isNode(object) && object.kind !== 'text' && typeof object.text === 'string';
}

/**
 * Sets an object's text (labels on connectors); blank text removes it, and text longer than
 * `textLimit` is refused with `reason: 'too-long'`. With `fit` on a version 2 drawing, a shape too
 * short for its new label grows about its vertical middle until the label fits; it never shrinks
 * (`fitTextEdit` does). `measure` replaces the renderer's text measurer (see `setTextMeasurer`).
 */
export function setLabelEdit(document, pageId, id, text, { fit = false, measure } = {}) {
  const page = pageOf(document, pageId);
  const object = objectOf(page, id);
  const blocker = editBlocker(page, [id], { deep: false });
  if (blocker) return noop([id], blocker);
  if (tooLong(document, text)) return noop([id], 'too-long');
  const frame = containerFrame(page, id);
  if (frame && containerOf(object)) {
    const edit = setLabelEdit(document, pageId, frame, text, { measure });
    return { ...edit, select: [id] };
  }
  let next = withText(object, text);
  if (fit && document.version >= 2 && fitsLabel(next) && containerFrame(page, id) !== id) next = fittedNode(document, next, next.box[3], measure);
  return withFit(document, pageId, { operations: same(next, object) ? [] : [put(pageId, id, next)], select: [id] });
}

export const setTextEdit = setLabelEdit;

/**
 * Fit to text: sets each labelled shape among `ids` (group members included) to the smallest height
 * at which its label fits, about its vertical middle. Shapes never go below their catalogue default
 * height (60 for unknown shapes) unless they are already shorter; connectors, free text, ink and
 * unlabelled shapes keep their size. Works on version 1 drawings, whose labels never wrap.
 */
export function fitTextEdit(document, pageId, ids, { measure } = {}) {
  const page = pageOf(document, pageId);
  const select = [...ids];
  const blocker = editBlocker(page, ids);
  if (blocker) return noop(select, blocker);
  const operations = [];
  for (const id of expandGroups(page, ids)) {
    const object = page.objects[id];
    if (!fitsLabel(object)) continue;
    if (containerFrame(page, id) === id) continue;
    const height = object.box[3];
    const floor = Math.min(height, resolveShape(shapeRef(object))?.size?.[1] ?? defaultNodeSize.height);
    const next = fittedNode(document, object, floor, measure);
    if (next !== object) operations.push(put(pageId, id, next));
  }
  return withFit(document, pageId, { operations, select });
}

/** Removes objects, every connector bound to a removed shape, and groups left empty. */
export function removeEdit(document, pageId, ids) {
  const page = pageOf(document, pageId);
  const present = ids.filter(id => has(page.objects, id)).map(id => containerFrame(page, id) === id ? containerId(page, id) : id);
  if (hiddenIds(page, present).length) return noop([...ids], 'hidden');
  const removed = expandGroups(page, present);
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
  if (!removed.size) return noop([]);
  // `lockedInSelection` walks ancestors, so a locked group always blocks the removal of its members.
  if (lockedInSelection(page, [...removed])) return noop([...ids], 'locked');
  const operations = [...removed].map(id => ({ op: 'removeObject', page: pageId, id }));
  for (const [id, object] of Object.entries(page.objects)) {
    if (object.kind !== 'group' || removed.has(id) || !object.members.some(member => removed.has(member))) continue;
    if (lockedInSelection(page, [id])) return noop([...ids], 'locked');
    operations.push(put(pageId, id, { ...object, members: object.members.filter(member => !removed.has(member)) }));
  }
  operations.push(setOrder(pageId, page.order.filter(id => !removed.has(id))));
  return withFit(document, pageId, { operations, select: [] });
}

/** Adds a pen stroke through `points`, dropping repeated points and splitting it into chunks. */
export function inkEdit(document, pageId, points, { style, random } = {}) {
  const page = pageOf(document, pageId);
  const cleaned = [];
  for (const point of points) {
    const next = point.map(roundUnits);
    const last = cleaned.at(-1);
    if (!last || last[0] !== next[0] || last[1] !== next[1]) cleaned.push(next);
  }
  if (!cleaned.length) return noop([]);
  const chunks = [];
  for (let i = 0; i < cleaned.length; i += limits.chunk) chunks.push(cleaned.slice(i, i + limits.chunk));
  const object = { kind: 'ink', chunks };
  const values = newStyle(document, style);
  if (values) object.style = values;
  const id = idAllocator(document, page, random)('k');
  return { operations: [put(pageId, id, object), setOrder(pageId, [...page.order, id])], select: [id] };
}

export function setTitleEdit(document, title) {
  const metadata = Object.fromEntries(['tickets', 'description', 'extensions']
    .filter(key => has(document, key)).map(key => [key, document[key]]));
  const value = String(title).trim();
  if (value.length > textLimit(document)) return noop([], 'too-long');
  const next = value || 'Untitled diagram';
  return { operations: next === document.title ? [] : [{ op: 'setMetadata', metadata: { ...metadata, title: next } }], select: [] };
}

export function addPageEdit(document, template) {
  const { pages } = document.version >= 2 ? limitsV2 : limits;
  requireDiagram(document.pageOrder.length < pages, `A diagram can have at most ${pages} pages`);
  let number = 1;
  while (has(document.pages, `p${number}`)) number++;
  const id = `p${number}`;
  const page = template && template !== 'blank' ? diagramTemplatePage(template, { version: document.version })
    : { name: `Page ${number}`, objects: {}, order: [] };
  return {
    operations: [{ op: 'putPage', id, page }, { op: 'setPageOrder', order: [...document.pageOrder, id] }],
    pageId: id, select: [],
  };
}

export function renamePageEdit(document, id, name) {
  const page = pageOf(document, id);
  const value = String(name).trim();
  requireDiagram(value, 'Enter a page name');
  if (value.length > textLimit(document)) return noop([], 'too-long');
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
