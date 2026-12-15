const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const test = require('node:test');
const { chainDiagram } = require('../fixtures/diagram-fixtures.js');

test('a near-limit scene can be opened, edited, compared and undone within a bounded time', async t => {
  const [{ readDiagram, writeDiagram }, { applyTransaction }, { diffDiagrams }] = await Promise.all([
    import('../../src/webview/diagram-document.mjs'),
    import('../../src/webview/diagram-transaction.mjs'),
    import('../../src/webview/diagram-diff.mjs'),
  ]);
  const scene = chainDiagram(2500);
  assert.equal(scene.pages.p1.order.length, 4999);
  const start = performance.now();
  const before = writeDiagram(scene);
  const document = readDiagram(before).document;
  const edit = { op: 'putObject', page: 'p1', id: 'n1200', object: { kind: 'rect', box: [1, 1200, 60, 40] } };
  const next = applyTransaction(document, [edit]);
  const diff = diffDiagrams(document, next.document);
  assert.equal(diff.topology.length, 0);
  assert.deepEqual(diff.movement.map(({ id }) => id), ['n1200']);
  assert.equal(writeDiagram(applyTransaction(next.document, next.inverse).document), before);
  const elapsed = performance.now() - start;
  t.diagnostic(`4,999-object canonical round trip, edit, diff and undo: ${elapsed.toFixed(1)} ms`);
  assert.ok(elapsed < 2500, 'Near-limit scene exceeded the 2.5 s end-to-end budget');
});
