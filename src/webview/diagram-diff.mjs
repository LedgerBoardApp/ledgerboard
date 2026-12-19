import { compact, has } from './diagram-document.mjs';
import { decodeDiagram, writeDiagram } from './diagram-codec.mjs';

function union(before, after) {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
}

function change(list, path, key, before, after) {
  if (compact(before[key]) !== compact(after[key])) {
    list.push({ ...path, field: key,
      before: has(before, key) ? structuredClone(before[key]) : null,
      after: has(after, key) ? structuredClone(after[key]) : null });
  }
}

function compareEnd(diff, path, key, before, after) {
  if (!before[key] && !after[key]) return;
  const aBound = typeof before[key]?.[0] === 'string';
  const bBound = typeof after[key]?.[0] === 'string';
  change(aBound || bBound ? diff.topology : diff.movement, path, key, before, after);
}

export function pageObjectChanges(before, after) {
  return [...new Set([...before.order, ...after.order])].flatMap(id => {
    const left = has(before.objects, id) ? before.objects[id] : null;
    const right = has(after.objects, id) ? after.objects[id] : null;
    return compact(left) === compact(right) ? [] : [{ id, before: left, after: right }];
  });
}

// Version 2 bytes normalise color case and group member order, so differences that do not
// survive a save are not reported.
function canonical(document) {
  const bytes = writeDiagram(document);
  return document.version === 2 ? decodeDiagram(bytes) : document;
}

export function diffDiagrams(previous, next) {
  const before = canonical(previous);
  const after = canonical(next);
  const diff = { topology: [], labels: [], appearance: [], movement: [], metadata: [] };
  for (const key of ['title', 'description']) change(diff.labels, {}, key, before, after);
  for (const key of ['version', 'id', 'tickets', 'extensions']) change(diff.metadata, {}, key, before, after);
  change(diff.appearance, {}, 'pageOrder', before, after);
  for (const page of union(before.pages, after.pages)) {
    const a = has(before.pages, page) ? before.pages[page] : null;
    const b = has(after.pages, page) ? after.pages[page] : null;
    if (!a || !b) {
      diff.topology.push({ page, action: a ? 'removed' : 'added' });
      continue;
    }
    for (const key of ['name', 'description']) change(diff.labels, { page }, key, a, b);
    change(diff.metadata, { page }, 'extensions', a, b);
    change(diff.appearance, { page }, 'order', a, b);
    for (const id of union(a.objects, b.objects)) {
      const path = { page, id };
      const left = has(a.objects, id) ? a.objects[id] : null;
      const right = has(b.objects, id) ? b.objects[id] : null;
      if (!left || !right) {
        diff.topology.push({ ...path, kind: (left ?? right).kind, action: left ? 'removed' : 'added' });
        continue;
      }
      for (const key of ['kind', 'shape', 'members']) change(diff.topology, path, key, left, right);
      for (const key of ['from', 'to']) compareEnd(diff, path, key, left, right);
      for (const key of ['box', 'rotation', 'bends', 'chunks']) change(diff.movement, path, key, left, right);
      for (const key of ['text', 'name', 'description']) change(diff.labels, path, key, left, right);
      change(diff.appearance, path, 'style', left, right);
      for (const key of ['locked', 'extensions']) change(diff.metadata, path, key, left, right);
    }
  }
  return diff;
}
