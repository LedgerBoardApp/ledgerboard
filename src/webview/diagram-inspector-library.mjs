import { classicShapeRefs, listPacks, resolveShape, searchShapes } from './diagram-packs.mjs';

// Pure model for the Studio's shape library: pack sections grouped by category, search results,
// recently used shapes, preview geometry and roving keyboard movement across the shape grid.

/** The colours library previews render with; the panel's CSS maps them onto theme colours. */
export const libraryPreviewTheme = Object.freeze({
  background: '#fffffe', fill: '#fffffe', stroke: '#000001', text: '#000001', shadow: '#000001',
});

const otherCategory = 'other';

function shapeEntry(shape, packName) {
  return Object.freeze({
    ref: shape.ref, id: shape.id, name: shape.name, pack: shape.pack, packName,
    category: shape.category, keywords: shape.keywords ?? [], size: shape.size,
  });
}

/**
 * A signature that changes whenever the registered packs change, so the panel knows when to rebuild:
 * pack ids, versions and shape counts in registration order.
 */
export function librarySignature(packs = listPacks()) {
  return packs.map(pack => `${pack?.id}@${pack?.version}:${pack?.shapes?.length ?? 0}`).join('|');
}

/**
 * One section per pack, in registration order: `{id, name, description, count, groups, error?}`. Groups
 * follow the pack's category order, skip empty categories and gather shapes with an undeclared category
 * under "Other". A pack whose data cannot be read becomes a section with an `error` and no groups, so one
 * bad pack never breaks the panel.
 */
export function librarySections(packs = listPacks()) {
  return packs.map((pack, index) => {
    const id = typeof pack?.id === 'string' ? pack.id : `pack-${index + 1}`;
    const name = typeof pack?.name === 'string' && pack.name ? pack.name : id;
    try {
      const declared = pack.categories.map(category => ({ id: category.id, name: category.name, shapes: [] }));
      const byId = new Map(declared.map(group => [group.id, group]));
      const other = { id: otherCategory, name: 'Other', shapes: [] };
      for (const shape of pack.shapes) {
        if (typeof shape.ref !== 'string' || typeof shape.name !== 'string') throw new Error('Shape without a ref or name');
        (byId.get(shape.category) ?? other).shapes.push(shapeEntry(shape, name));
      }
      const groups = [...declared, other].filter(group => group.shapes.length)
        .map(group => Object.freeze({ id: group.id, name: group.name, shapes: Object.freeze(group.shapes) }));
      const count = groups.reduce((total, group) => total + group.shapes.length, 0);
      return Object.freeze({ id, name, description: pack.description ?? '', count, groups: Object.freeze(groups) });
    } catch (error) {
      return Object.freeze({
        id, name, description: '', count: 0, groups: Object.freeze([]),
        error: `This pack could not be shown: ${error.message}`,
      });
    }
  });
}

function packNames(packs) {
  return new Map(packs.map(pack => [pack.id, pack.name]));
}

function entryFor(ref, names) {
  const shape = resolveShape(ref);
  return shape ? shapeEntry(shape, names.get(shape.pack) ?? shape.pack) : null;
}

/** Shapes matching `query` (best first, at most `limit`) as library entries; empty for a blank query. */
export function libraryResults(query, { limit = 200, packs = listPacks() } = {}) {
  if (!String(query ?? '').trim()) return [];
  const names = packNames(packs);
  return searchShapes(query, { limit, packs }).map(ref => entryFor(ref, names)).filter(Boolean);
}

/** Recently used refs that still resolve, as library entries, without duplicates, at most `limit`. */
export function libraryRecents(refs, { limit = 12, packs = listPacks() } = {}) {
  const names = packNames(packs);
  const seen = new Set();
  const entries = [];
  for (const ref of Array.isArray(refs) ? refs : []) {
    const entry = typeof ref === 'string' ? entryFor(ref, names) : null;
    if (!entry || !names.has(entry.pack) || seen.has(entry.ref)) continue;
    seen.add(entry.ref);
    entries.push(entry);
    if (entries.length >= limit) break;
  }
  return entries;
}

/**
 * A one-object page that draws `ref` as a preview inside a `cell`×`cell` square with `padding`: the
 * shape keeps its natural aspect ratio. Returns `{page, viewBox}`, or null for an unknown ref.
 */
export function libraryPreview(ref, { cell = 40, padding = 3, strokeWidth = 1.5 } = {}) {
  const shape = resolveShape(ref);
  if (!shape) return null;
  const [width, height] = shape.size;
  const inner = cell - padding * 2;
  const scale = inner / Math.max(width, height, 1);
  const w = Math.max(4, Math.round(width * scale * 100) / 100);
  const h = Math.max(4, Math.round(height * scale * 100) / 100);
  const box = [Math.round((cell - w) * 50) / 100, Math.round((cell - h) * 50) / 100, w, h];
  const classic = Object.hasOwn(classicShapeRefs, shape.ref);
  const object = classic
    ? { kind: shape.ref, box, style: { strokeWidth } }
    : { kind: 'shape', shape: shape.ref, box, style: { strokeWidth } };
  return { page: { name: 'Preview', order: ['preview'], objects: { preview: object } }, viewBox: `0 0 ${cell} ${cell}` };
}

/**
 * The index roving focus moves to in a grid of `count` cells and `columns` columns for `key`
 * (arrows, Home, End, PageUp, PageDown); `index` itself when the key does not move or hits an edge.
 */
export function libraryRovingIndex(index, key, { count, columns = 1, page = 3 } = {}) {
  if (!count) return -1;
  const columnCount = Math.max(1, columns);
  const last = count - 1;
  const current = Math.min(Math.max(0, index), last);
  const moves = {
    ArrowRight: current + 1,
    ArrowLeft: current - 1,
    ArrowDown: current + columnCount,
    ArrowUp: current - columnCount,
    Home: 0,
    End: last,
    PageDown: current + columnCount * page,
    PageUp: current - columnCount * page,
  };
  if (!Object.hasOwn(moves, key)) return current;
  const next = moves[key];
  if (key === 'PageDown') return Math.min(last, next);
  if (key === 'PageUp') return Math.max(0, next);
  return next < 0 || next > last ? current : next;
}

/** A short accessible description of a library entry, such as `Cylinder, Flowchart pack`. */
export function libraryEntryLabel(entry) {
  return `${entry.name}, ${entry.packName} pack`;
}
