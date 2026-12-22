'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createOneDriveDiagramTransport } = require('../../src/webview/diagram-onedrive-transport');

const { Response } = globalThis;
const names = ['BOARD.md', 'KANBAN-CONFIG.md', 'KANBAN-HISTORY.md'];
const bundle = { boardSource: '# Board', configSource: '# Config', historySource: '# History' };

test('OneDrive board transport reads and writes only the three exact files in a chosen folder', async () => {
  const calls = [];
  const files = new Map();
  const transport = createOneDriveDiagramTransport({
    mode: 'my-drive', getAccessToken: async () => 'synthetic-token', disconnect: async () => {},
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      if (url.endsWith('/me/drive/root')) return Response.json({ id: 'root-id', folder: {} });
      const download = names.find((entry) => url === `https://download.example.1drv.com/${entry}`);
      if (download) return new Response(files.get(download));
      const name = names.find((entry) => url.includes(encodeURIComponent(entry)));
      if (name && options.method === 'GET') {
        const file = files.get(name);
        if (!file) return new Response(null, { status: 404 });
        return Response.json({ id: name, name, eTag: '"1"', size: Buffer.byteLength(file), file: {},
          '@microsoft.graph.downloadUrl': `https://download.example.1drv.com/${name}` });
      }
      if (name && options.method === 'PUT') {
        assert.equal(options.headers['If-None-Match'], '*');
        files.set(name, options.body);
        return Response.json({ id: name, eTag: '"1"' }, { status: 201 });
      }
      assert.fail(`Unexpected Graph request: ${url}`);
    },
  });
  const saved = await transport.boardSave('', bundle);
  assert.deepEqual(saved.persisted, names);
  assert.deepEqual([...files.keys()], names);
  const read = await transport.boardRead('');
  assert.deepEqual(read.bundle, bundle);
  assert.deepEqual(Object.keys(read.revisions), names);
  assert.ok(calls.every(({ url }) => !url.includes('private.txt')));
});

test('OneDrive board transport refuses replacement without reviewed revisions', async () => {
  let writes = 0;
  const transport = createOneDriveDiagramTransport({
    mode: 'my-drive', getAccessToken: async () => 'synthetic-token', disconnect: async () => {},
    fetchImpl: async (url, options) => {
      if (url.endsWith('/me/drive/root')) return Response.json({ id: 'root-id', folder: {} });
      if (options.method === 'PUT') { writes += 1; return Response.json({}); }
      if (url.includes('/BOARD.md?')) return Response.json({ id: 'board', name: 'BOARD.md', eTag: '"1"', size: 7, file: {} });
      return new Response(null, { status: 404 });
    },
  });
  await assert.rejects(transport.boardSave('', bundle), (error) => error.code === 'exists' && error.revisions['BOARD.md'] === '"1"');
  assert.equal(writes, 0);
});
