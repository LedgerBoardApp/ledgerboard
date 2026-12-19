const assert = require('node:assert/strict');
const test = require('node:test');
const { checkoutDiagram, queueOperations } = require('../fixtures/diagram-fixtures.js');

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
