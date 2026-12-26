'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const test = require('node:test');

const { Request, Response } = globalThis;
const origin = 'https://ledgerboard.app';
const key = 'k'.repeat(43);
const hash = (value) => crypto.createHash('sha1').update(`blob ${Buffer.byteLength(value)}\0`).update(value).digest('hex');

function fake({ files = {}, empty = false, privateRepo = true, push = true } = {}) {
  const state = { files: new Map(Object.entries(files)), head: empty ? null : 'a'.repeat(40), commits: [], calls: [], protected: false, lost: false, rate: false, reset: false, gone: false, truncated: false, symlinks: new Map(), snapshots: new Map(), large: new Set() };
  if (!empty) state.snapshots.set(state.head, new Map(state.files));
  const head = () => { state.head = String(state.commits.length + 1).padStart(40, 'b'); state.snapshots.set(state.head, new Map(state.files)); return state.head; };
  const body = (value, status = 200, headers = {}) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json', ...headers } });
  state.fetch = async (url, options) => {
    const parsed = new URL(url);
    const path = decodeURIComponent(parsed.pathname);
    assert.equal(options.redirect, 'manual');
    assert.match(options.headers['User-Agent'], /LedgerBoard/);
    state.calls.push({ path, options });
    if (path === '/login/oauth/access_token') return body({ access_token: 'token', expires_in: 28800 });
    if (path === '/user') return body({ login: 'person' });
    if (path === '/graphql') {
      const data = JSON.parse(options.body);
      if (state.gone) return body({ errors: [{ type: 'NOT_FOUND', message: 'Could not resolve to a Repository.' }] });
      if (state.rate) return body({}, 403, { 'x-ratelimit-remaining': '0', ...(state.reset ? { 'x-ratelimit-reset': String(Date.parse('2026-12-25T13:00:00Z') / 1000) } : { 'retry-after': '12' }) });
      const repo = { defaultBranchRef: state.head ? { name: 'main', target: { oid: state.head, committedDate: '2026-12-25T12:00:00.000Z' } } : null, isPrivate: privateRepo, viewerPermission: push ? 'WRITE' : 'READ', isEmpty: !state.head };
      if (data.query.includes('createCommitOnBranch')) {
        const input = data.variables.input;
        if (!push) return body({ errors: [{ type: 'FORBIDDEN', message: 'Resource not accessible by integration' }] });
        if (state.protected) return body({ errors: [{ type: state.protected === 'forbidden' ? 'FORBIDDEN' : 'UNPROCESSABLE', message: 'Changes must be made through a pull request.' }] });
        if (input.expectedHeadOid !== state.head) return body({ errors: [{ type: 'STALE_DATA', message: 'The branch moved.' }] });
        if (!input.fileChanges.additions?.length && !input.fileChanges.deletions?.length) return body({ errors: [{ type: 'UNPROCESSABLE', message: 'fileChanges must contain at least one addition or deletion' }] });
        for (const change of input.fileChanges.additions || []) state.files.set(change.path, Buffer.from(change.contents, 'base64').toString());
        for (const change of input.fileChanges.deletions || []) state.files.delete(change.path);
        state.commits.push({ input, head: head() });
        if (state.lost) { state.lost = false; throw new Error('connection lost'); }
        return body({ data: { createCommitOnBranch: { commit: { oid: state.head } } } });
      }
      if (data.query.includes('isTruncated')) {
        const entries = {};
        for (const [key, value] of Object.entries(data.variables)) {
          if (/^p\d+$/.test(key)) {
            const path = value.slice(value.indexOf(':') + 1);
            const commit = value.slice(0, value.indexOf(':'));
            const source = (state.snapshots.get(commit) || state.files).get(path);
            if (source === undefined) { entries[`f${key.slice(1)}`] = null; continue; }
            const size = Buffer.byteLength(source);
            entries[`f${key.slice(1)}`] = state.large.has(path) ? { oid: hash(source), byteSize: 512001, isTruncated: true, text: '' }
              : { oid: hash(source), byteSize: size, isTruncated: size > 512000, text: size > 512000 ? source.slice(0, 512000) : source };
          }
        }
        return body({ data: { repository: entries } });
      }
      if (data.query.includes('ref(qualifiedName:')) {
        const branch = data.variables.branch?.replace(/^refs\/heads\//, '');
        repo.ref = branch === 'main' || branch === 'feature/work' ? { name: branch, target: { oid: state.head, committedDate: '2026-12-25T12:00:00.000Z' } } : null;
      }
      return body({ data: { repository: repo } });
    }
    if (path.startsWith('/repos/octo/project/git/trees/')) {
      const revision = path.split('/').at(-1);
      const tree = [...(state.snapshots.get(revision) || state.files)].map(([path, source]) => ({ path, sha: hash(source), type: 'blob', mode: '100644', size: Buffer.byteLength(source) }));
      for (const [path, sha] of state.symlinks) tree.push({ path, sha, type: 'blob', mode: '120000' });
      if (state.truncated && parsed.searchParams.has('recursive')) return body({ sha: state.head, tree: [], truncated: true });
      if (state.truncated) {
        return body({ sha: state.head, tree: [...new Set(tree.map((item) => item.path.split('/')[0]))].map((name) => {
          const file = tree.find((item) => item.path === name);
          return file || { path: name, type: 'tree', mode: '040000', sha: 'e'.repeat(40) };
        }).flatMap((item) => item.type === 'tree' ? [item] : [item]), truncated: false });
      }
      return body({ sha: state.head, tree, truncated: false });
    }
    if (path === '/repos/octo/project') return body({ default_branch: 'main' });
    if (path.startsWith('/repos/octo/project/git/blobs/')) {
      const item = [...new Set([state.files, ...state.snapshots.values()])].flatMap((files) => [...files]).find(([, source]) => hash(source) === path.split('/').at(-1));
      assert.ok(item);
      return body({ sha: path.split('/').at(-1), size: Buffer.byteLength(item[1]), encoding: 'base64', content: Buffer.from(item[1]).toString('base64') });
    }
    if (path.startsWith('/repos/octo/project/contents/') && options.method === 'PUT') {
      const data = JSON.parse(options.body);
      const name = path.split('/contents/')[1];
      state.files.set(name, Buffer.from(data.content, 'base64').toString());
      state.commits.push({ first: true, path: name, head: head() });
      return body({ content: { sha: hash(state.files.get(name)) }, commit: { sha: state.head } }, 201);
    }
    assert.fail(`Unexpected GitHub request ${options.method} ${url}`);
  };
  return state;
}

async function setup(options) {
  const state = fake(options);
  const { createGithubBroker, createMemoryGithubStore } = await import('../../scripts/diagram-github-broker.mjs');
  const broker = createGithubBroker({ clientId: 'public', clientSecret: 'synthetic', redirectUri: 'https://api.ledgerboard.app/github/callback',
    store: createMemoryGithubStore(), fetchImpl: state.fetch, randomId: () => 's'.repeat(43), now: () => Date.parse('2026-12-25T12:00:00Z') });
  async function send(path, data = {}, method = 'POST') {
    const response = await broker.handle(new Request(`https://api.ledgerboard.app/github${path}`, { method,
      headers: { Origin: origin, 'X-Requested-With': 'LedgerBoard', 'X-LedgerBoard-Session-Key': key, 'Content-Type': 'application/json' },
      ...(method === 'POST' ? { body: JSON.stringify(data) } : {}) }));
    return { status: response.status, data: await response.json() };
  }
  const session = (await send('/sessions', { origin })).data;
  await broker.handle(new Request(`https://api.ledgerboard.app/github/callback?state=${session.state}&code=code`));
  return { state, send: (action, data = {}) => send(`/sessions/${session.sessionId}/api`, { action, repository: 'octo/project', ...data }) };
}

test('GitHub project listing finds whole projects, keeps file hashes and rejects paths outside the folder', async () => {
  const { state, send } = await setup({ files: { 'README.md': 'ignore', 'BOARD.md': 'root', 'work/BOARD.md': 'board', 'work/diagrams/a.ledgerdraw': 'diagram', 'work/diagrams/packs/custom.ledgerpack.json': 'pack', 'work/private.txt': 'private', 'else/diagrams/b.ledger.json': 'diagram' } });
  const result = await send('project.list', { branch: 'main' });
  assert.equal(result.status, 200);
  assert.equal(result.data.head, 'a'.repeat(40));
  assert.equal(result.data.private, true);
  assert.equal(result.data.mayWrite, true);
  assert.equal(result.data.modified, '2026-12-25T12:00:00.000Z');
  assert.equal(result.data.projects.find((project) => project.folder === 'work').files[0].modified, result.data.modified);
  assert.deepEqual(result.data.projects.map((project) => project.folder), ['', 'else', 'work']);
  assert.deepEqual(result.data.projects.find((project) => project.folder === 'work').files.map((file) => file.path), ['BOARD.md', 'diagrams/a.ledgerdraw', 'diagrams/packs/custom.ledgerpack.json']);
  assert.equal(result.data.projects.find((project) => project.folder === 'work').files[0].revision, hash('board'));
  for (const path of ['../private.txt', 'diagrams/../../private.txt', 'diagrams\\file.ledgerdraw', 'private.txt', 'diagrams/.git/secret.ledgerdraw']) {
    assert.equal((await send('project.read', { commit: state.head, folder: 'work', paths: [path] })).status, 400);
    assert.equal((await send('project.commit', { branch: 'main', folder: 'work', expectedHead: state.head, message: 'Update work', additions: [{ path, source: 'x' }] })).status, 400);
  }
  assert.equal((await send('project.read', { commit: state.head, folder: 'work', paths: Array(101).fill('BOARD.md') })).status, 400);
  assert.equal((await send('project.list', { folder: '.git' })).status, 400);
});

test('GitHub reads 100 files at once and a truncated large blob by its hash', async () => {
  const files = Object.fromEntries(Array.from({ length: 60 }, (_, index) => [`work/diagrams/${index}.ledgerdraw`, `diagram ${index}`]));
  files['work/diagrams/large.ledgerdraw'] = 'a'.repeat(512001);
  const { state, send } = await setup({ files });
  const paths = Array.from({ length: 60 }, (_, index) => `diagrams/${index}.ledgerdraw`).concat('diagrams/large.ledgerdraw');
  const result = await send('project.read', { commit: state.head, folder: 'work', paths });
  assert.equal(result.status, 200);
  assert.equal(result.data.files.length, 61);
  assert.equal(result.data.files[60].source.length, 512001);
  assert.equal(result.data.files[60].revision, hash(files['work/diagrams/large.ledgerdraw']));
  assert.equal(state.calls.filter(({ path }) => path === '/graphql').length, 1);
  assert.equal(state.calls.filter(({ path }) => path.includes('/git/blobs/')).length, 1);
  assert.equal((await send('project.commit', { branch: 'main', folder: 'work', expectedHead: state.head, message: 'Update work', additions: [{ path: 'diagrams/too.ledgerdraw', source: 'a'.repeat(4 * 1024 * 1024 + 1) }] })).status, 413);
  const hundred = Object.fromEntries(Array.from({ length: 100 }, (_, index) => [`work/diagrams/${index}.ledgerdraw`, `source ${index}`]));
  const exact = await setup({ files: hundred });
  const read = await exact.send('project.read', { commit: exact.state.head, folder: 'work', paths: Object.keys(hundred).map((path) => path.slice('work/'.length)) });
  assert.equal(read.status, 200);
  assert.equal(read.data.files.length, 100);
  assert.equal(exact.state.calls.filter(({ path }) => path === '/graphql').length, 1);
});

test('GitHub bounds large blob reads to thirty and rejects a symlink on read', async () => {
  const files = Object.fromEntries(Array.from({ length: 31 }, (_, index) => [`work/diagrams/${index}.ledgerdraw`, `source ${index}`]));
  const { state, send } = await setup({ files });
  for (const path of Object.keys(files)) state.large.add(path);
  const paths = Object.keys(files).map((path) => path.slice('work/'.length));
  assert.equal((await send('project.read', { commit: state.head, folder: 'work', paths })).status, 413);
  assert.equal(state.calls.filter(({ path }) => path.includes('/git/blobs/')).length, 0);
  state.symlinks.set('work/diagrams/link.ledgerdraw', 'f'.repeat(40));
  assert.equal((await send('project.read', { commit: state.head, folder: 'work', paths: ['diagrams/link.ledgerdraw'] })).data.error, 'invalid-path');
});

test('GitHub commits 60 diagrams together and retries only unrelated branch moves', async () => {
  const { state, send } = await setup({ files: { 'work/BOARD.md': 'board', 'outside.txt': 'outside' } });
  const changes = Array.from({ length: 60 }, (_, index) => ({ path: `diagrams/${index}.ledgerdraw`, source: `diagram ${index}` }));
  const first = await send('project.commit', { branch: 'main', folder: 'work', expectedHead: state.head, message: 'Update work: 60 diagrams', additions: changes });
  assert.equal(first.status, 200);
  assert.equal(state.commits.length, 1);
  assert.equal(state.commits[0].input.fileChanges.additions.length, 60);
  assert.equal(state.files.get('work/diagrams/59.ledgerdraw'), 'diagram 59');
  const previous = first.data.head;
  state.files.set('outside.txt', 'someone else');
  state.head = 'd'.repeat(40);
  const next = await send('project.commit', { branch: 'main', folder: 'work', expectedHead: previous, message: 'Update work', deletions: [{ path: 'diagrams/0.ledgerdraw' }] });
  assert.equal(next.status, 200);
  assert.equal(state.commits.length, 2);
  assert.equal(state.commits[1].input.expectedHeadOid, 'd'.repeat(40));
  assert.equal(state.files.has('work/diagrams/0.ledgerdraw'), false);
  assert.equal(state.files.get('outside.txt'), 'someone else');
  state.files.set('work/BOARD.md', 'other board');
  state.head = 'e'.repeat(40);
  const moved = await send('project.commit', { branch: 'main', folder: 'work', expectedHead: next.data.head, message: 'Update work', additions: [{ path: 'BOARD.md', source: 'mine' }] });
  assert.equal(moved.status, 409);
  assert.equal(moved.data.error, 'moved');
  assert.equal(moved.data.head, 'e'.repeat(40));
  assert.equal(state.commits.length, 2);
});

test('a matching lost commit is acknowledged only when nothing else in the project changed', async () => {
  const { state, send } = await setup({ files: { 'work/BOARD.md': 'board', 'work/diagrams/a.ledgerdraw': 'old' } });
  const previous = state.head;
  const move = (extra) => {
    state.files.set('work/diagrams/a.ledgerdraw', 'mine');
    if (extra) state.files.set('work/diagrams/b.ledgerdraw', 'theirs');
    state.head = 'd'.repeat(40);
    state.snapshots.set(state.head, new Map(state.files));
  };
  move(true);
  const moved = await send('project.commit', { branch: 'main', folder: 'work', expectedHead: previous, message: 'Update work', additions: [{ path: 'diagrams/a.ledgerdraw', source: 'mine' }] });
  assert.equal(moved.status, 409);
  assert.equal(moved.data.error, 'moved');
  assert.equal(moved.data.files['diagrams/b.ledgerdraw'], hash('theirs'));
  assert.equal(state.commits.length, 0);
  state.files.delete('work/diagrams/b.ledgerdraw');
  move(false);
  const ours = await send('project.commit', { branch: 'main', folder: 'work', expectedHead: previous, message: 'Update work', additions: [{ path: 'diagrams/a.ledgerdraw', source: 'mine' }] });
  assert.equal(ours.status, 200);
  assert.equal(ours.data.head, state.head);
  assert.equal(state.commits.length, 0);
});

test('GitHub initializes an empty repository and explains rights, protection and rate limits', async () => {
  const { state, send } = await setup({ empty: true });
  assert.deepEqual((await send('project.list')).data.projects, []);
  const initial = await send('project.commit', { branch: 'main', folder: 'work', expectedHead: null, message: 'Update work', additions: [{ path: 'BOARD.md', source: 'board' }, { path: 'diagrams/a.ledgerdraw', source: 'drawing' }] });
  assert.equal(initial.status, 200);
  assert.equal(state.files.get('work/BOARD.md'), 'board');
  assert.equal(state.files.get('work/diagrams/a.ledgerdraw'), 'drawing');
  assert.ok(state.commits.some((commit) => commit.first));
  state.protected = true;
  assert.equal((await send('project.commit', { branch: 'main', folder: 'work', expectedHead: state.head, message: 'Update work', additions: [{ path: 'BOARD.md', source: 'new' }] })).data.error, 'protected');
  state.protected = 'forbidden';
  const protectedBranch = await send('project.commit', { branch: 'main', folder: 'work', expectedHead: state.head, message: 'Update work', additions: [{ path: 'BOARD.md', source: 'new' }] });
  assert.equal(protectedBranch.data.error, 'protected');
  assert.equal(protectedBranch.data.detail, 'Changes must be made through a pull request.');
  state.protected = false;
  state.rate = true;
  const rate = await send('project.list');
  assert.equal(rate.status, 429);
  assert.equal(rate.data.retryAfter, 12000);
  state.reset = true;
  assert.equal((await send('project.list')).data.retryAfter, 3600000);
  state.rate = false;
  state.gone = true;
  assert.equal((await send('project.list')).data.error, 'forbidden');
});

test('GitHub never overwrites symlinks and concurrent project commits return a moved branch', async () => {
  const { state, send } = await setup({ files: { 'work/BOARD.md': 'board' } });
  state.symlinks.set('work/diagrams/link.ledgerdraw', 'f'.repeat(40));
  state.symlinks.set('work/diagrams/linked', 'f'.repeat(40));
  assert.equal((await send('project.commit', { branch: 'main', folder: 'work', expectedHead: state.head, message: 'Update work', additions: [{ path: 'diagrams/link.ledgerdraw', source: 'replacement' }] })).data.error, 'invalid-path');
  assert.equal((await send('project.commit', { branch: 'main', folder: 'work', expectedHead: state.head, message: 'Update work', additions: [{ path: 'diagrams/linked/file.ledgerdraw', source: 'replacement' }] })).data.error, 'invalid-path');
  state.symlinks.clear();
  const results = await Promise.all([
    send('project.commit', { branch: 'main', folder: 'work', expectedHead: state.head, message: 'Update work', additions: [{ path: 'BOARD.md', source: 'first' }] }),
    send('project.commit', { branch: 'main', folder: 'work', expectedHead: state.head, message: 'Update work', additions: [{ path: 'BOARD.md', source: 'second' }] }),
  ]);
  assert.deepEqual(results.map((result) => result.status).sort(), [200, 409]);
  assert.equal(state.commits.length, 1);
  assert.equal(results.find((result) => result.status === 409).data.error, 'moved');
});
