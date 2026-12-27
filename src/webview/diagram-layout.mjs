import { has, idPattern, limits, requireDiagram } from './diagram-document.mjs';
import { boxCenter, facingPort, isConnector, isNode, nodeBounds, pointsBounds, roundUnits, unionBounds } from './diagram-geometry.mjs';
import { lockedObject, parentGroups, visibleDiagramPage } from './diagram-layers.mjs';
import { containerDefaults, containerFitBox, containerFits, containerFrame, containerId, containerOf } from './diagram-containers.mjs';
import { withConnectorRoute, routesAroundObstacles } from './diagram-routing.mjs';
import { isDiagramStarterPage } from './diagram-catalog.mjs';

// Deterministic graph layout. This module knows no DOM, history, clocks or random sources; its only
// output is a proposed edit. Virtual nodes and component packing never enter the drawing.
export const diagramLayoutOptions = Object.freeze({
  layout: 'layered', direction: 'down', spacing: 'normal', rerouteConnectors: true, leaveUnconnected: false,
});
export const diagramLayoutDirections = Object.freeze(['down', 'right', 'up', 'left']);
export const diagramLayoutSpacings = Object.freeze({ compact: 24, normal: 40, spacious: 72 });
export const diagramLayoutRankLimit = 99;
export const diagramLayoutHintLimit = 100;

const directionNames = Object.freeze({
  down: 'down', tb: 'down', 'top-bottom': 'down', 'top-to-bottom': 'down', 'top to bottom': 'down',
  right: 'right', lr: 'right', 'left-right': 'right', 'left-to-right': 'right', 'left to right': 'right',
  up: 'up', bt: 'up', 'bottom-top': 'up', 'bottom-to-top': 'up', 'bottom to top': 'up',
  left: 'left', rl: 'left', 'right-left': 'left', 'right-to-left': 'left', 'right to left': 'left',
});
const sweeps = 4;
const maxVirtual = 12000;

export function normalizeDiagramLayoutOptions(value = {}) {
  requireDiagram(value && typeof value === 'object' && !Array.isArray(value), 'Layout options must be an object');
  const layout = value.layout ?? value.algorithm ?? value.type ?? diagramLayoutOptions.layout;
  requireDiagram(['layered', 'tree', 'grid'].includes(layout), `Unknown layout ${layout}`);
  const rawDirection = value.direction ?? diagramLayoutOptions.direction;
  const direction = typeof rawDirection === 'string' ? directionNames[rawDirection.toLowerCase()] : undefined;
  requireDiagram(diagramLayoutDirections.includes(direction), `Unknown direction ${rawDirection}`);
  const spacing = value.spacing ?? diagramLayoutOptions.spacing;
  requireDiagram(has(diagramLayoutSpacings, spacing), `Unknown spacing ${spacing}`);
  const reroute = value.rerouteConnectors ?? value.reroute ?? value.reRouteConnectors ?? value.reRoute ?? diagramLayoutOptions.rerouteConnectors;
  const leave = value.leaveUnconnected ?? value.leaveUnconnectedShapes ?? value.leaveUnconnectedWhereTheyAre
    ?? value.keepUnconnected ?? value.leaveIsolated ?? diagramLayoutOptions.leaveUnconnected;
  requireDiagram(typeof reroute === 'boolean' && typeof leave === 'boolean', 'Layout connector and unconnected options must be booleans');
  let rank;
  if (has(value, 'rank')) {
    const input = value.rank;
    requireDiagram(input && typeof input === 'object' && (Object.getPrototypeOf(input) === Object.prototype
      || Object.getPrototypeOf(input) === null), 'Layout rank hints must be an object');
    const ids = Object.keys(input);
    requireDiagram(ids.length <= diagramLayoutHintLimit, 'Too many layout rank hints');
    for (const id of ids) {
      requireDiagram(idPattern.test(id) && Number.isInteger(input[id]) && input[id] >= 0 && input[id] <= diagramLayoutRankLimit,
        `Invalid layout rank hint for ${id}`);
    }
    rank = new Map(ids.map(id => [id, input[id]]));
  }
  return { layout, direction, spacing, rerouteConnectors: reroute, leaveUnconnected: leave, root: value.root ?? value.rootId,
    ...(rank ? { rank } : {}) };
}

function size(bounds) { return [bounds[2] - bounds[0], bounds[3] - bounds[1]]; }
function overlap(a, b, gap = 0) {
  return a[0] < b[2] + gap && a[2] + gap > b[0] && a[1] < b[3] + gap && a[3] + gap > b[1];
}
function equal(a, b) { return a === b || Boolean(a && b && a.every((value, index) => value === b[index])); }
function axisOf(direction) { return direction === 'right' || direction === 'left' ? 0 : 1; }
function reverse(direction) { return direction === 'up' || direction === 'left'; }
function rounded(value) { return roundUnits(value); }

function labelRoom(object, axis) {
  if (!object.text?.trim()) return 0;
  const font = object.style?.fontSize ?? 14;
  const chars = Math.max(1, Math.floor(240 / (font * 0.6)));
  let longest = 0;
  let lines = 0;
  for (const line of object.text.split(/\r\n|\r|\n/)) {
    const words = line.split(' ');
    let length = 0;
    for (let word of words) {
      if (length && length + 1 + word.length > chars) { longest = Math.max(longest, length); lines++; length = 0; }
      while (word.length > chars) {
        longest = Math.max(longest, chars); lines++;
        word = word.slice(chars);
      }
      length += (length ? 1 : 0) + word.length;
    }
    longest = Math.max(longest, length);
    lines++;
  }
  return (axis ? lines * font * 1.2 : Math.min(240, longest * font * 0.6)) + 20;
}

function graphOf(units, edges) {
  const byId = new Map(units.map(unit => [unit.id, unit]));
  const outgoing = new Map(units.map(unit => [unit.id, []]));
  const incoming = new Map(units.map(unit => [unit.id, []]));
  const linked = new Map(units.map(unit => [unit.id, []]));
  const relevant = edges.filter(edge => byId.has(edge.from) && byId.has(edge.to));
  for (const edge of relevant) {
    if (edge.from === edge.to) continue;
    linked.get(edge.from).push(edge);
    linked.get(edge.to).push(edge);
  }
  const colour = new Map();
  const feedback = new Set();
  for (const first of units) {
    if (colour.has(first.id)) continue;
    const stack = [{ id: first.id, at: 0 }];
    colour.set(first.id, 1);
    while (stack.length) {
      const top = stack.at(-1);
      const list = linked.get(top.id);
      if (top.at === list.length) { colour.set(top.id, 2); stack.pop(); continue; }
      const edge = list[top.at++];
      if (edge.from !== top.id) continue;
      const state = colour.get(edge.to);
      if (state === 1) feedback.add(edge.id);
      else if (!state) { colour.set(edge.to, 1); stack.push({ id: edge.to, at: 0 }); }
    }
  }
  for (const edge of relevant) {
    if (edge.from === edge.to || feedback.has(edge.id)) continue;
    outgoing.get(edge.from).push(edge);
    incoming.get(edge.to).push(edge);
  }
  const components = [];
  const seen = new Set();
  for (const first of units) {
    if (seen.has(first.id)) continue;
    const queue = [first.id];
    seen.add(first.id);
    for (let cursor = 0; cursor < queue.length; cursor++) {
      for (const edge of linked.get(queue[cursor])) {
        const other = edge.from === queue[cursor] ? edge.to : edge.from;
        if (!seen.has(other)) { seen.add(other); queue.push(other); }
      }
    }
    const set = new Set(queue);
    components.push(units.filter(unit => set.has(unit.id)));
  }
  return { byId, outgoing, incoming, linked, feedback, components, relevant };
}

function ranked(component, graph) {
  const included = new Set(component.map(unit => unit.id));
  const indegrees = new Map(component.map(unit => [unit.id, graph.incoming.get(unit.id).filter(edge => included.has(edge.from)).length]));
  const queue = component.filter(unit => indegrees.get(unit.id) === 0).map(unit => unit.id);
  const ranks = new Map(component.map(unit => [unit.id, 0]));
  for (let cursor = 0; cursor < queue.length; cursor++) {
    const id = queue[cursor];
    for (const edge of graph.outgoing.get(id)) {
      ranks.set(edge.to, Math.max(ranks.get(edge.to), ranks.get(id) + 1));
      const remaining = indegrees.get(edge.to) - 1;
      indegrees.set(edge.to, remaining);
      if (!remaining) queue.push(edge.to);
    }
  }
  return ranks;
}

function hintedRanks(component, graph, base, hints) {
  if (!hints.size) return base;
  const ids = new Set(component.map(unit => unit.id));
  const ranks = new Map(base);
  const incoming = new Map(component.map(unit => [unit.id, graph.incoming.get(unit.id).filter(edge => ids.has(edge.from)).length]));
  const queue = component.filter(unit => !incoming.get(unit.id)).map(unit => unit.id);
  for (let cursor = 0; cursor < queue.length; cursor++) {
    const id = queue[cursor];
    if (hints.has(id)) ranks.set(id, hints.get(id));
    else {
      for (const edge of graph.incoming.get(id)) {
        if (ids.has(edge.from)) ranks.set(id, Math.max(ranks.get(id), ranks.get(edge.from) + 1));
      }
    }
    for (const edge of graph.outgoing.get(id)) {
      const remaining = incoming.get(edge.to) - 1;
      incoming.set(edge.to, remaining);
      if (!remaining) queue.push(edge.to);
    }
  }
  for (let cursor = queue.length - 1; cursor >= 0; cursor--) {
    const id = queue[cursor];
    if (hints.has(id)) continue;
    for (const edge of graph.outgoing.get(id)) {
      if (hints.has(edge.to) && ranks.get(id) >= ranks.get(edge.to)) {
        const predecessors = graph.incoming.get(id).filter(item => hints.has(item.from)).map(item => ranks.get(item.from) + 1);
        ranks.set(id, Math.max(...predecessors, ranks.get(edge.to) - 1));
      }
    }
  }
  const levels = [...new Set(ranks.values())].sort((a, b) => a - b);
  const compact = new Map(levels.map((value, index) => [value, index]));
  return new Map([...ranks].map(([id, value]) => [id, compact.get(value)]));
}

function crossingOrder(component, graph, ranks) {
  const layers = [];
  for (const unit of component) {
    const rank = ranks.get(unit.id);
    (layers[rank] ??= []).push({ id: unit.id, rank: unit.rank, real: true });
  }
  const connections = new Map(component.map(unit => [unit.id, []]));
  const ids = new Set(component.map(unit => unit.id));
  let virtual = 0;
  for (const edge of graph.relevant) {
    if (!ids.has(edge.from) || !ids.has(edge.to) || edge.from === edge.to || graph.feedback.has(edge.id)) continue;
    const from = ranks.get(edge.from);
    const to = ranks.get(edge.to);
    let previous = edge.from;
    for (let rank = from + 1; rank < to; rank++) {
      if (virtual >= maxVirtual) break;
      const id = `v:${edge.id}:${rank}`;
      const entry = { id, rank: edge.rank, real: false };
      (layers[rank] ??= []).push(entry);
      connections.set(id, []);
      connections.get(previous).push(id);
      connections.get(id).push(previous);
      previous = id;
      virtual++;
    }
    connections.get(previous).push(edge.to);
    connections.get(edge.to).push(previous);
  }
  const neighbour = (entry, indexes) => {
    const positions = connections.get(entry.id).filter(id => indexes.has(id)).map(id => indexes.get(id));
    return positions.length ? positions.reduce((sum, index) => sum + index, 0) / positions.length : Infinity;
  };
  for (let sweep = 0; sweep < sweeps; sweep++) {
    const down = sweep % 2 === 0;
    for (let rank = down ? 1 : layers.length - 2; down ? rank < layers.length : rank >= 0; rank += down ? 1 : -1) {
      const previous = layers[rank + (down ? -1 : 1)];
      const indexes = new Map(previous.map((entry, index) => [entry.id, index]));
      const list = layers[rank];
      const values = new Map(list.map(entry => [entry.id, neighbour(entry, indexes)]));
      list.sort((a, b) => {
        const av = values.get(a.id), bv = values.get(b.id);
        return av !== bv ? (av < bv ? -1 : 1) : a.rank - b.rank;
      });
    }
  }
  return layers;
}

function labelGaps(component, graph, ranks, base, axis) {
  const gaps = new Map();
  const ids = new Set(component.map(unit => unit.id));
  const parallel = new Map();
  for (const edge of graph.relevant) {
    if (!ids.has(edge.from) || !ids.has(edge.to) || edge.from === edge.to) continue;
    const from = ranks.get(edge.from), to = ranks.get(edge.to);
    const rank = Math.max(0, Math.floor((Math.min(from, to) + Math.max(from, to) - 1) / 2));
    const room = labelRoom(edge.object, axis);
    if (!room) continue;
    const key = `${edge.from}\u0000${edge.to}`;
    const count = (parallel.get(key) ?? 0) + 1;
    parallel.set(key, count);
    gaps.set(rank, Math.max(gaps.get(rank) ?? base, room + (count - 1) * 12));
  }
  return gaps;
}

function coordinates(component, graph, options, kind) {
  const axis = axisOf(options.direction);
  const cross = axis ? 0 : 1;
  const base = diagramLayoutSpacings[options.spacing];
  const hints = new Map(component.filter(unit => unit.hint !== undefined).map(unit => [unit.id, unit.hint]));
  const automatic = kind === 'tree' ? treeRanks(component, graph, options.root) : ranked(component, graph);
  const ranks = hintedRanks(component, graph, automatic, hints);
  const layers = kind === 'tree' ? [] : crossingOrder(component, graph, ranks);
  if (kind === 'tree') {
    for (const unit of component) {
      const rank = ranks.get(unit.id);
      (layers[rank] ??= []).push({ id: unit.id, rank: unit.rank, real: true });
    }
  }
  const byId = new Map(component.map(unit => [unit.id, unit]));
  const gaps = labelGaps(component, graph, ranks, base, axis);
  const offsets = [];
  let main = 0;
  const maximums = [];
  for (let rank = 0; rank < layers.length; rank++) {
    const layer = layers[rank];
    const max = Math.max(0, ...layer.filter(entry => entry.real).map(entry => byId.get(entry.id).size[axis]));
    maximums[rank] = max;
    offsets[rank] = main;
    main += max;
    if (rank < layers.length - 1) main += gaps.get(rank) ?? base;
  }
  if (main > options.available) {
    const room = options.available - maximums.reduce((sum, value) => sum + value, 0);
    const total = main - maximums.reduce((sum, value) => sum + value, 0);
    const minimum = Math.max(0, layers.length - 1);
    if (room >= minimum) {
      const factor = room / total;
      main = 0;
      for (let rank = 0; rank < layers.length; rank++) {
        offsets[rank] = main;
        main += maximums[rank];
        if (rank < layers.length - 1) main += (gaps.get(rank) ?? base) * factor;
      }
    }
  }
  const local = new Map();
  let widest = 0;
  for (const layer of layers) {
    let width = 0;
    for (const entry of layer) if (entry.real) width += byId.get(entry.id).size[cross];
    width += Math.max(0, layer.filter(entry => entry.real).length - 1) * base;
    widest = Math.max(widest, width);
  }
  for (let rank = 0; rank < layers.length; rank++) {
    const layer = layers[rank].filter(entry => entry.real);
    let crossPosition = 0;
    const width = layer.reduce((sum, entry) => sum + byId.get(entry.id).size[cross], 0) + Math.max(0, layer.length - 1) * base;
    crossPosition = (widest - width) / 2;
    const max = Math.max(0, ...layer.map(entry => byId.get(entry.id).size[axis]));
    for (const entry of layer) {
      const unit = byId.get(entry.id);
      const mainPosition = offsets[rank] + (max - unit.size[axis]) / 2;
      local.set(unit.id, axis ? [crossPosition, mainPosition] : [mainPosition, crossPosition]);
      crossPosition += unit.size[cross] + base;
    }
  }
  if (kind === 'tree') widest = Math.max(widest, treeCross(component, graph, ranks, local, cross, base));
  const [width, height] = axis ? [widest, main] : [main, widest];
  if (reverse(options.direction)) {
    for (const [id, position] of local) {
      position[axis] = main - position[axis] - byId.get(id).size[axis];
    }
  }
  return { positions: local, bounds: [0, 0, width, height], ranks };
}

function treeRanks(component, graph, preferred) {
  const ids = new Set(component.map(unit => unit.id));
  const roots = component.filter(unit => !graph.incoming.get(unit.id).some(edge => ids.has(edge.from)));
  const root = preferred && ids.has(preferred) ? preferred : roots[0].id;
  const ranks = new Map([[root, 0]]);
  const queue = [root];
  for (let cursor = 0; cursor < queue.length; cursor++) {
    const id = queue[cursor];
    for (const edge of graph.linked.get(id)) {
      const other = edge.from === id ? edge.to : edge.from;
      if (!ids.has(other) || ranks.has(other)) continue;
      ranks.set(other, ranks.get(id) + 1);
      queue.push(other);
    }
  }
  return ranks;
}

function treeCross(component, graph, ranks, positions, cross, gap) {
  const byId = new Map(component.map(unit => [unit.id, unit]));
  const children = new Map(component.map(unit => [unit.id, []]));
  const roots = component.filter(unit => ranks.get(unit.id) === 0);
  const seen = new Set(roots.map(unit => unit.id));
  const queue = roots.map(unit => unit.id);
  for (let cursor = 0; cursor < queue.length; cursor++) {
    const id = queue[cursor];
    for (const edge of graph.linked.get(id)) {
      const other = edge.from === id ? edge.to : edge.from;
      if (!byId.has(other) || seen.has(other) || ranks.get(other) !== ranks.get(id) + 1) continue;
      seen.add(other);
      children.get(id).push(other);
      queue.push(other);
    }
  }
  const span = new Map();
  for (let cursor = queue.length - 1; cursor >= 0; cursor--) {
    const id = queue[cursor];
    const list = children.get(id);
    const width = list.reduce((sum, child) => sum + span.get(child), 0) + Math.max(0, list.length - 1) * gap;
    span.set(id, Math.max(byId.get(id).size[cross], width));
  }
  let widest = 0;
  for (const root of roots) {
    const width = span.get(root.id);
    widest = Math.max(widest, width);
    const center = new Map([[root.id, width / 2]]);
    const todo = [root.id];
    for (let cursor = 0; cursor < todo.length; cursor++) {
      const id = todo[cursor];
      const list = children.get(id);
      const own = byId.get(id);
      positions.get(id)[cross] = center.get(id) - own.size[cross] / 2;
      const width = list.reduce((sum, child) => sum + span.get(child), 0) + Math.max(0, list.length - 1) * gap;
      let start = center.get(id) - width / 2;
      for (const child of list) {
        center.set(child, start + span.get(child) / 2);
        start += span.get(child) + gap;
        todo.push(child);
      }
    }
  }
  return widest;
}

function grid(units, options, anchor) {
  const gap = diagramLayoutSpacings[options.spacing];
  const ratio = Math.max(0.25, Math.min(4, (anchor[2] - anchor[0]) / Math.max(1, anchor[3] - anchor[1])));
  const columns = Math.max(1, Math.min(units.length, Math.round(Math.sqrt(units.length * ratio))));
  const widths = Array(columns).fill(0);
  const heights = [];
  for (let index = 0; index < units.length; index++) {
    const unit = units[index];
    widths[index % columns] = Math.max(widths[index % columns], unit.size[0]);
    const row = Math.floor(index / columns);
    heights[row] = Math.max(heights[row] ?? 0, unit.size[1]);
  }
  const positions = new Map();
  let y = 0;
  for (let row = 0; row < heights.length; row++) {
    let x = 0;
    for (let column = 0; column < columns; column++) {
      const index = row * columns + column;
      if (index < units.length) positions.set(units[index].id, [x, y]);
      x += widths[column] + gap;
    }
    y += heights[row] + gap;
  }
  return { positions, bounds: [0, 0, widths.reduce((sum, width) => sum + width, 0) + (columns - 1) * gap, y - gap] };
}

function placeComponents(components, options, anchor, obstacles) {
  const axis = axisOf(options.direction);
  const cross = axis ? 0 : 1;
  const gap = diagramLayoutSpacings[options.spacing] * 2;
  const total = components.reduce((sum, component) => sum + component.bounds[2] * component.bounds[3], 0);
  const ratio = Math.max(0.4, Math.min(3, (anchor[2] - anchor[0]) / Math.max(1, anchor[3] - anchor[1])));
  const max = Math.max(...components.map(component => component.bounds[2 + cross] - component.bounds[cross]));
  const shelf = Math.max(max * (components.length > 1 ? 2 : 1) + (components.length > 1 ? gap : 0),
    Math.sqrt(total * (cross ? 1 / ratio : ratio)));
  const result = new Map();
  let x = 0, y = 0, row = 0;
  for (const component of components) {
    const width = component.bounds[2] - component.bounds[0], height = component.bounds[3] - component.bounds[1];
    const [w, h] = [width, height];
    if ((cross ? y : x) && (cross ? y : x) + (cross ? h : w) > shelf) {
      if (cross) { y = 0; x += row + gap; } else { x = 0; y += row + gap; }
      row = 0;
    }
    const preferred = [anchor[0] + x, anchor[1] + y];
    const spot = obstacleSpot([preferred[0], preferred[1], preferred[0] + w, preferred[1] + h], preferred, obstacles, gap);
    if (!spot) return null;
    for (const [id, position] of component.positions) result.set(id, [rounded(position[0] + spot[0]), rounded(position[1] + spot[1])]);
    if (cross) { y = spot[1] - anchor[1] + h + gap; row = Math.max(row, spot[0] - anchor[0] + w - x); }
    else { x = spot[0] - anchor[0] + w + gap; row = Math.max(row, spot[1] - anchor[1] + h - y); }
  }
  return result;
}

function obstacleSpot(box, preferred, obstacles, gap) {
  if (!obstacles.length) return preferred;
  const queue = [preferred];
  const seen = new Set([preferred.join(',')]);
  const stop = Math.max(64, obstacles.length * 8);
  for (let cursor = 0; cursor < queue.length && cursor < stop; cursor++) {
    const spot = queue[cursor];
    const [x, y] = spot;
    const target = [x, y, x + box[2] - box[0], y + box[3] - box[1]];
    const collisions = obstacles.filter(obstacle => overlap(target, obstacle, gap));
    if (!collisions.length) return spot;
    for (const obstacle of collisions) {
      for (const next of [[rounded(obstacle[2] + gap), y], [x, rounded(obstacle[3] + gap)]]) {
        const key = next.join(',');
        if (seen.has(key) || next[0] > limits.coordinate || next[1] > limits.coordinate) continue;
        seen.add(key);
        queue.push(next);
      }
    }
    const tail = queue.splice(cursor + 1);
    tail.sort((a, b) => (Math.abs(a[0] - preferred[0]) + Math.abs(a[1] - preferred[1]))
      - (Math.abs(b[0] - preferred[0]) + Math.abs(b[1] - preferred[1])) || a[1] - b[1]);
    queue.push(...tail);
  }
  return null;
}

function leafIds(page, id, found = new Set()) {
  if (found.has(id)) return found;
  found.add(id);
  const object = page.objects[id];
  if (object?.kind === 'group') for (const member of object.members) leafIds(page, member, found);
  return found;
}

function groupBounds(page, id, seen = new Set()) {
  if (seen.has(id)) return null;
  seen.add(id);
  const object = page.objects[id];
  if (isNode(object)) return nodeBounds(object);
  if (object.kind === 'ink') return pointsBounds(object.chunks.flat());
  if (object.kind === 'group') return unionBounds(object.members.map(member => groupBounds(page, member, seen)));
  const points = [...(object.bends ?? []), ...[object.from, object.to].filter(end => typeof end[0] !== 'string')];
  return pointsBounds(points);
}

function unitBounds(page, id) {
  const object = page.objects[id];
  if (containerOf(object)) return groupBounds(page, containerFrame(page, id));
  return groupBounds(page, id);
}

function movingGeometry(object, dx, dy) {
  const point = ([x, y]) => [rounded(x + dx), rounded(y + dy)];
  if (isNode(object)) return { ...object, box: [...point(object.box), object.box[2], object.box[3]] };
  if (object.kind === 'ink') return { ...object, chunks: object.chunks.map(chunk => chunk.map(point)) };
  const next = { ...object };
  for (const key of ['from', 'to']) if (typeof object[key][0] !== 'string') next[key] = point(object[key]);
  if (object.bends) next.bends = object.bends.map(point);
  return next;
}

function result(select, operations, moved, rerouted, reason) {
  return { operations, select, moved: moved.size, movedIds: [...moved], rerouted, ...(reason ? { reason } : {}) };
}

/** A proposed edit for a selection, or the current page when `ids` is empty. No document is mutated. */
export function diagramLayout(document, pageId, ids = [], value = {}) {
  requireDiagram(has(document.pages, pageId), `Unknown page ${pageId}`);
  if (ids && typeof ids === 'object' && !Array.isArray(ids)) { value = ids; ids = []; }
  const options = normalizeDiagramLayoutOptions(value);
  const page = document.pages[pageId];
  const selected = typeof ids === 'string' ? [ids] : [...new Set(ids)];
  if (!selected.length && isDiagramStarterPage(page, document.version)) return result(selected, [], new Set(), 0, 'unchanged');
  const visible = visibleDiagramPage(page);
  const parents = parentGroups(page);
  const groups = page.order.filter(id => page.objects[id].kind === 'group');
  const containers = groups.filter(id => containerOf(page.objects[id]));
  const all = new Map(page.order.map((id, rank) => [id, rank]));
  const working = { ...page, objects: { ...page.objects } };
  const changes = new Map();
  const moved = new Set();
  const laid = new Set();
  const laidContainers = new Set();
  const connected = new Set();
  const fixedCache = new Map();
  const fixedDescendant = new Map();
  const rank = id => all.get(id);
  const hidden = id => !has(visible.objects, id);
  const data = id => containerOf(page.objects[id]);
  const frame = id => containerFrame(page, id);
  const original = id => unitBounds(page, id);
  const current = id => unitBounds(working, id);
  const scopeOf = id => {
    let parent = parents.get(id);
    while (parent !== undefined && !data(parent)) parent = parents.get(parent);
    return parent ?? null;
  };
  function unitAt(id, scope = null) {
    if (!has(page.objects, id)) return undefined;
    if (frame(id) && frame(id) !== id) id = containerId(page, id);
    let current = id;
    const seen = new Set([id]);
    while (parents.has(current) && parents.get(current) !== scope) {
      const parent = parents.get(current);
      if (seen.has(parent)) break;
      seen.add(parent);
      current = parent;
    }
    return current;
  }
  function baseFixed(id) {
    if (!fixedCache.has(id)) fixedCache.set(id, hidden(id) || lockedObject(page, id));
    return fixedCache.get(id);
  }
  function descendantFixed(id, seen = new Set()) {
    if (seen.has(id)) return false;
    seen.add(id);
    if (fixedDescendant.has(id)) return fixedDescendant.get(id);
    const object = page.objects[id];
    const fixed = baseFixed(id) || (object?.kind === 'group' && object.members.some(member => descendantFixed(member, seen)));
    fixedDescendant.set(id, fixed);
    return fixed;
  }
  function fixedUnit(id) {
    const object = page.objects[id];
    if (baseFixed(id)) return true;
    if (object?.kind === 'ink') return true;
    if (object?.kind !== 'group') return false;
    if (data(id) && baseFixed(frame(id))) return true;
    return descendantFixed(id);
  }
  function hasNode(id) {
    const object = page.objects[id];
    if (isNode(object)) return true;
    return object?.kind === 'group' && object.members.some(hasNode);
  }
  function direct(scope) {
    return page.order.filter(id => {
      const object = page.objects[id];
      if (scope === null ? parents.has(id) : parents.get(id) !== scope) return false;
      if (scope !== null && frame(scope) === id) return false;
      return isNode(object) || object?.kind === 'ink' || (object?.kind === 'group' && (data(id) || hasNode(id)));
    });
  }
  for (const id of page.order) {
    const object = page.objects[id];
    if (!isConnector(object)) continue;
    for (const end of [object.from, object.to]) {
      if (typeof end[0] !== 'string' || !isNode(page.objects[end[0]])) continue;
      let current = end[0];
      const seen = new Set();
      while (current !== undefined && !seen.has(current)) {
        seen.add(current);
        connected.add(current);
        current = parents.get(current);
      }
    }
  }
  function update(id, next) {
    if (JSON.stringify(next) === JSON.stringify(working.objects[id])) return false;
    changes.set(id, next);
    working.objects[id] = next;
    if (isNode(next) && !equal(page.objects[id].box, next.box)) moved.add(id);
    return true;
  }
  function translate(id, dx, dy) {
    if (!dx && !dy) return;
    for (const leaf of leafIds(page, id)) {
      const object = working.objects[leaf];
      if (object?.kind === 'group' || !object) continue;
      if (isNode(object) || object.kind === 'ink' || isConnector(object)) update(leaf, movingGeometry(object, dx, dy));
    }
  }
  function fit(id) {
    if (!data(id) || (!containerFits(page.objects[id]) && !laidContainers.has(id)) || baseFixed(id) || baseFixed(frame(id))) return;
    const box = containerFitBox(working, id);
    const object = working.objects[frame(id)];
    if (equal(box, object.box)) return;
    update(frame(id), { ...object, box });
  }
  function ancestors(id) {
    const list = [];
    const seen = new Set();
    for (let parent = parents.get(id); parent !== undefined && !seen.has(parent); parent = parents.get(parent)) {
      seen.add(parent);
      if (data(parent)) list.push(parent);
    }
    return list;
  }
  function scopeUnits(scope, chosen) {
    const units = [];
    for (const id of direct(scope)) {
      const object = page.objects[id];
      const bounds = current(id);
      const selected = !chosen || chosen.has(id);
      const obstacle = !selected || fixedUnit(id) || (options.leaveUnconnected && !connected.has(id));
      let hint;
      if (options.rank) {
        for (const leaf of leafIds(page, id)) {
          if (options.rank.has(leaf)) hint = hint === undefined ? options.rank.get(leaf) : Math.min(hint, options.rank.get(leaf));
        }
      }
      const unit = { id, rank: rank(id), bounds, size: size(bounds), fixed: obstacle, selected, object, hint };
      units.push(unit);
    }
    return units;
  }
  function edges(scope, units) {
    const byId = new Set(units.map(unit => unit.id));
    const result = [];
    for (const id of page.order) {
      const object = page.objects[id];
      if (!isConnector(object) || hidden(id) || baseFixed(id)) continue;
      const endpoints = [object.from, object.to];
      if (endpoints.some(end => typeof end[0] !== 'string' || !isNode(page.objects[end[0]]))) continue;
      const from = unitAt(endpoints[0][0], scope), to = unitAt(endpoints[1][0], scope);
      if (!byId.has(from) || !byId.has(to)) continue;
      result.push({ id, from, to, rank: rank(id), object });
    }
    return result;
  }
  function process(scope, chosen, { preserveFrame = false } = {}) {
    const units = scopeUnits(scope, chosen);
    const relevant = units.filter(unit => chosen ? chosen.has(unit.id) : true);
    const moving = relevant.filter(unit => !unit.fixed && unit.object.kind !== 'ink');
    if (moving.length < 1) {
      if (relevant.some(unit => hidden(unit.id))) return 'hidden';
      if (relevant.some(unit => baseFixed(unit.id))) return 'locked';
      if (relevant.length && options.leaveUnconnected && relevant.every(unit => !connected.has(unit.id))) return 'unconnected';
      return relevant.length ? 'single' : 'empty';
    }
    if (relevant.length < 2 && chosen) return 'single';
    const preferred = options.root ? unitAt(options.root, scope) : chosen ? [...chosen][0] : undefined;
    const graph = graphOf(moving, edges(scope, moving));
    const anchorUnits = relevant.filter(unit => unit.bounds);
    let anchor = unionBounds(anchorUnits.map(unit => original(unit.id)));
    if (preserveFrame && scope && frame(scope)) {
      const box = original(frame(scope));
      if (box) {
        const pad = data(scope).pad ?? containerDefaults.pad;
        anchor = [box[0] + pad, box[1] + pad + containerDefaults.header, ...anchor.slice(2)];
      }
    }
    const obstacles = units.filter(unit => unit.fixed && unit.bounds && unit.id !== scope).map(unit => unit.bounds);
    const valid = (unit, target) => target && target[0] >= -limits.coordinate && target[1] >= -limits.coordinate
      && Number((target[0] + unit.size[0]).toFixed(2)) <= limits.coordinate
      && Number((target[1] + unit.size[1]).toFixed(2)) <= limits.coordinate;
    const mark = () => {
      for (const unit of moving) for (const leaf of leafIds(page, unit.id)) if (isNode(page.objects[leaf])) laid.add(leaf);
      if (moving.length < 2) return;
      if (scope) laidContainers.add(scope);
      for (const unit of moving) for (const parent of ancestors(unit.id)) laidContainers.add(parent);
    };
    if (options.layout === 'grid') {
      const planned = grid(moving, options, anchor);
      const positions = placeComponents([{ ...planned }], options, anchor, obstacles);
      if (!positions || moving.some(unit => !valid(unit, positions.get(unit.id)))) return 'bounds';
      mark();
      for (const unit of moving) {
        const target = positions.get(unit.id);
        if (target) translate(unit.id, target[0] - unit.bounds[0], target[1] - unit.bounds[1]);
      }
    } else {
      const available = limits.coordinate - anchor[axisOf(options.direction)];
      const hinted = moving.some(unit => unit.hint !== undefined);
      // Hints are global tiers, so disconnected units must share a coordinate pass.
      const components = (hinted && graph.components.length > 1 ? [moving] : graph.components)
        .map(component => coordinates(component, graph, { ...options, root: preferred, available }, options.layout));
      const positions = placeComponents(components, options, anchor, obstacles);
      if (!positions || moving.some(unit => !valid(unit, positions.get(unit.id)))) return 'bounds';
      mark();
      for (const unit of moving) {
        const target = positions.get(unit.id);
        if (target) translate(unit.id, target[0] - unit.bounds[0], target[1] - unit.bounds[1]);
      }
    }
    if (scope) fit(scope);
    return undefined;
  }
  const processed = new Map();
  function processContainer(id) {
    if (processed.has(id)) return processed.get(id);
    processed.set(id, undefined);
    let fixed;
    if (hidden(id) || hidden(frame(id))) fixed = 'hidden';
    else if (baseFixed(id) || baseFixed(frame(id))) fixed = 'locked';
    if (fixed) {
      processed.set(id, fixed);
      return fixed;
    }
    let nested;
    for (const child of containers) {
      if (scopeOf(child) !== id) continue;
      const childReason = processContainer(child);
      nested ??= childReason;
    }
    const own = process(id, null, { preserveFrame: true });
    fit(id);
    // A single nested unit is less useful than the reason its own contents cannot move.
    const single = own === undefined && direct(id).length === 1 ? 'single' : undefined;
    const reason = own && own !== 'single' ? own : nested ?? own ?? single;
    processed.set(id, reason);
    return reason;
  }
  const chosen = new Set();
  const explicitContainers = new Set();
  for (const id of selected) {
    if (!has(page.objects, id)) continue;
    const alias = frame(id) === id ? containerId(page, id) : id;
    const scope = scopeOf(alias);
    chosen.add(unitAt(alias, scope));
    if (data(alias)) explicitContainers.add(alias);
  }
  let scope = null;
  const explicit = selected.length > 0;
  let reason;
  if (explicit && chosen.size === 1 && data([...chosen][0])) {
    const id = [...chosen][0];
    reason = processContainer(id);
    for (const parent of ancestors(id)) fit(parent);
  } else if (explicit) {
    const scopes = [...chosen].map(id => scopeOf(id));
    scope = scopes[0] ?? null;
    for (const candidate of scopes.slice(1)) {
      if (scope === candidate) continue;
      const chain = new Set();
      for (let current = candidate; current !== null; current = scopeOf(current)) chain.add(current);
      while (scope !== null && !chain.has(scope)) scope = scopeOf(scope);
    }
    const units = new Set([...chosen].map(id => unitAt(id, scope)));
    for (const id of units) if (explicitContainers.has(id)) processContainer(id);
    reason = process(scope, units);
    for (const id of units) for (const parent of ancestors(id)) fit(parent);
  } else {
    const depths = id => ancestors(id).length;
    for (const id of [...containers].sort((a, b) => depths(b) - depths(a) || rank(a) - rank(b))) {
      processContainer(id);
    }
    reason = process(null, null);
  }
  let rerouted = 0;
  if (options.rerouteConnectors) {
    for (const id of page.order) {
      const object = working.objects[id];
      if (!isConnector(object) || hidden(id) || baseFixed(id)) continue;
      if (typeof object.from[0] !== 'string' || typeof object.to[0] !== 'string') continue;
      if (!laid.has(object.from[0]) || !laid.has(object.to[0])) continue;
      const from = working.objects[object.from[0]], to = working.objects[object.to[0]];
      const port = (node, other) => document.version >= 2 ? 'auto' : facingPort(node.box, boxCenter(other.box));
      let next = { ...object, from: [object.from[0], port(from, to)], to: [object.to[0], port(to, from)] };
      if (object.bends?.length) next = withConnectorRoute(next, routesAroundObstacles(object), []);
      if (update(id, next)) rerouted++;
    }
  }
  const operations = page.order.filter(id => changes.has(id) && JSON.stringify(changes.get(id)) !== JSON.stringify(page.objects[id]))
    .map(id => ({ op: 'putObject', page: pageId, id, object: changes.get(id) }));
  const movedIds = page.order.filter(id => moved.has(id) && !equal(page.objects[id].box, changes.get(id).box));
  return result(selected, operations, new Set(movedIds), rerouted, operations.length ? undefined : reason ?? 'unchanged');
}

export const layoutDiagram = diagramLayout;
