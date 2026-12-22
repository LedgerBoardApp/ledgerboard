import { readDiagram, writeDiagram } from '../src/webview/diagram-codec.mjs';

const { crypto, btoa, atob, Response, Headers, AbortSignal } = globalThis;
const github = 'https://github.com';
const api = 'https://api.github.com';
const defaultOrigin = 'https://ledgerboard.app';
const prefix = '/github';
const pendingTtl = 10 * 60 * 1000;
const sessionTtl = 8 * 60 * 60 * 1000;
const maxBytes = 4 * 1024 * 1024;
const maxBody = 16 * 1024 * 1024;
const idPattern = /^[A-Za-z0-9_-]{43}$/;
const keyPattern = /^[A-Za-z0-9_-]{32,128}$/;
const ownerPattern = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const repoPattern = /^[A-Za-z0-9_.-]{1,100}$/;
const shaPattern = /^[0-9a-f]{40,64}$/i;
const filePattern = /^[^/\\\u0000-\u001f]{1,120}\.(?:ledgerdraw|ledger\.json)$/i;
const boardFiles = Object.freeze({ 'BOARD.md': 'boardSource', 'KANBAN-CONFIG.md': 'configSource', 'KANBAN-HISTORY.md': 'historySource' });

function random() {
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
    .replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

async function hash(value) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function equal(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string' || left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  return difference === 0;
}

function base64(value) {
  return btoa(String.fromCharCode(...new Uint8Array(value))).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function bytes64(value) {
  let text = '';
  for (let offset = 0; offset < value.length; offset += 8192) {
    text += String.fromCharCode(...value.subarray(offset, offset + 8192));
  }
  return btoa(text);
}

function validUrl(value, origin) {
  const url = URL.parse(value ?? '');
  return url && (url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)))
    && url.origin === value && !url.username && !url.password
    && (!origin || url.origin === origin);
}

function pathParts(value) {
  if (value === '' || value === undefined) return [];
  if (typeof value !== 'string' || value.length > 512 || value.startsWith('/') || value.endsWith('/')) throw problem(400, 'invalid-path');
  const parts = value.split('/');
  if (parts.length > 16 || parts.some((part) => !part || part === '.' || part === '..' || part.length > 120
    || part.trim() !== part || /[\\\u0000-\u001f]/.test(part))) throw problem(400, 'invalid-path');
  return parts;
}

function repositoryParts(value) {
  if (typeof value !== 'string') throw problem(400, 'invalid-repository');
  const parts = value.split('/');
  if (parts.length !== 2 || !ownerPattern.test(parts[0]) || !repoPattern.test(parts[1]) || ['.', '..'].includes(parts[1])) {
    throw problem(400, 'invalid-repository');
  }
  return parts;
}

function branchName(value) {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value !== 'string' || value.length > 255 || value.startsWith('-') || value.endsWith('.')
    || value.includes('..') || value.includes('//') || /[\s~^:?*\[\\\u0000-\u001f]/.test(value)) throw problem(400, 'invalid-branch');
  return value;
}

function fileName(value) {
  if (typeof value !== 'string' || !filePattern.test(value) || ['.', '..'].includes(value)) throw problem(400, 'invalid-file');
  return value;
}

function matchingFormat(name, version) {
  if ((/\.ledgerdraw$/i.test(name) && version !== 2) || (/\.ledger\.json$/i.test(name) && version !== 1)) {
    throw problem(422, 'invalid-file');
  }
}

function problem(status, code) {
  return Object.assign(new Error(code), { status, code });
}

export function applyGithubSessionOperation(current, operation, data = {}, now = Date.now()) {
  if (current && current.expiresAt <= now) current = null;
  if (operation === 'create') {
    if (current) return current;
    return { id: data.id, key: data.key, origin: data.origin, verifier: data.verifier, state: data.id, created: now,
      expiresAt: now + pendingTtl, status: 'pending' };
  }
  if (!current) return null;
  if (operation === 'get') return current;
  if (operation === 'callback') {
    if (current.status !== 'pending') return current;
    if (data.error) return { ...current, status: 'cancelled', expiresAt: now + pendingTtl };
    if (typeof data.code !== 'string' || !data.code || data.code.length > 2048) return current;
    return { ...current, code: data.code, status: 'callback', expiresAt: now + pendingTtl };
  }
  if (operation === 'claim') {
    if (current.status !== 'callback') return null;
    return { ...current, status: 'exchanging', expiresAt: now + pendingTtl };
  }
  if (operation === 'complete') {
    if (current.status !== 'exchanging') return current;
    if (data.error) return { ...current, code: undefined, status: 'error', expiresAt: now + pendingTtl };
    return { ...current, code: undefined, status: 'connected', token: data.token, refresh: data.refresh,
      tokenExpires: data.tokenExpires, refreshExpires: data.refreshExpires, login: data.login, expiresAt: now + sessionTtl };
  }
  if (operation === 'refresh') {
    if (current.status !== 'connected' || current.refresh !== data.previous) return current;
    return { ...current, token: data.token, refresh: data.refresh, tokenExpires: data.tokenExpires,
      refreshExpires: data.refreshExpires, expiresAt: now + sessionTtl };
  }
  if (operation === 'touch') return { ...current, expiresAt: now + sessionTtl };
  if (operation === 'delete') return null;
  return current;
}

export function createMemoryGithubStore({ now = Date.now, max = 1000 } = {}) {
  const sessions = new Map();
  return Object.freeze({
    async mutate(id, operation, data = {}) {
      const time = now();
      for (const [key, session] of sessions) if (session.expiresAt <= time) sessions.delete(key);
      if (operation === 'create' && sessions.size >= max && !sessions.has(id)) throw problem(429, 'busy');
      const next = applyGithubSessionOperation(sessions.get(id), operation, data, time);
      if (next) sessions.set(id, next);
      else sessions.delete(id);
      return next ? structuredClone(next) : null;
    },
  });
}

function json(status, body, origin) {
  const headers = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'Content-Type': 'application/json; charset=utf-8',
    'X-Content-Type-Options': 'nosniff' };
  if (origin) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers.Vary = 'Origin';
  }
  return new Response(JSON.stringify(body), { status, headers });
}

function callbackHtml(session, nonce, error) {
  const data = JSON.stringify({ type: 'ledgerboard-github-oauth', sessionId: session.id, state: session.state,
    ...(error ? { error } : {}) }).replaceAll('<', '\\u003c');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>LedgerBoard GitHub</title>`
    + `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; script-src 'nonce-${nonce}'"></head>`
    + `<body><p>Return to LedgerBoard. You can close this window.</p><script nonce="${nonce}">`
    + `if (window.opener && ${JSON.stringify(session.origin !== 'vscode')}) { window.opener.postMessage(${data}, ${JSON.stringify(session.origin)}); window.close(); }`
    + `</script></body></html>`;
}

export function createGithubBroker({ clientId, clientSecret, redirectUri, origins = [defaultOrigin], store,
  fetchImpl = globalThis.fetch, now = Date.now, randomId = random } = {}) {
  if (typeof clientId !== 'string' || !clientId || typeof clientSecret !== 'string' || !clientSecret) throw new TypeError('GitHub OAuth credentials are required.');
  const redirect = URL.parse(redirectUri ?? '');
  if (!redirect || (redirect.protocol !== 'https:' && !(redirect.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(redirect.hostname)))
    || redirect.username || redirect.password || redirect.search || redirect.hash
    || redirect.pathname !== `${prefix}/callback`) throw new TypeError('Configure the fixed HTTPS GitHub callback URL.');
  if (!store || typeof store.mutate !== 'function') throw new TypeError('A GitHub session store is required.');
  const allowed = new Set(origins);
  if (!allowed.size || [...allowed].some((value) => !validUrl(value))) throw new TypeError('Configure HTTPS opener origins only.');

  async function provider(url, options = {}) {
    const response = await fetchImpl(url, { ...options, signal: AbortSignal.timeout(15000), redirect: 'error' });
    return response;
  }

  async function oauth(body) {
    const response = await provider(`${github}/login/oauth/access_token`, {
      method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' }, body,
    });
    if (!response.ok) throw problem(502, 'provider-error');
    const data = await response.json();
    if (typeof data.access_token !== 'string' || !data.access_token || (data.expires_in !== undefined
      && (!Number.isFinite(data.expires_in) || data.expires_in <= 0))) throw problem(502, 'provider-error');
    return data;
  }

  async function githubRequest(token, pathname, options = {}) {
    const headers = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28',
      ...(token ? { Authorization: `Bearer ${token}` } : {}), ...options.headers };
    return provider(`${api}${pathname}`, { method: 'GET', ...options, headers });
  }

  async function githubJson(token, pathname, options) {
    const response = await githubRequest(token, pathname, options);
    if (!response.ok) {
      if (response.status === 401) throw problem(401, 'reconnect');
      if (response.status === 403 || response.status === 404) throw problem(response.status, 'forbidden');
      if (response.status === 409 || response.status === 422) throw problem(409, 'conflict');
      throw problem(502, 'provider-error');
    }
    return response.json();
  }

  async function getUser(token) {
    const data = await githubJson(token, '/user');
    if (typeof data.login !== 'string' || !data.login) throw problem(502, 'provider-error');
    return data.login;
  }

  async function tokenData(data) {
    return { token: data.access_token, refresh: typeof data.refresh_token === 'string' ? data.refresh_token : undefined,
      tokenExpires: Number.isFinite(data.expires_in) ? now() + data.expires_in * 1000 : undefined,
      refreshExpires: Number.isFinite(data.refresh_token_expires_in) ? now() + data.refresh_token_expires_in * 1000 : undefined };
  }

  async function access(session) {
    if (!session.token) throw problem(401, 'reconnect');
    if (!session.tokenExpires || session.tokenExpires - now() > 30000) return session.token;
    if (!session.refresh || (session.refreshExpires && session.refreshExpires <= now())) throw problem(401, 'reconnect');
    const data = await oauth(new URLSearchParams({ client_id: clientId, client_secret: clientSecret,
      grant_type: 'refresh_token', refresh_token: session.refresh }));
    const update = await tokenData(data);
    await store.mutate(session.id, 'refresh', { previous: session.refresh, ...update });
    return update.token;
  }

  async function exchange(session) {
    const claimed = await store.mutate(session.id, 'claim');
    if (!claimed) return;
    try {
      const data = await oauth(new URLSearchParams({ client_id: clientId, client_secret: clientSecret, code: claimed.code,
        code_verifier: claimed.verifier, redirect_uri: redirect.href }));
      const token = await tokenData(data);
      const login = await getUser(token.token);
      await store.mutate(session.id, 'complete', { ...token, login });
    } catch {
      await store.mutate(session.id, 'complete', { error: true });
    }
  }

  async function sessionFor(id, key) {
    if (!idPattern.test(id) || !keyPattern.test(key ?? '')) throw problem(403, 'invalid-session');
    const session = await store.mutate(id, 'get');
    if (!session || !equal(session.key, await hash(key))) throw problem(403, 'invalid-session');
    return session;
  }

  async function bodyOf(request, maximum = 4096) {
    const chunks = [];
    let size = 0;
    if (!request.body) throw problem(400, 'invalid-body');
    const reader = request.body.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maximum) { await reader.cancel(); throw problem(413, 'too-large'); }
        chunks.push(value);
      }
    } finally { reader.releaseLock(); }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
    catch { throw problem(400, 'invalid-body'); }
  }

  function headers(response, origin) {
    const out = new Headers(response.headers);
    if (origin && allowed.has(origin)) {
      out.set('Access-Control-Allow-Origin', origin);
      out.set('Vary', 'Origin');
    }
    out.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
    out.set('Access-Control-Allow-Headers', 'Content-Type, X-Requested-With, X-LedgerBoard-Session-Key');
    return out;
  }

  function route(repository, path = '') {
    const [owner, repo] = repositoryParts(repository);
    const parts = pathParts(path);
    return `/repos/${owner}/${repo}/contents${parts.length ? `/${parts.map(encodeURIComponent).join('/')}` : ''}`;
  }

  function boardBundle(bundle) {
    if (!bundle || typeof bundle !== 'object') throw problem(400, 'invalid-board');
    for (const key of Object.values(boardFiles)) {
      if (typeof bundle[key] !== 'string' || !bundle[key] || bundle[key].length > maxBytes
        || new TextEncoder().encode(bundle[key]).length > maxBytes) throw problem(400, 'invalid-board');
    }
    return bundle;
  }

  async function boardMetadata(token, data) {
    const items = {};
    for (const name of Object.keys(boardFiles)) {
      const path = [...pathParts(data.path), name].join('/');
      const response = await githubRequest(token, route(data.repository, path) + query(data.branch));
      if (response.status === 404) continue;
      if (!response.ok) {
        if (response.status === 401) throw problem(401, 'reconnect');
        if (response.status === 403) throw problem(403, 'forbidden');
        throw problem(502, 'provider-error');
      }
      const item = await response.json();
      if (item.type !== 'file' || typeof item.sha !== 'string' || !shaPattern.test(item.sha)
        || !Number.isSafeInteger(item.size) || item.size < 0 || item.size > maxBytes) throw problem(422, 'invalid-board');
      items[name] = item;
    }
    return items;
  }

  async function decodeFile(token, repository, item) {
    let content = item.content;
    if (item.encoding !== 'base64' || typeof content !== 'string' || !content) {
      const [owner, repo] = repositoryParts(repository);
      const blob = await githubJson(token, `/repos/${owner}/${repo}/git/blobs/${item.sha}`);
      if (blob.sha !== item.sha || blob.encoding !== 'base64' || typeof blob.content !== 'string') throw problem(422, 'invalid-board');
      content = blob.content;
    }
    try {
      const bytes = Uint8Array.from(atob(content.replace(/\s/g, '')), (letter) => letter.charCodeAt(0));
      if (bytes.length !== item.size) throw problem(422, 'invalid-board');
      return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch { throw problem(422, 'invalid-board'); }
  }

  async function boardRead(token, data) {
    const items = await boardMetadata(token, data);
    const missing = Object.keys(boardFiles).filter((name) => !items[name]);
    if (missing.length) {
      const error = problem(404, 'missing-board'); error.missing = missing; throw error;
    }
    const bundle = {};
    const revisions = {};
    for (const [name, key] of Object.entries(boardFiles)) {
      bundle[key] = await decodeFile(token, data.repository, items[name]);
      revisions[name] = items[name].sha;
    }
    return { bundle, revisions };
  }

  async function boardSave(token, data) {
    const bundle = boardBundle(data.bundle);
    const branch = branchName(data.branch);
    if (!branch) throw problem(400, 'invalid-branch');
    const [owner, repo] = repositoryParts(data.repository);
    const items = await boardMetadata(token, data);
    const revisions = Object.fromEntries(Object.entries(items).map(([name, item]) => [name, item.sha]));
    if (Object.keys(items).length && data.expected === undefined) {
      const error = problem(409, 'exists'); error.revisions = revisions; throw error;
    }
    if (data.expected !== undefined) {
      if (!data.expected || typeof data.expected !== 'object' || Array.isArray(data.expected)) throw problem(400, 'invalid-revision');
      for (const name of Object.keys(boardFiles)) {
        if (data.expected[name] !== revisions[name]) throw problem(409, 'conflict');
      }
    }
    const refPath = `/repos/${owner}/${repo}/git/ref/heads/${encodeURIComponent(branch)}`;
    const ref = await githubJson(token, refPath);
    if (typeof ref.object?.sha !== 'string' || !shaPattern.test(ref.object.sha)) throw problem(422, 'invalid-branch');
    const head = ref.object.sha;
    const commit = await githubJson(token, `/repos/${owner}/${repo}/git/commits/${head}`);
    if (typeof commit.tree?.sha !== 'string' || !shaPattern.test(commit.tree.sha)) throw problem(422, 'invalid-branch');
    const folder = pathParts(data.path);
    const tree = await githubJson(token, `/repos/${owner}/${repo}/git/trees`, { method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ base_tree: commit.tree.sha, tree: Object.entries(boardFiles).map(([name, key]) => ({
        path: [...folder, name].join('/'), mode: '100644', type: 'blob', content: bundle[key],
      })) }) });
    if (typeof tree.sha !== 'string' || !shaPattern.test(tree.sha)) throw problem(502, 'provider-error');
    const created = await githubJson(token, `/repos/${owner}/${repo}/git/commits`, { method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'Save LedgerBoard board', tree: tree.sha, parents: [head] }) });
    if (typeof created.sha !== 'string' || !shaPattern.test(created.sha)) throw problem(502, 'provider-error');
    const updated = await githubJson(token, refPath, { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sha: created.sha, force: false }) });
    if (updated.object?.sha !== created.sha) {
      const verified = await githubJson(token, refPath);
      if (verified.object?.sha !== created.sha) throw problem(502, 'unverified');
    }
    return { commit: created.sha };
  }

  function query(branch) {
    const ref = branchName(branch);
    return ref ? `?ref=${encodeURIComponent(ref)}` : '';
  }

  async function repositories(token) {
    const list = [];
    const installations = await githubJson(token, '/user/installations?per_page=100');
    if (!Array.isArray(installations.installations)) throw problem(502, 'provider-error');
    for (const installation of installations.installations.slice(0, 20)) {
      if (!Number.isSafeInteger(installation.id) || installation.id <= 0) continue;
      let page = 1;
      while (page <= 10) {
        const data = await githubJson(token, `/user/installations/${installation.id}/repositories?per_page=100&page=${page}`);
        if (!Array.isArray(data.repositories)) throw problem(502, 'provider-error');
        for (const repo of data.repositories) {
          if (typeof repo.full_name === 'string' && Number.isSafeInteger(repo.id)) {
            list.push({ id: repo.id, fullName: repo.full_name, private: repo.private === true,
              defaultBranch: typeof repo.default_branch === 'string' ? repo.default_branch : 'main',
              push: repo.permissions?.push !== false });
          }
        }
        if (data.repositories.length < 100) break;
        page += 1;
      }
    }
    return list.sort((a, b) => a.fullName.localeCompare(b.fullName));
  }

  async function contents(token, data) {
    const result = await githubJson(token, route(data.repository, data.path) + query(data.branch));
    if (!Array.isArray(result)) {
      if (result.type === 'file' && typeof result.name === 'string' && filePattern.test(result.name)) {
        return [{ type: 'file', name: result.name, path: result.path }];
      }
      throw problem(400, 'invalid-folder');
    }
    return result.filter((item) => item?.type === 'dir' || (item?.type === 'file' && filePattern.test(item.name)))
      .filter((item) => typeof item.name === 'string' && typeof item.path === 'string')
      .map(({ type, name, path }) => ({ type, name, path }));
  }

  async function file(token, data) {
    const path = pathParts(data.path);
    if (!path.length || !filePattern.test(path.at(-1))) throw problem(400, 'invalid-file');
    const result = await githubRequest(token, route(data.repository, data.path) + query(data.branch));
    if (result.status === 404) return null;
    if (!result.ok) {
      if (result.status === 401) throw problem(401, 'reconnect');
      if (result.status === 403) throw problem(403, 'forbidden');
      throw problem(502, 'provider-error');
    }
    const metadata = await result.json();
    if (metadata.type !== 'file' || typeof metadata.sha !== 'string' || !shaPattern.test(metadata.sha)
      || !Number.isSafeInteger(metadata.size) || metadata.size < 0 || metadata.size > maxBytes) throw problem(422, 'invalid-file');
    return metadata;
  }

  async function read(token, data) {
    const metadata = await file(token, data);
    if (!metadata) throw problem(404, 'missing');
    if (!metadata.size) throw problem(422, 'invalid-file');
    let content = metadata.content;
    if (metadata.encoding !== 'base64' || typeof content !== 'string' || !content) {
      const [owner, repo] = repositoryParts(data.repository);
      const blob = await githubJson(token, `/repos/${owner}/${repo}/git/blobs/${metadata.sha}`);
      if (blob.sha !== metadata.sha || blob.encoding !== 'base64' || typeof blob.content !== 'string') throw problem(422, 'invalid-file');
      content = blob.content;
    }
    let source;
    try {
      const bytes = Uint8Array.from(atob(content.replace(/\s/g, '')), (letter) => letter.charCodeAt(0));
      if (bytes.length !== metadata.size) throw problem(422, 'invalid-file');
      source = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
      const parsed = readDiagram(source);
      if (parsed.kind !== 'editable') throw problem(422, 'invalid-diagram');
      matchingFormat(metadata.name, parsed.document.version);
    } catch (error) {
      if (error.status) throw error;
      throw problem(422, 'invalid-diagram');
    }
    return { name: metadata.name, source, sha: metadata.sha };
  }

  async function save(token, data) {
    const name = fileName(data.name);
    const path = pathParts(data.path);
    const full = [...path, name].join('/');
    if (typeof data.source !== 'string' || data.source.length > maxBytes) throw problem(400, 'invalid-diagram');
    let parsed;
    try { parsed = readDiagram(data.source); } catch { throw problem(400, 'invalid-diagram'); }
    if (parsed.kind !== 'editable') throw problem(400, 'invalid-diagram');
    matchingFormat(name, parsed.document.version);
    const source = writeDiagram({ ...parsed.document, tickets: [] });
    const encoded = new TextEncoder().encode(source);
    if (encoded.length > maxBytes) throw problem(413, 'too-large');
    const current = await file(token, { ...data, path: full }).catch((error) => {
      if (error.status === 404) return null;
      throw error;
    });
    if (current && data.expectedSha !== current.sha) {
      const error = problem(409, 'exists'); error.sha = current.sha; throw error;
    }
    if (!current && data.expectedSha) throw problem(409, 'conflict');
    if (data.expectedSha && !shaPattern.test(data.expectedSha)) throw problem(400, 'invalid-revision');
    const branch = branchName(data.branch);
    const response = await githubRequest(token, route(data.repository, full), { method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: `Save diagram: ${name}`, content: bytes64(encoded),
        ...(branch ? { branch } : {}), ...(current ? { sha: current.sha } : {}) }) });
    if (response.status === 409 || response.status === 422) throw problem(409, 'conflict');
    if (!response.ok) {
      if (response.status === 401) throw problem(401, 'reconnect');
      if (response.status === 403 || response.status === 404) throw problem(response.status, 'forbidden');
      throw problem(502, 'provider-error');
    }
    const result = await response.json();
    if (typeof result.content?.sha !== 'string' || !shaPattern.test(result.content.sha)) {
      const verified = await file(token, { ...data, path: full });
      if (!verified) throw problem(502, 'unverified');
      return { name, path: full, sha: verified.sha };
    }
    return { name, path: full, sha: result.content.sha };
  }

  async function action(session, data) {
    if (session.status !== 'connected') throw problem(401, 'reconnect');
    const token = await access(session);
    if (data.action === 'repositories') return { repositories: await repositories(token) };
    if (data.action === 'branches') {
      const [owner, repo] = repositoryParts(data.repository);
      const result = await githubJson(token, `/repos/${owner}/${repo}/branches?per_page=100`);
      if (!Array.isArray(result)) throw problem(502, 'provider-error');
      return { branches: result.map((item) => item.name).filter((name) => typeof name === 'string') };
    }
    if (data.action === 'contents') return { entries: await contents(token, data) };
    if (data.action === 'read') return await read(token, data);
    if (data.action === 'save') return await save(token, data);
    if (data.action === 'boardRead') return await boardRead(token, data);
    if (data.action === 'boardSave') return await boardSave(token, data);
    throw problem(400, 'invalid-action');
  }

  async function handle(request) {
    const url = new URL(request.url);
    const origin = request.headers.get('origin');
    const allowOrigin = origin && allowed.has(origin) ? origin : undefined;
    const out = (status, data) => {
      const response = json(status, data);
      return new Response(response.body, { status, headers: headers(response, allowOrigin) });
    };
    try {
      if (!url.pathname.startsWith(`${prefix}/`)) return out(404, { error: 'not-found' });
      if (request.method === 'OPTIONS') return new Response(null, { status: allowOrigin ? 204 : 403, headers: headers(new Response(), allowOrigin) });
      if (url.pathname === `${prefix}/callback` && request.method === 'GET') {
        const id = url.searchParams.get('state') ?? '';
        if (!idPattern.test(id)) {
          if (url.searchParams.get('installation_id') || url.searchParams.get('setup_action')) {
            return new Response('<!doctype html><title>LedgerBoard GitHub</title><p>Installation received. Return to LedgerBoard and reconnect GitHub.</p>',
              { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } });
          }
          return out(400, { error: 'invalid-session' });
        }
        const session = await store.mutate(id, 'callback', { code: url.searchParams.get('code'), error: url.searchParams.get('error') });
        if (!session) return out(400, { error: 'invalid-session' });
        if (session.status === 'callback') await exchange(session);
        const current = await store.mutate(id, 'get');
        const error = current?.status === 'cancelled' ? 'cancelled' : current?.status === 'error' ? 'provider-error' : null;
        const response = new Response(callbackHtml(session, randomId(), error), { headers: {
          'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
          'X-Content-Type-Options': 'nosniff',
        } });
        return response;
      }
      if (request.method !== 'POST' || (origin && !allowOrigin) || request.headers.get('x-requested-with') !== 'LedgerBoard') {
        throw problem(403, 'forbidden');
      }
      const key = request.headers.get('x-ledgerboard-session-key');
      if (!keyPattern.test(key ?? '')) throw problem(403, 'invalid-session');
      if (url.pathname === `${prefix}/sessions`) {
        const data = await bodyOf(request);
        if (!data || (data.origin !== 'vscode' && !allowed.has(data.origin)) || (origin && data.origin !== origin)) throw problem(403, 'forbidden');
        const id = randomId();
        const verifier = randomId();
        if (!idPattern.test(id) || !idPattern.test(verifier)) throw problem(500, 'broker-error');
        const challenge = base64(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
        await store.mutate(id, 'create', { id, key: await hash(key), origin: data.origin, verifier });
        const authorization = new URL(`${github}/login/oauth/authorize`);
        authorization.search = new URLSearchParams({ client_id: clientId, redirect_uri: redirect.href, state: id,
          code_challenge: challenge, code_challenge_method: 'S256', scope: 'offline_access' }).toString();
        return out(200, { sessionId: id, state: id, authorizationUrl: authorization.href });
      }
      const match = /^\/github\/sessions\/([A-Za-z0-9_-]+)\/(status|api|disconnect)$/.exec(url.pathname);
      if (!match) throw problem(404, 'not-found');
      const session = await sessionFor(match[1], key);
      if (match[2] === 'status') {
        if (session.status === 'connected') return out(200, { connected: true, login: session.login });
        if (session.status === 'cancelled') return out(200, { cancelled: true });
        if (session.status === 'error') throw problem(502, 'provider-error');
        return out(202, { pending: true });
      }
      if (match[2] === 'disconnect') {
        if (session.token) {
          const response = await githubRequest(null, `/applications/${encodeURIComponent(clientId)}/token`, {
            method: 'DELETE', headers: { Authorization: `Basic ${btoa(`${clientId}:${clientSecret}`)}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ access_token: session.token }),
          });
          if (response.status !== 204 && response.status !== 404) throw problem(502, 'revoke-failed');
        }
        await store.mutate(session.id, 'delete');
        return out(200, {});
      }
      const data = await bodyOf(request, maxBody);
      if (!data || typeof data.action !== 'string') throw problem(400, 'invalid-action');
      const result = await action(session, data);
      await store.mutate(session.id, 'touch');
      return out(200, result);
    } catch (error) {
      if (error instanceof TypeError && error.message === 'Invalid URL') return out(400, { error: 'invalid-url' });
      if (typeof error?.status === 'number') {
        return out(error.status, { error: error.code,
          ...(error.sha ? { sha: error.sha } : {}), ...(error.revisions ? { revisions: error.revisions } : {}),
          ...(error.missing ? { missing: error.missing } : {}) });
      }
      return out(502, { error: 'provider-error' });
    }
  }

  return Object.freeze({ handle });
}
