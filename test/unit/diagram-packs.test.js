const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const modules = Promise.all([
  import('../../src/webview/diagram-packs.mjs'),
  import('../../src/webview/diagram-pack-basic.mjs'),
  import('../../src/webview/diagram-render.mjs'),
]);

async function load() {
  const [packs, basic, render] = await modules;
  return { ...packs, ...basic, ...render };
}

const sides = ['north', 'east', 'south', 'west'];

function samplePack(overrides = {}) {
  return {
    format: 1,
    id: 'sample',
    name: 'Sample pack',
    version: '1.0.0',
    license: 'MIT',
    origin: 'Test geometry',
    categories: [{ id: 'things', name: 'Things' }],
    shapes: [{
      id: 'box',
      name: 'Box',
      category: 'things',
      keywords: ['square'],
      size: [80, 40],
      geometry: [{ d: [['M', 0, 0], ['H', 'w'], ['V', 'h'], ['H', 0], ['Z']] }],
    }],
    ...overrides,
  };
}

function withShape(shape) {
  const pack = samplePack();
  pack.shapes[0] = { ...pack.shapes[0], ...shape };
  return pack;
}

function errorsOf(api, pack) {
  const result = api.validatePack(pack);
  assert.equal(result.ok, false, 'The pack must be rejected');
  return result.errors.join('\n');
}

function register(t, api, pack) {
  const record = api.registerPack(pack);
  t.after(() => api.unregisterPack(record.id));
  return record;
}

function numbersIn(d) {
  return (d.match(/-?\d+(?:\.\d+)?(?:e-?\d+)?|NaN|Infinity/g) ?? []).map(Number);
}

function signedArea(points) {
  return points.reduce((area, [x, y], index) => {
    const [nx, ny] = points[(index + 1) % points.length];
    return area + x * ny - nx * y;
  }, 0) / 2;
}

function assertInside([x, y], width, height, label) {
  const slack = 0.51;
  assert.ok(x >= -slack && x <= width + slack && y >= -slack && y <= height + slack, `${label} (${x}, ${y}) lies in ${width}x${height}`);
}

const originalSvg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 18"><title>A &amp; B</title><defs><linearGradient id="a"><stop stop-color="#123456"/></linearGradient><clipPath id="b"><path d="M0 0h18v18H0z"/></clipPath></defs><style>.same{fill:url(#a)}</style><path class="same" clip-path="url(#b)" d="M0 0h18v18H0z"/><use href="#a"/></svg>';

test('an image shape keeps original SVG, its frame and its isolated data URL', async (t) => {
  const api = await load();
  assert.deepEqual(api.inspectIconSvg(originalSvg), { viewBox: [0, 0, 18, 18] });
  assert.equal(api.svgImageUrl(originalSvg), `data:image/svg+xml;base64,${Buffer.from(originalSvg).toString('base64')}`);
  const pack = register(t, api, withShape({ geometry: [{ svg: originalSvg, frame: { x: 4, y: 2, width: 'w-8', height: 40 } }] }));
  assert.equal(pack.shapes[0].geometry[0].svg, originalSvg);
  const geometry = api.shapeGeometry('sample.box', 80, 70);
  assert.deepEqual(geometry.paths[0].image, { x: 20, y: 2, width: 40, height: 40 });
  assert.equal(geometry.paths[0].svg, originalSvg);
  assert.deepEqual(geometry.outline, [[0, 0], [80, 0], [80, 70], [0, 70]]);
  const page = { name: 'Page', objects: { icon: { kind: 'shape', shape: 'sample.box', box: [10, 20, 80, 70] } }, order: ['icon'] };
  const record = api.renderPage(page)[0];
  const image = record.children[0].children[0];
  assert.equal(image.tag, 'image');
  assert.equal(image.attrs.href, api.svgImageUrl(originalSvg));
  assert.equal(image.attrs.x, '20');
  assert.equal(image.attrs.y, '2');
  assert.match(api.serializeElement(record), /<image [^>]+href="data:image\/svg\+xml;base64,/);
});

test('paired artwork uses the dark SVG without a tile and rejects hostile dark artwork', async t => {
  const api = await load();
  const dark = originalSvg.replace('#123456', '#abcdef');
  const input = withShape({ geometry: [{ svg: originalSvg, darkSvg: dark, tile: false }] });
  assert.deepEqual(api.validatePack(input), { ok: true, errors: [] });
  register(t, api, input);
  const geometry = api.shapeGeometry('sample.box', 80, 70);
  assert.equal(geometry.paths[0].darkSvg, dark);
  assert.deepEqual(geometry.paths[0].darkImage, geometry.paths[0].image);
  const page = { name: 'Page', objects: { icon: { kind: 'shape', shape: 'sample.box', box: [10, 20, 80, 70] } }, order: ['icon'] };
  assert.equal(api.renderPage(page)[0].children[0].children[0].attrs.href, api.svgImageUrl(originalSvg));
  const rendered = api.renderPage(page, { theme: api.darkTheme })[0].children[0].children;
  assert.equal(rendered.length, 1);
  assert.equal(rendered[0].tag, 'image');
  assert.equal(rendered[0].attrs.href, api.svgImageUrl(dark));
  assert.match(errorsOf(api, withShape({ geometry: [{ svg: originalSvg, darkSvg: '<svg><script/></svg>' }] })), /darkSvg/);
});

test('SVG images refuse active and external content without refusing entities, masks or repeated ids', async () => {
  const api = await load();
  for (const source of [
    '<svg><script>run()</script></svg>',
    '<svg onLoad="run()"></svg>',
    '<svg><foreignObject><div/></foreignObject></svg>',
    '<svg><image href="https://example.test/icon.svg"/></svg>',
    '<svg><use href="//example.test/icon.svg#x"/></svg>',
    '<svg><path fill="url(https://example.test/x)"/></svg>',
    '<svg><style>@import "https://example.test/x";</style></svg>',
    '<svg><style>path{fill:u\\72l(https://example.test/x)}</style></svg>',
    '<!DOCTYPE svg [<!ENTITY x "a">]><svg/>',
    '<svg><path id="same"/><path id="same"></svg>',
  ]) assert.throws(() => api.inspectIconSvg(source), undefined, source);
  assert.doesNotThrow(() => api.inspectIconSvg('<svg viewBox="0 0 8 8"><defs><mask id="same"/><mask id="same"/></defs><title>A &amp; B</title><path mask="url(#same)"/></svg>'));
});

test('SVG filters allow cheap primitives and bound Gaussian blur without letting expensive filters freeze a picture', async () => {
  const api = await load();
  const filter = body => `<svg viewBox="0 0 8 8"><defs><filter id="f">${body}</filter></defs><path filter="url(#f)" d="M0 0h8v8H0z"/></svg>`;
  assert.doesNotThrow(() => api.inspectIconSvg(filter('<feColorMatrix type="saturate" values="0"/><feFlood flood-color="#fff"/><feBlend in="SourceGraphic" mode="normal"/><feOffset dx="1"/><feMerge><feMergeNode in="SourceGraphic"/></feMerge><feComposite in2="SourceGraphic" operator="over"/><feComponentTransfer><feFuncR type="identity"/><feFuncG type="linear" slope="1"/><feFuncB type="gamma" amplitude="1"/><feFuncA type="table" tableValues="0 1"/></feComponentTransfer><feGaussianBlur stdDeviation="50 49"/>')));
  assert.throws(() => api.inspectIconSvg(filter('<feTurbulence numOctaves="999999"/>')), /filter/i);
  assert.throws(() => api.inspectIconSvg(filter('<feConvolveMatrix order="99"/>')), /filter/i);
  assert.throws(() => api.inspectIconSvg(filter('<feGaussianBlur stdDeviation="51"/>')), /blur/i);
  assert.throws(() => api.inspectIconSvg(filter('<feGaussianBlur stdDeviation="1 -2"/>')), /blur/i);
});

test('local use expansion is bounded and cycles cannot freeze a drawing', async () => {
  const api = await load();
  const levels = (depth, width) => `<svg viewBox="0 0 8 8"><defs>${Array.from({ length: depth }, (_, index) =>
    `<g id="n${index}">${index ? `<use href="#n${index - 1}"/>`.repeat(width) : '<path d="M0 0h8v8H0z"/>'}</g>`).join('')}</defs><use href="#n${depth - 1}"/></svg>`;
  assert.doesNotThrow(() => api.inspectIconSvg(levels(4, 3)));
  assert.throws(() => api.inspectIconSvg(levels(12, 10)), /20000/);
  assert.throws(() => api.inspectIconSvg('<svg><defs><g id="a"><use href="#b"/></g><g id="b"><use href="#a"/></g></defs><use href="#a"/></svg>'), /circular/);
  assert.doesNotThrow(() => api.inspectIconSvg('<svg><defs><g id="a"><use href="#a"/></g></defs><path d="M0 0h8v8H0z"/></svg>'));
  assert.doesNotThrow(() => api.inspectIconSvg('<svg><defs><path id="leaf" d="M0 0h8v8H0z"/></defs><use href="#leaf"/><use href="#leaf"/></svg>'));
});

test('SVG syntax, dimensions and stored artwork remain bounded and inert', async () => {
  const api = await load();
  for (const source of [
    null, '', ' '.repeat(2), '<svg>' + ' '.repeat(api.packLimits.svg) + '</svg>', 'outside<svg/>',
    '<svg><!-- open', '<![CDATA[outside]]><svg/>', '<svg><![CDATA[open', '<?xml version="1.0"', '<?xml-stylesheet href="x"?>',
    '<svg><1/></svg>', '<svg><path', '<svg><path></svg>', '<svg><path @="x"/></svg>', '<svg><path id="a" id="b"/></svg>',
    '<svg><path id=x/></svg>', '<svg xmlns="https://example.test/ns"/>', '<svg><path style="fill:expression(run())"/></svg>',
    '<svg><path data-x="javascript:run()"/></svg>', '<svg><path fill="url(&unknown;)"/></svg>', '<svg><title>&#0;</title></svg>',
    '<svg><title>&#xD800;</title></svg>', '<svg viewBox="0 0 0 8"/>', '<svg width="-1" height="8"/>',
    '<svg width="bad" height="8"/>', '<svg/><svg/>',
  ]) assert.throws(() => api.inspectIconSvg(source), undefined, source);
  assert.doesNotThrow(() => api.inspectIconSvg('\uFEFF<?xml version="1.0"?><!-- comment --><svg width="2in" height="3cm"><style><![CDATA[path{fill:u\\72l("#g")}]]></style><title>&#65; &#x42; &lt; &gt; &quot; &apos;</title></svg>'));
  assert.deepEqual(api.inspectIconSvg('<svg width="2in" height="3cm"/>').viewBox, [0, 0, 192, 3 * 96 / 2.54]);
  assert.deepEqual(api.inspectIconSvg('<svg width="100%" height="20pt"/>').viewBox, [0, 0, 300, 20 * (96 / 72)]);
  assert.deepEqual(api.inspectIconSvg('<svg width="8px" height="9mm"/>').viewBox, [0, 0, 8, 9 * 96 / 25.4]);
  assert.deepEqual(api.inspectIconSvg('<svg width="2pc" height="8"/>').viewBox, [0, 0, 32, 8]);
  assert.deepEqual(api.inspectIconSvg('<svg/>').viewBox, [0, 0, 300, 150]);
  const attrs = Array.from({ length: api.packLimits.svgAttributes + 1 }, (_, index) => `a${index}="x"`).join(' ');
  assert.throws(() => api.inspectIconSvg(`<svg ${attrs}/>`), /too many attributes/);
  assert.throws(() => api.inspectIconSvg(`<svg>${'<g>'.repeat(api.packLimits.svgDepth)}${'</g>'.repeat(api.packLimits.svgDepth)}</svg>`), /deeply nested/);
  assert.throws(() => api.inspectIconSvg(`<svg>${'<path/>'.repeat(api.packLimits.svgNodes + 1)}</svg>`), /too many/);
});

test('stored SVG dimensions are checked without rescanning artwork and invalid paths remain explicit', async t => {
  const api = await load();
  const art = '<svg width="2in" height="50%"><path d="M0 0h8v8H0z"/></svg>';
  const pack = { ...withShape({ geometry: [{ svg: art }] }), id: 'azure-icons', iconSet: { provider: 'azure' } };
  api.registerDeviceIconPack(pack, { stored: true });
  t.after(() => api.unregisterDeviceIconPack(pack.id));
  assert.deepEqual(api.shapeGeometry('azure-icons.box', 192, 150).paths[0].image, { x: 0, y: 0, width: 192, height: 150 });
  assert.equal(api.listDeviceIconPacks().find(entry => entry.id === pack.id).shapes.length, 1);
  assert.throws(() => api.registerDeviceIconPack({ ...pack, shapes: [{ ...pack.shapes[0], geometry: [{ svg: 'not an SVG' }] }] }, { stored: true }), /no root/);
  assert.throws(() => api.registerDeviceIconPack({ ...pack, shapes: [{ ...pack.shapes[0], geometry: [{ svg: 7 }] }] }, { stored: true }), /Stored SVG is invalid/);
  assert.match(errorsOf(api, withShape({ geometry: [{ d: [['M', 0, 0]], tile: true, darkSvg: '<svg/>' }] })), /tile.*applies only to svg/);
  assert.match(errorsOf(api, withShape({ geometry: [{ icon: { viewBox: [0, 0, 8, 8], d: 'M0 0h8v8H0z' }, tile: true, darkSvg: '<svg/>' }] })), /tile.*applies only to svg/);
  assert.match(errorsOf(api, withShape({ geometry: [{ svg: originalSvg, tile: 'yes' }] })), /must be a boolean/);
});

test('device icon sets and project fragments share refs without replacing a device set', async () => {
  const api = await load();
  const pack = withShape({ id: 'one', geometry: [{ svg: originalSvg }] });
  const set = { ...pack, id: 'azure-icons', iconSet: { provider: 'azure' }, shapes: pack.shapes };
  const fragment = { ...set, iconSet: { provider: 'azure', fragment: true }, shapes: [{ ...pack.shapes[0], id: 'two' }] };
  api.registerDeviceIconPack(set);
  api.registerProjectIconPack(fragment);
  assert.deepEqual(api.resolveShape('azure-icons.one').geometry, pack.shapes[0].geometry);
  assert.equal(api.resolveShape('azure-icons.two').id, 'two');
  assert.equal(api.listPacks().filter(entry => entry.id === 'azure-icons').length, 1);
  api.unregisterProjectIconPack('azure-icons');
  assert.equal(api.resolveShape('azure-icons.two'), undefined);
  assert.equal(api.resolveShape('azure-icons.one').id, 'one');
  api.unregisterDeviceIconPack('azure-icons');
  assert.equal(api.resolveShape('azure-icons.one'), undefined);
});

test('the built-in packs register every shape with complete, searchable metadata', async () => {
  const api = await load();
  const registered = api.listPacks();
  assert.deepEqual(registered.map(pack => pack.id), ['basic', 'flowchart', 'symbols', 'annotation', 'azure-groups', 'aws-groups', 'cloud-boundaries', 'services']);
  assert.deepEqual(registered, [...api.builtInShapePacks].map(pack => api.listPacks().find(entry => entry.id === pack.id)));
  assert.equal(registered.find(pack => pack.id === 'basic').categories.find(category => category.id === 'containers').name, 'Boundaries');
  const all = registered.flatMap(pack => pack.shapes);
  assert.ok(all.filter(shape => shape.pack !== 'symbols').length >= 60, 'At least 60 general-purpose shapes ship');
  assert.equal(new Set(all.map(shape => shape.ref)).size, all.length, 'Shape refs are unique');
  for (const pack of registered) {
    assert.equal(pack.license, 'MIT');
    assert.deepEqual(api.validatePack(api.builtInShapePacks.find(entry => entry.id === pack.id)), { ok: true, errors: [] });
    for (const shape of pack.shapes) {
      assert.ok(pack.categories.some(category => category.id === shape.category), `${shape.ref} has a declared category`);
      assert.ok(shape.keywords?.length > 0, `${shape.ref} has search keywords`);
      assert.equal(api.resolveShape(shape.ref), shape);
      assert.equal(api.resolveShape(`${pack.id}.${shape.id}`), shape);
    }
  }
  for (const [kind, ref] of Object.entries(api.classicShapeRefs)) {
    assert.equal(api.resolveShape(kind).ref, kind, `${kind} resolves by its bare id`);
    assert.equal(api.resolveShape(ref), api.resolveShape(kind));
  }
  assert.equal(api.resolveShape('basic.missing'), undefined);
  assert.equal(api.resolveShape('toString'), undefined);
  assert.equal(api.resolveShape(42), undefined);
});

test('the cloud boundary pack has top-left names, separate tints and unchanged legacy groups', async () => {
  const api = await load();
  const pack = api.builtInShapePacks.find((entry) => entry.id === 'cloud-boundaries');
  assert.equal(pack.license, 'MIT');
  assert.equal(pack.origin, 'Original LedgerBoard geometry');
  assert.equal(pack.description, 'Original Azure, AWS and Google Cloud boundary frames; contains no service icons or vendor artwork.');
  assert.deepEqual(pack.shapes.map((shape) => shape.id), ['azure-resource-group', 'azure-virtual-network', 'azure-subnet',
    'aws-cloud', 'aws-vpc', 'aws-public-subnet', 'aws-private-subnet', 'google-project', 'google-region', 'google-vpc', 'google-subnet']);
  assert.deepEqual(pack.categories.map((category) => category.id), ['azure', 'aws', 'google']);
  for (const shape of pack.shapes) {
    assert.deepEqual(api.resolveShape(`cloud-boundaries.${shape.id}`), { ...shape, ref: `cloud-boundaries.${shape.id}`, pack: 'cloud-boundaries' });
    assert.equal(shape.container, true);
    assert.equal(shape.style.fill, undefined);
    assert.equal(shape.style.textAlign, 'left');
    assert.equal(shape.style.verticalAlign, 'top');
    assert.deepEqual(api.shapeGeometry(`cloud-boundaries.${shape.id}`, 360, 240).textBox, { x: 13, y: 10, width: 334, height: 220 });
    const [surface, ...rest] = shape.geometry;
    const tint = rest.length === 2 ? rest[0] : null;
    assert.equal(surface.fill, 'fill');
    assert.equal(surface.stroke, 'none');
    assert.equal(surface.opacity, shape.id === 'azure-resource-group' ? 0.62 : shape.id === 'aws-cloud' ? 0.78 : shape.id === 'google-project' ? 0.8 : 1);
    assert.equal(shape.geometry.at(-1).fill, 'none');
    assert.deepEqual(shape.geometry.at(-1).d, [['M', 'min(8,w/2,h/2)', 0], ['H', 'w-min(8,w/2,h/2)'],
      ['Q', 'w', 0, 'w', 'min(8,w/2,h/2)'], ['V', 'h-min(8,w/2,h/2)'], ['Q', 'w', 'h', 'w-min(8,w/2,h/2)', 'h'],
      ['H', 'min(8,w/2,h/2)'], ['Q', 0, 'h', 0, 'h-min(8,w/2,h/2)'], ['V', 'min(8,w/2,h/2)'],
      ['Q', 0, 0, 'min(8,w/2,h/2)', 0], ['Z']]);
    assert.deepEqual(surface.d, shape.geometry.at(-1).d);
    assert.equal(api.shapeGeometry(`cloud-boundaries.${shape.id}`, 360, 240).paths[0].d,
      'M8 0 H352 Q360 0 360 8 V232 Q360 240 352 240 H8 Q0 240 0 232 V8 Q0 0 8 0 Z');
    assert.equal(api.shapeGeometry(`cloud-boundaries.${shape.id}`, 8, 6).paths[0].d,
      'M3 0 H5 Q8 0 8 3 V3 Q8 6 5 6 H3 Q0 6 0 3 V3 Q0 0 3 0 Z');
    if (tint) {
      assert.equal(tint.stroke, 'none');
      assert.equal(tint.fill, shape.style.stroke === '#2b88d8' ? '#0f7bd6' : shape.style.stroke);
      assert.deepEqual(tint.d, shape.geometry.at(-1).d);
      assert.ok(tint.opacity > 0 && tint.opacity < 1);
    }
    const page = { name: 'Page', objects: { frame: { kind: 'shape', shape: `cloud-boundaries.${shape.id}`, box: [0, 0, 360, 240], text: 'Name' } }, order: ['frame'] };
    const record = api.renderPage(page)[0];
    assert.equal(record.children[0].children[0].attrs.fill, api.lightTheme.fill);
    assert.equal(api.renderPage(page, { theme: { ...api.darkTheme, boundaryFill: 'var(--card)' } })[0].children[0].children[0].attrs.fill, 'var(--card)');
    assert.equal(record.children.find((child) => child.tag === 'text').attrs['text-anchor'], 'start');
    assert.equal(record.children.find((child) => child.tag === 'text').children[0].attrs.x, '13');
    assert.equal(record.children.find((child) => child.tag === 'text').children[0].attrs.y, '18.4');
  }
  assert.deepEqual(pack.shapes.filter((shape) => shape.geometry.length === 3).map((shape) => [shape.id, shape.geometry[1].opacity]),
    [['azure-virtual-network', 0.09], ['aws-vpc', 0.04], ['aws-public-subnet', 0.15], ['aws-private-subnet', 0.13],
      ['google-region', 0.10], ['google-subnet', 0.13]]);
  const azure = api.builtInShapePacks.find((entry) => entry.id === 'azure-groups');
  const aws = api.builtInShapePacks.find((entry) => entry.id === 'aws-groups');
  assert.deepEqual(azure.shapes.map((shape) => [shape.id, shape.style.stroke, shape.geometry.length]),
    [['subscription', '#2878BD', 3], ['resource-group', '#2F8052', 3], ['virtual-network', '#8056AF', 3],
      ['subnet', '#087F86', 3], ['region', '#B85B1C', 3], ['availability-zone', '#667A8D', 3]]);
  assert.deepEqual(aws.shapes.map((shape) => [shape.id, shape.style.stroke, shape.geometry.length]),
    [['aws-cloud', '#232F3E', 3], ['region', '#00A4A6', 3], ['availability-zone', '#147EBA', 3], ['vpc', '#8C4FFF', 3],
      ['public-subnet', '#7AA116', 3], ['private-subnet', '#00A4A6', 3], ['security-group', '#DD3522', 3], ['auto-scaling-group', '#D86613', 3]]);
  assert.equal(api.validatePack(pack).ok, true);
});

test('the original service pack ships all twenty SVGs, searchable refs and bounded icon geometry', async () => {
  const api = await load();
  const folder = path.join(__dirname, '../../images/service-icons');
  const original = JSON.parse(fs.readFileSync(path.join(folder, 'services.ledgerpack.json'), 'utf8'));
  const pack = api.builtInShapePacks.find((entry) => entry.id === 'services');
  assert.deepEqual(pack, original);
  assert.equal(pack.origin, 'Original LedgerBoard artwork');
  assert.equal(pack.license, 'MIT');
  assert.deepEqual(pack.shapes.map((shape) => shape.id), [
    'ai', 'cache', 'cluster', 'container', 'database', 'email', 'events', 'function', 'gateway', 'internet',
    'load-balancer', 'monitor', 'people', 'phone', 'queue', 'secret', 'server', 'shield', 'storage', 'web-page',
  ]);
  for (const shape of pack.shapes) {
    const source = fs.readFileSync(path.join(folder, `${shape.id}.svg`), 'utf8');
    assert.match(source, /<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
    assert.doesNotMatch(source, /<image|<script|href=|https?:\/\/(?!www\.w3\.org\/2000\/svg)/);
    for (const word of shape.keywords) assert.ok(api.searchShapes(word).includes(`services.${shape.id}`), `${shape.id} is searchable by ${word}`);
    for (const [width, height] of [[32, 44], [64, 88], [128, 176]]) {
      const geometry = api.shapeGeometry(`services.${shape.id}`, width, height);
      assert.ok(geometry.paths.length > 0 && geometry.paths.every((item) => item.d && item.transform.scale > 0), `${shape.id} renders at ${width}x${height}`);
      assert.ok(geometry.textBox.y >= 0 && geometry.textBox.y + geometry.textBox.height <= height);
    }
  }
});

test('service labels have room for two lines and ports align with the centred icon', async () => {
  const api = await load();
  const pack = api.builtInShapePacks.find((entry) => entry.id === 'services');
  for (const shape of pack.shapes) {
    assert.deepEqual(shape.size, [112, 104]);
    assert.equal(shape.labelTitle, true);
    const geometry = api.shapeGeometry(`services.${shape.id}`, 112, 104);
    assert.deepEqual(geometry.textBox, { x: 2, y: 64, width: 108, height: 40 });
    assert.deepEqual(geometry.ports.map(({ id, x, y }) => [id, x, y]), [
      ['north', 56, 0], ['east', 92, 32], ['south', 56, 104], ['west', 20, 32],
    ]);
    for (const path of geometry.paths) {
      assert.deepEqual(path.transform, { x: 24, y: 0, scale: 1 });
    }
    const wide = api.shapeGeometry(`services.${shape.id}`, 136, 104);
    assert.deepEqual(wide.ports.filter(({ id }) => ['east', 'west'].includes(id)).map(({ x }) => x), [104, 32]);
    const small = api.shapeGeometry(`services.${shape.id}`, 32, 44);
    assert.deepEqual(small.ports.filter(({ id }) => ['east', 'west'].includes(id)).map(({ x }) => x), [32, 0]);
  }
});

test('a pack can opt into a title line without changing other shapes', async (t) => {
  const api = await load();
  assert.match(errorsOf(api, withShape({ labelTitle: 'yes' })), /labelTitle: must be a boolean/);
  for (const labelTitle of [true, false]) {
    const pack = register(t, api, withShape({ labelTitle }));
    assert.equal(pack.shapes[0].labelTitle, labelTitle);
    api.unregisterPack(pack.id);
  }
  assert.equal(register(t, api, withShape({})).shapes[0].labelTitle, undefined);
});

test('labelTitle is validated for each boolean and rejects non-boolean values', async (t) => {
  const api = await load();
  for (const value of [true, false]) {
    const pack = register(t, api, withShape({ labelTitle: value }));
    assert.equal(pack.shapes[0].labelTitle, value);
    api.unregisterPack(pack.id);
  }
  for (const value of [null, 1, 'true']) {
    assert.match(errorsOf(api, withShape({ labelTitle: value })), /labelTitle: must be a boolean/);
  }
});

test('Azure boundaries validate as original, searchable, dashed containers with distinct header geometry', async () => {
  const api = await load();
  const pack = api.builtInShapePacks.find(entry => entry.id === 'azure-groups');
  assert.ok(pack, 'Azure boundary shapes must ship without an installed icon pack');
  assert.deepEqual(api.validatePack(pack), { ok: true, errors: [] });
  assert.equal(pack.license, 'MIT');
  assert.equal(pack.origin, 'Original LedgerBoard geometry');
  assert.deepEqual(pack.shapes.map(shape => [shape.id, shape.name]), [
    ['subscription', 'Subscription'], ['resource-group', 'Resource group'], ['virtual-network', 'Virtual network'],
    ['subnet', 'Subnet'], ['region', 'Region'], ['availability-zone', 'Availability zone'],
  ]);
  assert.equal(new Set(pack.shapes.map(shape => shape.style.stroke)).size, pack.shapes.length);
  for (const shape of pack.shapes) {
    const ref = `azure-groups.${shape.id}`;
    assert.equal(shape.container, true, `${shape.id} inserts a container`);
    assert.equal(shape.style.dash, 'dashed');
    assert.equal(shape.style.fill, 'none');
    assert.ok(pack.categories.some(category => category.id === shape.category));
    assert.ok(api.searchShapes(`azure ${shape.id}`).includes(ref));
    assert.ok(shape.keywords.length);
    assert.ok(shape.geometry.every(path => !path.icon), 'Azure boundaries must not carry any artwork');
    const geometry = api.shapeGeometry(ref, 320, 180);
    assert.match(geometry.paths[0].d, /^M0 0 H320 V180 H0 Z$/);
    assert.ok(geometry.paths.some(path => path.fill === 'stroke' && path.stroke === 'none'), 'the header has a recolourable solid accent');
    assert.ok(geometry.textBox.y > 0 && geometry.textBox.y + geometry.textBox.height <= 32, 'the label stays in the header');
  }
});

test('AWS groups validate as original, searchable containers with conventional borders and no artwork', async () => {
  const api = await load();
  const pack = api.builtInShapePacks.find(entry => entry.id === 'aws-groups');
  assert.ok(pack, 'AWS groups must ship without an installed icon pack');
  assert.deepEqual(api.validatePack(pack), { ok: true, errors: [] });
  assert.equal(pack.license, 'MIT');
  assert.equal(pack.origin, 'Original LedgerBoard geometry');
  assert.deepEqual(pack.categories, [{ id: 'groups', name: 'Groups' }]);
  assert.deepEqual(pack.shapes.map(shape => [shape.id, shape.name, shape.style.dash]), [
    ['aws-cloud', 'AWS Cloud', 'solid'], ['region', 'Region', 'dashed'], ['availability-zone', 'Availability Zone', 'dashed'],
    ['vpc', 'VPC', 'solid'], ['public-subnet', 'Public subnet', 'solid'], ['private-subnet', 'Private subnet', 'solid'],
    ['security-group', 'Security group', 'dashed'], ['auto-scaling-group', 'Auto Scaling group', 'dashed'],
  ]);
  assert.equal(new Set(pack.shapes.map(shape => shape.style.stroke)).size, 7, 'The cloud and VPC use distinct strokes; region and private subnet share a convention');
  for (const shape of pack.shapes) {
    const ref = `aws-groups.${shape.id}`;
    assert.equal(shape.container, true, `${shape.id} inserts a container`);
    assert.equal(shape.style.fill, 'none');
    assert.ok(api.searchShapes(`aws ${shape.id}`).includes(ref));
    assert.ok(shape.keywords.length);
    assert.ok(shape.geometry.every(path => !path.icon), 'AWS groups must not carry vendor artwork');
    const geometry = api.shapeGeometry(ref, 320, 180);
    assert.match(geometry.paths[0].d, /^M0 0 H320 V180 H0 Z$/);
    assert.ok(geometry.paths.some(path => path.fill === 'stroke' && path.stroke === 'none'), 'the header is a recolourable solid accent');
    assert.ok(geometry.textBox.y >= 0 && geometry.textBox.y + geometry.textBox.height <= 32, 'the label stays in the header');
  }
});

test('every built-in shape produces finite paths, a valid outline, side ports and a text box at any size', async () => {
  const api = await load();
  for (const shape of api.listPacks().flatMap(pack => pack.shapes)) {
    for (const [width, height] of [shape.size, [12, 12], [40, 20], [320, 80], [90, 400]]) {
      const label = `${shape.ref} at ${width}x${height}`;
      const geometry = api.shapeGeometry(shape.ref, width, height);
      assert.ok(Object.isFrozen(geometry) && Object.isFrozen(geometry.paths[0]) && Object.isFrozen(geometry.outline[0]), `${label} is frozen`);
      assert.ok(geometry.paths.length > 0, `${label} has paths`);
      for (const path of geometry.paths) {
        assert.match(path.d, /^[Mm]/, `${label} path starts with a move`);
        assert.ok(numbersIn(path.d).every(Number.isFinite), `${label} path data is finite`);
        assert.ok(['fill', 'stroke', 'none'].includes(path.fill) || /^#[0-9a-f]{6}$/i.test(path.fill), `${label} fill role`);
        if (path.transform) assert.ok(path.transform.scale > 0, `${label} icon scale`);
      }
      const { outline, ports, textBox } = geometry;
      assert.ok(outline.length >= 3 && outline.length <= api.packLimits.outline, `${label} outline size`);
      assert.ok(signedArea(outline) > 0, `${label} outline has a consistent winding and an area`);
      for (const point of outline) assertInside(point, width, height, `${label} outline`);
      assert.deepEqual(ports.slice(0, 4).map(port => port.id), sides, `${label} starts with the side ports`);
      assert.equal(new Set(ports.map(port => port.id)).size, ports.length, `${label} port ids are unique`);
      for (const port of ports) {
        assertInside([port.x, port.y], width, height, `${label} port ${port.id}`);
        assert.ok(Math.abs(Math.hypot(port.dx, port.dy) - 1) < 1e-3, `${label} port ${port.id} has a unit direction`);
      }
      assert.ok(textBox.width >= 0 && textBox.height >= 0, `${label} text box is not negative`);
      assertInside([textBox.x + textBox.width, textBox.y + textBox.height], width, height, `${label} text box`);
    }
  }
});

test('geometry is deterministic, memoised in a bounded cache and frozen', async t => {
  const api = await load();
  const first = api.shapeGeometry('flowchart.document', 160, 80);
  assert.equal(api.shapeGeometry('flowchart.document', 160, 80), first, 'A repeated request is served from the cache');
  assert.equal(Reflect.set(first.paths[0], 'd', 'M0 0'), false, 'Cached geometry cannot be modified');
  for (let size = 1; size <= api.packLimits.cache; size++) api.shapeGeometry('basic.hexagon', size, 50);
  const evicted = api.shapeGeometry('flowchart.document', 160, 80);
  assert.notEqual(evicted, first, 'The least recently used entry is evicted once the cache is full');
  assert.deepEqual(evicted, first, 'Recomputed geometry is identical');
  assert.equal(api.shapeGeometry('basic.hexagon', api.packLimits.cache, 50), api.shapeGeometry('basic.hexagon', api.packLimits.cache, 50));
  assert.equal(api.shapeGeometry('basic.unknown', 10, 10), undefined);
  assert.deepEqual(api.shapeGeometry('rect', -5, Number.NaN).outline, [[0, 0], [0, 0], [0, 0], [0, 0]]);
  assert.deepEqual(api.shapeGeometry('rect', 1e9, 10).ports[1], { id: 'east', x: 200000, y: 5, dx: 1, dy: 0 });
  const input = samplePack();
  const record = register(t, api, input);
  input.shapes[0].name = 'Changed';
  assert.equal(record.shapes[0].name, 'Box', 'Registration copies the pack');
  assert.ok(Object.isFrozen(record) && Object.isFrozen(record.shapes[0].geometry[0].d[0]));
  assert.equal(api.listPacks().at(-1), record);
});

test('shape refs and parameters come from the object kind, shape field, legacy symbol and corner radius', async () => {
  const api = await load();
  assert.equal(api.shapeRef({ kind: 'rect' }), 'rect');
  assert.equal(api.shapeRef({ kind: 'shape', shape: 'flowchart.delay' }), 'flowchart.delay');
  assert.equal(api.shapeRef({ kind: 'shape', shape: 7 }), undefined);
  assert.equal(api.shapeRef({ kind: 'line' }), undefined);
  assert.equal(api.shapeRef({ kind: 'toString' }), undefined);
  assert.equal(api.shapeRef({ kind: 3 }), undefined);
  assert.equal(api.shapeRef(null), undefined);
  assert.equal(api.shapeRef([]), undefined);
  const symbol = id => ({ 'app.ledgerboard.symbol': id });
  assert.equal(api.shapeRef({ kind: 'rect', extensions: symbol('router') }), 'symbols.router');
  assert.equal(api.shapeRef({ kind: 'ellipse', extensions: symbol('router') }), 'ellipse', 'A symbol only applies to its own kind');
  assert.equal(api.shapeRef({ kind: 'rect', extensions: symbol('Not a symbol') }), 'rect');
  assert.equal(api.shapeRef({ kind: 'rect', extensions: symbol('missing') }), 'rect');
  assert.deepEqual(api.shapeParams({ kind: 'rect', style: { cornerRadius: 6 } }), { r: 6 });
  assert.deepEqual(api.shapeParams({ kind: 'roundedRect', box: [0, 0, 40, 20] }), { r: 5 });
  assert.deepEqual(api.shapeParams({ kind: 'roundedRect', box: [0, 0, 400, 200] }), { r: 12 });
  assert.equal(api.shapeParams({ kind: 'roundedRect', style: { cornerRadius: -1 } }), undefined);
  assert.equal(api.shapeParams(undefined), undefined);
  assert.match(api.shapeGeometryOf({ kind: 'roundedRect', box: [9, 9, 40, 20] }).paths[0].d, /^M5 0 H35 A5 5 0 0 1 40 5 /);
  assert.equal(api.shapeGeometryOf({ kind: 'rect' }), undefined);
  assert.equal(api.shapeGeometryOf({ kind: 'line', box: [0, 0, 1, 1] }), undefined);
});

test('the expression language evaluates bounded arithmetic and nothing else', async () => {
  const api = await load();
  const evaluate = api.evaluateShapeExpression;
  assert.equal(evaluate('1 + 2 * 3'), 7);
  assert.equal(evaluate('(1 + 2) * 3 - 4 / 2'), 7);
  assert.equal(evaluate('--w', { w: 5 }), 5);
  assert.equal(evaluate('-w + .5', { w: 2 }), -1.5);
  assert.equal(evaluate('min(w, h, 3)', { w: 8, h: 4 }), 3);
  assert.equal(evaluate('max(w, h)', { w: 8, h: 4 }), 8);
  assert.equal(evaluate('clamp(r, 0, 10)', { r: 15 }), 10);
  assert.equal(evaluate('w / h'), 0, 'A division by zero evaluates to 0, never NaN or Infinity');
  assert.equal(evaluate('w', { w: 'wide' }), 0);
  assert.equal(evaluate('w', null), 0);
  assert.equal(evaluate(12.5), 12.5);
  const rejected = {
    '': /must be a number or an expression/,
    '  ': /must be a number or an expression/,
    'alert(1)': /unknown function "alert"/,
    'hasOwnProperty(1)': /unknown function "hasOwnProperty"/,
    constructor: /unknown name "constructor"/,
    toString: /unknown name "toString"/,
    'w.constructor': /unsupported character "\."/,
    'w[0]': /unsupported character "\["/,
    '"w"': /unsupported character """/,
    __proto__: /unsupported character "_"/,
    'w = 1': /unsupported character "="/,
    'w ** 2': /unexpected "\*"/,
    '1 2': /unexpected "2"/,
    '1e3': /unexpected "e3"/,
    '(1': /expects "\)"/,
    '1 +': /ends unexpectedly/,
    ')': /unexpected "\)"/,
    'min(1)': /calls min with 1 arguments/,
    'clamp(1, 2)': /calls clamp with 2 arguments/,
    'max(1,2,3,4,5,6,7,8,9)': /calls max with 9 arguments/,
    [`${'('.repeat(13)}1${')'.repeat(13)}`]: /nests deeper than 12 levels/,
    [`${'-'.repeat(13)}1`]: /nests deeper than 12 levels/,
    [`${'min(1,'.repeat(13)}1${')'.repeat(13)}`]: /nests deeper than 12 levels/,
    [`${'1+'.repeat(40)}1`]: /more than 80 tokens/,
    ['1'.repeat(161)]: /at most 160 characters/,
  };
  for (const [source, message] of Object.entries(rejected)) assert.throws(() => evaluate(source), message, source);
  assert.throws(() => evaluate(Number.POSITIVE_INFINITY), /finite number/);
  assert.throws(() => evaluate(null), /must be a number or an expression/);
  assert.throws(() => evaluate({ toString: () => 'w' }), /must be a number or an expression/);
});

test('the validator rejects malformed packs with one located message per problem', async () => {
  const api = await load();
  assert.deepEqual(api.validatePack(samplePack()), { ok: true, errors: [] });
  const circular = samplePack();
  circular.self = circular;
  assert.match(errorsOf(api, circular), /^pack: must be JSON-serialisable data$/);
  assert.match(errorsOf(api, { ...samplePack(), big: 1n }), /JSON-serialisable/);
  assert.match(errorsOf(api, undefined), /^pack: must be an object$/);
  assert.match(errorsOf(api, []), /^pack: must be an object$/);
  assert.match(errorsOf(api, samplePack({ description: 'x'.repeat(api.packLimits.bytes) })), /pack: must be at most 4194304 bytes/);
  assert.match(errorsOf(api, samplePack({ description: 'é'.repeat(api.packLimits.bytes / 2) })), /pack: must be at most 4194304 bytes/);
  const pack = errorsOf(api, samplePack({
    format: 2, id: 'Bad', name: ' ', version: 1, license: 'x'.repeat(81), origin: undefined, description: 'x'.repeat(401), script: 'x',
  }));
  for (const message of ['pack: has unknown field "script"', 'format: must be 1', 'id: must match', 'name: must be text',
    'version: must be text', 'license: must be text', 'origin: must be text', 'description: must be text of at most 400']) {
    assert.ok(pack.includes(message), message);
  }
  assert.match(errorsOf(api, samplePack({ categories: [] })), /categories: must be a list of 1 to 32/);
  const categories = errorsOf(api, samplePack({
    categories: [{ id: 'things', name: 'Things' }, 'x', { id: 'things', name: 'Again' }, { id: 'more', name: 'More', icon: 'x' }],
  }));
  assert.match(categories, /categories\[1\]: must have an id and a name/);
  assert.match(categories, /categories\[2\]: repeats category "things"/);
  assert.match(categories, /categories\[3\]: has unknown field "icon"/);
  assert.match(errorsOf(api, samplePack({ shapes: [] })), /^shapes: must be a list of 1 to 2048 shapes$/);
  assert.match(errorsOf(api, samplePack({ shapes: 'box' })), /^shapes: must be a list/);
});

test('the validator rejects malformed shapes, parameters, paths, icons, ports and text boxes', async () => {
  const api = await load();
  const box = samplePack().shapes[0];
  const cases = [
    [{ ...samplePack(), shapes: [box, box] }, 'shapes[1].id: repeats shape "box"'],
    [{ ...samplePack(), shapes: [null] }, 'shapes[0]: must be an object'],
    [withShape({ id: 'Box' }), 'shapes[0].id: must match'],
    [withShape({ name: '' }), 'shapes[0].name: must be text'],
    [withShape({ category: 'other' }), 'shapes[0].category: must name a declared category'],
    [withShape({ keywords: 'square' }), 'shapes[0].keywords: must be at most 24 words'],
    [withShape({ keywords: [''] }), 'shapes[0].keywords: must be at most 24 words'],
    [withShape({ size: [0, 10] }), 'shapes[0].size: must be [width, height] from 1 to 4096'],
    [withShape({ size: [10] }), 'shapes[0].size'],
    [withShape({ resize: 'stretch' }), 'shapes[0].resize: must be free, square or aspect'],
    [withShape({ container: 'yes' }), 'shapes[0].container: must be a boolean'],
    [withShape({ outline: 'circle' }), 'shapes[0].outline: must be path or box'],
    [withShape({ legacyKind: 'line' }), 'shapes[0].legacyKind: must be a classic shape kind'],
    [withShape({ onload: 'x' }), 'shapes[0]: has unknown field "onload"'],
    [withShape({ style: 'red' }), 'shapes[0].style: must be an object'],
    [withShape({ style: { fill: 'red' } }), 'shapes[0].style.fill: must be a #RRGGBB colour'],
    [withShape({ style: { textColor: 'none' } }), 'shapes[0].style.textColor: must be a #RRGGBB colour'],
    [withShape({ style: { dash: 'long' } }), 'shapes[0].style.dash: must be solid, dashed or dotted'],
    [withShape({ style: { textAlign: 'diagonal' } }), 'shapes[0].style.textAlign: must be left, center or right'],
    [withShape({ style: { verticalAlign: 'outside' } }), 'shapes[0].style.verticalAlign: must be top, middle or bottom'],
    [withShape({ style: { font: '#000000' } }), 'shapes[0].style: has unknown field "font"'],
    [withShape({ params: [] }), 'shapes[0].params: must be an object with at most 8 parameters'],
    [withShape({ params: Object.fromEntries(Array.from({ length: 9 }, (_, index) => [`p${index}`, { default: 0, min: 0, max: 1 }])) }), 'at most 8 parameters'],
    [withShape({ params: { w: { default: 0, min: 0, max: 1 } } }), 'shapes[0].params.w: must be a lowercase name other than'],
    [withShape({ params: { r: { default: 5, min: 0, max: 1 } } }), 'shapes[0].params.r: must declare numbers min <= default <= max'],
    [withShape({ params: { r: { default: 0, min: 1, max: 0 } } }), 'shapes[0].params.r: must declare'],
    [withShape({ params: { r: { default: 0, min: 0, max: 1, step: 1 } } }), 'shapes[0].params.r: has unknown field "step"'],
    [withShape({ geometry: [] }), 'shapes[0].geometry: must be a list of 1 to 16 paths'],
    [withShape({ geometry: ['M0 0'] }), 'shapes[0].geometry[0]: must be an object'],
    [withShape({ geometry: [{ d: [['M', 0, 0]], href: 'x' }] }), 'shapes[0].geometry[0]: has unknown field "href"'],
    [withShape({ geometry: [{}] }), 'shapes[0].geometry[0]: must declare exactly one of d or icon'],
    [withShape({ geometry: [{ d: [['M', 0, 0]], icon: { viewBox: [0, 0, 1, 1], d: 'M0 0' } }] }), 'exactly one of d or icon'],
    [withShape({ geometry: [{ d: [['M', 0, 0]], frame: {} }] }), 'shapes[0].geometry[0].frame: applies only to icon and svg paths'],
    [withShape({ geometry: [{ d: 'M0 0' }] }), 'shapes[0].geometry[0].d: must be a list of 1 to 160 commands'],
    [withShape({ geometry: [{ d: [['M', 0, 0], ['X', 1]] }] }), 'shapes[0].geometry[0].d[1]: must start with one of M, L'],
    [withShape({ geometry: [{ d: [['M', 0, 0], 'L'] }] }), 'shapes[0].geometry[0].d[1]: must start with one of'],
    [withShape({ geometry: [{ d: [['L', 0, 0]] }] }), 'shapes[0].geometry[0].d[0]: must be a move (M) command'],
    [withShape({ geometry: [{ d: [['M', 0]] }] }), 'shapes[0].geometry[0].d[0]: M takes 2 arguments'],
    [withShape({ geometry: [{ d: [['M', 0, 0], ['A', 1, 1, 0, 2, 0, 'w', 0]] }] }), 'shapes[0].geometry[0].d[1][4]: arc flags must be 0 or 1'],
    [withShape({ geometry: [{ d: [['M', 0, 'x']] }] }), 'shapes[0].geometry[0].d[0][2]: uses unknown name "x"'],
    [withShape({ geometry: [{ d: [['M', 0, 0]], fill: 'red' }] }), 'shapes[0].geometry[0].fill: must be fill, stroke, none or #RRGGBB'],
    [withShape({ geometry: [{ d: [['M', 0, 0]], stroke: 'url(#x)' }] }), 'shapes[0].geometry[0].stroke: must be'],
    [withShape({ geometry: [{ d: [['M', 0, 0]], strokeWidth: 101 }] }), 'shapes[0].geometry[0].strokeWidth: must be a number from 0 to 100'],
    [withShape({ geometry: [{ d: [['M', 0, 0]], opacity: 2 }] }), 'shapes[0].geometry[0].opacity: must be a number from 0 to 1'],
    [withShape({ geometry: [{ d: [['M', 0, 0]], fillRule: 'inherit' }] }), 'shapes[0].geometry[0].fillRule: must be nonzero or evenodd'],
    [withShape({ geometry: [{ d: [['M', 0, 0]], round: 'yes' }] }), 'shapes[0].geometry[0].round: must be a boolean'],
    [withShape({ geometry: [{ icon: 'M0 0' }] }), 'shapes[0].geometry[0].icon: must declare a viewBox'],
    [withShape({ geometry: [{ icon: { viewBox: [0, 0, 0, 1], d: 'M0 0' } }] }), 'shapes[0].geometry[0].icon: must declare a viewBox'],
    [withShape({ geometry: [{ icon: { viewBox: [0, 0, 1, 1, 1], d: 'M0 0' } }] }), 'icon: must declare a viewBox'],
    [withShape({ geometry: [{ icon: { viewBox: [0, 0, 1], d: 'M0 0' } }] }), 'icon: must declare a viewBox'],
    [withShape({ geometry: [{ icon: { viewBox: [0, 0, 1, 1], d: 'M0 0', style: 'x' } }] }), 'shapes[0].geometry[0].icon: has unknown field "style"'],
    [withShape({ geometry: [{ icon: { viewBox: [0, 0, 1, 1], d: 'M0 0"/><script>' } }] }), 'shapes[0].geometry[0].icon.d: must be SVG path data'],
    [withShape({ geometry: [{ icon: { viewBox: [0, 0, 1, 1], d: `M${'0'.repeat(16384)}` } }] }), 'icon.d: must be SVG path data of at most 16384'],
    [withShape({ geometry: [{ icon: { viewBox: [0, 0, 1, 1], d: 'M0 0' }, frame: { x: 0 } }] }), 'shapes[0].geometry[0].frame.y: must be a number or an expression'],
    [withShape({ ports: {} }), 'shapes[0].ports: must be a list of at most 32 ports'],
    [withShape({ ports: Array.from({ length: 33 }, (_, index) => ({ id: `p${index}`, x: 0, y: 0, dir: 'north' })) }), 'at most 32 ports'],
    [withShape({ ports: [null] }), 'shapes[0].ports[0]: must be an object'],
    [withShape({ ports: [{ id: 'center', x: 0, y: 0, dir: 'north' }] }), 'shapes[0].ports[0].id: must be a lowercase port id other than center or auto'],
    [withShape({ ports: [{ id: 'a', x: 0, y: 0, dir: 'north' }, { id: 'a', x: 0, y: 0, dir: 'north' }] }), 'shapes[0].ports[1].id: repeats port "a"'],
    [withShape({ ports: [{ id: 'a', x: 0, y: 0, dir: 'up' }] }), 'shapes[0].ports[0].dir: must be north, east, south, west or a non-zero [dx, dy]'],
    [withShape({ ports: [{ id: 'a', x: 0, y: 0, dir: [0, 0] }] }), 'shapes[0].ports[0].dir'],
    [withShape({ ports: [{ id: 'a', x: 0, y: 0, dir: [2, 0] }] }), 'shapes[0].ports[0].dir'],
    [withShape({ ports: [{ id: 'a', x: 0, y: 0 }] }), 'shapes[0].ports[0].dir: must be north'],
    [withShape({ ports: [{ id: 'a', x: 'q', y: 0, dir: 'east', side: 1 }] }), 'shapes[0].ports[0].x: uses unknown name "q"'],
    [withShape({ ports: [{ id: 'a', x: 0, y: 0, dir: 'east', side: 1 }] }), 'shapes[0].ports[0]: has unknown field "side"'],
    [withShape({ textBox: [0, 0, 1, 1] }), 'shapes[0].textBox: must be an object with x, y, width and height'],
    [withShape({ textBox: { x: 0, y: 0, width: 'w', height: 'h', z: 1 } }), 'shapes[0].textBox: has unknown field "z"'],
    [withShape({ textBox: { x: 0, y: 0, width: 'w', height: 'h/0)' } }), 'shapes[0].textBox.height: has an unexpected ")"'],
  ];
  for (const [input, message] of cases) assert.ok(errorsOf(api, input).includes(message), `${message}\n${errorsOf(api, input)}`);
  assert.deepEqual(api.validatePack(withShape({ container: true })), { ok: true, errors: [] });
  assert.deepEqual(api.validatePack(withShape({ container: false })), { ok: true, errors: [] });
  assert.deepEqual(api.validatePack(withShape({ geometry: [{ d: [['M', 0, 0]], fillRule: 'evenodd' }] })), { ok: true, errors: [] });
  const icon = { viewBox: [0, 0, 1, 1], d: `M${'0'.repeat(16000)}` };
  const heavy = samplePack({
    shapes: Array.from({ length: 66 }, (_, index) => ({ ...box, id: `i${index}`, geometry: [{ icon }] })),
  });
  assert.match(errorsOf(api, heavy), /^shapes: icon paths must total at most 1048576 characters$/m);
});

test('registration refuses invalid and duplicate packs and unregistering removes every shape', async t => {
  const api = await load();
  assert.throws(() => api.registerPack(samplePack({ id: 'x'.repeat(40) })), /^Error: Invalid shape pack "x{32}": id: must match/);
  assert.throws(() => api.registerPack({}), /^Error: Invalid shape pack pack: pack: has|^Error: Invalid shape pack pack: format/);
  const many = samplePack({ format: 0, name: '', version: '', license: '', origin: '', description: '', categories: [] });
  assert.throws(() => api.registerPack(many), /: format: must be 1; .*; and 3 more$/);
  register(t, api, samplePack());
  assert.throws(() => api.registerPack(samplePack()), /Shape pack "sample" is already registered/);
  assert.throws(() => api.registerPack(api.builtInShapePacks[0]), /Shape pack "basic" is already registered/);
  const before = api.shapeGeometry('flowchart.delay', 120, 60);
  assert.equal(api.unregisterPack('flowchart'), true);
  assert.equal(api.unregisterPack('flowchart'), false);
  assert.equal(api.resolveShape('flowchart.delay'), undefined);
  assert.equal(api.shapeGeometry('flowchart.delay', 120, 60), undefined);
  assert.deepEqual(api.searchShapes('delay').filter(ref => ref.startsWith('flowchart.')), []);
  api.registerPack(api.builtInShapePacks.find(pack => pack.id === 'flowchart'));
  assert.deepEqual(api.shapeGeometry('flowchart.delay', 120, 60), before);
  assert.equal(api.listPacks().at(-1).id, 'flowchart', 'A re-registered pack moves to the end');
  assert.equal(api.unregisterPack(undefined), false);
});

test('pack geometry scales icons uniformly, clamps parameters and resolves explicit ports', async t => {
  const api = await load();
  register(t, api, samplePack({
    id: 'geo',
    shapes: [
      {
        id: 'tab', name: 'Tab', category: 'things', size: [80, 40],
        params: { r: { default: 4, min: 0, max: 20 } },
        geometry: [{ d: [['M', 'r', 0], ['H', 'w'], ['V', 'h'], ['H', 0], ['V', 'r'], ['Z']], fill: '#ff0000', strokeWidth: 2, opacity: 0.5 }],
        ports: [{ id: 'north', x: 'w/4', y: 0, dir: 'north' }, { id: 'tail', x: 'w', y: 'h', dir: [1, 1] }],
        textBox: { x: -10, y: 'h', width: '2*w', height: 'h' },
      },
      {
        id: 'glyph', name: 'Glyph', category: 'things', size: [100, 100],
        geometry: [{ icon: { viewBox: [10, 0, 24, 12], d: 'M10 0h24v12H10z' }, stroke: 'none', round: false }],
      },
      {
        id: 'framed', name: 'Framed', category: 'things', size: [100, 100],
        geometry: [
          { d: [['M', 0, 0], ['H', 'w'], ['V', 'h'], ['H', 0], ['Z']] },
          { icon: { viewBox: [0, 0, 20, 20], d: 'M0 0h20v20H0z' }, frame: { x: 'w-30', y: 10, width: 20, height: 40 } },
        ],
      },
    ],
  }));
  const tab = api.shapeGeometry('geo.tab', 80, 40, { r: 100 });
  assert.equal(tab.paths[0].d, 'M20 0 H80 V40 H0 V20 Z', 'A parameter is clamped to its maximum');
  assert.deepEqual({ ...tab.paths[0], d: undefined }, { d: undefined, fill: '#ff0000', stroke: 'stroke', strokeWidth: 2, opacity: 0.5 });
  assert.equal(api.shapeGeometry('geo.tab', 80, 40, { r: Number.NaN }).paths[0].d, 'M4 0 H80 V40 H0 V4 Z', 'A non-finite parameter uses the default');
  assert.equal(api.shapeGeometry('geo.tab', 80, 40, { r: '9' }).paths[0].d, 'M4 0 H80 V40 H0 V4 Z');
  assert.equal(api.shapeGeometry('geo.tab', 80, 40, []).paths[0].d, 'M4 0 H80 V40 H0 V4 Z');
  assert.deepEqual(tab.ports, [
    { id: 'north', x: 20, y: 0, dx: 0, dy: -1 },
    { id: 'east', x: 80, y: 20, dx: 1, dy: 0 },
    { id: 'south', x: 40, y: 40, dx: 0, dy: 1 },
    { id: 'west', x: 0, y: 20, dx: -1, dy: 0 },
    { id: 'tail', x: 80, y: 40, dx: 0.7071, dy: 0.7071 },
  ]);
  assert.deepEqual(tab.textBox, { x: 0, y: 40, width: 80, height: 0 }, 'The text box is clamped into the shape box');
  const glyph = api.shapeGeometry('geo.glyph', 100, 100);
  assert.deepEqual(glyph.paths[0], { d: 'M10 0h24v12H10z', fill: 'fill', stroke: 'none', transform: { x: -41.67, y: 25, scale: 4.1667 } });
  assert.deepEqual(glyph.outline, [[0, 0], [100, 0], [100, 100], [0, 100]], 'Icon-only shapes hit-test as their box');
  const framed = api.shapeGeometry('geo.framed', 100, 100);
  assert.deepEqual(framed.paths[1].transform, { x: 70, y: 20, scale: 1 });
  assert.deepEqual(api.shapeGeometry('geo.glyph', 0, 0).paths[0].transform, { x: 0, y: 0, scale: 0 });
});

test('outlines follow curves and arcs, simplify to the limit and fall back to the box', async t => {
  const api = await load();
  const star = [['M', 50, 0]];
  for (let index = 1; index < 100; index++) {
    const angle = index * Math.PI / 50;
    const radius = index % 2 ? 30 : 50;
    star.push(['L', Math.round(50 + radius * Math.sin(angle)), Math.round(50 - radius * Math.cos(angle))]);
  }
  star.push(['Z']);
  register(t, api, samplePack({
    id: 'curves',
    shapes: [
      {
        id: 'blob', name: 'Blob', category: 'things', size: [100, 60],
        geometry: [{ d: [['M', 0, 'h/2'], ['C', 0, 0, 'w', 0, 'w', 'h/2'], ['Q', 'w/2', 'h', 0, 'h/2'], ['Z']] }],
      },
      {
        id: 'arcs', name: 'Arcs', category: 'things', size: [100, 60],
        geometry: [{ d: [['M', 0, 0], ['A', 0, 10, 0, 0, 1, 'w', 0], ['A', 5, 5, 0, 0, 1, 'w', 0], ['A', 1, 1, 0, 0, 1, 'w', 'h'],
          ['A', 'w/2', 'h/2', 0, 1, 1, 0, 'h'], ['Z']] }],
      },
      { id: 'star', name: 'Star', category: 'things', size: [100, 100], geometry: [{ d: star }] },
      { id: 'stroke', name: 'Stroke', category: 'things', size: [100, 20], geometry: [{ d: [['M', 0, 'h/2'], ['L', 'w', 'h/2']] }] },
      { id: 'corner', name: 'Corner', category: 'things', size: [90, 90], geometry: [{ d: [['M', 0, 0], ['L', 'w/3', 0], ['L', 0, 'h/3'], ['Z']] }] },
      {
        id: 'reversed', name: 'Reversed', category: 'things', size: [40, 40], outline: 'path',
        geometry: [{ d: [['M', 0, 0], ['V', 'h'], ['H', 'w'], ['V', 0], ['Z']] }],
      },
      { id: 'boxed', name: 'Boxed', category: 'things', size: [40, 40], outline: 'box', geometry: [{ d: [['M', 0, 0], ['L', 'w', 'h']] }] },
    ],
  }));
  const blob = api.shapeGeometry('curves.blob', 100, 60);
  assert.equal(blob.paths[0].d, 'M0 30 C0 0 100 0 100 30 Q50 60 0 30 Z');
  assert.ok(blob.outline.length > 12, 'A cubic and a quadratic curve are flattened into many points');
  assert.ok(blob.outline.every(([, y]) => y <= 45.01), 'The quadratic bulge reaches only half way down');
  const arcs = api.shapeGeometry('curves.arcs', 100, 60);
  assert.equal(arcs.paths[0].d, 'M0 0 L100 0 A1 1 0 0 1 100 60 A50 30 0 1 1 0 60 Z', 'Zero-radius arcs become lines and no-op arcs vanish');
  assert.ok(arcs.outline.some(([x]) => x > 125), 'Radii too small for their chord are scaled up as SVG draws them');
  assert.ok(arcs.outline.some(([, y]) => y > 85), 'A clockwise arc sweeps below its chord');
  const outline = api.shapeGeometry('curves.star', 100, 100).outline;
  assert.equal(outline.length, api.packLimits.outline, 'A 100-point outline is simplified to the limit');
  assert.ok(outline.some(([x, y]) => x === 50 && y === 0), 'The sharpest points survive simplification');
  assert.deepEqual(api.shapeGeometry('curves.stroke', 100, 20).outline, [[0, 0], [100, 0], [100, 20], [0, 20]]);
  const corner = api.shapeGeometry('curves.corner', 90, 90);
  assert.deepEqual(corner.ports.slice(0, 4).map(({ x, y }) => [x, y]), [[30, 0], [30, 0], [0, 30], [0, 30]],
    'A port whose ray misses the outline snaps to its nearest outline point');
  const reversed = api.shapeGeometry('curves.reversed', 40, 40).outline;
  assert.deepEqual(reversed, [[40, 0], [40, 40], [0, 40], [0, 0]]);
  assert.ok(signedArea(reversed) > 0, 'An anticlockwise path yields an outline with the same winding as the others');
  assert.deepEqual(api.shapeGeometry('curves.boxed', 40, 40).outline, [[0, 0], [40, 0], [40, 40], [0, 40]]);
});

test('path data flattens into subpaths and ignores malformed commands', async () => {
  const api = await load();
  assert.deepEqual(api.flattenPathData('M0 0 L10 0 H20 V10 Z L5 5 M30 30 L31 31 Lx 1 L1 L40,40'), [
    [[0, 0], [10, 0], [20, 0], [20, 10]],
    [[0, 0], [5, 5]],
    [[30, 30], [31, 31], [40, 40]],
  ]);
  assert.deepEqual(api.flattenPathData('L4 4'), [[[0, 0], [4, 4]]]);
  const [arc] = api.flattenPathData('M0 0 A10 10 0 0 1 20 0');
  assert.deepEqual(arc.at(-1), [20, 0]);
  assert.ok(arc.length >= 3 && arc.every(([, y]) => y <= 1e-9), 'A clockwise arc bulges upwards in screen space');
  assert.deepEqual(api.flattenPathData('M0 0 A0 4 0 0 1 9 9'), [[[0, 0], [9, 9]]]);
  assert.deepEqual(api.flattenPathData('M0 0 A3 3 0 0 1 0 0'), [[[0, 0]]]);
  const [rotated] = api.flattenPathData('M0 0 A1 2 30 0 0 10 0');
  assert.deepEqual(rotated.at(-1), [10, 0], 'Radii that are too small are scaled up to reach the end point');
  assert.deepEqual(api.flattenPathData(undefined), []);
});

test('search ranks exact names, prefixes, words, keywords and substrings, and honours limits', async t => {
  const api = await load();
  const shape = (id, name, keywords) => ({ id, name, category: 'gizmos', ...(keywords && { keywords }), size: [10, 10], geometry: [{ d: [['M', 0, 0], ['H', 'w'], ['V', 'h'], ['Z']] }] });
  register(t, api, samplePack({
    id: 'rank',
    name: 'Ranked pack',
    categories: [{ id: 'gizmos', name: 'Gizmos' }],
    shapes: [
      shape('ks', 'Keysub', ['megawidget']),
      shape('sub', 'Subwidgetx'),
      shape('kp', 'Keyprefix', ['widgetry']),
      shape('kw', 'Keyword', ['widget']),
      shape('big', 'Big widget'),
      shape('widgets-box', 'Widgets box'),
      shape('widget', 'Widget'),
      shape('plain', 'Plain'),
    ],
  }));
  const ranked = query => api.searchShapes(query).filter(ref => ref.startsWith('rank.'));
  assert.deepEqual(ranked('widget'), ['rank.widget', 'rank.widgets-box', 'rank.big', 'rank.kw', 'rank.kp', 'rank.sub', 'rank.ks']);
  assert.deepEqual(ranked('  WIDGET  box '), ['rank.widgets-box']);
  assert.deepEqual(ranked('gizmos'), ['rank.ks', 'rank.sub', 'rank.kp', 'rank.kw', 'rank.big', 'rank.widgets-box', 'rank.widget', 'rank.plain']);
  assert.deepEqual(ranked('ranked plain'), ['rank.plain']);
  const total = api.listPacks().reduce((count, pack) => count + pack.shapes.length, 0);
  assert.equal(api.searchShapes('').length, total, 'An empty query lists every shape');
  assert.equal(api.searchShapes(null).length, total);
  const database = api.listPacks().find(pack => pack.shapes.some(shape => shape.id === 'database'));
  assert.deepEqual(api.searchShapes('database', { limit: 1 }), [`${database.id}.database`]);
  assert.deepEqual(api.searchShapes('rect').slice(0, 2), ['rect', 'roundedRect']);
  assert.deepEqual(api.searchShapes('arrow left').slice(0, 1), ['basic.arrow-left']);
  assert.deepEqual(api.searchShapes('widget', { limit: -1 }), []);
  assert.deepEqual(api.searchShapes('no-such-shape-anywhere'), []);
  assert.deepEqual(api.searchShapes(`${'x'.repeat(300)} widget`), [], 'An overlong query is truncated before matching');
});
