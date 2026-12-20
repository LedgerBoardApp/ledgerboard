const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const test = require('node:test');
const { checkoutDiagram, chainDiagram, drawingDiagram } = require('../fixtures/diagram-fixtures.js');
const { repositoryPath } = require('../helpers/repository.js');

const modules = Promise.all([
  import('../../src/webview/diagram-document.mjs'),
  import('../../src/webview/diagram-codec.mjs'),
]).then(([document, codec]) => ({ ...document, ...codec }));

const header = '["ledgerdraw",2,{"id":"d","title":"T"}]';
const page = '["page","p","P"]';

// Joins records into .ledgerdraw text; strings are used verbatim so tests can write non-canonical JSON.
function drawing(...records) {
  return `${records.map(record => (typeof record === 'string' ? record : JSON.stringify(record))).join('\n')}\n`;
}

// The canonical bytes of drawingDiagram(). Any change here is a file format change.
const drawingText = [
  '["ledgerdraw",2,{"d":"Exercises every version 2 field.","id":"drawing","tickets":["AO-002","AO-117"],"title":"Every feature","x":{"com.example.tool":{"revision":3}}}]',
  '["page","main","Main",{"L":[{"id":"base","name":"Base"},{"id":"notes","locked":true,"name":"Notes"}],"d":"First page"}]',
  '["g","frame",{"lk":true,"n":"Frame"}]',
  '["g","inner",{"g":"frame"}]',
  '["s","a","rect",0,0,140,60,{"cr":8,"f":"#e7f5ff","g":"inner","ro":1,"s":"#1971c2","sh":true,"t":"Checkout","w":2}]',
  '["s","b","flowchart.decision",260,-20.5,120,100,{"da":"dashed","ff":"serif","fi":"italic","fs":14.5,"fw":"bold","g":"inner","o":0.75,"r":15.25,"t":"Paid?","ta":"left","tc":"#212529","va":"top"}]',
  '["s","c","ellipse",0,200,80,80,{"L":"notes"}]',
  '["s","d","diamond",200,200,60,60,{"lk":true,"x":{"com.example.tool":{"weight":2}}}]',
  '["s","r","roundedRect",400,200,100,50,{"L":"notes","d":"Rounded box","n":"Round","x":{"com.example.tool":{"tags":["x","y"]}}}]',
  '["t","note",40,120,240,36,{"fs":24,"g":"frame","r":0,"t":"Sign in"}]',
  '["a","e1","a:e","b:w",{"ae":"crowFoot","as":"circleOpen","lp":0.25,"rt":"elbow","t":"send"}]',
  '["a","e2","a:@0.5,1","c:a",{"ah":"none","b":[[40,150]]}]',
  '["l","e3","b:yes",[500.5,-40],{"b":[],"rt":"curve","s":"none"}]',
  '["l","e4","c:c","d:n",{"x":{}}]',
  '["a","e5","d:s","r:@0,0.125"]',
  '["i","pen",[[1200,3400,12,-4,3.5,5.25],[-10,-10]],{"s":"#e03131","w":3}]',
  '["page","second","Second",{"x":{"com.example.tool":{"pinned":true}}}]',
].join('\n') + '\n';

// A version 1 document that uses every version 1 feature, so upgrades are checked against all of them.
function fullVersion1() {
  const document = checkoutDiagram();
  document.description = 'All version 1 fields';
  document.extensions = { 'com.example.tool': { revision: 1 } };
  const p1 = document.pages.p1;
  p1.description = 'First';
  p1.extensions = { 'com.example.tool': { zoom: 2 } };
  Object.assign(p1.objects, {
    c: { kind: 'ellipse', box: [0, 120, 60, 60], name: 'Circle', description: 'A circle',
      style: { fill: 'none', stroke: '#123456', strokeWidth: 0.75, opacity: 0.5, dash: 'dotted', fontSize: 12 } },
    d: { kind: 'diamond', box: [100, 120, 60, 60], extensions: { 'com.example.tool': { tags: ['d'] } } },
    t: { kind: 'text', text: 'Literal <b>&amp;</b>', box: [200, 120, 100, 20] },
    g: { kind: 'group', members: ['c', 'd'], name: 'Pair' },
    l: { kind: 'line', from: [10.5, -3], to: ['t', 'north'], bends: [[20, 30], [40, 50.25]], style: { arrowhead: 'end' } },
    e2: { kind: 'arrow', from: ['c', 'center'], to: ['d', 'south'], style: { arrowhead: 'none', dash: 'dashed' } },
    ink: { kind: 'ink', chunks: [[[0.1, 0.2], [0.3, 0.3], [-99999.99, 99999.99]]] },
  });
  p1.order.push('g', 'c', 'd', 't', 'l', 'e2', 'ink');
  document.pages.p2 = { name: 'Empty', objects: {}, order: [] };
  document.pageOrder.push('p2');
  return document;
}

test('drawing fixture encodes to the documented canonical bytes and decodes to the same document', async () => {
  const { decodeDiagram, encodeDiagram } = await modules;
  assert.equal(encodeDiagram(drawingDiagram()), drawingText);
  assert.deepEqual(decodeDiagram(drawingText), drawingDiagram());
  assert.equal(encodeDiagram(decodeDiagram(drawingText)), drawingText);
});

test('the drawing fixture exercises every option key and every endpoint spelling', async () => {
  const { encodeDiagram } = await modules;
  const used = new Set();
  const endpoints = new Set();
  for (const line of encodeDiagram(drawingDiagram()).trimEnd().split('\n').slice(2)) {
    const record = JSON.parse(line);
    const options = record.at(-1);
    if (options && typeof options === 'object' && !Array.isArray(options)) Object.keys(options).forEach(key => used.add(key));
    if (record[0] === 'a' || record[0] === 'l') {
      for (const endpoint of record.slice(2, 4)) {
        endpoints.add(Array.isArray(endpoint) ? 'point' : endpoint.replace(/^[^:]+:/, '').replace(/^@.*/, 'anchor'));
      }
    }
  }
  assert.deepEqual([...used].sort(), ['L', 'ae', 'ah', 'as', 'b', 'cr', 'd', 'da', 'f', 'ff', 'fi', 'fs', 'fw', 'g', 'lk', 'lp',
    'n', 'o', 'r', 'ro', 'rt', 's', 'sh', 't', 'ta', 'tc', 'va', 'w', 'x'].sort());
  assert.deepEqual([...endpoints].sort(), ['a', 'anchor', 'c', 'e', 'n', 'point', 's', 'w', 'yes'].sort());
});

test('canonical bytes ignore property order, lowercase colors and keep one object per line', async () => {
  const { encodeDiagram } = await modules;
  const input = drawingDiagram();
  const shuffled = JSON.parse(JSON.stringify(input), (key, value) => (value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).reverse()) : value));
  assert.equal(encodeDiagram(shuffled), drawingText);
  input.pages.main.objects.a.style.fill = '#E7F5FF';
  assert.equal(encodeDiagram(input), drawingText);
  input.pages.main.objects.b.box[0] = 261;
  input.pages.main.objects.e1.text = 'sent';
  const before = drawingText.split('\n');
  const changed = encodeDiagram(input).split('\n').filter((line, i) => line !== before[i]);
  assert.deepEqual(changed, [
    before[5].replace('260,', '261,'),
    before[10].replace('"send"', '"sent"'),
  ]);
});

test('group members are rebuilt from parent pointers in paint order', async () => {
  const { decodeDiagram, encodeDiagram } = await modules;
  const input = drawingDiagram();
  input.pages.main.objects.inner.members = ['b', 'a'];
  const output = decodeDiagram(encodeDiagram(input));
  assert.deepEqual(output.pages.main.objects.inner.members, ['a', 'b']);
  assert.equal(encodeDiagram(output), drawingText);
});

test('non-canonical but valid text decodes and re-encodes canonically', async () => {
  const { decodeDiagram, encodeDiagram } = await modules;
  const source = [
    '["ledgerdraw",2,{"title":"T","tickets":[],"id":"d"}]',
    '[ "page" , "p" , "P" , {} ]',
    '["s","a","rect",0,0,10,10,{"g":"grp","f":"#ABCDEF"}]',
    '["s","b","ellipse",2e1,0,10.0,10,{"g":"grp","x":{},"L":"top"}]',
    '["g","grp"]',
    '["a","e","a:east","b:@00.50,1.0"]',
    '["l","l","a:center",[1.0,2E1],{"t":"free"}]',
  ].join('\r\n');
  const document = decodeDiagram(source);
  assert.deepEqual(document.pages.p.objects.grp, { kind: 'group', members: ['a', 'b'] });
  assert.deepEqual(document.pages.p.objects.a.style, { fill: '#abcdef' });
  assert.deepEqual(document.pages.p.objects.b.extensions, { 'app.ledgerboard.layers': 'top' });
  assert.deepEqual(document.pages.p.objects.e.to, ['b', [0.5, 1]]);
  assert.equal(encodeDiagram(document), drawing(
    header, page,
    '["s","a","rect",0,0,10,10,{"f":"#abcdef","g":"grp"}]',
    '["s","b","ellipse",20,0,10,10,{"L":"top","g":"grp"}]',
    '["g","grp"]',
    '["a","e","a:e","b:@0.5,1"]',
    '["l","l","a:c",[1,20],{"t":"free"}]',
  ));
});

test('ink is stored as exact deltas on the 0.01 grid', async () => {
  const { decodeDiagram, encodeDiagram } = await modules;
  const document = drawingDiagram();
  const chunks = [[[0.1, 0.2], [0.3, 0.3], [100000, -100000], [-100000, 100000], [-99999.99, 0.07]]];
  document.pages.main.objects.pen.chunks = chunks;
  const text = encodeDiagram(document);
  assert.match(text, /\["i","pen",\[\[0\.1,0\.2,0\.2,0\.1,99999\.7,-100000\.3,-200000,200000,0\.01,-99999\.93\]\]/);
  assert.deepEqual(decodeDiagram(text).pages.main.objects.pen.chunks, chunks);
  const full = Array.from({ length: 256 }, (_, i) => [Number((i * 1.01).toFixed(2)), Number((-i * 0.37).toFixed(2))]);
  document.pages.main.objects.pen.chunks = [full, full.slice(0, 1)];
  assert.deepEqual(decodeDiagram(encodeDiagram(document)).pages.main.objects.pen.chunks, [full, full.slice(0, 1)]);
});

test('extensions keep their namespaces and the layer extension uses its own option', async () => {
  const { decodeDiagram, encodeDiagram } = await modules;
  const document = drawingDiagram();
  const decoded = decodeDiagram(encodeDiagram(document));
  assert.deepEqual(decoded.extensions, document.extensions);
  assert.deepEqual(decoded.pages.main.extensions, document.pages.main.extensions);
  assert.deepEqual(decoded.pages.second.extensions, document.pages.second.extensions);
  assert.deepEqual(decoded.pages.main.objects.r.extensions, document.pages.main.objects.r.extensions);
  assert.deepEqual(decoded.pages.main.objects.e4.extensions, {});
  assert.throws(() => decodeDiagram(drawing(header, page, '["t","a",0,0,1,1,{"x":{"__proto__":{}}}]')),
    /^Error: line 3: pages\.p\.objects\.a\.extensions: invalid namespace __proto__$/);
});

test('object IDs are scoped to their page', async () => {
  const { decodeDiagram } = await modules;
  const document = decodeDiagram(drawing(header, page, '["t","a",0,0,1,1]', '["page","q","Q"]', '["t","a",5,5,1,1]'));
  assert.deepEqual(document.pages.q.objects.a.box, [5, 5, 1, 1]);
});

test('version 2 arrows may form cycles and self-loops, which version 1 still rejects', async () => {
  const { decodeDiagram, encodeDiagram, writeDiagram } = await modules;
  const nodes = ['["t","a",0,0,10,10]', '["t","b",40,0,10,10]', '["t","c",80,0,10,10]'];
  const graphs = {
    threeCycle: ['["a","ab","a:e","b:w"]', '["a","bc","b:e","c:w"]', '["a","ca","c:s","a:s",{"b":[[85,30],[5,30]]}]'],
    twoCycle: ['["a","ab","a:e","b:w"]', '["a","ba","b:s","a:s"]'],
    selfLoop: ['["a","aa","a:n","a:e",{"b":[[5,-20],[30,-20],[30,5]]}]'],
  };
  for (const [name, arrows] of Object.entries(graphs)) {
    const source = drawing(header, page, ...nodes, ...arrows);
    const document = decodeDiagram(source);
    assert.equal(encodeDiagram(document), source, name);
    assert.equal(writeDiagram(document), source, name);
    const version1 = { ...document, version: 1 };
    assert.throws(() => writeDiagram(version1), /pages\.p connections: cycle/, name);
  }
});

test('nested group members are rebuilt in paint order', async () => {
  const { decodeDiagram } = await modules;
  const nested = decodeDiagram(drawing(header, page, '["g","x"]', '["g","y",{"g":"x"}]', '["g","z",{"g":"y"}]',
    '["t","a",0,0,1,1,{"g":"z"}]', '["t","b",0,0,1,1,{"g":"x"}]'));
  assert.deepEqual(['x', 'y', 'z'].map(id => nested.pages.p.objects[id].members), [['y', 'b'], ['z'], ['a']]);
});

test('decode rejects text that is not well-formed or exceeds the byte limit', async () => {
  const { decodeDiagram, limitsV2, readDiagram } = await modules;
  assert.throws(() => decodeDiagram(5), /^Error: Drawing exceeds byte limit or is not text$/);
  assert.throws(() => decodeDiagram(drawing(header.replace('"T"', '"\uD800"'), page)),
    /^Error: Drawing is not well-formed Unicode text$/);
  // Pad the page line with insignificant JSON whitespace to land exactly on the limit.
  const base = drawing(header, '["page","p","P"]');
  const padded = (extra, title = 'T') => drawing(header.replace('"T"', `"${title}"`),
    `["page","p","P"${' '.repeat(limitsV2.bytes - Buffer.byteLength(base) + extra)}]`);
  assert.equal(Buffer.byteLength(padded(0)), limitsV2.bytes);
  assert.equal(decodeDiagram(padded(0)).pages.p.name, 'P');
  assert.throws(() => decodeDiagram(padded(1)), /^Error: Drawing exceeds byte limit or is not text$/);
  assert.equal(padded(0, '\u00e9').length, limitsV2.bytes);
  assert.throws(() => decodeDiagram(padded(0, '\u00e9')), /^Error: Drawing exceeds byte limit or is not text$/);
  assert.throws(() => readDiagram(padded(1)), /^Error: Drawing exceeds byte limit or is not text$/);
});

test('encode validates, requires version 2 and enforces the byte limit', async () => {
  const { encodeDiagram } = await modules;
  assert.throws(() => encodeDiagram(checkoutDiagram()), /^Error: encodeDiagram expects a version 2 document$/);
  const invalid = drawingDiagram();
  invalid.pages.main.objects.a.style.fill = 'red';
  assert.throws(() => encodeDiagram(invalid), /fill/);
  // Header extensions sit one level deeper in .ledgerdraw, so the document model enforces that depth.
  const deep = drawingDiagram();
  deep.extensions = { 'a.b': JSON.parse(`${'['.repeat(30)}${']'.repeat(30)}`) };
  assert.throws(() => encodeDiagram(deep), /^Error: diagram\.extensions: JSON nesting limit exceeded$/);
  deep.extensions = { 'a.b': JSON.parse(`${'['.repeat(29)}${']'.repeat(29)}`) };
  assert.ok(encodeDiagram(deep));
  const large = drawingDiagram();
  const objects = large.pages.second.objects;
  for (let i = 0; i < 1100; i++) objects[`t${i}`] = { kind: 'text', text: 'x'.repeat(4096), box: [0, 0, 1, 1] };
  large.pages.second.order = Object.keys(objects);
  assert.throws(() => encodeDiagram(large), /^Error: Canonical diagram exceeds byte limit$/);
});

test('peekHeader reads only the first line and tolerates a truncated tail', async () => {
  const { peekHeader } = await modules;
  const expected = { id: 'drawing', title: 'Every feature', tickets: ['AO-002', 'AO-117'], version: 2 };
  assert.deepEqual(peekHeader(drawingText), expected);
  assert.deepEqual(peekHeader(drawingText.slice(0, drawingText.indexOf('\n') + 9)), expected);
  assert.deepEqual(peekHeader(drawingText.slice(0, drawingText.indexOf('\n'))), expected);
  assert.deepEqual(peekHeader(`${header}\r\n{broken`), { id: 'd', title: 'T', tickets: [], version: 2 });
  assert.deepEqual(peekHeader('["ledgerdraw",3,{"id":"d","title":"T","future":{}}]\n'), { id: 'd', title: 'T', tickets: [], version: 3 });
});

test('upgradeDocument is a pure, lossless version bump for every version 1 feature', async () => {
  const { decodeDiagram, encodeDiagram, upgradeDocument, writeDiagramJson } = await modules;
  for (const original of [checkoutDiagram(), chainDiagram(40), fullVersion1()]) {
    const snapshot = writeDiagramJson(original);
    const upgraded = upgradeDocument(original);
    assert.deepEqual(upgraded, { ...original, version: 2 });
    assert.equal(writeDiagramJson(original), snapshot);
    assert.deepEqual(decodeDiagram(encodeDiagram(upgraded)), upgraded);
  }
  assert.throws(() => upgradeDocument(drawingDiagram()), /^Error: upgradeDocument expects a version 1 document$/);
  assert.throws(() => upgradeDocument({ ...checkoutDiagram(), title: 5 }), /diagram\.title/);
});

test('upgrade lowercases version 1 colors, which renderers treat identically', async () => {
  const { decodeDiagram, encodeDiagram, upgradeDocument } = await modules;
  const original = checkoutDiagram();
  original.pages.p1.objects.a.style = { fill: '#ABCDEF', stroke: 'none' };
  const decoded = decodeDiagram(encodeDiagram(upgradeDocument(original)));
  assert.deepEqual(decoded.pages.p1.objects.a.style, { fill: '#abcdef', stroke: 'none' });
});

test('the version 1 corpus reads and writes byte-for-byte and the samples agree', async () => {
  const { decodeDiagram, encodeDiagram, readDiagram, upgradeDocument, writeDiagram, writeDiagramJson } = await modules;
  const v1 = readFileSync(repositoryPath('docs', 'diagrams', 'checkout.ledger.json'), 'utf8');
  const v2 = readFileSync(repositoryPath('docs', 'diagrams', 'checkout.ledgerdraw'), 'utf8');
  const parsed = readDiagram(v1);
  assert.equal(parsed.kind, 'editable');
  assert.equal(writeDiagram(parsed.document), v1);
  assert.equal(writeDiagramJson(parsed.document), v1);
  assert.equal(encodeDiagram(upgradeDocument(parsed.document)), v2);
  assert.equal(encodeDiagram(decodeDiagram(v2)), v2);
  assert.ok(Buffer.byteLength(v2) < Buffer.byteLength(v1) / 2);
  for (const document of [chainDiagram(40), fullVersion1()]) {
    const bytes = writeDiagram(document);
    assert.equal(bytes, writeDiagramJson(document));
    assert.equal(writeDiagram(readDiagram(bytes).document), bytes);
  }
});

test('readDiagram and writeDiagram dispatch on the format and never rewrite a newer version', async () => {
  const { readDiagram, writeDiagram } = await modules;
  assert.deepEqual(readDiagram(drawingText), { kind: 'editable', document: drawingDiagram() });
  assert.equal(writeDiagram(drawingDiagram()), drawingText);
  assert.deepEqual(readDiagram(JSON.stringify(checkoutDiagram())), { kind: 'editable', document: checkoutDiagram() });
  for (const source of ['["ledgerdraw",3,{}]\nanything', '{"version":2,"id":"d"}', '{"version":7}']) {
    const version = source.startsWith('[') ? 3 : JSON.parse(source).version;
    assert.deepEqual(readDiagram(source), { kind: 'unsupported', version, source });
  }
  assert.throws(() => readDiagram('\uFEFF["ledgerdraw",2,{}]'), { message: 'line 1: byte order mark is not allowed' });
  assert.throws(() => readDiagram(' \n["ledgerdraw",2,{}]'), { message: 'line 1: invalid JSON' });
  assert.throws(() => readDiagram('["ledgerdraw",2,{"id":"d","title":"T"}'), { message: 'line 1: invalid JSON' });
  assert.throws(() => readDiagram('[{"version":2}]'), { message: 'line 1: expected a JSON array that starts with a record type' });
  assert.throws(() => readDiagram('{"version":0}'), /^Error: Invalid diagram version$/);
  assert.throws(() => readDiagram('{"version":"1"}'), /^Error: Invalid diagram version$/);
  assert.throws(() => readDiagram('null'), /^Error: Invalid diagram version$/);
  assert.throws(() => writeDiagram({ ...checkoutDiagram(), version: 3 }), /^Error: Unsupported diagram version$/);
  assert.throws(() => writeDiagram(null), /diagram: expected an object/);
});
