const assert = require('node:assert/strict');
const test = require('node:test');
const { containerDiagram, drawingDiagram } = require('../fixtures/diagram-fixtures.js');

const modules = Promise.all([
  import('../../src/webview/diagram-layout.mjs'),
  import('../../src/webview/diagram-edits.mjs'),
  import('../../src/webview/diagram-codec.mjs'),
  import('../../src/webview/diagram-transaction.mjs'),
  import('../../src/webview/diagram-geometry.mjs'),
  import('../../src/webview/diagram-containers.mjs'),
]);
const load = async () => Object.assign({}, ...await modules);
const layer = 'app.ledgerboard.layers';

function scene(entries, edges = [], order = [...entries.map(([id]) => id), ...edges.map(([id]) => id)]) {
  const objects = Object.fromEntries(entries);
  for (const [id, from, to, extra = {}] of edges) {
    objects[id] = { kind: 'arrow', from: [from, 'east'], to: [to, 'west'], ...extra };
  }
  return { version: 2, id: 'layout', title: 'Layout', tickets: [], pages: {
    p1: { name: 'Page 1', objects, order },
  }, pageOrder: ['p1'] };
}

function nodes(ids) {
  return ids.map((id, index) => [id, { kind: 'rect', box: [index * 20, index * 15, 80, 40] }]);
}

function applied(api, document, edit) {
  return api.applyTransaction(document, edit.operations).document;
}

function positions(document) {
  return Object.fromEntries(Object.entries(document.pages.p1.objects).filter(([, object]) => object.box)
    .map(([id, object]) => [id, object.box.slice(0, 2)]));
}

function bounds(api, object) {
  return api.nodeBounds(object);
}

test('layered is deterministic in paint order, not ID or object-map order, and keeps its anchor', async () => {
  const api = await load();
  const entries = nodes(['z', 'a', 'm', 'b']);
  const document = scene(entries, [['edgeZ', 'z', 'a'], ['edgeA', 'z', 'm'], ['edgeM', 'a', 'b'], ['edgeB', 'm', 'b']]);
  const edit = api.layoutEdit(document, 'p1', [], { layout: 'layered', direction: 'down' });
  assert.ok(edit.operations.length);
  assert.equal(edit.moved, 4);
  assert.deepEqual(api.layoutEdit(document, 'p1', [], { layout: 'layered', direction: 'down' }), edit);
  const shuffled = structuredClone(document);
  shuffled.pages.p1.objects = Object.fromEntries(Object.entries(shuffled.pages.p1.objects).reverse());
  assert.deepEqual(api.layoutEdit(shuffled, 'p1', [], { layout: 'layered', direction: 'down' }), edit);
  const after = applied(api, document, edit);
  const original = api.unionBounds(entries.map(([, object]) => bounds(api, object)));
  const actual = api.unionBounds(Object.values(after.pages.p1.objects).filter(object => object.box).map(object => bounds(api, object)));
  assert.deepEqual(actual.slice(0, 2), original.slice(0, 2));
  const box = after.pages.p1.objects;
  assert.ok(box.z.box[1] < box.a.box[1] && box.a.box[1] === box.m.box[1] && box.m.box[1] < box.b.box[1]);
  assert.ok(box.a.box[0] < box.m.box[0], 'siblings retain paint order for ties');
  assert.deepEqual(positions(document), Object.fromEntries(entries.map(([id, object]) => [id, object.box.slice(0, 2)])));
});

test('layered and tree expose all four directions and spacing while grid wraps in paint order', async () => {
  const api = await load();
  const document = scene(nodes(['a', 'b', 'c']), [['ab', 'a', 'b'], ['bc', 'b', 'c']]);
  for (const layout of ['layered', 'tree']) {
    const results = {};
    for (const direction of ['down', 'right', 'up', 'left']) {
      const edit = api.layoutEdit(document, 'p1', [], { layout, direction });
      const box = applied(api, document, edit).pages.p1.objects;
      results[direction] = box;
      const p = (id) => box[id].box;
      if (direction === 'down') assert.ok(p('a')[1] < p('b')[1] && p('b')[1] < p('c')[1]);
      if (direction === 'right') assert.ok(p('a')[0] < p('b')[0] && p('b')[0] < p('c')[0]);
      if (direction === 'up') assert.ok(p('a')[1] > p('b')[1] && p('b')[1] > p('c')[1]);
      if (direction === 'left') assert.ok(p('a')[0] > p('b')[0] && p('b')[0] > p('c')[0]);
      assert.deepEqual(api.unionBounds(Object.values(box).filter(object => object.box).map(object => bounds(api, object))).slice(0, 2), [0, 0]);
    }
    assert.deepEqual(results.down.a.box.slice(2), [80, 40]);
    const compact = api.layoutEdit(document, 'p1', [], { layout, spacing: 'compact' });
    const spacious = api.layoutEdit(document, 'p1', [], { layout, spacing: 'spacious' });
    const normal = api.layoutEdit(document, 'p1', [], { layout });
    const y = edit => applied(api, document, edit).pages.p1.objects.b.box[1];
    assert.ok(y(compact) < y(normal) && y(normal) < y(spacious));
  }
  const grid = scene(nodes(['z', 'a', 'm', 'b', 'n', 'q']));
  const edit = api.layoutEdit(grid, 'p1', [], { layout: 'grid' });
  const box = applied(api, grid, edit).pages.p1.objects;
  assert.deepEqual(['z', 'a', 'm'].map(id => box[id].box[1]), [0, 0, 0]);
  assert.deepEqual(['b', 'n', 'q'].map(id => box[id].box[1]), [80, 80, 80]);
  assert.ok(box.z.box[0] < box.a.box[0] && box.a.box[0] < box.m.box[0]);
});

test('layered breaks cycles in paint order and handles self-loops, parallel and labelled connectors', async () => {
  const api = await load();
  const document = scene(nodes(['a', 'b', 'c']), [
    ['first', 'a', 'b', { text: 'one', bends: [[10, 20]], style: { labelPosition: 0.25 } }],
    ['second', 'a', 'b', { text: 'two' }],
    ['back', 'b', 'a'],
    ['loop', 'b', 'b'],
    ['forward', 'b', 'c'],
    ['cycle', 'c', 'a'],
  ]);
  const edit = api.layoutEdit(document, 'p1', []);
  const box = applied(api, document, edit).pages.p1.objects;
  assert.ok(box.a.box[1] < box.b.box[1] && box.b.box[1] < box.c.box[1]);
  assert.deepEqual(box.first.from, ['a', 'auto']);
  assert.deepEqual(box.first.to, ['b', 'auto']);
  assert.equal(box.first.bends, undefined);
  assert.deepEqual(box.first.style, { labelPosition: 0.25 });
  assert.deepEqual(box.loop.from, ['b', 'auto']);
  assert.deepEqual(box.loop.to, ['b', 'auto']);
  assert.deepEqual(box.back.from, ['b', 'auto']);
  assert.equal(api.writeDiagram(applied(api, document, edit)), api.writeDiagram(applied(api, document, api.layoutEdit(document, 'p1', []))));
  const off = applied(api, document, api.layoutEdit(document, 'p1', [], { rerouteConnectors: false })).pages.p1.objects;
  assert.deepEqual(off.first.from, ['a', 'east']);
  assert.deepEqual(off.first.bends, [[10, 20]]);
  assert.deepEqual(off.first.style, { labelPosition: 0.25 });
  const plain = scene(nodes(['a', 'b']), [['edge', 'a', 'b']]);
  const labelled = scene(nodes(['a', 'b']), [['edge', 'a', 'b', { text: 'This connector has a deliberately long label with many words to wrap' }]]);
  const gap = item => {
    const page = applied(api, item, api.layoutEdit(item, 'p1', [])).pages.p1;
    return page.objects.b.box[1] - page.objects.a.box[1] - 40;
  };
  assert.ok(gap(labelled) > gap(plain), 'connector labels reserve room between ranks');
});

test('bounded barycentre sweeps reduce crossings and long edges use only virtual nodes', async () => {
  const api = await load();
  const document = scene(nodes(['a', 'b', 'c', 'd', 'e']), [
    ['ad', 'a', 'd'], ['bc', 'b', 'c'], ['de', 'd', 'e'], ['long', 'a', 'e'],
  ]);
  const edit = api.layoutEdit(document, 'p1', []);
  const page = applied(api, document, edit).pages.p1;
  assert.ok(page.objects.a.box[0] < page.objects.b.box[0]);
  assert.ok(page.objects.d.box[0] < page.objects.c.box[0], 'the crossing is reduced by the barycentre sweep');
  assert.deepEqual(page.order, document.pages.p1.order);
  assert.equal(Object.keys(page.objects).some(id => id.startsWith('v:')), false);
  assert.deepEqual(edit, api.layoutDiagram(document, 'p1', []));
});

test('tree forests choose the selected root or the first root and pack disconnected components', async () => {
  const api = await load();
  const document = scene(nodes(['a', 'b', 'c', 'd', 'e']), [['ab', 'a', 'b'], ['ac', 'a', 'c'], ['de', 'd', 'e']]);
  const edit = api.layoutEdit(document, 'p1', ['b', 'a', 'c', 'd', 'e'], { layout: 'tree' });
  const box = applied(api, document, edit).pages.p1.objects;
  assert.ok(box.b.box[1] < box.a.box[1] && box.a.box[1] < box.c.box[1]);
  assert.ok(box.d.box[0] > box.a.box[0] + 80, 'disconnected components are packed with a gap');
  const first = applied(api, document, api.layoutEdit(document, 'p1', [], { layout: 'tree' })).pages.p1.objects;
  assert.ok(first.a.box[1] < first.b.box[1] && first.a.box[1] < first.c.box[1]);
  const layered = applied(api, document, api.layoutEdit(document, 'p1', [])).pages.p1.objects;
  assert.ok(layered.d.box[0] > layered.a.box[0] + 80);
});

test('ordinary groups move as units, containers lay out and fit internally, and nested containers fit in order', async () => {
  const api = await load();
  const document = containerDiagram();
  const page = document.pages.p1;
  page.objects.group = { kind: 'group', members: ['x', 'y'] };
  page.objects.x = { kind: 'rect', box: [800, 100, 60, 40] };
  page.objects.y = { kind: 'rect', box: [850, 160, 60, 40] };
  page.order.push('group', 'x', 'y');
  page.objects.inner = { kind: 'group', members: ['innerFrame', 'i', 'j'], extensions: {
    'app.ledgerboard.container': { frame: 'innerFrame', fit: true, pad: 12 },
  } };
  page.objects.innerFrame = { kind: 'shape', shape: 'basic.frame', box: [120, 100, 180, 140] };
  page.objects.i = { kind: 'rect', box: [140, 120, 50, 30] };
  page.objects.j = { kind: 'rect', box: [180, 160, 50, 30] };
  page.objects.outer.members.push('inner');
  page.order.push('inner', 'innerFrame', 'i', 'j');
  const edit = api.layoutEdit(document, 'p1', []);
  const after = applied(api, document, edit);
  const box = after.pages.p1.objects;
  assert.equal(box.group.kind, 'group');
  assert.deepEqual(box.group.members, ['x', 'y']);
  assert.deepEqual([box.y.box[0] - box.x.box[0], box.y.box[1] - box.x.box[1]], [50, 60]);
  assert.ok(box.innerFrame.box[2] >= 50 && box.innerFrame.box[3] >= 30);
  assert.deepEqual(box.frame.box, api.containerFitBox(after.pages.p1, 'outer'));
  assert.deepEqual(box.innerFrame.box, api.containerFitBox(after.pages.p1, 'inner'));
  const history = api.createHistory();
  const committed = api.commitEdit(history, document, edit.operations);
  const undone = api.undoEdit(history, committed);
  assert.equal(api.writeDiagram(undone), api.writeDiagram(document));
  assert.equal(api.writeDiagram(api.redoEdit(history, undone)), api.writeDiagram(committed));
});

test('locked, hidden and unconnected shapes stay fixed and are obstacles; nothing movable reports why', async () => {
  const api = await load();
  const document = scene(nodes(['a', 'b', 'c', 'd']), [['ab', 'a', 'b']]);
  const page = document.pages.p1;
  page.extensions = { [layer]: [{ id: 'base', name: 'Base' }, { id: 'secret', name: 'Secret', hidden: true }] };
  page.objects.c.locked = true;
  page.objects.c.box = [0, 100, 80, 40];
  page.objects.d.box = [120, 100, 80, 40];
  page.objects.d.extensions = { [layer]: 'secret' };
  const edit = api.layoutEdit(document, 'p1', [], { leaveUnconnected: true });
  const box = applied(api, document, edit).pages.p1.objects;
  assert.deepEqual(box.c, page.objects.c);
  assert.deepEqual(box.d, page.objects.d);
  assert.equal(edit.operations.some(operation => operation.id === 'c' || operation.id === 'd'), false);
  for (const id of ['a', 'b']) {
    const current = bounds(api, box[id]);
    for (const obstacle of ['c', 'd']) {
      const fixed = bounds(api, box[obstacle]);
      assert.equal(current[0] < fixed[2] && current[2] > fixed[0] && current[1] < fixed[3] && current[3] > fixed[1], false, `${id} must avoid ${obstacle}`);
    }
  }
  const fixed = api.layoutEdit(document, 'p1', ['c', 'd']);
  assert.equal(fixed.operations.length, 0);
  assert.ok(['locked', 'hidden'].includes(fixed.reason));
  const single = api.layoutEdit(document, 'p1', ['a']);
  assert.equal(single.operations.length, 0);
  assert.equal(single.reason, 'single');
  const isolated = scene(nodes(['a', 'b']));
  assert.equal(api.layoutEdit(isolated, 'p1', [], { leaveUnconnected: true }).reason, 'unconnected');
});

test('Auto layout fits a fixed-size frame when it lays out its contents, but a locked neighbour keeps it put', async () => {
  const api = await load();
  const document = containerDiagram();
  const page = document.pages.p1;
  page.objects.outer.extensions['app.ledgerboard.container'].fit = false;
  page.objects.a.box = [50, 80, 80, 60];
  page.objects.b.box = [220, 160, 80, 60];
  const fixed = api.layoutEdit(document, 'p1', ['outer']);
  const next = applied(api, document, fixed).pages.p1;
  assert.deepEqual(next.objects.frame.box, api.containerFitBox(next, 'outer'));
  assert.equal(next.objects.outer.extensions['app.ledgerboard.container'].fit, false);
  assert.notDeepEqual(next.objects.a.box, page.objects.a.box);
  assert.equal(next.objects.outer.members.includes('frame'), true);
  page.objects.b.locked = true;
  const locked = api.layoutEdit(document, 'p1', []);
  const box = applied(api, document, locked).pages.p1.objects;
  assert.deepEqual(box.b, page.objects.b);
  assert.deepEqual(box.frame, page.objects.frame);
});

test('Auto layout fits laid-out fixed boundaries inside out without changing their setting', async () => {
  const api = await load();
  const document = containerDiagram();
  const page = document.pages.p1;
  page.objects.outer.extensions['app.ledgerboard.container'].fit = false;
  page.objects.inner = { kind: 'group', members: ['innerFrame', 'i', 'j'], extensions: {
    'app.ledgerboard.container': { frame: 'innerFrame', fit: false, pad: 12 },
  } };
  page.objects.innerFrame = { kind: 'shape', shape: 'basic.frame', box: [200, 100, 160, 140] };
  page.objects.i = { kind: 'rect', box: [215, 125, 50, 30] };
  page.objects.j = { kind: 'rect', box: [270, 180, 50, 30] };
  page.objects.outer.members.push('inner');
  page.order.push('inner', 'innerFrame', 'i', 'j');
  const edit = api.layoutEdit(document, 'p1', ['outer']);
  const after = applied(api, document, edit).pages.p1;
  assert.ok(edit.operations.some(operation => operation.id === 'innerFrame'), 'the inner fixed frame is laid out');
  assert.ok(edit.operations.some(operation => operation.id === 'frame'), 'the outer fixed frame follows its contents');
  assert.deepEqual(after.objects.innerFrame.box, api.containerFitBox(after, 'inner'));
  assert.deepEqual(after.objects.frame.box, api.containerFitBox(after, 'outer'));
  assert.equal(after.objects.inner.extensions['app.ledgerboard.container'].fit, false);
  assert.equal(after.objects.outer.extensions['app.ledgerboard.container'].fit, false);
});

test('an explicitly selected empty, locked or hidden container reports why nothing can move', async () => {
  const api = await load();
  const scenarios = [
    ['empty', page => { page.objects.outer.members = ['frame']; }, 'empty'],
    ['locked frame', page => { page.objects.frame.locked = true; }, 'locked'],
    ['locked group', page => { page.objects.outer.locked = true; }, 'locked'],
    ['hidden frame', page => {
      page.extensions = { [layer]: [{ id: 'base', name: 'Base' }, { id: 'secret', name: 'Secret', hidden: true }] };
      page.objects.frame.extensions = { [layer]: 'secret' };
    }, 'hidden'],
    ['hidden group', page => {
      page.extensions = { [layer]: [{ id: 'base', name: 'Base' }, { id: 'secret', name: 'Secret', hidden: true }] };
      page.objects.outer.extensions = { ...page.objects.outer.extensions, [layer]: 'secret' };
    }, 'hidden'],
  ];
  for (const [name, prepare, reason] of scenarios) {
    const document = containerDiagram();
    const page = document.pages.p1;
    prepare(page);
    const edit = api.layoutEdit(document, 'p1', ['outer']);
    assert.equal(edit.reason, reason, name);
    assert.deepEqual(edit.operations, [], name);
    assert.equal(edit.moved, 0, name);
  }
  const single = containerDiagram();
  const page = single.pages.p1;
  page.objects.outer.members = ['frame', 'a'];
  page.objects.outer.extensions['app.ledgerboard.container'].fit = false;
  page.objects.a.box = [24, 56, 80, 60];
  const edit = api.layoutEdit(single, 'p1', ['outer']);
  assert.equal(edit.reason, 'single');
  assert.deepEqual(edit.operations, []);
});

test('an explicitly selected container keeps nested fitting and prefers the first specific nested reason', async () => {
  const api = await load();
  const document = containerDiagram();
  const page = document.pages.p1;
  page.objects.outer.members = ['frame', 'inner'];
  page.objects.outer.extensions['app.ledgerboard.container'].fit = false;
  page.objects.inner = { kind: 'group', members: ['innerFrame'], extensions: {
    'app.ledgerboard.container': { frame: 'innerFrame', fit: false },
  } };
  page.objects.innerFrame = { kind: 'shape', shape: 'basic.frame', box: [24, 56, 100, 80] };
  page.order.push('inner', 'innerFrame');
  const edit = api.layoutEdit(document, 'p1', ['outer']);
  assert.equal(edit.reason, 'empty');
  assert.deepEqual(edit.operations, []);

  const fitted = containerDiagram();
  const fittedPage = fitted.pages.p1;
  fittedPage.objects.empty = { kind: 'group', members: ['emptyFrame'], extensions: {
    'app.ledgerboard.container': { frame: 'emptyFrame', fit: true },
  } };
  fittedPage.objects.emptyFrame = { kind: 'shape', shape: 'basic.frame', box: [200, 200, 100, 80] };
  fittedPage.objects.inner = { kind: 'group', members: ['innerFrame', 'a'], extensions: {
    'app.ledgerboard.container': { frame: 'innerFrame', fit: true },
  } };
  fittedPage.objects.innerFrame = { kind: 'shape', shape: 'basic.frame', box: [0, 0, 200, 150] };
  fittedPage.objects.outer.members = ['frame', 'empty', 'inner', 'b'];
  fittedPage.objects.a.box = [40, 80, 80, 60];
  fittedPage.order.push('empty', 'emptyFrame', 'inner', 'innerFrame');
  const after = applied(api, fitted, api.layoutEdit(fitted, 'p1', ['outer']));
  assert.deepEqual(after.pages.p1.objects.empty.members, ['emptyFrame']);
  assert.deepEqual(after.pages.p1.objects.innerFrame.box, api.containerFitBox(after.pages.p1, 'inner'));
  assert.deepEqual(after.pages.p1.objects.frame.box, api.containerFitBox(after.pages.p1, 'outer'));
});

test('groups carry ink and free connector geometry, and unselected shapes remain obstacles', async () => {
  const api = await load();
  const document = scene(nodes(['a', 'b', 'c']), []);
  const page = document.pages.p1;
  page.objects.group = { kind: 'group', members: ['a', 'ink', 'edge'] };
  page.objects.ink = { kind: 'ink', chunks: [[[10, 10], [15, 15]]] };
  page.objects.edge = { kind: 'arrow', from: ['a', 'east'], to: [160, 120], bends: [[80, 100]] };
  page.objects.bound = { kind: 'arrow', from: ['a', 'east'], to: ['b', 'west'] };
  page.objects.group.members.push('bound');
  page.order.push('group', 'ink', 'edge', 'bound');
  const edit = api.layoutEdit(document, 'p1', ['a', 'b'], { reroute: false });
  const box = applied(api, document, edit).pages.p1.objects;
  assert.deepEqual(edit.select, ['a', 'b']);
  assert.deepEqual(box.c, page.objects.c);
  assert.notDeepEqual(box.ink, page.objects.ink);
  assert.notDeepEqual(box.edge.to, page.objects.edge.to);
  assert.deepEqual(box.edge.bends, [[box.a.box[0] + 80, box.a.box[1] + 100]]);
  assert.deepEqual(box.bound.from, page.objects.bound.from);
  assert.equal(api.layoutEdit(document, 'p1', ['ink']).reason, 'single');
});

test('options aliases, explicit IDs and an unchanged arrangement report without an empty edit', async () => {
  const api = await load();
  const document = scene(nodes(['a', 'b']), [['ab', 'a', 'b']]);
  const first = api.layoutEdit(document, 'p1', { layout: 'grid', direction: 'LR', spacing: 'compact', reroute: false, keepUnconnected: true });
  assert.deepEqual(api.layoutEdit(document, 'p1', [], { layout: 'grid', direction: 'right', spacing: 'compact', rerouteConnectors: false, leaveUnconnected: true }), first);
  assert.equal(api.layoutEdit(document, 'p1', ['missing']).reason, 'empty');
  assert.equal(api.layoutEdit(document, 'p1', 'a').reason, 'single');
  assert.throws(() => api.layoutEdit(document, 'p1', [], { direction: 3 }), /direction/i);
  assert.throws(() => api.layoutEdit(document, 'p1', [], { rerouteConnectors: 1 }), /booleans/i);
  const arranged = scene([['a', { kind: 'rect', box: [0, 0, 80, 40] }], ['b', { kind: 'rect', box: [0, 80, 80, 40] }]], [['ab', 'a', 'b']]);
  const none = api.layoutEdit(arranged, 'p1', [], { reroute: false, rootId: 'missing' });
  assert.equal(none.operations.length, 0);
  assert.equal(none.reason, 'unchanged');
});

test('horizontal shelves wrap and long labelled edges compress without exceeding coordinates', async () => {
  const api = await load();
  const separate = scene(nodes(['a', 'b', 'c', 'd', 'e', 'f']));
  const horizontal = applied(api, separate, api.layoutEdit(separate, 'p1', [], { direction: 'right' })).pages.p1.objects;
  assert.ok(horizontal.c.box[0] > 0 && horizontal.c.box[1] === 0 && horizontal.d.box[0] > 0 && horizontal.d.box[1] > 0,
    'disconnected components wrap into another shelf');
  const vertical = applied(api, separate, api.layoutEdit(separate, 'p1', [], { direction: 'down' })).pages.p1.objects;
  assert.ok(vertical.c.box[0] === 0 && vertical.c.box[1] > 0);
  const entries = Array.from({ length: 22 }, (_, index) => [`n${index}`, { kind: 'rect', box: [0, index, 80, 4500] }]);
  const edges = entries.slice(1).map(([id], index) => [`e${index}`, `n${index}`, id]);
  const tall = scene(entries, edges);
  const spacious = api.layoutEdit(tall, 'p1', [], { spacing: 'spacious' });
  const last = applied(api, tall, spacious).pages.p1.objects.n21.box;
  assert.ok(last[1] + last[3] <= 100000);
  assert.ok(last[1] > 0);
  const words = scene(nodes(['a', 'b']), [['edge', 'a', 'b', { text: 'x'.repeat(100), style: { fontSize: 200 } }]]);
  assert.ok(api.layoutEdit(words, 'p1', [], { direction: 'right' }).operations.length);
});

test('selection across nested container scopes and a locked frame keep their boundaries', async () => {
  const api = await load();
  const document = containerDiagram();
  const page = document.pages.p1;
  delete page.objects.outer.extensions['app.ledgerboard.container'].pad;
  page.objects.inner = { kind: 'group', members: ['innerFrame', 'i'], extensions: {
    'app.ledgerboard.container': { frame: 'innerFrame', fit: true },
  } };
  page.objects.innerFrame = { kind: 'shape', shape: 'basic.frame', box: [80, 100, 120, 100] };
  page.objects.i = { kind: 'rect', box: [100, 120, 40, 30] };
  page.objects.outer.members.push('inner');
  page.order.push('inner', 'innerFrame', 'i');
  page.objects.sibling = { kind: 'group', members: ['siblingFrame'], extensions: {
    'app.ledgerboard.container': { frame: 'siblingFrame', fit: true },
  } };
  page.objects.siblingFrame = { kind: 'shape', shape: 'basic.frame', box: [400, 100, 120, 100] };
  page.objects.outer.members.push('sibling');
  page.order.push('sibling', 'siblingFrame');
  const nested = api.layoutEdit(document, 'p1', ['i', 'a']);
  const box = applied(api, document, nested).pages.p1.objects;
  assert.deepEqual(box.inner.members, ['innerFrame', 'i']);
  const explicit = api.layoutEdit(document, 'p1', ['outer', 'c']);
  assert.ok(explicit.operations.length);
  const alias = api.layoutEdit(document, 'p1', 'frame');
  assert.ok(alias.operations.length);
  assert.ok(api.layoutEdit(document, 'p1', ['inner']).operations.length);
  assert.ok(api.layoutEdit(document, 'p1', []).operations.length);
  page.objects.frame.locked = true;
  const locked = api.layoutEdit(document, 'p1', []);
  assert.deepEqual(applied(api, document, locked).pages.p1.objects.frame, page.objects.frame);
});

test('tree cycles choose the first paint-order root when an explicit root is missing', async () => {
  const api = await load();
  const document = scene(nodes(['a', 'b', 'c']), [['ab', 'a', 'b'], ['bc', 'b', 'c'], ['ca', 'c', 'a']]);
  const edit = api.layoutEdit(document, 'p1', [], { layout: 'tree', rootId: 'missing' });
  const box = applied(api, document, edit).pages.p1.objects;
  assert.ok(box.a.box[1] < box.b.box[1] && box.b.box[1] === box.c.box[1]);
});

test('an obstacle at the coordinate edge cannot force a layout outside the drawing', async () => {
  const api = await load();
  const document = scene([['a', { kind: 'rect', box: [99900, 99900, 80, 40] }],
    ['b', { kind: 'rect', box: [99920, 99920, 80, 40] }],
    ['fixed', { kind: 'rect', box: [99920, 99920, 80, 40], locked: true }]], [['ab', 'a', 'b']]);
  const edit = api.layoutEdit(document, 'p1', ['a', 'b']);
  assert.equal(edit.reason, 'bounds');
  assert.equal(edit.operations.length, 0);
});

test('the virtual-node cap still lays out long parallel edges without adding document objects', async () => {
  const api = await load();
  const entries = Array.from({ length: 100 }, (_, index) => [`n${index}`, { kind: 'rect', box: [index, index, 20, 10] }]);
  const edges = entries.slice(1).map(([id], index) => [`e${index}`, `n${index}`, id]);
  for (let index = 0; index < 130; index++) edges.push([`long${index}`, 'n0', 'n99']);
  const document = scene(entries, edges);
  const edit = api.layoutEdit(document, 'p1', []);
  assert.deepEqual(applied(api, document, edit).pages.p1.order, document.pages.p1.order);
  assert.ok(edit.operations.length);
});

test('rotated real bounds and a locked obstacle separate moving shapes; version 1 uses facing ports', async () => {
  const api = await load();
  const document = scene([['a', { kind: 'rect', box: [0, 0, 80, 40], rotation: 45 }],
    ['b', { kind: 'rect', box: [100, 0, 80, 40], rotation: 45 }],
    ['fixed', { kind: 'rect', box: [0, 75, 80, 40], locked: true }]], [['ab', 'a', 'b']]);
  const edit = api.layoutEdit(document, 'p1', ['a', 'b']);
  const box = applied(api, document, edit).pages.p1.objects;
  assert.deepEqual(box.fixed, document.pages.p1.objects.fixed);
  assert.ok(box.b.box[1] >= box.a.box[1] + 84);
  const overlap = (a, b) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
  assert.equal(overlap(bounds(api, box.b), bounds(api, box.fixed)), false);
  const legacy = { version: 1, id: 'legacy', title: 'Legacy', tickets: [], pages: {
    p1: { name: 'Page 1', objects: { a: { kind: 'rect', box: [0, 0, 80, 40] }, b: { kind: 'rect', box: [100, 0, 80, 40] },
      e: { kind: 'arrow', from: ['a', 'east'], to: ['b', 'west'] } }, order: ['a', 'b', 'e'] },
  }, pageOrder: ['p1'] };
  const old = api.layoutEdit(legacy, 'p1', [], { direction: 'right' });
  const edge = applied(api, legacy, old).pages.p1.objects.e;
  assert.deepEqual(edge.from, ['a', 'east']);
  assert.deepEqual(edge.to, ['b', 'west']);
});

test('the edit validates options and keeps locked and hidden data byte-for-byte when undoing', async () => {
  const api = await load();
  const document = drawingDiagram();
  const before = api.writeDiagram(document);
  const edit = api.layoutEdit(document, 'main', []);
  const after = applied(api, document, edit);
  assert.equal(api.writeDiagram(api.applyTransaction(after, api.applyTransaction(document, edit.operations).inverse).document), before);
  assert.throws(() => api.layoutEdit(document, 'main', [], { layout: 'force' }), /layout/i);
  assert.throws(() => api.layoutEdit(document, 'main', [], { direction: 'diagonal' }), /direction/i);
  assert.throws(() => api.layoutEdit(document, 'main', [], { spacing: 'wide' }), /spacing/i);
});

test('rank hints position unhinted neighbours, compact empty tiers and validate local options', async () => {
  const api = await load();
  const document = scene(nodes(['a', 'b', 'c', 'd']), [['ab', 'a', 'b'], ['bc', 'b', 'c'], ['cd', 'c', 'd']]);
  const edit = api.layoutEdit(document, 'p1', [], { direction: 'right', rank: { a: 0, c: 2, d: 99 } });
  const objects = applied(api, document, edit).pages.p1.objects;
  assert.ok(objects.a.box[0] < objects.b.box[0] && objects.b.box[0] < objects.c.box[0] && objects.c.box[0] < objects.d.box[0]);
  assert.ok(objects.d.box[0] < 1000, 'empty tiers are compacted instead of reserving 99 layers');
  const tied = applied(api, document, api.layoutEdit(document, 'p1', [], { direction: 'right', rank: { a: 0, b: 0 } })).pages.p1.objects;
  assert.equal(tied.a.box[0], tied.b.box[0], 'equal hints share a layer');
  const reverse = applied(api, document, api.layoutEdit(document, 'p1', [], { direction: 'right', rank: { c: 0 } })).pages.p1.objects;
  assert.ok(reverse.b.box[0] < reverse.c.box[0], 'an unhinted parent can precede an explicitly early successor');
  const conflict = applied(api, document, api.layoutEdit(document, 'p1', [], { direction: 'right', rank: { a: 2, c: 0 } })).pages.p1.objects;
  assert.ok(conflict.c.box[0] < conflict.a.box[0] && conflict.a.box[0] < conflict.b.box[0],
    'an unhinted node follows its hinted predecessor when the explicit ranks conflict');
  assert.deepEqual(api.normalizeDiagramLayoutOptions({ rank: Object.assign(Object.create(null), { a: 1 }) }).rank, new Map([['a', 1]]));
  for (const rank of [[], { bad: -1 }, { a: 1.5 }, { a: 100 }, Object.fromEntries(Array.from({ length: 101 }, (_, index) => [`n${index}`, 0]))]) {
    assert.throws(() => api.layoutEdit(document, 'p1', [], { rank }), /rank/i);
  }
  const edge = scene(nodes(['a', 'b']), [['ab', 'a', 'b']]);
  edge.pages.p1.objects.a.box = [99900, 0, 100, 60];
  edge.pages.p1.objects.b.box = [99900, 80, 100, 60];
  const out = api.layoutEdit(edge, 'p1', [], { direction: 'right' });
  assert.equal(out.reason, 'bounds');
  assert.deepEqual(out.operations, []);
});
