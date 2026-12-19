import { builtInShapePacks } from './diagram-pack-basic.mjs';

// The v1 built-in symbols and the page starters. Symbols are shapes in the built-in `symbols` pack;
// v1 files name them through the `app.ledgerboard.symbol` extension on a classic kind, and that form
// keeps reading and rendering. New v2 content refers to the pack shape directly.
const symbolNamespace = 'app.ledgerboard.symbol';
const symbolPack = builtInShapePacks.find(pack => pack.id === 'symbols');
const categoryNames = new Map(symbolPack.categories.map(category => [category.id, category.name]));

export const diagramSymbols = Object.freeze(Object.fromEntries(symbolPack.shapes.map(shape => [shape.id, Object.freeze({
  pack: categoryNames.get(shape.category), name: shape.name, kind: shape.legacyKind,
  path: shape.geometry.find(path => path.icon).icon.d, shape: `${symbolPack.id}.${shape.id}`,
  origin: symbolPack.origin, license: symbolPack.license,
})])));

export function diagramSymbol(id) {
  return typeof id === 'string' && Object.hasOwn(diagramSymbols, id) ? diagramSymbols[id] : undefined;
}

export function symbolOf(object) {
  const symbol = diagramSymbol(object.extensions?.[symbolNamespace]);
  return symbol?.kind === object.kind ? symbol : undefined;
}

/**
 * The object fields that insert symbol `id`: the v1 spelling (a classic kind plus the symbol
 * extension) by default, or a `shape` object for version 2 documents.
 */
export function symbolOptions(id, { version = 1 } = {}) {
  const symbol = diagramSymbol(id);
  if (!symbol) return undefined;
  return version >= 2
    ? { kind: 'shape', shape: symbol.shape, text: symbol.name }
    : { kind: symbol.kind, text: symbol.name, extensions: { [symbolNamespace]: id } };
}

// Each starter is made of ordinary objects, including the editable connectors.
const templates = {
  process: {
    name: 'Process flow',
    nodes: [['start', 'ellipse', 'Start', 0, 0], ['check', 'diamond', 'Ready?', 220, 0],
      ['done', 'roundedRect', 'Complete', 440, 0], ['review', 'rect', 'Review', 220, 130]],
    edges: [['start', 'east', 'check', 'west'], ['check', 'east', 'done', 'west', 'Yes'],
      ['check', 'south', 'review', 'north', 'No']],
  },
  service: {
    name: 'Service map',
    nodes: [['client', 'rect', 'Client', 0, 0], ['api', 'service', 'API service', 240, 0],
      ['data', 'store', 'Data store', 480, 0], ['queue', 'service', 'Worker', 240, 140]],
    edges: [['client', 'east', 'api', 'west'], ['api', 'east', 'data', 'west'], ['api', 'south', 'queue', 'north']],
  },
  network: {
    name: 'Network sketch',
    nodes: [['gateway', 'router', 'Gateway', 210, 0], ['office', 'rect', 'Office subnet', 0, 140],
      ['guest', 'rect', 'Guest subnet', 420, 140]],
    edges: [['gateway', 'west', 'office', 'north', '', 'line'], ['gateway', 'east', 'guest', 'north', '', 'line']],
  },
  sequence: {
    name: 'Simple sequence',
    nodes: [['client', 'rect', 'Client', 0, 0], ['service', 'service', 'Service', 300, 0]],
    edges: [
      [['client', 'south'], [70, 260], '', 'line', 'dashed'], [['service', 'south'], [370, 260], '', 'line', 'dashed'],
      [[70, 110], [370, 110], 'Request'], [[370, 185], [70, 185], 'Response'],
    ],
  },
  wireframe: {
    name: 'Low-fidelity wireframe',
    nodes: [['frame', 'rect', '', 0, 0, 320, 260], ['header', 'text', 'Sign in', 40, 20, 240, 36],
      ['email', 'input', 'Email', 40, 75, 240, 40], ['password', 'input', 'Password', 40, 135, 240, 40],
      ['submit', 'button', 'Continue', 110, 195, 170, 40]],
    edges: [],
  },
};

export const diagramTemplates = Object.freeze(Object.fromEntries(Object.entries(templates).map(([id, { name }]) => [id, name])));

/**
 * A new page for starter `id`. Version 1 pages use only v1 objects; version 2 pages place the
 * symbols as pack shapes and keep the classic kinds, which both versions share.
 */
export function diagramTemplatePage(id, { version = 1 } = {}) {
  if (!Object.hasOwn(templates, id)) throw new Error('Unknown diagram template');
  const { name, nodes, edges } = templates[id];
  const connectors = edges.map((edge, index) => {
    const [from, to, text, kind = 'arrow', dash] = typeof edge[0] === 'string'
      ? [[edge[0], edge[1]], [edge[2], edge[3]], edge[4], edge[5]] : edge;
    return [`edge${index + 1}`, { kind, from: [...from], to: [...to], ...(text ? { text } : {}), ...(dash ? { style: { dash } } : {}) }];
  });
  const shapes = nodes.map(([key, shape, text, x, y, width = 140, height = 60]) => [
    key, { ...(symbolOptions(shape, { version }) ?? { kind: shape }), text, box: [x, y, width, height] },
  ]);
  const entries = [...connectors, ...shapes];
  return { name, objects: Object.fromEntries(entries), order: entries.map(([key]) => key) };
}
