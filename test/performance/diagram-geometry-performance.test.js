const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const test = require('node:test');
const { largeDrawing } = require('../fixtures/diagram-fixtures.js');

const routing = import('../../src/webview/diagram-routing.mjs');

// The Studio runs these queries on every pointer event, so a regression shows up as a stuttering
// drag long before it shows up anywhere else. Budgets are many times the measured cost so slow or
// shared CI machines stay green while a change in complexity (for example quadratic routing) still
// fails; the diagnostics report the real timings.
function fastest(prepare, run, repeat = 3) {
  let best = Infinity;
  let result;
  for (let index = 0; index < repeat; index++) {
    const input = prepare();
    const start = performance.now();
    result = run(input);
    best = Math.min(best, performance.now() - start);
  }
  return { result, ms: best };
}

// 500 shapes, 499 connectors and one stroke: a 1,000-object page. Each row wraps with a connector
// that crosses the whole page, the hardest case for obstacle-avoiding elbow routes.
function thousandObjects(routingStyle) {
  const drawing = largeDrawing(500, { inkStrokes: 1, inkPoints: 200 });
  const page = drawing.pages.p1;
  assert.equal(page.order.length, 1000);
  if (routingStyle) {
    for (const object of Object.values(page.objects)) {
      if (object.kind === 'arrow') object.style = { routing: routingStyle };
    }
  }
  return page;
}

for (const [style, budget] of [['straight', 250], ['elbow', 2000], ['curve', 500]]) {
  test(`${style} connector geometry for a 1,000-object page stays within budget`, async t => {
    const { connectorGeometry } = await routing;
    const connectors = Array.from({ length: 499 }, (_, index) => `e${index + 1}`);
    const { result, ms } = fastest(() => thousandObjects(style), page => connectors.map(id => connectorGeometry(page, id)));
    assert.ok(result.every(geometry => geometry?.routing === style && geometry.points.length >= 2));
    const fallbacks = result.filter(geometry => geometry.fallback).length;
    t.diagnostic(`${style}: 499 connectors in ${ms.toFixed(1)} ms, ${fallbacks} fell back to a direct route`);
    assert.ok(ms < budget, `${style} routing exceeded ${budget} ms`);
  });
}

test('hit testing, marquee selection and snapping on a 1,000-object page stay within budget', async t => {
  const { connectorGeometry, hitTest, marqueeSelect, snapMove, snapResize } = await routing;
  const probes = Array.from({ length: 1000 }, (_, index) => [index * 37 % 18000, index * 53 % 600]);
  const hits = fastest(() => thousandObjects('elbow'), page => probes.map(point => hitTest(page, point)));
  assert.ok(hits.result.filter(Boolean).length > 100, 'most probes land on a shape or connector');

  const page = thousandObjects('elbow');
  for (let index = 1; index < 500; index++) connectorGeometry(page, `e${index}`);
  const warm = fastest(() => page, current => probes.map(point => hitTest(current, point, { groups: true })));
  const marquee = fastest(() => page, current => marqueeSelect(current, [0, 0, 9000, 300], 'intersect'));
  assert.ok(marquee.result.includes('n0') && marquee.result.includes('e1'));
  const drags = Array.from({ length: 200 }, (_, index) => [index * 7 - 700, (index % 13) - 6]);
  const moves = fastest(() => page, current => drags.map(delta => snapMove(current, ['n150'], delta, { grid: 10 })));
  assert.ok(moves.result.every(snap => Number.isFinite(snap.dx) && Number.isFinite(snap.dy)));
  const resizes = fastest(() => page, current => drags.map(([dx]) => snapResize(current, ['n150'], [900, 120, 140 + dx / 10, 60], 'e')));
  assert.equal(resizes.result.length, 200);

  t.diagnostic(`1,000 hit tests: ${hits.ms.toFixed(1)} ms cold, ${warm.ms.toFixed(1)} ms with routes cached`);
  t.diagnostic(`marquee ${marquee.ms.toFixed(1)} ms, 200 snapped moves ${moves.ms.toFixed(1)} ms, 200 snapped resizes ${resizes.ms.toFixed(1)} ms`);
  assert.ok(hits.ms < 2500, 'cold hit testing exceeded 2.5 s');
  assert.ok(warm.ms < 500, '1,000 warm hit tests exceeded 500 ms');
  assert.ok(marquee.ms < 200, 'marquee selection exceeded 200 ms');
  assert.ok(moves.ms < 1000, '200 snapped moves exceeded 1 s');
  assert.ok(resizes.ms < 1000, '200 snapped resizes exceeded 1 s');
});

test('finding a free spot on a 1,000-object page stays within budget', async t => {
  const { connectorGeometry, findFreeSpot } = await routing;
  const page = thousandObjects('elbow');
  for (let index = 1; index < 500; index++) connectorGeometry(page, `e${index}`);
  const centres = Array.from({ length: 20 }, (_, index) => [index * 911 % 18000, index * 67 % 600]);
  const spots = fastest(() => page, current => centres.map(near => findFreeSpot(current, [140, 60], { near })));
  assert.equal(spots.result.length, 20);
  for (const box of spots.result) {
    const centre = [box[0] + 70, box[1] + 30];
    assert.equal(findFreeSpot(page, [140, 60], { near: centre }).join(), box.join(), 'a returned spot is itself free');
  }
  t.diagnostic(`20 free-spot searches: ${spots.ms.toFixed(1)} ms`);
  assert.ok(spots.ms < 2000, '20 free-spot searches exceeded 2 s');
});
