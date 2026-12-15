const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { createHash } = require('node:crypto');
const test = require('node:test');
const { checkoutDiagram, queueOperations, chainDiagram } = require('../fixtures/diagram-fixtures.js');
const { REPOSITORY_ROOT } = require('../helpers/repository.js');
const { join } = require('node:path');

const modules = Promise.all([
  import('../../src/webview/diagram-document.mjs'),
  import('../../src/webview/diagram-transaction.mjs'),
  import('../../src/webview/diagram-diff.mjs'),
  import('../../src/webview/diagram-proposal.mjs'),
]);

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
  const [{ readDiagram, writeDiagram, readDiagramJson, limits }] = await modules;
  const source = '{\r\n "version":2,"new":1 \r\n}';
  assert.deepEqual(readDiagram(source), { kind: 'unsupported', version: 2, source });
  assert.throws(() => writeDiagram({ ...checkoutDiagram(), version: 2 }), /Unsupported/);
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
