import { idPattern, limits, readDiagram } from './diagram-document.mjs';

export const diagramGalleryLimit = 200;
export const diagramDirectoryLimit = 2000;
export const diagramMetadataBatch = 8;

export function isDiagramGalleryName(name) {
  return typeof name === 'string' && /^[^/\\]+\.ledger\.json$/.test(name)
    && ![...name].some((character) => character.charCodeAt(0) < 32);
}

export async function collectDiagramEntries(handles, register) {
  const entries = [];
  let visited = 0;
  for await (const handle of handles) {
    if (++visited > diagramDirectoryLimit) return { entries, truncated: true };
    if (handle.kind !== 'file' || !isDiagramGalleryName(handle.name)) continue;
    if (entries.length === diagramGalleryLimit) return { entries, truncated: true };
    entries.push({ fileId: register(handle), name: handle.name });
  }
  return { entries, truncated: false };
}

export function diagramRouteId(hash) {
  const id = hash.startsWith('#d=') ? hash.slice(3) : '';
  return idPattern.test(id) ? id : null;
}

export function diagramMetadata(source) {
  if (typeof source !== 'string' || source.length > limits.bytes) return null;
  const result = readDiagram(source);
  if (result.kind !== 'editable') return null;
  const { id, title, tickets } = result.document;
  return { id, title, tickets };
}

export function resolveDiagramRoute(entries, id, truncated) {
  if (truncated || !id) return null;
  const matches = entries.filter((entry) => entry.metadata?.id === id);
  return matches.length === 1 ? matches[0] : null;
}
