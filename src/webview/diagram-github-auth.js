(function defineDiagramGithubAuth(root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.LedgerBoardDiagramGithubAuth = api;
})(globalThis, function createDiagramGithubAuth() {
  'use strict';

  const brokerOrigin = 'https://api.ledgerboard.app';
  const defaultBroker = `${brokerOrigin}/github`;
  const installUrl = 'https://github.com/apps/ledgerboard-diagrams/installations/new';

  function error(code, sha, revisions, missing, details = {}) {
    return Object.assign(new Error(code), { code, ...(sha ? { sha } : {}), ...(revisions ? { revisions } : {}), ...(missing ? { missing } : {}), ...details });
  }

  function assertBroker(value, allowCustom) {
    const url = URL.parse(value ?? defaultBroker);
    if (!url || (url.protocol !== 'https:' && !(allowCustom && url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)))
      || url.username || url.password || (url.protocol === 'https:' && url.port) || url.search || url.hash
      || (!allowCustom && url.origin !== brokerOrigin) || url.pathname.replace(/\/+$/, '') !== '/github') {
      throw error('unavailable');
    }
    return `${url.origin}/github`;
  }

  function secret() {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
  }

  function browserPopup() {
    const popup = window.open('about:blank', 'ledgerboard-diagram-github', 'popup,width=620,height=760');
    if (!popup) throw error('reconnect');
    return { navigate: (url) => { popup.location.href = url; }, closed: () => popup.closed, close: () => popup.close(), focus: () => popup.focus?.() };
  }

  function createDiagramGithubBroker({ fetchImpl = globalThis.fetch, open = typeof window !== 'undefined' ? browserPopup : undefined,
    brokerUrl = defaultBroker, origin = typeof window !== 'undefined' ? window.location.origin : 'vscode',
    now = () => Date.now(), sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), random = secret, allowCustom = false,
    session = typeof window !== 'undefined' ? window.sessionStorage : undefined } = {}) {
    brokerUrl = assertBroker(brokerUrl, allowCustom);
    if (typeof fetchImpl !== 'function' || typeof open !== 'function') throw error('unavailable');
    let id;
    let key;
    const slot = 'ledgerboard-github-session';
    try {
      const saved = JSON.parse(session?.getItem(slot) || 'null');
      if (typeof saved?.id === 'string' && typeof saved?.key === 'string') { id = saved.id; key = saved.key; }
    } catch { /* Storage can be unavailable; the current tab still keeps the key. */ }
    function remember(nextId, nextKey) {
      id = nextId; key = nextKey;
      try { if (id && key) session?.setItem(slot, JSON.stringify({ id, key })); else session?.removeItem(slot); } catch { /* Keep the current tab connected. */ }
    }

    async function send(path, body = {}, sessionKey = key) {
      let response;
      const source = JSON.stringify(body);
      const keepalive = body.action === 'project.commit' && new TextEncoder().encode(source).length < 60_000;
      try {
        response = await fetchImpl(`${brokerUrl}${path}`, { method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'LedgerBoard', 'X-LedgerBoard-Session-Key': sessionKey },
          credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer', body: source, ...(keepalive ? { keepalive: true } : {}) });
      } catch { throw error('offline'); }
      if (response.status === 503) {
        let data;
        try { data = await response.json(); } catch { throw error('offline'); }
        if (data?.error === 'configuration-error') throw error('configuration-error');
        throw error('offline');
      }
      if (response.status >= 500 || response.status === 429) {
        if (response.status === 429) {
          let data;
          try { data = await response.json(); } catch { data = {}; }
          if (data?.error === 'rate') throw error('rate', null, null, null, { retryAfter: data.retryAfter });
        }
        throw error('offline');
      }
      let data;
      try { data = await response.json(); } catch { throw error('error'); }
      if (!response.ok && response.status !== 202) throw error(data?.error ?? 'error', data?.sha, data?.revisions, data?.missing,
        { ...(data?.head ? { head: data.head } : {}), ...(data?.files ? { files: data.files } : {}), ...(data?.detail ? { detail: data.detail } : {}),
          ...(data?.retryAfter ? { retryAfter: data.retryAfter } : {}) });
      return { status: response.status, data };
    }

    async function connect({ onState = () => {}, signal } = {}) {
      if (origin !== 'vscode' && origin !== 'https://ledgerboard.app' && !allowCustom) throw error('unavailable');
      let popup = open();
      if (id && key) {
        let existing;
        try { existing = await status(); } catch (failure) { try { popup.close?.(); } catch { /* The company sign-in page may have changed window access. */ } throw failure; }
        if (existing) { try { popup.close?.(); } catch { /* The company sign-in page may have changed window access. */ } return existing; }
      }
      const newKey = random();
      if (typeof newKey !== 'string' || newKey.length < 32 || newKey.length > 128) throw error('unavailable');
      let newId;
      let authorization;
      let closedAt;
      let shown;
      let failedAt;
      const close = () => { try { popup.close?.(); } catch { /* The company sign-in page may have changed window access. */ } };
      const retry = () => {
        if (closedAt !== undefined) {
          try { popup = open(); if (authorization) void popup.navigate?.(authorization); } catch { /* The existing request keeps polling. */ }
          closedAt = undefined; shown = undefined;
        } else { try { popup.focus?.(); } catch { /* The company sign-in page may have changed window access. */ } }
        if (authorization) { shown = 'waiting'; onState({ state: 'waiting', retry, cancel: () => controller.abort() }); }
      };
      const controller = new AbortController();
      const cancelled = () => { if (signal?.aborted || controller.signal.aborted) throw error('cancelled'); };
      const abort = () => controller.abort();
      if (signal?.aborted) abort();
      else signal?.addEventListener('abort', abort, { once: true });
      function waiting() {
        let closed = false;
        try { closed = popup.closed?.(); } catch { /* Cross-origin sign-in can hide window state. */ }
        if (shown === undefined) { shown = 'waiting'; onState({ state: 'waiting', retry, cancel: () => controller.abort() }); }
        if (closed) {
          if (closedAt === undefined) closedAt = now();
          if (now() - closedAt >= 5000 && shown !== 'closed') {
            shown = 'closed'; onState({ state: 'closed', retry, cancel: () => controller.abort() });
          }
        } else {
          closedAt = undefined;
          if (shown !== 'waiting') { shown = 'waiting'; onState({ state: 'waiting', retry, cancel: () => controller.abort() }); }
        }
      }
      async function pause(started) {
        let finish;
        const aborted = new Promise((resolve) => { finish = resolve; controller.signal.addEventListener('abort', finish, { once: true }); });
        try { await Promise.race([sleep(now() - started < 60000 ? 1000 : 3000), aborted]); } finally { controller.signal.removeEventListener('abort', finish); }
      }
      try {
        cancelled();
        const start = await send('/sessions', { origin }, newKey);
        const data = start.data;
        if (typeof data.sessionId !== 'string' || !data.sessionId || typeof data.state !== 'string' || !data.state) throw error('error');
        newId = data.sessionId;
        const url = URL.parse(data.authorizationUrl);
        if (!url || url.origin !== 'https://github.com' || url.pathname !== '/login/oauth/authorize'
          || url.searchParams.get('state') !== data.state) throw error('error');
        authorization = url.href;
        await popup.navigate?.(authorization);
        const started = now();
        const deadline = started + 600000;
        waiting();
        while (now() < deadline) {
          cancelled();
          try {
            const status = await send(`/sessions/${encodeURIComponent(newId)}/status`, {}, newKey);
            cancelled();
            failedAt = undefined;
            if (status.data.cancelled) throw error('cancelled');
            if (status.status === 200 && status.data.connected && typeof status.data.login === 'string') {
              remember(newId, newKey);
              return { login: status.data.login };
            }
          } catch (failure) {
            if (!['offline', 'rate'].includes(failure.code)) throw failure;
            if (failedAt === undefined) failedAt = now();
            if (now() - failedAt >= 30000) throw error('offline');
          }
          await pause(started);
          waiting();
        }
        throw error('reconnect');
      } catch (failure) {
        if (newId && (failure.code !== 'cancelled' || controller.signal.aborted)) {
          try { await send(`/sessions/${encodeURIComponent(newId)}/disconnect`, {}, newKey); } catch { /* The caller can reconnect. */ }
        }
        throw failure;
      } finally { signal?.removeEventListener('abort', abort); close(); }
    }

    async function status() {
      if (!id || !key) return null;
      try {
        const result = await send(`/sessions/${encodeURIComponent(id)}/status`);
        if (result.data.connected && typeof result.data.login === 'string') return { login: result.data.login };
        remember(undefined, undefined);
        return null;
      } catch (failure) {
        if (['invalid-session', 'reconnect', 'disconnected'].includes(failure.code)) { remember(undefined, undefined); return null; }
        throw failure;
      }
    }

    async function action(action, data = {}) {
      if (!id || !key) throw error('disconnected');
      try { return (await send(`/sessions/${encodeURIComponent(id)}/api`, { action, ...data })).data; }
      catch (failure) {
        if (['reconnect', 'invalid-session', 'disconnected'].includes(failure.code)) remember(undefined, undefined);
        if (action.startsWith('project.') && failure.code === 'invalid-action') throw error('updating');
        throw failure;
      }
    }

    return Object.freeze({
      connect,
      status,
      hasSession: () => Boolean(id && key),
      forget: () => remember(undefined, undefined),
      installUrl,
      repositories: async () => (await action('repositories')).repositories,
      branches: async (repository) => (await action('branches', { repository })).branches,
      contents: async (repository, path, branch) => (await action('contents', { repository, path, branch })).entries,
      read: async (repository, path, branch) => action('read', { repository, path, branch }),
      save: async (repository, path, name, branch, source, expectedSha) => action('save', { repository, path, name, branch, source, expectedSha }),
      boardRead: async (repository, path, branch) => action('boardRead', { repository, path, branch }),
      boardSave: async (repository, path, branch, bundle, expected) => action('boardSave', { repository, path, branch, bundle, expected }),
      projectList: async (repository, branch, folder) => action('project.list', { repository, branch, folder }),
      projectRead: async (repository, commit, folder, paths) => action('project.read', { repository, commit, folder, paths }),
      projectCommit: async (repository, branch, folder, expectedHead, message, additions, deletions) =>
        action('project.commit', { repository, branch, folder, expectedHead, message, additions, deletions }),
      async disconnect() {
        if (!id || !key) return;
        try { await send(`/sessions/${encodeURIComponent(id)}/disconnect`); }
        catch { throw error('revoke-failed'); }
        remember(undefined, undefined);
      },
    });
  }

  return Object.freeze({ createDiagramGithubBroker, installUrl });
});
