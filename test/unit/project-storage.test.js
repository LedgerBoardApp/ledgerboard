'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const project = require('../../src/webview/project-storage.js');

const board = 'BOARD.md';

function fakeProvider() {
  const files = new Map();
  const calls = [];
  const operations = [];
  let sequence = 0;
  return {
    files, calls, operations,
    async write(folder, path, source, revision) {
      calls.push({ path, revision });
      operations.push(`write:${path}`);
      const old = files.get(path);
      if (revision && old?.revision !== revision) throw Object.assign(new Error('Changed'), { code: 'conflict' });
      if (!revision && old) throw Object.assign(new Error('Exists'), { code: 'conflict' });
      const next = { source, revision: String(++sequence) };
      files.set(path, next);
      return next.revision;
    },
    async remove(folder, path, revision) {
      operations.push(`remove:${path}`);
      const old = files.get(path);
      if (revision && old?.revision !== revision) throw Object.assign(new Error('Changed'), { code: 'conflict' });
      files.delete(path);
    },
    async meta() { return null; },
  };
}

async function setup() {
  const store = project.createStore(null);
  const record = await store.create({ name: 'My project' });
  const folder = project.folder(store, record.id, 'My project');
  return { store, record, folder };
}

async function write(handle, source) {
  const writer = await handle.createWritable();
  await writer.write(source);
  await writer.close();
}

function fakeIndexedDB() {
  const data = new Map(['projects', 'files', 'revisions', 'settings'].map((name) => [name, new Map()]));
  const calls = [];
  let fail = false;
  let lost = false;
  let hangingOpen = false;
  let hangingTransactions = false;
  let lostConnection = null;
  let last = null;
  let opened = 0;
  const storageKey = (value) => typeof value === 'string' ? value : JSON.stringify(value);
  const database = () => {
    const connection = {
    close() {},
    transaction(_names) {
      if (lost || lostConnection === connection) throw new globalThis.DOMException('Connection to Indexed Database server lost', 'InvalidStateError');
      const transaction = { objectStore(name) {
        const values = data.get(name);
        const request = (operation) => { const value = {}; globalThis.queueMicrotask(() => { try { value.result = operation(); value.onsuccess?.(); } catch (error) { value.error = error; value.onerror?.(); } }); return value; };
        return {
          get: (key) => { calls.push({ name, key }); return request(() => values.get(storageKey(key))); },
          getAll: (range) => { calls.push({ name, range }); return request(() => [...values.values()].filter((value) => !range || value.project === range.lower[0])); },
          put(value, key) { if (fail) throw new Error('Quota'); values.set(storageKey(key ?? value.id), value); },
          delete(key) { if (fail) throw new Error('Quota'); values.delete(storageKey(key)); },
        };
      } };
      if (!hangingTransactions) globalThis.queueMicrotask(() => transaction.oncomplete?.());
      return transaction;
    },
    };
    last = connection;
    return connection;
  };
  return { open() { opened++; const request = {}; if (!hangingOpen) globalThis.queueMicrotask(() => { request.result = database(); request.onsuccess?.(); }); return request; },
    fail(value) { fail = value; }, lose(value) { lost = value; }, loseCurrent() { lostConnection = last; },
    hangOpen(value) { hangingOpen = value; }, hangTransactions(value) { hangingTransactions = value; },
    get opened() { return opened; }, calls };
}

test('the working folder keeps board, diagrams and packs and reports file changes without permission APIs', async () => {
  const { store, record, folder } = await setup();
  const changes = [];
  store.subscribe((id, path) => changes.push([id, path]));
  const handle = await folder.getFileHandle(board, { create: true });
  const writable = await handle.createWritable();
  await writable.write('first');
  await writable.close();
  assert.equal(await (await folder.getFileHandle(board)).getFile().then((file) => file.text()), 'first');
  assert.equal(folder.queryPermission, undefined);
  const diagrams = await folder.getDirectoryHandle('diagrams', { create: true });
  const packs = await diagrams.getDirectoryHandle('packs', { create: true });
  const pack = await packs.getFileHandle('test.ledgerpack.json', { create: true });
  await write(pack, 'pack');
  assert.deepEqual((await Array.fromAsync(packs.values())).map((item) => item.name), ['test.ledgerpack.json']);
  assert.deepEqual(changes, [[record.id, board], [record.id, 'diagrams/packs/test.ledgerpack.json']]);
  await assert.rejects(folder.getFileHandle('missing'), { name: 'NotFoundError' });
  await assert.rejects(folder.removeEntry('missing'), { name: 'NotFoundError' });
  await folder.removeEntry(board);
  assert.deepEqual({ deleted: (await store.revision(record.id, board)).deleted }, { deleted: true });
});

test('only changed project files sync, and a conflicting revision never overwrites the other computer', async () => {
  const { store, record, folder } = await setup();
  const provider = fakeProvider();
  let status;
  const sync = project.createSync({ store, provider, delay: 0, onState: (value) => { status = value; } });
  await store.update(record.id, { place: 'onedrive' });
  for (const name of [board, 'KANBAN-CONFIG.md']) {
    const handle = await folder.getFileHandle(name, { create: true });
    await write(handle, name);
  }
  await sync.flush(record.id);
  assert.equal(provider.calls.length, 2);
  await sync.flush(record.id);
  assert.equal(provider.calls.length, 2);
  await write(await folder.getFileHandle(board), 'local');
  provider.files.set(board, { source: 'remote', revision: 'outside' });
  await sync.flush(record.id);
  assert.equal(provider.files.get(board).source, 'remote');
  assert.equal(await (await (await folder.getFileHandle(board)).getFile()).text(), 'local');
  assert.equal(status.state, 'conflict');
  assert.deepEqual(status.conflicts, [board]);
  await sync.flush(record.id);
  assert.equal(provider.calls.length, 3);
});

test('a stopped upload is resumable, and a deletion is revision guarded', async () => {
  const { store, record, folder } = await setup();
  const provider = fakeProvider();
  const sync = project.createSync({ store, provider, delay: 0 });
  await store.update(record.id, { place: 'onedrive' });
  const handle = await folder.getFileHandle(board, { create: true });
  await write(handle, 'first');
  const original = provider.write;
  provider.write = async () => {
    provider.write = original;
    throw Object.assign(new Error('Offline'), { code: 'offline' });
  };
  await sync.flush(record.id);
  assert.equal(provider.files.size, 0);
  assert.equal(await (await (await folder.getFileHandle(board)).getFile()).text(), 'first');
  await sync.flush(record.id);
  assert.equal(provider.files.get(board).source, 'first');
  await folder.removeEntry(board);
  provider.files.set(board, { source: 'remote', revision: 'other' });
  await sync.flush(record.id);
  assert.equal(provider.files.get(board).source, 'remote');
  assert.equal(await store.read(record.id, board), null);
});

test('a memory working copy survives a refused IndexedDB and can still be moved to another folder', async () => {
  const { store, record, folder } = await setup();
  const target = await store.create({ name: 'Copy' });
  await write(await folder.getFileHandle(board, { create: true }), 'safe');
  await store.copy(record.id, target.id);
  assert.equal(await store.read(target.id, board), 'safe');
  assert.equal(await store.read(record.id, board), 'safe');
});

test('a writable abort keeps the previous text and close commits once', async () => {
  const { store, record, folder } = await setup();
  const handle = await folder.getFileHandle(board, { create: true });
  await write(handle, 'original');
  const aborted = await handle.createWritable();
  await aborted.write('discard');
  await aborted.abort();
  assert.equal(await store.read(record.id, board), 'original');
  const next = await handle.createWritable();
  await next.write('next');
  assert.equal(await store.read(record.id, board), 'original');
  await next.close();
  assert.equal(await store.read(record.id, board), 'next');
});

test('deletions reach the provider, undo keeps the revision, and diagrams precede board files', async () => {
  const { store, record } = await setup();
  const provider = fakeProvider();
  const sync = project.createSync({ store, provider, delay: 0 });
  await store.update(record.id, { place: 'onedrive' });
  await store.write(record.id, board, 'board');
  await store.write(record.id, 'KANBAN-HISTORY.md', 'history');
  await store.write(record.id, 'diagrams/main.ledgerdraw', 'diagram');
  await store.write(record.id, 'KANBAN-CONFIG.md', 'config');
  await store.write(record.id, 'diagrams/packs/shape.ledgerpack.json', 'pack');
  await sync.flush(record.id);
  assert.deepEqual(provider.operations, ['write:diagrams/packs/shape.ledgerpack.json', 'write:diagrams/main.ledgerdraw', 'write:KANBAN-CONFIG.md', 'write:BOARD.md', 'write:KANBAN-HISTORY.md']);
  const revision = (await store.revision(record.id, board)).revision;
  await store.remove(record.id, board);
  await store.write(record.id, board, 'undo');
  assert.equal((await store.revision(record.id, board)).revision, revision);
  await sync.flush(record.id);
  assert.equal(provider.files.get(board).source, 'undo');
  await store.remove(record.id, board);
  await sync.flush(record.id);
  assert.equal(provider.files.has(board), false);
  assert.equal(provider.operations.at(-1), 'remove:BOARD.md');
});

test('a change during a running upload is sent again before reporting saved', async () => {
  const { store, record } = await setup();
  const provider = fakeProvider();
  const original = provider.write;
  let start; let release;
  const started = new Promise((resolve) => { start = resolve; });
  const gate = new Promise((resolve) => { release = resolve; });
  provider.write = async (...args) => { if (args[2] === 'first') { start(); await gate; } return original(...args); };
  const states = [];
  const sync = project.createSync({ store, provider, delay: 0, onState: (value) => states.push(value.state) });
  await store.update(record.id, { place: 'onedrive' });
  sync.place(record.id, 'onedrive');
  await store.write(record.id, board, 'first');
  const pending = sync.flush(record.id);
  await started;
  await store.write(record.id, board, 'second');
  release();
  await pending;
  await sync.flush(record.id);
  assert.equal(provider.files.get(board).source, 'second');
  assert.equal(states.at(-1), 'saved');
  assert.equal(states.filter((state) => state === 'saved').length, 1);
});

test('another project does not stop an earlier project, and non-auth errors retry without an online event', async () => {
  const { store, record } = await setup();
  const provider = fakeProvider();
  const original = provider.write;
  let fail = true;
  let attempts = 0;
  provider.write = async (...args) => { attempts++; if (fail) { fail = false; throw Object.assign(new Error('Temporary'), { code: 'verification' }); } return original(...args); };
  let saved;
  const finished = new Promise((resolve) => { saved = resolve; });
  const sync = project.createSync({ store, provider, delay: 5, onState: (value) => { if (value.state === 'saved') saved(); } });
  await store.update(record.id, { place: 'onedrive' });
  sync.place(record.id, 'onedrive');
  await store.write(record.id, board, 'first');
  await sync.flush(record.id);
  const second = await store.create({ name: 'Second' });
  sync.place(second.id, null);
  await finished;
  assert.equal(provider.files.get(board).source, 'first');
  assert.equal(provider.calls.length, 1);
  assert.equal(attempts, 2);
});

test('IndexedDB failures fall back once and the next successful write persists pending memory', async () => {
  const indexedDB = fakeIndexedDB();
  const store = project.createStore(indexedDB);
  const record = await store.create({ name: 'Recovered' });
  indexedDB.fail(true);
  await store.write(record.id, board, 'memory');
  assert.equal(store.persistent, false);
  assert.equal(await store.read(record.id, board), 'memory');
  indexedDB.fail(false);
  await store.write(record.id, 'KANBAN-CONFIG.md', 'disk');
  assert.equal(store.persistent, true);
  assert.equal(await store.read(record.id, board), 'memory');
  assert.equal(await store.read(record.id, 'KANBAN-CONFIG.md'), 'disk');
});

test('reading pending memory after a recovered database keeps the value while persisting it', async () => {
  const indexedDB = fakeIndexedDB();
  const store = project.createStore(indexedDB);
  const record = await store.create({ name: 'Recovered' });
  indexedDB.fail(true);
  await store.write(record.id, board, 'memory');
  assert.equal(store.persistent, false);
  indexedDB.fail(false);
  assert.equal(await store.read(record.id, board), 'memory');
  assert.equal(await store.read(record.id, board), 'memory');
  assert.equal(store.persistent, true);
});

test('an unresponsive browser database falls back to memory without holding up a new project', { timeout: 250 }, async () => {
  const indexedDB = fakeIndexedDB();
  indexedDB.hangOpen(true);
  const store = project.createStore(indexedDB, { timeout: 15 });
  const record = await store.create({ name: 'Memory' });
  assert.equal(indexedDB.opened, 2);
  await store.write(record.id, board, 'safe');
  assert.equal(store.persistent, false);
  assert.equal(await store.read(record.id, board), 'safe');
});

test('an unresponsive transaction reconnects once and keeps the pending file in memory', { timeout: 250 }, async () => {
  const indexedDB = fakeIndexedDB();
  const store = project.createStore(indexedDB, { timeout: 15 });
  const record = await store.create({ name: 'Memory' });
  indexedDB.hangTransactions(true);
  await store.write(record.id, board, 'safe');
  assert.equal(store.persistent, false);
  assert.ok(indexedDB.opened >= 2);
  assert.equal(await store.read(record.id, board), 'safe');
});

test('a lost database reconnects once, and a failed read never looks like a missing file', async () => {
  const indexedDB = fakeIndexedDB();
  const store = project.createStore(indexedDB);
  const record = await store.create({ name: 'Recovered' });
  await store.write(record.id, board, 'first');
  assert.equal(indexedDB.opened, 1);
  indexedDB.loseCurrent();
  assert.equal(await store.read(record.id, board), 'first');
  assert.equal(indexedDB.opened, 2);
  indexedDB.lose(true);
  await assert.rejects(store.read(record.id, board), /Connection to Indexed Database server lost/);
  indexedDB.lose(false);
  await store.write(record.id, board, 'second');
  assert.equal(await store.read(record.id, board), 'second');
});

test('empty diagram folders are listed and copied, but do not become cloud files', async () => {
  const { store, record, folder } = await setup();
  const diagrams = await folder.getDirectoryHandle('diagrams', { create: true });
  const empty = await diagrams.getDirectoryHandle('Empty', { create: true });
  await empty.getDirectoryHandle('Nested', { create: true });
  assert.deepEqual((await Array.fromAsync(diagrams.values())).map((item) => [item.name, item.kind]), [['Empty', 'directory']]);
  assert.deepEqual((await Array.fromAsync(empty.values())).map((item) => [item.name, item.kind]), [['Nested', 'directory']]);
  assert.deepEqual(await store.entries(record.id), []);
  const target = await store.create({ name: 'Copy' });
  await store.copy(record.id, target.id);
  const copy = project.folder(store, target.id, 'Copy');
  assert.equal((await (await (await copy.getDirectoryHandle('diagrams')).getDirectoryHandle('Empty')).getDirectoryHandle('Nested')).kind, 'directory');
  await empty.removeEntry('Nested');
  assert.deepEqual(await Array.fromAsync(empty.values()), []);
  await diagrams.removeEntry('Empty');
  assert.deepEqual(await Array.fromAsync(diagrams.values()), []);
});

test('reserved project names are rejected with a friendly error', () => {
  for (const name of ['CON', 'nul', 'COM1', 'LPT9.txt', '~$project', '_vti_folder']) assert.throws(() => project.projectName(name), /reserved/);
  assert.equal(project.projectName('  My project  '), 'My project');
});

test('file listings use one project range and sync looks up only its project record', async () => {
  const indexedDB = fakeIndexedDB();
  const keyRange = { bound: (lower, upper) => ({ lower, upper }) };
  const store = project.createStore(indexedDB, { keyRange });
  const records = [];
  for (let index = 0; index < 20; index++) {
    const record = await store.create({ name: `Project ${index}` });
    records.push(record);
    await store.write(record.id, board, `board ${index}`);
    await store.write(record.id, 'KANBAN-CONFIG.md', `config ${index}`);
  }
  const record = records[7];
  indexedDB.calls.length = 0;
  assert.deepEqual((await store.entries(record.id)).map((file) => file.source), ['board 7', 'config 7']);
  assert.deepEqual(await store.revisions(record.id), []);
  assert.deepEqual((await store.list(record.id)).map((item) => item.id), [record.id]);
  const range = { lower: [record.id], upper: [record.id, []] };
  assert.deepEqual(indexedDB.calls.filter((call) => call.name === 'files' || call.name === 'revisions'), [
    { name: 'files', range }, { name: 'revisions', range },
  ]);
  assert.deepEqual(indexedDB.calls.filter((call) => call.name === 'projects'), [{ name: 'projects', key: record.id }]);
  const provider = fakeProvider();
  const sync = project.createSync({ store, provider, delay: 0 });
  await store.update(record.id, { place: 'onedrive' });
  indexedDB.calls.length = 0;
  await sync.flush(record.id);
  assert.equal(indexedDB.calls.some((call) => call.name === 'projects' && call.key === undefined), false);
  assert.equal(indexedDB.calls.some((call) => call.name === 'projects' && call.key === record.id), true);
  assert.equal(provider.calls.length, 2);
});

test('signed-out scheduling stays at sign-in and distinguishes pending from saved work', async () => {
  const { store, record } = await setup();
  const provider = fakeProvider();
  const states = [];
  let signed = false;
  const sync = project.createSync({ store, provider, delay: 0, authorized: () => signed, onState: (value) => states.push(value) });
  await store.update(record.id, { place: 'onedrive' });
  sync.place(record.id, 'onedrive', 'auth');
  await sync.flush(record.id);
  assert.equal(states.at(-1).state, 'auth');
  assert.equal(states.at(-1).pending, false);
  await store.write(record.id, board, 'pending');
  assert.equal(states.at(-1).state, 'auth');
  assert.equal(states.at(-1).pending, true);
  await sync.flush(record.id);
  assert.equal(states.at(-1).state, 'auth');
  assert.equal(states.at(-1).pending, true);
  assert.equal(provider.calls.length, 0);
  signed = true;
  await sync.flush(record.id);
  assert.equal(provider.files.get(board).source, 'pending');
});
