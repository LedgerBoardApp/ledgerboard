const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const test = require('node:test');
const { largeDrawing } = require('../fixtures/diagram-fixtures.js');

function fastest(run) {
  let best = Infinity;
  for (let attempt = 0; attempt < 3; attempt++) {
    const start = performance.now();
    run();
    best = Math.min(best, performance.now() - start);
  }
  return best;
}

test('a 1,999-object mini-map simplifies once and reuses the cached page for every frame', async t => {
  const { diagramMinimapGeometry } = await import('../../src/webview/diagram-minimap.mjs');
  const document = largeDrawing(1000);
  const page = document.pages.p1;
  assert.equal(page.order.length, 1999);
  const cold = fastest(() => diagramMinimapGeometry({ ...page }));
  const map = diagramMinimapGeometry(page);
  assert.equal(map.rectangles.length, 1000);
  assert.equal(map.lines.length, 999);
  const cached = fastest(() => {
    for (let frame = 0; frame < 1000; frame++) assert.equal(diagramMinimapGeometry(page), map);
  });
  t.diagnostic(`1,999-object mini-map: ${cold.toFixed(1)} ms cold; 1,000 cached frames: ${cached.toFixed(1)} ms`);
  assert.ok(cold < 500, 'A 1,999-object mini-map exceeded its 500 ms initial budget');
  assert.ok(cached < 100, '1,000 cached mini-map frames exceeded their 100 ms budget');
});

test('find across a near-limit page stays bounded and reuses its outline index', async t => {
  const { diagramFindMatches } = await import('../../src/webview/diagram-find.mjs');
  const document = largeDrawing(1000);
  const cold = fastest(() => diagramFindMatches({ ...document, pages: { p1: { ...document.pages.p1 } } }, 'Step'));
  const matches = diagramFindMatches(document, 'Step');
  assert.equal(matches.matches.length, 1000);
  const cached = fastest(() => {
    for (let query = 0; query < 20; query++) assert.ok(diagramFindMatches(document, `Step ${query}`).matches.length);
  });
  t.diagnostic(`1,999-object find: ${cold.toFixed(1)} ms cold; 20 cached queries: ${cached.toFixed(1)} ms`);
  assert.ok(cold < 500, 'A 1,999-object find exceeded its 500 ms initial budget');
  assert.ok(cached < 100, '20 cached find queries exceeded their 100 ms budget');
});
