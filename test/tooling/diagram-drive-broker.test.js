'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createDiagramDriveBrokerServer, diagramScope, boardScope } = require('../../scripts/diagram-drive-broker.js');
const { Response } = globalThis;

const origin = 'https://ledgerboard.app';
const key = 'a'.repeat(43);

function setup(fetchImpl = async () => assert.fail('Unexpected provider request')) {
  return createDiagramDriveBrokerServer({
    clientId: 'public-test-client', clientSecret: 'synthetic-test-value',
    redirectUri: 'https://api.ledgerboard.app/google-drive/callback', fetchImpl,
  });
}

async function request(broker, { path = '/google-drive/sessions', method = 'POST', body = {}, headers = {}, originHeader = origin } = {}) {
  const req = { method, url: path, headers: { origin: originHeader, 'x-requested-with': 'LedgerBoard',
    'x-ledgerboard-session-key': key, ...headers }, async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(body)); } };
  const response = { headers: new Map(), setHeader(name, value) { this.headers.set(name, value); },
    end(value) { this.body = value; } };
  await broker.handle(req, response);
  return { status: response.statusCode, headers: response.headers, body: response.body,
    json: () => JSON.parse(response.body) };
}

test('the broker grants only one reviewed scope and exposes native folder/file picker parameters', async () => {
  const broker = setup();
  for (const picker of ['folder', 'file']) {
    const reply = await request(broker, { body: { scope: diagramScope, redirectOrigin: origin, picker } });
    assert.equal(reply.status, 200);
    const url = new URL(reply.json().authorizationUrl);
    assert.equal(url.searchParams.get('scope'), diagramScope);
    assert.equal(url.searchParams.get('trigger_onepick'), 'true');
    assert.equal(url.searchParams.get('include_granted_scopes'), 'false');
    assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(url.searchParams.get('allow_folder_selection'), picker === 'folder' ? 'true' : null);
    assert.equal(url.searchParams.get('mimetypes'), picker === 'file' ? 'application/json,application/octet-stream' : null);
  }
  const board = await request(broker, { body: { scope: boardScope, redirectOrigin: origin } });
  assert.equal(new URL(board.json().authorizationUrl).searchParams.get('scope'), boardScope);
  assert.equal((await request(broker, { body: { scope: `${diagramScope} ${boardScope}`, redirectOrigin: origin } })).status, 403);
  assert.equal((await request(broker, { body: { scope: diagramScope, redirectOrigin: origin }, headers: { origin: 'https://untrusted.example' } })).status, 403);
  assert.equal((await request(broker, { body: { scope: diagramScope, redirectOrigin: origin }, headers: { 'x-ledgerboard-session-key': 'wrong' } })).status, 403);
});

test('the broker polls without exposing the code, verifies account and scope, and revokes the exact grant', async () => {
  const calls = [];
  const broker = setup(async (url, options) => {
    calls.push({ url, options });
    if (url === 'https://oauth2.googleapis.com/token') return Response.json({ access_token: 'synthetic-access', expires_in: 3600, scope: diagramScope });
    if (url.startsWith('https://www.googleapis.com/drive/v3/about')) return Response.json({ user: { permissionId: 'account-a' } });
    if (url === 'https://oauth2.googleapis.com/revoke') return new Response(null, { status: 200 });
    assert.fail(`Unexpected provider endpoint: ${url}`);
  });
  const session = (await request(broker, { body: { scope: diagramScope, redirectOrigin: origin, picker: 'folder' } })).json();
  const tokenPath = `/google-drive/sessions/${session.sessionId}/token`;
  assert.equal((await request(broker, { path: tokenPath })).status, 202);
  assert.equal((await request(broker, { path: tokenPath, headers: { 'x-ledgerboard-session-key': 'b'.repeat(43) } })).status, 403);
  const callback = await request(broker, { method: 'GET', path: `/google-drive/callback?state=${session.state}&code=synthetic-code&picked_file_ids=folder-1` });
  assert.equal(callback.status, 200);
  assert.doesNotMatch(callback.body, /synthetic-code|synthetic-access|client_secret/);
  const token = (await request(broker, { path: tokenPath })).json();
  assert.equal(token.accessToken, 'synthetic-access');
  assert.deepEqual(token.pickedIds, ['folder-1']);
  assert.equal(token.account.length, 64);
  assert.equal(token.scope, diagramScope);
  assert.equal(calls[0].options.body.get('client_secret'), 'synthetic-test-value');
  assert.equal((await request(broker, { path: `/google-drive/sessions/${session.sessionId}/revoke` })).status, 200);
  assert.equal(calls.at(-1).options.body.get('token'), 'synthetic-access');
  assert.equal((await request(broker, { path: tokenPath })).status, 401);
});

test('denied picker selection leaves an existing grant alone and an incorrect token scope is never returned', async () => {
  const broker = setup(async () => Response.json({ access_token: 'synthetic-access', expires_in: 3600, scope: boardScope }));
  const session = (await request(broker, { body: { scope: diagramScope, redirectOrigin: origin, picker: 'file' } })).json();
  await request(broker, { method: 'GET', path: `/google-drive/callback?state=${session.state}&error=access_denied` });
  const cancelled = await request(broker, { path: `/google-drive/sessions/${session.sessionId}/token` });
  assert.deepEqual(cancelled.json(), { cancelled: true });
  const other = (await request(broker, { body: { scope: diagramScope, redirectOrigin: origin } })).json();
  await request(broker, { method: 'GET', path: `/google-drive/callback?state=${other.state}&code=synthetic-code` });
  const invalid = await request(broker, { path: `/google-drive/sessions/${other.sessionId}/token` });
  assert.equal(invalid.status, 502);
  assert.doesNotMatch(invalid.body, /synthetic-access|synthetic-test-value/);
});
