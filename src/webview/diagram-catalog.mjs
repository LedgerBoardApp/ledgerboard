import { builtInShapePacks } from './diagram-pack-basic.mjs';
import { compact } from './diagram-document.mjs';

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
    group: 'Starters', starter: true, description: 'A simple flow with a decision and a review branch.',
    keywords: ['process', 'decision', 'workflow'],
    nodes: [['start', 'ellipse', 'Start', 0, 0], ['check', 'diamond', 'Ready?', 220, 0],
      ['done', 'roundedRect', 'Complete', 440, 0], ['review', 'rect', 'Review', 220, 130]],
    edges: [['start', 'east', 'check', 'west'], ['check', 'east', 'done', 'west', 'Yes'],
      ['check', 'south', 'review', 'north', 'No']],
  },
  service: {
    name: 'Service map',
    group: 'Starters', starter: true, description: 'Connect a client, an API, a data store and a worker.',
    keywords: ['system', 'api', 'service', 'database'],
    nodes: [['client', 'rect', 'Client', 0, 0], ['api', 'service', 'API service', 240, 0],
      ['data', 'store', 'Data store', 480, 0], ['queue', 'service', 'Worker', 240, 140]],
    edges: [['client', 'east', 'api', 'west'], ['api', 'east', 'data', 'west'], ['api', 'south', 'queue', 'north']],
  },
  network: {
    name: 'Network sketch',
    group: 'Starters', starter: true, description: 'Sketch a gateway and two subnets.',
    keywords: ['network', 'router', 'gateway', 'subnet'],
    nodes: [['gateway', 'router', 'Gateway', 210, 0], ['office', 'rect', 'Office subnet', 0, 140],
      ['guest', 'rect', 'Guest subnet', 420, 140]],
    edges: [['gateway', 'west', 'office', 'north', '', 'line'], ['gateway', 'east', 'guest', 'north', '', 'line']],
  },
  sequence: {
    name: 'Simple sequence',
    group: 'Starters', starter: true, description: 'Show a client request and a service response.',
    keywords: ['sequence', 'message', 'request', 'response'],
    nodes: [['client', 'rect', 'Client', 0, 0], ['service', 'service', 'Service', 300, 0]],
    edges: [
      [['client', 'south'], [70, 260], '', 'line', 'dashed'], [['service', 'south'], [370, 260], '', 'line', 'dashed'],
      [[70, 110], [370, 110], 'Request'], [[370, 185], [70, 185], 'Response'],
    ],
  },
  wireframe: {
    name: 'Low-fidelity wireframe',
    group: 'Starters', starter: true, description: 'Sketch a sign-in screen with editable controls.',
    keywords: ['wireframe', 'screen', 'form', 'ui', 'design'],
    nodes: [['frame', 'rect', '', 0, 0, 320, 260], ['header', 'text', 'Sign in', 40, 20, 240, 36],
      ['email', 'input', 'Email', 40, 75, 240, 40], ['password', 'input', 'Password', 40, 135, 240, 40],
      ['submit', 'button', 'Continue', 110, 195, 170, 40]],
    edges: [],
  },
  flowchart: {
    name: 'Flowchart with decisions',
    group: 'Flow and process', description: 'Follow a decision through two branches to an outcome.',
    keywords: ['flowchart', 'decision', 'decisions', 'branch', 'workflow'],
    nodes: [
      ['start', 'flowchart.terminator', 'Start', 80, 0, 120, 60],
      ['decision', 'flowchart.decision', 'Ready?', 80, 100, 120, 80],
      ['yes', 'flowchart.process', 'Approve', 0, 220, 120, 80],
      ['no', 'flowchart.decision', 'Review?', 160, 220, 120, 80],
      ['end', 'flowchart.terminator', 'Complete', 0, 340, 120, 60],
      ['escalate', 'flowchart.terminator', 'Escalate', 160, 340, 120, 60],
    ],
    edges: [
      ['start', 'south', 'decision', 'north'], ['decision', 'south', 'yes', 'north', 'Yes'],
      ['decision', 'south', 'no', 'north', 'No'], ['yes', 'south', 'end', 'north'],
      ['no', 'south', 'escalate', 'north'],
    ],
  },
  swimlane: {
    name: 'Swimlane process',
    group: 'Flow and process', description: 'Hand work between two roles in separate lanes.',
    keywords: ['swimlane', 'lane', 'handoff', 'roles', 'process'],
    frames: [
      ['customer', 'customerframe', 'Customer', -4, 4, 168, 240, ['intake', 'validate']],
      ['operations', 'operationsframe', 'Operations', -4, 284, 168, 240, ['fulfil', 'notify']],
    ],
    nodes: [
      ['intake', 'flowchart.process', 'Intake', 20, 60, 120, 60],
      ['validate', 'flowchart.process', 'Validate', 20, 160, 120, 60],
      ['fulfil', 'flowchart.process', 'Fulfil', 20, 340, 120, 60],
      ['notify', 'flowchart.process', 'Notify', 20, 440, 120, 60],
    ],
    edges: [['intake', 'south', 'validate', 'north'], ['validate', 'south', 'fulfil', 'north'],
      ['fulfil', 'south', 'notify', 'north']],
  },
  'three-tier': {
    name: 'Three-tier application',
    group: 'Architecture', description: 'Separate presentation, application and data into three tiers.',
    keywords: ['architecture', 'three tier', 'application', 'layers', 'web', 'api', 'database'],
    frames: [
      ['presentation', 'presentationframe', 'Presentation', -4, 4, 168, 140, ['web']],
      ['application', 'applicationframe', 'Application', -4, 184, 168, 140, ['api']],
      ['data', 'dataframe', 'Data', -4, 364, 168, 140, ['database']],
    ],
    nodes: [
      ['web', 'basic.rounded-rect', 'Web app', 20, 60, 120, 60],
      ['api', 'symbols.service', 'API', 20, 240, 120, 60],
      ['database', 'basic.cylinder', 'Database', 20, 420, 120, 60],
    ],
    edges: [['web', 'south', 'api', 'north'], ['api', 'south', 'database', 'north']],
  },
  'network-zones': {
    name: 'Network zones',
    group: 'Architecture', description: 'Separate internet, public and private network zones.',
    keywords: ['architecture', 'network', 'zone', 'zones', 'security', 'firewall', 'subnet'],
    frames: [
      ['internet', 'internetframe', 'Internet', -4, 4, 168, 140, ['gateway']],
      ['public', 'publicframe', 'Public zone', -4, 184, 168, 140, ['server']],
      ['private', 'privateframe', 'Private zone', -4, 364, 168, 140, ['database']],
    ],
    nodes: [
      ['gateway', 'symbols.router', 'Gateway', 20, 60, 120, 60],
      ['server', 'symbols.service', 'Web server', 20, 240, 120, 60],
      ['database', 'basic.cylinder', 'Database', 20, 420, 120, 60],
    ],
    edges: [['gateway', 'south', 'server', 'north'], ['server', 'south', 'database', 'north']],
  },
  'org-chart': {
    name: 'Org chart',
    group: 'Organization', description: 'Show reporting lines from a lead to teams and reports.',
    keywords: ['organization', 'organisation', 'hierarchy', 'people', 'team', 'reporting'],
    nodes: [
      ['lead', 'basic.rounded-rect', 'Lead', 240, 0, 120, 60],
      ['teamA', 'basic.rounded-rect', 'Team A', 160, 100, 120, 60],
      ['teamB', 'basic.rounded-rect', 'Team B', 320, 100, 120, 60],
      ['reportA', 'basic.rounded-rect', 'Report A', 0, 200, 120, 60],
      ['reportB', 'basic.rounded-rect', 'Report B', 160, 200, 120, 60],
      ['reportC', 'basic.rounded-rect', 'Report C', 320, 200, 120, 60],
      ['reportD', 'basic.rounded-rect', 'Report D', 480, 200, 120, 60],
    ],
    edges: [['lead', 'south', 'teamA', 'north'], ['lead', 'south', 'teamB', 'north'],
      ['teamA', 'west', 'reportA', 'east'], ['teamA', 'south', 'reportB', 'north'],
      ['teamB', 'south', 'reportC', 'north'], ['teamB', 'east', 'reportD', 'west']],
  },
  'decision-tree': {
    name: 'Decision tree',
    group: 'Flow and process', description: 'Follow yes/no decisions to four possible outcomes.',
    keywords: ['decision', 'decisions', 'tree', 'branch', 'yes', 'no', 'outcome'],
    nodes: [
      ['root', 'flowchart.decision', 'Ready?', 240, 0, 120, 80],
      ['left', 'flowchart.decision', 'Local?', 160, 120, 120, 80],
      ['right', 'flowchart.decision', 'Paid?', 320, 120, 120, 80],
      ['a', 'flowchart.process', 'Act now', 0, 240, 120, 60],
      ['b', 'flowchart.process', 'Schedule', 160, 240, 120, 60],
      ['c', 'flowchart.process', 'Confirm', 320, 240, 120, 60],
      ['d', 'flowchart.process', 'Follow up', 480, 240, 120, 60],
    ],
    edges: [['root', 'south', 'left', 'north', 'Yes'], ['root', 'south', 'right', 'north', 'No'],
      ['left', 'west', 'a', 'east', 'Yes'], ['left', 'south', 'b', 'north', 'No'],
      ['right', 'south', 'c', 'north', 'Yes'], ['right', 'east', 'd', 'west', 'No']],
  },
};

export const diagramTemplates = Object.freeze(Object.fromEntries(Object.entries(templates).map(([id, { name }]) => [id, name])));
export const diagramTemplateCatalog = Object.freeze(Object.entries(templates).map(([id, { name, group, description, keywords, starter = false }]) =>
  Object.freeze({ id, name, group, description, starter, keywords: Object.freeze([...keywords]) })));

/** Matches every search term against the name, group, description and keywords without network access. */
export function searchDiagramTemplates(query) {
  if (typeof query !== 'string') throw new Error('Template search must be text');
  const words = query.normalize('NFKC').toLowerCase().trim().split(/\s+/).filter(Boolean);
  if (!words.length) return [...diagramTemplateCatalog];
  return diagramTemplateCatalog.filter(template => {
    const text = [template.name, template.group, template.description, ...template.keywords].join(' ').normalize('NFKC').toLowerCase();
    return words.every(word => text.includes(word));
  });
}

const referenceFallbacks = Object.freeze({
  'flowchart.terminator': 'roundedRect', 'flowchart.process': 'rect', 'flowchart.decision': 'diamond',
  'basic.rounded-rect': 'roundedRect', 'basic.frame': 'roundedRect', 'basic.cylinder': 'store',
});

function templateShape(shape, version) {
  if (!shape.includes('.')) return symbolOptions(shape, { version }) ?? { kind: shape };
  if (version >= 2) return { kind: 'shape', shape };
  const fallback = referenceFallbacks[shape] ?? shape.split('.')[1];
  return symbolOptions(fallback, { version }) ?? { kind: fallback };
}

const starterSignatures = new Map();
const starterIds = new Map(diagramTemplateCatalog.filter(template => template.starter).map(template => [template.name, template.id]));

/** The original starters intentionally contain hand-authored geometry (including a wireframe overlay). */
export function isDiagramStarterPage(page, version = 2) {
  if (!page || !page.name || !page.objects || !page.order) return false;
  const id = starterIds.get(page.name);
  if (!id) return false;
  const key = `${version}:${id}`;
  if (!starterSignatures.has(key)) {
    starterSignatures.set(key, compact(diagramTemplatePage(id, { version })));
  }
  return compact(page) === starterSignatures.get(key);
}

/**
 * Fresh plain data for a page from `id`. The starters keep their original output; reference
 * templates use built-in pack shapes in v2 and editable classic fallbacks in v1.
 */
export function diagramTemplatePage(id, { version = 1 } = {}) {
  if (!Object.hasOwn(templates, id)) throw new Error('Unknown diagram template');
  const { name, nodes, edges, frames = [], starter = false } = templates[id];
  const connectors = edges.map((edge, index) => {
    const [from, to, text, kind = 'arrow', dash] = typeof edge[0] === 'string'
      ? [[edge[0], !starter && version >= 2 ? 'auto' : edge[1]], [edge[2], !starter && version >= 2 ? 'auto' : edge[3]], edge[4], edge[5]] : edge;
    return [`edge${index + 1}`, { kind, from: [...from], to: [...to], ...(text ? { text } : {}), ...(dash ? { style: { dash } } : {}) }];
  });
  const shapes = nodes.map(([key, shape, text, x, y, width = 140, height = 60]) => [
    key, { ...templateShape(shape, version), text, box: [x, y, width, height] },
  ]);
  const frameShapes = frames.map(([, frame, text, x, y, width, height]) =>
    [frame, { ...templateShape('basic.frame', version), text, box: [x, y, width, height], style: { fill: 'none' } }]);
  const groups = frames.map(([key, frame, , , , , , members]) =>
    [key, { kind: 'group', members: [frame, ...members], extensions: { 'app.ledgerboard.container': { frame, pad: 24 } } }]);
  const entries = [...frameShapes, ...connectors, ...shapes, ...groups];
  return { name, objects: Object.fromEntries(entries), order: entries.map(([key]) => key) };
}
