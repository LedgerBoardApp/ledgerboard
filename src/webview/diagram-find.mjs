import { has } from './diagram-document.mjs';
import { packRegistryVersion } from './diagram-packs.mjs';
import { outlineEntries } from './diagram-routing.mjs';

// Find is local to a diagram. The outline supplies the reading order and own searchable fields;
// indexes are immutable per page and pack registry, and a query never scans beyond the cap plus one.
export const diagramFindLimit = 10000;
export const diagramFindDebounce = 120;

const indexCache = new WeakMap();

function entriesOf(page) {
  const version = packRegistryVersion();
  let cached = indexCache.get(page);
  if (!cached || cached.version !== version) {
    cached = { version, entries: outlineEntries(page) };
    indexCache.set(page, cached);
  }
  return cached.entries;
}

/** Matches in reading order, from `pageId` when it is in the diagram and then wrapping page order. */
export function diagramFindMatches(document, query, { pageId, scope = 'all', matchCase = false, limit = diagramFindLimit } = {}) {
  const matches = [];
  const raw = typeof query === 'string' ? query.trim() : '';
  if (!document || !raw) return { matches, capped: false };
  const order = document.pageOrder.filter(id => has(document.pages, id));
  const start = order.indexOf(pageId);
  const pages = scope === 'page' ? (start >= 0 ? [pageId] : pageId ? [] : order.slice(0, 1))
    : start >= 0 ? [...order.slice(start), ...order.slice(0, start)] : order;
  const cap = Number.isInteger(limit) && limit >= 0 ? Math.min(limit, diagramFindLimit) : diagramFindLimit;
  const needle = matchCase ? raw : raw.toLowerCase();
  for (const id of pages) {
    for (const entry of entriesOf(document.pages[id])) {
      const match = entry.searchText.some(text => (matchCase ? text : text.toLowerCase()).includes(needle));
      if (!match) continue;
      if (matches.length === cap) return { matches, capped: true };
      matches.push({ pageId: id, id: entry.id, label: entry.label, kindName: entry.kindName });
    }
  }
  return { matches, capped: false };
}

/** The index of an exact match, or -1 when it is no longer in the list. */
export function diagramFindIndex(matches, pageId, id) {
  return matches.findIndex(match => match.pageId === pageId && match.id === id);
}

/** Steps and wraps; with no active match, forwards starts at the first and backwards at the last. */
export function diagramFindStep(count, index, direction = 1) {
  if (!count) return -1;
  if (index < 0) return direction < 0 ? count - 1 : 0;
  return (index + (direction < 0 ? -1 : 1) + count) % count;
}

/** The visible and live-region count, with a plus when the next matching object was cut off. */
export function diagramFindCount(index, count, capped = false) {
  return `${index >= 0 && count ? index + 1 : 0} of ${count.toLocaleString('en-US')}${capped ? '+' : ''}`;
}
