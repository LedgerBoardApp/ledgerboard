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
  };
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
      const file = files.get(id);
      if (!file) throw new DiagramDriveError('missing');
      const metadata = { ...file };
      delete metadata.source;
      return metadata;
    },
    async download(id) {
      online();
      await state.beforeDownload?.(id);
      return files.get(id).source;
    },
    async list({ kind, limit }) {
      online();
      const matching = [...files.values()].filter((file) => file.kind === kind);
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
    async revoke(id) {
      online();
      events.push(['revoke', id]);
    },
  };
  return { broker, events, files, state, kind: diagramDriveKind };
}
