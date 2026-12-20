const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');
const { repositoryPath } = require('../helpers/repository.js');
const { corpus, corpusFiles } = require('../fixtures/diagram-conformance.js');

const modules = {
  codec: repositoryPath('src', 'webview', 'diagram-codec.mjs'),
  document: repositoryPath('src', 'webview', 'diagram-document.mjs'),
};
const allowed = {
  codec: './diagram-document.mjs',
  document: './diagram-codec.mjs',
};

function imports(source, file) {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const found = [];
  function visit(node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier) found.push(ts.isStringLiteralLike(node.moduleSpecifier) ? node.moduleSpecifier.text : '<dynamic>');
    }
    if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword
      || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) {
      const specifier = node.arguments[0];
      found.push(specifier && ts.isStringLiteralLike(specifier) ? specifier.text : '<dynamic>');
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
  return found;
}

function assertImports(name, source) {
  for (const dependency of imports(source, modules[name])) {
    assert.equal(dependency, allowed[name], `${name} may import only the other format module, not ${dependency}`);
  }
}

function table(source, heading) {
  const start = source.indexOf(heading);
  assert.notEqual(start, -1, `Missing ${heading}`);
  const lines = source.slice(start).split('\n');
  const rows = new Map();
  let active = false;
  for (const line of lines) {
    if (line.startsWith('## ') && active) break;
    if (!line.startsWith('|')) {
      if (active && rows.size) break;
      continue;
    }
    const cells = line.split('|').slice(1, -1).map(cell => cell.trim());
    if (cells[0] === 'Item' || cells[0] === 'Version 1 item' || cells[0] === 'Editing operations') {
      active = true;
      continue;
    }
    if (active && !cells[0].startsWith('---')) rows.set(cells[0], cells[1]);
  }
  return rows;
}

function number(value) {
  const match = /(?:±)?([\d,]+)/.exec(value);
  assert.ok(match, `Missing numeric limit: ${value}`);
  return Number(match[1].replace(/,/g, ''));
}

function assertLimits(spec, { limits, limitsV2, ticketLimit }) {
  const current = table(spec, '| Item | Limit | Rule |');
  const previous = table(spec, '| Version 1 item | Limit |');
  const operations = table(spec, '| Editing operations | Limit |');
  for (const [label, key] of Object.entries({
    'Objects': 'objects', 'Points': 'points', 'Points per ink chunk, waypoints per connector': 'chunk',
    'Text fields (`title`, names, labels, descriptions, tickets)': 'text', 'Tickets': 'tickets',
    'Coordinates': 'coordinate', 'Ink offsets': 'coordinate', 'JSON nesting': 'depth',
  })) {
    assert.ok(current.has(label), `Missing version 2 limit ${label}`);
    assert.equal(number(current.get(label)), key === 'tickets' ? ticketLimit : limitsV2[key] * (label === 'Ink offsets' ? 2 : 1), label);
  }
  assert.equal(number(current.get('File size')), limitsV2.bytes / (1024 * 1024));
  assert.match(current.get('File size'), /MiB of UTF-8/);
  assert.deepEqual([...current.get('Pages').matchAll(/\d+/g)].map(match => Number(match[0])), [1, limitsV2.pages]);
  for (const [label, key] of Object.entries({
    'Objects': 'objects', 'Points': 'points', 'Points per ink chunk, waypoints per connector': 'chunk',
    'Text fields': 'text', 'Tickets': 'tickets', 'Coordinates': 'coordinate', 'JSON nesting': 'depth',
  })) {
    assert.ok(previous.has(label), `Missing version 1 limit ${label}`);
    assert.equal(number(previous.get(label)), key === 'tickets' ? ticketLimit : limits[key], label);
  }
  assert.equal(number(previous.get('File size')), limits.bytes / (1024 * 1024));
  assert.deepEqual([...previous.get('Pages').matchAll(/\d+/g)].map(match => Number(match[0])), [1, limits.pages]);
  assert.equal(previous.get('Ink offsets'), 'n/a (version 1 stores absolute points)');
  assert.equal(number(operations.get('Version 2')), limitsV2.operations);
  assert.equal(number(operations.get('Version 1 and proposals')), limits.operations);
}

function hash(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function assertHash(name, bytes, checksums) {
  assert.equal(hash(bytes), checksums[name], `Corpus bytes changed: ${name}`);
}

test('the codec and document modules import only each other', () => {
  for (const [name, file] of Object.entries(modules)) assertImports(name, fs.readFileSync(file, 'utf8'));
  for (const statement of [
    "import fs from 'node:fs';", "import('./external.mjs');", "require('node:path');",
    "export { value } from './other.mjs';", "import value from './diagram-codec.mjs';",
  ]) {
    assert.throws(() => assertImports('codec', statement), /may import only/);
  }
  assert.throws(() => assertImports('document', "import './diagram-document.mjs';"), /may import only/);
  assert.doesNotThrow(() => assertImports('codec', "import { compact } from './diagram-document.mjs';"));
  assert.doesNotThrow(() => assertImports('codec', "// import fs from 'node:fs';\nconst example = \"require('other')\";"));
});

test('the format limits table agrees with both reference limit sets', async () => {
  const spec = fs.readFileSync(repositoryPath('docs', 'diagrams', 'format.md'), 'utf8');
  const reference = await import('../../src/webview/diagram-document.mjs');
  assertLimits(spec, reference);
  assert.throws(() => assertLimits(spec.replace('10,000 across', '10,001 across'), reference), /Objects/);
  assert.throws(() => assertLimits(spec.replace('4 MiB of UTF-8', '5 MiB of UTF-8'), reference), /4/);
  assert.throws(() => assertLimits(spec.replace('20,000', '20,001'), reference), /20000/);
});

test('the corpus is marked -text and every checked-in byte is pinned', () => {
  const attributes = fs.readFileSync(repositoryPath('.gitattributes'), 'utf8');
  assert.match(attributes, /^docs\/diagrams\/spec\/conformance\/\*\* -text whitespace=blank-at-eol,space-before-tab,cr-at-eol,-blank-at-eof$/m);
  for (const name of ['inputs/canonical-crlf.ledgerdraw', 'inputs/invalid-bom.ledgerdraw']) {
    const result = spawnSync('git', ['check-attr', 'text', '--', `docs/diagrams/spec/conformance/${name}`],
      { cwd: repositoryPath(), encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /: text: unset$/m);
  }
  const checksums = JSON.parse(fs.readFileSync(path.join(corpus, 'sha256.json'), 'utf8'));
  const files = corpusFiles().filter(name => name !== 'sha256.json');
  assert.deepEqual(Object.keys(checksums).sort(), files, 'Every checked-in corpus file must have a checksum');
  for (const name of files) assertHash(name, fs.readFileSync(path.join(corpus, name)), checksums);
  const crlf = fs.readFileSync(path.join(corpus, 'inputs', 'canonical-crlf.ledgerdraw'));
  assert.deepEqual([...crlf.subarray(0, 1)], [91]);
  assert.ok(crlf.includes(Buffer.from('\r\n')));
  assert.ok(!Buffer.from(crlf.toString().replace(/\r\n/g, '')).includes(Buffer.from('\n')));
  assert.deepEqual([...fs.readFileSync(path.join(corpus, 'inputs', 'invalid-bom.ledgerdraw')).subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  assert.notEqual(fs.readFileSync(path.join(corpus, 'inputs', 'canonical-no-final-newline.ledgerdraw')).at(-1), 10);
  assert.equal(fs.statSync(path.join(corpus, 'inputs', 'invalid-empty-file.ledgerdraw')).size, 0);
  for (const name of ['manifest.json', 'sha256.json']) {
    const bytes = fs.readFileSync(path.join(corpus, name));
    assert.ok(!bytes.includes(Buffer.from('\r')), `${name} must use LF`);
    assert.equal(bytes.at(-1), 10, `${name} must end in LF`);
  }
  assert.throws(() => assertHash('inputs/canonical-crlf.ledgerdraw',
    Buffer.from(crlf.toString().replace(/\r\n/g, '\n')), checksums), /Corpus bytes changed/);
  const lf = fs.readFileSync(path.join(corpus, 'inputs', 'valid-minimal.ledgerdraw'));
  assert.throws(() => assertHash('inputs/valid-minimal.ledgerdraw',
    Buffer.from(lf.toString().replace(/\n/g, '\r\n')), checksums), /Corpus bytes changed/);
});

test('the checksum generator reproduces every corpus pin', async () => {
  const { corpusHashes, formatCorpusHashes } = await import('../../scripts/hash-diagram-conformance.mjs');
  assert.deepEqual(corpusHashes(), JSON.parse(fs.readFileSync(path.join(corpus, 'sha256.json'), 'utf8')));
  const text = fs.readFileSync(path.join(corpus, 'sha256.json'), 'utf8');
  assert.equal(text, formatCorpusHashes());
  assert.match(text, /"inputs\/invalid-duplicate-key\.ledgerdraw":\n    "[0-9a-f]{64}"/);
});

test('only the historical generated-checksum false positive is ignored by Gitleaks', () => {
  const ignore = fs.readFileSync(repositoryPath('.gitleaksignore'), 'utf8');
  const fingerprints = ignore.split('\n').filter(line => line && !line.startsWith('#'));
  assert.deepEqual(fingerprints, [
    'abecba248fdd6f5a5f56e44a863996e47a7dcd03:docs/diagrams/spec/conformance/sha256.json:generic-api-key:16',
  ]);
});
