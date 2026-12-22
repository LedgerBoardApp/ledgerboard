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

  function error(code, sha, revisions, missing) {
    return Object.assign(new Error(code), { code, ...(sha ? { sha } : {}), ...(revisions ? { revisions } : {}), ...(missing ? { missing } : {}) });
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
    return { navigate: (url) => { popup.location.href = url; }, closed: () => popup.closed, close: () => popup.close() };
  }

  function createDiagramGithubBroker({ fetchImpl = globalThis.fetch, open = typeof window !== 'undefined' ? browserPopup : undefined,
    brokerUrl = defaultBroker, origin = typeof window !== 'undefined' ? window.location.origin : 'vscode',
    now = () => Date.now(), sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), random = secret, allowCustom = false } = {}) {
    brokerUrl = assertBroker(brokerUrl, allowCustom);
    if (typeof fetchImpl !== 'function' || typeof open !== 'function') throw error('unavailable');
    let id;
    let key;

    async function send(path, body = {}, sessionKey = key) {
      let response;
      try {
        response = await fetchImpl(`${brokerUrl}${path}`, { method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'LedgerBoard', 'X-LedgerBoard-Session-Key': sessionKey },
          credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer', body: JSON.stringify(body) });
      } catch { throw error('offline'); }
      if (response.status === 503) {
        let data;
        try { data = await response.json(); } catch { throw error('offline'); }
        if (data?.error === 'configuration-error') throw error('configuration-error');
        throw error('offline');
      }
      if (response.status >= 500 || response.status === 429) throw error('offline');
      let data;
      try { data = await response.json(); } catch { throw error('error'); }
      if (!response.ok && response.status !== 202) throw error(data?.error ?? 'error', data?.sha, data?.revisions, data?.missing);
      return { status: response.status, data };
    }

    async function connect() {
      if (origin !== 'vscode' && origin !== 'https://ledgerboard.app' && !allowCustom) throw error('unavailable');
      const popup = open();
      const newKey = random();
      if (typeof newKey !== 'string' || newKey.length < 32 || newKey.length > 128) throw error('unavailable');
      let newId;
      try {
        const start = await send('/sessions', { origin }, newKey);
        const data = start.data;
        if (typeof data.sessionId !== 'string' || !data.sessionId || typeof data.state !== 'string' || !data.state) throw error('error');
        newId = data.sessionId;
        const url = URL.parse(data.authorizationUrl);
        if (!url || url.origin !== 'https://github.com' || url.pathname !== '/login/oauth/authorize'
          || url.searchParams.get('state') !== data.state) throw error('error');
        await popup.navigate?.(url.href);
        const deadline = now() + 180000;
        while (now() < deadline) {
          if (popup.closed?.()) throw error('cancelled');
          const status = await send(`/sessions/${encodeURIComponent(newId)}/status`, {}, newKey);
          if (status.data.cancelled) throw error('cancelled');
          if (status.status === 200 && status.data.connected && typeof status.data.login === 'string') {
            id = newId; key = newKey;
            return { login: status.data.login };
          }
          await sleep(500);
        }
        throw error('reconnect');
      } catch (failure) {
        if (newId && failure.code !== 'cancelled') {
          try { await send(`/sessions/${encodeURIComponent(newId)}/disconnect`, {}, newKey); } catch { /* The caller can reconnect. */ }
        }
        throw failure;
      } finally { popup.close?.(); }
    }

    async function action(action, data = {}) {
      if (!id || !key) throw error('disconnected');
      return (await send(`/sessions/${encodeURIComponent(id)}/api`, { action, ...data })).data;
    }

    return Object.freeze({
      connect,
      installUrl,
      repositories: async () => (await action('repositories')).repositories,
      branches: async (repository) => (await action('branches', { repository })).branches,
      contents: async (repository, path, branch) => (await action('contents', { repository, path, branch })).entries,
      read: async (repository, path, branch) => action('read', { repository, path, branch }),
      save: async (repository, path, name, branch, source, expectedSha) => action('save', { repository, path, name, branch, source, expectedSha }),
      boardRead: async (repository, path, branch) => action('boardRead', { repository, path, branch }),
      boardSave: async (repository, path, branch, bundle, expected) => action('boardSave', { repository, path, branch, bundle, expected }),
      async disconnect() {
        if (!id || !key) return;
        try { await send(`/sessions/${encodeURIComponent(id)}/disconnect`); }
        catch { throw error('revoke-failed'); }
        id = key = undefined;
      },
    });
  }

  return Object.freeze({ createDiagramGithubBroker, installUrl });
});
