const assert = require('node:assert/strict');
const test = require('node:test');
const { checkoutDiagram, drawingDiagram } = require('../fixtures/diagram-fixtures.js');

test('gallery metadata keeps all ticket links and routes only to a unique approved diagram', async () => {
  const [gallery, document, codec] = await Promise.all([
    import('../../src/webview/diagram-gallery-model.mjs'),
    import('../../src/webview/diagram-document.mjs'),
    import('../../src/webview/diagram-codec.mjs'),
  ]);
  const source = codec.writeDiagram({ ...checkoutDiagram(), tickets: ['AO-001', 'AO-999'] });
  const metadata = gallery.diagramMetadata(source);
  assert.deepEqual(metadata, { id: 'checkout', title: 'Checkout', tickets: ['AO-001', 'AO-999'] });
  const entries = [{ name: 'one.ledger.json', metadata }, { name: 'invalid.ledger.json' }];
  const id = gallery.diagramRouteId('#d=checkout');
  assert.equal(id, 'checkout');
  assert.equal(gallery.diagramRouteId('#diagrams/checkout'), null);
  assert.equal(gallery.diagramRouteId('#diagram/checkout'), null);
  assert.equal(gallery.resolveDiagramRoute(entries, id, false), entries[0]);
  assert.equal(gallery.resolveDiagramRoute([...entries, { metadata }], id, false), null);
  assert.equal(gallery.resolveDiagramRoute(entries, id, true), null);
  for (const hash of ['', '#d=../checkout', '#d=checkout.ledger.json', '#d=%2fcheckout', '#d=checkout&extra=1', '#diagrams/../checkout', '#diagram/checkout!']) {
    assert.equal(gallery.diagramRouteId(hash), null);
  }
  assert.equal(gallery.diagramMetadata('x'.repeat(document.limits.bytes + 1)), null);
  assert.equal(gallery.diagramMetadata(null), null);
  assert.equal(gallery.diagramMetadata('{"version":2}'), null);
  assert.throws(() => gallery.diagramMetadata('{broken'));
});

test('listing approves only regular, direct diagram names without reading any file', async () => {
  const { collectDiagramEntries } = await import('../../src/webview/diagram-gallery-model.mjs');
  const files = ['flow.ledger.json', 'flow.json', '../flow.ledger.json', 'dir\\flow.ledger.json',
    'flow\n.ledger.json', null].map((name) => ({ kind: 'file', name }));
  assert.deepEqual(await collectDiagramEntries([...files, { kind: 'directory', name: 'nested.ledger.json' }],
    ({ name }) => name), { entries: [{ fileId: 'flow.ledger.json', name: 'flow.ledger.json' }], truncated: false });
  const many = Array.from({ length: 2001 }, () => ({ kind: 'directory', name: 'nested' }));
  assert.equal((await collectDiagramEntries(many, () => assert.fail())).truncated, true);
  const near = Array.from({ length: 201 }, (_, index) => ({ kind: 'file', name: `${index}.ledger.json` }));
  assert.equal((await collectDiagramEntries(near, ({ name }) => name)).entries.length, 200);
  const drawings = await collectDiagramEntries(['a.ledgerdraw', 'b.LEDGERDRAW', '.ledgerdraw', 'c.ledgerdraw.bak']
    .map((name) => ({ kind: 'file', name })), ({ name }) => name);
  assert.deepEqual(drawings.entries.map(({ name }) => name), ['a.ledgerdraw']);
});

test('gallery metadata for a .ledgerdraw file comes from its first line alone', async () => {
  const [gallery, codec] = await Promise.all([
    import('../../src/webview/diagram-gallery-model.mjs'),
    import('../../src/webview/diagram-codec.mjs'),
  ]);
  const source = codec.writeDiagram(drawingDiagram());
  const expected = { id: 'drawing', title: 'Every feature', tickets: ['AO-002', 'AO-117'] };
  assert.deepEqual(gallery.diagramMetadata(source), expected);
  const header = source.slice(0, source.indexOf('\n') + 1);
  assert.deepEqual(gallery.diagramMetadata(`${header}["s","broken"`), expected);
  for (const unlisted of [`\uFEFF${source}`, `\n${source}`, '["ledgerdraw",3,{"id":"d","title":"T"}]\n',
    '["ledgerdraw",2,{"id":"d"}]\n', '[broken']) {
    assert.equal(gallery.diagramMetadata(unlisted), null, JSON.stringify(unlisted));
  }
});

test('the documented header prefix holds the longest header line without extensions', async () => {
  const [gallery, codec] = await Promise.all([
    import('../../src/webview/diagram-gallery-model.mjs'),
    import('../../src/webview/diagram-codec.mjs'),
  ]);
  const document = drawingDiagram();
  delete document.extensions;
  document.id = `d${'x'.repeat(63)}`;
  // A control character is written as a six-byte \u escape, the longest JSON spelling of one unit.
  document.title = '\u0001'.repeat(4096);
  document.description = '\u0002'.repeat(4096);
  document.tickets = Array.from({ length: 500 }, (_, index) => `AO-${String(index).padStart(7, '0')}`);
  const source = codec.writeDiagram(document);
  const line = Buffer.byteLength(source.slice(0, source.indexOf('\n') + 1));
  assert.ok(line > 48 * 1024 && line <= gallery.diagramHeaderPrefix, `${line} bytes`);
  const prefix = new TextDecoder('utf-8', { fatal: true })
    .decode(Buffer.from(source).subarray(0, gallery.diagramHeaderPrefix), { stream: true });
  assert.deepEqual(gallery.diagramMetadata(prefix), { id: document.id, title: document.title, tickets: document.tickets });
  assert.equal(gallery.diagramMetadata(prefix.slice(0, line - 2)), null);
});

test('diagram names keep their extension and numbered copies avoid every taken name', async () => {
  const gallery = await import('../../src/webview/diagram-gallery-model.mjs');
  assert.equal(gallery.isValidDiagramName('Checkout flow.ledgerdraw'), true);
  assert.equal(gallery.isValidDiagramName('Checkout flow'), false);
  assert.equal(gallery.isValidFolderName('Checkout flow'), true);
  assert.equal(gallery.diagramStem('Checkout.LedgerDraw'), 'Checkout');
  assert.equal(gallery.diagramStem('Checkout.ledger.json'), 'Checkout');
  assert.equal(gallery.uniqueDiagramName([], 'Flow.ledgerdraw'), 'Flow.ledgerdraw');
  assert.equal(gallery.uniqueDiagramName(new Set(['FLOW.ledgerdraw', 'flow 2.LEDGERDRAW']), 'Flow.ledgerdraw'),
    'Flow 3.ledgerdraw');
  assert.equal(gallery.uniqueDiagramName(['Flow 7.ledgerdraw'], 'Flow 7.ledgerdraw'), 'Flow 8.ledgerdraw');
  assert.equal(gallery.uniqueDiagramName(['Archive'], 'archive'), 'archive 2');
  const long = `${'x'.repeat(109)}.ledgerdraw`;
  assert.equal(gallery.uniqueDiagramName([long], long), `${'x'.repeat(107)} 2.ledgerdraw`);
  for (const invalid of ['', 'a/b.ledgerdraw', 'con.ledgerdraw', ' Flow.ledgerdraw', null]) {
    assert.throws(() => gallery.uniqueDiagramName([], invalid), /Invalid name/);
  }
});

test('the diagram tree nests folders first in natural order and hides superseded legacy files', async () => {
  const { buildDiagramTree } = await import('../../src/webview/diagram-gallery-model.mjs');
  const file = (path) => ({ path, type: 'file', name: path.split('/').at(-1) });
  const folder = (path) => ({ path, type: 'folder', name: path.split('/').at(-1) });
  const entries = [
    file('Flow 10.ledgerdraw'), file('flow 2.ledgerdraw'), file('Flow 2.ledger.json'), file('Old.ledger.json'),
    folder('Zeta'), file('Alpha/Inner/deep.ledgerdraw'), folder('Alpha'), file('Alpha/Old.ledger.json'),
    file('Zeta/notes.txt'), file('Zeta'), folder('flow 2.ledgerdraw'), file('flow 2.ledgerdraw/child.ledgerdraw'),
    file('a/../b.ledgerdraw'), file('/root.ledgerdraw'), { path: 'x.ledgerdraw', type: 'link' }, null, { type: 'file' },
    file('1/2/3/4/5/six.ledgerdraw'), file('1/2/3/4/5/6/seven.ledgerdraw'),
  ];
  const tree = buildDiagramTree(entries);
  const outline = (node) => node.children.map((child) => (child.type === 'folder'
    ? { [child.name]: outline(child) } : child.name));
  assert.deepEqual(outline(tree), [
    { 1: [{ 2: [{ 3: [{ 4: [{ 5: ['six.ledgerdraw'] }] }] }] }] },
    { Alpha: [{ Inner: ['deep.ledgerdraw'] }, 'Old.ledger.json'] },
    { Zeta: [] },
    'flow 2.ledgerdraw', 'Flow 10.ledgerdraw', 'Old.ledger.json',
  ]);
  assert.equal(tree.truncated, false);
  const alpha = tree.children[1];
  assert.deepEqual({ ...alpha, children: alpha.children.length }, { name: 'Alpha', path: 'Alpha', type: 'folder', children: 2 });
  const deep = alpha.children[0].children[0];
  assert.deepEqual(deep, { name: 'deep.ledgerdraw', path: 'Alpha/Inner/deep.ledgerdraw', type: 'file', children: [],
    file: entries[5] });
  assert.deepEqual(buildDiagramTree([]), { name: '', path: '', type: 'folder', children: [], truncated: false });
  // Names that differ only in case keep one order whichever order the host lists them in.
  const cased = ['plan.ledgerdraw', 'Plan.ledgerdraw', 'PLAN.ledgerdraw'].map(file);
  for (const order of [cased, [...cased].reverse()]) {
    assert.deepEqual(buildDiagramTree(order).children.map(({ name }) => name),
      ['PLAN.ledgerdraw', 'Plan.ledgerdraw', 'plan.ledgerdraw']);
  }
});

test('the diagram tree stops at the entry limit and reports truncation', async () => {
  const { buildDiagramTree, diagramTreeLimits } = await import('../../src/webview/diagram-gallery-model.mjs');
  const entries = Array.from({ length: diagramTreeLimits.entries + 10 }, (_, index) => ({
    path: `Folder ${Math.floor(index / 100)}/Drawing ${index}.ledgerdraw`, type: 'file', name: `Drawing ${index}.ledgerdraw`,
  }));
  const tree = buildDiagramTree(entries);
  const count = (node) => node.children.reduce((total, child) => total + 1 + count(child), 0);
  assert.equal(count(tree), diagramTreeLimits.entries);
  assert.equal(tree.truncated, true);
  assert.equal(buildDiagramTree(entries.slice(0, 4950)).truncated, false);
});

test('gallery kinds come from shapes, not names, and a mixed drawing can match several clouds', async () => {
  const [{ diagramKinds }, { writeDiagram }] = await Promise.all([
    import('../../src/webview/diagram-gallery-model.mjs'), import('../../src/webview/diagram-codec.mjs'),
  ]);
  const document = checkoutDiagram();
  const kinds = (objects) => diagramKinds({ ...document, title: 'Azure AWS Google Cloud',
    pages: { p1: { name: 'Page', objects, order: Object.keys(objects) } }, pageOrder: ['p1'] });
  assert.deepEqual(kinds({ a: { kind: 'rect' }, b: { kind: 'arrow' } }), ['flow']);
  assert.deepEqual(kinds({ a: { kind: 'shape', shape: 'cloud-boundaries.azure-subnet' } }), ['azure']);
  assert.deepEqual(kinds({ a: { kind: 'shape', shape: 'aws-groups.vpc' }, b: { kind: 'shape', shape: 'cloud-boundaries.google-region' } }), ['aws', 'gcp']);
  assert.deepEqual(kinds({ a: { kind: 'shape', shape: 'azure-compute.vm' } }), ['azure']);
  assert.deepEqual(kinds({ a: { kind: 'shape', shape: 'services.server' } }), ['flow']);
  assert.deepEqual(kinds({ a: { kind: 'text', text: 'Azure' } }), []);
  assert.deepEqual(kinds({ a: { kind: 'shape', shape: 'az-vm' }, b: { kind: 'shape', shape: 'google-compute.vm' } }), ['azure', 'gcp']);
  assert.deepEqual(kinds({ a: { kind: 'shape', shape: 'gcp.project' }, b: { kind: 'shape', shape: 'aws-ec2.vm' } }), ['aws', 'gcp']);
  assert.deepEqual(kinds({ a: { kind: 'shape', shape: 'flowchart.process' }, b: { kind: 'shape', shape: 'basic.rect' } }), ['flow']);
  assert.deepEqual(kinds({ a: { kind: 'shape', shape: 'custom.azure' }, b: { kind: 'shape', shape: 42 } }), []);
  assert.deepEqual(diagramKinds({ ...document, pages: { p1: { name: 'Empty' } } }), []);
  assert.deepEqual(diagramKinds(null), []);
  assert.deepEqual(diagramKinds(writeDiagram(document)), ['flow']);
  assert.deepEqual(diagramKinds('["ledgerdraw",3,{"id":"d","title":"New"}]\n'), []);
  assert.deepEqual(diagramKinds('{broken'), []);
});
