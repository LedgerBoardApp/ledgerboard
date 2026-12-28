'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { after } = require('node:test');
const { AsyncLocalStorage } = require('node:async_hooks');
const project = require('../../src/webview/project-storage.js');
const model = require('../../src/webview/board-model.js');
const fixtures = require('../fixtures/board-fixtures.js');

const board = 'BOARD.md';
const syncs = new Set();
after(() => { for (const sync of syncs) sync.close(); });

function trackedSync(options) {
  const sync = project.createSync({ numbering: model, ...options });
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
  const operations = [];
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
      const transaction = { commit() { operations.push({ name: 'transaction', operation: 'commit' }); }, objectStore(name) {
        const values = data.get(name);
        const request = (operation) => { const value = {}; globalThis.queueMicrotask(() => { try { value.result = operation(); value.onsuccess?.(); } catch (error) { value.error = error; value.onerror?.(); } }); return value; };
        const selected = (range) => [...values.entries()].filter(([key, value]) => !range || (Array.isArray(range.lower)
          ? value.project === range.lower[0] : key >= range.lower && key <= range.upper));
        return {
          get: (key) => { calls.push({ name, key }); operations.push({ name, operation: 'get', key }); return request(() => values.get(storageKey(key))); },
          getAll: (range) => { calls.push({ name, range }); operations.push({ name, operation: 'getAll', range }); return request(() => selected(range).map(([, value]) => value)); },
          getAllKeys: (range) => { operations.push({ name, operation: 'getAllKeys', range }); return request(() => selected(range).map(([key]) => key)); },
          openCursor(range) {
            operations.push({ name, operation: 'openCursor', range });
            const items = selected(range); const result = {}; let index = 0;
            const next = () => { const item = items[index++]; result.result = item ? { key: item[0], value: item[1], continue: () => globalThis.queueMicrotask(next) } : null; result.onsuccess?.(); };
            globalThis.queueMicrotask(next); return result;
          },
          put(value, key) { operations.push({ name, operation: 'put', key }); if (fail) throw new Error('Quota'); values.set(storageKey(key ?? value.id), value); },
          delete(key) { operations.push({ name, operation: 'delete', key }); if (fail) throw new Error('Quota'); values.delete(storageKey(key)); },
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
    get opened() { return opened; }, calls, operations };
}

function fakeLocal() {
  const values = new Map();
  return {
    values, quota: false,
    get length() { return values.size; },
    key(index) { return [...values.keys()][index] ?? null; },
    getItem(key) { return values.get(key) ?? null; },
    setItem(key, value) {
      if (this.quota) throw new globalThis.DOMException('Storage is full.', 'QuotaExceededError');
      values.set(key, String(value));
    },
    removeItem(key) { values.delete(key); },
  };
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

test('a revision mismatch checks once and a retained invalid board does not restart that check', async () => {
  const { store, record, provider } = await boardSetup();
  const sync = trackedSync({ store, provider, delay: 60_000, merge: model.mergeBoardBundles,
    validate: (value) => model.validateBundleSources(value.boardSource, value.configSource, value.historySource) });
  sync.place(record.id, 'onedrive');
  const local = await store.read(record.id, board);
  let checks = 0;
  let checked;
  const first = new Promise((resolve) => { checked = resolve; });
  const tree = provider.tree;
  provider.tree = async (...args) => { checks++; const result = await tree(...args); checked(); return result; };
  provider.files.set(board, { source: '# Not a board', revision: 'invalid' });
  await store.write(record.id, board, ticket(local, 'Local'));
  await sync.flush(record.id);
  await first;
  await sync.check(record.id);
  await sync.check(record.id, { force: true });
  await sync.flush(record.id);
  await new Promise((resolve) => globalThis.setImmediate(resolve));
  assert.equal(checks, 2);
  assert.equal((await store.conflicts(record.id))[board].kind, 'board-invalid');
  assert.equal(provider.files.get(board).source, '# Not a board');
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
  const sync = trackedSync({ store, provider, delay: 60_000, plan: model.planBundleMergeSave, merge: model.mergeBoardBundles, validate: (value) => model.validateBundleSources(value.boardSource, value.configSource, value.historySource) });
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

function raceBundle(titles) {
  return { boardSource: fixtures.buildBoard(titles.length ? { Inbox: titles.map(([id, title]) => fixtures.card({ id, title })).join('\n\n') } : {}),
    configSource: fixtures.CURRENT_CONFIG, historySource: fixtures.HISTORY };
}

async function raceComputer(provider, base, name = 'B', options = {}) {
  if (typeof options === 'function') options = { now: options };
  const store = project.createStore(null, { now: options.now || (() => Date.now()) });
  const record = await store.create({ name });
  await store.update(record.id, { place: 'onedrive', remote: { root: 'drive', id: 'folder', path: ['Project'] } });
  for (const [index, path] of project.BOARD.entries()) {
    const source = [base.boardSource, base.configSource, base.historySource][index];
    await store.write(record.id, path, source);
    if (provider.files.has(path)) await store.accept(record.id, [{ path, source, revision: provider.files.get(path).revision }]);
  }
  let online = true;
  const sync = trackedSync({ store, provider, delay: 60_000, authorized: () => online, plan: model.planBundleMergeSave, merge: (value) => {
    const result = model.mergeBoardBundles(value);
    options.afterMerge?.(result);
    return result;
  }, validate: (value) => model.validateBundleSources(value.boardSource, value.configSource, value.historySource),
  now: options.now || (() => Date.now()), onState: options.onState });
  sync.place(record.id, 'onedrive');
  return { store, record, sync, online(value) { online = value; } };
}

async function raceSeed(provider, base) {
  for (const [index, path] of project.BOARD.entries()) {
    provider.files.set(path, { source: [base.boardSource, base.configSource, base.historySource][index], revision: `base-${index}` });
  }
}

function raceSave(base, nextBoardSource) {
  return { base, nextBoardSource, nextConfigSource: base.configSource, saveBoard: true, saveConfig: false, merge: true, project: true };
}

function raceTitles(source) {
  return model.parseBoard(source).columns.flatMap((column) => column.cards).map((card) => card.title);
}

async function raceStored(store, id) {
  return Object.fromEntries(await Promise.all(project.BOARD.map(async (path, index) =>
    [['boardSource', 'configSource', 'historySource'][index], await store.read(id, path)])));
}

function raceGate() {
  let start; let release;
  const started = new Promise((resolve) => { start = resolve; });
  const gate = new Promise((resolve) => { release = resolve; });
  return { started, gate, start, release };
}

async function raceWait(promise) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((resolve, reject) => {
      timer = globalThis.setTimeout(() => reject(new Error('The forced follow-up check did not start.')), 1_000);
    })]);
  } finally { globalThis.clearTimeout(timer); }
}

async function recoveryComputer(indexed = null, place = 'onedrive', options = {}) {
  const store = project.createStore(indexed, { numbering: model, ...options });
  const record = await store.create({ name: 'Recovery' });
  const base = raceBundle([]);
  await store.update(record.id, { place });
  for (const [index, path] of project.BOARD.entries()) await store.write(record.id, path, [base.boardSource, base.configSource, base.historySource][index]);
  const provider = fakeProvider();
  const sync = trackedSync({ store, provider, delay: 60_000, plan: model.planBundleMergeSave,
    merge: model.mergeBoardBundles, validate: (value) => model.validateBundleSources(value.boardSource, value.configSource, value.historySource) });
  return { store, record, base, sync, provider };
}

async function numberClash(before) {
  const state = await recoveryComputer();
  const { store, record, base, sync } = state;
  const first = raceBundle([['AO-001', 'T5']]);
  await sync.save(record.id, { ...raceSave(base, first.boardSource), version: 0, saveId: 'first', owner: 'A' });
  const stored = await raceStored(store, record.id);
  const version = (await store.list(record.id))[0].version;
  await before?.(state);
  const second = raceBundle([['AO-001', 'T7b']]);
  const result = await sync.save(record.id, { ...raceSave(base, second.boardSource), version: 0, saveId: 'second', owner: 'B' });
  return { ...state, stored, version, result };
}

test('a later edit from another tab does not overwrite a new ticket that took its provisional number', async () => {
  const { store, record, sync, stored, version, result } = await numberClash();
  assert.deepEqual(raceTitles(result.bundle.boardSource), ['T5', 'T7b']);
  assert.deepEqual((await store.renames(record.id)).steps || [], []);
  const edited = stored.boardSource.replace('T5', 'T5x');
  await sync.save(record.id, { ...raceSave(stored, edited), version, saveId: 'edit', owner: 'A' });
  const current = await raceStored(store, record.id);
  assert.deepEqual(model.parseBoard(current.boardSource).columns[0].cards.map((card) => [card.id, card.title]),
    [['AO-001', 'T5x'], ['AO-002', 'T7b']]);
  assert.deepEqual(raceTitles(current.boardSource), ['T5x', 'T7b']);
});

test('a number clash leaves an open question on the stored ticket', async () => {
  const question = { id: 'ticket:AO-001:title', scope: 'ticket', kind: 'field', field: 'title', ticketId: 'AO-001',
    base: 'T5', local: 'T5', external: 'T5 theirs' };
  const { store, record, result } = await numberClash(async (state) => {
    await state.store.conflicts(state.record.id, { [question.id]: question });
  });
  assert.deepEqual(result.renames, { 'AO-001': 'AO-002' });
  const questions = await store.conflicts(record.id);
  assert.deepEqual(Object.keys(questions), [question.id]);
  assert.equal(questions[question.id].ticketId, 'AO-001');
  assert.equal(questions[question.id].local, 'T5');
});

test('a number clash leaves a linked drawing on the stored ticket', async () => {
  const path = 'diagrams/Beds.ledgerdraw';
  const source = '["ledgerdraw",2,{"id":"beds","tickets":["AO-001"],"title":"Beds"}]\n["page","p1","Page 1"]\n';
  const { store, record } = await numberClash(async (state) => { await state.store.write(state.record.id, path, source); });
  assert.equal(await store.read(record.id, path), source);
  assert.deepEqual(JSON.parse((await store.read(record.id, path)).split('\n')[0])[2].tickets, ['AO-001']);
});

function recoveryNote(base, next, saveId = 'save-one', owner = 'this-tab') {
  return { base, boardSource: next.boardSource, configSource: next.configSource, historySource: next.historySource,
    version: 0, ...(saveId ? { saveId } : {}), owner };
}

function recoverySave(note) {
  return { ...raceSave(note.base, note.boardSource), nextConfigSource: note.configSource, saveConfig: true,
    version: note.version, ...(note.saveId ? { saveId: note.saveId } : {}), ...(note.baseSaveId ? { baseSaveId: note.baseSaveId } : {}), owner: note.owner };
}

function recoveryHistory(bundle) {
  return model.parseHistory(bundle.historySource).events.filter((event) => event.event === 'created');
}

test('each tab keeps its own pending note and a save clears only its own note', async () => {
  for (const indexed of [null, fakeIndexedDB()]) {
    const { store, record, base, sync } = await recoveryComputer(indexed);
    const first = recoveryNote(base, raceBundle([['AO-001', 'First tab']]), 'save-first', 'first-tab');
    const second = recoveryNote(base, raceBundle([['AO-001', 'Second tab']]), 'save-second', 'second-tab');
    await store.pending(record.id, first);
    await store.pending(record.id, second);
    assert.equal((await store.pending(record.id, undefined, undefined, 'first-tab')).boardSource, first.boardSource);
    assert.equal((await store.pending(record.id, undefined, undefined, 'second-tab')).boardSource, second.boardSource);
    assert.deepEqual((await store.pendingNotes(record.id)).map((note) => note.owner).sort(), ['first-tab', 'second-tab']);
    await sync.save(record.id, recoverySave(first));
    assert.equal(await store.pending(record.id, undefined, undefined, 'first-tab'), null);
    assert.equal((await store.pending(record.id, undefined, undefined, 'second-tab')).boardSource, second.boardSource);
    await sync.save(record.id, recoverySave(second));
    assert.deepEqual(raceTitles((await raceStored(store, record.id)).boardSource), ['First tab', 'Second tab']);
    assert.deepEqual(await store.pendingNotes(record.id), []);
  }
});

test('clearing an ownerless legacy note does not touch a matching note owned by another tab', async () => {
  for (const indexed of [null, fakeIndexedDB()]) {
    const { store, record, base } = await recoveryComputer(indexed, 'onedrive', { local: fakeLocal() });
    const next = raceBundle([['AO-001', 'Shared title']]);
    const legacy = recoveryNote(base, next, null, null);
    const other = recoveryNote(base, next, 'other-save', 'other-tab');
    await store.pending(record.id, legacy);
    await store.pending(record.id, other);
    assert.equal((await store.pending(record.id, undefined, undefined, null)).boardSource, legacy.boardSource);
    await store.pending(record.id, null, { boardSource: legacy.boardSource, configSource: legacy.configSource }, null);
    assert.equal(await store.pending(record.id, undefined, undefined, null), null);
    assert.equal((await store.pending(record.id, undefined, undefined, 'other-tab')).boardSource, other.boardSource);
  }
});

test('writing a pending note issues one put and commits without reading first', async () => {
  const indexed = fakeIndexedDB();
  const { store, record, base } = await recoveryComputer(indexed);
  const note = recoveryNote(base, raceBundle([['AO-001', 'Written once']]), 'save-once', 'one-tab');
  indexed.operations.length = 0;
  await store.pending(record.id, note);
  assert.deepEqual(indexed.operations.filter((item) => item.name === 'settings' || item.name === 'transaction'),
    [{ name: 'settings', operation: 'put', key: `pending:${record.id}:one-tab` }, { name: 'transaction', operation: 'commit' }]);
});

test('a pending note is written synchronously and falls back to one committed IndexedDB put when local storage is full', async () => {
  const indexed = fakeIndexedDB();
  const local = fakeLocal();
  const { store, record, base } = await recoveryComputer(indexed, 'onedrive', { local, now: () => 1_000 });
  const note = recoveryNote(base, raceBundle([['AO-001', 'Local first']]), 'local-save', 'local-tab');
  const key = `pending:${record.id}:local-tab`;
  indexed.operations.length = 0;
  const written = store.pending(record.id, note);
  assert.equal(JSON.parse(local.getItem(key)).boardSource, note.boardSource);
  assert.deepEqual(indexed.operations, []);
  await written;
  assert.equal((await store.pending(record.id)).boardSource, note.boardSource);
  local.quota = true;
  const fallback = recoveryNote(base, raceBundle([['AO-001', 'Newer fallback']]), 'fallback-save', 'local-tab');
  indexed.operations.length = 0;
  assert.equal(store.pendingNow(record.id, fallback), false);
  await store.pending(record.id);
  assert.deepEqual(indexed.operations.filter((item) => item.name === 'settings' && item.operation === 'put' || item.name === 'transaction'),
    [{ name: 'settings', operation: 'put', key }, { name: 'transaction', operation: 'commit' }]);
  assert.equal((await store.pending(record.id)).boardSource, fallback.boardSource);
  assert.equal((await store.pendingNotes(record.id)).length, 1);
  local.quota = false;
  local.setItem(key, '{}');
  assert.equal((await store.pendingNotes(record.id))[0].boardSource, fallback.boardSource);
  assert.equal(local.getItem(key), null);
  const newest = recoveryNote(base, raceBundle([['AO-001', 'Newest local']]), 'newest-save', 'local-tab');
  await store.pending(record.id, newest);
  assert.equal((await store.pending(record.id)).boardSource, newest.boardSource);
  assert.equal((await store.pendingNotes(record.id)).length, 1);
});

test('a confirmed save clears its own note in local storage and IndexedDB without touching a different tab', async () => {
  const indexed = fakeIndexedDB();
  const local = fakeLocal();
  const { store, record, base, sync } = await recoveryComputer(indexed, 'onedrive', { local, now: () => 1_000 });
  const first = recoveryNote(base, raceBundle([['AO-001', 'First tab']]), 'first-save', 'first-tab');
  const second = recoveryNote(base, raceBundle([['AO-001', 'Second tab']]), 'second-save', 'second-tab');
  local.quota = true;
  await store.pending(record.id, first);
  local.quota = false;
  await store.pending(record.id, first);
  await store.pending(record.id, second);
  await sync.save(record.id, recoverySave(first));
  assert.equal(local.getItem(`pending:${record.id}:first-tab`), null);
  assert.equal(await store.pending(record.id, undefined, undefined, 'first-tab'), null);
  assert.equal(JSON.parse(local.getItem(`pending:${record.id}:second-tab`)).boardSource, second.boardSource);
  await store.erase(record.id);
  assert.equal(local.getItem(`pending:${record.id}:second-tab`), null);
});

test('diagram recovery writes a matching base, drops an already stored stroke and preserves a conflict beside it', async () => {
  const { store, record } = await setup();
  const path = 'diagrams/Sketch.ledgerdraw';
  await store.write(record.id, path, 'base');
  assert.equal(await store.recoverDiagram(record.id, { path, base: 'base', source: 'new' }), true);
  assert.equal(await store.read(record.id, path), 'new');
  assert.equal(await store.recoverDiagram(record.id, { path, base: 'base', source: 'new' }), true);
  assert.deepEqual((await store.entries(record.id)).map((item) => item.path), [path]);
  await store.write(record.id, path, 'external');
  assert.equal(await store.recoverDiagram(record.id, { path, base: 'base', source: 'new' }), true);
  assert.equal(await store.read(record.id, path), 'external');
  assert.equal(await store.read(record.id, 'diagrams/Sketch 2.ledgerdraw'), 'new');
  assert.equal(await store.recoverDiagram(record.id, { path, base: 'base', source: 'new' }), true);
  assert.equal((await store.entries(record.id)).length, 2);
});

test('diagram recovery treats the in-flight save as a base and gives a real conflict a distinct document id', async () => {
  const cloned = [];
  const store = project.createStore(null, { cloneDiagram(source, id, current) {
    cloned.push({ source, id, current });
    const document = JSON.parse(source);
    const claimed = new Set(current ? JSON.parse(current).tickets : []);
    return JSON.stringify({ ...document, id, title: `${document.title} (other)`, tickets: (document.tickets || []).filter((ticket) => !claimed.has(ticket)) });
  } });
  const record = await store.create({ name: 'Drawing recovery' });
  const path = 'diagrams/Sketch.ledgerdraw';
  const source = (title, tickets = []) => JSON.stringify({ id: 'same-document', title, tickets });
  await store.write(record.id, path, source('base'));
  const saving = source('first stroke');
  await store.write(record.id, path, saving);
  const latest = source('second stroke', ['AO-001', 'AO-002']);
  assert.equal(await store.recoverDiagram(record.id, { path, base: source('base'), saving: project.sourceHash(saving), source: latest }), true);
  assert.equal(await store.read(record.id, path), latest);
  assert.deepEqual(cloned, []);
  assert.equal(await store.recoverDiagram(record.id, { path, base: source('base'), saving: project.sourceHash(saving), source: latest }), true);
  assert.equal((await store.entries(record.id)).length, 1);
  await store.write(record.id, path, source('other tab', ['AO-001']));
  assert.equal(await store.recoverDiagram(record.id, { path, base: source('base'), saving: project.sourceHash(saving), source: latest }), true);
  const copy = await store.read(record.id, 'diagrams/Sketch 2.ledgerdraw');
  assert.notEqual(JSON.parse(copy).id, 'same-document');
  assert.deepEqual(JSON.parse(copy).tickets, ['AO-002']);
  assert.equal(cloned.length, 1);
  assert.equal(cloned[0].id, JSON.parse(copy).id);
  assert.equal(cloned[0].current, source('other tab', ['AO-001']));
  assert.equal(await store.read(record.id, path), source('other tab', ['AO-001']));
  await store.write(record.id, path, source('other tab again', ['AO-002']));
  assert.equal(await store.recoverDiagram(record.id, { path, base: source('base'), saving: project.sourceHash(saving), source: latest }), true);
  assert.deepEqual((await store.entries(record.id)).map((item) => item.path), [path, 'diagrams/Sketch 2.ledgerdraw']);
});

test('pending notes omit base history and empty or unreadable notes cannot block recovery', async () => {
  const local = fakeLocal();
  const { store, record, base } = await recoveryComputer(null, 'onedrive', { local, now: () => 1_000 });
  const note = recoveryNote(base, raceBundle([['AO-001', 'Useful']]), null, 'valid');
  await store.pending(record.id, note);
  const saved = await store.pending(record.id, undefined, undefined, 'valid');
  assert.equal(saved.historySource, undefined);
  assert.equal(saved.base.historySource, undefined);
  assert.equal(saved.base.boardSource, base.boardSource);
  assert.equal(saved.base.configSource, base.configSource);
  local.setItem(`pending:${record.id}:empty`, '{}');
  local.setItem(`pending:${record.id}:invalid`, '{');
  const warnings = [];
  const warn = console.warn;
  console.warn = (...args) => warnings.push(args);
  try {
    assert.deepEqual((await store.pendingNotes(record.id)).map((item) => item.owner), ['valid']);
  } finally { console.warn = warn; }
  assert.equal(warnings.length, 1);
  assert.equal(local.getItem(`pending:${record.id}:empty`), null);
  assert.equal(local.getItem(`pending:${record.id}:invalid`), null);
  const damaged = { owner: 'damaged', boardSource: 'not a board', base: 'not a base' };
  await store.pending(record.id, damaged);
  assert.equal((await store.pending(record.id, undefined, undefined, 'damaged')).boardSource, 'not a board');
});

test('an identified save and its pending note are exactly once in every transaction order', async () => {
  const orders = [
    ['note', 'save', 'clear'], ['note', 'clear', 'save'], ['save', 'note', 'clear'],
    ['save', 'clear', 'note'], ['clear', 'note', 'save'], ['clear', 'save', 'note'],
  ];
  for (const indexed of [null, fakeIndexedDB()]) {
    for (const order of orders) {
      const { store, record, base, sync } = await recoveryComputer(indexed);
      const next = raceBundle([['AO-001', 'Only once']]);
      const note = recoveryNote(base, next);
      for (const operation of order) {
        if (operation === 'note') await store.pending(record.id, note);
        if (operation === 'save') await sync.save(record.id, recoverySave(note));
        if (operation === 'clear') await store.pending(record.id, null, { boardSource: note.boardSource, configSource: note.configSource });
      }
      assert.equal(await store.pending(record.id), null, order.join(' > '));
      assert.deepEqual(raceTitles((await raceStored(store, record.id)).boardSource), ['Only once'], order.join(' > '));
      assert.deepEqual(recoveryHistory(await raceStored(store, record.id)).map((event) => [event.card, event.title]),
        [['AO-001', 'Only once']], order.join(' > '));
      assert.equal((await store.saves(record.id)).some((step) => step.saveId === note.saveId), true, order.join(' > '));
      if (order.includes('note')) {
        const replay = await sync.save(record.id, recoverySave(note));
        assert.deepEqual(raceTitles(replay.bundle.boardSource), ['Only once'], order.join(' > '));
        assert.deepEqual(recoveryHistory(replay.bundle).map((event) => event.card), ['AO-001'], order.join(' > '));
      }
    }
  }
});

test('a matched note keeps later edits and a second ticket without duplicating or renumbering the first', async () => {
  for (const phase of ['before save', 'after save', 'after clear']) {
    for (const place of ['onedrive', 'github', null]) {
      const { store, record, base, sync } = await recoveryComputer(null, place);
      const first = raceBundle([['AO-001', 'Only once']]);
      const firstNote = recoveryNote(base, first);
      if (phase === 'before save') await store.pending(record.id, firstNote);
      const saved = await sync.save(record.id, recoverySave(firstNote));
      assert.equal(saved.version, (await store.saves(record.id)).find((step) => step.saveId === firstNote.saveId).version);
      if (phase === 'after clear') await store.pending(record.id, null, { boardSource: first.boardSource, configSource: first.configSource });
      const later = model.parseBoard(first.boardSource);
      const card = model.findCard(later, 'AO-001').card;
      card.title = 'Renamed meanwhile';
      card.detailValues.description = 'Kept description';
      later.columns[0].cards.shift();
      later.columns[2].cards.push({ ...card, columnId: 'doing' });
      later.columns[2].cards.push({ ...model.createCard(later, { title: 'Second ticket', area: 'internal' }), id: 'AO-002', columnId: 'doing' });
      const laterNote = recoveryNote(base, { ...first, boardSource: model.serializeBoard(later) });
      await store.pending(record.id, laterNote);
      const pending = await store.pending(record.id);
      assert.ok(pending, phase);
      const replay = await sync.save(record.id, recoverySave(pending));
      assert.deepEqual(raceTitles(replay.bundle.boardSource), ['Renamed meanwhile', 'Second ticket'], `${phase} ${place}`);
      assert.equal(model.findCard(model.parseBoard(replay.bundle.boardSource), 'AO-001').card.detailValues.description, 'Kept description');
      assert.equal(model.findCard(model.parseBoard(replay.bundle.boardSource), 'AO-001').column.id, 'doing');
      assert.deepEqual(recoveryHistory(replay.bundle).map((event) => [event.card, event.title]),
        [['AO-001', 'Only once'], ['AO-002', 'Second ticket']], `${phase} ${place}`);
      assert.equal(await store.pending(record.id), null);
      assert.equal(replay.version, (await store.saves(record.id)).find((step) => step.saveId === firstNote.saveId).version);
    }
  }
});

test('a known save alias reserves its target for the same ticket, not a distinct later ticket', async () => {
  const { store, record, base, sync } = await recoveryComputer();
  const first = raceBundle([['AO-001', 'Only once']]);
  const firstNote = recoveryNote(base, first);
  await store.pending(record.id, firstNote);
  const external = raceBundle([['AO-001', 'Other tab']]);
  await store.write(record.id, board, external.boardSource);
  await store.write(record.id, 'KANBAN-HISTORY.md', model.appendHistory(base.historySource,
    [{ at: '2026-04-03T12:00:00.000Z', card: 'AO-001', event: 'created', title: 'Other tab' }]));
  const saved = await sync.save(record.id, recoverySave(firstNote));
  assert.deepEqual(model.parseBoard(saved.bundle.boardSource).columns[0].cards.map((card) => [card.id, card.title]),
    [['AO-001', 'Other tab'], ['AO-002', 'Only once']]);
  const later = raceBundle([['AO-001', 'Renamed meanwhile'], ['AO-002', 'Distinct later ticket']]);
  const note = recoveryNote(base, later);
  await store.pending(record.id, note);
  const pending = await store.pending(record.id);
  const replay = await sync.save(record.id, recoverySave(pending));
  assert.deepEqual(model.parseBoard(replay.bundle.boardSource).columns[0].cards.map((card) => [card.id, card.title]),
    [['AO-001', 'Other tab'], ['AO-002', 'Renamed meanwhile'], ['AO-003', 'Distinct later ticket']]);
  assert.deepEqual(recoveryHistory(replay.bundle).map((event) => event.card), ['AO-001', 'AO-002', 'AO-003']);
  assert.equal(await store.pending(record.id), null);
});

test('older unnumbered notes still merge conservatively and clear in the save transaction', async () => {
  const { store, record, base, sync } = await recoveryComputer();
  const note = recoveryNote(base, raceBundle([['AO-001', 'Legacy ticket']]), null);
  await store.pending(record.id, note);
  const result = await sync.save(record.id, recoverySave(note));
  assert.deepEqual(raceTitles(result.bundle.boardSource), ['Legacy ticket']);
  assert.deepEqual(recoveryHistory(result.bundle).map((event) => event.card), ['AO-001']);
  assert.equal(await store.pending(record.id), null);
});

test('an identified retry keeps the latest save and clears a stale earlier note without deleting later work', async () => {
  const { store, record, base, sync } = await recoveryComputer();
  const first = raceBundle([['AO-001', 'First']]);
  const firstNote = recoveryNote(base, first);
  await sync.save(record.id, recoverySave(firstNote));
  const later = raceBundle([['AO-001', 'First'], ['AO-002', 'Second']]);
  await sync.save(record.id, recoverySave(recoveryNote(base, later)));
  await store.pending(record.id, firstNote);
  assert.equal(await store.pending(record.id), null);
  const replay = await sync.save(record.id, recoverySave(firstNote));
  assert.deepEqual(raceTitles(replay.bundle.boardSource), ['First', 'Second']);
  assert.deepEqual(recoveryHistory(replay.bundle).map((event) => event.card), ['AO-001', 'AO-002']);
  await store.pending(record.id, recoveryNote(base, later));
  assert.equal(await store.pending(record.id), null);
});

test('save identity settings stay bounded across sixty saves of a large board', async () => {
  for (const indexed of [null, fakeIndexedDB()]) {
    const { store, record, sync } = await recoveryComputer(indexed);
    let base = raceBundle(Array.from({ length: 150 }, (_, index) => [`AO-${String(index + 1).padStart(3, '0')}`, `Ticket ${String(index + 1).padStart(3, '0')}`]));
    for (const [index, path] of project.BOARD.entries()) await store.write(record.id, path, [base.boardSource, base.configSource, base.historySource][index]);
    const size = async () => Buffer.byteLength(JSON.stringify({ renames: await store.renames(record.id), saves: await store.saves?.(record.id) }));
    let atTen;
    for (let index = 1; index <= 60; index++) {
      const board = model.parseBoard(base.boardSource);
      board.columns[0].cards[0].title = `Changed ${String(index).padStart(3, '0')}`;
      const next = { ...base, boardSource: model.serializeBoard(board) };
      await sync.save(record.id, recoverySave(recoveryNote(base, next, `save-${String(index).padStart(3, '0')}`, 'growth-tab')));
      base = next;
      if (index === 10) atTen = await size();
    }
    const atSixty = await size();
    assert.equal((await store.renames(record.id)).steps?.length || 0, 0);
    assert.equal((await store.saves?.(record.id))?.length, 1);
    assert.ok(atSixty <= atTen, `Save settings grew from ${atTen} to ${atSixty} bytes.`);
    const copies = 2 * (Buffer.byteLength(base.boardSource) + Buffer.byteLength(base.configSource));
    assert.ok(atSixty <= copies, `Save settings use ${atSixty} bytes; two copies use ${copies}.`);
  }
});

test('only the latest save for each of four tabs remains in the working copy', async () => {
  const { store, record, base, sync } = await recoveryComputer();
  const next = raceBundle([['AO-001', 'Only once']]);
  for (let index = 0; index < 5; index++) {
    await sync.save(record.id, recoverySave(recoveryNote(base, next, `save-${index}`, `tab-${index}`)));
  }
  assert.deepEqual((await store.saves(record.id)).map((save) => save.owner), ['tab-4', 'tab-3', 'tab-2', 'tab-1']);
  await sync.save(record.id, recoverySave(recoveryNote(base, next, 'save-new', 'tab-2')));
  assert.deepEqual((await store.saves(record.id)).map((save) => save.owner), ['tab-2', 'tab-4', 'tab-3', 'tab-1']);
});

test('a separately received settings deletion restores a person already used in the saved board', async () => {
  const provider = fakeProvider();
  const initial = raceBundle([['AO-001', 'Base title']]);
  const config = model.parseConfig(initial.configSource);
  config.people.push({ id: 'sam', name: 'Sam', color: '#654321' });
  const base = { ...initial, configSource: model.serializeConfig(initial.configSource, config) };
  await raceSeed(provider, base);
  const side = await raceComputer(provider, base);
  const document = model.parseBoard(base.boardSource);
  model.findCard(document, 'AO-001').card.detailValues.assignee = 'sam';
  const local = model.serializeBoard(document);
  await side.store.write(side.record.id, board, local);
  await side.sync.flush(side.record.id);
  assert.equal(provider.files.get(board).source, local);
  assert.ok(model.parseConfig(provider.files.get('KANBAN-CONFIG.md').source).people.some((item) => item.id === 'sam'));
  const without = model.parseConfig(base.configSource);
  without.people = without.people.filter((item) => item.id !== 'sam');
  provider.files.set('KANBAN-CONFIG.md', { source: model.serializeConfig(base.configSource, without), revision: 'deleted-sam' });
  await side.sync.check(side.record.id, { force: true });
  assert.deepEqual(await side.store.conflicts(side.record.id), {});
  assert.equal(side.sync.state(side.record.id).state, 'saved');
  assert.ok(model.parseConfig(provider.files.get('KANBAN-CONFIG.md').source).people.some((item) => item.id === 'sam' && item.name === 'Sam'));
  assert.equal(model.findCard(model.parseBoard(provider.files.get(board).source), 'AO-001').card.detailValues.assignee, 'sam');
  model.validateBundleSources(provider.files.get(board).source, provider.files.get('KANBAN-CONFIG.md').source, provider.files.get('KANBAN-HISTORY.md').source);
});

test('individually broken settings and history are reported on their own paths', async () => {
  for (const [path, source] of [['KANBAN-CONFIG.md', 'broken'], ['KANBAN-HISTORY.md', '# History\n\n## Events\n    {broken}\n']]) {
    const { store, record, provider } = await boardSetup();
    const sync = trackedSync({ store, provider, delay: 60_000, validate: (value) => model.validateBundleSources(value.boardSource, value.configSource, value.historySource) });
    sync.place(record.id, 'onedrive');
    const local = await store.read(record.id, path);
    provider.files.set(path, { source, revision: 'invalid' });
    await sync.check(record.id);
    assert.equal(await store.read(record.id, path), local);
    assert.equal((await store.conflicts(record.id))[path].kind, 'board-invalid');
    assert.equal((await store.conflicts(record.id))[path].path, path);
    assert.equal(provider.files.get(path).source, source);
  }
});

for (const phase of ['before', 'after']) {
  test(`a stale board upload refused ${phase} the incoming merge is checked again and saves local priority`, { timeout: 5_000 }, async () => {
    const provider = fakeProvider();
    const base = raceBundle([['AO-001', 'Base title']]);
    await raceSeed(provider, base);
    let saved;
    const finished = new Promise((resolve) => { saved = resolve; });
    const side = await raceComputer(provider, base, 'A', { onState: (value) => { if (value.state === 'saved') saved(); } });
    const local = base.boardSource.replace('· P2', '· P1');
    await side.store.write(side.record.id, board, local);
    const attempt = raceGate();
    const refusal = raceGate();
    const reading = raceGate();
    const remoteRead = raceGate();
    const merged = raceGate();
    const secondTree = raceGate();
    const originalWrite = provider.write;
    const originalRead = provider.read;
    const originalTree = provider.tree;
    let checks = 0;
    let first = true;
    provider.tree = async (...args) => { if (++checks === 2) secondTree.start(); return originalTree(...args); };
    provider.write = async (folder, path, source, revision, ...rest) => {
      if (path === board && first) {
        first = false;
        attempt.start();
        await refusal.gate;
      }
      return originalWrite(folder, path, source, revision, ...rest);
    };
    provider.read = async (folder, path, ...rest) => {
      if (path === board && phase === 'before') {
        reading.start();
        await remoteRead.gate;
      }
      return originalRead(folder, path, ...rest);
    };
    side.store.subscribe((id, path, remote, kind) => {
      if (id === side.record.id && path === '__board__' && kind === 'remote') merged.start();
    });
    const uploading = side.sync.flush(side.record.id);
    await attempt.started;
    provider.files.set(board, { source: base.boardSource.replace('Base title', 'External title'), revision: 'external-1' });
    const checking = side.sync.check(side.record.id, { force: true });
    if (phase === 'before') {
      await reading.started;
      refusal.release();
      await uploading;
      assert.deepEqual(side.sync.state(side.record.id).conflicts, [board]);
      remoteRead.release();
    } else {
      await merged.started;
      await new Promise((resolve) => globalThis.setImmediate(resolve));
      assert.equal((await side.store.revision(side.record.id, board)).revision, 'external-1');
      assert.deepEqual(side.sync.state(side.record.id).conflicts, []);
      refusal.release();
      await uploading;
    }
    await checking;
    await raceWait(secondTree.started);
    await finished;
    assert.equal(checks, 2);
    assert.deepEqual(side.sync.state(side.record.id).conflicts, []);
    assert.deepEqual(await side.store.conflicts(side.record.id), {});
    assert.equal(side.sync.state(side.record.id).state, 'saved');
    assert.equal(await side.store.read(side.record.id, board), provider.files.get(board).source);
    assert.match(provider.files.get(board).source, /External title · P1/);
  });
}

test('project saves and incoming merges preserve a late ticket at every interleaving without a network lock', async () => {
  for (const phase of ['before read', 'between read and merge', 'between merge and write', 'after merge']) {
    const provider = fakeProvider();
    const base = raceBundle([['AO-001', 'Base one'], ['AO-002', 'Base two']]);
    await raceSeed(provider, base);
    let afterMerge;
    const b = await raceComputer(provider, base, 'B', { afterMerge: (result) => afterMerge?.(result) });
    const a = await raceComputer(provider, base, 'A');
    b.online(false);
    const bOne = raceBundle([['AO-001', 'Base one'], ['AO-002', 'Base two'], ['AO-003', 'B one'], ['AO-004', 'B two']]);
    await b.store.batch(b.record.id, [[board, bOne.boardSource]]);
    const bThree = raceBundle([['AO-001', 'Base one'], ['AO-002', 'Base two'], ['AO-003', 'B one'], ['AO-004', 'B two'], ['AO-005', 'B three']]);
    const aTwo = raceBundle([['AO-001', 'Base one'], ['AO-002', 'Base two'], ['AO-003', 'A one'], ['AO-004', 'A two']]);
    await a.sync.save(a.record.id, raceSave(base, aTwo.boardSource));
    await a.sync.flush(a.record.id);
    b.online(true);
    const originalRead = provider.read;
    const gate = raceGate();
    let releaseRead = false;
    provider.read = async (folder, path, ...rest) => {
      const value = await originalRead(folder, path, ...rest);
      if (path === board && !releaseRead) { releaseRead = true; gate.start(); await gate.gate; }
      return value;
    };
    if (phase === 'before read') await b.sync.save(b.record.id, raceSave(bOne, bThree.boardSource));
    const checking = b.sync.check(b.record.id, { force: true });
    if (phase === 'between read and merge') {
      await gate.started;
      await b.sync.save(b.record.id, raceSave(bOne, bThree.boardSource));
    }
    if (phase === 'between merge and write') {
      afterMerge = () => { afterMerge = null; void b.sync.save(b.record.id, raceSave(bOne, bThree.boardSource)); };
    }
    gate.release();
    await checking;
    if (phase === 'after merge') await b.sync.save(b.record.id, raceSave(bOne, bThree.boardSource));
    await b.sync.flush(b.record.id);
    const local = await raceStored(b.store, b.record.id);
    assert.deepEqual(raceTitles(local.boardSource), ['Base one', 'Base two', 'A one', 'A two', 'B one', 'B two', 'B three'], phase);
    assert.deepEqual(raceTitles(provider.files.get(board).source), raceTitles(local.boardSource), phase);
    assert.deepEqual((await b.store.conflicts(b.record.id)), {}, phase);
    assert.equal(model.parseHistory(local.historySource).events.filter((row) => row.title === 'B three' && row.event === 'created').length, 1, phase);
  }
});

test('project saves follow recorded ticket numbers without renumbering a page draft', async () => {
  const provider = fakeProvider();
  const base = raceBundle([['AO-001', 'Base one'], ['AO-002', 'Base two']]);
  await raceSeed(provider, base);
  const a = await raceComputer(provider, base, 'A');
  const b = await raceComputer(provider, base, 'B');
  const version = async (side) => (await side.store.list(side.record.id))[0].version ?? 0;
  const startingVersion = await version(b);
  b.online(false);
  const bTwo = raceBundle([['AO-001', 'Base one'], ['AO-002', 'Base two'], ['AO-003', 'B one'], ['AO-004', 'B two']]);
  const bThree = raceBundle([['AO-001', 'Base one'], ['AO-002', 'Base two'], ['AO-003', 'B one'], ['AO-004', 'B two'], ['AO-005', 'B three']]);
  const aTwo = raceBundle([['AO-001', 'Base one'], ['AO-002', 'Base two'], ['AO-003', 'A one'], ['AO-004', 'A two']]);
  const saved = await b.sync.save(b.record.id, { ...raceSave(base, bTwo.boardSource), version: startingVersion });
  await a.sync.save(a.record.id, raceSave(base, aTwo.boardSource));
  await a.sync.flush(a.record.id);
  b.online(true);
  await b.sync.check(b.record.id, { force: true });
  assert.deepEqual(raceTitles((await raceStored(b.store, b.record.id)).boardSource),
    ['Base one', 'Base two', 'A one', 'A two', 'B one', 'B two']);
  const answer = await b.sync.save(b.record.id, { ...raceSave(saved.bundle, bThree.boardSource), version: saved.version ?? startingVersion });
  assert.deepEqual(answer.conflicts, []);
  assert.deepEqual(raceTitles(answer.bundle.boardSource),
    ['Base one', 'Base two', 'A one', 'A two', 'B one', 'B two', 'B three']);
  assert.equal(model.parseBoard(answer.bundle.boardSource).columns[0].cards.find((item) => item.title === 'B three').id, 'AO-007');
  assert.equal(model.parseHistory(answer.bundle.historySource).events.filter((item) => item.card === 'AO-007' && item.event === 'created').length, 1);
});

test('two computers converge through fixed-seed adds, writes, moves, saves and offline checks', async () => {
  const provider = fakeProvider();
  const base = raceBundle([['AO-001', 'Base one'], ['AO-002', 'Base two']]);
  await raceSeed(provider, base);
  let clock = Date.parse('2026-12-25T10:00:00.000Z');
  const a = await raceComputer(provider, base, 'A', () => clock);
  const b = await raceComputer(provider, base, 'B', () => clock);
  const sides = [a, b];
  const drafts = [base, base];
  const bases = [base, base];
  const versions = [0, 0];
  const expected = new Map();
  const counts = [0, 0];
  let seed = 123456789;
  const random = (maximum) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % maximum; };
  for (let step = 0; step < 240; step++) {
    clock += 1000;
    const index = random(2);
    const side = sides[index];
    const draft = model.parseBoard(drafts[index].boardSource);
    const own = [...expected].filter(([, value]) => value.owner === index);
    const operation = random(7);
    switch (operation) {
      case 0: {
        const title = `${index ? 'B' : 'A'} ${++counts[index]}`;
        const card = model.createCard(draft, { title, area: 'internal' });
        draft.columns[0].cards.push(card);
        expected.set(title, { owner: index, description: '', column: 'inbox' });
        break;
      }
      case 1:
      case 2: {
        if (!own.length) break;
        const [title, value] = own[random(own.length)];
        const card = draft.columns.flatMap((column) => column.cards).find((item) => item.title === title);
        if (!card) break;
        card.detailValues.description = `${title} edit ${step}`;
        value.description = card.detailValues.description;
        break;
      }
      case 3: {
        if (!own.length) break;
        const [title, value] = own[random(own.length)];
        const current = model.findCard(draft, draft.columns.flatMap((column) => column.cards).find((item) => item.title === title)?.id);
        if (!current) break;
        const column = random(2) ? 'doing' : 'next';
        model.moveCard(draft, current.card.id, column);
        value.column = column;
        break;
      }
      case 4: {
        const next = model.serializeBoard(draft);
        const result = await side.sync.save(side.record.id, { ...raceSave(bases[index], next), version: versions[index] });
        drafts[index] = result.bundle;
        bases[index] = result.bundle;
        versions[index] = result.version;
        assert.deepEqual(result.conflicts, [], `step ${step}`);
        break;
      }
      case 5:
        side.online(false);
        break;
      case 6:
        side.online(true);
        const before = await raceStored(side.store, side.record.id);
        await side.sync.check(side.record.id, { force: true });
        await side.sync.flush(side.record.id);
        const current = await raceStored(side.store, side.record.id);
        if (drafts[index].boardSource !== bases[index].boardSource) {
          const result = await side.sync.save(side.record.id, { ...raceSave(bases[index], drafts[index].boardSource), version: versions[index] });
          drafts[index] = result.bundle;
          bases[index] = result.bundle;
          versions[index] = result.version;
        } else {
          drafts[index] = current;
          bases[index] = current;
          versions[index] = (await side.store.list(side.record.id))[0].version ?? 0;
        }
        assert.notEqual(before, null);
        break;
    }
    if (operation < 4) drafts[index] = { ...drafts[index], boardSource: model.serializeBoard(draft) };
  }
  for (const [index, side] of sides.entries()) {
    side.online(true);
    await side.sync.save(side.record.id, { ...raceSave(bases[index], drafts[index].boardSource), version: versions[index] });
  }
  for (let round = 0; round < 8; round++) {
    for (const side of sides) {
      await side.sync.check(side.record.id, { force: true });
      await side.sync.flush(side.record.id);
    }
  }
  const bundles = await Promise.all(sides.map((side) => raceStored(side.store, side.record.id)));
  assert.deepEqual(bundles[0], bundles[1]);
  assert.deepEqual(bundles[0], Object.fromEntries(project.BOARD.map((path, index) =>
    [['boardSource', 'configSource', 'historySource'][index], provider.files.get(path).source])));
  const cards = model.parseBoard(bundles[0].boardSource).columns.flatMap((column) => column.cards);
  assert.deepEqual(cards.map((card) => card.title).sort(), ['Base one', 'Base two', ...expected.keys()].sort());
  assert.equal(new Set(cards.map((card) => card.id)).size, cards.length);
  for (const [title, value] of expected) {
    const card = model.parseBoard(bundles[0].boardSource).columns.flatMap((column) => column.cards).find((item) => item.title === title);
    assert.equal(card.detailValues.description || '', value.description, title);
    assert.equal(card.columnId, value.column, title);
  }
  for (const side of sides) assert.deepEqual(await side.store.conflicts(side.record.id), {});
});

test('repeating titles and delayed page saves converge with fixed seeds and exact ticket numbers', async () => {
  const titles = ['Test', 'Call', 'Bug'];
  for (const fixed of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]) {
    const provider = fakeProvider();
    const base = raceBundle([['AO-001', 'Base one'], ['AO-002', 'Base two']]);
    await raceSeed(provider, base);
    let clock = Date.parse('2026-12-25T10:00:00.000Z');
    const sides = [await raceComputer(provider, base, 'A', () => clock), await raceComputer(provider, base, 'B', () => clock)];
    const version = async (side) => (await side.store.list(side.record.id))[0].version ?? 0;
    const pages = await Promise.all(sides.map(async (side) => ({ base, version: await version(side), renames: null, draft: base.boardSource, sent: null })));
    const expected = new Map();
    let count = 0;
    let seed = fixed * 7919;
    const random = (maximum) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return (seed >>> 8) % maximum; };
    const log = [];
    const cards = (source) => model.parseBoard(source).columns.flatMap((column) => column.cards);
    const mark = (card) => card.detailValues.description?.match(/#\d+/)?.[0];
    const context = () => `seed ${fixed}\n${log.slice(-18).join('\n')}`;
    const run = async (index) => {
      const page = pages[index];
      if (!page.sent || page.sent.result) return;
      page.sent.result = await sides[index].sync.save(sides[index].record.id, page.sent.request);
      assert.deepEqual(page.sent.result.conflicts, [], context());
      log.push(`${index} stores ${JSON.stringify(page.sent.result.renames || {})}`);
    };
    const deliver = async (index) => {
      const page = pages[index];
      if (!page.sent) return;
      await run(index);
      const { request, result } = page.sent;
      page.sent = null;
      if (page.draft === request.nextBoardSource) {
        page.base = result.bundle;
        page.draft = result.bundle.boardSource;
        page.renames = null;
      } else {
        page.base = { ...result.bundle, boardSource: request.nextBoardSource };
        page.renames = result.renames ?? null;
      }
      page.version = result.version;
    };
    const send = async (index) => {
      const page = pages[index];
      if (page.sent) await deliver(index);
      if (page.draft === page.base.boardSource && !page.renames) return;
      page.sent = { request: { ...raceSave(page.base, page.draft), version: page.version, renames: page.renames } };
      log.push(`${index} sends`);
    };
    const look = async (index) => {
      const side = sides[index];
      const page = pages[index];
      await side.sync.check(side.record.id, { force: true });
      await side.sync.flush(side.record.id);
      if (!page.sent && !page.renames && page.draft === page.base.boardSource) {
        page.base = await raceStored(side.store, side.record.id);
        page.draft = page.base.boardSource;
        page.version = await version(side);
      }
      log.push(`${index} looks`);
    };
    for (let step = 0; step < 140; step++) {
      clock += 1000;
      const index = random(2);
      const page = pages[index];
      const draft = model.parseBoard(page.draft);
      const own = [...expected].filter(([, value]) => value.owner === index);
      const operation = random(12);
      let changed = false;
      if (operation <= 2) {
        const id = `#${++count}`;
        const card = model.createCard(draft, { title: titles[random(titles.length)], area: 'internal',
          historyEvents: model.parseHistory(page.base.historySource).events });
        card.detailValues.description = id;
        draft.columns[0].cards.push(card);
        expected.set(id, { owner: index, description: id, title: card.title });
        log.push(`${index} adds ${id} as ${card.id}`);
        changed = true;
      } else if (operation <= 4 && own.length) {
        const [id, value] = own[random(own.length)];
        const card = draft.columns.flatMap((column) => column.cards).find((item) => mark(item) === id);
        assert.ok(card, `${id} disappeared from page ${index}: ${context()}`);
        value.description = `${id} edit ${step}`;
        card.detailValues.description = value.description;
        log.push(`${index} writes ${value.description} on ${card.id}`);
        changed = true;
      } else if (operation === 5 && own.length) {
        const [id] = own[random(own.length)];
        const card = draft.columns.flatMap((column) => column.cards).find((item) => mark(item) === id);
        assert.ok(card, `${id} disappeared from page ${index}: ${context()}`);
        model.moveCard(draft, card.id, random(2) ? 'doing' : 'next');
        changed = true;
      } else if (operation === 6 && own.length > 3) {
        const [id] = own[random(own.length)];
        const card = draft.columns.flatMap((column) => column.cards).find((item) => mark(item) === id);
        assert.ok(card, `${id} disappeared from page ${index}: ${context()}`);
        for (const column of draft.columns) column.cards = column.cards.filter((item) => item.id !== card.id);
        expected.delete(id);
        changed = true;
      } else if (operation === 7) await send(index);
      else if (operation === 8) await run(index);
      else if (operation === 9) await deliver(index);
      else if (operation === 10) sides[index].online(false);
      else if (operation === 11) { sides[index].online(true); await look(index); }
      if (changed) page.draft = model.serializeBoard(draft);
    }
    for (const [index, side] of sides.entries()) {
      side.online(true);
      await deliver(index);
      await send(index);
      await deliver(index);
    }
    for (let round = 0; round < 8; round++) for (const [index] of sides.entries()) await look(index);
    const bundles = await Promise.all(sides.map((side) => raceStored(side.store, side.record.id)));
    assert.deepEqual(bundles[0], bundles[1], context());
    assert.deepEqual(bundles[0].boardSource, provider.files.get(board).source, context());
    const final = cards(bundles[0].boardSource);
    assert.equal(final.length, expected.size + 2, context());
    assert.equal(new Set(final.map((card) => card.id)).size, final.length, context());
    for (const [id, value] of expected) {
      const found = final.filter((card) => mark(card) === id);
      assert.equal(found.length, 1, `${id}: ${context()}`);
      assert.equal(found[0].detailValues.description, value.description, context());
      assert.equal(found[0].title, value.title, context());
    }
    for (const card of final.filter((item) => !/^Base/.test(item.title))) {
      assert.equal(model.parseHistory(bundles[0].historySource).events.filter((row) => row.card === card.id && row.event === 'created').length, 1, context());
    }
    for (const side of sides) assert.deepEqual(await side.store.conflicts(side.record.id), {}, context());
  }
});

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

test('a project check reads up to six changed files at once', async () => {
  const { store, record } = await setup();
  const provider = fakeProvider();
  const sync = trackedSync({ store, provider, delay: 60_000 });
  await store.update(record.id, { place: 'onedrive' });
  for (let index = 0; index < 12; index++) provider.files.set(`diagrams/${index}.ledgerdraw`, { source: `drawing ${index}`, revision: '1' });
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let active = 0;
  let maximum = 0;
  const started = [];
  provider.read = async (folder, path) => {
    started.push(path);
    active++;
    maximum = Math.max(maximum, active);
    await gate;
    active--;
    return provider.files.get(path);
  };
  const checking = sync.check(record.id, { force: true });
  await new Promise((resolve) => globalThis.setImmediate(resolve));
  try { assert.equal(started.length, 6); }
  finally { release(); await checking; }
  assert.equal(maximum, 6);
  assert.equal(started.length, 12);
  assert.equal(await store.read(record.id, 'diagrams/11.ledgerdraw'), 'drawing 11');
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

test('two new drawings under the same name ask instead of replacing the local one', async () => {
  const provider = fakeProvider();
  const base = raceBundle([['AO-001', 'Base']]);
  await raceSeed(provider, base);
  const side = await raceComputer(provider, base);
  const path = 'diagrams/same.ledgerdraw';
  await side.store.write(side.record.id, path, 'mine');
  provider.files.set(path, { source: 'theirs', revision: 'outside' });
  await side.sync.check(side.record.id, { force: true });
  assert.equal(await side.store.read(side.record.id, path), 'mine');
  assert.equal(provider.files.get(path).source, 'theirs');
  assert.equal((await side.store.conflicts(side.record.id))[path].kind, 'diagram');
});

test('a drawing that returns after a local deletion does not stop later drawings arriving', async () => {
  const provider = fakeProvider();
  const base = raceBundle([['AO-001', 'Base']]);
  await raceSeed(provider, base);
  const side = await raceComputer(provider, base);
  const path = 'diagrams/returned.ledgerdraw';
  await side.store.write(side.record.id, path, 'original');
  await side.sync.flush(side.record.id);
  await side.store.remove(side.record.id, path);
  provider.files.set(path, { source: 'original', revision: 'restored' });
  await side.sync.check(side.record.id, { force: true });
  assert.equal(await side.store.read(side.record.id, path), null);
  provider.files.set('diagrams/later.ledgerdraw', { source: 'later', revision: 'new' });
  await side.sync.check(side.record.id, { force: true });
  assert.equal(await side.store.read(side.record.id, 'diagrams/later.ledgerdraw'), 'later');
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

test('a failed upload of a deleted file is cleared by a check and the changed copy saves again', async () => {
  const { store, record, provider, sync } = await boardSetup();
  const path = 'diagrams/changed.ledgerdraw';
  await store.write(record.id, path, 'old');
  await sync.flush(record.id);
  await store.write(record.id, path, 'drawn while offline');
  provider.files.delete(path);
  const write = provider.write;
  provider.write = async (...args) => {
    if (args[1] === path && args[3] && !provider.files.has(path)) throw Object.assign(new Error('Deleted'), { code: 'deleted' });
    return write(...args);
  };
  await sync.flush(record.id);
  assert.deepEqual(sync.state(record.id).conflicts, [path]);
  await sync.check(record.id, { force: true });
  assert.equal(await store.read(record.id, path), 'drawn while offline');
  assert.equal(provider.files.get(path).source, 'drawn while offline');
  assert.deepEqual(sync.state(record.id).conflicts, []);
  assert.equal(sync.state(record.id).state, 'saved');
  await store.write(record.id, path, 'next change');
  await sync.flush(record.id);
  assert.equal(provider.files.get(path).source, 'next change');
});

test('a lost board upload answer is recognised when later local edits arrive before the check', async () => {
  const provider = fakeProvider();
  const base = raceBundle([['AO-001', 'Base one']]);
  await raceSeed(provider, base);
  const side = await raceComputer(provider, base);
  const draft = model.parseBoard(base.boardSource);
  const card = model.createCard(draft, { title: 'Test', area: 'internal' });
  card.detailValues.description = '#1';
  draft.columns[0].cards.push(card);
  const first = await side.sync.save(side.record.id, raceSave(base, model.serializeBoard(draft)));
  const write = provider.write;
  let lost = true;
  provider.write = async (...args) => {
    const revision = await write(...args);
    if (lost && args[1] === board) {
      lost = false;
      throw Object.assign(new Error('The answer was lost'), { code: 'offline' });
    }
    return revision;
  };
  await side.sync.flush(side.record.id);
  assert.equal(provider.files.get(board).source, first.bundle.boardSource);
  assert.deepEqual((await side.store.unsure(side.record.id))[board], [first.bundle.boardSource]);
  card.detailValues.description = '#1 edited';
  await side.sync.save(side.record.id, raceSave(first.bundle, model.serializeBoard(draft)));
  await side.sync.check(side.record.id, { force: true });
  const stored = await raceStored(side.store, side.record.id);
  const cards = model.parseBoard(stored.boardSource).columns.flatMap((column) => column.cards);
  assert.equal(cards.filter((item) => item.title === 'Test').length, 1);
  assert.equal(cards.find((item) => item.title === 'Test').detailValues.description, '#1 edited');
  assert.deepEqual(await side.store.conflicts(side.record.id), {});
  assert.equal(provider.files.get(board).source, stored.boardSource);
  assert.equal((await side.store.unsure(side.record.id))[board], undefined);
});

test('a lost diagram upload answer does not ask about the same drawing', async () => {
  const provider = fakeProvider();
  const base = raceBundle([['AO-001', 'Base one']]);
  await raceSeed(provider, base);
  const side = await raceComputer(provider, base);
  const path = 'diagrams/first.ledgerdraw';
  const first = '["ledgerdraw",2,{"id":"d1","title":"First","tickets":[]}]';
  const next = '["ledgerdraw",2,{"id":"d1","title":"Edited","tickets":[]}]';
  await side.store.write(side.record.id, path, first);
  const write = provider.write;
  let lost = true;
  provider.write = async (...args) => {
    const revision = await write(...args);
    if (lost && args[1] === path) {
      lost = false;
      throw Object.assign(new Error('The answer was lost'), { code: 'offline' });
    }
    return revision;
  };
  await side.sync.flush(side.record.id);
  assert.equal(provider.files.get(path).source, first);
  await side.store.write(side.record.id, path, next);
  await side.sync.check(side.record.id, { force: true });
  assert.equal(await side.store.read(side.record.id, path), next);
  assert.deepEqual(await side.store.conflicts(side.record.id), {});
  assert.equal(provider.files.get(path).source, next);
  assert.equal((await side.store.unsure(side.record.id))[path], undefined);
});

test('a refused diagram upload mark clears when the working copy is back to the saved version', async () => {
  const { store, record, provider } = await boardSetup();
  const sync = trackedSync({ store, provider, delay: 60_000 });
  sync.place(record.id, 'onedrive');
  const path = 'diagrams/changed.ledgerdraw';
  await store.write(record.id, path, 'base');
  await sync.flush(record.id);
  await store.write(record.id, path, 'changed');
  const write = provider.write;
  provider.write = async (...args) => {
    if (args[1] === path) throw Object.assign(new Error('Refused'), { code: 'conflict' });
    return write(...args);
  };
  await sync.flush(record.id);
  assert.deepEqual(sync.state(record.id).conflicts, [path]);
  await store.write(record.id, path, 'base');
  await sync.check(record.id, { force: true });
  assert.deepEqual(await store.conflicts(record.id), {});
  assert.deepEqual(sync.state(record.id).conflicts, []);
  assert.equal(sync.state(record.id).state, 'saved');
});

test('looking at a different remote diagram clears the old lost upload but keeps its real question', async () => {
  const { store, record, provider } = await boardSetup();
  const sync = trackedSync({ store, provider, delay: 60_000 });
  sync.place(record.id, 'onedrive');
  const path = 'diagrams/changed.ledgerdraw';
  await store.write(record.id, path, 'base');
  await sync.flush(record.id);
  await store.write(record.id, path, 'lost');
  const write = provider.write;
  provider.write = async (...args) => {
    const revision = await write(...args);
    if (args[1] === path) throw Object.assign(new Error('Lost'), { code: 'offline' });
    return revision;
  };
  await sync.flush(record.id);
  assert.deepEqual((await store.unsure(record.id))[path], ['lost']);
  await store.write(record.id, path, 'local');
  provider.files.set(path, { source: 'theirs', revision: 'outside' });
  await sync.check(record.id, { force: true });
  assert.equal(await store.read(record.id, path), 'local');
  assert.equal((await store.conflicts(record.id))[path].kind, 'diagram');
  assert.equal((await store.unsure(record.id))[path], undefined);
});

test('a focus inside ten seconds schedules one visible check and drops it when hidden', async () => {
  const { store, record, provider } = await boardSetup();
  let checks = 0;
  const tree = provider.tree;
  let visible = true;
  let time = 0;
  const timers = new Map();
  let timerId = 0;
  const arrivals = [];
  provider.tree = async (...args) => { checks++; const result = await tree(...args); for (const resolve of arrivals.splice(0)) resolve(); return result; };
  const next = () => new Promise((resolve) => arrivals.push(resolve));
  const schedule = (callback, delay) => { const id = ++timerId; timers.set(id, { callback, delay }); return id; };
  const cancel = (id) => timers.delete(id);
  const sync = trackedSync({ store, provider, delay: 60_000, now: () => time, visible: () => visible, checkInterval: 20, schedule, cancel });
  sync.place(record.id, 'onedrive');
  await sync.check(record.id);
  assert.equal(checks, 1);
  time = 5;
  await sync.check(record.id);
  await sync.check(record.id);
  assert.equal(checks, 1);
  assert.deepEqual([...timers.values()].map((timer) => timer.delay), [15]);
  time = 20;
  const [first, timer] = [...timers][0];
  timers.delete(first);
  timer.callback();
  await next();
  assert.equal(checks, 2);
  time = 25;
  visible = false;
  await sync.check(record.id);
  const [hidden, hiddenTimer] = [...timers][0];
  timers.delete(hidden);
  hiddenTimer.callback();
  assert.equal(checks, 2);
  visible = true;
  time = 45;
  await sync.check(record.id);
  assert.equal(checks, 3);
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
  const conflict = (await store.conflicts(record.id))['ticket:AO-001:title'];
  assert.equal(conflict.kind, 'field');
  assert.equal(conflict.base, 'Original');
  assert.equal(conflict.external, 'Same id there');
  assert.equal((await store.conflicts(record.id))[board], undefined);
  assert.ok(incoming.some((value) => value.kind === 'board-conflict'));
  assert.equal(other.state(record.id).state, 'conflict');
});

test('a waiting field is durable and holds only its value while other tickets, moves and diagrams save', async () => {
  const { store, record, provider, sync } = await boardSetup();
  await store.write(record.id, board, ticket(await store.read(record.id, board), 'Original', 'AO-001'));
  await sync.flush(record.id);
  const base = await store.read(record.id, board);
  const mine = base.replace('Original', 'Mine');
  const theirs = base.replace('Original', 'Theirs');
  await store.write(record.id, board, mine);
  provider.files.set(board, { source: theirs, revision: 'outside' });
  await sync.check(record.id, { force: true });
  const key = 'ticket:AO-001:title';
  assert.equal((await store.conflicts(record.id))[key].kind, 'field');
  assert.equal((await store.conflicts(record.id))[board], undefined);
  assert.equal(await store.read(record.id, board), mine);
  const later = ticket(mine, 'Added while waiting', 'AO-002');
  await store.write(record.id, board, later);
  const path = 'diagrams/while-waiting.ledgerdraw';
  await store.write(record.id, path, 'drawing');
  await sync.flush(record.id);
  assert.match(provider.files.get(board).source, /Theirs/);
  assert.match(provider.files.get(board).source, /Added while waiting/);
  assert.equal(provider.files.get(path).source, 'drawing');
  assert.equal((await store.revision(record.id, board)).source, provider.files.get(board).source);
  assert.equal(await store.read(record.id, board), later);
  const reopened = trackedSync({ store, provider, delay: 60_000, merge: model.mergeBoardBundles });
  reopened.place(record.id, 'onedrive');
  await reopened.check(record.id, { force: true });
  assert.equal((await store.conflicts(record.id))[key].local, 'Mine');
  assert.equal(await store.read(record.id, board), later);
  await reopened.resolve(record.id, key, 'mine');
  assert.deepEqual(await store.conflicts(record.id), {});
  assert.equal(await store.read(record.id, board), later);
  assert.equal(provider.files.get(board).source, later);
});

test('a check uploads an offline deletion while another ticket has a waiting title', async () => {
  const { store, record, provider, sync } = await boardSetup();
  const initial = ticket(ticket(await store.read(record.id, board), 'Original', 'AO-001'), 'Delete offline', 'AO-002');
  await store.write(record.id, board, initial);
  await sync.flush(record.id);
  await store.write(record.id, board, initial.replace('Original', 'Mine'));
  provider.files.set(board, { source: initial.replace('Original', 'Theirs'), revision: 'outside' });
  await sync.check(record.id, { force: true });
  const local = model.parseBoard(await store.read(record.id, board));
  local.columns[0].cards = local.columns[0].cards.filter((item) => item.id !== 'AO-002');
  await store.write(record.id, board, model.serializeBoard(local));
  await sync.check(record.id, { force: true });
  assert.doesNotMatch(provider.files.get(board).source, /Delete offline/);
  assert.match(provider.files.get(board).source, /Theirs/);
  assert.match(await store.read(record.id, board), /Mine/);
  assert.equal((await store.conflicts(record.id))['ticket:AO-001:title'].external, 'Theirs');
});

test('a fourth question from a save retains three waiting questions and their values', async () => {
  const { store, record, provider, sync } = await boardSetup();
  let initial = await store.read(record.id, board);
  for (let index = 1; index <= 4; index++) initial = ticket(initial, `Original ${index}`, `AO-00${index}`);
  await store.write(record.id, board, initial);
  await sync.flush(record.id);
  let mine = initial;
  let theirs = initial;
  for (let index = 1; index <= 3; index++) {
    mine = mine.replace(`Original ${index}`, `Mine ${index}`);
    theirs = theirs.replace(`Original ${index}`, `Theirs ${index}`);
  }
  await store.write(record.id, board, mine);
  provider.files.set(board, { source: theirs, revision: 'three' });
  await sync.check(record.id, { force: true });
  assert.equal(Object.keys(await store.conflicts(record.id)).length, 3);
  const before = await raceStored(store, record.id);
  const next = mine.replace('Original 4', 'Mine 4');
  await sync.save(record.id, raceSave(before, next));
  assert.equal(Object.keys(await store.conflicts(record.id)).length, 3);
  theirs = theirs.replace('Original 4', 'Theirs 4');
  provider.files.set(board, { source: theirs, revision: 'four' });
  await sync.check(record.id, { force: true });
  const questions = await store.conflicts(record.id);
  assert.deepEqual(Object.keys(questions), [1, 2, 3, 4].map((index) => `ticket:AO-00${index}:title`));
  for (let index = 1; index <= 4; index++) {
    assert.equal(questions[`ticket:AO-00${index}:title`].local, `Mine ${index}`);
    assert.equal(questions[`ticket:AO-00${index}:title`].external, `Theirs ${index}`);
  }
});

test('a bulk answer affects only the field ids counted by the dialog', async () => {
  const { store, record, provider, sync } = await boardSetup();
  let initial = await store.read(record.id, board);
  for (let index = 1; index <= 3; index++) initial = ticket(initial, `Original ${index}`, `AO-00${index}`);
  await store.write(record.id, board, initial);
  await sync.flush(record.id);
  let mine = initial;
  let theirs = initial;
  for (let index = 1; index <= 3; index++) {
    mine = mine.replace(`Original ${index}`, `Mine ${index}`);
    theirs = theirs.replace(`Original ${index}`, `Theirs ${index}`);
  }
  await store.write(record.id, board, mine);
  provider.files.set(board, { source: theirs, revision: 'outside' });
  await sync.check(record.id, { force: true });
  await sync.resolve(record.id, '__questions__', 'mine', { ids: ['ticket:AO-001:title', 'ticket:AO-002:title'] });
  assert.deepEqual(Object.keys(await store.conflicts(record.id)), ['ticket:AO-003:title']);
  assert.match(provider.files.get(board).source, /Mine 1/);
  assert.match(provider.files.get(board).source, /Mine 2/);
  assert.match(provider.files.get(board).source, /Theirs 3/);
});

test('an invalid merged bundle is never stored or sent and reports a comparison failure', async () => {
  const { store, record, provider } = await boardSetup();
  const original = await store.read(record.id, board);
  const remote = ticket(original, 'Remote ticket', 'AO-001');
  provider.files.set(board, { source: remote, revision: 'outside' });
  const events = [];
  const sync = trackedSync({ store, provider, delay: 60_000, merge: () => ({ bundle: {
    boardSource: '# Invalid merged board', configSource: provider.files.get('KANBAN-CONFIG.md').source,
    historySource: provider.files.get('KANBAN-HISTORY.md').source,
  }, conflicts: [], changes: [] }), onRemote: (event) => events.push(event) });
  sync.place(record.id, 'onedrive');
  const status = await sync.check(record.id, { force: true });
  assert.equal(await store.read(record.id, board), original);
  assert.equal(provider.files.get(board).source, remote);
  assert.equal((await store.conflicts(record.id))[board].kind, 'reference');
  assert.equal(status.state, 'conflict');
  assert.ok(events.some((event) => event.kind === 'board-conflict' && event.conflicts.some((item) => item.kind === 'reference')));
  await sync.flush(record.id);
  assert.equal(provider.files.get(board).source, remote);
});

test('a save that produces an invalid merged bundle leaves the working and remote boards intact', async () => {
  const { store, record, provider } = await boardSetup();
  const original = await store.read(record.id, board);
  const current = await raceStored(store, record.id);
  const sync = trackedSync({ store, provider, delay: 60_000, plan: () => ({ bundle: {
    ...current, boardSource: '# Invalid merged board',
  }, changedFiles: [board], conflicts: [] }), validate: (value) => model.validateBundleSources(value.boardSource, value.configSource, value.historySource) });
  sync.place(record.id, 'onedrive');
  const local = ticket(original, 'Local ticket', 'AO-001');
  const result = await sync.save(record.id, raceSave(current, local));
  assert.equal(await store.read(record.id, board), original);
  assert.equal(provider.files.get(board).source, original);
  assert.equal((await store.conflicts(record.id))[board].kind, 'reference');
  assert.equal(sync.state(record.id).state, 'conflict');
  assert.deepEqual(result.conflicts.map((item) => item.kind), ['reference']);
  assert.deepEqual(result.changed, []);
  await sync.flush(record.id);
  assert.equal(provider.files.get(board).source, original);
});

test('another change arriving never overwrites a waiting title or either deletion direction', async () => {
  for (const kind of ['title', 'deleted there', 'deleted here']) {
    const { store, record, provider, sync } = await boardSetup();
    const initial = ticket(ticket(await store.read(record.id, board), 'Original', 'AO-001'), 'Second', 'AO-002');
    await store.write(record.id, board, initial);
    await sync.flush(record.id);
    const local = model.parseBoard(initial);
    const remote = model.parseBoard(initial);
    if (kind === 'deleted here') {
      local.columns[0].cards = local.columns[0].cards.filter((card) => card.id !== 'AO-001');
      remote.columns[0].cards[0].title = 'Their title';
    } else if (kind === 'deleted there') {
      local.columns[0].cards[0].title = 'My title';
      remote.columns[0].cards = remote.columns[0].cards.filter((card) => card.id !== 'AO-001');
    } else {
      local.columns[0].cards[0].title = 'My title';
      remote.columns[0].cards[0].title = 'Their title';
    }
    await store.write(record.id, board, model.serializeBoard(local));
    provider.files.set(board, { source: model.serializeBoard(remote), revision: 'outside' });
    await sync.check(record.id, { force: true });
    const key = kind === 'title' ? 'ticket:AO-001:title' : 'ticket:AO-001:ticket';
    assert.ok((await store.conflicts(record.id))[key], kind);
    await sync.flush(record.id);
    const next = model.parseBoard(provider.files.get(board).source);
    const second = next.columns[0].cards.find((item) => item.id === 'AO-002');
    second.detailValues.description = 'An unrelated change arrived';
    if (kind !== 'deleted there') {
      const card = next.columns[0].cards.find((item) => item.id === 'AO-001');
      card.detailValues.description = kind === 'deleted here' ? 'Their next words' : 'An unrelated change arrived';
    }
    provider.files.set(board, { source: model.serializeBoard(next), revision: 'another' });
    await sync.check(record.id, { force: true });
    assert.ok((await store.conflicts(record.id))[key], kind);
    assert.match(await store.read(record.id, board), /An unrelated change arrived/);
    if (kind === 'title') {
      assert.match(await store.read(record.id, board), /My title/);
      assert.equal((await store.conflicts(record.id))[key].external, 'Their title');
    } else if (kind === 'deleted there') {
      assert.match(await store.read(record.id, board), /My title/);
      assert.equal((await store.conflicts(record.id))[key].external, null);
    } else {
      assert.doesNotMatch(await store.read(record.id, board), /Their title/);
      assert.equal((await store.conflicts(record.id))[key].external.detailValues.description, 'Their next words');
    }
    await sync.flush(record.id);
    assert.ok((await store.conflicts(record.id))[key], kind);
    if (kind === 'title') assert.match(provider.files.get(board).source, /Their title/);
    if (kind === 'deleted there') assert.doesNotMatch(provider.files.get(board).source, /My title/);
    if (kind === 'deleted here') assert.match(provider.files.get(board).source, /Their title/);
  }
});

test('waiting field values update in either direction and clear when both become the same', async () => {
  for (const equal of ['here', 'there']) {
    const { store, record, provider, sync } = await boardSetup();
    await store.write(record.id, board, ticket(await store.read(record.id, board), 'Original', 'AO-001'));
    await sync.flush(record.id);
    const base = await store.read(record.id, board);
    await store.write(record.id, board, base.replace('Original', 'Mine'));
    provider.files.set(board, { source: base.replace('Original', 'Theirs'), revision: 'outside' });
    await sync.check(record.id, { force: true });
    const key = 'ticket:AO-001:title';
    const mine = base.replace('Original', 'Mine again');
    await store.write(record.id, board, mine);
    await sync.flush(record.id);
    assert.equal((await store.conflicts(record.id))[key].local, 'Mine again');
    const theirs = base.replace('Original', 'Theirs again');
    provider.files.set(board, { source: theirs, revision: 'outside-again' });
    await sync.check(record.id, { force: true });
    assert.equal((await store.conflicts(record.id))[key].external, 'Theirs again');
    if (equal === 'here') {
      await store.write(record.id, board, theirs);
      await sync.flush(record.id);
    } else {
      provider.files.set(board, { source: mine, revision: 'same' });
      await sync.check(record.id, { force: true });
    }
    assert.deepEqual(await store.conflicts(record.id), {});
  }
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

test('a released project no longer sends or checks files after moving away', async () => {
  const { store, record } = await setup();
  await store.update(record.id, { place: 'onedrive', remote: { root: 'app', path: ['Moved'] } });
  await store.write(record.id, board, 'local change');
  const provider = fakeProvider();
  let looks = 0;
  provider.tree = async () => { looks++; return []; };
  const states = [];
  const sync = trackedSync({ store, provider, delay: 0, onState: (value) => states.push(value.state) });
  sync.place(record.id, 'onedrive');
  await store.update(record.id, { released: true });
  sync.place(record.id, null);
  const before = states.length;
  await sync.flush(record.id);
  await sync.check(record.id, { force: true });
  await new Promise((resolve) => globalThis.setImmediate(resolve));
  assert.deepEqual(provider.calls, []);
  assert.equal(looks, 0);
  assert.deepEqual(states.slice(before), []);
  assert.equal(sync.state(record.id).state, 'local');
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

test('a board decision keeps edits made while the question was open', async () => {
  for (const choice of ['mine', 'other']) {
    const { store, record, provider, sync, base } = await boardSetup();
    await store.write(record.id, board, ticket(base.boardSource, 'Original', 'AO-001'));
    await sync.flush(record.id);
    const original = await store.read(record.id, board);
    const mine = original.replace('Original', 'Mine');
    const other = original.replace('Original', 'Theirs');
    await store.write(record.id, board, mine);
    provider.files.set(board, { source: other, revision: 'outside' });
    await sync.check(record.id);
    const latest = ticket(mine.replace('Mine', 'Mine later'), 'Added while deciding', 'AO-002');
    await store.write(record.id, board, latest);
    await sync.resolve(record.id, 'ticket:AO-001:title', choice);
    const stored = await store.read(record.id, board);
    assert.match(stored, choice === 'mine' ? /Mine later/ : /Theirs/);
    assert.match(stored, /Added while deciding/);
    assert.equal((await store.conflicts(record.id))['ticket:AO-001:title'], undefined);
  }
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
  assert.equal((await store.revision(record.id, 'KANBAN-CONFIG.md')).deleted, undefined);
  assert.equal((await store.revision(record.id, 'KANBAN-HISTORY.md')).deleted, undefined);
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

test('a stale diagram save follows a cloud ticket rename and keeps its new shapes', async () => {
  const { store, record, provider, base } = await boardSetup();
  const path = 'diagrams/mine.ledgerdraw';
  const expected = '["ledgerdraw",2,{"id":"mine","title":"Mine","tickets":["AO-001"]}]\n["page","p1","Page 1"]\n';
  const next = `${expected}["s","one","rect",0,0,120,60,{}]\n`;
  const notices = [];
  const sync = trackedSync({ store, provider, delay: 60_000, locks: strictLocks(), merge: model.mergeBoardBundles, onRemote: (value) => notices.push(value) });
  sync.place(record.id, 'onedrive');
  await store.write(record.id, path, expected);
  await sync.flush(record.id);
  await store.write(record.id, board, ticket(base.boardSource, 'Mine', 'AO-001'));
  provider.files.set(board, { source: ticket(base.boardSource, 'Theirs', 'AO-001'), revision: 'outside' });
  await sync.renameTickets(record.id, { 'AO-001': 'AO-002' }, base, { diagrams: false });
  await sync.check(record.id, { force: true });
  assert.equal((await store.read(record.id, path)).includes('"AO-002"'), true);
  const saved = await store.saveDiagram(record.id, path, next, expected);
  assert.equal(saved.source, next.replace('AO-001', 'AO-002'));
  assert.deepEqual(saved.renames, { 'AO-001': 'AO-002' });
  assert.equal(await store.read(record.id, path), saved.source);
  assert.ok(notices.some((value) => value.kind === 'ticket-renamed' && value.diagrams?.[path]?.['AO-001'] === 'AO-002'));
  await sync.flush(record.id);
  assert.equal(provider.files.get(path).source, saved.source);
});

test('a stale diagram save does not overwrite a real external edit or move a received link', async () => {
  const { store, record, provider, base } = await boardSetup();
  const path = 'diagrams/theirs.ledgerdraw';
  const expected = '["ledgerdraw",2,{"id":"theirs","title":"Theirs","tickets":["AO-001"]}]\n["page","p1","Page 1"]\n';
  const edit = `${expected}["s","remote","rect",0,0,120,60,{}]\n`;
  const next = `${expected}["s","local","rect",0,0,120,60,{}]\n`;
  const sync = trackedSync({ store, provider, delay: 60_000, locks: strictLocks(), merge: model.mergeBoardBundles });
  sync.place(record.id, 'onedrive');
  await store.accept(record.id, [{ path, source: expected, revision: 'received' }]);
  provider.files.set(path, { source: expected, revision: 'received' });
  await store.write(record.id, board, ticket(base.boardSource, 'Mine', 'AO-001'));
  provider.files.set(board, { source: ticket(base.boardSource, 'Theirs', 'AO-001'), revision: 'outside' });
  await sync.check(record.id, { force: true });
  assert.deepEqual(await store.saveDiagram(record.id, path, next, expected), { source: next, renames: {} });
  assert.equal(await store.read(record.id, path), next);
  await store.write(record.id, path, edit);
  assert.equal(await store.saveDiagram(record.id, path, next, expected), null);
  assert.equal(await store.read(record.id, path), edit);
});

test('a plain diagram save keeps its link and the cloud scan then moves it with the new shapes', async () => {
  const { store, record, base, sync } = await boardSetup();
  const path = 'diagrams/mine.ledgerdraw';
  const expected = '["ledgerdraw",2,{"id":"mine","title":"Mine","tickets":["AO-001"]}]\n["page","p1","Page 1"]\n';
  const next = `${expected}["s","one","rect",0,0,120,60,{}]\n`;
  await store.write(record.id, path, expected);
  await store.board(record.id, ({ bundle }) => ({ bundle, numbers: { 'AO-001': 'AO-002' } }));
  await store.board(record.id, ({ bundle }) => ({ bundle, numbers: { 'AO-002': 'AO-003' } }));
  const saved = await store.saveDiagram(record.id, path, next, expected);
  assert.deepEqual(saved, { source: next, renames: {} });
  assert.equal(await store.read(record.id, path), saved.source);
  await sync.renameTickets(record.id, { 'AO-001': 'AO-003' }, base);
  assert.equal(await store.read(record.id, path), next.replace('AO-001', 'AO-003'));
});

test('an old number step never moves a new link to that ticket, before or after upload', async () => {
  for (const uploaded of [false, true]) {
    const { store, record, sync, provider } = await boardSetup();
    const path = 'diagrams/new.ledgerdraw';
    const expected = '["ledgerdraw",2,{"id":"new","title":"New","tickets":["AO-001"]}]\n["page","p1","Page 1"]\n';
    const first = `${expected}["s","one","rect",0,0,120,60,{}]\n`;
    const second = `${first}["s","two","rect",10,10,120,60,{}]\n`;
    await store.board(record.id, ({ bundle }) => ({ bundle, numbers: { 'AO-001': 'AO-002' } }));
    await store.write(record.id, path, expected);
    if (uploaded) await sync.flush(record.id);
    assert.deepEqual(await store.saveDiagram(record.id, path, first, expected), { source: first, renames: {} });
    assert.deepEqual(await store.saveDiagram(record.id, path, second, first), { source: second, renames: {} });
    assert.equal(await store.read(record.id, path), second);
    if (uploaded) {
      await sync.flush(record.id);
      assert.equal(provider.files.get(path).source, second);
    }
  }
});

test('a cloud rename reports only the ticket links moved in each drawing', async () => {
  const { store, record, base } = await boardSetup();
  const paths = ['diagrams/first.ledgerdraw', 'diagrams/second.ledgerdraw', 'diagrams/received.ledgerdraw'];
  const source = (tickets) => `["ledgerdraw",2,{"id":"test","title":"Test","tickets":${JSON.stringify(tickets)}}]\n["page","p1","Page 1"]\n`;
  const notices = [];
  const sync = trackedSync({ store, delay: 60_000, onRemote: (value) => notices.push(value) });
  await store.write(record.id, paths[0], source(['AO-001', 'AO-002']));
  await store.write(record.id, paths[1], source(['AO-002']));
  await store.accept(record.id, [{ path: paths[2], source: source(['AO-001']) }]);
  await sync.renameTickets(record.id, { 'AO-001': 'AO-003', 'AO-002': 'AO-004' }, base);
  assert.deepEqual(notices.at(-1).diagrams, {
    [paths[0]]: { 'AO-001': 'AO-003', 'AO-002': 'AO-004' },
    [paths[1]]: { 'AO-002': 'AO-004' },
  });
  assert.equal(await store.read(record.id, paths[2]), source(['AO-001']));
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

test('legacy versions keep every leaf per diagram, newest first, and leave their originals alone', () => {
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
  assert.deepEqual(project.legacyVersions([first, child, sibling, second]).map((value) => value.name), [sibling.name, child.name, second.name]);
  assert.equal(project.legacyVersions([first, child]).at(0).name, child.name);
});

test('bounded file work preserves order and stops scheduling when cancelled', async () => {
  const controller = new globalThis.AbortController();
  const started = [];
  const progress = [];
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const running = project.mapFiles([0, 1, 2, 3, 4], async (value) => {
    started.push(value);
    if (value < 2) await gate;
    return value * 2;
  }, { limit: 2, signal: controller.signal, progress: (done, total) => progress.push([done, total]) });
  assert.deepEqual(started, [0, 1]);
  controller.abort();
  await assert.rejects(running, { name: 'AbortError' });
  release();
  await new Promise((resolve) => globalThis.setImmediate(resolve));
  assert.deepEqual(started, [0, 1]);
  assert.deepEqual(progress, [[0, 5]]);
  const finished = [];
  const ordered = await project.mapFiles([0, 1, 2], async (value) => {
    if (value === 0) await new Promise((resolve) => globalThis.setImmediate(resolve));
    finished.push(value);
    return value * 2;
  }, { limit: 2 });
  assert.deepEqual(finished, [1, 2, 0]);
  assert.deepEqual(ordered, [0, 2, 4]);
});

test('folder sorting, remote identity and changed dates are stable and human', () => {
  assert.deepEqual(project.sortFolders([{ name: 'Plan 10' }, { name: 'Plan 2' }, { name: 'Alpha' }]).map((item) => item.name), ['Alpha', 'Plan 2', 'Plan 10']);
  assert.equal(project.sameRemote({ root: 'drive', path: ['A'], id: '1' }, { root: 'drive', path: ['Renamed'], id: '1' }), true);
  assert.equal(project.sameRemote({ root: 'drive', path: ['A'], id: '1' }, { root: 'drive', path: ['A'], id: '2' }), false);
  const now = Date.parse('2026-12-25T12:00:00Z');
  assert.equal(project.relativeDate('2026-12-24T23:00:00Z', now, 0), 'Changed yesterday');
  assert.equal(project.relativeDate('2026-12-25T01:00:00Z', now, 0), 'Changed today');
  assert.equal(project.relativeDate('2026-12-25T11:00:00Z', now, -780), 'Changed today');
  assert.equal(project.relativeDate('2026-12-24T11:00:00Z', now, -780), 'Changed yesterday');
  assert.equal(project.relativeDate('2026-12-10T11:00:00Z', now, -780), 'Changed Dec 11');
  assert.equal(project.relativeDate('2026-12-25T00:30:00Z', Date.parse('2026-12-25T09:00:00Z'), 480), 'Changed yesterday');
  assert.equal(project.relativeDate('2026-12-10T00:30:00Z', Date.parse('2026-12-25T01:00:00Z'), 480), 'Changed Dec 9');
  assert.equal(project.diagramPath('A/B', '.ledgerdraw', new Set(['diagrams/A-B.ledgerdraw'])), 'diagrams/A-B 2.ledgerdraw');
});
