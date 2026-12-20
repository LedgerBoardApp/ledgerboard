const assert = require('node:assert/strict');
const test = require('node:test');
const { checkoutDiagram, containerDiagram, queueOperations } = require('../fixtures/diagram-fixtures.js');

const api = import('../../src/webview/diagram-model-proposal.mjs');

test('shares only selected writable shapes and their connections, without document or object metadata', async () => {
  const { buildModelPayload } = await api;
  const diagram = checkoutDiagram();
  const { p1 } = diagram.pages;
  diagram.description = 'document metadata';
  p1.description = 'page metadata';
  p1.objects.a.description = 'object metadata';
  p1.objects.a.extensions = { 'org.example': 'extension metadata' };
  p1.objects.outside = { kind: 'rect', box: [400, 0, 100, 50], text: 'outside selection' };
  p1.objects.secret = {
    kind: 'rect', box: [600, 0, 100, 50], text: 'hidden label', extensions: { 'app.ledgerboard.layers': 'secret' },
  };
  p1.extensions = { 'app.ledgerboard.layers': [{ id: 'secret', name: 'Hidden layer', hidden: true, locked: false }] };
  p1.order.push('outside', 'secret');
  diagram.pages.p2 = { name: 'other page', objects: {}, order: [] };
  diagram.pageOrder.push('p2');
  const description = 'Insert a queue \u202e';
  const scope = buildModelPayload(diagram, 'p1', ['a', 'b', 'secret'], description);
  assert.deepEqual(scope.ids, ['e', 'a', 'b']);
  assert.match(scope.text, /Insert a queue/);
  assert.match(scope.text, /"text":"Checkout"/);
  assert.ok(!scope.text.includes('\u202e'), 'direction overrides must be visible as escapes in the payload');
  const input = JSON.parse(scope.text.slice(scope.text.indexOf('{"request":')));
  assert.deepEqual(input, {
    request: description,
    objects: [
      { id: 'e', kind: 'arrow', text: 'send', from: ['a', 'east'], to: ['b', 'west'] },
      { id: 'a', kind: 'rect', text: 'Checkout', box: [0, 0, 140, 60] },
      { id: 'b', kind: 'rect', text: 'Mail', box: [260, 0, 140, 60] },
    ],
  });
  for (const omitted of ['AO-002', 'Overview', 'metadata', 'outside selection', 'hidden label', 'Hidden layer', 'other page']) {
    assert.ok(!scope.text.includes(omitted), `${omitted} must not be sent`);
  }
  const pageScope = buildModelPayload(diagram, 'p1', [], 'Insert a queue');
  assert.deepEqual(pageScope.ids, ['e', 'a', 'b', 'outside']);
  assert.ok(!pageScope.text.includes('hidden label'));
});

test('validates model edits locally and preserves all fields of a relabeled object except its label', async () => {
  const { buildModelPayload, reviewModelProposal } = await api;
  const diagram = checkoutDiagram();
  const a = diagram.pages.p1.objects.a;
  a.style = { fill: '#abcdef' };
  a.description = 'keep this';
  const { ids } = buildModelPayload(diagram, 'p1', [], 'Insert a queue and rename Checkout');
  const review = await reviewModelProposal(diagram, 'p1', ids, JSON.stringify({
    ops: [...queueOperations(), { op: 'setLabel', id: 'a', text: 'Place order' }],
  }));
  assert.deepEqual(review.document.pages.p1.objects.a, { ...a, text: 'Place order' });
  assert.deepEqual(review.document.pages.p1.objects.q.box, [150, 5, 100, 50]);
  assert.equal(review.document.pages.p1.objects.e, undefined);
  assert.equal(diagram.pages.p1.objects.a.text, 'Checkout');
});

test('rejects invalid or out-of-scope model edits instead of partially applying them', async () => {
  const { buildModelPayload, reviewModelProposal } = await api;
  const diagram = checkoutDiagram();
  const { ids } = buildModelPayload(diagram, 'p1', ['a'], 'Rename Checkout');
  for (const [source, error] of [
    ['{"ops":[],"ops":[]}', /duplicate/i],
    ['{"ops":[],"page":"other"}', /unknown/i],
    ['{"ops":[]}', /operation count/i],
    ['{"ops":[{"op":"setLabel","id":"b","text":"Changed"}]}', /reviewed scope/i],
    ['{"ops":[{"op":"replaceObject","id":"a","object":{}}]}', /unsupported/i],
    ['{"ops":[{"op":"setLabel","id":"a","text":"Changed","box":[1,1,1,1]}]}', /unknown/i],
    ['{"ops":[{"op":"addNode","id":"b","shape":"rect","box":[0,0,100,50]}]}', /already exists/i],
    ['{"ops":[{"op":"addNode","id":"q","shape":"rect","between":["a","b"]}]}', /reviewed scope/i],
    ['{"ops":[{"op":"connect","id":"c","from":"a","to":"b"}]}', /reviewed scope/i],
    ['{"ops":[{"op":"removeObject","id":"a"}]}', /relationship|missing|endpoint/i],
    ['{"ops":[{"op":"setLabel","id":"a","text":"one"},{"op":"setLabel","id":"a","text":"two"}]}', /only once/i],
    ['{"ops":[{"op":"setLabel","id":"a","text":3}]}', /label/i],
    ['{"ops":[null]}', /proposal operation/i],
    ['x'.repeat(32 * 1024 + 1), /too large/i],
  ]) {
    await assert.rejects(reviewModelProposal(diagram, 'p1', ids, source), error, source.slice(0, 100));
  }
  assert.deepEqual(diagram, checkoutDiagram());
});

test('version 2 payloads share pack shapes but never locked objects, and reviews keep version 2 fields', async () => {
  const { buildModelPayload, reviewModelProposal } = await api;
  const { upgradeDocument } = await import('../../src/webview/diagram-codec.mjs');
  const diagram = upgradeDocument(checkoutDiagram());
  const { objects, order } = diagram.pages.p1;
  Object.assign(objects, {
    s: { kind: 'shape', shape: 'flowchart.decision', box: [0, 200, 120, 80], text: 'Paid?', rotation: 10 },
    fixed: { kind: 'rect', box: [400, 200, 100, 50], text: 'Locked node', locked: true },
    toFixed: { kind: 'arrow', from: ['s', 'east'], to: ['fixed', 'west'] },
    pinned: { kind: 'line', from: ['a', 'south'], to: ['s', 'north'], locked: true, text: 'Locked link' },
  });
  order.push('s', 'fixed', 'toFixed', 'pinned');
  const scope = buildModelPayload(diagram, 'p1', [], 'Rename the decision');
  assert.deepEqual(scope.ids, ['e', 'a', 'b', 's']);
  assert.ok(!scope.text.includes('No arrow cycles'));
  assert.ok(buildModelPayload(checkoutDiagram(), 'p1', [], 'Rename').text.includes('No arrow cycles.'));
  const input = JSON.parse(scope.text.slice(scope.text.indexOf('{"request":')));
  assert.deepEqual(input.objects.at(-1),
    { id: 's', kind: 'shape', shape: 'flowchart.decision', text: 'Paid?', box: [0, 200, 120, 80] });
  assert.ok(!scope.text.includes('Locked'));
  assert.throws(() => buildModelPayload(diagram, 'p1', ['fixed'], 'Rename'), /select an editable shape/i);
  const review = await reviewModelProposal(diagram, 'p1', scope.ids, JSON.stringify({
    ops: [{ op: 'setLabel', id: 's', text: 'Settled?' }],
  }));
  assert.deepEqual(review.document.pages.p1.objects.s, { ...objects.s, text: 'Settled?' });
  assert.equal(review.document.version, 2);
  await assert.rejects(reviewModelProposal(diagram, 'p1', scope.ids, JSON.stringify({
    ops: [{ op: 'setLabel', id: 'fixed', text: 'Changed' }],
  })), /reviewed scope/);
  const explicit = await reviewModelProposal(diagram, 'p1', scope.ids, JSON.stringify({
    ops: [{ op: 'addNode', id: 'q', shape: 'rect', box: [600, 0, 80, 40] }],
  }));
  assert.deepEqual(explicit.document.pages.p1.objects.q.box, [600, 0, 80, 40]);
});

test('requires a bounded request and rejects a payload too large for exact review', async () => {
  const { buildModelPayload } = await api;
  const diagram = checkoutDiagram();
  assert.throws(() => buildModelPayload(diagram, 'p1', [], ' '), /describe/i);
  assert.throws(() => buildModelPayload(diagram, 'p1', [], 'x'.repeat(1001)), /1,000/);
  assert.throws(() => buildModelPayload(diagram, 'p1', ['e'], 'Change the edge'), /select.*shape/i);
  for (let i = 0; i < 10; i++) {
    diagram.pages.p1.objects[`s${i}`] = { kind: 'rect', box: [i * 110, 150, 100, 50], text: '\u00e9'.repeat(2000) };
    diagram.pages.p1.order.push(`s${i}`);
  }
  assert.throws(() => buildModelPayload(diagram, 'p1', [], 'Rename the first shape'), /too large/i);
});

test('tidy payloads disclose only the optional instruction and scoped shapes and connectors', async () => {
  const { buildModelLayoutPayload } = await api;
  const { upgradeDocument } = await import('../../src/webview/diagram-codec.mjs');
  const diagram = upgradeDocument(checkoutDiagram());
  const page = diagram.pages.p1;
  diagram.description = 'document metadata';
  diagram.pages.p2 = { name: 'Other page', objects: { other: { kind: 'rect', box: [0, 0, 80, 50], text: 'other page secret' } }, order: ['other'] };
  diagram.pageOrder.push('p2');
  page.description = 'page metadata';
  page.extensions = { 'app.ledgerboard.layers': [{ id: 'base', name: 'Base' }, { id: 'secret', name: 'Hidden layer', hidden: true },
    { id: 'locked', name: 'Locked layer', locked: true }] };
  Object.assign(page.objects, {
    outside: { kind: 'rect', box: [450, 0, 80, 50], text: 'outside selection' },
    hidden: { kind: 'rect', box: [0, 150, 80, 50], text: 'hidden node', extensions: { 'app.ledgerboard.layers': 'secret' } },
    locked: { kind: 'rect', box: [150, 150, 80, 50], text: 'locked node', extensions: { 'app.ledgerboard.layers': 'locked' } },
    fixed: { kind: 'rect', box: [300, 150, 80, 50], text: 'fixed node', locked: true },
    ink: { kind: 'ink', chunks: [[[10, 10], [15, 15]]], text: 'ink metadata' },
    frame: { kind: 'shape', shape: 'basic.frame', box: [0, 300, 200, 120], text: 'frame metadata' },
    group: { kind: 'group', name: 'group metadata', members: ['frame', 'outside'], extensions: { 'app.ledgerboard.container': { frame: 'frame' } } },
    hiddenEdge: { kind: 'arrow', from: ['a', 'east'], to: ['hidden', 'west'], text: 'hidden edge' },
    lockedEdge: { kind: 'arrow', from: ['a', 'east'], to: ['fixed', 'west'], text: 'locked edge' },
  });
  page.objects.a.description = 'object metadata';
  page.objects.a.extensions = { 'org.example': 'extension metadata' };
  page.order.push('outside', 'hidden', 'locked', 'fixed', 'ink', 'frame', 'group', 'hiddenEdge', 'lockedEdge');
  const prompt = 'Group by tier \u202e';
  const scoped = buildModelLayoutPayload(diagram, 'p1', ['a', 'b', 'hidden', 'fixed'], prompt);
  assert.deepEqual(scoped.ids, ['e', 'a', 'b']);
  assert.equal(scoped.selected, true);
  const input = JSON.parse(scoped.text.slice(scoped.text.indexOf('{"request":')));
  assert.deepEqual(input, { request: prompt, objects: [
    { id: 'e', kind: 'arrow', text: 'send', from: ['a', 'east'], to: ['b', 'west'] },
    { id: 'a', kind: 'rect', text: 'Checkout', box: [0, 0, 140, 60] },
    { id: 'b', kind: 'rect', text: 'Mail', box: [260, 0, 140, 60] },
  ] });
  assert.match(scoped.text, /never coordinates|no coordinates/i);
  assert.ok(!scoped.text.includes('\u202e'), 'direction overrides are visible escapes');
  for (const omitted of ['AO-002', 'Overview', 'metadata', 'outside selection', 'hidden node', 'locked node', 'fixed node', 'Hidden layer', 'Locked layer', 'other page secret']) {
    assert.ok(!scoped.text.includes(omitted), `${omitted} must not be sent`);
  }
  const whole = buildModelLayoutPayload(diagram, 'p1', [], '');
  assert.deepEqual(whole.ids, ['e', 'a', 'b', 'outside']);
  assert.equal(whole.selected, false);
  assert.deepEqual(JSON.parse(whole.text.slice(whole.text.indexOf('{"request":'))).request, '');
  assert.throws(() => buildModelLayoutPayload(diagram, 'p1', ['hidden', 'fixed'], 'Tidy'), /editable shape/i);
  assert.throws(() => buildModelLayoutPayload(diagram, 'p1', [], 'x'.repeat(1001)), /1,000/);
});

test('validates strict layout plans and rejects unknown IDs, duplicates, hostile values and excessive sizes', async () => {
  const { buildModelLayoutPayload, validateModelLayoutPlan, modelLayoutLimits } = await api;
  const diagram = checkoutDiagram();
  const { ids } = buildModelLayoutPayload(diagram, 'p1', [], 'Tidy');
  const plan = { direction: 'LR', groups: [{ name: 'Frontend', members: ['a', 'b'] }], rank: { a: 0, b: 1 }, labels: [{ id: 'e', text: 'Orders API' }] };
  assert.deepEqual(validateModelLayoutPlan(diagram, 'p1', ids, JSON.stringify(plan)), plan);
  for (const direction of ['TB', 'LR', 'BT', 'RL']) assert.equal(validateModelLayoutPlan(diagram, 'p1', ids, { direction }).direction, direction);
  assert.deepEqual(validateModelLayoutPlan(diagram, 'p1', ids, { labels: [{ id: 'a', text: '' }] }), { labels: [{ id: 'a', text: '' }] });
  const invalid = [
    ['{}', /field|empty/i], ['[]', /object/i], ['null', /object/i],
    ['{"direction":"LR","direction":"TB"}', /duplicate/i],
    ['{"direction":"LR","ops":[]}', /unknown/i], ['{"direction":"sideways"}', /direction/i],
    ['{"direction":null}', /direction/i], ['{"groups":{}}', /array/i],
    ['{"groups":[{"name":"Tier","members":["a"],"id":"madeUp"}]}', /unknown/i],
    ['{"groups":[{"name":"Tier","members":["a"]},{"name":" tier ","members":["b"]}]}', /duplicate/i],
    ['{"groups":[{"name":"Tier","members":["a","a"]}]}', /duplicate/i],
    ['{"groups":[{"name":"One","members":["a"]},{"name":"Two","members":["a"]}]}', /overlap|two groups/i],
    ['{"groups":[{"name":"Tier","members":[]}]}', /member|empty/i],
    ['{"groups":[{"name":"Tier","members":["missing"]}]}', /scope|unknown/i],
    ['{"groups":[{"name":"Tier","members":["e"]}]}', /node|shape/i],
    ['{"groups":[{"name":" ","members":["a"]}]}', /name/i],
    ['{"groups":[{"name":4,"members":["a"]}]}', /name/i],
    ['{"rank":{"a":0,"a":1}}', /duplicate/i], ['{"rank":{"missing":1}}', /scope|unknown/i],
    ['{"rank":{"e":1}}', /node|shape/i], ['{"rank":{"a":-1}}', /rank/i],
    ['{"rank":{"a":1.5}}', /rank/i], ['{"rank":{"a":"1"}}', /rank/i],
    ['{"rank":{"a":100}}', /rank/i], ['{"rank":{"a":{}}}', /rank/i],
    ['{"labels":[{"id":"e","text":"one"},{"id":"e","text":"two"}]}', /duplicate/i],
    ['{"labels":[{"id":"missing","text":"one"}]}', /scope|unknown/i],
    ['{"labels":[{"id":"a","text":true}]}', /text/i],
    ['{"labels":[{"id":"a","text":"one","extra":true}]}', /unknown/i],
    ['{"labels":[{"id":"a"}]}', /text/i],
    ['{"labels":[{"id":"a","text":{"nested":[]}}]}', /text/i],
    ['{"rank":{"a":' + '['.repeat(50) + '0' + ']'.repeat(50) + '}}', /nest|rank/i],
    ['x'.repeat(32 * 1024 + 1), /too large/i],
  ];
  for (const [source, error] of invalid) assert.throws(() => validateModelLayoutPlan(diagram, 'p1', ids, source), error, source.slice(0, 90));
  assert.throws(() => validateModelLayoutPlan(diagram, 'p1', ids, { labels: [{ id: 'a', text: 'x'.repeat(4097) }] }), /text|4,096/i);
  assert.throws(() => validateModelLayoutPlan(diagram, 'p1', ids, { groups: [{ name: 'x'.repeat(4097), members: ['a'] }] }), /name|4,096/i);
  assert.throws(() => validateModelLayoutPlan(diagram, 'p1', ids, { groups: Array.from({ length: modelLayoutLimits.groups + 1 }, (_, index) => ({ name: `Tier ${index}`, members: ['a'] })) }), /groups|limit/i);
  assert.throws(() => validateModelLayoutPlan(diagram, 'p1', ids, { labels: Array(modelLayoutLimits.labels + 1).fill({ id: 'a', text: 'x' }) }), /labels|limit/i);
  assert.throws(() => validateModelLayoutPlan(diagram, 'p1', ids, { groups: [{ name: 'Tier', members: Array(modelLayoutLimits.members + 1).fill('a') }] }), /members|limit/i);
  const raw = { labels: [{ id: 'a', text: 'safe' }] };
  Object.defineProperty(raw.labels[0], 'text', { get() { throw new Error('getter was executed'); } });
  assert.throws(() => validateModelLayoutPlan(diagram, 'p1', ids, raw), /plain|field/i);
  const literal = '<img src=x onerror="throw new Error()">';
  assert.equal(validateModelLayoutPlan(diagram, 'p1', ids, { labels: [{ id: 'a', text: literal }] }).labels[0].text, literal);
});

test('tidy rejects locked and hidden IDs even when passed in an untrusted scope', async () => {
  const { buildModelLayoutPayload, validateModelLayoutPlan, reviewModelLayoutPlan } = await api;
  const diagram = containerDiagram();
  const page = diagram.pages.p1;
  page.extensions = { 'app.ledgerboard.layers': [{ id: 'base', name: 'Base' }, { id: 'hidden', name: 'Hidden', hidden: true }] };
  page.objects.c.locked = true;
  page.objects.b.extensions = { 'app.ledgerboard.layers': 'hidden' };
  const scope = buildModelLayoutPayload(diagram, 'p1', [], '');
  assert.deepEqual(scope.ids, ['a']);
  page.objects.parent = { kind: 'group', members: ['descendant'], extensions: { 'app.ledgerboard.layers': 'hidden' } };
  page.objects.descendant = { kind: 'rect', box: [500, 0, 80, 50], text: 'visible child of hidden parent' };
  page.order.push('parent', 'descendant');
  const before = structuredClone(diagram);
  assert.deepEqual(buildModelLayoutPayload(diagram, 'p1', [], '').ids, ['a']);
  assert.deepEqual(buildModelLayoutPayload(diagram, 'p1', ['parent', 'a'], '').ids, ['a']);
  for (const id of ['b', 'c', 'frame', 'outer', 'e', 'descendant', 'missing']) {
    assert.throws(() => validateModelLayoutPlan(diagram, 'p1', [...scope.ids, id], { rank: { [id]: 1 } }), /scope|unknown|shape/i);
    await assert.rejects(reviewModelLayoutPlan(diagram, 'p1', [...scope.ids, id], JSON.stringify({ labels: [{ id, text: 'changed' }] })), /scope|unknown|shape/i);
  }
  assert.deepEqual(diagram, before);
});

test('tidy groups are named local containers and labels and rank hints are applied by the same local layout', async () => {
  const { modelLayoutEdit, reviewModelLayoutPlan } = await api;
  const { applyTransaction } = await import('../../src/webview/diagram-transaction.mjs');
  const { diagramLayout } = await import('../../src/webview/diagram-layout.mjs');
  const { containerFitBox, containerName, containerOf } = await import('../../src/webview/diagram-containers.mjs');
  const diagram = checkoutDiagram();
  diagram.version = 2;
  const { a, b } = diagram.pages.p1.objects;
  a.box = [0, 0, 140, 60];
  b.box = [0, 120, 140, 60];
  const plan = { direction: 'LR', rank: { a: 1, b: 0 }, labels: [{ id: 'e', text: 'Orders API' }] };
  const labelled = applyTransaction(diagram, [{ op: 'putObject', page: 'p1', id: 'e', object: { ...diagram.pages.p1.objects.e, text: 'Orders API' } }]).document;
  const expected = diagramLayout(labelled, 'p1', [], { direction: 'right', rank: plan.rank });
  const local = modelLayoutEdit(diagram, 'p1', ['a', 'b', 'e'], plan);
  const output = applyTransaction(diagram, local.operations).document;
  assert.deepEqual(output.pages.p1.objects.a.box, applyTransaction(labelled, expected.operations).document.pages.p1.objects.a.box);
  assert.deepEqual(output.pages.p1.objects.b.box, applyTransaction(labelled, expected.operations).document.pages.p1.objects.b.box);
  assert.ok(output.pages.p1.objects.b.box[0] < output.pages.p1.objects.a.box[0], 'explicit rank hints outrank the original arrow direction');
  assert.deepEqual(output.pages.p1.objects.e, { ...diagram.pages.p1.objects.e, text: 'Orders API', from: ['a', 'auto'], to: ['b', 'auto'] });
  assert.deepEqual(diagram.pages.p1.objects.a, a);
  const reviewed = await reviewModelLayoutPlan(diagram, 'p1', ['a', 'b', 'e'], JSON.stringify(plan));
  assert.deepEqual(reviewed.document, output);
  assert.deepEqual(reviewed.changes.map(({ id }) => id), ['e', 'a', 'b']);

  const grouped = await reviewModelLayoutPlan(diagram, 'p1', ['a', 'b', 'e'],
    JSON.stringify({ direction: 'TB', groups: [{ name: 'Frontend', members: ['a', 'b'] }], rank: { a: 0, b: 1 } }));
  const page = grouped.document.pages.p1;
  const group = page.order.find(id => containerOf(page.objects[id]));
  assert.equal(containerName(page, group), 'Frontend');
  const frame = containerOf(page.objects[group]).frame;
  assert.deepEqual(page.objects[group].members, [frame, 'a', 'b']);
  assert.deepEqual(page.objects[frame].box, containerFitBox(page, group));
  assert.ok(page.objects.a.box[1] < page.objects.b.box[1]);
  assert.ok(!grouped.operations.some(({ op }) => op === 'removeObject'));
  assert.deepEqual(grouped.document.pages.p1.objects.a.box, (await reviewModelLayoutPlan(diagram, 'p1', ['a', 'b', 'e'],
    JSON.stringify({ direction: 'TB', groups: [{ name: 'Frontend', members: ['a', 'b'] }], rank: { a: 0, b: 1 } }))).document.pages.p1.objects.a.box);
  assert.equal(diagram.pages.p1.objects[group], undefined);
});

test('tidy reuses a unique named container, preserves unscoped members and never moves locked or hidden shapes', async () => {
  const { reviewModelLayoutPlan } = await api;
  const diagram = containerDiagram();
  const page = diagram.pages.p1;
  page.objects.fixed = { kind: 'rect', box: [700, 100, 80, 60], locked: true };
  page.objects.ink = { kind: 'ink', chunks: [[[10, 10], [15, 15]]] };
  page.objects.outer.members.push('ink');
  page.order.push('fixed', 'ink');
  const before = structuredClone(diagram);
  const reviewed = await reviewModelLayoutPlan(diagram, 'p1', ['c'], JSON.stringify({ groups: [{ name: 'Zone', members: ['c'] }] }));
  const result = reviewed.document.pages.p1;
  assert.deepEqual(result.objects.outer.members, ['frame', 'a', 'b', 'c', 'ink']);
  assert.deepEqual(result.objects.frame.box, (await import('../../src/webview/diagram-containers.mjs')).containerFitBox(result, 'outer'));
  assert.deepEqual(result.objects.fixed, before.pages.p1.objects.fixed);
  assert.deepEqual(result.objects.ink, before.pages.p1.objects.ink);
  assert.deepEqual(result.objects.a, before.pages.p1.objects.a);
  assert.deepEqual(result.objects.b, before.pages.p1.objects.b);
  assert.deepEqual(diagram, before);
});

test('tidy expands selected groups without sharing them and refuses nonplain or oversized scope and payload values', async () => {
  const { buildModelLayoutPayload, validateModelLayoutPlan } = await api;
  const diagram = containerDiagram();
  const frame = buildModelLayoutPayload(diagram, 'p1', ['frame', 'outer'], '');
  assert.deepEqual(frame.ids, ['a', 'b', 'e']);
  assert.equal(frame.selected, true);
  assert.deepEqual(buildModelLayoutPayload(diagram, 'p1', ['outer'], ''), frame);
  assert.throws(() => buildModelLayoutPayload(diagram, 'missing', [], ''), /unknown page/i);
  assert.throws(() => buildModelLayoutPayload(diagram, 'p1', [], null), /instruction.*text/i);
  assert.throws(() => buildModelLayoutPayload(diagram, 'p1', ['missing'], ''), /editable shape/i);
  assert.throws(() => validateModelLayoutPlan(diagram, 'missing', [], { direction: 'TB' }), /unknown page/i);
  assert.throws(() => validateModelLayoutPlan(diagram, 'p1', { ids: [3] }, { direction: 'TB' }), /invalid layout scope/i);
  assert.throws(() => validateModelLayoutPlan(diagram, 'p1', frame, { labels: [{ id: 'a', text: '\ud800' }] }), /invalid text/i);
  assert.throws(() => validateModelLayoutPlan(diagram, 'p1', frame, { labels: [{ id: 'a', text: 'ok' }], [Symbol('hidden')]: true }), /plain fields/i);
  const rank = Object.create(null);
  rank.a = 0;
  assert.deepEqual(validateModelLayoutPlan(diagram, 'p1', frame, { rank }), { rank: { a: 0 } });
  const sparse = [];
  sparse.length = 2;
  sparse[0] = { id: 'a', text: 'one' };
  assert.throws(() => validateModelLayoutPlan(diagram, 'p1', frame, { labels: sparse }), /plain array/i);
  const accessor = [{ id: 'a', text: 'one' }];
  Object.defineProperty(accessor, '0', { get() { throw new Error('array getter ran'); } });
  assert.throws(() => validateModelLayoutPlan(diagram, 'p1', frame, { labels: accessor }), /plain array/i);
  const extra = [{ id: 'a', text: 'one' }];
  extra.extra = true;
  assert.throws(() => validateModelLayoutPlan(diagram, 'p1', frame, { labels: extra }), /plain array/i);
  for (let i = 0; i < 12; i++) {
    const id = `s${i}`;
    diagram.pages.p1.objects[id] = { kind: 'rect', box: [i * 110, 500, 100, 50], text: '\u00e9'.repeat(2000) };
    diagram.pages.p1.order.push(id);
  }
  assert.throws(() => buildModelLayoutPayload(diagram, 'p1', [], ''), /too large/i);
});

test('tidy label-only edits clear text, preserve fields and do not move shapes or add empty edits', async () => {
  const { modelLayoutEdit, reviewModelLayoutPlan } = await api;
  const diagram = checkoutDiagram();
  diagram.version = 2;
  const page = diagram.pages.p1;
  page.objects.a.description = 'keep';
  page.objects.a.style = { fill: '#abcdef' };
  const labels = { labels: [{ id: 'a', text: '' }, { id: 'e', text: 'send' }] };
  const edit = modelLayoutEdit(diagram, 'p1', ['a', 'b', 'e'], labels);
  assert.deepEqual(edit.operations, [{ op: 'putObject', page: 'p1', id: 'a', object: { kind: 'rect', box: [0, 0, 140, 60], description: 'keep', style: { fill: '#abcdef' } } }]);
  const noop = await reviewModelLayoutPlan(diagram, 'p1', ['a', 'b', 'e'], JSON.stringify({ labels: [{ id: 'e', text: 'send' }] }));
  assert.deepEqual(noop.operations, []);
  assert.deepEqual(noop.changes, []);
  assert.equal(noop.orderChange, null);
  const noText = await reviewModelLayoutPlan(diagram, 'p1', ['a', 'b', 'e'], { labels: [{ id: 'b', text: 'Mail' }] });
  assert.deepEqual(noText.operations, []);
  delete page.objects.a.text;
  assert.deepEqual(modelLayoutEdit(diagram, 'p1', ['a', 'b', 'e'], { labels: [{ id: 'a', text: '' }] }).operations, []);
  assert.throws(() => modelLayoutEdit(diagram, 'p1', ['a'], { groups: [{ name: 'Tier', members: ['a'] }] }, { layerId: 'missing' }), /version 2|layer/i);
});

test('separate local groups follow ranks and selected existing containers preserve unselected nodes', async () => {
  const { buildModelLayoutPayload, modelLayoutEdit, reviewModelLayoutPlan } = await api;
  const { applyTransaction } = await import('../../src/webview/diagram-transaction.mjs');
  const { containerFrame, containerOf } = await import('../../src/webview/diagram-containers.mjs');
  const diagram = checkoutDiagram();
  diagram.version = 2;
  const page = diagram.pages.p1;
  page.objects.c = { kind: 'rect', box: [420, 0, 140, 60], text: 'Data' };
  page.objects.d = { kind: 'rect', box: [420, 120, 140, 60], text: 'Store' };
  page.objects.cd = { kind: 'arrow', from: ['c', 'east'], to: ['d', 'west'] };
  page.order.push('c', 'd', 'cd');
  const scope = buildModelLayoutPayload(diagram, 'p1', ['a', 'b', 'c', 'd'], '');
  const plan = { direction: 'LR', groups: [{ name: 'Frontend', members: ['a', 'b'] }, { name: 'Backend', members: ['c', 'd'] }],
    rank: { a: 0, b: 1, c: 3, d: 4 } };
  const edit = modelLayoutEdit(diagram, 'p1', scope, plan);
  const result = applyTransaction(diagram, edit.operations).document.pages.p1;
  const groups = result.order.filter(id => containerOf(result.objects[id]));
  assert.equal(groups.length, 2);
  const [front, back] = groups;
  assert.ok(result.objects[containerFrame(result, front)].box[0] < result.objects[containerFrame(result, back)].box[0]);
  assert.ok(result.objects.a.box[0] < result.objects.b.box[0]);
  assert.ok(result.objects.c.box[0] < result.objects.d.box[0]);
  const noDirection = await reviewModelLayoutPlan(diagram, 'p1', scope,
    { groups: [{ name: 'Frontend', members: ['a', 'b'] }, { name: 'Backend', members: ['c', 'd'] }] });
  assert.equal(noDirection.changes.filter(({ after }) => containerOf(after)).length, 2);
  const ordinary = checkoutDiagram();
  ordinary.version = 2;
  ordinary.pages.p1.objects.g = { kind: 'group', members: ['a', 'b'] };
  ordinary.pages.p1.order.push('g');
  const original = structuredClone(ordinary.pages.p1.objects.b);
  const partial = await reviewModelLayoutPlan(ordinary, 'p1', ['a'], { groups: [{ name: 'Single', members: ['a'] }] });
  assert.deepEqual(partial.document.pages.p1.objects.b, original);
  assert.equal(partial.document.pages.p1.objects.g.members.includes('b'), true);
});

test('tidy creates local containers on a writable layer and refuses unsupported layers and layout bounds', async () => {
  const { modelLayoutEdit, reviewModelLayoutPlan } = await api;
  const { applyTransaction } = await import('../../src/webview/diagram-transaction.mjs');
  const { containerFrame, containerOf } = await import('../../src/webview/diagram-containers.mjs');
  const diagram = checkoutDiagram();
  diagram.version = 2;
  const page = diagram.pages.p1;
  page.extensions = { 'app.ledgerboard.layers': [{ id: 'base', name: 'Base' }, { id: 'work', name: 'Work' },
    { id: 'locked', name: 'Locked', locked: true }, { id: 'hidden', name: 'Hidden', hidden: true }] };
  const plan = { groups: [{ name: 'Frontend', members: ['a', 'b'] }] };
  const edit = modelLayoutEdit(diagram, 'p1', ['a', 'b', 'e'], plan, { layerId: 'work' });
  const result = applyTransaction(diagram, edit.operations).document.pages.p1;
  const id = result.order.find(value => containerOf(result.objects[value]));
  assert.equal(result.objects[id].extensions['app.ledgerboard.layers'], 'work');
  assert.equal(result.objects[containerFrame(result, id)].extensions['app.ledgerboard.layers'], 'work');
  assert.throws(() => modelLayoutEdit(diagram, 'p1', ['a', 'b', 'e'], plan, { layerId: 'missing' }), /unknown layout layer/i);
  assert.throws(() => modelLayoutEdit(diagram, 'p1', ['a', 'b', 'e'], plan, { layerId: 'locked' }), /visible, unlocked/i);
  assert.throws(() => modelLayoutEdit(diagram, 'p1', ['a', 'b', 'e'], plan, { layerId: 'hidden' }), /visible, unlocked/i);
  const legacy = checkoutDiagram();
  assert.throws(() => modelLayoutEdit(legacy, 'p1', ['a', 'b'], plan), /version 2/i);
  const edge = checkoutDiagram();
  edge.version = 2;
  const reroute = modelLayoutEdit(edge, 'p1', ['a', 'b'], { direction: 'TB' });
  assert.ok(reroute.operations.some(operation => operation.id === 'e'), 'a connector between scoped nodes can be rerouted locally');
  edge.pages.p1.objects.a.box = [99900, 0, 100, 60];
  edge.pages.p1.objects.b.box = [99900, 80, 100, 60];
  assert.throws(() => modelLayoutEdit(edge, 'p1', ['a', 'b'], { direction: 'LR' }), /bounds/i);
  assert.deepEqual((await reviewModelLayoutPlan(diagram, 'p1', ['a', 'b'], { groups: [] })).changes, []);
  assert.deepEqual((await reviewModelLayoutPlan(diagram, 'p1', ['a', 'b'], { rank: {} })).operations, []);
});
