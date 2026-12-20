const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const test = require('node:test');
const { largeDrawing } = require('../fixtures/diagram-fixtures.js');

test('the 1,999-object fixture lays out and round-trips one undo transaction within budget', async t => {
  const [{ layoutEdit, createHistory, commitEdit, undoEdit }, { writeDiagram }] = await Promise.all([
    import('../../src/webview/diagram-edits.mjs'),
    import('../../src/webview/diagram-codec.mjs'),
  ]);
  const document = largeDrawing(1000);
  assert.equal(document.pages.p1.order.length, 1999);
  const before = writeDiagram(document);
  const start = performance.now();
  const edit = layoutEdit(document, 'p1', []);
  const layout = performance.now() - start;
  assert.equal(edit.operations.length, 1998);
  assert.equal(edit.moved, 999);
  assert.ok(edit.operations.every(operation => operation.op === 'putObject'));
  const history = createHistory();
  const next = commitEdit(history, document, edit.operations);
  assert.equal(history.undo.length, 1);
  assert.ok(next.pages.p1.objects.n999.box[1] + 60 <= 100000);
  assert.equal(writeDiagram(undoEdit(history, next)), before);
  const total = performance.now() - start;
  t.diagnostic(`1,999-object layout: ${layout.toFixed(1)} ms; layout, commit and undo: ${total.toFixed(1)} ms`);
  assert.ok(layout < 500, 'The 1,999-object layout exceeded its 500 ms budget');
  assert.ok(total < 1000, 'The 1,999-object layout and undo exceeded their 1 s budget');
});

test('global rank hints lay out 1,000 disconnected shapes without exceeding the coordinate budget', async t => {
  const { layoutEdit } = await import('../../src/webview/diagram-edits.mjs');
  const { applyTransaction } = await import('../../src/webview/diagram-transaction.mjs');
  const document = largeDrawing(1000);
  const page = document.pages.p1;
  page.order = page.order.filter(id => !id.startsWith('e'));
  for (const id of Object.keys(page.objects)) if (id.startsWith('e')) delete page.objects[id];
  assert.equal(page.order.length, 1000);
  const start = performance.now();
  const edit = layoutEdit(document, 'p1', [], { direction: 'right', rank: { n0: 0, n999: 99 } });
  const elapsed = performance.now() - start;
  const result = applyTransaction(document, edit.operations).document.pages.p1;
  assert.equal(edit.moved, 999);
  assert.ok(result.objects.n999.box[0] > result.objects.n0.box[0]);
  assert.ok(Object.values(result.objects).every(object => object.box[0] + object.box[2] <= 100000
    && object.box[1] + object.box[3] <= 100000));
  t.diagnostic(`1,000 disconnected shapes with global rank hints: ${elapsed.toFixed(1)} ms`);
  assert.ok(elapsed < 750, 'Global rank hints exceeded their 750 ms budget');
});
