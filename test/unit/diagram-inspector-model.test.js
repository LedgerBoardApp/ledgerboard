const assert = require('node:assert/strict');
const test = require('node:test');

// Importing the basic pack registers the built-in shapes the model resolves.
const load = () => import('../../src/webview/diagram-pack-basic.mjs').then(() => import('../../src/webview/diagram-inspector-model.mjs'));

const layerKey = 'app.ledgerboard.layers';

function page(objects, extra = {}) {
  return { name: 'Page', order: Object.keys(objects), objects, ...extra };
}

function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map(index => parseInt(hex.slice(index, index + 2), 16) / 255)
    .map(channel => (channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a, b) {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

test('the palette has nine hues in a strong and a soft tone that read in light and dark themes', async () => {
  const { inspectorPalette } = await load();
  const all = [...inspectorPalette.strong, ...inspectorPalette.soft];
  assert.equal(all.length, 18);
  assert.equal(new Set(all.map(colour => colour.hex)).size, 18);
  assert.equal(new Set(all.map(colour => colour.id)).size, 18);
  for (const { hex, name } of inspectorPalette.strong) {
    for (const background of ['#ffffff', '#121417', '#1e2227']) {
      assert.ok(contrast(hex, background) >= 3, `${name} ${hex} on ${background}`);
    }
  }
  for (const { hex, name } of inspectorPalette.soft) assert.ok(contrast(hex, '#17202a') >= 7, `${name} ${hex}`);
  assert.equal(inspectorPalette.soft[0].name, 'Light grey');
});

test('version 1 documents edit only the version 1 style keys', async () => {
  const { inspectorKeys, inspectorSelectionStyle } = await load();
  assert.deepEqual(inspectorKeys(1), ['fill', 'stroke', 'strokeWidth', 'opacity', 'dash', 'fontSize']);
  assert.ok(inspectorKeys(2).includes('arrowEnd'));
  const { keys } = inspectorSelectionStyle(page({ a: { kind: 'rect', box: [0, 0, 10, 10] } }), ['a'], 1);
  assert.deepEqual([...keys].sort(), ['dash', 'fill', 'fontSize', 'opacity', 'stroke', 'strokeWidth']);
});

test('node styles fill in renderer defaults, corner radius only where the shape has corners', async () => {
  const { inspectorObjectStyle, inspectorHasCorners } = await load();
  const rect = inspectorObjectStyle({ kind: 'rect', box: [0, 0, 100, 40] });
  assert.deepEqual(rect, {
    fill: null, stroke: null, strokeWidth: 1, opacity: 1, dash: 'solid', roughness: 0, shadow: false, cornerRadius: 0,
    fontSize: 14, fontFamily: 'sans', fontWeight: 'normal', fontStyle: 'normal', textAlign: 'center', verticalAlign: 'middle',
    textColor: null,
  });
  assert.equal(inspectorObjectStyle({ kind: 'roundedRect', box: [0, 0, 100, 20] }).cornerRadius, 5);
  assert.equal(inspectorObjectStyle({ kind: 'roundedRect', box: [0, 0, 100, 20], style: { cornerRadius: 3 } }).cornerRadius, 3);
  assert.equal(inspectorHasCorners({ kind: 'ellipse', box: [0, 0, 10, 10] }), false);
  assert.equal(inspectorHasCorners({ kind: 'text', box: [0, 0, 10, 10] }), false);
  assert.equal(inspectorHasCorners({ kind: 'arrow', from: [0, 0], to: [1, 1] }), false);
  assert.equal(inspectorHasCorners({ kind: 'shape', shape: 'missing.shape', box: [0, 0, 10, 10] }), false);
  assert.equal('cornerRadius' in inspectorObjectStyle({ kind: 'ellipse', box: [0, 0, 10, 10] }), false);

  const text = inspectorObjectStyle({ kind: 'text', box: [0, 0, 100, 20], style: { fill: '#AABBCC', shadow: true } });
  assert.equal(text.fill, '#aabbcc');
  assert.equal(text.stroke, 'none');
  assert.equal(text.shadow, true);
  assert.equal(text.textAlign, 'left');
  assert.equal(text.verticalAlign, 'top');

  const sticky = inspectorObjectStyle({ kind: 'shape', shape: 'annotation.sticky', box: [0, 0, 120, 120] });
  assert.equal(sticky.fill, '#fff2a8');
  assert.equal(sticky.stroke, '#d9b828');
  assert.equal(sticky.textColor, '#17202a');
  const boundary = { kind: 'shape', shape: 'azure-groups.subnet', box: [0, 0, 200, 120] };
  assert.equal(inspectorObjectStyle(boundary).dash, 'dashed');
  assert.equal(inspectorObjectStyle({ ...boundary, style: { dash: 'solid' } }).dash, 'solid');
  const unknown = inspectorObjectStyle({ kind: 'shape', shape: 'missing.shape', box: [0, 0, 10, 10], style: { textColor: '#123456' } });
  assert.equal(unknown.fill, null);
  assert.equal(unknown.textColor, '#123456');
});

test('connector and pen styles show their own keys and arrowhead defaults', async () => {
  const { inspectorObjectStyle } = await load();
  const arrow = inspectorObjectStyle({ kind: 'arrow', from: [0, 0], to: [10, 0] });
  assert.equal(arrow.arrowStart, 'none');
  assert.equal(arrow.arrowEnd, 'triangle');
  assert.equal(arrow.routing, 'straight');
  assert.equal(arrow.labelPosition, 0.5);
  assert.equal('fill' in arrow, false);
  assert.equal(inspectorObjectStyle({ kind: 'line', from: [0, 0], to: [10, 0] }).arrowEnd, 'none');
  assert.equal(inspectorObjectStyle({ kind: 'line', from: [0, 0], to: [10, 0], style: { arrowhead: 'end' } }).arrowEnd, 'triangle');
  assert.equal(inspectorObjectStyle({ kind: 'arrow', from: [0, 0], to: [10, 0], style: { arrowEnd: 'diamond', routing: 'curve' } }).routing, 'curve');
  assert.deepEqual(inspectorObjectStyle({ kind: 'ink', points: [[0, 0], [1, 1]], style: { stroke: '#FF0000' } }),
    { stroke: '#ff0000', strokeWidth: 2, opacity: 1, dash: 'solid' });
  assert.deepEqual(inspectorObjectStyle({ kind: 'group', members: [] }), {});
  assert.deepEqual(inspectorObjectStyle(undefined), {});
});

test('a selection shows shared values, marks differences as mixed and expands groups', async () => {
  const { inspectorSelectionStyle, inspectorMixed, inspectorTargets } = await load();
  const diagram = page({
    a: { kind: 'rect', box: [0, 0, 100, 40], style: { fill: '#ff0000', strokeWidth: 2 } },
    b: { kind: 'ellipse', box: [200, 0, 100, 40], style: { fill: '#FF0000', strokeWidth: 4 } },
    c: { kind: 'arrow', from: ['a', 'east'], to: ['b', 'west'] },
    g: { kind: 'group', members: ['a', 'b'] },
  });
  assert.deepEqual(inspectorTargets(diagram, ['g']).map(([id]) => id), ['a', 'b']);
  const nodes = inspectorSelectionStyle(diagram, ['g']);
  assert.equal(nodes.targets, 2);
  assert.equal(nodes.values.fill, '#ff0000');
  assert.equal(nodes.values.strokeWidth, inspectorMixed);
  assert.equal(nodes.values.cornerRadius, 0);
  const mixedKinds = inspectorSelectionStyle(diagram, ['a', 'c']);
  assert.ok(mixedKinds.keys.has('fill'));
  assert.ok(mixedKinds.keys.has('arrowEnd'));
  assert.equal(mixedKinds.values.stroke, null);
  assert.equal(mixedKinds.values.strokeWidth, inspectorMixed);
});

test('defaults show the style new shapes and connectors receive', async () => {
  const { inspectorDefaultsStyle } = await load();
  const { values, keys, targets } = inspectorDefaultsStyle({ fill: '#A5D8FF', arrowEnd: 'circle', cornerRadius: 8 });
  assert.equal(targets, 0);
  assert.equal(values.fill, '#a5d8ff');
  assert.equal(values.arrowEnd, 'circle');
  assert.equal(values.cornerRadius, 8);
  assert.ok(keys.has('routing'));
  assert.equal(inspectorDefaultsStyle(undefined).values.strokeWidth, 1);
  assert.equal(inspectorDefaultsStyle({}, 1).keys.has('routing'), false);
});

test('colours parse from any hex form and style patches are validated', async () => {
  const { inspectorParseColour, inspectorStylePatch } = await load();
  assert.equal(inspectorParseColour('#ABC'), '#aabbcc');
  assert.equal(inspectorParseColour(' 1971C2 '), '#1971c2');
  assert.equal(inspectorParseColour('#12345'), null);
  assert.equal(inspectorParseColour(null), null);

  assert.deepEqual(inspectorStylePatch('fill', '#1971C2'), { fill: '#1971c2' });
  assert.deepEqual(inspectorStylePatch('fill', 'none'), { fill: 'none' });
  assert.deepEqual(inspectorStylePatch('stroke', 'default'), { stroke: null });
  assert.deepEqual(inspectorStylePatch('textColor', null), { textColor: null });
  assert.equal(inspectorStylePatch('textColor', 'none'), null);
  assert.equal(inspectorStylePatch('fill', 'red'), null);

  assert.deepEqual(inspectorStylePatch('strokeWidth', 250), { strokeWidth: 100 });
  assert.deepEqual(inspectorStylePatch('opacity', 0.456), { opacity: 0.46 });
  assert.deepEqual(inspectorStylePatch('opacity', -1), { opacity: 0 });
  assert.deepEqual(inspectorStylePatch('cornerRadius', null), { cornerRadius: null });
  assert.equal(inspectorStylePatch('fontSize', '12'), null);
  assert.equal(inspectorStylePatch('fontSize', Number.NaN), null);

  assert.deepEqual(inspectorStylePatch('dash', 'dotted'), { dash: 'dotted' });
  assert.deepEqual(inspectorStylePatch('roughness', 2), { roughness: 2 });
  assert.deepEqual(inspectorStylePatch('shadow', false), { shadow: false });
  assert.deepEqual(inspectorStylePatch('arrowStart', 'crowFoot'), { arrowStart: 'crowFoot' });
  assert.equal(inspectorStylePatch('routing', 'zigzag'), null);
  assert.equal(inspectorStylePatch('unknown', 1), null);
});

test('numeric fields accept units, decimal commas and arithmetic, clamped and rounded', async () => {
  const { inspectorParseNumber } = await load();
  assert.equal(inspectorParseNumber('120px'), 120);
  assert.equal(inspectorParseNumber('45°'), 45);
  assert.equal(inspectorParseNumber('1,5'), 1.5);
  assert.equal(inspectorParseNumber('100 + 40'), 140);
  assert.equal(inspectorParseNumber('(10+20)*2'), 60);
  assert.equal(inspectorParseNumber('1/3'), 0.33);
  assert.equal(inspectorParseNumber('1/3', { decimals: 0 }), 0);
  assert.equal(inspectorParseNumber('-0.001'), 0);
  assert.equal(inspectorParseNumber('80%', { min: 0, max: 50 }), 50);
  assert.equal(inspectorParseNumber('-5', { min: 1 }), 1);
  assert.equal(inspectorParseNumber(''), null);
  assert.equal(inspectorParseNumber(undefined), null);
  assert.equal(inspectorParseNumber('w*2'), null);
  assert.equal(inspectorParseNumber('1+'), null);
  assert.equal(inspectorParseNumber('1'.repeat(65)), null);
});

test('arrow keys scrub numeric fields, faster with Shift and finer with Alt', async () => {
  const { inspectorScrub, inspectorMixed } = await load();
  assert.equal(inspectorScrub(10, { key: 'ArrowUp' }), 11);
  assert.equal(inspectorScrub(10, { key: 'ArrowDown', shiftKey: true }), 0);
  assert.equal(inspectorScrub(10, { key: 'ArrowUp', altKey: true }), 10.1);
  assert.equal(inspectorScrub(0.5, { key: 'ArrowUp' }, { max: 1, step: 0.05 }), 0.55);
  assert.equal(inspectorScrub(1, { key: 'ArrowUp', shiftKey: true }, { max: 1, step: 0.05 }), 1);
  assert.equal(inspectorScrub(0, { key: 'ArrowDown' }, { min: 0 }), 0);
  assert.equal(inspectorScrub(10, { key: 'Enter' }), null);
  assert.equal(inspectorScrub(inspectorMixed, { key: 'ArrowUp' }), null);
  assert.equal(inspectorScrub(10), null);
});

test('undo and redo keys name a document history step on any platform and layout', async () => {
  const { inspectorHistoryKey } = await load();
  assert.equal(inspectorHistoryKey({ key: 'z', ctrlKey: true }), 'undo');
  assert.equal(inspectorHistoryKey({ key: 'Z', metaKey: true, shiftKey: true }), 'redo');
  assert.equal(inspectorHistoryKey({ key: 'y', ctrlKey: true }), 'redo');
  assert.equal(inspectorHistoryKey({ key: 'я', code: 'KeyZ', ctrlKey: true }), 'undo');
  assert.equal(inspectorHistoryKey({ key: 'Y', code: 'KeyY', ctrlKey: true, shiftKey: true }), null);
  assert.equal(inspectorHistoryKey({ key: 'z' }), null);
  assert.equal(inspectorHistoryKey({ key: 'z', ctrlKey: true, altKey: true }), null);
  assert.equal(inspectorHistoryKey({ key: 's', ctrlKey: true }), null);
  assert.equal(inspectorHistoryKey({ key: 'Enter', ctrlKey: true }), null);
  assert.equal(inspectorHistoryKey(), null);
});

test('length readouts appear near the limit and report how far over it a draft is', async () => {
  const { inspectorLengthState, inspectorNameLimit } = await load();
  assert.equal(inspectorNameLimit, 120);
  assert.deepEqual(inspectorLengthState(3899, 4096, { warnAt: 3900 }), { visible: false, over: false, full: false, excess: 0, text: '3,899 / 4,096' });
  assert.deepEqual(inspectorLengthState(4096, 4096, { warnAt: 3900 }), { visible: true, over: false, full: true, excess: 0, text: '4,096 / 4,096' });
  assert.deepEqual(inspectorLengthState(4113, 4096, { warnAt: 3900 }), { visible: true, over: true, full: true, excess: 17, text: '4,113 / 4,096 · 17 over' });
  assert.equal(inspectorLengthState(113, 120).visible, false);
  assert.equal(inspectorLengthState(114, 120).visible, true);
});

test('an insertion fits when the result stays within the limit or does not grow the value', async () => {
  const { inspectorInsertFits } = await load();
  assert.equal(inspectorInsertFits('abc', 3, 3, 'd', 4), true);
  assert.equal(inspectorInsertFits('abcd', 4, 4, 'e', 4), false);
  assert.equal(inspectorInsertFits('abcd', 0, 2, 'xy', 4), true);
  assert.equal(inspectorInsertFits('abcdef', 0, 1, '', 4), true);
  assert.equal(inspectorInsertFits('abcdef', 0, 1, 'xy', 4), false);
});

test('geometry shows a single node box or the bounds of a multi-selection', async () => {
  const { inspectorGeometry, inspectorMixed } = await load();
  const diagram = page({
    a: { kind: 'rect', box: [10, 20, 100, 40], rotation: 30 },
    b: { kind: 'rect', box: [200, 100, 50, 50], rotation: 30 },
    c: { kind: 'ellipse', box: [0, 300, 20, 20] },
    d: { kind: 'arrow', from: ['a', 'east'], to: ['b', 'west'] },
  });
  assert.deepEqual(inspectorGeometry(diagram, ['a']), { x: 10, y: 20, width: 100, height: 40, rotation: 30, single: true });
  const pair = inspectorGeometry(diagram, ['c', 'missing', 'b']);
  assert.equal(pair.single, false);
  assert.equal(pair.rotation, inspectorMixed);
  assert.equal(pair.x, 0);
  assert.equal(pair.height, 320 - pair.y);
  assert.equal(inspectorGeometry(diagram, ['a', 'b']).rotation, 30);
  assert.equal(inspectorGeometry(diagram, ['d']), null);
  assert.equal(inspectorGeometry(diagram, []), null);
});

test('a geometry edit becomes a move, resize or rotate command', async () => {
  const { inspectorGeometryChange, inspectorMixed } = await load();
  const single = { x: 10, y: 20, width: 100, height: 40, rotation: 0, single: true };
  const many = { x: 0, y: 0, width: 300, height: 200, rotation: inspectorMixed, single: false };
  assert.deepEqual(inspectorGeometryChange(single, 'x', 25), { command: 'move', dx: 15, dy: 0 });
  assert.deepEqual(inspectorGeometryChange(single, 'y', 0), { command: 'move', dx: 0, dy: -20 });
  assert.equal(inspectorGeometryChange(single, 'x', 10), null);
  assert.deepEqual(inspectorGeometryChange(single, 'width', 140), { command: 'resize', box: [10, 20, 140, 40] });
  assert.deepEqual(inspectorGeometryChange(single, 'height', 0), { command: 'resize', box: [10, 20, 100, 1] });
  assert.equal(inspectorGeometryChange(single, 'height', 40), null);
  assert.deepEqual(inspectorGeometryChange(many, 'width', 150),
    { command: 'resize', box: [0, 0, 150, 200], from: [0, 0, 300, 200] });
  assert.deepEqual(inspectorGeometryChange(single, 'rotation', 190), { command: 'rotate', degrees: -170 });
  assert.deepEqual(inspectorGeometryChange(single, 'rotation', -180), { command: 'rotate', degrees: 180 });
  assert.deepEqual(inspectorGeometryChange(many, 'rotation', 45), { command: 'rotate', degrees: 45 });
  assert.equal(inspectorGeometryChange(single, 'rotation', 360), null);
  assert.equal(inspectorGeometryChange(single, 'depth', 3), null);
  assert.equal(inspectorGeometryChange(single, 'x', Number.NaN), null);
  assert.equal(inspectorGeometryChange(null, 'x', 1), null);
});

test('the selection summary names one object or counts several by kind', async () => {
  const { inspectorSummary } = await load();
  const diagram = page({
    a: { kind: 'rect', box: [0, 0, 10, 10], text: 'Checkout\nsecond line' },
    b: { kind: 'shape', shape: 'flowchart.document', box: [0, 0, 10, 10] },
    t: { kind: 'text', box: [0, 0, 10, 10], text: 'Note' },
    c: { kind: 'arrow', from: ['a', 'east'], to: ['b', 'west'] },
    i: { kind: 'ink', points: [[0, 0], [1, 1]] },
    g: { kind: 'group', members: ['a', 'b'] },
    s: { kind: 'shape', shape: 'services.internet', box: [0, 0, 48, 48], text: 'Front Door' },
  });
  assert.equal(inspectorSummary(diagram, []), null);
  assert.equal(inspectorSummary(diagram, ['zzz']), null);
  assert.deepEqual(inspectorSummary(diagram, ['a']), { title: 'Rectangle', detail: 'Checkout', count: 1 });
  assert.deepEqual(inspectorSummary(diagram, ['b']), { title: 'Document', detail: '', count: 1 });
  assert.deepEqual(inspectorSummary(diagram, ['s']), { title: 'Front Door', detail: '', count: 1 });
  assert.deepEqual(inspectorSummary(diagram, ['a', 'b', 't', 'c', 'i', 'g']), {
    title: '6 objects', detail: '2 shapes, 1 text, 1 connector, 1 pen stroke, 1 group', count: 6,
  });
});

test('arrange flags follow the number of movable objects, groups and locks', async () => {
  const { inspectorArrange, inspectorMixed } = await load();
  const diagram = page({
    a: { kind: 'rect', box: [0, 0, 10, 10], locked: true },
    b: { kind: 'rect', box: [20, 0, 10, 10] },
    c: { kind: 'arrow', from: ['a', 'east'], to: ['b', 'west'] },
    d: { kind: 'arrow', from: [0, 50], to: ['b', 'west'] },
    e: { kind: 'line', from: ['a', 'east'], to: ['b', 'west'], bends: [[5, 5]] },
    i: { kind: 'ink', points: [[0, 0], [1, 1]] },
    g: { kind: 'group', members: ['a', 'b'] },
  });
  assert.deepEqual(inspectorArrange(diagram, ['a', 'c']),
    { count: 2, canAlign: false, canDistribute: false, canGroup: true, canUngroup: false, locked: inspectorMixed, layerLocked: false });
  assert.equal(inspectorArrange(diagram, ['a', 'b', 'c']).canAlign, true);
  assert.equal(inspectorArrange(diagram, ['d', 'e', 'i']).canDistribute, true);
  assert.equal(inspectorArrange(diagram, ['a']).locked, true);
  assert.equal(inspectorArrange(diagram, ['b']).locked, false);
  assert.equal(inspectorArrange(diagram, ['g', 'g']).canUngroup, true);
  assert.equal(inspectorArrange(diagram, ['g']).canGroup, false);

  const layered = page({ ...diagram.objects, b: { ...diagram.objects.b, extensions: { 'app.ledgerboard.layers': 'back' } } }, {
    extensions: { 'app.ledgerboard.layers': [{ id: 'base', name: 'Base' }, { id: 'back', name: 'Back', locked: true }] },
  });
  assert.equal(inspectorArrange(layered, ['a', 'b']).layerLocked, true);
  assert.equal(inspectorArrange(layered, ['b']).layerLocked, true);
  assert.equal(inspectorArrange(layered, ['b']).locked, false);
  assert.equal(inspectorArrange(layered, ['a', 'c']).layerLocked, false);
});

test('connect targets list the other shapes in reading order', async () => {
  const { inspectorConnectTargets } = await load();
  const diagram = page({
    b: { kind: 'rect', box: [200, 0, 10, 10], name: 'Second' },
    a: { kind: 'ellipse', box: [0, 0, 10, 10] },
    c: { kind: 'rect', box: [0, 100, 10, 10], text: 'Third' },
    x: { kind: 'arrow', from: ['a', 'east'], to: ['b', 'west'] },
  });
  assert.deepEqual(inspectorConnectTargets(diagram, 'a'), [
    { id: 'b', label: 'Second', kind: 'Rectangle' },
    { id: 'c', label: 'Third', kind: 'Rectangle' },
  ]);
  assert.deepEqual(inspectorConnectTargets(diagram, 'x'), []);
});

test('page tabs list pages in order and the page limit follows the version', async () => {
  const { inspectorPageTabs, inspectorPageLimit } = await load();
  const document = {
    version: 2, pageOrder: ['p1', 'p2', 'gone'],
    pages: { p1: { name: 'Overview', order: ['a'], objects: {} }, p2: { name: 'Detail', order: [], objects: {} } },
  };
  assert.deepEqual(inspectorPageTabs(document, 'p2'), [
    { id: 'p1', name: 'Overview', index: 0, current: false, objects: 1 },
    { id: 'p2', name: 'Detail', index: 1, current: true, objects: 0 },
  ]);
  assert.deepEqual(inspectorPageTabs(null, 'p1'), []);
  assert.equal(inspectorPageLimit(document), 32);
  assert.equal(inspectorPageLimit({ version: 1 }), 16);
  assert.equal(inspectorPageLimit(null), 16);
});

test('revealing bounds pans only when they are not comfortably on screen', async () => {
  const { inspectorRevealView } = await load();
  const view = { x: -100, y: -50, zoom: 2 };
  const size = { width: 800, height: 600 };
  assert.equal(inspectorRevealView(view, size, [0, 0, 100, 100]), null);
  assert.deepEqual(inspectorRevealView(view, size, [270, 0, 300, 100]), { x: 85, y: -100, zoom: 2 });
  assert.deepEqual(inspectorRevealView(view, size, [-120, -60, -80, -40]), { x: -300, y: -200, zoom: 2 });
  assert.deepEqual(inspectorRevealView(view, size, [0, 0, 100, 100], 200), { x: -150, y: -100, zoom: 2 });
  assert.deepEqual(inspectorRevealView({ x: 0, y: 0 }, size, [900, 0, 1000, 10]), { x: 550, y: -295, zoom: 1 });
  assert.equal(inspectorRevealView(view, size, null), null);
  assert.equal(inspectorRevealView(null, size, [0, 0, 1, 1]), null);
  assert.equal(inspectorRevealView(view, { width: 0, height: 600 }, [0, 0, 1, 1]), null);
  assert.equal(inspectorRevealView(view, undefined, [0, 0, 1, 1]), null);
});

test('layer rows run top-most first with counts, the active layer and what can move', async () => {
  const { inspectorLayerRows, inspectorCanAssignLayer } = await load();
  const diagram = page({
    a: { kind: 'rect', box: [0, 0, 10, 10] },
    b: { kind: 'rect', box: [20, 0, 10, 10], extensions: { [layerKey]: 'notes' } },
    h: { kind: 'rect', box: [40, 0, 10, 10], extensions: { [layerKey]: 'hidden' } },
    g: { kind: 'group', members: ['a', 'b'] },
  }, {
    extensions: { [layerKey]: [
      { id: 'base', name: 'Base' },
      { id: 'notes', name: 'Notes' },
      { id: 'hidden', name: 'Hidden', hidden: true },
      { id: 'locked', name: 'Locked', locked: true },
    ] },
  });
  const rows = inspectorLayerRows(diagram, 'notes', ['b', 'missing']);
  assert.deepEqual(rows.map(row => row.id), ['locked', 'hidden', 'notes', 'base']);
  assert.deepEqual(rows.map(row => row.count), [0, 1, 1, 1]);
  assert.deepEqual(rows.map(row => row.active), [false, false, true, false]);
  assert.deepEqual(rows.map(row => row.selected), [false, false, true, false]);
  assert.deepEqual(rows.map(row => [row.canRaise, row.canLower]), [[false, true], [true, true], [true, true], [true, false]]);
  assert.equal(inspectorLayerRows(diagram, 'nope').find(row => row.active).id, 'base');

  assert.equal(inspectorCanAssignLayer(diagram, ['a'], 'notes'), true);
  assert.equal(inspectorCanAssignLayer(diagram, ['b'], 'notes'), false);
  assert.equal(inspectorCanAssignLayer(diagram, ['a'], 'hidden'), false);
  assert.equal(inspectorCanAssignLayer(diagram, ['a'], 'locked'), false);
  assert.equal(inspectorCanAssignLayer(diagram, ['a'], 'missing'), false);
  assert.equal(inspectorCanAssignLayer(diagram, ['missing'], 'notes'), false);
});

test('swatch check marks pick dark or light ink for contrast', async () => {
  const { inspectorInkOn } = await load();
  assert.equal(inspectorInkOn('#ffec99'), '#17202a');
  assert.equal(inspectorInkOn('#1c7ed6'), '#ffffff');
  assert.equal(inspectorInkOn('#000000'), '#ffffff');
  assert.equal(inspectorInkOn('none'), '#17202a');
});

test('a virtual list renders the rows in view plus overscan and scrolls rows into view by the least amount', async () => {
  const { inspectorListWindow, inspectorScrollTo } = await load();
  assert.deepEqual(inspectorListWindow({ count: 2000, rowHeight: 38, scrollTop: 0, viewport: 380 }), { start: 0, end: 16, height: 76000 });
  assert.deepEqual(inspectorListWindow({ count: 2000, rowHeight: 38, scrollTop: 3800, viewport: 380, overscan: 2 }), { start: 98, end: 112, height: 76000 });
  // An unknown viewport shows 12 rows; scrolling past the end keeps the last rows.
  assert.deepEqual(inspectorListWindow({ count: 2000, rowHeight: 38 }), { start: 0, end: 18, height: 76000 });
  assert.deepEqual(inspectorListWindow({ count: 5, rowHeight: 38, scrollTop: 9999, viewport: 380, overscan: 1 }), { start: 3, end: 5, height: 190 });
  assert.deepEqual(inspectorListWindow({ count: 0, rowHeight: 38, scrollTop: -5, viewport: 380 }), { start: 0, end: 0, height: 0 });

  const view = { rowHeight: 38, scrollTop: 380, viewport: 380 };
  assert.equal(inspectorScrollTo(12, view), 380);
  assert.equal(inspectorScrollTo(5, view), 190);
  assert.equal(inspectorScrollTo(30, view), 798);
  assert.equal(inspectorScrollTo(30, { rowHeight: 38 }), 1140);
});

test('type-ahead finds the next label starting with the typed text, cycling on a repeated letter', async () => {
  const { inspectorTypeAhead } = await load();
  const labels = ['Alpha', 'beta', 'Apple', 'Item 1', 'Item 12', 'Item 2'];
  assert.equal(inspectorTypeAhead(labels, 'a'), 0);
  assert.equal(inspectorTypeAhead(labels, 'A', 0), 2);
  assert.equal(inspectorTypeAhead(labels, 'a', 2), 0);
  assert.equal(inspectorTypeAhead(labels, 'aa', 0), 2);
  assert.equal(inspectorTypeAhead(labels, 'item 1', 3), 3);
  assert.equal(inspectorTypeAhead(labels, 'item 12', 3), 4);
  assert.equal(inspectorTypeAhead(labels, 'item 2', -1), 5);
  assert.equal(inspectorTypeAhead(labels, 'zebra', 1), -1);
  assert.equal(inspectorTypeAhead(labels, ''), -1);
  assert.equal(inspectorTypeAhead(labels, undefined), -1);
  assert.equal(inspectorTypeAhead([], 'a'), -1);
});

test('outline entries filter on their accessible description', async () => {
  const { inspectorFilterEntries } = await load();
  const entries = [
    { id: 'a', kindName: 'Rectangle', label: 'Checkout', connections: [{ direction: 'to', other: 'Mail', label: '' }] },
    { id: 'b', kindName: 'Rectangle', label: 'Mail', connections: [] },
    { id: 'e', kindName: 'Arrow', label: 'send', connections: [], ends: ['Checkout', 'Mail'] },
  ];
  assert.equal(inspectorFilterEntries(entries, '  '), entries);
  assert.equal(inspectorFilterEntries(entries, null), entries);
  assert.deepEqual(inspectorFilterEntries(entries, 'MAIL').map(entry => entry.id), ['a', 'b', 'e']);
  assert.deepEqual(inspectorFilterEntries(entries, 'arrow').map(entry => entry.id), ['e']);
  assert.deepEqual(inspectorFilterEntries(entries, 'nothing'), []);
  const withFields = [{ ...entries[0], searchText: ['Private description', 'Virtual machine'] }];
  assert.deepEqual(inspectorFilterEntries(withFields, 'private'), withFields);
  assert.deepEqual(inspectorFilterEntries(withFields, 'machine'), withFields);
  assert.deepEqual(inspectorFilterEntries(withFields, 'missing'), []);
});

test('shortcuts name the platform command key: Meta on Apple platforms, Control elsewhere', async () => {
  const { inspectorIsMac, inspectorAriaShortcuts } = await load();
  const { keyboardIsMac } = await import('../../src/webview/diagram-keyboard.mjs');
  assert.equal(inspectorIsMac({ platform: 'MacIntel' }), true);
  assert.equal(inspectorIsMac({ platform: 'iPad' }), true);
  assert.equal(inspectorIsMac({ platform: '', userAgentData: { platform: 'macOS' } }), true);
  assert.equal(inspectorIsMac({ platform: 'Win32', userAgentData: { platform: 'Windows' } }), false);
  assert.equal(inspectorIsMac({ platform: 'Linux x86_64' }), false);
  assert.equal(inspectorIsMac(undefined), false);
  assert.equal(keyboardIsMac({ platform: 'iPhone' }), true);
  assert.equal(keyboardIsMac({ platform: 'Linux' }), false);
  assert.equal(inspectorAriaShortcuts(['/', 'mod+k']), '/ Control+K');
  assert.equal(inspectorAriaShortcuts(['/', 'mod+k'], { mac: true }), '/ Meta+K');
  assert.equal(inspectorAriaShortcuts(['ArrowUp', 'shift+alt+Enter', 'mod++'], { mac: true }), 'ArrowUp Shift+Alt+Enter Meta++');
});