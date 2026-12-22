'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createDiagramGithubBroker } = require('../../src/webview/diagram-github-auth.js');

const { Response } = globalThis;

test('the browser broker opens GitHub synchronously and polls with a separate key without exposing tokens', async () => {
  const calls = [];
  const popup = { navigate: async (url) => calls.push(['navigate', url]), close: () => calls.push(['close']), closed: () => false };
  let polls = 0;
  const broker = createDiagramGithubBroker({
    origin: 'https://ledgerboard.app', open: () => { calls.push(['open']); return popup; }, random: () => 'a'.repeat(43),
    now: () => 0, sleep: async () => {},
    fetchImpl: async (url, options) => {
      calls.push([url, options]);
      if (url.endsWith('/sessions')) {
        return Response.json({ sessionId: 'fixture-session', state: 'fixture-state',
          authorizationUrl: 'https://github.com/login/oauth/authorize?state=fixture-state' });
      }
      return polls++ ? Response.json({ connected: true, login: 'fixture-user' }) : Response.json({ pending: true }, { status: 202 });
    },
  });
  assert.deepEqual(await broker.connect(), { login: 'fixture-user' });
  assert.equal(calls[0][0], 'open');
  assert.equal(calls[1][1].headers['X-LedgerBoard-Session-Key'], 'a'.repeat(43));
  assert.equal(calls[1][1].credentials, 'omit');
  assert.equal(JSON.parse(calls[1][1].body).origin, 'https://ledgerboard.app');
  assert.equal(calls[2][0], 'navigate');
  assert.equal(calls.at(-1)[0], 'close');
  assert.equal(calls.some((call) => JSON.stringify(call).includes('access_token')), false);
});

test('the browser broker rejects unreviewed origins and permits loopback only as an explicit custom broker', () => {
  assert.throws(() => createDiagramGithubBroker({ brokerUrl: 'https://untrusted.test/github', open: () => ({}) }), { code: 'unavailable' });
  assert.doesNotThrow(() => createDiagramGithubBroker({ brokerUrl: 'http://127.0.0.1:8788/github', allowCustom: true, open: () => ({}) }));
});
