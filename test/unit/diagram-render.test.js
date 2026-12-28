const assert = require('node:assert/strict');
const test = require('node:test');
const { checkoutDiagram, crossingDiagram, drawingDiagram, mailDragDiagram, shapePackFixture } = require('../fixtures/diagram-fixtures.js');

const modules = Promise.all([
  import('../../src/webview/diagram-render.mjs'),
  import('../../src/webview/diagram-routing.mjs'),
  import('../../src/webview/diagram-packs.mjs'),
  import('../../src/webview/diagram-catalog.mjs'),
  import('../../src/webview/diagram-edits.mjs'),
  import('../../src/webview/diagram-transaction.mjs'),
]);

async function load() {
  const [render, routing, packs, catalog, edits, transaction] = await modules;
  return { ...render, ...packs, ...catalog, ...edits, ...transaction, connectorGeometry: routing.connectorGeometry, nearestPathPosition: routing.nearestPathPosition };
}

// Seven units per character: a measurer whose layout is easy to check by hand.
const fixedWidth = text => text.length * 7;
const layerKey = 'app.ledgerboard.layers';

function page(objects, extra = {}) {
  return { name: 'Page', objects, order: Object.keys(objects), ...extra };
}

function documentOf(pageRecord, extra = {}) {
  return { version: 2, id: 'doc', title: 'Doc', tickets: [], pages: { p1: pageRecord }, pageOrder: ['p1'], ...extra };
}

function all(element, predicate) {
  const found = [];
  const visit = node => {
    if (predicate(node)) found.push(node);
    for (const child of node.children ?? []) visit(child);
  };
  visit(element);
  return found;
}

function pointsOf(value) {
  return value.split(' ').map(pair => pair.split(',').map(Number));
}

function near(actual, expected, message) {
  assert.ok(Math.abs(actual - expected) < 0.02, `${message}: ${actual} is not ${expected}`);
}

function connected(connector, a = [0, 0, 100, 60], b = [300, 0, 100, 60]) {
  return page({
    a: { kind: 'rect', box: a },
    b: { kind: 'rect', box: b },
    e: { from: ['a', 'east'], to: ['b', 'west'], kind: 'arrow', ...connector },
  });
}

test('font stacks and themes are fixed, frozen data', async () => {
  const { fontStack, lightTheme, darkTheme } = await load();
  assert.match(fontStack('serif'), /^Georgia/);
  assert.match(fontStack('mono'), /monospace$/);
  assert.match(fontStack('hand'), /cursive$/);
  assert.equal(fontStack('sans'), lightTheme.fontFamily);
  for (const unknown of ['fantasy', undefined, '__proto__', 'toString']) assert.equal(fontStack(unknown), fontStack('sans'));
  for (const theme of [lightTheme, darkTheme]) {
    assert.ok(Object.isFrozen(theme));
    for (const key of ['background', 'fill', 'stroke', 'text', 'shadow']) assert.match(theme[key], /^#[0-9a-f]{6}$/);
  }
});

test('rounded rectangles that frame a container keep the ordinary label inset', async () => {
  const { renderObject, shapeGeometry } = await load();
  const frame = { kind: 'roundedRect', box: [0, 0, 160, 100], text: 'Network',
    style: { cornerRadius: 8, fontSize: 13, textAlign: 'left', verticalAlign: 'top' } };
  const drawing = page({
    frame, plain: { ...frame }, child: { kind: 'rect', box: [20, 30, 40, 30] },
    group: { kind: 'group', members: ['frame', 'child'], extensions: { 'app.ledgerboard.container': { frame: 'frame', pad: 20 } } },
  });
  const label = (id) => renderObject(drawing, id).children.find((child) => child.tag === 'text');
  assert.deepEqual(label('frame'), label('plain'));
  assert.equal(label('frame').attrs.x, '8');
  assert.equal(label('frame').attrs.y, '11.8');
  assert.deepEqual(shapeGeometry('roundedRect', 160, 100).textBox, { x: 8, y: 4, width: 144, height: 92 });
});

test('pack title lines are bold when single or wrapped and only authored breaks end the title', async (t) => {
  const api = await load();
  await import('../../src/webview/diagram-pack-basic.mjs');
  const base = shapePackFixture('title-lines');
  base.shapes[0] = { ...base.shapes[0], size: [180, 140], textBox: { x: 0, y: 0, width: 'w-40', height: 'h' }, labelTitle: true };
  api.registerPack(base);
  t.after(() => api.unregisterPack(base.id));
  const label = (object) => api.renderObject(page({ value: object }), 'value', { measure: fixedWidth }).children.find((child) => child.tag === 'text');
  const service = (text) => ({ kind: 'shape', shape: 'services.people', box: [0, 0, 180, 140], text, style: { fontSize: 12 } });
  const single = label(service('Visitors'));
  assert.equal(single.children[0].text, 'Visitors');
  assert.equal(single.children[0].attrs['font-weight'], 'bold');
  assert.equal(single.children[0].attrs['font-size'], '13');
  const wrapped = label({ ...service('A long service name that wraps\nSubtitle'), shape: 'title-lines.box' });
  assert.deepEqual(wrapped.children.map((child) => [child.text, child.attrs['font-weight']]), [
    ['A long service name', 'bold'], ['that wraps', 'bold'], ['Subtitle', undefined],
  ]);
  const explicit = label(service('Visitors\nPeople'));
  assert.deepEqual(explicit.children.map((child) => [child.text, child.attrs['font-weight']]), [['Visitors', 'bold'], ['People', undefined]]);
  const global = label({ ...service('Visitors\nPeople'), style: { fontSize: 12, fontWeight: 'bold' } });
  assert.deepEqual(global.children.map((child) => [child.text, child.attrs['font-weight']]), [['Visitors', 'bold'], ['People', 'normal']]);
  const defaultSize = label({ ...service('Visitors\nPeople'), style: {} });
  assert.deepEqual(defaultSize.children.map((child) => [child.text, child.attrs['font-size'], child.attrs['font-weight']]),
    [['Visitors', '15', 'bold'], ['People', undefined, undefined]]);
});

test('layoutText breaks lines, wraps words, splits long words and aligns the block', async () => {
  const { layoutText } = await load();
  const free = layoutText('one\r\ntwo\rthree\nfour', {}, fixedWidth);
  assert.deepEqual(free.lines.map(line => [line.text, line.x]), [['one', 0], ['two', 0], ['three', 0], ['four', 0]]);
  assert.equal(free.height, 4 * 14 * 1.2);
  assert.equal(free.width, 35);
  assert.equal(free.overflow, false);
  assert.deepEqual(layoutText(null, {}, fixedWidth).lines.map(line => line.text), ['']);
  assert.deepEqual(layoutText('', { width: 50 }, fixedWidth).lines.map(line => line.text), ['']);

  const wrapped = layoutText('aaa bb cccc', { width: 40, height: 100, fontSize: 10, lineHeight: 2 }, fixedWidth);
  assert.deepEqual(wrapped.lines.map(line => line.text), ['aaa', 'bb', 'cccc']);
  assert.deepEqual(wrapped.lines.map(line => line.x), [20, 20, 20]);
  assert.deepEqual(wrapped.lines.map(line => line.y), [30, 50, 70]);
  assert.deepEqual(wrapped.lines.map(line => line.width), [21, 14, 28]);
  assert.equal(layoutText('aa bb', { width: 35 }, fixedWidth).lines.length, 1);

  const left = layoutText('a\nb', { width: 80, height: 60, textAlign: 'left', verticalAlign: 'top', fontSize: 10 }, fixedWidth);
  assert.deepEqual(left.lines.map(line => [line.x, line.y]), [[0, 6], [0, 18]]);
  const right = layoutText('a\nb', { width: 80, height: 60, textAlign: 'right', verticalAlign: 'bottom', fontSize: 10 }, fixedWidth);
  assert.deepEqual(right.lines.map(line => [line.x, line.y]), [[80, 42], [80, 54]]);
  const fallback = layoutText('a', { width: 80, height: 60, textAlign: 'justify', verticalAlign: 'baseline', fontSize: -3, lineHeight: 0 }, fixedWidth);
  assert.deepEqual(fallback.lines.map(line => [line.x, line.y]), [[40, 30]]);
  assert.equal(fallback.height, 14 * 1.2);

  const broken = layoutText('ab abcdefgh', { width: 21 }, fixedWidth);
  assert.deepEqual(broken.lines.map(line => line.text), ['ab', 'abc', 'def', 'gh']);
  assert.equal(broken.overflow, false);
  const narrow = layoutText('ab cd', { width: -5 }, fixedWidth);
  assert.deepEqual(narrow.lines.map(line => line.text), ['a', 'b', 'c', 'd']);
  assert.equal(narrow.overflow, true, 'a character wider than the box overflows');
  assert.equal(layoutText('a\nb\nc', { width: 100, height: 20 }, fixedWidth).overflow, true);
  assert.equal(layoutText('a', { width: 100, height: Infinity }, fixedWidth).overflow, false);
});

test('the default estimator is deterministic and the measurer can be replaced and reset', async t => {
  const { layoutText, setTextMeasurer } = await load();
  t.after(() => setTextMeasurer(null));
  const width = (text, options = {}) => layoutText(text, { fontSize: 10, ...options }).width;
  near(width('a'), 5.3, 'average letter');
  near(width('i'), 2.7, 'narrow letter');
  near(width('t'), 3.6, 'thin letter');
  near(width('m'), 8.6, 'wide letter');
  near(width('A'), 6.6, 'capital');
  near(width('0'), 5.6, 'digit');
  near(width('a b'), 13.4, 'space');
  near(width('漢🙂'), 20, 'wide characters and emoji take a full em');
  near(width('e\u0301\u200b'), 5.3, 'combining and zero-width characters take no space');
  near(width('abc', { fontFamily: 'mono' }), 18, 'monospace');
  near(width('漢', { fontFamily: 'mono' }), 12, 'wide monospace');
  near(width('a', { fontWeight: 'bold' }), 5.565, 'bold');
  near(width('a', { fontFamily: 'hand' }), 5.936, 'hand');
  near(width('a', { fontFamily: 'fantasy' }), 5.3, 'unknown family');

  const calls = [];
  setTextMeasurer((text, font) => {
    calls.push(font);
    return text.length * 3;
  });
  assert.equal(layoutText('abcd', { fontFamily: 'serif', fontWeight: 'bold', fontStyle: 'italic', fontSize: 12 }).width, 12);
  assert.deepEqual(calls[0], { fontSize: 12, fontFamily: 'serif', fontStack: 'Georgia, Cambria, Times New Roman, Times, serif', fontWeight: 'bold', fontStyle: 'italic' });
  assert.ok(Object.isFrozen(calls[0]));
  assert.equal(layoutText('abcd', {}, fixedWidth).width, 28, 'an explicit measurer wins over the installed one');
  for (const broken of [() => NaN, () => -1, () => Infinity, () => 'wide']) {
    near(layoutText('a', { fontSize: 10 }, broken).width, 5.3, 'an unusable measurement falls back to the estimate');
  }
  setTextMeasurer('not a function');
  near(layoutText('a', { fontSize: 10 }).width, 5.3, 'a non-function restores the estimator');
});

test('roughPath is deterministic, level-dependent and falls back to clean segments', async () => {
  const { roughPath } = await load();
  const square = [[0, 0], [100, 0], [100, 100], [0, 100]];
  assert.equal(roughPath(square, 1, 0), 'M0 0 L100 0 L100 100 L0 100');
  assert.equal(roughPath(square, 1, 3, { closed: true }), 'M0 0 L100 0 L100 100 L0 100 Z');
  assert.equal(roughPath([...square, [0, 0]], 1, undefined, { closed: true }), 'M0 0 L100 0 L100 100 L0 100 Z');
  assert.equal(roughPath([[1, 1], [1, 1]], 1, 1), 'M1 1');
  assert.equal(roughPath([], 1, 2), '');

  const sketch = roughPath(square, 7, 1, { closed: true });
  assert.equal(sketch, roughPath(square, 7, 1, { closed: true }));
  assert.notEqual(sketch, roughPath(square, 8, 1, { closed: true }));
  assert.notEqual(sketch, roughPath(square, 7, 2, { closed: true }));
  assert.equal(sketch.match(/M/g).length, 4, 'a closed square is stroked as one run per side');
  assert.match(sketch, /Q/);
  assert.doesNotMatch(sketch, /NaN|Infinity/);
  assert.equal(roughPath(square, 7, 1).match(/M/g).length, 3);

  const circle = Array.from({ length: 16 }, (_, index) => [50 + 50 * Math.cos(index * Math.PI / 8), 50 + 50 * Math.sin(index * Math.PI / 8)]);
  assert.equal(roughPath(circle, 7, 1, { closed: true }).match(/M/g).length, 1, 'a loop without corners is one run');

  const fill = roughPath(square, 7, 2, { fill: true });
  assert.equal(fill.match(/M/g).length, 1);
  assert.match(fill, / Z$/);
  assert.doesNotMatch(fill, /Q/);
  assert.equal(fill, roughPath([...square, [0, 0]], 7, 2, { fill: true }));
});

test('classic nodes render native bodies with wrapped, centred labels', async () => {
  const { renderObject, renderPage, sceneElements, lightTheme } = await load();
  const nodes = page({
    a: { kind: 'rect', text: 'Checkout service', box: [0, 0, 100, 60] },
    r: { kind: 'roundedRect', box: [0, 100, 100, 60] },
    c: { kind: 'roundedRect', box: [0, 200, 100, 60], style: { cornerRadius: 80 } },
    o: { kind: 'ellipse', box: [200, 0, 80, 40] },
    d: { kind: 'diamond', box: [200, 100, 40, 20] },
    g: { kind: 'group', members: ['a', 'o'] },
  });
  const ctx = { measure: fixedWidth };
  const rect = renderObject(nodes, 'a', ctx);
  assert.deepEqual(rect.attrs, { 'data-object-id': 'a' });
  assert.deepEqual(rect.children[0], { tag: 'rect', attrs: { x: '0', y: '0', width: '100', height: '60', fill: lightTheme.fill, stroke: lightTheme.stroke, 'stroke-width': '1' } });
  const label = rect.children[1];
  assert.equal(label.attrs['text-anchor'], 'middle');
  assert.equal(label.attrs['font-family'], lightTheme.fontFamily);
  assert.equal(label.attrs.fill, lightTheme.text);
  assert.equal(label.attrs['font-weight'], undefined);
  assert.deepEqual(label.children.map(span => [span.text, span.attrs.x, span.attrs.y]), [['Checkout', '50', '21.6'], ['service', '50', '38.4']]);
  assert.equal(renderObject(nodes, 'r').children[0].attrs.rx, '12');
  assert.equal(renderObject(nodes, 'c').children[0].attrs.rx, '30', 'the radius is clamped to half the shorter side');
  assert.deepEqual(renderObject(nodes, 'o').children[0].attrs, { cx: '240', cy: '20', rx: '40', ry: '20', fill: lightTheme.fill, stroke: lightTheme.stroke, 'stroke-width': '1' });
  assert.equal(renderObject(nodes, 'd').children[0].attrs.points, '220,100 240,110 220,120 200,110');
  assert.equal(renderObject(nodes, 'g'), null, 'groups draw nothing');
  assert.equal(renderObject(nodes, 'missing'), null);
  assert.equal(renderObject(nodes, 'toString'), null);
  assert.deepEqual(renderPage(nodes).map(record => record.attrs['data-object-id']), ['a', 'r', 'c', 'o', 'd']);
  assert.deepEqual(sceneElements(nodes), renderPage(nodes));
});

test('label typography follows the style and the shape text box', async () => {
  const { renderObject, shapeGeometry, fontStack } = await load();
  const style = { fontFamily: 'serif', fontWeight: 'bold', fontStyle: 'italic', textAlign: 'right', verticalAlign: 'bottom', fontSize: 10, textColor: '#aa0000' };
  const nodes = page({ a: { kind: 'rect', text: 'Hi', box: [10, 20, 200, 100], style } });
  const label = renderObject(nodes, 'a', { measure: fixedWidth }).children[1];
  const box = shapeGeometry('rect', 200, 100).textBox;
  assert.deepEqual(label.attrs, {
    x: String(10 + box.x + box.width), y: String(20 + box.y + box.height - 6), 'text-anchor': 'end', 'dominant-baseline': 'middle',
    'font-size': '10', 'font-family': fontStack('serif'), fill: '#aa0000', 'font-weight': 'bold', 'font-style': 'italic',
  });
  const left = renderObject(page({ a: { kind: 'rect', text: 'Hi', box: [0, 0, 100, 40], style: { textAlign: 'left', fontFamily: 'mono' } } }), 'a').children[1];
  assert.equal(left.attrs['text-anchor'], 'start');
  assert.equal(left.attrs['font-family'], fontStack('mono'));
  assert.equal(left.attrs.x, String(box.x));
});

test('text objects draw a body only when interactive or styled', async () => {
  const { renderObject, lightTheme } = await load();
  const nodes = page({
    plain: { kind: 'text', text: 'Note', box: [0, 0, 100, 40] },
    boxed: { kind: 'text', text: 'Note', box: [0, 100, 100, 40], style: { fill: '#ffeeaa' } },
    framed: { kind: 'text', text: 'Note', box: [0, 200, 100, 40], style: { stroke: '#333333', roughness: 2 } },
  });
  const plain = renderObject(nodes, 'plain', { measure: fixedWidth });
  assert.deepEqual(plain.children.map(child => child.tag), ['text']);
  assert.deepEqual([plain.children[0].attrs['text-anchor'], plain.children[0].attrs.x, plain.children[0].attrs.y], ['start', '0', '8.4']);
  const interactive = renderObject(nodes, 'plain', { interactive: true });
  assert.deepEqual(interactive.children[0], { tag: 'rect', attrs: { x: '0', y: '0', width: '100', height: '40', fill: 'transparent', stroke: 'none', 'stroke-width': '1' } });
  const boxed = renderObject(nodes, 'boxed', { measure: fixedWidth, interactive: true });
  assert.equal(boxed.children[0].attrs.fill, '#ffeeaa', 'an explicit fill stays visible while editing');
  assert.equal(boxed.children[0].attrs.rx, undefined);
  assert.deepEqual([boxed.children[1].attrs.x, boxed.children[1].attrs.y], ['4', '112.4'], 'a visible background insets the text');
  const framed = renderObject(nodes, 'framed');
  assert.equal(framed.children[0].tag, 'rect', 'text is never sketched');
  assert.deepEqual([framed.children[0].attrs.fill, framed.children[0].attrs.stroke], ['none', '#333333']);
  assert.equal(framed.children[1].attrs.fill, lightTheme.text);
});

test('pack shapes render their geometry with pack style defaults', async () => {
  const { renderObject, shapeGeometry, lightTheme } = await load();
  const nodes = page({
    d: { kind: 'shape', shape: 'flowchart.decision', text: 'Paid?', box: [10, 20, 120, 80] },
    s: { kind: 'shape', shape: 'annotation.sticky', text: 'Idea', box: [0, 200, 120, 120] },
    t: { kind: 'shape', shape: 'annotation.sticky', text: 'Idea', box: [0, 400, 120, 120], style: { fill: '#000000', stroke: '#ff0000', textColor: '#00ff00', strokeWidth: 3, dash: 'dotted' } },
  });
  const decision = renderObject(nodes, 'd', { measure: fixedWidth });
  const [body, label] = decision.children;
  assert.equal(body.attrs.transform, 'translate(10 20)');
  const geometry = shapeGeometry('flowchart.decision', 120, 80);
  assert.deepEqual(body.children.map(path => path.attrs.d), geometry.paths.map(path => path.d));
  assert.deepEqual([body.children[0].attrs.fill, body.children[0].attrs.stroke, body.children[0].attrs['stroke-linejoin']], [lightTheme.fill, lightTheme.stroke, 'round']);
  assert.equal(label.attrs['text-anchor'], 'middle');
  assert.equal(label.children[0].text, 'Paid?');

  const sticky = renderObject(nodes, 's');
  const paints = sticky.children[0].children.map(path => [path.attrs.fill, path.attrs.stroke]);
  assert.deepEqual(paints[0], ['#FFF2A8', '#D9B828']);
  assert.ok(paints.some(([fill]) => fill === 'none'), 'open detail paths stay unfilled');
  assert.ok(sticky.children[0].children.some(path => path.attrs.opacity !== undefined), 'shading keeps its opacity');
  assert.equal(sticky.children[1].attrs.fill, '#17202A');

  const styled = renderObject(nodes, 't');
  const outline = styled.children[0].children[0].attrs;
  assert.deepEqual([outline.fill, outline.stroke, outline['stroke-width'], outline['stroke-dasharray']], ['#000000', '#ff0000', '3', '2 4']);
  assert.equal(styled.children[1].attrs.fill, '#00ff00');
});

test('Azure frame defaults draw dashed, coloured boundaries and a solid header; explicit style wins', async () => {
  const { renderObject, forcedTheme } = await load();
  const base = { kind: 'shape', shape: 'azure-groups.virtual-network', text: 'Network', box: [0, 0, 320, 180] };
  const nodes = page({ a: base, b: { ...base, style: { dash: 'solid', stroke: '#123456' } } });
  const frame = renderObject(nodes, 'a');
  const [outline, header, accent] = frame.children[0].children;
  assert.equal(outline.attrs['stroke-dasharray'], '8 5');
  assert.equal(outline.attrs.fill, 'none');
  assert.match(outline.attrs.stroke, /^#[0-9a-f]{6}$/i);
  assert.equal(header.attrs.stroke, outline.attrs.stroke);
  assert.equal(accent.attrs.fill, outline.attrs.stroke);
  assert.equal(accent.attrs.stroke, 'none');
  assert.equal(frame.children[1].children[0].text, 'Network');
  const styled = renderObject(nodes, 'b').children[0].children;
  assert.equal(styled[0].attrs.stroke, '#123456');
  assert.equal(styled[0].attrs['stroke-dasharray'], undefined);
  const forced = renderObject(nodes, 'a', { theme: forcedTheme, forced: true }).children[0].children;
  assert.equal(forced[0].attrs.stroke, 'CanvasText');
  assert.equal(forced[0].attrs['stroke-dasharray'], '8 5');
});

test('AWS groups draw their conventional border, solid header and accessible forced colours', async () => {
  const { renderObject, forcedTheme } = await load();
  const base = { kind: 'shape', shape: 'aws-groups.region', text: 'Region', box: [0, 0, 320, 180] };
  const nodes = page({
    a: base,
    b: { ...base, style: { dash: 'solid', stroke: '#123456' } },
    c: { ...base, shape: 'aws-groups.vpc', text: 'VPC' },
  });
  const frame = renderObject(nodes, 'a');
  const [outline, header, accent] = frame.children[0].children;
  assert.deepEqual([outline.attrs.fill, outline.attrs.stroke, outline.attrs['stroke-dasharray']], ['none', '#00A4A6', '8 5']);
  assert.deepEqual([header.attrs.fill, header.attrs.stroke, header.attrs['stroke-dasharray']], ['#00A4A6', 'none', '8 5']);
  assert.deepEqual([accent.attrs.fill, accent.attrs.stroke], ['#00A4A6', 'none']);
  assert.equal(frame.children[1].children[0].text, 'Region');
  assert.equal(renderObject(nodes, 'b').children[0].children[0].attrs.stroke, '#123456');
  assert.equal(renderObject(nodes, 'b').children[0].children[0].attrs['stroke-dasharray'], undefined);
  assert.equal(renderObject(nodes, 'c').children[0].children[0].attrs['stroke-dasharray'], undefined);
  const forced = renderObject(nodes, 'a', { theme: forcedTheme, forced: true }).children[0].children;
  assert.equal(forced[0].attrs.stroke, 'CanvasText');
  assert.equal(forced[0].attrs['stroke-dasharray'], '8 5');
  assert.equal(forced[1].attrs.fill, 'CanvasText');
});

test('legacy symbols keep their icon and the label moves aside for it', async () => {
  const { renderObject, diagramSymbols, lightTheme } = await load();
  const extensions = { 'app.ledgerboard.symbol': 'check' };
  const nodes = page({
    labelled: { kind: 'rect', text: 'Check', box: [0, 0, 120, 40], extensions },
    bare: { kind: 'rect', box: [0, 100, 120, 40], extensions },
    small: { kind: 'rect', box: [0, 200, 40, 20], extensions },
    mismatch: { kind: 'ellipse', box: [0, 300, 120, 40], extensions },
  });
  const labelled = renderObject(nodes, 'labelled', { measure: fixedWidth });
  const icon = labelled.children[1];
  assert.deepEqual(icon.attrs, {
    d: diagramSymbols.check.path, transform: `translate(${20 / 3} 10) scale(1)`,
    fill: 'none', stroke: lightTheme.stroke, 'stroke-width': '1.5', 'stroke-linecap': 'round',
  });
  assert.equal(labelled.children[2].children[0].text, 'Check');
  assert.equal(renderObject(nodes, 'bare').children[1].attrs.transform, 'translate(50 110) scale(1)');
  assert.equal(renderObject(nodes, 'small').children[1].attrs.transform, 'translate(15 205) scale(0.5)');
  assert.equal(renderObject(nodes, 'mismatch').children.length, 1, 'a symbol only applies to its own kind');
  const legacy = renderObject(nodes, 'labelled', { version: 1 });
  assert.deepEqual(legacy.children.at(-1).attrs, {
    x: '70', y: '20', 'text-anchor': 'middle', 'dominant-baseline': 'middle', 'font-size': '14', 'font-family': lightTheme.fontFamily, fill: lightTheme.text,
  });
});

test('an unknown shape renders a labelled placeholder', async () => {
  const { renderObject, lightTheme } = await load();
  const nodes = page({
    x: { kind: 'shape', shape: 'aws.lambda', box: [0, 0, 80, 40] },
    y: { kind: 'shape', shape: 'aws.lambda', text: 'Resize', box: [0, 100, 80, 40], style: { textColor: '#123456' } },
  });
  const blank = renderObject(nodes, 'x', { measure: fixedWidth });
  assert.equal(blank.attrs['data-unknown-shape'], 'aws.lambda');
  assert.deepEqual(blank.children[0], { tag: 'title', text: 'Shape aws.lambda is not available' });
  assert.deepEqual(blank.children[1].attrs, { x: '0', y: '0', width: '80', height: '40', fill: 'none', stroke: lightTheme.stroke, 'stroke-width': '1', 'stroke-dasharray': '6 4' });
  assert.equal(blank.children[2].children[0].text, '?');
  assert.equal(blank.children[2].attrs.fill, lightTheme.text);
  const named = renderObject(nodes, 'y');
  assert.equal(named.children[2].children[0].text, 'Resize');
  assert.equal(named.children[2].attrs.fill, '#123456');
  const legacy = renderObject(nodes, 'y', { version: 1 });
  assert.deepEqual([legacy.children[2].attrs.x, legacy.children[2].attrs.y, legacy.children[2].children[0].attrs.dy], ['40', '120', '0']);
  assert.equal(renderObject(nodes, 'x', { version: 1 }).children[2].children[0].text, '?');
});

test('missing cloud icons name their artwork and keep the same placeholder in legacy output', async () => {
  const { renderObject } = await load();
  const nodes = page({
    key: { kind: 'shape', shape: 'azure-icons.key-vault', box: [0, 0, 80, 40] },
    unknown: { kind: 'shape', shape: 'google-icons.unlisted-service', box: [0, 0, 160, 60] },
  });
  assert.equal(renderObject(nodes, 'key').children[2].children[0].text, 'Key Vault');
  assert.equal(renderObject(nodes, 'unknown').children[2].children[0].text, 'Unlisted Service');
  assert.equal(renderObject(nodes, 'key', { version: 1 }).children[2].children[0].text, 'Key Vault');
});

test('registered packs render, icons default to a 1.5 stroke and unregistering leaves a placeholder', async t => {
  const { renderObject, registerPack, unregisterPack } = await load();
  registerPack({
    format: 1, id: 'render-test', name: 'Render test', version: '1.0.0', license: 'MIT', origin: 'Test geometry',
    categories: [{ id: 'things', name: 'Things' }],
    shapes: [{
      id: 'badge', name: 'Badge', category: 'things', size: [80, 40],
      geometry: [{ d: [['M', 0, 0], ['H', 'w'], ['V', 'h'], ['H', 0], ['Z']] }, { icon: { viewBox: [0, 0, 20, 20], d: 'M2 10h16' } }],
    }],
  });
  t.after(() => unregisterPack('render-test'));
  const nodes = page({ b: { kind: 'shape', shape: 'render-test.badge', box: [0, 0, 80, 40] } });
  const [outline, icon] = renderObject(nodes, 'b').children[0].children;
  assert.equal(outline.attrs['stroke-width'], '1');
  assert.deepEqual([icon.attrs.d, icon.attrs['stroke-width']], ['M2 10h16', '1.5']);
  assert.match(icon.attrs.transform, /^translate\(\S+ \S+\) scale\(\S+\)$/);
  unregisterPack('render-test');
  assert.equal(renderObject(nodes, 'b').attrs['data-unknown-shape'], 'render-test.badge');
});

test('pack fill rules reach clean icon and sketched fills without changing fixed artwork paints', async t => {
  const { renderObject, registerPack, unregisterPack } = await load();
  const id = 'render-fill-rule';
  registerPack({
    format: 1, id, name: 'Fill rule', version: '1.0.0', license: 'MIT', origin: 'Test geometry',
    categories: [{ id: 'things', name: 'Things' }],
    shapes: [{ id: 'hole', name: 'Hole', category: 'things', size: [64, 64], geometry: [
      { d: [['M', 0, 0], ['H', 'w'], ['V', 'h'], ['H', 0], ['Z']], fill: '#123456', fillRule: 'evenodd' },
      { icon: { viewBox: [0, 0, 24, 24], d: 'M0 0h24v24H0z M4 4h16v16H4z' }, fill: '#123456', stroke: '#abcdef', fillRule: 'evenodd' },
    ] }],
  });
  t.after(() => unregisterPack(id));
  const nodes = page({ a: { kind: 'shape', shape: `${id}.hole`, box: [0, 0, 64, 64], style: { fill: '#ff0000', stroke: '#00ff00', roughness: 2 } } });
  const paths = renderObject(nodes, 'a').children[0].children;
  assert.equal(paths[0].attrs['fill-rule'], 'evenodd');
  assert.equal(paths.at(-1).attrs['fill-rule'], 'evenodd');
  assert.equal(paths.at(-1).attrs.fill, '#123456');
  assert.equal(paths.at(-1).attrs.stroke, '#abcdef');
});

test('version 2 symbols use pack shapes and keep their icons', async () => {
  const { renderPage, renderObject, symbolOptions, diagramSymbols } = await load();
  const options = symbolOptions('router', { version: 2 });
  assert.deepEqual(options, { kind: 'shape', shape: 'symbols.router', text: 'Router' });
  const icon = renderObject(page({ r: { ...options, box: [0, 0, 140, 60] } }), 'r').children[0].children.find(path => path.attrs.transform);
  assert.equal(icon.attrs.d, diagramSymbols.router.path);
  const network = page({ gateway: { ...options, box: [0, 0, 140, 60] }, office: { kind: 'rect', box: [200, 0, 140, 60] } });
  const paths = renderPage(network).flatMap(record => all(record, node => node.tag === 'path').map(node => node.attrs.d));
  assert.ok(paths.includes(diagramSymbols.router.path));
  assert.equal(symbolOptions('router').kind, diagramSymbols.router.kind);
});

test('glyphs take readable ink on a filled body, as labels do', async () => {
  const { renderObject, diagramSymbols, darkTheme, forcedTheme } = await load();
  const extensions = { 'app.ledgerboard.symbol': 'check' };
  const scene = page({
    plain: { kind: 'shape', shape: 'symbols.service', box: [0, 0, 140, 60], text: 'Queue' },
    navy: { kind: 'shape', shape: 'symbols.service', box: [0, 100, 140, 60], text: 'Worker', style: { fill: '#1e3a8a' } },
    pale: { kind: 'shape', shape: 'symbols.service', box: [0, 200, 140, 60], style: { fill: '#dbeafe', stroke: '#93c5fd' } },
    blue: { kind: 'shape', shape: 'symbols.service', box: [0, 300, 140, 60], style: { fill: '#dbeafe', stroke: '#1d4ed8' } },
    classic: { kind: 'rect', box: [200, 0, 140, 60], text: 'Check', extensions, style: { fill: '#1e3a8a' } },
  });
  const ink = (id, ctx) => {
    const record = renderObject(scene, id, { measure: fixedWidth, ...ctx });
    const icon = all(record, node => node.tag === 'path' && [diagramSymbols.service.path, diagramSymbols.check.path].includes(node.attrs.d))[0];
    const body = all(record, node => node.tag === 'path' || node.tag === 'rect')[0];
    return [icon.attrs.stroke, body.attrs.stroke];
  };
  assert.deepEqual(ink('plain'), ['#17202a', '#17202a'], 'the stroke colour where it reads');
  assert.deepEqual(ink('navy'), ['#ffffff', '#17202a'], 'white on a dark fill');
  assert.deepEqual(ink('pale'), ['#17202a', '#93c5fd'], 'near-black when the stroke is too pale for the fill');
  assert.deepEqual(ink('blue'), ['#1d4ed8', '#1d4ed8'], 'a stroke that reads on the fill stays');
  assert.deepEqual(ink('classic'), ['#ffffff', '#17202a'], 'v1 symbol icons too');
  assert.deepEqual(ink('classic', { version: 1 }), ['#17202a', '#17202a'], 'version 1 output is unchanged');
  assert.deepEqual(ink('plain', { theme: darkTheme }), ['#e6e9ef', '#e6e9ef']);
  assert.deepEqual(ink('pale', { theme: darkTheme }), ['#17202a', '#93c5fd']);
  assert.deepEqual(ink('plain', { theme: forcedTheme }), ['CanvasText', 'CanvasText']);
  assert.deepEqual(ink('pale', { theme: forcedTheme }), ['#17202a', 'CanvasText'], 'forced colours ink an authored fill like its label');
  assert.deepEqual(ink('classic', { theme: forcedTheme }), ['#ffffff', 'CanvasText']);
});

test('rotation turns the group and shadows fall down-right on the page', async () => {
  const { renderObject, lightTheme } = await load();
  const noShadowColour = { ...lightTheme, shadow: undefined };
  const nodes = page({
    a: { kind: 'rect', box: [0, 0, 100, 50], rotation: 90, style: { shadow: true, fill: 'none' } },
    s: { kind: 'shape', shape: 'basic.hexagon', box: [0, 100, 100, 50], style: { shadow: true } },
    t: { kind: 'text', text: 'Note', box: [0, 200, 100, 50], style: { shadow: true } },
    f: { kind: 'rect', box: [0, 300, 100, 50], style: { shadow: 'yes' } },
  });
  const rotated = renderObject(nodes, 'a');
  assert.equal(rotated.attrs.transform, 'rotate(90 50 25)');
  const [shadow, body] = rotated.children;
  assert.equal(shadow.attrs['data-shadow'], 'true');
  assert.deepEqual(shadow.children.map(layer => layer.attrs), [{ transform: 'translate(2 -1.5)', opacity: '0.12' }, { transform: 'translate(4 -3)', opacity: '0.1' }]);
  assert.deepEqual([shadow.children[0].children[0].attrs.fill, shadow.children[0].children[0].attrs.stroke], ['none', lightTheme.shadow]);
  assert.deepEqual([body.attrs.fill, body.attrs.stroke], ['none', lightTheme.stroke]);

  const shape = renderObject(nodes, 's', { theme: noShadowColour });
  assert.equal(shape.attrs.transform, undefined);
  assert.equal(shape.children[0].children[0].attrs.transform, 'translate(1.5 2)');
  const copy = shape.children[0].children[0].children[0];
  assert.equal(copy.attrs.transform, 'translate(0 100)');
  assert.deepEqual([copy.children[0].attrs.fill, copy.children[0].attrs.stroke], ['#000000', '#000000']);

  assert.deepEqual(renderObject(nodes, 't').children.map(child => child.tag), ['text'], 'bodiless text casts no shadow');
  const interactive = renderObject(nodes, 't', { interactive: true });
  assert.equal(interactive.children[0].children[0].children[0].attrs.fill, 'transparent');
  assert.equal(renderObject(nodes, 'f').children.length, 1, 'only shadow: true casts a shadow');
});

test('sketch mode draws deterministic fill and stroke passes and keeps icons clean', async () => {
  const { renderObject } = await load();
  const nodes = page({
    a: { kind: 'rect', box: [0, 0, 100, 60], style: { roughness: 1, dash: 'dashed', strokeWidth: 2 } },
    b: { kind: 'rect', box: [0, 0, 100, 60], style: { roughness: 1, dash: 'dashed', strokeWidth: 2 } },
    h: { kind: 'shape', shape: 'annotation.highlight', box: [0, 100, 160, 40], style: { roughness: 2 } },
    k: { kind: 'shape', shape: 'basic.bracket-left', box: [0, 200, 20, 80], style: { roughness: 2 } },
    i: { kind: 'shape', shape: 'symbols.check', text: 'OK', box: [0, 300, 120, 40], style: { roughness: 1 } },
    p: { kind: 'ellipse', box: [0, 400, 80, 40] },
  });
  const sketched = renderObject(nodes, 'a');
  assert.deepEqual(sketched, renderObject(nodes, 'a'), 'sketches are deterministic');
  const [fill, stroke] = sketched.children[0].children;
  assert.deepEqual([fill.attrs.fill, fill.attrs.stroke], ['#ffffff', 'none']);
  assert.match(fill.attrs.d, /^M.* Z$/);
  assert.deepEqual([stroke.attrs.fill, stroke.attrs['stroke-width'], stroke.attrs['stroke-linecap'], stroke.attrs['stroke-dasharray']], ['none', '2', 'round', '8 5']);
  assert.match(stroke.attrs.d, /Q/);
  assert.notEqual(stroke.attrs.d, renderObject(nodes, 'b').children[0].children[1].attrs.d, 'each object has its own jitter');
  assert.equal(renderObject(nodes, 'a', { roughness: 0 }).children[0].tag, 'rect', 'the context overrides the object level');
  const forced = renderObject(nodes, 'p', { roughness: 2 }).children[0];
  assert.equal(forced.tag, 'g');
  assert.equal(forced.children.length, 2);

  const highlight = renderObject(nodes, 'h').children[0].children;
  assert.deepEqual(highlight.map(path => [path.attrs.stroke, path.attrs.opacity]), [['none', '0.45']], 'an unstroked path has only a fill pass');
  const bracket = renderObject(nodes, 'k').children[0].children;
  assert.deepEqual(bracket.map(path => path.attrs.fill), ['none'], 'an open path has only a stroke pass');
  const iconPaths = renderObject(nodes, 'i').children[0].children.filter(path => path.attrs.transform);
  assert.equal(iconPaths.length, 1);
  assert.match(iconPaths[0].attrs.transform, /^translate\(.+\) scale\(.+\)$/);
  assert.doesNotMatch(iconPaths[0].attrs.d, /Q/);
});

test('connectors trim their line under every arrowhead type', async () => {
  const { renderObject, connectorGeometry } = await load();
  const size = 14;
  const heads = {
    triangle: ['polygon', size * 0.5, true], triangleOpen: ['polygon', size * Math.cos(0.45), false], arrow: ['polyline', 0, false],
    diamond: ['polygon', size * 0.65, true], diamondOpen: ['polygon', size * 1.3, false], circle: ['circle', size * 0.36, true],
    circleOpen: ['circle', size * 0.72, false], bar: ['polyline', 0, false], crowFoot: ['path', 0, false],
  };
  for (const [kind, [tag, setback, filled]] of Object.entries(heads)) {
    const nodes = connected({ style: { arrowStart: kind, arrowEnd: kind, strokeWidth: 2, stroke: '#336699' } });
    const geometry = connectorGeometry(nodes, 'e');
    const record = renderObject(nodes, 'e');
    const [line, start, end] = record.children;
    const points = pointsOf(line.attrs.points);
    near(points[0][0], geometry.start.x + setback, `${kind} start setback`);
    near(points.at(-1)[0], geometry.end.x - setback, `${kind} end setback`);
    assert.deepEqual([line.attrs.fill, line.attrs.stroke, line.attrs['stroke-width']], ['none', '#336699', '2']);
    for (const head of [start, end]) {
      assert.equal(head.tag, tag, kind);
      if (filled) assert.deepEqual([head.attrs.fill, head.attrs.stroke], ['#336699', 'none'], kind);
      else assert.deepEqual([head.attrs.fill, head.attrs.stroke, head.attrs['stroke-width']], ['none', '#336699', '2'], kind);
      assert.doesNotMatch(JSON.stringify(head.attrs), /NaN/);
    }
    if (kind === 'triangle') {
      assert.match(end.attrs.points, /^300,30 /, 'the tip sits on the end point');
      assert.match(start.attrs.points, /^100,30 /);
    }
  }
  const unknown = renderObject(connected({ style: { arrowStart: 'star', arrowEnd: 'none' } }), 'e');
  assert.deepEqual(unknown.children.map(child => child.tag), ['polyline']);
  assert.equal(unknown.children[0].attrs.points, '100,30 300,30');
  const defaults = renderObject(connected({}), 'e');
  assert.deepEqual(defaults.children.map(child => child.tag), ['polyline', 'polygon'], 'an arrow ends in a triangle');
  assert.equal(defaults.children[0].attrs.points, '100,30 294,30');
  assert.deepEqual(renderObject(connected({ kind: 'line' }), 'e').children.map(child => child.tag), ['polyline']);
  assert.deepEqual(renderObject(connected({ style: { arrowhead: 'none' } }), 'e').children.map(child => child.tag), ['polyline']);

  const short = renderObject(connected({ style: { arrowStart: 'diamondOpen', arrowEnd: 'diamondOpen' } }, [0, 0, 100, 60], [110, 0, 100, 60]), 'e');
  assert.equal(short.children[0].attrs.points, '104.5,30 105.5,30', 'heads never take more than 45% of the line each');
  const bent = renderObject(page({ e: { kind: 'arrow', from: [0, 0], to: [0, 100], bends: [[3, 0], [3, 100]], style: { arrowStart: 'triangle', routing: 'straight' } } }), 'e');
  assert.equal(bent.children[0].attrs.points, '3,3 3,97', 'a setback longer than the first segment continues on the next');
});

test('curved, elbow and sketched connectors and their hit targets', async () => {
  const { renderObject, connectorGeometry } = await load();
  const curve = connected({ kind: 'line', style: { routing: 'curve' } }, [0, 0, 100, 60], [300, 200, 100, 60]);
  const geometry = connectorGeometry(curve, 'e');
  const plain = renderObject(curve, 'e', { interactive: true });
  assert.deepEqual(plain.children[0].attrs, { d: geometry.path, fill: 'none', stroke: 'transparent', 'stroke-width': '14', class: 'diagram-hit' });
  assert.equal(plain.children[1].attrs.d, geometry.path);
  const headed = renderObject(connected({ style: { routing: 'curve', arrowStart: 'circle', arrowEnd: 'triangle' } }, [0, 0, 100, 60], [300, 200, 100, 60]), 'e');
  const d = headed.children[0].attrs.d;
  assert.match(d, /^M\S+ \S+ C/);
  const numbers = d.match(/-?\d+(?:\.\d+)?/g).map(Number);
  const [ex, ey] = numbers.slice(-2);
  assert.ok(Math.abs(Math.hypot(numbers[0] - geometry.start.x, numbers[1] - geometry.start.y) - 12 * 0.36) < 0.2, 'circle setback along the curve');
  assert.ok(Math.abs(Math.hypot(ex - geometry.end.x, ey - geometry.end.y) - 12 * 0.5) < 0.2, 'triangle setback along the curve');

  const elbow = renderObject(connected({ style: { routing: 'elbow' } }, [0, 0, 100, 60], [300, 200, 100, 60]), 'e', { interactive: true });
  assert.equal(elbow.children[0].tag, 'polyline');
  assert.equal(elbow.children[0].attrs.class, 'diagram-hit');
  assert.ok(pointsOf(elbow.children[1].attrs.points).length >= 3);

  const rough = connected({ style: { roughness: 1, arrowEnd: 'triangle' } });
  const sketched = renderObject(rough, 'e');
  assert.deepEqual(sketched, renderObject(rough, 'e'));
  assert.equal(sketched.children[0].tag, 'path');
  assert.equal(sketched.children[0].attrs.d.match(/M/g).length, 2, 'two passes');
  assert.deepEqual([sketched.children[0].attrs.fill, sketched.children[0].attrs['stroke-linecap']], ['none', 'round']);
  assert.equal(sketched.children[1].tag, 'polygon');
  assert.equal(renderObject(rough, 'e', { roughness: 0 }).children[0].tag, 'polyline');

  assert.equal(renderObject(page({ e: { kind: 'arrow', from: ['gone', 'east'], to: [10, 10] } }), 'e'), null, 'a connector without its node draws nothing');
});

test('rounded elbows share their path in the studio, SVG exports and PNG plans without changing square elbows', async () => {
  const { renderObject, sceneSvg, allPagesSvg, scenePngPlan, connectorGeometry } = await load();
  const drawing = (radius) => documentOf(connected({ style: { routing: 'elbow', ...(radius === undefined ? {} : { cornerRadius: radius }) } },
    [0, 0, 100, 60], [300, 200, 100, 60]));
  const rounded = drawing(8);
  const record = renderObject(rounded.pages.p1, 'e', { interactive: true });
  const hit = record.children.find(child => child.attrs?.class === 'diagram-hit');
  const line = record.children.find(child => child.tag === 'path' && child.attrs?.class !== 'diagram-hit');
  assert.equal(hit.tag, 'path');
  assert.equal(hit.attrs.d, connectorGeometry(rounded.pages.p1, 'e').path);
  assert.match(line.attrs.d, /Q/);
  assert.notEqual(hit.attrs.d, line.attrs.d, 'the hit target covers the arrowhead setback too');
  for (const output of [sceneSvg(rounded, 'p1'), allPagesSvg(rounded), scenePngPlan(rounded, 'p1').svg]) {
    assert.match(output, /<path[^>]*d="[^"]*Q/);
  }
  const square = drawing();
  assert.equal(renderObject(square.pages.p1, 'e').children[0].tag, 'polyline');
  assert.doesNotMatch(sceneSvg(square, 'p1'), /<path[^>]*d="[^"]*Q/);
  assert.equal(renderObject(drawing(0).pages.p1, 'e').children[0].tag, 'polyline');
  const old = renderObject(rounded.pages.p1, 'e', { version: 1, interactive: true });
  assert.equal(old.children[0].tag, 'path');
  assert.equal(old.children[1].tag, 'path');
  assert.match(old.children[1].attrs.d, /Q/);
  assert.equal(renderObject(square.pages.p1, 'e', { version: 1 }).children[0].tag, 'polyline');
});

test('connector labels sit on a halo in the background colour', async () => {
  const { renderObject, lightTheme, darkTheme } = await load();
  const nodes = connected({ text: 'send', style: { textColor: '#aa0000' } });
  const [, , halo, label] = renderObject(nodes, 'e', { measure: fixedWidth }).children;
  assert.deepEqual(halo.attrs, { x: '182', y: '17.6', width: '36', height: '24.8', rx: '3', fill: lightTheme.background, stroke: 'none', 'data-label-halo': 'true' });
  assert.deepEqual([label.attrs.x, label.attrs.y, label.attrs['text-anchor'], label.attrs.fill], ['200', '30', 'middle', '#aa0000']);
  assert.equal(renderObject(nodes, 'e', { theme: darkTheme }).children[2].attrs.fill, darkTheme.background);
  assert.equal(renderObject(nodes, 'e', { theme: { ...lightTheme, background: 'none', fill: '#fafafa' } }).children[2].attrs.fill, '#fafafa', 'a transparent export uses the fill colour');
  assert.equal(renderObject(nodes, 'e', { theme: { ...lightTheme, background: undefined, fill: '#fafafa' } }).children[2].attrs.fill, '#fafafa');
  assert.equal(renderObject(nodes, 'e', { theme: { ...lightTheme, labelBackground: 'var(--studio-canvas-paper)' } }).children[2].attrs.fill,
    'var(--studio-canvas-paper)', 'only the editor supplies the canvas-coloured halo');
  const multi = renderObject(connected({ kind: 'line', text: 'two\nlines' }), 'e', { measure: fixedWidth });
  assert.deepEqual(multi.children[1].attrs.height, String(2 * 16.8 + 8));
  assert.equal(multi.children[2].attrs.fill, lightTheme.text);
});

test('connector label halos use the smallest containing boundary fill, then the page', async () => {
  const { renderObject, sceneSvg, forcedTheme, lightTheme } = await load();
  const boundary = (id, box, fill, members) => [
    [id, { kind: 'shape', shape: 'basic.frame', box, style: { fill } }],
    [`${id}-group`, { kind: 'group', members: [id, ...members], extensions: { 'app.ledgerboard.container': { frame: id } } }],
  ];
  const drawing = page(Object.fromEntries([
    ...boundary('outer', [0, 0, 600, 300], '#aabbcc', ['inner-group']),
    ...boundary('inner', [120, 20, 360, 260], '#ddeeff', ['a', 'b']),
    ['a', { kind: 'rect', box: [160, 90, 60, 40] }], ['b', { kind: 'rect', box: [350, 90, 60, 40] }],
    ['e', { kind: 'arrow', from: ['a', 'east'], to: ['b', 'west'], text: 'copies' }],
  ]));
  const theme = { ...lightTheme, labelBackground: 'var(--studio-canvas-paper)' };
  const halo = (scene, options) => haloOf(renderObject(scene, 'e', options)).attrs.fill;
  assert.equal(halo(drawing, { theme }), '#ddeeff');
  assert.equal(halo(drawing, { theme: forcedTheme }), 'Canvas');
  const svg = sceneSvg(documentOf(drawing), 'p1');
  assert.match(svg, /fill="#ddeeff" stroke="none" data-label-halo="true"/);
  const transparent = structuredClone(drawing);
  transparent.objects.inner.style.fill = 'none';
  assert.equal(halo(transparent, { theme }), '#aabbcc', 'a transparent boundary leaves the enclosing fill visible');
  transparent.objects.outer.style.fill = 'none';
  assert.equal(halo(transparent, { theme }), 'var(--studio-canvas-paper)');
  assert.equal(halo(transparent, {}), lightTheme.background);
  const { exampleDiagram } = await import('../../src/webview/diagram-examples.mjs');
  for (const id of ['hosting-on-azure', 'hosting-on-aws', 'hosting-on-gcp']) {
    const cloud = exampleDiagram(id).pages.p1;
    const cloudTheme = { ...theme, boundaryFill: 'var(--card)' };
    assert.equal(haloOf(renderObject(cloud, 'accounts-replica', { theme: cloudTheme })).attrs.fill, 'var(--card)', id);
  }
});

const longLabel = 'Validates the payment token and forwards the approved order';

function haloOf(record) {
  return record.children.find(child => child.attrs?.['data-label-halo']);
}

function haloBox(record) {
  return ['x', 'y', 'width', 'height'].map(key => haloOf(record).attrs[key]);
}

function haloBounds(record) {
  const [x, y, width, height] = haloBox(record).map(Number);
  return [x, y, x + width, y + height];
}

function overlapping(a, b) {
  return a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
}

test('a long label between close shapes wraps and moves off the path, clear of both ends', async () => {
  const { renderObject, connectorLabelBox } = await load();
  const close = connected({ text: longLabel }, [0, 0, 100, 60], [220, 0, 100, 60]);
  const record = renderObject(close, 'e', { measure: fixedWidth });
  const label = record.children.at(-1);
  assert.deepEqual(haloBox(record), ['47.5', '-44.6', '225', '41.6'], 'wrapped at 240 and moved above the path');
  assert.deepEqual(label.children.map(line => line.text), ['Validates the payment token and', 'forwards the approved order']);
  assert.deepEqual([label.attrs.x, label.attrs.y, label.attrs['text-anchor']], ['160', '-32.2', 'middle']);
  const halo = haloBounds(record);
  for (const node of [[0, 0, 100, 60], [220, 0, 320, 60]]) assert.ok(!overlapping(halo, node), `the label is clear of ${node}`);
  const head = pointsOf(record.children.find(child => child.tag === 'polygon').attrs.points);
  const headBounds = [0, 1, 0, 1].map((axis, index) => (index < 2 ? Math.min : Math.max)(...head.map(point => point[axis])));
  assert.ok(!overlapping(halo, headBounds), 'the label is clear of the arrowhead');
  assert.deepEqual(renderObject(close, 'e', { measure: fixedWidth }), record, 'placement is deterministic');
  const box = connectorLabelBox(close, 'e', { measure: fixedWidth });
  assert.deepEqual(box, { x: 47.5, y: -44.6, width: 225, height: 41.6, placement: 'offset' });
  assert.ok(Object.isFrozen(box));

  const touching = connected({ text: 'ok' }, [0, 0, 100, 60], [120, 0, 100, 60]);
  assert.deepEqual(connectorLabelBox(touching, 'e', { measure: fixedWidth }), { x: 99, y: -27.8, width: 22, height: 24.8, placement: 'offset' },
    'with no room between the ends even a short label moves off the path');
});

test('a long label wraps to stay centred on a path with room for it', async () => {
  const { renderObject, connectorLabelBox } = await load();
  const spaced = renderObject(connected({ text: longLabel }, [0, 0, 100, 60], [600, 0, 100, 60]), 'e', { measure: fixedWidth });
  assert.deepEqual(haloBox(spaced), ['237.5', '9.2', '225', '41.6'], 'wrapped at the 240 cap');
  assert.deepEqual(spaced.children.at(-1).children.map(line => [line.attrs.x, line.attrs.y]), [['350', '21.6'], ['350', '38.4']]);

  const narrow = renderObject(connected({ text: longLabel }), 'e', { measure: fixedWidth });
  assert.deepEqual(haloBox(narrow), ['119', '0.8', '162', '58.4'], 'wrapped to the room between the ends');
  assert.deepEqual(narrow.children.at(-1).children.map(line => line.text), ['Validates the payment', 'token and forwards the', 'approved order']);
  assert.equal(connectorLabelBox(connected({ text: longLabel }), 'e', { measure: fixedWidth }).placement, 'center');

  const free = page({ e: { kind: 'line', from: [0, 0], to: [40, 0], text: longLabel } });
  assert.deepEqual(connectorLabelBox(free, 'e', { measure: fixedWidth }), { x: -92.5, y: -20.8, width: 225, height: 41.6, placement: 'center' },
    'free ends do not push the label aside');
});

test('an offset label takes the side that needs the shorter move and keeps its label position', async () => {
  const { connectorLabelBox } = await load();
  const measure = { measure: fixedWidth };
  const shapes = (from, to, text = longLabel, style) => page({
    a: { kind: 'rect', box: [0, 0, 100, 60] },
    b: { kind: 'rect', box: from[1] === 'south' ? [0, 100, 100, 60] : [220, 0, 100, 60] },
    e: { kind: 'arrow', from, to, text, style },
  });
  const vertical = connectorLabelBox(shapes(['a', 'south'], ['b', 'north']), 'e', measure);
  assert.deepEqual([vertical.x, vertical.y, vertical.placement], [103, 59.2, 'offset'], 'a tie on a vertical path goes right');
  assert.equal(connectorLabelBox(shapes(['a', [1, 0.25]], ['b', [0, 0.25]]), 'e', measure).y, -44.6, 'a path near the top goes up');
  assert.equal(connectorLabelBox(shapes(['a', [1, 0.75]], ['b', [0, 0.75]]), 'e', measure).y, 63, 'a path near the bottom goes down');

  const early = connected({ text: 'send', style: { labelPosition: 0.02 } });
  assert.deepEqual(connectorLabelBox(early, 'e', measure), { x: 86, y: -27.8, width: 36, height: 24.8, placement: 'offset' });
  assert.equal(connectorLabelBox(connected({ text: 'x', style: { labelPosition: 0.02 } }), 'e', measure).placement, 'offset',
    'a label that cannot fit between the ends even one character wide');
  const word = connectorLabelBox(shapes(['a', 'east'], ['b', 'west'], 'Reconciliation'), 'e', measure);
  assert.deepEqual([word.width, word.placement], [106, 'offset'], 'a word is never split to fit between the ends');
});

test('reciprocal arrows label their own spread paths, and move long labels apart where the paths are too close', async () => {
  const { renderObject, connectorLabelBox, connectorGeometry } = await load();
  const pair = (text, height = 60) => page({
    a: { kind: 'rect', box: [0, 0, 100, height] },
    b: { kind: 'rect', box: [600, 0, 100, height] },
    go: { kind: 'arrow', from: ['a', 'east'], to: ['b', 'west'], text },
    back: { kind: 'arrow', from: ['b', 'west'], to: ['a', 'east'], text },
  });
  // Halo rectangles are rounded to hundredths, so their centres are compared at that precision.
  const centre = value => Math.round(value * 100) / 100;
  for (const scene of [pair('ok'), pair(longLabel)]) {
    for (const id of ['go', 'back']) {
      const { x, y } = connectorGeometry(scene, id).label;
      const box = connectorLabelBox(scene, id, { measure: fixedWidth });
      assert.deepEqual([centre(box.x + box.width / 2), centre(box.y + box.height / 2), box.placement], [centre(x), centre(y), 'center']);
    }
  }
  const long = ['go', 'back'].map(id => renderObject(pair(longLabel), id, { measure: fixedWidth }));
  assert.deepEqual(long.map(record => haloBox(record)[1]), ['33.2', '-14.8'], 'the router spaces the pair for its wrapped labels');
  assert.ok(!overlapping(...long.map(haloBounds)));

  const squeezed = pair(longLabel, 30);
  const [go, back] = ['go', 'back'].map(id => renderObject(squeezed, id, { measure: fixedWidth }));
  assert.deepEqual([haloBox(go)[1], haloBox(back)[1]], ['30', '-41.6'], 'each label moves outward from a pair too close for it');
  assert.ok(!overlapping(haloBounds(go), haloBounds(back)));
  assert.ok(haloBounds(go)[1] > connectorGeometry(squeezed, 'go').label.y, 'go is labelled below its own path');
  assert.ok(haloBounds(back)[3] < connectorGeometry(squeezed, 'back').label.y, 'back is labelled above its own path');

  const bundle = (extra, height = 60) => page({
    a: { kind: 'rect', box: [0, 0, 100, height] },
    b: { kind: 'rect', box: [600, 0, 100, height] },
    x: { kind: 'arrow', from: ['a', 'east'], to: ['b', 'west'], text: longLabel },
    y: { kind: 'arrow', from: ['a', 'east'], to: ['b', 'west'], text: longLabel },
    z: { kind: 'arrow', from: ['b', 'west'], to: ['a', 'east'], text: longLabel },
    ...extra,
  });
  const cases = [
    [bundle(), [-38.6, -83.2, 57], 'the centre label stacks beyond the outer ones'],
    [bundle({ quiet: { kind: 'arrow', from: ['a', 'east'], to: ['b', 'west'] } }), [-22.6, 101.6, 57], 'an inner label stacks beyond the outer one on its side'],
    [bundle({}, 160), [-4.8, 59.2, 123.2], 'a bundle with room keeps every label on its own path'],
  ];
  for (const [scene, tops, message] of cases) {
    const halos = ['x', 'y', 'z'].map(id => haloBounds(renderObject(scene, id, { measure: fixedWidth })));
    assert.deepEqual(halos.map(halo => Number(halo[1].toFixed(2))), tops, message);
    for (const [first, second] of [[0, 1], [0, 2], [1, 2]]) assert.ok(!overlapping(halos[first], halos[second]), `${message}: labels ${first} and ${second}`);
  }
});

test('labels on bent, looping and free-ended connectors use the room around their own path', async () => {
  const { connectorLabelBox } = await load();
  const connectors = {
    far: { kind: 'arrow', from: ['a', 'east'], to: [700, 400], text: longLabel },
    bent: { kind: 'arrow', from: ['a', 'south'], to: ['b', 'west'], bends: [[50, 230]], text: longLabel },
    loop: { kind: 'arrow', from: ['a', 'north'], to: ['a', 'east'], text: longLabel },
    unbent: { kind: 'arrow', from: ['a', 'south'], to: ['b', 'north'], bends: [], text: longLabel },
  };
  // Each on a page of its own: together their labels would also have to make room for each other.
  const boxes = Object.fromEntries(Object.entries(connectors).map(([id, connector]) => [id, connectorLabelBox(page({
    a: { kind: 'rect', box: [0, 0, 100, 60] },
    b: { kind: 'rect', box: [600, 200, 100, 60] },
    [id]: connector,
  }), id, { measure: fixedWidth })]));
  assert.deepEqual(Object.values(boxes).map(box => box.placement), ['center', 'center', 'offset', 'center']);
  assert.deepEqual([boxes.far.x, boxes.far.y], [287.5, 194.2], 'a shape outside the label band does not narrow it');
  assert.deepEqual([boxes.bent.x, boxes.bent.y], [212.5, 209.2]);
  for (const box of Object.values(boxes)) {
    const bounds = [box.x, box.y, box.x + box.width, box.y + box.height];
    for (const node of [[0, 0, 100, 60], [600, 200, 700, 260]]) assert.ok(!overlapping(bounds, node));
  }
});

function labelCollisions(scene, ids, nodes, measure, connectorLabelBox) {
  const boxes = ids.map(id => {
    const box = connectorLabelBox(scene, id, { measure });
    return [id, [box.x, box.y, box.x + box.width, box.y + box.height]];
  });
  const found = [];
  boxes.forEach(([id, box], index) => {
    for (const [other, otherBox] of boxes.slice(index + 1)) if (overlapping(box, otherBox)) found.push(`${id} covers ${other}`);
    for (const [node, bounds] of Object.entries(nodes)) if (overlapping(box, bounds)) found.push(`${id} is under ${node}`);
  });
  return found;
}

test('connector labels never cover one another, whatever the gap between their paths', async () => {
  const { connectorLabelBox, connectorGeometry, renderObject } = await load();
  const forward = 'Send the final order details and tracking number to the recipient';
  const back = 'Send the response and retry after a temporary failure';
  const bounds = ([x, y, width, height]) => [x, y, x + width, y + height];
  // Whether the path passes through the inside of the rectangle, sampled every quarter unit.
  const crosses = ([left, top, right, bottom], points) => points.slice(1).some((b, index) => {
    const a = points[index];
    const steps = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) * 4);
    return Array.from({ length: steps + 1 }, (_, step) => [a.x + (b.x - a.x) * step / steps, a.y + (b.y - a.y) * step / steps])
      .some(([x, y]) => x > left + 0.01 && x < right - 0.01 && y > top + 0.01 && y < bottom - 0.01);
  });
  const found = [];
  const check = (name, scene, ids, { paths = true } = {}) => {
    const nodes = Object.fromEntries(Object.entries(scene.objects).filter(([, object]) => object.box).map(([id, object]) => [id, bounds(object.box)]));
    found.push(...labelCollisions(scene, ids, nodes, fixedWidth, connectorLabelBox).map(problem => `${name}: ${problem}`));
    for (const id of ids) {
      const box = connectorLabelBox(scene, id, { measure: fixedWidth });
      assert.deepEqual(haloBox(renderObject(scene, id, { measure: fixedWidth })), [box.x, box.y, box.width, box.height].map(String), `${name}: ${id} draws where its box says`);
      const anchor = connectorGeometry(scene, id).label;
      const reach = Math.hypot(box.x + box.width / 2 - anchor.x, box.y + box.height / 2 - anchor.y);
      assert.ok(reach <= 160, `${name}: ${id} stays within 160 of its path (${reach})`);
      for (const other of paths ? ids.filter(other => other !== id) : []) {
        if (crosses([box.x, box.y, box.x + box.width, box.y + box.height], connectorGeometry(scene, other).points)) found.push(`${name}: ${other} runs under ${id}'s label`);
      }
    }
  };
  // Mail's box beside a 140 by 60 Checkout at the origin, and the sides the first arrow joins: level,
  // moved near and diagonally as in the review, stacked, and too squeezed for the router's spacing.
  const arrangements = {
    level: [[260, 0, 140, 60], 'east', 'west'],
    near: [[197, 14, 140, 60], 'east', 'west'],
    diagonal: [[272, 182, 140, 60], 'east', 'west'],
    stacked: [[10, 160, 140, 60], 'south', 'north'],
    squeezed: [[200, 4, 140, 24], 'east', 'west'],
  };
  for (const [name, [mail, out, into]] of Object.entries(arrangements)) {
    for (const reverse of ['pinned', 'auto']) {
      for (const routing of ['straight', 'elbow', 'curve']) {
        for (const [there, home] of [[forward, back], ['enqueue', 'ack']]) {
          const backEnds = reverse === 'pinned' ? { from: ['b', into], to: ['a', out] } : { from: ['b', 'auto'], to: ['a', 'auto'] };
          check(`${name}, ${reverse} ${routing} reverse, ${there.length > 9 ? 'long' : 'short'}`, page({
            a: { kind: 'shape', shape: 'rect', box: name === 'squeezed' ? [0, 0, 140, 24] : [0, 0, 140, 60], text: 'Checkout' },
            b: { kind: 'shape', shape: 'rect', box: mail, text: 'Mail' },
            e: { kind: 'arrow', from: ['a', out], to: ['b', into], text: there },
            r: { kind: 'arrow', ...backEnds, text: home, style: { routing } },
          }), ['e', 'r']);
        }
      }
    }
  }
  // A retry loop: Worker added below Queue, then a second arrow dragged from Worker's north port back
  // to Queue's body, aligned and after a 10 unit nudge.
  for (const nudge of [0, 10]) {
    check(`retry loop nudged ${nudge}`, page({
      q: { kind: 'shape', shape: 'symbols.service', box: [0, 0, 140, 60], text: 'Queue' },
      w: { kind: 'shape', shape: 'symbols.service', box: [nudge, 120, 140, 60], text: 'Worker' },
      pull: { kind: 'arrow', from: ['q', 'auto'], to: ['w', 'auto'], text: 'pull' },
      retry: { kind: 'arrow', from: ['w', 'north'], to: ['q', 'auto'], text: 'retry' },
    }), ['pull', 'retry']);
  }
  check('crossing', page({
    a: { kind: 'rect', box: [0, 100, 80, 40] },
    b: { kind: 'rect', box: [320, 100, 80, 40] },
    c: { kind: 'rect', box: [160, 0, 80, 40] },
    d: { kind: 'rect', box: [160, 240, 80, 40] },
    across: { kind: 'arrow', from: ['a', 'east'], to: ['b', 'west'], text: 'publishes events' },
    down: { kind: 'arrow', from: ['c', 'south'], to: ['d', 'north'], text: 'reads the ledger' },
  }), ['across', 'down'], { paths: false });
  assert.deepEqual(found, []);
});

test('crossing connector labels stay on their own lines in paint order regardless of ID or insertion order', async () => {
  const { connectorGeometry, connectorLabelBox } = await load();
  const centre = box => [box.x + box.width / 2, box.y + box.height / 2];
  const label = (scene, id) => connectorLabelBox(scene, id, { measure: fixedWidth });
  for (const [ids, order] of [
    [['across', 'down'], ['across', 'down']],
    [['zeta', 'alpha'], ['zeta', 'alpha']],
    [['alpha', 'zeta'], ['alpha', 'zeta']],
    [['across', 'down'], ['down', 'across']],
    [['zeta', 'alpha'], ['alpha', 'zeta']],
  ]) {
    const scene = crossingDiagram(ids, order).pages.main;
    const [across, down] = ids;
    const [horizontal, vertical] = [label(scene, across), label(scene, down)];
    assert.deepEqual([horizontal.placement, vertical.placement], ['center', 'center'], `${ids}: both labels stay on their own line`);
    assert.equal(centre(horizontal)[1], 200, `${ids}: Process order stays on the horizontal line`);
    assert.equal(centre(vertical)[0], 290, `${ids}: Check stock stays on the vertical line`);
    assert.ok(!overlapping([horizontal.x, horizontal.y, horizontal.x + horizontal.width, horizontal.y + horizontal.height],
      [vertical.x, vertical.y, vertical.x + vertical.width, vertical.y + vertical.height]), `${ids}: the halos are separate`);
    const first = order[0];
    assert.deepEqual(centre(label(scene, first)), [290, 200], `${ids}: the first in paint order keeps the crossing`);
    for (const id of ids) {
      const anchor = connectorGeometry(scene, id).label;
      assert.deepEqual([anchor.x, anchor.y], [290, 200], `${ids}: both paths cross at the same point`);
    }
    const reversed = { ...scene, objects: Object.fromEntries(Object.entries(scene.objects).reverse()) };
    for (const id of ids) assert.deepEqual(label(reversed, id), label(scene, id), `${id}: object insertion order does not replace paint order`);
  }
});

test('pasting crossing connectors preserves label-to-line assignment under fresh ID orders', async () => {
  const { applyTransaction, connectorLabelBox, copyPayload, pasteEdit } = await load();
  const document = crossingDiagram();
  const source = document.pages.main;
  const payload = copyPayload(document, 'main', source.order);
  const box = (scene, text) => {
    const id = scene.order.find(id => scene.objects[id].text === text);
    return connectorLabelBox(scene, id, { measure: fixedWidth });
  };
  const original = ['Process order', 'Check stock'].map(text => box(source, text));
  for (const letters of ['bcdeza', 'bcdeaz']) {
    let call = 0;
    const random = () => (letters.charCodeAt(Math.floor(call++ / 8) % letters.length) - 97 + 0.1) / 26;
    const edit = pasteEdit(document, 'second', payload, { random });
    const target = applyTransaction(document, edit.operations).document.pages.second;
    const ids = ['Process order', 'Check stock'].map(text => target.order.find(id => target.objects[id].text === text));
    assert.ok(ids[0] !== 'across' && ids[1] !== 'down', 'the clipboard allocates fresh IDs');
    assert.deepEqual(target.order.slice(-2), ids, 'the clipboard preserves connector paint order');
    assert.deepEqual(ids.map(id => target.objects[id].from[1]), ['east', 'south'], 'endpoints still belong to the original connectors');
    assert.deepEqual(['Process order', 'Check stock'].map(text => box(target, text)), original, `${ids}: the copied labels keep their lines`);
  }
});

test('crossing and long connector labels stay clear and do not jump between drag steps', async () => {
  const { connectorLabelBox } = await load();
  const centre = box => [box.x + box.width / 2, box.y + box.height / 2];
  const check = (scene, ids, previous, bound) => {
    const boxes = new Map(ids.map(id => [id, connectorLabelBox(scene, id, { measure: fixedWidth, previous })]));
    const [first, second] = ids.map(id => boxes.get(id));
    assert.ok(!overlapping([first.x, first.y, first.x + first.width, first.y + first.height],
      [second.x, second.y, second.x + second.width, second.y + second.height]), 'the labels stay separate');
    for (const id of ids) {
      const before = previous.get(id);
      if (!before) continue;
      const [x, y] = centre(before);
      const [nextX, nextY] = centre(boxes.get(id));
      const distance = Math.hypot(nextX - x, nextY - y);
      assert.ok(distance <= bound, `${id} moved ${distance} units in one drag step (bound ${bound})`);
    }
    return boxes;
  };
  let previous = new Map();
  for (const step of [...Array.from({ length: 21 }, (_, index) => index), ...Array.from({ length: 20 }, (_, index) => 19 - index)]) {
    const scene = crossingDiagram().pages.main;
    scene.objects.west = { ...scene.objects.west, box: [0, 170 + step * 7.5, 80, 60] };
    previous = check(scene, ['across', 'down'], previous, 60);
  }
  previous = new Map();
  for (const step of [...Array.from({ length: 23 }, (_, index) => index), ...Array.from({ length: 22 }, (_, index) => 21 - index)]) {
    const point = [260 + 12 * step / 22, 182 * step / 22].map(value => Math.round(value * 100) / 100);
    const scene = mailDragDiagram(point).pages.main;
    previous = check(scene, ['e', 'r'], previous, 60);
  }
});

test('label hints retain a clear side without overriding authored positions or a blocked side', async () => {
  const { connectorLabelBox } = await load();
  const measure = fixedWidth;
  const scene = connected({ text: longLabel }, [0, 0, 100, 60], [220, 0, 100, 60]);
  const base = connectorLabelBox(scene, 'e', { measure });
  const below = { ...base, y: 100, placement: 'offset' };
  const hinted = connectorLabelBox(scene, 'e', { measure, previous: { e: below } });
  assert.ok(base.y < 0 && hinted.y > 0, 'the previous clear side wins over the default side');
  assert.deepEqual(connectorLabelBox(scene, 'e', { measure }), base, 'hints do not change a separate layout of the same page');

  const authored = connected({ text: longLabel, style: { labelPosition: 0.5 } }, [0, 0, 100, 60], [220, 0, 100, 60]);
  assert.deepEqual(connectorLabelBox(authored, 'e', { measure, previous: { e: below } }),
    connectorLabelBox(authored, 'e', { measure }), 'an authored position ignores a previous side');

  const tall = page({
    a: { kind: 'rect', box: [0, 0, 100, 400] },
    b: { kind: 'rect', box: [220, 0, 100, 400] },
    e: { kind: 'arrow', from: ['a', [1, 0.1]], to: ['b', [0, 0.1]], text: longLabel },
  });
  const top = connectorLabelBox(tall, 'e', { measure });
  assert.deepEqual(connectorLabelBox(tall, 'e', { measure, previous: { e: below } }), top,
    'a previous side beyond the reach is not retained');
});

test('settled reciprocal and curved labels stay close to their own connector', async () => {
  const { connectorGeometry, connectorLabelBox, nearestPathPosition, renderObject } = await load();
  const distance = (scene, id) => {
    const box = connectorLabelBox(scene, id, { measure: fixedWidth });
    const geometry = connectorGeometry(scene, id);
    return nearestPathPosition(geometry, [box.x + box.width / 2, box.y + box.height / 2]).distance;
  };
  for (const nudge of [0, 10, 20]) {
    const scene = mailDragDiagram([260, nudge]).pages.main;
    for (const id of ['e', 'r']) assert.ok(distance(scene, id) <= 48, `${id} stays close after a ${nudge}-unit nudge`);
  }
  const curved = mailDragDiagram([272, 182]).pages.main;
  curved.objects.e.text = 'Send the final order details';
  curved.objects.r.text = 'Send the response';
  for (const id of ['e', 'r']) curved.objects[id].style = { routing: 'curve' };
  for (const id of ['e', 'r']) assert.ok(distance(curved, id) <= 80, `${id} stays close to its curved shaft`);

  const longCurved = mailDragDiagram([272, 182]).pages.main;
  for (const id of ['e', 'r']) longCurved.objects[id].style = { routing: 'curve' };
  for (const id of ['e', 'r']) {
    assert.ok(distance(longCurved, id) <= 120, `${id} stays within the lane limit even with a long label`);
    assert.ok(renderObject(longCurved, id, { measure: fixedWidth }).children.some(child => child.attrs?.['data-label-leader']),
      `${id} has a leader when its long label still needs room`);
  }
});

test('a narrow label stays at its anchor when a sibling stroke only blocks wider halos', async () => {
  const { connectorGeometry, connectorLabelBox, renderObject } = await load();
  const scene = page({
    a: { kind: 'rect', box: [0, 0, 140, 60] },
    b: { kind: 'rect', box: [260, 0, 140, 60] },
    e: { kind: 'arrow', from: ['a', 'east'], to: ['b', 'west'], text: longLabel },
    r: { kind: 'line', from: ['a', 'south'], to: ['b', 'north'], bends: [[250, 200], [250, -140]] },
  });
  const box = connectorLabelBox(scene, 'e', { measure: fixedWidth });
  const anchor = connectorGeometry(scene, 'e').label;
  assert.deepEqual([box.x + box.width / 2, box.y + box.height / 2, box.placement], [anchor.x, anchor.y, 'center']);
  assert.ok(box.width < 160, 'the label wraps narrower instead of leaving its shaft');
  const record = renderObject(scene, 'e', { measure: fixedWidth });
  assert.equal(record.children.at(-1).children.map(line => line.text).join(' '), longLabel, 'narrowing never splits a word');
  assert.ok(!record.children.some(child => child.attrs?.['data-label-leader']),
    'a label on its shaft needs no leader');
});

test('short offset labels stay clear of a diamond when their leader would cross it', async () => {
  const { connectorLabelBox, renderObject } = await load();
  const scene = obstacle => page({
    a: { kind: 'rect', box: [0, 0, 100, 60] },
    b: { kind: 'rect', box: [300, 0, 100, 60] },
    obstacle: { kind: 'diamond', box: obstacle },
    e: { kind: 'arrow', from: ['a', 'east'], to: ['b', 'west'], text: 'x', style: { labelPosition: 0.02 } },
  });
  for (const obstacle of [[99, 18, 10, 4], [101, 18, 6, 4], [95, 18, 18, 4]]) {
    const drawing = scene(obstacle);
    const box = connectorLabelBox(drawing, 'e', { measure: fixedWidth });
    assert.ok(box.placement === 'offset' || box.x >= 102, 'the label moves off the diamond');
    const record = renderObject(drawing, 'e', { measure: fixedWidth });
    assert.ok(record.children.some(child => child.attrs?.['data-label-halo']));
    const leader = record.children.find(child => child.attrs?.['data-label-leader']);
    if (leader) {
      const line = [Number(leader.attrs.x1), Number(leader.attrs.y1), Number(leader.attrs.x2), Number(leader.attrs.y2)];
      assert.ok(Math.max(line[0], line[2]) < obstacle[0] || Math.min(line[0], line[2]) > obstacle[0] + obstacle[2],
        'a drawn leader must not pass through the diamond');
    }
  }
});

test('a short crossing moves its neighbour when its own ends and fixed labels leave no room', async () => {
  const { connectorLabelBox } = await load();
  const drawing = page({
    a: { kind: 'rect', box: [180, -90, 40, 40] },
    b: { kind: 'rect', box: [180, 50, 40, 40] },
    f: { kind: 'line', from: [0, 0], to: [400, 0], text: 'f' },
    n: { kind: 'line', from: ['a', 'south'], to: ['b', 'north'], text: 'n' },
    h1: { kind: 'line', from: [100, -30], to: [300, -30], text: 'h', style: { labelPosition: 0.5 } },
    h2: { kind: 'line', from: [100, 30], to: [300, 30], text: 'h', style: { labelPosition: 0.5 } },
  });
  const box = id => {
    const value = connectorLabelBox(drawing, id, { measure: fixedWidth });
    return [value.x, value.y, value.x + value.width, value.y + value.height];
  };
  const n = box('n'), f = box('f');
  assert.deepEqual([n[0] + (n[2] - n[0]) / 2, n[1] + (n[3] - n[1]) / 2], [186, 0]);
  assert.deepEqual([f[0] + (f[2] - f[0]) / 2, f[1] + (f[3] - f[1]) / 2], [204, 0], 'the longer neighbour makes room');
  assert.ok(!overlapping(n, f));
  assert.ok(!overlapping(f, box('h1')));
  assert.ok(!overlapping(f, box('h2')));
});

test('a label at an authored position stays put and the other labels make room', async () => {
  const { connectorLabelBox } = await load();
  const bounds = (scene, id) => {
    const box = connectorLabelBox(scene, id, { measure: fixedWidth });
    return [box.x, box.y, box.x + box.width, box.y + box.height];
  };
  const crossing = (style, ids = ['across', 'down']) => page({
    a: { kind: 'rect', box: [0, 100, 80, 40] },
    b: { kind: 'rect', box: [320, 100, 80, 40] },
    c: { kind: 'rect', box: [160, 0, 80, 40] },
    d: { kind: 'rect', box: [160, 240, 80, 40] },
    ...Object.fromEntries(Object.entries({
      across: { kind: 'arrow', from: ['a', 'east'], to: ['b', 'west'], text: 'publishes events' },
      down: { kind: 'arrow', from: ['c', 'south'], to: ['d', 'north'], text: 'reads the ledger', ...(style ? { style } : {}) },
    }).filter(([id]) => ids.includes(id))),
  });
  // By default the first label in paint order keeps its place and the later one moves.
  assert.deepEqual(bounds(crossing(), 'across'), bounds(crossing(undefined, ['across']), 'across'));
  assert.notDeepEqual(bounds(crossing(), 'down'), bounds(crossing(undefined, ['down']), 'down'));
  const pinned = crossing({ labelPosition: 0.5 });
  assert.deepEqual(bounds(pinned, 'down'), bounds(crossing({ labelPosition: 0.5 }, ['down']), 'down'), 'the authored label stays put');
  assert.notDeepEqual(bounds(pinned, 'across'), bounds(crossing(undefined, ['across']), 'across'), 'the other label moves');
  assert.ok(!overlapping(bounds(pinned, 'across'), bounds(pinned, 'down')));

  // Between two close shapes, with tall labels above and below it, label n has no clear spot of its own:
  // the label in its way moves aside too, unless that one is at an authored position, in which case n
  // overlaps it as little as it can.
  const stack = Array.from({ length: 8 }, (_, index) => String(index + 1)).join('\n');
  const stuck = style => page({
    a: { kind: 'rect', box: [0, 100, 160, 40] },
    b: { kind: 'rect', box: [220, 100, 160, 40] },
    f: { kind: 'arrow', from: [-400, 120], to: [800, 120], text: 'abcd', ...(style ? { style } : {}) },
    g1: { kind: 'arrow', from: [190, -200], to: [190, 266], text: stack },
    g2: { kind: 'arrow', from: [190, -26], to: [190, 440], text: stack },
    n: { kind: 'arrow', from: ['a', 'east'], to: ['b', 'west'], text: 'x' },
  });
  assert.deepEqual([bounds(stuck(), 'f'), bounds(stuck(), 'n')], [[186, 107.6, 222, 132.4], [166.5, 107.6, 181.5, 132.4]], 'both move a little');
  assert.deepEqual([bounds(stuck({ labelPosition: 0.5 }), 'f'), bounds(stuck({ labelPosition: 0.5 }), 'n')], [[182, 107.6, 218, 132.4], [166.5, 107.6, 181.5, 132.4]],
    'the authored label stays and n takes the spot nearest to clear');
  for (const scene of [stuck(), stuck({ labelPosition: 0.5 })]) {
    for (const [first, second] of [['f', 'n'], ['f', 'g1'], ['f', 'g2'], ['n', 'g1'], ['n', 'g2']]) assert.ok(!overlapping(bounds(scene, first), bounds(scene, second)), `${first} and ${second}`);
    const reversed = { ...scene, objects: Object.fromEntries(Object.entries(scene.objects).reverse()) };
    for (const id of ['f', 'g1', 'g2', 'n']) assert.deepEqual(bounds(reversed, id), bounds(scene, id), `${id} does not depend on the order objects were added`);
  }

  // When no pair of moves clears them either, the later label overlaps as little as it can.
  const tall = page({
    a: { kind: 'rect', box: [0, 100, 160, 40] },
    b: { kind: 'rect', box: [240, 100, 80, 40] },
    f: { kind: 'arrow', from: [200, -400], to: [200, 640], text: Array.from({ length: 40 }, (_, index) => String(index + 1)).join('\n') },
    n: { kind: 'arrow', from: ['a', 'east'], to: ['b', 'west'], text: 'blocked' },
  });
  assert.deepEqual([bounds(tall, 'f'), bounds(tall, 'n')], [[189, -220, 211, 460], [171.5, 86.2, 228.5, 111]]);
});

test('connector label lines align within their halo', async () => {
  const { renderObject } = await load();
  for (const [textAlign, x, anchor] of [['left', '186', 'start'], ['center', '200', 'middle'], ['right', '214', 'end']]) {
    const record = renderObject(connected({ text: 'send', style: { textAlign } }), 'e', { measure: fixedWidth });
    assert.deepEqual(haloBox(record), ['182', '17.6', '36', '24.8']);
    assert.deepEqual([record.children.at(-1).attrs.x, record.children.at(-1).attrs['text-anchor']], [x, anchor]);
  }
});

test('connectorLabelBox matches the drawn halo and is null without a label', async () => {
  const { connectorLabelBox } = await load();
  const box = connectorLabelBox(connected({ text: 'send' }), 'e', { measure: fixedWidth });
  assert.deepEqual(box, { x: 182, y: 17.6, width: 36, height: 24.8, placement: 'center' });
  assert.equal(Reflect.set(box, 'x', 0), false);
  assert.equal(connectorLabelBox(connected({}), 'e'), null, 'no text');
  assert.equal(connectorLabelBox(connected({ text: 'send' }), 'a'), null, 'a node');
  assert.equal(connectorLabelBox(connected({ text: 'send' }), 'nope'), null, 'an unknown id');
  assert.equal(connectorLabelBox(connected({ text: 'send' }), 'e', { version: 1 }), null, 'legacy labels keep their v1 layout');
  assert.equal(connectorLabelBox(page({ e: { kind: 'arrow', from: ['gone', 'east'], to: [10, 10], text: 'x' } }), 'e'), null, 'no route');
});

test('forced colours draw in system colours and keep authored fills', async () => {
  const { renderObject, renderPage, forcedTheme, lightTheme } = await load();
  assert.deepEqual(forcedTheme, {
    background: 'Canvas', fill: 'Canvas', stroke: 'CanvasText', text: 'CanvasText', fontFamily: lightTheme.fontFamily,
    shadow: 'CanvasText', selection: 'Highlight', selectionText: 'HighlightText', forced: true,
  });
  assert.ok(Object.isFrozen(forcedTheme));
  const scene = page({
    plain: { kind: 'rect', box: [0, 0, 100, 60], text: 'Plain' },
    dark: { kind: 'roundedRect', box: [120, 0, 100, 60], text: 'Dark', style: { fill: '#000000', stroke: '#ff0000', textColor: '#ff0000', opacity: 0.5, shadow: true } },
    light: { kind: 'shape', shape: 'ellipse', box: [240, 0, 100, 60], text: 'Light', style: { fill: '#ffeeaa', stroke: 'none' } },
    sticky: { kind: 'shape', shape: 'annotation.sticky', box: [0, 100, 120, 120], text: 'Idea' },
    marker: { kind: 'shape', shape: 'annotation.highlight', box: [140, 100, 160, 40] },
    note: { kind: 'text', box: [0, 240, 100, 40], text: 'Note', style: { stroke: '#00ff00', textColor: '#0000ff' } },
    missing: { kind: 'shape', shape: 'aws.lambda', box: [140, 240, 100, 60] },
    ink: { kind: 'ink', chunks: [[[0, 300], [20, 320]]], style: { stroke: '#ff00ff', opacity: 0.4 } },
    router: { kind: 'rect', box: [260, 240, 140, 60], symbol: 'router', text: 'Edge', style: { stroke: '#123456' } },
    e: { kind: 'arrow', from: ['plain', 'east'], to: ['dark', 'west'], text: 'go', style: { stroke: '#ff0000', textColor: '#ff0000', arrowStart: 'diamondOpen' } },
  });
  const paints = records => new Set(records.flatMap(record => all(record, node => node.attrs?.fill || node.attrs?.stroke)
    .flatMap(node => [node.attrs.fill, node.attrs.stroke]).filter(Boolean)));
  const records = renderPage(scene, { theme: forcedTheme, measure: fixedWidth });
  assert.deepEqual([...paints(records)].sort(), ['#000000', '#17202a', '#ffeeaa', '#ffffff', 'Canvas', 'CanvasText', 'none']);
  for (const record of records) {
    assert.equal(record.attrs.opacity, undefined, `${record.attrs['data-object-id']} is opaque`);
    assert.deepEqual(all(record, node => node.attrs?.['data-shadow']), []);
  }
  const label = id => records.find(record => record.attrs['data-object-id'] === id).children.at(-1).attrs.fill;
  assert.deepEqual(['plain', 'dark', 'light', 'sticky', 'note', 'e'].map(label), ['CanvasText', '#ffffff', '#17202a', 'CanvasText', 'CanvasText', 'CanvasText'],
    'labels on authored fills contrast with them, the rest use the system text colour');
  const legacy = renderPage(scene, { theme: forcedTheme, version: 1, interactive: true });
  assert.deepEqual([...paints(legacy)].sort(), ['#000000', '#ffeeaa', 'Canvas', 'CanvasText', 'none', 'transparent']);
  assert.deepEqual(renderObject(scene, 'dark', { theme: forcedTheme }), renderObject(scene, 'dark', { theme: forcedTheme }));
  assert.equal(renderObject(scene, 'dark').attrs.opacity, '0.5', 'other themes keep the authored style');
});

test('forced colours replace literal pack strokes and keep literal pack fills', async t => {
  const { renderObject, registerPack, unregisterPack, forcedTheme } = await load();
  registerPack({
    format: 1, id: 'forced-test', name: 'Forced test', version: '1.0.0', license: 'MIT', origin: 'Test geometry',
    categories: [{ id: 'things', name: 'Things' }],
    shapes: [{
      id: 'flag', name: 'Flag', category: 'things', size: [80, 40],
      geometry: [{ d: [['M', 0, 0], ['H', 'w'], ['V', 'h'], ['H', 0], ['Z']], fill: '#336699', stroke: '#ff0000' }],
    }],
  });
  t.after(() => unregisterPack('forced-test'));
  const flag = page({ f: { kind: 'shape', shape: 'forced-test.flag', box: [0, 0, 80, 40] } });
  const paint = ctx => {
    const [path] = renderObject(flag, 'f', ctx).children[0].children;
    return [path.attrs.fill, path.attrs.stroke];
  };
  assert.deepEqual(paint({ theme: forcedTheme }), ['#336699', 'CanvasText']);
  assert.deepEqual(paint({}), ['#336699', '#ff0000']);
});

test('an unroutable styled elbow is solid and only a legacy connector keeps its warning', async () => {
  const { renderObject } = await load();
  const blocked = page({
    wall: { kind: 'rect', box: [-30000, 25, 60000, 30] },
    e: { kind: 'line', from: [1000, 40], to: [1800, 100], style: { routing: 'elbow', stroke: '#aa0000', strokeWidth: 3 } },
  });
  const current = renderObject(blocked, 'e');
  assert.equal(current.attrs['data-route-fallback'], undefined);
  assert.deepEqual(current.children.map(child => child.tag), ['polyline']);
  assert.deepEqual([current.children[0].attrs.stroke, current.children[0].attrs['stroke-width']], ['#aa0000', '3']);
  assert.equal(current.children[0].attrs['stroke-dasharray'], undefined);
  const legacy = renderObject(blocked, 'e', { version: 1, interactive: true });
  assert.equal(legacy.attrs['data-route-fallback'], 'true');
  assert.deepEqual(legacy.children.map(child => child.tag), ['polyline', 'title', 'text', 'polyline']);
  assert.equal(legacy.children[2].attrs.y, '112');
  assert.equal(legacy.children[3].attrs['stroke-dasharray'], '3 6');
});

test('legacy mode keeps the version 1 connector and label layout', async () => {
  const { renderObject, lightTheme } = await load();
  const v1 = { version: 1 };
  const arrow = renderObject(connected({ text: 'send', style: { opacity: 0.5 } }), 'e', { ...v1, interactive: true });
  assert.deepEqual(arrow.attrs, { 'data-object-id': 'e' }, 'legacy opacity stays on the stroke');
  assert.deepEqual(arrow.children.map(child => child.tag), ['polyline', 'polyline', 'polygon', 'text']);
  assert.equal(arrow.children[0].attrs.class, 'diagram-hit');
  assert.deepEqual([arrow.children[1].attrs.points, arrow.children[1].attrs.opacity], ['100,30 300,30', '0.5']);
  assert.deepEqual([arrow.children[2].attrs.fill, arrow.children[2].attrs.stroke], [lightTheme.stroke, 'none']);
  assert.deepEqual([arrow.children[3].attrs.x, arrow.children[3].attrs.y], ['200', '18']);
  assert.deepEqual(renderObject(connected({ kind: 'line' }), 'e', v1).children.map(child => child.tag), ['polyline']);
  assert.deepEqual(renderObject(connected({ style: { arrowhead: 'none' } }), 'e', v1).children.map(child => child.tag), ['polyline']);
  const thick = renderObject(connected({ style: { strokeWidth: 3, stroke: '#ff0000' } }), 'e', v1).children[1];
  assert.equal(thick.attrs.fill, '#ff0000');

  const nodes = page({
    a: { kind: 'rect', text: 'one\ntwo', box: [0, 0, 100, 60], style: { opacity: 0.5, fontSize: 10 } },
    t: { kind: 'text', text: 'Note', box: [0, 100, 100, 40], style: { fill: '#ffeeaa' } },
  });
  const rect = renderObject(nodes, 'a', v1);
  assert.equal(rect.attrs.opacity, undefined);
  assert.equal(rect.children[0].attrs.opacity, '0.5');
  assert.deepEqual([rect.children[1].attrs.y, rect.children[1].children.map(span => span.attrs.dy)], ['24', ['0', '12']]);
  assert.deepEqual(renderObject(nodes, 't', v1).children.map(child => child.tag), ['text'], 'legacy text has no background');
  assert.equal(renderObject(nodes, 't', { ...v1, interactive: true }).children[0].attrs.fill, 'transparent');
});

test('ink renders as a dot or a rounded polyline', async () => {
  const { renderObject, lightTheme } = await load();
  const nodes = page({
    dot: { kind: 'ink', chunks: [[[5, 6]]] },
    red: { kind: 'ink', chunks: [[[5, 6]]], style: { stroke: '#e03131' } },
    pen: { kind: 'ink', chunks: [[[0, 0], [10, 5]], [[20, 0]]], style: { stroke: '#e03131', opacity: 0.4 } },
  });
  assert.deepEqual(renderObject(nodes, 'dot').children, [{ tag: 'circle', attrs: { cx: '5', cy: '6', r: '1.5', fill: lightTheme.stroke } }]);
  assert.equal(renderObject(nodes, 'red').children[0].attrs.fill, '#e03131');
  const pen = renderObject(nodes, 'pen', { interactive: true });
  assert.equal(pen.attrs.opacity, '0.4');
  assert.equal(pen.children[0].attrs.class, 'diagram-hit');
  assert.deepEqual(pen.children[1].attrs, {
    points: '0,0 10,5 20,0', fill: 'none', stroke: '#e03131', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round',
  });
  assert.equal(renderObject(nodes, 'pen', { version: 1 }).children[0].attrs.opacity, '0.4');
});

test('layers, locks, selection and hover decorate the records', async () => {
  const { renderObject, renderPage } = await load();
  const nodes = page({
    a: { kind: 'rect', box: [0, 0, 100, 60], style: { opacity: 0.5 } },
    hidden: { kind: 'rect', box: [200, 0, 100, 60], extensions: { [layerKey]: 'away' } },
    fixed: { kind: 'rect', box: [400, 0, 100, 60], extensions: { [layerKey]: 'pinned' } },
    own: { kind: 'rect', box: [600, 0, 100, 60], locked: true },
    e: { kind: 'arrow', from: ['a', 'east'], to: ['hidden', 'west'] },
  }, { extensions: { [layerKey]: [{ id: 'base', name: 'Base' }, { id: 'away', name: 'Away', hidden: true }, { id: 'pinned', name: 'Pinned', locked: true }] } });
  assert.equal(renderObject(nodes, 'hidden'), null);
  assert.equal(renderObject(nodes, 'e'), null, 'connectors to hidden nodes hide too');
  assert.deepEqual(renderPage(nodes).map(record => record.attrs['data-object-id']), ['a', 'own', 'fixed'], 'layers paint in layer order');
  const decorated = renderObject(nodes, 'a', { interactive: true, selection: ['a', 'own'], hover: 'a' });
  assert.deepEqual(Object.keys(decorated.attrs), ['data-object-id', 'opacity', 'data-selected', 'data-hovered']);
  assert.equal(decorated.attrs.opacity, '0.5');
  assert.equal(decorated.children[0].attrs.opacity, undefined, 'version 2 opacity applies once, to the whole object');
  assert.equal(renderObject(nodes, 'fixed', { interactive: true }).attrs['data-locked'], 'true');
  assert.equal(renderObject(nodes, 'own', { interactive: true }).attrs['data-locked'], 'true');
  assert.equal(renderObject(nodes, 'own').attrs['data-locked'], undefined, 'exports carry no editing state');
  assert.equal(renderObject(nodes, 'a', { selection: ['own'], hover: 'own' }).attrs['data-selected'], undefined);
});

test('label colours stay readable on dark themes and filled bodies', async () => {
  const { renderObject, lightTheme, darkTheme } = await load();
  const nodes = page({
    plain: { kind: 'rect', text: 'A', box: [0, 0, 100, 60] },
    white: { kind: 'rect', text: 'A', box: [0, 0, 100, 60], style: { fill: '#ffffff' } },
    black: { kind: 'rect', text: 'A', box: [0, 0, 100, 60], style: { fill: '#000000' } },
    clear: { kind: 'rect', text: 'A', box: [0, 0, 100, 60], style: { fill: 'none' } },
    named: { kind: 'rect', text: 'A', box: [0, 0, 100, 60], style: { fill: '#ffffff', textColor: '#808080' } },
  });
  const colour = (id, theme) => renderObject(nodes, id, { theme }).children.at(-1).attrs.fill;
  assert.equal(colour('plain', darkTheme), darkTheme.text);
  assert.equal(renderObject(nodes, 'plain', { theme: darkTheme }).children[0].attrs.fill, darkTheme.fill);
  assert.equal(colour('white', darkTheme), lightTheme.text);
  assert.equal(colour('black', lightTheme), '#ffffff');
  assert.equal(colour('clear', darkTheme), darkTheme.text);
  assert.equal(colour('named', darkTheme), '#808080');
  assert.equal(colour('white', { ...darkTheme, text: 'white' }), 'white', 'named theme colours are used as given');
});

test('text is always data: markup and control characters are escaped', async () => {
  const { serializeElement, sceneSvg, renderObject } = await load();
  const hostile = '<script>alert("x")</script> & \'y\'';
  const nodes = page({ a: { kind: 'text', text: hostile, box: [0, 0, 4000, 40] } });
  assert.equal(renderObject(nodes, 'a').children[0].children[0].text, hostile, 'records keep the raw string for textContent');
  const svg = sceneSvg(documentOf(nodes), 'p1');
  assert.doesNotMatch(svg, /<script|href=|url\(/);
  assert.match(svg, />&lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt; &amp; &#39;y&#39;</);
  assert.equal(serializeElement({ tag: 'g' }), '<g></g>');
  assert.equal(serializeElement({ tag: 'text', attrs: { title: '"><x y=\'1\'' }, text: 'a\u0001b\ud800c\ufffed\t\n🙂\u0000' }),
    '<text title="&quot;&gt;&lt;x y=&#39;1&#39;">a\uFFFDb\uFFFDc\uFFFDd\t\n🙂\uFFFD</text>');
});

test('SVG exports are deterministic standalone documents', async () => {
  const { sceneSvg, allPagesSvg, darkTheme } = await load();
  const drawing = drawingDiagram();
  const svg = sceneSvg(drawing, 'main');
  assert.equal(svg, sceneSvg(drawingDiagram(), 'main'));
  assert.match(svg, /^<\?xml version="1.0" encoding="UTF-8"\?>\n<svg xmlns="http:\/\/www.w3.org\/2000\/svg" viewBox="[^"]+" width="[^"]+" height="[^"]+" role="img"><title>Every feature<\/title><desc>First page<\/desc><rect /);
  assert.ok(svg.endsWith('</svg>\n'));
  assert.doesNotMatch(svg, /\r|^\uFEFF|<script|href=|url\(|NaN|undefined/);
  assert.doesNotMatch(svg, /data-(locked|selected|hovered)/);
  assert.match(sceneSvg(drawing, 'second'), /<desc>Exercises every version 2 field.<\/desc>/);
  assert.match(sceneSvg(drawing, 'second'), /viewBox="-20 -20 41 41"/, 'an empty page gets a minimal frame');
  assert.match(sceneSvg(drawing, 'main', { theme: darkTheme, padding: 0 }), new RegExp(`fill="${darkTheme.background}"`));
  assert.doesNotMatch(sceneSvg(checkoutDiagram(), 'p1'), /<desc>/);
  assert.throws(() => sceneSvg(drawing, 'nope'), /Unknown page nope/);

  const pages = allPagesSvg(drawing);
  assert.equal(pages, allPagesSvg(drawingDiagram()));
  assert.match(pages, /^<\?xml[^\n]+\n<svg xmlns="http:\/\/www.w3.org\/2000\/svg" viewBox="0 0 \d+(\.\d+)? \d+(\.\d+)?"/);
  assert.match(pages, /<title>Every feature<\/title><rect width="[^"]+" height="[^"]+" fill="#ffffff"><\/rect><text x="20" y="22"[^>]*>Main<\/text><svg [^>]* y="32"><title>Main<\/title><desc>First page<\/desc>/);
  assert.match(pages, />Second<\/text><svg [^>]*><title>Second<\/title><rect /, 'a page without a description has no desc');
  assert.doesNotMatch(pages, /<script|href=|url\(/);
  const empty = allPagesSvg({ ...drawing, pageOrder: ['second'] }, { padding: 5 });
  assert.match(empty, /viewBox="0 0 300 48"/, 'the sheet is at least 300 wide');
});

test('print scenes reuse the SVG export for the current page and all pages', async () => {
  const { printScenes, sceneSvg } = await load();
  const drawing = drawingDiagram();
  assert.deepEqual(printScenes(drawing, 'main'), [{ id: 'main', name: 'Main', svg: sceneSvg(drawing, 'main') }]);
  assert.deepEqual(printScenes(drawing, 'main', { scope: 'all' }),
    drawing.pageOrder.map(id => ({ id, name: drawing.pages[id].name, svg: sceneSvg(drawing, id) })));
  assert.throws(() => printScenes(drawing, 'missing'), /Unknown page missing/);
});

test('SVG exports never use forced-colours system colours', async () => {
  const { sceneSvg, allPagesSvg, forcedTheme } = await load();
  const drawing = drawingDiagram();
  const svg = sceneSvg(drawing, 'main', { theme: forcedTheme });
  assert.equal(svg, sceneSvg(drawing, 'main'), 'a forced-colours request exports in the light theme');
  assert.doesNotMatch(svg, /Canvas|Highlight/);
  const pages = allPagesSvg(drawing, { theme: forcedTheme });
  assert.equal(pages, allPagesSvg(drawing));
  assert.doesNotMatch(pages, /Canvas|Highlight/);
});

test('SVG export frames hold connector labels that wrap or move off their path', async () => {
  const { sceneSvg, scenePngPlan, allPagesSvg, connectorLabelBox } = await load();
  const close = connected({ text: longLabel }, [0, 0, 100, 60], [220, 0, 100, 60]);
  const label = connectorLabelBox(close, 'e');
  assert.equal(label.placement, 'offset');
  const viewBox = svg => svg.match(/viewBox="([^"]+)"/)[1].split(' ').map(Number);
  const frame = viewBox(sceneSvg(documentOf(close), 'p1'));
  const [left, top, right, bottom] = [frame[0], frame[1], frame[0] + frame[2], frame[1] + frame[3]];
  assert.ok(left <= label.x - 20 && right >= label.x + label.width + 20, `${frame} holds the label across`);
  assert.equal(top, Number((label.y - 20).toFixed(2)), 'the moved label is the top of the frame, with the padding above it');
  assert.ok(bottom >= label.y + label.height + 20, `${frame} holds the label down`);
  assert.equal(scenePngPlan(documentOf(close), 'p1').height, Math.ceil(frame[3]));
  assert.match(allPagesSvg(documentOf(close)), new RegExp(`viewBox="${frame.join(' ')}"`));
  assert.equal(viewBox(sceneSvg(documentOf(close, { version: 1 }), 'p1'))[1], -20, 'version 1 frames are unchanged');
});

test('SVG and PNG exports draw a leader for a displaced connector label', async () => {
  const { renderObject, sceneSvg, scenePngPlan } = await load();
  const close = connected({ text: longLabel }, [0, 0, 100, 60], [220, 0, 100, 60]);
  const record = renderObject(close, 'e', { measure: fixedWidth });
  const leader = record.children.find(child => child.attrs?.['data-label-leader'] === 'true');
  assert.ok(leader, 'the displaced label draws a leader');
  assert.deepEqual([leader.tag, leader.attrs['pointer-events'], leader.attrs['aria-hidden']], ['line', 'none', 'true']);
  const halo = haloBounds(record);
  const [x1, y1, x2, y2] = ['x1', 'y1', 'x2', 'y2'].map(key => Number(leader.attrs[key]));
  assert.ok(x1 >= halo[0] && x1 <= halo[2] && y1 >= halo[1] && y1 <= halo[3], 'the leader starts at the halo edge');
  assert.deepEqual([x2, y2], [160, 30], 'the leader ends on the connector shaft');
  assert.match(sceneSvg(documentOf(close), 'p1'), /data-label-leader="true"/);
  assert.match(scenePngPlan(documentOf(close), 'p1').svg, /data-label-leader="true"/);
  const styled = connected({ text: longLabel, style: { stroke: '#aa0000' } }, [0, 0, 100, 60], [220, 0, 100, 60]);
  assert.equal(renderObject(styled, 'e', { measure: fixedWidth }).children.find(child => child.attrs?.['data-label-leader']).attrs.stroke,
    '#aa0000', 'a leader follows its connector colour');
});

test('scenePngPlan sizes the raster and validates its options', async () => {
  const { scenePngPlan } = await load();
  const checkout = checkoutDiagram();
  const plan = scenePngPlan(checkout, 'p1', { scale: 2 });
  assert.deepEqual([plan.width, plan.height], [880, 200]);
  assert.match(plan.svg, /<rect x="-20" y="-20" width="440" height="100" fill="#ffffff">/);
  assert.match(scenePngPlan(checkout, 'p1', { background: 'transparent' }).svg, /<rect x="-20" y="-20" width="440" height="100" fill="none">/);
  assert.deepEqual([scenePngPlan(checkout, 'p1').width, scenePngPlan(checkout, 'p1', { scale: 0.5 }).height], [440, 50]);
  assert.throws(() => scenePngPlan(checkout, 'p1', { scale: 4 }), /Choose a supported PNG scale/);
  assert.throws(() => scenePngPlan(checkout, 'p1', { background: 'black' }), /Choose a supported PNG background/);
  assert.throws(() => scenePngPlan(checkout, 'nope'), /Unknown page nope/);
  const wide = documentOf(page({ a: { kind: 'rect', box: [0, 0, 5000, 10] } }));
  assert.throws(() => scenePngPlan(wide, 'p1'), /too large/);
  assert.equal(scenePngPlan(wide, 'p1', { scale: 0.5 }).width, 2520);
});

test('the version 2 drawing fixture renders every kind with editing decorations', async () => {
  const { renderPage } = await load();
  const main = drawingDiagram().pages.main;
  const records = renderPage(main, { interactive: true, measure: fixedWidth });
  assert.deepEqual(records, renderPage(drawingDiagram().pages.main, { interactive: true, measure: fixedWidth }));
  const byId = Object.fromEntries(records.map(record => [record.attrs['data-object-id'], record]));
  assert.deepEqual(Object.keys(byId).sort(), ['a', 'b', 'c', 'd', 'e1', 'e2', 'e3', 'e4', 'e5', 'note', 'pen', 'r'].sort());
  for (const id of ['a', 'b', 'c', 'd', 'note', 'r']) assert.equal(byId[id].attrs['data-locked'], 'true', `${id} is locked by its group, layer or flag`);
  assert.equal(byId.pen.attrs['data-locked'], undefined);
  assert.equal(byId.b.attrs.transform, 'rotate(15.25 320 29.5)');
  assert.equal(byId.b.attrs.opacity, '0.75');
  assert.equal(byId.a.children[0].attrs['data-shadow'], 'true');
  assert.equal(byId.e3.children[1].attrs.stroke, 'none');
  for (const record of records) assert.doesNotMatch(JSON.stringify(record), /NaN|Infinity|undefined/);
});
