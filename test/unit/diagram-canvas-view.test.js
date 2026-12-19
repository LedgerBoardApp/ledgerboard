'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const modules = import('../../src/webview/diagram-canvas-view.mjs');

const close = (actual, expected, epsilon = 1e-9) => assert.ok(Math.abs(actual - expected) < epsilon, `${actual} ≈ ${expected}`);

test('canvas views convert between screen and world points and normalise bad input', async () => {
  const { canvasNormalView, canvasToScreen, canvasToWorld } = await modules;
  const view = { x: 100, y: -50, zoom: 2 };
  assert.deepEqual(canvasToWorld(view, [40, 20]), [120, -40]);
  assert.deepEqual(canvasToScreen(view, [120, -40]), [40, 20]);
  assert.deepEqual(canvasNormalView({ x: 5, y: Number.NaN, zoom: 99 }), { x: 5, y: 0, zoom: 4 });
  assert.deepEqual(canvasNormalView(undefined), { x: 0, y: 0, zoom: 1 });
});

test('zooming around a point keeps that point under the cursor and steps through the zoom stops', async () => {
  const { canvasStepZoom, canvasToWorld, canvasZoomAt, canvasZoomStops } = await modules;
  const view = { x: 10, y: 20, zoom: 1 };
  const next = canvasZoomAt(view, 2, [200, 100]);
  assert.equal(next.zoom, 2);
  assert.deepEqual(canvasToWorld(next, [200, 100]), canvasToWorld(view, [200, 100]));
  assert.equal(canvasZoomAt(view, 50, [0, 0]).zoom, 4);
  assert.equal(canvasStepZoom(1, 1), 1.1);
  assert.equal(canvasStepZoom(1, -1), 0.9);
  assert.equal(canvasStepZoom(1.05, -1), 1);
  assert.equal(canvasStepZoom(4, 1), 4);
  assert.equal(canvasStepZoom(0.1, -1), 0.1);
  assert.equal(canvasZoomStops[0], 0.1);
  assert.equal(canvasZoomStops.at(-1), 4);
});

test('panning, wheel deltas and wheel zoom follow the pointer and stay in range', async () => {
  const { canvasPan, canvasWheelPixels, canvasWheelZoom } = await modules;
  assert.deepEqual(canvasPan({ x: 0, y: 0, zoom: 2 }, 20, -10), { x: -10, y: 5, zoom: 2 });
  assert.deepEqual(canvasWheelPixels({ deltaX: 1, deltaY: 2, deltaMode: 0 }), [1, 2]);
  assert.deepEqual(canvasWheelPixels({ deltaX: 1, deltaY: 2, deltaMode: 1 }), [16, 32]);
  assert.deepEqual(canvasWheelPixels({ deltaY: 1, deltaMode: 2 }, 500), [0, 500]);
  assert.deepEqual(canvasWheelPixels({}), [0, 0]);
  assert.ok(canvasWheelZoom(1, -100) > 1.3);
  assert.ok(canvasWheelZoom(1, 100) < 0.8);
  close(canvasWheelZoom(1, -4), Math.exp(0.024));
  assert.equal(canvasWheelZoom(1, Number.NaN), 1);
  assert.equal(canvasWheelZoom(4, -100), 4);
  assert.equal(canvasWheelZoom(0.1, 100), 0.1);
});

test('a pinch scales with the finger distance and pans with the midpoint', async () => {
  const { canvasPinchView, canvasToWorld } = await modules;
  const start = { x: 0, y: 0, zoom: 1 };
  const next = canvasPinchView(start, [[100, 100], [200, 100]], [[50, 120], [250, 120]]);
  assert.equal(next.zoom, 2);
  assert.deepEqual(canvasToWorld(next, [150, 120]), [150, 100]);
  assert.equal(canvasPinchView(start, [[10, 10], [10, 10]], [[0, 0], [50, 50]]).zoom, 1);
});

test('fitting centres the content with padding, caps the zoom and copes with empty pages', async () => {
  const { canvasFitView, canvasToScreen } = await modules;
  const fit = canvasFitView([0, 0, 1000, 500], 800, 600, { padding: 50 });
  close(fit.zoom, 0.7);
  const [cx, cy] = canvasToScreen(fit, [500, 250]);
  close(cx, 400);
  close(cy, 300);
  assert.equal(canvasFitView([0, 0, 10, 10], 800, 600).zoom, 1);
  assert.equal(canvasFitView([0, 0, 10, 10], 800, 600, { maxZoom: 2 }).zoom, 2);
  assert.equal(canvasFitView([0, 0, 0, 0], 800, 600, { maxZoom: 8 }).zoom, 4);
  assert.deepEqual(canvasFitView(null, 800, 600), { x: -64, y: -64, zoom: 1 });
  assert.deepEqual(canvasFitView([0, 0, 1, 1], 0, 600, { padding: 10 }), { x: -10, y: -10, zoom: 1 });
  const small = canvasFitView([0, 0, 100, 100], 120, 120, { padding: 64 });
  close(small.zoom, 0.8);
});

test('visible bounds, view equality and zoom labels', async () => {
  const { canvasSameView, canvasVisibleBounds, canvasZoomPercent } = await modules;
  assert.deepEqual(canvasVisibleBounds({ x: 10, y: 20, zoom: 2 }, 200, 100, 20), [0, 10, 120, 80]);
  assert.deepEqual(canvasVisibleBounds({ x: 0, y: 0, zoom: 1 }, 50, 40), [0, 0, 50, 40]);
  assert.equal(canvasSameView({ x: 1, y: 2, zoom: 1 }, { x: 1 + 1e-9, y: 2, zoom: 1 }), true);
  assert.equal(canvasSameView({ x: 1, y: 2, zoom: 1 }, { x: 1, y: 2, zoom: 1.5 }), false);
  assert.equal(canvasSameView({ x: 1, y: 2, zoom: 1 }, { x: 1, y: 3, zoom: 1 }), false);
  assert.equal(canvasSameView({ x: 1, y: 2, zoom: 1 }, { x: 2, y: 2, zoom: 1 }), false);
  assert.equal(canvasSameView(null, { x: 0, y: 0, zoom: 1 }), false);
  assert.equal(canvasZoomPercent(0.333), '33%');
});

test('the cull window keeps a painted margin until the view leaves it or the zoom changes a lot', async () => {
  const { canvasCullWindow } = await modules;
  const options = { margin: 0.5, rezoom: 2 };
  const first = canvasCullWindow({ x: 0, y: 0, zoom: 1 }, 400, 200, null, options);
  assert.deepEqual(first, { bounds: [-200, -200, 600, 400], zoom: 1 });
  // Small pans and zooms reuse the same window, so nothing is repainted.
  assert.equal(canvasCullWindow({ x: 150, y: -150, zoom: 1 }, 400, 200, first, options), first);
  assert.equal(canvasCullWindow({ x: 0, y: 0, zoom: 1.5 }, 400, 200, first, options), first);
  // Leaving the window on any side makes a new one around the view.
  for (const view of [{ x: -250, y: 0 }, { x: 0, y: -250 }, { x: 250, y: 0 }, { x: 0, y: 250 }]) {
    const next = canvasCullWindow({ ...view, zoom: 1 }, 400, 200, first, options);
    assert.notEqual(next, first);
    assert.deepEqual(next.bounds, [view.x - 200, view.y - 200, view.x + 600, view.y + 400]);
  }
  // A big zoom in or out refits the window to the new scale even while it still covers the view.
  const zoomedIn = canvasCullWindow({ x: 0, y: 0, zoom: 2 }, 400, 200, first, options);
  assert.deepEqual(zoomedIn, { bounds: [-100, -100, 300, 200], zoom: 2 });
  const wide = { bounds: [-1e4, -1e4, 1e4, 1e4], zoom: 1 };
  assert.equal(canvasCullWindow({ x: 0, y: 0, zoom: 0.6 }, 400, 200, wide, options), wide);
  assert.notEqual(canvasCullWindow({ x: 0, y: 0, zoom: 0.4 }, 400, 200, wide, options), wide);
  // The defaults keep a margin on every side.
  const [left, top, right, bottom] = canvasCullWindow({ x: 0, y: 0, zoom: 1 }, 400, 200).bounds;
  assert.ok(left < 0 && top < 0 && right > 400 && bottom > 200);
});

test('the zoom lens scales the laid-out drawing as a picture while it stays sharp and painted', async () => {
  const { canvasLens } = await modules;
  const base = { x: 0, y: 0, zoom: 1 };
  // A world point p sits at p * base.zoom in the drawing and must land at (p - view) * view.zoom.
  const lens = canvasLens(base, { x: 50, y: 20, zoom: 2 }, 400, 200);
  assert.deepEqual(lens, { scale: 2, x: -100, y: -40 });
  for (const p of [0, 75, 300]) close(lens.scale * p * base.zoom + lens.x, (p - 50) * 2);
  // The default range stops at 3x larger and half size, where the picture would look soft or the
  // newly exposed world would need many nodes.
  assert.equal(canvasLens(base, { x: 0, y: 0, zoom: 3 }, 400, 200).scale, 3);
  assert.equal(canvasLens(base, { x: 0, y: 0, zoom: 3.5 }, 400, 200), null);
  assert.equal(canvasLens(base, { x: 0, y: 0, zoom: 0.5 }, 400, 200).scale, 0.5);
  assert.equal(canvasLens(base, { x: 0, y: 0, zoom: 0.4 }, 400, 200), null);
  assert.equal(canvasLens(base, { x: 0, y: 0, zoom: Number.NaN }, 400, 200), null);
  assert.equal(canvasLens(base, { x: 0, y: 0, zoom: 3.5 }, 400, 200, null, { min: 0.25, max: 4 }).scale, 3.5);
  assert.equal(canvasLens(base, { x: 0, y: 0, zoom: 0.3 }, 400, 200, null, { min: 0.25, max: 4 }).scale, 0.3);
  // The view must stay inside the bounds the drawing has nodes for.
  const painted = [-100, -100, 500, 300];
  assert.deepEqual(canvasLens(base, { x: 0, y: 0, zoom: 1 }, 400, 200, painted), { scale: 1, x: 0, y: 0 });
  for (const view of [{ x: -150, y: 0 }, { x: 0, y: -150 }, { x: 150, y: 0 }, { x: 0, y: 150 }]) {
    assert.equal(canvasLens(base, { ...view, zoom: 1 }, 400, 200, painted), null);
  }
});

test('the zoom lens lays a drawing out again sooner when the layout is cheap', async () => {
  const { canvasLensMax } = await modules;
  // A few readable shapes are laid out after a small zoom step, so their text stays sharp.
  for (const nodes of [0, 40, 300]) assert.equal(canvasLensMax(nodes), 1.25);
  // Many small shapes cost whole frames to lay out, so their picture may grow up to 3 times.
  for (const nodes of [301, 1999, Number.POSITIVE_INFINITY, Number.NaN]) assert.equal(canvasLensMax(nodes), 3);
  assert.equal(canvasLensMax(100, { cheap: 100, sharp: 1.5, max: 4 }), 1.5);
  assert.equal(canvasLensMax(101, { cheap: 100, sharp: 1.5, max: 4 }), 4);
});

test('the dot grid doubles its spacing when zoomed out and tracks the pan offset', async () => {
  const { canvasGrid } = await modules;
  assert.deepEqual(canvasGrid({ x: 0, y: 0, zoom: 1 }), { spacing: 20, world: 20, offset: [0, 0], radius: 1 });
  const far = canvasGrid({ x: 0, y: 0, zoom: 0.25 }, 20);
  assert.equal(far.world, 80);
  assert.equal(far.spacing, 20);
  const near = canvasGrid({ x: 5, y: -5, zoom: 2 }, 20);
  assert.deepEqual(near.offset, [30, 10]);
  assert.equal(near.radius, 1.25);
  assert.equal(canvasGrid({ x: 0, y: 0, zoom: 1 }, 0).world, 20);
  assert.equal(canvasGrid({ x: 0, y: 0, zoom: 1 }, 5, { minSpacing: 18 }).world, 20);
});

test('view animation eases out and interpolates the zoom geometrically', async () => {
  const { canvasEase, canvasLerpView } = await modules;
  assert.equal(canvasEase(-1), 0);
  assert.equal(canvasEase(2), 1);
  close(canvasEase(0.5), 0.875);
  const from = { x: 0, y: 0, zoom: 1 };
  const to = { x: 100, y: 100, zoom: 4 };
  assert.deepEqual(canvasLerpView(from, to, 0, 200, 100), from);
  const end = canvasLerpView(from, to, 1, 200, 100);
  close(end.x, 100);
  close(end.y, 100);
  close(end.zoom, 4);
  close(canvasLerpView(from, to, 0.5, 200, 100).zoom, 2);
});
