import { idPattern, limits } from './diagram-document.mjs';
import { readDiagram, writeDiagram } from './diagram-codec.mjs';
import { diffDiagrams } from './diagram-diff.mjs';
import { diagramFileName } from './diagram-editor-model.mjs';

export const diagramDriveKind = 'ledgerboard-diagram-version-v1';
const listLimit = 100;
const driveId = /^[A-Za-z0-9_-]{1,128}$/;
const digestPattern = /^[a-f0-9]{64}$/;
const folderMime = 'application/vnd.google-apps.folder';
const driveFileFields = 'id,name,mimeType,appProperties,spaces,ownedByMe,driveId,trashed,version,parents';
// A version is named and typed by the format of its content, so a download opens as what it is.
const fileFormats = Object.freeze([
  Object.freeze({ version: 1, extension: '.ledger.json', mimeType: 'application/json' }),
  Object.freeze({ version: 2, extension: '.ledgerdraw', mimeType: 'application/vnd.ledgerboard.drawing' }),
]);
const fileName = /^[a-zA-Z0-9_-]+(\.ledger\.json|\.ledgerdraw)$/;
const messages = Object.freeze({
  ambiguous: 'Google Drive has not verified the new file. Check for the same version before retrying.',
  busy: 'Wait for the current Google Drive operation.',
  cancelled: 'The Google Drive selection was cancelled. Your local diagram is unchanged.',
  disconnected: 'Connect Google Drive for diagrams first. Local diagram editing is still available.',
  invalid: 'Choose a valid, editable LedgerBoard diagram.',
  folder: 'Choose an existing My Drive folder or create one in Google Drive first.',
  missing: 'The reserved version was not found or is inaccessible. You can retry the same file ID, not create a new version.',
  'not-siblings': 'Choose two different versions of the same diagram.',
  offline: 'Google Drive is unavailable. Your local diagram is unchanged. Try again when online.',
  origin: 'Open the hosted LedgerBoard web app over HTTPS to connect Google Drive.',
  pending: 'Check or retry the pending version before creating another.',
  revoke: 'Disconnected locally. Retry broker revocation when online.',
  scope: 'Google Drive did not grant separate per-file diagram access. Your local diagram is unchanged.',
  unavailable: 'Google Drive diagram versions are unavailable in this build.',
  unverified: 'The Google Drive file could not be verified. Your local diagram is unchanged.',
  'wrong-account': 'Reconnect the original Google Drive account to recover this version.',
  reconnect: 'Reconnect Google Drive for diagrams to continue. Your local diagram is unchanged.',
  error: 'The Google Drive diagram operation failed. Your local diagram is unchanged.',
});

export class DiagramDriveError extends Error {
  constructor(code) {
    super(Object.hasOwn(messages, code) ? messages[code] : messages.error);
    this.code = Object.hasOwn(messages, code) ? code : 'error';
  }
}

function expect(condition, code = 'unverified') {
  if (!condition) throw new DiagramDriveError(code);
}

function parseDiagram(source, code) {
  try {
    const result = readDiagram(source);
    if (result.kind === 'editable') return result.document;
  } catch {
    // Schema diagnostics can include user data; do not retain them in provider errors.
  }
  throw new DiagramDriveError(code);
}

async function digest(source) {
  const hash = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(source));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function validId(id) {
  return typeof id === 'string' && driveId.test(id);
}

function driveMetadata(file) {
  const properties = file?.appProperties;
  return {
    id: file?.id,
    name: file?.name,
    mimeType: file?.mimeType,
    visibility: file?.ownedByMe === true && !file.driveId && file.trashed === false
      && Array.isArray(file.spaces) && file.spaces.includes('drive') ? 'my-drive'
      : file?.ownedByMe === false && !file.driveId && file.trashed === false
        && Array.isArray(file.spaces) && file.spaces.includes('drive') ? 'shared' : null,
    kind: properties?.ledgerboardKind,
    documentId: properties?.diagramId,
    digest: properties?.sha256,
    revision: file?.version,
    parents: file?.parents,
  };
}

// Inject a request executor that owns authentication, timeouts, multipart
// encoding, size-capped UTF-8 reads and typed provider errors.
export function createDiagramDriveTransport(request) {
  function filePath(id) {
    expect(validId(id));
    return `/drive/v3/files/${id}`;
  }
  return Object.freeze({
    async reserveId() {
      const body = await request({ method: 'GET', path: '/drive/v3/files/generateIds',
        query: { count: 1, space: 'drive', type: 'files' } });
      expect(Array.isArray(body?.ids) && body.ids.length === 1 && validId(body.ids[0]));
      return body.ids[0];
    },
    async create({ id, name, mimeType, kind, documentId, digest, source, parents }) {
      expect(validId(id) && kind === diagramDriveKind);
      if (parents) expect(Array.isArray(parents) && parents.length === 1 && validId(parents[0]));
      await request({
        method: 'POST', path: '/upload/drive/v3/files', query: { uploadType: 'multipart', fields: 'id' },
        multipart: {
          metadata: { id, name, mimeType, ...(parents ? { parents } : {}),
            appProperties: { ledgerboardKind: kind, diagramId: documentId, sha256: digest } },
          source,
        },
      });
    },
    async inspect(id) {
      return driveMetadata(await request({ method: 'GET', path: filePath(id), query: { fields: driveFileFields } }));
    },
    async download(id, maxBytes) {
      return request({ method: 'GET', path: filePath(id), query: { alt: 'media' }, maxBytes });
    },
    async list({ limit, folder }) {
      if (folder) expect(validId(folder));
      const body = await request({
        method: 'GET', path: '/drive/v3/files',
        query: {
          spaces: 'drive', corpora: 'user', pageSize: limit, orderBy: 'createdTime desc',
          q: `trashed = false and 'me' in owners${folder ? ` and '${folder}' in parents` : ''} and appProperties has { key='ledgerboardKind' and value='${diagramDriveKind}' }`,
          fields: `files(${driveFileFields}),nextPageToken,incompleteSearch`,
        },
      });
      expect(Array.isArray(body?.files) && body.files.length <= limit);
      return { files: body.files.map(driveMetadata), truncated: Boolean(body.nextPageToken || body.incompleteSearch) };
    },
  });
}

function fileFormat(name) {
  const extension = fileName.exec(name)?.[1];
  return fileFormats.find((format) => format.extension === extension);
}

function metadata(record, id) {
  expect(record && validId(id) && record.id === id && record.kind === diagramDriveKind
    && record.visibility === 'my-drive'
    && typeof record.name === 'string' && record.name.length <= 120 && Boolean(fileFormat(record.name))
    && record.mimeType === fileFormat(record.name).mimeType
    && typeof record.documentId === 'string' && idPattern.test(record.documentId)
    && typeof record.digest === 'string' && digestPattern.test(record.digest)
    && typeof record.revision === 'string' && record.revision.length > 0 && record.revision.length <= 128);
  const { name, documentId, digest, revision } = record;
  return { id, name, documentId, digest, revision };
}

function summary({ id, name, documentId }) {
  return { id, name, documentId };
}

function folderMetadata(record, id) {
  expect(validId(id) && record?.id === id && ['my-drive', 'shared'].includes(record.visibility)
    && record.mimeType === folderMime && typeof record.name === 'string' && record.name.length > 0 && record.name.length <= 120);
  return { id, name: record.name };
}

async function verifiedFile(files, id, expected, ordinary = false) {
  expect(validId(id));
  const record = await files.inspect(id);
  if (ordinary && record?.kind == null) {
    expect(record?.id === id && ['my-drive', 'shared'].includes(record.visibility)
      && ['application/json', 'application/octet-stream'].includes(record.mimeType)
      && typeof record.name === 'string' && /^[^/\\\u0000-\u001f]{1,120}\.ledger\.json$/i.test(record.name)
      && typeof record.revision === 'string' && record.revision.length > 0 && record.revision.length <= 128);
    const source = await files.download(id, limits.bytes);
    const document = parseDiagram(source, 'unverified');
    const after = await files.inspect(id);
    expect(after?.id === id && after.revision === record.revision && after.name === record.name
      && after.visibility === record.visibility && after.mimeType === record.mimeType);
    return { file: { name: record.name, source }, document };
  }
  const before = metadata(record, id);
  if (expected) {
    expect(before.name === expected.name && before.documentId === expected.documentId && before.digest === expected.digest);
    if (expected.parents) expect(Array.isArray(record.parents) && record.parents.length === 1 && record.parents[0] === expected.parents[0]);
  }
  // The transport must bound the UTF-8 read as well as strictly decode it.
  const source = await files.download(id, limits.bytes);
  const document = parseDiagram(source, 'unverified');
  expect(document.id === before.documentId && document.tickets.length === 0
    && document.version === fileFormat(before.name).version
    && source === writeDiagram(document) && await digest(source) === before.digest);
  const after = metadata(await files.inspect(id), id);
  expect(Object.keys(before).every((key) => before[key] === after[key]));
  return { version: summary(after), file: { name: after.name, source }, document };
}

// The broker and its scoped file transport are injected together, never shared
// with board storage.
export function createDiagramDriveHost(broker) {
  let grant;
  let folder;
  let pending;
  let revokeId;
  let operation;
  let disposal;
  let closed = false;

  function status() {
    return {
      available: Boolean(broker) && !closed,
      connected: Boolean(grant),
      folder: folder ?? null,
      pending: Boolean(pending),
      revokePending: Boolean(revokeId),
    };
  }

  function result(payload = {}) {
    return { ok: true, ...status(), ...payload };
  }

  function failure(code) {
    const error = new DiagramDriveError(code);
    return { ok: false, ...status(), code: error.code, message: error.message };
  }

  async function revoke() {
    if (grant) revokeId = grant.revokeId;
    grant = undefined;
    folder = undefined;
    if (!revokeId) return;
    try {
      await broker.revoke(revokeId);
      revokeId = undefined;
    } catch {
      throw new DiagramDriveError('revoke');
    }
  }

  async function verifyPending() {
    const { version } = await verifiedFile(grant.files, pending.file.id, pending.file);
    pending = undefined;
    return result({ version });
  }

  async function createReserved() {
    try {
      await grant.files.create({ ...pending.file });
      return await verifyPending();
    } catch {
      // The write may have reached Drive even if no response or readback did.
      throw new DiagramDriveError('ambiguous');
    }
  }

  async function execute({ type, source, id, otherId }) {
    if (!broker || closed) return failure('unavailable');
    if (type === 'diagramDriveConnect') {
      if (!grant) {
        expect(!revokeId, 'revoke');
        const authorized = await broker.connect();
        if (typeof authorized?.revokeId === 'string' && authorized.revokeId) revokeId = authorized.revokeId;
        if (authorized?.access !== 'per-file' || typeof authorized.account !== 'string'
          || !authorized.account || !authorized.files || !revokeId) {
          await revoke();
          return failure('scope');
        }
        if (typeof authorized.files.request === 'function' && !authorized.files.reserveId) {
          authorized.files = createDiagramDriveTransport(authorized.files.request);
        }
        grant = authorized;
        revokeId = undefined;
      }
      return result();
    }
    if (type === 'diagramDriveDisconnect') {
      await revoke();
      return result();
    }
    expect(grant, 'disconnected');
    switch (type) {
      case 'diagramDrivePickFolder': {
        expect(typeof broker.pick === 'function', 'unavailable');
        const picked = await broker.pick(grant, 'folder');
        if (picked?.cancelled) return failure('cancelled');
        if (picked?.account && picked.account !== grant.account) throw new DiagramDriveError('wrong-account');
        expect(picked && validId(picked.id), 'folder');
        folder = folderMetadata(await grant.files.inspect(picked.id), picked.id);
        return result({ folder });
      }
      case 'diagramDriveOpenPicked': {
        expect(typeof broker.pick === 'function', 'unavailable');
        const picked = await broker.pick(grant, 'file');
        if (picked?.cancelled) return failure('cancelled');
        if (picked?.account && picked.account !== grant.account) throw new DiagramDriveError('wrong-account');
        expect(picked && validId(picked.id), 'invalid');
        const { file } = await verifiedFile(grant.files, picked.id, undefined, true);
        return result({ file });
      }
      case 'diagramDriveCreate': {
        expect(!pending, 'pending');
        const document = parseDiagram(source, 'invalid');
        const canonical = writeDiagram({ ...document, tickets: [] });
        const format = fileFormats.find(({ version }) => version === document.version);
        const id = await grant.files.reserveId();
        expect(validId(id));
        const file = {
          id, kind: diagramDriveKind, visibility: 'my-drive', mimeType: format.mimeType,
          name: diagramFileName(document.title, `-${id.slice(-12)}${format.extension}`),
          documentId: document.id, digest: await digest(canonical), source: canonical,
          ...(folder ? { parents: [folder.id] } : {}),
        };
        pending = { account: grant.account, file };
        return createReserved();
      }
      case 'diagramDriveReconcile':
      case 'diagramDriveRetry':
        expect(pending, 'missing');
        expect(grant.account === pending.account, 'wrong-account');
        try {
          return await verifyPending();
        } catch (error) {
          if (type !== 'diagramDriveRetry' || !(error instanceof DiagramDriveError) || error.code !== 'missing') throw error;
          return createReserved();
        }
      case 'diagramDriveList': {
        const listing = await grant.files.list({ kind: diagramDriveKind, limit: listLimit, ...(folder ? { folder: folder.id } : {}) });
        expect(Array.isArray(listing?.files) && listing.files.length <= listLimit && typeof listing.truncated === 'boolean');
        const versions = listing.files.filter((record) => !folder || (Array.isArray(record?.parents) && record.parents.includes(folder.id)))
          .map((record) => summary(metadata(record, record?.id)));
        expect(new Set(versions.map((version) => version.id)).size === versions.length);
        return result({ versions, truncated: listing.truncated });
      }
      case 'diagramDriveOpen': {
        const { file } = await verifiedFile(grant.files, id);
        return result({ file });
      }
      case 'diagramDriveCompare': {
        expect(id !== otherId, 'not-siblings');
        const first = await verifiedFile(grant.files, id);
        const second = await verifiedFile(grant.files, otherId);
        expect(first.version.documentId === second.version.documentId, 'not-siblings');
        return result({ diff: diffDiagrams(first.document, second.document) });
      }
      default:
        return failure('error');
    }
  }

  async function handle(message) {
    if (message.type === 'diagramDriveStatus') return result();
    if (operation) return failure('busy');
    operation = execute(message);
    try {
      return await operation;
    } catch (error) {
      return failure(error instanceof DiagramDriveError || Object.hasOwn(messages, error?.code) ? error.code : 'error');
    } finally {
      operation = undefined;
    }
  }

  async function close() {
    closed = true;
    if (operation) {
      try {
        await operation;
      } catch {
        // The outstanding request reports its own failure.
      }
    }
    pending = undefined;
    try {
      await revoke();
      return result();
    } catch {
      return failure('revoke');
    }
  }

  return Object.freeze({ handle, dispose: () => (disposal ??= close()) });
}
