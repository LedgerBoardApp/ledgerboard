'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const model = require('../../src/webview/board-model.js');
const storage = require('../../src/webview/storage-contract.js');
const oneDrive = require('../../src/webview/onedrive-storage.js');

const accessToken = process.env.LEDGERBOARD_ONEDRIVE_E2E_ACCESS_TOKEN;
const enabled = process.env.LEDGERBOARD_ONEDRIVE_E2E === '1' && Boolean(accessToken);

test('real OneDrive Graph app-folder read is gated to a synthetic tenant', {
  skip: enabled
    ? false
    : 'Set LEDGERBOARD_ONEDRIVE_E2E=1 and LEDGERBOARD_ONEDRIVE_E2E_ACCESS_TOKEN for a synthetic tenant.',
}, async () => {
  const graph = oneDrive.createGraphTransport({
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
    [...oneDrive.FILE_NAMES].sort(),
  );
  assert.ok(oneDrive.FILE_NAMES.every((fileName) =>
    typeof snapshot.revision.files[fileName] === 'string'
    && snapshot.revision.files[fileName].length > 0));
});
