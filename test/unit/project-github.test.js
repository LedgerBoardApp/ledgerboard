'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const crypto = require('node:crypto');
const { setImmediate } = require('node:timers');
const project = require('../../src/webview/project-storage.js');
const model = require('../../src/webview/board-model.js');
const fixtures = require('../fixtures/board-fixtures.js');

const hash = (source) => crypto.createHash('sha1').update(`blob ${Buffer.byteLength(source)}\0`).update(source).digest('hex');
const board = 'BOARD.md';
const drawing = 'diagrams/a.ledgerdraw';

function boardSource(title) {
  return fixtures.buildBoard({ Inbox: fixtures.card({ id: 'AO-001', title }) });
}

async function githubBoard() {
  const { state, broker } = fake();
  const github = require('../../src/webview/project-github.js');
  const store = project.createStore(null);
  const record = await store.create({ name: 'Project' });
  const files = { [board]: boardSource('Base'), 'KANBAN-CONFIG.md': fixtures.CURRENT_CONFIG, 'KANBAN-HISTORY.md': fixtures.HISTORY, [drawing]: 'first' };
  await store.update(record.id, { place: 'github', remote: { repository: 'octo/project', branch: 'main', folder: 'work', head: state.head } });
  for (const [path, source] of Object.entries(files)) {
    state.files.set(path, source);
    await store.write(record.id, path, source);
    await store.commit(record.id, path, source, hash(source));
  }
  const provider = github.createProvider({ broker });
  return { state, broker, provider, store, record };
}

function fake() {
  const state = { files: new Map(), head: 'a'.repeat(40), commits: [], reads: [], lost: false, expected: [] };
  const broker = {
    async projectList(repository, branch, folder) {
      return { head: state.head, defaultBranch: 'main', private: true, mayWrite: true, projects: [{ folder, files: [...state.files].map(([path, source]) => ({ path, revision: hash(source) })) }] };
    },
    async projectRead(repository, commit, folder, paths) {
      state.reads.push({ commit, paths });
      return { files: paths.map((path) => ({ path, source: state.files.get(path) ?? null, revision: state.files.has(path) ? hash(state.files.get(path)) : null })) };
    },
    async projectCommit(repository, branch, folder, head, message, additions, deletions) {
      state.expected.push(head);
      if (head !== state.head) {
        throw Object.assign(new Error('moved'), { code: 'moved', head: state.head,
          files: Object.fromEntries([...state.files].map(([path, source]) => [path, hash(source)])) });
      }
      for (const change of additions) state.files.set(change.path, change.source);
      for (const change of deletions) state.files.delete(change.path);
      state.head = String(state.commits.length + 1).padStart(40, 'b');
      state.commits.push({ head: state.head, message, additions, deletions });
      if (state.lost) { state.lost = false; throw Object.assign(new Error('offline'), { code: 'offline' }); }
      return { head: state.head, files: Object.fromEntries([...state.files].map(([path, source]) => [path, hash(source)])) };
    },
  };
  return { state, broker };
}

test('a failed GitHub look never advances the head before its files have been read', async () => {
  const { state, broker, provider, store, record } = await githubBoard();
  const sync = project.createSync({ store, provider, numbering: model, authorized: () => true, delay: 60000 });
  sync.place(record.id, 'github');
  state.files.set(drawing, 'theirs');
  state.head = 'c'.repeat(40);
  broker.projectRead = async () => { throw Object.assign(new Error('offline'), { code: 'offline' }); };
  await sync.check(record.id, { force: true });
  assert.equal(sync.state(record.id).state, 'offline');
  assert.equal((await store.list(record.id))[0].remote.head, 'a'.repeat(40));
  await store.write(record.id, drawing, 'mine');
  await sync.flush(record.id);
  assert.equal(state.expected.at(-1), 'a'.repeat(40));
  sync.close();
});

test('a lost GitHub commit followed by a different board change never skips the look', async () => {
  const { state, provider, store, record } = await githubBoard();
  const sync = project.createSync({ store, provider, numbering: model, merge: model.mergeBoardBundles,
    validate: (bundle) => model.validateBundleSources(bundle.boardSource, bundle.configSource, bundle.historySource),
    authorized: () => true, delay: 60000 });
  sync.place(record.id, 'github');
  await store.write(record.id, board, boardSource('Mine'));
  await store.write(record.id, drawing, 'sent');
  state.lost = true;
  await sync.flush(record.id);
  state.files.set(board, boardSource('Theirs'));
  state.head = 'c'.repeat(40);
  await store.write(record.id, drawing, 'typed after the lost answer');
  await sync.flush(record.id);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(state.files.get(board), boardSource('Theirs'));
  assert.equal(state.files.get(drawing), 'typed after the lost answer');
  sync.close();
});

test('an unreadable GitHub board does not hold up an unrelated drawing', async () => {
  const { state, provider, store, record } = await githubBoard();
  const sync = project.createSync({ store, provider, numbering: model, merge: model.mergeBoardBundles,
    validate: (bundle) => model.validateBundleSources(bundle.boardSource, bundle.configSource, bundle.historySource),
    authorized: () => true, delay: 60000 });
  sync.place(record.id, 'github');
  state.files.set(board, '# Invalid board');
  state.head = 'c'.repeat(40);
  await sync.check(record.id, { force: true });
  assert.ok(sync.state(record.id).conflicts.includes(board));
  await store.write(record.id, 'diagrams/new.ledgerdraw', 'new');
  await sync.flush(record.id);
  assert.equal(state.files.get('diagrams/new.ledgerdraw'), 'new');
  assert.equal(state.files.get(board), '# Invalid board');
  sync.close();
});

test('a refused GitHub commit leaves no unconfirmed file behind', async () => {
  const { broker, provider, store, record } = await githubBoard();
  const sync = project.createSync({ store, provider, numbering: model, authorized: () => true, delay: 60000 });
  sync.place(record.id, 'github');
  broker.projectCommit = async () => { throw Object.assign(new Error('This branch is protected.'), { code: 'protected' }); };
  await store.write(record.id, 'diagrams/new.ledgerdraw', 'new');
  await sync.flush(record.id);
  assert.equal(sync.state(record.id).state, 'error');
  assert.deepEqual(await store.unsure(record.id), {});
  sync.close();
});

test('a new GitHub sign-in clears the old refusal before another save', async () => {
  const { broker, provider, store, record } = await githubBoard();
  const states = [];
  let signed = true;
  const sync = project.createSync({ store, provider, numbering: model, authorized: () => signed, delay: 60000,
    onState: (value) => states.push(value) });
  sync.place(record.id, 'github');
  assert.equal(sync.clearError('missing'), undefined);
  const commit = broker.projectCommit;
  await store.write(record.id, drawing, 'mine');
  broker.projectCommit = async () => { throw Object.assign(new Error('This branch is protected.'), { code: 'protected', detail: 'Old refusal' }); };
  await sync.flush(record.id);
  assert.equal(sync.state(record.id).detail, 'Old refusal');
  broker.projectCommit = async () => { throw Object.assign(new Error('GitHub access ended.'), { code: 'reconnect' }); };
  await sync.flush(record.id);
  assert.equal(sync.state(record.id).code, 'reconnect');
  assert.equal(sync.state(record.id).detail, 'Old refusal');
  signed = false;
  sync.clearError(record.id);
  assert.ok(['code', 'message', 'detail', 'retryAfter'].every((key) => !Object.hasOwn(sync.state(record.id), key)));
  assert.equal(sync.state(record.id).state, 'auth');
  signed = true;
  broker.projectCommit = commit;
  await sync.flush(record.id);
  assert.equal(sync.state(record.id).state, 'saved');
  assert.ok(states.slice(states.findIndex((value) => value.state === 'auth') + 1).every((value) =>
    !Object.hasOwn(value, 'code') && !Object.hasOwn(value, 'detail')));
  sync.close();
});

test('GitHub busy looks retry without becoming errors, and access loss says so', async () => {
  const { broker, provider, store, record } = await githubBoard();
  const time = 0;
  let timerId = 0;
  const timers = new Map();
  const sync = project.createSync({ store, provider, numbering: model, authorized: () => true, delay: 60000, checkInterval: 1000,
    now: () => time, schedule: (work, wait) => { timers.set(++timerId, { work, wait }); return timerId; }, cancel: (id) => timers.delete(id) });
  sync.place(record.id, 'github');
  const list = broker.projectList;
  broker.projectList = async () => { throw Object.assign(new Error('GitHub is busy. Your changes will save shortly.'), { code: 'rate', retryAfter: 2000 }); };
  await sync.check(record.id, { force: true });
  assert.equal(sync.state(record.id).state, 'retry');
  assert.match(sync.state(record.id).message, /GitHub is busy/);
  assert.ok([...timers.values()].some((timer) => timer.wait === 2000));
  broker.projectList = list;
  const timer = [...timers.values()].find((item) => item.wait === 2000);
  timer.work();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(sync.state(record.id).state, 'saved');
  broker.projectList = async () => { throw Object.assign(new Error('GitHub access was not granted.'), { code: 'forbidden' }); };
  await sync.check(record.id, { force: true });
  assert.equal(sync.state(record.id).state, 'error');
  assert.match(sync.state(record.id).message, /access was not granted/);
  sync.close();
});

test('GitHub project provider reads 60 diagrams at a fixed commit in one request', async () => {
  const github = require('../../src/webview/project-github.js');
  const { state, broker } = fake();
  const provider = github.createProvider({ broker });
  const paths = Array.from({ length: 60 }, (_, index) => `diagrams/${index}.ledgerdraw`);
  for (const path of paths) state.files.set(path, path);
  const record = { remote: { repository: 'octo/project', branch: 'main', folder: 'work', head: state.head } };
  const files = await provider.readMany(record, paths.map((path) => [path, { path, revision: hash(path) }]));
  assert.equal(files.length, 60);
  assert.equal(state.reads.length, 1);
  assert.equal(state.reads[0].paths.length, 60);
  assert.equal(state.reads[0].commit, 'a'.repeat(40));
  assert.equal(files[59].source, paths[59]);
});

test('GitHub project sync batches 60 diagrams and a deletion, and verifies every hash', async () => {
  const github = require('../../src/webview/project-github.js');
  const { state, broker } = fake();
  state.files.set('diagrams/old.ledgerdraw', 'old');
  const store = project.createStore(null);
  const record = await store.create({ kind: 'diagram', name: 'Website launch' });
  await store.update(record.id, { place: 'github', remote: { repository: 'octo/project', branch: 'main', folder: 'work', head: state.head } });
  await store.write(record.id, 'diagrams/old.ledgerdraw', 'old');
  await store.commit(record.id, 'diagrams/old.ledgerdraw', 'old', hash('old'));
  await store.remove(record.id, 'diagrams/old.ledgerdraw');
  for (let index = 0; index < 60; index++) await store.write(record.id, `diagrams/${index}.ledgerdraw`, `diagram ${index}`);
  const sync = project.createSync({ store, provider: github.createProvider({ broker }), authorized: () => true, delay: 100000 });
  sync.place(record.id, 'github');
  await sync.flush(record.id);
  assert.equal(state.commits.length, 1);
  assert.equal(state.commits[0].additions.length, 60);
  assert.deepEqual(state.commits[0].deletions, [{ path: 'diagrams/old.ledgerdraw' }]);
  assert.match(state.commits[0].message, /Website launch.*60 diagrams/);
  assert.equal(state.files.has('diagrams/old.ledgerdraw'), false);
  assert.equal(sync.state(record.id).state, 'saved');
  sync.close();
});

test('GitHub commit messages describe tickets, settings and packs without ticket text or history', () => {
  const base = boardSource('Base');
  const three = fixtures.buildBoard({ Inbox: [fixtures.card({ id: 'AO-001', title: 'Private one' }), fixtures.card({ id: 'AO-002', title: 'Private two' }), fixtures.card({ id: 'AO-003', title: 'Private three' })].join('\n\n') });
  const record = { name: 'Garden plan' };
  const changes = [{ path: board, source: three }, { path: 'KANBAN-CONFIG.md', source: fixtures.CURRENT_CONFIG }, { path: 'KANBAN-HISTORY.md', source: fixtures.HISTORY }];
  assert.equal(project.commitMessage(record, changes, [], [], new Map(), model), 'Add Garden plan: 3 tickets');
  const revisions = new Map([[board, { source: base, revision: 'old' }], ['KANBAN-CONFIG.md', { source: fixtures.CURRENT_CONFIG, revision: 'old' }]]);
  const one = [{ path: board, source: boardSource('Changed') }, { path: 'KANBAN-HISTORY.md', source: 'history' }];
  assert.equal(project.commitMessage(record, one, [], [], revisions, model), 'Update Garden plan: 1 ticket');
  assert.equal(project.commitMessage(record, [{ path: 'KANBAN-CONFIG.md', source: 'settings' }], [], [], revisions, model), 'Update Garden plan: settings');
  assert.equal(project.commitMessage(record, [{ path: 'diagrams/packs/custom.ledgerpack.json', source: '{}' }], [], [], revisions, model), 'Update Garden plan: 1 shape pack');
  assert.equal(project.commitMessage(record, [{ path: board, source: fixtures.EMPTY_BOARD }], [], [], revisions, model), 'Update Garden plan: 1 ticket deleted');
});

test('a lost GitHub commit is acknowledged by hash before a later edit is sent', async () => {
  const github = require('../../src/webview/project-github.js');
  const { state, broker } = fake();
  const store = project.createStore(null);
  const record = await store.create({ kind: 'diagram', name: 'Project' });
  await store.update(record.id, { place: 'github', remote: { repository: 'octo/project', branch: 'main', folder: 'work', head: state.head } });
  await store.write(record.id, 'diagrams/a.ledgerdraw', 'first');
  const sync = project.createSync({ store, provider: github.createProvider({ broker }), authorized: () => true, delay: 100000 });
  sync.place(record.id, 'github');
  state.lost = true;
  await sync.flush(record.id);
  assert.equal(sync.state(record.id).state, 'offline');
  assert.equal(state.files.get('diagrams/a.ledgerdraw'), 'first');
  await store.write(record.id, 'diagrams/a.ledgerdraw', 'typed while offline');
  await sync.flush(record.id);
  await sync.check(record.id, { force: true });
  assert.equal(state.commits.length, 2);
  assert.equal(state.commits[1].additions[0].source, 'typed while offline');
  assert.equal(sync.state(record.id).state, 'saved');
  assert.equal((await store.revision(record.id, 'diagrams/a.ledgerdraw')).revision, hash('typed while offline'));
  sync.close();
});

test('GitHub changes wait 30 seconds, but save at least every five minutes while work continues', async () => {
  const store = project.createStore(null);
  const record = await store.create({ kind: 'diagram', name: 'Project' });
  await store.update(record.id, { place: 'github', remote: { repository: 'octo/project', branch: 'main', folder: 'work' } });
  let time = 0;
  let id = 0;
  const timers = new Map();
  const states = [];
  const sync = project.createSync({ store, provider: { timing: () => ({ delay: 30000, max: 300000 }) }, authorized: () => false,
    now: () => time, schedule: (work, wait) => { timers.set(++id, { work, wait }); return id; }, cancel: (key) => timers.delete(key),
    onState: (value) => states.push(value) });
  sync.place(record.id, 'github');
  await store.write(record.id, 'diagrams/a.ledgerdraw', 'first');
  assert.equal([...timers.values()][0].wait, 30000);
  time = 290000;
  await store.write(record.id, 'diagrams/a.ledgerdraw', 'second');
  assert.equal([...timers.values()][0].wait, 10000);
  sync.close();
});
