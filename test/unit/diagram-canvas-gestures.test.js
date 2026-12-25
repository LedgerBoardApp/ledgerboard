'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const servicePack = require('../../images/service-icons/services.ledgerpack.json');

const modules = Promise.all([
  import('../../src/webview/diagram-canvas-gestures.mjs'),
  import('../../src/webview/diagram-pack-basic.mjs'),
  import('../../src/webview/diagram-packs.mjs'),
]).then(([gestures]) => gestures);

const close = (actual, expected, epsilon = 1e-6) => assert.ok(Math.abs(actual - expected) < epsilon, `${actual} ≈ ${expected}`);
const closePoint = (actual, expected) => {
  close(actual[0], expected[0]);
  close(actual[1], expected[1]);
};

function page(objects, order = Object.keys(objects), extensions) {
  return { name: 'Page', objects, order, ...(extensions ? { extensions } : {}) };
}

test('drags start after the threshold, lock to an axis and span normalised rectangles', async () => {
  const { canvasAxisLock, canvasDragThreshold, canvasPastThreshold, canvasRectFrom } = await modules;
  assert.equal(canvasDragThreshold, 3);
  assert.equal(canvasPastThreshold([0, 0], [2, 2]), false);
  assert.equal(canvasPastThreshold([0, 0], [3, 0]), true);
  assert.equal(canvasPastThreshold([0, 0], [5, 0], 10), false);
  assert.deepEqual(canvasAxisLock([10, -4]), [10, 0]);
  assert.deepEqual(canvasAxisLock([3, -4]), [0, -4]);
  assert.deepEqual(canvasRectFrom([10, 20], [0, 5]), [0, 5, 10, 15]);
});

test('drawn boxes follow the drag in every direction, square up and grow from the centre', async () => {
  const { canvasDrawBox } = await modules;
  assert.deepEqual(canvasDrawBox([10, 10], [50, 30]), [10, 10, 40, 20]);
  assert.deepEqual(canvasDrawBox([10, 10], [0, 0]), [0, 0, 10, 10]);
  assert.deepEqual(canvasDrawBox([10, 10], [50, 30], { square: true }), [10, 10, 40, 40]);
  assert.deepEqual(canvasDrawBox([10, 10], [-30, 20], { square: true }), [-30, 10, 40, 40]);
  assert.deepEqual(canvasDrawBox([10, 10], [20, -30], { square: true }), [10, -30, 40, 40]);
  assert.deepEqual(canvasDrawBox([10, 10], [20, 15], { fromCenter: true }), [0, 5, 20, 10]);
  assert.deepEqual(canvasDrawBox([10, 10], [10, 10], { minSize: 8 }), [10, 10, 8, 8]);
  assert.deepEqual(canvasDrawBox([0, 0], [0.333, 0.333]), [0, 0, 1, 1]);
  assert.deepEqual(canvasDrawBox([0, 0], [0.333, 0.333], { minSize: 0.1 }), [0, 0, 0.33, 0.33]);
});

test('resize cursors turn with the shape', async () => {
  const { canvasResizeCursor } = await modules;
  assert.equal(canvasResizeCursor('e'), 'ew-resize');
  assert.equal(canvasResizeCursor('w'), 'ew-resize');
  assert.equal(canvasResizeCursor('n'), 'ns-resize');
  assert.equal(canvasResizeCursor('se'), 'nwse-resize');
  assert.equal(canvasResizeCursor('ne'), 'nesw-resize');
  assert.equal(canvasResizeCursor('e', 90), 'ns-resize');
  assert.equal(canvasResizeCursor('e', 45), 'nwse-resize');
  assert.equal(canvasResizeCursor('n', -45), 'nwse-resize');
  assert.equal(canvasResizeCursor('unknown'), 'ew-resize');
});

test('selection handles sit on the frame, hide short sides and put the rotate handle above', async () => {
  const { canvasSelectionHandles } = await modules;
  const chrome = canvasSelectionHandles({ x: 0, y: 0, width: 100, height: 40 });
  assert.deepEqual(chrome.corners, [[0, 0], [100, 0], [100, 40], [0, 40]]);
  assert.deepEqual(chrome.handles.map(handle => handle.id), ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']);
  assert.deepEqual(chrome.handles.find(handle => handle.id === 'e'), { id: 'e', x: 100, y: 20, cursor: 'ew-resize' });
  assert.deepEqual(chrome.rotate, { x: 50, y: -26, stem: [50, 0] });
  const small = canvasSelectionHandles({ x: 0, y: 0, width: 20, height: 100 }, { rotate: false });
  assert.deepEqual(small.handles.map(handle => handle.id), ['nw', 'ne', 'e', 'se', 'sw', 'w']);
  assert.equal(small.rotate, null);
  const flat = canvasSelectionHandles({ x: 0, y: 0, width: 100, height: 10 });
  assert.deepEqual(flat.handles.map(handle => handle.id), ['nw', 'n', 'ne', 'se', 's', 'sw']);
  assert.deepEqual(canvasSelectionHandles({ x: 0, y: 0, width: 100, height: 10 }, { resize: false }).handles, []);
  const text = canvasSelectionHandles({ x: 0, y: 0, width: 100, height: 10 }, { sides: 'horizontal' });
  assert.deepEqual(text.handles.map(handle => handle.id), ['nw', 'ne', 'se', 'sw', 'e', 'w']);
  assert.deepEqual(text.handles.at(-1), { id: 'w', x: 0, y: 5, cursor: 'ew-resize' });
  const turned = canvasSelectionHandles({ x: 0, y: 0, width: 100, height: 100, rotation: 90 });
  closePoint(turned.corners[0], [100, 0]);
  closePoint([turned.rotate.x, turned.rotate.y], [126, 50]);
  assert.equal(turned.handles.find(handle => handle.id === 'n').cursor, 'ew-resize');
});

test('quick-connect spots sit on each side with outward normals and page directions', async () => {
  const { canvasCardinal, canvasSides } = await modules;
  assert.equal(canvasCardinal([1, 0]), 'east');
  assert.equal(canvasCardinal([0, 1]), 'south');
  assert.equal(canvasCardinal([-1, 0.2]), 'west');
  assert.equal(canvasCardinal([0.1, -1]), 'north');
  assert.equal(canvasCardinal([1, -0.2]), 'east');
  const sides = canvasSides({ kind: 'rect', box: [0, 0, 100, 50] });
  assert.deepEqual(sides.map(side => side.side), ['north', 'east', 'south', 'west']);
  assert.deepEqual(sides.map(side => side.direction), ['north', 'east', 'south', 'west']);
  assert.deepEqual(sides[1].point, [100, 25]);
  const turned = canvasSides({ kind: 'rect', box: [0, 0, 100, 50], rotation: 90 });
  assert.deepEqual(turned.map(side => side.direction), ['east', 'south', 'west', 'north']);
  closePoint(turned[0].point, [75, 25]);
});

test('service connection dots use the icon ports, not the middle of the label box', async () => {
  const { canvasSides } = await modules;
  const service = { kind: 'shape', shape: 'services.container', box: [10, 20, 112, 104] };
  const sides = canvasSides(service);
  assert.deepEqual(sides.find(side => side.side === 'east').point, [102, 52]);
  assert.deepEqual(sides.find(side => side.side === 'west').point, [30, 52]);
  assert.deepEqual(sides.find(side => side.side === 'north').point, [66, 20]);
  assert.deepEqual(sides.find(side => side.side === 'south').point, [66, 124]);
  assert.deepEqual(canvasSides({ kind: 'shape', box: [0, 0, 100, 50] }),
    canvasSides({ kind: 'rect', box: [0, 0, 100, 50] }), 'a missing pack ref still has ordinary connection spots');
});

test('service dots fall back to the whole box when a pack lacks all four named ports', async () => {
  const { canvasSides } = await modules;
  const { registerPack, unregisterPack } = await import('../../src/webview/diagram-packs.mjs');
  assert.equal(unregisterPack('services'), true);
  try {
    registerPack({ ...servicePack, shapes: [{ ...servicePack.shapes[0],
      ports: [{ id: 'north', x: 'w/2', y: 0, dir: 'north' }] }] });
    const sides = canvasSides({ kind: 'shape', shape: 'services.ai', box: [10, 20, 112, 104] });
    assert.deepEqual(sides.map(side => side.side), ['north', 'east', 'south', 'west']);
    assert.deepEqual(sides[1].point, [122, 72]);
  } finally {
    unregisterPack('services');
    registerPack(servicePack);
  }
});

test('connector targets snap to ports, attach inside outlines and skip excluded, locked and hidden shapes', async () => {
  const { canvasConnectorTarget } = await modules;
  const shapes = page({
    a: { kind: 'rect', box: [0, 0, 100, 60] },
    b: { kind: 'ellipse', box: [50, 20, 100, 60] },
    l: { kind: 'line', from: ['a', 'east'], to: [400, 400] },
  });
  assert.deepEqual(canvasConnectorTarget(shapes, [100, 50]), { id: 'b', end: 'b', port: 'auto', point: null });
  assert.deepEqual(canvasConnectorTarget(shapes, [10, 10]), { id: 'a', end: 'a', port: 'auto', point: null });
  assert.deepEqual(canvasConnectorTarget(shapes, [52, 4]), { id: 'a', end: ['a', 'north'], port: 'north', point: [50, 0] });
  assert.deepEqual(canvasConnectorTarget(shapes, [158, 50]), { id: 'b', end: ['b', 'east'], port: 'east', point: [150, 50] });
  assert.equal(canvasConnectorTarget(shapes, [400, 400]), null);
  assert.equal(canvasConnectorTarget(shapes, [130, -30]), null);
  assert.equal(canvasConnectorTarget(shapes, [100, 50], { exclude: ['b'] }).id, 'a');
  assert.equal(canvasConnectorTarget(shapes, [100, 50], { locked: id => id === 'b' }).id, 'a');
  assert.equal(canvasConnectorTarget(shapes, [10, 10], { portRadius: 0, tolerance: 0 }).end, 'a');
  assert.equal(canvasConnectorTarget(shapes, [101.5, 10], { portRadius: 0, tolerance: 0 }), null);
  const hidden = page({ a: { kind: 'rect', box: [0, 0, 100, 60], extensions: { 'app.ledgerboard.layers': 'off' } } }, ['a'],
    { 'app.ledgerboard.layers': [{ id: 'base', name: 'Base' }, { id: 'off', name: 'Off', hidden: true }] });
  assert.equal(canvasConnectorTarget(hidden, [10, 10]), null);
});

test('canvas hit tests use drawn connector labels, paths and ink, skip locked objects and map to groups', async () => {
  const { canvasHitTest } = await modules;
  const { connectorLabelBox } = await import('../../src/webview/diagram-render.mjs');
  const scene = page({
    a: { kind: 'rect', box: [0, 0, 120, 60] },
    b: { kind: 'rect', box: [180, 0, 120, 60] },
    ab: { kind: 'arrow', from: ['a', 'east'], to: ['b', 'west'], text: 'sends the nightly settlement batch to' },
    quiet: { kind: 'line', from: ['a', 'south'], to: [60, 200], text: '  ', style: { strokeWidth: 6 } },
    lost: { kind: 'arrow', from: ['gone', 'east'], to: [0, 300] },
    k: { kind: 'ink', chunks: [[[400, 400], [420, 420]], [[430, 420]]], style: { strokeWidth: 4 } },
    d: { kind: 'ink', chunks: [[[500, 500]]] },
    m: { kind: 'mystery' },
  });
  assert.equal(canvasHitTest(scene, [10, 10]), 'a');
  assert.equal(canvasHitTest(scene, [150, 31]), 'ab');
  const box = connectorLabelBox(scene, 'ab');
  const centre = [box.x + box.width / 2, box.y + box.height / 2];
  assert.equal(canvasHitTest(scene, centre), 'ab');
  // The routing estimate of a long label reaches over the end shapes; the drawn box does not.
  assert.equal(canvasHitTest(scene, [30, 20]), 'a');
  assert.equal(canvasHitTest(scene, centre, { labelBox: () => null }), null);
  assert.equal(canvasHitTest(scene, [610, 605], { labelBox: () => ({ x: 600, y: 600, width: 20, height: 10 }) }), 'ab');
  let asked = 0;
  assert.equal(canvasHitTest(scene, [66, 150], { labelBox: () => (asked++, null) }), 'quiet');
  assert.equal(canvasHitTest(scene, [90, 150], { labelBox: () => (asked++, null) }), null);
  assert.equal(asked, 1);
  assert.equal(canvasHitTest(scene, [0, 301]), null);
  assert.equal(canvasHitTest(scene, [411, 409]), 'k');
  assert.equal(canvasHitTest(scene, [425, 422]), 'k');
  assert.equal(canvasHitTest(scene, [450, 450]), null);
  assert.equal(canvasHitTest(scene, [503, 503]), 'd');
  assert.equal(canvasHitTest(scene, [503, 503], { tolerance: 0 }), null);

  const locked = page({ ...scene.objects, a: { ...scene.objects.a, locked: true }, g: { kind: 'group', members: ['b'] } });
  assert.equal(canvasHitTest(locked, [10, 10]), null);
  assert.equal(canvasHitTest(locked, [10, 10], { includeLocked: true }), 'a');
  assert.equal(canvasHitTest(locked, [200, 10]), 'b');
  assert.equal(canvasHitTest(locked, [200, 10], { groups: true }), 'g');
});

test('bend handles mark bends and the middle of long pin segments', async () => {
  const { canvasBendHandles } = await modules;
  const handles = canvasBendHandles([[0, 0], [100, 0], [100, 10], [100, 100]]);
  assert.deepEqual(handles.bends, [{ index: 0, x: 100, y: 0 }, { index: 1, x: 100, y: 10 }]);
  assert.deepEqual(handles.inserts, [{ index: 0, x: 50, y: 0 }, { index: 2, x: 100, y: 55 }]);
  const projected = canvasBendHandles([[0, 0], [100, 0]], ([x]) => [x, 7]);
  assert.deepEqual(projected, { bends: [], inserts: [{ index: 0, x: 50, y: 7 }] });
});

test('bends move, insert, remove and drop when they fall in line with their neighbours', async () => {
  const { canvasInsertBend, canvasMoveBend, canvasPruneBends, canvasRemoveBend } = await modules;
  const bends = [[10, 10], [20, 20]];
  assert.deepEqual(canvasMoveBend(bends, 1, [30.004, 40.126]), [[10, 10], [30, 40.13]]);
  assert.deepEqual(canvasInsertBend(bends, 1, [15, 5]), [[10, 10], [15, 5], [20, 20]]);
  assert.deepEqual(canvasInsertBend(bends, 0, [1, 1]), [[1, 1], [10, 10], [20, 20]]);
  assert.deepEqual(canvasRemoveBend(bends, 0), [[20, 20]]);
  assert.deepEqual(canvasPruneBends([0, 0], [[50, 1], [100, 0], [100, 100]], [100, 200]), [[100, 0]]);
  assert.deepEqual(canvasPruneBends([0, 0], [[50, 30]], [100, 0]), [[50, 30]]);
  assert.deepEqual(canvasPruneBends([0, 0], [[0, 0]], [0, 0]), []);
});

test('pen strokes are simplified without losing their ends or corners', async () => {
  const { canvasSimplify } = await modules;
  assert.deepEqual(canvasSimplify([[0, 0], [1, 1]]), [[0, 0], [1, 1]]);
  assert.deepEqual(canvasSimplify([[0, 0], [5, 0.1], [10, 0], [10, 5], [10, 10]]), [[0, 0], [10, 0], [10, 10]]);
  assert.deepEqual(canvasSimplify([[0, 0], [5, 3], [10, 0]], 1), [[0, 0], [5, 3], [10, 0]]);
});

test('pen smoothing rounds the corners of a stroke and keeps its ends', async () => {
  const { canvasSmooth } = await modules;
  assert.deepEqual(canvasSmooth([[0, 0], [8, 8]]), [[0, 0], [8, 8]]);
  assert.deepEqual(canvasSmooth([[0, 0], [8, 0], [8, 8]], 1), [[0, 0], [6, 0], [8, 2], [8, 8]]);
  const twice = canvasSmooth([[0, 0], [8, 0], [8, 8]]);
  assert.deepEqual(twice, [[0, 0], [4.5, 0], [6.5, 0.5], [7.5, 1.5], [8, 3.5], [8, 8]]);
  assert.deepEqual(canvasSmooth([[0, 0], [8, 0], [8, 8]], 0), [[0, 0], [8, 0], [8, 8]]);
});

test('text frames follow the shape text box, the text inset and the object font', async () => {
  const { canvasTextFrame } = await modules;
  assert.equal(canvasTextFrame({ kind: 'arrow', from: ['a', 'east'], to: [0, 0] }), null);
  const text = canvasTextFrame({ kind: 'text', text: 'Hi', box: [10, 20, 100, 40], rotation: 30,
    style: { fontSize: 20, fontFamily: 'mono', fontWeight: 'bold', fontStyle: 'italic', textAlign: 'right', verticalAlign: 'bottom' } });
  assert.deepEqual(text, {
    box: [10, 20, 100, 40], rotation: 30, center: [60, 40], textAlign: 'right', verticalAlign: 'bottom',
    fontSize: 20, fontFamily: 'mono', fontWeight: 'bold', fontStyle: 'italic', lineHeight: 1.2,
  });
  const framed = canvasTextFrame({ kind: 'text', box: [0, 0, 100, 40], style: { fill: '#fff', fontSize: -1, fontFamily: 'comic' } });
  assert.deepEqual(framed.box, [4, 4, 92, 32]);
  assert.equal(framed.textAlign, 'left');
  assert.equal(framed.verticalAlign, 'top');
  assert.equal(framed.fontSize, 14);
  assert.equal(framed.fontFamily, 'sans');
  const rect = canvasTextFrame({ kind: 'rect', box: [0, 0, 140, 60] });
  assert.equal(rect.textAlign, 'center');
  assert.equal(rect.verticalAlign, 'middle');
  assert.equal(rect.fontWeight, 'normal');
  assert.equal(rect.fontStyle, 'normal');
  assert.equal(rect.rotation, 0);
  assert.ok(rect.box[2] <= 140 && rect.box[3] <= 60);
  const decision = canvasTextFrame({ kind: 'shape', shape: 'flowchart.decision', box: [0, 0, 120, 100] });
  assert.ok(decision.box[2] < 120);
  const unknown = canvasTextFrame({ kind: 'shape', shape: 'nope.nothing', box: [5, 5, 50, 20] });
  assert.deepEqual(unknown.box, [5, 5, 50, 20]);
});

test('edited text boxes fit their text, optionally growing their width', async () => {
  const { canvasFitTextBox } = await modules;
  assert.deepEqual(canvasFitTextBox([0, 0, 200, 10], { width: 50, height: 33.6 }), [0, 0, 200, 34]);
  assert.deepEqual(canvasFitTextBox([0, 0, 200, 10], { width: 50.2, height: 16.8 }, { autoWidth: true }), [0, 0, 53, 17]);
  assert.deepEqual(canvasFitTextBox([1.234, 0, 200, 10], { width: 0, height: 0 }, { autoWidth: true, inset: 4 }), [1.23, 0, 24, 16]);
});

test('the inline editor grows around its anchor and counts characters near the text limit', async () => {
  const { canvasEditorRect, canvasTextCounter, canvasTextCounterMargin, canvasTextFits } = await modules;
  assert.deepEqual(canvasEditorRect([0, 10, 100, 40], 30, 'middle'), [0, 10, 100, 40]);
  assert.deepEqual(canvasEditorRect([0, 10, 100, 40], 100, 'top'), [0, 10, 100, 100]);
  assert.deepEqual(canvasEditorRect([0, 10, 100, 40], 100, 'middle'), [0, -20, 100, 100]);
  assert.deepEqual(canvasEditorRect([0, 10, 100, 40], 100, 'bottom'), [0, -50, 100, 100]);

  assert.equal(canvasTextCounterMargin, 196);
  assert.deepEqual(canvasTextCounter(3899, 4096), { visible: false, text: '3,899 / 4,096', full: false });
  assert.deepEqual(canvasTextCounter(3900, 4096), { visible: true, text: '3,900 / 4,096', full: false });
  assert.deepEqual(canvasTextCounter(4096, 4096), { visible: true, text: '4,096 / 4,096', full: true });

  assert.equal(canvasTextFits('abc', 3, 3, 'd', 4), true);
  assert.equal(canvasTextFits('abcd', 4, 4, 'e', 4), false);
  assert.equal(canvasTextFits('abcd', 1, 3, 'xy', 4), true);
  assert.equal(canvasTextFits('abcd', 0, 1, 'xy', 4), false);
  // Text already past the limit can still be edited as long as it does not get longer.
  assert.equal(canvasTextFits('abcdef', 0, 2, 'x', 4), true);
});

test('quick create offers recents and defaults, searches shapes, offers text and respects version 1', async () => {
  const { canvasQuickCreateItems } = await modules;
  const empty = canvasQuickCreateItems('', { recents: ['flowchart.document', 'rect', 'nope.missing'] });
  assert.deepEqual(empty.slice(0, 3).map(item => item.ref), ['flowchart.document', 'rect', 'roundedRect']);
  assert.equal(empty.length, 8);
  assert.equal(new Set(empty.map(item => item.ref)).size, empty.length);
  assert.deepEqual(empty[1], { ref: 'rect', name: 'Rectangle', category: empty[1].category });
  const decision = canvasQuickCreateItems('decision');
  assert.equal(decision[0].ref, 'flowchart.decision');
  assert.equal(canvasQuickCreateItems('te')[0].ref, 'text');
  const labels = canvasQuickCreateItems('label');
  assert.equal(labels.at(-1).ref, 'text');
  assert.ok(labels.length > 1);
  assert.deepEqual(canvasQuickCreateItems('zzzz-nothing'), []);
  const legacy = canvasQuickCreateItems('', { version: 1, limit: 20 });
  assert.deepEqual(legacy.map(item => item.ref), ['rect', 'roundedRect', 'ellipse', 'diamond', 'text']);
  assert.equal(canvasQuickCreateItems('', { limit: 2 }).length, 2);
  assert.deepEqual(canvasQuickCreateItems(undefined, { recents: [] }).slice(0, 1).map(item => item.ref), ['rect']);
});

test('library drops centre the default-sized shape on the pointer and snap its corner to the grid', async () => {
  const { canvasShapeSize, canvasDropBox } = await modules;
  assert.deepEqual(canvasShapeSize('text'), [160, 28]);
  assert.deepEqual(canvasShapeSize('rect'), [140, 60]);
  assert.deepEqual(canvasShapeSize('nope.missing'), [140, 60]);
  const decision = canvasShapeSize('flowchart.decision');
  assert.equal(decision.length, 2);
  assert.deepEqual(canvasDropBox('rect', [100, 100]), [30, 70, 140, 60]);
  assert.deepEqual(canvasDropBox('rect', [107, 103], { grid: 20 }), [40, 80, 140, 60]);
});

test('preview pages apply put, remove and order operations for their own page only', async () => {
  const { canvasApplyOps } = await modules;
  const base = page({ a: { kind: 'rect', box: [0, 0, 10, 10] }, b: { kind: 'rect', box: [20, 0, 10, 10] } });
  assert.equal(canvasApplyOps(base, 'p', []), base);
  assert.equal(canvasApplyOps(base, 'p', [{ op: 'putObject', page: 'other', id: 'a', object: {} }]), base);
  const moved = canvasApplyOps(base, 'p', [
    { op: 'putObject', page: 'p', id: 'a', object: { kind: 'rect', box: [5, 5, 10, 10] } },
    { op: 'removeObject', page: 'p', id: 'b' },
    { op: 'setOrder', page: 'p', order: ['a'] },
    { op: 'setTitle', page: 'p', title: 'ignored' },
  ]);
  assert.deepEqual(moved.objects, { a: { kind: 'rect', box: [5, 5, 10, 10] } });
  assert.deepEqual(moved.order, ['a']);
  assert.deepEqual(base.objects.a.box, [0, 0, 10, 10]);
  assert.equal(canvasApplyOps(base, 'p', [{ op: 'setOrder', page: 'p', order: ['b', 'a'] }]).objects, base.objects);
});

test('selection frames wrap one node, one connector or a whole selection', async () => {
  const { canvasSelectionFrame } = await modules;
  const shapes = page({
    a: { kind: 'rect', box: [0, 0, 100, 60], rotation: 20 },
    b: { kind: 'rect', box: [200, 0, 100, 60] },
    e: { kind: 'arrow', from: ['a', 'east'], to: ['b', 'west'] },
    g: { kind: 'group', members: ['b'] },
  });
  assert.equal(canvasSelectionFrame(shapes, []), null);
  assert.deepEqual(canvasSelectionFrame(shapes, ['a']), { box: [0, 0, 100, 60], rotation: 20, single: true, connector: false });
  const connector = canvasSelectionFrame(shapes, ['e']);
  assert.equal(connector.connector, true);
  assert.equal(connector.single, true);
  const group = canvasSelectionFrame(shapes, ['g']);
  assert.deepEqual(group, { box: [200, 0, 100, 60], rotation: 0, single: false, connector: false });
  assert.equal(canvasSelectionFrame(shapes, ['missing']), null);
  assert.equal(canvasSelectionFrame(page({ e: { kind: 'arrow', from: ['x', 'east'], to: [0, 0] } }), ['e']), null);
});

test('a built-in frame pack supplies the selection frame and a missing frame is still safe', async () => {
  const { canvasSelectionFrame } = await modules;
  const group = { kind: 'group', members: ['f', 'a'], extensions: { 'app.ledgerboard.container': { frame: 'f' } } };
  const a = { kind: 'rect', box: [0, 0, 20, 20] };
  const framed = page({ g: group, f: { kind: 'shape', shape: 'basic.frame', box: [10, 20, 100, 60], rotation: 15 }, a });
  assert.deepEqual(canvasSelectionFrame(framed, ['g']), { box: [10, 20, 100, 60], rotation: 15, single: false, connector: false });
  assert.deepEqual(canvasSelectionFrame(page({ g: group, a }), ['g']), { box: [0, 0, 20, 20], rotation: 0, single: false, connector: false });
});

test('attached connectors include those on group members', async () => {
  const { canvasAttachedConnectors } = await modules;
  const shapes = page({
    a: { kind: 'rect', box: [0, 0, 10, 10] },
    b: { kind: 'rect', box: [50, 0, 10, 10] },
    c: { kind: 'rect', box: [90, 0, 10, 10] },
    g: { kind: 'group', members: ['a', 'g'] },
    e1: { kind: 'arrow', from: ['a', 'east'], to: ['b', 'west'] },
    e2: { kind: 'arrow', from: ['b', 'east'], to: ['c', 'west'] },
  });
  assert.deepEqual(canvasAttachedConnectors(shapes, ['g']), ['e1']);
  assert.deepEqual(canvasAttachedConnectors(shapes, ['c', 'missing']), ['e2']);
});

test('bounds helpers cull and map frames to the screen', async () => {
  const { canvasInBounds, canvasOverlaps, canvasScreenFrame } = await modules;
  assert.equal(canvasInBounds([5, 5], [0, 0, 10, 10]), true);
  assert.equal(canvasInBounds([12, 5], [0, 0, 10, 10]), false);
  assert.equal(canvasInBounds([12, 5], [0, 0, 10, 10], 2), true);
  assert.equal(canvasOverlaps([0, 0, 10, 10], [10, 10, 20, 20]), true);
  assert.equal(canvasOverlaps([0, 0, 10, 10], [11, 0, 20, 20]), false);
  assert.deepEqual(canvasScreenFrame({ x: 10, y: 10, zoom: 2 }, [20, 30, 5, 6], 15), { x: 20, y: 40, width: 10, height: 12, rotation: 15 });
  assert.equal(canvasScreenFrame({ x: 0, y: 0, zoom: 1 }, [0, 0, 1, 1]).rotation, 0);
});
