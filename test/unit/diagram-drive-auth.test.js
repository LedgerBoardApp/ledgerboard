'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createDiagramDriveBroker, driveRequest, scope } = require('../../src/webview/diagram-drive-auth');
const { Response } = globalThis;

function setup({ account = 'account-a', picked = ['folder-1'] } = {}) {
  const calls = [];
  let number = 0;
  const broker = createDiagramDriveBroker({
    origin: 'https://ledgerboard.app', random: () => 'a'.repeat(43),
    open: () => ({ navigate: (url) => calls.push(['open', url]), closed: () => false, close: () => {} }),
    sleep: async () => {},
    fetchImpl: async (url, options) => {
      calls.push([url, options]);
      if (url.endsWith('/sessions')) {
        number++;
        return Response.json({ authorizationUrl: `https://accounts.google.com/o/oauth2/v2/auth?scope=${encodeURIComponent(scope)}&state=state-${number}`,
          sessionId: `session-${number}`, state: `state-${number}` });
      }
      if (url.endsWith('/token')) {
        return Response.json({ scope, accessToken: `token-${number}`, expiresIn: 3600,
          account: typeof account === 'function' ? account(number) : account, pickedIds: picked });
      }
      if (url.endsWith('/revoke')) return Response.json({});
      assert.fail(`Unexpected broker request: ${url}`);
    },
  });
  return { broker, calls };
}

test('the browser broker opens only Google, verifies scope and preserves the original grant after a different picker account', async () => {
  const { broker, calls } = setup({ account: (number) => number === 1 ? 'account-a' : 'account-b' });
  const grant = await broker.connect();
  assert.equal(grant.account, 'account-a');
  await assert.rejects(broker.pick(grant, 'folder'), { code: 'wrong-account' });
  assert.equal(grant.token, 'token-1');
  assert.equal(calls.some(([url]) => typeof url === 'string' && url.endsWith('/session-1/revoke')), false);
  assert.equal(calls.some(([url]) => typeof url === 'string' && url.endsWith('/session-2/revoke')), true);
  await broker.revoke(grant.revokeId);
  assert.equal(calls.some(([url]) => typeof url === 'string' && url.endsWith('/session-1/revoke')), true);
  assert.ok(calls.filter(([key]) => key === 'open').every(([, url]) => new URL(url).origin === 'https://accounts.google.com'));
});

test('the Drive executor bounds UTF-8 reads and sends only multipart diagram metadata and selected folder', async () => {
  const calls = [];
  const token = async () => 'synthetic-token';
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    if (options.method === 'POST') return Response.json({ id: 'file-1' });
    return new Response(new Uint8Array([0xff]));
  };
  await driveRequest({ method: 'POST', path: '/upload/drive/v3/files', query: { uploadType: 'multipart' },
    multipart: { metadata: { id: 'file-1', parents: ['folder-1'] }, source: '{"version":1}' } }, token, fetchImpl);
  assert.equal(calls[0].options.headers.Authorization, 'Bearer synthetic-token');
  assert.match(calls[0].options.headers['Content-Type'], /^multipart\/related; boundary=/);
  assert.match(calls[0].options.body, /"parents":\["folder-1"\]/);
  assert.match(calls[0].options.body, /\{"version":1\}/);
  assert.doesNotMatch(calls[0].options.body, /boardSource|tickets/);
  await assert.rejects(driveRequest({ method: 'GET', path: '/drive/v3/files/file-1', maxBytes: 4 }, token, fetchImpl), { code: 'unverified' });
  await assert.rejects(driveRequest({ method: 'GET', path: '/drive/v3/files/file-1', maxBytes: 1 }, token,
    async () => new Response(new Uint8Array([1, 2]), { headers: { 'Content-Length': '2' } })), { code: 'unverified' });
});
