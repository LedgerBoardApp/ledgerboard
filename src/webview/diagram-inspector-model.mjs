import { has, limits, limitsV2 } from './diagram-document.mjs';
import { baseLayer, objectLayer, pageLayers } from './diagram-layers.mjs';
import { evaluateShapeExpression, resolveShape, shapeRef } from './diagram-packs.mjs';
import { isConnector, isNode, kindName, objectLabel, objectRotation, readingOrder, roundUnits } from './diagram-geometry.mjs';
import { boundsOf, connectorRouting, describeEntry, expandGroups } from './diagram-routing.mjs';
import { containerFrame, containerName, containerOf } from './diagram-containers.mjs';
import { keyboardIsMac } from './diagram-keyboard.mjs';

// Pure model for the Studio's Format inspector, outline, layers and page tabs: palettes and presets,
// the effective style of a selection (with mixed values), validated style patches, numeric field
// parsing and scrubbing, selection geometry and the commands a geometry field edit implies.

/** Marks a value that differs across the selection. */
export const inspectorMixed = Object.freeze({ mixed: true });

const freeze = list => Object.freeze(list.map(entry => Object.freeze(entry)));

// Nine hues, each as a strong tone (strokes, text; at least 3:1 against the light and dark canvas and the
// dark theme's default fill) and a soft tone (fills; dark labels stay readable on them).
const hues = [
  ['grey', 'Grey', '#868e96', '#e9ecef'],
  ['red', 'Red', '#e03131', '#ffc9c9'],
  ['orange', 'Orange', '#f76707', '#ffd8a8'],
  ['yellow', 'Yellow', '#b58900', '#ffec99'],
  ['green', 'Green', '#2f9e44', '#b2f2bb'],
  ['teal', 'Teal', '#1098ad', '#99e9f2'],
  ['blue', 'Blue', '#1c7ed6', '#a5d8ff'],
  ['violet', 'Violet', '#845ef7', '#d0bfff'],
  ['pink', 'Pink', '#d6336c', '#fcc2d7'],
];

/** The 18-colour palette: `strong` and `soft` rows of `{id, name, hex}`, in hue order. */
export const inspectorPalette = Object.freeze({
  strong: freeze(hues.map(([id, name, hex]) => ({ id, name, hex }))),
  soft: freeze(hues.map(([id, name, , hex]) => ({ id: `light-${id}`, name: `Light ${name.toLowerCase()}`, hex }))),
});

export const inspectorStrokeWidths = freeze([
  { value: 1, name: 'Thin' }, { value: 2, name: 'Regular' }, { value: 4, name: 'Bold' }, { value: 6, name: 'Extra bold' },
]);
export const inspectorFontSizes = freeze([
  { value: 12, label: 'S', name: 'Small' }, { value: 14, label: 'M', name: 'Medium' },
  { value: 20, label: 'L', name: 'Large' }, { value: 28, label: 'XL', name: 'Extra large' },
]);
export const inspectorFontFamilies = freeze([
  { id: 'sans', name: 'Sans' }, { id: 'serif', name: 'Serif' }, { id: 'mono', name: 'Monospace' }, { id: 'hand', name: 'Handwritten' },
]);
export const inspectorSketchLevels = freeze([
  { value: 0, name: 'Clean' }, { value: 1, name: 'Sketchy' }, { value: 2, name: 'Rough' },
]);
export const inspectorDashes = freeze([{ id: 'solid', name: 'Solid' }, { id: 'dashed', name: 'Dashed' }, { id: 'dotted', name: 'Dotted' }]);
export const inspectorRoutings = freeze([{ id: 'straight', name: 'Straight' }, { id: 'elbow', name: 'Right angles' }, { id: 'curve', name: 'Curved' }]);
export const inspectorArrowheads = freeze([
  { id: 'none', name: 'None' }, { id: 'arrow', name: 'Arrow' }, { id: 'triangle', name: 'Triangle' },
  { id: 'triangleOpen', name: 'Open triangle' }, { id: 'diamond', name: 'Diamond' }, { id: 'diamondOpen', name: 'Open diamond' },
  { id: 'circle', name: 'Circle' }, { id: 'circleOpen', name: 'Open circle' }, { id: 'bar', name: 'Bar' },
  { id: 'crowFoot', name: 'Crow’s foot' },
]);
export const inspectorTextAligns = freeze([{ id: 'left', name: 'Left' }, { id: 'center', name: 'Centre' }, { id: 'right', name: 'Right' }]);
export const inspectorVerticalAligns = freeze([{ id: 'top', name: 'Top' }, { id: 'middle', name: 'Middle' }, { id: 'bottom', name: 'Bottom' }]);

const colourKeys = new Set(['fill', 'stroke', 'textColor']);
const ranges = Object.freeze({
  strokeWidth: [0, 100], opacity: [0, 1], fontSize: [1, 200], cornerRadius: [0, 500], labelPosition: [0, 1],
});
const choices = Object.freeze({
  dash: inspectorDashes.map(entry => entry.id),
  fontFamily: inspectorFontFamilies.map(entry => entry.id),
  fontWeight: ['normal', 'bold'],
  fontStyle: ['normal', 'italic'],
  textAlign: inspectorTextAligns.map(entry => entry.id),
  verticalAlign: inspectorVerticalAligns.map(entry => entry.id),
  arrowStart: inspectorArrowheads.map(entry => entry.id),
  arrowEnd: inspectorArrowheads.map(entry => entry.id),
  routing: inspectorRoutings.map(entry => entry.id),
  roughness: inspectorSketchLevels.map(entry => entry.value),
  shadow: [true, false],
});
const versionOneKeys = Object.freeze(['fill', 'stroke', 'strokeWidth', 'opacity', 'dash', 'fontSize']);
const versionTwoKeys = Object.freeze([...colourKeys, ...Object.keys(ranges), ...Object.keys(choices)]);
const defaultFontSize = 14;

/** The style keys the inspector edits in a diagram of `version` (version 1 has a small subset). */
export function inspectorKeys(version) {
  return version >= 2 ? versionTwoKeys : versionOneKeys;
}

/** Whether a node's shape takes a corner radius (its shape declares an `r` parameter). */
export function inspectorHasCorners(object) {
  if (!isNode(object) || object.kind === 'text') return false;
  const params = resolveShape(shapeRef(object))?.params;
  return Boolean(params && has(params, 'r'));
}

function cornerRadiusOf(object) {
  if (has(object.style ?? {}, 'cornerRadius')) return object.style.cornerRadius;
  if (object.kind === 'roundedRect') return roundUnits(Math.min(12, object.box[2] / 4, object.box[3] / 4));
  return resolveShape(shapeRef(object)).params.r.default;
}

function legacyEnd(object) {
  return (object.style?.arrowhead ?? (object.kind === 'arrow' ? 'end' : 'none')) === 'end' ? 'triangle' : 'none';
}

/**
 * The effective value of every style key that applies to `object`, with the renderer's defaults filled
 * in. Colours are `#rrggbb`, `none`, or null for the theme's default colour.
 */
export function inspectorObjectStyle(object) {
  const style = object?.style ?? {};
  const pick = (key, fallback) => {
    const value = has(style, key) ? style[key] : fallback;
    return colourKeys.has(key) && typeof value === 'string' ? value.toLowerCase() : value;
  };
  const values = {};
  const line = (width, dash = 'solid') => {
    values.strokeWidth = pick('strokeWidth', width);
    values.opacity = pick('opacity', 1);
    values.dash = pick('dash', dash);
  };
  const text = () => {
    values.fontSize = pick('fontSize', defaultFontSize);
    values.fontFamily = pick('fontFamily', 'sans');
    values.fontWeight = pick('fontWeight', 'normal');
    values.fontStyle = pick('fontStyle', 'normal');
  };
  if (isNode(object)) {
    const definition = object.kind === 'shape' ? resolveShape(object.shape)?.style ?? {} : {};
    const free = object.kind === 'text';
    values.fill = pick('fill', definition.fill ?? (free ? 'none' : null));
    values.stroke = pick('stroke', definition.stroke ?? (free ? 'none' : null));
    line(1, definition.dash);
    values.roughness = pick('roughness', 0);
    values.shadow = style.shadow === true;
    if (inspectorHasCorners(object)) values.cornerRadius = cornerRadiusOf(object);
    text();
    values.textAlign = pick('textAlign', free ? 'left' : 'center');
    values.verticalAlign = pick('verticalAlign', free ? 'top' : 'middle');
    values.textColor = pick('textColor', definition.textColor ?? null);
  } else if (isConnector(object)) {
    values.stroke = pick('stroke', null);
    line(1);
    values.roughness = pick('roughness', 0);
    text();
    values.textColor = pick('textColor', null);
    values.arrowStart = pick('arrowStart', 'none');
    values.arrowEnd = pick('arrowEnd', legacyEnd(object));
    values.routing = connectorRouting(object);
    values.labelPosition = pick('labelPosition', 0.5);
  } else if (object?.kind === 'ink') {
    values.stroke = pick('stroke', null);
    line(2);
  }
  return values;
}

/** The leaf objects (groups expanded) of `ids` on `page`, in paint order. */
export function inspectorTargets(page, ids) {
  const leaves = new Set();
  for (const id of ids) {
    const frame = containerFrame(page, id);
    if (frame && containerOf(page.objects[id])) leaves.add(frame);
    else for (const leaf of expandGroups(page, [id])) leaves.add(leaf);
  }
  return page.order.filter(id => leaves.has(id) && page.objects[id].kind !== 'group').map(id => [id, page.objects[id]]);
}

function mergeValues(list, version) {
  const allowed = new Set(inspectorKeys(version));
  const values = {};
  for (const entry of list) {
    for (const [key, value] of Object.entries(entry)) {
      if (!allowed.has(key)) continue;
      if (!has(values, key)) values[key] = value;
      else if (values[key] !== value) values[key] = inspectorMixed;
    }
  }
  return values;
}

/**
 * The style the selection shows: `{values, keys, targets}` where `values[key]` is the shared value or
 * `inspectorMixed`, `keys` the set of keys that apply to at least one selected object (limited to the
 * document version's keys) and `targets` the number of styled leaf objects.
 */
export function inspectorSelectionStyle(page, ids, version = 2) {
  const targets = inspectorTargets(page, ids);
  const values = mergeValues(targets.map(([, object]) => inspectorObjectStyle(object)), version);
  return { values, keys: new Set(Object.keys(values)), targets: targets.length };
}

/** The style new objects get from `defaults`: node keys from a rectangle, connector keys from an arrow. */
export function inspectorDefaultsStyle(defaults, version = 2) {
  const style = defaults ?? {};
  const node = inspectorObjectStyle({ kind: 'rect', box: [0, 0, 140, 60], style });
  const connector = inspectorObjectStyle({ kind: 'arrow', from: [0, 0], to: [1, 0], style });
  const values = mergeValues([{ ...connector, ...node }], version);
  return { values, keys: new Set(Object.keys(values)), targets: 0 };
}

/** `#rrggbb` (lower case) for `#rgb`, `rgb`, `#rrggbb` or `rrggbb` text, else null. */
export function inspectorParseColour(text) {
  const value = String(text ?? '').trim().replace(/^#/, '').toLowerCase();
  if (/^[0-9a-f]{6}$/.test(value)) return `#${value}`;
  if (/^[0-9a-f]{3}$/.test(value)) return `#${[...value].map(digit => digit + digit).join('')}`;
  return null;
}

function rounded(value, decimals = 2) {
  const scale = 10 ** decimals;
  const result = Math.round(value * scale) / scale;
  return result === 0 ? 0 : result;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

/**
 * A validated style patch `{[key]: value}` for one inspector control, or null when `value` is not valid
 * for `key`. Colours accept `none` (except text), `default`/null (removes the key so the theme colour
 * applies) or any hex form; numbers are clamped and rounded; choices must be known.
 */
export function inspectorStylePatch(key, value) {
  if (colourKeys.has(key)) {
    if (value === null || value === 'default') return { [key]: null };
    if (value === 'none') return key === 'textColor' ? null : { [key]: 'none' };
    const colour = inspectorParseColour(value);
    return colour ? { [key]: colour } : null;
  }
  if (has(ranges, key)) {
    if (value === null) return { [key]: null };
    const number = typeof value === 'number' ? value : Number.NaN;
    if (!Number.isFinite(number)) return null;
    return { [key]: rounded(clamp(number, ...ranges[key])) };
  }
  if (has(choices, key)) return choices[key].includes(value) ? { [key]: value } : null;
  return null;
}

/**
 * Parses a numeric field: plain numbers, a decimal comma, a trailing unit (`px`, `%`, `°`, `deg`) and
 * arithmetic (`120+40`, `(10+20)*2`). Clamped to `[min, max]` and rounded; null when not a number.
 */
export function inspectorParseNumber(text, { min = -Infinity, max = Infinity, decimals = 2 } = {}) {
  const source = String(text ?? '').trim().replace(/\s*(px|%|°|deg)$/i, '').replace(/(\d),(\d)/g, '$1.$2');
  if (!source || source.length > 64 || /[^0-9.+\-*/()\s]/.test(source)) return null;
  let value;
  try {
    value = evaluateShapeExpression(source);
  } catch {
    return null;
  }
  return rounded(clamp(value, min, max), decimals);
}

/**
 * The next value of a numeric field for an arrow key: ±`step`, ×10 with Shift, ×0.1 with Alt. Null for
 * other keys or a mixed (non-numeric) current value.
 */
export function inspectorScrub(value, { key, shiftKey = false, altKey = false } = {}, { min = -Infinity, max = Infinity, step = 1 } = {}) {
  const direction = key === 'ArrowUp' ? 1 : key === 'ArrowDown' ? -1 : 0;
  if (!direction || typeof value !== 'number' || !Number.isFinite(value)) return null;
  const factor = shiftKey ? 10 : altKey ? 0.1 : 1;
  return rounded(clamp(value + direction * step * factor, min, max));
}

/**
 * The document history step a key asks for: `undo` for Ctrl/⌘+Z, `redo` for Ctrl/⌘+Shift+Z or Ctrl/⌘+Y,
 * else null. Non-Latin layouts are read from the physical key. A field with no unapplied draft hands
 * these to the document instead of the browser's own text undo.
 */
export function inspectorHistoryKey({ key, code, ctrlKey = false, metaKey = false, shiftKey = false, altKey = false } = {}) {
  if (!(ctrlKey || metaKey) || altKey) return null;
  const letter = typeof key === 'string' && /^[a-z]$/i.test(key) ? key.toLowerCase() : (/^Key([ZY])$/.exec(code ?? '')?.[1] ?? '').toLowerCase();
  if (letter === 'z') return shiftKey ? 'redo' : 'undo';
  return letter === 'y' && !shiftKey ? 'redo' : null;
}

/** Page and layer names hold at most this many characters, like diagram titles and file names. */
export const inspectorNameLimit = 120;

/**
 * The length readout of a field holding `length` characters of at most `limit`: `visible` from
 * `warnAt` (95% of the limit by default), `over` past the limit, where the field keeps the text but
 * applying it is refused until it is shortened. `text` reads "3,950 / 4,096" or "4,113 / 4,096 · 17 over".
 */
export function inspectorLengthState(length, limit, { warnAt = Math.floor(limit * 0.95) } = {}) {
  const format = value => value.toLocaleString('en-US');
  const excess = Math.max(0, length - limit);
  const count = `${format(length)} / ${format(limit)}`;
  return { visible: length >= warnAt, over: excess > 0, full: length >= limit, excess, text: excess ? `${count} · ${format(excess)} over` : count };
}

/**
 * Whether replacing `value.slice(start, end)` with `inserted` keeps `value` within `limit` characters.
 * An edit that does not lengthen the value is always allowed, so a value past the limit can be shortened.
 */
export function inspectorInsertFits(value, start, end, inserted, limit) {
  const next = value.length - (end - start) + inserted.length;
  return next <= limit || next <= value.length;
}

/**
 * Geometry fields for a selection containing nodes: `{x, y, width, height, rotation, single}`. A single
 * node shows its own (unrotated) box; anything else shows the selection's page bounds, and its rotation
 * is shared by every node or `inspectorMixed`. Null when the selection has no nodes.
 */
export function inspectorGeometry(page, ids) {
  const present = ids.filter(id => has(page.objects, id));
  const frame = present.length === 1 ? containerFrame(page, present[0]) : undefined;
  if (frame && isNode(page.objects[frame])) {
    const [x, y, width, height] = page.objects[frame].box;
    return { x, y, width, height, rotation: objectRotation(page.objects[frame]), single: true };
  }
  const nodes = inspectorTargets(page, present).filter(([, object]) => isNode(object)).map(([, object]) => object);
  if (!nodes.length) return null;
  if (present.length === 1 && isNode(page.objects[present[0]])) {
    const [x, y, width, height] = page.objects[present[0]].box;
    return { x, y, width, height, rotation: objectRotation(nodes[0]), single: true };
  }
  const [left, top, right, bottom] = boundsOf(page, present);
  const rotations = new Set(nodes.map(objectRotation));
  return {
    x: roundUnits(left), y: roundUnits(top), width: roundUnits(right - left), height: roundUnits(bottom - top),
    rotation: rotations.size === 1 ? [...rotations][0] : inspectorMixed, single: false,
  };
}

/**
 * The store command a geometry field edit implies: `{command: 'move', dx, dy}`, `{command: 'resize',
 * box, from?}` (`from` maps a multi-selection from its shown bounds) or `{command: 'rotate', degrees}`;
 * null when the value is unchanged or invalid.
 */
export function inspectorGeometryChange(geometry, field, value) {
  if (!geometry || typeof value !== 'number' || !Number.isFinite(value)) return null;
  const { x, y, width, height } = geometry;
  if (field === 'x' || field === 'y') {
    const delta = rounded(value - geometry[field]);
    if (!delta) return null;
    return { command: 'move', dx: field === 'x' ? delta : 0, dy: field === 'y' ? delta : 0 };
  }
  if (field === 'width' || field === 'height') {
    const size = rounded(Math.max(1, value));
    if (size === geometry[field]) return null;
    const box = field === 'width' ? [x, y, size, height] : [x, y, width, size];
    return geometry.single ? { command: 'resize', box } : { command: 'resize', box, from: [x, y, width, height] };
  }
  if (field === 'rotation') {
    const degrees = rounded(((value % 360) + 540) % 360 - 180);
    const normalized = degrees === -180 ? 180 : degrees;
    return normalized === geometry.rotation ? null : { command: 'rotate', degrees: normalized };
  }
  return null;
}

function plural(count, one, many) {
  return `${count} ${count === 1 ? one : many}`;
}

function categoryOf(object) {
  if (object.kind === 'group') return containerOf(object) ? 'boundary' : 'group';
  if (object.kind === 'text') return 'text';
  if (isNode(object)) return 'shape';
  if (isConnector(object)) return 'connector';
  return 'ink';
}

const categoryNames = Object.freeze({
  shape: ['shape', 'shapes'], text: ['text', 'texts'], connector: ['line', 'lines'],
  ink: ['pen stroke', 'pen strokes'], group: ['group', 'groups'], boundary: ['boundary', 'boundaries'],
});

/**
 * A summary of the selection: `{title, detail, count}`. One object shows its kind and label; several
 * show a count and a breakdown such as `2 shapes, 1 line`. Null for an empty selection.
 */
export function inspectorSummary(page, ids) {
  const present = ids.filter(id => has(page.objects, id));
  if (!present.length) return null;
  if (present.length === 1) {
    const [id] = present;
    const object = page.objects[id];
    if (containerOf(object)) return { title: 'Boundary', detail: containerName(page, id), count: 1 };
    if (object.shape?.startsWith('services.') && object.text?.trim()) return { title: object.text.trim().split('\n')[0].slice(0, 80), detail: '', count: 1 };
    const label = objectLabel(object, id);
    const fallback = `${kindName(object)} ${id}`;
    const detail = label === fallback ? '' : label.split('\n')[0].slice(0, 80);
    return { title: kindName(object), detail, count: 1 };
  }
  const counts = new Map();
  for (const id of present) {
    const category = categoryOf(page.objects[id]);
    counts.set(category, (counts.get(category) ?? 0) + 1);
  }
  const detail = Object.keys(categoryNames).filter(key => counts.has(key))
    .map(key => plural(counts.get(key), ...categoryNames[key])).join(', ');
  return { title: plural(present.length, 'shape', 'shapes'), detail, count: present.length };
}

function movable(object) {
  if (object.kind === 'group' || isNode(object) || object.kind === 'ink') return true;
  return [object.from, object.to].some(end => typeof end[0] !== 'string') || (object.bends?.length ?? 0) > 0;
}

/**
 * What the Arrange controls can do for a selection: `{count, canAlign, canDistribute, canGroup,
 * canUngroup, locked, layerLocked}` where `locked` is true when every selected object is locked, false
 * when none is and `inspectorMixed` otherwise, and `layerLocked` is true when any of them sits on a
 * locked layer.
 */
export function inspectorArrange(page, ids) {
  const present = [...new Set(ids)].filter(id => has(page.objects, id));
  const units = present.filter(id => movable(page.objects[id])).length;
  const lockedCount = present.filter(id => page.objects[id].locked === true).length;
  return {
    count: present.length,
    canAlign: units >= 2,
    canDistribute: units >= 3,
    canGroup: present.length >= 2,
    canUngroup: present.some(id => page.objects[id].kind === 'group'),
    locked: lockedCount === 0 ? false : lockedCount === present.length ? true : inspectorMixed,
    layerLocked: present.some(id => objectLayer(page, page.objects[id]).locked),
  };
}

/** Shapes a single selected shape can connect to, in reading order: `[{id, label, kind}]`. */
export function inspectorConnectTargets(page, fromId) {
  if (!isNode(page.objects[fromId])) return [];
  return readingOrder(page).filter(id => id !== fromId)
    .map(id => ({ id, label: objectLabel(page.objects[id], id), kind: kindName(page.objects[id]) }));
}

/** The most pages a diagram of this document's version can hold. */
export function inspectorPageLimit(document) {
  return document?.version >= 2 ? limitsV2.pages : limits.pages;
}

/**
 * The view `{x, y, zoom}` that brings page `bounds` (`[left, top, right, bottom]`) into a canvas of
 * `size` (`{width, height}`) by panning only: `null` when the bounds already sit `margin` screen pixels
 * inside the visible area, otherwise the view that centres them at the current zoom.
 */
export function inspectorRevealView(view, size, bounds, margin = 48) {
  if (!view || !bounds || !size?.width || !size?.height) return null;
  const zoom = view.zoom || 1;
  const [left, top, right, bottom] = bounds;
  const inset = margin / zoom;
  const width = size.width / zoom;
  const height = size.height / zoom;
  const inside = left >= view.x + inset && top >= view.y + inset
    && right <= view.x + width - inset && bottom <= view.y + height - inset;
  if (inside) return null;
  return { x: Math.round((left + right) / 2 - width / 2), y: Math.round((top + bottom) / 2 - height / 2), zoom };
}

/**
 * The rows of a virtual list to render: `{start, end, height}` covers the rows visible in a `viewport`
 * (pixels; 12 rows when unknown) scrolled to `scrollTop`, plus `overscan` rows either side.
 */
export function inspectorListWindow({ count, rowHeight, scrollTop = 0, viewport = 0, overscan = 6 }) {
  const visible = Math.max(1, Math.ceil((viewport > 0 ? viewport : rowHeight * 12) / rowHeight));
  const first = Math.min(Math.floor(Math.max(0, scrollTop) / rowHeight), Math.max(0, count - 1));
  return { start: Math.max(0, first - overscan), end: Math.min(count, first + visible + overscan), height: count * rowHeight };
}

/** The `scrollTop` that brings row `index` into a `viewport` of a list scrolled to `scrollTop`, moving as little as possible. */
export function inspectorScrollTo(index, { rowHeight, scrollTop = 0, viewport = 0 }) {
  const top = index * rowHeight;
  if (top < scrollTop || viewport <= 0) return top;
  return top + rowHeight > scrollTop + viewport ? top + rowHeight - viewport : scrollTop;
}

/** Whether `navigator` belongs to an Apple platform, where ⌘ (Meta) is the command modifier. */
export function inspectorIsMac(navigator) {
  return keyboardIsMac(navigator);
}

/**
 * The `aria-keyshortcuts` value for `combos` such as `mod+k`: `Control+K`, or `Meta+K` on Apple
 * platforms. `mod`, `shift` and `alt` become the ARIA modifier names; single keys are upper-cased.
 */
export function inspectorAriaShortcuts(combos, { mac = false } = {}) {
  const names = { mod: mac ? 'Meta' : 'Control', shift: 'Shift', alt: 'Alt' };
  // A `+` that ends a combo is the plus key itself, not a separator.
  return combos.map(combo => String(combo).split(/\+(?!$)/)
    .map(part => names[part] ?? (part.length === 1 ? part.toUpperCase() : part)).join('+')).join(' ');
}

/**
 * Type-ahead in a list: the index of the next `labels` entry starting with `query` (case-insensitive),
 * searching from `from` (a longer query may stay on the current entry) and wrapping; -1 when none does.
 */
export function inspectorTypeAhead(labels, query, from = -1) {
  const wanted = String(query ?? '').toLocaleLowerCase();
  if (!wanted || !labels.length) return -1;
  // Repeating one letter cycles through the entries starting with it.
  const cycle = wanted.length > 1 && [...wanted].every(char => char === wanted[0]);
  const needle = cycle ? wanted[0] : wanted;
  const start = wanted.length > 1 && !cycle ? Math.max(0, from) : from + 1;
  for (let step = 0; step < labels.length; step += 1) {
    const index = (start + step) % labels.length;
    if (String(labels[index]).toLocaleLowerCase().startsWith(needle)) return index;
  }
  return -1;
}

/** Outline entries whose accessible description contains `query` (case-insensitive); all of them for a blank query. */
export function inspectorFilterEntries(entries, query) {
  const wanted = String(query ?? '').trim().toLocaleLowerCase();
  if (!wanted) return entries;
  return entries.filter(entry => describeEntry(entry).toLocaleLowerCase().includes(wanted)
    || entry.searchText?.some(text => text.toLocaleLowerCase().includes(wanted)));
}

/** Page tabs in page order: `[{id, name, index, current, objects}]` (`objects` counts the page's objects). */
export function inspectorPageTabs(document, currentId) {
  if (!document) return [];
  return document.pageOrder.filter(id => has(document.pages, id)).map((id, index) => ({
    id, name: document.pages[id].name, index, current: id === currentId, objects: document.pages[id].order.length,
  }));
}

/**
 * Layer rows, top-most first: `[{id, name, hidden, locked, index, active, count, selected, canRaise,
 * canLower}]`. `count` counts the layer's non-group objects; `selected` marks layers holding part of the
 * selection; the active layer falls back to the base layer when `activeId` is unknown.
 */
export function inspectorLayerRows(page, activeId, selection = []) {
  const layers = pageLayers(page);
  const counts = new Map(layers.map(layer => [layer.id, 0]));
  for (const id of page.order) {
    const object = page.objects[id];
    if (object.kind === 'group') continue;
    const { id: layerId } = objectLayer(page, object);
    counts.set(layerId, counts.get(layerId) + 1);
  }
  const selected = new Set(selection.filter(id => has(page.objects, id)).map(id => objectLayer(page, page.objects[id]).id));
  const active = layers.some(layer => layer.id === activeId) ? activeId : baseLayer;
  return layers.map((layer, index) => ({
    ...layer, index, active: layer.id === active, count: counts.get(layer.id), selected: selected.has(layer.id),
    canRaise: index < layers.length - 1, canLower: index > 0,
  })).reverse();
}

/** Whether the selection can move to layer `layerId`: visible, unlocked and not already holding all of it. */
export function inspectorCanAssignLayer(page, selection, layerId) {
  const layer = pageLayers(page).find(entry => entry.id === layerId);
  const present = selection.filter(id => has(page.objects, id));
  if (!layer || layer.hidden || layer.locked || !present.length) return false;
  return present.some(id => objectLayer(page, page.objects[id]).id !== layerId);
}

/** `#17202a` or `#ffffff`, whichever reads better on the colour `hex` (for swatch check marks). */
export function inspectorInkOn(hex) {
  const colour = inspectorParseColour(hex);
  if (!colour) return '#17202a';
  const [r, g, b] = [1, 3, 5].map(index => parseInt(colour.slice(index, index + 2), 16) / 255)
    .map(channel => (channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.4 ? '#17202a' : '#ffffff';
}
