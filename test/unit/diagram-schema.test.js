const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { manifest, input, schemaDirectory } = require('../fixtures/diagram-conformance.js');
const { load, validateRecord } = require('../fixtures/diagram-schema.js');

const document = import('../../src/webview/diagram-document.mjs');
const generator = import('../../scripts/generate-diagram-schemas.mjs');
const layers = import('../../src/webview/diagram-layers.mjs');

test('the committed draft 2020-12 schemas exactly match their reference-derived generator', async () => {
  const { generateDiagramSchemas } = await generator;
  const generated = generateDiagramSchemas();
  assert.deepEqual(fs.readdirSync(schemaDirectory).sort(), Object.keys(generated).sort());
  for (const [name, content] of Object.entries(generated)) {
    const file = path.join(schemaDirectory, name);
    assert.equal(fs.readFileSync(file, 'utf8'), content, `Regenerate ${name} with npm run generate:diagram-schemas`);
    const schema = load(file);
    assert.equal(schema.$schema, 'https://json-schema.org/draft/2020-12/schema');
    assert.equal(schema.$id, name);
  }
});

test('schema limits, enums and patterns agree with the reference constants', async () => {
  const { anchorPattern, classicShapes, endpointPattern, idPattern, limits, limitsV2, namespacePattern, packPortPattern,
    packShapePattern, portAliases, standardPortsV2, styleChoices, styleOptionKeys, styleRanges, ticketLimit, ticketPattern } = await document;
  const { layerLimit } = await layers;
  const read = name => load(path.join(schemaDirectory, `${name}.schema.json`));
  assert.equal(read('id').pattern, idPattern.source);
  assert.deepEqual(Object.keys(read('extensions').patternProperties), [namespacePattern.source]);
  assert.ok(read('shape').prefixItems[2].pattern.includes(packShapePattern.source.slice(1, -1)));
  assert.ok(read('endpoint').$defs.port.pattern.includes(packPortPattern.source.slice(1, -1)));
  assert.deepEqual(Object.keys(read('endpoint').$defs), ['point', 'side', 'center', 'automatic', 'anchor', 'port']);
  assert.deepEqual(standardPortsV2, Object.keys(portAliases));
  assert.deepEqual(classicShapes, ['rect', 'roundedRect', 'ellipse', 'diamond']);
  assert.equal(endpointPattern.source, '^([^:]+):(.+)$');
  assert.equal(anchorPattern.source, '^@(\\d+(?:\\.\\d+)?),(\\d+(?:\\.\\d+)?)$');
  assert.equal(Object.keys(styleOptionKeys).length, 20);
  assert.equal(read('options').$defs.header.properties.title.maxLength, limitsV2.text);
  assert.equal(read('options').$defs.header.properties.tickets.maxItems, ticketLimit);
  assert.equal(read('options').$defs.header.properties.tickets.items.pattern, ticketPattern.source);
  assert.equal(read('options').$defs.connector.properties.b.maxItems, limits.chunk);
  assert.equal(read('ink').prefixItems[2].maxItems, limitsV2.points);
  assert.equal(read('ink').$defs.chunk.maxItems, limits.chunk * 2);
  assert.equal(read('ink').$defs.chunk.items.minimum, -limits.coordinate * 2);
  assert.equal(read('ink').$defs.chunk.items.maximum, limits.coordinate * 2);
  assert.equal(read('layers').oneOf[1].maxItems, layerLimit);
  for (const [field, key] of Object.entries({
    dash: 'da', arrowhead: 'ah', fontFamily: 'ff', fontWeight: 'fw', fontStyle: 'fi', textAlign: 'ta',
    verticalAlign: 'va', arrowStart: 'as', arrowEnd: 'ae', routing: 'rt', roughness: 'ro', shadow: 'sh',
  })) assert.deepEqual(read('options').properties[key].enum, styleChoices[field], field);
  for (const [field, minimum, maximum] of styleRanges) {
    const key = { strokeWidth: 'w', opacity: 'o', fontSize: 'fs', cornerRadius: 'cr', labelPosition: 'lp' }[field];
    assert.equal(read('options').properties[key].minimum, minimum, field);
    assert.equal(read('options').properties[key].maximum, maximum, field);
    assert.equal(read('options').properties[key].multipleOf, 0.01, field);
  }
  assert.equal(read('shape').prefixItems[3].minimum, -limitsV2.coordinate);
  assert.equal(read('shape').prefixItems[3].maximum, limitsV2.coordinate);
});

test('every valid corpus line passes the generic record schema', () => {
  for (const entry of manifest.cases.filter(item => (item.kind === 'valid' || item.kind === 'canonical'
    || (item.kind === 'limit' && item.expected.accepted)))) {
    const source = input(entry);
    const lines = source.split('\n');
    if (lines.at(-1) === '') lines.pop();
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index].endsWith('\r') ? lines[index].slice(0, -1) : lines[index];
      assert.deepEqual(validateRecord(JSON.parse(line)), [], `${entry.id} line ${index + 1}`);
    }
  }
});

test('record schemas reject invalid line structure without confusing semantic failures', () => {
  const ids = new Set(['invalid-object-option', 'invalid-page-option', 'invalid-extension-reserved',
    'invalid-extension-namespace', 'invalid-shape', 'invalid-ink-chunk-odd', 'invalid-endpoint-length',
    'invalid-anchor-grid', 'invalid-color-text', 'invalid-style-range', 'invalid-header-arity']);
  for (const entry of manifest.cases.filter(item => ids.has(item.id))) {
    const line = input(entry).split('\n')[entry.expected.line - 1];
    assert.notDeepEqual(validateRecord(JSON.parse(line)), [], entry.id);
  }
  assert.deepEqual(validateRecord(['g', 'g', { g: 'parent', x: { 'com.example.tool': [] } }], 'group'), []);
  assert.notDeepEqual(validateRecord(['g', 'g', { b: [] }], 'group'), []);
  assert.notDeepEqual(validateRecord(['s', 'a', 'rect', 0, 0, 1, 1, { b: [] }], 'shape'), []);
  assert.notDeepEqual(validateRecord(['a', 'e', [0, 0], [1, 1], { r: 1 }], 'arrow'), []);
  const key = 'app.ledgerboard.container';
  assert.deepEqual(validateRecord(['g', 'g', { x: { [key]: { frame: 'f', fit: false, pad: 12.5, future: [] } } }], 'group'), []);
  for (const value of [{}, { frame: 'bad.id' }, { frame: 'f', fit: 'yes' }, { frame: 'f', pad: 501 }, { frame: 'f', pad: 0.001 }]) {
    assert.notDeepEqual(validateRecord(['g', 'g', { x: { [key]: value } }], 'group'), [], JSON.stringify(value));
  }
  for (const endpoint of ['a:n', 'a:north', 'a:e', 'a:east', 'a:s', 'a:south', 'a:w', 'a:west',
    'a:c', 'a:center', 'a:a', 'a:auto', 'a:@00.50,1.000', 'a:yes', 'a:x']) {
    assert.deepEqual(validateRecord(endpoint, 'endpoint'), [], endpoint);
  }
  for (const endpoint of ['a:@0.0001,0', 'a:@2,0', 'a:@1e-1,0', 'a:Yes', 'a:', [0.001, 0]]) {
    assert.notDeepEqual(validateRecord(endpoint, 'endpoint'), [], String(endpoint));
  }
});
