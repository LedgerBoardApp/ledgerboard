import { readDiagram, writeDiagram } from '../src/webview/diagram-codec.mjs';

const { crypto, btoa, atob, Response, Headers, AbortSignal } = globalThis;
const github = 'https://github.com';
const api = 'https://api.github.com';
const defaultOrigin = 'https://ledgerboard.app';
const prefix = '/github';
const pendingTtl = 10 * 60 * 1000;
const sessionTtl = 8 * 60 * 60 * 1000;
const renewalTtl = 20 * 1000;
const maxBytes = 4 * 1024 * 1024;
const maxBody = 16 * 1024 * 1024;
const maxProjectFiles = 1000;
const maxProjectChanges = 500;
const maxRead = 100;
const maxLargeReads = 30;
const idPattern = /^[A-Za-z0-9_-]{43}$/;
const keyPattern = /^[A-Za-z0-9_-]{32,128}$/;
const ownerPattern = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const repoPattern = /^[A-Za-z0-9_.-]{1,100}$/;
const shaPattern = /^[0-9a-f]{40,64}$/i;
const filePattern = /^[^/\\\u0000-\u001f]{1,120}\.(?:ledgerdraw|ledger\.json)$/i;
const boardFiles = Object.freeze({ 'BOARD.md': 'boardSource', 'KANBAN-CONFIG.md': 'configSource', 'KANBAN-HISTORY.md': 'historySource' });
const projectBoard = Object.keys(boardFiles);
const projectDiagram = (path) => /^diagrams\/(?:[^/]+\/)*[^/]+\.(?:ledgerdraw|ledger\.json)$/i.test(path) && !path.startsWith('diagrams/packs/');
const projectFile = (path) => projectBoard.includes(path) || projectDiagram(path) || /^diagrams\/packs\/(?:[^/]+\/)*[^/]+\.ledgerpack\.json$/i.test(path);

function random() {
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
    .replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function projectFolder(value = '') {
  if (value === undefined || value === null) return '';
  const parts = pathParts(value);
  if (parts.some((part) => part.toLowerCase() === '.git')) throw problem(400, 'invalid-path');
  return parts.join('/');
}

function projectPath(folder, value) {
  const parts = pathParts(value);
  if (!parts.length || parts.some((part) => part === '.git' || part.toLowerCase() === '.git') || !projectFile(parts.join('/'))) throw problem(400, 'invalid-path');
  const full = [...pathParts(folder), ...parts].join('/');
  if (full.length > 512) throw problem(400, 'invalid-path');
  return full;
}

function projectRelative(folder, path) {
  if (typeof path !== 'string') return null;
  if (folder && !path.startsWith(`${folder}/`)) return null;
  const value = folder ? path.slice(folder.length + 1) : path;
  try { if (projectPath(folder, value) === path) return value; } catch { return null; }
  return null;
}

function projectFolders(entries, folder = '') {
  const found = new Set();
  for (const entry of entries) {
    if (entry.type !== 'blob' || !['100644', '100755'].includes(entry.mode) || typeof entry.path !== 'string') continue;
    const parts = entry.path.split('/');
    if (parts.some((part) => part.toLowerCase() === '.git')) continue;
    if (folder && entry.path !== folder && !entry.path.startsWith(`${folder}/`)) continue;
    if (parts.at(-1) === 'BOARD.md') found.add(parts.slice(0, -1).join('/'));
    if (!/\.(?:ledgerdraw|ledger\.json)$/i.test(parts.at(-1))) continue;
    for (let index = 0; index < parts.length - 1; index++) {
      if (parts[index] !== 'diagrams' || parts.slice(index + 1, -1).includes('packs')) continue;
      const prefix = parts.slice(0, index);
      if (prefix.includes('diagrams')) continue;
      found.add(prefix.join('/'));
    }
  }
  return [...found].sort((left, right) => left.localeCompare(right)).map((name) => {
    const files = entries.filter((entry) => entry.type === 'blob' && ['100644', '100755'].includes(entry.mode)
      && projectRelative(name, entry.path) && typeof entry.sha === 'string' && shaPattern.test(entry.sha))
      .map((entry) => ({ path: projectRelative(name, entry.path), revision: entry.sha, ...(Number.isSafeInteger(entry.size) ? { size: entry.size } : {}) }));
    return { folder: name, files: files.slice(0, maxProjectFiles), ...(files.length > maxProjectFiles ? { limited: true } : {}) };
  });
}

function projectChanges(data, folder) {
  if (data.additions !== undefined && !Array.isArray(data.additions) || data.deletions !== undefined && !Array.isArray(data.deletions)) throw problem(400, 'invalid-changes');
  const additions = data.additions ?? [];
  const deletions = data.deletions ?? [];
  if (!additions.length && !deletions.length || additions.length + deletions.length > maxProjectChanges) throw problem(400, 'invalid-changes');
  const seen = new Set();
  function path(value) {
    const relative = typeof value === 'string' ? value : value?.path;
    const full = projectPath(folder, relative);
    if (seen.has(full)) throw problem(400, 'invalid-path');
    seen.add(full);
    return { relative, full };
  }
  const add = additions.map((entry) => {
    const target = path(entry);
    const source = typeof entry?.source === 'string' ? entry.source : typeof entry?.content === 'string' ? entry.content : null;
    if (source === null) throw problem(400, 'invalid-file');
    const bytes = new TextEncoder().encode(source);
    if (bytes.length > maxBytes) throw problem(413, 'too-large');
    return { path: target.full, relative: target.relative, source, bytes };
  });
  const del = deletions.map((entry) => {
    const target = path(entry);
    return { path: target.full, relative: target.relative };
  });
  return { add, del };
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

function problem(status, code, details = {}) {
  return Object.assign(new Error(code), { status, code, ...details });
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
      refreshExpires: data.refreshExpires, refreshOwner: undefined, refreshUntil: undefined, refreshError: undefined, expiresAt: now + sessionTtl };
  }
  if (operation === 'renew-start') {
    if (current.status !== 'connected' || current.refresh !== data.previous) return current;
    if (current.refreshOwner && current.refreshUntil > now) return current;
    if (current.refreshError && current.refreshError.until > now) return current;
    return { ...current, refreshOwner: data.owner, refreshUntil: now + renewalTtl, refreshError: undefined };
  }
  if (operation === 'renew-fail') {
    if (current.status !== 'connected' || current.refreshOwner !== data.owner) return current;
    return { ...current, refreshOwner: undefined, refreshUntil: undefined,
      refreshError: { code: data.code, until: now + (data.code === 'reconnect' ? sessionTtl : 5000) } };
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
  fetchImpl = globalThis.fetch, now = Date.now, randomId = random, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) } = {}) {
  if (typeof clientId !== 'string' || !clientId || typeof clientSecret !== 'string' || !clientSecret) throw new TypeError('GitHub OAuth credentials are required.');
  const redirect = URL.parse(redirectUri ?? '');
  if (!redirect || (redirect.protocol !== 'https:' && !(redirect.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(redirect.hostname)))
    || redirect.username || redirect.password || redirect.search || redirect.hash
    || redirect.pathname !== `${prefix}/callback`) throw new TypeError('Configure the fixed HTTPS GitHub callback URL.');
  if (!store || typeof store.mutate !== 'function') throw new TypeError('A GitHub session store is required.');
  const allowed = new Set(origins);
  if (!allowed.size || [...allowed].some((value) => !validUrl(value))) throw new TypeError('Configure HTTPS opener origins only.');

  async function provider(url, options = {}) {
    const response = await fetchImpl(url, { ...options, headers: { 'User-Agent': 'LedgerBoard/1.0 (+https://ledgerboard.app)', ...options.headers },
      signal: AbortSignal.timeout(15000), redirect: 'manual' });
    if (!response.status || (response.status >= 300 && response.status < 400)) throw problem(502, 'provider-error');
    return response;
  }

  async function oauth(body) {
    const response = await provider(`${github}/login/oauth/access_token`, {
      method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' }, body,
    });
    if (!response.ok) throw problem(502, 'provider-error');
    const data = await response.json();
    if (data.error === 'bad_refresh_token' || data.error === 'invalid_grant') throw problem(401, 'reconnect');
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
      const rate = rateLimit(response);
      if (rate) throw rate;
      if (response.status === 401) throw problem(401, 'reconnect');
      if (response.status === 403 || response.status === 404) throw problem(response.status, 'forbidden');
      if (response.status === 409 || response.status === 422) throw problem(409, 'conflict');
      throw problem(502, 'provider-error');
    }
    return response.json();
  }

  function rateLimit(response) {
    const header = response.headers?.get('retry-after');
    if (response.status !== 429 && !(response.status === 403 && (header || response.headers?.get('x-ratelimit-remaining') === '0'))) return null;
    const seconds = header ? Number(header) : NaN;
    const reset = Number(response.headers?.get('x-ratelimit-reset'));
    const wait = Number.isFinite(seconds) ? seconds * 1000 : header && Number.isFinite(Date.parse(header)) ? Date.parse(header) - now()
      : Number.isFinite(reset) && reset > 0 ? reset * 1000 - now() : NaN;
    return problem(429, 'rate', { retryAfter: Number.isFinite(wait) && wait > 0 ? wait : 5000 });
  }

  async function graph(token, query, variables) {
    const response = await githubRequest(token, '/graphql', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, variables }) });
    const rate = rateLimit(response);
    if (rate) throw rate;
    if (response.status === 401) throw problem(401, 'reconnect');
    if (response.status === 403 || response.status === 404) throw problem(response.status, 'forbidden');
    if (!response.ok) throw problem(502, 'provider-error');
    const result = await response.json();
    if (!result || typeof result !== 'object') throw problem(502, 'provider-error');
    return result;
  }

  function graphError(result, stale = false) {
    if (!result.errors?.length) return null;
    const error = result.errors[0];
    if (stale && error.type === 'STALE_DATA') return error;
    if (/pull request|protected|read.only|archived|rule violations/i.test(error.message || '')) {
      throw problem(403, 'protected', { detail: error.message });
    }
    if (error.type === 'FORBIDDEN' || error.type === 'NOT_FOUND') throw problem(403, 'forbidden');
    if (error.type === 'RATE_LIMITED') throw problem(429, 'rate', { retryAfter: 5000 });
    if (error.type === 'STALE_DATA') throw problem(409, 'moved');
    throw problem(502, 'provider-error');
  }

  async function projectMeta(token, repository, branch) {
    const [owner, name] = repositoryParts(repository);
    const ref = branchName(branch);
    const result = await graph(token, `query ProjectMeta($owner:String!,$name:String!${ref ? ',$branch:String!' : ''}) {
      repository(owner:$owner,name:$name) { isPrivate viewerPermission defaultBranchRef { name target { oid ... on Commit { committedDate } } }${ref ? ' ref(qualifiedName:$branch) { name target { oid ... on Commit { committedDate } } }' : ''} }
    }`, { owner, name, ...(ref ? { branch: `refs/heads/${ref}` } : {}) });
    graphError(result);
    const value = result.data?.repository;
    if (!value || typeof value.isPrivate !== 'boolean') throw problem(502, 'provider-error');
    let defaultBranch = value.defaultBranchRef?.name ?? '';
    if (!defaultBranch) {
      const details = await githubJson(token, `/repos/${owner}/${name}`);
      if (typeof details.default_branch === 'string') defaultBranch = details.default_branch;
    }
    if (ref && !value.ref) {
      return { private: value.isPrivate, mayWrite: ['ADMIN', 'MAINTAIN', 'WRITE'].includes(value.viewerPermission),
        defaultBranch, head: null };
    }
    const selected = ref ? value.ref : value.defaultBranchRef;
    return { private: value.isPrivate, mayWrite: ['ADMIN', 'MAINTAIN', 'WRITE'].includes(value.viewerPermission),
      defaultBranch, head: typeof selected?.target?.oid === 'string' && shaPattern.test(selected.target.oid) ? selected.target.oid : null,
      ...(typeof selected?.target?.committedDate === 'string' ? { modified: selected.target.committedDate } : {}) };
  }

  async function treeAt(token, repository, head, folder = '', budget = null, rootOnly = false) {
    const [owner, repo] = repositoryParts(repository);
    const base = `/repos/${owner}/${repo}/git/trees/${encodeURIComponent(head)}`;
    if (budget && budget.remaining <= 0) return { entries: [], truncated: true };
    if (budget) budget.remaining--;
    const response = await githubRequest(token, `${base}?recursive=1`);
    if (response.status === 409) return { entries: [], truncated: false };
    const rate = rateLimit(response);
    if (rate) throw rate;
    if (response.status === 404) throw problem(404, 'forbidden');
    if (!response.ok) throw problem(502, 'provider-error');
    const root = await response.json();
    if (!Array.isArray(root.tree)) throw problem(502, 'provider-error');
    if (!root.truncated) return { entries: root.tree, truncated: false };
    const entries = [];
    const queue = [{ path: '', sha: head }];
    const visited = new Set();
    const parts = pathParts(folder);
    let remaining = Math.min(40, budget?.remaining ?? 40);
    while (queue.length && remaining > 0) {
      const next = queue.splice(0, Math.min(6, remaining));
      if (budget) budget.remaining -= next.length;
      const values = await Promise.all(next.map(async (item) => {
        if (visited.has(item.sha)) return [];
        visited.add(item.sha);
        const result = await githubJson(token, `/repos/${owner}/${repo}/git/trees/${encodeURIComponent(item.sha)}`);
        if (!Array.isArray(result.tree)) throw problem(502, 'provider-error');
        return result.tree.map((entry) => ({ ...entry, path: item.path ? `${item.path}/${entry.path}` : entry.path }));
      }));
      remaining -= next.length;
      for (const entry of values.flat()) {
        if (entry.type === 'tree' && entry.path.split('/').at(-1) !== '.git') {
          if (rootOnly && !folder ? entry.path === 'diagrams' || entry.path.startsWith('diagrams/') : !folder
            || parts.some((part, index) => index < entry.path.split('/').length && entry.path.split('/')[index] !== part) === false
            || entry.path.startsWith(`${folder}/`)) {
            queue.push({ path: entry.path, sha: entry.sha });
          }
        } else if (entry.type === 'blob') entries.push(entry);
      }
    }
    return { entries, truncated: Boolean(queue.length) };
  }

  async function projectList(token, data) {
    const folder = projectFolder(data.folder);
    const meta = await projectMeta(token, data.repository, data.branch);
    if (!meta.head) return { ...meta, projects: [] };
    const tree = await treeAt(token, data.repository, meta.head, folder, { remaining: 45 }, data.folder !== undefined && !folder);
    const projects = projectFolders(tree.entries, folder);
    if (meta.modified) for (const project of projects) for (const file of project.files) file.modified = meta.modified;
    return { ...meta, projects, ...(tree.truncated ? { truncated: true } : {}) };
  }

  async function blob(token, repository, item) {
    const [owner, repo] = repositoryParts(repository);
    const data = await githubJson(token, `/repos/${owner}/${repo}/git/blobs/${encodeURIComponent(item.oid)}`);
    if (data.sha !== item.oid || data.encoding !== 'base64' || typeof data.content !== 'string') throw problem(422, 'invalid-file');
    try {
      const bytes = Uint8Array.from(atob(data.content.replace(/\s/g, '')), (letter) => letter.charCodeAt(0));
      if (bytes.length !== item.byteSize) throw problem(422, 'invalid-file');
      return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch { throw problem(422, 'invalid-file'); }
  }

  async function projectRead(token, data) {
    const folder = projectFolder(data.folder);
    if (typeof data.commit !== 'string' || !shaPattern.test(data.commit)) throw problem(400, 'invalid-revision');
    if (!Array.isArray(data.paths) || !data.paths.length || data.paths.length > maxRead) throw problem(400, 'invalid-path');
    const paths = data.paths.map((path) => ({ path, full: projectPath(folder, path) }));
    if (new Set(paths.map((item) => item.full)).size !== paths.length) throw problem(400, 'invalid-path');
    const tree = await treeAt(token, data.repository, data.commit, folder, null, true);
    if (tree.truncated) throw problem(413, 'too-large');
    projectTreePaths(tree.entries, { add: paths.map(({ full }) => ({ path: full })), del: [] }, folder);
    const [owner, name] = repositoryParts(data.repository);
    const variables = { owner, name, ...Object.fromEntries(paths.map((item, index) => [`p${index}`, `${data.commit}:${item.full}`])) };
    const fields = paths.map((item, index) => `f${index}:object(expression:$p${index}) { ... on Blob { oid byteSize isTruncated text } }`).join('\n');
    const args = paths.map((item, index) => `$p${index}:String!`).join(',');
    const result = await graph(token, `query ProjectRead($owner:String!,$name:String!,${args}) { repository(owner:$owner,name:$name) { ${fields} } }`, variables);
    graphError(result);
    const repository = result.data?.repository;
    if (!repository) throw problem(502, 'provider-error');
    const items = paths.map(({ path }, index) => {
      const item = repository[`f${index}`];
      if (!item) return { path, source: null, revision: null };
      if (typeof item.oid !== 'string' || !shaPattern.test(item.oid) || !Number.isSafeInteger(item.byteSize)) throw problem(422, 'invalid-file');
      if (item.byteSize > maxBytes) throw problem(413, 'too-large');
      return { path, item };
    });
    if (items.filter(({ item }) => item?.isTruncated).length > maxLargeReads) throw problem(413, 'too-large');
    const files = new Array(items.length);
    for (let offset = 0; offset < items.length; offset += 6) {
      const group = items.slice(offset, offset + 6);
      const values = await Promise.all(group.map(async ({ path, item, source, revision }) => {
        if (!item) return { path, source, revision };
        const value = item.isTruncated ? await blob(token, data.repository, item) : item.text;
        if (typeof value !== 'string' || new TextEncoder().encode(value).length !== item.byteSize) throw problem(422, 'invalid-file');
        return { path, source: value, revision: item.oid };
      }));
      for (const [index, value] of values.entries()) files[offset + index] = value;
    }
    return { commit: data.commit, files };
  }

  async function projectHash(source) {
    const bytes = new TextEncoder().encode(source);
    const header = new TextEncoder().encode(`blob ${bytes.length}\0`);
    const combined = new Uint8Array(header.length + bytes.length);
    combined.set(header); combined.set(bytes, header.length);
    const result = await crypto.subtle.digest('SHA-1', combined);
    return Array.from(new Uint8Array(result), (byte) => byte.toString(16).padStart(2, '0')).join('');
  }

  async function projectResult(token, repository, folder, head, add, del, budget) {
    const tree = await treeAt(token, repository, head, folder, budget, true);
    if (tree.truncated) throw problem(502, 'unverified');
    const files = new Map(tree.entries.filter((item) => item.type === 'blob' && ['100644', '100755'].includes(item.mode) && projectRelative(folder, item.path))
      .map((item) => [projectRelative(folder, item.path), item.sha]));
    if (files.size > maxProjectFiles) throw problem(413, 'too-many');
    for (const item of add) {
      const hash = await projectHash(item.source);
      if (files.get(item.relative) !== hash) throw problem(502, 'unverified');
    }
    for (const item of del) if (files.has(item.relative)) throw problem(502, 'unverified');
    return { head, files: Object.fromEntries([...files]) };
  }

  function sameProject(left, right) {
    if (left.size !== right.size) return false;
    return [...left].every(([path, revision]) => right.get(path) === revision);
  }

  function projectTreePaths(entries, changes, folder) {
    const paths = [...changes.add, ...changes.del].map((item) => item.path);
    const current = new Set(entries.filter((entry) => entry.type === 'blob' && ['100644', '100755'].includes(entry.mode) && projectRelative(folder, entry.path))
      .map((entry) => projectRelative(folder, entry.path)));
    for (const item of changes.add) current.add(item.relative ?? projectRelative(folder, item.path));
    for (const item of changes.del) current.delete(item.relative ?? projectRelative(folder, item.path));
    if (current.size > maxProjectFiles) throw problem(413, 'too-many');
    for (const entry of entries) {
      if (entry.type !== 'commit' && (entry.type !== 'blob' || entry.mode !== '120000')) continue;
      if (paths.some((path) => path === entry.path || path.startsWith(`${entry.path}/`))) throw problem(400, 'invalid-path');
    }
  }

  async function projectCommit(token, data) {
    const folder = projectFolder(data.folder);
    const changes = projectChanges(data, folder);
    const branch = branchName(data.branch);
    const budget = { remaining: 40 };
    const trees = new Map();
    const tree = async (head) => {
      if (!trees.has(head)) trees.set(head, await treeAt(token, data.repository, head, folder, budget, true));
      return trees.get(head);
    };
    const message = data.message;
    if (typeof message !== 'string' || !message.trim() || message.length > 120 || /[\u0000-\u001f]/.test(message)) throw problem(400, 'invalid-message');
    if (data.expectedHead !== null && (typeof data.expectedHead !== 'string' || !shaPattern.test(data.expectedHead))) throw problem(400, 'invalid-revision');
    const meta = await projectMeta(token, data.repository, branch);
    const selected = branch || meta.defaultBranch || 'main';
    if (!meta.mayWrite) throw problem(403, 'forbidden');
    let head = data.expectedHead;
    if (head === null && meta.head) throw problem(409, 'moved', { head: meta.head });
    if (head) {
      const current = await tree(head);
      if (current.truncated) throw problem(413, 'too-many');
      projectTreePaths(current.entries, changes, folder);
    }
    if (head === null) {
      if (branch && meta.defaultBranch && branch !== meta.defaultBranch) throw problem(400, 'invalid-branch');
      if (!changes.add.length) throw problem(400, 'invalid-changes');
      const first = changes.add.shift();
      const [owner, repo] = repositoryParts(data.repository);
      const response = await githubRequest(token, `/repos/${owner}/${repo}/contents/${first.path.split('/').map(encodeURIComponent).join('/')}`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ branch: selected, message, content: bytes64(first.bytes) }),
      });
      const rate = rateLimit(response);
      if (rate) throw rate;
      if (response.status === 403 || response.status === 404) throw problem(response.status, 'forbidden');
      if (response.status === 409 || response.status === 422) {
        const latest = await projectMeta(token, data.repository, selected);
        if (latest.head) throw problem(409, 'moved', { head: latest.head });
        throw problem(409, 'conflict');
      }
      if (!response.ok) throw problem(502, 'provider-error');
      const initial = await response.json();
      if (typeof initial.commit?.sha !== 'string' || !shaPattern.test(initial.commit.sha)) throw problem(502, 'unverified');
      head = initial.commit.sha;
      if (!changes.add.length && !changes.del.length) return projectResult(token, data.repository, folder, head, [first], [], budget);
      changes.add.unshift(first);
      const checked = await projectResult(token, data.repository, folder, head, [first], [], budget);
      if (!checked.head) throw problem(502, 'unverified');
      changes.add.shift();
    }
    for (let attempt = 0; attempt < 3; attempt++) {
      const input = { branch: { repositoryNameWithOwner: data.repository, branchName: selected }, expectedHeadOid: head,
        message: { headline: message }, fileChanges: { additions: changes.add.map((item) => ({ path: item.path, contents: bytes64(item.bytes) })),
          deletions: changes.del.map((item) => ({ path: item.path })) } };
      const result = await graph(token, `mutation ProjectCommit($input:CreateCommitOnBranchInput!) {
        createCommitOnBranch(input:$input) { commit { oid } }
      }`, { input });
      const stale = graphError(result, true);
      if (!stale) {
        const next = result.data?.createCommitOnBranch?.commit?.oid;
        if (typeof next !== 'string' || !shaPattern.test(next)) throw problem(502, 'provider-error');
        return projectResult(token, data.repository, folder, next, changes.add, changes.del, budget);
      }
      const latest = await projectMeta(token, data.repository, selected);
      if (!latest.head || latest.head === head || attempt === 2) throw problem(409, 'moved', { head: latest.head });
      const [previous, current] = await Promise.all([tree(head), tree(latest.head)]);
      if (previous.truncated || current.truncated) throw problem(409, 'moved', { head: latest.head });
      const relevant = (tree) => new Map(tree.entries.filter((item) => item.type === 'blob' && ['100644', '100755'].includes(item.mode) && projectRelative(folder, item.path))
        .map((item) => [projectRelative(folder, item.path), item.sha]));
      const before = relevant(previous);
      const after = relevant(current);
      projectTreePaths(current.entries, changes, folder);
      if (sameProject(before, after)) { head = latest.head; continue; }
      const sent = await Promise.all(changes.add.map(async (item) => [item.relative, await projectHash(item.source)]));
      const touched = new Set([...changes.add, ...changes.del].map((item) => item.relative));
      const untouched = (files) => new Map([...files].filter(([path]) => !touched.has(path)));
      if (sameProject(untouched(before), untouched(after)) && sent.every(([path, revision]) => after.get(path) === revision)
        && changes.del.every((item) => !after.has(item.relative))) {
        return { head: latest.head, files: Object.fromEntries(after) };
      }
      throw problem(409, 'moved', { head: latest.head, files: Object.fromEntries(after) });
    }
    throw problem(409, 'moved', { head });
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
    const owner = randomId();
    for (let attempt = 0; attempt < 220; attempt++) {
      if (session.tokenExpires && session.tokenExpires - now() > 30000) return session.token;
      if (!session.refresh || (session.refreshExpires && session.refreshExpires <= now())) throw problem(401, 'reconnect');
      if (session.refreshError && session.refreshError.until > now()) throw problem(session.refreshError.code === 'reconnect' ? 401 : 502, session.refreshError.code);
      if (session.refreshOwner && session.refreshUntil > now() && session.refreshOwner !== owner) {
        await sleep(100);
        session = await store.mutate(session.id, 'get');
        if (!session) throw problem(401, 'reconnect');
        continue;
      }
      const next = await store.mutate(session.id, 'renew-start', { previous: session.refresh, owner });
      if (!next) throw problem(401, 'reconnect');
      session = next;
      if (session.refreshOwner !== owner) continue;
      try {
        const data = await oauth(new URLSearchParams({ client_id: clientId, client_secret: clientSecret,
          grant_type: 'refresh_token', refresh_token: session.refresh }));
        const update = await tokenData(data);
        const saved = await store.mutate(session.id, 'refresh', { previous: session.refresh, ...update });
        return saved?.token || update.token;
      } catch (error) {
        const code = error?.code === 'reconnect' ? 'reconnect' : 'provider-error';
        await store.mutate(session.id, 'renew-fail', { owner, code });
        throw problem(code === 'reconnect' ? 401 : 502, code);
      }
    }
    throw problem(502, 'provider-error');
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
    const updated = await githubJson(token, `/repos/${owner}/${repo}/git/refs/heads/${encodeURIComponent(branch)}`,
      { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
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
              push: repo.permissions?.push !== false, ...(typeof repo.pushed_at === 'string' ? { pushed_at: repo.pushed_at } : {}) });
          }
        }
        if (data.repositories.length < 100) break;
        page += 1;
      }
    }
    return list.sort((a, b) => Number(b.push) - Number(a.push) || (Date.parse(b.pushed_at) || 0) - (Date.parse(a.pushed_at) || 0)
      || a.fullName.localeCompare(b.fullName));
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
    const source = writeDiagram(parsed.document);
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
    if (data.action === 'project.list') return await projectList(token, data);
    if (data.action === 'project.read') return await projectRead(token, data);
    if (data.action === 'project.commit') return await projectCommit(token, data);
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
          ...(error.missing ? { missing: error.missing } : {}), ...(error.head ? { head: error.head } : {}),
          ...(error.files ? { files: error.files } : {}), ...(error.detail ? { detail: error.detail } : {}),
          ...(error.retryAfter ? { retryAfter: error.retryAfter } : {}) });
      }
      return out(502, { error: 'provider-error' });
    }
  }

  return Object.freeze({ handle });
}
