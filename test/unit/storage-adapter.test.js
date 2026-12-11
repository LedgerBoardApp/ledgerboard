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

test('rejects a changed complete-bundle revision before planning a write', () => {
  const base = {
    ...baseBundle(),
    revision: { aggregate: 'revision-1' },
  };
  const current = {
    ...base,
    revision: { aggregate: 'revision-2' },
  };

  assert.throws(
    () => model.planBundleSave(saveRequest(base, current)),
    (error) => {
      assert.equal(error.code, 'stale-bundle');
      assert.match(error.message, /complete base bundle is stale/);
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
    message: 'The storage operation failed. Reload the bundle and try again.',
    code: 'storage-error',
    canRetry: false,
    recovery: null,
  });
  const providerError = storage.serializeError(new Error('Provider rejected Bearer should-not-escape'));
  assert.equal(
    providerError.message,
    'The storage operation failed. Reload the bundle and try again.',
  );
  assert.doesNotMatch(JSON.stringify(providerError), /should-not-escape/);
  assert.throws(() => storage.assertBundle(null, 'Test bundle'), /complete Markdown bundle/);
  assert.throws(
    () => storage.assertBundle({ ...baseBundle(), boardSource: null }, 'Test bundle'),
    /BOARD\.md as a string/,
  );
});

test('serializes revision, ambiguity, and disconnect recovery state', () => {
  const base = {
    ...baseBundle(),
    revision: {
      aggregate: 'aggregate-1',
      files: {
        'BOARD.md': 'board-1',
        'KANBAN-CONFIG.md': 'config-1',
        'KANBAN-HISTORY.md': 'history-1',
      },
    },
  };
  const next = { ...base, boardSource: boardWith(card({ id: 'AO-001' })) };
  const partial = new storage.PartialSaveError({
    adapterId: 'test-adapter',
    base,
    next,
    persistedFiles: ['BOARD.md', 'KANBAN-CONFIG.md'],
    failedFile: 'KANBAN-HISTORY.md',
    eventTimestamp: AT,
  });
  assert.equal(partial.recovery.expected.revision, undefined);
  assert.equal(partial.recovery.canRetry, true);

  const ambiguous = new storage.AmbiguousSaveError({
    adapterId: 'test-adapter',
    base,
    next,
    persistedFiles: ['BOARD.md'],
    failedFile: 'KANBAN-HISTORY.md',
    eventTimestamp: AT,
    expected: partial.recovery.expected,
    observed: next,
    observationUnavailable: true,
  });
  assert.throws(
    () => storage.assertSaveBase(partial.recovery.expected, base, ambiguous.recovery),
    /automatic retry is unavailable/,
  );

  const disconnected = new storage.DisconnectedStorageError('test-adapter', 'read');
  assert.equal(disconnected.code, 'storage-disconnected');
  assert.match(disconnected.message, /no longer connected/);
});

test('rejects changed file revisions and recovery snapshots', () => {
  const base = {
    ...baseBundle(),
    revision: { files: { 'BOARD.md': 'board-1' } },
  };
  assert.throws(
    () => storage.assertSaveBase({
      ...base,
      revision: { files: { 'BOARD.md': 'board-2' } },
    }, base),
    /complete base bundle is stale/,
  );

  const next = { ...baseBundle(), boardSource: boardWith(card({ id: 'AO-001' })) };
  const current = { ...baseBundle(), boardSource: next.boardSource };
  const recovery = {
    adapterId: 'test-adapter',
    base: baseBundle(),
    next,
    persistedFiles: ['BOARD.md'],
    failedFile: 'KANBAN-HISTORY.md',
    eventTimestamp: AT,
    expected: { ...current, revision: { aggregate: 'expected' } },
    ambiguous: false,
    canRetry: true,
  };
  assert.throws(
    () => storage.assertSaveBase(current, recovery.base, recovery),
    /partial-save recovery state no longer matches/,
  );
});

test('accepts matching revision tokens and classifies revision-only changes', async () => {
  const aggregate = {
    ...baseBundle(),
    revision: { aggregate: 'aggregate-1' },
  };
  assert.doesNotThrow(() => storage.assertSaveBase(
    { ...aggregate, revision: { aggregate: 'aggregate-1' } },
    aggregate,
  ));
  const perFile = {
    ...baseBundle(),
    revision: { files: { 'KANBAN-CONFIG.md': 'config-1' } },
  };
  assert.doesNotThrow(() => storage.assertSaveBase(
    { ...perFile, revision: { files: { 'KANBAN-CONFIG.md': 'config-1' } } },
    perFile,
  ));

  const observed = { ...baseBundle(), revision: { aggregate: 'aggregate-1' } };
  let readCount = 0;
  await assert.rejects(
    storage.persistBundleChanges({
      adapterId: 'test-adapter',
      base: baseBundle(),
      next: model.planBundleSave(saveRequest(baseBundle())).bundle,
      changedFiles: ['BOARD.md', 'KANBAN-HISTORY.md'],
      eventTimestamp: AT,
      read: async () => {
        readCount += 1;
        return readCount === 1
          ? observed
          : { ...observed, revision: { aggregate: 'aggregate-2' } };
      },
      writeFile: async () => undefined,
    }),
    (error) => error.code === 'stale-bundle' && error.canRetry === false,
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

test('persists a configuration-only save through the same verified write path', async () => {
  const base = baseBundle();
  const config = model.parseConfig(base.configSource);
  config.workspace.boardTitle = 'Verified config save';
  const nextConfigSource = model.serializeConfig(base.configSource, config);
  const plan = model.planBundleSave({
    current: base,
    base,
    nextBoardSource: base.boardSource,
    nextConfigSource,
    saveBoard: false,
    saveConfig: true,
    at: AT,
  });
  const stored = { ...base };

  const persisted = await storage.persistBundleChanges({
    adapterId: 'test-adapter',
    base,
    next: plan.bundle,
    changedFiles: plan.changedFiles,
    eventTimestamp: AT,
    read: async () => ({ ...stored }),
    writeFile: async (fileName, source) => {
      assert.equal(fileName, 'KANBAN-CONFIG.md');
      stored.configSource = source;
    },
  });

  assert.deepEqual(persisted, ['KANBAN-CONFIG.md']);
  assert.deepEqual(stored, plan.bundle);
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
      read: async () => ({ ...stored }),
      writeFile,
    });
  } catch (error) {
    assert.equal(error.code, 'partial-save');
    assert.deepEqual(error.recovery.persistedFiles, ['BOARD.md']);
    assert.equal(error.recovery.failedFile, 'KANBAN-HISTORY.md');
    assert.deepEqual(error.recovery.base, base);
    assert.deepEqual(error.recovery.next, plan.bundle);
    assert.deepEqual(error.recovery.expected, stored);
    assert.equal(error.recovery.ambiguous, false);
    assert.equal(error.recovery.canRetry, true);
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
    read: async () => ({ ...stored }),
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
      read: async () => ({ ...current }),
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
      read: async () => ({ ...current }),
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
      read: async () => ({ ...current }),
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
      read: async () => ({ ...base }),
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

test('verifies an acknowledged write after the provider rejects the response', async () => {
  const base = baseBundle();
  const plan = model.planBundleSave(saveRequest(base));
  const stored = { ...base };
  let rejectBoard = true;
  const writes = [];

  const persisted = await storage.persistBundleChanges({
    adapterId: 'test-adapter',
    base,
    next: plan.bundle,
    changedFiles: plan.changedFiles,
    eventTimestamp: AT,
    read: async () => ({ ...stored }),
    writeFile: async (fileName, source) => {
      writes.push(fileName);
      if (fileName === 'BOARD.md') stored.boardSource = source;
      if (fileName === 'KANBAN-HISTORY.md') stored.historySource = source;
      if (fileName === 'BOARD.md' && rejectBoard) {
        rejectBoard = false;
        throw new Error('Response lost after commit');
      }
    },
  });

  assert.deepEqual(persisted, ['BOARD.md', 'KANBAN-HISTORY.md']);
  assert.deepEqual(stored, plan.bundle);
  assert.deepEqual(writes, ['BOARD.md', 'KANBAN-HISTORY.md']);
});

test('classifies an unobservable failed write as non-retryable ambiguity', async () => {
  const base = baseBundle();
  const plan = model.planBundleSave(saveRequest(base));
  let readCount = 0;

  await assert.rejects(
    storage.persistBundleChanges({
      adapterId: 'test-adapter',
      base,
      next: plan.bundle,
      changedFiles: plan.changedFiles,
      eventTimestamp: AT,
      read: async () => {
        readCount += 1;
        if (readCount <= 2) {
          return { ...base };
        }
        throw new Error('Provider read unavailable');
      },
      writeFile: async () => {
        throw new Error('Provider acknowledgement unavailable');
      },
    }),
    (error) => {
      assert.equal(error.code, 'write-ambiguous');
      assert.equal(error.canRetry, false);
      assert.equal(error.recovery.ambiguous, true);
      assert.equal(error.recovery.observationUnavailable, true);
      return true;
    },
  );
});

test('blocks a concurrent change between independently persisted files', async () => {
  const base = baseBundle();
  const plan = model.planBundleSave(saveRequest(base));
  const stored = { ...base };

  await assert.rejects(
    storage.persistBundleChanges({
      adapterId: 'test-adapter',
      base,
      next: plan.bundle,
      changedFiles: plan.changedFiles,
      eventTimestamp: AT,
      read: async () => ({ ...stored }),
      writeFile: async (fileName, source) => {
        if (fileName === 'BOARD.md') {
          stored.boardSource = source;
          stored.configSource = `${base.configSource}\n`;
        }
        if (fileName === 'KANBAN-HISTORY.md') stored.historySource = source;
      },
    }),
    (error) => {
      assert.equal(error.code, 'stale-bundle');
      assert.equal(error.canRetry, false);
      assert.equal(stored.historySource, base.historySource);
      assert.match(error.message, /KANBAN-CONFIG\.md/);
      return true;
    },
  );
});

test('rejects incomplete persistence driver contracts before writing', async () => {
  const base = baseBundle();
  const plan = model.planBundleSave(saveRequest(base));
  await assert.rejects(
    storage.persistBundleChanges({
      adapterId: 'test-adapter',
      base,
      next: plan.bundle,
      changedFiles: plan.changedFiles,
      eventTimestamp: AT,
      writeFile: async () => undefined,
    }),
    /complete-bundle read operation/,
  );
  await assert.rejects(
    storage.persistBundleChanges({
      adapterId: 'test-adapter',
      base,
      next: plan.bundle,
      changedFiles: plan.changedFiles,
      eventTimestamp: AT,
      read: async () => ({ ...base }),
    }),
    /file write operation/,
  );
  await assert.rejects(
    storage.persistBundleChanges({
      adapterId: 'test-adapter',
      base,
      next: plan.bundle,
      changedFiles: ['BOARD.md', 'BOARD.md'],
      eventTimestamp: AT,
      read: async () => ({ ...base }),
      writeFile: async () => undefined,
    }),
    /every changed file in deterministic order/,
  );
  await assert.rejects(
    storage.persistBundleChanges({
      adapterId: 'test-adapter',
      base,
      next: plan.bundle,
      changedFiles: plan.changedFiles,
      eventTimestamp: AT,
      recovery: recoveryFor(base, plan.bundle, {
        persistedFiles: ['KANBAN-HISTORY.md'],
      }),
      read: async () => ({ ...plan.bundle }),
      writeFile: async () => undefined,
    }),
    /partial-save recovery state no longer matches/,
  );
});

test('classifies reread failures and mismatches at every persistence boundary', async () => {
  const base = baseBundle();
  const plan = model.planBundleSave(saveRequest(base));
  const partial = { ...base, boardSource: plan.bundle.boardSource };
  const recovery = recoveryFor(base, plan.bundle);
  let beforeRemainingReads = 0;

  await assert.rejects(
    storage.persistBundleChanges({
      adapterId: 'test-adapter',
      base,
      next: plan.bundle,
      changedFiles: plan.changedFiles,
      eventTimestamp: AT,
      recovery,
      read: async () => {
        beforeRemainingReads += 1;
        if (beforeRemainingReads === 1) return { ...partial };
        throw new Error('Provider observation unavailable');
      },
      writeFile: async () => undefined,
    }),
    (error) => error.code === 'write-ambiguous'
      && error.recovery.observationUnavailable === true,
  );

  let comparisonReads = 0;
  await assert.rejects(
    storage.persistBundleChanges({
      adapterId: 'test-adapter',
      base,
      next: plan.bundle,
      changedFiles: plan.changedFiles,
      eventTimestamp: AT,
      read: async () => {
        comparisonReads += 1;
        return comparisonReads === 1
          ? { ...base }
          : { ...base, configSource: `${base.configSource}\n` };
      },
      writeFile: async () => {
        throw new Error('The write must not start');
      },
    }),
    (error) => error.code === 'stale-bundle' && error.canRetry === false,
  );

  let ambiguousReads = 0;
  await assert.rejects(
    storage.persistBundleChanges({
      adapterId: 'test-adapter',
      base,
      next: plan.bundle,
      changedFiles: plan.changedFiles,
      eventTimestamp: AT,
      read: async () => {
        ambiguousReads += 1;
        if (ambiguousReads <= 2) return { ...base };
        return { ...base, configSource: `${base.configSource}\n` };
      },
      writeFile: async () => {
        throw new Error('Ambiguous provider acknowledgement');
      },
    }),
    (error) => error.code === 'write-ambiguous'
      && error.recovery.observationUnavailable === false,
  );

  let writeReadback = 0;
  await assert.rejects(
    storage.persistBundleChanges({
      adapterId: 'test-adapter',
      base,
      next: plan.bundle,
      changedFiles: plan.changedFiles,
      eventTimestamp: AT,
      read: async () => {
        writeReadback += 1;
        if (writeReadback <= 2) return { ...base };
        throw new Error('Readback unavailable');
      },
      writeFile: async () => undefined,
    }),
    (error) => error.code === 'write-ambiguous'
      && error.recovery.observationUnavailable === true,
  );
});

test('rejects changes observed during the final complete-bundle read', async () => {
  const base = baseBundle();
  const plan = model.planBundleSave(saveRequest(base));
  const stored = { ...base };
  let readCount = 0;

  await assert.rejects(
    storage.persistBundleChanges({
      adapterId: 'test-adapter',
      base,
      next: plan.bundle,
      changedFiles: plan.changedFiles,
      eventTimestamp: AT,
      read: async () => {
        readCount += 1;
        const current = { ...stored };
        if (readCount === 6) {
          current.configSource = `${base.configSource}\n`;
        }
        if (readCount === 7) {
          throw new Error('Final observation unavailable');
        }
        return current;
      },
      writeFile: async (fileName, source) => {
        if (fileName === 'BOARD.md') stored.boardSource = source;
        if (fileName === 'KANBAN-HISTORY.md') stored.historySource = source;
      },
    }),
    (error) => error.code === 'stale-bundle' && error.canRetry === false,
  );

  readCount = 0;
  Object.assign(stored, base);
  await assert.rejects(
    storage.persistBundleChanges({
      adapterId: 'test-adapter',
      base,
      next: plan.bundle,
      changedFiles: plan.changedFiles,
      eventTimestamp: AT,
      read: async () => {
        readCount += 1;
        if (readCount === 6) throw new Error('Final observation unavailable');
        return { ...stored };
      },
      writeFile: async (fileName, source) => {
        if (fileName === 'BOARD.md') stored.boardSource = source;
        if (fileName === 'KANBAN-HISTORY.md') stored.historySource = source;
      },
    }),
    (error) => error.code === 'write-ambiguous'
      && error.recovery.observationUnavailable === true,
  );
});
