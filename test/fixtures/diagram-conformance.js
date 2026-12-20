const fs = require('node:fs');
const path = require('node:path');
const { repositoryPath } = require('../helpers/repository.js');

const corpus = repositoryPath('docs', 'diagrams', 'spec', 'conformance');
const schemaDirectory = repositoryPath('docs', 'diagrams', 'spec', 'schema');
const manifest = JSON.parse(fs.readFileSync(path.join(corpus, 'manifest.json'), 'utf8'));
const header = '["ledgerdraw",2,{"id":"d","title":"T"}]';
const page = '["page","p","P"]';
const draw = (...lines) => `${lines.join('\n')}\n`;
const record = value => JSON.stringify(value);
const node = '["t","a",0,0,1,1]';

function generated(recipe) {
  const { type, count, depth, field, extra = 0, title = 'T' } = recipe;
  const first = header.replace('"T"', record(title));
  switch (type) {
    case 'undefined': return undefined;
    case 'pages': return draw(first, ...Array.from({ length: count }, (_, i) => `["page","p${i}","P"]`));
    case 'objects': return draw(first, page, ...Array.from({ length: count }, (_, i) => `["t","t${i}",0,0,1,1]`));
    case 'chunk': return draw(first, page, `["i","i",[${record(Array.from({ length: count }, () => [1, 0]).flat())}]]`);
    case 'ink': {
      const chunks = [];
      for (let i = 0; i < count; i += 256) {
        chunks.push(Array.from({ length: Math.min(256, count - i) }, () => [1, 0]).flat());
      }
      return draw(first, page, `["i","i",${record(chunks)}]`);
    }
    case 'bends': return draw(first, page, `["l","l",[0,0],[1,1],{"b":${record(Array.from({ length: count }, () => [1, 0]))}}]`);
    case 'text': {
      const value = 'x'.repeat(count);
      if (field === 'title') return draw(record(['ledgerdraw', 2, { id: 'd', title: value }]), page);
      if (field === 'page') return draw(first, record(['page', 'p', value]));
      if (field === 'name') return draw(first, page, record(['t', 'a', 0, 0, 1, 1, { n: value }]));
      if (field === 'description') return draw(first, page, record(['t', 'a', 0, 0, 1, 1, { d: value }]));
      return draw(first, page, record(['t', 'a', 0, 0, 1, 1, { t: value }]));
    }
    case 'tickets': return draw(record(['ledgerdraw', 2, {
      id: 'd', tickets: Array.from({ length: count }, (_, i) => `AO-${1000 + i}`), title: 'T',
    }]), page);
    case 'peek-title': return record(['ledgerdraw', 2, { id: 'd', title: 'x'.repeat(count) }]);
    case 'peek-tickets': return record(['ledgerdraw', 2, {
      id: 'd', tickets: Array.from({ length: count }, (_, i) => `AO-${1000 + i}`), title: 'T',
    }]);
    case 'nesting': {
      const value = `${'['.repeat(depth)}${']'.repeat(depth)}`;
      if (field === 'header') return draw(`["ledgerdraw",2,{"id":"d","title":"T","x":{"a.b":${value}}}]`, page);
      if (field === 'page') return draw(first, `["page","p","P",{"x":{"a.b":${value}}}]`);
      return draw(first, page, `["t","a",0,0,1,1,{"x":{"a.b":${value}}}]`);
    }
    case 'bytes': {
      const base = draw(header, page);
      return draw(first, `["page","p","P"${' '.repeat(4 * 1024 * 1024 - Buffer.byteLength(base) + extra)}]`);
    }
    case 'lone-surrogate': return draw(header.replace('"T"', `"${String.fromCharCode(0xd800)}"`), page);
    case 'id': return draw(first, page, record(['t', 'a'.repeat(count), 0, 0, 1, 1]));
    default: throw new Error(`Unknown conformance generator: ${type}`);
  }
}

function input(entry) {
  if (entry.generator) return generated(entry.generator);
  return fs.readFileSync(path.join(corpus, entry.input), 'utf8');
}

function output(entry) {
  const name = entry.expected.output;
  if (!name || name === 'same') return input(entry);
  return fs.readFileSync(path.join(corpus, name), 'utf8');
}

function corpusFiles() {
  return fs.readdirSync(corpus, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => path.relative(corpus, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
    .sort();
}

function pointer(value, location) {
  if (!location) return value;
  return location.slice(1).split('/').reduce((current, key) => {
    const decoded = key.replace(/~1/g, '/').replace(/~0/g, '~');
    if (typeof current === 'string' && decoded === 'length') return current.length;
    if (current === null || typeof current !== 'object' || !Object.hasOwn(current, decoded)) {
      if (Array.isArray(current) && decoded === 'length') return current.length;
      throw new Error(`Missing conformance assertion path ${location}`);
    }
    return current[decoded];
  }, value);
}

module.exports = { corpus, schemaDirectory, manifest, header, page, node, draw, generated, input, output, corpusFiles, pointer };
