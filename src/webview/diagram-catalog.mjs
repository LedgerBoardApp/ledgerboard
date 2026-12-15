const symbolNamespace = 'app.ledgerboard.symbol';

export const diagramSymbols = Object.freeze(Object.fromEntries([
  ['handoff', 'Process', 'Handoff', 'roundedRect', 'M2 5h10l4 4-4 4H2m0 4h16'],
  ['check', 'Process', 'Checkpoint', 'rect', 'M3 10l5 5 10-10M3 19h15'],
  ['service', 'Systems', 'Service', 'roundedRect', 'M3 4h14v12H3zM6 8h8m-8 4h5'],
  ['store', 'Systems', 'Data store', 'rect', 'M3 5l7-3 7 3v10l-7 3-7-3zm0 0 7 3 7-3m-7 3v10'],
  ['router', 'Systems', 'Router', 'rect', 'M2 10h16m-4-4 4 4-4 4M10 2v16m-4-4 4 4 4-4'],
  ['button', 'Wireframe', 'Button', 'roundedRect', 'M3 6h14v8H3zm4 4h6'],
  ['input', 'Wireframe', 'Text field', 'rect', 'M2 5h16v10H2zm4 2v6m4-3h5'],
].map(([id, pack, name, kind, path]) => [id, Object.freeze({
  pack, name, kind, path, origin: 'Original LedgerBoard geometry', license: 'MIT',
})])));

export function diagramSymbol(id) {
  return typeof id === 'string' && Object.hasOwn(diagramSymbols, id) ? diagramSymbols[id] : undefined;
}

export function symbolOf(object) {
  const symbol = diagramSymbol(object.extensions?.[symbolNamespace]);
  return symbol?.kind === object.kind ? symbol : undefined;
}

export function symbolOptions(id) {
  const symbol = diagramSymbol(id);
  return symbol ? { kind: symbol.kind, text: symbol.name, extensions: { [symbolNamespace]: id } } : undefined;
}

// Each starter is made of ordinary v1 objects, including the editable connectors.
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

export function diagramTemplatePage(id) {
  if (!Object.hasOwn(templates, id)) throw new Error('Unknown diagram template');
  const { name, nodes, edges } = templates[id];
  const connectors = edges.map((edge, index) => {
    const [from, to, text, kind = 'arrow', dash] = typeof edge[0] === 'string'
      ? [[edge[0], edge[1]], [edge[2], edge[3]], edge[4], edge[5]] : edge;
    return [`edge${index + 1}`, { kind, from: [...from], to: [...to], ...(text ? { text } : {}), ...(dash ? { style: { dash } } : {}) }];
  });
  const shapes = nodes.map(([key, shape, text, x, y, width = 140, height = 60]) => [
    key, { ...(symbolOptions(shape) ?? { kind: shape }), text, box: [x, y, width, height] },
  ]);
  const entries = [...connectors, ...shapes];
  return { name, objects: Object.fromEntries(entries), order: entries.map(([key]) => key) };
}
