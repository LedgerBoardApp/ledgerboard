'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const model = require('../../src/webview/board-model.js');
const storage = require('../../src/webview/storage-contract.js');
const {
  CURRENT_CONFIG,
  EMPTY_BOARD,
  HISTORY,
  LEGACY_CONFIG,
  boardWith,
  card,
} = require('../fixtures/board-fixtures.js');

const AT = '2026-04-03T12:00:00.000Z';

function baseBundle() {
  return {
    boardSource: EMPTY_BOARD,
    configSource: CURRENT_CONFIG,
    historySource: HISTORY,
  };
}

function saveRequest(base, current = base) {
  return {
    current,
    base,
    nextBoardSource: boardWith(card({
      id: 'AO-001',
      title: 'Persist the complete bundle',
    })),
    nextConfigSource: base.configSource,
    saveBoard: true,
    saveConfig: false,
    at: AT,
  };
}

function recoveryFor(base, next, overrides = {}) {
  return {
    adapterId: 'test-adapter',
    base,
    next,
    persistedFiles: ['BOARD.md'],
    failedFile: 'KANBAN-HISTORY.md',
    eventTimestamp: AT,
    ...overrides,
  };
}

test('reports only the declared serializable storage capabilities', () => {
  const descriptor = storage.createDescriptor('test-adapter', {
    directoryPersistence: true,
    externalChangeDetection: true,
    revisions: true,
    undeclaredCapability: true,
  });

  assert.equal(descriptor.adapterId, 'test-adapter');
  assert.deepEqual(descriptor.capabilities, {
    directoryPersistence: true,
    externalChangeDetection: true,
    revisions: true,
    offlineQueueing: false,
    deletion: false,
    multiFileTransactions: false,
  });
  assert.equal('undeclaredCapability' in descriptor.capabilities, false);
  assert.doesNotThrow(() => JSON.parse(JSON.stringify(descriptor)));
  assert.equal(storage.createDescriptor('defaults').capabilities.revisions, false);
  assert.throws(
    () => storage.createDescriptor(''),
    /non-empty strings/,
  );
  assert.throws(
    () => storage.bundleSource(baseBundle(), 'UNKNOWN.md'),
    /Unknown bundle file/,
  );
});

test('rejects a stale complete base before planning a write', () => {
  const base = baseBundle();
  const current = { ...base, configSource: `${base.configSource}\n` };

  assert.throws(
    () => model.planBundleSave(saveRequest(base, current)),
    (error) => {
      assert.equal(error.code, 'stale-bundle');
      assert.match(error.message, /KANBAN-CONFIG\.md changed outside LedgerBoard/);
      assert.match(error.message, /Reload before saving/);
      return true;
    },
  );
});

test('validates the complete next bundle before any file is committed', () => {
  const base = baseBundle();
  const request = saveRequest(base);
  request.nextBoardSource = boardWith(card({
    id: 'AO-001',
    title: 'Invalid provider write',
    area: 'missing-label',
  }));

  assert.throws(
    () => model.planBundleSave(request),
    /Missing label configuration: missing-label/,
  );
});

test('normalizes unsupported operations and invalid contract data', () => {
  const unsupported = new storage.UnsupportedStorageOperationError(
    'test-adapter',
    'export',
  );
  assert.deepEqual(storage.serializeError(unsupported), {
    message: 'test-adapter does not support the "export" storage operation.',
    code: 'unsupported-operation',
    canRetry: false,
    recovery: null,
  });
  assert.deepEqual(storage.serializeError('provider unavailable'), {
    message: 'provider unavailable',
    code: 'storage-error',
    canRetry: false,
    recovery: null,
  });
  assert.equal(storage.serializeError(new Error('read failed')).message, 'read failed');
  assert.throws(() => storage.assertBundle(null, 'Test bundle'), /complete Markdown bundle/);
  assert.throws(
    () => storage.assertBundle({ ...baseBundle(), boardSource: null }, 'Test bundle'),
    /BOARD\.md as a string/,
  );
});

test('rejects incomplete save semantics before planning a bundle', () => {
  const base = baseBundle();
  const noTimestamp = saveRequest(base);
  noTimestamp.at = '';
  assert.throws(
    () => model.planBundleSave(noTimestamp),
    /requires its event timestamp/,
  );

  assert.throws(
    () => model.planBundleSave({
      ...saveRequest(base),
      saveBoard: false,
      duplicateSources: { 'AO-001': 'AO-002' },
    }),
    /Duplicate source metadata requires a board save/,
  );

  assert.throws(
    () => model.planBundleSave({
      ...saveRequest({ ...base, configSource: LEGACY_CONFIG }),
      saveBoard: false,
      saveConfig: true,
      duplicateSources: {},
    }),
    /requires a previewed bundle format migration/,
  );
});

test('plans a configuration-only save through the shared complete-bundle validator', () => {
  const base = baseBundle();
  const config = model.parseConfig(base.configSource);
  config.workspace.boardTitle = 'Adapter-controlled settings';
  const nextConfigSource = model.serializeConfig(base.configSource, config);
  const plan = model.planBundleSave({
    current: base,
    base,
    nextBoardSource: base.boardSource,
    nextConfigSource,
    saveBoard: false,
    saveConfig: true,
    duplicateSources: {},
    at: AT,
  });

  assert.deepEqual(plan.events, []);
  assert.deepEqual(plan.changedFiles, ['KANBAN-CONFIG.md']);
  assert.equal(plan.bundle.boardSource, base.boardSource);
  assert.equal(plan.bundle.configSource, nextConfigSource);
  assert.equal(plan.bundle.historySource, base.historySource);
});

test('resumes a deterministic partial save without rewriting completed files', async () => {
  const base = baseBundle();
  const plan = model.planBundleSave(saveRequest(base));
  const stored = { ...base };
  const writes = [];
  let rejectHistory = true;

  const writeFile = async (fileName, source) => {
    writes.push(fileName);
    if (fileName === 'KANBAN-HISTORY.md' && rejectHistory) {
      rejectHistory = false;
      throw new Error('Provider message with Bearer should-not-escape');
    }
    if (fileName === 'BOARD.md') stored.boardSource = source;
    if (fileName === 'KANBAN-CONFIG.md') stored.configSource = source;
    if (fileName === 'KANBAN-HISTORY.md') stored.historySource = source;
  };

  let recovery;
  try {
    await storage.persistBundleChanges({
      adapterId: 'test-adapter',
      base,
      next: plan.bundle,
      changedFiles: plan.changedFiles,
      eventTimestamp: AT,
      writeFile,
    });
  } catch (error) {
    assert.equal(error.code, 'partial-save');
    assert.deepEqual(error.recovery.persistedFiles, ['BOARD.md']);
    assert.equal(error.recovery.failedFile, 'KANBAN-HISTORY.md');
    assert.deepEqual(error.recovery.base, base);
    assert.deepEqual(error.recovery.next, plan.bundle);
    assert.doesNotMatch(JSON.stringify(storage.serializeError(error)), /should-not-escape/);
    recovery = error.recovery;
  }
  assert.ok(recovery);
  assert.deepEqual(writes, ['BOARD.md', 'KANBAN-HISTORY.md']);
  assert.deepEqual(recovery.persistedFiles, ['BOARD.md']);

  const resumedPlan = model.planBundleSave({
    ...saveRequest(base, stored),
    recovery,
    at: '2026-04-04T00:00:00.000Z',
  });
  await storage.persistBundleChanges({
    adapterId: 'test-adapter',
    base,
    next: resumedPlan.bundle,
    changedFiles: resumedPlan.changedFiles,
    eventTimestamp: recovery.eventTimestamp,
    recovery,
    writeFile,
  });

  assert.deepEqual(writes, ['BOARD.md', 'KANBAN-HISTORY.md', 'KANBAN-HISTORY.md']);
  assert.deepEqual(stored, plan.bundle);
  assert.doesNotThrow(() => model.validateBundleSources(
    stored.boardSource,
    stored.configSource,
    stored.historySource,
  ));
});

test('rejects changed recovery state instead of overwriting an uncertain file', async () => {
  const base = baseBundle();
  const plan = model.planBundleSave(saveRequest(base));
  const recovery = {
    adapterId: 'test-adapter',
    base,
    next: plan.bundle,
    persistedFiles: ['BOARD.md'],
    failedFile: 'KANBAN-HISTORY.md',
    eventTimestamp: AT,
  };
  const external = { ...plan.bundle, historySource: `${base.historySource}\n` };

  assert.throws(
    () => model.planBundleSave({
      ...saveRequest(base, external),
      recovery,
      at: '2026-04-04T00:00:00.000Z',
    }),
    /partial-save recovery state no longer matches/,
  );
});

test('rejects malformed, mismatched, or obsolete partial-save recovery data', async () => {
  const base = baseBundle();
  const plan = model.planBundleSave(saveRequest(base));
  const current = { ...base, boardSource: plan.bundle.boardSource };
  assert.throws(
    () => storage.assertSaveBase(
      current,
      base,
      recoveryFor(base, plan.bundle, { persistedFiles: null }),
    ),
    /must report persisted files/,
  );
  assert.throws(
    () => storage.assertSaveBase(
      current,
      base,
      recoveryFor(base, plan.bundle, { persistedFiles: ['UNKNOWN.md'] }),
    ),
    /unknown file UNKNOWN\.md/,
  );
  assert.throws(
    () => storage.assertSaveBase(
      current,
      base,
      recoveryFor({ ...base, configSource: `${base.configSource}\n` }, plan.bundle),
    ),
    /partial-save recovery state no longer matches/,
  );

  const writeFile = async () => undefined;
  await assert.rejects(
    storage.persistBundleChanges({
      adapterId: 'other-adapter',
      base,
      next: plan.bundle,
      changedFiles: plan.changedFiles,
      eventTimestamp: AT,
      recovery: recoveryFor(base, plan.bundle),
      writeFile,
    }),
    /partial-save recovery state no longer matches/,
  );
  await assert.rejects(
    storage.persistBundleChanges({
      adapterId: 'test-adapter',
      base,
      next: plan.bundle,
      changedFiles: plan.changedFiles,
      eventTimestamp: '2026-04-04T00:00:00.000Z',
      recovery: recoveryFor(base, plan.bundle),
      writeFile,
    }),
    /partial-save recovery state no longer matches/,
  );
  await assert.rejects(
    storage.persistBundleChanges({
      adapterId: 'test-adapter',
      base,
      next: plan.bundle,
      changedFiles: plan.changedFiles,
      eventTimestamp: AT,
      recovery: recoveryFor(base, {
        ...plan.bundle,
        historySource: `${plan.bundle.historySource}\n`,
      }),
      writeFile,
    }),
    /partial-save recovery state no longer matches/,
  );
});

test('reports a first-file failure as an incomplete save with no completed files', async () => {
  const base = baseBundle();
  const plan = model.planBundleSave(saveRequest(base));
  await assert.rejects(
    storage.persistBundleChanges({
      adapterId: 'test-adapter',
      base,
      next: plan.bundle,
      changedFiles: plan.changedFiles,
      eventTimestamp: AT,
      writeFile: async () => {
        throw new Error('write failed');
      },
    }),
    (error) => {
      assert.deepEqual(error.recovery.persistedFiles, []);
      assert.match(error.message, /Persisted files: none/);
      return error.code === 'partial-save';
    },
  );
});
