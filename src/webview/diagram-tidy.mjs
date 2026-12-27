import { has, limits, requireDiagram } from './diagram-document.mjs';
import { containerFrame, containerId, containerOf, containerOperations } from './diagram-containers.mjs';
import { boxCenter, facingPort, isConnector, isNode, nodeBounds, pointsBounds, roundUnits, snapToGrid, unionBounds, worldToLocal } from './diagram-geometry.mjs';
import { lockedInSelection, lockedObject, objectLayer, parentGroups, visibleDiagramPage } from './diagram-layers.mjs';
import { connectorBundle, connectorBundleGap, connectorEnds, connectorGeometry, expandGroups, routesAroundObstacles, withConnectorRoute } from './diagram-routing.mjs';
import { isDiagramStarterPage } from './diagram-catalog.mjs';

// Local, non-destructive diagram tidying. No layout, clocks, DOM or mutation are involved.
export const diagramTidyTolerance = Object.freeze({ max: 12, fraction: 0.15 });

const epsilon = 1e-8;
// A check is a shape state or a candidate overlap; one budget spans every pass, sweep and attempt.
const tidyWorkLimit = 50_000;
const maxPasses = 12;
const maxSweeps = 16;
const lexical = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const at = (bounds, axis, feature) => bounds[axis] + (bounds[axis + 2] - bounds[axis]) * feature;
const point = ([x, y], dx, dy) => [roundUnits(x + dx), roundUnits(y + dy)];

function workBudget(options) {
  let remaining = tidyWorkLimit, exhausted = false;
  const spend = () => {
    if (exhausted) return false;
    if (typeof options.work === 'function' ? !options.work() : remaining-- <= 0) exhausted = true;
    return !exhausted;
  };
  spend.available = () => !exhausted;
  return spend;
}

function idsOf(ids) {
  return [...new Set(typeof ids === 'string' ? [ids] : ids)].sort(lexical);
}

function scope(page, id) {
  const parents = parentGroups(page);
  const seen = new Set([id]);
  for (let parent = parents.get(id); parent !== undefined && !seen.has(parent); parent = parents.get(parent)) {
    seen.add(parent);
    if (containerOf(page.objects[parent])) return parent;
  }
  return null;
}

function unitId(page, id) {
  const parents = parentGroups(page);
  let current = id;
  const seen = new Set([id]);
  for (let parent = parents.get(current); parent !== undefined && !seen.has(parent); parent = parents.get(parent)) {
    if (containerOf(page.objects[parent])) break;
    seen.add(parent);
    current = parent;
  }
  return current;
}

function hiddenId(page, visible, id) {
  const parents = parentGroups(page);
  const seen = new Set();
  for (let current = id; current !== undefined && !seen.has(current); current = parents.get(current)) {
    seen.add(current);
    if (has(page.objects, current) && (!has(visible.objects, current) || objectLayer(page, page.objects[current]).hidden)) return true;
  }
  return false;
}

function fixedUnit(page, visible, id) {
  const leaves = expandGroups(page, [id]);
  return [...leaves].some(member => hiddenId(page, visible, member) || lockedObject(page, member));
}

function unitBounds(page, id, seen = new Set()) {
  if (seen.has(id)) return null;
  seen.add(id);
  const object = page.objects[id];
  if (isNode(object)) return nodeBounds(object);
  if (object?.kind === 'group') return unionBounds(object.members.map(member => unitBounds(page, member, seen)));
  if (object?.kind === 'ink') return pointsBounds(object.chunks.flat());
  return null;
}

function unitNodes(page, id, found = new Set()) {
  if (found.has(id)) return found;
  found.add(id);
  const object = page.objects[id];
  if (object?.kind === 'group') for (const member of object.members) unitNodes(page, member, found);
  return new Set([...found].filter(member => isNode(page.objects[member])));
}

function unitsOf(page, visible, selected) {
  const ids = new Set();
  const add = id => {
    if (!has(page.objects, id)) return;
    const object = page.objects[id];
    if (containerOf(object)) {
      for (const member of object.members) if (isNode(page.objects[member]) && member !== containerFrame(page, id)) add(member);
      return;
    }
    if (isNode(object) || object?.kind === 'group' && unitNodes(page, id).size) ids.add(unitId(page, id));
  };
  if (selected.length) {
    for (const id of selected) add(id);
  } else {
    for (const id of Object.keys(page.objects).sort(lexical)) {
      const object = page.objects[id];
      if (containerFrame(page, id) === id) continue;
      if (isNode(object) || object?.kind === 'group' && unitNodes(page, id).size) add(id);
    }
  }
  const result = new Map();
  for (const id of [...ids].sort(lexical)) {
    const bounds = unitBounds(page, id);
    const frame = containerFrame(page, id);
    const leaves = unitNodes(page, id);
    result.set(id, { id, scope: scope(page, id), bounds, base: bounds.slice(), fixed: Boolean(frame) || fixedUnit(page, visible, id), anchors: new Map(), lines: new Map(),
      nodes: leaves, size: Math.min(...[...leaves].map(member => Math.min(page.objects[member].box[2], page.objects[member].box[3]))) });
  }
  return result;
}

function tolerance(a, b) {
  return Math.min(diagramTidyTolerance.max, diagramTidyTolerance.fraction * Math.min(a.size, b.size));
}

function median(values) {
  const list = [...values].sort((a, b) => a - b);
  const middle = Math.floor(list.length / 2);
  return list.length % 2 ? list[middle] : (list[middle - 1] + list[middle]) / 2;
}

function clusters(units, axis) {
  const candidates = [];
  for (const index of [0, 1, 2]) {
    const values = [...units].sort((a, b) => at(a.bounds, axis, index / 2) - at(b.bounds, axis, index / 2) || lexical(a.id, b.id));
    for (let start = 0; start < values.length;) {
      let end = start + 1;
      while (end < values.length && at(values[end].bounds, axis, index / 2) - at(values[start].bounds, axis, index / 2)
        <= tolerance(values[end], values[start]) + epsilon) end++;
      if (end - start > 1) {
        const members = values.slice(start, end);
        const anchor = members.filter(item => item.fixed);
        const target = anchor.length ? median(anchor.map(item => at(item.bounds, axis, index / 2)))
          : median(members.map(item => at(item.bounds, axis, index / 2)));
        const distance = members.filter(item => !item.fixed).reduce((sum, item) => sum + Math.abs(target - at(item.bounds, axis, index / 2)), 0);
        candidates.push({ members, index, target, distance });
      }
      start = end;
    }
  }
  candidates.sort((a, b) => b.members.length - a.members.length || a.distance - b.distance
    || Math.abs(a.index - 1) - Math.abs(b.index - 1) || a.index - b.index || a.target - b.target
    || lexical(a.members[0].id, b.members[0].id));
  const assigned = new Set();
  const chosen = [];
  for (const candidate of candidates) {
    const available = candidate.members.filter(item => !assigned.has(item.id));
    if (available.length < 2) continue;
    for (const item of available) assigned.add(item.id);
    const anchor = available.filter(item => item.fixed);
    const target = anchor.length ? median(anchor.map(item => at(item.bounds, axis, candidate.index / 2)))
      : median(available.map(item => at(item.bounds, axis, candidate.index / 2)));
    chosen.push({ ...candidate, members: available, target });
  }
  return chosen;
}

function boundsAfter(item, dx, dy) {
  const bounds = item.bounds;
  return [bounds[0] + dx, bounds[1] + dy, bounds[2] + dx, bounds[3] + dy];
}

function delta(item, dx, dy) {
  const [left, top, right, bottom] = item.bounds;
  const x = Math.min(limits.coordinate - right, Math.max(-limits.coordinate - left, dx));
  const y = Math.min(limits.coordinate - bottom, Math.max(-limits.coordinate - top, dy));
  item.bounds = boundsAfter(item, roundUnits(x), roundUnits(y));
}

function align(units, axis) {
  const groups = clusters(units, axis);
  for (const group of groups) {
    const key = group.members.map(item => item.id).sort(lexical).join('|');
    for (const item of group.members) {
      if (item.fixed) continue;
      item.anchors.set(axis, key);
      item.lines.set(axis, group);
      const change = roundUnits(group.target - at(item.bounds, axis, group.index / 2));
      if (axis) delta(item, 0, change);
      else delta(item, change, 0);
    }
  }
  return groups;
}

function interrupted(items, axis, others) {
  const members = new Set(items.map(item => item.id));
  const across = 1 - axis;
  const low = Math.min(...items.map(item => item.bounds[across]));
  const high = Math.max(...items.map(item => item.bounds[across + 2]));
  return others.some(other => !members.has(other.id) && other.bounds[across] < high - epsilon && other.bounds[across + 2] > low + epsilon
    && other.bounds[axis] < items.at(-1).bounds[axis] && other.bounds[axis + 2] > items[0].bounds[axis + 2]);
}

function equalise(group, axis, others) {
  const items = [...group.members].sort((a, b) => at(a.bounds, axis, 0.5) - at(b.bounds, axis, 0.5)
    || a.bounds[axis] - b.bounds[axis] || lexical(a.id, b.id));
  if (items.length < 3 || interrupted(items, axis, others)) return;
  const size = item => item.bounds[axis + 2] - item.bounds[axis];
  const gaps = items.slice(1).map((item, index) => item.bounds[axis] - items[index].bounds[axis + 2]);
  const between = (first, last) => (items[last].bounds[axis] - items[first].bounds[axis + 2]
    - items.slice(first + 1, last).reduce((sum, item) => sum + size(item), 0)) / (last - first);
  const gap = Math.max(0, between(0, items.length - 1));
  if (gaps.every(value => Math.abs(value - gap) < epsilon)) return;
  const move = (item, target) => {
    const change = roundUnits(target - item.bounds[axis]);
    const line = item.lines.get(axis)?.members ?? [item];
    for (const member of line.some(other => other.fixed) ? [item] : line) {
      if (axis) delta(member, 0, change);
      else delta(member, change, 0);
    }
  };
  const fixed = items.map((item, index) => item.fixed ? index : -1).filter(index => index >= 0);
  if (fixed.length) {
    const firstGap = fixed.length > 1 ? between(fixed[0], fixed[1]) : gap;
    const lastGap = fixed.length > 1 ? between(fixed.at(-2), fixed.at(-1)) : gap;
    for (let index = 0; index < fixed.length; index++) {
      const first = fixed[index], last = fixed[index + 1];
      if (last === undefined) break;
      const spacing = Math.max(0, between(first, last));
      if (between(first, last) < 0) continue;
      let cursor = items[first].bounds[axis + 2] + spacing;
      for (let member = first + 1; member < last; member++) {
        move(items[member], cursor);
        cursor += size(items[member]) + spacing;
      }
    }
    const before = Math.max(0, firstGap);
    const after = Math.max(0, lastGap);
    let cursor = items[fixed[0]].bounds[axis] - before;
    for (let index = fixed[0] - 1; index >= 0; index--) {
      move(items[index], cursor - size(items[index]));
      cursor -= size(items[index]) + before;
    }
    cursor = items[fixed.at(-1)].bounds[axis + 2] + after;
    for (let index = fixed.at(-1) + 1; index < items.length; index++) {
      move(items[index], cursor);
      cursor += size(items[index]) + after;
    }
    return;
  }
  let cursor = items[0].bounds[axis + 2] + gap;
  for (let index = 1; index < items.length - 1; index++) {
    const item = items[index];
    move(item, cursor);
    cursor += size(item) + gap;
  }
  const last = items.at(-1);
  if (last.bounds[axis] < cursor) move(last, cursor);
}

function order(a, b, axis) {
  const ac = at(a.base, axis, 0.5), bc = at(b.base, axis, 0.5);
  return ac !== bc ? (ac < bc ? -1 : 1) : lexical(a.id, b.id);
}

function canOverlap(a, b) {
  return a.scope === b.scope;
}

function overlapPush(a, b, axis, depth, grid) {
  const sign = order(a, b, axis);
  const [left, right] = sign < 0 ? [a, b] : [b, a];
  const shared = left.anchors?.get(axis) && left.anchors.get(axis) === right.anchors?.get(axis);
  const leftFixed = left.fixed || !shared && left.anchors?.has(axis);
  const rightFixed = right.fixed || !shared && right.anchors?.has(axis);
  if (!grid) {
    if (leftFixed) return [[right, depth]];
    if (rightFixed) return [[left, -depth]];
    const first = Math.floor(depth * 50) / 100;
    return [[left, -first], [right, roundUnits(depth - first)]];
  }
  const steps = Math.ceil(depth / grid);
  const leftSteps = leftFixed ? 0 : rightFixed ? steps : Math.floor(steps / 2);
  return [[left, -leftSteps * grid], [right, (steps - leftSteps) * grid]];
}

function separation(a, b, axis) {
  const [left, right] = order(a, b, axis) < 0 ? [a, b] : [b, a];
  return left.bounds[axis + 2] - right.bounds[axis];
}

function anchored(a, b, axis) {
  const shared = a.anchors?.get(axis) && a.anchors.get(axis) === b.anchors?.get(axis);
  return (a.fixed || a.anchors?.has(axis)) && (b.fixed || b.anchors?.has(axis)) && !shared;
}

function pairPush(page, a, b, grid) {
  if (a.fixed && b.fixed || !canOverlap(a, b)) return false;
  const x = Math.min(a.bounds[2], b.bounds[2]) - Math.max(a.bounds[0], b.bounds[0]);
  const y = Math.min(a.bounds[3], b.bounds[3]) - Math.max(a.bounds[1], b.bounds[1]);
  if (x <= epsilon || y <= epsilon) return false;
  const xOrder = Math.abs(at(a.base, 0, 0.5) - at(b.base, 0, 0.5));
  const yOrder = Math.abs(at(a.base, 1, 0.5) - at(b.base, 1, 0.5));
  const dx = separation(a, b, 0), dy = separation(a, b, 1);
  let axis = dx < dy || dx === dy && xOrder >= yOrder ? 0 : 1;
  if (anchored(a, b, axis)) {
    if (anchored(a, b, 1 - axis)) return false;
    axis = 1 - axis;
  }
  const push = overlapPush(a, b, axis, roundUnits(axis ? dy : dx), grid);
  let changed = false;
  for (const [item, amount] of push) {
    if (!amount || item.fixed) continue;
    const before = item.bounds.slice();
    if (axis) delta(item, 0, amount);
    else delta(item, amount, 0);
    if (!same(before, item.bounds)) changed = true;
  }
  return changed;
}

function positions(units, work) {
  const result = [];
  for (const unit of units) {
    if (!work()) return null;
    result.push(`${unit.id}:${unit.bounds.join(',')}`);
  }
  return result.join('|');
}

function resolveOverlaps(page, units, grid = 0, work) {
  const ordered = [...units].sort((a, b) => lexical(a.id, b.id));
  const initial = ordered.map(unit => unit.bounds.slice());
  const seen = new Map();
  const touched = [];
  for (let sweep = 0; sweep < maxSweeps; sweep++) {
    if (!work()) return;
    const state = positions(ordered, work);
    if (state === null) return;
    if (seen.has(state)) {
      const cycle = new Set(touched.slice(seen.get(state)).flatMap(entry => [...entry]));
      for (const [index, unit] of ordered.entries()) {
        if (cycle.has(unit.id)) unit.bounds = initial[index].slice();
      }
      return;
    }
    seen.set(state, touched.length);
    let changed = false;
    const moving = new Set();
    const sweep = [...ordered].sort((a, b) => a.bounds[0] - b.bounds[0] || lexical(a.id, b.id));
    for (let i = 0; i < sweep.length; i++) {
      for (let j = i + 1; j < sweep.length && sweep[j].bounds[0] < sweep[i].bounds[2]; j++) {
        if (!work()) return;
        const a = sweep[i], b = sweep[j], beforeA = a.bounds.slice(), beforeB = b.bounds.slice();
        if (pairPush(page, a, b, grid)) {
          changed = true;
          if (!same(beforeA, a.bounds)) moving.add(a.id);
          if (!same(beforeB, b.bounds)) moving.add(b.id);
        }
      }
    }
    touched.push(moving);
    if (!changed) return;
  }
}

function commonFeatures(members, axis) {
  return [0, 0.5, 1].filter(feature => {
    if (members.length === 1) return feature === 0;
    const values = members.map(member => at(member.bounds, axis, feature));
    return Math.max(...values) - Math.min(...values) < epsilon;
  });
}

function snap(units, grid) {
  for (const axis of [0, 1]) {
    const done = new Set();
    for (const unit of units) {
      const line = unit.lines.get(axis);
      if (unit.fixed || done.has(unit) || line?.members.some(member => member.fixed)) continue;
      const members = line?.members ?? [unit];
      const changes = commonFeatures(members, axis).map(feature => {
        const value = at(members[0].bounds, axis, feature);
        return snapToGrid(value, grid) - value;
      }).sort((a, b) => Math.abs(a) - Math.abs(b));
      const change = changes[0] ?? 0;
      for (const member of members) {
        done.add(member);
        if (axis) delta(member, 0, change);
        else delta(member, change, 0);
      }
    }
  }
}

function groupedScope(page, units) {
  const groups = new Map();
  for (const unit of units) {
    const key = unit.scope;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(unit);
  }
  return groups;
}

function moveLeaves(page, unit, dx, dy, changed) {
  for (const id of expandGroups(page, [unit.id])) {
    const object = page.objects[id];
    if (object?.kind === 'group' || !object || hiddenId(page, visibleDiagramPage(page), id) || lockedObject(page, id)) continue;
    if (isNode(object)) changed.set(id, { ...object, box: [...point(object.box, dx, dy), object.box[2], object.box[3]] });
    else if (object.kind === 'ink') changed.set(id, { ...object, chunks: object.chunks.map(chunk => chunk.map(item => point(item, dx, dy))) });
    else if (isConnector(object)) {
      const next = { ...object };
      for (const key of ['from', 'to']) if (typeof object[key][0] !== 'string') next[key] = point(object[key], dx, dy);
      if (object.bends) next.bends = object.bends.map(item => point(item, dx, dy));
      if (!same(next, object)) changed.set(id, next);
    }
  }
}

function tidiness(page, units, all, grid, work) {
  let overlaps = 0, aligned = 0, even = 0;
  const groups = groupedScope(page, units);
  const inside = new Set(units);
  const outside = all.filter(item => !inside.has(item));
  const features = new Map(units.map(unit => {
    work();
    return [unit, [0, 1].map(axis => [0, 0.5, 1].map(feature => at(unit.bounds, axis, feature)))];
  }));
  const overlap = (a, b) => a[0] < b[2] - 1 && b[0] < a[2] - 1 && a[1] < b[3] - 1 && b[1] < a[3] - 1;
  for (const group of groups.values()) {
    for (let index = 0; index < group.length; index++) {
      const unit = group[index], own = features.get(unit);
      for (let next = index + 1; next < group.length; next++) {
        const other = group[next], theirs = features.get(other);
        for (const axis of [0, 1]) if (own[axis].some((value, feature) => Math.abs(value - theirs[axis][feature]) < 0.5)) aligned++;
        if (overlap(unit.bounds, other.bounds)) overlaps++;
      }
      for (const other of outside) if (other.scope === unit.scope && overlap(unit.bounds, other.bounds)) overlaps++;
    }
  }
  const shift = new Map();
  for (const unit of units) for (const id of unit.nodes) shift.set(id, [unit.bounds[0] - unit.base[0], unit.bounds[1] - unit.base[1]]);
  let straight = 0;
  for (const object of Object.values(page.objects)) {
    if (!isConnector(object) || typeof object.from[0] !== 'string' || typeof object.to[0] !== 'string') continue;
    const ends = connectorEnds(page, object);
    if (!ends) continue;
    const [from, to] = [ends.start ?? ends[0], ends.end ?? ends[1]].map(end => Array.isArray(end) ? end : [end.x, end.y]);
    const [a, b] = [shift.get(object.from[0]) ?? [0, 0], shift.get(object.to[0]) ?? [0, 0]];
    if (Math.abs(from[0] + a[0] - to[0] - b[0]) < 0.5 || Math.abs(from[1] + a[1] - to[1] - b[1]) < 0.5) straight++;
  }
  for (const group of groups.values()) {
    for (const axis of [0, 1]) {
      for (const cluster of clusters(group, axis)) {
        if (cluster.members.length < 3) continue;
        const along = 1 - axis;
        const items = [...cluster.members].sort((a, b) => a.bounds[along] - b.bounds[along]);
        const gaps = items.slice(1).map((item, index) => item.bounds[along] - items[index].bounds[along + 2]);
        if (Math.max(...gaps) - Math.min(...gaps) < 1) even++;
      }
    }
  }
  const moved = units.reduce((sum, unit) => sum + Math.abs(unit.bounds[0] - unit.base[0]) + Math.abs(unit.bounds[1] - unit.base[1]), 0);
  const snapped = grid ? units.filter(unit => [0, 1].every(axis => {
    const line = unit.lines.get(axis);
    return commonFeatures(line?.members ?? [unit], axis).some(feature => {
      const value = at(unit.bounds, axis, feature);
      return Math.abs(value - snapToGrid(value, grid)) < epsilon;
    });
  })).length : 0;
  return { overlaps, straight, score: straight * 3 + aligned + even * 2 + snapped / 100, moved };
}

function followBoundaryEnds(page, changed, fit, visible) {
  if (!changed.size && !fit.length || !Object.values(page.objects).some(object => isConnector(object) && [object.from, object.to]
    .some(end => typeof end[0] === 'string' && containerFrame(page, end[0]) === end[0]))) return;
  const next = { ...page, objects: { ...page.objects, ...Object.fromEntries(changed) } };
  const frames = new Set(fit.map(operation => operation.id));
  for (const operation of fit) next.objects[operation.id] = operation.object;
  for (const id of page.order) {
    let object = next.objects[id];
    if (!isConnector(object) || hiddenId(page, visible, id) || lockedObject(page, id)) continue;
    const old = page.objects[id];
    if (old.bends?.length || ![old.from, old.to].some(end => typeof end[0] === 'string'
      && Array.isArray(end[1]) && containerFrame(page, end[0]) === end[0])) continue;
    const original = connectorEnds(page, old);
    const geometry = connectorGeometry(page, id);
    if (!original || !geometry || geometry.routing !== 'elbow') continue;
    const near = Math.min(Math.abs(original[0].x - original[1].x), Math.abs(original[0].y - original[1].y)) <= diagramTidyTolerance.max;
    if (geometry.points.length !== 2 && !near) continue;
    for (const [index, key] of ['from', 'to'].entries()) {
      const end = object[key], other = object[index ? 'from' : 'to'];
      if (typeof end[0] !== 'string' || !Array.isArray(end[1]) || typeof other[0] !== 'string'
        || !changed.has(other[0]) && !frames.has(end[0]) && !changed.has(end[0])
        || containerFrame(page, end[0]) !== end[0] || hiddenId(page, visible, end[0]) || lockedObject(page, end[0])) continue;
      const [x, y] = end[1];
      const axis = (x === 0 || x === 1) && y > 0 && y < 1 ? 1 : (y === 0 || y === 1) && x > 0 && x < 1 ? 0 : -1;
      if (axis < 0) continue;
      const frame = next.objects[end[0]], ends = connectorEnds(next, object);
      if (!isNode(frame) || !ends) continue;
      const opposite = ends[1 - index], own = ends[index];
      const coordinate = axis ? 'y' : 'x';
      if (Math.abs(own[coordinate] - opposite[coordinate]) < epsilon) continue;
      const local = worldToLocal(frame, [opposite.x, opposite.y]);
      const fraction = local[axis] / frame.box[axis + 2];
      if (fraction <= 0 || fraction >= 1) continue;
      const pin = end[1].slice();
      pin[axis] = Math.round(fraction * 1000) / 1000;
      if (pin[axis] === end[1][axis]) continue;
      const updated = { ...object, [key]: [end[0], pin] };
      if (same(updated, old)) changed.delete(id);
      else changed.set(id, updated);
      next.objects[id] = updated;
      object = updated;
    }
  }
}

/** Tidy node units in `ids` (at least two), or all page scopes when empty. `snap` is opt-in for pure callers. */
export function tidyDiagram(document, pageId, ids = [], options = {}) {
  requireDiagram(has(document.pages, pageId), `Unknown page ${pageId}`);
  requireDiagram(options && typeof options === 'object' && !Array.isArray(options), 'Tidy options must be an object');
  requireDiagram(options.work === undefined || typeof options.work === 'function', 'Tidy work budget must be a function');
  const page = document.pages[pageId];
  const select = idsOf(ids);
  if (!select.length && isDiagramStarterPage(page, document.version)) return { operations: [], select, moved: 0, movedIds: [] };
  const visible = visibleDiagramPage(page);
  const units = unitsOf(page, visible, select);
  if (select.length && units.size < 2) return { operations: [], select, moved: 0, movedIds: [] };
  const target = new Set(units.keys());
  const all = select.length ? unitsOf(page, visible, []) : units;
  const obstacles = new Map();
  for (const [id, item] of all) if (!target.has(id)) obstacles.set(id, { ...item, fixed: true });
  for (const id of page.order) {
    if (containerFrame(page, id) !== id) continue;
    const bounds = unitBounds(page, id);
    if (!bounds) continue;
    const owner = containerId(page, id);
    const nodes = unitNodes(page, id);
    obstacles.set(id, { id, scope: scope(page, owner), bounds, base: bounds.slice(), fixed: true, nodes, size: Math.min(page.objects[id].box[2], page.objects[id].box[3]) });
  }
  const combined = [...units.values(), ...obstacles.values()];
  const grid = options.snap === true ? (options.gridSize ?? 20) : 0;
  requireDiagram(!grid || Number.isInteger(grid) && grid >= 4 && grid <= 200, 'Grid size must be an integer from 4 to 200');
  const work = workBudget(options);
  const scopeGroups = groupedScope(page, units.values());
  const list = [...units.values()];
  const settle = (from, even, step) => {
    if (!work()) return null;
    for (const [index, unit] of list.entries()) unit.bounds = from.bounds[index].slice();
    const seen = new Set();
    for (let pass = 0; pass < maxPasses; pass++) {
      if (!work()) break;
      const state = positions(list, work);
      if (state === null || seen.has(state)) break;
      seen.add(state);
      for (const unit of list) {
        unit.anchors.clear();
        unit.lines.clear();
      }
      const rows = align(list, 1);
      const columns = align(list, 0);
      if (even) {
        for (const scopeId of scopeGroups.keys()) {
          const others = combined.filter(item => item.scope === scopeId);
          const inside = cluster => ({ ...cluster, members: cluster.members.filter(item => item.scope === scopeId) });
          for (const cluster of rows) equalise(inside(cluster), 0, others);
          for (const cluster of columns) equalise(inside(cluster), 1, others);
        }
      }
      resolveOverlaps(page, combined, 0, work);
      if (!work.available()) break;
      if (step) {
        snap(list, step);
        resolveOverlaps(page, combined, step, work);
      }
      if (!work.available() || positions(list, work) === state) break;
    }
    return { bounds: list.map(unit => unit.bounds.slice()), ...tidiness(page, list, combined, grid, work) };
  };
  for (const axis of [0, 1]) for (const line of clusters(list, axis)) for (const unit of line.members) unit.lines.set(axis, line);
  const before = { bounds: list.map(unit => unit.base.slice()), ...tidiness(page, list, combined, grid, work) };
  let best = before;
  for (let round = 0; round < 8 && work.available(); round++) {
    const attempts = [];
    for (const [even, step] of [...(grid ? [[true, grid], [false, grid]] : []), [true, 0], [false, 0]]) {
      if (!work.available()) break;
      const attempt = settle(best, even, step);
      if (attempt && (attempt.overlaps < best.overlaps || attempt.overlaps === best.overlaps && attempt.straight >= best.straight && attempt.score > best.score)) attempts.push(attempt);
    }
    attempts.sort((a, b) => a.overlaps - b.overlaps || b.straight - a.straight || b.score - a.score || a.moved - b.moved);
    if (!attempts.length) break;
    best = attempts[0];
  }
  for (const [index, unit] of list.entries()) unit.bounds = best.bounds[index];
  const changed = new Map();
  const moved = [];
  for (const unit of units.values()) {
    if (unit.fixed) continue;
    const dx = roundUnits(unit.bounds[0] - unit.base[0]), dy = roundUnits(unit.bounds[1] - unit.base[1]);
    if (!dx && !dy) continue;
    moveLeaves(page, unit, dx, dy, changed);
    for (const id of unit.nodes) if (changed.has(id)) moved.push(id);
  }
  const skip = page.order.filter(id => containerOf(page.objects[id]) && (hiddenId(page, visible, id) || hiddenId(page, visible, containerFrame(page, id))));
  let operations = [...changed].sort(([a], [b]) => lexical(a, b)).map(([id, object]) => ({ op: 'putObject', page: pageId, id, object }));
  const fit = containerOperations(page, operations, { skip });
  followBoundaryEnds(page, changed, fit, visible);
  operations = [...changed].sort(([a], [b]) => lexical(a, b)).map(([id, object]) => ({ op: 'putObject', page: pageId, id, object }));
  for (const operation of fit) if (!changed.has(operation.id)) operations.push({ ...operation, page: pageId });
  operations.sort((a, b) => lexical(a.id, b.id));
  const movedIds = [...new Set(moved)].sort(lexical);
  return { operations, select, moved: movedIds.length, movedIds };
}

function normal(a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1], length = Math.hypot(dx, dy);
  return [dx / length, dy / length, length];
}

function cross(a, b) { return a[0] * b[1] - a[1] * b[0]; }
function dot(a, b) { return a[0] * b[0] + a[1] * b[1]; }
function collinear(a, b, c) { return Math.abs(cross([b[0] - a[0], b[1] - a[1]], [c[0] - b[0], c[1] - b[1]])) <= epsilon; }

function compactPins(pins, keepLoops = false) {
  const result = [];
  for (const next of pins) {
    if (result.length && same(result.at(-1), next)) continue;
    const repeated = keepLoops ? -1 : result.findIndex(item => same(item, next));
    if (repeated >= 0) { result.length = repeated + 1; continue; }
    while (result.length >= 2 && collinear(result.at(-2), result.at(-1), next)) {
      const a = result.at(-2), b = result.at(-1);
      const forward = dot([b[0] - a[0], b[1] - a[1]], [next[0] - b[0], next[1] - b[1]]);
      if (forward >= -epsilon) {
        if (forward > epsilon) { result.pop(); continue; }
        break;
      }
      result.pop();
      if (same(result.at(-1), next)) { result.pop(); break; }
      if (result.length >= 2 && collinear(result.at(-2), result.at(-1), next)) continue;
      break;
    }
    result.push(next);
  }
  return result;
}

function pinsOf(page, object) {
  const ends = connectorEnds(page, object);
  requireDiagram(ends, 'Connector endpoints must reference existing nodes');
  return [[ends[0].x, ends[0].y], ...(object.bends ?? []), [ends[1].x, ends[1].y]];
}

function preserveLoop(object, pins) {
  return typeof object.from[0] === 'string' && object.from[0] === object.to[0] || same(pins[0], pins.at(-1));
}

function editableConnector(page, visible, id) {
  const object = page.objects[id];
  if (!isConnector(object) || lockedInSelection(page, [id]) || hiddenId(page, visible, id)) return false;
  return [object.from, object.to].every(end => typeof end[0] !== 'string'
    || (isNode(page.objects[end[0]]) && !lockedObject(page, end[0]) && !hiddenId(page, visible, end[0])));
}

function targetConnectors(page, visible, select) {
  if (!select.length) return Object.keys(page.objects).filter(id => editableConnector(page, visible, id)).sort(lexical);
  const chosen = expandGroups(page, select);
  return Object.keys(page.objects).filter(id => {
    const object = page.objects[id];
    return editableConnector(page, visible, id) && (chosen.has(id) || [object.from, object.to].some(end => chosen.has(end[0]) && isNode(page.objects[end[0]])));
  }).sort(lexical);
}

function facing(page, end, other, bends) {
  if (typeof end[0] !== 'string' || typeof other[0] === 'string' && end[0] === other[0]) return end;
  const node = page.objects[end[0]];
  const target = bends ?? (typeof other[0] === 'string' ? boxCenter(page.objects[other[0]].box) : other);
  return [end[0], facingPort(node.box, target)];
}

function facingEnds(document, page, object) {
  if (typeof object.from[0] === 'string' && object.from[0] === object.to[0]) return object;
  if (document.version >= 2) {
    const next = { ...object };
    for (const key of ['from', 'to']) if (typeof object[key][0] === 'string') next[key] = [object[key][0], 'auto'];
    return next;
  }
  return { ...object, from: facing(page, object.from, object.to, object.bends?.[0]),
    to: facing(page, object.to, object.from, object.bends?.at(-1)) };
}

function segment(a, b, id, index) {
  const direction = normal(a, b);
  const [dx, dy, length] = direction;
  const sign = dx < -epsilon || Math.abs(dx) <= epsilon && dy < 0 ? -1 : 1;
  const u = [dx * sign, dy * sign];
  const line = cross(u, a);
  return { id, index, a, b, u, length, line, min: dot(u, a), max: dot(u, b), key: `${roundUnits(u[0])},${roundUnits(u[1])}:${roundUnits(line)}` };
}

function laneGroups(paths) {
  const byLine = new Map();
  for (const [id, pins] of paths) {
    for (let index = 0; index < pins.length - 1; index++) {
      const entry = segment(pins[index], pins[index + 1], id, index);
      if (entry.min > entry.max) [entry.min, entry.max] = [entry.max, entry.min];
      if (!byLine.has(entry.key)) byLine.set(entry.key, []);
      byLine.get(entry.key).push(entry);
    }
  }
  const groups = [];
  for (const entries of byLine.values()) {
    entries.sort((a, b) => a.min - b.min || a.max - b.max || lexical(a.id, b.id));
    let current = null;
    for (const entry of entries) {
      if (!current || entry.min >= current.max - epsilon) {
        current = { entries: [], max: entry.max };
        groups.push(current);
      }
      current.entries.push(entry);
      current.max = Math.max(current.max, entry.max);
    }
  }
  return groups.filter(group => new Set(group.entries.map(entry => entry.id)).size > 1).map(group => ({
    entries: group.entries, ids: [...new Set(group.entries.map(entry => entry.id))].sort(lexical),
    normal: [-group.entries[0].u[1], group.entries[0].u[0]],
  }));
}

function gapFor(page, ids, normal) {
  const bundle = connectorBundle(page, ids[0]);
  const members = ids.filter(id => bundle.includes(id));
  return connectorBundleGap(page, members.length > 1 ? members : ids, normal);
}

function laneOffsets(page, groups, targets) {
  const assigned = new Map();
  for (const group of groups) {
    const editable = group.ids.filter(id => targets.has(id));
    if (!editable.length) continue;
    const fixed = group.ids.filter(id => !targets.has(id));
    const gap = gapFor(page, group.ids, group.normal);
    const offset = id => {
      if (!fixed.length) return (group.ids.indexOf(id) - (group.ids.length - 1) / 2) * gap;
      const remaining = group.ids.filter(member => !targets.has(member) && !page.objects[member].bends?.length);
      const fixedLanes = remaining.length > 1 ? (remaining.length - 1) / 2 * gap : 0;
      const index = editable.indexOf(id);
      const sign = group.ids.indexOf(id) % 2 ? 1 : -1;
      return sign * (fixedLanes + (Math.floor(index / 2) + 1) * gap);
    };
    for (const entry of group.entries) {
      if (!targets.has(entry.id)) continue;
      if (!assigned.has(entry.id)) assigned.set(entry.id, new Map());
      const offsets = assigned.get(entry.id);
      offsets.set(entry.index, { offset: offset(entry.id), normal: group.normal, group: group.ids.join('|') });
    }
  }
  return assigned;
}

function shifted(a, b, c, first, second, previous, amount) {
  const v = normal(a, b), w = normal(b, c);
  const determinant = cross(v, w);
  const t = cross([second[0] * amount - first[0] * previous, second[1] * amount - first[1] * previous], w) / determinant;
  return point(b, first[0] * previous + v[0] * t, first[1] * previous + v[1] * t);
}

function lanePins(pins, offsets, stubs = true) {
  const count = pins.length - 1;
  const output = [pins[0]];
  const append = item => {
    if (!same(output.at(-1), item)) output.push(item);
  };
  const stub = (a, normal, distance) => {
    const [dx, dy, length] = normal;
    const reach = Math.min(length / 3, 20);
    return point(a, dx * reach + normal[3] * distance, dy * reach + normal[4] * distance);
  };
  for (let index = 0; index < count; index++) {
    const a = pins[index], b = pins[index + 1], value = offsets.get(index);
    if (!value?.offset) {
      if (stubs || !offsets.get(index + 1)?.offset) append(b);
      continue;
    }
    const direction = normal(a, b);
    const n = [-direction[1], direction[0]];
    const d = value.offset * (n[0] * value.normal[0] + n[1] * value.normal[1] < 0 ? -1 : 1);
    const from = index === 0 ? null : offsets.get(index - 1);
    const to = index === count - 1 ? null : offsets.get(index + 1);
    const sameLane = (other) => other?.offset && other.group === value.group && other.offset === value.offset;
    if (index > 0 && sameLane(from)) {
      const other = normal(pins[index - 1], a);
      const before = [-other[1], other[0]];
      const previous = from.offset * (before[0] * from.normal[0] + before[1] * from.normal[1] < 0 ? -1 : 1);
      append(shifted(pins[index - 1], a, b, before, n, previous, d));
    } else if (index > 0 && stubs) append(a);
    if (index === 0 || !sameLane(from)) {
      if (stubs) append(stub(a, [...direction, ...n], d));
      else if (index > 0) append(point(a, n[0] * d, n[1] * d));
    }
    if (index === count - 1 || !sameLane(to)) {
      if (stubs) {
        const reverse = [-direction[0], -direction[1], direction[2]];
        append(stub(b, [...reverse, ...n], d));
      } else if (index < count - 1) append(point(b, n[0] * d, n[1] * d));
    }
    if (index === count - 1 || stubs && !sameLane(to)) append(b);
  }
  return output;
}

/** Clean selected connectors or incident edges of selected nodes; an empty selection cleans the page. */
export function cleanDiagramConnectors(document, pageId, ids = [], options = {}) {
  requireDiagram(has(document.pages, pageId), `Unknown page ${pageId}`);
  requireDiagram(options && typeof options === 'object' && !Array.isArray(options), 'Connector cleanup options must be an object');
  const page = document.pages[pageId], select = idsOf(ids), visible = visibleDiagramPage(page);
  const targets = new Set(targetConnectors(page, visible, select));
  const changed = new Map();
  const paths = new Map();
  for (const id of Object.keys(page.objects).sort(lexical)) {
    const object = page.objects[id];
    if (!isConnector(object) || hiddenId(page, visible, id)) continue;
    let next = object;
    if (targets.has(id) && options.facingPorts === true) next = facingEnds(document, page, next);
    const pins = pinsOf(page, next);
    const compact = compactPins(pins, preserveLoop(next, pins));
    if (targets.has(id)) {
      const bends = compact.slice(1, -1);
      if (object.bends?.length && !same(bends, object.bends)) next = withConnectorRoute(next, routesAroundObstacles(next), bends);
      if (!same(next, object)) changed.set(id, next);
    }
    paths.set(id, compact);
  }
  const groups = laneGroups(paths);
  const offsets = laneOffsets(page, groups, targets);
  for (const [id, list] of offsets) {
    if (![...list.values()].some(value => value.offset)) continue;
    const object = changed.get(id) ?? page.objects[id];
    const pins = paths.get(id);
    const next = lanePins(pins, list);
    let bends = next.slice(1, -1);
    if (bends.length > limits.chunk) bends = lanePins(pins, list, false).slice(1, -1);
    if (bends.length > limits.chunk) continue;
    changed.set(id, withConnectorRoute(object, routesAroundObstacles(object), bends));
  }
  const operations = [...changed].filter(([id, object]) => !same(object, page.objects[id])).sort(([a], [b]) => lexical(a, b))
    .map(([id, object]) => ({ op: 'putObject', page: pageId, id, object }));
  return { operations, select, cleaned: operations.length, cleanedIds: operations.map(operation => operation.id) };
}
