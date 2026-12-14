'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { performance } = require('node:perf_hooks');
const { loadNoteTemplate } = require('../fixtures/draw-fixtures.js');
const reader = require('../../src/webview/draw-note.js');
const { compareNotes, MAX_NOTE_LENGTH } = require('../../src/webview/draw-comparison.js');

test('large bounded comparisons report every connection within a five-second budget', () => {
  const nodes = Array.from({ length: 1500 }, (_, i) => ({ id: `n${i}`, label: `Service ${i}` }));
  const edges = nodes.slice(1).map((node, i) => ({ from: nodes[i].id, to: node.id, label: null }));
  const source = reader.replaceFlow(loadNoteTemplate(), { direction: 'LR', nodes, edges });
  assert.ok(source.length < MAX_NOTE_LENGTH);
  const reference = { kind: 'file', path: 'design/note.md', sha256: `sha256:${'a'.repeat(64)}` };
  const started = performance.now();
  const result = compareNotes({ baseSource: source, proposedSource: source, expectedBase: reference, observedBase: reference });
  assert.equal(result.status, 'current');
  assert.equal(result.changeStatus, 'unchanged');
  assert.equal(result.context.unchangedEdges.length, 1499);
  assert.ok(performance.now() - started < 5000, 'A 1,500-node comparison exceeded its five-second budget.');
});
