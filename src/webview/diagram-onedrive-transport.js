'use strict';

const { byteLimit, parseVersionName, VersionError } = require('./diagram-onedrive-versions');

const graph = 'https://graph.microsoft.com';
const appRoot = `${graph}/v1.0/me/drive/special/approot`;
const driveItems = `${graph}/v1.0/me/drive/items`;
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

function checkItem(item) {
  if (!item.file || typeof item.id !== 'string' || !item.id || typeof item.eTag !== 'string'
    || !item.eTag || !Number.isSafeInteger(item.size) || item.size < 1 || item.size > byteLimit) {
    throw new VersionError('OneDrive returned an invalid diagram version.');
  }
  return item;
}

function createOneDriveDiagramTransport({ fetchImpl, getAccessToken, disconnect, signal }) {
  let folderId;

  async function send(url, options = {}, graphRequest = false) {
    signal?.throwIfAborted();
    const headers = { ...options.headers };
    if (graphRequest) {
      const token = await getAccessToken();
      if (!token) throw new VersionError('Reconnect OneDrive diagram versions to continue.');
      headers.Authorization = `Bearer ${token}`;
    }
    return fetchImpl(url, {
      ...options, headers, signal, redirect: 'error', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer',
    });
  }

  async function requireFolder() {
    if (folderId) return folderId;
    const response = await send(appRoot, {}, true);
    if (!response.ok) throw new VersionError('The OneDrive app folder is unavailable. Reconnect and try again.');
    const folder = await response.json();
    if (!folder.folder || typeof folder.id !== 'string' || !/^[\w!-]+$/.test(folder.id)) {
      throw new VersionError('OneDrive did not return a valid app folder.');
    }
    folderId = encodeURIComponent(folder.id);
    return folderId;
  }

  async function list() {
    const children = `${driveItems}/${await requireFolder()}/children`;
    const path = new URL(children).pathname;
    const items = [];
    let url = `${children}?$select=${fields}`;
    let scanned = 0;
    for (let page = 0; url && page < maxPages; page++) {
      const response = await send(url, {}, true);
      if (!response.ok) throw new VersionError('The OneDrive diagram versions could not be listed.');
      const result = await response.json();
      if (!Array.isArray(result.value)) throw new VersionError('OneDrive returned an invalid version listing.');
      scanned += result.value.length;
      if (scanned > maxItems) throw new VersionError('The OneDrive app folder is too large to list safely.');
      for (const item of result.value) {
        if (parseVersionName(item?.name)) items.push(checkItem(item));
      }
      const next = result['@odata.nextLink'];
      url = next == null ? null : urlFor(next, (value) => value.origin === graph && value.pathname === path);
    }
    if (url) throw new VersionError('The OneDrive app folder is too large to list safely.');
    return items;
  }

  async function find(name) {
    const version = versionName(name);
    const url = `${driveItems}/${await requireFolder()}:/${version}?$select=${fields}`;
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

  async function upload(name, bytes) {
    const version = versionName(name);
    if (!(bytes instanceof Uint8Array) || bytes.length < 1 || bytes.length > byteLimit) {
      throw new VersionError('Choose a diagram within the 4 MiB limit.', 'not-started');
    }
    let url;
    try {
      const session = await send(`${driveItems}/${await requireFolder()}:/${version}:/createUploadSession`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ item: { '@microsoft.graph.conflictBehavior': 'fail', name: version } }),
      }, true);
      if (!session.ok) throw new VersionError('The OneDrive upload session was not created.');
      url = directUrl((await session.json()).uploadUrl);
    } catch {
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

  return Object.freeze({ list, find, read, upload, disconnect });
}

module.exports = { createOneDriveDiagramTransport };
