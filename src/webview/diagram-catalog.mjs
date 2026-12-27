import { builtInShapePacks } from './diagram-pack-basic.mjs';
import { compact } from './diagram-document.mjs';
import { diagramStartingPage } from './diagram-examples.mjs';

// The v1 built-in symbols stay readable; v2 refers to the pack shape directly.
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

/** The object fields for a symbol in v1 (classic kind plus extension) or v2 (pack shape). */
export function symbolOptions(id, { version = 1 } = {}) {
  const symbol = diagramSymbol(id);
  if (!symbol) return undefined;
  return version >= 2
    ? { kind: 'shape', shape: symbol.shape, text: symbol.name }
    : { kind: symbol.kind, text: symbol.name, extensions: { [symbolNamespace]: id } };
}

// An untouched original starter has hand-authored geometry. Keep only its exact signature: no
// gallery, generator or dependency on the old catalog is needed to open or preserve its files.
const legacy = new Map([
  ['Process flow', [
    '{"name":"Process flow","objects":{"check":{"box":[220,0,140,60],"kind":"diamond","text":"Ready?"},"done":{"box":[440,0,140,60],"kind":"roundedRect","text":"Complete"},"edge1":{"from":["start","east"],"kind":"arrow","to":["check","west"]},"edge2":{"from":["check","east"],"kind":"arrow","text":"Yes","to":["done","west"]},"edge3":{"from":["check","south"],"kind":"arrow","text":"No","to":["review","north"]},"review":{"box":[220,130,140,60],"kind":"rect","text":"Review"},"start":{"box":[0,0,140,60],"kind":"ellipse","text":"Start"}},"order":["edge1","edge2","edge3","start","check","done","review"]}',
  ]],
  ['Service map', [
    '{"name":"Service map","objects":{"api":{"box":[240,0,140,60],"extensions":{"app.ledgerboard.symbol":"service"},"kind":"roundedRect","text":"API service"},"client":{"box":[0,0,140,60],"kind":"rect","text":"Client"},"data":{"box":[480,0,140,60],"extensions":{"app.ledgerboard.symbol":"store"},"kind":"rect","text":"Data store"},"edge1":{"from":["client","east"],"kind":"arrow","to":["api","west"]},"edge2":{"from":["api","east"],"kind":"arrow","to":["data","west"]},"edge3":{"from":["api","south"],"kind":"arrow","to":["queue","north"]},"queue":{"box":[240,140,140,60],"extensions":{"app.ledgerboard.symbol":"service"},"kind":"roundedRect","text":"Worker"}},"order":["edge1","edge2","edge3","client","api","data","queue"]}',
    '{"name":"Service map","objects":{"api":{"box":[240,0,140,60],"kind":"shape","shape":"symbols.service","text":"API service"},"client":{"box":[0,0,140,60],"kind":"rect","text":"Client"},"data":{"box":[480,0,140,60],"kind":"shape","shape":"symbols.store","text":"Data store"},"edge1":{"from":["client","east"],"kind":"arrow","to":["api","west"]},"edge2":{"from":["api","east"],"kind":"arrow","to":["data","west"]},"edge3":{"from":["api","south"],"kind":"arrow","to":["queue","north"]},"queue":{"box":[240,140,140,60],"kind":"shape","shape":"symbols.service","text":"Worker"}},"order":["edge1","edge2","edge3","client","api","data","queue"]}',
  ]],
  ['Network sketch', [
    '{"name":"Network sketch","objects":{"edge1":{"from":["gateway","west"],"kind":"line","to":["office","north"]},"edge2":{"from":["gateway","east"],"kind":"line","to":["guest","north"]},"gateway":{"box":[210,0,140,60],"extensions":{"app.ledgerboard.symbol":"router"},"kind":"rect","text":"Gateway"},"guest":{"box":[420,140,140,60],"kind":"rect","text":"Guest subnet"},"office":{"box":[0,140,140,60],"kind":"rect","text":"Office subnet"}},"order":["edge1","edge2","gateway","office","guest"]}',
    '{"name":"Network sketch","objects":{"edge1":{"from":["gateway","west"],"kind":"line","to":["office","north"]},"edge2":{"from":["gateway","east"],"kind":"line","to":["guest","north"]},"gateway":{"box":[210,0,140,60],"kind":"shape","shape":"symbols.router","text":"Gateway"},"guest":{"box":[420,140,140,60],"kind":"rect","text":"Guest subnet"},"office":{"box":[0,140,140,60],"kind":"rect","text":"Office subnet"}},"order":["edge1","edge2","gateway","office","guest"]}',
  ]],
  ['Simple sequence', [
    '{"name":"Simple sequence","objects":{"client":{"box":[0,0,140,60],"kind":"rect","text":"Client"},"edge1":{"from":["client","south"],"kind":"line","style":{"dash":"dashed"},"to":[70,260]},"edge2":{"from":["service","south"],"kind":"line","style":{"dash":"dashed"},"to":[370,260]},"edge3":{"from":[70,110],"kind":"arrow","text":"Request","to":[370,110]},"edge4":{"from":[370,185],"kind":"arrow","text":"Response","to":[70,185]},"service":{"box":[300,0,140,60],"extensions":{"app.ledgerboard.symbol":"service"},"kind":"roundedRect","text":"Service"}},"order":["edge1","edge2","edge3","edge4","client","service"]}',
    '{"name":"Simple sequence","objects":{"client":{"box":[0,0,140,60],"kind":"rect","text":"Client"},"edge1":{"from":["client","south"],"kind":"line","style":{"dash":"dashed"},"to":[70,260]},"edge2":{"from":["service","south"],"kind":"line","style":{"dash":"dashed"},"to":[370,260]},"edge3":{"from":[70,110],"kind":"arrow","text":"Request","to":[370,110]},"edge4":{"from":[370,185],"kind":"arrow","text":"Response","to":[70,185]},"service":{"box":[300,0,140,60],"kind":"shape","shape":"symbols.service","text":"Service"}},"order":["edge1","edge2","edge3","edge4","client","service"]}',
  ]],
  ['Low-fidelity wireframe', [
    '{"name":"Low-fidelity wireframe","objects":{"email":{"box":[40,75,240,40],"extensions":{"app.ledgerboard.symbol":"input"},"kind":"rect","text":"Email"},"frame":{"box":[0,0,320,260],"kind":"rect","text":""},"header":{"box":[40,20,240,36],"kind":"text","text":"Sign in"},"password":{"box":[40,135,240,40],"extensions":{"app.ledgerboard.symbol":"input"},"kind":"rect","text":"Password"},"submit":{"box":[110,195,170,40],"extensions":{"app.ledgerboard.symbol":"button"},"kind":"roundedRect","text":"Continue"}},"order":["frame","header","email","password","submit"]}',
    '{"name":"Low-fidelity wireframe","objects":{"email":{"box":[40,75,240,40],"kind":"shape","shape":"symbols.input","text":"Email"},"frame":{"box":[0,0,320,260],"kind":"rect","text":""},"header":{"box":[40,20,240,36],"kind":"text","text":"Sign in"},"password":{"box":[40,135,240,40],"kind":"shape","shape":"symbols.input","text":"Password"},"submit":{"box":[110,195,170,40],"kind":"shape","shape":"symbols.button","text":"Continue"}},"order":["frame","header","email","password","submit"]}',
  ]],
]);

const composed = new Map([['Swimlanes', 'swimlanes'], ['Sequence', 'sequence'], ['Screen sketch', 'screen-sketch']]);
const signatures = new Map();

export function isDiagramStarterPage(page, version = 2) {
  if (!page?.name || !page.objects || !page.order) return false;
  const old = legacy.get(page.name);
  if (old) return compact(page) === old[version >= 2 && old[1] ? 1 : 0];
  const id = composed.get(page.name) ?? (page.name === 'Page 1' ? [...composed.values()].find(key => {
    const original = diagramStartingPage(key);
    return Object.keys(page.objects).length === Object.keys(original.objects).length
      && original.order.every((id, index) => page.order[index] === id);
  }) : undefined);
  if (!id) return false;
  if (!signatures.has(id)) signatures.set(id, compact(diagramStartingPage(id)));
  return compact(page) === signatures.get(id) || (page.name === 'Page 1'
    && compact({ ...page, name: diagramStartingPage(id).name }) === signatures.get(id));
}

/** The starting point as an editable page; unknown IDs remain an explicit error. */
export function diagramTemplatePage(id, options) {
  return diagramStartingPage(id, options);
}
