const assert = require('node:assert/strict');
const test = require('node:test');
const { checkoutDiagram, drawingDiagram, largeDrawing } = require('../fixtures/diagram-fixtures');

const modules = Promise.all([
  import('../../src/webview/diagram-edits.mjs'),
  import('../../src/webview/diagram-transaction.mjs'),
  import('../../src/webview/diagram-codec.mjs'),
  import('../../src/webview/diagram-document.mjs'),
  import('../../src/webview/diagram-packs.mjs'),
  import('../../src/webview/diagram-catalog.mjs'),
  import('../../src/webview/diagram-pack-basic.mjs'),
  import('../../src/webview/diagram-render.mjs'),
  import('../../src/webview/diagram-routing.mjs'),
]);

async function load() {
  return Object.assign({}, ...await modules);
}

const layerKey = 'app.ledgerboard.layers';
const routingKey = 'app.ledgerboard.routing';

// Deterministic stand-in for crypto randomness, so generated IDs are stable between runs.
function sequence() {
  let next = 0;
  return () => (next++ % 37) / 37;
}

// The version 2 drawing fixture with every object and layer lock removed.
function editable() {
  const document = drawingDiagram();
  const page = document.pages.main;
  delete page.objects.frame.locked;
  delete page.objects.d.locked;
  page.extensions[layerKey] = [{ id: 'base', name: 'Base' }, { id: 'notes', name: 'Notes' }];
  return document;
}

// `editable()` with the `notes` layer (shapes c and r, and connector e4 bound to c) hidden.
function hiddenNotes() {
  const document = editable();
  document.pages.main.extensions[layerKey][1] = { id: 'notes', name: 'Notes', hidden: true };
  return document;
}

// Applies an edit, checks the result is a valid document and that the inverse restores the exact bytes.
function commit(api, document, edit) {
  assert.ok(edit.operations.length, 'expected the edit to change the document');
  const before = api.writeDiagram(document);
  const { document: after, inverse } = api.applyTransaction(document, edit.operations);
  api.validateDiagram(after);
  assert.equal(api.writeDiagram(api.applyTransaction(after, inverse).document), before);
  return after;
}

function objectsOf(edit) {
  return Object.fromEntries(edit.operations.filter(operation => operation.op === 'putObject')
    .map(operation => [operation.id, operation.object]));
}

function orderOf(edit) {
  return edit.operations.find(operation => operation.op === 'setOrder')?.order;
}

test('newObjectId draws readable IDs from injected randomness and never reuses one', async () => {
  const { newObjectId, nextObjectId } = await load();
  let calls = 0;
  const page = { objects: { aaaaaaaa: {} } };
  assert.equal(newObjectId(page, { random: () => (calls++ < 8 ? 0 : 0.999) }), 'z9999999');
  assert.equal(newObjectId({ objects: {} }, { random: () => 1 }), 'z9999999');
  assert.throws(() => newObjectId(page, { random: () => 0 }), /Could not allocate a new object ID/);
  assert.throws(() => newObjectId({ objects: {} }, { random: () => 0, taken: new Set(['aaaaaaaa']) }), /Could not allocate/);
  assert.match(newObjectId(page), /^[a-z][a-z0-9]{7}$/);
  assert.equal(nextObjectId({ objects: { n1: {}, n2: {} } }, 'n'), 'n3');
});

test('newObjectId picks characters without bias by discarding random bytes that would favour some', async t => {
  const { newObjectId } = await load();
  // 255 is discarded for 26 letters (limit 234) and 252 for 36 characters (limit 252).
  const bytes = [255, 3, 252, 0, 35, 71, 72, 251, 10, 200];
  const drawn = [];
  t.mock.method(globalThis.crypto, 'getRandomValues', array => {
    array[0] = bytes[drawn.length];
    drawn.push(array[0]);
    return array;
  });
  assert.equal(newObjectId({ objects: {} }), 'da99a9ku');
  assert.deepEqual(drawn, bytes);
});

test('newObjectId falls back to Math.random where Web Crypto is unavailable', async t => {
  const { newObjectId } = await load();
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  Object.defineProperty(globalThis, 'crypto', { value: undefined, configurable: true, writable: true });
  t.mock.method(Math, 'random', () => 0.5);
  try {
    assert.equal(newObjectId({ objects: {} }), 'nsssssss');
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'crypto', descriptor);
    else delete globalThis.crypto;
  }
});

test('editBlocker reports locked objects, groups and layers before hidden ones', async () => {
  const { editBlocker } = await load();
  const page = drawingDiagram().pages.main;
  assert.equal(editBlocker(page, ['e1']), undefined);
  assert.equal(editBlocker(page, ['a']), 'locked', 'inside the locked frame group');
  assert.equal(editBlocker(page, ['c']), 'locked', 'on the locked notes layer');
  const open = editable().pages.main;
  open.objects.a.locked = true;
  assert.equal(editBlocker(open, ['inner']), 'locked', 'a locked member blocks its group');
  assert.equal(editBlocker(open, ['inner'], { deep: false }), undefined);
  assert.equal(editBlocker(hiddenNotes().pages.main, ['a', 'c']), 'hidden');
  assert.equal(editBlocker(hiddenNotes().pages.main, ['missing']), undefined);
});

test('styleEdit applies each key only where it means something and round-trips', async () => {
  const api = await load();
  const document = editable();
  const { objects } = document.pages.main;
  const edit = api.styleEdit(document, 'main', ['a', 'e4', 'pen'], {
    fill: '#ff0000', arrowEnd: 'triangle', textColor: '#000000', strokeWidth: 3.456,
  });
  assert.deepEqual(edit.select, ['a', 'e4', 'pen']);
  assert.deepEqual(objectsOf(edit), {
    a: { ...objects.a, style: { ...objects.a.style, fill: '#ff0000', textColor: '#000000', strokeWidth: 3.46 } },
    e4: { ...objects.e4, style: { arrowEnd: 'triangle', textColor: '#000000', strokeWidth: 3.46 } },
    pen: { ...objects.pen, style: { stroke: '#e03131', strokeWidth: 3.46 } },
  });
  commit(api, document, edit);

  const grouped = api.styleEdit(document, 'main', ['inner'], { fontSize: 20 });
  assert.deepEqual(Object.keys(objectsOf(grouped)), ['a', 'b'], 'groups style their leaves, not themselves');
  commit(api, document, grouped);
  assert.deepEqual(api.styleEdit(document, 'main', ['a'], { fill: '#e7f5ff' }).operations, []);
  assert.deepEqual(api.styleEdit(document, 'main', ['e1'], { fill: '#ffffff' }).operations, []);
  assert.deepEqual(api.styleEdit(document, 'main', ['e1'], { cornerRadius: 12 }).operations, [], 'copied node corners never reach a connector');
  assert.deepEqual(api.styleEdit(document, 'main', ['a'], { cornerRadius: 12 }).operations[0].object.style.cornerRadius, 12);
});

test('styleEdit removes keys with null and translates the legacy arrowhead', async () => {
  const api = await load();
  const document = editable();
  const { objects } = document.pages.main;
  objects.e4.style = { arrowhead: 'end' };
  objects.e5.style = { arrowhead: 'end' };
  objects.e5.extensions = { [routingKey]: true, 'com.example.tool': { kept: true } };

  const removed = api.styleEdit(document, 'main', ['a'], { shadow: null, roughness: undefined });
  const { shadow, roughness, ...rest } = objects.a.style;
  assert.ok(shadow && roughness);
  assert.deepEqual(objectsOf(removed).a.style, rest);
  assert.equal(has(objectsOf(api.styleEdit(document, 'main', ['e2'], { arrowhead: null })).e2, 'style'), false);

  const heads = objectsOf(api.styleEdit(document, 'main', ['e2', 'e4', 'e5'], { arrowStart: 'circleOpen' }));
  assert.deepEqual(heads.e2.style, { arrowEnd: 'none', arrowStart: 'circleOpen' }, 'an arrow without its end head');
  assert.deepEqual(heads.e4.style, { arrowEnd: 'triangle', arrowStart: 'circleOpen' }, 'a line with an end head');
  assert.deepEqual(heads.e5.style, { arrowStart: 'circleOpen' }, 'an arrow keeps its default end head');

  const routed = api.styleEdit(document, 'main', ['e5'], { routing: 'curve' });
  assert.deepEqual(objectsOf(routed).e5.extensions, { 'com.example.tool': { kept: true } });
  commit(api, document, routed);
  objects.e4.extensions = { [routingKey]: true };
  assert.equal(has(objectsOf(api.styleEdit(document, 'main', ['e4'], { routing: 'elbow' })).e4, 'extensions'), false,
    'the style routing replaces the legacy flag');
});

function has(object, key) {
  return Object.hasOwn(object, key);
}

test('styleEdit validates values for the document version and skips locked or hidden targets', async () => {
  const api = await load();
  assert.throws(() => api.styleEdit(editable(), 'main', ['a'], 'red'), /style: expected an object/);
  assert.throws(() => api.styleEdit(editable(), 'main', ['a'], { fill: 'red!' }), /^Error: style\.fill/);
  assert.throws(() => api.styleEdit(checkoutDiagram(), 'p1', ['a'], { arrowEnd: 'none' }), /style/);
  assert.throws(() => api.styleEdit(editable(), 'nowhere', ['a'], {}), /Unknown page nowhere/);
  assert.deepEqual(api.styleEdit(drawingDiagram(), 'main', ['a'], { fill: '#ffffff' }),
    { operations: [], select: ['a'], reason: 'locked' });
  assert.deepEqual(api.styleEdit(hiddenNotes(), 'main', ['c'], { fill: '#ffffff' }),
    { operations: [], select: ['c'], reason: 'hidden' });
});

test('setLabelEdit sets, trims and clears text and is also setTextEdit', async () => {
  const api = await load();
  const document = checkoutDiagram();
  const cleared = api.setLabelEdit(document, 'p1', 'e', '  ');
  assert.deepEqual(cleared, {
    operations: [{ op: 'putObject', page: 'p1', id: 'e', object: { kind: 'arrow', from: ['a', 'east'], to: ['b', 'west'] } }],
    select: ['e'],
  });
  commit(api, document, cleared);
  assert.deepEqual(api.setLabelEdit(document, 'p1', 'a', 'Checkout').operations, []);
  assert.equal(api.setTextEdit, api.setLabelEdit);
  assert.throws(() => api.setLabelEdit(document, 'p1', 'zz', 'x'), /Unknown object zz/);
  assert.deepEqual(api.setLabelEdit(drawingDiagram(), 'main', 'note', 'Hi'), { operations: [], select: ['note'], reason: 'locked' });
  assert.deepEqual(api.setLabelEdit(hiddenNotes(), 'main', 'c', 'Hi'), { operations: [], select: ['c'], reason: 'hidden' });
});

test('text past the limit is refused whole, never shortened, wherever it enters a drawing', async () => {
  const api = await load();
  const document = checkoutDiagram();
  const drawing = editable();
  const limit = api.textLimit(document);
  assert.equal(limit, api.limits.text);
  assert.equal(api.textLimit(drawing), api.limitsV2.text);
  const long = 'x'.repeat(limit + 1);
  const full = 'y'.repeat(limit);
  const refused = select => ({ operations: [], select, reason: 'too-long' });

  assert.deepEqual(api.setLabelEdit(document, 'p1', 'a', long), refused(['a']));
  assert.deepEqual(api.setTextEdit(document, 'p1', 'e', long), refused(['e']));
  const labelled = api.setTextEdit(document, 'p1', 'a', full);
  assert.equal(objectsOf(labelled).a.text, full);
  commit(api, document, labelled);
  assert.equal(objectsOf(api.setLabelEdit(document, 'p1', 'a', ' '.repeat(limit + 1))).a.text, undefined,
    'blank text clears the label, so nothing too long is stored');
  assert.deepEqual(api.addNodeEdit(document, 'p1', { text: long }), refused([]));
  const added = api.addNodeEdit(document, 'p1', { text: full });
  assert.equal(objectsOf(added).n1.text, full);
  commit(api, document, added);
  assert.deepEqual(api.pasteEdit(document, 'p1', long), refused([]));
  assert.deepEqual(api.pasteEdit(document, 'p1', long, { at: [0, 0] }), refused([]));
  assert.deepEqual(api.connectEdit(document, 'p1', { from: 'b', to: [0, 300], text: long }), refused([]));
  assert.deepEqual(api.insertShapeEdit(drawing, 'main', { ref: 'rect', at: [0, 600], text: long }), refused([]));
  assert.deepEqual(api.insertShapeEdit(drawing, 'main', { ref: 'rect', connectFrom: 'a', connector: { text: long } }), refused([]));
  assert.deepEqual(api.quickConnectEdit(drawing, 'main', 'a', 'south', { text: long }), refused([]));
  assert.deepEqual(api.quickConnectEdit(drawing, 'main', 'a', 'south', { connector: { text: long } }), refused([]));
  commit(api, drawing, api.quickConnectEdit(drawing, 'main', 'a', 'south', { text: full, connector: { text: full }, random: sequence() }));

  assert.deepEqual(api.setTitleEdit(document, long), refused([]));
  assert.equal(api.setTitleEdit(document, `  ${full}  `).operations[0].metadata.title, full);
  assert.deepEqual(api.renamePageEdit(document, 'p1', long), refused([]));
  assert.equal(api.renamePageEdit(document, 'p1', ` ${full} `).operations[0].metadata.name, full);
});

const sixLines = 'one\ntwo\nthree\nfour\nfive\nsix';
const tenWords = Array(10).fill('word').join(' ');
const perCharacter = width => text => text.length * width;

test('setLabelEdit with fit grows a version 2 shape about its middle until the wrapped label fits', async () => {
  const api = await load();
  const document = editable();
  const grown = api.setLabelEdit(document, 'main', 'a', sixLines, { fit: true });
  assert.deepEqual(objectsOf(grown).a.box, [0, -24.5, 140, 109], 'six lines of 16.8 units plus the 4-unit text box inset');
  assert.equal(grown.operations.length, 1, 'the label and the new height are one undo step');
  const after = commit(api, document, grown);
  const edge = api.connectorGeometry(after.pages.main, 'e1');
  assert.deepEqual([edge.start.x, edge.start.y], [140, 30], 'the east port keeps its place');

  const wrapped = api.setLabelEdit(document, 'main', 'a', tenWords, { fit: true, measure: perCharacter(10) });
  assert.deepEqual(objectsOf(wrapped).a.box, [0, -16, 140, 92], 'two words per 124-unit line make five lines');
  const decision = api.setLabelEdit(document, 'main', 'b', 'a\nb\nc', { fit: true, measure: perCharacter(5) });
  assert.deepEqual(objectsOf(decision).b, {
    ...document.pages.main.objects.b, text: 'a\nb\nc', box: [260, -23, 120, 105],
  }, 'the decision text box is half the height, at 14.5-unit type; rotation is kept');
  commit(api, document, decision);

  assert.deepEqual(objectsOf(api.setLabelEdit(document, 'main', 'a', 'Pay', { fit: true })).a.box, [0, 0, 140, 60],
    'fitting never shrinks');
  assert.deepEqual(objectsOf(api.setLabelEdit(document, 'main', 'a', sixLines)).a.box, [0, 0, 140, 60], 'fit is opt in');
  assert.deepEqual(objectsOf(api.setLabelEdit(document, 'main', 'e1', sixLines, { fit: true })).e1.text, sixLines);
  assert.deepEqual(objectsOf(api.setLabelEdit(document, 'main', 'note', sixLines, { fit: true })).note.box, [40, 120, 240, 36],
    'free text is left to size itself');
  assert.deepEqual(objectsOf(api.setLabelEdit(checkoutDiagram(), 'p1', 'a', sixLines, { fit: true })).a.box, [0, 0, 140, 60],
    'version 1 drawings keep their geometry');
  assert.deepEqual(api.setLabelEdit(drawingDiagram(), 'main', 'a', sixLines, { fit: true }),
    { operations: [], select: ['a'], reason: 'locked' });
  assert.deepEqual(api.setLabelEdit(hiddenNotes(), 'main', 'c', sixLines, { fit: true }),
    { operations: [], select: ['c'], reason: 'hidden' });
});

test('fitTextEdit sets labelled shapes to their smallest fitting height, never below the default', async () => {
  const api = await load();
  const document = editable();
  const page = document.pages.main;
  page.objects.a.box = [0, 0, 140, 300];
  page.objects.a.text = 'Pay';
  page.objects.c.text = sixLines;
  const fitted = api.fitTextEdit(document, 'main', ['a', 'c', 'e1', 'note', 'pen', 'r', 'missing']);
  assert.deepEqual(fitted.select, ['a', 'c', 'e1', 'note', 'pen', 'r', 'missing']);
  assert.deepEqual(objectsOf(fitted).a.box, [0, 120, 140, 60], 'shrinks to the rectangle default height');
  assert.deepEqual(Object.keys(objectsOf(fitted)), ['a', 'c'], 'connectors, free text, ink and unlabelled shapes stay');
  assert.ok(objectsOf(fitted).c.box[3] > 80);
  commit(api, document, fitted);

  page.objects.a.box = [0, 0, 140, 30];
  assert.deepEqual(api.fitTextEdit(document, 'main', ['a']).operations, [], 'a small shape that fits keeps its size');
  page.objects.a.text = sixLines;
  const group = api.fitTextEdit(document, 'main', ['inner'], { measure: perCharacter(5) });
  assert.deepEqual(Object.keys(objectsOf(group)), ['a', 'b'], 'a group fits each of its members');

  const unknown = editable();
  unknown.pages.main.objects.u = { kind: 'shape', shape: 'missing.thing', text: 'a\nb\nc\nd', box: [0, 0, 100, 40] };
  unknown.pages.main.order.push('u');
  assert.deepEqual(objectsOf(api.fitTextEdit(unknown, 'main', ['u'])).u.box, [0, -14, 100, 68], 'unknown shapes use the whole box');

  const legacy = checkoutDiagram();
  legacy.pages.p1.objects.a.text = 'a\nb\nc\nd';
  legacy.pages.p1.objects.b.text = 'x'.repeat(200);
  const unwrapped = api.fitTextEdit(legacy, 'p1', ['a', 'b']);
  assert.deepEqual(objectsOf(unwrapped), { a: { ...legacy.pages.p1.objects.a, box: [0, -8, 140, 76] } },
    'version 1 labels never wrap, so only line breaks add height');
  commit(api, legacy, unwrapped);

  assert.deepEqual(api.fitTextEdit(drawingDiagram(), 'main', ['inner']), { operations: [], select: ['inner'], reason: 'locked' });
  assert.deepEqual(api.fitTextEdit(hiddenNotes(), 'main', ['c']), { operations: [], select: ['c'], reason: 'hidden' });
  assert.throws(() => api.fitTextEdit(document, 'nowhere', ['a']), /Unknown page nowhere/);
});

test('fitting uses the current text measurer and stays inside the coordinate range', async t => {
  const api = await load();
  const document = editable();
  const page = document.pages.main;
  t.after(() => api.setTextMeasurer(null));
  api.setTextMeasurer(perCharacter(10));
  page.objects.a.text = tenWords;
  assert.deepEqual(objectsOf(api.fitTextEdit(document, 'main', ['a'])).a.box, [0, -16, 140, 92]);
  api.setTextMeasurer(null);

  page.objects.a.box = [0, 99920, 140, 60];
  page.objects.a.style = { fontSize: 15 };
  page.objects.a.text = 'a\nb\nc\nd\ne';
  assert.deepEqual(objectsOf(api.fitTextEdit(document, 'main', ['a'])).a.box, [0, 99901, 140, 98],
    'grows up to the largest height the range allows');
  page.objects.a.text = sixLines;
  assert.deepEqual(api.fitTextEdit(document, 'main', ['a']).operations, [], 'text that cannot fit leaves the shape');
  page.objects.a.box = [0, 99990, 140, 10];
  assert.deepEqual(api.setLabelEdit(document, 'main', 'a', 'a\nb', { fit: true }).operations[0].object.box, [0, 99990, 140, 10]);
});

test('moveEdit moves nodes, free ends, bends and ink, with bound ends following', async () => {
  const api = await load();
  const checkout = checkoutDiagram();
  const moved = api.moveEdit(checkout, 'p1', ['a'], 10.004, -5);
  assert.deepEqual(moved, {
    operations: [{ op: 'putObject', page: 'p1', id: 'a', object: { kind: 'rect', text: 'Checkout', box: [10, -5, 140, 60] } }],
    select: ['a'],
  });
  commit(api, checkout, moved);
  assert.deepEqual(objectsOf(api.moveEdit(checkout, 'p1', ['a'], [3, 4])).a.box, [3, 4, 140, 60]);
  assert.deepEqual(api.moveEdit(checkout, 'p1', ['e'], 5, 5), { operations: [], select: ['e'] }, 'a fully bound connector has nothing to move');
  assert.deepEqual(api.moveEdit(checkout, 'p1', ['a'], 0, 0), { operations: [], select: ['a'] });
  assert.deepEqual(api.moveEdit(checkout, 'p1', ['a'], 'x', undefined), { operations: [], select: ['a'] });
  const clamped = api.moveEdit(checkout, 'p1', ['b'], 1e9, -1e9);
  assert.deepEqual(objectsOf(clamped).b.box, [api.limits.coordinate - 140, -api.limits.coordinate, 140, 60]);
  commit(api, checkout, clamped);

  const document = editable();
  const { objects } = document.pages.main;
  const group = api.moveEdit(document, 'main', ['inner'], 10, 0);
  assert.deepEqual(Object.keys(objectsOf(group)), ['a', 'b']);
  commit(api, document, group);
  const carried = api.moveEdit(document, 'main', ['a', 'c'], 0, 10);
  assert.deepEqual(Object.keys(objectsOf(carried)), ['a', 'c', 'e2']);
  assert.deepEqual(objectsOf(carried).e2.bends, [[40, 160]], 'bends follow when both ends move');
  commit(api, document, carried);
  const free = objectsOf(api.moveEdit(document, 'main', ['e3', 'pen'], 1, 1));
  assert.deepEqual(free.e3, { ...objects.e3, to: [501.5, -39] });
  assert.deepEqual(free.pen.chunks, [[[1201, 3401], [1213, 3397], [1216.5, 3402.25]], [[-9, -9]]]);
  assert.deepEqual(api.moveEdit(drawingDiagram(), 'main', ['a'], 1, 1), { operations: [], select: ['a'], reason: 'locked' });
  assert.deepEqual(api.moveEdit(hiddenNotes(), 'main', ['c'], 1, 1), { operations: [], select: ['c'], reason: 'hidden' });
});

test('version 2 edits stage thousands of operations in one transaction', async () => {
  const api = await load();
  const document = largeDrawing(5000);
  const shapes = document.pages.p1.order.filter(id => id.startsWith('n'));
  const moved = api.moveEdit(document, 'p1', shapes, 10, 0);
  assert.equal(moved.operations.length, 5000);
  assert.ok(moved.operations.length > api.limits.operations, 'past the version 1 transaction cap');
  const after = commit(api, document, moved);
  assert.deepEqual(after.pages.p1.objects.n4999.box.slice(0, 2), [99 * 180 + 10, 49 * 120]);
  const removed = api.removeEdit(document, 'p1', shapes.slice(0, 1000));
  assert.equal(removed.operations.filter(operation => operation.op === 'removeObject').length, 2000,
    'the 1,000 shapes and the 1,000 connectors that touch them');
  commit(api, document, removed);
});

test('resizeEdit sets one box or maps a selection, keeping rotated shapes rigid', async () => {
  const api = await load();
  const checkout = checkoutDiagram();
  const single = api.resizeEdit(checkout, 'p1', 'a', [0, 0, 200, 100]);
  assert.deepEqual(objectsOf(single).a.box, [0, 0, 200, 100]);
  commit(api, checkout, single);
  assert.deepEqual(api.resizeEdit(checkout, 'p1', 'a', [0, 0, 140, 60]).operations, []);
  assert.throws(() => api.resizeEdit(checkout, 'p1', 'e', [0, 0, 1, 1]), /e cannot be resized/);

  const document = editable();
  const { objects } = document.pages.main;
  objects.a.rotation = 90;
  const stretched = objectsOf(api.resizeEdit(document, 'main', ['a', 'd'], [0, 0, 200, 100], { from: [0, 0, 100, 100] }));
  assert.deepEqual(stretched.a.box, [70, -30, 140, 120], 'a quarter-turned shape stretches along its own height');
  assert.equal(stretched.a.rotation, 90);
  assert.deepEqual(stretched.d.box, [400, 200, 120, 60]);

  const scaled = api.resizeEdit(document, 'main', ['a', 'pen'], [0, 0, 280, 120], { from: [0, 0, 140, 60] });
  assert.deepEqual(objectsOf(scaled).pen.chunks, [[[2400, 6800], [2424, 6792], [2431, 6802.5]], [[-20, -20]]]);
  commit(api, document, scaled);
  const group = api.resizeEdit(document, 'main', 'inner', [0, -40, 500, 200]);
  assert.deepEqual(Object.keys(objectsOf(group)), ['a', 'b']);
  assert.equal(objectsOf(group).b.rotation, objects.b.rotation);
  commit(api, document, group);
  const point = api.resizeEdit(document, 'main', ['e3'], [0, 0, 10, 10], { from: [500.5, -40, 0, 0] });
  assert.deepEqual(objectsOf(point).e3.to, [0, 0], 'a zero-size source translates without scaling');
  assert.deepEqual(api.resizeEdit(document, 'main', ['missing'], [0, 0, 10, 10]), { operations: [], select: ['missing'] });
  assert.deepEqual(api.resizeEdit(drawingDiagram(), 'main', 'inner', [0, 0, 10, 10]), { operations: [], select: ['inner'], reason: 'locked' });
  assert.deepEqual(api.resizeEdit(hiddenNotes(), 'main', 'c', [0, 0, 10, 10]), { operations: [], select: ['c'], reason: 'hidden' });
});

test('rotateEdit sets absolute angles or turns a selection about its centre', async () => {
  const api = await load();
  assert.throws(() => api.rotateEdit(checkoutDiagram(), 'p1', ['a'], 30), /Rotation needs a version 2 diagram/);
  const document = editable();
  const set = api.rotateEdit(document, 'main', ['a', 'note'], 30);
  assert.equal(objectsOf(set).a.rotation, 30);
  assert.equal(objectsOf(set).note.rotation, 30);
  commit(api, document, set);
  assert.equal(has(objectsOf(api.rotateEdit(document, 'main', ['note'], 0)).note, 'rotation'), false, 'zero drops the field');
  assert.equal(has(objectsOf(api.rotateEdit(document, 'main', ['b'], 360)).b, 'rotation'), false);
  assert.deepEqual(Object.keys(objectsOf(api.rotateEdit(document, 'main', ['inner'], 45))), ['a', 'b']);
  assert.deepEqual(api.rotateEdit(document, 'main', ['a'], 0).operations, []);
  assert.deepEqual(Object.keys(objectsOf(api.rotateEdit(document, 'main', ['a', 'pen'], 45))), ['a'],
    'an absolute angle leaves strokes, which have no rotation, where they are');

  const turned = api.rotateEdit(document, 'main', ['a', 'd'], 90, { relative: true });
  assert.deepEqual(objectsOf(turned), {
    a: { ...document.pages.main.objects.a, box: [160, 40, 140, 60], rotation: 90 },
    d: { ...document.pages.main.objects.d, box: [0, 200, 60, 60], rotation: 90 },
  });
  commit(api, document, turned);
  const ink = objectsOf(api.rotateEdit(document, 'main', ['pen'], 180, { relative: true }));
  assert.deepEqual(ink.pen.chunks[1], [[1215.5, 3401.25]], 'a half turn swaps the extreme points of the stroke');
  assert.deepEqual(ink.pen.chunks[0][2], [-10, -10]);
  assert.deepEqual(api.rotateEdit(document, 'main', ['a'], 360, { relative: true }), { operations: [], select: ['a'] });
  assert.deepEqual(api.rotateEdit(document, 'main', ['missing'], 90, { relative: true }), { operations: [], select: ['missing'] });
  assert.deepEqual(api.rotateEdit(drawingDiagram(), 'main', ['a'], 10), { operations: [], select: ['a'], reason: 'locked' });
});

test('alignEdit lines selection units up with the selection bounds', async () => {
  const api = await load();
  const document = editable();
  const box = (edit, id) => objectsOf(edit)[id]?.box;
  const left = api.alignEdit(document, 'main', ['a', 'd'], 'left');
  assert.deepEqual(left.operations.map(operation => operation.id), ['d'], 'bound connectors follow without operations');
  assert.deepEqual(box(left, 'd'), [0, 200, 60, 60]);
  commit(api, document, left);
  assert.deepEqual(box(api.alignEdit(document, 'main', ['a', 'd'], 'right'), 'a'), [120, 0, 140, 60]);
  const center = api.alignEdit(document, 'main', ['a', 'd'], 'center');
  assert.deepEqual([box(center, 'a'), box(center, 'd')], [[60, 0, 140, 60], [100, 200, 60, 60]]);
  assert.deepEqual(box(api.alignEdit(document, 'main', ['a', 'd'], 'bottom'), 'a'), [0, 200, 140, 60]);
  assert.deepEqual(box(api.alignEdit(document, 'main', ['a', 'd'], 'middle'), 'd'), [200, 100, 60, 60]);
  const grouped = api.alignEdit(document, 'main', ['inner', 'r'], 'top');
  assert.deepEqual(Object.keys(objectsOf(grouped)), ['r'], 'a group is one unit and here sets the top edge');
  commit(api, document, grouped);
  assert.deepEqual(api.alignEdit(document, 'main', ['a', 'd'], 'top').operations.length, 1);
  assert.deepEqual(api.alignEdit(document, 'main', ['a', 'e1', 'missing'], 'left'), { operations: [], select: ['a', 'e1', 'missing'] },
    'a connector with no free geometry cannot be aligned');
  assert.deepEqual(api.alignEdit(document, 'main', ['a', 'note'], 'left').operations.map(operation => operation.id), ['note']);
  assert.throws(() => api.alignEdit(document, 'main', ['a', 'd'], 'diagonal'), /Unknown alignment diagonal/);
  assert.deepEqual(api.alignEdit(drawingDiagram(), 'main', ['a', 'r'], 'left'), { operations: [], select: ['a', 'r'], reason: 'locked' });
});

test('distributeEdit evenly spaces three or more units between the outermost ones', async () => {
  const api = await load();
  const document = editable();
  const across = api.distributeEdit(document, 'main', ['r', 'd', 'a'], 'horizontal');
  assert.deepEqual(objectsOf(across), { d: { ...document.pages.main.objects.d, box: [240, 200, 60, 60] } });
  commit(api, document, across);
  assert.deepEqual(objectsOf(api.distributeEdit(document, 'main', ['a', 'c', 'd'], 'y')).d.box, [200, 100, 60, 60]);
  assert.deepEqual(api.distributeEdit(document, 'main', ['a', 'd'], 'x'), { operations: [], select: ['a', 'd'] });
  assert.deepEqual(objectsOf(api.distributeEdit(document, 'main', ['a', 'd', 'r'], 'vertical')), {
    r: { ...document.pages.main.objects.r, box: [400, 105, 100, 50] },
  }, 'only the middle unit by centre moves');
  assert.throws(() => api.distributeEdit(document, 'main', ['a', 'd', 'r'], 'z'), /Unknown distribution axis z/);
  assert.deepEqual(api.distributeEdit(hiddenNotes(), 'main', ['a', 'c', 'd'], 'x'), { operations: [], select: ['a', 'c', 'd'], reason: 'hidden' });
});

test('groupEdit groups top-level units or nests a group inside a shared parent', async () => {
  const api = await load();
  const document = editable();
  const top = api.groupEdit(document, 'main', ['d', 'c'], { random: sequence() });
  const [id] = top.select;
  assert.deepEqual(top.operations, [
    { op: 'putObject', page: 'main', id, object: { kind: 'group', members: ['c', 'd'] } },
    { op: 'setOrder', page: 'main', order: [...document.pages.main.order, id] },
  ]);
  commit(api, document, top);
  assert.deepEqual(objectsOf(api.groupEdit(document, 'main', ['c', 'a'], { random: sequence() }))[id].members, ['frame', 'c'],
    'grouped objects bring their outermost group');
  assert.deepEqual(api.groupEdit(document, 'main', ['b', 'note']), { operations: [], select: ['b', 'note'] }, 'both already share the frame');
  assert.deepEqual(api.groupEdit(document, 'main', ['c', 'missing']), { operations: [], select: ['c', 'missing'] });

  const nested = editable();
  nested.pages.main.objects.frame.members.push('d');
  const inside = api.groupEdit(nested, 'main', ['d', 'note'], { random: sequence() });
  const objects = objectsOf(inside);
  assert.deepEqual(objects.frame.members, ['inner', inside.select[0]]);
  assert.deepEqual(objects[inside.select[0]].members, ['d', 'note']);
  commit(api, nested, inside);
  assert.equal(api.groupEdit(checkoutDiagram(), 'p1', ['a', 'b']).select[0], 'g1', 'version 1 keeps readable IDs');
  assert.deepEqual(api.groupEdit(drawingDiagram(), 'main', ['frame', 'pen']), { operations: [], select: ['frame', 'pen'], reason: 'locked' });
});

test('ungroupEdit dissolves groups into their parents and selects the freed members', async () => {
  const api = await load();
  const document = editable();
  const inner = api.ungroupEdit(document, 'main', ['inner']);
  assert.deepEqual(inner, {
    operations: [
      { op: 'removeObject', page: 'main', id: 'inner' },
      { op: 'putObject', page: 'main', id: 'frame', object: { kind: 'group', members: ['a', 'b', 'note'], name: 'Frame' } },
      { op: 'setOrder', page: 'main', order: document.pages.main.order.filter(id => id !== 'inner') },
    ],
    select: ['a', 'b'],
  });
  commit(api, document, inner);
  const both = api.ungroupEdit(document, 'main', ['inner', 'frame']);
  assert.deepEqual(both.select, ['a', 'b', 'note']);
  assert.deepEqual(both.operations.map(operation => operation.op), ['removeObject', 'removeObject', 'setOrder']);
  commit(api, document, both);
  assert.deepEqual(api.ungroupEdit(document, 'main', ['frame', 'inner', 'frame']).select, ['note', 'a', 'b']);
  assert.deepEqual(api.ungroupEdit(document, 'main', ['a', 'missing']), { operations: [], select: ['a', 'missing'] });
  assert.deepEqual(api.ungroupEdit(drawingDiagram(), 'main', ['inner']), { operations: [], select: ['inner'], reason: 'locked' });
});

test('arrangeEdit changes paint order within a layer, moving groups as blocks', async () => {
  const api = await load();
  const checkout = checkoutDiagram();
  const order = edit => orderOf(edit);
  assert.deepEqual(order(api.arrangeEdit(checkout, 'p1', ['a'], 'front')), ['e', 'b', 'a']);
  assert.deepEqual(order(api.arrangeEdit(checkout, 'p1', ['b'], 'back')), ['b', 'e', 'a']);
  assert.deepEqual(order(api.arrangeEdit(checkout, 'p1', ['e'], 'forward')), ['a', 'e', 'b']);
  assert.deepEqual(order(api.arrangeEdit(checkout, 'p1', ['b'], 'backward')), ['e', 'b', 'a']);
  assert.deepEqual(api.arrangeEdit(checkout, 'p1', ['b'], 'front'), { operations: [], select: ['b'] });
  assert.deepEqual(api.arrangeEdit(checkout, 'p1', ['e'], 'backward').operations, []);
  commit(api, checkout, api.arrangeEdit(checkout, 'p1', ['a'], 'back'));

  const document = editable();
  const base = document.pages.main.order;
  assert.deepEqual(order(api.arrangeEdit(document, 'main', ['b'], 'forward')).slice(0, 7), ['frame', 'inner', 'a', 'c', 'd', 'b', 'r'],
    'a step skips objects on other layers');
  assert.deepEqual(order(api.arrangeEdit(document, 'main', ['a', 'b'], 'forward')).slice(0, 7), ['frame', 'inner', 'c', 'd', 'a', 'b', 'r'],
    'selected objects keep their relative order');
  const front = api.arrangeEdit(document, 'main', ['inner'], 'front');
  assert.deepEqual(order(front), [...base.filter(id => !['inner', 'a', 'b'].includes(id)), 'inner', 'a', 'b']);
  commit(api, document, front);
  assert.throws(() => api.arrangeEdit(document, 'main', ['a'], 'up'), /Unknown arrangement up/);
  assert.deepEqual(api.arrangeEdit(drawingDiagram(), 'main', ['a'], 'front'), { operations: [], select: ['a'], reason: 'locked' });
});

test('lockEdit locks objects and unlocks a selection together with its groups', async () => {
  const api = await load();
  assert.throws(() => api.lockEdit(checkoutDiagram(), 'p1', ['a']), /Locking objects needs a version 2 diagram/);
  const document = editable();
  const locked = api.lockEdit(document, 'main', ['d', 'a']);
  assert.deepEqual(Object.keys(objectsOf(locked)), ['a', 'd']);
  assert.equal(objectsOf(locked).a.locked, true);
  commit(api, document, locked);
  assert.deepEqual(api.lockEdit(drawingDiagram(), 'main', ['frame']).operations, []);

  const drawing = drawingDiagram();
  const unlocked = api.lockEdit(drawing, 'main', ['a', 'd'], false);
  assert.deepEqual(Object.keys(objectsOf(unlocked)), ['frame', 'd'], 'unlocking a member unlocks the group holding it');
  assert.equal(has(objectsOf(unlocked).frame, 'locked'), false);
  const after = commit(api, drawing, unlocked);
  assert.equal(api.moveEdit(after, 'main', ['a'], 1, 0).operations.length, 1);
  assert.equal(api.moveEdit(after, 'main', ['c'], 1, 0).reason, 'locked', 'layer locks are separate');
  assert.deepEqual(api.lockEdit(hiddenNotes(), 'main', ['c']), { operations: [], select: ['c'], reason: 'hidden' });
});

test('copyPayload captures a self-contained selection and pasteEdit restores it with fresh IDs', async () => {
  const api = await load();
  const checkout = checkoutDiagram();
  const both = JSON.parse(api.copyPayload(checkout, 'p1', ['b', 'a']));
  assert.deepEqual(both, { ledgerdraw: 'clip', v: 1, objects: checkout.pages.p1.objects, order: ['e', 'a', 'b'] });
  assert.deepEqual(JSON.parse(api.copyPayload(checkout, 'p1', ['e'])).objects, {
    e: { kind: 'arrow', from: [140, 30], to: [260, 30], text: 'send' },
  });
  assert.deepEqual(JSON.parse(api.copyPayload(checkout, 'p1', ['a'])).order, ['a']);
  assert.equal(api.copyPayload(checkout, 'p1', []), null);
  assert.equal(api.copyPayload(hiddenNotes(), 'main', ['c']), null);

  const pasted = api.pasteEdit(checkout, 'p1', JSON.stringify(both), { offset: [16, 16] });
  assert.deepEqual(pasted, {
    operations: [
      { op: 'putObject', page: 'p1', id: 'e1', object: { kind: 'arrow', from: ['n1', 'east'], to: ['n2', 'west'], text: 'send' } },
      { op: 'putObject', page: 'p1', id: 'n1', object: { kind: 'rect', text: 'Checkout', box: [16, 16, 140, 60] } },
      { op: 'putObject', page: 'p1', id: 'n2', object: { kind: 'rect', text: 'Mail', box: [276, 16, 140, 60] } },
      { op: 'setOrder', page: 'p1', order: ['e', 'a', 'b', 'e1', 'n1', 'n2'] },
    ],
    select: ['e1', 'n1', 'n2'],
  });
  commit(api, checkout, pasted);
  const centred = objectsOf(api.pasteEdit(checkout, 'p1', both, { at: [0, 0] }));
  assert.deepEqual([centred.n1.box, centred.n2.box], [[-200, -30, 140, 60], [60, -30, 140, 60]]);
  assert.deepEqual(objectsOf(api.pasteEdit(checkout, 'p1', both, { offset: [1e9, 0] })).n2.box[0], api.limits.coordinate - 140);
  assert.deepEqual(api.pasteEdit(checkout, 'p1', both).operations[1].object.box, [0, 0, 140, 60]);
});

test('pasteEdit keeps groups intact, drops locks and turns plain text into a text object', async () => {
  const api = await load();
  const drawing = drawingDiagram();
  const clip = api.copyPayload(drawing, 'main', ['frame']);
  assert.deepEqual(JSON.parse(clip).order, ['frame', 'inner', 'a', 'b', 'note', 'e1'], 'e3 has a free end, so it is not carried along');
  const pasted = api.pasteEdit(drawing, 'main', clip, { offset: [10, 10], random: sequence() });
  const objects = objectsOf(pasted);
  assert.equal(pasted.select.length, 2, 'the outer group and the connector between its members');
  const [group, connector] = pasted.select;
  assert.equal(objects[group].kind, 'group');
  assert.equal(has(objects[group], 'locked'), false);
  assert.deepEqual(objects[connector].from[0], objects[objects[group].members[0]].members[0]);
  commit(api, drawing, pasted);

  const checkout = checkoutDiagram();
  const text = api.pasteEdit(checkout, 'p1', 'Hello', { at: [100, 100] });
  assert.deepEqual(objectsOf(text), { t1: { kind: 'text', box: [30, 70, 140, 60], text: 'Hello' } });
  commit(api, checkout, text);
  assert.equal(objectsOf(api.pasteEdit(checkout, 'p1', '{"not":"a clip"}')).t1.kind, 'text');
  assert.deepEqual(api.pasteEdit(checkout, 'p1', ' \n'), { operations: [], select: [] });
  assert.deepEqual(api.pasteEdit(checkout, 'p1', {}), { operations: [], select: [] });
});

test('pasteEdit rejects clipboard selections that would not make a valid drawing', async () => {
  const api = await load();
  const checkout = checkoutDiagram();
  const clip = (objects, order = Object.keys(objects)) => JSON.stringify({ ledgerdraw: 'clip', v: 1, objects, order });
  const error = /^Error: The clipboard does not hold a diagram selection/;
  assert.throws(() => api.pasteEdit(checkout, 'p1', '{"ledgerdraw":"clip","v":2,"objects":{},"order":[]}'), error);
  assert.throws(() => api.pasteEdit(checkout, 'p1', clip({ x: { kind: 'rect', box: [0, 0, 1, 1] } }, ['x', 'x'])), error);
  assert.throws(() => api.pasteEdit(checkout, 'p1', clip({ x: { kind: 'rect', box: [0, 0, 1, 1] }, y: 1 }, ['x', 'z'])), error);
  assert.throws(() => api.pasteEdit(checkout, 'p1', clip({ y: 1 })), error);
  assert.throws(() => api.pasteEdit(checkout, 'p1', clip({ x: { kind: 'blob' } })),
    /The clipboard does not hold a diagram selection: objects\.n1: unsupported object kind/);
  const shape = clip({ x: { kind: 'shape', shape: 'flowchart.decision', box: [0, 0, 10, 10] } });
  assert.throws(() => api.pasteEdit(checkout, 'p1', shape), error, 'version 2 content does not paste into version 1');
  assert.equal(api.pasteEdit(editable(), 'main', shape, { random: sequence() }).operations.length, 2);
});

test('duplicateEdit copies visible objects, locked ones included, beside the originals', async () => {
  const api = await load();
  const checkout = checkoutDiagram();
  const copy = api.duplicateEdit(checkout, 'p1', ['a']);
  assert.deepEqual(objectsOf(copy), { n1: { kind: 'rect', text: 'Checkout', box: [16, 16, 140, 60] } });
  assert.deepEqual(copy.select, ['n1']);
  commit(api, checkout, copy);
  assert.deepEqual(objectsOf(api.duplicateEdit(checkout, 'p1', ['a'], [0, 100])).n1.box, [0, 100, 140, 60]);
  const drawing = drawingDiagram();
  const locked = api.duplicateEdit(drawing, 'main', ['d'], undefined, { random: sequence() });
  assert.deepEqual(Object.values(objectsOf(locked)), [{ kind: 'diamond', box: [216, 216, 60, 60], extensions: { 'com.example.tool': { weight: 2 } } }]);
  commit(api, drawing, locked);
  assert.deepEqual(api.duplicateEdit(hiddenNotes(), 'main', ['c']), { operations: [], select: ['c'], reason: 'hidden' });
  assert.deepEqual(api.duplicateEdit(checkout, 'p1', ['missing']), { operations: [], select: ['missing'] });
});

test('addNodeEdit adds classic kinds and version 2 pack shapes with validated fields', async () => {
  const api = await load();
  const routing = await import('../../src/webview/diagram-routing.mjs');
  const checkout = checkoutDiagram();
  const added = api.addNodeEdit(checkout, 'p1', { kind: 'ellipse', text: 'Hi' });
  assert.deepEqual(added, {
    operations: [
      { op: 'putObject', page: 'p1', id: 'n1', object: { kind: 'ellipse', box: routing.placeNode(checkout.pages.p1, {}), text: 'Hi' } },
      { op: 'setOrder', page: 'p1', order: ['e', 'a', 'b', 'n1'] },
    ],
    select: ['n1'],
  });
  commit(api, checkout, added);
  assert.deepEqual(objectsOf(api.addNodeEdit(checkout, 'p1', { box: [10, 10, -40, 20], nearId: 'a' })).n1, { kind: 'rect', box: [-30, 10, 40, 20] });
  assert.equal(api.addNodeEdit(checkout, 'p1', { kind: 'text' }).select[0], 't1');
  assert.throws(() => api.addNodeEdit(checkout, 'p1', { kind: 'shape', shape: 'flowchart.decision' }), /Unsupported node shape/);
  assert.throws(() => api.addNodeEdit(checkout, 'p1', { rotation: 10 }), /Rotation needs a version 2 diagram/);
  assert.throws(() => api.addNodeEdit(checkout, 'p1', { style: { fill: 'blue' } }), /^Error: style\.fill/);

  const document = editable();
  assert.throws(() => api.addNodeEdit(document, 'main', { kind: 'shape' }), /A pack shape needs a shape reference/);
  const shape = api.addNodeEdit(document, 'main', {
    kind: 'shape', shape: 'flowchart.decision', rotation: 370, style: { fill: '#ffffff', shadow: null },
    extensions: { 'com.example.tool': { added: true } }, random: sequence(),
  });
  const [id] = shape.select;
  assert.match(id, /^[a-z][a-z0-9]{7}$/);
  assert.deepEqual(objectsOf(shape)[id], {
    kind: 'shape', shape: 'flowchart.decision', box: routing.placeNode(document.pages.main, { width: 140, height: 90 }),
    rotation: 10, style: { fill: '#ffffff' }, extensions: { 'com.example.tool': { added: true } },
  });
  commit(api, document, shape);
  assert.equal(has(objectsOf(api.addNodeEdit(document, 'main', { rotation: 360, style: {}, random: sequence() }))[id], 'rotation'), false);
});

test('connectEdit joins shapes, ports, anchors and points without closing an arrow cycle', async () => {
  const api = await load();
  const checkout = checkoutDiagram();
  const joined = api.connectEdit(checkout, 'p1', { from: 'a', to: 'b', text: 'retry' });
  assert.deepEqual(joined, {
    operations: [
      { op: 'putObject', page: 'p1', id: 'e1', object: { kind: 'arrow', from: ['a', 'east'], to: ['b', 'west'], text: 'retry' } },
      { op: 'setOrder', page: 'p1', order: ['e', 'e1', 'a', 'b'] },
    ],
    select: ['e1'],
  });
  commit(api, checkout, joined);
  assert.throws(() => api.connectEdit(checkout, 'p1', { from: 'b', to: 'a' }), /Arrows cannot form a cycle; connect with a line instead/);
  assert.equal(objectsOf(api.connectEdit(checkout, 'p1', { kind: 'line', from: 'b', to: 'a' })).e1.from[1], 'west');
  const free = api.connectEdit(checkout, 'p1', { from: [10.004, 20], to: ['b', 'north'] });
  assert.deepEqual(objectsOf(free).e1, { kind: 'arrow', from: [10, 20], to: ['b', 'north'] });
  assert.deepEqual(orderOf(free), ['e', 'a', 'e1', 'b']);
  assert.deepEqual(orderOf(api.connectEdit(checkout, 'p1', { from: [0, 0], to: [10, 10] })), ['e', 'a', 'b', 'e1']);

  const document = editable();
  const anchored = api.connectEdit(document, 'main', {
    kind: 'line', from: 'c', to: ['r', [1.2345, -0.5]], style: { arrowEnd: 'triangle' }, random: sequence(),
  });
  const [id] = anchored.select;
  assert.deepEqual(objectsOf(anchored)[id], { kind: 'line', from: ['c', 'auto'], to: ['r', [1, 0]], style: { arrowEnd: 'triangle' } });
  assert.deepEqual(orderOf(anchored).slice(3, 6), ['b', id, 'c'], 'painted just below the lowest shape it joins');
  commit(api, document, anchored);
  assert.deepEqual(objectsOf(api.connectEdit(document, 'main', { from: ['a', [0.12345, 0.5]], to: ['b', 'yes'], random: sequence() }))[id].from,
    ['a', [0.123, 0.5]]);
  assert.equal(api.connectEdit(drawingDiagram(), 'main', { from: 'a', to: 'd', random: sequence() }).operations.length, 2,
    'locked shapes can still be connected');
  assert.deepEqual(api.connectEdit(hiddenNotes(), 'main', { from: 'a', to: 'r' }), { operations: [], select: [], reason: 'hidden' });
  assert.throws(() => api.connectEdit(checkout, 'p1', { from: 'a', to: 'a' }), /A connector needs two different shapes/);
  assert.throws(() => api.connectEdit(checkout, 'p1', { from: 'a', to: 'e' }), /e is not a shape/);
  assert.throws(() => api.connectEdit(checkout, 'p1', { from: 'a', to: 'missing' }), /missing is not a shape/);
  assert.throws(() => api.connectEdit(checkout, 'p1', { kind: 'ink', from: 'a', to: 'b' }), /Unsupported connector/);
  assert.throws(() => api.connectEdit(checkout, 'p1', { from: 5, to: 'b' }), /A connector end is a shape ID, \[shape, port\] or \[x, y\]/);
  assert.throws(() => api.connectEdit(checkout, 'p1', { from: ['a', 'auto'], to: 'b' }), /^Error: from: unknown port/, 'auto ports need version 2');
  assert.deepEqual(objectsOf(api.connectEdit(checkout, 'p1', { from: [1e9, 0], to: 'b' })).e1.from, [api.limits.coordinate, 0]);
});

test('new elbow connectors get a default radius while explicit square and existing connectors stay square', async () => {
  const api = await load();
  const document = editable();
  const edge = (style) => {
    const edit = api.connectEdit(document, 'main', { from: 'a', to: 'b', style, random: sequence() });
    return objectsOf(edit)[edit.select[0]].style;
  };
  assert.deepEqual(edge({ routing: 'elbow' }), { routing: 'elbow', cornerRadius: 8 });
  assert.deepEqual(edge({ routing: 'elbow', cornerRadius: 0 }), { routing: 'elbow', cornerRadius: 0 });
  assert.deepEqual(edge({ routing: 'elbow', cornerRadius: 12 }), { routing: 'elbow', cornerRadius: 12 });
  assert.deepEqual(edge({ routing: 'straight' }), { routing: 'straight' });
  assert.equal(objectsOf(api.connectorRouteEdit(document, 'main', 'e2', 'elbow')).e2.style.cornerRadius, undefined);
});

test('version 2 connectEdit and reconnectEdit allow arrow cycles and self-loops', async () => {
  const api = await load();
  const document = editable();
  const loop = api.connectEdit(document, 'main', { from: 'a', to: 'a', text: 'retry', random: sequence() });
  const [id] = loop.select;
  assert.deepEqual(objectsOf(loop)[id], { kind: 'arrow', from: ['a', 'auto'], to: ['a', 'auto'], text: 'retry' });
  assert.equal(orderOf(loop).indexOf(id) + 1, orderOf(loop).indexOf('a'), 'painted just below its shape');
  commit(api, document, loop);
  const back = api.connectEdit(document, 'main', { from: 'b', to: 'a', random: sequence() });
  assert.deepEqual(objectsOf(back)[back.select[0]], { kind: 'arrow', from: ['b', 'auto'], to: ['a', 'auto'] });
  commit(api, document, back);
  const onto = api.reconnectEdit(document, 'main', 'e1', 'to', document.pages.main.objects.e1.from[0]);
  assert.equal(objectsOf(onto).e1.to[0], objectsOf(onto).e1.from[0]);
  commit(api, document, onto);
});

test('reconnectEdit moves one end, re-facing the other on version 1', async () => {
  const api = await load();
  const checkout = checkoutDiagram();
  checkout.pages.p1.objects.c = { kind: 'rect', box: [0, 200, 140, 60] };
  checkout.pages.p1.order.push('c');
  const moved = api.reconnectEdit(checkout, 'p1', 'e', 'to', 'c');
  assert.deepEqual(moved, {
    operations: [{ op: 'putObject', page: 'p1', id: 'e', object: { kind: 'arrow', from: ['a', 'south'], to: ['c', 'north'], text: 'send' } }],
    select: ['e'],
  });
  commit(api, checkout, moved);
  assert.deepEqual(objectsOf(api.reconnectEdit(checkout, 'p1', 'e', 'from', [100, 100.006])).e.from, [100, 100.01]);
  assert.deepEqual(api.reconnectEdit(checkout, 'p1', 'e', 'to', ['b', 'west']).operations, []);
  assert.throws(() => api.reconnectEdit(checkout, 'p1', 'e', 'to', 'a'), /A connector needs two different shapes/);
  assert.throws(() => api.reconnectEdit(checkout, 'p1', 'e', 'middle', 'c'), /Unknown connector end/);
  assert.throws(() => api.reconnectEdit(checkout, 'p1', 'a', 'to', 'c'), /a is not a connector/);
  checkout.pages.p1.objects.f = { kind: 'arrow', from: ['b', 'south'], to: [0, 400] };
  checkout.pages.p1.order.push('f');
  assert.throws(() => api.reconnectEdit(checkout, 'p1', 'f', 'to', 'a'), /Arrows cannot form a cycle/);
  assert.deepEqual(objectsOf(api.reconnectEdit(checkout, 'p1', 'f', 'to', 'c')).f, { kind: 'arrow', from: ['b', 'west'], to: ['c', 'east'] },
    'the bound end turns to face the new target');
  assert.throws(() => api.reconnectEdit(checkout, 'p1', 'f', 'to', ['c', [0.5, 0.5]]), /^Error: to: unknown port/);

  const document = editable();
  const anchored = api.reconnectEdit(document, 'main', 'e2', 'to', ['r', [0.5, 0.5]]);
  assert.deepEqual(objectsOf(anchored).e2, { ...document.pages.main.objects.e2, to: ['r', [0.5, 0.5]] }, 'version 2 leaves the other end alone');
  commit(api, document, anchored);
  assert.deepEqual(objectsOf(api.reconnectEdit(document, 'main', 'e3', 'to', 'r')).e3.to, ['r', 'auto']);
  assert.deepEqual(api.reconnectEdit(hiddenNotes(), 'main', 'e1', 'to', 'r'), { operations: [], select: ['e1'], reason: 'hidden' });
  document.pages.main.objects.e1.locked = true;
  assert.deepEqual(api.reconnectEdit(document, 'main', 'e1', 'to', 'r'), { operations: [], select: ['e1'], reason: 'locked' });
});

test('connectorRouteEdit switches routing and keeps the legacy obstacle flag working', async () => {
  const api = await load();
  const checkout = checkoutDiagram();
  const routed = api.connectorRouteEdit(checkout, 'p1', 'e', true);
  assert.deepEqual(objectsOf(routed).e.extensions, { [routingKey]: true });
  const after = commit(api, checkout, routed);
  assert.deepEqual(api.connectorRouteEdit(after, 'p1', 'e', 'elbow').operations, []);
  assert.equal(has(objectsOf(api.connectorRouteEdit(after, 'p1', 'e', 'straight')).e, 'extensions'), false);
  assert.deepEqual(objectsOf(api.connectorRouteEdit(checkout, 'p1', 'e', 'straight', [[200, 100]])).e.bends, [[200, 100]]);
  assert.deepEqual(objectsOf(api.connectorRouteEdit(checkout, 'p1', 'e', 'elbow')).e, objectsOf(routed).e);
  assert.throws(() => api.connectorRouteEdit(checkout, 'p1', 'e', 'curve'), /Curved connectors need a version 2 diagram/);
  assert.throws(() => api.connectorRouteEdit(checkout, 'p1', 'e', 'zigzag'), /Unknown connector routing zigzag/);
  assert.throws(() => api.connectorRouteEdit(checkout, 'p1', 'a', true), /a is not a connector/);
  assert.throws(() => api.connectorRouteEdit(checkout, 'p1', 'e', true, [[0.001, 0]]), /Waypoints must be/);

  const document = editable();
  const { objects } = document.pages.main;
  const flagged = objectsOf(api.connectorRouteEdit(document, 'main', 'e1', true)).e1;
  assert.deepEqual([flagged.style, flagged.extensions], [{ arrowStart: 'circleOpen', arrowEnd: 'crowFoot', labelPosition: 0.25 }, { [routingKey]: true }],
    'the boolean form clears a style routing that would override it');
  assert.deepEqual(objectsOf(api.connectorRouteEdit(document, 'main', 'e1', false)).e1.style.routing, undefined);
  const curved = api.connectorRouteEdit(document, 'main', 'e4', 'curve');
  assert.deepEqual(objectsOf(curved).e4, { ...objects.e4, style: { routing: 'curve' } });
  commit(api, document, curved);
  assert.equal(has(objectsOf(api.connectorRouteEdit(document, 'main', 'e1', 'straight')).e1.style, 'routing'), false);
  assert.deepEqual(api.connectorRouteEdit(document, 'main', 'e1', 'elbow').operations, []);
  assert.deepEqual(api.connectorRouteEdit(hiddenNotes(), 'main', 'e4', 'elbow'), { operations: [], select: ['e4'], reason: 'hidden' });
});

test('insertShapeEdit inserts catalogue shapes at their default size, optionally connected', async () => {
  const api = await load();
  const document = editable();
  const decision = api.insertShapeEdit(document, 'main', { ref: 'flowchart.decision', at: [500, 500], text: 'Ok?', random: sequence() });
  assert.deepEqual(objectsOf(decision)[decision.select[0]], { kind: 'shape', shape: 'flowchart.decision', box: [430, 455, 140, 90], text: 'Ok?' });
  commit(api, document, decision);
  assert.equal(Object.values(objectsOf(api.insertShapeEdit(document, 'main', { ref: 'basic.ellipse', at: [0, 0], random: sequence() })))[0].kind, 'ellipse');
  assert.deepEqual(Object.values(objectsOf(api.insertShapeEdit(document, 'main', { ref: 'text', box: [0, 0, 50, 20], random: sequence() })))[0],
    { kind: 'text', box: [0, 0, 50, 20] });

  const checkout = checkoutDiagram();
  const symbol = api.insertShapeEdit(checkout, 'p1', { ref: 'symbols.service', at: [0, 300] });
  assert.deepEqual(objectsOf(symbol), {
    n1: { kind: 'roundedRect', box: [-70, 270, 140, 60], extensions: { 'app.ledgerboard.symbol': 'service' } },
  }, 'version 1 keeps the legacy symbol spelling');
  commit(api, checkout, symbol);
  assert.throws(() => api.insertShapeEdit(checkout, 'p1', { ref: 'flowchart.decision' }), /Decision needs a version 2 diagram/);
  assert.throws(() => api.insertShapeEdit(checkout, 'p1', { ref: 'nope.shape' }), /Unknown shape nope\.shape/);

  const linked = api.insertShapeEdit(checkout, 'p1', { ref: 'ellipse', connectFrom: 'a', connector: { kind: 'line', text: 'next' } });
  assert.deepEqual(linked, {
    operations: [
      { op: 'putObject', page: 'p1', id: 'n1', object: { kind: 'ellipse', box: [0, 120, 140, 72] } },
      { op: 'putObject', page: 'p1', id: 'e1', object: { kind: 'line', from: ['a', 'south'], to: ['n1', 'north'], text: 'next' } },
      { op: 'setOrder', page: 'p1', order: ['e', 'e1', 'a', 'b', 'n1'] },
    ],
    select: ['n1'],
  });
  commit(api, checkout, linked);
  const placed = api.insertShapeEdit(checkout, 'p1', { ref: 'rect', near: [70, 30], text: 'Here' });
  assert.deepEqual(objectsOf(placed).n1.box, [0, 80, 140, 60], 'near takes the closest spot clear of a, b and the arrow');
  assert.deepEqual(objectsOf(api.insertShapeEdit(checkout, 'p1', { ref: 'rect', near: [70, 30], at: [0, 0] })).n1.box, [-70, -30, 140, 60]);
  assert.throws(() => api.insertShapeEdit(checkout, 'p1', { ref: 'rect', connectFrom: 'e' }), /e is not a shape/);
  assert.deepEqual(api.insertShapeEdit(hiddenNotes(), 'main', { ref: 'rect', connectFrom: 'c' }), { operations: [], select: [], reason: 'hidden' });
});

test('quickConnectEdit adds a matching shape beside its source and slides past occupied space', async () => {
  const api = await load();
  const checkout = checkoutDiagram();
  const box = (document, id, direction, options) => {
    const edit = api.quickConnectEdit(document, 'p1', id, direction, options);
    return objectsOf(edit)[edit.select[0]].box;
  };
  assert.deepEqual(box(checkout, 'a', 'east'), [220, 80, 140, 60], 'slides off the occupied spot');
  assert.deepEqual(box(checkout, 'a', 'south'), [0, 120, 140, 60]);
  assert.deepEqual(box(checkout, 'a', 'west'), [-220, 0, 140, 60]);
  assert.deepEqual(box(checkout, 'b', 'north'), [260, -120, 140, 60]);
  const east = api.quickConnectEdit(checkout, 'p1', 'a', 'east', { ref: 'ellipse', text: 'Next', connector: { kind: 'line' } });
  assert.deepEqual(objectsOf(east), {
    n1: { kind: 'ellipse', box: [220, 86, 140, 72], text: 'Next' },
    e1: { kind: 'line', from: ['a', 'east'], to: ['n1', 'west'] },
  });
  commit(api, checkout, east);
  const text = api.quickConnectEdit(checkout, 'p1', 'a', 'south', { ref: 'text', text: 'Next' });
  assert.deepEqual(objectsOf(text)[text.select[0]], { kind: 'text', box: [0, 120, 140, 60], text: 'Next' });

  const crowded = checkoutDiagram();
  crowded.pages.p1.objects.bg = { kind: 'rect', box: [-1000, -1000, 3000, 3000] };
  crowded.pages.p1.order.unshift('bg');
  assert.deepEqual(box(crowded, 'a', 'east'), [220, 0, 140, 60], 'with no free spot it keeps the first one');
  crowded.pages.p1.objects.s = { kind: 'roundedRect', box: [0, 400, 100, 50], extensions: { 'app.ledgerboard.symbol': 'service' } };
  crowded.pages.p1.order.push('s');
  const symbol = api.quickConnectEdit(crowded, 'p1', 's', 'west');
  assert.deepEqual(objectsOf(symbol).n1, { kind: 'roundedRect', box: [-180, 400, 100, 50], extensions: { 'app.ledgerboard.symbol': 'service' } });

  const document = editable();
  const copied = api.quickConnectEdit(document, 'main', 'a', 'east', { random: sequence() });
  const [id] = copied.select;
  const objects = objectsOf(copied);
  assert.deepEqual(objects[id], { kind: 'rect', box: [220, -160, 140, 60], style: document.pages.main.objects.a.style });
  assert.deepEqual(Object.values(objects).find(object => object.kind === 'arrow'), { kind: 'arrow', from: ['a', 'auto'], to: [id, 'auto'] });
  commit(api, document, copied);
  const explicit = api.quickConnectEdit(document, 'main', 'a', 'east', { style: { fill: '#123456' }, random: sequence() });
  assert.deepEqual(objectsOf(explicit)[id].style, { fill: '#123456' });
  assert.equal(objectsOf(api.quickConnectEdit(document, 'main', 'b', 'south', { random: sequence() }))[id].shape, 'flowchart.decision');
  assert.throws(() => api.quickConnectEdit(checkout, 'p1', 'a', 'up'), /Unknown direction up/);
  assert.throws(() => api.quickConnectEdit(checkout, 'p1', 'e', 'east'), /e is not a shape/);
  assert.deepEqual(api.quickConnectEdit(hiddenNotes(), 'main', 'c', 'east'), { operations: [], select: [], reason: 'hidden' });
});

test('removeEdit cascades to bound connectors and emptied groups but never past a lock', async () => {
  const api = await load();
  const checkout = checkoutDiagram();
  const removed = api.removeEdit(checkout, 'p1', ['a']);
  assert.deepEqual(removed, {
    operations: [
      { op: 'removeObject', page: 'p1', id: 'a' },
      { op: 'removeObject', page: 'p1', id: 'e' },
      { op: 'setOrder', page: 'p1', order: ['b'] },
    ],
    select: [],
  });
  commit(api, checkout, removed);
  assert.deepEqual(api.removeEdit(checkout, 'p1', ['missing']), { operations: [], select: [] });

  const document = editable();
  const pair = api.removeEdit(document, 'main', ['a', 'b']);
  assert.deepEqual(pair.operations.filter(operation => operation.op === 'removeObject').map(operation => operation.id),
    ['a', 'b', 'inner', 'e1', 'e2', 'e3']);
  assert.deepEqual(objectsOf(pair), { frame: { kind: 'group', members: ['note'], name: 'Frame' } });
  commit(api, document, pair);
  const all = api.removeEdit(document, 'main', ['inner', 'note']);
  assert.ok(all.operations.some(operation => operation.op === 'removeObject' && operation.id === 'frame'), 'an emptied group goes too');
  commit(api, document, all);
  document.pages.main.objects.e4.locked = true;
  assert.deepEqual(api.removeEdit(document, 'main', ['c']), { operations: [], select: ['c'], reason: 'locked' },
    'a locked connector keeps its shape from being removed');
  assert.deepEqual(api.removeEdit(drawingDiagram(), 'main', ['a']), { operations: [], select: ['a'], reason: 'locked' });
  const guarded = editable();
  guarded.pages.main.objects.b.locked = true;
  assert.deepEqual(api.removeEdit(guarded, 'main', ['note']), { operations: [], select: ['note'], reason: 'locked' },
    'a group holding locked content cannot lose members');
  assert.deepEqual(api.removeEdit(hiddenNotes(), 'main', ['c']), { operations: [], select: ['c'], reason: 'hidden' });
});

test('inkEdit records a stroke in chunks without repeated points', async () => {
  const api = await load();
  const checkout = checkoutDiagram();
  const stroke = api.inkEdit(checkout, 'p1', [[0, 0], [0, 0], [1.004, 2], [1, 2]]);
  assert.deepEqual(stroke, {
    operations: [
      { op: 'putObject', page: 'p1', id: 'k1', object: { kind: 'ink', chunks: [[[0, 0], [1, 2]]] } },
      { op: 'setOrder', page: 'p1', order: ['e', 'a', 'b', 'k1'] },
    ],
    select: ['k1'],
  });
  commit(api, checkout, stroke);
  const long = api.inkEdit(checkout, 'p1', Array.from({ length: 300 }, (_, index) => [index, 0]), { style: { stroke: '#000000' } });
  assert.deepEqual(objectsOf(long).k1.chunks.map(chunk => chunk.length), [api.limits.chunk, 300 - api.limits.chunk]);
  assert.deepEqual(objectsOf(long).k1.style, { stroke: '#000000' });
  commit(api, checkout, long);
  assert.deepEqual(api.inkEdit(checkout, 'p1', []), { operations: [], select: [] });
  assert.match(api.inkEdit(editable(), 'main', [[0, 0]], { random: sequence() }).select[0], /^[a-z][a-z0-9]{7}$/);
});

test('setTitleEdit and the page edits keep document metadata and page order consistent', async () => {
  const api = await load();
  const checkout = checkoutDiagram();
  const titled = api.setTitleEdit(checkout, '  Payments  ');
  assert.deepEqual(titled, { operations: [{ op: 'setMetadata', metadata: { tickets: ['AO-002'], title: 'Payments' } }], select: [] });
  commit(api, checkout, titled);
  assert.deepEqual(api.setTitleEdit(checkout, 'Checkout').operations, []);
  assert.equal(api.setTitleEdit(checkout, ' ').operations[0].metadata.title, 'Untitled diagram');
  const drawing = drawingDiagram();
  assert.deepEqual(api.setTitleEdit(drawing, 'New').operations[0].metadata,
    { tickets: drawing.tickets, description: drawing.description, extensions: drawing.extensions, title: 'New' });

  const added = api.addPageEdit(checkout);
  assert.deepEqual(added, {
    operations: [{ op: 'putPage', id: 'p2', page: { name: 'Page 2', objects: {}, order: [] } }, { op: 'setPageOrder', order: ['p1', 'p2'] }],
    pageId: 'p2', select: [],
  });
  commit(api, checkout, added);
  const template = api.addPageEdit({ ...checkout, version: 2 }, 'launch-flow');
  assert.equal(template.operations[0].page.name, 'Flowchart');
  commit(api, { ...checkout, version: 2 }, template);
  const full = checkoutDiagram();
  for (let index = 2; index <= api.limits.pages; index++) {
    full.pages[`p${index}`] = { name: `Page ${index}`, objects: {}, order: [] };
    full.pageOrder.push(`p${index}`);
  }
  assert.throws(() => api.addPageEdit(full), new RegExp(`at most ${api.limits.pages} pages`));
  assert.equal(api.addPageEdit({ ...full, version: 2 }).pageId, `p${api.limits.pages + 1}`, 'version 2 allows more pages');
  let drawing32 = drawingDiagram();
  while (drawing32.pageOrder.length < api.limitsV2.pages) drawing32 = commit(api, drawing32, api.addPageEdit(drawing32));
  assert.throws(() => api.addPageEdit(drawing32), new RegExp(`at most ${api.limitsV2.pages} pages`));

  const document = editable();
  const renamed = api.renamePageEdit(document, 'main', '  Overview ');
  assert.deepEqual(renamed.operations[0].metadata.name, 'Overview');
  assert.equal(renamed.operations[0].metadata.description, 'First page');
  commit(api, document, renamed);
  assert.deepEqual(api.renamePageEdit(document, 'main', 'Main').operations, []);
  assert.throws(() => api.renamePageEdit(document, 'main', ' '), /Enter a page name/);
  const reordered = api.reorderPageEdit(document, 'second', -1);
  assert.deepEqual(reordered.operations, [{ op: 'setPageOrder', order: ['second', 'main'] }]);
  commit(api, document, reordered);
  assert.deepEqual(api.reorderPageEdit(document, 'main', -1).operations, []);
  const dropped = api.removePageEdit(document, 'main');
  assert.equal(dropped.pageId, 'second');
  commit(api, document, dropped);
  assert.equal(api.removePageEdit(document, 'second').pageId, 'main');
  assert.throws(() => api.removePageEdit(checkout, 'p1'), /Keep at least one page/);
  assert.throws(() => api.removePageEdit(checkout, 'p9'), /Unknown page p9/);
});

test('history undoes and redoes committed edits and forgets the oldest beyond its limit', async () => {
  const api = await load();
  const history = api.createHistory();
  const original = checkoutDiagram();
  let document = api.commitEdit(history, original, api.moveEdit(original, 'p1', ['a'], 10, 0).operations);
  document = api.commitEdit(history, document, api.setLabelEdit(document, 'p1', 'b', 'Email').operations);
  assert.equal(document.pages.p1.objects.b.text, 'Email');
  document = api.undoEdit(history, document);
  assert.equal(document.pages.p1.objects.b.text, 'Mail');
  document = api.undoEdit(history, document);
  assert.equal(api.writeDiagram(document), api.writeDiagram(original));
  assert.equal(api.undoEdit(history, document), null);
  document = api.redoEdit(history, document);
  assert.deepEqual(document.pages.p1.objects.a.box, [10, 0, 140, 60]);
  document = api.commitEdit(history, document, api.setTitleEdit(document, 'New').operations);
  assert.equal(api.redoEdit(history, document), null, 'a new edit clears the redo stack');

  for (let index = 0; index <= api.historyLimit; index++) {
    document = api.commitEdit(history, document, api.moveEdit(document, 'p1', ['b'], 1, 0).operations);
  }
  assert.equal(history.undo.length, api.historyLimit);
});
