const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const { manifest, input, output, pointer } = require('../fixtures/diagram-conformance.js');
const { repositoryPath } = require('../helpers/repository.js');
const codec = import('../../src/webview/diagram-codec.mjs');

test('the manifest cites existing rules, every semantic rule and every error-table row', () => {
  const specification = fs.readFileSync(repositoryPath('docs', 'diagrams', 'format.md'), 'utf8');
  const rules = new Set(specification.match(/\bLD-[A-Z]+-\d+\b/g));
  const semantic = specification.split('## Semantic rules')[1].split('## Reading and errors')[0];
  const semanticRules = new Set(semantic.match(/\bLD-SEM-\d+\b/g));
  const ids = new Set();
  const cited = new Set();
  for (const entry of manifest.cases) {
    assert.ok(!ids.has(entry.id), `Duplicate corpus case ${entry.id}`);
    ids.add(entry.id);
    assert.ok(['valid', 'canonical', 'invalid', 'peek', 'limit'].includes(entry.kind), entry.id);
    assert.ok(entry.rules.length, `${entry.id} must cite a rule`);
    for (const rule of entry.rules) {
      assert.ok(rules.has(rule), `${entry.id} cites unknown rule ${rule}`);
      cited.add(rule);
    }
    if (entry.generator) assert.ok(manifest.generatorRecipes[entry.generator.type], entry.id);
    if (entry.expected.output && entry.expected.output !== 'same') assert.equal(typeof output(entry), 'string');
  }
  for (const rule of semanticRules) assert.ok(cited.has(rule), `Semantic rule ${rule} has no corpus case`);
  const errors = specification.split('## Reading and errors')[1].split('## Compatibility and versioning')[0];
  const rows = [...errors.matchAll(/^\| ([^|]+) \| `line|^\| ([^|]+) \| `Drawing/gm)]
    .map(match => match[1] ?? match[2]);
  assert.deepEqual(Object.keys(manifest.errorRows), rows);
  for (const [row, cases] of Object.entries(manifest.errorRows)) {
    assert.ok(cases.length, row);
    for (const id of cases) assert.ok(ids.has(id), `${row}: ${id}`);
  }
});

test('the corpus exercises every option key and all endpoint spellings', () => {
  const full = manifest.cases.find(entry => entry.id === 'valid-full');
  const used = new Set();
  const endpoints = new Set();
  for (const line of input(full).trimEnd().split('\n').slice(2)) {
    const record = JSON.parse(line);
    const options = record.at(-1);
    if (options && typeof options === 'object' && !Array.isArray(options)) {
      for (const key of Object.keys(options)) used.add(key);
    }
    if (record[0] === 'a' || record[0] === 'l') {
      for (const endpoint of record.slice(2, 4)) {
        endpoints.add(Array.isArray(endpoint) ? 'point' : endpoint.replace(/^[^:]+:/, '').replace(/^@.*/, 'anchor'));
      }
    }
  }
  assert.deepEqual([...used].sort(), ['L', 'ae', 'ah', 'as', 'b', 'cr', 'd', 'da', 'f', 'ff', 'fi', 'fs', 'fw',
    'g', 'lk', 'lp', 'n', 'o', 'r', 'ro', 'rt', 's', 'sh', 't', 'ta', 'tc', 'va', 'w', 'x'].sort());
  assert.deepEqual([...endpoints].sort(), ['a', 'anchor', 'c', 'e', 'n', 'point', 's', 'w', 'yes'].sort());
  const aliases = manifest.cases.find(entry => entry.id === 'canonical-full-ports');
  assert.match(input(aliases), /north.*east.*\n.*south.*west.*\n.*center.*auto/);
});

for (const entry of manifest.cases) {
  test(`conformance: ${entry.id}`, async () => {
    const { decodeDiagram, encodeDiagram, peekHeader, readDiagram } = await codec;
    const source = input(entry);
    if (entry.expected.bytes !== undefined) assert.equal(Buffer.byteLength(source), entry.expected.bytes);
    if (entry.expected.codeUnits !== undefined) assert.equal(source.length, entry.expected.codeUnits);
    if (entry.kind === 'peek') {
      assert.deepEqual(peekHeader(source), entry.expected.header);
      if (entry.expected.read) {
        const expected = { ...entry.expected.read };
        if (expected.source === 'same') expected.source = source;
        assert.deepEqual(readDiagram(source), expected);
      }
      return;
    }
    if (entry.expected.accepted === false) {
      assert.throws(() => decodeDiagram(source), error => {
        const line = /^line (\d+): /.exec(error.message);
        assert.equal(line ? Number(line[1]) : null, entry.expected.line, error.message);
        if (entry.expected.message) assert.equal(error.message, entry.expected.message);
        return true;
      });
      return;
    }
    const document = decodeDiagram(source);
    assert.equal(document.version, 2);
    for (const assertion of entry.expected.assertions ?? []) {
      assert.deepEqual(pointer(document, assertion.path), assertion.value, assertion.path);
    }
    if (entry.expected.output) {
      const canonical = output(entry);
      assert.equal(encodeDiagram(document), canonical);
      assert.equal(encodeDiagram(decodeDiagram(canonical)), canonical);
    }
  });
}
