const assert = require('node:assert/strict');
const test = require('node:test');
const { containerDiagram } = require('../fixtures/diagram-fixtures.js');

const modules = Promise.all([
  import('../../src/webview/diagram-containers.mjs'),
  import('../../src/webview/diagram-edits.mjs'),
  import('../../src/webview/diagram-codec.mjs'),
  import('../../src/webview/diagram-transaction.mjs'),
  import('../../src/webview/diagram-packs.mjs'),
  import('../../src/webview/diagram-routing.mjs'),
  import('../../src/webview/diagram-render.mjs'),
  import('../../src/webview/diagram-mermaid.mjs'),
  import('../../src/webview/diagram-pack-basic.mjs'),
  import('../../src/webview/diagram-studio-store.mjs'),
  import('../../src/webview/diagram-canvas-gestures.mjs'),
  import('../../src/webview/diagram-inspector-model.mjs'),
  import('../../src/webview/diagram-layers.mjs'),
]);
const load = async () => Object.assign({}, ...await modules);
const key = 'app.ledgerboard.container';
const layer = 'app.ledgerboard.layers';
const fixed = () => {
  let index = 0;
  return () => ((index++ % 37) / 37);
};
const pageOf = document => document.pages.p1;

function apply(api, document, edit) {
  assert.ok(edit.operations.length, 'expected an edit');
  const before = api.writeDiagram(document);
  const { document: after, inverse } = api.applyTransaction(document, edit.operations);
  assert.equal(api.writeDiagram(api.applyTransaction(after, inverse).document), before);
  return after;
}

function changes(edit) {
  return Object.fromEntries(edit.operations.filter(item => item.op === 'putObject').map(item => [item.id, item.object]));
}

test('a pack container inserts an empty, fixed group and a frame behind it', async () => {
  const api = await load();
  const document = containerDiagram();
  const page = pageOf(document);
  page.objects = {};
  page.order = [];
  assert.equal(api.resolveShape('basic.frame').container, true);
  assert.equal(api.resolveShape('basic.brace-left').container, undefined);
  const edit = api.insertShapeEdit(document, 'p1', { ref: 'basic.frame', at: [200, 100], random: fixed() });
  const after = apply(api, document, edit);
  const [id] = edit.select;
  const group = pageOf(after).objects[id];
  assert.equal(group.kind, 'group');
  assert.deepEqual(group.extensions[key], { frame: group.members[0], fit: false, pad: 24 });
  assert.deepEqual(pageOf(after).objects[group.members[0]].box, [50, 10, 300, 180]);
  assert.equal(pageOf(after).order[0], group.members[0]);
  assert.equal(api.containerName(pageOf(after), id), 'Container');
});

test('every Azure boundary inserts as an empty, named, fixed container', async () => {
  const api = await load();
  for (const name of ['subscription', 'resource-group', 'virtual-network', 'subnet', 'region', 'availability-zone']) {
    const document = containerDiagram();
    pageOf(document).objects = {};
    pageOf(document).order = [];
    const ref = `azure-groups.${name}`;
    const edit = api.insertShapeEdit(document, 'p1', { ref, at: [200, 100], text: name, random: fixed() });
    const after = apply(api, document, edit);
    const [id] = edit.select;
    const group = pageOf(after).objects[id];
    assert.equal(group.kind, 'group');
    assert.deepEqual(group.extensions[key], { frame: group.members[0], fit: false, pad: 24 });
    assert.deepEqual(group.members.length, 1);
    assert.equal(pageOf(after).objects[group.members[0]].shape, ref);
    assert.equal(pageOf(after).objects[group.members[0]].style.fill, 'none');
    assert.equal(api.containerName(pageOf(after), id), name);
  }
});

test('every AWS group inserts as an empty, named, fixed container', async () => {
  const api = await load();
  for (const name of ['aws-cloud', 'region', 'availability-zone', 'vpc', 'public-subnet', 'private-subnet', 'security-group', 'auto-scaling-group']) {
    const document = containerDiagram();
    pageOf(document).objects = {};
    pageOf(document).order = [];
    const ref = `aws-groups.${name}`;
    const edit = api.insertShapeEdit(document, 'p1', { ref, at: [200, 100], text: name, random: fixed() });
    const after = apply(api, document, edit);
    const [id] = edit.select;
    const group = pageOf(after).objects[id];
    assert.equal(group.kind, 'group');
    assert.deepEqual(group.extensions[key], { frame: group.members[0], fit: false, pad: 24 });
    assert.equal(group.members.length, 1);
    assert.equal(pageOf(after).objects[group.members[0]].shape, ref);
    assert.equal(pageOf(after).objects[group.members[0]].style.fill, 'none');
    assert.equal(api.containerName(pageOf(after), id), name);
  }
});

test('a placed boundary keeps its size and grows only over an edge in the same undo step', async () => {
  const api = await load();
  const document = containerDiagram();
  pageOf(document).objects = {};
  pageOf(document).order = [];
  const created = api.insertShapeEdit(document, 'p1', {
    ref: 'cloud-boundaries.azure-virtual-network', at: [200, 200], text: 'Virtual network', random: fixed(),
  });
  const [group] = created.select;
  const first = apply(api, document, created);
  const frame = pageOf(first).objects[group].members[0];
  const original = [50, 110, 300, 180];
  assert.deepEqual(pageOf(first).objects[frame].box, original);
  assert.equal(pageOf(first).objects[group].extensions[key].fit, false);

  const inside = api.insertShapeEdit(first, 'p1', {
    ref: 'services.container', box: [124, 148, 112, 104], text: 'Container Apps', random: fixed(),
  });
  assert.equal(changes(inside)[frame], undefined);
  const second = apply(api, first, inside);
  assert.deepEqual(pageOf(second).objects[frame].box, original);
  assert.ok(pageOf(second).objects[group].members.includes(inside.select[0]));

  const edge = api.insertShapeEdit(second, 'p1', {
    ref: 'services.database', box: [274, 148, 112, 104], text: 'PostgreSQL', random: fixed(),
  });
  assert.ok(changes(edge)[group].members.includes(edge.select[0]));
  assert.deepEqual(changes(edge)[frame].box, [50, 110, 360, 180]);
  const third = apply(api, second, edge);
  assert.deepEqual(pageOf(third).objects[frame].box, [50, 110, 360, 180]);

  const fit = api.setContainerFitEdit(third, 'p1', group, true);
  assert.equal(changes(fit)[group].extensions[key].fit, true);
  assert.deepEqual(changes(fit)[frame].box, [100, 92, 310, 184]);
  apply(api, third, fit);
});

test('fixed container growth keeps clear edges and grows outward in frame coordinates', async () => {
  const api = await load();
  const page = pageOf(containerDiagram());
  const group = page.objects.outer;
  group.extensions[key] = { frame: 'frame', fit: false, pad: 10 };
  page.objects.a.box = [-10, -20, 20, 20];
  page.objects.b.box = [410, 310, 20, 20];
  assert.deepEqual(api.containerGrowthBox(page, 'outer'), [-20, -62, 460, 402]);
  page.objects.a.box = [10, 10, 20, 20];
  page.objects.b.box = [300, 200, 20, 20];
  assert.equal(api.containerGrowthBox(page, 'outer'), null, 'inside members never shrink a placed frame');
  page.objects.b.box = [410, 310, 20, 20];
  delete group.extensions[key].pad;
  assert.deepEqual(api.containerGrowthBox(page, 'outer'), [0, 0, 454, 354], 'the default padding is 24');
  group.members = ['frame'];
  assert.equal(api.containerGrowthBox(page, 'outer'), null, 'an empty frame stays put');
  assert.equal(api.containerGrowthBox(page, 'missing'), null);
  group.extensions[key].frame = 'missing';
  assert.equal(api.containerGrowthBox(page, 'outer'), null);

  group.extensions[key].frame = 'frame';
  group.extensions[key].pad = 10;
  group.members = ['frame', 'a'];
  page.objects.frame.rotation = 90;
  page.objects.a.box = [0, 0, 20, 20];
  assert.deepEqual(api.containerGrowthBox(page, 'outer'), [-30, -30, 400, 360], 'the rotated bottom grows without moving the opposite edge');
});

test('located library and direct node insertion joins a container and refits it in one transaction', async () => {
  const api = await load();
  const document = containerDiagram();
  const edit = api.insertShapeEdit(document, 'p1', { ref: 'basic.rect', box: [100, 100, 40, 30], random: fixed() });
  const [id] = edit.select;
  assert.ok(changes(edit).outer, 'the explicit library box must update the enclosing group');
  assert.ok(changes(edit).outer.members.includes(id), 'the explicit library box must update the enclosing group');
  assert.deepEqual(changes(edit).frame.box, [26, 24, 298, 220]);
  const after = apply(api, document, edit);
  assert.deepEqual(pageOf(after).objects.outer.members, ['frame', 'a', 'b', id]);

  const centred = api.insertShapeEdit(document, 'p1', { ref: 'rect', at: [150, 120], random: fixed() });
  assert.ok(changes(centred).outer.members.includes(centred.select[0]), 'an explicit centre must also join');
  const direct = api.addNodeEdit(document, 'p1', { kind: 'rect', box: [110, 110, 30, 20], random: fixed() });
  assert.ok(changes(direct).outer.members.includes(direct.select[0]), 'direct node insertion must share the rule');

  const outside = api.insertShapeEdit(document, 'p1', { ref: 'rect', box: [600, 100, 80, 60], random: fixed() });
  assert.equal(changes(outside).outer, undefined, 'an ordinary insertion outside a container stays top-level');
  assert.equal(changes(outside).frame, undefined);
});

test('connected insertion joins only when its located box is inside, and a new container nests empty', async () => {
  const api = await load();
  const document = containerDiagram();
  const connected = api.insertShapeEdit(document, 'p1', {
    ref: 'rect', connectFrom: 'a', box: [110, 110, 30, 20], random: fixed(),
  });
  const [id] = connected.select;
  assert.ok(changes(connected).outer, 'a located connected shape must update the enclosing group');
  assert.ok(changes(connected).outer.members.includes(id));
  const edge = connected.operations.find(operation => operation.op === 'putObject' && operation.object.kind === 'arrow');
  assert.deepEqual(edge.object.from, ['a', 'auto']);
  assert.deepEqual(edge.object.to, [id, 'auto']);
  apply(api, document, connected);

  const automatic = api.insertShapeEdit(document, 'p1', { ref: 'rect', connectFrom: 'a', random: fixed() });
  assert.equal(changes(automatic).outer, undefined, 'automatic connected placement outside the frame stays outside');

  const nested = api.insertShapeEdit(document, 'p1', {
    ref: 'basic.frame', box: [80, 80, 120, 100], random: fixed(),
  });
  const [group] = nested.select;
  const frame = changes(nested)[group].extensions[key].frame;
  assert.deepEqual(changes(nested)[group].members, [frame], 'a new container remains empty');
  assert.ok(changes(nested).outer.members.includes(group), 'the new container joins the enclosing container');
  const after = apply(api, document, nested);
  assert.deepEqual(pageOf(after).objects.outer.members, ['frame', 'a', 'b', group]);
  assert.deepEqual(pageOf(after).objects[group].members, [frame]);

  const directNested = api.addNodeEdit(document, 'p1', {
    kind: 'shape', shape: 'basic.frame', box: [80, 80, 120, 100], random: fixed(),
  });
  const [directGroup] = directNested.select;
  const directFrame = changes(directNested)[directGroup].extensions[key].frame;
  assert.deepEqual(changes(directNested)[directGroup].members, [directFrame]);
  assert.ok(changes(directNested).outer.members.includes(directGroup));
});

test('wrapping and ungrouping keep the frame, selected members and enclosing container', async () => {
  const api = await load();
  const document = containerDiagram();
  const wrapped = api.wrapContainerEdit(document, 'p1', ['a', 'b'], { random: fixed() });
  const after = apply(api, document, wrapped);
  const [id] = wrapped.select;
  const group = pageOf(after).objects[id];
  assert.deepEqual(group.members.slice(1), ['a', 'b']);
  assert.deepEqual(pageOf(after).objects[group.extensions[key].frame].box, [26, 24, 298, 220]);
  assert.deepEqual(pageOf(after).objects.outer.members, ['frame', id]);
  const undone = api.ungroupEdit(after, 'p1', [id]);
  const plain = apply(api, after, undone);
  assert.equal(pageOf(plain).objects[id], undefined);
  assert.equal(pageOf(plain).objects[group.extensions[key].frame].kind, 'shape');
  assert.deepEqual(pageOf(plain).objects.outer.members, ['frame', group.extensions[key].frame, 'a', 'b']);
});

test('fit math uses member bounds, padding and header, including hidden and locked members', async () => {
  const api = await load();
  const document = containerDiagram();
  const page = pageOf(document);
  page.extensions = { [layer]: [{ id: 'base', name: 'Base' }, { id: 'secret', name: 'Secret', hidden: true, locked: true }] };
  page.objects.b.extensions = { [layer]: 'secret' };
  page.objects.b.locked = true;
  assert.deepEqual(api.containerFitBox(page, 'outer'), [26, 24, 298, 220]);
  const edit = api.moveEdit(document, 'p1', ['a'], 10, 5, { membership: false });
  assert.deepEqual(changes(edit).frame.box, [36, 29, 288, 215]);
  assert.equal(edit.operations.filter(operation => operation.op === 'putObject').length, 2);
  apply(api, document, edit);
});

test('empty containers keep their box and rotated frames fit in their own axes', async () => {
  const api = await load();
  const document = containerDiagram();
  const page = pageOf(document);
  page.objects.outer.members = ['frame'];
  assert.deepEqual(api.containerFitBox(page, 'outer'), [0, 0, 400, 300]);
  page.objects.outer.members = ['frame', 'a', 'b'];
  page.objects.frame.rotation = 90;
  assert.deepEqual(api.containerFitBox(page, 'outer'), [97, -15, 188, 330]);
});

test('dragging a shape in or out changes membership and frame in the same undo step', async () => {
  const api = await load();
  const document = containerDiagram();
  const history = api.createHistory();
  const joining = api.moveEdit(document, 'p1', ['c'], -520, 0);
  const inside = api.commitEdit(history, document, joining.operations);
  assert.deepEqual(pageOf(inside).objects.outer.members, ['frame', 'a', 'b', 'c']);
  assert.deepEqual(pageOf(inside).objects.frame.box, [26, 24, 298, 220]);
  const leaving = api.moveEdit(inside, 'p1', ['c'], 720, 0);
  const outside = api.commitEdit(history, inside, leaving.operations);
  assert.deepEqual(pageOf(outside).objects.outer.members, ['frame', 'a', 'b']);
  assert.equal(api.undoEdit(history, outside).pages.p1.objects.c.box[0], 80);
  assert.equal(api.redoEdit(history, inside).pages.p1.objects.c.box[0], 800);
});

test('membership uses strictly more than half the area and the innermost eligible container', async () => {
  const api = await load();
  const document = containerDiagram();
  let page = pageOf(document);
  page.objects.c.box = [360, 100, 80, 60];
  assert.equal(api.containerMembershipTarget(page, 'c'), null, 'exactly half stays outside');
  page.objects.c.box = [359, 100, 80, 60];
  assert.equal(api.containerMembershipTarget(page, 'c'), 'outer');
  page = document.pages.p1 = structuredClone(page);
  page.objects.inner = { kind: 'group', members: ['if', 'a'], extensions: { [key]: { frame: 'if' } } };
  page.objects.if = { kind: 'shape', shape: 'basic.frame', box: [40, 60, 160, 130] };
  page.objects.outer.members = ['frame', 'inner', 'b'];
  page.order = ['frame', 'if', 'a', 'b', 'c', 'e', 'outer', 'inner'];
  page.objects.c.box = [100, 100, 40, 30];
  assert.equal(api.containerMembershipTarget(page, 'c'), 'inner');
  assert.equal(api.containerMembershipTarget(page, 'outer'), null, 'a container cannot join itself or a descendant');
});

test('a locked frame is not a join target but a locked ordinary member still counts for fitting', async () => {
  const api = await load();
  const document = containerDiagram();
  const page = pageOf(document);
  page.objects.frame.locked = true;
  assert.deepEqual(api.containerTargets(page, ['c']), []);
  assert.equal(api.moveIntoContainerEdit(document, 'p1', ['c'], 'outer').reason, 'locked');
  assert.equal(api.setContainerFitEdit(document, 'p1', 'outer', false).reason, 'locked');
  delete page.objects.frame.locked;
  page.objects.b.locked = true;
  assert.deepEqual(api.containerFitBox(page, 'outer'), [26, 24, 298, 220]);
});

test('container extensions validate their frame, direct membership and unique use without changing canonical bytes', async () => {
  const api = await load();
  const document = containerDiagram();
  const page = pageOf(document);
  const source = api.writeDiagram(document);
  assert.equal(api.writeDiagram(api.readDiagram(source).document), source);
  page.objects.outer.extensions[key].fit = 'yes';
  assert.throws(() => api.writeDiagram(document), /fit: expected a boolean/);
  page.objects.outer.extensions[key].fit = true;
  page.objects.outer.members = ['a', 'b'];
  assert.throws(() => api.writeDiagram(document), /frame: must be a direct member/);
  page.objects.outer.members = ['frame', 'a', 'b'];
  page.objects.second = { kind: 'group', members: ['frame'], extensions: { [key]: { frame: 'frame' } } };
  page.order.push('second');
  assert.throws(() => api.writeDiagram(document), /already belongs to a group/);
  page.objects.outer.members = ['a', 'b'];
  assert.throws(() => api.writeDiagram(document), /frame: must be a direct member/);
});

test('membership notices distinguish joins, departures, moves between containers and unchanged parents', async () => {
  const api = await load();
  const document = containerDiagram();
  const before = pageOf(document);
  const joined = apply(api, document, api.moveIntoContainerEdit(document, 'p1', ['c'], 'outer'));
  assert.equal(api.containerMembershipNotice(undefined, before, []), undefined);
  assert.equal(api.containerMembershipNotice(before, undefined, []), undefined);
  assert.equal(api.containerMembershipNotice(before, before, []), undefined);
  assert.equal(api.containerMembershipNotice(before, pageOf(joined), ['c']), 'Joined container Zone.');
  assert.equal(api.containerMembershipNotice(pageOf(joined), before, ['c']), 'Removed from container Zone.');
  assert.equal(api.containerMembershipNotice(before, before, ['c']), undefined);
  const other = structuredClone(document);
  const page = pageOf(other);
  page.objects.other = { kind: 'group', name: 'Other', members: ['of'], extensions: { [key]: { frame: 'of' } } };
  page.objects.of = { kind: 'shape', shape: 'basic.frame', box: [600, 80, 100, 100] };
  page.order.push('other', 'of');
  const moved = apply(api, other, api.moveIntoContainerEdit(other, 'p1', ['a'], 'other'));
  assert.equal(api.containerMembershipNotice(page, pageOf(moved), ['a']), 'Moved from container Zone to container Other.');
  const ordinary = structuredClone(document);
  ordinary.pages.p1.objects.g = { kind: 'group', members: ['c'] };
  ordinary.pages.p1.order.push('g');
  assert.equal(api.containerMembershipNotice(before, pageOf(ordinary), ['c']), undefined);
  const plain = { name: 'Plain', objects: { a: { kind: 'rect', box: [0, 0, 20, 20] } }, order: ['a'] };
  assert.equal(api.containerMembershipNotice(plain, plain, ['a']), undefined);
});

test('nested frames paint and pick inside out, and sibling containers choose the smallest equal-depth body', async () => {
  const api = await load();
  const document = containerDiagram();
  const page = pageOf(document);
  page.objects.inner = { kind: 'group', members: ['if', 'a'], extensions: { [key]: { frame: 'if' } } };
  page.objects.if = { kind: 'shape', shape: 'basic.frame', box: [40, 60, 160, 130] };
  page.objects.outer.members = ['frame', 'inner', 'b'];
  page.order = ['a', 'b', 'if', 'frame', 'c', 'e', 'inner', 'outer'];
  assert.deepEqual(api.containerPaintOrder(page), ['frame', 'if', 'a', 'b', 'c', 'e', 'inner', 'outer']);
  assert.equal(api.preferContainerFrame(page, 'frame', 'if'), 'if');
  assert.equal(api.preferContainerFrame(page, 'if', 'frame'), 'if');
  assert.equal(api.hitTest(page, [45, 65], { groups: true }), 'inner');
  const sibling = containerDiagram();
  const next = pageOf(sibling);
  next.objects.other = { kind: 'group', members: ['of'], extensions: { [key]: { frame: 'of' } } };
  next.objects.of = { kind: 'shape', shape: 'basic.frame', box: [100, 80, 120, 100] };
  next.objects.c.box = [150, 100, 30, 30];
  next.order.push('other', 'of');
  assert.equal(api.containerMembershipTarget(next, 'c'), 'other');
  assert.equal(api.preferContainerFrame(next, 'frame', 'of'), 'of');
  assert.equal(api.preferContainerFrame(next, 'of', 'frame'), 'of');
  api.containerPaintOrder(next);
  const tied = structuredClone(sibling);
  const tie = pageOf(tied);
  tie.objects.outer.name = 'Same';
  tie.objects.frame.text = 'Same';
  tie.objects.other.name = 'Same';
  assert.deepEqual(api.containerTargets(tie, ['c']).map(item => item.id), ['other', 'outer']);
  tie.objects.of.box = [0, 0, 500, 400];
  assert.equal(api.containerMembershipTarget(tie, 'c'), 'outer');
  const repeated = structuredClone(sibling);
  const repeat = pageOf(repeated);
  repeat.objects.outer.members.push('a');
  api.containerPaintOrder(repeat);
  assert.equal(api.containerMembershipTarget(next, 'missing'), null);
  assert.equal(api.containerMembershipTarget(next), null);
  next.objects.zero = { kind: 'ink', chunks: [[[0, 0]]] };
  assert.equal(api.containerMembershipTarget(next, 'zero'), null);
  assert.deepEqual(api.containerBounds(next, ['missing', 'zero']), [0, 0, 0, 0]);
  assert.deepEqual(api.containerBounds(next, ['a', 'a']), [50, 80, 130, 140]);
  next.objects.odd = { kind: 'other' };
  assert.equal(api.containerBounds(next, ['odd']), null);
  assert.deepEqual(api.containerOperations(next, []), []);
});

test('container rotation and label edits target the frame without scaling members', async () => {
  const api = await load();
  const document = containerDiagram();
  const rotated = apply(api, document, api.rotateEdit(document, 'p1', ['outer'], 90));
  assert.equal(pageOf(rotated).objects.frame.rotation, 90);
  assert.equal(pageOf(rotated).objects.outer.extensions[key].fit, false);
  assert.deepEqual(pageOf(rotated).objects.a.box, [50, 80, 80, 60]);
  const frameDirect = apply(api, document, api.rotateEdit(document, 'p1', ['frame'], 15));
  assert.equal(pageOf(frameDirect).objects.frame.rotation, 15);
  assert.equal(pageOf(frameDirect).objects.outer.extensions[key].fit, false);
  const label = apply(api, document, api.setLabelEdit(document, 'p1', 'outer', 'Renamed'));
  assert.equal(pageOf(label).objects.frame.text, 'Renamed');
  assert.equal(api.containerName(pageOf(label), 'outer'), 'Renamed');
  assert.deepEqual(api.inspectorGeometry(pageOf(document), ['outer']), { x: 0, y: 0, width: 400, height: 300, rotation: 0, single: true });
  assert.equal(api.inspectorSummary(pageOf(document), ['outer']).title, 'Container');
  assert.equal(api.containerFitBox(pageOf(document), 'missing'), null);
});

test('wrapping across parents detaches members and Outline keeps generic groups nested', async () => {
  const api = await load();
  const document = containerDiagram();
  const wrapped = apply(api, document, api.wrapContainerEdit(document, 'p1', ['a', 'c'], { random: fixed() }));
  const after = pageOf(wrapped);
  assert.deepEqual(after.objects.outer.members, ['frame', 'b']);
  assert.equal(api.parentGroups(after).get('a'), wrapped.pages.p1.order.at(-1));
  const generic = structuredClone(document);
  const page = pageOf(generic);
  page.objects.g = { kind: 'group', members: ['a', 'b'] };
  page.objects.outer.members = ['frame', 'g'];
  page.objects.free = { kind: 'arrow', from: ['a', 'east'], to: [500, 200] };
  page.order.push('g', 'free');
  const entries = api.outlineEntries(page);
  assert.equal(entries.find(entry => entry.id === 'g').depth, 1);
  assert.equal(entries.find(entry => entry.id === 'a').depth, 2);
  assert.equal(entries.find(entry => entry.id === 'free').depth, 0);
});

test('a hidden frame is not a destination and a visible empty container remains keyboard reachable', async () => {
  const api = await load();
  const document = containerDiagram();
  const page = pageOf(document);
  page.extensions = { [layer]: [{ id: 'base', name: 'Base' }, { id: 'hidden', name: 'Hidden', hidden: true }] };
  page.objects.frame.extensions = { [layer]: 'hidden' };
  assert.deepEqual(api.containerTargets(page, ['c']), []);
  assert.equal(api.moveIntoContainerEdit(document, 'p1', ['c'], 'outer').reason, 'hidden');
  assert.deepEqual(api.containerPaintOrder(api.visibleDiagramPage(page)), api.visibleDiagramPage(page).order);
  page.objects.outer.members = ['frame'];
  assert.deepEqual(api.studioStepSelection(page, [], -1), ['outer']);
  assert.ok(api.outlineEntries(page).some(entry => entry.id === 'outer'));
});

test('ordinary groups, duplicate selections and defensive geometry keep their rules', async () => {
  const api = await load();
  const document = containerDiagram();
  const page = pageOf(document);
  assert.deepEqual(api.moveIntoContainerEdit(document, 'p1', ['a'], 'outer').operations, []);
  assert.deepEqual(api.resizeEdit(document, 'p1', ['outer'], page.objects.frame.box).operations, []);
  assert.deepEqual(api.rotateEdit(document, 'p1', ['outer'], 0).operations, []);
  assert.equal(api.setContainerFitEdit(document, 'p1', 'missing', true).reason, 'unknown-container');
  assert.ok(api.setContainerFitEdit(document, 'p1', 'outer', true).operations.length);
  assert.ok(api.copyPayload(document, 'p1', ['frame']));
  assert.ok(api.fitTextEdit(document, 'p1', ['outer']).operations.every(operation => operation.id !== 'frame'));
  assert.ok(api.inspectorTargets(page, ['frame']).some(([id]) => id === 'frame'));
  assert.deepEqual(api.inspectorTargets(page, ['outer']).map(([id]) => id), ['frame']);
  assert.ok(api.styleEdit(document, 'p1', ['outer'], { fill: '#ffffff' }).operations.some(operation => operation.id === 'frame'));
  assert.ok(api.styleEdit(document, 'p1', ['frame'], { fill: '#ffffff' }).operations.some(operation => operation.id === 'frame'));
  assert.deepEqual(api.moveIntoContainerEdit(document, 'p1', [], 'outer').operations, []);
  assert.deepEqual(api.containerTargets(page, ['outer', 'outer']), []);
  assert.deepEqual(api.containerOperations(page, [{ op: 'removeObject', id: 'missing' }]), []);
  assert.deepEqual(api.containerOperations(page, [{ op: 'setOrder', order: [...page.order] }]), []);
  assert.deepEqual(api.containerOperations(page, [{ op: 'putObject', id: 'temporary', object: { kind: 'rect', box: [0, 0, 1, 1] } },
    { op: 'removeObject', id: 'temporary' }]), []);
  page.objects.odd = { kind: 'other' };
  assert.equal(api.containerMembershipTarget(page, 'odd'), null);
  page.objects.bad = { kind: 'arrow', from: ['missing', 'east'], to: ['other', 'west'] };
  assert.equal(api.containerBounds(page, ['bad']), null);
  page.objects.frame.kind = 'group';
  page.objects.frame.members = [];
  assert.equal(api.containerFitBox(page, 'outer'), null);
});

test('frame locks and hidden parent groups preserve editing rules, and direct frame commands select the container', async () => {
  const api = await load();
  const document = containerDiagram();
  const page = pageOf(document);
  page.objects.frame.locked = true;
  const moved = apply(api, document, api.moveEdit(document, 'p1', ['a'], 10, 0, { membership: false }));
  assert.deepEqual(pageOf(moved).objects.frame.box, [0, 0, 400, 300]);
  delete page.objects.frame.locked;
  page.objects.a.locked = true;
  assert.equal(api.wrapContainerEdit(document, 'p1', ['a']).reason, 'locked');
  assert.equal(api.moveIntoContainerEdit(document, 'p1', ['a'], 'outer').reason, 'locked');
  assert.equal(api.removeFromContainerEdit(document, 'p1', ['a']).reason, 'locked');
  delete page.objects.a.locked;
  const hidden = structuredClone(document);
  pageOf(hidden).extensions = { [layer]: [{ id: 'base', name: 'Base' }, { id: 'hidden', name: 'Hidden', hidden: true }] };
  pageOf(hidden).objects.outer.extensions[layer] = 'hidden';
  assert.equal(api.removeFromContainerEdit(hidden, 'p1', ['a']).reason, 'hidden');
  const autoHidden = apply(api, hidden, api.moveEdit(hidden, 'p1', ['a'], 10, 0));
  assert.deepEqual(pageOf(autoHidden).objects.outer.members, ['frame', 'a', 'b']);
  const direct = apply(api, document, api.moveEdit(document, 'p1', ['frame'], [10, 0], { membership: false }));
  assert.deepEqual(pageOf(direct).objects.a.box, [60, 80, 80, 60]);
  const removed = apply(api, document, api.removeEdit(document, 'p1', ['frame']));
  assert.equal(pageOf(removed).objects.outer, undefined);
  assert.equal(pageOf(removed).objects.frame, undefined);
});

test('a flagged addNode and generic grouping preserve container selection and Outline connectors', async () => {
  const api = await load();
  const document = containerDiagram();
  const page = pageOf(document);
  page.objects.g = { kind: 'group', members: [] };
  page.order.push('g');
  assert.deepEqual(api.wrapContainerEdit(document, 'p1', ['g']).operations, []);
  const grouped = apply(api, document, api.groupEdit(document, 'p1', ['frame', 'c'], { random: fixed() }));
  assert.ok(pageOf(grouped).objects[pageOf(grouped).order.at(-1)].members.includes('outer'));
  const fresh = containerDiagram();
  fresh.pages.p1.objects = {};
  fresh.pages.p1.order = [];
  const edit = api.addNodeEdit(fresh, 'p1', { kind: 'shape', shape: 'basic.frame', box: [0, 0, 260, 180], random: fixed() });
  const added = apply(api, fresh, edit);
  assert.equal(pageOf(added).objects[edit.select[0]].kind, 'group');
  const outline = containerDiagram();
  const target = pageOf(outline);
  target.objects.external = { kind: 'arrow', from: ['a', 'east'], to: ['c', 'west'] };
  target.order.push('external');
  assert.equal(api.outlineEntries(target).find(entry => entry.id === 'external').depth, 0);
});

test('wrapping a top-level shape creates a container without an enclosing group', async () => {
  const api = await load();
  const document = containerDiagram();
  const page = pageOf(document);
  page.objects = { a: page.objects.a };
  page.order = ['a'];
  const wrapped = apply(api, document, api.wrapContainerEdit(document, 'p1', ['a'], { random: fixed() }));
  const after = pageOf(wrapped);
  const group = after.order.at(-1);
  assert.equal(after.objects[group].kind, 'group');
  assert.equal(api.parentGroups(after).get(group), undefined);
  assert.equal(api.studioFileState({ path: null, name: null }, document).name, '');
});

test('wrapping one member preserves its sibling position and ink clipboard retains its kind', async () => {
  const api = await load();
  const document = containerDiagram();
  const wrapped = apply(api, document, api.wrapContainerEdit(document, 'p1', ['a'], { random: fixed() }));
  const group = pageOf(wrapped).order.at(-1);
  assert.deepEqual(pageOf(wrapped).objects.outer.members, ['frame', group, 'b']);
  const ink = containerDiagram();
  pageOf(ink).objects.pen = { kind: 'ink', chunks: [[[10, 10], [20, 20]]] };
  pageOf(ink).order.push('pen');
  const copied = api.copyPayload(ink, 'p1', ['pen']);
  const pasted = apply(api, ink, api.pasteEdit(ink, 'p1', copied, { random: fixed() }));
  assert.ok(pageOf(pasted).order.some(id => pageOf(pasted).objects[id].kind === 'ink' && id !== 'pen'));
});

test('generic ancestors preserve moving containers and sibling frames choose paint order', async () => {
  const api = await load();
  const document = containerDiagram();
  const page = pageOf(document);
  page.objects.g = { kind: 'group', members: ['outer'] };
  page.order.push('g');
  const moved = apply(api, document, api.moveEdit(document, 'p1', ['outer'], 10, 0));
  assert.deepEqual(pageOf(moved).objects.g.members, ['outer']);
  const sibling = containerDiagram();
  const nested = pageOf(sibling);
  nested.objects.left = { kind: 'group', members: ['lf'], extensions: { [key]: { frame: 'lf' } } };
  nested.objects.right = { kind: 'group', members: ['rf'], extensions: { [key]: { frame: 'rf' } } };
  nested.objects.lf = { kind: 'shape', shape: 'basic.frame', box: [20, 20, 80, 80] };
  nested.objects.rf = { kind: 'shape', shape: 'basic.frame', box: [30, 30, 80, 80] };
  nested.objects.outer.members.push('left', 'right');
  nested.order.push('left', 'right', 'lf', 'rf');
  assert.equal(api.preferContainerFrame(nested, 'lf', 'rf'), 'rf');
  assert.equal(api.preferContainerFrame(nested, 'rf', 'lf'), 'rf');
});

test('moving a container moves descendants and bound connectors; resizing a frame never scales members', async () => {
  const api = await load();
  const document = containerDiagram();
  const moved = apply(api, document, api.moveEdit(document, 'p1', ['outer'], 20, 10));
  assert.deepEqual(pageOf(moved).objects.frame.box, [20, 10, 400, 300]);
  assert.deepEqual(pageOf(moved).objects.a.box, [70, 90, 80, 60]);
  assert.deepEqual(pageOf(moved).objects.b.box, [240, 170, 80, 60]);
  assert.deepEqual(pageOf(moved).objects.e.from, ['a', 'east']);
  assert.deepEqual(pageOf(moved).objects.e.to, ['b', 'west']);
  const resized = apply(api, moved, api.resizeEdit(moved, 'p1', ['outer'], [20, 10, 500, 400]));
  assert.deepEqual(pageOf(resized).objects.frame.box, [20, 10, 500, 400]);
  assert.deepEqual(pageOf(resized).objects.a.box, [70, 90, 80, 60]);
  assert.equal(pageOf(resized).objects.outer.extensions[key].fit, false);
  const movedMember = apply(api, resized, api.moveEdit(resized, 'p1', ['a'], 10, 0, { membership: false }));
  assert.deepEqual(pageOf(movedMember).objects.frame.box, [20, 10, 500, 400]);
  const fitted = apply(api, movedMember, api.setContainerFitEdit(movedMember, 'p1', 'outer', true));
  assert.deepEqual(pageOf(fitted).objects.frame.box, [56, 34, 288, 220]);
});

test('nested refit runs bottom-up and keeps a fixed inner frame in the outer union', async () => {
  const api = await load();
  const document = containerDiagram();
  const page = pageOf(document);
  page.objects.inner = { kind: 'group', members: ['if', 'a'], extensions: { [key]: { frame: 'if', fit: true } } };
  page.objects.if = { kind: 'shape', shape: 'basic.frame', box: [40, 60, 160, 130] };
  page.objects.outer.members = ['frame', 'inner', 'b'];
  page.order = ['frame', 'if', 'a', 'b', 'c', 'e', 'outer', 'inner'];
  const moved = apply(api, document, api.moveEdit(document, 'p1', ['a'], 60, 0, { membership: false }));
  assert.deepEqual(pageOf(moved).objects.if.box, [86, 24, 128, 140]);
  assert.deepEqual(pageOf(moved).objects.frame.box, [62, -32, 262, 276]);
  const fixed = apply(api, moved, api.setContainerFitEdit(moved, 'p1', 'inner', false));
  const again = apply(api, fixed, api.moveEdit(fixed, 'p1', ['a'], 150, 0, { membership: false }));
  assert.deepEqual(pageOf(again).objects.if.box, [86, 24, 128, 140]);
  assert.deepEqual(pageOf(again).objects.frame.box, [62, -32, 302, 276]);
});

test('explicit membership detaches and nests without cycles; clipboard remaps frame IDs and structure', async () => {
  const api = await load();
  const document = containerDiagram();
  const joined = apply(api, document, api.moveIntoContainerEdit(document, 'p1', ['c'], 'outer'));
  assert.deepEqual(pageOf(joined).objects.outer.members, ['frame', 'a', 'b', 'c']);
  const removed = apply(api, joined, api.removeFromContainerEdit(joined, 'p1', ['c']));
  assert.deepEqual(pageOf(removed).objects.outer.members, ['frame', 'a', 'b']);
  assert.equal(api.moveIntoContainerEdit(document, 'p1', ['outer'], 'outer').reason, 'container-cycle');
  const copied = api.copyPayload(document, 'p1', ['outer']);
  const pasted = apply(api, document, api.pasteEdit(document, 'p1', copied, { random: fixed(), offset: [10, 10] }));
  const added = pageOf(pasted).order.filter(id => !pageOf(document).order.includes(id));
  const group = added.find(id => pageOf(pasted).objects[id].kind === 'group');
  assert.ok(group);
  assert.notEqual(pageOf(pasted).objects[group].extensions[key].frame, 'frame');
  assert.ok(pageOf(pasted).objects[group].members.includes(pageOf(pasted).objects[group].extensions[key].frame));
  assert.deepEqual(pageOf(pasted).objects[pageOf(pasted).objects[group].extensions[key].frame].box, [10, 10, 400, 300]);
  assert.equal(pageOf(pasted).objects[group].members.length, 3);
});

test('duplicating a member inside a container keeps the new member in that container', async () => {
  const api = await load();
  const document = containerDiagram();
  const copied = api.duplicateEdit(document, 'p1', ['a'], [16, 16], { random: fixed() });
  const after = apply(api, document, copied);
  const [id] = copied.select;
  assert.ok(pageOf(after).objects.outer.members.includes(id));
  assert.deepEqual(pageOf(after).objects[id].box, [66, 96, 80, 60]);
  assert.deepEqual(pageOf(after).objects.outer.members, ['frame', 'a', 'b', id]);
});

test('deleting a member refits its container and deleting a container removes its frame and descendants', async () => {
  const api = await load();
  const document = containerDiagram();
  const page = pageOf(document);
  page.objects.outer.members = ['frame', 'a', 'b', 'pen'];
  page.objects.pen = { kind: 'ink', chunks: [[[320, 240], [360, 260]]] };
  page.order.splice(4, 0, 'pen');
  const without = apply(api, document, api.removeEdit(document, 'p1', ['pen']));
  assert.deepEqual(pageOf(without).objects.frame.box, [26, 24, 298, 220]);
  assert.deepEqual(pageOf(without).objects.outer.members, ['frame', 'a', 'b']);
  const deleted = apply(api, without, api.removeEdit(without, 'p1', ['outer']));
  assert.equal(pageOf(deleted).objects.frame, undefined);
  assert.equal(pageOf(deleted).objects.a, undefined);
  assert.equal(pageOf(deleted).objects.b, undefined);
  assert.equal(pageOf(deleted).objects.e, undefined);
  assert.ok(pageOf(deleted).objects.c);
});

test('invalid membership and empty selection are explicit, and an ink member counts for fitting', async () => {
  const api = await load();
  const document = containerDiagram();
  const page = pageOf(document);
  assert.equal(api.moveIntoContainerEdit(document, 'p1', ['c'], 'missing').reason, 'unknown-container');
  assert.equal(api.moveIntoContainerEdit(document, 'p1', ['c']).reason, 'unknown-container');
  assert.deepEqual(api.wrapContainerEdit(document, 'p1', []).operations, []);
  assert.deepEqual(api.removeFromContainerEdit(document, 'p1', ['c']).operations, []);
  assert.throws(() => api.wrapContainerEdit(document, 'p1', ['a'], { pad: 0.001 }), /padding/);
  page.objects.outer.members.push('pen');
  page.objects.pen = { kind: 'ink', chunks: [[[320, 240], [360, 260]]] };
  page.order.push('pen');
  assert.deepEqual(api.containerFitBox(page, 'outer'), [26, 24, 358, 260]);
});

test('container picking, painting and outline prioritise descendants and select the empty body', async () => {
  const api = await load();
  const document = containerDiagram();
  const page = pageOf(document);
  page.order = ['a', 'b', 'c', 'e', 'frame', 'outer'];
  assert.equal(api.hitTest(page, [75, 90], { groups: true }), 'a');
  assert.equal(api.canvasHitTest(page, [75, 90], { groups: true }), 'a');
  assert.equal(api.hitTest(page, [15, 15], { groups: true }), 'outer');
  assert.equal(api.canvasHitTest(page, [15, 15], { groups: true }), 'outer');
  assert.equal(api.studioPruneSelection(page, ['a'])[0], 'a');
  assert.equal(api.studioPruneSelection(page, ['frame'])[0], 'outer');
  assert.deepEqual(api.containerPaintOrder(page), ['frame', 'a', 'b', 'c', 'e', 'outer']);
  assert.deepEqual(api.renderPage(page).map(item => item.attrs['data-object-id']), ['frame', 'a', 'b', 'c', 'e']);
  const outline = api.outlineEntries(page);
  assert.ok(outline.find(entry => entry.id === 'outer'));
  assert.ok(!outline.some(entry => entry.id === 'frame'), 'the frame is represented by its container');
  assert.equal(outline.find(entry => entry.id === 'a').depth, 1);
  assert.equal(outline.find(entry => entry.id === 'outer').depth, 0);
});

test('ancestor containers are not obstacles for an elbow connector between their members', async () => {
  const api = await load();
  const page = pageOf(containerDiagram());
  const route = api.createObstacleRouter(page);
  const edge = page.objects.e;
  const points = [[130, 110], [220, 190]];
  const path = route(edge, points);
  assert.ok(path, 'the ancestor frame must not trap its own members');
  assert.deepEqual(path, [[130, 110], [138, 110], [212, 110], [212, 190], [220, 190]]);
  const external = { kind: 'arrow', from: ['a', 'east'], to: ['c', 'west'], style: { routing: 'elbow' } };
  assert.ok(route(external, [[130, 110], [600, 130]]), 'an ancestor of only one end is not an obstacle either');
});

test('SVG, print and Mermaid still export a drawing that contains containers', async () => {
  const api = await load();
  const document = containerDiagram();
  const svg = api.sceneSvg(document, 'p1');
  assert.ok(svg.indexOf('data-object-id="frame"') < svg.indexOf('data-object-id="a"'));
  assert.equal(api.printScenes(document, 'p1')[0].svg, svg);
  const png = api.scenePngPlan(document, 'p1', { scale: 2, background: 'transparent' });
  assert.match(png.svg, /data-object-id="frame"/);
  assert.equal(png.width, 1440);
  assert.equal(png.height, 680);
  const mermaid = api.exportMermaid(document, 'p1');
  assert.match(mermaid.source, /a --> b/);
  assert.ok(mermaid.losses.some(loss => loss === 'Group outer is omitted'));
});
