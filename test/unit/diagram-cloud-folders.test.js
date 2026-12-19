'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { checkoutDiagram } = require('../fixtures/diagram-fixtures');
const { Response } = globalThis;

const source = (title = 'Checkout') => JSON.stringify({ ...checkoutDiagram(), title });

test('Google Drive creates in the selected folder and opens an explicitly picked existing diagram', async () => {
  const { createDiagramDriveHost } = await import('../../src/webview/diagram-drive-versions.mjs');
  const { mockDiagramDrive } = await import('../fixtures/diagram-drive-fixture.mjs');
  const mock = mockDiagramDrive();
  const host = createDiagramDriveHost(mock.broker);
  const request = (action, data) => host.handle({ type: `diagramDrive${action}`, ...data });
  await request('Connect');
  const picked = await request('PickFolder');
  assert.equal(picked.ok, true, picked.message);
  assert.deepEqual(picked.folder, { id: 'folder-1', name: 'Projects' });
  const saved = await request('Create', { source: source() });
  assert.equal(saved.ok, true, saved.message);
  assert.deepEqual(mock.files.get(saved.version.id).parents, ['folder-1']);
  assert.deepEqual((await request('List')).versions, [saved.version]);
  mock.state.picked = 'existing';
  const opened = await request('OpenPicked');
  assert.equal(opened.ok, true, opened.message);
  assert.equal(opened.file.name, 'existing.ledger.json');
  assert.equal(JSON.parse(opened.file.source).title, 'Existing diagram');
  assert.equal((await request('List')).versions.length, 1, 'Opening an existing file must not create a version.');
});

test('Google Drive verifies a picked folder and never falls back to My Drive after selection failure', async () => {
  const { createDiagramDriveHost } = await import('../../src/webview/diagram-drive-versions.mjs');
  const { mockDiagramDrive } = await import('../fixtures/diagram-drive-fixture.mjs');
  const mock = mockDiagramDrive();
  const host = createDiagramDriveHost(mock.broker);
  const request = (action, data) => host.handle({ type: `diagramDrive${action}`, ...data });
  await request('Connect');
  mock.state.folderVisibility = 'app-data';
  assert.equal((await request('PickFolder')).code, 'unverified');
  const saved = await request('Create', { source: source() });
  assert.equal(saved.ok, true);
  assert.equal(mock.files.get(saved.version.id).parents, undefined);
  assert.equal((await request('PickFolder')).code, 'unverified');
  assert.equal((await request('Create', { source: source('Second') })).ok, true);
  assert.equal(mock.files.get('file-2').parents, undefined);
});

test('Google Drive picker cancellation and account changes preserve the current grant and local draft', async () => {
  const { createDiagramDriveHost } = await import('../../src/webview/diagram-drive-versions.mjs');
  const { mockDiagramDrive } = await import('../fixtures/diagram-drive-fixture.mjs');
  const mock = mockDiagramDrive();
  const host = createDiagramDriveHost(mock.broker);
  const request = (action) => host.handle({ type: `diagramDrive${action}` });
  await request('Connect');
  mock.state.picked = 'cancel';
  assert.equal((await request('PickFolder')).code, 'cancelled');
  assert.equal((await request('OpenPicked')).code, 'cancelled');
  mock.state.picked = '';
  mock.broker.pick = async () => ({ id: 'folder-1', account: 'another-account' });
  assert.equal((await request('PickFolder')).code, 'wrong-account');
  assert.equal((await request('OpenPicked')).code, 'wrong-account');
  mock.broker.pick = async () => ({ id: 'invalid/id' });
  assert.equal((await request('PickFolder')).code, 'folder');
  assert.equal((await request('OpenPicked')).code, 'invalid');
  mock.broker.pick = undefined;
  assert.equal((await request('PickFolder')).code, 'unavailable');
  assert.equal((await request('OpenPicked')).code, 'unavailable');
  assert.equal((await request('Status')).connected, true);
});

test('Google Drive filters versions by the selected folder and verifies picked ordinary file revisions', async () => {
  const { createDiagramDriveHost } = await import('../../src/webview/diagram-drive-versions.mjs');
  const { mockDiagramDrive } = await import('../fixtures/diagram-drive-fixture.mjs');
  const mock = mockDiagramDrive();
  const host = createDiagramDriveHost(mock.broker);
  const request = (action, data) => host.handle({ type: `diagramDrive${action}`, ...data });
  await request('Connect');
  const rootVersion = await request('Create', { source: source() });
  mock.state.folderVisibility = 'shared';
  assert.equal((await request('PickFolder')).ok, true);
  const selected = await request('Create', { source: source('Selected') });
  assert.deepEqual((await request('List')).versions, [selected.version]);
  assert.ok(!(await request('List')).versions.some(({ id }) => id === rootVersion.version.id));
  mock.state.beforeDownload = () => { mock.existing.revision = '2'; };
  assert.equal((await request('OpenPicked')).code, 'unverified');
  mock.state.beforeDownload = null;
  mock.existing.mimeType = 'text/plain';
  assert.equal((await request('OpenPicked')).code, 'unverified');
});

test('Google Drive wraps request-only brokers and reports known safe transport errors', async () => {
  const { createDiagramDriveHost } = await import('../../src/webview/diagram-drive-versions.mjs');
  const broker = { connect: async () => ({ access: 'per-file', account: 'account-a', revokeId: 'grant',
    files: { request: async () => assert.fail('Connecting must not request Drive data') } }), revoke: async () => {} };
  const host = createDiagramDriveHost(broker);
  assert.equal((await host.handle({ type: 'diagramDriveConnect' })).ok, true);
  broker.connect = async () => { throw Object.assign(new Error('private detail'), { code: 'offline' }); };
  const failed = await createDiagramDriveHost(broker).handle({ type: 'diagramDriveConnect' });
  assert.equal(failed.code, 'offline');
  assert.doesNotMatch(failed.message, /private detail/);
});

test('OneDrive reuses existing folders, creates missing paths explicitly, and opens an ordinary existing diagram', async () => {
  const { createOneDriveDiagramSession } = require('../../src/webview/diagram-onedrive-versions');
  const { readDiagram } = await import('../../src/webview/diagram-document.mjs');
  const folders = new Map([['Projects', { id: 'projects', name: 'Projects' }]]);
  const items = new Map();
  const transport = {
    folder: async (path, create) => {
      if (folders.has(path)) return folders.get(path);
      if (!create) return null;
      const folder = { id: `id-${path}`, name: path.split('/').at(-1) };
      folders.set(path, folder);
      return folder;
    },
    list: async (path) => [...items.values()].filter((item) => item.path === path),
    find: async (name, path) => [...items.values()].find((item) => item.name === name && item.path === path) ?? null,
    read: async (item) => item.bytes,
    upload: async (name, bytes, path) => {
      assert.ok(![...items.values()].some((item) => item.name === name && item.path === path));
      items.set(name, { id: name, name, path, eTag: '"1"', bytes });
    },
    disconnect: async () => {},
  };
  const session = createOneDriveDiagramSession({ readDiagram, connect: async () => transport });
  const request = (action, data) => session.request({ type: `diagramOneDrive${action}`, ...data });
  await request('Connect');
  assert.equal((await request('Folder', { path: 'Projects/Design' })).ok, false);
  assert.equal((await request('Folder', { path: 'Projects/Design', create: true })).ok, true);
  assert.equal((await request('Folder', { path: 'Projects' })).ok, true);
  const saved = await request('Save', { source: source() });
  assert.equal(saved.ok, true, saved.message);
  assert.equal(items.get(saved.version).path, 'Projects');
  const ordinary = 'existing.ledger.json';
  items.set(ordinary, { id: ordinary, name: ordinary, path: 'Projects', eTag: '"1"', bytes: new TextEncoder().encode(source('Existing diagram')) });
  const listing = await request('List');
  assert.ok(listing.versions.some(({ name }) => name === ordinary));
  const opened = await request('OpenFile', { name: ordinary });
  assert.equal(opened.ok, true, opened.message);
  assert.equal(JSON.parse(opened.source).title, 'Existing diagram');
  assert.equal(items.size, 2);
  assert.equal((await request('Folder', { path: '../outside', create: true })).ok, false);
  assert.equal((await request('Folder', { path: 'Projects' })).ok, true);
  assert.equal((await request('OpenFile', { name: '../outside.ledger.json' })).ok, false);
});

test('OneDrive Graph creates nested folders only when asked and never changes an existing folder', async () => {
  const { createOneDriveDiagramTransport } = require('../../src/webview/diagram-onedrive-transport');
  const calls = [];
  const folders = new Map([['Projects', { id: 'projects', name: 'Projects', folder: {} }]]);
  const transport = createOneDriveDiagramTransport({
    getAccessToken: async () => 'synthetic-token', disconnect: async () => {},
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      if (url.endsWith('/special/approot')) return Response.json({ id: 'root', folder: {} });
      const match = /:\/([^/?]+)\?/.exec(url);
      if (match) {
        const name = decodeURIComponent(match[1]);
        return folders.has(name) ? Response.json(folders.get(name)) : new Response(null, { status: 404 });
      }
      if (url.endsWith('/children')) {
        const { name } = JSON.parse(options.body);
        const folder = { id: `id-${name}`, name, folder: {} };
        folders.set(name, folder);
        return Response.json(folder, { status: 201 });
      }
      assert.fail(`Unexpected Graph request ${url}`);
    },
  });
  assert.equal(await transport.folder('Projects/Design'), null);
  assert.equal(calls.filter(({ options }) => options.method === 'POST').length, 0);
  assert.deepEqual(await transport.folder('Projects/Design', true), { id: 'id-Design', name: 'Design' });
  assert.deepEqual(await transport.folder('Projects/Design', true), { id: 'id-Design', name: 'Design' });
  assert.equal(calls.filter(({ options }) => options.method === 'POST').length, 1, JSON.stringify(calls.map(({ url, options }) => [url, options.method])));
  assert.equal(JSON.parse(calls.find(({ options }) => options.method === 'POST').options.body)['@microsoft.graph.conflictBehavior'], 'fail');
});
