'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { checkoutDiagram } = require('../fixtures/diagram-fixtures');

const { Request, Response } = globalThis;
const origin = 'https://ledgerboard.app';
const redirectUri = 'https://api.ledgerboard.app/github/callback';
const key = 'a'.repeat(43);

async function setup(fetchImpl = async () => assert.fail('Unexpected GitHub request')) {
  const { createGithubBroker, createMemoryGithubStore } = await import('../../scripts/diagram-github-broker.mjs');
  let next = 0;
  return createGithubBroker({
    clientId: 'public-test-client', clientSecret: 'synthetic-test-value', redirectUri,
    store: createMemoryGithubStore({ now: () => 1000000 }), fetchImpl, now: () => 1000000,
    randomId: () => String(++next).padStart(43, 'a'),
  });
}

async function send(broker, path, { method = 'POST', body = {}, headers = {} } = {}) {
  const request = new Request(`https://api.ledgerboard.app/github${path}`, {
    method, headers: { Origin: origin, 'X-Requested-With': 'LedgerBoard', 'X-LedgerBoard-Session-Key': key,
      ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}), ...headers },
    ...(method === 'POST' ? { body: JSON.stringify(body) } : {}),
  });
  return broker.handle(request);
}

async function connected(fetchImpl) {
  const broker = await setup(fetchImpl);
  const start = await (await send(broker, '/sessions', { body: { origin } })).json();
  const callback = await send(broker, `/callback?state=${start.state}&code=synthetic-code`, { method: 'GET' });
  assert.equal(callback.status, 200);
  assert.doesNotMatch(await callback.text(), /synthetic-code|synthetic-token|synthetic-test-value/);
  return { broker, start };
}

test('GitHub broker uses PKCE, only allows LedgerBoard origins and never exposes its client secret or tokens', async () => {
  const calls = [];
  const { broker, start } = await connected(async (url, options) => {
    calls.push({ url, options });
    if (url === 'https://github.com/login/oauth/access_token') {
      return Response.json({
        access_token: 'synthetic-token', refresh_token: 'synthetic-refresh', expires_in: 28800, refresh_token_expires_in: 15897600,
      });
    }
    if (url === 'https://api.github.com/user') return Response.json({ login: 'fixture-user' });
    assert.fail(`Unexpected GitHub request: ${url}`);
  });
  const url = new URL(start.authorizationUrl);
  assert.equal(url.origin, 'https://github.com');
  assert.equal(url.searchParams.get('client_id'), 'public-test-client');
  assert.equal(url.searchParams.get('redirect_uri'), redirectUri);
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(url.searchParams.get('code_challenge').length, 43);
  assert.equal(url.searchParams.get('scope'), 'offline_access');
  const status = await send(broker, `/sessions/${start.sessionId}/status`);
  assert.deepEqual(await status.json(), { connected: true, login: 'fixture-user' });
  const token = calls[0];
  assert.equal(token.options.body.get('client_secret'), 'synthetic-test-value');
  assert.equal(token.options.body.get('code_verifier').length, 43);
  assert.equal(token.options.redirect, 'error');
  assert.equal(calls[1].options.headers.Authorization, 'Bearer synthetic-token');
  assert.equal((await send(broker, `/sessions/${start.sessionId}/status`, { headers: { 'X-LedgerBoard-Session-Key': 'wrong' } })).status, 403);
  assert.equal((await send(broker, '/sessions', { body: { origin: 'https://untrusted.test' } })).status, 403);
  assert.equal((await send(broker, '/sessions', { body: { origin }, headers: { Origin: 'https://untrusted.test' } })).status, 403);
  const installed = await send(broker, '/callback?installation_id=7&setup_action=install', { method: 'GET' });
  assert.equal(installed.status, 200);
  assert.match(await installed.text(), /Installation received/);
  const blocked = await send(broker, `/sessions/${start.sessionId}/api`, { body: { action: 'read', repository: 'owner/repo', path: 'private.txt' } });
  assert.equal(blocked.status, 400);
});

test('GitHub broker lists only accessible repositories and diagram files and saves exact content with conflict protection', async () => {
  const { readDiagram, writeDiagram, upgradeDocument } = await import('../../src/webview/diagram-codec.mjs');
  const source = writeDiagram(upgradeDocument(checkoutDiagram()));
  const sha = 'f'.repeat(40);
  let contents = null;
  const calls = [];
  const { broker, start } = await connected(async (url, options) => {
    calls.push({ url, options });
    if (url === 'https://github.com/login/oauth/access_token') return Response.json({ access_token: 'synthetic-token', expires_in: 28800 });
    if (url === 'https://api.github.com/user') return Response.json({ login: 'fixture-user' });
    if (url.includes('/user/installations?')) return Response.json({ installations: [{ id: 7 }] });
    if (url.includes('/user/installations/7/repositories')) return Response.json({ repositories: [{ id: 2, full_name: 'fixture/project', private: true, default_branch: 'main', permissions: { push: true } }] });
    if (url.includes('/repos/fixture/project/branches')) return Response.json([{ name: 'main' }, { name: 'design' }]);
    if ((url.endsWith('/contents/diagrams') || url.includes('/contents/diagrams?')) && options.method === 'GET') {
      return contents === null
        ? Response.json([{ type: 'dir', name: 'Nested', path: 'diagrams/Nested' }, { type: 'file', name: 'private.txt', path: 'diagrams/private.txt' }])
        : Response.json({ type: 'file', name: 'checkout.ledgerdraw', path: 'diagrams/checkout.ledgerdraw', sha,
          size: Buffer.byteLength(contents), encoding: 'base64', content: Buffer.from(contents).toString('base64') });
    }
    if (url.includes('/contents/diagrams/checkout.ledgerdraw') && options.method === 'GET') {
      return contents === null ? new Response(null, { status: 404 })
        : Response.json({ type: 'file', name: 'checkout.ledgerdraw', path: 'diagrams/checkout.ledgerdraw', sha,
          size: Buffer.byteLength(contents), encoding: 'base64', content: Buffer.from(contents).toString('base64') });
    }
    if (url.includes('/contents/diagrams/checkout.ledgerdraw') && options.method === 'PUT') {
      const body = JSON.parse(options.body);
      if (contents && body.sha !== sha) return new Response(null, { status: 409 });
      contents = Buffer.from(body.content, 'base64').toString('utf8');
      return Response.json({ content: { sha }, commit: { sha: 'c'.repeat(40) } }, { status: 201 });
    }
    assert.fail(`Unexpected GitHub request: ${url}`);
  });
  const api = (action, body = {}) => send(broker, `/sessions/${start.sessionId}/api`, { body: { action, ...body } });
  assert.deepEqual((await (await api('repositories')).json()).repositories, [{ id: 2, fullName: 'fixture/project', private: true, defaultBranch: 'main', push: true }]);
  assert.deepEqual((await (await api('branches', { repository: 'fixture/project' })).json()).branches, ['main', 'design']);
  assert.deepEqual((await (await api('contents', { repository: 'fixture/project', path: 'diagrams', branch: 'main' })).json()).entries,
    [{ type: 'dir', name: 'Nested', path: 'diagrams/Nested' }]);
  const saved = await api('save', { repository: 'fixture/project', path: 'diagrams', name: 'checkout.ledgerdraw', branch: 'main', source });
  assert.equal(saved.status, 200);
  assert.equal((await saved.json()).sha, sha);
  assert.equal(readDiagram(contents).document.id, 'checkout');
  assert.deepEqual(readDiagram(contents).document.tickets, ['AO-002']);
  const read = await api('read', { repository: 'fixture/project', path: 'diagrams/checkout.ledgerdraw', branch: 'main' });
  assert.equal((await read.json()).source, contents);
  assert.equal((await api('save', { repository: 'fixture/project', path: 'diagrams', name: 'checkout.ledgerdraw', branch: 'main', source })).status, 409);
  assert.equal((await api('save', { repository: 'fixture/project', path: 'diagrams', name: 'checkout.ledgerdraw', branch: 'main', source, expectedSha: sha })).status, 200);
  assert.equal((await api('save', { repository: 'fixture/project', path: 'diagrams', name: 'checkout.ledgerdraw', branch: 'main', source: '# BOARD.md' })).status, 400);
  assert.equal((await api('save', { repository: 'fixture/project', path: 'diagrams', name: 'checkout.ledger.json', branch: 'main', source })).status, 422);
  assert.ok(calls.every(({ options }) => options.redirect === 'error'));
});

test('GitHub broker revokes only the session token and never leaks credentials', async () => {
  const calls = [];
  const { broker, start } = await connected(async (url, options) => {
    calls.push({ url, options });
    if (url === 'https://github.com/login/oauth/access_token') return Response.json({ access_token: 'synthetic-token', expires_in: 28800 });
    if (url === 'https://api.github.com/user') return Response.json({ login: 'fixture-user' });
    if (url === 'https://api.github.com/applications/public-test-client/token') return new Response(null, { status: 204 });
    assert.fail(`Unexpected GitHub request: ${url}`);
  });
  const response = await send(broker, `/sessions/${start.sessionId}/disconnect`);
  assert.equal(response.status, 200);
  assert.equal(calls.at(-1).options.method, 'DELETE');
  assert.equal(JSON.parse(calls.at(-1).options.body).access_token, 'synthetic-token');
  assert.equal(calls.at(-1).options.headers.Authorization, `Basic ${Buffer.from('public-test-client:synthetic-test-value').toString('base64')}`);
  assert.equal((await send(broker, `/sessions/${start.sessionId}/status`)).status, 403);
});

test('GitHub sessions expire and the Cloudflare binding contains only public configuration', async () => {
  const fs = require('node:fs');
  const { applyGithubSessionOperation } = await import('../../scripts/diagram-github-broker.mjs');
  const pending = applyGithubSessionOperation(null, 'create', { id: 'fixture', key: 'hash', origin, verifier: 'verifier' }, 1000);
  assert.equal(pending.status, 'pending');
  assert.equal(applyGithubSessionOperation(pending, 'get', {}, pending.expiresAt), null);
  const config = fs.readFileSync('wrangler.github.jsonc', 'utf8');
  assert.match(config, /"class_name": "GithubSessions"/);
  assert.match(config, /"new_sqlite_classes": \["GithubSessions"\]/);
  assert.match(config, /"LEDGERBOARD_GITHUB_CLIENT_ID": "Iv23li8uvqIhLuNYvYJ6"/);
  assert.doesNotMatch(config, /CLIENT_SECRET|private_key|synthetic-test-value/);
});

test('GitHub saves the three board files in one commit and refuses a stale bundle', async () => {
  const bundle = { boardSource: '# Board', configSource: '# Config', historySource: '# History' };
  const sha = 'a'.repeat(40);
  const tree = 'b'.repeat(40);
  const commit = 'c'.repeat(40);
  const calls = [];
  const { broker, start } = await connected(async (url, options) => {
    calls.push({ url, options });
    if (url === 'https://github.com/login/oauth/access_token') return Response.json({ access_token: 'synthetic-token', expires_in: 28800 });
    if (url === 'https://api.github.com/user') return Response.json({ login: 'fixture-user' });
    if (url.includes('/git/ref/heads/main')) {
      return options.method === 'PATCH'
        ? Response.json({ object: { sha: commit } }) : Response.json({ object: { sha } });
    }
    if (url.endsWith(`/git/commits/${sha}`)) return Response.json({ tree: { sha: tree } });
    if (url.includes('/contents/boards/')) return new Response(null, { status: 404 });
    if (url.endsWith('/git/trees')) return Response.json({ sha: tree }, { status: 201 });
    if (url.endsWith('/git/commits')) return Response.json({ sha: commit }, { status: 201 });
    assert.fail(`Unexpected GitHub request: ${url}`);
  });
  const result = await send(broker, `/sessions/${start.sessionId}/api`,
    { body: { action: 'boardSave', repository: 'fixture/project', path: 'boards', branch: 'main', bundle } });
  assert.equal(result.status, 200);
  assert.equal((await result.json()).commit, commit);
  const treeCall = calls.find(({ url }) => url.endsWith('/git/trees'));
  assert.deepEqual(JSON.parse(treeCall.options.body).tree.map(({ path }) => path),
    ['boards/BOARD.md', 'boards/KANBAN-CONFIG.md', 'boards/KANBAN-HISTORY.md']);
  assert.equal(JSON.parse(calls.find(({ url }) => url.endsWith('/git/commits')).options.body).parents[0], sha);
  assert.equal(JSON.parse(calls.find(({ url, options }) => url.includes('/git/ref/heads/main') && options.method === 'PATCH').options.body).force, false);
  const stale = await send(broker, `/sessions/${start.sessionId}/api`,
    { body: { action: 'boardSave', repository: 'fixture/project', path: 'boards', branch: 'main', bundle, expected: { 'BOARD.md': 'wrong' } } });
  assert.equal(stale.status, 409);
});
