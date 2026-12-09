'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const model = require('../../src/webview/board-model.js');
const storage = require('../../src/webview/storage-contract.js');
const googleDrive = require('../../src/webview/google-drive-storage.js');

const accessToken = process.env.LEDGERBOARD_GOOGLE_DRIVE_E2E_ACCESS_TOKEN;
const enabled = process.env.LEDGERBOARD_GOOGLE_DRIVE_E2E === '1' && Boolean(accessToken);

test('real Google Drive app-data read is gated to a synthetic test account', {
  skip: enabled
    ? false
    : 'Set LEDGERBOARD_GOOGLE_DRIVE_E2E=1 and LEDGERBOARD_GOOGLE_DRIVE_E2E_ACCESS_TOKEN for a synthetic test account.',
}, async () => {
  const graph = googleDrive.createDriveTransport({
    storage,
    auth: { accessToken: async () => accessToken },
    retryAttempts: 1,
  });
  const snapshot = await graph.read();

  model.validateBundleSources(
    snapshot.boardSource,
    snapshot.configSource,
    snapshot.historySource,
  );
  assert.deepEqual(
    Object.keys(snapshot.revision.files).sort(),
    [...googleDrive.FILE_NAMES].sort(),
  );
  assert.ok(googleDrive.FILE_NAMES.every((fileName) =>
    typeof snapshot.revision.files[fileName] === 'string'
    && snapshot.revision.files[fileName].length > 0));
});
