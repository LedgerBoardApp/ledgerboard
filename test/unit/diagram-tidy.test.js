const assert = require('node:assert/strict');
const test = require('node:test');
const { containerDiagram, drawingDiagram } = require('../fixtures/diagram-fixtures.js');

const modules = Promise.all([
  import('../../src/webview/diagram-edits.mjs'),
  import('../../src/webview/diagram-transaction.mjs'),
  import('../../src/webview/diagram-routing.mjs'),
  import('../../src/webview/diagram-geometry.mjs'),
  import('../../src/webview/diagram-codec.mjs'),
  import('../../src/webview/diagram-containers.mjs'),
  import('../../src/webview/diagram-examples.mjs'),
]);
const load = async () => Object.assign({}, ...await modules);
const layer = 'app.ledgerboard.layers';

function scene(entries, order = Object.keys(entries), version = 2) {
  const document = drawingDiagram();
  document.version = version;
  document.pages = { p1: { name: 'Page 1', objects: entries, order } };
  document.pageOrder = ['p1'];
  return document;
}

function node(box, extra = {}) {
  return { kind: 'rect', box, ...extra };
}

function edge(from, to, extra = {}) {
  return { kind: 'arrow', from, to, ...extra };
}

function applied(api, document, edit) {
  return api.applyTransaction(document, edit.operations).document;
}

function byId(edit) {
  return Object.fromEntries(edit.operations.map(operation => [operation.id, operation.object]));
}

test('tidy clusters near left, right and centre edges with a bounded tolerance and equalises three-node rows', async () => {
  const api = await load();
  const document = scene({
    a: node([0, 0, 80, 40]),
    b: node([6, 100, 80, 40]),
    c: node([30, 200, 80, 40]),
    d: node([200, 0, 80, 40]),
    e: node([400, 6, 80, 40]),
    f: node([600, 30, 80, 40]),
  });
  const edit = api.tidyEdit(document, 'p1', [], { snap: false });
  const after = applied(api, document, edit).pages.p1.objects;
  assert.deepEqual(after.a.box, [3, 0, 80, 40]);
  assert.deepEqual(after.b.box, [3, 100, 80, 40]);
  assert.deepEqual(after.c.box, [30, 200, 80, 40]);
  assert.deepEqual(after.d.box, [201.5, 0, 80, 40]);
  assert.deepEqual(after.e.box, [400, 0, 80, 40]);
  assert.deepEqual(after.f.box, [600, 30, 80, 40]);
  assert.deepEqual(api.tidyEdit(applied(api, document, edit), 'p1', [], { snap: false }).operations, []);

  const row = scene({
    a: node([0, 0, 80, 40]),
    b: node([110, 2, 80, 40]),
    c: node([260, 4, 80, 40]),
  });
  const gap = applied(api, row, api.tidyEdit(row, 'p1', ['c', 'b', 'a'], { snap: false })).pages.p1.objects;
  assert.deepEqual(gap.a.box, [0, 2, 80, 40]);
  assert.deepEqual(gap.b.box, [130, 2, 80, 40]);
  assert.deepEqual(gap.c.box, [260, 2, 80, 40]);
  assert.deepEqual(api.tidyEdit(applied(api, row, api.tidyEdit(row, 'p1', [], { snap: false })), 'p1', [], { snap: false }).operations, []);

  const centres = scene({ a: node([0, 0, 100, 60]), b: node([7, 100, 86, 60]), c: node([25, 200, 100, 60]) });
  const aligned = applied(api, centres, api.tidyEdit(centres, 'p1', [], { snap: false })).pages.p1.objects;
  assert.equal(aligned.a.box[0] + 50, aligned.b.box[0] + 43);
  assert.deepEqual(aligned.c.box, centres.pages.p1.objects.c.box);
});

test('tidy preserves a shared centre and straight lines in ready-made drawings', async () => {
  const api = await load();
  const row = scene({
    a: node([40, 60, 80, 40]), b: node([200, 32, 80, 96]), c: node([360, 60, 80, 40]),
    ab: edge(['a', 'east'], ['b', 'west'], { style: { routing: 'elbow' } }),
    bc: edge(['b', 'east'], ['c', 'west'], { style: { routing: 'elbow' } }),
  });
  assert.deepEqual(api.tidyEdit(row, 'p1', [], { snap: true, gridSize: 20 }).operations, []);
  for (const id of api.exampleIds()) {
    const drawing = api.exampleDiagram(id);
    const before = drawing.pages.p1;
    const edit = api.tidyEdit(drawing, 'p1', [], { snap: true, gridSize: 20 });
    const after = applied(api, drawing, edit).pages.p1;
    for (const [key, object] of Object.entries(before.objects)) {
      if (!api.isConnector(object)) continue;
      const first = api.connectorGeometry(before, key);
      const next = api.connectorGeometry(after, key);
      if (first?.points.length === 2) assert.equal(next?.points.length, 2, `${id}: ${key} stays straight`);
    }
    if (id === 'hosting-on-azure') {
      const bounds = after.objects.signin.box;
      for (const key of ['pages', 'net', 'app']) {
        const other = after.objects[key].box;
        assert.equal(Math.min(bounds[0] + bounds[2], other[0] + other[2]) - Math.max(bounds[0], other[0]) > 2
          && Math.min(bounds[1] + bounds[3], other[1] + other[3]) - Math.max(bounds[1], other[1]) > 2, false,
        `Sign-in does not cover ${key}`);
      }
    }
  }
});

test('tidy does not equalise across an intervening boundary', async () => {
  const api = await load();
  const drawing = scene({
    a: node([0, 0, 80, 40]), b: node([320, 0, 80, 40]), c: node([600, 0, 80, 40]),
    frame: { kind: 'shape', shape: 'basic.frame', box: [180, -20, 80, 120], style: { fill: 'none' } },
    child: node([190, 50, 30, 20]),
    zone: { kind: 'group', members: ['frame', 'child'], extensions: { 'app.ledgerboard.container': { frame: 'frame', fit: false } } },
  });
  const edit = api.tidyEdit(drawing, 'p1', ['a', 'b', 'c'], { snap: false });
  assert.deepEqual(applied(api, drawing, edit).pages.p1.objects.b.box, [320, 0, 80, 40]);
});

test('tidy lets a straight line follow a nearby shape from a boundary edge', async () => {
  const api = await load();
  const drawing = api.exampleDiagram('hosting-on-azure');
  const page = drawing.pages.p1;
  for (const [id, shift] of [['secrets', 3], ['monitor', -3]]) {
    page.objects[id].box[1] += shift;
  }
  const edit = api.tidyEdit(drawing, 'p1', [], { snap: true, gridSize: 20 });
  const after = applied(api, drawing, edit).pages.p1;
  for (const id of ['net-secrets', 'net-monitor']) {
    assert.equal(api.connectorGeometry(after, id).points.length, 2, `${id} stays straight after nearby snapping`);
    assert.deepEqual(after.objects[id].from, page.objects[id].from, `${id} needs no pin change when snapping restores alignment`);
  }

  const grown = api.exampleDiagram('hosting-on-azure');
  grown.pages.p1.objects.api.box[1] += 25;
  const growEdit = api.tidyEdit(grown, 'p1', [], { snap: true, gridSize: 20 });
  const grownPage = applied(api, grown, growEdit).pages.p1;
  assert.ok(grownPage.objects.net.box[3] > grown.pages.p1.objects.net.box[3], 'tidy grows the fixed boundary from its contents');
  assert.deepEqual(grownPage.objects.secrets.box, grown.pages.p1.objects.secrets.box, 'the opposite shape is not moved');
  assert.notDeepEqual(grownPage.objects['net-secrets'].from, grown.pages.p1.objects['net-secrets'].from, 'the pin follows the unchanged shape when its boundary grows');
  assert.equal(api.connectorGeometry(grownPage, 'net-secrets').points.length, 2, 'the line stays straight despite rounding the boundary fraction');
});

test('tidy leaves hidden and locked boundary connectors alone and follows a moved node at a pin', async () => {
  const api = await load();
  const drawing = scene({
    frame: { kind: 'shape', shape: 'basic.frame', box: [0, 0, 120, 160], style: { fill: 'none' } },
    a: node([0, 0, 50, 30]), b: node([4, 125, 50, 30]),
    zone: { kind: 'group', members: ['frame', 'a', 'b'], extensions: { 'app.ledgerboard.container': { frame: 'frame', fit: true } } },
    c: node([400, 75, 50, 30]), d: node([404, 145, 50, 30]),
    fixedFrame: { kind: 'shape', shape: 'basic.frame', box: [700, 0, 120, 160] },
    fixedChild: node([720, 30, 50, 30]), outside: node([900, 75, 50, 30]),
    fixedZone: { kind: 'group', members: ['fixedFrame', 'fixedChild'], extensions: { 'app.ledgerboard.container': { frame: 'fixedFrame', fit: false } } },
    sameY: node([400, 145, 50, 30]), farAbove: node([400, -200, 50, 30]), farBelow: node([400, 400, 50, 30]),
    free: edge(['frame', [1, 0.5]], [500, 150], { style: { routing: 'elbow' } }),
    follow: edge(['frame', [1, 0.5]], ['c', 'west'], { style: { routing: 'elbow' } }),
    corner: edge(['frame', [1, 1]], ['sameY', 'west'], { style: { routing: 'elbow' } }),
    horizontal: edge(['frame', [0.5, 1]], ['sameY', 'west'], { style: { routing: 'elbow' } }),
    above: edge(['frame', [1, 0.5]], ['farAbove', 'west'], { style: { routing: 'elbow' } }),
    below: edge(['frame', [1, 0.5]], ['farBelow', 'west'], { style: { routing: 'elbow' } }),
    fixed: edge(['fixedFrame', [1, 0.5]], ['outside', 'west'], { style: { routing: 'elbow' } }),
    dangling: edge(['gone', 'east'], ['c', 'west'], { style: { routing: 'elbow' } }),
    orphan: edge(['frame', [1, 0.5]], ['gone', 'west'], { style: { routing: 'elbow' } }),
    straight: edge(['frame', [1, 0.5]], ['c', 'west']),
    hidden: edge(['frame', [1, 0.5]], ['c', 'west'], { extensions: { [layer]: 'hidden' } }),
    locked: edge(['frame', [1, 0.5]], ['c', 'west'], { locked: true }),
    bent: edge(['frame', [1, 0.5]], ['c', 'west'], { bends: [[300, 50]], style: { routing: 'elbow' } }),
  });
  drawing.pages.p1.extensions = { [layer]: [{ id: 'hidden', name: 'Hidden', hidden: true }] };
  const edit = api.tidyEdit(drawing, 'p1', ['zone', 'c', 'd'], { snap: false });
  const changes = byId(edit);
  assert.equal(changes.hidden, undefined);
  assert.equal(changes.locked, undefined);
  assert.equal(changes.bent, undefined);
  assert.equal(changes.free, undefined);
  assert.equal(changes.corner, undefined);
  assert.equal(changes.fixed, undefined);
  assert.equal(changes.dangling, undefined);
  assert.equal(changes.orphan, undefined);
  assert.equal(changes.straight, undefined);
  assert.ok(changes.frame, 'the boundary grows around its content');
  assert.ok(changes.follow || changes.c, 'a moved endpoint or its boundary is included');
  assert.throws(() => applied(api, drawing, edit), /dangling or non-node endpoint/);
  const valid = structuredClone(drawing);
  delete valid.pages.p1.objects.dangling;
  delete valid.pages.p1.objects.orphan;
  valid.pages.p1.order = valid.pages.p1.order.filter(id => id !== 'dangling' && id !== 'orphan');
  const after = applied(api, valid, edit).pages.p1.objects;
  assert.deepEqual(after.hidden, drawing.pages.p1.objects.hidden);
  assert.deepEqual(after.locked, drawing.pages.p1.objects.locked);
});

test('tidy resolves overlaps with the smallest pushes, keeping relative order and fixed objects still', async () => {
  const api = await load();
  const document = scene({ z: node([0, 0, 100, 60]), a: node([90, 0, 100, 60]) });
  const edit = api.tidyEdit(document, 'p1', ['a', 'z'], { snap: false });
  assert.deepEqual(byId(edit).z.box, [-5, 0, 100, 60]);
  assert.deepEqual(byId(edit).a.box, [95, 0, 100, 60]);
  assert.deepEqual(api.tidyEdit(applied(api, document, edit), 'p1', ['z', 'a'], { snap: false }).operations, []);

  const fixed = scene({ a: node([0, 0, 100, 60], { locked: true }), b: node([90, 0, 100, 60]) });
  const moved = byId(api.tidyEdit(fixed, 'p1', [], { snap: false }));
  assert.equal(moved.a, undefined);
  assert.deepEqual(moved.b.box, [100, 0, 100, 60]);
  const single = scene({ a: node([0, 0, 100, 60]), b: node([100, 0, 100, 60]) });
  assert.deepEqual(api.tidyEdit(single, 'p1', ['a'], { snap: false }).operations, []);
});

test('tidy respects hidden and locked layers, endpoints and groups, and is deterministic across ID order', async () => {
  const api = await load();
  const document = scene({
    z: node([0, 0, 80, 40]),
    a: node([6, 100, 80, 40]),
    b: node([500, 0, 80, 40], { locked: true }),
    c: node([700, 0, 80, 40], { extensions: { [layer]: 'hidden' } }),
    d: node([900, 0, 80, 40], { extensions: { [layer]: 'locked' } }),
    group: { kind: 'group', members: ['g1', 'g2'], locked: true },
    g1: node([1100, 0, 80, 40]),
    g2: node([1100, 100, 80, 40]),
  });
  document.pages.p1.extensions = { [layer]: [
    { id: 'base', name: 'Base' }, { id: 'hidden', name: 'Hidden', hidden: true }, { id: 'locked', name: 'Locked', locked: true },
  ] };
  const edit = api.tidyEdit(document, 'p1', [], { snap: false });
  assert.deepEqual(Object.keys(byId(edit)), ['a', 'z']);
  assert.deepEqual(edit.select, []);
  const shuffled = structuredClone(document);
  shuffled.pages.p1.objects = Object.fromEntries(Object.entries(shuffled.pages.p1.objects).reverse());
  shuffled.pages.p1.order.reverse();
  assert.deepEqual(api.tidyEdit(shuffled, 'p1', [], { snap: false }), edit);
  assert.deepEqual(api.tidyEdit(document, 'p1', ['b', 'c', 'd', 'group'], { snap: false }).operations, []);
  const explicit = api.tidyEdit(document, 'p1', ['a', 'z'], { snap: false });
  assert.deepEqual(Object.keys(byId(explicit)), ['a', 'z']);
  assert.deepEqual(byId(explicit).z.box, [3, 0, 80, 40]);
  assert.deepEqual(api.tidyEdit(document, 'p1', ['z', 'a'], { snap: false }).operations, explicit.operations);
});

test('tidy snaps when enabled, never moves unselected objects and keeps one undo step', async () => {
  const api = await load();
  const document = scene({ a: node([11, 13, 80, 40]), b: node([213, 213, 80, 40]) });
  const off = api.tidyEdit(document, 'p1', ['a', 'b'], { snap: false });
  assert.deepEqual(off.operations, []);
  const on = api.tidyEdit(document, 'p1', ['a', 'b'], { snap: true, gridSize: 20 });
  assert.deepEqual(byId(on).a.box, [20, 20, 80, 40]);
  assert.deepEqual(byId(on).b.box, [220, 220, 80, 40]);
  const justA = api.tidyEdit(document, 'p1', ['a'], { snap: true, gridSize: 20 });
  assert.deepEqual(justA.operations, []);
  const history = api.createHistory();
  const committed = api.commitEdit(history, document, on.operations);
  const undone = api.undoEdit(history, committed);
  assert.deepEqual(undone, document);
  assert.deepEqual(api.redoEdit(history, undone), committed);
  assert.deepEqual(api.tidyEdit(committed, 'p1', ['a', 'b'], { snap: true, gridSize: 20 }).operations, []);
});

test('clean removes collinear bends and dead-end spurs without changing endpoints, styling, arrowheads or label position', async () => {
  const api = await load();
  const style = { routing: 'elbow', stroke: '#123456', arrowStart: 'circleOpen', arrowEnd: 'triangle', labelPosition: 0.25 };
  const document = scene({ e: edge([0, 0], [200, 0], { bends: [[50, 0], [100, 0], [100, 30], [100, 0], [150, 0]], style, text: 'Keep me' }) });
  const edit = api.cleanConnectorsEdit(document, 'p1', ['e']);
  assert.deepEqual(edit.operations, [{ op: 'putObject', page: 'p1', id: 'e', object: edge([0, 0], [200, 0], { style, text: 'Keep me' }) }]);
  assert.deepEqual(api.cleanConnectorsEdit(applied(api, document, edit), 'p1', ['e']).operations, []);
  assert.deepEqual(api.cleanConnectorsEdit(document, 'p1', []).operations, edit.operations);
  const empty = scene({ e: edge([0, 0], [200, 0], { bends: [] }) });
  assert.deepEqual(api.cleanConnectorsEdit(empty, 'p1', []).operations, []);
});

test('clean preserves intentional turns and removes only the part of a backtracking spur', async () => {
  const api = await load();
  const document = scene({
    e: edge([0, 0], [200, 100], { bends: [[50, 0], [50, 50], [75, 50], [50, 50], [100, 50], [100, 100], [150, 100]] }),
  });
  const edit = api.cleanConnectorsEdit(document, 'p1', []);
  assert.deepEqual(byId(edit).e.bends, [[50, 0], [50, 50], [100, 50], [100, 100]]);
  assert.deepEqual(api.cleanConnectorsEdit(applied(api, document, edit), 'p1', []).operations, []);
});

test('clean separates coincident lanes at renderer spacing without changing endpoints and is idempotent', async () => {
  const api = await load();
  const document = scene({
    z: edge([0, 0], [200, 0]),
    a: edge([0, 0], [200, 0]),
  });
  assert.deepEqual(api.connectorBundle(document.pages.p1, 'a'), ['a', 'z']);
  const edit = api.cleanConnectorsEdit(document, 'p1', []);
  const after = applied(api, document, edit).pages.p1;
  assert.deepEqual(after.objects.a.from, [0, 0]);
  assert.deepEqual(after.objects.a.to, [200, 0]);
  assert.deepEqual(after.objects.z.from, [0, 0]);
  assert.deepEqual(after.objects.z.to, [200, 0]);
  assert.ok(after.objects.a.bends.every(point => point[1] === -6));
  assert.ok(after.objects.z.bends.every(point => point[1] === 6));
  assert.deepEqual(api.cleanConnectorsEdit(applied(api, document, edit), 'p1', []).operations, []);
  const shuffled = structuredClone(document);
  shuffled.pages.p1.objects = Object.fromEntries(Object.entries(shuffled.pages.p1.objects).reverse());
  shuffled.pages.p1.order.reverse();
  assert.deepEqual(api.cleanConnectorsEdit(shuffled, 'p1', []), edit);
});

test('clean targets selected connectors and incident connectors, skips locked ends and hidden layers, and leaves pins unless opted in', async () => {
  const api = await load();
  const document = scene({
    a: node([0, 0, 80, 40]),
    b: node([200, 100, 80, 40]),
    c: node([400, 100, 80, 40], { locked: true }),
    d: node([600, 100, 80, 40], { extensions: { [layer]: 'hidden' } }),
    ab: edge(['a', 'north'], ['b', 'north'], { bends: [[100, 100], [100, 130], [100, 100]], text: 'A' }),
    ac: edge(['a', 'east'], ['c', 'west'], { bends: [[100, 0]] }),
    ad: edge(['a', 'east'], ['d', 'west'], { bends: [[100, 0]] }),
    hidden: edge([0, 0], [100, 0], { bends: [[50, 0]], extensions: { [layer]: 'hidden' } }),
  });
  document.pages.p1.extensions = { [layer]: [{ id: 'base', name: 'Base' }, { id: 'hidden', name: 'Hidden', hidden: true }] };
  const off = api.cleanConnectorsEdit(document, 'p1', ['a']);
  assert.deepEqual(Object.keys(byId(off)), ['ab']);
  assert.deepEqual(byId(off).ab.from, ['a', 'north']);
  assert.deepEqual(byId(off).ab.to, ['b', 'north']);
  const on = api.cleanConnectorsEdit(document, 'p1', ['a'], { facingPorts: true });
  assert.deepEqual(Object.keys(byId(on)), ['ab']);
  assert.deepEqual(byId(on).ab.from, ['a', 'auto']);
  assert.deepEqual(byId(on).ab.to, ['b', 'auto']);
  assert.deepEqual(api.cleanConnectorsEdit(document, 'p1', ['hidden'], { facingPorts: true }).operations, []);
  assert.deepEqual(api.cleanConnectorsEdit(document, 'p1', ['ac', 'ad'], { facingPorts: true }).operations, []);
  assert.deepEqual(api.cleanConnectorsEdit(applied(api, document, on), 'p1', ['a'], { facingPorts: true }).operations, []);
});

test('clean uses facing ports for legacy documents and reports empty edits without a history entry', async () => {
  const api = await load();
  const document = scene({
    a: node([0, 0, 80, 40]),
    b: node([200, 100, 80, 40]),
    e: edge(['a', 'north'], ['b', 'north']),
  }, undefined, 1);
  assert.deepEqual(api.cleanConnectorsEdit(document, 'p1', []).operations, []);
  const edit = api.cleanConnectorsEdit(document, 'p1', [], { facingPorts: true });
  assert.deepEqual(byId(edit).e.from, ['a', 'east']);
  assert.deepEqual(byId(edit).e.to, ['b', 'west']);
  assert.deepEqual(api.cleanConnectorsEdit(applied(api, document, edit), 'p1', [], { facingPorts: true }).operations, []);
  const history = api.createHistory();
  assert.deepEqual(api.cleanConnectorsEdit(document, 'p1', []).operations, []);
  assert.equal(history.undo.length, 0);
  assert.equal(api.undoEdit(history, document), null);
});

test('tidy equalises around fixed endpoints, aligns to fixed anchors and preserves fixed overlaps', async () => {
  const api = await load();
  const fixedEnds = scene({
    a: node([0, 0, 80, 40], { locked: true }),
    b: node([110, 0, 80, 40]),
    c: node([260, 0, 80, 40], { locked: true }),
  });
  const edit = api.tidyEdit(fixedEnds, 'p1', [], { snap: false });
  assert.deepEqual(byId(edit), { b: node([130, 0, 80, 40]) });
  assert.deepEqual(api.tidyEdit(applied(api, fixedEnds, edit), 'p1', [], { snap: false }).operations, []);
  const fixedMiddle = scene({
    a: node([0, 0, 80, 40]),
    b: node([150, 0, 80, 40], { locked: true }),
    c: node([260, 0, 80, 40]),
  });
  const middle = api.tidyEdit(fixedMiddle, 'p1', [], { snap: false });
  assert.deepEqual(byId(middle).a.box, [20, 0, 80, 40]);
  assert.deepEqual(byId(middle).c.box, [280, 0, 80, 40]);
  assert.deepEqual(api.tidyEdit(applied(api, fixedMiddle, middle), 'p1', [], { snap: false }).operations, []);
  const anchor = scene({ a: node([0, 0, 80, 40], { locked: true }), b: node([6, 100, 80, 40]) });
  assert.deepEqual(byId(api.tidyEdit(anchor, 'p1', [], { snap: false })), { b: node([0, 100, 80, 40]) });
  const overlap = scene({ a: node([0, 0, 80, 40], { locked: true }), b: node([10, 0, 80, 40], { locked: true }) });
  assert.deepEqual(api.tidyEdit(overlap, 'p1', [], { snap: false }).operations, []);
});

test('tidy leaves a fixed vertical anchor in place while a row is equalised', async () => {
  const api = await load();
  const document = scene({
    a: node([0, 0, 80, 40], { locked: true }),
    b: node([110, 0, 80, 40]),
    c: node([260, 0, 80, 40], { locked: true }),
    d: node([110, 120, 80, 40], { locked: true }),
  });
  const edit = api.tidyEdit(document, 'p1', [], { snap: false });
  const after = applied(api, document, edit).pages.p1.objects;
  assert.deepEqual(after.d.box, [110, 120, 80, 40]);
  assert.deepEqual(after.b.box, [130, 0, 80, 40]);
});

test('tidy resolves vertical overlaps and grid collisions with the least legal pushes', async () => {
  const api = await load();
  const vertical = scene({ a: node([0, 0, 40, 50]), b: node([0, 45, 40, 50]) });
  const edit = api.tidyEdit(vertical, 'p1', [], { snap: false });
  assert.deepEqual(byId(edit).a.box, [0, -2.5, 40, 50]);
  assert.deepEqual(byId(edit).b.box, [0, 47.5, 40, 50]);
  assert.deepEqual(api.tidyEdit(applied(api, vertical, edit), 'p1', [], { snap: false }).operations, []);
  const grid = scene({ a: node([0, 0, 45, 20]), b: node([40, 0, 45, 20]) });
  const snapped = api.tidyEdit(grid, 'p1', [], { snap: true, gridSize: 20 });
  assert.deepEqual(byId(snapped).b.box, [60, 0, 45, 20]);
  assert.equal(byId(snapped).a, undefined);
  assert.deepEqual(api.tidyEdit(applied(api, grid, snapped), 'p1', [], { snap: true, gridSize: 20 }).operations, []);
  const fixed = scene({ a: node([0, 0, 45, 20]), b: node([40, 0, 45, 20], { locked: true }) });
  const moved = api.tidyEdit(fixed, 'p1', [], { snap: true, gridSize: 20 });
  assert.deepEqual(byId(moved).a.box, [-20, 0, 45, 20]);
});

test('tidy keeps ordinary groups together, moves their free geometry and fits visible containers', async () => {
  const api = await load();
  const group = scene({
    g: { kind: 'group', members: ['a', 'b', 'pen', 'edge', 'bound'] },
    a: node([700, 0, 80, 40]),
    b: node([700, 100, 80, 40]),
    c: node([706, 300, 80, 40]),
    pen: { kind: 'ink', chunks: [[[700, 0], [710, 10]]] },
    edge: edge([710, 0], [710, 100], { bends: [[710, 50]] }),
    bound: edge(['a', 'east'], [710, 100]),
  });
  const edit = api.tidyEdit(group, 'p1', [], { snap: false });
  const moved = byId(edit);
  assert.deepEqual(moved.a.box, [703, 0, 80, 40]);
  assert.deepEqual(moved.b.box, [703, 100, 80, 40]);
  assert.deepEqual(moved.c.box, [703, 300, 80, 40]);
  assert.deepEqual(moved.pen.chunks, [[[703, 0], [713, 10]]]);
  assert.deepEqual(moved.edge.bends, [[713, 50]]);
  assert.deepEqual(moved.edge.from, [713, 0]);
  assert.deepEqual(moved.bound.from, ['a', 'east']);
  assert.deepEqual(moved.bound.to, [713, 100]);
  assert.deepEqual(api.tidyEdit(applied(api, group, edit), 'p1', [], { snap: false }).operations, []);

  const container = containerDiagram();
  const page = container.pages.p1;
  page.objects.a.box = [50, 80, 80, 60];
  page.objects.b.box = [56, 180, 80, 60];
  const fit = api.tidyEdit(container, 'p1', ['outer'], { snap: false });
  const after = applied(api, container, fit);
  assert.deepEqual(after.pages.p1.objects.a.box, [53, 80, 80, 60]);
  assert.deepEqual(after.pages.p1.objects.b.box, [53, 180, 80, 60]);
  assert.deepEqual(after.pages.p1.objects.frame.box, api.containerFitBox(after.pages.p1, 'outer'));
  assert.deepEqual(api.tidyEdit(after, 'p1', ['outer'], { snap: false }).operations, []);
  const hiddenContainer = structuredClone(container);
  const hiddenPage = hiddenContainer.pages.p1;
  hiddenPage.extensions = { [layer]: [{ id: 'base', name: 'Base' }, { id: 'hidden', name: 'Hidden', hidden: true }] };
  hiddenPage.objects.frame.extensions = { [layer]: 'hidden' };
  const hidden = api.tidyEdit(hiddenContainer, 'p1', [], { snap: false });
  assert.equal(byId(hidden).frame, undefined);
  assert.deepEqual(byId(hidden).a.box, [53, 80, 80, 60]);
});

test('clean separates authored orthogonal routes, partial overlaps and reversed connectors deterministically', async () => {
  const api = await load();
  const route = { bends: [[100, 0], [100, 100]], style: { routing: 'elbow', labelPosition: 0.4 } };
  const document = scene({ z: edge([0, 0], [200, 100], route), a: edge([0, 0], [200, 100], route) });
  const edit = api.cleanConnectorsEdit(document, 'p1', []);
  const after = applied(api, document, edit).pages.p1.objects;
  assert.deepEqual(after.a.bends, [[20, -6], [106, -6], [106, 94], [180, 94]]);
  assert.deepEqual(after.z.bends, [[20, 6], [94, 6], [94, 106], [180, 106]]);
  assert.deepEqual(after.a.style, route.style);
  assert.deepEqual(api.cleanConnectorsEdit(applied(api, document, edit), 'p1', []).operations, []);
  const partial = scene({ a: edge([0, 0], [200, 0]), z: edge([50, 0], [150, 0]) });
  const lanes = api.cleanConnectorsEdit(partial, 'p1', []);
  assert.deepEqual(byId(lanes).a.bends, [[20, -6], [180, -6]]);
  assert.deepEqual(byId(lanes).z.bends, [[70, 6], [130, 6]]);
  assert.deepEqual(api.cleanConnectorsEdit(applied(api, partial, lanes), 'p1', []).operations, []);
  const reverse = scene({ a: edge([0, 0], [200, 0]), z: edge([200, 0], [0, 0]) });
  const reversed = byId(api.cleanConnectorsEdit(reverse, 'p1', []));
  assert.deepEqual(reversed.a.bends, [[20, -6], [180, -6]]);
  assert.deepEqual(reversed.z.bends, [[180, 6], [20, 6]]);
});

test('clean keeps unselected and locked lanes fixed and widens labelled lanes with renderer spacing', async () => {
  const api = await load();
  const document = scene({ a: edge([0, 0], [200, 0]), z: edge([0, 0], [200, 0]) });
  const selected = api.cleanConnectorsEdit(document, 'p1', 'a');
  assert.deepEqual(byId(selected), { a: edge([0, 0], [200, 0], { bends: [[20, -12], [180, -12]] }) });
  assert.deepEqual(api.cleanConnectorsEdit(applied(api, document, selected), 'p1', 'a').operations, []);
  document.pages.p1.objects.z.locked = true;
  assert.deepEqual(api.cleanConnectorsEdit(document, 'p1', []).operations, selected.operations);
  const three = scene({ a: edge([0, 0], [200, 0]), b: edge([0, 0], [200, 0]), c: edge([0, 0], [200, 0]) });
  const middle = api.cleanConnectorsEdit(three, 'p1', 'b');
  assert.deepEqual(byId(middle).b.bends, [[20, 18], [180, 18]]);
  assert.equal(byId(middle).a, undefined);
  assert.equal(byId(middle).c, undefined);
  const labelled = scene({
    a: edge([0, 0], [200, 0], { text: 'A\nB', style: { labelPosition: 0.3 } }),
    z: edge([0, 0], [200, 0]),
  });
  const gap = api.connectorBundleGap(labelled.pages.p1, ['a', 'z'], [0, 1]);
  assert.equal(gap, 47.6);
  const clean = applied(api, labelled, api.cleanConnectorsEdit(labelled, 'p1', [])).pages.p1.objects;
  assert.deepEqual(clean.a.bends, [[20, -23.8], [180, -23.8]]);
  assert.deepEqual(clean.z.bends, [[20, 23.8], [180, 23.8]]);
  assert.deepEqual(clean.a.style, { labelPosition: 0.3 });
});

test('clean handles degenerate bends, free and self-loop ends, and explicit invalid options', async () => {
  const api = await load();
  const document = scene({
    a: node([0, 0, 80, 40]),
    loop: edge(['a', 'north'], ['a', 'north'], { bends: [[0, -20], [80, -20]] }),
    flat: edge([0, 0], [0, 0], { bends: [[0, 0], [0, 10], [0, 0]] }),
  });
  const edit = api.cleanConnectorsEdit(document, 'p1', [], { facingPorts: true });
  assert.deepEqual(byId(edit), { flat: edge([0, 0], [0, 0]) });
  assert.deepEqual(api.cleanConnectorsEdit(applied(api, document, edit), 'p1', [], { facingPorts: true }).operations, []);
  const legacy = scene({ a: node([0, 0, 80, 40]), e: edge(['a', 'north'], [100, 0]) }, undefined, 1);
  assert.deepEqual(byId(api.cleanConnectorsEdit(legacy, 'p1', [], { facingPorts: true })).e.from, ['a', 'east']);
  const bends = scene({ a: node([0, 0, 80, 40]), b: node([200, 100, 80, 40]),
    e: edge(['a', 'north'], ['b', 'north'], { bends: [[100, 0]] }) }, undefined, 1);
  assert.deepEqual(byId(api.cleanConnectorsEdit(bends, 'p1', [], { facingPorts: true })).e.from, ['a', 'east']);
  assert.deepEqual(byId(api.cleanConnectorsEdit(bends, 'p1', [], { facingPorts: true })).e.to, ['b', 'west']);
  assert.throws(() => api.tidyEdit(document, 'missing', []), /Unknown page/);
  assert.throws(() => api.tidyEdit(document, 'p1', [], []), /options must be an object/);
  assert.throws(() => api.tidyEdit(document, 'p1', [], { snap: true, gridSize: 3 }), /Grid size/);
  assert.throws(() => api.cleanConnectorsEdit(document, 'missing', []), /Unknown page/);
  assert.throws(() => api.cleanConnectorsEdit(document, 'p1', [], []), /options must be an object/);
});

test('tidy settles trapped overlaps deterministically and handles negative gaps and tied overlap axes', async () => {
  const api = await load();
  const trapped = scene({
    a: node([0, 0, 100, 200], { locked: true }),
    b: node([80, 0, 100, 200], { locked: true }),
    c: node([50, 0, 100, 200]),
    d: node([0, 500, 100, 40]),
    e: node([90, 500, 100, 40]),
  });
  const edit = api.tidyEdit(trapped, 'p1', [], { snap: false });
  assert.deepEqual(Object.keys(byId(edit)), ['e'], JSON.stringify(byId(edit)));
  assert.deepEqual(byId(edit).e.box, [100, 500, 100, 40]);
  assert.deepEqual(api.tidyEdit(applied(api, trapped, edit), 'p1', [], { snap: false }).operations, []);
  const negative = scene({ a: node([0, 0, 100, 40]), b: node([70, 0, 100, 40]), c: node([140, 0, 100, 40]) });
  const gaps = byId(api.tidyEdit(negative, 'p1', [], { snap: false }));
  assert.deepEqual(gaps.b.box, [100, 0, 100, 40]);
  assert.deepEqual(gaps.c.box, [200, 0, 100, 40]);
  const tied = scene({ z: node([0, 0, 40, 40]), a: node([0, 0, 40, 40]) });
  const tie = byId(api.tidyEdit(tied, 'p1', [], { snap: false }));
  assert.deepEqual(tie.a.box, [-20, 0, 40, 40]);
  assert.deepEqual(tie.z.box, [20, 0, 40, 40]);
  const grid = scene({ a: node([0, 0, 55, 20]), b: node([40, 0, 55, 20]) });
  assert.deepEqual(byId(api.tidyEdit(grid, 'p1', [], { snap: true, gridSize: 20 })).b.box, [60, 0, 55, 20]);
});

test('tidy guards cyclic groups, missing selection IDs and fixed obstacles without moving them', async () => {
  const api = await load();
  const document = scene({
    g: { kind: 'group', members: ['a', 'g'] },
    a: node([0, 0, 80, 40]),
    b: node([6, 100, 80, 40]),
  });
  const edit = api.tidyEdit(document, 'p1', ['g', 'b', 'missing'], { snap: false });
  assert.deepEqual(byId(edit).a.box, [3, 0, 80, 40]);
  assert.deepEqual(byId(edit).b.box, [3, 100, 80, 40]);
  const fixed = scene({ a: node([0, 0, 100, 40]), b: node([90, 0, 100, 40], { locked: true }) });
  assert.deepEqual(byId(api.tidyEdit(fixed, 'p1', [], { snap: false })).a.box, [-10, 0, 100, 40]);
});

test('clean skips unrelated coincident groups, handles partial routes and respects the waypoint limit', async () => {
  const api = await load();
  const unrelated = scene({ n: node([0, 0, 80, 40]), a: edge([0, 0], [200, 0]), z: edge([0, 0], [200, 0]) });
  assert.deepEqual(api.cleanConnectorsEdit(unrelated, 'p1', ['n']).operations, []);
  const partial = scene({
    a: edge([0, 0], [100, 100], { bends: [[100, 0]] }),
    z: edge([0, 0], [100, 0]),
  });
  const edit = api.cleanConnectorsEdit(partial, 'p1', []);
  assert.deepEqual(byId(edit).a.bends, [[20, -6], [80, -6], [100, 0]]);
  assert.deepEqual(byId(edit).z.bends, [[20, 6], [80, 6]]);
  assert.deepEqual(api.cleanConnectorsEdit(applied(api, partial, edit), 'p1', []).operations, []);
  const bends = Array.from({ length: 256 }, (_, index) => [index + 1, index % 2 ? 10 : 0]);
  const full = scene({ a: edge([0, 0], [257, 0], { bends }), z: edge([0, 0], [257, 0], { bends }) });
  const limited = api.cleanConnectorsEdit(full, 'p1', []);
  assert.equal(byId(limited).a.bends.length, 256);
  assert.equal(byId(limited).z.bends.length, 256);
  assert.deepEqual(byId(limited).a.from, [0, 0]);
  assert.deepEqual(byId(limited).z.to, [257, 0]);
  assert.deepEqual(api.cleanConnectorsEdit(applied(api, full, limited), 'p1', []).operations, []);
});

test('tidy settles interacting alignments, gaps, overlaps and grid snapping in one deterministic pass', async () => {
  const api = await load();
  let seed = 1234567;
  const next = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed; };
  for (let trial = 0; trial < 120; trial++) {
    const entries = {};
    for (const id of ['a', 'b', 'c', 'd', 'e']) {
      const box = [next() % 180, next() % 140, 20 + next() % 4 * 20, 20 + next() % 3 * 20];
      entries[id] = node(box, trial % 7 === 0 && id === 'a' ? { locked: true } : {});
    }
    const document = scene(entries);
    const options = { snap: trial % 3 === 0, gridSize: 20 };
    const edit = api.tidyEdit(document, 'p1', [], options);
    const after = applied(api, document, edit);
    assert.deepEqual(api.tidyEdit(after, 'p1', [], options).operations, [], `trial ${trial} must settle in one command`);
    assert.deepEqual(api.tidyEdit(document, 'p1', [], options), edit, `trial ${trial} must be deterministic`);
  }
});

test('tidy shares a counted work budget across attempts and keeps the best completed result', async () => {
  const api = await load();
  const objects = {};
  for (let index = 0; index < 60; index++) {
    objects[`n${index}`] = node([(index * 73) % 800, (index * 137) % 650, 80 + index % 4 * 20, 40 + index % 3 * 20]);
  }
  const crowded = scene(objects);
  let checks = 0;
  const limit = 5000;
  api.tidyEdit(crowded, 'p1', [], { snap: true, gridSize: 20, work: () => ++checks <= limit });
  assert.equal(checks, limit + 1, 'one budget is shared by every attempt and stops the command');

  const pair = scene({ a: node([0, 0, 100, 60]), b: node([90, 0, 100, 60]) });
  const full = api.tidyEdit(pair, 'p1', [], { snap: false });
  let pairChecks = 0;
  const bounded = api.tidyEdit(pair, 'p1', [], { snap: false, work: () => ++pairChecks <= 10 });
  assert.equal(pairChecks, 11, 'the smaller drawing also stops at its own limit');
  assert.deepEqual(bounded, full, 'a completed improvement is retained');
  assert.deepEqual(api.tidyEdit(pair, 'p1', [], { snap: false, work: () => false }).operations, [], 'an exhausted command keeps the original drawing');
  for (const limit of [2, 3, 4]) {
    let checks = 0;
    const stopped = api.tidyEdit(pair, 'p1', [], { snap: false, work: () => ++checks <= limit });
    assert.equal(checks, limit + 1);
    assert.deepEqual(stopped.operations, [], 'an interrupted attempt keeps the drawing');
  }
  assert.throws(() => api.tidyEdit(pair, 'p1', [], { work: 10 }), /work budget must be a function/);
});

test('clean handles vertical and reversed routes, partial shared bends and a selected lane among several', async () => {
  const api = await load();
  const vertical = scene({ a: edge([0, 100], [0, 0]), z: edge([0, 100], [0, 0]) });
  const up = byId(api.cleanConnectorsEdit(vertical, 'p1', []));
  assert.deepEqual(up.a.bends, [[6, 80], [6, 20]]);
  assert.deepEqual(up.z.bends, [[-6, 80], [-6, 20]]);
  const route = { bends: [[100, 0], [100, 100]] };
  const reversed = scene({ a: edge([0, 0], [200, 100], route), z: edge([200, 100], [0, 0], { bends: [[100, 100], [100, 0]] }) });
  const both = byId(api.cleanConnectorsEdit(reversed, 'p1', []));
  assert.deepEqual(both.a.bends, [[20, -6], [106, -6], [106, 94], [180, 94]]);
  assert.deepEqual(both.z.bends, [[180, 106], [94, 106], [94, 6], [20, 6]]);
  const partial = scene({ a: edge([0, 0], [100, 100], { bends: [[0, 100]] }), z: edge([0, 100], [100, 100]) });
  const shared = byId(api.cleanConnectorsEdit(partial, 'p1', []));
  assert.deepEqual(shared.a.bends, [[0, 100], [20, 94], [80, 94]]);
  assert.deepEqual(shared.z.bends, [[20, 106], [80, 106]]);
  const subset = scene({ a: edge([0, 0], [200, 0]), b: edge([0, 0], [200, 0]), c: edge([0, 0], [200, 0]) });
  const selected = byId(api.cleanConnectorsEdit(subset, 'p1', ['a']));
  assert.deepEqual(selected.a.bends, [[20, -18], [180, -18]]);
  assert.equal(selected.b, undefined);
  assert.equal(selected.c, undefined);
  const authored = scene({ a: edge([0, 0], [200, 0]), z: edge([0, 0], [200, 0], { bends: [[100, 0]], locked: true }) });
  assert.deepEqual(byId(api.cleanConnectorsEdit(authored, 'p1', ['a'])).a.bends, [[20, -12], [180, -12]]);
  const invalid = scene({ e: edge(['missing', 'north'], [100, 0]) });
  assert.throws(() => api.cleanConnectorsEdit(invalid, 'p1', []), /endpoints must reference existing nodes/);
});

test('clean keeps a full waypoint budget when only part of a route shares a lane', async () => {
  const api = await load();
  const bends = [[10, 0], ...Array.from({ length: 255 }, (_, index) => [index + 11, index % 2 ? 0 : 10])];
  const document = scene({
    a: edge([0, 0], [266, 0], { bends }),
    z: edge([0, 0], [10, 0]),
  });
  const edit = api.cleanConnectorsEdit(document, 'p1', []);
  assert.equal(byId(edit).a.bends.length, 256);
  assert.deepEqual(byId(edit).a.bends[0], [10, -6]);
  assert.deepEqual(byId(edit).z.bends, [[3.33, 6], [6.67, 6]]);
  assert.deepEqual(api.cleanConnectorsEdit(applied(api, document, edit), 'p1', []).operations, []);
  const last = [[0, 0], ...Array.from({ length: 255 }, (_, index) => [index + 1, index % 2 ? 0 : 10])];
  const ending = scene({
    a: edge([0, 0], [266, 0], { bends: last.slice(1).concat([[256, 0]]) }),
    z: edge([256, 0], [266, 0]),
  });
  const tail = api.cleanConnectorsEdit(ending, 'p1', []);
  assert.equal(byId(tail).a.bends.length, 256);
  assert.deepEqual(byId(tail).a.bends.at(-1), [256, -6]);
  assert.deepEqual(api.cleanConnectorsEdit(applied(api, ending, tail), 'p1', []).operations, []);
});

test('clean removes a closed dead-end excursion but preserves intentional self-loops and bound endpoint specs', async () => {
  const api = await load();
  const document = scene({
    a: node([0, 0, 80, 40]),
    b: node([200, 0, 80, 40]),
    excursion: edge([0, 0], [200, 0], { bends: [[50, 0], [50, 50], [0, 0], [100, 0]] }),
    loop: edge(['a', 'north'], ['a', 'north'], { bends: [[0, -20], [80, -20], [90, 30], [0, -20]] }),
  });
  const edit = api.cleanConnectorsEdit(document, 'p1', []);
  assert.deepEqual(byId(edit), { excursion: edge([0, 0], [200, 0]) });
  assert.deepEqual(api.cleanConnectorsEdit(applied(api, document, edit), 'p1', []).operations, []);
  const bound = scene({
    a: node([0, 0, 80, 40]),
    b: node([200, 0, 80, 40]),
    e: edge(['a', 'auto'], ['b', 'auto']),
    z: edge(['a', 'auto'], ['b', 'auto']),
  });
  const lanes = byId(api.cleanConnectorsEdit(bound, 'p1', []));
  assert.deepEqual(lanes.e.from, ['a', 'auto']);
  assert.deepEqual(lanes.e.to, ['b', 'auto']);
  assert.deepEqual(lanes.z.from, ['a', 'auto']);
  assert.deepEqual(lanes.z.to, ['b', 'auto']);
  assert.deepEqual(api.cleanConnectorsEdit(applied(api, bound, api.cleanConnectorsEdit(bound, 'p1', [])), 'p1', []).operations, []);
});
