const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const modules = Promise.all([
  import('../../src/webview/diagram-codec.mjs'),
  import('../../src/webview/diagram-render.mjs'),
  import('../../src/webview/diagram-packs.mjs'),
  import('../../src/webview/diagram-pack-basic.mjs'),
  import('../../src/webview/diagram-routing.mjs'),
  import('../../src/webview/diagram-geometry.mjs'),
  import('../../src/webview/diagram-examples.mjs'),
]);

async function load() {
  const [codec, render, packs, , routing, geometry, examples] = await modules;
  const sandbox = { LedgerBoardDiagram: { ...codec, ...render, ...packs, ...routing, ...geometry, ...examples } };
  sandbox.window = sandbox;
  const filename = path.join(__dirname, '../../src/webview/diagram-links.js');
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), sandbox, { filename });
  return { ...sandbox.LedgerBoardDiagramLinks, ...codec, ...examples, renderPage: render.renderPage };
}

function service([x, y], text = '', shape = 'server') {
  return { kind: 'shape', shape: `services.${shape}`, box: [x, y, 112, 104], ...(text ? { text } : {}) };
}

function drawing(objects) {
  return { version: 2, id: 'small', title: 'Small drawing', tickets: [], pages: {
    p1: { name: 'Page 1', objects, order: Object.keys(objects) },
  }, pageOrder: ['p1'] };
}

function node(records, id) {
  return records.find((record) => record.attrs?.['data-object-id'] === id);
}

function all(record, tag) {
  return [record, ...(record.children ?? []).flatMap((child) => all(child, tag))].filter((item) => item.tag === tag);
}

function iconFactor(record) {
  const icon = all(record, 'path').find((item) => item.attrs?.transform);
  assert.ok(icon, 'a service icon must be drawn');
  const match = icon.attrs.transform.match(/^translate\([^)]*\) scale\(([\d.]+)\) translate/);
  return match ? Number(match[1]) : 1;
}

function pictureLabel(records, id) {
  return all(node(records, id), 'text').flatMap((record) => record.children.map((child) => child.text)).join(' ');
}

test('landing links never replace the project request or invalidate its icon fragments', () => {
  const filename = path.join(__dirname, '../../src/webview/diagram-links.js');
  const sent = [];
  let invalidated = 0;
  const sandbox = { LedgerBoardDiagram: { invalidateProjectIconFragments: () => invalidated++ },
    requestAnimationFrame: () => 0, setTimeout, clearTimeout };
  sandbox.window = sandbox;
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), sandbox, { filename });
  const live = sandbox.LedgerBoardDiagramLinks.create({ post: message => sent.push(message) });
  live.start('project');
  const landing = sandbox.LedgerBoardDiagramLinks.create({ post() {}, landing: true });
  landing.start('landing', { sample: true });
  assert.equal(sandbox.LedgerBoardDiagramLinksProject, 'project');
  assert.equal(invalidated, 1);
  const pending = sandbox.LedgerBoardDiagramLinksRequest('diagramPackList', { boardOnly: true });
  assert.equal(sent[0].type, 'diagramPackList');
  live.handle({ type: 'diagramResult', requestId: sent[0].requestId, ok: true });
  return pending;
});

test('project icon changes notify the gallery without letting landing pages invalidate it', () => {
  const filename = path.join(__dirname, '../../src/webview/diagram-links.js');
  const events = [];
  let invalidated = 0;
  const sandbox = {
    Event: globalThis.Event, document: { dispatchEvent: (event) => events.push(event.type) },
    LedgerBoardDiagram: { invalidateProjectIconFragments: () => invalidated++ },
    requestAnimationFrame: () => 0, setTimeout, clearTimeout,
  };
  sandbox.window = sandbox;
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), sandbox, { filename });
  const live = sandbox.LedgerBoardDiagramLinks.create({ post() {} });
  live.start('project');
  assert.deepEqual(events, ['diagram-icons-changed']);
  assert.equal(invalidated, 1);
  live.start('project');
  assert.deepEqual(events, ['diagram-icons-changed']);
  const landing = sandbox.LedgerBoardDiagramLinks.create({ post() {}, landing: true });
  landing.invalidatePictures();
  assert.deepEqual(events, ['diagram-icons-changed']);
  live.handle({ type: 'diagramTreeChanged' });
  live.invalidatePictures();
  assert.deepEqual(events, ['diagram-icons-changed', 'diagram-icons-changed', 'diagram-icons-changed']);
  assert.equal(invalidated, 3);
});

test('the small Swimlanes picture keeps its lane names and short decisions', async () => {
  const api = await load();
  const source = api.writeDiagram(api.exampleDiagram('swimlanes'));
  for (const dark of [false, true]) {
    const picture = api.describeThumbnail(source, dark);
    for (const [id, text] of [['customer', 'Customer'], ['support', 'Support'], ['finance', 'Finance'],
      ['intime-explain', 'No'], ['intime-pay', 'Yes']]) assert.equal(pictureLabel(picture.records, id), text, `${id} stays readable`);
  }
});

test('small pictures keep a visible service label clear of its icon', async () => {
  const api = await load();
  const objects = {
    subnet: { kind: 'roundedRect', box: [0, 0, 230, 200], text: 'Subnet',
      style: { fill: 'none', stroke: '#6aa8e6', fontSize: 13, textAlign: 'left', verticalAlign: 'top' } },
    first: service([20, 40], 'API\nContainer Apps'),
    second: service([104, 40], 'Store\nDatabase', 'database'),
  };
  const source = api.writeDiagram(drawing(objects));
  for (const dark of [false, true]) {
    const description = api.describeThumbnail(source, dark);
    assert.equal(description.kind, 'drawing');
    for (const [id, lines] of [['first', ['API', 'Container Apps']], ['second', ['Store', 'Database']]]) {
      const object = node(description.records, id);
      assert.deepEqual(all(object, 'text').flatMap((item) => item.children.map((child) => child.text)), lines);
      assert.equal(iconFactor(object), 1, `${id}'s visible label must not be covered`);
      if (dark) {
        const tile = all(object, 'rect').find((item) => item.attrs?.['data-icon-tile']);
        assert.ok(tile);
        const label = all(object, 'text')[0];
        assert.ok(Number(tile.attrs.y) + Number(tile.attrs.height) <= Number(label.attrs.y) - Number(label.attrs['font-size']) / 2);
      }
    }
  }
});

test('small pictures enlarge icons only when their labels are absent, leaving room for nearby icons', async () => {
  const api = await load();
  const objects = {
    first: service([0, 0]),
    second: service([84, 0], '', 'database'),
    third: service([400, 0], '', 'storage'),
  };
  const description = api.describeThumbnail(api.writeDiagram(drawing(objects)), false);
  assert.equal(description.kind, 'drawing');
  assert.equal(iconFactor(node(description.records, 'first')), 1.05);
  assert.equal(iconFactor(node(description.records, 'second')), 1.05);
  assert.equal(iconFactor(node(description.records, 'third')), 1.4);
  assert.ok(64 * iconFactor(node(description.records, 'first')) <= 0.8 * 84);

  const close = api.describeThumbnail(api.writeDiagram(drawing({
    first: service([0, 0]), second: service([60, 0], '', 'database'),
  })), false);
  assert.equal(iconFactor(node(close.records, 'first')), 1, 'an icon never shrinks below normal');
  assert.equal(iconFactor(node(close.records, 'second')), 1);

  const mixed = api.describeThumbnail(api.writeDiagram(drawing({
    first: service([0, 0]), second: service([84, 0], 'Visible', 'database'),
  })), false);
  assert.equal(iconFactor(node(mixed.records, 'first')), 1.05, 'a visible neighboring icon still limits enlargement');
  assert.equal(iconFactor(node(mixed.records, 'second')), 1);

  const hidden = api.describeThumbnail(api.writeDiagram(drawing({
    first: service([0, 0], 'API'), second: service([84, 0], 'Store', 'database'),
    distant: { kind: 'rect', box: [1000, 0, 50, 50] },
  })), false);
  assert.equal(all(node(hidden.records, 'first'), 'text').length, 0, 'the small label is left out');
  assert.equal(all(node(hidden.records, 'second'), 'text').length, 0);
  assert.equal(iconFactor(node(hidden.records, 'first')), 1.05);
  assert.equal(iconFactor(node(hidden.records, 'second')), 1.05);
});

test('small pictures leave explicitly zero outlines and connector strokes at zero', async () => {
  const api = await load();
  const objects = {
    a: { kind: 'rect', box: [0, 0, 100, 50], style: { fill: 'none', stroke: '#17202a', strokeWidth: 0 } },
    b: { kind: 'roundedRect', box: [150, 0, 100, 50], style: { fill: 'none', stroke: '#17202a', strokeWidth: 0 } },
    c: { kind: 'rect', box: [300, 0, 100, 50], style: { fill: 'none', stroke: '#17202a', strokeWidth: 1 } },
    zero: { kind: 'arrow', from: ['a', 'east'], to: ['b', 'west'], style: { stroke: '#17202a', strokeWidth: 0, arrowEnd: 'arrow' } },
    visible: { kind: 'line', from: ['b', 'east'], to: ['c', 'west'], style: { stroke: '#17202a', strokeWidth: 1 } },
  };
  const description = api.describeThumbnail(api.writeDiagram(drawing(objects)), false);
  assert.equal(description.kind, 'drawing');
  for (const [id, tag] of [['a', 'rect'], ['b', 'rect'], ['zero', 'polyline']]) {
    const strokes = all(node(description.records, id), tag).filter((item) => item.attrs?.stroke === '#17202a');
    assert.ok(strokes.length, `${id} has a painted outline`);
    for (const stroke of strokes) {
      assert.equal(stroke.attrs['stroke-width'], '0', `${id} keeps the authored zero`);
      assert.equal(stroke.attrs['vector-effect'], undefined, `${id} keeps its authored stroke`);
    }
  }
  assert.equal(all(node(description.records, 'c'), 'rect')[0].attrs['vector-effect'], 'non-scaling-stroke');
  assert.equal(all(node(description.records, 'visible'), 'polyline')[0].attrs['vector-effect'], 'non-scaling-stroke');
});

test('compact service pictures keep connector lines and arrow tips at enlarged icon edges', async () => {
  const api = await load();
  const objects = {
    first: service([0, 0]),
    second: service([400, 0], '', 'database'),
    link: { kind: 'arrow', from: ['first', 'east'], to: ['second', 'west'],
      style: { stroke: '#17202a', strokeWidth: 1, arrowStart: 'arrow', arrowEnd: 'triangle' } },
  };
  const source = api.writeDiagram(drawing(objects));
  const small = api.describeThumbnail(source, false);
  const full = api.decorateIcons(api.renderPage(drawing(objects).pages.p1, { version: 2 }), drawing(objects).pages.p1);
  assert.equal(iconFactor(node(small.records, 'first')), 1.4);
  assert.equal(iconFactor(node(small.records, 'second')), 1.4);
  const line = all(node(small.records, 'link'), 'polyline')[0];
  const [start, end] = line.attrs.points.split(' ').map((point) => point.split(',').map(Number));
  const heads = all(node(small.records, 'link'), 'polyline').slice(1);
  const triangle = all(node(small.records, 'link'), 'polygon')[0];
  const tip = triangle.attrs.points.split(' ')[0].split(',').map(Number);
  assert.deepEqual(start, [100.8, 32], 'the line leaves the enlarged east icon edge');
  assert.deepEqual(end, [405.2, 32], 'the triangle setback does not put the line inside the icon');
  assert.deepEqual(heads[0].attrs.points.split(' ')[1].split(',').map(Number), [100.8, 32]);
  assert.deepEqual(tip, [411.2, 32]);
  assert.deepEqual(node(full, 'link').children[0].attrs.points.split(' ')[0].split(',').map(Number), [92, 32], 'full-size picture rendering is not changed');
});

test('pictures retain authored non-service labels and protect connector labels from their lines', async () => {
  const api = await load();
  const objects = {
    first: { kind: 'rect', box: [0, 0, 120, 60], text: 'Keep me', style: { fontSize: 24 } },
    second: { kind: 'rect', box: [1000, 0, 120, 60], text: 'Also keep me', style: { fontSize: 24 } },
    link: { kind: 'arrow', from: ['first', 'east'], to: ['second', 'west'], text: 'Route', style: { arrowEnd: 'arrow', fontSize: 24 } },
  };
  const picture = api.describeThumbnail(api.writeDiagram(drawing(objects)), false);
  assert.deepEqual(all(node(picture.records, 'first'), 'text').flatMap((record) => record.children.map((child) => child.text)), ['Keep me']);
  assert.deepEqual(all(node(picture.records, 'second'), 'text').flatMap((record) => record.children.map((child) => child.text)), ['Also', 'keep me']);
  assert.deepEqual(all(node(picture.records, 'link'), 'text').flatMap((record) => record.children.map((child) => child.text)), ['Route']);
  assert.equal(all(node(picture.records, 'link'), 'rect').find((record) => record.attrs?.['data-label-halo'])?.attrs.fill, 'var(--diagram-picture-paper, var(--lilac-3))');
});

test('cloud boundary and connected line labels use the same threshold in copies and edits', async () => {
  const api = await load();
  const document = api.exampleDiagram('company-network');
  const group = Object.entries(document.pages.p1.objects).find(([, object]) => object.shape === 'cloud-boundaries.azure-virtual-network')[0];
  const edge = Object.entries(document.pages.p1.objects).find(([, object]) => object.text === 'peering')[0];
  assert.ok(group && edge);
  const reference = api.describeThumbnail(api.writeDiagram(document), false);
  assert.equal(all(node(reference.records, group), 'text').length, 0);
  assert.equal(all(node(reference.records, edge), 'text').length, 0);
  assert.equal(all(node(reference.records, edge), 'rect').find((record) => record.attrs?.['data-label-halo']), undefined);
  const edited = structuredClone(document);
  edited.id = 'fresh-copy';
  edited.pages.p1.objects[group].text = 'My custom boundary';
  edited.pages.p1.objects[edge].text = 'My custom route';
  const custom = api.describeThumbnail(api.writeDiagram(edited), false);
  assert.equal(pictureLabel(custom.records, group), '');
  assert.equal(pictureLabel(custom.records, edge), '');
  assert.equal(all(node(custom.records, edge), 'rect').find((record) => record.attrs?.['data-label-halo']), undefined);
  const copied = structuredClone(document);
  copied.id = 'fresh-copy';
  const unchanged = api.describeThumbnail(api.writeDiagram(copied), false);
  assert.equal(all(node(unchanged.records, group), 'text').length, 0);
  assert.equal(all(node(unchanged.records, edge), 'text').length, 0);
});

test('cloud hosting pictures omit tiny boundary and connected line labels after a disk read or a moved icon', async () => {
  const api = await load();
  for (const [id, boundary, network] of [
    ['hosting-on-azure', 'rg-website-prod', 'VNet 10.20.0.0/16'],
    ['hosting-on-aws', 'AWS Cloud', 'VPC 10.20.0.0/16'],
    ['hosting-on-gcp', 'Project: website-prod', 'Region europe-west1'],
  ]) {
    const document = api.exampleDiagram(id);
    const copy = structuredClone(document);
    copy.id = 'fresh-copy';
    const source = api.writeDiagram(copy);
    const picture = api.describeThumbnail(source, false);
    for (const label of [boundary, network, 'copies']) {
      const object = Object.entries(copy.pages.p1.objects).find(([, value]) => value.text === label);
      assert.ok(object, `${id} has ${label}`);
      const record = node(picture.records, object[0]);
      assert.equal(all(record, 'text').length, 0, `${id} hides tiny ${label} in a copy`);
      if (label === 'copies') assert.equal(all(record, 'rect').find((item) => item.attrs?.['data-label-halo']), undefined);
    }
    const changed = api.readDiagram(source).document;
    changed.pages.p1.objects.all.text = 'My own boundary';
    const custom = api.describeThumbnail(api.writeDiagram(changed), false);
    assert.equal(pictureLabel(custom.records, 'all'), '');
    if (id === 'hosting-on-azure') {
      changed.pages.p1.objects.edge.box[0] += 15;
      changed.pages.p1.objects.edge.box[1] += 10;
      const moved = api.describeThumbnail(api.writeDiagram(changed), false);
      assert.equal(pictureLabel(moved.records, 'all'), '');
      assert.equal(pictureLabel(moved.records, 'net'), '');
      const copies = Object.entries(changed.pages.p1.objects).find(([, object]) => object.text === 'copies')[0];
      assert.equal(pictureLabel(moved.records, copies), '');
      assert.equal(all(node(moved.records, copies), 'rect').find((record) => record.attrs?.['data-label-halo']), undefined);
      assert.ok(all(node(moved.records, 'edge'), 'path').some((record) => record.attrs?.transform));
    }
  }
});

test('every drawing uses 4 px for ordinary words, 5 for service names and 7 for boundaries and their connected lines', async () => {
  const api = await load();
  const extent = { kind: 'rect', box: [0, 0, 1000, 200], style: { fill: 'none', stroke: 'none' } };
  const subject = (kind, fontSize) => {
    if (kind === 'service') return { ...service([100, 20], 'Service'), style: { fontSize } };
    if (kind === 'boundary') {
      return { kind: 'shape', shape: 'cloud-boundaries.aws-vpc', box: [100, 10, 240, 100],
        text: 'Boundary', style: { fontSize } };
    }
    if (kind === 'legacy') {
      return { kind: 'shape', shape: 'azure-groups.resource-group', box: [100, 10, 240, 100],
        text: 'Boundary', style: { fontSize } };
    }
    return { kind: 'diamond', box: [100, 20, 160, 70], text: 'Yes', style: { fontSize } };
  };
  const picture = (objects) => api.describeThumbnail(api.writeDiagram(drawing({ extent, ...objects })), false);
  for (const [fontSize, ordinary, serviceLabel, boundary] of [[19, false, false, false], [20, true, false, false],
    [23, true, false, false], [24, true, true, false], [33, true, true, false], [34, true, true, true]]) {
    for (const [kind, expected] of [['ordinary', ordinary], ['service', serviceLabel], ['boundary', boundary], ['legacy', boundary]]) {
      const records = picture({ subject: subject(kind, fontSize) }).records;
      assert.equal(Boolean(pictureLabel(records, 'subject')), expected, `${kind} at ${fontSize} units`);
    }
    for (const [kind, end, expected] of [['ordinary', ['subject', 'east'], ordinary], ['service', ['subject', 'east'], boundary],
      ['boundary', ['subject', 'east'], boundary], ['service', [150, 50], boundary], ['boundary', [100, 60], boundary]]) {
      const objects = { subject: subject(kind, 14), other: { kind: 'rect', box: [850, 20, 80, 50] },
        route: { kind: 'arrow', from: end, to: ['other', 'west'], text: 'Label', style: { fontSize, routing: 'straight' } } };
      const records = picture(objects).records;
      assert.equal(Boolean(pictureLabel(records, 'route')), expected, `${kind} connector at ${fontSize} units (${end})`);
      assert.equal(Boolean(all(node(records, 'route'), 'rect').find((record) => record.attrs?.['data-label-halo'])), expected);
    }
  }
});

test('160 boxes in an own drawing show no ordinary word specks at thumbnail size', async () => {
  const api = await load();
  const objects = Object.fromEntries(Array.from({ length: 160 }, (_, index) => [
    `box${index}`, { kind: 'rect', box: [(index % 16) * 180, Math.floor(index / 16) * 140, 140, 90], text: `Step ${index}` },
  ]));
  const picture = api.describeThumbnail(api.writeDiagram(drawing(objects)), false);
  assert.equal(picture.records.length, 160);
  assert.equal(picture.records.flatMap((record) => all(record, 'text')).length, 0);
});
