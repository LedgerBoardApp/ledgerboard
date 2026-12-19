'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { checkoutDiagram } = require('../fixtures/diagram-fixtures');
const { createOneDriveDiagramSession } = require('../../src/webview/diagram-onedrive-versions');
const { createOneDriveDiagramTransport } = require('../../src/webview/diagram-onedrive-transport');
const { driveRequest } = require('../../src/webview/diagram-drive-auth');

const oneDriveToken = process.env.LEDGERBOARD_ONEDRIVE_E2E_ACCESS_TOKEN;
const googleToken = process.env.LEDGERBOARD_GOOGLE_DRIVE_E2E_ACCESS_TOKEN;

test('real OneDrive diagram save and reopen is gated to a synthetic tenant', {
  skip: process.env.LEDGERBOARD_ONEDRIVE_DIAGRAM_E2E === '1' && Boolean(oneDriveToken)
    ? false : 'Set LEDGERBOARD_ONEDRIVE_DIAGRAM_E2E=1 and LEDGERBOARD_ONEDRIVE_E2E_ACCESS_TOKEN for a synthetic tenant.',
}, async () => {
  const { readDiagram, writeDiagram } = await import('../../src/webview/diagram-document.mjs');
  const transport = createOneDriveDiagramTransport({ getAccessToken: async () => oneDriveToken, disconnect: async () => {} });
  const session = createOneDriveDiagramSession({ readDiagram, connect: async () => transport });
  await session.request({ type: 'diagramOneDriveConnect' });
  assert.equal((await session.request({ type: 'diagramOneDriveFolder', path: 'LedgerBoard-smoke', create: true })).ok, true);
  const source = writeDiagram({ ...checkoutDiagram(), tickets: [] });
  const saved = await session.request({ type: 'diagramOneDriveSave', source });
  assert.equal(saved.ok, true, saved.message);
  assert.equal((await session.request({ type: 'diagramOneDriveOpen', version: saved.version })).source, source);
  assert.ok((await session.request({ type: 'diagramOneDriveList' })).versions.some(({ name }) => name === saved.version));
  await session.dispose();
});

test('real Google Drive diagram save and reopen is gated to a synthetic account', {
  skip: process.env.LEDGERBOARD_GOOGLE_DRIVE_DIAGRAM_E2E === '1' && Boolean(googleToken)
    ? false : 'Set LEDGERBOARD_GOOGLE_DRIVE_DIAGRAM_E2E=1 and LEDGERBOARD_GOOGLE_DRIVE_E2E_ACCESS_TOKEN for a synthetic account.',
}, async () => {
  const { createDiagramDriveTransport, createDiagramDriveHost } = await import('../../src/webview/diagram-drive-versions.mjs');
  const files = createDiagramDriveTransport((request) => driveRequest(request, async () => googleToken));
  const broker = { connect: async () => ({ access: 'per-file', account: 'synthetic', revokeId: 'synthetic', files }),
    revoke: async () => {} };
  const host = createDiagramDriveHost(broker);
  await host.handle({ type: 'diagramDriveConnect' });
  const source = JSON.stringify({ ...checkoutDiagram(), tickets: [] });
  const saved = await host.handle({ type: 'diagramDriveCreate', source });
  assert.equal(saved.ok, true, saved.message);
  assert.equal((await host.handle({ type: 'diagramDriveOpen', id: saved.version.id })).ok, true);
  assert.ok((await host.handle({ type: 'diagramDriveList' })).versions.some(({ id }) => id === saved.version.id));
  await host.dispose();
});
