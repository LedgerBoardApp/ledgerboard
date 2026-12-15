const assert = require('node:assert/strict');
const test = require('node:test');
const { checkoutDiagram } = require('../fixtures/diagram-fixtures.js');

test('gallery metadata keeps all ticket links and routes only to a unique approved diagram', async () => {
  const [gallery, document] = await Promise.all([
    import('../../src/webview/diagram-gallery-model.mjs'),
    import('../../src/webview/diagram-document.mjs'),
  ]);
  const source = document.writeDiagram({ ...checkoutDiagram(), tickets: ['AO-001', 'AO-999'] });
  const metadata = gallery.diagramMetadata(source);
  assert.deepEqual(metadata, { id: 'checkout', title: 'Checkout', tickets: ['AO-001', 'AO-999'] });
  const entries = [{ name: 'one.ledger.json', metadata }, { name: 'invalid.ledger.json' }];
  const id = gallery.diagramRouteId('#d=checkout');
  assert.equal(gallery.resolveDiagramRoute(entries, id, false), entries[0]);
  assert.equal(gallery.resolveDiagramRoute([...entries, { metadata }], id, false), null);
  assert.equal(gallery.resolveDiagramRoute(entries, id, true), null);
  for (const hash of ['', '#d=../checkout', '#d=checkout.ledger.json', '#d=%2fcheckout', '#d=checkout&extra=1']) {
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
});
