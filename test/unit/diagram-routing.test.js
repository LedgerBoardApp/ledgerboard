const assert = require('node:assert/strict');
const test = require('node:test');
const { checkoutDiagram, drawingDiagram, mailDragDiagram } = require('../fixtures/diagram-fixtures');

const modules = Promise.all([
  import('../../src/webview/diagram-routing.mjs'),
  import('../../src/webview/diagram-pack-basic.mjs'),
]);

async function load() {
  const [routing] = await modules;
  return routing;
}

const layers = 'app.ledgerboard.layers';
const legacy = { 'app.ledgerboard.routing': true };

function checkout() {
  return checkoutDiagram().pages.p1;
}

// The checkout page with the mail shape moved below and to the right, so connectors need a corner.
function lowered(edge = {}) {
  const page = checkout();
  page.objects.b.box = [260, 200, 140, 60];
  Object.assign(page.objects.e, edge);
  return page;
}

function plain(geometry) {
  return JSON.parse(JSON.stringify(geometry));
}

const xy = geometry => geometry.points.map(({ x, y }) => [x, y]);

test('routing reads the style, falls back to the legacy extension and validates waypoints', async () => {
  const api = await load();
  assert.equal(api.connectorRouting({ kind: 'arrow' }), 'straight');
  assert.equal(api.connectorRouting({ kind: 'arrow', extensions: legacy }), 'elbow');
  assert.equal(api.connectorRouting({ kind: 'arrow', style: { routing: 'curve' }, extensions: legacy }), 'curve');
  assert.equal(api.connectorRouting({ kind: 'arrow', style: { routing: 'straight' }, extensions: legacy }), 'straight');
  assert.equal(api.connectorRouting({ kind: 'arrow', style: { routing: 'zigzag' } }), 'straight');
  assert.equal(api.routesAroundObstacles({ kind: 'arrow', extensions: legacy }), true);

  const edge = { kind: 'arrow', from: ['a', 'east'], to: ['b', 'west'], extensions: { 'com.example': 1 } };
  assert.equal(api.withConnectorRoute(edge, false, []), edge, 'unchanged routes keep the object');
  const routed = api.withConnectorRoute(edge, true, [[10, 20.5]]);
  assert.deepEqual(routed, { ...edge, bends: [[10, 20.5]], extensions: { 'com.example': 1, ...legacy } });
  assert.deepEqual(api.withConnectorRoute(routed, false, []), edge);
  assert.deepEqual(api.withConnectorRoute({ kind: 'arrow', extensions: legacy }, false, []), { kind: 'arrow' });
  assert.throws(() => api.withConnectorRoute(edge, true, [[1.234, 0]]), /two decimal places/);
  assert.throws(() => api.withConnectorRoute(edge, true, [[1]]), /Waypoints/);
});

test('straight connectors run port to port with arrowhead angles and a midpoint label', async () => {
  const api = await load();
  const page = checkout();
  const geometry = api.connectorGeometry(page, 'e');
  assert.deepEqual(plain(geometry), {
    id: 'e', routing: 'straight',
    points: [{ x: 140, y: 30 }, { x: 260, y: 30 }],
    path: 'M140 30 L260 30',
    start: { x: 140, y: 30, angle: Math.PI },
    end: { x: 260, y: 30, angle: 0 },
    label: { x: 200, y: 30, angle: 0 },
    routed: false, fallback: false,
  });
  assert.ok(Object.isFrozen(geometry) && Object.isFrozen(geometry.points[0]) && Object.isFrozen(geometry.end));
  assert.equal(api.connectorGeometry(page, 'e'), geometry, 'geometry is cached per page');

  page.objects.e.style = { labelPosition: 0.25 };
  assert.deepEqual(plain(api.connectorGeometry(page, 'e').label), { x: 200, y: 30, angle: 0 },
    'the cache holds until the page object changes');
  const moved = { ...page, objects: { ...page.objects } };
  assert.deepEqual(plain(api.connectorGeometry(moved, 'e').label), { x: 170, y: 30, angle: 0 });

  assert.equal(api.connectorGeometry(page, 'a'), null, 'shapes have no connector geometry');
  assert.equal(api.connectorGeometry(page, 'nope'), null);
  assert.equal(api.connectorGeometry(page, 'toString'), null);
  delete page.objects.b;
  assert.equal(api.connectorGeometry({ ...page }, 'e'), null, 'connectors with a missing node have no geometry');
});

test('ends resolve auto, centre, anchor, free and pack ports, rotation included', async () => {
  const api = await load();
  const page = {
    objects: {
      a: { kind: 'rect', box: [0, 0, 140, 60] },
      b: { kind: 'rect', box: [260, 0, 140, 60] },
      r: { kind: 'rect', box: [0, 200, 100, 50], rotation: 90 },
      s: { kind: 'shape', shape: 'flowchart.decision', box: [300, 200, 100, 100] },
      auto: { kind: 'line', from: ['a', 'auto'], to: ['b', 'auto'] },
      centre: { kind: 'line', from: ['a', 'center'], to: ['b', 'center'] },
      anchor: { kind: 'line', from: ['a', [1, 0.25]], to: ['b', [0, 0.75]] },
      free: { kind: 'line', from: [10, 400], to: [110, 400] },
      turned: { kind: 'line', from: ['r', 'east'], to: [50, 400] },
      pack: { kind: 'arrow', from: ['s', 'east'], to: [500, 250] },
      unknown: { kind: 'arrow', from: ['s', 'yes'], to: [500, 250] },
      bent: { kind: 'line', from: ['a', 'auto'], to: ['b', 'auto'], bends: [[70, 150]] },
    },
  };
  page.order = Object.keys(page.objects);
  const ends = id => xy(api.connectorGeometry(page, id));
  assert.deepEqual(ends('auto'), [[140, 30], [260, 30]], 'auto ends meet the outlines on the centre line');
  assert.deepEqual(ends('centre'), [[70, 30], [330, 30]]);
  assert.deepEqual(ends('anchor'), [[140, 15], [260, 45]]);
  assert.deepEqual(ends('free'), [[10, 400], [110, 400]]);
  assert.deepEqual(ends('turned'), [[50, 275], [50, 400]], 'the east port of a quarter-turned box faces south');
  assert.deepEqual(ends('pack'), [[400, 250], [500, 250]], 'pack ports come from the shape definition');
  assert.deepEqual(ends('unknown'), [[350, 250], [500, 250]], 'unknown ports fall back to the centre');
  assert.deepEqual(ends('bent')[0], [70, 60], 'auto ends aim at the nearest bend');

  const [from, to] = api.connectorEnds(page, page.objects.turned);
  assert.deepEqual([from.x, from.y, Math.round(from.dx), Math.round(from.dy)], [50, 275, 0, 1]);
  assert.deepEqual(to, { x: 50, y: 400, dx: 0, dy: 0 });
  assert.equal(api.connectorEnds(page, { kind: 'line', from: ['gone', 'auto'], to: ['a', 'auto'] }), null);
  assert.equal(api.connectorEnds(page, { kind: 'line', from: ['a', 'auto'], to: ['gone', 'east'] }), null);
});

test('styled elbows route around shapes, drop collinear joints and label the middle segment', async () => {
  const api = await load();
  const geometry = api.connectorGeometry(lowered({ style: { routing: 'elbow' } }), 'e');
  assert.deepEqual(plain(geometry), {
    id: 'e', routing: 'elbow',
    points: [{ x: 140, y: 30 }, { x: 252, y: 30 }, { x: 252, y: 230 }, { x: 260, y: 230 }],
    path: 'M140 30 L252 30 L252 230 L260 230',
    start: { x: 140, y: 30, angle: Math.PI },
    end: { x: 260, y: 230, angle: 0 },
    label: { x: 252, y: 130, angle: Math.PI / 2 },
    routed: true, fallback: false,
  });

  const auto = lowered({ from: ['a', 'auto'], to: ['b', 'auto'], style: { routing: 'elbow' } });
  assert.deepEqual(xy(api.connectorGeometry(auto, 'e')), [[140, 30], [252, 30], [252, 230], [260, 230]],
    'auto ends of elbows leave from the side facing the other end');

  const pinned = lowered({ style: { routing: 'elbow' }, bends: [[200, 120]] });
  const through = xy(api.connectorGeometry(pinned, 'e'));
  assert.ok(through.some(([x, y]) => x === 200 && y === 120), `bends are pins of the route: ${JSON.stringify(through)}`);
  assert.ok(through.every((point, index) => !index || point[0] === through[index - 1][0] || point[1] === through[index - 1][1]),
    'every segment is horizontal or vertical');

  const blocked = checkout();
  blocked.objects.b.box = [400, 0, 140, 60];
  blocked.objects.wall = { kind: 'rect', box: [200, -50, 60, 160] };
  blocked.objects.e.style = { routing: 'elbow' };
  blocked.order.push('wall');
  const detour = api.connectorGeometry(blocked, 'e');
  assert.equal(detour.fallback, false);
  const points = xy(detour);
  assert.deepEqual([points[0], points.at(-1)], [[140, 30], [400, 30]]);
  assert.ok(points.some(([, y]) => y < -50 || y > 110), `the route leaves the wall's span: ${JSON.stringify(points)}`);
  assert.ok(points.slice(1).every((point, index) => {
    const [a, b] = [points[index], point];
    return a[0] === b[0] || a[1] === b[1];
  }), 'the detour is orthogonal');
});

test('styled elbows join sub-unit boundary anchor rounding without hiding a real offset', async () => {
  const api = await load();
  const page = {
    objects: {
      frame: { kind: 'rect', box: [0, 0, 100, 391.5] },
      zone: { kind: 'group', members: ['frame'], extensions: { 'app.ledgerboard.container': { frame: 'frame', fit: false } } },
      target: { kind: 'rect', box: [200, 90, 80, 40] },
      edge: { kind: 'arrow', from: ['frame', [1, 0.281]], to: ['target', 'west'], style: { routing: 'elbow', cornerRadius: 8 } },
    },
    order: ['frame', 'zone', 'target', 'edge'],
  };
  assert.deepEqual(xy(api.connectorGeometry(page, 'edge')), [[100, 110], [200, 110]], 'the legal pin rounds to a visually straight line');
  const moved = { ...page, objects: { ...page.objects, target: { ...page.objects.target, box: [200, 92, 80, 40] } } };
  assert.equal(api.connectorGeometry(moved, 'edge').points.length, 4, 'an offset of two units still gets a corner');
  const ordinary = { ...page, objects: { ...page.objects, zone: { kind: 'group', members: ['frame'] } } };
  assert.equal(api.connectorGeometry(ordinary, 'edge').points.length, 4, 'the same fractional pin on an ordinary shape keeps its exact geometry');
});

test('an explicit corner radius rounds elbows without changing square or straight geometry', async () => {
  const api = await load();
  const square = api.connectorGeometry(lowered({ style: { routing: 'elbow' } }), 'e');
  const rounded = api.connectorGeometry(lowered({ style: { routing: 'elbow', cornerRadius: 8 } }), 'e');
  assert.equal(square.path, 'M140 30 L252 30 L252 230 L260 230');
  assert.match(rounded.path, /Q200 30 200 38/);
  assert.match(rounded.path, /Q200 230 208 230/);
  assert.deepEqual(xy(rounded), [[140, 30], [200, 30], [200, 230], [260, 230]]);
  const straight = api.connectorGeometry(lowered({ style: { routing: 'straight', cornerRadius: 8 } }), 'e');
  assert.equal(straight.path, 'M140 30 L260 230');
});

test('rounded elbows reserve 24 at bound ends, keep a free end straight and leave square routes alone', async () => {
  const api = await load();
  const page = lowered({ style: { routing: 'elbow', cornerRadius: 8 } });
  const near = { ...page, objects: { ...page.objects, b: { ...page.objects.b, box: [188, 200, 140, 60] } } };
  const geometry = api.connectorGeometry(near, 'e');
  const points = xy(geometry);
  assert.equal(points[1][0] - points[0][0], 24);
  assert.equal(points.at(-1)[0] - points.at(-2)[0], 24);
  const tight = { ...page, objects: { ...page.objects, b: { ...page.objects.b, box: [160, 200, 140, 60] } } };
  const tightPoints = xy(api.connectorGeometry(tight, 'e'));
  assert.equal(tightPoints[1][0] - tightPoints[0][0], 10);
  assert.equal(tightPoints.at(-1)[0] - tightPoints.at(-2)[0], 10);
  const loose = { ...page, objects: { ...page.objects, e: { ...page.objects.e, to: [320, 190] } } };
  assert.deepEqual(xy(api.connectorGeometry(loose, 'e')), [[140, 30], [320, 190]]);
  assert.equal(api.connectorGeometry(loose, 'e').path, 'M140 30 L320 190');
  assert.deepEqual(xy(api.connectorGeometry(lowered({ style: { routing: 'elbow' } }), 'e')),
    [[140, 30], [252, 30], [252, 230], [260, 230]]);
});

test('rounded paths cap short segments and preserve empty, straight and duplicate points', async () => {
  const api = await load();
  assert.equal(api.roundedConnectorPath([], 8), '');
  assert.equal(api.roundedConnectorPath([[0, 0]], 8), 'M0 0');
  assert.equal(api.roundedConnectorPath([[0, 0], [10, 0]], 8), 'M0 0 L10 0');
  assert.equal(api.roundedConnectorPath([[0, 0], [10, 0], [20, 0]], 8), 'M0 0 L10 0 L20 0');
  assert.equal(api.roundedConnectorPath([[0, 0], [10, 0], [10, 0]], 8), 'M0 0 L10 0');
  assert.equal(api.roundedConnectorPath([[0, 0], [0, 0], [10, 10]], 8), 'M0 0 L10 10');
  assert.equal(api.roundedConnectorPath([[0, 0], [4, 0], [4, 4]], 8), 'M0 0 Q4 0 4 4');
  assert.equal(api.roundedConnectorPath([[0, 0], [10, 0], [10, 10], [20, 10]], 20), 'M0 0 L5 0 Q10 0 10 5 Q10 10 15 10 L20 10');
});

test('legacy obstacle-routed connectors keep their version 1 paths and labels', async () => {
  const api = await load();
  const page = lowered({ extensions: legacy });
  const geometry = api.connectorGeometry(page, 'e');
  assert.equal(geometry.routing, 'elbow');
  assert.equal(geometry.path, 'M140 30 L148 30 L252 30 L252 230 L260 230');
  assert.deepEqual(plain(geometry.label), { x: 252, y: 130, angle: Math.PI / 2 });
  assert.deepEqual(api.connectorRoutes(page).get('e'), {
    points: [[140, 30], [148, 30], [252, 30], [252, 230], [260, 230]], fallback: false,
  });
  assert.equal(api.connectorRoutes(page), api.connectorRoutes(page), 'routes are cached per page');
  assert.equal(api.connectorRoutes(checkout()).size, 0, 'straight connectors are not routed');
  const orphan = lowered({ extensions: legacy });
  delete orphan.objects.b;
  assert.equal(api.connectorRoutes(orphan).has('e'), false, 'connectors with a missing node are not routed');
});

test('blocked elbows fall back: legacy to straight pins, styled to an orthogonal path', async () => {
  const api = await load();
  // A small shape just right of the start port leaves no room for the stub that leaves the port.
  const block = { kind: 'rect', box: [141, 20, 4, 20] };
  const page = lowered({ extensions: legacy });
  page.objects.block = block;
  page.order.push('block');
  assert.deepEqual(api.connectorRoutes(page).get('e'), { points: [[140, 30], [260, 230]], fallback: true });
  const legacyGeometry = api.connectorGeometry(page, 'e');
  assert.deepEqual([legacyGeometry.routed, legacyGeometry.fallback], [true, true]);
  assert.equal(legacyGeometry.path, 'M140 30 L260 230');

  const styled = lowered({ style: { routing: 'elbow' } });
  styled.objects.block = block;
  styled.order.push('block');
  const geometry = api.connectorGeometry(styled, 'e');
  assert.deepEqual([geometry.routed, geometry.fallback, geometry.routeUnavailable], [true, false, true]);
  assert.deepEqual(xy(geometry), [[140, 30], [160, 30], [160, 230], [260, 230]]);

  const vertical = lowered({ from: ['a', 'south'], to: ['b', 'north'], style: { routing: 'elbow' } });
  vertical.objects.block = { kind: 'rect', box: [60, 61, 20, 4] };
  vertical.order.push('block');
  assert.deepEqual(xy(api.connectorGeometry(vertical, 'e')), [[70, 60], [70, 80], [330, 80], [330, 200]],
    'fallbacks leaving north or south start vertically');

  const free = { objects: { e: { kind: 'line', from: [0, 0], to: [50, 40], style: { routing: 'elbow' } } }, order: ['e'] };
  assert.deepEqual(xy(api.connectorGeometry(free, 'e')), [[0, 0], [50, 0], [50, 40]], 'free ends route without stubs');
});

test('describing a fallback route says the obstacle route is unavailable', async () => {
  const api = await load();
  const page = lowered({ extensions: legacy });
  page.objects.block = { kind: 'rect', box: [141, 20, 4, 20] };
  page.order.push('block');
  const entry = api.outlineEntries(page).find(({ id }) => id === 'e');
  assert.equal(entry.routeFallback, true);
  assert.equal(api.describeEntry(entry), 'Arrow send, from Checkout to Mail, obstacle route unavailable');
});

test('curves pass smoothly through their pins with tangents along the ports', async () => {
  const api = await load();
  const page = checkout();
  page.objects.e.style = { routing: 'curve' };
  const geometry = api.connectorGeometry(page, 'e');
  assert.equal(geometry.path, 'M140 30 C180 30 220 30 260 30');
  assert.deepEqual(xy(geometry), [[140, 30], [260, 30]], 'collinear samples are dropped');
  assert.deepEqual(plain(geometry.start), { x: 140, y: 30, angle: Math.PI });
  assert.deepEqual(plain(geometry.label), { x: 200, y: 30, angle: 0 });
  assert.deepEqual([geometry.routed, geometry.fallback], [false, false]);

  const bent = checkout();
  bent.objects.e.style = { routing: 'curve' };
  bent.objects.e.bends = [[200, 100]];
  const curve = api.connectorGeometry(bent, 'e');
  assert.equal(curve.path, 'M140 30 C170.73 30 169.27 100 200 100 C230.73 100 229.27 30 260 30');
  assert.ok(xy(curve).some(([x, y]) => x === 200 && y === 100), 'the curve passes through its bend');
  assert.ok(curve.points.length > 20, 'curves are flattened for hit testing');
  assert.equal(curve.end.angle, 0);

  const free = { objects: { e: { kind: 'line', from: [0, 0], to: [0, 90], style: { routing: 'curve', labelPosition: 1 } } }, order: ['e'] };
  const line = api.connectorGeometry(free, 'e');
  assert.equal(line.path, 'M0 0 C0 30 0 60 0 90', 'free ends take their tangent from the neighbouring pin');
  assert.deepEqual(plain(line.label), { x: 0, y: 90, angle: Math.PI / 2 });
  assert.equal(line.end.angle, Math.PI / 2);

  const dot = { objects: { e: { kind: 'line', from: [5, 5], to: [5, 5], style: { routing: 'curve' } } }, order: ['e'] };
  const point = api.connectorGeometry(dot, 'e');
  assert.equal(point.path, 'M5 5 C5 5 5 5 5 5');
  assert.deepEqual(plain(point.label), { x: 5, y: 5, angle: 0 });
  assert.equal(point.start.angle, 0, 'degenerate paths point nowhere in particular');
});

// The checkout page with connector `e` replaced by a connector from the checkout shape back to itself.
function looped(from, to, extra = {}) {
  const page = checkout();
  page.objects.e = { kind: 'arrow', from: ['a', from], to: ['a', to], label: 'retry', ...extra };
  return page;
}

test('self-loops leave one side and re-enter the adjacent side round a corner in every routing', async () => {
  const api = await load();
  const straight = looped('auto', 'auto');
  const geometry = api.connectorGeometry(straight, 'e');
  // Half the node's 60-unit height reaches out 30; the ends sit 15 from the north-east corner.
  assert.deepEqual(plain(geometry), {
    id: 'e', routing: 'straight',
    points: [{ x: 140, y: 15 }, { x: 170, y: -30 }, { x: 125, y: 0 }],
    path: 'M140 15 L170 -30 L125 0',
    start: { x: 140, y: 15, angle: Math.atan2(45, -30) },
    end: { x: 125, y: 0, angle: Math.atan2(30, -45) },
    label: { x: 170, y: -30, angle: Math.atan2(-45, 30) },
    routed: false, fallback: false,
  });
  assert.deepEqual(api.connectorEnds(straight, straight.objects.e),
    [{ x: 140, y: 15, dx: 1, dy: 0 }, { x: 125, y: 0, dx: 0, dy: -1 }]);
  assert.equal(api.hitTest(straight, [170, -30]), 'e');
  assert.equal(api.hitTest(straight, [155, -7]), 'e', 'the loop is hit along its first leg');
  assert.equal(api.hitTest(straight, [70, 30]), 'a');
  assert.deepEqual(api.objectBounds(straight.objects, 'e'), [125, -30, 170, 15]);

  const elbow = api.connectorGeometry(looped('auto', 'auto', { style: { routing: 'elbow' } }), 'e');
  assert.deepEqual(xy(elbow), [[140, 15], [170, 15], [170, -30], [125, -30], [125, 0]]);
  assert.deepEqual([elbow.start.angle, elbow.end.angle], [Math.PI, Math.PI / 2], 'the arrow enters the north side');
  assert.deepEqual(plain(elbow.label), { x: 170, y: -30, angle: -Math.PI / 2 }, 'the label sits halfway, at the far corner');
  assert.deepEqual([elbow.routed, elbow.fallback], [true, false]);

  const curvePage = looped('auto', 'auto', { style: { routing: 'curve' } });
  const curve = api.connectorGeometry(curvePage, 'e');
  assert.equal(curve.path, 'M140 15 C158.03 15 182.75 -17.25 170 -30 C157.25 -42.75 125 -18.03 125 0');
  assert.deepEqual([curve.start.angle, curve.end.angle], [Math.PI, Math.PI / 2]);
  assert.deepEqual(plain(curve.label), { x: 170, y: -30, angle: curve.label.angle });
  assert.deepEqual([curve.routed, curve.fallback], [false, false]);
  assert.deepEqual(api.boundsOf(curvePage, ['e']), [125, -33.51, 173.51, 15], 'bounds follow the curve outside its pins');
  assert.deepEqual(xy(api.connectorGeometry(looped('center', 'center'), 'e')), xy(geometry), 'centre ends loop like auto ends');
});

test('self-loops follow fixed ports, bends, rotation and slanted outlines, and nest when repeated', async () => {
  const api = await load();
  const route = (from, to, extra) => xy(api.connectorGeometry(looped(from, to, extra), 'e'));
  assert.deepEqual(route('east', 'north'), [[140, 30], [170, -30], [70, 0]]);
  assert.deepEqual(route('north', 'east'), [[70, 0], [170, -30], [140, 30]], 'either way round the corner');
  assert.deepEqual(route('south', 'auto'), [[70, 60], [170, 90], [140, 45]], 'a free end joins a fixed one at its corner');
  assert.deepEqual(route('auto', 'west'), [[15, 0], [-30, -30], [0, 30]]);
  assert.deepEqual(route('west', 'south'), [[0, 30], [-30, 90], [70, 60]]);
  assert.deepEqual(route('west', 'east'), [[0, 30], [-30, -30], [170, -30], [140, 30]], 'opposite sides pass over the top');
  assert.deepEqual(route([0, 0.9], [1, 0.9]), [[0, 54], [-30, 90], [170, 90], [140, 54]], 'or under it, nearer low ends');
  assert.deepEqual(route([1, 0.25], [1, 0.75]), [[140, 15], [170, 15], [170, 45], [140, 45]], 'one side bumps out');
  assert.deepEqual(route('north', 'north'), [[70, 0], [85, -30], [55, -30], [70, 0]], 'one port makes a small loop');
  assert.deepEqual(route('auto', 'auto', { bends: [[-30, 90]] }), [[0, 45], [-30, 90], [15, 60]],
    'bends choose the corner and replace the generated ones');
  assert.deepEqual(route('auto', 'auto', { bends: [[200, -40]], style: { routing: 'elbow' } }),
    [[140, 15], [200, 15], [200, -40], [125, -40], [125, 0]]);

  const turned = looped('auto', 'auto');
  turned.objects.a.rotation = 90;
  assert.deepEqual(xy(api.connectorGeometry(turned, 'e')), [[85, 100], [130, 130], [100, 85]], 'loops turn with their node');
  const diamond = looped('auto', 'auto', { style: { routing: 'elbow' } });
  diamond.objects.a.kind = 'diamond';
  assert.deepEqual(xy(api.connectorGeometry(diamond, 'e')), [[116.67, 20], [170, 20], [170, -30], [100.8, -30], [100.8, 13.2]],
    'ends on a slanted outline keep the side they leave from');

  const nested = looped('auto', 'auto');
  nested.objects.f = { kind: 'arrow', from: ['a', 'auto'], to: ['a', 'center'] };
  nested.objects.g = { kind: 'arrow', from: ['a', 'auto'], to: ['a', 'auto'], bends: [[-30, 90]] };
  nested.order.push('f', 'g');
  assert.deepEqual(xy(api.connectorGeometry(nested, 'e')), [[140, 15], [170, -30], [125, 0]]);
  assert.deepEqual(xy(api.connectorGeometry(nested, 'f')), [[140, 21], [182, -42], [119, 0]],
    'a second loop on the same ports reaches 12 further out; loops with bends keep their own path');

  const orphan = looped('auto', 'auto');
  delete orphan.objects.a;
  assert.equal(api.connectorGeometry(orphan, 'e'), null);
  assert.equal(api.objectBounds(orphan.objects, 'e'), null);
});

test('connectors joining the same two points spread apart in a stable order', async () => {
  const api = await load();
  const pair = (from, to, style) => {
    const page = checkout();
    page.objects.e = { kind: 'arrow', from: ['a', from], to: ['b', to], ...(style && { style }) };
    page.objects.r = { kind: 'arrow', from: ['b', to], to: ['a', from], ...(style && { style }) };
    page.order.push('r');
    return page;
  };
  const both = page => ['e', 'r'].map(id => xy(api.connectorGeometry(page, id)));
  const parallel = [[[140, 24], [260, 24]], [[260, 36], [140, 36]]];
  assert.deepEqual(both(pair('auto', 'auto')), parallel, 'arrows both ways run 12 apart on the outlines');
  assert.deepEqual(both(pair('east', 'west')), parallel, 'fixed ports slide along their side');
  assert.deepEqual(both(pair('auto', 'auto', { routing: 'elbow' })), parallel);
  const reordered = pair('auto', 'auto');
  reordered.order = ['r', 'b', 'e', 'a'];
  assert.deepEqual(both(reordered), parallel, 'paint order does not move them');
  assert.deepEqual(api.objectBounds(reordered.objects, 'r'), [140, 36, 260, 36]);

  const shapes = {
    objects: {
      a: { kind: 'diamond', box: [0, 0, 100, 60] },
      b: { kind: 'ellipse', box: [200, 0, 100, 60] },
      e: { kind: 'arrow', from: ['a', 'auto'], to: ['b', 'auto'] },
      r: { kind: 'arrow', from: ['b', 'auto'], to: ['a', 'auto'], style: { routing: 'curve' } },
    },
    order: ['a', 'b', 'e', 'r'],
  };
  assert.deepEqual(xy(api.connectorGeometry(shapes, 'e')), [[90, 24], [201.04, 24]], 'auto ends stay on slanted outlines');
  assert.equal(api.connectorGeometry(shapes, 'r').path, 'M201.04 36 C164.03 36 127.01 36 90 36');

  const thin = { objects: { a: { kind: 'rect', box: [0, 0, 40, 10] }, b: { kind: 'rect', box: [100, 0, 40, 10] } }, order: ['a', 'b'] };
  for (const id of ['x1', 'x2', 'x3']) {
    thin.objects[id] = { kind: 'line', from: ['a', 'auto'], to: ['b', 'auto'] };
    thin.order.push(id);
  }
  assert.deepEqual(['x1', 'x2', 'x3'].map(id => xy(api.connectorGeometry(thin, id))),
    [[[40, 17], [100, 17]], [[40, 5], [100, 5]], [[40, -7], [100, -7]]], 'ends past a thin outline move straight');

  const free = {
    objects: {
      f: { kind: 'line', from: [0, 300], to: [100, 300] },
      g: { kind: 'line', from: [100, 300], to: [0, 300] },
      bent: { kind: 'line', from: [0, 300], to: [100, 300], bends: [[50, 350]] },
      dot: { kind: 'line', from: [5, 5], to: [5, 5] },
      spot: { kind: 'line', from: [5, 5], to: [5, 5] },
    },
    order: ['f', 'g', 'bent', 'dot', 'spot'],
  };
  assert.deepEqual(['f', 'g', 'bent', 'dot'].map(id => xy(api.connectorGeometry(free, id))),
    [[[0, 294], [100, 294]], [[100, 306], [0, 306]], [[0, 300], [50, 350], [100, 300]], [[5, 5], [5, 5]]],
    'free ends move straight; connectors with bends and zero-length ones stay put');
});

test('labelled connectors in a bundle spread far enough for their labels to clear each other', async () => {
  const api = await load();
  const pair = (from, to, style, texts = ['enqueue', 'ack']) => {
    const page = checkout();
    page.objects.e = { kind: 'arrow', from: ['a', from], to: ['b', to], text: texts[0], ...(style && { style }) };
    page.objects.r = { kind: 'arrow', from: ['b', to], to: ['a', from], text: texts[1], ...(style && { style }) };
    page.order.push('r');
    return page;
  };
  const lay = (page, ids = ['e', 'r']) => ids.map(id => xy(api.connectorGeometry(page, id)));
  const labels = (page, ids = ['e', 'r']) => ids.map(id => api.connectorGeometry(page, id).label.y);

  // One 14-unit line is 16.8 tall, so the pair runs 16.8 + 14 = 30.8 apart and the middle labels clear.
  const labelled = [[[140, 14.6], [260, 14.6]], [[260, 45.4], [140, 45.4]]];
  for (const [from, to, style] of [['auto', 'auto'], ['east', 'west'], ['auto', 'auto', { routing: 'elbow' }]]) {
    const page = pair(from, to, style);
    assert.deepEqual(lay(page), labelled, `${from}/${to} ${style?.routing ?? 'straight'}`);
    assert.deepEqual(labels(page), [14.6, 45.4]);
  }
  const curved = pair('auto', 'auto', { routing: 'curve' });
  assert.equal(api.connectorGeometry(curved, 'r').path, 'M260 45.4 C220 45.4 180 45.4 140 45.4');
  assert.deepEqual(lay(pair('auto', 'auto', undefined, ['enqueue', ''])), labelled, 'one label is enough');
  assert.deepEqual(lay(pair('auto', 'auto', undefined, ['  ', ''])), [[[140, 24], [260, 24]], [[260, 36], [140, 36]]],
    'blank labels keep the plain spacing');
  assert.deepEqual(lay(pair('auto', 'auto', undefined, ['a\nb', ''])), [[[140, 6.2], [260, 6.2]], [[260, 53.8], [140, 53.8]]],
    'each hard line break adds a line');
  assert.deepEqual(lay(pair('auto', 'auto', { fontSize: 30 })), [[[140, 6], [260, 6]], [[260, 54], [140, 54]]],
    'labels too tall for the sides use their middle 80%');

  const stacked = checkout();
  stacked.objects.b.box = [0, 200, 140, 60];
  stacked.objects.e = { kind: 'arrow', from: ['a', 'south'], to: ['b', 'north'], text: 'go' };
  stacked.objects.r = { kind: 'arrow', from: ['b', 'north'], to: ['a', 'south'], text: 'back' };
  stacked.order.push('r');
  assert.deepEqual(lay(stacked), [[[54.6, 60], [54.6, 200]], [[85.4, 200], [85.4, 60]]], 'facing ports on a vertical pair');

  const bundle = (text, ...ids) => {
    const page = checkout();
    delete page.objects.e;
    page.order = ['a', 'b', ...ids];
    for (const id of ids) page.objects[id] = { kind: 'arrow', from: ['a', 'auto'], to: ['b', 'auto'], ...(text(id) && { text: text(id) }) };
    return page;
  };
  assert.deepEqual(lay(bundle(id => (id === 'x2' ? 'mid' : ''), 'x1', 'x2', 'x3'), ['x1', 'x2', 'x3']),
    [[[140, 6], [260, 6]], [[140, 30], [260, 30]], [[140, 54], [260, 54]]]);
  assert.deepEqual(lay(bundle(() => 'two\nlines', 'x1', 'x2', 'x3'), ['x1', 'x2', 'x3']),
    [[[140, 6], [260, 6]], [[140, 30], [260, 30]], [[140, 54], [260, 54]]], 'tall labels keep to the middle 80% of the facing sides');

  const thin = { objects: { a: { kind: 'rect', box: [0, 0, 40, 10] }, b: { kind: 'rect', box: [100, 0, 40, 10] } }, order: ['a', 'b'] };
  thin.objects.x1 = { kind: 'line', from: ['a', 'auto'], to: ['b', 'auto'], text: 'hi' };
  thin.objects.x2 = { kind: 'line', from: ['a', 'auto'], to: ['b', 'auto'] };
  assert.deepEqual(lay(thin, ['x1', 'x2']), [[[40, 11], [100, 11]], [[40, -1], [100, -1]]], 'never closer than unlabelled');

  const free = text => ({
    objects: { f: { kind: 'line', from: [0, 300], to: [100, 300], text }, g: { kind: 'line', from: [100, 300], to: [0, 300] } },
    order: ['f', 'g'],
  });
  const fourLines = [[[0, 259.4], [100, 259.4]], [[100, 340.6], [0, 340.6]]];
  assert.deepEqual(lay(free('w\nx\ny\nz'), ['f', 'g']), fourLines, 'free ends fit the whole label');
  assert.deepEqual(api.pageBounds(free('w\nx\ny\nz')), [0, 259.4, 100, 340.6]);
  assert.deepEqual(lay(free('many\nlines\n'.repeat(5)), ['f', 'g']), [[[0, 240], [100, 240]], [[100, 360], [0, 360]]], 'but stop at 120 apart');
  // 240 units hold 28 characters of 14-unit text, so 60 unbroken characters take three lines.
  assert.deepEqual(lay(free('x'.repeat(60)), ['f', 'g']), [[[0, 267.8], [100, 267.8]], [[100, 332.2], [0, 332.2]]],
    'words longer than a line break across lines');
  assert.deepEqual(lay(free(`go ${'x'.repeat(60)}`), ['f', 'g']), fourLines, 'after the words before them');
  assert.deepEqual(lay(free('enqueue order for payment and shipping'), ['f', 'g']), [[[0, 276.2], [100, 276.2]], [[100, 323.8], [0, 323.8]]],
    'text wider than a line wraps at spaces');
});

test('long labels on reciprocal connectors spread them across up to 80% of the facing sides', async () => {
  const api = await load();
  // Estimated at 0.6 em a character and wrapped at the renderer's 240 units, the forward label takes
  // three 16.8-unit lines and the reply two, so the pair wants 3 * 16.8 + 14 = 64.4 between them.
  const forward = 'Send the final order details and tracking number to the recipient';
  const reply = 'Send the response and retry after a temporary failure';
  const reciprocal = (mail, [from, to] = ['east', 'west'], style, checkoutBox = [0, 0, 140, 60]) => ({
    objects: {
      a: { kind: 'rect', box: checkoutBox, text: 'Checkout' },
      b: { kind: 'rect', box: mail, text: 'Mail' },
      e: { kind: 'arrow', from: ['a', from], to: ['b', to], text: forward, ...(style && { style }) },
      r: { kind: 'arrow', from: ['b', to], to: ['a', from], text: reply, ...(style && { style }) },
    },
    order: ['a', 'b', 'e', 'r'],
  });
  // The ends of `e` and `r` on Checkout and on Mail.
  const ends = page => {
    const [e, r] = ['e', 'r'].map(id => xy(api.connectorGeometry(page, id)));
    return [[e[0], r.at(-1)], [e.at(-1), r[0]]];
  };
  const label = (page, id) => api.connectorGeometry(page, id).label;

  // The positions from the review: side by side, Mail moved close, and Mail moved below and right.
  // The 60-unit sides cannot fit 64.4, so the ends use their middle 80%: 48 apart.
  for (const [name, mail] of [['side by side', [260, 0, 140, 60]], ['close', [197, 14, 140, 60]], ['diagonal', [272, 182, 140, 60]]]) {
    for (const routing of ['straight', 'elbow', 'curve']) {
      const page = reciprocal(mail, undefined, { routing });
      const [y] = mail.slice(1);
      assert.deepEqual(ends(page), [[[140, 6], [140, 54]], [[mail[0], y + 6], [mail[0], y + 54]]], `${name} ${routing}`);
      if (routing !== 'elbow') {
        assert.ok(label(page, 'r').y - label(page, 'e').y >= 2 * 16.8 + 8, `${name} ${routing}: two-line halos clear`);
      }
    }
  }

  const tall = reciprocal([260, 0, 140, 160], undefined, undefined, [0, 0, 140, 160]);
  assert.deepEqual(ends(tall), [[[140, 47.8], [140, 112.2]], [[260, 47.8], [260, 112.2]]], 'long enough sides fit the tallest label');
  assert.equal(Number((label(tall, 'r').y - label(tall, 'e').y).toFixed(2)), 64.4);
  assert.deepEqual(ends(reciprocal([260, 60, 100, 40], undefined, undefined, [0, 0, 140, 160])),
    [[[140, 64], [140, 96]], [[260, 64], [260, 96]]], 'the shorter side sets the limit');
  assert.deepEqual(ends(reciprocal([0, 200, 140, 60], ['south', 'north'])), [[[37.8, 60], [102.2, 60]], [[37.8, 200], [102.2, 200]]],
    'a vertical pair spreads along the wider sides');

  const slanted = reciprocal([272, 182, 140, 60], ['auto', 'auto']);
  const [[e0], [e1, r0]] = ends(slanted);
  const across = ((r0[0] - e0[0]) * (e1[1] - e0[1]) - (r0[1] - e0[1]) * (e1[0] - e0[0])) / Math.hypot(e1[0] - e0[0], e1[1] - e0[1]);
  assert.equal(Math.abs(Number(across.toFixed(1))), 64.4, 'auto ends spread the lines apart across the slant');

  const three = reciprocal([260, 0, 140, 160], undefined, undefined, [0, 0, 140, 160]);
  three.objects.e.text = reply;
  three.objects.s = { ...three.objects.e };
  three.order.push('s');
  assert.deepEqual(['e', 'r', 's'].map(id => xy(api.connectorGeometry(three, id))[0][1]), [32.4, 80, 127.6]);

  const close = reciprocal([197, 14, 140, 60]);
  for (const id of ['e', 'r']) assert.equal(api.hitTest(close, [label(close, id).x, label(close, id).y]), id, `${id} keeps its label`);
  const { x, y } = label(close, 'e');
  assert.equal(api.hitTest(close, [x, y - 30]), 'e', 'label hits count wrapped lines');
  assert.equal(api.hitTest(close, [x + 130, y - 5]), null, 'and the wrapped width');
  assert.deepEqual(api.pageBounds(close), [0, 0, 337, 74], 'spread ends stay on their sides');
});

test('labels follow labelPosition along the path and default to the middle segment', async () => {
  const api = await load();
  const page = lowered({ style: { routing: 'elbow', labelPosition: 0 } });
  assert.deepEqual(plain(api.connectorGeometry(page, 'e').label), { x: 140, y: 30, angle: 0 });
  page.objects.e.style.labelPosition = 1;
  assert.deepEqual(plain(api.connectorGeometry({ ...page }, 'e').label), { x: 260, y: 230, angle: 0 });
  page.objects.e.style.labelPosition = 0.5;
  // The route is 112 + 200 + 8 = 320 long, so the middle is 48 down the vertical segment.
  assert.deepEqual(plain(api.connectorGeometry({ ...page }, 'e').label), { x: 252, y: 78, angle: Math.PI / 2 });

  const dot = { objects: { e: { kind: 'line', from: [5, 5], to: [5, 5] } }, order: ['e'] };
  assert.deepEqual(plain(api.connectorGeometry(dot, 'e').label), { x: 5, y: 5, angle: 0 });
});

test('connectors on hidden layers are computed against the whole page', async () => {
  const api = await load();
  const page = checkout();
  page.extensions = { [layers]: [{ id: 'base', name: 'Base' }, { id: 'off', name: 'Off', hidden: true }] };
  page.objects.b.extensions = { [layers]: 'off' };
  assert.deepEqual(xy(api.connectorGeometry(page, 'e')), [[140, 30], [260, 30]]);
  assert.equal(api.hitTest(page, [200, 30]), null, 'hidden connectors are not hit');
  assert.equal(api.hitTest(page, [300, 30]), null);
});

test('near-coincident labelled connectors form lanes when one endpoint is nudged', async () => {
  const api = await load();
  for (const nudge of [10, 20]) {
    const scene = mailDragDiagram([260, nudge]).pages.main;
    const [request, response] = ['e', 'r'].map(id => api.connectorGeometry(scene, id));
    assert.ok(Math.abs(response.label.y - request.label.y) >= 40,
      `a ${nudge}-unit nudge still separates the labelled lanes`);
    assert.ok(request.points.some((point, index) => point.y !== response.points.at(-index - 1).y),
      'the slightly different authored endpoints are not collapsed');
  }
  const curved = mailDragDiagram([260, 10]).pages.main;
  for (const id of ['e', 'r']) curved.objects[id].style = { routing: 'curve' };
  assert.ok(Math.abs(api.connectorGeometry(curved, 'r').label.y - api.connectorGeometry(curved, 'e').label.y) >= 40,
    'curved near-coincident connectors use the same lanes');

  const scene = mailDragDiagram([260, 10]).pages.main;
  scene.objects.s = { ...scene.objects.e };
  scene.order.push('s');
  const lanes = ['e', 'r', 's'].map(id => api.connectorGeometry(scene, id).label.y);
  assert.equal(new Set(lanes).size, 3, 'an exact pair and a near connector share one lane group');
  assert.deepEqual(api.connectorBundle(scene, 'e'), ['e', 'r', 's']);
  assert.deepEqual(api.connectorBundle(scene, 'missing'), ['missing']);

  const separate = mailDragDiagram([260, 10]).pages.main;
  delete separate.objects.r.text;
  delete separate.objects.e.text;
  assert.deepEqual(api.connectorBundle(separate, 'e'), ['e'], 'unlabelled near connectors keep their authored paths');

  const bridge = mailDragDiagram().pages.main;
  for (const [id, fraction] of [['e', 0.25], ['r', 0.75], ['s', 0.5]]) {
    bridge.objects[id] = { kind: 'arrow', from: ['a', [1, fraction]], to: ['b', [0, fraction]], text: id };
  }
  bridge.order.push('s');
  assert.deepEqual(api.connectorBundle(bridge, 'e'), ['e', 'r', 's'], 'a connector near two separate groups joins them');
  assert.equal(new Set(['e', 'r', 's'].map(id => api.connectorGeometry(bridge, id).label.y)).size, 3);
});

test('path positions measure along the connector and find the nearest point', async () => {
  const api = await load();
  const geometry = api.connectorGeometry(lowered({ style: { routing: 'elbow' } }), 'e');
  assert.deepEqual(api.pathPosition(geometry, 0.25), { x: 220, y: 30, angle: 0 });
  assert.deepEqual(api.pathPosition(geometry, -1), { x: 140, y: 30, angle: 0 });
  assert.deepEqual(api.pathPosition(geometry, 2), { x: 260, y: 230, angle: 0 });
  assert.deepEqual(api.nearestPathPosition(geometry, [262, 130]), { fraction: 0.663, x: 252, y: 130, distance: 10 });
  assert.deepEqual(api.nearestPathPosition(geometry, [100, 30]), { fraction: 0, x: 140, y: 30, distance: 40 });

  const handMade = { points: [{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 10, y: 0 }] };
  assert.deepEqual(api.pathPosition(handMade, 0.5), { x: 5, y: 0, angle: 0 }, 'zero-length segments are skipped');
  assert.deepEqual(api.nearestPathPosition(handMade, [4, 3]), { fraction: 0.4, x: 4, y: 0, distance: 3 });
  assert.deepEqual(api.nearestPathPosition({ points: [{ x: 1, y: 1 }] }, [4, 5]), { fraction: 0, x: 1, y: 1, distance: 5 });
});

test('hit testing finds the top visible object and honours locks and groups', async () => {
  const api = await load();
  const page = checkout();
  assert.equal(api.hitTest(page, [70, 30]), 'a');
  assert.equal(api.hitTest(page, [200, 33]), 'e', 'connectors are hit near their path');
  assert.equal(api.hitTest(page, [200, 45]), 'e', 'connector labels are hit around the label');
  assert.equal(api.hitTest(page, [200, 60]), null);
  assert.equal(api.hitTest(page, [200, 37], { tolerance: 8 }), 'e');

  page.objects.c = { kind: 'rect', box: [100, 10, 60, 40] };
  page.order.push('c');
  assert.equal(api.hitTest(page, [120, 30]), 'c', 'the object painted last wins');
  page.objects.c.locked = true;
  const locked = { ...page };
  assert.equal(api.hitTest(locked, [120, 30]), 'a', 'locked objects are skipped');
  assert.equal(api.hitTest(locked, [120, 30], { includeLocked: true }), 'c');

  page.objects.g = { kind: 'group', members: ['a', 'b'] };
  page.objects.h = { kind: 'group', members: ['g'] };
  page.order.unshift('h', 'g');
  const grouped = { ...page };
  assert.equal(api.hitTest(grouped, [20, 20]), 'a');
  assert.equal(api.hitTest(grouped, [20, 20], { groups: true }), 'h', 'groups resolve to the outermost group');
  grouped.objects.h = { ...grouped.objects.h, locked: true };
  assert.equal(api.hitTest({ ...grouped }, [20, 20]), null, 'members of locked groups are locked');
});

test('hit testing handles unfilled shapes, ink, wide strokes and labelled connectors', async () => {
  const api = await load();
  const page = {
    objects: {
      box: { kind: 'rect', box: [0, 0, 100, 100], style: { fill: 'none' } },
      pen: { kind: 'ink', chunks: [[[200, 0], [300, 0]], [[300, 50]]], style: { strokeWidth: 10 } },
      thin: { kind: 'ink', chunks: [[[0, 300], [100, 300]]] },
      wide: { kind: 'line', from: [0, 200], to: [100, 200], style: { strokeWidth: 20 }, text: 'Two\nlines', },
      orphan: { kind: 'arrow', from: ['gone', 'east'], to: [0, 0] },
    },
    order: ['box', 'pen', 'thin', 'wide', 'orphan'],
  };
  assert.equal(api.hitTest(page, [50, 50]), null, 'unfilled, empty shapes are hit only on their outline');
  assert.equal(api.hitTest(page, [2, 50]), 'box');
  assert.equal(api.hitTest(page, [250, 8]), 'pen', 'ink is hit within half its stroke width');
  assert.equal(api.hitTest(page, [250, 12]), null);
  assert.equal(api.hitTest(page, [300, 48]), 'pen', 'single-point chunks join the stroke');
  assert.equal(api.hitTest(page, [50, 304]), 'thin', 'ink defaults to a two-unit stroke');
  assert.equal(api.hitTest(page, [50, 306]), null);
  assert.equal(api.hitTest(page, [90, 213]), 'wide', 'wide connectors are hit within half their stroke');
  assert.equal(api.hitTest(page, [50, 224]), 'wide', 'multi-line labels are taller');
  assert.equal(api.hitTest(page, [50, 226]), null, 'two 16.8-unit lines, 4 units of padding and the tolerance');
  assert.equal(api.hitTest(page, [-50, 200]), null);
});

test('rectangle selection returns visible leaves and folds marquees into groups', async () => {
  const api = await load();
  const page = checkout();
  page.objects.round = { kind: 'ellipse', box: [0, 100, 100, 100] };
  page.objects.pen = { kind: 'ink', chunks: [[[0, 300], [50, 320]]] };
  page.order.push('round', 'pen');
  assert.deepEqual(api.objectsInRect(page, [-10, -10, 160, 80], { mode: 'contain' }), ['a']);
  assert.deepEqual(api.objectsInRect(page, [-10, -10, 160, 80]), ['e', 'a']);
  assert.deepEqual(api.objectsInRect(page, [150, 70, -160, -80]), ['e', 'a'], 'negative sizes select the same area');
  assert.deepEqual(api.objectsInRect(page, [0, 100, 10, 10]), [], 'the corner of an ellipse is empty');
  assert.deepEqual(api.objectsInRect(page, [0, 140, 10, 10]), ['round']);
  assert.deepEqual(api.objectsInRect(page, [20, 290, 10, 40]), ['pen']);
  assert.deepEqual(api.objectsInRect(page, [-1, 299, 52, 22], { mode: 'contain' }), ['pen']);
  assert.deepEqual(api.objectsInRect(page, [20, 290, 10, 5]), []);

  page.objects.a.locked = true;
  page.objects.g = { kind: 'group', members: ['a', 'b'] };
  page.order.unshift('g');
  const grouped = { ...page };
  assert.deepEqual(api.objectsInRect(grouped, [-10, -10, 160, 80]), ['e']);
  assert.deepEqual(api.objectsInRect(grouped, [-10, -10, 160, 80], { includeLocked: true }), ['e', 'a']);
  delete grouped.objects.a.locked;
  const open = { ...grouped };
  assert.deepEqual(api.marqueeSelect(open, [-10, -10, 160, 80]), [], 'contain needs every member of a group');
  assert.deepEqual(api.marqueeSelect(open, [-10, -10, 420, 80]), ['e', 'g']);
  assert.deepEqual(api.marqueeSelect(open, [-10, -10, 160, 80], 'intersect'), ['e', 'g']);

  open.extensions = { [layers]: [{ id: 'base', name: 'Base' }, { id: 'off', name: 'Off', hidden: true }] };
  open.objects.b = { ...open.objects.b, extensions: { [layers]: 'off' } };
  assert.deepEqual(api.marqueeSelect({ ...open }, [-10, -10, 160, 80]), ['g'], 'hidden members do not block a group');

  page.objects.orphan = { kind: 'line', from: ['gone', 'east'], to: [0, 0] };
  page.order.push('orphan');
  assert.deepEqual(api.objectsInRect({ ...page }, [-5, -5, 10, 10], { includeLocked: true }), ['a']);
});

test('groups expand to their members, cycles and missing ids included', async () => {
  const api = await load();
  const page = {
    objects: {
      a: { kind: 'rect', box: [0, 0, 10, 10] },
      g: { kind: 'group', members: ['a', 'h'] },
      h: { kind: 'group', members: ['g', 'missing'] },
    },
    order: ['g', 'h', 'a'],
  };
  assert.deepEqual([...api.expandGroups(page, ['h'])], ['h', 'g', 'a']);
  assert.deepEqual([...api.expandGroups(page, ['a', 'nope'])], ['a']);
  assert.deepEqual(api.marqueeSelect(page, [-1, -1, 12, 12]), ['h'], 'cyclic groups still fold into one selection');
});

test('bounds include rotation, routes, ink and groups', async () => {
  const api = await load();
  const page = lowered({ style: { routing: 'elbow' } });
  page.objects.r = { kind: 'rect', box: [500, 0, 100, 20], rotation: 90 };
  page.objects.pen = { kind: 'ink', chunks: [[[0, 400], [10, 410]]] };
  page.objects.g = { kind: 'group', members: ['a', 'pen', 'g'] };
  page.order.push('r', 'pen', 'g');
  assert.deepEqual(api.boundsOf(page, ['r']), [540, -40, 560, 60]);
  assert.deepEqual(api.boundsOf(page, ['e']), [140, 30, 260, 230]);
  assert.deepEqual(api.boundsOf(page, ['g']), [0, 0, 140, 410]);
  assert.deepEqual(api.boundsOf(page, ['g', 'a', 'missing']), [0, 0, 140, 410]);
  assert.equal(api.boundsOf(page, []), null);
  assert.deepEqual(api.pageBounds(page), [0, -40, 560, 410]);
  assert.equal(api.pageBounds({ objects: {}, order: [] }), null);

  const routes = api.connectorRoutes(page);
  assert.deepEqual(api.objectBounds(page.objects, 'e', new Set(), routes), [140, 30, 260, 230]);
  assert.deepEqual(api.objectBounds(page.objects, 'e'), [140, 30, 260, 230], 'without routes, the pins bound the connector');
  assert.deepEqual(api.objectBounds(page.objects, 'g'), [0, 0, 140, 410]);
  assert.equal(api.objectBounds(page.objects, 'nope'), null);
  assert.equal(api.objectBounds({ e: { kind: 'line', from: ['gone', 'auto'], to: [0, 0] } }, 'e'), null);

  const orphan = { objects: { e: { kind: 'line', from: ['gone', 'auto'], to: [0, 0] } }, order: ['e'] };
  assert.equal(api.boundsOf(orphan, ['e']), null);
});

test('move snapping aligns with the other visible shapes, never the moving ones', async () => {
  const api = await load();
  const page = checkout();
  page.objects.c = { kind: 'rect', box: [3, 100, 140, 60] };
  page.order.push('c');
  const snapped = api.snapMove(page, ['c'], [0, 0]);
  assert.deepEqual([snapped.dx, snapped.dy], [-3, 0]);
  assert.ok(snapped.guides.some(guide => guide.axis === 'x' && guide.at === 0 && guide.kind === 'edge'));
  assert.deepEqual(api.snapMove(page, ['c'], [0, 0], { guides: false }), { dx: -3, dy: 0, guides: [] });
  assert.deepEqual(api.snapMove(page, ['c'], [0, 0], { within: [200, -100, 500, 100] }).dx, 0,
    'only shapes inside `within` are targets');
  const gridded = api.snapMove(page, ['c'], [1, 1], { threshold: 0, grid: 10 });
  assert.deepEqual([gridded.dx, gridded.dy], [-3, 0], 'without a target in reach the grid decides');

  page.objects.g = { kind: 'group', members: ['a', 'c'] };
  page.order.push('g');
  const grouped = { ...page };
  assert.equal(api.snapMove(grouped, ['g'], [0, 0]).dx, 0, 'members of a moving group are not targets');
  assert.deepEqual(api.snapMove(grouped, ['nope'], [4, 5]), { dx: 4, dy: 5, guides: [] });

  const resized = api.snapResize(page, ['c'], [3, 100, 139, 60], 'e');
  assert.deepEqual(resized.box, [3, 100, 137, 60], 'the dragged edge meets the right edge of a');
  assert.deepEqual(api.snapResize(page, ['c'], [3, 100, 139, 60], 'e', { within: [300, 300, 10, 10], guides: false }),
    { box: [3, 100, 139, 60], guides: [] });
});

test('new nodes are placed beside a neighbour or below everything, rotation aware', async () => {
  const api = await load();
  const page = checkout();
  assert.deepEqual(api.placeNode(page, { nearId: 'b' }), [480, 0, 140, 60]);
  assert.deepEqual(api.placeNode(page, { nearId: 'a' }), [0, 120, 140, 60], 'a taken spot moves the node below');
  assert.deepEqual(api.placeNode(page), [0, 120, 140, 60]);
  assert.deepEqual(api.placeNode(page, { nearId: 'e', width: 20, height: 10 }), [0, 120, 20, 10]);
  assert.deepEqual(api.placeNode({ objects: {}, order: [] }), [0, 0, 140, 60]);
  const turned = { objects: { r: { kind: 'rect', box: [0, 0, 100, 20], rotation: 90 } }, order: ['r'] };
  assert.deepEqual(api.placeNode(turned, { nearId: 'r' }), [140, -40, 140, 60]);
});

test('findFreeSpot picks the nearest clear box around a point, ring by ring, clockwise from east', async () => {
  const api = await load();
  const empty = { objects: {}, order: [] };
  assert.deepEqual(api.findFreeSpot(empty), [-70, -30, 140, 60]);
  assert.deepEqual(api.findFreeSpot(empty, [140, 60], { near: [100.333, 50] }), [30.33, 20, 140, 60]);
  assert.deepEqual(api.findFreeSpot(empty, [140, 60], { near: [99990, 0] }), [99860, -30, 140, 60], 'boxes stay in range');

  const node = { objects: { n: { kind: 'rect', box: [-70, -30, 140, 60] } }, order: ['n'] };
  assert.deepEqual(api.findFreeSpot(node, [140, 60]), [-70, 50, 140, 60],
    'east and south are equally near; south is the first clear one, exactly the clearance away');
  assert.deepEqual(api.findFreeSpot(node, [140, 60], { clearance: 0 }), [-70, 30, 140, 60]);
  node.extensions = { [layers]: [{ id: 'base', name: 'Base' }, { id: 'notes', name: 'Notes', hidden: true }] };
  node.objects.n.extensions = { [layers]: 'notes' };
  assert.deepEqual(api.findFreeSpot(node, [140, 60]), [-70, 50, 140, 60], 'hidden objects still take space');

  const line = { objects: { l: { kind: 'line', from: [-200, 0], to: [200, 0] } }, order: ['l'] };
  assert.deepEqual(api.findFreeSpot(line, [100, 40]), [-50, 40, 100, 40], 'connector paths are avoided');
  const ink = { objects: { k: { kind: 'ink', chunks: [[[-200, 0], [200, 0]]] } }, order: ['k'] };
  assert.deepEqual(api.findFreeSpot(ink, [100, 40]), [-50, 40, 100, 40], 'so are pen strokes');
  const labelled = { objects: { l: { kind: 'line', from: [-200, -100], to: [200, -100], text: 'a\nb\nc\nLabel' } }, order: ['l'] };
  assert.deepEqual(api.findFreeSpot(labelled, [100, 40], { near: [0, -30] }), [-50, -20, 100, 40], 'and connector labels');
  delete labelled.objects.l.text;
  assert.deepEqual(api.findFreeSpot(labelled, [100, 40], { near: [0, -30] }), [-50, -50, 100, 40]);
  const avoid = [[-100, -50, 200, 100]];
  assert.deepEqual(api.findFreeSpot(empty, [100, 40], { avoid }), [-50, 70, 100, 40], 'extra boxes are avoided');
  assert.deepEqual(api.findFreeSpot(empty, [100, 40], { avoid: [[100, 50, -200, -100]] }), [-50, 70, 100, 40]);
  const dangling = { objects: { l: { kind: 'line', from: ['gone', 'east'], to: [0, 0] }, g: { kind: 'group', members: [] } }, order: ['l', 'g'] };
  assert.deepEqual(api.findFreeSpot(dangling, [100, 40]), [-50, -20, 100, 40]);
});

test('findFreeSpot finds the one hole in a dense page and otherwise goes below everything', async () => {
  const api = await load();
  const grid = { objects: {}, order: [] };
  for (let column = 0; column < 9; column++) {
    for (let row = 0; row < 9; row++) {
      if (column === 6 && row === 2) continue;
      grid.objects[`n${column}_${row}`] = { kind: 'rect', box: [column * 100, row * 100, 100, 100] };
      grid.order.push(`n${column}_${row}`);
    }
  }
  assert.deepEqual(api.findFreeSpot(grid, [60, 60], { near: [450, 450] }), [620, 220, 60, 60]);
  assert.deepEqual(api.findFreeSpot(grid, [60, 60], { near: [450, 450] }), [620, 220, 60, 60], 'deterministic');
  assert.deepEqual(api.findFreeSpot(grid, [80, 80], { near: [450, 450] }), [960, 410, 80, 80], 'too small a hole: beside the grid');

  const huge = { objects: { n: { kind: 'rect', box: [-99000, -5000, 198000, 104990] } }, order: ['n'] };
  assert.deepEqual(api.findFreeSpot(huge, [140, 60]), [-70, 99940, 140, 60], 'the fallback stays in range');
});

test('outline entries name pack shapes and describe connections', async () => {
  const api = await load();
  const drawing = drawingDiagram().pages.main;
  const entries = api.outlineEntries(drawing);
  const described = Object.fromEntries(entries.map(entry => [entry.id, api.describeEntry(entry)]));
  assert.equal(described.b, 'Decision Paid?, connected from Checkout (send); with point 500.5, -40');
  assert.equal(described.e1, 'Arrow send, from Checkout to Paid?');
  assert.equal(entries.find(({ id }) => id === 'b').kindName, 'Decision');
  assert.equal(described.c, 'Ellipse c, connected from Checkout; with Diamond d');
  drawing.extensions[layers][1].hidden = true;
  assert.ok(!api.outlineEntries({ ...drawing }).some(({ id }) => id === 'c'), 'objects on hidden layers are left out');
  assert.equal(described.frame, 'Group Frame');
  assert.equal(api.describeEntry({ kind: 'rect', label: 'Rectangle a', connections: [] }), 'Rectangle a');
  assert.equal(api.describeEntry({ kind: 'shape', label: 'Box', connections: [] }), 'Shape Box');
});
