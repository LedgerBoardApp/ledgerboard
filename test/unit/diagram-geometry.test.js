const assert = require('node:assert/strict');
const test = require('node:test');

const modules = Promise.all([
  import('../../src/webview/diagram-geometry.mjs'),
  import('../../src/webview/diagram-packs.mjs'),
  import('../../src/webview/diagram-pack-basic.mjs'),
]);

async function load() {
  return Object.assign({}, ...await modules);
}

// A concave cup that opens to the east, so rays from its centre cross the outline twice to the west
// and never to the east.
const cupPack = {
  format: 1, id: 'geotest', name: 'Geometry test', version: '1.0.0', license: 'MIT', origin: 'Test fixture',
  categories: [{ id: 'test', name: 'Test' }],
  shapes: [{
    id: 'cup', name: 'Cup', category: 'test', size: [100, 100], keywords: ['cup'],
    geometry: [{
      d: [['M', 0, 0], ['L', 'w', 0], ['L', 'w', 'h*0.3'], ['L', 'w*0.3', 'h*0.3'], ['L', 'w*0.3', 'h*0.7'],
        ['L', 'w', 'h*0.7'], ['L', 'w', 'h'], ['L', 0, 'h'], ['Z']],
    }],
    ports: [{ id: 'tip', x: 'w/2', y: 0, dir: 'north' }, { id: 'lip', x: 'w', y: 'h*0.3', dir: 'east' }],
  }],
};

async function withCup(run) {
  const api = await load();
  api.registerPack(cupPack);
  try {
    return await run(api);
  } finally {
    api.unregisterPack('geotest');
  }
}

function near(actual, expected, message) {
  assert.equal(actual.length, expected.length, message);
  actual.forEach((value, index) => assert.ok(Math.abs(value - expected[index]) < 1e-6, `${message}: ${actual} != ${expected}`));
}

const rect = (box, extra = {}) => ({ kind: 'rect', box, ...extra });

test('primitives round coordinates, classify objects and normalise boxes', async () => {
  const api = await load();
  assert.equal(api.roundUnits(1.234), 1.23);
  assert.ok(Object.is(api.roundUnits(-0.001), 0));
  assert.equal(api.roundUnits('x'), 0);
  assert.equal(api.roundUnits(1e9), 100000);
  assert.equal(api.isNode({ kind: 'shape' }), true);
  assert.equal(api.isNode({ kind: 'text' }), true);
  assert.equal(api.isNode({ kind: 'arrow' }), false);
  assert.equal(api.isNode(undefined), false);
  assert.equal(api.isConnector({ kind: 'line' }), true);
  assert.equal(api.isConnector({ kind: 'rect' }), false);
  assert.deepEqual(api.normalizeBox([10, 20, -30, -40]), [-20, -20, 30, 40]);
  assert.deepEqual(api.normalizeBox([99990, 0, 50, 0]), [99950, 0, 50, 1]);
  assert.deepEqual(api.boxCenter([0, 0, 10, 20]), [5, 10]);
});

test('rotation helpers turn clockwise about the box centre and normalise angles', async () => {
  const api = await load();
  const node = rect([0, 0, 100, 50], { rotation: 90 });
  assert.equal(api.objectRotation(node), 90);
  assert.equal(api.objectRotation(rect([0, 0, 1, 1], { rotation: 'x' })), 0);
  assert.equal(api.objectRotation({ kind: 'arrow', rotation: 45 }), 0);
  assert.equal(api.normalizeAngle(-90), 270);
  assert.equal(api.normalizeAngle(720), 0);
  assert.equal(api.normalizeAngle(359.999), 0);
  assert.equal(api.normalizeAngle('east'), 0);
  assert.deepEqual(api.rotatePoint([3, 4], [0, 0], 0), [3, 4]);
  near(api.rotatePoint([10, 0], [0, 0], 90), [0, 10], 'quarter turn');
  near(api.localToWorld(node, [100, 25]), [50, 75], 'east midpoint of a quarter-turned box');
  near(api.worldToLocal(node, [50, 75]), [100, 25], 'inverse mapping');
});

test('outlines follow each kind, corner radius, rotation and registered pack geometry', async () => {
  await withCup(async api => {
    assert.deepEqual(api.nodeOutline(rect([0, 0, 100, 50])), [[0, 0], [100, 0], [100, 50], [0, 50]]);
    assert.deepEqual(api.nodeOutline({ kind: 'diamond', box: [0, 0, 100, 50] }), [[50, 0], [100, 25], [50, 50], [0, 25]]);
    const ellipse = api.nodeOutline({ kind: 'ellipse', box: [0, 0, 100, 50], style: { cornerRadius: 9 } });
    assert.equal(ellipse.length, 32);
    for (const [x, y] of ellipse) assert.ok(Math.abs(((x - 50) / 50) ** 2 + ((y - 25) / 25) ** 2 - 1) < 1e-9);
    const rounded = api.nodeOutline({ kind: 'roundedRect', box: [0, 0, 100, 50] });
    assert.equal(rounded.length, 20);
    near(rounded[0], [88, 0], 'default radius is min(12, w/4, h/4)');
    near(api.nodeOutline(rect([0, 0, 100, 50], { style: { cornerRadius: 100 } }))[0], [75, 0], 'radius clamps to half the side');
    assert.equal(api.nodeOutline(rect([0, 0, 100, 50], { style: { cornerRadius: 0 } })).length, 4);
    const turned = rect([0, 0, 100, 50], { rotation: 90 });
    near(api.nodeBounds(turned), [25, -25, 75, 75], 'rotated bounds');
    assert.deepEqual(api.nodeBounds(rect([1, 2, 3, 4])), [1, 2, 4, 6]);

    const cup = { kind: 'shape', shape: 'geotest.cup', box: [0, 0, 100, 100] };
    assert.equal(api.nodeOutline(cup).length, 8);
    assert.equal(api.nodeOutline(cup), api.nodeOutline(cup), 'outlines are cached per object');
    const missing = { kind: 'shape', shape: 'nowhere.shape', box: [0, 0, 10, 10] };
    assert.deepEqual(api.nodeOutline(missing), [[0, 0], [10, 0], [10, 10], [0, 10]], 'unknown shapes fall back to their box');
    const late = { kind: 'shape', shape: 'geotest.cup', box: [0, 0, 100, 100] };
    api.unregisterPack('geotest');
    assert.equal(api.nodeOutline(late).length, 4);
    api.registerPack(cupPack);
    assert.equal(api.nodeOutline(late).length, 8, 'a cached outline is rebuilt once its pack is registered');
    const moved = rect([0, 0, 10, 10]);
    api.nodeOutline(moved);
    moved.box = [5, 5, 10, 10];
    assert.deepEqual(api.nodeOutline(moved)[0], [5, 5], 'the cache key covers the box');
  });
});

test('ports, facing sides and perimeter points respect rotation and concave pack outlines', async () => {
  await withCup(async api => {
    const box = rect([0, 0, 100, 50]);
    assert.deepEqual(api.nodePorts(box), [
      { id: 'north', x: 50, y: 0, dx: 0, dy: -1 }, { id: 'east', x: 100, y: 25, dx: 1, dy: 0 },
      { id: 'south', x: 50, y: 50, dx: 0, dy: 1 }, { id: 'west', x: 0, y: 25, dx: -1, dy: 0 },
    ]);
    assert.deepEqual(api.nodePorts(rect([0, 0, 100, 50], { rotation: 90 }))[0], { id: 'north', x: 75, y: 25, dx: 1, dy: 0 });
    const cup = { kind: 'shape', shape: 'geotest.cup', box: [0, 0, 100, 100] };
    assert.deepEqual(api.nodePorts(cup).map(({ id, x, y }) => [id, x, y]),
      [['north', 50, 0], ['east', 100, 30], ['south', 50, 100], ['west', 0, 50], ['tip', 50, 0], ['lip', 100, 30]]);

    assert.equal(api.facingSide(box, [200, 25]), 'east');
    assert.equal(api.facingSide(box, [50, -100]), 'north');
    assert.equal(api.facingSide(box, [-100, 30]), 'west');
    assert.equal(api.facingSide(box, [50, 200]), 'south');
    assert.equal(api.facingSide(rect([0, 0, 100, 50], { rotation: 90 }), [50, 200]), 'east', 'the east side of a quarter turn faces down');

    assert.deepEqual(api.perimeterPoint(box, [200, 25]), [100, 25]);
    assert.deepEqual(api.perimeterPoint(box, [50, -100]), [50, 0]);
    assert.deepEqual(api.perimeterPoint(box, [50, 25]), [50, 25]);
    assert.deepEqual(api.perimeterPoint({ kind: 'diamond', box: [0, 0, 100, 100] }, [100, 100]), [75, 75]);
    assert.deepEqual(api.perimeterPoint(cup, [-100, 50]), [0, 50], 'the farthest crossing wins on concave outlines');
    assert.deepEqual(api.perimeterPoint(cup, [200, 50]), [50, 50], 'no crossing keeps the centre');
  });
});

test('anchors, nearest ports and node endpoints resolve every port form', async () => {
  await withCup(async api => {
    const box = rect([0, 0, 100, 50]);
    assert.deepEqual(api.anchorPoint(box, [0.25, 1]), [25, 50]);
    assert.deepEqual(api.anchorFor(box, [25, 50]), [0.25, 1]);
    assert.deepEqual(api.anchorFor(box, [-50, 200]), [0, 1]);
    assert.deepEqual(api.anchorFor(box, [100 / 3, 0]), [0.333, 0]);
    const nearest = api.nearestPort(box, [95, 30]);
    assert.equal(nearest.id, 'east');
    assert.equal(nearest.distance, Math.hypot(5, 5));
    assert.equal(api.nearestPort(box, [95, 30], 2), null);

    assert.deepEqual(api.nodeEndpoint(box, [0.25, 1]), { x: 25, y: 50, dx: 0, dy: 1 });
    assert.deepEqual(api.nodeEndpoint(box, [0, 0]), { x: 0, y: 0, dx: 0, dy: -1 });
    assert.deepEqual(api.nodeEndpoint(box, 'auto', [200, 25]), { x: 100, y: 25, dx: 1, dy: 0 });
    assert.deepEqual(api.nodeEndpoint(box, 'auto'), { x: 50, y: 25, dx: 0, dy: -1 });
    assert.deepEqual(api.nodeEndpoint(box, 'east'), { x: 100, y: 25, dx: 1, dy: 0 });
    assert.deepEqual(api.nodeEndpoint(box, 'center', [50, -100]), { x: 50, y: 25, dx: 0, dy: -1 });
    assert.deepEqual(api.nodeEndpoint(box, 'center'), { x: 50, y: 25, dx: 1, dy: 0 });
    assert.deepEqual(api.nodeEndpoint(box, 'unknown'), { x: 50, y: 25, dx: 1, dy: 0 });
    const turned = api.nodeEndpoint(rect([0, 0, 100, 50], { rotation: 90 }), 'east');
    assert.deepEqual([turned.x, turned.y, turned.dx, turned.dy], [50, 75, 0, 1]);
    assert.deepEqual(api.nodeEndpoint({ kind: 'shape', shape: 'geotest.cup', box: [0, 0, 100, 100] }, 'tip'), { x: 50, y: 0, dx: 0, dy: -1 });

    const page = { objects: { a: box, b: rect([300, 0, 100, 50]), e: { kind: 'arrow', from: ['a', 'east'], to: ['b', 'west'] } } };
    assert.deepEqual(api.endpointPosition(page, [5, 6]), { x: 5, y: 6, dx: 0, dy: 0 });
    assert.equal(api.endpointPosition(page, ['gone', 'east']), null);
    assert.equal(api.endpointPosition(page, ['e', 'east']), null);
    assert.deepEqual(api.endpointPosition(page, ['a', 'auto'], [50, 200]), { x: 50, y: 50, dx: 0, dy: 1 });
    assert.deepEqual(api.endpointPosition(page, ['a', 'auto'], ['b', 'west']), { x: 100, y: 25, dx: 1, dy: 0 }, 'another end orients toward its node');
    assert.deepEqual(api.endpointPosition(page, ['a', 'auto'], ['gone', 'west']), { x: 50, y: 25, dx: 0, dy: -1 });

    const end = [5, 6];
    assert.equal(api.endPoint(page.objects, end), end);
    assert.deepEqual(api.endPoint(page.objects, ['b', 'west']), [300, 25]);
    assert.equal(api.endPoint(page.objects, ['gone', 'west']), null);
    assert.deepEqual(api.portPoint([0, 0, 100, 50], 'south'), [50, 50]);
    assert.deepEqual(api.portPoint([0, 0, 100, 50], 'center'), [50, 25]);
    assert.deepEqual(api.portPoint(box, 'east'), [100, 25]);
    assert.equal(api.facingPort([0, 0, 100, 50], [50, -10]), 'north');
  });
});

test('automatic service ends follow the icon ports while classic ends keep their perimeter', async () => {
  const api = await load();
  const service = { kind: 'shape', shape: 'services.container', box: [0, 0, 112, 104] };
  const target = { kind: 'shape', shape: 'services.database', box: [320, 0, 112, 104] };
  assert.deepEqual(api.nodeEndpoint(service, 'auto', [376, 32]), { x: 92, y: 32, dx: 1, dy: 0 });
  assert.deepEqual(api.nodeEndpoint(target, 'auto', [56, 32]), { x: 340, y: 32, dx: -1, dy: 0 });
  assert.deepEqual(api.nodeEndpoint(service, 'auto', [56, -100]), { x: 56, y: 0, dx: 0, dy: -1 });
  assert.deepEqual(api.nodeEndpoint(service, 'auto', [56, 200]), { x: 56, y: 104, dx: 0, dy: 1 });
  assert.deepEqual(api.nodeEndpoint(rect([0, 0, 112, 104]), 'auto', [376, 32]), { x: 112, y: 48.5, dx: 1, dy: 0 });
});

test('bounds and view fitting cover empty, nested and oversized content', async () => {
  const api = await load();
  assert.equal(api.pointsBounds([]), null);
  assert.deepEqual(api.pointsBounds([[1, 2], [-3, 5]]), [-3, 2, 1, 5]);
  assert.deepEqual(api.unionBounds([null, [0, 0, 1, 1], [-1, 2, 0, 3]]), [-1, 0, 1, 3]);
  assert.equal(api.unionBounds([]), null);
  assert.equal(api.unionBounds([null]), null);
  assert.deepEqual(api.boundsBox([1, 2, 4, 6]), [1, 2, 3, 4]);
  assert.deepEqual(api.boxBounds([1, 2, 3, 4]), [1, 2, 4, 6]);
  assert.equal(api.containsBounds([0, 0, 10, 10], [1, 1, 9, 9]), true);
  assert.equal(api.containsBounds([0, 0, 10, 10], [1, 1, 11, 9]), false);
  assert.equal(api.clampZoom(Number.NaN), 1);
  assert.equal(api.clampZoom(10), 4);
  assert.equal(api.clampZoom(0.01), 0.1);
  assert.deepEqual(api.fitView(null, 100, 100), { x: -40, y: -40, zoom: 1 });
  assert.deepEqual(api.fitView([0, 0, 100, 100], 0, 10), { x: -40, y: -40, zoom: 1 });
  assert.deepEqual(api.fitView([0, 0, 100, 100], 400, 300), { x: -150, y: -100, zoom: 1 });
  assert.deepEqual(api.fitView([0, 0, 1000, 100], 580, 300), { x: -80, y: -250, zoom: 0.5 });
});

test('hit primitives measure polygons, segments and node outlines', async () => {
  const api = await load();
  const square = [[0, 0], [10, 0], [10, 10], [0, 10]];
  assert.equal(api.pointInPolygon([5, 5], square), true);
  assert.equal(api.pointInPolygon([15, 5], square), false);
  assert.equal(api.distanceToSegment([3, 4], [0, 0], [0, 0]), 5);
  assert.equal(api.distanceToSegment([5, 3], [0, 0], [10, 0]), 3);
  assert.equal(api.distanceToPolyline([3, 4], [[0, 0]]), 5);
  assert.equal(api.distanceToPolyline([-1, 5], square), Math.hypot(1, 5), 'open polylines skip the closing edge');
  assert.equal(api.distanceToPolyline([-1, 5], square, true), 1);

  const filled = rect([0, 0, 100, 50]);
  assert.equal(api.hitNode(filled, [50, 25]), true);
  assert.equal(api.hitNode(filled, [500, 25]), false);
  const hollow = rect([0, 0, 100, 50], { style: { fill: 'none', strokeWidth: 4 } });
  assert.equal(api.hitNode(hollow, [50, 25]), false, 'unfilled shapes are hit on their stroke only');
  assert.equal(api.hitNode(hollow, [101.5, 25]), true, 'half the stroke width counts');
  assert.equal(api.hitNode(hollow, [104, 25], 2), true);
  assert.equal(api.hitNode({ ...hollow, text: 'Label' }, [50, 25]), true, 'a label fills the shape for hit testing');
  assert.equal(api.hitNode({ kind: 'text', box: [0, 0, 100, 50], style: { fill: 'none' } }, [50, 25]), true);

  const bounds = [0, 0, 10, 10];
  assert.equal(api.polylineIntersectsBounds([[-5, 5], [15, 5]], bounds), true);
  assert.equal(api.polylineIntersectsBounds([[-5, 20], [15, 20]], bounds), false);
  assert.equal(api.polylineIntersectsBounds([[20, -5], [20, 15]], bounds), false);
  assert.equal(api.polylineIntersectsBounds([[-5, 0], [0, -5]], [1, 1, 10, 10]), false);
  assert.equal(api.polylineIntersectsBounds([[5, 5]], bounds), true);
  assert.equal(api.polylineIntersectsBounds([[50, 5]], bounds), false);
  assert.equal(api.polylineIntersectsBounds([[20, 5], [30, 5], [30, 6]], [21, 5.5, 29, 5.8], true), true);
  assert.equal(api.polygonIntersectsBounds([[-10, -10], [20, -10], [20, 20], [-10, 20]], bounds), true, 'bounds inside a polygon intersect it');
  assert.equal(api.polygonIntersectsBounds(square, [20, 20, 30, 30]), false);
});

test('resizing keeps the opposite handle fixed, honours aspect, centre and minimum size', async () => {
  const api = await load();
  const box = [0, 0, 100, 50];
  assert.throws(() => api.resizeBox(box, 'up', [0, 0]), /Unknown resize handle up/);
  assert.deepEqual(api.resizeBox(box, 'se', [10, 20]), [0, 0, 110, 70]);
  assert.deepEqual(api.resizeBox(box, 'nw', [10, 10]), [10, 10, 90, 40]);
  assert.deepEqual(api.resizeBox(box, 'e', [-200, 0]), [0, 0, 1, 50]);
  assert.deepEqual(api.resizeBox(box, 'w', [200, 0]), [99, 0, 1, 50]);
  assert.deepEqual(api.resizeBox(box, 'e', [10, 0], { fromCenter: true }), [-10, 0, 120, 50]);
  assert.deepEqual(api.resizeBox(box, 'se', [100, 0], { keepAspect: true }), [0, 0, 200, 100]);
  assert.deepEqual(api.resizeBox(box, 'se', [0, 50], { keepAspect: true }), [0, 0, 200, 100]);
  assert.deepEqual(api.resizeBox(box, 'e', [50, 0], { keepAspect: true }), [0, -12.5, 150, 75]);
  assert.deepEqual(api.resizeBox(box, 's', [0, 50], { keepAspect: true }), [-50, 0, 200, 100]);
  assert.deepEqual(api.resizeBox(box, 'se', [-1000, -1000], { keepAspect: true }), [0, 0, 2, 1]);
  assert.deepEqual(api.resizeBox(box, 'se', [-1000, -1000], { minSize: 8 }), [0, 0, 8, 8]);
  assert.deepEqual(api.resizeBox(box, 'e', [0, 10], { rotation: 90 }), [-5, 5, 110, 50],
    'a quarter-turned east handle drags downward and its west side stays put');
});

test('rotation angles snap to steps and group transforms scale every member', async () => {
  const api = await load();
  assert.equal(api.rotateAngle([0, 0], [10, 0], [0, 10]), 90);
  assert.equal(api.rotateAngle([0, 0], [10, 0], [0, 10], { base: 30 }), 120);
  assert.equal(api.rotateAngle([0, 0], [10, 0], [0, -10]), 270);
  assert.equal(api.rotateAngle([0, 0], [10, 0], [10, 7.5]), 36.87);
  assert.equal(api.rotateAngle([0, 0], [10, 0], [10, 7.5], { snap: true }), 30);
  assert.equal(api.rotateAngle([0, 0], [10, 0], [10, 7.5], { snap: true, step: 0 }), 36.87);
  assert.deepEqual(api.transformPoint([50, 50], [0, 0, 100, 100], [0, 0, 200, 50]), [100, 25]);
  assert.deepEqual(api.transformPoint([5, 5], [5, 5, 0, 0], [10, 10, 0, 0]), [10, 10]);
  assert.deepEqual(api.transformBox([10, 10, 20, 20], [0, 0, 100, 100], [100, 100, 50, 50]), [105, 105, 10, 10]);
  assert.deepEqual(api.transformBox([5, 5, 2, 2], [5, 5, 0, 0], [10, 10, 0, 0]), [10, 10, 2, 2]);
  assert.deepEqual(api.groupResize([[0, 0, 50, 50], [100, 0, 50, 50]], 'e', [150, 0]), [[0, 0, 100, 50], [200, 0, 100, 50]]);
});

test('move snapping aligns edges and centres, matches spacing and falls back to the grid', async () => {
  const api = await load();
  assert.equal(api.snapToGrid(13, 10), 10);
  assert.equal(api.snapToGrid(13, 0), 13);
  assert.deepEqual(api.snapPoint([13, 27], { grid: 10 }), [10, 30]);
  assert.deepEqual(api.snapPoint([1.234, 5]), [1.23, 5]);

  assert.deepEqual(api.snapBounds([0, 100, 100, 150], [203, 0], [[200, 0, 300, 50]]), {
    dx: 200, dy: 0,
    guides: [
      { axis: 'x', at: 200, kind: 'edge', from: 0, to: 150 },
      { axis: 'x', at: 250, kind: 'center', from: 0, to: 150 },
      { axis: 'x', at: 300, kind: 'edge', from: 0, to: 150 },
    ],
  });
  const rowGuides = [
    { axis: 'y', at: 0, kind: 'edge', from: 0, to: 400 },
    { axis: 'y', at: 25, kind: 'center', from: 0, to: 400 },
    { axis: 'y', at: 50, kind: 'edge', from: 0, to: 400 },
  ];
  assert.deepEqual(api.snapBounds([140, 0, 240, 50], [8, 0], [[0, 0, 100, 50], [300, 0, 400, 50]]), {
    dx: 10, dy: 0,
    guides: [
      { axis: 'x', at: 25, from: 100, to: 150, kind: 'spacing' },
      { axis: 'x', at: 25, from: 250, to: 300, kind: 'spacing' },
      ...rowGuides,
    ],
  }, 'centred between two neighbours');
  const column = api.snapBounds([0, 140, 50, 240], [0, 8], [[0, 0, 50, 100], [0, 300, 50, 400]]);
  assert.equal(column.dy, 10);
  assert.deepEqual(column.guides.filter(guide => guide.kind === 'spacing'), [
    { axis: 'y', at: 25, from: 100, to: 150, kind: 'spacing' },
    { axis: 'y', at: 25, from: 250, to: 300, kind: 'spacing' },
  ], 'and in a column');
  assert.deepEqual(api.snapBounds([290, 0, 390, 50], [13, 0], [[0, 0, 100, 50], [150, 0, 250, 50]]).guides.slice(0, 2), [
    { axis: 'x', at: 25, from: 100, to: 150, kind: 'spacing' },
    { axis: 'x', at: 25, from: 250, to: 300, kind: 'spacing' },
  ], 'the gap after two neighbours repeats');
  const after = api.snapBounds([40, 0, 140, 50], [7, 0], [[200, 0, 300, 50], [350, 0, 450, 50]]);
  assert.equal(after.dx, 10);
  assert.deepEqual(after.guides.slice(0, 2), [
    { axis: 'x', at: 25, from: 150, to: 200, kind: 'spacing' },
    { axis: 'x', at: 25, from: 300, to: 350, kind: 'spacing' },
  ], 'the gap before two neighbours repeats');
  const farther = [[-150, 0, -50, 50], [0, 0, 100, 50], [150, 0, 250, 50], [400, 0, 500, 50], [550, 0, 650, 50], [700, 0, 800, 50]];
  assert.deepEqual(api.snapBounds([290, 0, 340, 50], [13, 0], farther.slice(0, 3)).guides.slice(0, 2), [
    { axis: 'x', at: 25, from: 100, to: 150, kind: 'spacing' },
    { axis: 'x', at: 25, from: 250, to: 300, kind: 'spacing' },
  ], 'the gap repeats from the nearest of several neighbours before');
  assert.deepEqual(api.snapBounds([290, 0, 340, 50], [13, 0], farther.slice(3)).guides.slice(0, 2), [
    { axis: 'x', at: 25, from: 350, to: 400, kind: 'spacing' },
    { axis: 'x', at: 25, from: 500, to: 550, kind: 'spacing' },
  ], 'the gap repeats from the nearest of several neighbours after');
  assert.deepEqual(api.snapBounds([3, 4, 13, 14], [0, 0], [], { grid: 10 }), { dx: -3, dy: -4, guides: [] });
  assert.deepEqual(api.snapBounds([0, 100, 100, 150], [203, 0], [[200, 0, 300, 50]], { guides: false }), { dx: 200, dy: 0, guides: [] });
  assert.deepEqual(api.snapBounds([0, 100, 100, 150], [210, 0], [[200, 0, 300, 50]], { threshold: 4 }), { dx: 210, dy: 0, guides: [] });
});

test('resize snapping moves only the dragged edges and keeps the aspect ratio when asked', async () => {
  const api = await load();
  const box = [0, 0, 100, 50];
  assert.throws(() => api.snapResizeBox(box, 'up', []), /Unknown resize handle up/);
  assert.deepEqual(api.snapResizeBox(box, 'e', [[0, 100, 203, 150]]), {
    box: [0, 0, 101.5, 50], guides: [{ axis: 'x', at: 101.5, kind: 'edge', from: 0, to: 150 }],
  });
  assert.deepEqual(api.snapResizeBox([0, 0, 103, 47], 'se', [], { grid: 10 }), { box: [0, 0, 100, 50], guides: [] });
  assert.deepEqual(api.snapResizeBox(box, 'se', [[0, 60, 104, 200]], { keepAspect: true }), {
    box: [0, 0, 104, 52], guides: [{ axis: 'x', at: 104, kind: 'edge', from: 0, to: 200 }],
  });
  assert.deepEqual(api.snapResizeBox(box, 'se', [[104, 53, 300, 300]], { keepAspect: true }), {
    box: [0, 0, 106, 53], guides: [{ axis: 'y', at: 53, kind: 'edge', from: 0, to: 300 }],
  }, 'the closer of two snaps drives the ratio');
  assert.deepEqual(api.snapResizeBox(box, 'nw', [[-6, -3, -6, -3]], { keepAspect: true }).box, [-6, -3, 106, 53]);
  assert.deepEqual(api.snapResizeBox(box, 'e', [[104, 200, 300, 300]], { keepAspect: true }).box, [0, -1, 104, 52]);
  assert.deepEqual(api.snapResizeBox([0, 0, 5, 50], 'e', [[0, 100, 0.5, 200]]).box, [0, 0, 5, 50], 'snaps never shrink below the minimum');
  assert.deepEqual(api.snapResizeBox(box, 'e', [[0, 100, 203, 150]], { guides: false }), { box: [0, 0, 101.5, 50], guides: [] });
});

test('labels name objects and reading order follows rows', async () => {
  await withCup(async api => {
    assert.equal(api.objectLabel({ kind: 'rect', name: ' Box ', text: 'x' }, 'a'), 'Box');
    assert.equal(api.objectLabel({ kind: 'rect', text: ' Hello ' }, 'a'), 'Hello');
    assert.equal(api.objectLabel({ kind: 'rect' }, 'a'), 'Rectangle a');
    assert.equal(api.objectLabel({ kind: 'shape', shape: 'geotest.cup' }, 's1'), 'Cup s1');
    assert.equal(api.objectLabel({ kind: 'shape', shape: 'nowhere.cup' }, 's1'), 'Shape s1');
    assert.equal(api.objectLabel({ kind: 'blob' }, 'z'), 'blob z');
  // A generated version 2 id means nothing to a person, so an unlabelled object is named by its kind alone.
  assert.equal(api.objectLabel({ kind: 'shape', shape: 'geotest.cup' }, 'k3x9q2ab'), 'Cup');
  assert.equal(api.objectLabel({ kind: 'rect' }, 'a1234567'), 'Rectangle');
  assert.equal(api.objectLabel({ kind: 'rect' }, 'box-12345'), 'Rectangle box-12345');
    assert.equal(api.kindName({ kind: 'shape', shape: 'geotest.cup', text: 'Named' }), 'Cup');
    assert.equal(api.kindName({ kind: 'ellipse' }), 'Ellipse');
    const page = {
      objects: {
        c: rect([200, 0, 50, 50]), a: rect([0, 10, 50, 50]), b: rect([100, 0, 50, 50]),
        f: rect([0, 100, 50, 50]), d: rect([0, 100, 50, 50]), e: { kind: 'arrow', from: ['a', 'east'], to: ['b', 'west'] },
      },
    };
    assert.deepEqual(api.readingOrder(page), ['a', 'b', 'c', 'd', 'f']);
  });
});
