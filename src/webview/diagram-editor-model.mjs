import { applyTransaction } from './diagram-transaction.mjs';

export function createDiagram({ id, title = 'Untitled diagram' }) {
  const document = {
    version: 2, id, title, tickets: [],
    pages: { p1: { name: 'Page 1', objects: {}, order: [] } },
    pageOrder: ['p1'],
  };
  applyTransaction(document, []);
  return document;
}

export function diagramFileName(title, extension = '.ledgerdraw') {
  const stem = String(title).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  return `${stem || 'diagram'}${extension}`;
}
