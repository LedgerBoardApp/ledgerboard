import { compact, has, idPattern, limits, limitsV2, requireDiagram } from './diagram-document.mjs';
import { applyTransaction, pageMetadata } from './diagram-transaction.mjs';
import { baseLayer, layerEdit, objectLayer, pageLayers, visibleDiagramPage, withObjectLayer } from './diagram-layers.mjs';
import { isNode, objectKinds, readingOrder } from './diagram-geometry.mjs';
import { resolveShape, shapeRef } from './diagram-packs.mjs';
import { commitEdit, createHistory, redoEdit, setTitleEdit, undoEdit } from './diagram-edits.mjs';
import { diagramStem, isValidFolderName } from './diagram-gallery-model.mjs';
import { readDiagram, upgradeDocument } from './diagram-codec.mjs';
import { createDiagram } from './diagram-editor-model.mjs';
import { diagramTemplatePage } from './diagram-catalog.mjs';
import { mermaidLimits } from './diagram-mermaid.mjs';
import { containerFrame, selectionRoot } from './diagram-containers.mjs';

// Pure state logic behind the Diagram Studio store (`studio-store.js`): tools, settings, default
// styles, selection upkeep, history with selection memory, page duplication, layer commands and the
// file and save-status descriptions the controller shows.

const layerNamespace = 'app.ledgerboard.layers';

export const studioTools = Object.freeze(['select', 'hand', 'rect', 'ellipse', 'diamond', 'rounded', 'text',
  'arrow', 'line', 'pen', 'eraser', 'shape']);
export const studioRecentLimit = 12;
export const studioAutosaveDelay = 300;
export const studioDefaultSettings = Object.freeze({ grid: true, snap: true, guides: true, gridSize: 20, theme: 'auto', facingPorts: false, minimap: false });
export const studioStyleKeys = Object.freeze(['fill', 'stroke', 'strokeWidth', 'opacity', 'dash', 'fontSize',
  'fontFamily', 'fontWeight', 'fontStyle', 'textAlign', 'verticalAlign', 'textColor', 'cornerRadius', 'shadow',
  'roughness', 'arrowStart', 'arrowEnd', 'routing', 'labelPosition']);
/** The longest text (labels, titles, page and layer names) a diagram stores, in UTF-16 code units. */
export const studioLimits = Object.freeze({ text: Math.min(limits.text, limitsV2.text) });

const connectorOnly = new Set(['arrowStart', 'arrowEnd', 'routing', 'labelPosition']);
const nodeOnly = new Set(['fill', 'cornerRadius', 'verticalAlign']);
const textKeys = new Set(['fontSize', 'fontFamily', 'fontWeight', 'fontStyle', 'textAlign', 'verticalAlign', 'textColor']);
const shapeOnly = new Set(['fill', 'stroke', 'strokeWidth', 'dash', 'cornerRadius', 'shadow', 'roughness']);
const themes = new Set(['auto', 'light', 'dark']);

const blockedMessages = Object.freeze({
  locked: 'Unlock the selection or its layer to change it.',
  hidden: 'Show the layer to change objects on it.',
  'layer-locked': 'Unlock the layer to draw on it, or choose another layer.',
  'layer-hidden': 'Show the layer to draw on it, or choose another layer.',
  'read-only': 'This diagram is read-only. Upgrade it to edit.',
  closed: 'Open a diagram first.',
  empty: 'Select something first.',
  base: 'The Base layer cannot be deleted.',
  'last-page': 'A diagram keeps at least one page.',
  'too-long': `Text can be up to ${studioLimits.text.toLocaleString('en-US')} characters. The edit was not applied.`,
  'unknown-container': 'Choose an existing container.',
  'container-cycle': 'A container cannot contain itself or one of its descendants.',
  'container-frame': 'Select the container to move its frame.',
});

/** Merges a settings patch onto `current`, ignoring unknown keys and invalid values. */
export function normalizeStudioSettings(patch, current = studioDefaultSettings) {
  const next = { ...studioDefaultSettings, ...current };
  const source = patch && typeof patch === 'object' ? patch : {};
  for (const key of ['grid', 'snap', 'guides', 'facingPorts', 'minimap']) {
    if (typeof source[key] === 'boolean') next[key] = source[key];
  }
  if (Number.isInteger(source.gridSize) && source.gridSize >= 4 && source.gridSize <= 200) next.gridSize = source.gridSize;
  if (themes.has(source.theme)) next.theme = source.theme;
  return Object.freeze(next);
}

/** Remembers a style patch into the defaults; `null` removes a key and unknown keys are ignored. */
export function studioRememberStyle(defaults, patch) {
  const next = { ...defaults };
  for (const [key, value] of Object.entries(patch ?? {})) {
    if (!studioStyleKeys.includes(key)) continue;
    if (value === null || value === undefined) delete next[key];
    else next[key] = value;
  }
  return Object.freeze(next);
}

/**
 * The style for a new object of `kind`: the page's drawing style, then chosen defaults, overridden by
 * `style`. With no page, only explicit styles apply. Connector keys stay off shapes, fill and corners
 * off connectors, box styling off text objects and text styling off pen strokes.
 */
export function studioStyleFor(kind, defaults, style, page, ref) {
  const connector = kind === 'arrow' || kind === 'line';
  const applies = key => {
    if (connector) return !nodeOnly.has(key);
    if (kind === 'ink') return !connectorOnly.has(key) && !nodeOnly.has(key) && !textKeys.has(key);
    if (kind === 'text') return !connectorOnly.has(key) && !shapeOnly.has(key);
    return !connectorOnly.has(key);
  };
  const merged = { ...studioNewStyle(kind, page, ref) };
  for (const [key, value] of Object.entries(defaults ?? {})) {
    if (applies(key) && value !== null && value !== undefined) merged[key] = value;
  }
  for (const [key, value] of Object.entries(style ?? {})) {
    if (value === null || value === undefined) delete merged[key];
    else merged[key] = value;
  }
  return Object.keys(merged).length ? merged : undefined;
}

const modernShape = Object.freeze({ fill: '#ffffff', stroke: '#2c2941', strokeWidth: 2, textColor: '#272437', fontSize: 16, fontWeight: 'bold', cornerRadius: 8 });
const modernArrow = Object.freeze({ strokeWidth: 2, arrowEnd: 'arrow', routing: 'elbow', cornerRadius: 8 });

function studioNewStyle(kind, page, ref) {
  if (!page) return {};
  const definition = ref ? resolveShape(ref) : undefined;
  if (ref?.startsWith('services.')) return { fontSize: 12 };
  if (definition?.container) {
    return definition.pack === 'cloud-boundaries'
      ? { strokeWidth: 1.5, fontSize: 13, fontWeight: 'bold' } : { fontWeight: 'bold' };
  }
  if (kind === 'ink' || kind === 'text') return {};
  let ordinary = 0;
  let plain = 0;
  for (const object of Object.values(page.objects ?? {})) {
    const reference = shapeRef(object);
    if (!isNode(object) || object.kind === 'text' || reference?.startsWith('services.') || resolveShape(reference)?.container) continue;
    ordinary++;
    if (typeof object.style?.strokeWidth !== 'number') plain++;
  }
  if (plain > ordinary / 2) return {};
  if (kind === 'arrow') return modernArrow;
  if (kind === 'line') return { strokeWidth: 2 };
  const shape = definition?.ref ?? kind;
  const fill = shape === 'diamond' ? '#ddd5ff' : shape === 'annotation.note' ? '#ffe298' : undefined;
  return { ...modernShape, ...(fill ? { fill } : {}) };
}

/** A dot-created copy keeps its source style; only explicitly chosen defaults override it. */
export function studioCloneStyle(kind, source, defaults) {
  return studioStyleFor(kind, source, studioStyleFor(kind, defaults));
}

/** Puts `ref` first in the recent list, without duplicates, keeping at most `limit` entries. */
export function studioPushRecent(list, ref, limit = studioRecentLimit) {
  if (typeof ref !== 'string' || !ref) return list;
  return Object.freeze([ref, ...list.filter(item => item !== ref)].slice(0, limit));
}

/** Reads a stored recent-shape list, dropping anything that is not a short string. */
export function studioReadRecent(text) {
  try {
    const value = JSON.parse(text);
    if (!Array.isArray(value)) return Object.freeze([]);
    return Object.freeze([...new Set(value.filter(item => typeof item === 'string' && item && item.length <= 200))]
      .slice(0, studioRecentLimit));
  } catch {
    return Object.freeze([]);
  }
}

/**
 * The selection `ids` stands for on `page`: each ID that exists and is visible, reduced to its
 * outermost visible group (a group is selected as a whole), without duplicates, in first-seen order.
 */
export function studioPruneSelection(page, ids) {
  if (!page || !Array.isArray(ids)) return Object.freeze([]);
  const visible = visibleDiagramPage(page);
  return Object.freeze([...new Set(ids.filter(id => typeof id === 'string' && has(visible.objects, id))
    .map(id => selectionRoot(page, id)).filter(id => has(visible.objects, id)))]);
}

/** Whether two selections hold the same IDs in the same order. */
export function studioSameSelection(a, b) {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

/** Every visible object that can be selected on its own: top-level objects, not group members. */
export function studioSelectableIds(page) {
  const visible = visibleDiagramPage(page);
  const members = new Set();
  for (const id of visible.order) {
    const object = visible.objects[id];
    if (object.kind === 'group') {
      for (const member of object.members) if (containerFrame(page, id) !== member) members.add(member);
    }
  }
  return visible.order.filter(id => !members.has(id) && containerFrame(page, id) !== id);
}

/**
 * The next selection when stepping `step` through the page: shapes in reading order, then the other
 * visible objects in paint order, each grouped object standing in for its outermost group at the
 * group's first position. Wraps around; with nothing selected it starts at the first or last.
 */
export function studioStepSelection(page, selection, step) {
  const visible = visibleDiagramPage(page);
  const shapes = readingOrder(visible);
  const seen = new Set(shapes);
  const order = [...new Set([...shapes, ...visible.order.filter(id => !seen.has(id) && visible.objects[id].kind !== 'group')]
    .map(id => selectionRoot(page, id)))];
  for (const id of visible.order) {
    const frame = containerFrame(page, id);
    if (frame && !order.includes(id)) order.push(id);
  }
  if (!order.length) return Object.freeze([]);
  const current = selection.length ? order.indexOf(selectionRoot(page, selection.at(-1))) : -1;
  const direction = step < 0 ? -1 : 1;
  const index = current < 0 ? (direction > 0 ? 0 : order.length - 1) : (current + direction + order.length) % order.length;
  return Object.freeze([order[index]]);
}

/** A history that remembers, beside each inverse, the page and selection before and after the edit. */
export function createStudioHistory() {
  return { edits: createHistory(), undoMeta: [], redoMeta: [] };
}

export function studioHistoryState(history) {
  return Object.freeze({ canUndo: history.edits.undo.length > 0, canRedo: history.edits.redo.length > 0 });
}

/** Commits `operations` as one undo step and records `meta` ({before, after}) with it. */
export function studioCommit(history, document, operations, meta) {
  const next = commitEdit(history.edits, document, operations);
  history.undoMeta.push(meta);
  // commitEdit drops the oldest inverse at the history limit; drop its meta with it.
  while (history.undoMeta.length > history.edits.undo.length) history.undoMeta.shift();
  history.redoMeta.length = 0;
  return next;
}

/** Undoes the latest step: `{document, meta}` (restore `meta.before`), or null when there is none. */
export function studioUndo(history, document) {
  const next = undoEdit(history.edits, document);
  if (!next) return null;
  const meta = history.undoMeta.pop();
  history.redoMeta.push(meta);
  return { document: next, meta };
}

/** Redoes the latest undone step: `{document, meta}` (restore `meta.after`), or null when there is none. */
export function studioRedo(history, document) {
  const next = redoEdit(history.edits, document);
  if (!next) return null;
  const meta = history.redoMeta.pop();
  history.undoMeta.push(meta);
  return { document: next, meta };
}

function copyName(names, name) {
  const base = `${name} copy`.slice(0, limits.text);
  if (!names.has(base)) return base;
  let number = 2;
  while (names.has(`${base} ${number}`.slice(0, limits.text))) number++;
  return `${base} ${number}`.slice(0, limits.text);
}

/** Copies page `pageId` with its objects and layers into a new page placed right after it. */
export function studioDuplicatePageEdit(document, pageId) {
  requireDiagram(has(document.pages, pageId), `Unknown page ${pageId}`);
  const { pages } = document.version >= 2 ? limitsV2 : limits;
  requireDiagram(document.pageOrder.length < pages, `A diagram can have at most ${pages} pages`);
  let number = 1;
  while (has(document.pages, `p${number}`)) number++;
  const id = `p${number}`;
  const source = document.pages[pageId];
  const names = new Set(document.pageOrder.map(page => document.pages[page].name));
  const page = { ...structuredClone(source), name: copyName(names, source.name) };
  const order = [...document.pageOrder];
  order.splice(order.indexOf(pageId) + 1, 0, id);
  return { operations: [{ op: 'putPage', id, page }, { op: 'setPageOrder', order }], pageId: id, select: [] };
}

/** Why new objects cannot go on layer `layerId` of `page`, or undefined when they can. */
export function studioLayerBlocker(page, layerId) {
  const layer = pageLayers(page).find(item => item.id === layerId);
  if (!layer) return undefined;
  if (layer.hidden) return 'layer-hidden';
  return layer.locked ? 'layer-locked' : undefined;
}

/** Puts the objects that `operations` create on page `pageId` onto layer `layerId`. */
export function studioPlaceOnLayer(document, pageId, operations, layerId) {
  const page = document.pages[pageId];
  if (!page || !layerId || layerId === baseLayer || !pageLayers(page).some(layer => layer.id === layerId)) return operations;
  return operations.map(operation => (operation.op === 'putObject' && operation.page === pageId && !has(page.objects, operation.id)
    ? { ...operation, object: withObjectLayer(operation.object, layerId) }
    : operation));
}

/** Whether `operations` create an object on page `pageId`. */
export function studioCreatesObjects(document, pageId, operations) {
  const page = document.pages[pageId];
  return Boolean(page) && operations.some(operation => operation.op === 'putObject' && operation.page === pageId
    && !has(page.objects, operation.id));
}

function removeLayerEdit(document, pageId, id) {
  const page = document.pages[pageId];
  const layers = pageLayers(page);
  requireDiagram(layers.some(layer => layer.id === id), `Unknown layer ${id}`);
  if (id === baseLayer) return { operations: [], reason: 'base' };
  const remaining = layers.filter(layer => layer.id !== id);
  const extensions = { ...page.extensions };
  if (remaining.length === 1 && remaining[0].name === 'Base' && !remaining[0].hidden && !remaining[0].locked) {
    delete extensions[layerNamespace];
  } else {
    extensions[layerNamespace] = remaining;
  }
  const metadata = { ...pageMetadata(page) };
  if (Object.keys(extensions).length) metadata.extensions = extensions;
  else delete metadata.extensions;
  const operations = [{ op: 'setPageMetadata', id: pageId, metadata }];
  for (const objectId of page.order) {
    const object = page.objects[objectId];
    if (objectLayer(page, object).id === id) {
      operations.push({ op: 'putObject', page: pageId, id: objectId, object: withObjectLayer(object, baseLayer) });
    }
  }
  return { operations, layerId: baseLayer };
}

/**
 * The layer commands: `add` (optional name), `rename`, `toggleVisible`, `toggleLocked`, `move` (step) and
 * `remove`, which keeps the layer's objects by moving them to the Base layer. Returns
 * `{operations, layerId, reason?}`; `layerId` is the layer to make active afterwards.
 */
export function studioLayerEdit(document, pageId, action, id, value) {
  requireDiagram(has(document.pages, pageId), `Unknown page ${pageId}`);
  if (action === 'remove') return removeLayerEdit(document, pageId, id);
  if (action === 'add') {
    const added = layerEdit(document, pageId, 'add');
    const name = typeof value === 'string' ? value.trim() : '';
    if (!name) return added;
    const next = applyTransaction(document, added.operations).document;
    const renamed = layerEdit(next, pageId, 'rename', added.layerId, name);
    if (renamed.reason) return { operations: [], reason: renamed.reason };
    return { operations: renamed.operations, layerId: added.layerId };
  }
  const actions = { rename: 'rename', toggleVisible: 'hide', toggleLocked: 'lock', move: 'move' };
  requireDiagram(has(actions, action), `Unknown layer action ${action}`);
  return layerEdit(document, pageId, actions[action], id, value);
}

/**
 * The sentence announced when an edit is refused for `reason`. For `too-long`, the `length` of the
 * refused text (when known) adds how far over the limit it is.
 */
export function studioBlockedMessage(reason, { length } = {}) {
  if (reason === 'too-long' && Number.isInteger(length) && length > studioLimits.text) {
    const over = (length - studioLimits.text).toLocaleString('en-US');
    return `Text can be up to ${studioLimits.text.toLocaleString('en-US')} characters; this is ${over} over. The edit was not applied.`;
  }
  return blockedMessages[reason] ?? 'That change is not possible here.';
}

/** The length of the longest text among `values`, or 0 when none is text. */
export function studioLongestText(...values) {
  return values.reduce((longest, value) => (typeof value === 'string' && value.length > longest ? value.length : longest), 0);
}

export const studioNoticeWindow = 1500;

/**
 * Lets a notice (a message and its tone) through at most once per `window` milliseconds, so one
 * refusal reached twice at once (Ctrl+S committing a draft and then saving, a held key) is shown and
 * announced once. `admit(message, tone)` is false for an empty message or a repeat inside the window.
 */
export function createStudioNoticeGate({ window = studioNoticeWindow, now = () => Date.now() } = {}) {
  const shown = new Map();
  return Object.freeze({
    admit(message, tone) {
      if (!message) return false;
      const time = now();
      for (const [key, at] of shown) {
        if (time - at >= window || time < at) shown.delete(key);
      }
      const key = `${tone ?? ''}\n${message}`;
      if (shown.has(key)) return false;
      shown.set(key, time);
      return true;
    },
  });
}

/** Whether any of `values` is text longer than a diagram stores; such an edit is refused, never shortened. */
export function studioTooLong(...values) {
  return values.some((value) => typeof value === 'string' && value.length > studioLimits.text);
}

/**
 * Whether pasting `payload` would store over-long text. A copied selection (`copyPayload`) is checked
 * object by object when it is pasted; any other text becomes one text object and must fit.
 */
export function studioPasteTooLong(payload) {
  if (!studioTooLong(payload)) return false;
  try {
    return JSON.parse(payload)?.ledgerdraw !== 'clip';
  } catch {
    return true;
  }
}

/**
 * The registry of inputs holding a value that is not committed yet, such as an inspector field being
 * typed in. `register({id, label, flush})` returns `{set(dirty), clear()}`: `set(true)` marks the input
 * pending, `set(false)` marks it committed or cancelled and `clear()` forgets it. Registering an id
 * again replaces the earlier input, whose handle then does nothing. `flushAll()` asks each pending input,
 * in registration order, to commit its value through `flush()`; an input stays pending when its flush
 * throws or returns `false` or `{ok: false}` (other than `unchanged`). A flush that starts while another
 * runs does nothing. It returns `{ok, flushed, failed}`, `failed` naming the inputs still pending.
 * `onChange(pending)` runs whenever `hasPending()` changes.
 */
export function createStudioPending({ onChange, onError } = {}) {
  const entries = new Map();
  let pending = false;
  let flushing = false;

  const dirty = () => [...entries.values()].filter((entry) => entry.dirty);
  function notify() {
    const now = dirty().length > 0;
    if (now === pending) return;
    pending = now;
    onChange?.(now);
  }

  function register({ id, label, flush } = {}) {
    requireDiagram(typeof id === 'string' && id.length > 0, 'A pending input needs an id.');
    requireDiagram(typeof flush === 'function', 'A pending input needs a flush function.');
    const entry = { id, label: typeof label === 'string' && label ? label : id, flush, dirty: false };
    entries.set(id, entry);
    notify();
    const live = () => entries.get(id) === entry;
    return Object.freeze({
      set(value) {
        if (!live()) return;
        entry.dirty = value === true;
        notify();
      },
      clear() {
        if (!live()) return;
        entries.delete(id);
        notify();
      },
    });
  }

  function committed(outcome) {
    return outcome !== false && !(outcome && typeof outcome === 'object' && outcome.ok === false && outcome.reason !== 'unchanged');
  }

  function flushAll() {
    if (flushing) {
      const failed = labels();
      return { ok: failed.length === 0, flushed: 0, failed };
    }
    flushing = true;
    let flushed = 0;
    try {
      for (const entry of dirty()) {
        if (entries.get(entry.id) !== entry || !entry.dirty) continue;
        let outcome;
        try {
          outcome = entry.flush();
        } catch (error) {
          onError?.(error);
          outcome = false;
        }
        if (!committed(outcome)) continue;
        if (entries.get(entry.id) === entry) entry.dirty = false;
        flushed++;
      }
    } finally {
      flushing = false;
      notify();
    }
    const failed = labels();
    return { ok: failed.length === 0, flushed, failed };
  }

  function labels() {
    return dirty().map((entry) => entry.label);
  }

  /** Forgets every input without committing it, for example when another document opens. */
  function discard() {
    entries.clear();
    notify();
  }

  return Object.freeze({ register, hasPending: () => pending, flushAll, labels, discard });
}

/** A readable message for an error thrown by a document edit. */
export function studioErrorMessage(error) {
  const message = String(error?.message ?? error ?? '');
  if (/connections: cycle/.test(message)) return 'This connection would create a cycle, which version 1 diagrams do not allow.';
  if (/two different shapes/.test(message)) return 'Connect two different shapes.';
  if (/too many objects/.test(message)) return 'The diagram has reached its object limit.';
  if (/Invalid transaction length/.test(message)) return 'That change is too large to apply at once.';
  return message || 'That change could not be applied.';
}

/** Splits a tree path into its folder (`''` at the root) and leaf name. */
export function studioPathParts(path) {
  const value = typeof path === 'string' ? path : '';
  const index = value.lastIndexOf('/');
  return { folder: index < 0 ? '' : value.slice(0, index), name: index < 0 ? value : value.slice(index + 1) };
}

export function studioJoinPath(folder, name) {
  return folder ? `${folder}/${name}` : name;
}

const pathKey = (path) => path.normalize('NFC').toLowerCase();

/**
 * Whether tree path `path` is `ancestor` or lies inside it, comparing names as a case-insensitive file
 * system does. The empty ancestor (the diagrams folder itself) never matches.
 */
export function studioPathWithin(path, ancestor) {
  if (typeof path !== 'string' || typeof ancestor !== 'string' || !path || !ancestor) return false;
  const key = pathKey(path);
  const prefix = pathKey(ancestor);
  return key === prefix || key.startsWith(`${prefix}/`);
}

/** The path of `path` after `oldPath` was renamed or moved to `newPath`, or null when it is not affected. */
export function studioMovedPath(path, oldPath, newPath) {
  if (typeof newPath !== 'string' || !newPath || !studioPathWithin(path, oldPath)) return null;
  return [newPath, ...path.split('/').slice(oldPath.split('/').length)].join('/');
}

/** The format of a diagram file name: `ledger.json` for legacy names, else `ledgerdraw`. */
export function studioFileFormat(name) {
  return typeof name === 'string' && /\.ledger\.json$/i.test(name) ? 'ledger.json' : 'ledgerdraw';
}

/**
 * Checks a diagram name typed by a person: surrounding spaces are trimmed and a `.ledgerdraw` or
 * `.ledger.json` ending is dropped. Returns `{ok, stem}` or `{ok: false, reason}`.
 */
export function studioDiagramName(value) {
  const stem = diagramStem(String(value ?? '').trim()).trim();
  if (!stem) return { ok: false, reason: 'Enter a name.' };
  if (!isValidFolderName(`${stem}.ledgerdraw`)) {
    return { ok: false, reason: 'Use a name without / \\ : * ? " < > | that does not start or end with a dot or space.' };
  }
  return { ok: true, stem };
}

/**
 * The store's `file` description from what the host reported and the loaded document. Legacy
 * `.ledger.json` files and version 1 documents are read-only until upgraded.
 */
export function studioFileState(file, document) {
  if (!file) return null;
  const name = file.name ?? studioPathParts(file.path).name;
  const format = studioFileFormat(name);
  const legacy = format === 'ledger.json' || document?.version === 1;
  return Object.freeze({
    fileId: file.fileId ?? null,
    path: file.path ?? null,
    name: name ?? '',
    stem: diagramStem(name ?? ''),
    format,
    readOnly: legacy || file.readOnly === true,
    legacy,
    newInGallery: file.newInGallery === true,
    gallery: file.gallery === true || typeof file.path === 'string',
    ...(file.sample === true ? { sample: true } : {}),
    tickets: Object.freeze([...(document?.tickets ?? [])]),
  });
}

function clock(at) {
  const date = new Date(at);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

/** The human save-status text for `status`; `detail` explains `attention`. */
export function studioSaveMessage(status, { at, detail, readOnly } = {}) {
  if (status === 'saving') return 'Saving…';
  if (status === 'dirty') return 'Unsaved changes';
  if (status === 'attention') return detail || 'Not saving automatically right now.';
  if (status === 'draft') return detail || 'Draft: not saved to a folder yet. Download or save a copy to keep it.';
  if (readOnly) return 'Read-only';
  return Number.isFinite(at) ? `Saved at ${clock(at)}` : 'All changes saved';
}

/** The short save-chip label for `status`; a draft whose confirmed download has every change reads `Downloaded`. */
export function studioSaveLabel(status, { readOnly = false, downloaded = false } = {}) {
  if (status === 'saving') return 'Saving…';
  if (status === 'dirty') return 'Unsaved changes';
  if (status === 'attention') return 'Needs attention';
  if (status === 'draft') return downloaded ? 'Downloaded' : 'Draft — not saved yet';
  return readOnly ? 'Read-only' : 'Saved';
}

/**
 * The save status the controller shows for the open diagram. `external` (a pause message) wins, then a
 * running save; a diagram without a file is a `draft` (`Downloaded` once a confirmed download has every
 * change); otherwise it is `dirty` or `saved`.
 */
export function studioSaveStatus({ external = null, saving = false, fileId = null, versionCopy = false, backup = false,
  dirty = false, readOnly = false, at = null, name = '' } = {}) {
  const save = (status, detail, downloaded = false) => Object.freeze({
    status,
    label: studioSaveLabel(status, { readOnly, downloaded }),
    message: studioSaveMessage(status, { at, detail, readOnly }),
    at,
  });
  if (external) return save('attention', `Not saving automatically: ${external}`);
  if (saving) return save('saving');
  if (!fileId) {
    if (backup) return save('draft', 'Downloaded: the copy you kept has every change. It is not saved to a folder.', true);
    if (versionCopy) return save('draft', `A local copy of ${name || 'an earlier version'}. Save a copy to keep it.`);
    return save('draft');
  }
  return save(dirty ? 'dirty' : 'saved');
}

/**
 * A new version 2 diagram titled `stem`: blank, from a built-in `template`, from diagram `source` text
 * (version 1 text is upgraded) or from a reviewed `document`. A `ticket` is linked to it.
 */
export function studioNewDocument({ id, stem, ticket, template, source, document }) {
  let next = document;
  if (!next && typeof source === 'string') {
    const read = readDiagram(source);
    requireDiagram(read.kind === 'editable', `This diagram uses format version ${read.version}, which LedgerBoard cannot open.`);
    next = read.document;
  }
  const blank = !next;
  next ??= createDiagram({ id, title: stem });
  if (next.version === 1) next = upgradeDocument(next);
  const operations = [];
  if (blank && template && template !== 'blank') {
    operations.push({ op: 'putPage', id: next.pageOrder[0], page: diagramTemplatePage(template, { version: 2 }) });
  }
  const tickets = [...next.tickets];
  if (ticket && !tickets.includes(ticket)) tickets.push(ticket);
  if (next.title !== stem || tickets.length !== next.tickets.length) {
    const metadata = Object.fromEntries(['description', 'extensions'].filter((key) => has(next, key)).map((key) => [key, next[key]]));
    operations.push({ op: 'setMetadata', metadata: { ...metadata, title: stem, tickets } });
  }
  return operations.length ? applyTransaction(next, operations).document : next;
}

/** `document` retitled after the stem of file `name`; version 1 documents and matching titles are returned as is. */
export function studioAdoptStem(document, name) {
  if (document?.version !== 2 || typeof name !== 'string') return document;
  const stem = diagramStem(name).trim();
  if (!stem) return document;
  const { operations } = setTitleEdit(document, stem);
  return operations.length ? applyTransaction(document, operations).document : document;
}

/**
 * Reads the Mermaid import ID mapping: one `sourceId existingId` pair per line. Returns a plain object
 * and throws a readable error for a malformed or repeated line.
 */
export function studioReadMapping(source) {
  const text = String(source ?? '');
  if (text.length > mermaidLimits.objects * 140) throw new Error('The ID mapping is too large.');
  const mapping = new Map();
  for (const [index, raw] of text.split('\n').entries()) {
    const line = raw.trim();
    if (!line) continue;
    const [from, to, extra] = line.split(/\s+/);
    if (!idPattern.test(from) || !to || !idPattern.test(to) || extra || mapping.has(from)) {
      throw new Error(`Mapping line ${index + 1}: enter one unique source ID followed by an existing node ID.`);
    }
    mapping.set(from, to);
  }
  return Object.fromEntries(mapping);
}

/** One line describing an object record for a proposal review ("Not present" when it is absent). */
export function studioDescribeRecord(record, id) {
  if (!record) return 'Not present';
  const { kind, box, from, to, ...fields } = record;
  const end = (point) => point.join(', ');
  const geometry = box ? `; box ${box.join(', ')}` : from && to ? `; from ${end(from)} to ${end(to)}` : '';
  const details = Object.entries(fields).map(([field, value]) => `${field}: ${compact(value)}`).join('; ');
  return `${objectKinds[kind] ?? kind} ${id}${geometry}${details ? `; ${details}` : ''}`;
}

/** The text of a "compare with the file" report from a `diffDiagrams(local, disk)` result. */
export function studioCompareText(diff) {
  const lines = ['Your diagram → file on disk'];
  const value = (part) => String(JSON.stringify(part) ?? '').slice(0, 140);
  for (const [section, entries] of Object.entries(diff)) {
    if (!entries.length) continue;
    lines.push(`${section}: ${entries.length}`);
    for (const entry of entries.slice(0, 10)) {
      const label = [entry.page, entry.id, entry.field].filter(Boolean).join(' / ');
      lines.push(`${label}: ${entry.action || `${value(entry.before)} → ${value(entry.after)}`}`);
    }
  }
  return lines.length > 1 ? lines.join('\n') : 'The diagram on disk has the same content.';
}
