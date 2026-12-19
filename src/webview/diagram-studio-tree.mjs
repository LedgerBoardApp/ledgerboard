// Pure helpers behind the Diagram Studio's diagrams tree and Home gallery: filtering, flattening
// a tree into rows for a roving-tabindex tree view, remapping paths after a rename or move,
// copy names and the short labels shown beside each diagram.
import { diagramStem, diagramTreeLimits } from './diagram-gallery-model.mjs';

export const studioTreeNewDiagram = 'Untitled diagram.ledgerdraw';
export const studioTreeNewFolder = 'New folder';

const dayLength = 86_400_000;
// The hosts report modification times in milliseconds since the epoch; anything before 2000 is a
// placeholder (or a test counter) rather than a real time, so it is not shown.
const earliestTime = 946_684_800_000;

function foldText(text) {
  return String(text).normalize('NFC').toLocaleLowerCase('en');
}

/** The folder that contains `path`; `''` is the top level of the diagrams folder. */
export function studioTreeParent(path) {
  const index = path.lastIndexOf('/');
  return index < 0 ? '' : path.slice(0, index);
}

/** True when `path` is `ancestor` or lies inside it, comparing names the way the hosts do. */
export function studioTreeWithin(path, ancestor) {
  const key = foldText(path);
  const ancestorKey = foldText(ancestor);
  return key === ancestorKey || key.startsWith(`${ancestorKey}/`);
}

/**
 * Maps `path` through a rename or move of `from` to `to`. Returns null when `path` is outside
 * `from`, so callers can drop it after a deletion (`to === null`) or keep it unchanged.
 */
export function studioTreeRemap(path, from, to) {
  if (typeof path !== 'string' || !studioTreeWithin(path, from)) return null;
  if (to === null) return null;
  const rest = path.split('/').slice(from.split('/').length);
  return [to, ...rest].filter(Boolean).join('/');
}

/** A copy of a set of paths after a rename or move (`to` = new path) or a deletion (`to` = null). */
export function studioTreeRemapPaths(paths, from, to) {
  const next = new Set();
  for (const path of paths) {
    if (!studioTreeWithin(path, from)) next.add(path);
    else if (to !== null) next.add(studioTreeRemap(path, from, to));
  }
  return next;
}

/** The text a person reads for a tree node: a diagram's name without its extension. */
export function studioTreeLabel(node) {
  return node.type === 'file' ? diagramStem(node.name) : node.name;
}

function words(text) {
  return foldText(text).split(/\s+/).filter(Boolean);
}

function matchesWords(node, terms) {
  const label = foldText(studioTreeLabel(node));
  return terms.every(term => label.includes(term));
}

function filterNode(node, terms, only, folderMatched) {
  const children = [];
  let matches = 0;
  for (const child of node.children) {
    if (child.type === 'file') {
      if ((!only || only.has(child.path)) && (folderMatched || matchesWords(child, terms))) {
        children.push(child);
        matches += 1;
      }
      continue;
    }
    const inside = folderMatched || (terms.length > 0 && matchesWords(child, terms));
    const nested = filterNode(child, terms, only, inside);
    if (nested.matches > 0 || (!only && (inside || nested.node.children.length > 0))) {
      children.push(nested.node);
      matches += nested.matches;
    }
  }
  return { node: { ...node, children }, matches };
}

/**
 * Keeps the diagrams whose label contains every word of `text` and, when `only` is a set of
 * paths, only those diagrams, plus the folders leading to them. A folder whose own name matches
 * keeps everything inside it that `only` allows. Returns `{tree, matches, total}` where `matches`
 * counts the diagrams kept and `total` counts every diagram in the tree.
 */
export function studioTreeFilter(tree, { text = '', only = null } = {}) {
  const total = studioTreeFiles(tree).length;
  const terms = words(text);
  if (!terms.length && !only) return { tree, matches: total, total };
  const { node, matches } = filterNode(tree, terms, only, false);
  return { tree: node, matches, total };
}

/** Every diagram node in tree order. */
export function studioTreeFiles(tree) {
  const files = [];
  const visit = (node) => {
    for (const child of node.children) {
      if (child.type === 'file') files.push(child);
      else visit(child);
    }
  };
  visit(tree);
  return files;
}

/** Every folder node in tree order, each with its depth (1 = top level). */
export function studioTreeFolders(tree) {
  const folders = [];
  const visit = (node, depth) => {
    for (const child of node.children) {
      if (child.type !== 'folder') continue;
      folders.push({ node: child, depth });
      visit(child, depth + 1);
    }
  };
  visit(tree, 1);
  return folders;
}

/** How many diagrams and subfolders the listing shows below a folder node, at any depth. */
export function studioTreeCounts(node) {
  if (!node?.children) return { diagrams: 0, folders: 0 };
  return { diagrams: studioTreeFiles(node).length, folders: studioTreeFolders(node).length };
}

const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`;

/**
 * The confirmation text for deleting a tree item. The listing only shows diagrams and folders, so a
 * folder is never called empty: it may hold other files, which the hosts refuse to delete.
 */
export function studioTreeDeleteMessage({ type, label, diagrams = 0, folders = 0, standalone = false }) {
  const kind = type === 'folder' ? 'folder' : 'diagram';
  const contents = [diagrams ? plural(diagrams, 'diagram', 'diagrams') : '', folders ? plural(folders, 'subfolder', 'subfolders') : '']
    .filter(Boolean).join(' and ');
  const target = `the ${kind} “${label}”${kind === 'folder' && contents ? ` and its ${contents}` : ''}`;
  const sentences = [standalone ? `This permanently deletes ${target}.` : `This moves ${target} to the trash.`];
  if (kind === 'folder') {
    if (!diagrams) sentences.push('It has no diagrams.');
    sentences.push(`If it ${diagrams || folders ? 'also ' : ''}holds other files, LedgerBoard will not delete it.`);
  }
  sentences.push(standalone ? 'This cannot be undone.' : 'You can restore it from the trash.');
  return sentences.join(' ');
}

/**
 * Flattens the visible part of a tree into rows for a tree view. A folder shows its contents when
 * its path is in `expanded` or when `expandAll` is set (while filtering). Each row carries the
 * ARIA level, position and set size.
 */
export function studioTreeRows(tree, expanded, { expandAll = false } = {}) {
  const rows = [];
  const visit = (node, level) => {
    node.children.forEach((child, index) => {
      const folder = child.type === 'folder';
      const open = folder && (expandAll || expanded.has(child.path));
      rows.push({
        path: child.path,
        name: child.name,
        label: studioTreeLabel(child),
        type: child.type,
        node: child,
        level,
        position: index + 1,
        size: node.children.length,
        parent: node.path,
        expanded: folder ? open : undefined,
        empty: folder ? child.children.length === 0 : undefined,
      });
      if (open) visit(child, level + 1);
    });
  };
  visit(tree, 1);
  return rows;
}

/**
 * Type-ahead for a tree view: the index of the next row whose label starts with `text`. A single
 * character moves past the current row so repeated presses cycle; a longer prefix may stay on it.
 * Returns -1 when nothing matches.
 */
export function studioTreeTypeAhead(rows, text, from) {
  const prefix = foldText(text);
  if (!prefix || !rows.length) return -1;
  const start = prefix.length === 1 ? from + 1 : Math.max(from, 0);
  for (let step = 0; step < rows.length; step += 1) {
    const index = (((start + step) % rows.length) + rows.length) % rows.length;
    if (foldText(rows[index].label).startsWith(prefix)) return index;
  }
  return -1;
}

/** The name of a copy: `Flow.ledgerdraw` → `Flow copy.ledgerdraw`, within the host's name length limit. */
export function studioTreeCopyName(name) {
  const stem = diagramStem(name);
  const extension = name.slice(stem.length);
  const suffix = ` copy${extension}`;
  const kept = stem.slice(0, diagramTreeLimits.name - suffix.length).replace(/[\ud800-\udbff]$/, '').trimEnd();
  return `${kept}${suffix}`;
}

/**
 * Why `path` cannot move into `folder`, or null when it can. A move into the folder that already
 * contains it changes nothing, and a folder cannot move into itself or one of its descendants.
 */
export function studioTreeMoveProblem(path, type, folder) {
  if (foldText(studioTreeParent(path)) === foldText(folder)) return 'It is already in that folder.';
  if (type === 'folder' && folder && studioTreeWithin(folder, path)) return 'A folder cannot move into itself.';
  return null;
}

/**
 * The folders `path` can move into for a "Move to" menu: the top level first, then every folder in
 * tree order. The folder that already holds it is marked `current`; a moved folder's own subtree is
 * left out.
 */
export function studioTreeMoveTargets(tree, path, type) {
  const parentKey = foldText(studioTreeParent(path));
  const targets = [{ path: '', name: '', depth: 0, current: parentKey === '' }];
  for (const { node, depth } of studioTreeFolders(tree)) {
    if (type === 'folder' && studioTreeWithin(node.path, path)) continue;
    targets.push({ path: node.path, name: node.name, depth, current: foldText(node.path) === parentKey });
  }
  return targets;
}

/**
 * Groups diagrams by the folder that holds them, for the Home gallery: the top level first, then
 * folders in tree order. Folders without diagrams of their own are left out.
 */
export function studioTreeSections(tree) {
  const sections = [];
  const visit = (node) => {
    const files = node.children.filter(child => child.type === 'file');
    if (files.length) sections.push({ path: node.path, name: node.name, files });
    for (const child of node.children) if (child.type === 'folder') visit(child);
  };
  visit(tree);
  return sections;
}

/** The most recently modified diagrams, newest first; ties keep tree order. */
export function studioTreeRecent(tree, limit = 6) {
  return studioTreeFiles(tree)
    .map((node, index) => ({ node, index, modified: Number(node.file.modified) || 0 }))
    .filter(item => item.modified >= earliestTime)
    .sort((a, b) => b.modified - a.modified || a.index - b.index)
    .slice(0, limit)
    .map(item => item.node);
}

/** The paths of the diagrams whose metadata links `ticketId`. `metadata` maps a path to `{tickets}`. */
export function studioTreeLinked(metadata, ticketId) {
  const paths = new Set();
  if (!ticketId) return paths;
  for (const [path, value] of metadata) if (value?.tickets?.includes(ticketId)) paths.add(path);
  return paths;
}

/**
 * A short, human modification time: "Just now", "5 min ago", "3 h ago", "Yesterday", "4 days ago",
 * then a date. Returns '' for a missing or placeholder time.
 */
export function studioTreeAge(modified, now, { timeZone } = {}) {
  if (!Number.isFinite(modified) || modified < earliestTime || !Number.isFinite(now)) return '';
  const elapsed = Math.max(0, now - modified);
  if (elapsed < 60_000) return 'Just now';
  if (elapsed < 3_600_000) return `${Math.floor(elapsed / 60_000)} min ago`;
  if (elapsed < dayLength) return `${Math.floor(elapsed / 3_600_000)} h ago`;
  if (elapsed < 2 * dayLength) return 'Yesterday';
  if (elapsed < 7 * dayLength) return `${Math.floor(elapsed / dayLength)} days ago`;
  const options = { day: 'numeric', month: 'short', timeZone };
  const year = new Intl.DateTimeFormat('en', { year: 'numeric', timeZone });
  if (year.format(modified) !== year.format(now)) options.year = 'numeric';
  return new Intl.DateTimeFormat('en', options).format(modified);
}

/** A file size for people: "512 B", "1.5 KB", "2.3 MB". Returns '' for a missing size. */
export function studioTreeBytes(size) {
  if (!Number.isFinite(size) || size < 0) return '';
  if (size < 1024) return `${size} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = size / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value < 10 ? value.toFixed(1).replace(/\.0$/, '') : Math.round(value)} ${units[unit]}`;
}
