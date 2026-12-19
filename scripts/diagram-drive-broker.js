#!/usr/bin/env node
'use strict';

const { createHash, randomBytes, timingSafeEqual } = require('node:crypto');
const http = require('node:http');

const diagramScope = 'https://www.googleapis.com/auth/drive.file';
const boardScope = 'https://www.googleapis.com/auth/drive.appdata';
const defaultOrigin = 'https://ledgerboard.app';
const prefix = '/google-drive';
const maxSessions = 1000;
const sessionTtl = 2 * 60 * 60 * 1000;
const pendingTtl = 10 * 60 * 1000;

function digest(value) {
  return createHash('sha256').update(value).digest();
}

function token() {
  return randomBytes(32).toString('base64url');
}

function createDiagramDriveBrokerServer({
  clientId, clientSecret, redirectUri, origins = [defaultOrigin], fetchImpl = globalThis.fetch,
  now = () => Date.now(), random = token,
} = {}) {
  if (typeof clientId !== 'string' || !clientId || typeof clientSecret !== 'string' || !clientSecret) {
    throw new TypeError('A reviewed Google OAuth client ID and secret are required.');
  }
  const redirect = URL.parse(redirectUri ?? '');
  if (!redirect || redirect.protocol !== 'https:' || redirect.username || redirect.password || redirect.search || redirect.hash
    || redirect.pathname !== `${prefix}/callback`) throw new TypeError('Configure the fixed HTTPS Google callback URL.');
  const allowedOrigins = new Set(origins);
  if (!allowedOrigins.size || [...allowedOrigins].some((origin) => {
    const url = URL.parse(origin);
    return !url || url.protocol !== 'https:' || url.origin !== origin;
  })) throw new TypeError('Configure HTTPS opener origins only.');
  const sessions = new Map();

  function cleanup() {
    const time = now();
    for (const [id, session] of sessions) if (time - session.created > (session.completed ? sessionTtl : pendingTtl)) sessions.delete(id);
  }

  function headers(response, origin) {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Referrer-Policy', 'no-referrer');
    if (allowedOrigins.has(origin)) {
      response.setHeader('Access-Control-Allow-Origin', origin);
      response.setHeader('Vary', 'Origin');
    }
    response.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    response.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Requested-With, X-LedgerBoard-Session-Key');
  }

  function json(response, status, body) {
    response.statusCode = status;
    response.setHeader('Content-Type', 'application/json; charset=utf-8');
    response.end(JSON.stringify(body));
  }

  async function readBody(request) {
    let size = 0;
    const chunks = [];
    for await (const chunk of request) {
      size += chunk.byteLength;
      if (size > 4096) throw new Error('Request too large');
      chunks.push(chunk);
    }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
    catch { throw new Error('Invalid JSON'); }
  }

  function keyFor(request) {
    const key = request.headers['x-ledgerboard-session-key'];
    if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{32,128}$/.test(key)) return null;
    return digest(key);
  }

  function authorized(session, key) {
    return session && key && timingSafeEqual(session.key, key);
  }

  async function provider(url, options) {
    const response = await fetchImpl(url, { ...options, signal: globalThis.AbortSignal.timeout(15_000), redirect: 'error' });
    if (!response.ok) throw new Error('Google rejected the broker request');
    return response;
  }

  async function exchange(session) {
    if (session.token) return;
    if (session.exchanging) return session.exchanging;
    session.exchanging = (async () => {
      const body = new URLSearchParams({ client_id: clientId, client_secret: clientSecret, code: session.code,
        code_verifier: session.verifier, grant_type: 'authorization_code', redirect_uri: redirect.href });
      const response = await provider('https://oauth2.googleapis.com/token', {
        method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body,
      });
      const data = await response.json();
      if (typeof data.access_token !== 'string' || !data.access_token || !Number.isFinite(data.expires_in) || data.expires_in <= 0) {
        throw new Error('Google did not return a usable token');
      }
      let scope = data.scope;
      if (typeof scope !== 'string') {
        const info = await provider(`https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(data.access_token)}`, {});
        scope = (await info.json()).scope;
      }
      if (typeof scope !== 'string' || scope.trim() !== session.scope) throw new Error('Google granted a different scope');
      if (session.scope === diagramScope) {
        const about = await provider('https://www.googleapis.com/drive/v3/about?fields=user(permissionId)', {
          headers: { Authorization: `Bearer ${data.access_token}` },
        });
        const permission = (await about.json()).user?.permissionId;
        if (typeof permission !== 'string' || !permission) throw new Error('Google did not return an account identity');
        session.account = digest(permission).toString('hex');
      }
      session.token = data.access_token;
      session.expires = now() + data.expires_in * 1000;
      session.completed = true;
      session.code = undefined;
      session.verifier = undefined;
    })();
    try { await session.exchanging; }
    finally { session.exchanging = undefined; }
  }

  async function revoke(session) {
    if (session.revoked) return;
    if (session.token) {
      await provider('https://oauth2.googleapis.com/revoke', {
        method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token: session.token }),
      });
    }
    session.token = undefined;
    session.revoked = true;
  }

  function callbackHtml(session, error) {
    const nonce = random();
    const data = JSON.stringify({ type: 'ledgerboard-google-drive-oauth', sessionId: session.id,
      state: session.state, ...(error ? { error } : {}) }).replaceAll('<', '\\u003c');
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>LedgerBoard Google Drive</title>`
      + `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; script-src 'nonce-${nonce}'"></head>`
      + `<body><p>Return to LedgerBoard. You can close this window.</p><script nonce="${nonce}">`
      + `if (window.opener && ${JSON.stringify(session.origin !== 'vscode')}) { window.opener.postMessage(${data}, ${JSON.stringify(session.origin)}); window.close(); }`
      + `</script></body></html>`;
  }

  async function handle(request, response) {
    cleanup();
    const origin = request.headers.origin;
    headers(response, origin);
    const url = new URL(request.url, redirect.origin);
    if (request.method === 'OPTIONS') {
      response.statusCode = allowedOrigins.has(origin) ? 204 : 403;
      response.end();
      return;
    }
    if (url.pathname === `${prefix}/callback` && request.method === 'GET') {
      const session = [...sessions.values()].find((entry) => entry.state === url.searchParams.get('state'));
      if (!session || session.revoked) { json(response, 400, { error: 'invalid-session' }); return; }
      const error = url.searchParams.get('error');
      if (error) {
        session.error = error;
        session.completed = true;
      } else if (typeof url.searchParams.get('code') === 'string' && url.searchParams.get('code')) {
        session.code = url.searchParams.get('code');
        session.completed = true;
        const picked = url.searchParams.get('picked_file_ids');
        if (session.picker && picked) {
          session.picked = picked.split(',').map((id) => id.trim());
          if (session.picked.length !== 1 || !/^[A-Za-z0-9_-]{1,128}$/.test(session.picked[0])) {
            session.error = 'invalid-selection';
          }
        }
      } else { json(response, 400, { error: 'invalid-callback' }); return; }
      response.statusCode = 200;
      response.setHeader('Content-Type', 'text/html; charset=utf-8');
      response.end(callbackHtml(session, session.error));
      return;
    }
    if (request.method !== 'POST' || (origin && !allowedOrigins.has(origin))
      || request.headers['x-requested-with'] !== 'LedgerBoard') {
      json(response, 403, { error: 'forbidden' }); return;
    }
    const key = keyFor(request);
    if (!key) { json(response, 403, { error: 'invalid-key' }); return; }
    let body;
    try { body = await readBody(request); } catch { json(response, 400, { error: 'invalid-body' }); return; }
    if (url.pathname === `${prefix}/sessions`) {
      if (sessions.size >= maxSessions) { json(response, 429, { error: 'busy' }); return; }
      if (![diagramScope, boardScope].includes(body?.scope) || ![...allowedOrigins, 'vscode'].includes(body?.redirectOrigin)
        || (origin && body.redirectOrigin !== origin) || (body.scope === boardScope && body.redirectOrigin === 'vscode')
        || (body.picker && (body.scope !== diagramScope || !['folder', 'file'].includes(body.picker)))) {
        json(response, 403, { error: 'invalid-authorization' }); return;
      }
      const id = random();
      const state = random();
      const verifier = random();
      const authorization = new URL('https://accounts.google.com/o/oauth2/v2/auth');
      authorization.search = new URLSearchParams({
        client_id: clientId, redirect_uri: redirect.href, response_type: 'code', scope: body.scope, state,
        code_challenge: digest(verifier).toString('base64url'), code_challenge_method: 'S256',
        access_type: 'online', prompt: 'consent', include_granted_scopes: 'false',
        ...(body.picker ? { trigger_onepick: 'true', allow_multiple: 'false',
          ...(body.picker === 'folder' ? { allow_folder_selection: 'true' } : { mimetypes: 'application/json,application/octet-stream' }) } : {}),
      }).toString();
      sessions.set(id, { id, key, state, verifier, origin: body.redirectOrigin, scope: body.scope, picker: body.picker, created: now() });
      json(response, 200, { authorizationUrl: authorization.href, sessionId: id, state });
      return;
    }
    const match = /^\/google-drive\/sessions\/([A-Za-z0-9_-]+)\/(token|revoke)$/.exec(url.pathname);
    const session = match && sessions.get(match[1]);
    if (!session || !authorized(session, key)) { json(response, 403, { error: 'invalid-session' }); return; }
    if (match[2] === 'revoke') {
      try { await revoke(session); json(response, 200, {}); }
      catch { json(response, 502, { error: 'revoke-failed' }); }
      return;
    }
    if (session.revoked) { json(response, 401, { error: 'revoked' }); return; }
    if (session.error) {
      if (session.picker && session.error === 'access_denied') json(response, 200, { cancelled: true });
      else json(response, 403, { error: 'consent-denied' });
      return;
    }
    if (!session.code && !session.token) { json(response, 202, { pending: true }); return; }
    try {
      await exchange(session);
      if (session.expires - now() <= 30_000) { json(response, 401, { error: 'expired' }); return; }
      json(response, 200, { accessToken: session.token, expiresIn: Math.floor((session.expires - now()) / 1000),
        scope: session.scope, ...(session.account ? { account: session.account } : {}),
        ...(session.picker ? { pickedIds: session.picked ?? [] } : {}) });
    } catch {
      json(response, 502, { error: 'provider-error' });
    }
  }

  return Object.freeze({ handle, sessions });
}

if (require.main === module) {
  const broker = createDiagramDriveBrokerServer({
    clientId: process.env.LEDGERBOARD_GOOGLE_CLIENT_ID,
    clientSecret: process.env.LEDGERBOARD_GOOGLE_CLIENT_SECRET,
    redirectUri: process.env.LEDGERBOARD_GOOGLE_REDIRECT_URI,
    origins: process.env.LEDGERBOARD_GOOGLE_ORIGINS?.split(',').map((origin) => origin.trim()),
  });
  http.createServer((request, response) => {
    void broker.handle(request, response).catch(() => {
      if (!response.headersSent) jsonError(response);
      else response.end();
    });
  }).listen(Number(process.env.PORT ?? 8787), process.env.HOST ?? '127.0.0.1');
}

function jsonError(response) {
  response.statusCode = 500;
  response.setHeader('Content-Type', 'application/json');
  response.end(JSON.stringify({ error: 'broker-error' }));
}

module.exports = { createDiagramDriveBrokerServer, diagramScope, boardScope };
