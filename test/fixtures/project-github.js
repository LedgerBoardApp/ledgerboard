'use strict';

function install(root, options = {}) {
  const state = {
    head: options.empty ? null : 'a'.repeat(40), counter: 0, files: new Map(Object.entries(options.files || {})),
    snapshots: new Map(), commits: [], calls: [], connections: 0, disconnects: 0, fail: options.fail || null,
    lost: false, signed: options.signed === true, repositories: options.repositories || [{ id: 2, fullName: 'fixture/project', private: true, defaultBranch: 'main', push: true }],
    statusDelay: options.statusDelay || 0, session: options.session === true || options.signed === true, statusCalls: 0, reset: 0,
  };
  if (state.head) state.snapshots.set(state.head, new Map(state.files));
  root.__projectGithub = state;
  const fail = (code, detail) => Object.assign(new Error(code), { code, ...(detail ? { detail } : {}) });
  const hash = (source) => root.LedgerBoardProjectStorage.gitHash(source);
  const folderOf = (path) => {
    const parts = path.split('/');
    if (parts.at(-1) === 'BOARD.md') return parts.slice(0, -1).join('/');
    const index = parts.indexOf('diagrams');
    return index < 0 ? null : parts.slice(0, index).join('/');
  };
  const pathOf = (folder, path) => folder ? `${folder}/${path}` : path;
  const projectFiles = (files, folder) => new Map([...files].filter(([path]) => folder ? path.startsWith(`${folder}/`) : !path.includes('/') || path.startsWith('diagrams/'))
    .map(([path, source]) => [folder ? path.slice(folder.length + 1) : path, source])
    .filter(([path]) => ['BOARD.md', 'KANBAN-CONFIG.md', 'KANBAN-HISTORY.md'].includes(path) || /^diagrams\/.+\.(?:ledgerdraw|ledger\.json|ledgerpack\.json)$/i.test(path)));
  const changed = (files, folder) => new Map(projectFiles(files, folder));
  const advance = () => {
    state.head = String(++state.counter).padStart(40, 'b');
    state.snapshots.set(state.head, new Map(state.files));
    return state.head;
  };
  const revision = async (files) => Promise.all([...files].map(async ([path, source]) => ({ path, revision: await hash(source), modified: '2026-12-25T12:00:00.000Z' })));
  state.external = (path, source) => {
    if (source === null) state.files.delete(path);
    else state.files.set(path, source);
    advance();
  };
  root.__ledgerboardDiagramGithubBroker = {
    installUrl: 'https://github.com/apps/ledgerboard-diagrams/installations/new',
    async connect({ onState } = {}) {
      state.connections++;
      if (state.fail === 'configuration-error') throw fail('configuration-error');
      if (state.fail === 'offline') throw fail('offline');
      if (state.fail === 'cancelled') {
        onState?.({ state: 'waiting', message: 'Waiting for GitHub', cancel: () => {}, retry: () => {} });
        throw fail('cancelled');
      }
      if (state.fail === 'waiting') {
        return new Promise((resolve, reject) => {
          state.finish = () => { state.signed = true; state.session = true; resolve({ login: 'fixture-user' }); };
          state.cancel = () => reject(fail('cancelled'));
          onState?.({ state: 'closed', message: 'The GitHub window closed', cancel: state.cancel, retry: () => { state.retries = (state.retries || 0) + 1; } });
        });
      }
      state.signed = true; state.session = true;
      return { login: 'fixture-user' };
    },
    async status() {
      state.statusCalls++;
      if (state.statusDelay) await new Promise((resolve) => setTimeout(resolve, state.statusDelay));
      if (state.fail === 'reconnect') { state.signed = false; state.session = false; throw fail('reconnect'); }
      if (state.fail === 'invalid-session') { state.signed = false; state.session = false; throw fail('invalid-session'); }
      if (state.fail === 'offline') throw fail('offline');
      return state.signed ? { login: 'fixture-user' } : null;
    },
    hasSession() { return state.session; },
    forget() { state.reset++; state.signed = false; state.session = false; },
    async disconnect() { state.disconnects++; state.signed = false; state.session = false; },
    async repositories() { state.calls.push(['repositories']); return state.repositories; },
    async branches() { state.calls.push(['branches']); return ['main', 'feature/work']; },
    async projectList(repository, branch, folder) {
      state.calls.push(['list', repository, branch, folder]);
      if (state.fail === 'reconnect' || state.fail === 'invalid-session' || state.fail === 'disconnected') throw fail(state.fail);
      if (state.fail === 'offline') throw fail('offline');
      if (state.fail === 'forbidden') throw fail('forbidden');
      if (state.fail === 'updating') throw fail('updating');
      const folders = new Set([...state.files.keys()].map(folderOf).filter((value) => value !== null && (!folder || value === folder || value.startsWith(`${folder}/`))));
      const projects = await Promise.all([...folders].sort().map(async (name) => ({ folder: name, files: await revision(projectFiles(state.files, name)) })));
      const selected = state.repositories.find((item) => item.fullName === repository);
      return { head: state.head, defaultBranch: selected?.defaultBranch || 'main', private: selected?.private !== false, mayWrite: selected?.push !== false, projects };
    },
    async projectRead(repository, commit, folder, paths) {
      state.calls.push(['read', repository, commit, folder, paths]);
      const files = state.snapshots.get(commit) || state.files;
      return { commit, files: await Promise.all(paths.map(async (path) => {
        const full = pathOf(folder, path);
        if (!files.has(full)) return { path, source: null, revision: null };
        const source = files.get(full);
        return { path, source, revision: await hash(source) };
      })) };
    },
    async projectCommit(repository, branch, folder, expectedHead, message, additions = [], deletions = []) {
      state.calls.push(['commit', repository, branch, folder, expectedHead, message, additions, deletions]);
      if (['protected', 'forbidden', 'rate', 'offline', 'updating', 'too-large'].includes(state.fail)) throw fail(state.fail, state.fail === 'protected' ? 'Changes must be made through a pull request.' : null);
      if (['reconnect', 'invalid-session', 'disconnected'].includes(state.fail)) throw fail(state.fail);
      if (expectedHead !== state.head) {
        const old = state.snapshots.get(expectedHead) || new Map();
        const before = changed(old, folder);
        const after = changed(state.files, folder);
        if (before.size !== after.size || [...before].some(([path, source]) => after.get(path) !== source)) {
          throw Object.assign(fail('moved'), { head: state.head, files: Object.fromEntries((await revision(after)).map((item) => [item.path, item.revision])) });
        }
      }
      for (const change of additions) state.files.set(pathOf(folder, change.path), change.source);
      for (const change of deletions) state.files.delete(pathOf(folder, change.path));
      const head = advance();
      state.commits.push({ repository, branch, folder, head, message, additions, deletions });
      if (state.lost) { state.lost = false; throw fail('offline'); }
      return { head, files: Object.fromEntries((await revision(projectFiles(state.files, folder))).map((item) => [item.path, item.revision])) };
    },
  };
}

module.exports = { install };
