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
]);

async function load() {
  const [codec, render, packs, , routing, geometry] = await modules;
  const sandbox = { LedgerBoardDiagram: { ...codec, ...render, ...packs, ...routing, ...geometry } };
  sandbox.window = sandbox;
  const filename = path.join(__dirname, '../../src/webview/diagram-links.js');
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), sandbox, { filename });
  return { ...sandbox.LedgerBoardDiagramLinks, ...codec };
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
  assert.equal(iconFactor(node(description.records, 'third')), 1.8);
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
