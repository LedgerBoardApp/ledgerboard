import { containerExtension, has, limits } from './diagram-document.mjs';
import { lockedObject, objectLayer, parentGroups, visibleDiagramPage } from './diagram-layers.mjs';
import { endPoint, hitNode, isConnector, isNode, localToWorld, nodeBounds, normalizeBox, objectRotation, pointsBounds, roundUnits, unionBounds, worldToLocal } from './diagram-geometry.mjs';

// Containers are ordinary groups with a visible frame member. The extension is deliberately
// independent of the pack registry: an unknown frame ref still has a box and remains editable as data.
export const containerNamespace = containerExtension;
export const containerDefaults = Object.freeze({ pad: 24, header: 32 });

const indexCache = new WeakMap();

export function containerOf(object) {
  const value = object?.kind === 'group' ? object.extensions?.[containerNamespace] : undefined;
  return value && typeof value === 'object' && !Array.isArray(value) && typeof value.frame === 'string' ? value : undefined;
}

function indexOf(page) {
  if (!indexCache.has(page)) {
    const groups = new Map();
    const frames = new Map();
    for (const [id, object] of Object.entries(page.objects)) {
      const data = containerOf(object);
      if (!data) continue;
      groups.set(id, data);
      if (!frames.has(data.frame)) frames.set(data.frame, id);
    }
    indexCache.set(page, { groups, frames });
  }
  return indexCache.get(page);
}

/** The container whose frame is `id`, or `id` itself when it is a container group. */
export function containerId(page, id) {
  const index = indexOf(page);
  return index.groups.has(id) ? id : index.frames.get(id);
}

/** The visible frame ID of `id` (a container group or its frame), else undefined. */
export function containerFrame(page, id) {
  return indexOf(page).groups.get(containerId(page, id))?.frame;
}

export function containerName(page, id) {
  const group = page.objects[containerId(page, id)];
  const frame = page.objects[containerOf(group)?.frame];
  return [frame?.text, group?.name, frame?.name].find(value => typeof value === 'string' && value.trim())?.trim() || 'Container';
}

/** The screen-reader notice for a selection whose direct container changed in a committed edit. */
export function containerMembershipNotice(before, after, ids = []) {
  if (!before || !after || !ids.length) return undefined;
  if (!indexOf(before).groups.size && !indexOf(after).groups.size) return undefined;
  const old = parentGroups(before);
  const next = parentGroups(after);
  for (const id of ids) {
    const from = old.get(id);
    const to = next.get(id);
    if (from === to) continue;
    const left = containerOf(before.objects[from]);
    const joined = containerOf(after.objects[to]);
    if (left && joined) return `Moved from container ${containerName(before, from)} to container ${containerName(after, to)}.`;
    if (joined) return `Joined container ${containerName(after, to)}.`;
    if (left) return `Removed from container ${containerName(before, from)}.`;
  }
  return undefined;
}

export function containerFits(object) {
  const data = containerOf(object);
  return Boolean(data && data.fit !== false);
}

/** The nearest selection unit, stopping at a container so its members can be selected individually. */
export function selectionRoot(page, id) {
  const visible = visibleDiagramPage(page);
  const index = indexOf(visible);
  const parents = parentGroups(visible);
  if (index.frames.has(id)) return index.frames.get(id);
  let current = id;
  const seen = new Set([id]);
  while (index.groups.has(current) || parents.has(current)) {
    if (index.groups.has(current)) return current;
    const parent = parents.get(current);
    if (parent === undefined || seen.has(parent) || index.groups.has(parent)) return current;
    current = parent;
    seen.add(current);
  }
  return current;
}

/** IDs and names of visible, unlocked destination containers, omitting self and descendants. */
export function containerTargets(page, ids = []) {
  const visible = visibleDiagramPage(page);
  const excluded = new Set();
  const visit = id => {
    if (excluded.has(id)) return;
    excluded.add(id);
    if (page.objects[id]?.kind === 'group') page.objects[id].members.forEach(visit);
  };
  for (const id of ids) visit(containerId(page, id) ?? id);
  return [...indexOf(page).groups].filter(([id, data]) => !excluded.has(id) && has(visible.objects, id)
    && has(visible.objects, data.frame) && !lockedObject(page, id) && !lockedObject(page, data.frame))
    .map(([id]) => ({ id, label: containerName(page, id) }))
    .sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id));
}

/** The frame and descendants paint before their other members without rewriting an imported file. */
export function containerPaintOrder(page) {
  const index = indexOf(page);
  if (!index.groups.size) return page.order;
  const order = [...page.order];
  const rank = new Map(order.map((id, at) => [id, at]));
  const depth = id => {
    let level = 0;
    const parents = parentGroups(page);
    const seen = new Set([id]);
    for (let parent = parents.get(id); parent !== undefined && !seen.has(parent); parent = parents.get(parent)) {
      seen.add(parent);
      if (index.groups.has(parent)) level++;
    }
    return level;
  };
  const groups = [...index.groups].sort(([a], [b]) => depth(a) - depth(b) || rank.get(a) - rank.get(b));
  const visit = (id, found) => {
    if (found.has(id)) return;
    found.add(id);
    const object = page.objects[id];
    if (object?.kind === 'group') object.members.forEach(member => visit(member, found));
  };
  for (const [id, data] of groups) {
    if (!rank.has(data.frame)) continue;
    const layer = objectLayer(page, page.objects[data.frame]).id;
    const descendants = new Set();
    visit(id, descendants);
    descendants.delete(id);
    descendants.delete(data.frame);
    const first = Math.min(...[...descendants].filter(member => rank.has(member) && page.objects[member]?.kind !== 'group'
      && objectLayer(page, page.objects[member]).id === layer)
      .map(member => rank.get(member)));
    const at = rank.get(data.frame);
    if (!Number.isFinite(first) || at <= first) continue;
    order.splice(at, 1);
    order.splice(first, 0, data.frame);
    for (let position = first; position <= at; position++) rank.set(order[position], position);
  }
  return order;
}

/** A frame's body can be picked even when its fill is explicitly `none`. */
export function hitsContainerFrame(page, id, point, tolerance) {
  if (!indexOf(page).frames.has(id)) return false;
  const frame = page.objects[id];
  return isNode(frame) && hitNode({ ...frame, style: { ...frame.style, fill: '#ffffff' } }, point, tolerance);
}

/** The topmost frame hit, choosing an inner frame when several bodies overlap. */
export function preferContainerFrame(page, current, candidate) {
  if (!current) return candidate;
  const owner = id => indexOf(page).frames.get(id);
  const parents = parentGroups(page);
  const candidateSeen = new Set();
  for (let parent = parents.get(owner(candidate)); parent !== undefined && !candidateSeen.has(parent); parent = parents.get(parent)) {
    if (parent === owner(current)) return candidate;
    candidateSeen.add(parent);
  }
  const currentSeen = new Set();
  for (let parent = parents.get(owner(current)); parent !== undefined && !currentSeen.has(parent); parent = parents.get(parent)) {
    if (parent === owner(candidate)) return current;
    currentSeen.add(parent);
  }
  return page.order.indexOf(candidate) > page.order.indexOf(current) ? candidate : current;
}

/** Includes all descendants and nested frames, but not a container's own frame when fitting it. */
export function containerBounds(page, ids, { exclude = new Set() } = {}) {
  const seen = new Set(exclude);
  const visit = id => {
    if (seen.has(id)) return null;
    seen.add(id);
    const object = page.objects[id];
    if (!object) return null;
    if (isNode(object)) return nodeBounds(object);
    if (object.kind === 'group') return unionBounds(object.members.map(visit));
    if (object.kind === 'ink') return pointsBounds(object.chunks.flat());
    if (isConnector(object)) {
      const from = endPoint(page.objects, object.from, object.to);
      const to = endPoint(page.objects, object.to, object.from);
      return pointsBounds([...(from ? [from] : []), ...(object.bends ?? []), ...(to ? [to] : [])]);
    }
    return null;
  };
  return unionBounds(ids.map(visit));
}

/** The fitted box, or the existing frame box when empty. Members on hidden and locked layers count. */
export function containerFitBox(page, id) {
  const data = containerOf(page.objects[id]);
  if (!data) return null;
  const frame = page.objects[data.frame];
  if (!isNode(frame)) return null;
  const bounds = containerBounds(page, page.objects[id].members, { exclude: new Set([data.frame]) });
  if (!bounds) return frame.box.slice();
  const pad = data.pad ?? containerDefaults.pad;
  let [left, top, right, bottom] = bounds;
  if (objectRotation(frame)) {
    const corners = [[left, top], [right, top], [right, bottom], [left, bottom]].map(point => worldToLocal(frame, point));
    [left, top, right, bottom] = pointsBounds(corners);
    const width = Math.max(1, roundUnits(right - left + 2 * pad));
    const height = Math.max(1, roundUnits(bottom - top + 2 * pad + containerDefaults.header));
    const center = localToWorld(frame, [left - pad + width / 2, top - pad - containerDefaults.header + height / 2]);
    return normalizeBox([center[0] - width / 2, center[1] - height / 2, width, height]);
  }
  const x = Math.max(-limits.coordinate, roundUnits(left - pad));
  const y = Math.max(-limits.coordinate, roundUnits(top - pad - containerDefaults.header));
  const width = Math.max(1, Math.min(limits.coordinate - x, roundUnits(right - x + pad)));
  const height = Math.max(1, Math.min(limits.coordinate - y, roundUnits(bottom - y + pad)));
  return normalizeBox([x, y, width, height]);
}

/** Grows a fixed frame only when a member crosses its edge; an empty or manually sized frame stays put. */
export function containerGrowthBox(page, id) {
  const data = containerOf(page.objects[id]);
  const frame = page.objects[data?.frame];
  if (!isNode(frame)) return null;
  const bounds = containerBounds(page, page.objects[id].members, { exclude: new Set([data.frame]) });
  if (!bounds) return null;
  const [left, top, right, bottom] = bounds;
  const corners = [[left, top], [right, top], [right, bottom], [left, bottom]].map(point => worldToLocal(frame, point));
  const [ml, mt, mr, mb] = pointsBounds(corners);
  const [, , width, height] = frame.box;
  if (ml >= 0 && mt >= 0 && mr <= width && mb <= height) return null;
  const pad = data.pad ?? containerDefaults.pad;
  const next = [ml < 0 ? ml - pad : 0, mt < 0 ? mt - pad - containerDefaults.header : 0,
    mr > width ? mr + pad : width, mb > height ? mb + pad : height];
  const [x, y, endX, endY] = next;
  const center = localToWorld(frame, [(x + endX) / 2, (y + endY) / 2]);
  return normalizeBox([center[0] - (endX - x) / 2, center[1] - (endY - y) / 2, endX - x, endY - y]);
}

/** The innermost unlocked visible body containing strictly more than half of `id`'s area. */
export function containerMembershipTarget(page, id) {
  if (!id || !page.objects[id]) return null;
  const own = containerId(page, id);
  const frameOf = containerFrame(page, own);
  const bounds = own && isNode(page.objects[frameOf]) ? nodeBounds(page.objects[frameOf]) : containerBounds(page, [id]);
  if (!bounds) return null;
  const [left, top, right, bottom] = bounds;
  const area = (right - left) * (bottom - top);
  if (area <= 0) return null;
  const parents = parentGroups(page);
  const candidates = containerTargets(page, [own ?? id]);
  const depth = value => {
    let count = 0;
    const seen = new Set([value]);
    for (let parent = parents.get(value); parent !== undefined && !seen.has(parent); parent = parents.get(parent)) {
      seen.add(parent);
      if (indexOf(page).groups.has(parent)) count++;
    }
    return count;
  };
  const size = value => {
    const [fl, ft, fr, fb] = nodeBounds(page.objects[containerFrame(page, value)]);
    return (fr - fl) * (fb - ft);
  };
  let target = null;
  for (const { id: candidate } of candidates) {
    const frame = page.objects[containerFrame(page, candidate)];
    const [fl, ft, fr, fb] = nodeBounds(frame);
    const width = Math.max(0, Math.min(right, fr) - Math.max(left, fl));
    const height = Math.max(0, Math.min(bottom, fb) - Math.max(top, ft));
    if (width * height * 2 <= area) continue;
    if (!target || depth(candidate) > depth(target) || (depth(candidate) === depth(target)
      && size(candidate) < size(target))) target = candidate;
  }
  return target;
}

export function containerOperations(page, operations, { force = [], skip = [], grow = true } = {}) {
  const changed = new Set(force);
  const placed = new Set();
  const frames = new Set();
  if (!operations.length && !changed.size) return [];
  if (!indexOf(page).groups.size && !operations.some(operation => operation.op === 'putObject' && containerOf(operation.object))) return [];
  let objects;
  let order = page.order;
  for (const operation of operations) {
    if (operation.op === 'setOrder') order = operation.order;
    if (operation.op !== 'putObject' && operation.op !== 'removeObject') continue;
    if (operation.op === 'putObject') {
      objects ??= { ...page.objects };
      objects[operation.id] = operation.object;
      if (isNode(operation.object) || operation.object.kind === 'group') {
        if (!has(page.objects, operation.id) || !sameBox(page.objects[operation.id]?.box, operation.object.box)) placed.add(operation.id);
        if (isNode(operation.object) && indexOf(page).frames.has(operation.id)
          && !sameBox(page.objects[operation.id]?.box, operation.object.box)) frames.add(operation.id);
      }
    } else if (has(page.objects, operation.id) || has(objects ?? {}, operation.id)) {
      objects ??= { ...page.objects };
      delete objects[operation.id];
    }
    changed.add(operation.id);
    if (page.objects[operation.id]?.kind === 'group' && operation.object?.kind === 'group') {
      const before = new Set(page.objects[operation.id].members);
      const after = new Set(operation.object.members);
      for (const member of [...before, ...after]) {
        if (before.has(member) !== after.has(member)) changed.add(member);
        if (!before.has(member) && after.has(member)) placed.add(member);
      }
    }
  }
  let effective = objects || order !== page.order ? { ...page, objects: objects ?? page.objects, order } : page;
  const index = indexOf(effective);
  if (!index.groups.size) return [];
  const affected = new Set();
  const growing = new Set();
  const ancestors = (source, id, target) => {
    const parents = parentGroups(source);
    const seen = new Set();
    let current = id;
    while (current !== undefined && !seen.has(current)) {
      seen.add(current);
      const owner = containerId(source, current);
      if (owner && index.groups.has(owner)) target.add(owner);
      current = parents.get(current);
    }
  };
  for (const id of changed) {
    ancestors(page, id, affected);
    if (effective !== page) ancestors(effective, id, affected);
  }
  if (grow) {
    for (const id of placed) {
      ancestors(page, id, growing);
      if (effective !== page) ancestors(effective, id, growing);
    }
  }
  const depth = id => {
    let level = 0;
    const parents = parentGroups(effective);
    const seen = new Set([id]);
    for (let parent = parents.get(id); parent !== undefined && !seen.has(parent); parent = parents.get(parent)) {
      seen.add(parent);
      if (index.groups.has(parent)) level++;
    }
    return level;
  };
  const fitted = new Map();
  const skipped = new Set(skip);
  for (const id of [...affected].sort((a, b) => depth(b) - depth(a))) {
    const object = effective.objects[id];
    if (skipped.has(id)) continue;
    const frame = containerFrame(effective, id);
    if (lockedObject(effective, frame)) continue;
    const fits = containerFits(object);
    if (!fits && (!growing.has(id) || frames.has(frame))) continue;
    const box = fits ? containerFitBox(effective, id) : containerGrowthBox(effective, id);
    if (!box || box.every((value, at) => value === effective.objects[frame].box[at])) continue;
    const next = { ...effective.objects[frame], box };
    fitted.set(frame, next);
    effective = { ...effective, objects: { ...effective.objects, [frame]: next } };
  }
  return [...fitted].map(([id, object]) => ({ op: 'putObject', id, object }));
}

function sameBox(first, second) {
  return Array.isArray(first) && Array.isArray(second) && first.every((value, index) => value === second[index]);
}
