import { readDiagram, writeDiagram } from './diagram-codec.mjs';
import { diagramFileName } from './diagram-editor-model.mjs';

const messages = Object.freeze({
  unavailable: 'GitHub diagram storage is unavailable in this build.',
  'configuration-error': 'GitHub sign-in is not configured yet. The site owner must set the broker client secret.',
  disconnected: 'Connect GitHub for diagrams first. Local editing is still available.',
  reconnect: 'Reconnect GitHub to continue. Your local diagram is unchanged.',
  cancelled: 'GitHub authorization was cancelled. Your local diagram is unchanged.',
  forbidden: 'GitHub access was not granted. Install LedgerBoard Diagrams on the selected repository and try again.',
  exists: 'A GitHub file already exists at that path. It was not replaced.',
  conflict: 'The GitHub file changed. Refresh and choose again before saving.',
  'invalid-diagram': 'Choose a valid, editable LedgerBoard diagram.',
  'invalid-file': 'Choose a .ledgerdraw or .ledger.json file.',
  'invalid-repository': 'Choose an installed GitHub repository.',
  'invalid-path': 'Choose a valid GitHub folder.',
  'invalid-branch': 'Choose a valid GitHub branch.',
  'invalid-revision': 'The GitHub file revision is invalid. Refresh and choose again.',
  missing: 'That GitHub file no longer exists. Refresh and choose again.',
  'missing-board': 'This GitHub folder does not contain a complete LedgerBoard board.',
  'invalid-board': 'Choose a complete, valid LedgerBoard board bundle.',
  offline: 'GitHub is unavailable. Your local diagram is unchanged. Try again when online.',
  'revoke-failed': 'Disconnected locally. GitHub revocation could not be confirmed; retry when online.',
  error: 'The GitHub diagram operation failed. Your local diagram is unchanged.',
});

export class DiagramGithubError extends Error {
  constructor(code, sha, revisions, missing) {
    super(Object.hasOwn(messages, code) ? messages[code] : messages.error);
    this.code = Object.hasOwn(messages, code) ? code : 'error';
    if (typeof sha === 'string') this.sha = sha;
    if (revisions) this.revisions = revisions;
    if (missing) this.missing = missing;
  }
}

function diagram(source) {
  try {
    const parsed = typeof source === 'string' && readDiagram(source);
    if (parsed?.kind === 'editable') return parsed.document;
  } catch {
    // Parser messages may include diagram content.
  }
  throw new DiagramGithubError('invalid-diagram');
}

function filename(value, document) {
  if (value === undefined || value === '') return diagramFileName(document.title, document.version === 1 ? '.ledger.json' : '.ledgerdraw');
  if (typeof value !== 'string' || !/^[^/\\\u0000-\u001f]{1,120}\.(?:ledgerdraw|ledger\.json)$/i.test(value)) {
    throw new DiagramGithubError('invalid-file');
  }
  if ((/\.ledgerdraw$/i.test(value) && document.version !== 2) || (/\.ledger\.json$/i.test(value) && document.version !== 1)) {
    throw new DiagramGithubError('invalid-file');
  }
  return value;
}

export function createDiagramGithubHost(broker) {
  let connected = false;
  let login = null;
  let disposed = false;
  let busy = false;
  let revokePending = false;
  const available = Boolean(broker);

  function state() {
    return { available: available && !disposed, connected, login, revokePending };
  }

  function failure(error) {
    const safe = error instanceof DiagramGithubError ? error : new DiagramGithubError(error?.code, error?.sha, error?.revisions, error?.missing);
    return { ok: false, ...state(), code: safe.code, message: safe.message, ...(safe.sha ? { sha: safe.sha } : {}),
      ...(safe.revisions ? { revisions: safe.revisions } : {}), ...(safe.missing ? { missing: safe.missing } : {}) };
  }

  async function disconnect() {
    if (connected || revokePending) {
      try { await broker.disconnect(); }
      catch { revokePending = true; connected = false; login = null; throw new DiagramGithubError('revoke-failed'); }
    }
    revokePending = connected = false;
    login = null;
  }

  async function handle(message) {
    if (message.type === 'diagramGithubStatus') return { ok: true, ...state() };
    if (!available || disposed) return failure(new DiagramGithubError('unavailable'));
    if (busy) return failure(new DiagramGithubError('error'));
    busy = true;
    try {
      if (message.type === 'diagramGithubConnect') {
        if (revokePending) await disconnect();
        if (connected) return { ok: true, ...state() };
        const result = await broker.connect();
        if (typeof result?.login !== 'string' || !result.login) throw new DiagramGithubError('reconnect');
        connected = true;
        login = result.login;
        return { ok: true, ...state() };
      }
      if (message.type === 'diagramGithubDisconnect') {
        await disconnect();
        return { ok: true, ...state() };
      }
      if (!connected) throw new DiagramGithubError('disconnected');
      if (message.type === 'diagramGithubRepositories') return { ok: true, ...state(), repositories: await broker.repositories() };
      if (message.type === 'diagramGithubBranches') return { ok: true, ...state(), branches: await broker.branches(message.repository) };
      if (message.type === 'diagramGithubContents') return { ok: true, ...state(), entries: await broker.contents(message.repository, message.path ?? '', message.branch) };
      if (message.type === 'diagramGithubRead') {
        const file = await broker.read(message.repository, message.path, message.branch);
        if (typeof file?.name !== 'string' || typeof file.source !== 'string') throw new DiagramGithubError('invalid-file');
        const document = diagram(file.source);
        filename(file.name, document);
        return { ok: true, ...state(), file: { name: file.name, source: file.source } };
      }
      if (message.type === 'diagramGithubSave') {
        const document = diagram(message.source);
        const name = filename(message.name, document);
        const source = writeDiagram({ ...document, tickets: [] });
        const result = await broker.save(message.repository, message.path ?? '', name, message.branch, source, message.expectedSha);
        if (typeof result?.sha !== 'string' || !result.sha) throw new DiagramGithubError('error');
        return { ok: true, ...state(), name, path: result.path, sha: result.sha };
      }
      if (message.type === 'diagramGithubBoardRead') {
        const result = await broker.boardRead(message.repository, message.path ?? '', message.branch);
        if (!result?.bundle || !['boardSource', 'configSource', 'historySource'].every((key) => typeof result.bundle[key] === 'string')) {
          throw new DiagramGithubError('invalid-board');
        }
        return { ok: true, ...state(), bundle: result.bundle, revisions: result.revisions };
      }
      if (message.type === 'diagramGithubBoardSave') {
        if (!message.bundle || !['boardSource', 'configSource', 'historySource'].every((key) => typeof message.bundle[key] === 'string')) {
          throw new DiagramGithubError('invalid-board');
        }
        return { ok: true, ...state(), ...await broker.boardSave(message.repository, message.path ?? '', message.branch, message.bundle, message.expected) };
      }
      throw new DiagramGithubError('error');
    } catch (error) {
      return failure(error);
    } finally { busy = false; }
  }

  async function dispose() {
    disposed = true;
    if (connected) await disconnect();
  }

  return Object.freeze({ handle, dispose });
}
