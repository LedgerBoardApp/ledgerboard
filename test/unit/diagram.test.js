const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { createHash } = require('node:crypto');
const test = require('node:test');
const { checkoutDiagram, queueOperations, chainDiagram, drawingDiagram, largeDrawing } = require('../fixtures/diagram-fixtures.js');
const { REPOSITORY_ROOT } = require('../helpers/repository.js');
const { join } = require('node:path');

// The first entry merges the document model and the codec, which owns readDiagram and writeDiagram.
const modules = Promise.all([
  import('../../src/webview/diagram-document.mjs'),
  import('../../src/webview/diagram-codec.mjs'),
  import('../../src/webview/diagram-transaction.mjs'),
  import('../../src/webview/diagram-diff.mjs'),
  import('../../src/webview/diagram-proposal.mjs'),
]).then(([document, codec, ...rest]) => [{ ...document, ...codec }, ...rest]);

test('canonical scene is independent of property order and a move changes only one record line', async () => {
  const [{ readDiagram, writeDiagram }] = await modules;
  const input = checkoutDiagram();
  const bytes = writeDiagram(input);
  assert.equal(bytes, readFileSync(join(REPOSITORY_ROOT, 'docs', 'diagrams', 'checkout.ledger.json'), 'utf8'));
  const shuffled = Object.fromEntries(Object.entries(input).reverse());
  shuffled.pages.p1.objects = Object.fromEntries(Object.entries(input.pages.p1.objects).reverse());
  assert.equal(writeDiagram(shuffled), bytes);
  const parsed = readDiagram(JSON.stringify(input));
  assert.deepEqual(parsed, { kind: 'editable', document: input });
  parsed.document.pages.p1.objects.a.box[0] = 0.25;
  const changed = writeDiagram(parsed.document).split('\n');
  assert.deepEqual(changed.filter((line, i) => line !== bytes.split('\n')[i]),
    ['        "a": {"box":[0.25,0,140,60],"kind":"rect","text":"Checkout"},']);
});

test('round trip preserves authored geometry, grouped objects, literal labels and opaque extensions', async () => {
  const [{ readDiagram, writeDiagram }] = await modules;
  const input = checkoutDiagram();
  const page = input.pages.p1;
  page.objects.e.bends = [[42, 3.14]];
  page.objects.e.style = { stroke: '#123456', dash: 'dashed', strokeWidth: 0.75, arrowhead: 'end' };
  page.objects.a.name = 'Payment';
  page.objects.a.description = 'Accessible description';
  page.objects.a.text = '<img src="local"> {\n"key": 123}';
  const extension = JSON.parse('{"org.example":{"__proto__":[true,false,null,"x",3],"key":{"z":0,"a":2}}}');
  input.extensions = extension;
  page.extensions = extension;
  page.objects.a.extensions = extension;
  Object.assign(page.objects, {
    line: { kind: 'line', from: [52, 33], to: ['a', 'north'] },
    ink: { kind: 'ink', chunks: [[[2, 1], [3, 5]], [[10, 4]]] },
    group: { kind: 'group', members: ['line', 'ink'] },
    outer: { kind: 'group', members: ['group'] },
  });
  page.order.push('line', 'ink', 'group', 'outer');
  const bytes = writeDiagram(input);
  assert.deepEqual(readDiagram(bytes).document, input);
  assert.ok(bytes.includes('"key":{"a":2,"z":0}'));
});

test('unknown versions retain exactly the original source; duplicate escaped keys never reach the model', async () => {
  const [{ readDiagram, writeDiagram, writeDiagramJson, readDiagramJson, limits }] = await modules;
  const source = '{\r\n "version":2,"new":1 \r\n}';
  assert.deepEqual(readDiagram(source), { kind: 'unsupported', version: 2, source });
  assert.throws(() => writeDiagram({ ...checkoutDiagram(), version: 3 }), /Unsupported/);
  assert.throws(() => writeDiagramJson({ ...checkoutDiagram(), version: 2 }), /Unsupported/);
  assert.throws(() => readDiagram('{"version":1,"\\u0076ersion":2}'), /Duplicate JSON key: version/);
  assert.throws(() => readDiagramJson('{"a":["{\\\"x\\\":1",{"b":1,"b":2}]}'), /Duplicate JSON key: b/);
  assert.throws(() => readDiagramJson('['.repeat(33) + ']'.repeat(33)), /nesting/);
  assert.throws(() => readDiagramJson('"' + 'é'.repeat(limits.bytes / 2) + '"'), /byte limit/);
  assert.throws(() => readDiagramJson(null), /not text/);
  assert.throws(() => readDiagramJson('x'.repeat(limits.bytes + 1)), /byte limit/);
  assert.throws(() => readDiagram('{'), SyntaxError);
  for (const invalid of ['null', '{}', '{"version":0}', '{"version":"1"}']) {
    assert.throws(() => readDiagram(invalid), /Invalid diagram version/);
  }
});

test('rejects invalid scene records, topology and cumulative limits', async () => {
  const [{ writeDiagram, limits }] = await modules;
  function invalid(edit, error) {
    const document = checkoutDiagram();
    const page = document.pages.p1;
    edit(document, page, page.objects);
    assert.throws(() => writeDiagram(document), error);
  }
  invalid(d => { d.id = '__proto__'; }, /invalid ID/);
  invalid(d => { d.id = 42; }, /invalid ID/);
  invalid(d => { delete d.title; }, /invalid text/);
  invalid(d => { d.title = 'x'.repeat(4097); }, /invalid text/);
  invalid(d => { d.pages = {}; }, /page count/);
  invalid(d => { d.pages = []; }, /ID map/);
  invalid(d => { d.pages.p1 = null; }, /expected an object/);
  invalid(d => { d.pages = { 'bad id': d.pages.p1 }; }, /invalid ID/);
  invalid(d => { d.tickets.push('AO-002'); }, /duplicate/);
  invalid(d => { d.tickets = ['bad']; }, /ticket ID/);
  invalid(d => { d.tickets = ['AO-02']; }, /ticket ID/);
  invalid(d => { d.tickets = [42]; }, /ticket ID/);
  invalid(d => { d.tickets = 'AO-002'; }, /list length/);
  invalid(d => { d.extensions = []; }, /expected an object/);
  invalid(d => { d.extensions = { local: null }; }, /namespace/);
  invalid(d => { d.extensions = { 'org.example': Infinity }; }, /expected JSON data/);
  invalid(d => {
    let node = null;
    for (let i = 0; i < limits.depth; i++) node = [node];
    d.extensions = { 'org.example': node };
  }, /nesting/);
  invalid(d => { d.extensions = { 'org.example': 'x'.repeat(limits.bytes) }; }, /Canonical diagram exceeds/);
  invalid(d => {
    d.extensions = { 'org.example': '\u00e9'.repeat(limits.bytes / 2) };
  }, /Canonical diagram exceeds/);
  invalid((_d, p) => { p.order = ['e', 'b']; }, /order must/);
  invalid((_d, p) => { p.order = ['a', 'b', 'b']; }, /duplicate/);
  invalid((_d, p) => { p.order.push('other'); }, /list length/);
  invalid((_d, _p, o) => { o.e.from = ['missing', 'east']; }, /dangling/);
  invalid((_d, _p, o) => { o.e.from = ['e', 'east']; }, /non-node/);
  invalid((_d, _p, o) => { o.e.to = ['a', 'west']; }, /connections: cycle/);
  invalid((_d, _p, o) => { o.e.to[1] = 'up'; }, /unknown port/);
  invalid((_d, _p, o) => { o.e.bends = Array(limits.chunk + 1).fill([0, 0]); }, /invalid length/);
  invalid((_d, _p, o) => { o.e.bends = [[0]]; }, /2 entries/);
  invalid((_d, _p, o) => { o.a.extra = true; }, /unknown field/);
  invalid((_d, _p, o) => { o.a.box = null; }, /4 entries/);
  for (const value of [Infinity, 0.001, limits.coordinate + 1]) {
    invalid((_d, _p, o) => { o.a.box[0] = value; }, /bounded units/);
  }
  invalid((_d, _p, o) => { o.a.box[0] = limits.coordinate; }, /right/);
  invalid((_d, _p, o) => { o.a.box[2] = 0; }, /positive/);
  invalid((_d, _p, o) => { o.a.style = { fill: 'url(asset)' }; }, /hex color/);
  invalid((_d, _p, o) => { o.a.style = { stroke: 42 }; }, /hex color/);
  invalid((_d, _p, o) => { o.a.style = { opacity: 1.01 }; }, /outside allowed range/);
  invalid((_d, _p, o) => { o.a.style = { strokeWidth: -1 }; }, /outside allowed range/);
  invalid((_d, _p, o) => { o.a.style = { dash: 'zigzag' }; }, /unknown dash/);
  invalid((_d, _p, o) => { o.a.style = { arrowhead: 'diamond' }; }, /unknown arrowhead/);
  invalid((_d, _p, o) => { o.a = { kind: 'image' }; }, /unsupported object kind/);
  invalid((_d, _p, o) => { o.a = { kind: 'ink', chunks: [] }; }, /chunks: invalid length/);
  invalid((_d, _p, o) => { o.e = { kind: 'ink', chunks: [[]] }; }, /invalid ink chunk/);
  invalid((_d, _p, o) => {
    o.e = { kind: 'ink', chunks: Array(391).fill(Array(256).fill([0, 0])) };
  }, /too many points/);
  invalid((_d, p, o) => {
    p.order.push('g');
    o.g = { kind: 'group', members: ['missing'] };
  }, /dangling group member/);
  invalid((_d, p, o) => {
    p.order.push('g', 'h');
    o.g = { kind: 'group', members: ['a'] };
    o.h = { kind: 'group', members: ['a'] };
  }, /already belongs/);
  invalid((_d, p, o) => {
    p.order.push('g', 'h');
    o.g = { kind: 'group', members: ['h'] };
    o.h = { kind: 'group', members: ['g'] };
  }, /groups: cycle/);
  assert.throws(() => writeDiagram(chainDiagram(2501)), /too many objects/);
});

test('transactions validate the final graph only and their inverses restore exact canonical bytes', async () => {
  const [{ writeDiagram }, { applyTransaction }] = await modules;
  const document = checkoutDiagram();
  const exact = writeDiagram(document);
  const { document: changed, inverse } = applyTransaction(document, [
    { op: 'removeObject', page: 'p1', id: 'b' },
    { op: 'putObject', page: 'p1', id: 'c', object: { kind: 'rect', box: [260, 0, 140, 60] } },
    { op: 'putObject', page: 'p1', id: 'e', object: { kind: 'arrow', from: ['a', 'east'], to: ['c', 'west'] } },
    { op: 'setOrder', page: 'p1', order: ['e', 'a', 'c'] },
    { op: 'setMetadata', metadata: { title: 'New', tickets: [], description: 'Updated' } },
    { op: 'putPage', id: 'p2', page: { name: 'Second page', objects: {}, order: [] } },
    { op: 'setPageOrder', order: ['p2', 'p1'] },
  ]);
  assert.deepEqual(changed.pageOrder, ['p2', 'p1']);
  assert.deepEqual(changed.pages.p1.objects.e.to, ['c', 'west']);
  assert.equal(writeDiagram(applyTransaction(changed, inverse).document), exact);
  assert.equal(writeDiagram(document), exact);
  assert.throws(() => applyTransaction(document, [
    { op: 'removeObject', page: 'p1', id: 'b' },
    { op: 'setOrder', page: 'p1', order: ['e', 'a'] },
  ]), /dangling/);
  assert.equal(writeDiagram(document), exact);
  assert.deepEqual(applyTransaction(document, []).inverse, []);
});

test('malformed transactions cannot touch unaddressed records or change document identity', async () => {
  const [{ writeDiagram, limits }, { applyTransaction }] = await modules;
  const document = checkoutDiagram();
  const exact = writeDiagram(document);
  for (const [command, error] of [
    [null, /Unsupported/],
    [{ op: 'setOrder', page: 'missing' }, /Unknown page/],
    [{ op: 'removeObject', page: 'p1', id: 'missing' }, /Unknown ID/],
    [{ op: 'removePage', id: 'missing' }, /Unknown ID/],
    [{ op: 'removePage', id: '__proto__' }, /invalid ID/],
    [{ op: 'setMetadata', metadata: { id: 'replacement' } }, /unknown field id/],
    [{ op: 'setPageOrder', order: [], unrelated: true }, /unknown field/],
  ]) {
    assert.throws(() => applyTransaction(document, [command]), error);
  }
  assert.throws(() => applyTransaction(document, [{ op: 'putPage', id: 'p1', page: null },
    { op: 'removeObject', page: 'p1', id: 'a' }]), /missing its object map/);
  assert.throws(() => applyTransaction(document, null), /length/);
  assert.throws(() => applyTransaction(document, Array(limits.operations + 1)), /length/);
  assert.equal(writeDiagram(document), exact);
});

test('semantic diff separates topology, labels, appearance, movement and metadata', async () => {
  const [, , { diffDiagrams }] = await modules;
  const before = checkoutDiagram();
  const after = structuredClone(before);
  after.title = 'Updated';
  after.tickets = [];
  const page = after.pages.p1;
  page.order = ['a', 'e', 'b'];
  page.objects.a.box[0] = 42;
  page.objects.a.text = 'Open';
  page.objects.b.style = { fill: 'none' };
  page.objects.e.to = ['b', 'north'];
  page.objects.e.bends = [[42, 42]];
  const diff = diffDiagrams(before, after);
  assert.deepEqual(diff.topology, [
    { page: 'p1', id: 'e', field: 'to', before: ['b', 'west'], after: ['b', 'north'] },
  ]);
  assert.deepEqual(diff.labels.map(change => change.field), ['title', 'text']);
  assert.deepEqual(diff.appearance.map(change => change.field), ['order', 'style']);
  assert.deepEqual(diff.movement.map(change => change.field), ['box', 'bends']);
  assert.deepEqual(diff.metadata.map(change => change.field), ['tickets']);
  assert.ok(Object.values(diffDiagrams(after, after)).every(changes => changes.length === 0));
});

test('diff reports free endpoints as geometry and add/remove by stable page and object IDs', async () => {
  const [, , { diffDiagrams }] = await modules;
  const before = checkoutDiagram();
  before.pages.p2 = { name: 'Other', objects: {}, order: [] };
  before.pageOrder.push('p2');
  before.pages.p1.objects.e.from = [0, 0];
  const after = structuredClone(before);
  after.pages.p1.objects.e.from = [2, 2];
  after.pages.p1.objects.c = { ...after.pages.p1.objects.a };
  delete after.pages.p1.objects.a;
  after.pages.p1.order[1] = 'c';
  after.pages.p3 = after.pages.p2;
  delete after.pages.p2;
  after.pageOrder[1] = 'p3';
  const diff = diffDiagrams(before, after);
  assert.deepEqual(diff.topology.map(({ page, id, action }) => [page, id, action]), [
    ['p1', 'a', 'removed'], ['p1', 'c', 'added'], ['p2', undefined, 'removed'], ['p3', undefined, 'added'],
  ]);
  assert.deepEqual(diff.movement, [{ page: 'p1', id: 'e', field: 'from', before: [0, 0], after: [2, 2] }]);
});

test('proposals hash canonical UTF-8 bytes and commit one reversible page transaction', async () => {
  const [{ writeDiagram }, { applyTransaction }, , { applyProposal, makeProposal, diagramDigest }] = await modules;
  const document = checkoutDiagram();
  const original = writeDiagram(document);
  const proposal = await makeProposal(document, 'p1', queueOperations());
  assert.deepEqual(proposal, {
    version: 1, base: `sha256:${createHash('sha256').update(original).digest('hex')}`, page: 'p1', ops: queueOperations(),
  });
  assert.equal(await diagramDigest(document), proposal.base);
  const { document: next, inverse } = await applyProposal(document, proposal);
  assert.deepEqual(next.pages.p1.objects.q.box, [150, 5, 100, 50]);
  assert.deepEqual(next.pages.p1.objects.e1.to, ['q', 'center']);
  assert.deepEqual(next.pages.p1.objects.b, document.pages.p1.objects.b);
  assert.ok(!Object.hasOwn(next.pages.p1.objects, 'e'));
  assert.equal(writeDiagram(applyTransaction(next, inverse).document), original);
  assert.equal(writeDiagram(document), original);
  await assert.rejects(applyProposal(next, proposal), /Stale proposal base/);
  await assert.rejects(applyProposal(document, { ...proposal, base: 'sha256:abc' }), /Invalid proposal base/);
  await assert.rejects(applyProposal(document, { ...proposal, version: 2 }), /Unsupported proposal version/);
});

test('proposals enforce scope, intent, placement, protected relationships and atomic validation', async () => {
  const [{ writeDiagram, limits }, , , { makeProposal, applyProposal }] = await modules;
  const document = checkoutDiagram();
  const original = writeDiagram(document);
  await assert.rejects(makeProposal(document, 'other', queueOperations()), /Unknown proposal page/);
  await assert.rejects(makeProposal(document, 'p1', []), /operation count/);
  await assert.rejects(makeProposal(document, 'p1', null), /operation count/);
  await assert.rejects(makeProposal(document, 'p1', Array(limits.operations)), /operation count/);
  await assert.rejects(makeProposal(document, 'p1', queueOperations(), { protectedIds: null }), /protected object list/);
  const proposal = await makeProposal(document, 'p1', queueOperations());
  await assert.rejects(applyProposal(document, proposal, { protectedIds: ['b'] }), /touches a protected object/);
  await assert.rejects(applyProposal(document, proposal, { protectedIds: ['e'] }), /Protected object e/);
  for (const [op, error] of [
    [null, /invalid ID/],
    [{ op: 'deleteAll', id: 'x' }, /Unsupported proposal/],
    [{ op: 'removeEdge', id: 'a' }, /not an edge/],
    [{ op: 'removeObject', id: 'x' }, /Unknown object/],
    [{ op: 'removeObject', id: 'a' }, /dangling/],
    [{ op: 'connect', id: 'x', from: 'b', to: 'a' }, /connections: cycle/],
    [{ op: 'connect', id: 'x', from: 'a', to: 'x' }, /dangling/],
    [{ op: 'connect', id: 'x', from: 'a', to: 'b', page: 'p2' }, /unknown field page/],
    [{ op: 'addNode', id: 'x', shape: 'image' }, /Unsupported node shape/],
    [{ op: 'addNode', id: 'x', shape: 'rect' }, /either box or between/],
    [{ op: 'addNode', id: 'x', shape: 'rect', between: ['a', 'a'] }, /different nodes/],
    [{ op: 'addNode', id: 'x', shape: 'rect', between: ['a', 'e'] }, /Unknown placement node/],
    [{ op: 'addNode', id: 'x', shape: 'rect', between: ['a', 'missing'] }, /Unknown placement node/],
    [{ op: 'addNode', id: 'x', shape: 'rect', between: 'a' }, /different nodes/],
    [{ op: 'addObject', id: 'a', object: {} }, /Duplicate object/],
    [{ op: 'replaceObject', id: 'x', object: {} }, /Unknown object/],
  ]) {
    await assert.rejects(makeProposal(document, 'p1', [op]), error);
  }
  assert.equal(writeDiagram(document), original);
  const edits = [
    { op: 'replaceObject', id: 'a', object: { ...document.pages.p1.objects.a, text: 'New' } },
    { op: 'addObject', id: 'g', object: { kind: 'group', members: ['a'] } },
    { op: 'addNode', id: 'x', shape: 'diamond', box: [520, 20, 80, 60] },
  ];
  const prepared = await makeProposal(document, 'p1', edits);
  const applied = await applyProposal(document, prepared);
  assert.equal(applied.document.pages.p1.objects.a.text, 'New');
  assert.deepEqual(applied.document.pages.p1.objects.g.members, ['a']);
  assert.deepEqual(applied.document.pages.p1.objects.x.box, [520, 20, 80, 60]);
  await assert.rejects(applyProposal(document, prepared, { protectedIds: ['a'] }), /Protected object a/);
});

test('automatic placement avoids occupied boxes and refuses a crowded scene', async () => {
  const [, , , { makeProposal, applyProposal }] = await modules;
  const document = checkoutDiagram();
  const page = document.pages.p1;
  page.objects.blocker = { kind: 'rect', box: [145, 0, 110, 60] };
  page.order.push('blocker');
  const proposal = await makeProposal(document, 'p1', queueOperations());
  const { document: positioned } = await applyProposal(document, proposal);
  assert.deepEqual(positioned.pages.p1.objects.q.box, [150, -65, 100, 50]);
  page.objects.blocker.box = [-500, -500, 1000, 1000];
  await assert.rejects(makeProposal(document, 'p1', queueOperations()), /No space/);
});

test('version 2 transactions validate version 2 records and their inverses restore exact .ledgerdraw bytes', async () => {
  const [{ writeDiagram }, { applyTransaction }] = await modules;
  const document = drawingDiagram();
  const exact = writeDiagram(document);
  assert.ok(exact.startsWith('["ledgerdraw",2,'));
  const shape = { kind: 'shape', shape: 'flowchart.process', box: [600, 0, 120, 60], rotation: 45, locked: true,
    style: { fontFamily: 'mono', arrowEnd: 'bar' } };
  const { document: changed, inverse } = applyTransaction(document, [
    { op: 'putObject', page: 'main', id: 'p', object: shape },
    { op: 'putObject', page: 'main', id: 'e6', object: { kind: 'line', from: ['p', 'auto'], to: ['a', [1, 0.5]] } },
    { op: 'setOrder', page: 'main', order: [...document.pages.main.order, 'p', 'e6'] },
  ]);
  assert.deepEqual(changed.pages.main.objects.p, shape);
  assert.equal(writeDiagram(applyTransaction(changed, inverse).document), exact);
  assert.equal(writeDiagram(document), exact);
  const put = object => [{ op: 'putObject', page: 'main', id: 'a', object }];
  assert.throws(() => applyTransaction(document, put({ ...shape, rotation: 360 })), /rotation: outside allowed range/);
  assert.throws(() => applyTransaction(document, put({ ...shape, shape: 'process' })), /pack\.shape reference/);
  assert.throws(() => applyTransaction(document, put({ ...shape, locked: false })), /locked: expected true/);
  const version1 = checkoutDiagram();
  const put1 = object => [{ op: 'putObject', page: 'p1', id: 'a', object }];
  assert.throws(() => applyTransaction(version1, put1(shape)), /unsupported object kind/);
  assert.throws(() => applyTransaction(version1, put1({ kind: 'rect', box: [0, 0, 1, 1], rotation: 5 })), /unknown field rotation/);
  assert.throws(() => applyTransaction(version1, put1({ kind: 'rect', box: [0, 0, 1, 1], style: { textColor: '#000000' } })),
    /unknown field textColor/);
});

test('version 2 arrows may loop back, and one version 2 transaction stages up to 20,000 operations', async () => {
  const [{ limits, readDiagram, writeDiagram }, { applyTransaction }, , { applyProposal, makeProposal }] = await modules;
  const document = drawingDiagram();
  const { document: looped } = applyTransaction(document, [
    { op: 'putObject', page: 'main', id: 'back', object: { kind: 'arrow', from: ['b', 'south'], to: ['a', 'south'] } },
    { op: 'putObject', page: 'main', id: 'self', object: { kind: 'arrow', from: ['a', 'north'], to: ['a', 'east'], bends: [[70, -30]] } },
    { op: 'setOrder', page: 'main', order: [...document.pages.main.order, 'back', 'self'] },
  ]);
  assert.deepEqual(readDiagram(writeDiagram(looped)).document, looped);
  const reverse = [{ op: 'connect', id: 'ba', from: 'b', to: 'a' }];
  const proposed = await applyProposal(document, await makeProposal(document, 'main', reverse));
  assert.deepEqual(proposed.document.pages.main.objects.ba, { kind: 'arrow', from: ['b', 'center'], to: ['a', 'center'] });
  await assert.rejects(makeProposal(checkoutDiagram(), 'p1', reverse), /connections: cycle/);

  const reorder = (target, page, count) => Array.from({ length: count },
    () => ({ op: 'setOrder', page, order: [...target.pages[page].order] }));
  assert.equal(applyTransaction(document, reorder(document, 'main', 20000)).inverse.length, 20000);
  assert.throws(() => applyTransaction(document, reorder(document, 'main', 20001)), /Invalid transaction length/);
  const version1 = checkoutDiagram();
  assert.equal(applyTransaction(version1, reorder(version1, 'p1', 500)).inverse.length, 500);
  assert.throws(() => applyTransaction(version1, reorder(version1, 'p1', 501)), /Invalid transaction length/);
  // A proposal is reviewed operation by operation, so it keeps the version 1 cap on every version.
  await assert.rejects(makeProposal(document, 'main', Array(limits.operations)), /operation count/);
  // A version 2 page can hold more objects than a version 1 scene, so the host may protect all of them.
  const large = largeDrawing(2501);
  const everything = large.pages.p1.order;
  assert.ok(everything.length > limits.objects);
  await makeProposal(large, 'p1', [{ op: 'addNode', id: 'x', shape: 'rect', box: [0, 5000, 100, 50] }], { protectedIds: everything });
  await assert.rejects(makeProposal(checkoutDiagram(), 'p1', queueOperations(), { protectedIds: everything }),
    /protected object list/);
});

test('diff reports version 2 fields by category and ignores differences that do not survive a save', async () => {
  const [{ upgradeDocument }, , { diffDiagrams }] = await modules;
  const before = drawingDiagram();
  const after = structuredClone(before);
  const objects = after.pages.main.objects;
  objects.b.shape = 'flowchart.process';
  objects.b.rotation = 30;
  objects.a.style.cornerRadius = 4;
  delete objects.d.locked;
  objects.e2.to = ['c', [0.25, 1]];
  objects.inner.members = ['b', 'a'];
  objects.a.style.fill = '#E7F5FF';
  const diff = diffDiagrams(before, after);
  assert.deepEqual(diff.topology.map(({ id, field }) => [id, field]), [['b', 'shape'], ['e2', 'to']]);
  assert.deepEqual(diff.movement.map(({ id, field, before: from, after: to }) => [id, field, from, to]), [['b', 'rotation', 15.25, 30]]);
  assert.deepEqual(diff.appearance.map(({ id, field, after: style }) => [id, field, style.cornerRadius]), [['a', 'style', 4]]);
  assert.deepEqual(diff.metadata.map(({ id, field, before: from, after: to }) => [id, field, from, to]), [['d', 'locked', true, null]]);
  assert.deepEqual(diff.labels, []);
  const version1 = checkoutDiagram();
  const upgraded = diffDiagrams(version1, upgradeDocument(version1));
  assert.deepEqual(upgraded.metadata, [{ field: 'version', before: 1, after: 2 }]);
  assert.ok(['topology', 'labels', 'appearance', 'movement'].every(key => upgraded[key].length === 0));
});

test('version 2 proposals hash the .ledgerdraw bytes and add pack shapes only to version 2 drawings', async () => {
  const [{ writeDiagram }, { applyTransaction }, , { applyProposal, diagramDigest, makeProposal, reviewProposal }] = await modules;
  const document = drawingDiagram();
  document.pages.main.objects.a.style.fill = '#E7F5FF';
  const original = writeDiagram(document);
  assert.equal(await diagramDigest(document), `sha256:${createHash('sha256').update(original).digest('hex')}`);
  const ops = [
    { op: 'addNode', id: 'x', shape: 'flowchart.decision', text: 'Retry?', box: [600, 0, 80, 80] },
    { op: 'connect', id: 'ex', from: ['b', 'east'], to: 'x' },
  ];
  const proposal = await makeProposal(document, 'main', ops);
  const review = await reviewProposal(document, proposal);
  assert.deepEqual(review.document.pages.main.objects.x, { kind: 'shape', shape: 'flowchart.decision', box: [600, 0, 80, 80], text: 'Retry?' });
  assert.deepEqual(review.changes.map(change => change.id), ['x', 'ex']);
  assert.equal(review.orderChange, null);
  const { document: next, inverse } = await applyProposal(document, proposal);
  assert.equal(writeDiagram(applyTransaction(next, inverse).document), original);
  await assert.rejects(makeProposal(document, 'main', [{ ...ops[0], shape: 'flowchart.' }]), /pack\.shape reference/);
  await assert.rejects(makeProposal(checkoutDiagram(), 'p1', [{ ...ops[0], box: [600, 0, 80, 80] }]), /Unsupported node shape/);
  const between = await applyProposal(document, await makeProposal(document, 'main',
    [{ op: 'addNode', id: 'y', shape: 'ellipse', between: ['d', 'r'] }]));
  assert.deepEqual(between.document.pages.main.objects.y, { kind: 'ellipse', box: [290, 202.5, 100, 50] });
});
