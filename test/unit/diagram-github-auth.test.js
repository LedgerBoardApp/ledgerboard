'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createDiagramGithubBroker } = require('../../src/webview/diagram-github-auth.js');

const { AbortController, Response } = globalThis;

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

test('GitHub sign-in ignores a closed popup and keeps polling until the service accepts it', async () => {
  const states = [];
  let polls = 0;
  const closed = true;
  let clock = 0;
  const broker = createDiagramGithubBroker({
    origin: 'https://ledgerboard.app', open: () => ({ navigate: async () => {}, closed: () => closed, close: () => {} }),
    random: () => 'a'.repeat(43), now: () => clock, sleep: async (ms) => { clock += ms; },
    fetchImpl: async (url) => {
      if (url.endsWith('/sessions')) return Response.json({ sessionId: 'fixture', state: 'fixture', authorizationUrl: 'https://github.com/login/oauth/authorize?state=fixture' });
      if (++polls < 12) return Response.json({ pending: true }, { status: 202 });
      return Response.json({ connected: true, login: 'fixture-user' });
    },
  });
  assert.deepEqual(await broker.connect({ onState: (value) => states.push(value) }), { login: 'fixture-user' });
  assert.equal(polls, 12);
  assert.ok(states.some((value) => value.state === 'waiting'));
  assert.ok(states.some((value) => value.state === 'closed'));
});

test('GitHub sign-in allows Cancel and Try again while still accepting a late answer', async () => {
  const states = [];
  let polls = 0;
  let clock = 0;
  let options;
  const broker = createDiagramGithubBroker({
    origin: 'https://ledgerboard.app', open: () => ({ navigate: async () => {}, closed: () => true, close: () => {} }),
    random: () => 'a'.repeat(43), now: () => clock, sleep: async (ms) => { clock += ms; },
    fetchImpl: async (url) => {
      if (url.endsWith('/sessions')) return Response.json({ sessionId: 'fixture', state: 'fixture', authorizationUrl: 'https://github.com/login/oauth/authorize?state=fixture' });
      if (url.endsWith('/disconnect')) return Response.json({});
      if (++polls === 12) { options?.retry?.(); return Response.json({ pending: true }, { status: 202 }); }
      if (polls < 25) return Response.json({ pending: true }, { status: 202 });
      return Response.json({ connected: true, login: 'fixture-user' });
    },
  });
  const result = await broker.connect({ onState: (value) => { states.push(value); options = value; } });
  assert.deepEqual(result, { login: 'fixture-user' });
  assert.ok(states.filter((value) => value.state === 'closed').length >= 2);
  const cancellation = new AbortController();
  let cancelClock = 0;
  let disconnects = 0;
  const cancel = createDiagramGithubBroker({
    origin: 'https://ledgerboard.app', open: () => ({ navigate: async () => {}, closed: () => false, close: () => {} }),
    random: () => 'a'.repeat(43), now: () => cancelClock, sleep: async (ms) => { cancelClock += ms; },
    fetchImpl: async (url) => {
      if (url.endsWith('/sessions')) return Response.json({ sessionId: 'fixture', state: 'fixture', authorizationUrl: 'https://github.com/login/oauth/authorize?state=fixture' });
      if (url.endsWith('/disconnect')) { disconnects++; return Response.json({}); }
      return Response.json({ pending: true }, { status: 202 });
    },
  });
  await assert.rejects(cancel.connect({ signal: cancellation.signal, onState: () => cancellation.abort() }), { code: 'cancelled' });
  assert.equal(disconnects, 1);
});

test('GitHub sign-in retries temporary status failures and slows polling after one minute', async () => {
  let polls = 0;
  let clock = 0;
  const pauses = [];
  const broker = createDiagramGithubBroker({
    origin: 'https://ledgerboard.app', open: () => ({ navigate: async () => {}, closed: () => false, close: () => {} }),
    random: () => 'a'.repeat(43), now: () => clock, sleep: async (ms) => { pauses.push(ms); clock += ms; },
    fetchImpl: async (url) => {
      if (url.endsWith('/sessions')) return Response.json({ sessionId: 'fixture', state: 'fixture', authorizationUrl: 'https://github.com/login/oauth/authorize?state=fixture' });
      polls++;
      if (polls === 1) throw new Error('connection changed');
      if (polls === 2) return new Response(null, { status: 503 });
      if (polls === 3) return Response.json({ error: 'rate', retryAfter: 1000 }, { status: 429 });
      if (polls < 63) return Response.json({ pending: true }, { status: 202 });
      return Response.json({ connected: true, login: 'fixture-user' });
    },
  });
  assert.deepEqual(await broker.connect(), { login: 'fixture-user' });
  assert.equal(polls, 63);
  assert.deepEqual(pauses, [...Array(60).fill(1000), 3000, 3000]);
});

test('GitHub sign-in stops after 30 seconds of service failures and forgets revoked sessions', async () => {
  let clock = 0;
  let requests = 0;
  let disconnects = 0;
  const storage = new Map();
  const session = { getItem: (key) => storage.get(key), setItem: (key, value) => storage.set(key, value), removeItem: (key) => storage.delete(key) };
  const broker = createDiagramGithubBroker({
    origin: 'https://ledgerboard.app', open: () => ({ navigate: async () => {}, closed: () => false, close: () => {} }),
    random: () => 'a'.repeat(43), now: () => clock, sleep: async (ms) => { clock += ms; }, session,
    fetchImpl: async (url) => {
      if (url.endsWith('/sessions')) return Response.json({ sessionId: 'fixture', state: 'fixture', authorizationUrl: 'https://github.com/login/oauth/authorize?state=fixture' });
      if (url.endsWith('/disconnect')) { disconnects++; return Response.json({}); }
      requests++;
      return new Response(null, { status: 503 });
    },
  });
  await assert.rejects(broker.connect(), { code: 'offline' });
  assert.ok(clock >= 30000 && clock < 35000);
  assert.equal(disconnects, 1);
  assert.ok(requests >= 30);
  for (const code of ['reconnect', 'invalid-session', 'disconnected']) {
    session.setItem('ledgerboard-github-session', JSON.stringify({ id: 'fixture', key: 'k'.repeat(43) }));
    const revoked = createDiagramGithubBroker({
      origin: 'https://ledgerboard.app', open: () => ({}), session,
      fetchImpl: async () => Response.json({ error: code }, { status: 401 }),
    });
    assert.equal(revoked.hasSession(), true);
    await assert.rejects(revoked.projectList('octo/project'), { code });
    assert.equal(revoked.hasSession(), false);
    assert.equal(storage.size, 0);
  }
});
