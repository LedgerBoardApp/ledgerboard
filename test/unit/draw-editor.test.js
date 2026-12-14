'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const reader = require('../../src/webview/draw-note.js');
const { applyEdit, nodeEdges, createSession } = require('../../src/webview/draw-editor-model.js');
const { loadReceiptExample } = require('../fixtures/draw-fixtures.js');
const { compareNotes } = require('../../src/webview/draw-comparison.js');

test('loaded snapshot changes are inspectable without pretending the disk base is verified', () => {
  const { baseSource, proposedSource } = loadReceiptExample();
  const reference = { kind: 'unknown', path: 'editor-snapshot.md', reason: 'Disk has not been observed.' };
  const result = compareNotes({ baseSource, proposedSource, expectedBase: reference, observedBase: reference, loadedSnapshot: true });
  assert.equal(result.status, 'unverified');
  assert.equal(result.base.status, 'unverified');
  assert.equal(result.changeStatus, 'changed');
  assert.ok(result.changes.edges.unchanged.some((edge) => edge.to === 'payments'));
  assert.equal(compareNotes({ proposedSource, expectedBase: reference, observedBase: reference }).changes, null);
  assert.equal(compareNotes({ baseSource, proposedSource, expectedBase: reference, observedBase: reference }).changes, null);
});

test('receipt edits insert a worker and reconnect mail without changing payment authorization or prose', () => {
  const { baseSource } = loadReceiptExample();
  const session = createSession();
  assert.equal(session.load(baseSource).status, 'supported');
  session.edit({ type: 'add-node', id: 'worker', label: 'Receipt worker' });
  session.edit({ type: 'edit-edge', from: 'checkout', to: 'mailer', newFrom: 'worker', newTo: 'mailer', label: 'send receipt' });
  session.edit({ type: 'add-edge', from: 'checkout', to: 'worker', label: 'enqueue' });
  const graph = session.getState().graph;
  assert.deepEqual(graph.edges.find((edge) => edge.to === 'payments'), { from: 'checkout', to: 'payments', label: 'authorize payment' });
  assert.deepEqual(graph.edges.find((edge) => edge.to === 'mailer'), { from: 'worker', to: 'mailer', label: 'send receipt' });
  const body = (source) => source.split('```mermaid')[0] + source.split('```')[2];
  assert.equal(body(session.getSource()), body(baseSource));
  assert.equal(reader.parseNote(session.getSource()).status, 'supported');
  assert.equal(session.dirty, true);
  assert.throws(() => session.load(baseSource), /Unsaved/);
  session.markSaved();
  assert.equal(session.dirty, false);
});

test('no-op edits, rename reversals and opening supported non-canonical notes retain exact bytes', () => {
  const source = '\uFEFF' + loadReceiptExample().baseSource.replace('    checkout[', ' checkout[').replaceAll('\n', '\r\n');
  const session = createSession();
  session.load(source);
  assert.equal(session.getSource(), source);
  session.edit({ type: 'rename-node', id: 'checkout', label: 'Checkout service' });
  assert.equal(session.getSource(), source);
  session.edit({ type: 'rename-node', id: 'checkout', label: 'Checkout' });
  assert.equal(session.getState().graph.nodes[0].id, 'checkout');
  assert.ok(session.getSource().includes('\r\n## Notes\r\n'));
  session.edit({ type: 'rename-node', id: 'checkout', label: 'Checkout service' });
  assert.equal(session.getSource(), source);
  assert.equal(session.dirty, false);
  session.edit({ type: 'remove-edge', from: 'checkout', to: 'mailer' });
  assert.equal(session.load(source, { discard: true }).dirty, false);
});

test('invalid edits are transactional and retain the last good graph and source', () => {
  const source = loadReceiptExample().baseSource;
  const session = createSession();
  session.load(source);
  for (const operation of [
    { type: 'add-node', id: 'checkout', label: 'Duplicate' },
    { type: 'add-node', id: '', label: 'Blank ID' },
    { type: 'add-node', id: 'new_node', label: '' },
    { type: 'add-node', id: 'new_node', label: '<script>' },
    { type: 'add-edge', from: 'checkout', to: 'missing' },
    { type: 'add-edge', from: 'checkout', to: 'payments' },
    { type: 'edit-edge', from: 'checkout', to: 'mailer', newFrom: 'checkout', newTo: 'payments' },
    { type: 'rename-node', id: 'missing', label: 'Missing' },
    { type: 'remove-node', id: 'missing' },
    { type: 'edit-edge', from: 'missing', to: 'mailer' },
    { type: 'remove-edge', from: 'missing', to: 'mailer' },
    { type: 'unknown' },
    null,
    { type: 'add-node', id: undefined, label: 'Missing ID' },
    { type: 'add-node', id: 'valid', label: undefined },
    { type: 'add-edge', from: 1, to: 'payments' },
    { type: 'add-edge', from: 'mailer', to: 'payments', label: 42 },
  ]) {
    assert.throws(() => session.edit(operation));
    assert.equal(session.getSource(), source);
    assert.equal(session.dirty, false);
  }
  const snapshot = session.getState();
  snapshot.graph.nodes[0].label = 'External mutation';
  assert.equal(session.getState().graph.nodes[0].label, 'Checkout service');
});

test('an edit that exceeds the supported note size leaves the last good source intact', () => {
  const base = loadReceiptExample().baseSource;
  const source = base + 'x'.repeat(reader.MAX_NOTE_LENGTH - base.length);
  const session = createSession();
  session.load(source);
  assert.throws(() => session.edit({ type: 'add-node', id: 'worker', label: 'Receipt worker' }), /characters/);
  assert.equal(session.getSource(), source);
  assert.equal(session.dirty, false);
});

test('removing a node exposes its affected edges, and isolated or final nodes can be removed', () => {
  const session = createSession();
  session.load(loadReceiptExample().baseSource);
  assert.equal(nodeEdges(session.getState().graph, 'checkout').length, 2);
  session.edit({ type: 'remove-node', id: 'checkout' });
  assert.deepEqual(session.getState().graph.edges, []);
  session.edit({ type: 'remove-node', id: 'payments' });
  session.edit({ type: 'remove-node', id: 'mailer' });
  assert.equal(reader.parseNote(session.getSource()).status, 'supported');
  session.edit({ type: 'add-node', id: 'only', label: 'Only node' });
  session.edit({ type: 'add-edge', from: 'only', to: 'only', label: '' });
  assert.deepEqual(session.getState().graph.edges, [{ from: 'only', to: 'only', label: null }]);
});

test('unsupported notes remain intact, read-only, and cannot become a success-shaped fallback', () => {
  const session = createSession();
  assert.equal(session.getState().graph, null);
  for (const source of ['ordinary markdown', loadReceiptExample().baseSource.replace('flowchart LR', 'sequenceDiagram')]) {
    assert.equal(session.load(source).status, 'unsupported');
    assert.throws(() => session.edit({ type: 'add-node', id: 'a', label: 'A' }), /read-only/);
    assert.equal(session.getSource(), source);
    session.markSaved();
  }
  assert.throws(() => session.load(null), /as text/);
  assert.throws(() => applyEdit({ direction: 'invalid', nodes: [], edges: [] }, { type: 'add-node', id: 'a', label: 'A' }), /direction/);
});
