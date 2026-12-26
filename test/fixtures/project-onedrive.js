'use strict';

function install(windowObject, options = {}) {
  const state = {
    offline: false, fault: '', authorize: 'accept', sever: false, blocked: false, personal: false, redirect: false, calls: [], tokens: [], revision: 0, expiresIn: options.expiresIn || 3600,
    rootName: options.rootName || 'LedgerBoard', files: new Map(), items: new Map(), children: new Map(),
  };
  const origin = 'https://graph.microsoft.com';
  const graph = '/v1.0/me/drive';
  const item = (id, name, parent = null, folder = false, source = '') => ({
    id, name, parent, folder, source, revision: 0, modified: '2026-12-25T12:00:00.000Z',
  });
  state.items.set('drive-root', item('drive-root', 'OneDrive', null, true));
  const apps = item('apps', 'Apps', 'drive-root', true);
  state.items.set(apps.id, apps);
  state.children.set('drive-root', new Map([['Apps', apps.id]]));
  const app = item('app-root', state.rootName, 'apps', true);
  state.items.set(app.id, app);
  state.children.set('apps', new Map([[state.rootName, app.id]]));
  let sequence = 0;

  function parentPath(record) {
    const path = [];
    for (let parent = record.parent; parent; parent = state.items.get(parent)?.parent) path.unshift(state.items.get(parent).name);
    return path.filter((name) => name !== 'OneDrive');
  }

  function recordPath(record) { return [...parentPath(record), record.name].join('/'); }
  function output(record) {
    if (!record) return null;
    const parent = state.items.get(record.parent);
    return { id: record.id, name: record.name, eTag: `"{${record.id}},${record.revision}"`,
      ...(record.folder ? { folder: {} } : { file: {}, '@microsoft.graph.downloadUrl': `https://${state.personal ? 'my.microsoftpersonalcontent.com' : 'fake-my.sharepoint.com'}/dl/${record.id}/${record.revision}` }),
      ...(parent ? { parentReference: { path: `/drive/root:/${parentPath(record).map(encodeURIComponent).join('/')}` } } : {}),
      lastModifiedDateTime: record.modified };
  }
  function child(parent, name) { return state.items.get(state.children.get(parent)?.get(name)); }
  function add(parent, name, folder = false, source = '') {
    let record = child(parent, name);
    if (record) return record;
    record = item(`item-${++sequence}`, name, parent, folder, source);
    record.revision = 1;
    state.items.set(record.id, record);
    if (!state.children.has(parent)) state.children.set(parent, new Map());
    state.children.get(parent).set(name, record.id);
    if (!folder) state.files.set(recordPath(record), record.id);
    return record;
  }
  function mkdir(path) {
    const parts = path.split('/').filter(Boolean);
    let record = state.items.get('drive-root');
    for (const part of parts) {
      const next = child(record.id, part);
      record = next || add(record.id, part, true);
      if (!record.folder) throw new Error(`Not a folder: ${part}`);
    }
    return record;
  }
  function put(path, source) {
    const parts = path.split('/');
    const name = parts.pop();
    const parent = mkdir(parts.join('/'));
    let record = child(parent.id, name);
    if (!record) record = add(parent.id, name, false, source);
    else { record.source = source; record.revision++; }
    state.files.set(path, record.id);
    return record;
  }
  function remove(path) {
    const record = state.items.get(state.files.get(path));
    if (!record) return;
    state.children.get(record.parent)?.delete(record.name);
    state.items.delete(record.id);
    state.files.delete(path);
  }
  function find(path) {
    let record = state.items.get('drive-root');
    for (const part of path.split('/').filter(Boolean)) {
      record = child(record?.id, part);
      if (!record) return null;
    }
    return record;
  }
  function rename(path, name) {
    const record = find(path);
    if (!record) throw new Error(`Missing folder: ${path}`);
    if (child(record.parent, name)) throw new Error(`Already exists: ${name}`);
    state.children.get(record.parent)?.delete(record.name);
    state.children.get(record.parent)?.set(name, record.id);
    record.name = name;
    const parent = path.split('/').slice(0, -1).join('/');
    const next = parent ? `${parent}/${name}` : name;
    for (const [old, id] of [...state.files]) {
      if (old === path || old.startsWith(`${path}/`)) {
        state.files.delete(old);
        state.files.set(`${next}${old.slice(path.length)}`, id);
      }
    }
  }
  function removeFolder(path) {
    const record = find(path);
    if (!record) return;
    function erase(item) {
      for (const id of state.children.get(item.id)?.values() ?? []) if (state.items.has(id)) erase(state.items.get(id));
      state.children.delete(item.id);
      state.items.delete(item.id);
      for (const [name, id] of state.files) if (id === item.id) state.files.delete(name);
    }
    state.children.get(record.parent)?.delete(record.name);
    erase(record);
  }
  function response(status, body, headers = {}) {
    return new globalThis.Response(body === undefined ? null : typeof body === 'string' ? body : JSON.stringify(body),
      { status, headers: { 'Content-Type': typeof body === 'string' ? 'text/plain' : 'application/json', ...headers } });
  }
  function headers(options) { return new globalThis.Headers(options?.headers || {}); }
  function guard(record, options) {
    const h = headers(options);
    if (h.get('If-None-Match')) return response(400, {});
    if (h.get('If-Match') && h.get('If-Match') !== output(record).eTag) return response(412, {});
    return null;
  }
  function graphItem(path) {
    const match = path.match(/^\/items\/([^/:]+)(.*)$/);
    if (!match) return null;
    const record = state.items.get(decodeURIComponent(match[1]));
    if (!record) return null;
    const raw = match[2] || '';
    if (raw.startsWith('/')) return { record, action: raw.slice(1) };
    const tail = raw.startsWith(':/') ? raw.slice(2) : raw;
    const parts = tail.split(':');
    if (parts[0] === 'children' || parts[0] === 'content' || parts[0] === 'createUploadSession') return { record, action: parts[0] };
    if (tail.startsWith('/')) return { record, action: tail.slice(1) };
    if (tail.includes(':/')) {
      const [name, action] = tail.split(':/');
      return { record, name: decodeURIComponent(name), action };
    }
    if (tail) return { record, name: decodeURIComponent(tail) };
    return { record };
  }
  function resolve(record, name) {
    const parts = name.split('/').filter(Boolean);
    let parent = record;
    for (const [index, part] of parts.entries()) {
      const next = child(parent.id, part);
      if (!next) return { parent, name: part, missing: index < parts.length - 1 };
      parent = next;
    }
    return { parent, name: parts.at(-1), existing: parent !== record ? parent : null };
  }

  async function fetchImpl(url, options = {}) {
    const address = new URL(url);
    const h = headers(options);
    const method = options.method || 'GET';
    state.calls.push({ url: address.href, method, headers: Object.fromEntries(h) });
    if (address.hostname === 'login.microsoftonline.com') {
      const params = new URLSearchParams(options.body);
      if (params.get('grant_type') === 'authorization_code' && (!params.get('code_verifier') || params.get('redirect_uri') !== `${windowObject.location.origin}/`)) return response(400, { error: 'invalid_grant' });
      if (params.get('grant_type') === 'refresh_token' && state.authorize === 'revoke') return response(400, { error: 'invalid_grant' });
      const token = `token-${++state.revision}`;
      state.tokens.push(token);
      return response(200, { access_token: token, refresh_token: 'refresh-token', expires_in: state.expiresIn });
    }
    if (address.hostname === 'fake-my.sharepoint.com' || address.hostname === 'my.microsoftpersonalcontent.com') {
      if (address.pathname.startsWith('/dl/')) {
        const record = state.items.get(address.pathname.split('/')[2]);
        if (state.redirect && address.hostname === 'my.microsoftpersonalcontent.com') {
          if (options.redirect === 'follow') return fetchImpl(`https://fake-my.sharepoint.com${address.pathname}`, { ...options, headers: {} });
          return response(302, undefined, { Location: `https://fake-my.sharepoint.com${address.pathname}` });
        }
        return record ? response(200, record.source) : response(404, {});
      }
    }
    if (address.origin !== origin) return windowObject.originalFetch ? windowObject.originalFetch(url, options) : response(404, {});
    if (state.offline) throw new Error('Offline');
    if (state.fault === 'rate') { state.fault = ''; return response(429, {}, { 'Retry-After': '1' }); }
    if (state.fault === 'full') { state.fault = ''; return response(507, {}); }
    if (state.fault === 'locked') { state.fault = ''; return response(423, {}); }
    if (state.fault === 'unauthorized') { state.fault = ''; return response(401, {}); }
    if (state.fault === 'unauthorized-always') return response(401, {});
    if (h.get('Authorization') === 'Bearer expired') return response(401, {});
    const path = address.pathname.slice(graph.length);
    if (path === '/special/approot') return response(200, output(state.items.get('app-root')));
    if (path === '/root') return response(200, output(state.items.get('drive-root')));
    const found = graphItem(path);
    if (!found) return response(404, {});
    const { record, name, action } = found;
    if (action === 'children') {
      if (method === 'GET') return response(200, { value: [...(state.children.get(record.id) || new Map()).values()].map((id) => output(state.items.get(id))) });
      const body = JSON.parse(options.body);
      if (child(record.id, body.name)) return response(409, {});
      return response(201, output(add(record.id, body.name, Boolean(body.folder))));
    }
    if (action === 'content' && !name) {
      if (method === 'GET') return record ? response(200, record.source) : response(404, {});
      if (method === 'PUT') {
        const invalid = guard(record, options); if (invalid) return invalid;
        if (!record) return response(404, {});
        if (state.fault === 'upload-stop') { state.fault = ''; throw new Error('Upload interrupted'); }
        record.source = String(options.body); record.revision++;
        if (state.fault === 'lost') { state.fault = ''; throw new Error('Acknowledgement lost'); }
        return response(200, output(record));
      }
    }
    if (action === 'createUploadSession') return response(400, {});
    if (name && action === 'content' && method === 'PUT') {
      const target = resolve(record, name);
      if (target.missing) return response(404, {});
      const existing = target.existing;
      const conflict = address.searchParams.get('@microsoft.graph.conflictBehavior');
      if (!existing && conflict !== 'fail' || existing && conflict === 'fail') return response(existing ? 409 : 400, {});
      if (existing && !h.get('If-Match')) return response(400, {});
      const invalid = guard(existing, options); if (invalid) return invalid;
      if (state.fault === 'upload-stop') { state.fault = ''; throw new Error('Upload interrupted'); }
      const file = existing || add(target.parent.id, target.name);
      file.source = String(options.body); file.revision++;
      if (state.fault === 'lost') { state.fault = ''; throw new Error('Acknowledgement lost'); }
      return response(existing ? 200 : 201, output(file));
    }
    if (name) {
      const target = resolve(record, name);
      const next = target.existing;
      if (method === 'DELETE') {
        if (!next) return response(404, {});
        const invalid = guard(next, options); if (invalid) return invalid;
        state.children.get(next.parent)?.delete(next.name); state.items.delete(next.id); state.files.delete(recordPath(next));
        return response(204);
      }
      return next ? response(200, output(next)) : response(404, {});
    }
    if (method === 'DELETE') {
      if (!record) return response(404, {});
      const invalid = guard(record, options); if (invalid) return invalid;
      state.children.get(record.parent)?.delete(record.name); state.items.delete(record.id); state.files.delete(recordPath(record));
      return response(204);
    }
    return record ? response(200, output(record)) : response(404, {});
  }

  if (windowObject.fetch) windowObject.originalFetch = windowObject.fetch.bind(windowObject);
  windowObject.fetch = fetchImpl;
  if (typeof windowObject.open === 'function' || options.browser) {
    windowObject.open = (url) => {
      if (state.blocked) return null;
      const popup = { closed: state.sever, close() { this.closed = true; } };
      let href = url;
      popup.location = {};
      Object.defineProperty(popup.location, 'href', {
        get() { return href; },
        set(value) {
          href = value;
          if (!URL.canParse(value)) return;
          const auth = new URL(value);
          if (auth.hostname !== 'login.microsoftonline.com') return;
          const stateValue = auth.searchParams.get('state');
          if (state.authorize === 'wait') return;
          windowObject.queueMicrotask(() => {
            const data = { type: 'ledgerboard-onedrive-oauth', state: stateValue,
              ...(state.authorize === 'deny' ? { error: 'access_denied' } : { code: 'fixture-code' }) };
            if (state.sever && typeof windowObject.BroadcastChannel === 'function') {
              const channel = new windowObject.BroadcastChannel(data.type); channel.postMessage(data); channel.close();
            } else if (typeof windowObject.dispatchEvent === 'function') {
              windowObject.dispatchEvent(new globalThis.MessageEvent('message', { origin: windowObject.location.origin, data }));
            }
          });
        },
      });
      if (URL.canParse(url) && new URL(url).hostname === 'login.microsoftonline.com') popup.location.href = url;
      return popup;
    };
  }
  const drive = { fetch: fetchImpl, state, put, remove, mkdir, rename, removeFolder,
    files: () => Object.fromEntries([...state.files].map(([path, id]) => [path, state.items.get(id)?.source])),
    offline: (value) => { state.offline = value; },
    fault: (value) => { state.fault = value; },
    authorize: (value) => { state.authorize = value; },
    cut: (value) => { state.sever = value; },
    expire: () => { state.authorize = 'revoke'; },
    touch: (path) => { const record = state.items.get(state.files.get(path)); if (record) record.revision++; },
  };
  windowObject.__projectDrive = drive;
  return drive;
}

module.exports = { install };
