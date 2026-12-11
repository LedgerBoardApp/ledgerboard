'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const model = require('../../src/webview/board-model.js');
const storage = require('../../src/webview/storage-contract.js');
const oneDrive = require('../../src/webview/onedrive-storage.js');

const accessToken = process.env.LEDGERBOARD_ONEDRIVE_E2E_ACCESS_TOKEN;
const enabled = process.env.LEDGERBOARD_ONEDRIVE_E2E === '1' && Boolean(accessToken);
const mutationsEnabled = enabled
  && process.env.LEDGERBOARD_ONEDRIVE_E2E_ALLOW_MUTATIONS === '1';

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

test('real OneDrive lifecycle is gated to an explicitly mutable synthetic tenant', {
  skip: mutationsEnabled
    ? false
    : 'Set LEDGERBOARD_ONEDRIVE_E2E=1, LEDGERBOARD_ONEDRIVE_E2E_ACCESS_TOKEN, '
      + 'and LEDGERBOARD_ONEDRIVE_E2E_ALLOW_MUTATIONS=1 for a disposable synthetic tenant.',
}, async () => {
  const auth = {
    configure() {},
    async connect() { return true; },
    async accessToken() { return accessToken; },
    async disconnect() {},
    get configured() { return true; },
  };
  const graph = oneDrive.createGraphTransport({
    storage,
    auth,
    retryAttempts: 1,
  });
  const adapter = oneDrive.createAdapter({
    storage,
    model,
    auth,
    graph,
    initialBundle: oneDrive.createInitialBundle(model),
    archiveBundle: (bundle) => new TextEncoder().encode(JSON.stringify({
      boardSource: bundle.boardSource,
      configSource: bundle.configSource,
      historySource: bundle.historySource,
    })),
  });
  await adapter.connect({
    clientId: '11111111-2222-3333-4444-555555555555',
    create: true,
  });

  let original;
  let restoreRequired = false;
  try {
    try {
      original = await adapter.open();
    } catch (error) {
      if (error.code !== 'missing-bundle-file') throw error;
      await adapter.create();
      original = await adapter.open();
    }
    const withWhitespace = `${original.boardSource}\n`;
    const save = await adapter.save({
      base: original,
      nextBoardSource: withWhitespace,
      nextConfigSource: original.configSource,
      saveBoard: true,
      saveConfig: false,
    });
    restoreRequired = true;
    assert.equal(save.boardSource, withWhitespace);
    assert.equal((await adapter.reload()).boardSource, withWhitespace);

    const exported = await adapter.export();
    assert.ok(exported.bytes.byteLength > 0);

    const restoreStage = await adapter.stageSave({
      base: await adapter.reload(),
      nextBoardSource: original.boardSource,
      nextConfigSource: original.configSource,
      saveBoard: true,
      saveConfig: false,
    });
    await adapter.saveReviewed(restoreStage.operationId);
    restoreRequired = false;
    assert.equal((await adapter.read()).boardSource, original.boardSource);
  } finally {
    try {
      if (original && restoreRequired) {
        const current = await adapter.read();
        const restoreStage = await adapter.stageSave({
          base: current,
          nextBoardSource: original.boardSource,
          nextConfigSource: original.configSource,
          saveBoard: true,
          saveConfig: false,
        });
        await adapter.saveReviewed(restoreStage.operationId);
      }
    } finally {
      await adapter.disconnect();
    }
  }
});
