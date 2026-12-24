const assert = require('node:assert/strict');
const { test } = require('node:test');
const { checkoutDiagram } = require('../fixtures/diagram-fixtures');

async function setup({ connect = true } = {}) {
  const [{ createDiagramDriveHost }, { mockDiagramDrive }] = await Promise.all([
    import('../../src/webview/diagram-drive-versions.mjs'),
    import('../fixtures/diagram-drive-fixture.mjs'),
  ]);
  const mock = mockDiagramDrive();
  const host = createDiagramDriveHost(mock.broker);
  const request = (action, data) => host.handle({ type: `diagramDrive${action}`, ...data });
  const checkout = (title = 'Checkout') => JSON.stringify({ ...checkoutDiagram(), title });
  if (connect) assert.equal((await request('Connect')).ok, true);
  return { ...mock, request, checkout, host };
}

test('requires separate consent and publishes only canonical diagram bytes as a visible file', async () => {
  const { request, checkout, files, events, kind } = await setup({ connect: false });
  assert.equal((await request('Create', { source: checkout() })).code, 'disconnected');
  assert.deepEqual(events, []);
  await request('Connect');
  assert.equal((await request('Create', { source: '# Board\n' })).code, 'invalid');
  const result = await request('Create', { source: checkout(), boardSource: '# Board\n', token: 'not diagram data' });
  assert.equal(result.ok, true);
  const file = files.get(result.version.id);
  assert.match(file.name, /\.ledger\.json$/);
  assert.equal(file.visibility, 'my-drive');
  assert.equal(file.kind, kind);
  assert.equal(file.mimeType, 'application/json');
  const { readDiagram, writeDiagram } = await import('../../src/webview/diagram-codec.mjs');
  assert.equal(file.source, writeDiagram(checkoutDiagram()));
  assert.deepEqual((await request('Open', { id: file.id })).file, { name: file.name, source: file.source });
  assert.equal(readDiagram(file.source).document.id, 'checkout');
  assert.deepEqual(readDiagram(file.source).document.tickets, ['AO-002']);
  assert.doesNotMatch(JSON.stringify(result), /account-a|grant-|# Board|not diagram data/);
});

test('names a version and sets its media type by the format of its content, and reopens both formats', async () => {
  const { request, checkout, files } = await setup();
  const { readDiagram, upgradeDocument, writeDiagram } = await import('../../src/webview/diagram-codec.mjs');
  const drawing = writeDiagram(upgradeDocument(checkoutDiagram()));
  const modern = files.get((await request('Create', { source: drawing })).version.id);
  assert.match(modern.name, /^checkout-[\w-]+\.ledgerdraw$/);
  assert.equal(modern.mimeType, 'application/vnd.ledgerboard.drawing');
  assert.equal(readDiagram(modern.source).document.version, 2);
  const legacy = files.get((await request('Create', { source: checkout() })).version.id);
  assert.match(legacy.name, /\.ledger\.json$/);
  assert.equal(legacy.mimeType, 'application/json');
  for (const file of [modern, legacy]) {
    assert.deepEqual((await request('Open', { id: file.id })).file, { name: file.name, source: file.source });
  }
  modern.mimeType = 'application/json';
  assert.equal((await request('Open', { id: modern.id })).code, 'unverified');
  modern.mimeType = 'application/vnd.ledgerboard.drawing';
  legacy.name = legacy.name.replace(/\.ledger\.json$/, '.ledgerdraw');
  legacy.mimeType = 'application/vnd.ledgerboard.drawing';
  assert.equal((await request('Open', { id: legacy.id })).code, 'unverified');
  assert.equal((await request('Open', { id: modern.id })).ok, true);
});

test('reconciles an accepted create after a lost response and never creates a duplicate', async () => {
  const { request, checkout, files, events, state } = await setup();
  state.ambiguous = 'after';
  const lost = await request('Create', { source: checkout() });
  assert.equal(lost.code, 'ambiguous');
  assert.equal(lost.pending, true);
  assert.equal((await request('Create', { source: checkout('Edited while offline') })).code, 'pending');
  state.offline = true;
  assert.equal((await request('Reconcile')).code, 'offline');
  state.offline = false;
  const recovered = await request('Reconcile');
  assert.equal(recovered.ok, true);
  assert.equal(recovered.pending, false);
  assert.equal(files.size, 1);
  assert.deepEqual(events.filter(([name]) => name === 'create'), [['create', recovered.version.id]]);
});

test('only an explicit retry can create again and it uses the original ID and diagram snapshot', async () => {
  const { request, checkout, files, events, state } = await setup();
  state.ambiguous = 'before';
  await request('Create', { source: checkout() });
  assert.equal((await request('Reconcile')).code, 'missing');
  assert.equal(files.size, 0);
  state.ambiguous = '';
  const retried = await request('Retry', { source: checkout('Wrong draft') });
  assert.equal(retried.ok, true);
  assert.deepEqual(events.filter(([name]) => name === 'create'), [
    ['create', retried.version.id], ['create', retried.version.id],
  ]);
  assert.equal(JSON.parse(files.get(retried.version.id).source).title, 'Checkout');
});

test('reopen refuses changed bytes and metadata races; compare accepts only verified siblings', async () => {
  const { request, checkout, files, state } = await setup();
  const first = (await request('Create', { source: checkout() })).version.id;
  const second = (await request('Create', { source: checkout('Edited') })).version.id;
  const other = (await request('Create', { source: JSON.stringify({ ...checkoutDiagram(), id: 'other' }) })).version.id;
  assert.equal((await request('Compare', { id: first, otherId: other })).code, 'not-siblings');
  assert.equal((await request('Compare', { id: first, otherId: second })).diff.labels[0].after, 'Edited');
  state.beforeDownload = (id) => { files.get(id).revision = '2'; };
  assert.equal((await request('Open', { id: first })).code, 'unverified');
  state.beforeDownload = null;
  files.get(first).source = checkout('Changed outside');
  assert.equal((await request('Open', { id: first })).code, 'unverified');
  assert.equal((await request('Compare', { id: first, otherId: second })).code, 'unverified');
});

test('rejects denied scope, disconnects offline, and keeps recovery bound to the original grant account', async () => {
  const { request, checkout, events, state } = await setup({ connect: false });
  state.access = 'app-data';
  assert.equal((await request('Connect')).code, 'scope');
  assert.deepEqual(events, [['connect'], ['revoke', 'grant-1']]);
  state.access = 'per-file';
  await request('Connect');
  state.ambiguous = 'after';
  await request('Create', { source: checkout() });
  state.offline = true;
  const disconnected = await request('Disconnect');
  assert.equal(disconnected.connected, false);
  assert.equal(disconnected.revokePending, true);
  assert.equal((await request('Open', { id: 'file-1' })).code, 'disconnected');
  state.offline = false;
  assert.equal((await request('Connect')).code, 'revoke');
  assert.equal((await request('Disconnect')).revokePending, false);
  assert.equal((await request('Disconnect')).ok, true);
  assert.equal(events.filter(([name, id]) => name === 'revoke' && id === 'grant-3').length, 1);
  state.account = 'account-b';
  await request('Connect');
  assert.equal((await request('Retry')).code, 'wrong-account');
  await request('Disconnect');
  state.account = 'account-a';
  await request('Connect');
  assert.equal((await request('Reconcile')).ok, true);
});

test('malformed provider diagnostics are reduced to safe errors without carrying provider data', async () => {
  const { createDiagramDriveHost, DiagramDriveError } = await import('../../src/webview/diagram-drive-versions.mjs');
  for (const error of [new Error('unexpected broker details'), new DiagramDriveError('unexpected transport code')]) {
    const host = createDiagramDriveHost({
      async connect() { throw error; },
      async revoke() { assert.fail('A failed authorization did not issue a revocable grant'); },
    });
    const result = await host.handle({ type: 'diagramDriveConnect' });
    assert.equal(result.code, 'error');
    assert.equal(result.connected, false);
    assert.doesNotMatch(result.message, /unexpected/);
    assert.equal((await host.dispose()).ok, true);
  }
});

test('one host keeps a single create in flight and revokes even if closed before verification', async () => {
  const { request, checkout, host, state, events } = await setup();
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  state.beforeCreate = () => {
    started.resolve();
    return release.promise;
  };
  const creating = request('Create', { source: checkout() });
  await started.promise;
  assert.equal((await request('Create', { source: checkout('Different') })).code, 'busy');
  assert.equal((await request('Status')).pending, true);
  const closing = host.dispose();
  assert.equal(host.dispose(), closing);
  release.resolve();
  await creating;
  assert.equal((await closing).connected, false);
  assert.equal((await request('Connect')).code, 'unavailable');
  assert.deepEqual(events, [['connect'], ['create', 'file-1'], ['revoke', 'grant-1']]);
});

test('an offline close reports unconfirmed revocation instead of leaving a usable local grant', async () => {
  const { host, request, state } = await setup();
  state.ambiguous = 'before';
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  state.beforeCreate = () => {
    started.resolve();
    return release.promise;
  };
  const creating = request('Create', { source: JSON.stringify(checkoutDiagram()) });
  await started.promise;
  const closing = host.dispose();
  state.offline = true;
  release.resolve();
  assert.equal((await creating).code, 'ambiguous');
  const result = await closing;
  assert.equal(result.code, 'revoke');
  assert.equal(result.connected, false);
  assert.equal(result.pending, false);
});

test('lists only projected version data and does not download hidden or unrecognized files', async () => {
  const { request, checkout, files, state } = await setup();
  const { version } = await request('Create', { source: checkout() });
  const listing = await request('List');
  assert.deepEqual(listing.versions, [version]);
  assert.equal(listing.truncated, false);
  state.beforeDownload = () => assert.fail('A hidden version must not be downloaded');
  files.get(version.id).visibility = 'app-data';
  assert.equal((await request('Open', { id: version.id })).code, 'unverified');
  assert.equal((await request('List')).code, 'unverified');
  assert.equal((await request('Unknown')).code, 'error');
  const { createDiagramDriveHost } = await import('../../src/webview/diagram-drive-versions.mjs');
  assert.equal((await createDiagramDriveHost().handle({ type: 'diagramDriveStatus' })).available, false);
});

test('injected Drive transport uses only the reserved create ID and My Drive diagram metadata', async () => {
  const { createDiagramDriveTransport, diagramDriveKind } = await import('../../src/webview/diagram-drive-versions.mjs');
  const calls = [];
  const appProperties = { ledgerboardKind: diagramDriveKind, diagramId: 'checkout', sha256: '0'.repeat(64) };
  const visible = { id: 'opaque-id', name: 'checkout.ledger.json', mimeType: 'application/json',
    appProperties, spaces: ['drive'], ownedByMe: true, trashed: false, version: '42' };
  const transport = createDiagramDriveTransport(async (request) => {
    calls.push(request);
    if (request.path.endsWith('/generateIds')) return { ids: ['opaque-id'] };
    if (request.multipart) return { id: 'opaque-id' };
    if (request.query.alt === 'media') return 'diagram bytes';
    if (request.path.endsWith('/opaque-id')) return visible;
    return { files: [visible, { ...visible, id: 'hidden', spaces: ['appDataFolder'] },
      { ...visible, id: 'shared', ownedByMe: false }], incompleteSearch: true };
  });
  const id = await transport.reserveId();
  await transport.create({ id, name: visible.name, mimeType: visible.mimeType, kind: diagramDriveKind,
    documentId: 'checkout', digest: appProperties.sha256, source: 'diagram bytes', boardSource: '# Board', parents: ['folder-1'] });
  assert.equal((await transport.inspect(id)).revision, '42');
  assert.equal(await transport.download(id, 4_194_304), 'diagram bytes');
  const list = await transport.list({ limit: 100 });
  assert.equal(list.truncated, true);
  assert.deepEqual(list.files.map(({ visibility }) => visibility), ['my-drive', null, 'shared']);
  assert.deepEqual(calls.map(({ method, path }) => `${method} ${path}`), [
    'GET /drive/v3/files/generateIds', 'POST /upload/drive/v3/files', 'GET /drive/v3/files/opaque-id',
    'GET /drive/v3/files/opaque-id', 'GET /drive/v3/files',
  ]);
  assert.deepEqual(calls[1].multipart, {
    metadata: { id, name: visible.name, mimeType: visible.mimeType, parents: ['folder-1'], appProperties }, source: 'diagram bytes',
  });
  assert.equal(calls[3].maxBytes, 4_194_304);
  assert.equal(calls[4].query.spaces, 'drive');
  assert.match(calls[4].query.q, /ledgerboardKind.*ledgerboard-diagram-version-v1/);
  await transport.list({ limit: 100, folder: 'folder-1' });
  assert.match(calls.at(-1).query.q, /'folder-1' in parents/);
  await assert.rejects(transport.list({ limit: 100, folder: 'invalid/id' }), { code: 'unverified' });
  await assert.rejects(transport.create({ id, kind: diagramDriveKind, parents: [] }), { code: 'unverified' });
  await assert.rejects(transport.inspect('../not-a-file'), { code: 'unverified' });
  await assert.rejects(createDiagramDriveTransport(async () => ({ ids: [] })).reserveId(), { code: 'unverified' });
});
