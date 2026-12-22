'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { checkoutDiagram } = require('../fixtures/diagram-fixtures');
const { createOneDriveDiagramSession } = require('../../src/webview/diagram-onedrive-versions');
const { createOneDriveDiagramTransport } = require('../../src/webview/diagram-onedrive-transport');
const { Response } = globalThis;
const diagramSource = () => JSON.stringify(checkoutDiagram());

async function setup({ upload, read } = {}) {
  const { readDiagram } = await import('../../src/webview/diagram-codec.mjs');
  const files = new Map();
  const uploads = [];
  const store = (name, bytes) => {
    assert.ok(!files.has(name), 'A version must never replace a file');
    files.set(name, { id: name, name, eTag: '"1"', bytes, createdDateTime: '2025-01-01T00:00:00Z' });
  };
  const transport = {
    list: async () => [...files.values()],
    find: async (name) => files.get(name) ?? null,
    read: read ?? (async (item) => item.bytes),
    upload: async (name, bytes) => {
      uploads.push(name);
      if (upload) await upload(name, bytes, store);
      else store(name, bytes);
    },
    disconnect: async () => {},
  };
  const session = createOneDriveDiagramSession({ readDiagram, connect: async () => transport });
  const request = (action, data) => session.request({ type: `diagramOneDrive${action}`, ...data });
  return { request, files, uploads };
}

test('requires a separate opt-in, sends only the selected diagram, and reopens its verified bytes', async () => {
  const { request, files } = await setup();
  const source = diagramSource();
  assert.equal((await request('Save', { source })).ok, false);
  assert.equal(files.size, 0);
  assert.equal((await request('Connect')).connected, true);
  assert.equal((await request('Save', { source: '# BOARD.md' })).ok, false);
  const saved = await request('Save', { source, boardSource: '# private board', path: 'private-path' });
  assert.ok(saved.ok, saved.message);
  const { versions: [version] } = await request('List');
  assert.equal(version.name, saved.version);
  assert.equal(new TextDecoder().decode(files.get(version.name).bytes), source);
  assert.doesNotMatch(version.name, /private|workspace|board/i);
  assert.equal((await request('Open', { version: version.name })).source, source);
  assert.equal((await request('Disconnect')).connected, false);
  assert.equal(files.size, 1);
  assert.equal((await request('List')).ok, false);
});

test('reports separate sibling heads when two saves choose the same parent', async () => {
  const { request } = await setup();
  await request('Connect');
  const source = diagramSource();
  const root = (await request('Save', { source })).version;
  const left = (await request('Save', { source, parent: root })).version;
  const right = (await request('Save', { source, parent: root })).version;
  const next = (await request('Save', { source, parent: left })).version;
  const { versions } = await request('List');
  assert.deepEqual(new Set(versions.filter((item) => item.head).map((item) => item.name)), new Set([right, next]));
  assert.ok(versions.filter((item) => item.head).every((item) => item.sibling));
  assert.ok(versions.filter((item) => !item.head).every((item) => !item.sibling));
});

test('reconciles an interrupted upload only by reading the same immutable name, never by uploading again', async () => {
  let commit;
  const { request, uploads } = await setup({
    upload: async (name, bytes, store) => {
      commit = () => store(name, bytes);
      throw new Error('redacted upload URL');
    },
  });
  await request('Connect');
  const pending = await request('Save', { source: diagramSource() });
  assert.equal(pending.ok, false);
  assert.equal(pending.pending, true);
  assert.doesNotMatch(pending.message, /URL/);
  assert.equal((await request('Reconcile')).pending, true);
  assert.equal((await request('Save', { source: diagramSource() })).ok, false);
  commit();
  const verified = await request('Reconcile');
  assert.ok(verified.ok, verified.message);
  assert.equal(verified.version, uploads[0]);
  assert.deepEqual(uploads, [verified.version]);
});

test('names a version by the format of its content and reopens both formats', async () => {
  const { request, files } = await setup();
  const { upgradeDocument, writeDiagram } = await import('../../src/webview/diagram-codec.mjs');
  const { parseVersionName } = require('../../src/webview/diagram-onedrive-versions');
  await request('Connect');
  const drawing = writeDiagram(upgradeDocument(checkoutDiagram()));
  const modern = await request('Save', { source: drawing });
  assert.ok(modern.ok, modern.message);
  assert.match(modern.version, /^lb-diagram-v1-[0-9a-f]{64}-[0-9a-f]{32}-0-[0-9a-f]{64}\.ledgerdraw$/);
  assert.equal(parseVersionName(modern.version).format, 'ledgerdraw');
  const legacy = await request('Save', { source: diagramSource(), parent: modern.version });
  assert.ok(legacy.ok, legacy.message);
  assert.match(legacy.version, /\.ledger\.json$/);
  assert.equal(parseVersionName(legacy.version).format, 'ledger.json');
  assert.equal((await request('Open', { version: modern.version })).source, drawing);
  assert.equal((await request('Open', { version: legacy.version })).source, diagramSource());
  const { versions } = await request('List');
  assert.deepEqual(versions.map(({ name, head }) => [name, head]).sort(),
    [[legacy.version, true], [modern.version, false]].sort());
  const renamed = legacy.version.replace(/\.ledger\.json$/, '.ledgerdraw');
  files.set(renamed, { ...files.get(legacy.version), id: renamed, name: renamed });
  const mismatch = await request('Open', { version: renamed });
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.source, undefined);
});

test('refuses to open a version whose exact content changed', async () => {
  let substitute = false;
  const { request, files } = await setup({
    read: async (item) => substitute ? new TextEncoder().encode('{}') : item.bytes,
  });
  await request('Connect');
  const saved = await request('Save', { source: diagramSource() });
  assert.ok(saved.ok, saved.message);
  substitute = true;
  const changed = await request('Open', { version: saved.version });
  assert.equal(changed.ok, false);
  assert.equal(changed.source, undefined);
  assert.equal(files.size, 1);
});

test('refuses to open a version whose revision changes during readback', async () => {
  let changeRevision = false;
  const { request, files } = await setup({
    read: async (item) => {
      if (changeRevision) files.set(item.name, { ...item, eTag: '"2"' });
      return item.bytes;
    },
  });
  await request('Connect');
  const saved = await request('Save', { source: diagramSource() });
  assert.ok(saved.ok, saved.message);
  changeRevision = true;
  assert.equal((await request('Open', { version: saved.version })).source, undefined);
  assert.equal((await request('Open', { version: `${saved.version}\n` })).ok, false);
});

test('Graph transports only one create-only fragment and keeps credentials off upload and download URLs', async () => {
  const { request } = await setup();
  await request('Connect');
  const source = diagramSource();
  const { version: name } = await request('Save', { source });
  const bytes = new TextEncoder().encode(source);
  const uploadUrl = 'https://upload.example.1drv.com/session';
  const downloadUrl = 'https://download.example.1drv.com/version';
  const calls = [];
  const transport = createOneDriveDiagramTransport({
    getAccessToken: async () => 'synthetic-token',
    disconnect: async () => {},
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      if (url.endsWith('/special/approot')) return Response.json({ id: 'root-id', folder: {} });
      if (url.endsWith('/createUploadSession')) return Response.json({ uploadUrl });
      if (url === uploadUrl) return new Response(null, { status: 201 });
      if (url.includes(`:/${name}?`)) {
        return Response.json({
          id: 'version-id', name, eTag: '"1"', size: bytes.length, file: {}, '@microsoft.graph.downloadUrl': downloadUrl,
        });
      }
      if (url === downloadUrl) return new Response(bytes);
      throw new Error(`Unexpected mock request: ${url}`);
    },
  });
  await transport.upload(name, bytes);
  assert.deepEqual(await transport.read(await transport.find(name)), bytes);
  const [, session, upload, metadata, download] = calls;
  assert.match(session.url, /\/me\/drive\/items\/root-id:\/.+:\/createUploadSession$/);
  assert.equal(session.options.headers.Authorization, 'Bearer synthetic-token');
  assert.equal(JSON.parse(session.options.body).item['@microsoft.graph.conflictBehavior'], 'fail');
  assert.equal(upload.options.method, 'PUT');
  assert.equal(upload.options.redirect, 'error');
  assert.equal(upload.options.credentials, 'omit');
  assert.equal(upload.options.headers.Authorization, undefined);
  assert.equal(upload.options.headers['Content-Range'], `bytes 0-${bytes.length - 1}/${bytes.length}`);
  assert.deepEqual(upload.options.body, bytes);
  assert.match(metadata.url, /\/me\/drive\/items\/root-id:\//);
  assert.equal(download.url, downloadUrl);
  assert.equal(download.options.headers.Authorization, undefined);
  assert.equal(download.options.redirect, 'error');
});

test('Graph transport rejects an unsafe upload endpoint before sending diagram bytes', async () => {
  const { request } = await setup();
  await request('Connect');
  const source = diagramSource();
  const { version } = await request('Save', { source });
  let contactedUntrustedHost = false;
  const transport = createOneDriveDiagramTransport({
    getAccessToken: async () => 'synthetic-token',
    disconnect: async () => {},
    fetchImpl: async (url) => {
      if (url.endsWith('/special/approot')) return Response.json({ id: 'root-id', folder: {} });
      if (url.endsWith('/createUploadSession')) return Response.json({ uploadUrl: 'https://1drv.com.example.test/upload' });
      contactedUntrustedHost = true;
      return new Response(null, { status: 201 });
    },
  });
  await assert.rejects(transport.upload(version, new TextEncoder().encode(source)), { code: 'not-started' });
  assert.equal(contactedUntrustedHost, false);
});

test('Graph browses only folders across pages and opens ordinary current-format diagrams', async () => {
  const { writeDiagram, upgradeDocument } = await import('../../src/webview/diagram-codec.mjs');
  const source = writeDiagram(upgradeDocument(checkoutDiagram()));
  const bytes = new TextEncoder().encode(source);
  const calls = [];
  const download = 'https://download.example.1drv.com/current';
  const next = 'https://graph.microsoft.com/v1.0/me/drive/items/root-id/children?$skiptoken=next';
  const transport = createOneDriveDiagramTransport({
    mode: 'my-drive',
    getAccessToken: async () => 'synthetic-token',
    disconnect: async () => {},
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      if (url.endsWith('/me/drive/root')) return Response.json({ id: 'root-id', folder: {} });
      if (url.endsWith('/root-id/children?$select=id,name,folder')) {
        return Response.json({
          value: [{ id: 'projects', name: 'Projects', folder: {} }, { id: 'private', name: 'Private.txt', file: {} }],
          '@odata.nextLink': next,
        });
      }
      if (url === next) return Response.json({ value: [{ id: 'documents', name: 'Documents', folder: {} }] });
      if (url.includes('/root-id:/Projects?')) return Response.json({ id: 'projects', name: 'Projects', folder: {} });
      if (url.endsWith('/projects/children?$select=id,name,folder')) return Response.json({ value: [{ id: 'diagrams', name: 'Diagrams', folder: {} }] });
      if (url.includes('/projects:/current.ledgerdraw?')) {
        return Response.json({
          id: 'current', name: 'current.ledgerdraw', eTag: '"1"', size: bytes.length, file: {}, '@microsoft.graph.downloadUrl': download,
        });
      }
      if (url === download) return new Response(bytes);
      throw new Error(`Unexpected mock request: ${url}`);
    },
  });
  assert.deepEqual(await transport.folders(), [{ id: 'projects', name: 'Projects' }, { id: 'documents', name: 'Documents' }]);
  assert.deepEqual(await transport.folders('Projects'), [{ id: 'diagrams', name: 'Diagrams' }]);
  assert.deepEqual(await transport.read(await transport.find('current.ledgerdraw', 'Projects')), bytes);
  assert.equal(calls.find(({ url }) => url === download).options.headers.Authorization, undefined);
  assert.equal(calls.find(({ url }) => url.endsWith('/root-id/children?$select=id,name,folder')).options.headers.Authorization, 'Bearer synthetic-token');
  assert.ok(calls.every(({ options }) => options.credentials === 'omit' && options.redirect === 'error'));
});

test('folder browsing is separate from selection and ordinary current-format files can be opened', async () => {
  const { request, files } = await setup();
  const { readDiagram, writeDiagram, upgradeDocument } = await import('../../src/webview/diagram-codec.mjs');
  const source = writeDiagram(upgradeDocument(checkoutDiagram()));
  const bytes = new TextEncoder().encode(source);
  files.set('current.ledgerdraw', { id: 'current', name: 'current.ledgerdraw', eTag: '"1"', bytes });
  await request('Connect');
  assert.equal((await request('OpenFile', { name: 'current.ledgerdraw' })).source, source);
  assert.deepEqual((await request('List')).versions.map(({ name }) => name), ['current.ledgerdraw']);
  const session = createOneDriveDiagramSession({
    readDiagram,
    connect: async () => ({
      folders: async (path) => path === 'Projects' ? [{ id: 'diagrams', name: 'Diagrams' }] : [],
      disconnect: async () => {},
    }),
  });
  await session.request({ type: 'diagramOneDriveConnect', mode: 'my-drive' });
  const folders = await session.request({ type: 'diagramOneDriveFolders', path: 'Projects' });
  assert.deepEqual(folders.folders, [{ id: 'diagrams', name: 'Diagrams' }]);
  assert.equal(folders.folder, '');
  assert.equal(folders.mode, 'my-drive');
});
