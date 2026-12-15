const assert = require('node:assert/strict');
const test = require('node:test');
const { checkoutDiagram, chainDiagram } = require('../fixtures/diagram-fixtures.js');

const modules = Promise.all([
  import('../../src/webview/diagram-editor-model.mjs'),
  import('../../src/webview/diagram-document.mjs'),
  import('../../src/webview/diagram-transaction.mjs'),
]);

async function load() {
  const [model, documentModule, transaction] = await modules;
  return { ...model, ...documentModule, ...transaction };
}

function apply(api, document, edit) {
  return api.applyTransaction(document, edit.operations).document;
}

function groupedDiagram() {
  const document = checkoutDiagram();
  const page = document.pages.p1;
  page.objects.k = { kind: 'ink', chunks: [[[500, 500], [510, 520]]] };
  page.objects.f = { kind: 'line', from: [600, 0], to: [700, 40], bends: [[650, 10]] };
  page.objects.g = { kind: 'group', members: ['a', 'k'] };
  page.objects.h = { kind: 'group', members: ['g'] };
  page.order.push('k', 'f', 'g', 'h');
  return document;
}

test('rounds units into the coordinate range and identifies object kinds', async () => {
  const api = await load();
  assert.equal(api.roundUnits(1.005), 1);
  assert.equal(api.roundUnits(-0.001), 0);
  assert.equal(Object.is(api.roundUnits(-0.001), 0), true);
  assert.equal(api.roundUnits('nope'), 0);
  assert.equal(api.roundUnits(1e9), api.limits.coordinate);
  assert.equal(api.roundUnits(-1e9), -api.limits.coordinate);
  assert.equal(api.isNode({ kind: 'diamond' }), true);
  assert.equal(api.isNode({ kind: 'arrow' }), false);
  assert.equal(api.isNode(undefined), false);
  assert.equal(api.isConnector({ kind: 'line' }), true);
  assert.equal(api.isConnector({ kind: 'ink' }), false);
  assert.equal(api.isConnector(null), false);
});

test('creates a valid empty diagram and allocates unused object ids', async () => {
  const api = await load();
  const document = api.createDiagram({ id: 'flow' });
  assert.equal(api.writeDiagram(document).includes('"title": "Untitled diagram"'), true);
  assert.deepEqual(api.createDiagram({ id: 'x', title: 'Named' }).title, 'Named');
  assert.throws(() => api.createDiagram({ id: '' }));
  const page = { objects: { n1: {}, n2: {}, n4: {} } };
  assert.equal(api.nextObjectId(page, 'n'), 'n3');
  assert.equal(api.nextObjectId(page, 'e'), 'e1');
});

test('computes ports, facing ports, end points and bounds for every object kind', async () => {
  const api = await load();
  const box = [10, 20, 100, 50];
  assert.deepEqual(api.portPoint(box, 'north'), [60, 20]);
  assert.deepEqual(api.portPoint(box, 'east'), [110, 45]);
  assert.deepEqual(api.portPoint(box, 'south'), [60, 70]);
  assert.deepEqual(api.portPoint(box, 'west'), [10, 45]);
  assert.deepEqual(api.portPoint(box, 'center'), [60, 45]);
  assert.equal(api.facingPort(box, [500, 45]), 'east');
  assert.equal(api.facingPort(box, [-500, 45]), 'west');
  assert.equal(api.facingPort(box, [60, 500]), 'south');
  assert.equal(api.facingPort(box, [60, -500]), 'north');
  const { objects } = groupedDiagram().pages.p1;
  assert.deepEqual(api.endPoint(objects, ['a', 'east']), [140, 30]);
  assert.deepEqual(api.endPoint(objects, [3, 4]), [3, 4]);
  assert.deepEqual(api.objectBounds(objects, 'a'), [0, 0, 140, 60]);
  assert.deepEqual(api.objectBounds(objects, 'e'), [140, 30, 260, 30]);
  assert.deepEqual(api.objectBounds(objects, 'f'), [600, 0, 700, 40]);
  assert.deepEqual(api.objectBounds(objects, 'k'), [500, 500, 510, 520]);
  assert.deepEqual(api.objectBounds(objects, 'h'), [0, 0, 510, 520]);
  assert.equal(api.objectBounds(objects, 'missing'), null);
  assert.equal(api.objectBounds({ g: { kind: 'group', members: [] } }, 'g'), null);
  assert.equal(api.objectBounds({ g: { kind: 'group', members: ['g'] } }, 'g'), null);
  assert.equal(api.unionBounds([null, undefined]), null);
  assert.deepEqual(api.unionBounds([[0, 0, 1, 1], null, [-1, 2, 0, 5]]), [-1, 0, 1, 5]);
  assert.deepEqual(api.pageBounds(groupedDiagram().pages.p1), [0, 0, 700, 520]);
  assert.equal(api.pageBounds({ objects: {}, order: [] }), null);
});

test('clamps zoom and fits content into a viewport', async () => {
  const api = await load();
  assert.equal(api.clampZoom(100), 4);
  assert.equal(api.clampZoom(0), 0.1);
  assert.equal(api.clampZoom(Number.NaN), 1);
  assert.deepEqual(api.fitView(null, 800, 600), { x: -40, y: -40, zoom: 1 });
  assert.deepEqual(api.fitView([0, 0, 100, 100], 0, 600), { x: -40, y: -40, zoom: 1 });
  assert.deepEqual(api.fitView([0, 0, 100, 100], 400, 300), { x: -150, y: -100, zoom: 1 });
  const wide = api.fitView([0, 0, 2000, 100], 1080, 600);
  assert.equal(wide.zoom, 0.5);
  assert.equal(wide.x, 0 - (1080 / 0.5 - 2000) / 2);
  assert.equal(api.fitView([5, 5, 5, 5], 200, 200, 10).zoom, 1);
});

test('normalizes boxes drawn in any direction and keeps them inside the coordinate range', async () => {
  const api = await load();
  assert.deepEqual(api.normalizeBox([100, 100, -40, -30]), [60, 70, 40, 30]);
  assert.deepEqual(api.normalizeBox([5, 5, 0, 0]), [5, 5, 1, 1]);
  const max = api.limits.coordinate;
  assert.deepEqual(api.normalizeBox([max, max, 100, 50]), [max - 100, max - 50, 100, 50]);
});

test('places new shapes beside the chosen shape, around obstacles, or below the page', async () => {
  const api = await load();
  const empty = api.createDiagram({ id: 'd' }).pages.p1;
  assert.deepEqual(api.placeNode(empty), [0, 0, 140, 60]);
  const page = checkoutDiagram().pages.p1;
  assert.deepEqual(api.placeNode(page, { nearId: 'a' }), [0, 120, 140, 60]);
  assert.deepEqual(api.placeNode(page, { nearId: 'b' }), [480, 0, 140, 60]);
  assert.deepEqual(api.placeNode(page, { nearId: 'e' }), [0, 120, 140, 60]);
  assert.deepEqual(api.placeNode(page, { width: 10, height: 10 }), [0, 120, 10, 10]);
  page.objects.c = { kind: 'rect', box: [0, 120, 140, 60] };
  page.objects.d = { kind: 'rect', box: [-220, 0, 140, 60] };
  page.order.push('c', 'd');
  assert.deepEqual(api.placeNode(page, { nearId: 'a' }), [0, -120, 140, 60]);
  page.objects.u = { kind: 'rect', box: [0, -120, 140, 60] };
  page.order.push('u');
  assert.deepEqual(api.placeNode(page, { nearId: 'a' }), [-220, 240, 140, 60]);
});

test('adds labelled shapes and text through a valid transaction', async () => {
  const api = await load();
  let document = api.createDiagram({ id: 'd' });
  const first = api.addNodeEdit(document, 'p1', { text: 'Start' });
  assert.deepEqual(first.select, ['n1']);
  document = apply(api, document, first);
  assert.deepEqual(document.pages.p1.objects.n1, { kind: 'rect', box: [0, 0, 140, 60], text: 'Start' });
  const text = api.addNodeEdit(document, 'p1', { kind: 'text', box: [300, 0, 80, 20], text: '   ' });
  assert.deepEqual(text.select, ['t1']);
  document = apply(api, document, text);
  assert.deepEqual(document.pages.p1.objects.t1, { kind: 'text', box: [300, 0, 80, 20] });
  assert.deepEqual(document.pages.p1.order, ['n1', 't1']);
  const long = api.addNodeEdit(document, 'p1', { text: 'x'.repeat(api.limits.text + 10), nearId: 'n1' });
  assert.equal(long.operations[0].object.text.length, api.limits.text);
  assert.throws(() => api.addNodeEdit(document, 'p1', { kind: 'arrow' }), /Unsupported node shape/);
  assert.throws(() => api.addNodeEdit(document, 'p9', {}), /Unknown page p9/);
  assert.deepEqual(api.addNodeEdit(api.createDiagram({ id: 'e' }), 'p1').operations[0].object, { kind: 'rect', box: [0, 0, 140, 60] });
});

test('connects shapes and points with facing ports and puts connectors behind shapes', async () => {
  const api = await load();
  let document = checkoutDiagram();
  const edit = api.connectEdit(document, 'p1', { from: 'b', to: 'a', text: 'back' });
  assert.deepEqual(edit.select, ['e1']);
  document = apply(api, document, api.connectEdit(document, 'p1', { kind: 'line', from: 'b', to: 'a', text: 'back' }));
  assert.deepEqual(document.pages.p1.objects.e1, { kind: 'line', from: ['b', 'west'], to: ['a', 'east'], text: 'back' });
  assert.deepEqual(document.pages.p1.order, ['e1', 'e', 'a', 'b']);
  const free = api.connectEdit(document, 'p1', { from: [0.004, 500], to: 'a' });
  assert.deepEqual(free.operations[0].object, { kind: 'arrow', from: [0, 500], to: ['a', 'south'] });
  assert.throws(() => api.connectEdit(document, 'p1', { kind: 'ink', from: 'a', to: 'b' }), /Unsupported connector/);
  assert.throws(() => api.connectEdit(document, 'p1', { from: 'a', to: 'a' }), /two different shapes/);
  assert.throws(() => api.connectEdit(document, 'p1', { from: 'e', to: 'a' }), /e is not a shape/);
  assert.throws(() => apply(api, document, api.connectEdit(document, 'p1', { from: 'b', to: 'a' })), /cycle/);
});

test('reconnects either end, refits the bound opposite end, and rejects invalid targets', async () => {
  const api = await load();
  let document = checkoutDiagram();
  document.pages.p1.objects.c = { kind: 'rect', box: [0, 200, 140, 60] };
  document.pages.p1.order.push('c');
  const edit = api.reconnectEdit(document, 'p1', 'e', 'to', 'c');
  assert.deepEqual(edit.operations[0].object.from, ['a', 'south']);
  assert.deepEqual(edit.operations[0].object.to, ['c', 'north']);
  document = apply(api, document, edit);
  document = apply(api, document, api.reconnectEdit(document, 'p1', 'e', 'from', [70, 400]));
  assert.deepEqual(document.pages.p1.objects.e.from, [70, 400]);
  assert.deepEqual(document.pages.p1.objects.e.to, ['c', 'south']);
  document = apply(api, document, api.reconnectEdit(document, 'p1', 'e', 'to', [1, 2]));
  document = apply(api, document, api.reconnectEdit(document, 'p1', 'e', 'from', 'b'));
  assert.deepEqual(document.pages.p1.objects.e, { kind: 'arrow', from: ['b', 'west'], to: [1, 2], text: 'send' });
  assert.throws(() => api.reconnectEdit(document, 'p1', 'e', 'middle', 'a'), /Unknown connector end/);
  assert.throws(() => api.reconnectEdit(document, 'p1', 'a', 'to', 'b'), /a is not a connector/);
  assert.throws(() => api.reconnectEdit(document, 'p1', 'zz', 'to', 'b'), /Unknown object zz/);
  document = apply(api, document, api.reconnectEdit(document, 'p1', 'e', 'to', 'a'));
  assert.throws(() => api.reconnectEdit(document, 'p1', 'e', 'from', 'a'), /two different shapes/);
});

test('moves shapes, free geometry and groups while bound ends follow and limits hold', async () => {
  const api = await load();
  const document = groupedDiagram();
  const edit = api.moveEdit(document, 'p1', ['h', 'f'], 10, -5);
  assert.deepEqual(edit.select, ['h', 'f']);
  const moved = apply(api, document, edit).pages.p1.objects;
  assert.deepEqual(moved.a.box, [10, -5, 140, 60]);
  assert.deepEqual(moved.k.chunks, [[[510, 495], [520, 515]]]);
  assert.deepEqual(moved.f, { kind: 'line', from: [610, -5], to: [710, 35], bends: [[660, 5]] });
  assert.deepEqual(moved.e, document.pages.p1.objects.e);
  assert.equal(edit.operations.some(operation => operation.id === 'g' || operation.id === 'h'), false);
  const bound = api.moveEdit(document, 'p1', ['e'], 5, 5);
  assert.deepEqual(bound.operations, [{ op: 'putObject', page: 'p1', id: 'e', object: document.pages.p1.objects.e }]);
  const max = api.limits.coordinate;
  const clamped = api.moveEdit(document, 'p1', ['b'], 1e9, -1e9).operations[0].object.box;
  assert.deepEqual(clamped, [max - 140, -max, 140, 60]);
  assert.deepEqual(api.moveEdit(document, 'p1', ['a'], 0, 0), { operations: [], select: ['a'] });
  assert.deepEqual(api.moveEdit(document, 'p1', ['missing'], 4, 4), { operations: [], select: ['missing'] });
});

test('resizes only shapes and edits labels only when they change', async () => {
  const api = await load();
  const document = checkoutDiagram();
  assert.deepEqual(api.resizeEdit(document, 'p1', 'a', [140, 60, -100, -20]).operations[0].object,
    { kind: 'rect', text: 'Checkout', box: [40, 40, 100, 20] });
  assert.throws(() => api.resizeEdit(document, 'p1', 'e', [0, 0, 1, 1]), /e cannot be resized/);
  assert.deepEqual(api.setLabelEdit(document, 'p1', 'a', 'Checkout').operations, []);
  assert.deepEqual(api.setLabelEdit(document, 'p1', 'a', 'Pay').operations[0].object.text, 'Pay');
  assert.equal(api.setLabelEdit(document, 'p1', 'e', '').operations[0].object.text, undefined);
  delete document.pages.p1.objects.b.text;
  assert.deepEqual(api.setLabelEdit(document, 'p1', 'b', ' ').operations, []);
  assert.deepEqual(api.setLabelEdit(document, 'p1', 'b', null).operations, []);
});

test('removes objects with their bound connectors and trims or drops affected groups', async () => {
  const api = await load();
  const document = groupedDiagram();
  const edit = api.removeEdit(document, 'p1', ['a', 'ghost']);
  const trimmed = apply(api, document, edit);
  const after = trimmed.pages.p1;
  assert.deepEqual(Object.keys(after.objects).sort(), ['b', 'f', 'g', 'h', 'k']);
  assert.deepEqual(after.objects.g.members, ['k']);
  assert.deepEqual(after.order, ['b', 'k', 'f', 'g', 'h']);
  const cascade = apply(api, trimmed, api.removeEdit(trimmed, 'p1', ['k'])).pages.p1;
  assert.deepEqual(Object.keys(cascade.objects).sort(), ['b', 'f']);
  const whole = apply(api, document, api.removeEdit(document, 'p1', ['h'])).pages.p1;
  assert.deepEqual(Object.keys(whole.objects).sort(), ['b', 'f']);
  assert.deepEqual(api.removeEdit(document, 'p1', ['ghost']), { operations: [], select: [] });
});

test('records pen strokes in chunks without repeated points', async () => {
  const api = await load();
  const document = api.createDiagram({ id: 'd' });
  assert.deepEqual(api.inkEdit(document, 'p1', []), { operations: [], select: [] });
  const points = [[0, 0], [0, 0], ...Array.from({ length: 300 }, (_, i) => [i + 1, i % 7])];
  const edit = api.inkEdit(document, 'p1', points);
  assert.deepEqual(edit.select, ['k1']);
  const ink = apply(api, document, edit).pages.p1.objects.k1;
  assert.deepEqual(ink.chunks.map(chunk => chunk.length), [api.limits.chunk, 301 - api.limits.chunk]);
  assert.deepEqual(ink.chunks[0].slice(0, 2), [[0, 0], [1, 0]]);
});

test('sets the title while keeping other metadata', async () => {
  const api = await load();
  const document = checkoutDiagram();
  document.description = 'About';
  assert.deepEqual(api.setTitleEdit(document, ' Checkout ').operations, []);
  const edit = api.setTitleEdit(document, 'Orders');
  assert.deepEqual(edit.operations, [{ op: 'setMetadata', metadata: { tickets: ['AO-002'], description: 'About', title: 'Orders' } }]);
  const blank = apply(api, document, api.setTitleEdit(document, '   '));
  assert.equal(blank.title, 'Untitled diagram');
  assert.equal(blank.description, 'About');
});

test('undo and redo replay inverses, a new edit clears redo, and history is bounded', async () => {
  const api = await load();
  const history = api.createHistory();
  const original = checkoutDiagram();
  let document = api.commitEdit(history, original, api.moveEdit(original, 'p1', ['a'], 10, 0).operations);
  document = api.commitEdit(history, document, api.setLabelEdit(document, 'p1', 'b', 'Post').operations);
  const edited = api.writeDiagram(document);
  document = api.undoEdit(history, document);
  document = api.undoEdit(history, document);
  assert.equal(api.writeDiagram(document), api.writeDiagram(original));
  assert.equal(api.undoEdit(history, document), null);
  document = api.redoEdit(history, api.redoEdit(history, document));
  assert.equal(api.writeDiagram(document), edited);
  assert.equal(api.redoEdit(history, document), null);
  document = api.undoEdit(history, document);
  api.commitEdit(history, document, []);
  assert.equal(history.redo.length, 0);
  for (let i = 0; i < api.historyLimit + 5; i++) document = api.commitEdit(history, document, api.moveEdit(document, 'p1', ['a'], 1, 0).operations);
  assert.equal(history.undo.length, api.historyLimit);
});

test('outlines shapes in reading order with their connections, then connectors and free geometry', async () => {
  const api = await load();
  const document = groupedDiagram();
  const page = document.pages.p1;
  page.objects.c = { kind: 'diamond', box: [0, 100, 60, 60], name: 'Decide' };
  page.objects.t = { kind: 'text', box: [300, 10, 40, 20] };
  page.objects.l = { kind: 'line', from: ['c', 'east'], to: ['b', 'south'] };
  page.objects.m = { kind: 'arrow', from: [900, 900], to: ['c', 'north'], text: 'in' };
  page.order.push('c', 't', 'l', 'm');
  assert.deepEqual(api.readingOrder(page), ['a', 'b', 't', 'c']);
  const described = api.outlineEntries(page).map(api.describeEntry);
  assert.deepEqual(described, [
    'Rectangle Checkout, connected to Mail (send)',
    'Rectangle Mail, connected from Checkout (send); with Decide',
    'Text t',
    'Diamond Decide, connected with Mail; from point 900, 900 (in)',
    'Arrow send, from Checkout to Mail',
    'Line l, from Decide to Mail',
    'Arrow in, from point 900, 900 to Decide',
    'Pen stroke k',
    'Line f, from point 600, 0 to point 700, 40',
    'Group g',
    'Group h',
  ]);
  assert.equal(api.objectLabel({ kind: 'rect', name: ' ', text: 'Body' }, 'x'), 'Body');
});

test('reading order joins a row while a shape centre is within it and breaks ties by position then id', async () => {
  const api = await load();
  const page = { objects: {
    b: { kind: 'rect', box: [0, 0, 10, 10] }, a: { kind: 'rect', box: [0, 0, 10, 10] },
    c: { kind: 'rect', box: [50, 4, 10, 10] }, d: { kind: 'rect', box: [0, 6, 10, 10] },
    e: { kind: 'rect', box: [0, 20, 10, 10] },
  }, order: [] };
  assert.deepEqual(api.readingOrder(page), ['a', 'b', 'd', 'c', 'e']);
});

test('renders every object kind as element records with escaped text and no markup', async () => {
  const api = await load();
  const document = groupedDiagram();
  const page = document.pages.p1;
  Object.assign(page.objects, {
    r: { kind: 'roundedRect', box: [0, 300, 40, 20], style: { fill: '#eeeeee', opacity: 0.5, dash: 'dotted' } },
    o: { kind: 'ellipse', box: [100, 300, 40, 20] },
    d: { kind: 'diamond', box: [200, 300, 40, 20] },
    t: { kind: 'text', box: [300, 300, 40, 20], text: '<b>"one"\n& two</b>', style: { fontSize: 10 } },
    p: { kind: 'ink', chunks: [[[1, 1]]], style: { stroke: '#ff0000' } },
    n: { kind: 'line', from: ['o', 'east'], to: ['d', 'west'], style: { arrowhead: 'end', dash: 'dashed', strokeWidth: 3 } },
  });
  page.order.push('r', 'o', 'd', 't', 'p', 'n');
  const plain = api.sceneElements(page);
  assert.equal(plain.some(element => element.attrs['data-object-id'] === 'g'), false);
  const byId = Object.fromEntries(plain.map(element => [element.attrs['data-object-id'], element.children]));
  assert.equal(byId.r[0].attrs.rx, '5');
  assert.equal(byId.r[0].attrs['stroke-dasharray'], '2 4');
  assert.equal(byId.r[0].attrs.opacity, '0.5');
  assert.equal(byId.o[0].tag, 'ellipse');
  assert.equal(byId.d[0].attrs.points, '220,300 240,310 220,320 200,310');
  assert.equal(byId.t.length, 1);
  assert.deepEqual(byId.t[0].children.map(child => child.text), ['<b>"one"', '& two</b>']);
  assert.equal(byId.t[0].attrs.y, '304');
  assert.equal(byId.p[0].tag, 'circle');
  assert.equal(byId.p[0].attrs.fill, '#ff0000');
  assert.deepEqual(byId.n.map(child => child.tag), ['polyline', 'polygon']);
  assert.equal(byId.n[0].attrs['stroke-dasharray'], '8 5');
  assert.deepEqual(byId.e.map(child => child.tag), ['polyline', 'polygon', 'text']);
  assert.deepEqual(byId.f.map(child => child.tag), ['polyline']);
  assert.equal(byId.k[0].attrs['stroke-linecap'], 'round');
  const interactive = Object.fromEntries(api.sceneElements(page, api.lightTheme, { interactive: true })
    .map(element => [element.attrs['data-object-id'], element.children]));
  assert.equal(interactive.t[0].attrs.fill, 'transparent');
  assert.equal(interactive.e[0].attrs.class, 'diagram-hit');
  assert.equal(interactive.k[0].attrs.class, 'diagram-hit');
  const markup = api.serializeElement(byId.t[0]);
  assert.equal(markup.includes('<b>'), false);
  assert.equal(markup.includes('&lt;b&gt;&quot;one&quot;'), true);
  assert.equal(api.serializeElement({ tag: 'g' }), '<g></g>');
});

test('exports a standalone SVG for a page and empty pages, and suggests safe file names', async () => {
  const api = await load();
  const document = checkoutDiagram();
  document.title = 'A & <B>';
  const svg = api.sceneSvg(document, 'p1');
  assert.equal(svg.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="-20 -20 440 100"'), true);
  assert.equal(svg.includes('<title>A &amp; &lt;B&gt;</title>'), true);
  assert.equal(/<script|href=|url\(/.test(svg), false);
  const empty = api.sceneSvg(api.createDiagram({ id: 'd' }), 'p1', { padding: 0 });
  assert.equal(empty.includes('viewBox="0 0 1 1"'), true);
  assert.throws(() => api.sceneSvg(document, 'p2'), /Unknown page p2/);
  assert.equal(api.diagramFileName('  Order flow: v2!  '), 'order-flow-v2.ledger.json');
  assert.equal(api.diagramFileName('***', '.svg'), 'diagram.svg');
  assert.equal(api.diagramFileName('x'.repeat(80)).length, 60 + '.ledger.json'.length);
});

test('edits on a large chain stay valid and reversible', async () => {
  const api = await load();
  const history = api.createHistory();
  const original = chainDiagram(200);
  const before = api.writeDiagram(original);
  const document = api.commitEdit(history, original, api.removeEdit(original, 'p1', ['n100']).operations);
  assert.equal(Object.keys(document.pages.p1.objects).length, 200 + 199 - 3);
  assert.equal(api.writeDiagram(api.undoEdit(history, document)), before);
});
