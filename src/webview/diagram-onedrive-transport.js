(function defineDiagramOneDriveTransport(root, factory) {
  'use strict';
  const api = factory(typeof module === 'object' && module.exports
    ? require('./diagram-onedrive-versions') : root.LedgerBoardDiagramOneDrive);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.LedgerBoardDiagramOneDriveTransport = api;
})(globalThis, function createDiagramOneDriveTransportModule({ byteLimit, parseVersionName, VersionError, folderPath }) {
const graph = 'https://graph.microsoft.com';
const appRoot = `${graph}/v1.0/me/drive/special/approot`;
const driveItems = `${graph}/v1.0/me/drive/items`;
const driveRoot = `${graph}/v1.0/me/drive/root`;
const fields = 'id,name,eTag,createdDateTime,size,file,@microsoft.graph.downloadUrl';
const maxPages = 20;
const maxItems = 2000;

function urlFor(value, predicate) {
  const url = URL.parse(value ?? '');
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port || url.hash || !predicate(url)) {
    throw new VersionError('OneDrive returned an unexpected endpoint.');
  }
  return url.href;
}

function directUrl(value) {
  return urlFor(value, ({ hostname }) => /\.(?:1drv\.com|sharepoint\.com)$/.test(hostname));
}

function versionName(value) {
  if (!parseVersionName(value)) throw new VersionError('Invalid OneDrive diagram version name.');
  return value;
}

function itemName(value) {
  if (parseVersionName(value)) return value;
  if (typeof value !== 'string' || value.length > 120 || !/^[^/\\\u0000-\u001f]+\.(?:ledgerdraw|ledger\.json)$/i.test(value)
    || /[<>:"|?*#%]/.test(value)) throw new VersionError('Choose a .ledgerdraw or .ledger.json file in this folder.');
  return value;
}

function checkItem(item) {
  if (!item?.file || typeof item.id !== 'string' || !item.id || typeof item.eTag !== 'string'
    || !item.eTag || !Number.isSafeInteger(item.size) || item.size < 1 || item.size > byteLimit) {
    throw new VersionError('OneDrive returned an invalid diagram version.');
  }
  return item;
}

function createOneDriveDiagramTransport({ fetchImpl = globalThis.fetch, getAccessToken, disconnect, signal, mode = 'app-folder' }) {
  let folderId;
  const folderIds = new Map();

  async function send(url, options = {}, graphRequest = false) {
    signal?.throwIfAborted();
    const headers = { ...options.headers };
    if (graphRequest) {
      const token = await getAccessToken();
      if (!token) throw new VersionError('Reconnect OneDrive diagram versions to continue.');
      headers.Authorization = `Bearer ${token}`;
    }
    return fetchImpl(url, {
      method: 'GET', ...options, headers, signal, redirect: 'error', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer',
    });
  }

  async function requireFolder() {
    if (folderId) return folderId;
    const response = await send(mode === 'my-drive' ? driveRoot : appRoot, {}, true);
    if (!response.ok) throw new VersionError('The OneDrive app folder is unavailable. Reconnect and try again.');
    const folder = await response.json();
    if (!folder.folder || typeof folder.id !== 'string' || !/^[\w!-]+$/.test(folder.id)) {
      throw new VersionError('OneDrive did not return a valid app folder.');
    }
    folderId = encodeURIComponent(folder.id);
    return folderId;
  }

  async function folder(path, create = false) {
    path = folderPath(path);
    if (!path) return null;
    if (folderIds.has(path) && !create) return folderIds.get(path);
    let parent = await requireFolder();
    let prefix = '';
    for (const part of path.split('/')) {
      prefix = prefix ? `${prefix}/${part}` : part;
      const known = folderIds.get(prefix);
      if (known) {
        parent = known.id;
        continue;
      }
      const address = `${driveItems}/${parent}:/${encodeURIComponent(part)}?$select=id,name,folder`;
      let response = await send(address, {}, true);
      if (response.status === 404 && create) {
        const creation = await send(`${driveItems}/${parent}/children`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: part, folder: {}, '@microsoft.graph.conflictBehavior': 'fail' }),
        }, true);
        if (creation.status === 409) response = await send(address, {}, true);
        else if (creation.ok) response = creation;
        else throw new VersionError('The OneDrive folder could not be created.');
      } else if (response.status === 404) return null;
      if (!response.ok) throw new VersionError('The OneDrive folder could not be checked.');
      const item = await response.json();
      if (!item.folder || typeof item.id !== 'string' || !/^[\w!-]+$/.test(item.id) || item.name !== part) {
        throw new VersionError('The selected OneDrive path is not a folder.');
      }
      parent = encodeURIComponent(item.id);
      folderIds.set(prefix, { id: parent, name: item.name });
    }
    return folderIds.get(path);
  }

  async function target(path) {
    if (!path) return requireFolder();
    const selected = await folder(path);
    if (!selected) throw new VersionError('The selected OneDrive folder is no longer available.', 'folder');
    return selected.id;
  }

  async function children(path, selection) {
    const children = `${driveItems}/${await target(path)}/children`;
    const pathname = new URL(children).pathname;
    const items = [];
    let url = `${children}?$select=${selection}`;
    let scanned = 0;
    for (let page = 0; url && page < maxPages; page++) {
      const response = await send(url, {}, true);
      if (!response.ok) throw new VersionError('The OneDrive diagram versions could not be listed.');
      const result = await response.json();
      if (!Array.isArray(result.value)) throw new VersionError('OneDrive returned an invalid version listing.');
      scanned += result.value.length;
      if (scanned > maxItems) throw new VersionError('The OneDrive app folder is too large to list safely.');
      items.push(...result.value);
      const next = result['@odata.nextLink'];
      url = next == null ? null : urlFor(next, (value) => value.origin === graph && value.pathname === pathname);
    }
    if (url) throw new VersionError('The OneDrive app folder is too large to list safely.');
    return items;
  }

  async function list(path = '') {
    return (await children(path, fields)).filter((item) => item?.file
      && (parseVersionName(item.name) || /\.(?:ledgerdraw|ledger\.json)$/i.test(item.name ?? ''))).map(checkItem);
  }

  async function folders(path = '') {
    return (await children(path, 'id,name,folder')).filter((item) => item?.folder && typeof item.id === 'string'
      && item.id && typeof item.name === 'string' && item.name.length <= 120 && item.name.trim() === item.name
      && !['.', '..'].includes(item.name) && !/[\\<>:"|?*#%\u0000-\u001f/]/.test(item.name))
      .map(({ id, name }) => ({ id, name }));
  }

  async function find(name, path = '') {
    const item = itemName(name);
    const url = `${driveItems}/${await target(path)}:/${encodeURIComponent(item)}?$select=${fields}`;
    const response = await send(url, {}, true);
    if (response.status === 404) return null;
    if (!response.ok) throw new VersionError('The OneDrive version could not be checked.');
    return checkItem(await response.json());
  }

  async function read(item) {
    checkItem(item);
    const response = await send(directUrl(item['@microsoft.graph.downloadUrl']));
    if (!response.ok || !response.body) throw new VersionError('The OneDrive version could not be downloaded.');
    const reader = response.body.getReader();
    const bytes = new Uint8Array(item.size);
    let offset = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (offset + value.length > bytes.length) {
          await reader.cancel();
          throw new VersionError('The downloaded OneDrive version exceeded its reported size.');
        }
        bytes.set(value, offset);
        offset += value.length;
      }
    } finally {
      reader.releaseLock();
    }
    if (offset !== bytes.length) throw new VersionError('The downloaded OneDrive version did not match its reported size.');
    return bytes;
  }

  async function upload(name, bytes, path = '') {
    const version = versionName(name);
    if (!(bytes instanceof Uint8Array) || bytes.length < 1 || bytes.length > byteLimit) {
      throw new VersionError('Choose a diagram within the 4 MiB limit.', 'not-started');
    }
    let url;
    try {
      const session = await send(`${driveItems}/${await target(path)}:/${version}:/createUploadSession`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ item: { '@microsoft.graph.conflictBehavior': 'fail', name: version } }),
      }, true);
      if (session.status === 409 || session.status === 412) {
        throw new VersionError('That OneDrive version name is already in use. No version was replaced.', 'conflict');
      }
      if (!session.ok) throw new VersionError('The OneDrive upload session was not created.');
      url = directUrl((await session.json()).uploadUrl);
    } catch (error) {
      if (error instanceof VersionError && error.code === 'conflict') throw error;
      throw new VersionError('OneDrive did not start the upload. No diagram bytes were sent.', 'not-started');
    }
    // The entire diagram fits in one final fragment; an interrupted PUT is never replayed.
    const response = await send(url, {
      method: 'PUT',
      headers: { 'Content-Range': `bytes 0-${bytes.length - 1}/${bytes.length}`, 'Content-Type': 'application/octet-stream' },
      body: bytes,
    });
    if (response.status === 409 || response.status === 412) {
      throw new VersionError('That OneDrive version name is already in use. No version was replaced.', 'conflict');
    }
    if (response.status !== 201 && response.status !== 200) {
      throw new VersionError('OneDrive did not confirm the upload.', 'pending');
    }
  }

  return Object.freeze({ list, folders, find, read, upload, folder, disconnect });
}

return Object.freeze({ createOneDriveDiagramTransport });
});
