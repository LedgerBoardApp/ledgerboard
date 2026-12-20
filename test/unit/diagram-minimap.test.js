'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { checkoutDiagram } = require('../fixtures/diagram-fixtures.js');

const modules = Promise.all([
  import('../../src/webview/diagram-minimap.mjs'),
  import('../../src/webview/diagram-canvas-view.mjs'),
]).then(([minimap, canvas]) => ({ ...minimap, ...canvas }));

test('mini-map geometry caches the visible page as simple rectangles and connector lines', async () => {
  const api = await modules;
  const page = checkoutDiagram().pages.p1;
  page.objects.ink = { kind: 'ink', chunks: [[[0, 100], [20, 120]]] };
  page.objects.hidden = { kind: 'rect', box: [1000, 1000, 100, 100], extensions: { 'app.ledgerboard.layers': 'hidden' } };
  page.objects.missing = { kind: 'line', from: ['missing-node', 'east'], to: [500, 500] };
  page.extensions = { 'app.ledgerboard.layers': [{ id: 'base', name: 'Base' }, { id: 'hidden', name: 'Hidden', hidden: true }] };
  page.order.push('ink', 'hidden', 'missing');
  const map = api.diagramMinimapGeometry(page);
  assert.deepEqual(map.bounds, [0, 0, 400, 120]);
  assert.deepEqual(map.rectangles, [
    { id: 'a', bounds: [0, 0, 140, 60] },
    { id: 'b', bounds: [260, 0, 400, 60] },
    { id: 'ink', bounds: [0, 100, 20, 120] },
  ]);
  assert.deepEqual(map.lines, [{ id: 'e', points: [[140, 30], [260, 30]] }]);
  assert.equal(api.diagramMinimapGeometry(page), map);
  assert.notEqual(api.diagramMinimapGeometry({ ...page }), map);
  assert.deepEqual(api.diagramMinimapGeometry({ objects: {}, order: [] }).bounds, [0, 0, 1, 1]);
  assert.deepEqual(api.diagramMinimapGeometry(null).rectangles, []);
});

test('mini-map projection maps clicks, the visible rectangle and keyboard pans in world coordinates', async () => {
  const api = await modules;
  const projection = api.diagramMinimapProjection([100, 200, 500, 400], 168, 112, 8);
  assert.deepEqual(projection, { x: 8, y: 18, scale: 0.38, width: 168, height: 112, world: [100, 200] });
  assert.deepEqual(api.diagramMinimapPoint(projection, [8, 18]), [100, 200]);
  assert.deepEqual(api.diagramMinimapPoint(projection, [160, 94]), [500, 400]);
  assert.deepEqual(api.diagramMinimapRect(projection, [100, 200, 500, 400]), [8, 18, 152, 76]);
  const view = { x: 120, y: 220, zoom: 2 };
  const visible = api.canvasVisibleBounds(view, 800, 600);
  assert.deepEqual(api.diagramMinimapRect(projection, visible), [15.6, 25.6, 152, 114]);
  assert.deepEqual(api.diagramMinimapCenter(view, projection, [84, 56], 800, 600), { x: 100, y: 150, zoom: 2 });
  assert.deepEqual(api.diagramMinimapDrag(view, projection, [20, 30], [39, 49]), { x: 170, y: 270, zoom: 2 });
  assert.deepEqual(api.diagramMinimapNudge(view, 'ArrowRight'), { x: 144, y: 220, zoom: 2 });
  assert.deepEqual(api.diagramMinimapNudge(view, 'ArrowUp', true), { x: 120, y: 100, zoom: 2 });
  assert.deepEqual(api.diagramMinimapNudge(view, 'Enter'), view);
  assert.equal(api.diagramMinimapProjection(null, 0, 0), null);
  assert.equal(api.diagramMinimapProjection([0, 0, 1, 1], 0, 100), null);
  assert.deepEqual(api.diagramMinimapProjection([0, 0, 1, 1], 20, 20, 100), { x: 5, y: 5, scale: 10, width: 20, height: 20, world: [0, 0] });
});
