'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { install } = require('../fixtures/project-onedrive.js');
const { createProvider } = require('../../src/webview/project-onedrive.js');
const project = require('../../src/webview/project-storage.js');

function setup(options) {
  const window = {};
  const drive = install(window, options);
  const provider = createProvider({ auth: { accessToken: async () => 'token' }, fetchImpl: drive.fetch });
  return { drive, provider };
}

function timed(drive) {
  let now = 0;
  let maximum = 0;
  let sequence = 0;
  let queued = false;
  const active = new Map();
  function advance() {
    queued = false;
    if (!active.size) return;
    now = Math.min(...[...active.values()].map((call) => call.end));
    for (const [id, call] of active) {
      if (call.end !== now) continue;
      active.delete(id);
      call.resolve(drive.fetch(call.url, call.options));
    }
    if (active.size) queue();
  }
  function queue() { if (!queued) { queued = true; globalThis.setImmediate(advance); } }
  return {
    fetch(url, options) {
      return new Promise((resolve) => {
        active.set(++sequence, { url, options, end: now + 120, resolve });
        maximum = Math.max(maximum, active.size);
        queue();
      });
    },
    get time() { return now; },
    get maximum() { return maximum; },
  };
}

test('the project folder uses the returned app path and allocates the next free name', async () => {
  const { drive, provider } = setup();
  drive.mkdir('Apps/LedgerBoard/My project');
  drive.mkdir('Apps/LedgerBoard/My project 2');
  const folder = await provider.projectFolder('My project');
  assert.deepEqual(folder, {
    place: { root: 'app', path: ['My project 3'], id: folder.place.id }, name: 'My project 3',
    path: ['Apps', 'LedgerBoard', 'My project 3'], renamed: true,
  });
  assert.ok(folder.place.id);
  const root = await provider.root('app');
  assert.equal(root.name, 'LedgerBoard');
  assert.deepEqual(provider.location(root), ['Apps', 'LedgerBoard']);
  assert.equal(drive.state.calls.some((call) => call.url.includes('/special/approot')), true);
});

test('the displayed app path comes from Microsoft rather than a fixed name', async () => {
  const { provider } = setup({ rootName: 'LedgerBoard from Microsoft' });
  assert.deepEqual(provider.location(await provider.root('app')), ['Apps', 'LedgerBoard from Microsoft']);
});

test('file names and revision guards work across folders without retaining Graph file IDs', async () => {
  const { drive, provider } = setup();
  const folder = await provider.projectFolder('Project');
  const record = { id: 'project', remote: folder.place };
  const revision = await provider.write(record, 'diagrams/packs/shape.ledgerpack.json', 'pack');
  assert.equal(revision, '2');
  assert.deepEqual(drive.files(), { 'Apps/LedgerBoard/Project/diagrams/packs/shape.ledgerpack.json': 'pack' });
  assert.equal((await provider.read(record, 'diagrams/packs/shape.ledgerpack.json')).source, 'pack');
  drive.put('Apps/LedgerBoard/Project/diagrams/packs/shape.ledgerpack.json', 'outside');
  await assert.rejects(provider.write(record, 'diagrams/packs/shape.ledgerpack.json', 'local', revision), { code: 'conflict' });
  assert.equal(drive.files()['Apps/LedgerBoard/Project/diagrams/packs/shape.ledgerpack.json'], 'outside');
  drive.remove('Apps/LedgerBoard/Project/diagrams/packs/shape.ledgerpack.json');
  await assert.rejects(provider.write(record, 'diagrams/packs/shape.ledgerpack.json', 'local', revision), { code: 'deleted' });
  assert.deepEqual(Object.keys(record.remote), ['root', 'path', 'id']);
});

test('renaming the project folder keeps its stable ID across provider instances', async () => {
  const { drive, provider } = setup();
  const folder = await provider.projectFolder('Project');
  const record = { id: 'project', remote: folder.place };
  await provider.write(record, 'BOARD.md', 'board');
  drive.rename('Apps/LedgerBoard/Project', 'Renamed');
  const next = createProvider({ auth: { accessToken: async () => 'token' }, fetchImpl: drive.fetch });
  const tree = await next.tree(record);
  assert.equal(tree.folder.name, 'Renamed');
  assert.equal(tree.folder.id, record.remote.id);
  assert.equal((await next.read(record, 'BOARD.md')).source, 'board');
  await next.write(record, 'BOARD.md', 'new', '2');
  assert.equal(drive.files()['Apps/LedgerBoard/Renamed/BOARD.md'], 'new');
  assert.equal(drive.files()['Apps/LedgerBoard/Project/BOARD.md'], undefined);
});

test('a listed folder needs no second folder read for details but a sync still refreshes its identity', async () => {
  const { drive, provider } = setup();
  const folder = await provider.projectFolder('Listed');
  const record = { id: 'project', remote: folder.place };
  await provider.write(record, 'BOARD.md', 'board');
  const root = await provider.root('app');
  const entry = (await provider.list(root)).find((item) => item.id === folder.place.id);
  drive.state.calls.length = 0;
  assert.equal((await provider.tree(record, entry)).some((item) => item.path === 'BOARD.md'), true);
  assert.equal(await provider.project(record, entry), true);
  assert.equal(drive.state.calls.filter((call) => new URL(call.url).pathname === `/v1.0/me/drive/items/${entry.id}`).length, 0);
  drive.rename('Apps/LedgerBoard/Listed', 'Renamed');
  assert.equal((await provider.tree(record)).folder.name, 'Renamed');
  assert.equal(drive.state.calls.filter((call) => new URL(call.url).pathname === `/v1.0/me/drive/items/${entry.id}`).length, 1);
});

test('cancelling a new copy removes only its own files and preserves outside changes', async () => {
  const { drive, provider } = setup();
  const folder = await provider.projectFolder('Cancelled');
  const record = { remote: folder.place };
  const marker = '.ledgerboard-project.json';
  const path = 'diagrams/Drawing.ledger.json';
  const known = new Map([[marker, { source: 'marker' }], [path, { source: 'drawing' }]]);
  known.get(marker).revision = await provider.write(record, marker, 'marker');
  known.get(path).revision = await provider.write(record, path, 'drawing');
  drive.put('Apps/LedgerBoard/Cancelled/diagrams/Drawing.ledger.json', 'outside');
  assert.equal(await provider.removeFolder(record, known), false);
  assert.equal(drive.files()['Apps/LedgerBoard/Cancelled/diagrams/Drawing.ledger.json'], 'outside');
  drive.put('Apps/LedgerBoard/Cancelled/diagrams/Drawing.ledger.json', 'drawing');
  const next = await provider.meta(record, path);
  known.get(path).revision = next.revision;
  drive.put('Apps/LedgerBoard/Cancelled/other.txt', 'outside');
  assert.equal(await provider.removeFolder(record, known), false);
  drive.remove('Apps/LedgerBoard/Cancelled/other.txt');
  assert.equal(await provider.removeFolder(record, known), true);
  assert.equal(drive.state.items.has(folder.place.id), false);
  assert.deepEqual(drive.files(), {});
});

test('interrupted uploads and 429 responses retain the local source and can retry', async () => {
  const { drive, provider } = setup();
  const folder = await provider.projectFolder('Project');
  const record = { id: 'project', remote: folder.place };
  const source = 'x'.repeat(400 * 1024);
  drive.fault('upload-stop');
  await assert.rejects(provider.write(record, 'diagrams/big.ledgerdraw', source), { code: 'offline' });
  assert.deepEqual(drive.files(), {});
  const revision = await provider.write(record, 'diagrams/big.ledgerdraw', source);
  assert.equal(revision, '2');
  assert.equal(drive.files()['Apps/LedgerBoard/Project/diagrams/big.ledgerdraw'], source);
  assert.equal(drive.state.calls.filter((call) => call.url.includes('/createUploadSession')).length, 0);
  assert.equal(drive.state.calls.filter((call) => call.method === 'PUT').length, 2);
  drive.fault('rate');
  await assert.rejects(provider.write(record, 'BOARD.md', 'board'), (error) => error.code === 'rate' && error.retryAfter === 1000);
});

test('different revisions adopt unchanged contents and lost acknowledgements, but real conflicts never overwrite', async () => {
  const { drive, provider } = setup();
  const folder = await provider.projectFolder('Project');
  const record = { id: 'project', remote: folder.place };
  const path = 'BOARD.md';
  const revision = await provider.write(record, path, 'saved');
  drive.touch('Apps/LedgerBoard/Project/BOARD.md');
  assert.equal(await provider.write(record, path, 'saved', revision, 'saved'), '3');
  assert.equal(await provider.write(record, path, 'new', '2', 'saved'), '4');
  drive.put('Apps/LedgerBoard/Project/BOARD.md', 'outside');
  await assert.rejects(provider.write(record, path, 'ours', '4', 'new'), { code: 'conflict' });
  assert.equal(drive.files()['Apps/LedgerBoard/Project/BOARD.md'], 'outside');
  drive.fault('lost');
  await assert.rejects(provider.write(record, 'KANBAN-CONFIG.md', 'acknowledged'), { code: 'offline' });
  assert.equal(drive.files()['Apps/LedgerBoard/Project/KANBAN-CONFIG.md'], 'acknowledged');
  assert.equal(await provider.write(record, 'KANBAN-CONFIG.md', 'acknowledged'), '2');
});

test('personal OneDrive contents follow redirects without tokens and quota and locks are distinct', async () => {
  const { drive, provider } = setup();
  drive.state.personal = true;
  drive.state.redirect = true;
  const folder = await provider.projectFolder('Project');
  const record = { id: 'project', remote: folder.place };
  await provider.write(record, 'BOARD.md', 'board');
  assert.equal((await provider.read(record, 'BOARD.md')).source, 'board');
  assert.ok(drive.state.calls.some((call) => new URL(call.url).hostname === 'my.microsoftpersonalcontent.com'));
  const sharepoint = drive.state.calls.filter((call) => new URL(call.url).hostname === 'fake-my.sharepoint.com');
  assert.ok(sharepoint.length);
  assert.ok(sharepoint.every((call) => !call.headers.authorization));
  drive.fault('full');
  await assert.rejects(provider.write(record, 'KANBAN-CONFIG.md', 'config'), { code: 'full' });
  drive.fault('locked');
  await assert.rejects(provider.write(record, 'KANBAN-CONFIG.md', 'config'), { code: 'locked' });
});

test('the sign-in fixture ignores empty, relative and deceptive Microsoft addresses', async () => {
  const messages = [];
  const window = {
    location: { origin: 'https://ledgerboard.example' },
    queueMicrotask: globalThis.queueMicrotask,
    dispatchEvent: (event) => messages.push(event.data),
  };
  install(window, { browser: true });
  const rejected = [
    '',
    '/relative?next=login.microsoftonline.com',
    'https://attacker.example/?next=login.microsoftonline.com',
    'https://login.microsoftonline.com.attacker.example/authorize?state=wrong',
    'https://evil-login.microsoftonline.com/authorize?state=wrong',
  ];
  for (const value of rejected) {
    let popup;
    assert.doesNotThrow(() => { popup = window.open(value); });
    assert.doesNotThrow(() => { popup.location.href = value; });
  }
  await Promise.resolve();
  assert.deepEqual(messages, []);

  window.open('https://login.microsoftonline.com/common/oauth2/v2.0/authorize?state=exact');
  await Promise.resolve();
  assert.deepEqual(messages, [{ type: 'ledgerboard-onedrive-oauth', state: 'exact', code: 'fixture-code' }]);
});

test('the wider folder browser starts at the drive and uses only chosen paths', async () => {
  const { drive, provider } = setup();
  drive.mkdir('Documents/Plans');
  const folders = await provider.directory();
  assert.deepEqual(folders.map(({ name, path }) => ({ name, path })), [{ name: 'Apps', path: ['Apps'] }, { name: 'Documents', path: ['Documents'] }]);
  assert.ok(folders.every((folder) => folder.id && folder.modified));
  const folder = await provider.projectFolder('Project', ['Documents'], true);
  assert.deepEqual(folder.place, { root: 'drive', path: ['Documents', 'Project'], id: folder.place.id });
  assert.ok(folder.place.id);
  assert.equal(folder.path.join('/'), 'Documents/Project');
});

test('a 401 renews once and repeats the same request, then asks only after another 401', async () => {
  const window = {};
  const drive = install(window);
  let token = 'first';
  const renewals = [];
  const auth = { accessToken: async ({ force = false } = {}) => { if (force) { renewals.push(force); token = 'renewed'; } return token; } };
  const provider = createProvider({ auth, fetchImpl: drive.fetch });
  drive.fault('unauthorized');
  await provider.root('app');
  assert.deepEqual(renewals, [true]);
  assert.deepEqual(drive.state.calls.filter((call) => call.url.includes('/special/approot')).map((call) => call.headers.authorization), ['Bearer first', 'Bearer renewed']);
  drive.fault('unauthorized-always');
  await assert.rejects(provider.root('app'), { code: 'auth' });
  assert.deepEqual(renewals, [true, true]);
  assert.equal(drive.state.calls.filter((call) => call.url.includes('/special/approot')).length, 4);
});

test('forty diagrams save under ten seconds with fewer than seventy requests and four parallel uploads', async () => {
  const window = {};
  const drive = install(window);
  const clock = timed(drive);
  const provider = createProvider({ auth: { accessToken: async () => 'token' }, fetchImpl: clock.fetch });
  const folder = await provider.projectFolder('Large');
  const store = project.createStore(null);
  const record = await store.create({ name: 'Large' });
  await store.update(record.id, { place: 'onedrive', remote: folder.place });
  const sync = project.createSync({ store, provider, delay: 60_000 });
  sync.place(record.id, 'onedrive');
  for (let index = 0; index < 40; index++) await store.write(record.id, `diagrams/area/diagram-${index}.ledgerdraw`, `diagram ${index}`);
  for (const [path, source] of [['KANBAN-CONFIG.md', 'config'], ['BOARD.md', 'board'], ['KANBAN-HISTORY.md', 'history']]) await store.write(record.id, path, source);
  await sync.flush(record.id);
  assert.equal(Object.keys(drive.files()).length, 43);
  assert.ok(drive.state.calls.length < 70, `${drive.state.calls.length} requests`);
  assert.ok(clock.time < 10_000, `${clock.time} ms`);
  assert.equal(clock.maximum, 4);
  assert.equal(drive.state.calls.filter((call) => call.method === 'PUT').length, 43);
  assert.equal(drive.state.calls.filter((call) => call.method === 'GET' && call.url.includes('diagram-')).length, 0);
  assert.equal(drive.state.calls.filter((call) => call.method === 'POST' && call.url.includes('children')).length, 3);
  const uploads = drive.state.calls.filter((call) => call.method === 'PUT');
  assert.deepEqual(uploads.slice(0, 3).map((call) => decodeURIComponent(new URL(call.url).pathname).split(':/').at(-2)),
    ['KANBAN-CONFIG.md', 'BOARD.md', 'KANBAN-HISTORY.md']);
  assert.ok(uploads.some((call) => decodeURIComponent(call.url).includes(':/diagrams/area/diagram-0.ledgerdraw:/content')));

  drive.state.calls.length = 0;
  await store.write(record.id, 'diagrams/area/diagram-0.ledgerdraw', 'diagram changed');
  await store.write(record.id, 'BOARD.md', 'ticket changed');
  await store.write(record.id, 'KANBAN-HISTORY.md', 'history changed');
  await sync.flush(record.id);
  assert.equal(drive.state.calls.length, 6);
  assert.deepEqual(drive.state.calls.map((call) => call.method), ['GET', 'PUT', 'GET', 'PUT', 'GET', 'PUT']);
  assert.ok(drive.state.calls.filter((call) => call.method === 'GET').every((call) => decodeURIComponent(call.url).includes(':/')));
});

test('an incoming tree lists each project folder once and reads only changed contents', async () => {
  const { drive, provider } = setup();
  const folder = await provider.projectFolder('Tree');
  const record = { id: 'tree', remote: folder.place };
  await provider.write(record, 'diagrams/area/first.ledgerdraw', 'first');
  await provider.write(record, 'diagrams/area/second.ledgerdraw', 'second');
  await provider.write(record, 'diagrams/packs/shape.ledgerpack.json', 'pack');
  await provider.write(record, 'BOARD.md', 'board');
  drive.state.calls.length = 0;
  const files = await provider.tree(record);
  assert.deepEqual(files.filter((item) => !item.directory).map((item) => item.path).sort(),
    ['BOARD.md', 'diagrams/area/first.ledgerdraw', 'diagrams/area/second.ledgerdraw', 'diagrams/packs/shape.ledgerpack.json'].sort());
  assert.ok(files.some((item) => item.path === 'diagrams/area' && item.directory));
  assert.equal(drive.state.calls.filter((call) => call.method === 'GET' && call.url.includes('/children')).length, 4);
  assert.equal(drive.state.calls.filter((call) => call.method === 'GET' && !call.url.includes('/children')).length, 1);
  assert.ok(files.every((item) => item.directory || item.revision));
  assert.equal((await provider.read(record, 'diagrams/area/first.ledgerdraw', files.find((item) => item.path === 'diagrams/area/first.ledgerdraw'))).source, 'first');
});

test('forty diagrams changed there are read once each and unchanged contents are not read', async () => {
  const { drive, provider } = setup();
  const folder = await provider.projectFolder('Many');
  const store = project.createStore(null);
  const record = await store.create({ name: 'Many' });
  await store.update(record.id, { place: 'onedrive', remote: folder.place });
  const sync = project.createSync({ store, provider, delay: 60_000 });
  sync.place(record.id, 'onedrive');
  for (let index = 0; index < 40; index++) await store.write(record.id, `diagrams/area/${index}.ledgerdraw`, `old ${index}`);
  await sync.flush(record.id);
  for (let index = 0; index < 40; index++) drive.put(`Apps/LedgerBoard/Many/diagrams/area/${index}.ledgerdraw`, `new ${index}`);
  drive.state.calls.length = 0;
  await sync.check(record.id);
  assert.equal(drive.state.calls.filter((call) => call.method === 'GET' && call.url.includes('/children')).length, 3);
  assert.equal(drive.state.calls.filter((call) => call.method === 'GET' && new URL(call.url).pathname.startsWith('/dl/')).length, 40);
  for (let index = 0; index < 40; index++) assert.equal(await store.read(record.id, `diagrams/area/${index}.ledgerdraw`), `new ${index}`);
  drive.state.calls.length = 0;
  await sync.check(record.id, { force: true });
  assert.equal(drive.state.calls.filter((call) => call.method === 'GET' && new URL(call.url).pathname.startsWith('/dl/')).length, 0);
  sync.close();
});
