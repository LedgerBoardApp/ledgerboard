import { DiagramDriveError, diagramDriveKind } from '../../src/webview/diagram-drive-versions.mjs';

export function mockDiagramDrive() {
  const files = new Map();
  const events = [];
  let nextId = 0;
  const state = {
    account: 'account-a',
    access: 'per-file',
    offline: false,
    ambiguous: '',
    beforeCreate: null,
    beforeDownload: null,
    picked: '',
    folderVisibility: 'my-drive',
  };
  const folder = { id: 'folder-1', name: 'Projects', mimeType: 'application/vnd.google-apps.folder', visibility: 'my-drive' };
  const existing = { id: 'existing', name: 'existing.ledger.json', mimeType: 'application/json', visibility: 'my-drive', revision: '1' };
  function online() {
    if (state.offline) throw new DiagramDriveError('offline');
  }
  const transport = {
    async reserveId() {
      online();
      return `file-${++nextId}`;
    },
    async create({ source, ...metadata }) {
      online();
      events.push(['create', metadata.id]);
      await state.beforeCreate?.();
      if (files.has(metadata.id)) throw new DiagramDriveError('conflict');
      if (state.ambiguous !== 'before') files.set(metadata.id, { ...metadata, revision: '1', source });
      if (state.ambiguous) throw new DiagramDriveError('offline');
    },
    async inspect(id) {
      online();
      if (id === folder.id) return { ...folder, visibility: state.folderVisibility };
      if (id === existing.id) return { ...existing };
      const file = files.get(id);
      if (!file) throw new DiagramDriveError('missing');
      const metadata = { ...file };
      delete metadata.source;
      return metadata;
    },
    async download(id) {
      online();
      await state.beforeDownload?.(id);
      if (id === existing.id) {
        return JSON.stringify({ version: 1, id: 'existing', title: 'Existing diagram', tickets: [],
          pages: { p1: { name: 'Page 1', objects: {}, order: [] } }, pageOrder: ['p1'] });
      }
      return files.get(id).source;
    },
    async list({ kind, limit, folder }) {
      online();
      const matching = [...files.values()].filter((file) => file.kind === kind
        && (!folder || file.parents?.includes(folder)));
      return {
        files: await Promise.all(matching.slice(0, limit).map((file) => transport.inspect(file.id))),
        truncated: matching.length > limit,
      };
    },
  };
  const broker = {
    async connect() {
      online();
      events.push(['connect']);
      return { access: state.access, account: state.account, revokeId: `grant-${events.length}`, files: transport };
    },
    async pick(grant, kind) {
      online();
      if (state.picked === 'cancel') return { cancelled: true };
      if (kind === 'folder') return { id: folder.id, name: folder.name, account: grant.account };
      return { id: existing.id, name: existing.name, account: grant.account };
    },
    async revoke(id) {
      online();
      events.push(['revoke', id]);
    },
  };
  return { broker, events, files, state, existing, kind: diagramDriveKind };
}
