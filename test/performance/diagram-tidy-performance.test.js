const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const test = require('node:test');
const { largeDrawing } = require('../fixtures/diagram-fixtures.js');

test('tidy and connector cleanup stay within budget on a 1,999-object page', async t => {
  const { tidyEdit, cleanConnectorsEdit } = await import('../../src/webview/diagram-edits.mjs');
  const document = largeDrawing(1000);
  assert.equal(document.pages.p1.order.length, 1999);
  const start = performance.now();
  const tidy = tidyEdit(document, 'p1', [], { snap: true, gridSize: 20 });
  const tidied = performance.now() - start;
  assert.deepEqual(tidy.operations, []);
  const next = performance.now();
  const clean = cleanConnectorsEdit(document, 'p1', []);
  const cleaned = performance.now() - next;
  assert.deepEqual(clean.operations, []);
  t.diagnostic(`1,999-object tidy: ${tidied.toFixed(1)} ms; connector cleanup: ${cleaned.toFixed(1)} ms`);
  assert.ok(tidied < 1500, 'Tidy exceeded its 1.5 s budget');
  assert.ok(cleaned < 1500, 'Connector cleanup exceeded its 1.5 s budget');
});
