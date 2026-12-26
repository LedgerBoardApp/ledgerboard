'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { after } = require('node:test');
const { AsyncLocalStorage } = require('node:async_hooks');
const project = require('../../src/webview/project-storage.js');
const model = require('../../src/webview/board-model.js');

const board = 'BOARD.md';
const syncs = new Set();
after(() => { for (const sync of syncs) sync.close(); });

function trackedSync(options) {
  const sync = project.createSync(options);
  syncs.add(sync);
  return sync;
}

function strictLocks() {
  const held = new Map();
  const tails = new Map();
  const context = new AsyncLocalStorage();
  return { request(name, work) {
    if (held.has(name) && context.getStore()?.get(name) === held.get(name)) return Promise.reject(new Error(`Lock ${name} is already held`));
    const previous = tails.get(name) || Promise.resolve();
    let release;
    const next = new Promise((resolve) => { release = resolve; });
    tails.set(name, next);
    const token = {};
    return previous.then(async () => {
      held.set(name, token);
      try { return await context.run(new Map([...(context.getStore() || []), [name, token]]), work); }
      finally { held.delete(name); release(); if (tails.get(name) === next) tails.delete(name); }
    });
  } };
}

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
    async tree() { return [...files].map(([path, value]) => ({ path, revision: value.revision, ...(value.modified ? { modified: value.modified } : {}) })); },
    async read(folder, path) { return files.get(path) ?? null; },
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
  const waiting = [];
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
      if (!hangingTransactions) globalThis.setImmediate(() => transaction.oncomplete?.());
      return transaction;
    },
    };
    last = connection;
    return connection;
  };
  return { open() { opened++; const request = {}; if (hangingOpen) waiting.push(request); else globalThis.queueMicrotask(() => { request.result = database(); request.onsuccess?.(); }); return request; },
    fail(value) { fail = value; }, lose(value) { lost = value; }, loseCurrent() { lostConnection = last; },
    hangOpen(value) { hangingOpen = value; }, hangTransactions(value) { hangingTransactions = value; },
    releaseOpen() { for (const request of waiting.splice(0)) { request.result = database(); request.onsuccess?.(); } },
    get opened() { return opened; }, calls };
}

test('a late IndexedDB answer adopts the connection and writes what waited in memory', async () => {
  const indexed = fakeIndexedDB();
  indexed.hangOpen(true);
  const store = project.createStore(indexed, { timeout: 5 });
  const ready = [];
  let notify;
  const notified = new Promise((resolve) => { notify = resolve; });
  store.subscribe((id, path, remote, kind) => { if (kind === 'ready') { ready.push([id, path]); notify(); } });
  const record = await store.create({ name: 'Late project' });
  await store.write(record.id, 'BOARD.md', 'kept');
  assert.equal(store.persistent, false);
  indexed.hangOpen(false);
  indexed.releaseOpen();
  await notified;
  assert.equal(store.persistent, true);
  assert.deepEqual(ready, [[null, '__ready__']]);
  assert.equal((await store.active()).id, record.id);
  assert.equal(await store.read(record.id, 'BOARD.md'), 'kept');
  assert.equal((await project.createStore(indexed).list(record.id))[0].name, 'Late project');
});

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

test('deletions reach the provider, undo keeps the revision, and board files precede diagrams', async () => {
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
  assert.deepEqual(provider.operations, ['write:KANBAN-CONFIG.md', 'write:BOARD.md', 'write:KANBAN-HISTORY.md', 'write:diagrams/packs/shape.ledgerpack.json', 'write:diagrams/main.ledgerdraw']);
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

function bundle(sources) {
  return Object.fromEntries(Object.values({ board: 'BOARD.md', config: 'KANBAN-CONFIG.md', history: 'KANBAN-HISTORY.md' })
    .map((path, index) => [path, sources[index]]));
}

async function boardSetup() {
  const { store, record } = await setup();
  const provider = fakeProvider();
  const base = model.createDraftBundle();
  await store.update(record.id, { place: 'onedrive' });
  for (const [path, source] of Object.entries(bundle([base.boardSource, base.configSource, base.historySource]))) {
    await store.write(record.id, path, source);
  }
  const sync = trackedSync({ store, provider, delay: 60_000, merge: model.mergeBoardBundles, validate: (value) => model.validateBundleSources(value.boardSource, value.configSource, value.historySource) });
  sync.place(record.id, 'onedrive');
  await sync.flush(record.id);
  return { store, record, provider, base, sync };
}

function ticket(source, title, id) {
  const board = model.parseBoard(source);
  const card = model.createCard(board, { title, area: 'general' });
  if (id) card.id = id;
  board.columns[0].cards.push(card);
  return model.serializeBoard(board);
}

test('incoming changes update unchanged files and revisions without reading unchanged paths', async () => {
  const { store, record, provider } = await boardSetup();
  const notices = [];
  const other = trackedSync({ store, provider, delay: 60_000, onRemote: (value) => notices.push(value) });
  other.place(record.id, 'onedrive');
  await store.write(record.id, 'diagrams/existing.ledgerdraw', 'old');
  await other.flush(record.id);
  const initial = await store.revision(record.id, 'diagrams/existing.ledgerdraw');
  provider.files.set('diagrams/existing.ledgerdraw', { source: 'outside', revision: 'outside' });
  provider.files.set('diagrams/new.ledgerdraw', { source: 'new diagram', revision: 'first' });
  const original = provider.read;
  const reads = [];
  provider.read = async (folder, path) => { reads.push(path); return original(folder, path); };
  await other.check(record.id);
  assert.deepEqual(reads.sort(), ['diagrams/existing.ledgerdraw', 'diagrams/new.ledgerdraw'].sort());
  assert.equal(await store.read(record.id, 'diagrams/new.ledgerdraw'), 'new diagram');
  assert.equal((await store.revision(record.id, 'diagrams/existing.ledgerdraw')).revision, 'outside');
  assert.notEqual(initial.revision, 'outside');
  assert.ok(notices.some((value) => value.path === 'diagrams/new.ledgerdraw'));
  await other.check(record.id);
  assert.equal(reads.length, 2);
  assert.equal(other.state(record.id).state, 'saved');
});

test('concurrent board changes use the last cloud bundle as the common ancestor', async () => {
  const { store, record, provider, base } = await boardSetup();
  const bases = [];
  const sync = trackedSync({ store, provider, delay: 60_000, merge: (value) => { bases.push(value.base); return model.mergeBoardBundles(value); } });
  sync.place(record.id, 'onedrive');
  const local = ticket(await store.read(record.id, board), 'Here');
  const remote = ticket(provider.files.get(board).source, 'There', 'AO-002');
  await store.write(record.id, board, local);
  provider.files.set(board, { source: remote, revision: 'outside' });
  await sync.check(record.id);
  const merged = model.parseBoard(await store.read(record.id, board));
  assert.deepEqual(merged.columns[0].cards.map((card) => card.title).sort(), ['Here', 'There']);
  assert.equal(bases[0].boardSource, base.boardSource);
  assert.equal((await store.revision(record.id, board)).source, await store.read(record.id, board));
  assert.equal(provider.files.get(board).source, await store.read(record.id, board));
});

test('a diagram changed in both places survives reload and resolves without losing either version', async () => {
  const { store, record } = await setup();
  const path = 'diagrams/one.ledgerdraw';
  const provider = fakeProvider();
  await store.update(record.id, { place: 'onedrive' });
  await store.write(record.id, path, 'base');
  const sync = trackedSync({ store, provider, delay: 60_000 });
  sync.place(record.id, 'onedrive');
  await sync.flush(record.id);
  await store.write(record.id, path, 'mine');
  provider.files.set(path, { source: 'other', revision: 'outside', modified: '2026-12-25T10:42:00Z' });
  await sync.check(record.id);
  assert.equal(await store.read(record.id, path), 'mine');
  assert.equal(provider.files.get(path).source, 'other');
  assert.deepEqual((await store.conflicts(record.id))[path], { kind: 'diagram', local: 'mine', remote: 'other', base: 'base', revision: 'outside',
    localChanged: await store.stat(record.id, path), remoteChanged: '2026-12-25T10:42:00Z' });
  const reloaded = trackedSync({ store, provider, delay: 60_000 });
  reloaded.place(record.id, 'onedrive');
  assert.equal((await reloaded.check(record.id)).conflicts.length, 1);
  await reloaded.resolve(record.id, path, 'keep-both');
  assert.equal(await store.read(record.id, path), 'mine');
  assert.equal(await store.read(record.id, 'diagrams/one (other).ledgerdraw'), 'other');
  assert.deepEqual(await store.conflicts(record.id), {});
  assert.equal(provider.files.get(path).source, 'mine');
  assert.equal(provider.files.get('diagrams/one (other).ledgerdraw').source, 'other');
});

test('remote deletion is undoable, but a changed local file and a deleted board stay here', async () => {
  const { store, record, provider, sync } = await boardSetup();
  const path = 'diagrams/old.ledgerdraw';
  await store.write(record.id, path, 'old');
  await sync.flush(record.id);
  const messages = [];
  const next = trackedSync({ store, provider, delay: 60_000, onRemote: (value) => messages.push(value) });
  next.place(record.id, 'onedrive');
  provider.files.delete(path);
  await next.check(record.id);
  assert.equal(await store.read(record.id, path), null);
  assert.ok(messages.some((value) => value.path === path && value.kind === 'deleted'));
  await next.restore(record.id, [path]);
  assert.equal(await store.read(record.id, path), 'old');
  await next.flush(record.id);
  assert.equal(provider.files.get(path).source, 'old');
  await store.write(record.id, path, 'changed here');
  provider.files.delete(path);
  await next.check(record.id, { force: true });
  assert.equal(await store.read(record.id, path), 'changed here');
  assert.equal(provider.files.get(path).source, 'changed here');
  provider.files.delete(board);
  await next.check(record.id, { force: true });
  assert.notEqual(await store.read(record.id, board), null);
  assert.equal((await store.conflicts(record.id))[board].kind, 'board-deleted');
  assert.equal(provider.files.has(board), false);
});

test('a gone project or all its files never empties the working copy', async () => {
  const { store, record, provider, sync } = await boardSetup();
  provider.files.clear();
  const state = await sync.check(record.id);
  assert.equal(state.state, 'gone');
  assert.notEqual(await store.read(record.id, board), null);
  assert.equal(provider.calls.length, 3);
});

test('same ticket ids changed in both places stay conflicts and can keep both', async () => {
  const { store, record, provider, sync } = await boardSetup();
  await store.write(record.id, board, ticket(await store.read(record.id, board), 'Original', 'AO-001'));
  await sync.flush(record.id);
  const base = await store.read(record.id, board);
  const local = base.replace('Original', 'Same id here');
  const remote = base.replace('Original', 'Same id there');
  await store.write(record.id, board, local);
  provider.files.set(board, { source: remote, revision: 'outside' });
  const incoming = [];
  const other = trackedSync({ store, provider, delay: 60_000, merge: model.mergeBoardBundles, onRemote: (value) => incoming.push(value) });
  other.place(record.id, 'onedrive');
  await other.check(record.id);
  assert.equal(await store.read(record.id, board), local);
  assert.equal(provider.files.get(board).source, remote);
  const conflict = (await store.conflicts(record.id))[board];
  assert.equal(conflict.kind, 'board');
  assert.equal(conflict.base.boardSource, base);
  assert.equal(conflict.remote.boardSource, remote);
  assert.ok(incoming.some((value) => value.kind === 'board-conflict'));
  assert.equal(other.state(record.id).state, 'conflict');
});

test('a strict lock releases before a check flushes unsent work', async () => {
  const { store, record, provider } = await boardSetup();
  const sync = trackedSync({ store, provider, delay: 60_000, locks: strictLocks(), merge: model.mergeBoardBundles });
  sync.place(record.id, 'onedrive');
  await store.write(record.id, board, ticket(await store.read(record.id, board), 'Still unsent'));
  await sync.check(record.id);
  assert.equal(provider.files.get(board).source, await store.read(record.id, board));
  assert.equal(sync.state(record.id).state, 'saved');
});

test('incoming decisions compare the current file inside the database transaction', async () => {
  const indexed = fakeIndexedDB();
  const store = project.createStore(indexed);
  const record = await store.create({ name: 'Atomic' });
  await store.write(record.id, 'diagrams/one.ledgerdraw', 'initial');
  assert.deepEqual(await store.accept(record.id, [{ path: 'diagrams/one.ledgerdraw', source: 'remote', expected: 'old' }]), []);
  assert.equal(await store.read(record.id, 'diagrams/one.ledgerdraw'), 'initial');
  assert.deepEqual(await store.accept(record.id, [{ path: 'diagrams/one.ledgerdraw', source: 'remote', expected: 'initial' }]), ['diagrams/one.ledgerdraw']);
  assert.equal(await store.read(record.id, 'diagrams/one.ledgerdraw'), 'remote');
});

test('a file edited during a remote read is reconsidered instead of overwritten', async () => {
  const { store, record } = await setup();
  const provider = fakeProvider();
  const path = 'diagrams/one.ledgerdraw';
  await store.update(record.id, { place: 'onedrive' });
  await store.write(record.id, path, 'base');
  const sync = trackedSync({ store, provider, delay: 60_000, locks: strictLocks() });
  sync.place(record.id, 'onedrive');
  await sync.flush(record.id);
  provider.files.set(path, { source: 'remote', revision: 'outside' });
  const original = provider.read;
  let start; let release;
  const started = new Promise((resolve) => { start = resolve; });
  const gate = new Promise((resolve) => { release = resolve; });
  provider.read = async (...args) => { start(); await gate; return original(...args); };
  const checking = sync.check(record.id);
  await started;
  await store.write(record.id, path, 'typed while reading');
  release();
  await checking;
  assert.equal(await store.read(record.id, path), 'typed while reading');
  assert.equal((await store.conflicts(record.id))[path].kind, 'diagram');
  assert.equal(provider.files.get(path).source, 'remote');
});

test('a deletion arriving during a local edit is reconsidered', async () => {
  const { store, record } = await setup();
  const provider = fakeProvider();
  const path = 'diagrams/one.ledgerdraw';
  await store.update(record.id, { place: 'onedrive' });
  await store.write(record.id, path, 'base');
  const sync = trackedSync({ store, provider, delay: 60_000 });
  sync.place(record.id, 'onedrive');
  await sync.flush(record.id);
  provider.files.delete(path);
  const original = provider.tree;
  let start; let release;
  const started = new Promise((resolve) => { start = resolve; });
  const gate = new Promise((resolve) => { release = resolve; });
  provider.tree = async (...args) => { start(); await gate; return original(...args); };
  const checking = sync.check(record.id);
  await started;
  await store.write(record.id, path, 'typed during deletion');
  release();
  await checking;
  assert.equal(await store.read(record.id, path), 'typed during deletion');
  assert.equal(provider.files.get(path).source, 'typed during deletion');
});

test('Mine and Keep both use edits made after the question opened', async () => {
  const { store, record } = await setup();
  const path = 'diagrams/one.ledgerdraw';
  const provider = fakeProvider();
  await store.update(record.id, { place: 'onedrive' });
  await store.write(record.id, path, 'base');
  const sync = trackedSync({ store, provider, delay: 60_000 });
  sync.place(record.id, 'onedrive');
  await sync.flush(record.id);
  await store.write(record.id, path, 'first');
  provider.files.set(path, { source: 'remote', revision: 'outside' });
  await sync.check(record.id);
  await store.write(record.id, path, 'edited an hour later');
  await sync.resolve(record.id, path, 'mine');
  assert.equal(provider.files.get(path).source, 'edited an hour later');
  await store.write(record.id, path, 'another edit');
  provider.files.set(path, { source: 'other', revision: 'new-outside' });
  await sync.check(record.id, { force: true });
  await store.write(record.id, path, 'latest for both');
  await sync.resolve(record.id, path, 'keep-both');
  assert.equal(await store.read(record.id, path), 'latest for both');
  assert.equal(await store.read(record.id, 'diagrams/one (other).ledgerdraw'), 'other');
});

test('an invalid remote board stays out and only a missing BOARD.md asks a question', async () => {
  const { store, record, provider } = await boardSetup();
  const sync = trackedSync({ store, provider, delay: 60_000, validate: (value) => model.validateBundleSources(value.boardSource, value.configSource, value.historySource) });
  sync.place(record.id, 'onedrive');
  const local = await store.read(record.id, board);
  provider.files.set(board, { source: '# Shopping list\n- Milk', revision: 'invalid' });
  await sync.check(record.id);
  assert.equal(await store.read(record.id, board), local);
  assert.equal((await store.conflicts(record.id))[board].kind, 'board-invalid');
  assert.equal(provider.files.get(board).source, '# Shopping list\n- Milk');
  await sync.resolve(record.id, board, 'save');
  assert.equal(provider.files.get(board).source, local);
  provider.files.delete('KANBAN-CONFIG.md');
  provider.files.delete('KANBAN-HISTORY.md');
  await sync.check(record.id, { force: true });
  assert.equal(provider.files.has('KANBAN-CONFIG.md'), true);
  assert.equal(provider.files.has('KANBAN-HISTORY.md'), true);
  assert.deepEqual(await store.conflicts(record.id), {});
});

test('saving ours waits for an in-flight incoming check before clearing a board conflict', async () => {
  const { store, record, provider } = await boardSetup();
  const sync = trackedSync({ store, provider, delay: 60_000, locks: strictLocks(), merge: model.mergeBoardBundles });
  sync.place(record.id, 'onedrive');
  const source = await store.read(record.id, board);
  await store.conflict(record.id, board, { kind: 'board-invalid', path: board, revision: 'outside', remote: { boardSource: '# Shopping list', configSource: '', historySource: '' } });
  provider.files.set(board, { source: '# Shopping list', revision: 'outside' });
  let release; let start;
  const gate = new Promise((resolve) => { release = resolve; });
  const entered = new Promise((resolve) => { start = resolve; });
  const tree = provider.tree;
  provider.tree = async (...args) => { start(); await gate; return tree(...args); };
  const checking = sync.check(record.id, { force: true });
  await entered;
  const resolving = sync.resolve(record.id, board, 'save');
  await new Promise((resolve) => globalThis.setImmediate(resolve));
  assert.equal((await store.conflicts(record.id))[board]?.kind, 'board-invalid');
  release();
  await Promise.all([checking, resolving]);
  assert.deepEqual(await store.conflicts(record.id), {});
  assert.equal(provider.files.get(board).source, source);
});

test('matching contents take only the revision and concurrent new tickets keep both numbers', async () => {
  const { store, record, provider } = await boardSetup();
  const base = await store.read(record.id, board);
  const sync = trackedSync({ store, provider, delay: 60_000, merge: model.mergeBoardBundles });
  sync.place(record.id, 'onedrive');
  provider.files.set(board, { source: base, revision: 'same-content' });
  await sync.check(record.id);
  assert.equal((await store.revision(record.id, board)).revision, 'same-content');
  assert.deepEqual(await store.conflicts(record.id), {});
  const local = ticket(base, 'Mine', 'AO-001');
  const remote = ticket(base, 'Theirs', 'AO-001');
  await store.write(record.id, board, local);
  const path = 'diagrams/link.ledger.json';
  await store.write(record.id, path, JSON.stringify({ version: 1, id: 'link', title: 'Link', tickets: ['AO-001'] }));
  provider.files.set(board, { source: remote, revision: 'outside' });
  const notices = [];
  sync.close();
  const incoming = trackedSync({ store, provider, delay: 60_000, merge: model.mergeBoardBundles, onRemote: (value) => notices.push(value) });
  incoming.place(record.id, 'onedrive');
  await incoming.check(record.id);
  assert.deepEqual(await store.conflicts(record.id), {});
  const cards = model.parseBoard(await store.read(record.id, board)).columns[0].cards;
  assert.deepEqual(cards.map((card) => [card.id, card.title]), [['AO-001', 'Theirs'], ['AO-002', 'Mine']]);
  assert.deepEqual(JSON.parse(await store.read(record.id, path)).tickets, ['AO-002']);
  assert.ok(notices.some((value) => value.kind === 'ticket-renamed' && value.renames['AO-001'] === 'AO-002'));
});

test('a board conflict stops diagram uploads until the ticket numbers have been merged', async () => {
  const { store, record, provider, base } = await boardSetup();
  const path = 'diagrams/link.ledger.json';
  const sync = trackedSync({ store, provider, delay: 60_000, locks: strictLocks(), merge: model.mergeBoardBundles });
  sync.place(record.id, 'onedrive');
  await store.write(record.id, board, ticket(base.boardSource, 'Mine', 'AO-001'));
  await store.write(record.id, path, JSON.stringify({ version: 1, id: 'link', title: 'My drawing', tickets: ['AO-001'] }));
  provider.files.set(board, { source: ticket(base.boardSource, 'Theirs', 'AO-001'), revision: 'outside' });
  provider.operations.length = 0;
  await sync.flush(record.id);
  assert.equal(provider.files.has(path), false);
  assert.equal(provider.operations.indexOf(`write:${board}`), 0);
  await sync.check(record.id, { force: true });
  assert.deepEqual(JSON.parse(provider.files.get(path).source).tickets, ['AO-002']);
  assert.ok(provider.operations.indexOf(`write:${board}`) < provider.operations.indexOf(`write:${path}`));
});

test('a link sent in an earlier attempt follows a local renumbering but a received link stays with its remote ticket', async () => {
  const { store, record, provider, base } = await boardSetup();
  const mine = 'diagrams/mine.ledger.json';
  const theirs = 'diagrams/theirs.ledger.json';
  const sync = trackedSync({ store, provider, delay: 60_000, locks: strictLocks(), merge: model.mergeBoardBundles });
  sync.place(record.id, 'onedrive');
  await store.write(record.id, mine, JSON.stringify({ version: 1, id: 'mine', title: 'Mine', tickets: ['AO-001'] }));
  await sync.flush(record.id);
  const received = JSON.stringify({ version: 1, id: 'theirs', title: 'Theirs', tickets: ['AO-001'] });
  provider.files.set(theirs, { source: received, revision: 'received' });
  await store.accept(record.id, [{ path: theirs, source: received, revision: 'received' }]);
  await store.write(record.id, theirs, JSON.stringify({ version: 1, id: 'theirs', title: 'Edited here', tickets: ['AO-001'] }));
  await store.write(record.id, board, ticket(base.boardSource, 'Mine', 'AO-001'));
  provider.files.set(board, { source: ticket(base.boardSource, 'Theirs', 'AO-001'), revision: 'outside' });
  await sync.check(record.id);
  assert.deepEqual(JSON.parse(await store.read(record.id, mine)).tickets, ['AO-002']);
  assert.deepEqual(JSON.parse(await store.read(record.id, theirs)).tickets, ['AO-001']);
  assert.deepEqual(JSON.parse(provider.files.get(mine).source).tickets, ['AO-002']);
  assert.equal((await store.revision(record.id, mine)).received, null);
  assert.equal((await store.revision(record.id, theirs)).received, received);
});

test('a board deleted in OneDrive stays here when chosen and can be saved again', async () => {
  const { store, record, provider, sync } = await boardSetup();
  const local = await store.read(record.id, board);
  provider.files.delete(board);
  await sync.check(record.id);
  await sync.resolve(record.id, board, 'keep');
  assert.equal(await store.read(record.id, board), local);
  assert.equal(provider.files.has(board), false);
  assert.equal((await store.conflicts(record.id))[board].held, true);
  await sync.check(record.id, { force: true });
  await sync.flush(record.id);
  assert.equal(provider.files.has(board), false);
  await sync.resolve(record.id, board, 'save');
  assert.equal(provider.files.get(board).source, local);
  assert.deepEqual(await store.conflicts(record.id), {});
});

test('a remote file that disappears while it is read is not treated as empty', async () => {
  const { store, record, provider, sync } = await boardSetup();
  const path = 'diagrams/one.ledgerdraw';
  await store.write(record.id, path, 'old');
  await sync.flush(record.id);
  provider.files.set(path, { source: 'new', revision: 'outside' });
  const read = provider.read;
  provider.read = async (folder, name) => {
    if (name === path) { provider.files.delete(path); return null; }
    return read(folder, name);
  };
  await sync.check(record.id);
  assert.equal(await store.read(record.id, path), null);
  assert.equal((await store.revision(record.id, path)).deleted, true);
  assert.equal((await store.revision(record.id, path)).source, 'old');
  assert.equal((await store.deletions(record.id))[path], 'old');
  await sync.dismiss(record.id, [path]);
  assert.deepEqual(await store.deletions(record.id), {});
});

test('deleted file notices survive a reopen and are cleared by Undo or dismissal', async () => {
  const { store, record, provider, sync } = await boardSetup();
  const path = 'diagrams/one.ledgerdraw';
  await store.write(record.id, path, 'old');
  await sync.flush(record.id);
  provider.files.delete(path);
  await sync.check(record.id);
  assert.deepEqual(await store.deletions(record.id), { [path]: 'old' });
  await store.commit(record.id, path, null);
  await sync.restore(record.id, [path]);
  assert.deepEqual(await store.deletions(record.id), {});
  assert.equal(provider.files.get(path).source, 'old');
  provider.files.delete(path);
  await sync.check(record.id, { force: true });
  assert.deepEqual(await store.deletions(record.id), { [path]: 'old' });
  await sync.dismiss(record.id, [path]);
  assert.deepEqual(await store.deletions(record.id), {});
  await store.commit(record.id, path, null);
  await assert.rejects(sync.restore(record.id, [path]), /could not be restored/);
});

test('a gone project is checked again at the next focus without waiting ten seconds', async () => {
  const { record, provider, sync } = await boardSetup();
  let checks = 0;
  const tree = provider.tree;
  provider.tree = async (...args) => { checks++; return tree(...args); };
  await sync.check(record.id);
  provider.tree = async () => { checks++; throw Object.assign(new Error('Gone'), { code: 'deleted' }); };
  await sync.check(record.id, { force: true });
  assert.equal(sync.state(record.id).state, 'gone');
  provider.tree = async (...args) => { checks++; return tree(...args); };
  await sync.check(record.id);
  assert.equal(checks, 3);
  assert.equal(sync.state(record.id).state, 'saved');
});

test('diagram conflict titles come from compact and legacy headers without parsing the drawing', () => {
  assert.equal(project.diagramTitle('["ledgerdraw",2,{"title":"Sign-up flow"}]\nnot a page', 'fallback'), 'Sign-up flow');
  assert.equal(project.diagramTitle('{"version":1,"title":"Older flow"}', 'fallback'), 'Older flow');
  assert.equal(project.diagramTitle('not a drawing', 'fallback'), 'fallback');
});

test('legacy versions choose the newest leaf per diagram and leave their originals alone', () => {
  const hash = (value) => value.repeat(64);
  const token = (value) => value.repeat(32);
  const item = (group, revision, parent, date, extension = 'ledgerdraw') => ({
    name: `lb-diagram-v1-${hash(group)}-${token(revision)}-${parent === '0' ? '0' : token(parent)}-${hash(revision)}.${extension}`,
    modified: date,
  });
  const first = item('a', '1', '0', '2026-12-20T00:00:00Z');
  const child = item('a', '2', '1', '2026-12-21T00:00:00Z');
  const sibling = item('a', '3', '1', '2026-12-22T00:00:00Z', 'ledger.json');
  const second = item('b', '4', '0', '2026-12-19T00:00:00Z');
  const board = ['BOARD.md', 'KANBAN-CONFIG.md', 'KANBAN-HISTORY.md'].map((name) => ({ name }));
  assert.deepEqual(project.legacyFiles([...board, first, child, sibling, second]).versions.map((value) => value.name), [first, child, sibling, second].map((value) => value.name));
  assert.equal(project.legacyFiles(board).board, true);
  assert.deepEqual(project.legacyVersions([first, child, sibling, second]).map((value) => value.name), [sibling.name, second.name].sort());
  assert.equal(project.legacyVersions([first, child]).at(0).name, child.name);
});

test('folder sorting, remote identity and changed dates are stable and human', () => {
  assert.deepEqual(project.sortFolders([{ name: 'Plan 10' }, { name: 'Plan 2' }, { name: 'Alpha' }]).map((item) => item.name), ['Alpha', 'Plan 2', 'Plan 10']);
  assert.equal(project.sameRemote({ root: 'drive', path: ['A'], id: '1' }, { root: 'drive', path: ['Renamed'], id: '1' }), true);
  assert.equal(project.sameRemote({ root: 'drive', path: ['A'], id: '1' }, { root: 'drive', path: ['A'], id: '2' }), false);
  const now = Date.parse('2026-12-25T12:00:00Z');
  assert.equal(project.relativeDate('2026-12-24T23:00:00Z', now), 'Changed yesterday');
  assert.equal(project.relativeDate('2026-12-25T01:00:00Z', now), 'Changed today');
  assert.equal(project.diagramPath('A/B', '.ledgerdraw', new Set(['diagrams/A-B.ledgerdraw'])), 'diagrams/A-B 2.ledgerdraw');
});
