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
const validateBundle = (bundle) => model.validateBundleSources(
  bundle.boardSource, bundle.configSource, bundle.historySource,
);

function commitReviewedBundle(options) {
  return storage.commitReviewedBundle({ validate: validateBundle, ...options });
}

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

function reviewedOptions(overrides = {}) {
  const base = baseBundle();
  const plan = model.planBundleSave(saveRequest(base));
  return {
    adapterId: 'test-adapter',
    capabilities: storage.createCapabilities(),
    operationId: 'test-operation',
    eventTimestamp: AT,
    validate: validateBundle,
    base,
    reviewed: base,
    next: plan.bundle,
    events: plan.events,
    changedFiles: plan.changedFiles,
    read: async () => ({ ...base }),
    writeFile: async () => assert.fail('Unexpected write'),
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
    conditionalWrite: false,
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
    /Unknown board file/,
  );
});

test('requires explicit review when conditional replacement is unavailable', async () => {
  const base = baseBundle();
  const plan = model.planBundleSave(saveRequest(base));
  let writes = 0;
  await assert.rejects(commitReviewedBundle({
    adapterId: 'local',
    capabilities: storage.createCapabilities({ conditionalWrite: false }),
    operationId: 'operation-1',
    eventTimestamp: AT,
    base,
    next: plan.bundle,
    events: plan.events,
    changedFiles: plan.changedFiles,
    read: async () => base,
    writeFile: async () => { writes += 1; },
  }), (error) => error.code === 'review-required');
  assert.equal(writes, 0);
});

test('reports every changed file before a reviewed write', async () => {
  const base = baseBundle();
  const plan = model.planBundleSave(saveRequest(base));
  const changed = { ...base, configSource: `${base.configSource}\n`, historySource: `${base.historySource}\n` };
  await assert.rejects(commitReviewedBundle({
    adapterId: 'local',
    capabilities: storage.createCapabilities({ conditionalWrite: false }),
    operationId: 'operation-2',
    eventTimestamp: AT,
    base,
    reviewed: base,
    next: plan.bundle,
    events: plan.events,
    changedFiles: plan.changedFiles,
    read: async () => changed,
    writeFile: async () => assert.fail('A stale review must not write'),
  }), (error) => {
    assert.equal(error.code, 'stale-conflict');
    assert.deepEqual(error.changedFiles, ['KANBAN-CONFIG.md', 'KANBAN-HISTORY.md']);
    assert.deepEqual(error.current, changed);
    assert.deepEqual(error.next, plan.bundle);
    const serialized = storage.serializeError(error);
    assert.deepEqual(serialized.changedFiles, error.changedFiles);
    assert.deepEqual(serialized.current, changed);
    assert.deepEqual(serialized.base, base);
    assert.deepEqual(serialized.next, plan.bundle);
    return true;
  });
});

test('preserves a lost acknowledgement as ambiguous rather than retrying it', async () => {
  const base = baseBundle();
  const plan = model.planBundleSave(saveRequest(base));
  const stored = { ...base };
  await assert.rejects(commitReviewedBundle({
    adapterId: 'local',
    capabilities: storage.createCapabilities(),
    operationId: 'operation-3',
    eventTimestamp: AT,
    base,
    reviewed: base,
    next: plan.bundle,
    events: plan.events,
    changedFiles: plan.changedFiles,
    read: async () => ({ ...stored }),
    writeFile: async (name, source) => {
      if (name === 'BOARD.md') stored.boardSource = source;
      throw new Error('Acknowledgement lost');
    },
  }), (error) => {
    assert.equal(error.code, 'write-ambiguous');
    assert.equal(error.canRetry, false);
    assert.equal(error.recovery.operationId, 'operation-3');
    assert.deepEqual(error.recovery.persistedFiles, []);
    assert.deepEqual(error.recovery.next, plan.bundle);
    return true;
  });
});

test('stops the remaining reviewed writes when the save operation is cancelled', async () => {
  const base = baseBundle();
  const plan = model.planBundleSave(saveRequest(base));
  const stored = { ...base };
  const writes = [];
  const controller = new globalThis.AbortController();

  await assert.rejects(commitReviewedBundle({
    adapterId: 'local',
    capabilities: storage.createCapabilities(),
    operationId: 'operation-cancelled',
    eventTimestamp: AT,
    base,
    reviewed: base,
    next: plan.bundle,
    events: plan.events,
    changedFiles: plan.changedFiles,
    signal: controller.signal,
    read: async () => ({ ...stored }),
    writeFile: async (name, source) => {
      writes.push(name);
      if (name === 'BOARD.md') {
        stored.boardSource = source;
        controller.abort();
      }
      if (name === 'KANBAN-HISTORY.md') stored.historySource = source;
    },
  }), (error) => error.name === 'AbortError');

  assert.deepEqual(writes, ['BOARD.md']);
  assert.equal(stored.boardSource, plan.bundle.boardSource);
  assert.equal(stored.historySource, base.historySource);
});

test('does not reinterpret an explicitly ambiguous provider result as retryable', async () => {
  const base = baseBundle();
  const plan = model.planBundleSave(saveRequest(base));

  await assert.rejects(commitReviewedBundle({
    adapterId: 'provider',
    capabilities: storage.createCapabilities({ revisions: false }),
    operationId: 'operation-ambiguous-provider',
    eventTimestamp: AT,
    base,
    reviewed: base,
    next: plan.bundle,
    events: plan.events,
    changedFiles: plan.changedFiles,
    read: async () => ({ ...base }),
    writeFile: async () => {
      throw new storage.BundleStorageError(
        'The provider could not prove the final write outcome.',
        'write-ambiguous',
        { canRetry: false },
      );
    },
  }), (error) => {
    assert.equal(error.code, 'write-ambiguous');
    assert.equal(error.canRetry, false);
    assert.equal(error.recovery.ambiguous, true);
    assert.equal(error.recovery.canRetry, false);
    return true;
  });
});

test('resumes only a proven partial prefix without appending history twice', async () => {
  const base = baseBundle();
  const plan = model.planBundleSave(saveRequest(base));
  const stored = { ...base };
  const writes = [];
  let recovery;
  const options = {
    adapterId: 'local',
    capabilities: storage.createCapabilities(),
    operationId: 'operation-4',
    eventTimestamp: AT,
    base,
    reviewed: base,
    next: plan.bundle,
    events: plan.events,
    changedFiles: plan.changedFiles,
    read: async () => ({ ...stored }),
    writeFile: async (name, source) => {
      writes.push(name);
      if (name === 'BOARD.md') stored.boardSource = source;
      if (name === 'KANBAN-HISTORY.md') {
        if (!recovery) throw Object.assign(new Error('not committed'), { notCommitted: true });
        stored.historySource = source;
      }
    },
  };
  await assert.rejects(commitReviewedBundle(options), (error) => {
    recovery = error.recovery;
    assert.equal(error.code, 'partial-write');
    assert.deepEqual(recovery.persistedFiles, ['BOARD.md']);
    return true;
  });
  await commitReviewedBundle({ ...options, recovery });
  assert.deepEqual(writes, ['BOARD.md', 'KANBAN-HISTORY.md', 'KANBAN-HISTORY.md']);
  assert.deepEqual(stored, plan.bundle);
  assert.equal(model.parseHistory(stored.historySource).events.length,
    model.parseHistory(base.historySource).events.length + plan.events.length);
});

test('rejects a partial retry if an unchanged source has changed', async () => {
  const base = baseBundle();
  const plan = model.planBundleSave(saveRequest(base));
  const stored = { ...base, boardSource: plan.bundle.boardSource };
  const expected = { ...stored };
  const recovery = {
    adapterId: 'local', operationId: 'operation-5', eventTimestamp: AT, base, reviewed: base, next: plan.bundle,
    events: plan.events, persistedFiles: ['BOARD.md'], failedFile: 'KANBAN-HISTORY.md',
    expected, ambiguous: false,
  };
  stored.configSource += '\n';
  await assert.rejects(commitReviewedBundle({
    adapterId: 'local', capabilities: storage.createCapabilities(), operationId: 'operation-5', eventTimestamp: AT,
    base, next: plan.bundle, events: plan.events, changedFiles: plan.changedFiles, recovery,
    read: async () => stored, writeFile: async () => assert.fail('Must not overwrite'),
  }), (error) => {
    assert.equal(error.code, 'stale-conflict');
    assert.deepEqual(error.changedFiles, ['KANBAN-CONFIG.md']);
    assert.deepEqual(error.recovery, {
      ...recovery,
      observed: stored,
      observationUnavailable: false,
      canRetry: false,
    });
    assert.deepEqual(error.current, stored);
    return true;
  });
});

test('preserves recovery when verification fails after a write', async () => {
  const base = baseBundle();
  const plan = model.planBundleSave(saveRequest(base));
  let reads = 0;
  await assert.rejects(commitReviewedBundle({
    adapterId: 'local', capabilities: storage.createCapabilities(), operationId: 'operation-6', eventTimestamp: AT,
    base, reviewed: base, next: plan.bundle, events: plan.events, changedFiles: plan.changedFiles,
    read: async () => {
      reads += 1;
      if (reads > 1) throw new Error('disconnected');
      return base;
    },
    writeFile: async () => undefined,
  }), (error) => {
    assert.equal(error.code, 'write-ambiguous');
    assert.equal(error.canRetry, false);
    assert.equal(error.recovery.failedFile, 'BOARD.md');
    assert.deepEqual(error.recovery.next, plan.bundle);
    return true;
  });
});

test('a transient read immediately after a write is retried and a known mismatch is reconcilable', async () => {
  const base = baseBundle();
  const plan = model.planBundleSave(saveRequest(base));
  const stored = { ...base };
  let failed = false;
  let writes = 0;
  const result = await commitReviewedBundle({
    adapterId: 'local', capabilities: storage.createCapabilities(), operationId: 'transient', eventTimestamp: AT,
    base, reviewed: base, next: plan.bundle, events: plan.events, changedFiles: plan.changedFiles,
    read: async () => {
      if (writes && !failed) {
        failed = true;
        throw Object.assign(new Error('The file is being replaced'), { name: 'NotReadableError' });
      }
      return { ...stored };
    },
    writeFile: async (name, value) => {
      writes++;
      if (name === 'BOARD.md') stored.boardSource = value;
      if (name === 'KANBAN-HISTORY.md') stored.historySource = value;
    },
  });
  assert.equal(failed, true);
  assert.deepEqual(result.persistedFiles, plan.changedFiles);
  assert.deepEqual(result.snapshot, plan.bundle);
  assert.equal(storage.canReconcileSave({ code: 'stale-conflict', current: stored, recovery: { observed: stored } }), true);
  assert.equal(storage.canReconcileSave({ code: 'stale-conflict', current: stored, recovery: { observed: null, observationUnavailable: true } }), false);
  assert.equal(storage.canReconcileSave({ code: 'stale-conflict', current: stored, documentDiskDivergence: true }), false);
});

test('preserves a completed prefix when another file changes between writes', async () => {
  const base = baseBundle();
  const plan = model.planBundleSave(saveRequest(base));
  const stored = { ...base };
  let reads = 0;
  await assert.rejects(commitReviewedBundle({
    adapterId: 'local', capabilities: storage.createCapabilities(), operationId: 'operation-7', eventTimestamp: AT,
    base, reviewed: base, next: plan.bundle, events: plan.events, changedFiles: plan.changedFiles,
    read: async () => {
      reads += 1;
      if (reads === 3) stored.configSource += '\n';
      return { ...stored };
    },
    writeFile: async (name, value) => {
      assert.equal(name, 'BOARD.md');
      stored.boardSource = value;
    },
  }), (error) => {
    assert.equal(error.code, 'stale-conflict');
    assert.deepEqual(error.changedFiles, ['KANBAN-CONFIG.md']);
    assert.deepEqual(error.recovery.persistedFiles, ['BOARD.md']);
    assert.deepEqual(error.recovery.next, plan.bundle);
    assert.deepEqual(error.current, stored);
    return true;
  });
});

test('rejects a provider revision change even when file content is unchanged', async () => {
  const base = {
    ...baseBundle(),
    revision: {
      aggregate: 'bundle-1',
      files: { 'BOARD.md': 'board-1', 'KANBAN-CONFIG.md': 'config-1', 'KANBAN-HISTORY.md': 'history-1' },
    },
  };
  const current = {
    ...base,
    revision: { ...base.revision, files: { ...base.revision.files, 'BOARD.md': 'board-2' } },
  };
  const plan = model.planBundleSave(saveRequest(base));
  await assert.rejects(commitReviewedBundle({
    adapterId: 'conditional', capabilities: storage.createCapabilities({ revisions: true, conditionalWrite: true }),
    operationId: 'operation-8', eventTimestamp: AT, base, next: plan.bundle, events: plan.events, changedFiles: plan.changedFiles,
    read: async () => current, writeFile: async () => assert.fail('Must not overwrite'),
  }), (error) => {
    assert.equal(error.code, 'stale-conflict');
    assert.deepEqual(error.changedFiles, ['BOARD.md']);
    return true;
  });
});

test('marks every file uncertain when only the aggregate revision can identify changes', async () => {
  const base = { ...baseBundle(), revision: { aggregate: 'bundle-1' } };
  const current = {
    ...base,
    boardSource: `${base.boardSource}\n`,
    revision: { aggregate: 'bundle-2' },
  };
  const plan = model.planBundleSave(saveRequest(base));
  await assert.rejects(commitReviewedBundle({
    ...reviewedOptions(),
    capabilities: storage.createCapabilities({ revisions: true, conditionalWrite: true }),
    base, reviewed: base, next: plan.bundle, events: plan.events, changedFiles: plan.changedFiles,
    read: async () => current,
  }), (error) => {
    assert.deepEqual(error.changedFiles, storage.BUNDLE_FILES);
    return error.code === 'stale-conflict';
  });
});

test('uses complete per-file revisions to identify a changed file', async () => {
  const base = {
    ...baseBundle(),
    revision: {
      aggregate: 'bundle-1',
      files: { 'BOARD.md': 'board-1', 'KANBAN-CONFIG.md': 'config-1', 'KANBAN-HISTORY.md': 'history-1' },
    },
  };
  const plan = model.planBundleSave(saveRequest(base));
  const options = {
    ...reviewedOptions(),
    capabilities: storage.createCapabilities({ revisions: true, conditionalWrite: true }),
    base, reviewed: base, next: plan.bundle, events: plan.events, changedFiles: plan.changedFiles,
  };
  await assert.rejects(commitReviewedBundle({
    ...options,
    read: async () => ({
      ...base,
      revision: { aggregate: 'bundle-2', files: { ...base.revision.files, 'KANBAN-CONFIG.md': 'config-2' } },
    }),
  }), (error) => {
    assert.deepEqual(error.changedFiles, ['KANBAN-CONFIG.md']);
    return error.code === 'stale-conflict';
  });
  await assert.rejects(commitReviewedBundle({
    ...options,
    read: async () => ({ ...base, revision: { ...base.revision, aggregate: 'bundle-2' } }),
  }), (error) => {
    assert.deepEqual(error.changedFiles, storage.BUNDLE_FILES);
    return error.code === 'stale-conflict';
  });
});

test('keeps an offline operation pending before any file is written', async () => {
  await assert.rejects(commitReviewedBundle(reviewedOptions({
    read: async () => { throw new storage.ProviderEventError('offline-pending'); },
  })), (error) => error.code === 'offline-pending');
});

test('saves a reviewed configuration-only change', async () => {
  const base = baseBundle();
  const config = model.parseConfig(base.configSource);
  config.workspace.boardTitle = 'Reviewed configuration';
  const plan = model.planBundleSave({
    current: base, base, nextBoardSource: base.boardSource,
    nextConfigSource: model.serializeConfig(base.configSource, config),
    saveBoard: false, saveConfig: true, at: AT,
  });
  const stored = { ...base };
  const result = await commitReviewedBundle({
    ...reviewedOptions(), base, reviewed: base, next: plan.bundle,
    events: plan.events, changedFiles: plan.changedFiles,
    read: async () => ({ ...stored }),
    writeFile: async (name, value) => {
      assert.equal(name, 'KANBAN-CONFIG.md');
      stored.configSource = value;
    },
  });
  assert.deepEqual(result.persistedFiles, ['KANBAN-CONFIG.md']);
  assert.deepEqual(stored, plan.bundle);
});

test('compares the revision acknowledged by a conditional write before continuing', async () => {
  const base = {
    ...baseBundle(),
    revision: { aggregate: 'bundle-1' },
  };
  const plan = model.planBundleSave(saveRequest(base));
  const current = { ...base };
  await assert.rejects(commitReviewedBundle({
    adapterId: 'conditional', capabilities: storage.createCapabilities({ revisions: true, conditionalWrite: true }),
    operationId: 'operation-9', eventTimestamp: AT, base, next: plan.bundle,
    events: plan.events, changedFiles: plan.changedFiles,
    read: async () => ({ ...current }),
    writeFile: async (name, value, revision) => {
      assert.equal(name, 'BOARD.md');
      assert.deepEqual(revision, { aggregate: 'bundle-1' });
      current.boardSource = value;
      current.revision = { aggregate: 'external-revision' };
      return { aggregate: 'bundle-2' };
    },
  }), (error) => {
    assert.equal(error.code, 'stale-conflict');
    assert.deepEqual(error.changedFiles, storage.BUNDLE_FILES);
    assert.equal(error.recovery.ambiguous, true);
    return true;
  });
});

test('tracks revised files on a reviewed non-conditional adapter', async () => {
  const base = {
    ...baseBundle(),
    revision: { files: { 'BOARD.md': 'board-1', 'KANBAN-CONFIG.md': 'config-1', 'KANBAN-HISTORY.md': 'history-1' } },
  };
  const plan = model.planBundleSave(saveRequest(base));
  const stored = { ...base, revision: { files: { ...base.revision.files } } };
  const result = await commitReviewedBundle({
    ...reviewedOptions(),
    base, reviewed: base, next: plan.bundle, events: plan.events, changedFiles: plan.changedFiles,
    capabilities: storage.createCapabilities({ revisions: true }),
    read: async () => ({ ...stored, revision: { files: { ...stored.revision.files } } }),
    writeFile: async (name, source) => {
      if (name === 'BOARD.md') stored.boardSource = source;
      if (name === 'KANBAN-HISTORY.md') stored.historySource = source;
      stored.revision.files[name] += '-next';
    },
  });
  assert.deepEqual(result.persistedFiles, plan.changedFiles);
  assert.deepEqual(result.snapshot.revision.files, stored.revision.files);
});

test('normalizes recoverable provider events without carrying provider details', async () => {
  const base = baseBundle();
  const plan = model.planBundleSave(saveRequest(base));
  await assert.rejects(commitReviewedBundle({
    adapterId: 'provider', capabilities: storage.createCapabilities(), operationId: 'operation-10',
    eventTimestamp: AT, base, reviewed: base, next: plan.bundle,
    events: plan.events, changedFiles: plan.changedFiles,
    read: async () => base,
    writeFile: async () => { throw new storage.ProviderEventError('provider-conflict'); },
  }), (error) => {
    assert.equal(error.code, 'provider-conflict');
    assert.equal(error.canRetry, false);
    assert.equal(error.recovery.ambiguous, true);
    assert.doesNotMatch(JSON.stringify(storage.serializeError(error)), /account|token/i);
    return true;
  });
});

test('identifies a missing required file in normalized storage errors', () => {
  const error = new storage.MissingBundleFileError('KANBAN-CONFIG.md');
  const failure = storage.serializeError(error);
  assert.equal(failure.code, 'missing-bundle-file');
  assert.equal(failure.fileName, 'KANBAN-CONFIG.md');
  assert.equal(failure.canRetry, false);
});

test('rejects incomplete revisions, operations, and inconsistent change lists', async () => {
  await assert.rejects(storage.commitReviewedBundle({ ...reviewedOptions(), validate: undefined }),
    /requires a check of all three board files/);
  await assert.rejects(commitReviewedBundle(reviewedOptions({
    capabilities: storage.createCapabilities({ conditionalWrite: true }),
  })), (error) => error.code === 'unsupported-operation');
  await assert.rejects(commitReviewedBundle(reviewedOptions({
    capabilities: storage.createCapabilities({ revisions: true }),
  })), (error) => error.code === 'revision-mismatch');
  await assert.rejects(commitReviewedBundle(reviewedOptions({
    eventTimestamp: '',
  })), /operation ID, event timestamp/);
  await assert.rejects(commitReviewedBundle(reviewedOptions({
    changedFiles: ['BOARD.md'],
  })), (error) => error.code === 'validation-failure');
});

test('rejects a changed or malformed recovery before writing', async () => {
  const options = reviewedOptions();
  const recovery = {
    adapterId: options.adapterId,
    operationId: options.operationId,
    eventTimestamp: options.eventTimestamp,
    base: options.base,
    reviewed: options.reviewed,
    next: options.next,
    events: options.events,
    expected: options.base,
    persistedFiles: [],
    failedFile: 'BOARD.md',
    ambiguous: false,
  };
  await assert.rejects(commitReviewedBundle({
    ...options, recovery: { ...recovery, operationId: 'another-operation' },
  }), (error) => error.code === 'retry-ineligible');
  await assert.rejects(commitReviewedBundle({
    ...options, recovery: { ...recovery, persistedFiles: ['KANBAN-HISTORY.md'] },
  }), (error) => error.code === 'retry-ineligible');
  await assert.rejects(commitReviewedBundle({
    ...options, recovery: { ...recovery, ambiguous: true },
  }), (error) => error.code === 'retry-ineligible');
  await assert.rejects(commitReviewedBundle({
    ...options, recovery: { ...recovery, canRetry: false },
  }), (error) => error.code === 'retry-ineligible');
  await assert.rejects(commitReviewedBundle({
    ...options,
    recovery: { ...recovery, persistedFiles: ['BOARD.md'], failedFile: 'KANBAN-HISTORY.md' },
  }), (error) => error.code === 'retry-ineligible');
  await assert.rejects(commitReviewedBundle({
    ...options,
    recovery: { ...recovery, reviewed: { ...options.base, configSource: `${options.base.configSource}\n` } },
  }), (error) => error.code === 'retry-ineligible');
});

test('rejects a partial prefix whose untouched provider revision changed', async () => {
  const base = {
    ...baseBundle(),
    revision: {
      files: { 'BOARD.md': 'board-1', 'KANBAN-CONFIG.md': 'config-1', 'KANBAN-HISTORY.md': 'history-1' },
    },
  };
  const plan = model.planBundleSave(saveRequest(base));
  const options = {
    ...reviewedOptions(),
    capabilities: storage.createCapabilities({ revisions: true }),
    base, reviewed: base, next: plan.bundle, events: plan.events, changedFiles: plan.changedFiles,
  };
  const expected = {
    ...base,
    boardSource: plan.bundle.boardSource,
    revision: { files: { ...base.revision.files, 'BOARD.md': 'board-2', 'KANBAN-CONFIG.md': 'config-2' } },
  };
  await assert.rejects(commitReviewedBundle({
    ...options,
    recovery: {
      adapterId: options.adapterId, operationId: options.operationId, eventTimestamp: options.eventTimestamp,
      base, reviewed: base, next: plan.bundle, events: plan.events, expected,
      persistedFiles: ['BOARD.md'], failedFile: 'KANBAN-HISTORY.md', ambiguous: false,
    },
    read: async () => expected,
  }), (error) => error.code === 'retry-ineligible');
});

test('rechecks the complete bundle even when no files need writing', async () => {
  const options = reviewedOptions();
  const unchanged = { ...options, next: options.base, events: [], changedFiles: [] };
  const result = await commitReviewedBundle(unchanged);
  assert.deepEqual(result.persistedFiles, []);
  await assert.rejects(commitReviewedBundle({
    ...unchanged, read: async () => ({ ...options.base, historySource: `${options.base.historySource}\n` }),
  }), (error) => error.code === 'stale-conflict');
});

test('reports unavailable observations after interrupted partial persistence', async () => {
  const options = reviewedOptions();
  const stored = { ...options.base };
  let reads = 0;
  await assert.rejects(commitReviewedBundle({
    ...options,
    read: async () => {
      reads += 1;
      if (reads === 3) throw new Error('offline');
      return { ...stored };
    },
    writeFile: async (name, source) => {
      assert.equal(name, 'BOARD.md');
      stored.boardSource = source;
    },
  }), (error) => {
    assert.equal(error.code, 'write-ambiguous');
    assert.deepEqual(error.recovery.persistedFiles, ['BOARD.md']);
    assert.equal(error.recovery.observationUnavailable, true);
    return true;
  });
  reads = 0;
  await assert.rejects(commitReviewedBundle({
    ...options,
    read: async () => {
      reads += 1;
      if (reads > 1) throw new Error('offline');
      return options.base;
    },
    writeFile: async () => { throw new Error('connection lost'); },
  }), (error) => {
    assert.equal(error.recovery.observationUnavailable, true);
    assert.equal(storage.serializeError(error).current, null);
    return true;
  });
});

test('preserves provider snapshots when reads report conflicts during a partial save', async () => {
  for (const conflictRead of [2, 3]) {
    const options = reviewedOptions();
    const stored = { ...options.base };
    const external = { ...stored, configSource: `${stored.configSource}\n` };
    let reads = 0;
    await assert.rejects(commitReviewedBundle({
      ...options,
      read: async () => {
        reads += 1;
        if (reads === conflictRead) {
          throw new storage.SaveConflictError(external, stored, options.base, options.next);
        }
        return { ...stored };
      },
      writeFile: async (name, source) => {
        assert.equal(name, 'BOARD.md');
        stored.boardSource = source;
      },
    }), (error) => {
      assert.equal(error.code, 'stale-conflict');
      assert.equal(error.recovery.ambiguous, true);
      assert.deepEqual(error.current, external);
      return true;
    });
  }
  const options = reviewedOptions();
  const external = { ...options.base, configSource: `${options.base.configSource}\n` };
  let reads = 0;
  await assert.rejects(commitReviewedBundle({
    ...options,
    read: async () => {
      reads += 1;
      if (reads > 1) throw new storage.SaveConflictError(external, options.base, options.base, options.next);
      return options.base;
    },
    writeFile: async () => { throw new Error('connection lost'); },
  }), (error) => {
    assert.equal(error.code, 'write-ambiguous');
    assert.deepEqual(storage.serializeError(error).current, external);
    return true;
  });
});

test('requires a revision acknowledgement after a conditional write', async () => {
  const base = { ...baseBundle(), revision: { aggregate: 'bundle-1' } };
  const plan = model.planBundleSave(saveRequest(base));
  const current = { ...base };
  await assert.rejects(commitReviewedBundle({
    ...reviewedOptions(),
    base, reviewed: base, next: plan.bundle, events: plan.events, changedFiles: plan.changedFiles,
    capabilities: storage.createCapabilities({ revisions: true, conditionalWrite: true }),
    read: async () => current,
    writeFile: async (name, source) => {
      assert.equal(name, 'BOARD.md');
      current.boardSource = source;
      current.revision = { aggregate: 'bundle-2' };
    },
  }), (error) => {
    assert.equal(error.code, 'write-ambiguous');
    assert.equal(error.canRetry, false);
    return true;
  });
  assert.throws(() => new storage.ProviderEventError('unknown'), /Unknown provider event/);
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
      assert.match(error.message, /board files used for the save are out of date/);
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

test('the shared commit refuses an invalid destination before any write', async () => {
  const options = reviewedOptions();
  const next = {
    ...options.next,
    boardSource: boardWith(card({ id: 'AO-001', title: 'Invalid label', area: 'missing-label' })),
  };
  await assert.rejects(commitReviewedBundle({
    ...options,
    next,
    validate: (bundle) => model.validateBundleSources(
      bundle.boardSource, bundle.configSource, bundle.historySource,
    ),
  }), (error) => {
    assert.equal(error.code, 'validation-failure');
    assert.match(error.message, /Missing label configuration: missing-label/);
    return true;
  });
});

test('normalizes a non-Error validation failure before storage serialization', async () => {
  const options = reviewedOptions();
  await assert.rejects(
    commitReviewedBundle({
      ...options,
      validate: () => {
        const failure = { message: 'provider validation detail' };
        throw failure;
      },
    }),
    (error) => {
      assert.equal(error.code, 'validation-failure');
      assert.equal(error.message, 'The board files could not be checked.');
      assert.doesNotMatch(JSON.stringify(storage.serializeError(error)), /provider validation detail/);
      return true;
    },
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
    message: 'The storage operation failed. Reload the board files and try again.',
    code: 'storage-error',
    canRetry: false,
    recovery: null,
  });
  const providerError = storage.serializeError(new Error('Provider rejected Bearer should-not-escape'));
  assert.equal(
    providerError.message,
    'The storage operation failed. Reload the board files and try again.',
  );
  assert.doesNotMatch(JSON.stringify(providerError), /should-not-escape/);
  assert.throws(() => storage.assertBundle(null, 'Test board'), /all three Markdown board files/);
  assert.throws(
    () => storage.assertBundle({ ...baseBundle(), boardSource: null }, 'Test bundle'),
    /BOARD\.md as a string/,
  );
});

test('serializes optional partial evidence and explicit document labels safely', () => {
  const base = {
    ...baseBundle(),
    revision: {
      files: {
        'BOARD.md': 'board-1',
        'KANBAN-CONFIG.md': 'config-1',
        'KANBAN-HISTORY.md': 'history-1',
      },
    },
  };
  const plan = model.planBundleSave(saveRequest(base));
  const partial = new storage.PartialSaveError({
    adapterId: 'test-adapter',
    base,
    next: plan.bundle,
    persistedFiles: ['KANBAN-HISTORY.md'],
    failedFile: 'BOARD.md',
    eventTimestamp: AT,
    observed: null,
  });
  assert.equal(partial.recovery.observed, null);
  assert.equal(partial.recovery.expected.revision, undefined);
  assert.equal(partial.recovery.expected.historySource, plan.bundle.historySource);

  const conflict = new storage.SaveConflictError(
    base,
    plan.bundle,
    base,
    plan.bundle,
    null,
    { currentLabel: 'Stored files', expectedLabel: 'Reviewed bundle' },
  );
  assert.equal(storage.serializeError(conflict).documentDiskDivergence, false);
  assert.throws(
    () => storage.assertSaveBase(base, base, {
      ...partial.recovery,
      observed: undefined,
      ambiguous: true,
    }),
    (error) => error.code === 'write-ambiguous',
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
    /board files used for the save are out of date/,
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
    /requires the time of the change/,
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
    /older version and must be updated/,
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

test('classifies a proven non-commit as retryable persistence recovery', async () => {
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
      writeFile: async () => {
        throw new Error('Write rejected before commit');
      },
    }),
    (error) => {
      assert.equal(error.code, 'partial-save');
      assert.equal(error.canRetry, true);
      assert.equal(error.recovery.canRetry, true);
      assert.deepEqual(error.recovery.persistedFiles, []);
      assert.deepEqual(error.recovery.expected, base);
      assert.deepEqual(error.recovery.observed, base);
      return true;
    },
  );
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
      throw Object.assign(new Error('Provider message with Bearer should-not-escape'), { notCommitted: true });
    }
    if (fileName === 'BOARD.md') stored.boardSource = source;
    if (fileName === 'KANBAN-CONFIG.md') stored.configSource = source;
    if (fileName === 'KANBAN-HISTORY.md') stored.historySource = source;
  };

  let recovery;
  try {
    await commitReviewedBundle({
      adapterId: 'test-adapter',
      capabilities: storage.createCapabilities(),
      operationId: 'retry-fixture',
      base,
      reviewed: base,
      next: plan.bundle,
      events: plan.events,
      changedFiles: plan.changedFiles,
      eventTimestamp: AT,
      read: async () => ({ ...stored }),
      writeFile,
    });
  } catch (error) {
    assert.equal(error.code, 'partial-write');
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
  await commitReviewedBundle({
    adapterId: 'test-adapter',
    capabilities: storage.createCapabilities(),
    operationId: 'retry-fixture',
    base,
    reviewed: base,
    next: resumedPlan.bundle,
    events: resumedPlan.events,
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
  const persistenceOptions = {
    adapterId: 'test-adapter',
    base,
    next: plan.bundle,
    changedFiles: plan.changedFiles,
    eventTimestamp: AT,
    read: async () => current,
    writeFile: async () => undefined,
  };
  await assert.rejects(
    storage.persistBundleChanges({
      ...persistenceOptions,
      adapterId: 'other-adapter',
      recovery: recoveryFor(base, plan.bundle),
    }),
    /partial-save recovery state no longer matches/,
  );
  await assert.rejects(
    storage.persistBundleChanges({
      ...persistenceOptions,
      eventTimestamp: '2026-04-04T00:00:00.000Z',
      recovery: recoveryFor(base, plan.bundle),
    }),
    /partial-save recovery state no longer matches/,
  );
  await assert.rejects(
    storage.persistBundleChanges({
      ...persistenceOptions,
      recovery: recoveryFor(base, {
        ...plan.bundle,
        historySource: `${plan.bundle.historySource}\n`,
      }),
    }),
    /partial-save recovery state no longer matches/,
  );
  assert.throws(
    () => storage.assertSaveBase(
      current,
      base,
      recoveryFor(base, plan.bundle, { persistedFiles: null }),
    ),
    /must report which files were saved/,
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

  const options = {
    ...reviewedOptions(),
    base,
    reviewed: base,
    next: plan.bundle,
    events: plan.events,
    changedFiles: plan.changedFiles,
    read: async () => current,
  };
  const recovery = {
    adapterId: 'test-adapter',
    operationId: 'test-operation',
    eventTimestamp: AT,
    base,
    reviewed: base,
    next: plan.bundle,
    events: plan.events,
    expected: current,
    persistedFiles: ['BOARD.md'],
    failedFile: 'KANBAN-HISTORY.md',
    ambiguous: false,
  };
  await assert.rejects(
    commitReviewedBundle({ ...options, adapterId: 'other-adapter', recovery }),
    /cannot be retried safely/,
  );
  await assert.rejects(
    commitReviewedBundle({ ...options, eventTimestamp: '2026-04-04T00:00:00.000Z', recovery }),
    /cannot be retried safely/,
  );
  await assert.rejects(
    commitReviewedBundle({
      ...options,
      recovery: { ...recovery, next: {
        ...plan.bundle,
        historySource: `${plan.bundle.historySource}\n`,
      } },
    }),
    /cannot be retried safely/,
  );
});

test('reports a first-file failure as an incomplete save with no completed files', async () => {
  const base = baseBundle();
  const plan = model.planBundleSave(saveRequest(base));
  await assert.rejects(
    commitReviewedBundle({
      ...reviewedOptions(),
      adapterId: 'test-adapter',
      base,
      reviewed: base,
      next: plan.bundle,
      events: plan.events,
      changedFiles: plan.changedFiles,
      eventTimestamp: AT,
      read: async () => base,
      writeFile: async () => {
        throw Object.assign(new Error('write failed'), { notCommitted: true });
      },
    }),
    (error) => {
      assert.deepEqual(error.recovery.persistedFiles, []);
      assert.match(error.message, /Files saved: none/);
      return error.code === 'partial-write';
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
    /requires reading all three board files/,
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
    /requires writing the files/,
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
    /every changed file in the same order each time/,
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

test('uses deterministic fallback filenames for malformed recovery and empty commits', async () => {
  const base = baseBundle();
  const plan = model.planBundleSave(saveRequest(base));
  const noFailedFile = {
    ...recoveryFor(base, plan.bundle),
    failedFile: undefined,
  };
  const options = {
    adapterId: 'test-adapter',
    base,
    next: plan.bundle,
    changedFiles: plan.changedFiles,
    eventTimestamp: AT,
    read: async () => base,
    writeFile: async () => undefined,
  };
  await assert.rejects(
    storage.persistBundleChanges({
      ...options,
      adapterId: 'other-adapter',
      recovery: noFailedFile,
    }),
    /partial-save recovery state no longer matches/,
  );
  await assert.rejects(
    storage.persistBundleChanges({
      ...options,
      eventTimestamp: '2026-04-04T00:00:00.000Z',
      recovery: noFailedFile,
    }),
    /partial-save recovery state no longer matches/,
  );
  await assert.rejects(
    storage.persistBundleChanges({
      ...options,
      recovery: {
        ...noFailedFile,
        persistedFiles: ['KANBAN-HISTORY.md'],
      },
    }),
    /partial-save recovery state no longer matches/,
  );

  let firstRead = true;
  await assert.rejects(
    storage.persistBundleChanges({
      ...options,
      recovery: undefined,
      read: async () => {
        if (firstRead) {
          firstRead = false;
          return base;
        }
        throw new Error('Pre-write observation unavailable');
      },
    }),
    /Pre-write observation unavailable/,
  );

  let finalRead = 0;
  await assert.rejects(
    storage.persistBundleChanges({
      ...options,
      changedFiles: [],
      recovery: undefined,
      next: base,
      read: async () => {
        finalRead += 1;
        if (finalRead === 1) return base;
        throw new Error('Final no-op observation unavailable');
      },
    }),
    (error) => error.code === 'write-ambiguous'
      && error.recovery.failedFile === 'BOARD.md',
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
