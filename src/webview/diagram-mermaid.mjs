import { compact, has, idPattern, limits, requireDiagram } from './diagram-document.mjs';
import { pageObjectChanges } from './diagram-diff.mjs';
import { defaultNodeSize, facingPort, objectKinds, portPoint } from './diagram-geometry.mjs';
import { pageBounds } from './diagram-routing.mjs';
import { baseLayer, objectLayer, pageLayers, visibleDiagramPage, withObjectLayer } from './diagram-layers.mjs';
import { applyTransaction, setRecord } from './diagram-transaction.mjs';

export const mermaidLimits = Object.freeze({ bytes: 512 * 1024, objects: 480, diagnostics: 20 });
const nodeShapes = new Map([
  ['rect', ['[', ']']],
  ['roundedRect', ['(', ')']],
  ['ellipse', ['((', '))']],
  ['diamond', ['{', '}']],
]);
const shapeTokens = [...nodeShapes].reverse();
const reserved = /^(?:accTitle|accDescr|class|classDef|click|default|direction|end|flowchart|graph|href|linkStyle|style|subgraph|call|TB|TD|BT|RL|LR)$/i;
const unsafeLabel = /[<`\u0000-\u001f\u007f\ud800-\udfff\ufffe\uffff]/u;

function isMermaidId(id) {
  return idPattern.test(id) && !id.includes('--') && !reserved.test(id);
}

function checkLabel(text) {
  if (text.length > limits.text || unsafeLabel.test(text)) {
    throw new SyntaxError('Unsupported label: use bounded single-line plain text, not HTML or Markdown labels.');
  }
  return text;
}

function parseStatement(line) {
  let rest = line.trim();
  function take(token) {
    if (!rest.startsWith(token)) return false;
    rest = rest.slice(token.length).trimStart();
    return true;
  }
  function label() {
    const match = /^"([^"]*)"/.exec(rest);
    if (!match) throw new SyntaxError('Expected a double-quoted label.');
    take(match[0]);
    return checkLabel(match[1].replace(/#(quot|\d+);/g, (_, entity) => {
      if (entity === 'quot') return '"';
      const codePoint = Number(entity);
      if (codePoint > 0x10ffff) throw new SyntaxError('Invalid numeric label escape.');
      return String.fromCodePoint(codePoint);
    }));
  }
  function node() {
    const id = /^[A-Za-z](?:[A-Za-z0-9_]|-(?!->))*/.exec(rest)?.[0];
    if (!id || !isMermaidId(id)) throw new SyntaxError('Expected a non-reserved simple node ID.');
    take(id);
    for (const [kind, [open, close]] of shapeTokens) {
      if (!take(open)) continue;
      const text = label();
      if (!take(close)) throw new SyntaxError(`Expected ${close} after the node label.`);
      return { id, kind, text };
    }
    return { id };
  }
  const from = node();
  if (!rest) return { nodes: [from] };
  let text;
  if (take('-->')) {
    if (take('|')) {
      text = label();
      if (!take('|')) throw new SyntaxError('Expected | after the arrow label.');
    }
  } else if (take('--')) {
    text = label();
    if (!take('-->')) throw new SyntaxError('Expected --> after the arrow label.');
  } else {
    throw new SyntaxError('Unsupported statement: use a node or a single directed arrow per line.');
  }
  const to = node();
  if (rest) throw new SyntaxError('Unsupported syntax after the arrow target.');
  return { nodes: [from, to], edge: { from: from.id, to: to.id, ...(text === undefined ? {} : { text }) } };
}

class MermaidCycleError extends SyntaxError {
  constructor(edge) {
    super(`Arrow ${edge.from} to ${edge.to} closes a directed cycle; Mermaid import supports only acyclic flowcharts.`);
    this.edge = edge;
  }
}

function flowRanks(nodes, edges) {
  const outgoing = new Map(nodes.map(({ id }) => [id, []]));
  for (const edge of edges) outgoing.get(edge.from).push(edge);
  const visiting = new Set();
  const finished = new Set();
  const ordered = [];
  function visit(id) {
    visiting.add(id);
    for (const edge of outgoing.get(id)) {
      if (visiting.has(edge.to)) throw new MermaidCycleError(edge);
      if (!finished.has(edge.to)) visit(edge.to);
    }
    visiting.delete(id);
    finished.add(id);
    ordered.push(id);
  }
  for (const { id } of nodes) if (!finished.has(id)) visit(id);
  const ranks = new Map(nodes.map(({ id }) => [id, 0]));
  for (const id of ordered.reverse()) {
    for (const { to } of outgoing.get(id)) ranks.set(to, Math.max(ranks.get(to), ranks.get(id) + 1));
  }
  return ranks;
}

/** Reads only the supported flowchart grammar. A diagnostic means no graph is returned. */
export function parseMermaid(source) {
  const diagnostics = [];
  const refuse = (line, message) => ({ graph: null, diagnostics: [{ line, message }] });
  if (typeof source !== 'string' || source.length > mermaidLimits.bytes
    || new TextEncoder().encode(source).length > mermaidLimits.bytes) {
    return refuse(1, 'Mermaid source exceeds the 512 KiB limit or is not text.');
  }
  const lines = source.split(/\r\n?|\n/);
  const header = lines.findIndex(line => line.trim());
  const direction = /^\s*flowchart[ \t]+(LR|TD|RL|BT)\s*$/.exec(lines[header])?.[1];
  if (!direction) return refuse(Math.max(1, header + 1), 'Expected flowchart LR, TD, RL or BT on the first nonblank line.');
  const nodes = new Map();
  const edges = [];
  const edgeLines = new Map();
  for (let index = header + 1; index < lines.length; index++) {
    if (!lines[index].trim()) continue;
    try {
      const statement = parseStatement(lines[index]);
      for (const node of statement.nodes) {
        const previous = nodes.get(node.id);
        if (previous?.kind && node.kind && compact(previous) !== compact(node)) {
          throw new SyntaxError(`Conflicting definitions for node ${node.id}.`);
        }
        if (!previous?.kind) nodes.set(node.id, node);
      }
      if (statement.edge) {
        edges.push(statement.edge);
        edgeLines.set(statement.edge, index + 1);
      }
      if (nodes.size + edges.length > mermaidLimits.objects) {
        return refuse(index + 1, `A flowchart can contain at most ${mermaidLimits.objects} nodes and arrows combined.`);
      }
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      diagnostics.push({ line: index + 1, message: error.message });
      if (diagnostics.length === mermaidLimits.diagnostics) break;
    }
  }
  if (diagnostics.length) return { graph: null, diagnostics };
  if (!nodes.size) return refuse(header + 1, 'The flowchart contains no nodes.');
  const graph = { direction, nodes: [...nodes.values()].map(node => ({ kind: 'rect', ...node })), edges };
  try {
    flowRanks(graph.nodes, edges);
  } catch (error) {
    if (!(error instanceof MermaidCycleError)) throw error;
    return refuse(edgeLines.get(error.edge), error.message);
  }
  return { graph, diagnostics };
}

function placeFlow(page, graph, ranks, nodeIds, mapping) {
  const horizontal = graph.direction === 'LR' || graph.direction === 'RL';
  const sign = graph.direction === 'LR' || graph.direction === 'TD' ? 1 : -1;
  const tracks = new Map();
  const boxes = new Map();
  for (const { id } of graph.nodes) {
    if (has(mapping, id)) continue;
    const rank = ranks.get(id);
    const track = tracks.get(rank) ?? 0;
    tracks.set(rank, track + 1);
    const position = horizontal ? [rank * sign * 240, track * 120] : [track * 200, rank * sign * 140];
    boxes.set(nodeIds[id], [...position, defaultNodeSize.width, defaultNodeSize.height]);
  }
  if (!boxes.size) return boxes;
  const existing = pageBounds(page);
  if (!existing) return boxes;
  const values = [...boxes.values()];
  const left = Math.min(...values.map(([x]) => x));
  const top = Math.min(...values.map(([, y]) => y));
  const right = Math.max(...values.map(([x, , width]) => x + width));
  const bottom = Math.max(...values.map(([, y, , height]) => y + height));
  const [x0, y0, x1, y1] = existing;
  const attempts = [[x1 + 80 - left, y0 - top], [x0 - left, y1 + 80 - top],
    [x0 - 80 - right, y0 - top], [x0 - left, y0 - 80 - bottom]];
  const offset = attempts.find(([dx, dy]) => Math.max(Math.abs(left + dx), Math.abs(right + dx),
    Math.abs(top + dy), Math.abs(bottom + dy)) <= limits.coordinate);
  requireDiagram(offset, 'There is no room beside the existing diagram. Import into an empty page instead.');
  return new Map([...boxes].map(([id, [x, y, width, height]]) => [
    id, [Number((x + offset[0]).toFixed(2)), Number((y + offset[1]).toFixed(2)), width, height],
  ]));
}

function edgeKey(from, to, text) {
  return JSON.stringify([from, to, text ?? '']);
}

// A connector is directed when its end carries a head: arrows default to one, lines do not.
function endHead(object) {
  const { arrowEnd, arrowhead } = object.style ?? {};
  if (arrowEnd !== undefined) return arrowEnd;
  return object.kind === 'arrow' && arrowhead !== 'none' ? 'triangle' : 'none';
}

function directedEdge(object) {
  return (object.kind === 'arrow' || object.kind === 'line') && endHead(object) !== 'none'
    && typeof object.from[0] === 'string' && typeof object.to[0] === 'string';
}

/**
 * Reviews a parsed graph against a page. Only explicit source-to-existing-node
 * mappings can change records. Preview operations are for this exact revision.
 */
export function previewMermaidImport(document, pageId, graph, mapping = {}, { layerId = baseLayer } = {}) {
  requireDiagram(has(document.pages, pageId), `Unknown page ${pageId}.`);
  const page = document.pages[pageId];
  const visible = visibleDiagramPage(page);
  const layer = pageLayers(page).find(({ id }) => id === layerId);
  requireDiagram(layer && !layer.hidden && !layer.locked, 'Choose a visible, unlocked layer to import into.');
  const sourceIds = new Set(graph.nodes.map(({ id }) => id));
  const mapped = new Set();
  for (const [id, target] of Object.entries(mapping)) {
    requireDiagram(sourceIds.has(id) && typeof target === 'string' && has(visible.objects, target)
      && nodeShapes.has(visible.objects[target].kind) && visible.objects[target].locked !== true
      && !objectLayer(page, visible.objects[target]).locked,
    `Invalid mapping ${id} to ${target}: name a source ID and a visible, unlocked supported shape ID.`);
    requireDiagram(!mapped.has(target), `Two source IDs cannot map to ${target}.`);
    mapped.add(target);
  }
  const taken = new Set([...page.order, ...sourceIds]);
  let next = 0;
  function allocate() {
    let id;
    do { id = `m${++next}`; } while (taken.has(id));
    taken.add(id);
    return id;
  }
  const nodeIds = Object.fromEntries(graph.nodes.map(({ id }) => [
    id, has(mapping, id) ? mapping[id] : has(page.objects, id) ? allocate() : id,
  ]));
  const ranks = flowRanks(graph.nodes, graph.edges);
  const boxes = placeFlow(page, graph, ranks, nodeIds, mapping);
  const objects = { ...page.objects };
  const nodes = [];
  const arrows = [];
  const operations = [];
  function put(id, object) {
    if (has(objects, id) && compact(objects[id]) === compact(object)) return;
    setRecord(objects, id, object);
    operations.push({ op: 'putObject', page: pageId, id, object });
  }
  for (const node of graph.nodes) {
    const id = nodeIds[node.id];
    const existing = has(mapping, node.id) ? page.objects[id] : null;
    const object = { ...existing, kind: node.kind, box: existing?.box ?? boxes.get(id) };
    if (node.text === undefined) delete object.text;
    else object.text = node.text;
    if (!existing) nodes.push(id);
    put(id, existing ? object : withObjectLayer(object, layerId));
  }
  const matching = new Map();
  for (const object of Object.values(visible.objects)) {
    if (!directedEdge(object)) continue;
    const key = edgeKey(object.from[0], object.to[0], object.text);
    matching.set(key, (matching.get(key) ?? 0) + 1);
  }
  for (const edge of graph.edges) {
    const from = nodeIds[edge.from];
    const to = nodeIds[edge.to];
    const key = edgeKey(from, to, edge.text);
    const count = matching.get(key);
    if (count) {
      matching.set(key, count - 1);
      continue;
    }
    const a = objects[from].box;
    const b = objects[to].box;
    const id = allocate();
    arrows.push(id);
    put(id, withObjectLayer({ kind: 'arrow', from: [from, facingPort(a, portPoint(b, 'center'))],
      to: [to, facingPort(b, portPoint(a, 'center'))], ...(edge.text === undefined ? {} : { text: edge.text }) }, layerId));
  }
  if (nodes.length || arrows.length) operations.push({ op: 'setOrder', page: pageId, order: [...page.order, ...arrows, ...nodes] });
  const after = operations.length ? applyTransaction(document, operations).document : document;
  return { document: after, operations, nodeIds, changes: pageObjectChanges(page, after.pages[pageId]) };
}

function quoteLabel(text, id) {
  try {
    checkLabel(text);
  } catch {
    throw new Error(`${id}: the label cannot be represented as single-line Mermaid plain text.`);
  }
  return `"${text.replace(/[^\p{L}\p{N} .,_?!:\-]/gu, character =>
    character === '"' ? '#quot;' : `#${character.codePointAt(0)};`)}"`;
}

/** Returns inert source plus all loss categories. The caller must confirm before exporting. */
export function exportMermaid(document, pageId) {
  requireDiagram(has(document.pages, pageId), `Unknown page ${pageId}.`);
  const original = document.pages[pageId];
  const page = visibleDiagramPage(original);
  const losses = new Set(['Node positions, sizes and paint order', 'Document and page metadata']);
  if (page.order.length < original.order.length) losses.add('Hidden objects and their connections are omitted');
  const nodes = [];
  const edges = [];
  for (const id of Object.keys(page.objects).sort()) {
    const object = page.objects[id];
    if (object.kind === 'ink' || object.kind === 'group') {
      losses.add(`${objectKinds[object.kind]} ${id} is omitted`);
      continue;
    }
    if (object.kind === 'arrow' || object.kind === 'line') {
      requireDiagram(directedEdge(object), `${id}: only a directed arrow connecting two nodes can be exported.`);
      const { from, to, text } = object;
      losses.add('Connector IDs, ports and waypoints');
      edges.push(`${from[0]} -->${text === undefined ? '' : `|${quoteLabel(text, id)}|`} ${to[0]}`);
    } else {
      const shape = nodeShapes.get(object.kind === 'shape' ? 'rect' : object.kind);
      requireDiagram(shape, `${id}: unsupported Mermaid node shape.`);
      requireDiagram(isMermaidId(id), `${id}: this node ID is reserved by Mermaid.`);
      requireDiagram(object.kind === 'rect' || object.kind === 'shape' || object.text !== undefined,
        `${id}: add a label before exporting this node shape.`);
      if (object.kind === 'shape') losses.add('Pack shapes are exported as rectangles');
      nodes.push(object.text === undefined ? id : `${id}${shape[0]}${quoteLabel(object.text, id)}${shape[1]}`);
    }
    if (object.style) losses.add('Custom style');
    if (has(object, 'rotation')) losses.add('Rotation');
    if (has(object, 'locked')) losses.add('Locked objects');
    if (['name', 'description', 'extensions'].some(key => has(object, key))) losses.add('Object names, descriptions and extensions');
  }
  if (document.pageOrder.length > 1) losses.add('Other pages are omitted');
  const source = `flowchart LR\n${[...nodes, ...edges].map(line => `  ${line}\n`).join('')}`;
  requireDiagram(nodes.length > 0, 'This page has no exportable nodes.');
  requireDiagram(nodes.length + edges.length <= mermaidLimits.objects
    && new TextEncoder().encode(source).length <= mermaidLimits.bytes, 'This page exceeds the Mermaid export limits.');
  const { diagnostics: [diagnostic] } = parseMermaid(source);
  if (diagnostic) throw new Error(`Cannot export this page as Mermaid: ${diagnostic.message}`);
  return { source, losses: [...losses] };
}
