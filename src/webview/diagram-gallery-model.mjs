import { idPattern, limits } from './diagram-document.mjs';
import { peekHeader, readDiagram } from './diagram-codec.mjs';

export const diagramGalleryLimit = 200;
export const diagramDirectoryLimit = 2000;
export const diagramMetadataBatch = 8;
// The bytes a lister that reads only the start of a file should read. It holds the longest header
// line without extensions: 4,096-unit title and description written with six-byte escapes, plus
// 500 tickets of up to ten characters. Read the whole file when peekHeader still returns null.
export const diagramHeaderPrefix = 64 * 1024;
// A tree path has at most `depth` segments, so a diagram sits at most five folders below the root.
export const diagramTreeLimits = Object.freeze({ depth: 6, entries: 5000, name: 120 });

// These name rules match src/webview/diagram-tree-rules.js, which the hosts use, so the editor
// never offers a name that a host would refuse. A unit test compares the two on a shared corpus.
const extensions = ['.ledgerdraw', '.ledger.json'];
const nameCollator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

export function isDiagramGalleryName(name) {
  return typeof name === 'string' && /^[^/\\]+\.(?:ledgerdraw|ledger\.json)$/.test(name)
    && ![...name].some((character) => character.charCodeAt(0) < 32);
}

/** A file or folder name that is portable to Windows, macOS and Linux. */
export function isValidFolderName(name) {
  return typeof name === 'string' && name.length > 0 && name.length <= diagramTreeLimits.name
    && !/[/\\:*?"<>|\u0000-\u001f\u007f]/.test(name) && !/^[. ]|[. ]$/.test(name)
    && !/^(?:con|prn|aux|nul|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])$/i.test(name.split('.')[0].trimEnd());
}

function extensionOf(name) {
  const lower = name.toLowerCase();
  return extensions.find(extension => lower.length > extension.length && lower.endsWith(extension)) ?? '';
}

/** New diagrams use .ledgerdraw; an existing legacy .ledger.json name stays valid for renames. */
export function isValidDiagramName(name) {
  return isValidFolderName(name) && extensionOf(name) !== '';
}

export function diagramStem(name) {
  return name.slice(0, name.length - extensionOf(name).length);
}

function nameKey(name) {
  return name.normalize('NFC').toLowerCase();
}

/**
 * Returns wantedName when no taken name collides with it (ignoring case and Unicode composition),
 * otherwise the first free "name 2", "name 3"… with the number placed before the extension.
 */
export function uniqueDiagramName(takenNames, wantedName) {
  if (!isValidFolderName(wantedName)) throw new Error(`Invalid name ${JSON.stringify(wantedName)}`);
  const taken = new Set(Array.from(takenNames, name => nameKey(String(name))));
  if (!taken.has(nameKey(wantedName))) return wantedName;
  const stem = diagramStem(wantedName);
  const extension = wantedName.slice(stem.length);
  const numbered = /^(.*\S) (\d{1,6})$/.exec(stem);
  const base = numbered ? numbered[1] : stem;
  const candidate = number => {
    const suffix = ` ${number}${extension}`;
    return `${base.slice(0, diagramTreeLimits.name - suffix.length).replace(/[\ud800-\udbff]$/, '').trimEnd()}${suffix}`;
  };
  // Every candidate ends in a different number, so at most taken.size of them can collide.
  let number = numbered ? Number(numbered[2]) + 1 : 2;
  let name = candidate(number);
  while (taken.has(nameKey(name)) || !isValidFolderName(name)) name = candidate(++number);
  return name;
}

function compareNames(left, right) {
  return nameCollator.compare(left, right) || (left < right ? -1 : Number(left > right));
}

function sortTree(node) {
  node.children.sort((a, b) => (a.type === b.type ? compareNames(a.name, b.name) : a.type === 'folder' ? -1 : 1));
  const drawings = new Set(node.children.filter(child => child.type === 'file' && extensionOf(child.name) === '.ledgerdraw')
    .map(child => nameKey(diagramStem(child.name))));
  node.children = node.children.filter(child => child.type === 'folder' || extensionOf(child.name) !== '.ledger.json'
    || !drawings.has(nameKey(diagramStem(child.name))));
  for (const child of node.children) sortTree(child);
}

/**
 * Builds the nested gallery tree from flat host entries ({path, type, name, …}). Missing parent
 * folders are synthesised, unsafe or over-deep paths are skipped, and a legacy .ledger.json file
 * is hidden when a .ledgerdraw file with the same stem sits beside it.
 */
export function buildDiagramTree(entries) {
  const root = { name: '', path: '', type: 'folder', children: [], truncated: false };
  const nodes = new Map([['', root]]);
  let count = 0;
  for (const entry of entries) {
    const isFile = entry?.type === 'file';
    if (!isFile && entry?.type !== 'folder') continue;
    const segments = typeof entry.path === 'string' ? entry.path.split('/') : [];
    if (!segments.length || segments.length > diagramTreeLimits.depth || !segments.every(isValidFolderName)
      || (isFile && !isValidDiagramName(segments.at(-1))) || nodes.has(entry.path)) continue;
    let parent = root;
    for (let i = 1; i <= segments.length && parent; i++) {
      const path = segments.slice(0, i).join('/');
      let node = nodes.get(path);
      if (!node) {
        if (count === diagramTreeLimits.entries) {
          root.truncated = true;
          break;
        }
        count += 1;
        const file = isFile && i === segments.length;
        node = { name: segments[i - 1], path, type: file ? 'file' : 'folder', children: [] };
        if (file) node.file = entry;
        nodes.set(path, node);
        parent.children.push(node);
      }
      // A file cannot contain entries, so a path that runs through one is dropped.
      parent = node.type === 'folder' ? node : null;
    }
    if (root.truncated) break;
  }
  sortTree(root);
  return root;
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
  // A .ledgerdraw header is self-contained on line 1, so the gallery never parses the drawing body.
  if (/^\uFEFF?[\t\n\r ]*\[/.test(source)) {
    const header = peekHeader(source);
    return header?.version === 2 ? { id: header.id, title: header.title, tickets: header.tickets } : null;
  }
  const result = readDiagram(source);
  if (result.kind !== 'editable') return null;
  const { id, title, tickets } = result.document;
  return { id, title, tickets };
}

/** Gallery kinds describe shapes, never titles, labels or filenames. */
export function diagramKinds(document) {
  if (typeof document === 'string') {
    try {
      const result = readDiagram(document);
      if (result.kind !== 'editable') return [];
      document = result.document;
    } catch {
      return [];
    }
  }
  const kinds = new Set();
  let flow = false;
  for (const page of Object.values(document?.pages ?? {})) {
    for (const object of Object.values(page.objects ?? {})) {
      if (['rect', 'roundedRect', 'ellipse', 'diamond', 'arrow', 'line'].includes(object.kind)) flow = true;
      if (object.kind !== 'shape' || typeof object.shape !== 'string') continue;
      const ref = object.shape.toLowerCase();
      if (/^(?:azure(?:[-.]|$)|az[-.]|cloud-boundaries\.azure-)/.test(ref)) kinds.add('azure');
      else if (/^(?:aws(?:[-.]|$)|cloud-boundaries\.aws-)/.test(ref)) kinds.add('aws');
      else if (/^(?:gcp(?:[-.]|$)|google[-.]|cloud-boundaries\.(?:google|gcp)-)/.test(ref)) kinds.add('gcp');
      else if (ref.startsWith('flowchart.') || ref.startsWith('basic.') || ref.startsWith('services.')) flow = true;
    }
  }
  if (!kinds.size && flow) kinds.add('flow');
  return ['flow', 'azure', 'aws', 'gcp'].filter(kind => kinds.has(kind));
}

export function resolveDiagramRoute(entries, id, truncated) {
  if (truncated || !id) return null;
  const matches = entries.filter((entry) => entry.metadata?.id === id);
  return matches.length === 1 ? matches[0] : null;
}
