(function initStorageContract(root, factory) {
  "use strict";

  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.LedgerBoardStorage = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createStorageContract() {
  "use strict";

  const BUNDLE_FILES = Object.freeze(["BOARD.md", "KANBAN-CONFIG.md", "KANBAN-HISTORY.md"]);
  const CAPABILITY_KEYS = Object.freeze([
    "directoryPersistence",
    "externalChangeDetection",
    "revisions",
    "offlineQueueing",
    "deletion",
    "multiFileTransactions",
  ]);

  const CAPABILITY_DEFAULTS = Object.freeze(
    Object.fromEntries(CAPABILITY_KEYS.map((key) => [key, false])),
  );

  function bundleSource(bundle, fileName) {
    if (fileName === BUNDLE_FILES[0]) return bundle.boardSource;
    if (fileName === BUNDLE_FILES[1]) return bundle.configSource;
    if (fileName === BUNDLE_FILES[2]) return bundle.historySource;
    throw new Error(`Unknown bundle file: ${fileName}`);
  }

  function bundleSourcesMatch(left, right) {
    return BUNDLE_FILES.every(
      (fileName) => bundleSource(left, fileName) === bundleSource(right, fileName),
    );
  }

  function revisionsMatch(current, expected) {
    if (!expected?.revision) return true;
    const currentRevision = current?.revision;
    if (expected.revision.aggregate !== undefined
      && currentRevision?.aggregate !== expected.revision.aggregate) {
      return false;
    }
    for (const fileName of BUNDLE_FILES) {
      const token = expected.revision.files?.[fileName];
      if (token !== undefined && currentRevision?.files?.[fileName] !== token) {
        return false;
      }
    }
    return true;
  }

  function snapshotsMatch(current, expected) {
    return bundleSourcesMatch(current, expected) && revisionsMatch(current, expected);
  }

  function snapshot(bundle) {
    const result = {
      boardSource: bundle.boardSource,
      configSource: bundle.configSource,
      historySource: bundle.historySource,
    };
    if (bundle.revision) {
      result.revision = {
        ...(bundle.revision.aggregate !== undefined
          ? { aggregate: bundle.revision.aggregate }
          : {}),
        ...(bundle.revision.files
          ? { files: { ...bundle.revision.files } }
          : {}),
      };
    }
    return result;
  }

  function expectedPartialSnapshot(base, next, persistedFiles) {
    const result = snapshot(base);
    const persisted = new Set(persistedFiles);
    for (const fileName of BUNDLE_FILES) {
      if (!persisted.has(fileName)) continue;
      if (fileName === BUNDLE_FILES[0]) result.boardSource = next.boardSource;
      if (fileName === BUNDLE_FILES[1]) result.configSource = next.configSource;
      if (fileName === BUNDLE_FILES[2]) result.historySource = next.historySource;
    }
    delete result.revision;
    return result;
  }

  function firstChangedFile(current, expected) {
    return BUNDLE_FILES.find(
      (fileName) => bundleSource(current, fileName) !== bundleSource(expected, fileName),
    ) || BUNDLE_FILES[0];
  }

  function createCapabilities(overrides = {}) {
    const capabilities = { ...CAPABILITY_DEFAULTS };
    for (const key of CAPABILITY_KEYS) {
      capabilities[key] = overrides[key] === true;
    }
    return Object.freeze(capabilities);
  }

  function createDescriptor(adapterId, capabilities) {
    if (typeof adapterId !== "string" || adapterId.length === 0) {
      throw new TypeError("Storage adapter IDs must be non-empty strings.");
    }
    return Object.freeze({
      adapterId,
      capabilities: createCapabilities(capabilities),
    });
  }

  class BundleStorageError extends Error {
    constructor(message, code, options = {}) {
      super(message);
      this.name = "BundleStorageError";
      this.code = code;
      this.recovery = options.recovery ?? null;
      this.canRetry = options.canRetry === true;
    }
  }

  class StaleBundleError extends BundleStorageError {
    constructor(fileName, recovery) {
      const blockedRecovery = recovery
        ? { ...recovery, canRetry: false }
        : null;
      const recoveryText = recovery
        ? `${fileName} is stale. The partial-save recovery state no longer matches the stored files. Reload before retrying.`
        : `${fileName} changed outside LedgerBoard. The complete base bundle is stale. Reload before saving.`;
      super(
        recoveryText,
        "stale-bundle",
        { canRetry: false, recovery: blockedRecovery },
      );
      this.name = "StaleBundleError";
      this.fileName = fileName;
    }
  }

  class UnsupportedStorageOperationError extends BundleStorageError {
    constructor(adapterId, operation) {
      super(
        `${adapterId} does not support the "${operation}" storage operation.`,
        "unsupported-operation",
        { canRetry: false },
      );
      this.name = "UnsupportedStorageOperationError";
      this.adapterId = adapterId;
      this.operation = operation;
    }
  }

  class PartialSaveError extends BundleStorageError {
    constructor({
      adapterId,
      base,
      next,
      persistedFiles,
      failedFile,
      eventTimestamp,
      expected,
      observed,
    }) {
      const persisted = persistedFiles.length > 0 ? persistedFiles.join(", ") : "none";
      const remaining = BUNDLE_FILES
        .filter((fileName) => bundleSource(base, fileName) !== bundleSource(next, fileName))
        .filter((fileName) => !persistedFiles.includes(fileName));
      const expectedSnapshot = snapshot(
        expected || expectedPartialSnapshot(base, next, persistedFiles),
      );
      const observedSnapshot = observed === null
        ? null
        : snapshot(observed || expectedSnapshot);
      super(
        `The bundle save is incomplete because ${failedFile} could not be saved. `
          + `Persisted files: ${persisted}. Remaining files: ${remaining.join(", ")}. `
          + "Retry completes only the unfinished files, or reload to discard the pending changes.",
        "partial-save",
        {
          canRetry: true,
          recovery: {
            adapterId,
            base,
            next,
            persistedFiles: [...persistedFiles],
            failedFile,
            eventTimestamp,
            expected: expectedSnapshot,
            observed: observedSnapshot,
            ambiguous: false,
            observationUnavailable: false,
            canRetry: true,
          },
        },
      );
      this.name = "PartialSaveError";
    }
  }

  class AmbiguousSaveError extends BundleStorageError {
    constructor({
      adapterId,
      base,
      next,
      persistedFiles,
      failedFile,
      eventTimestamp,
      expected,
      observed = null,
      observationUnavailable = false,
    }) {
      const operation = observationUnavailable
        ? `could not be observed after ${failedFile} stopped`
        : `did not match the reviewed state after ${failedFile} stopped`;
      super(
        `The result of the bundle save ${operation}. `
          + "Reload, compare, or export before continuing; automatic retry is unavailable.",
        "write-ambiguous",
        {
          canRetry: false,
          recovery: {
            adapterId,
            base,
            next,
            persistedFiles: [...persistedFiles],
            failedFile,
            eventTimestamp,
            expected: snapshot(expected),
            observed: observed === null ? null : snapshot(observed),
            ambiguous: true,
            observationUnavailable,
            canRetry: false,
          },
        },
      );
      this.name = "AmbiguousSaveError";
    }
  }

  class DisconnectedStorageError extends BundleStorageError {
    constructor(adapterId, operation) {
      super(
        `${adapterId} is no longer connected to a board. Reopen a target before "${operation}".`,
        "storage-disconnected",
        { canRetry: false },
      );
      this.name = "DisconnectedStorageError";
      this.adapterId = adapterId;
      this.operation = operation;
    }
  }

  function assertBundle(bundle, label) {
    if (!bundle || typeof bundle !== "object") {
      throw new TypeError(`${label} must contain the complete Markdown bundle.`);
    }
    for (const fileName of BUNDLE_FILES) {
      if (typeof bundleSource(bundle, fileName) !== "string") {
        throw new TypeError(`${label} must contain ${fileName} as a string.`);
      }
    }
  }

  function assertSaveBase(current, base, recovery = null) {
    assertBundle(current, "The current bundle");
    assertBundle(base, "The save base");
    if (!recovery) {
      for (const fileName of BUNDLE_FILES) {
        if (bundleSource(current, fileName) !== bundleSource(base, fileName)) {
          throw new StaleBundleError(fileName);
        }
      }
      if (!revisionsMatch(current, base)) {
        throw new StaleBundleError(BUNDLE_FILES[0]);
      }
      return;
    }

    if (recovery.ambiguous) {
      throw new AmbiguousSaveError({
        ...recovery,
        observed: recovery.observed ?? null,
        observationUnavailable: recovery.observationUnavailable === true,
      });
    }
    assertBundle(recovery.base, "The partial-save recovery base");
    assertBundle(recovery.next, "The partial-save recovery destination");
    if (!Array.isArray(recovery.persistedFiles)) {
      throw new TypeError("Partial-save recovery must report persisted files.");
    }
    const persisted = new Set(recovery.persistedFiles);
    for (const fileName of recovery.persistedFiles) {
      if (!BUNDLE_FILES.includes(fileName)) {
        throw new TypeError(`Partial-save recovery contains unknown file ${fileName}.`);
      }
    }
    if (recovery.expected) {
      assertBundle(recovery.expected, "The partial-save recovery snapshot");
    }
    for (const fileName of BUNDLE_FILES) {
      if (bundleSource(recovery.base, fileName) !== bundleSource(base, fileName)) {
        throw new StaleBundleError(fileName, recovery);
      }
      const expected = persisted.has(fileName)
        ? bundleSource(recovery.next, fileName)
        : bundleSource(base, fileName);
      if (bundleSource(current, fileName) !== expected) {
        throw new StaleBundleError(fileName, recovery);
      }
    }
    if (recovery.expected && !snapshotsMatch(current, recovery.expected)) {
      throw new StaleBundleError(BUNDLE_FILES[0], recovery);
    }
  }

  async function persistBundleChanges({
    adapterId,
    base,
    next,
    changedFiles,
    eventTimestamp,
    recovery = null,
    read,
    writeFile,
  }) {
    assertBundle(base, "The save base");
    assertBundle(next, "The save destination");
    if (typeof read !== "function") {
      throw new TypeError("A bundle save requires a complete-bundle read operation.");
    }
    if (typeof writeFile !== "function") {
      throw new TypeError("A bundle save requires a file write operation.");
    }
    const requiredFiles = BUNDLE_FILES.filter(
      (fileName) => bundleSource(base, fileName) !== bundleSource(next, fileName),
    );
    const changes = BUNDLE_FILES.filter((fileName) => changedFiles.includes(fileName));
    if (changes.some((fileName, index) => requiredFiles[index] !== fileName)
      || changes.length !== requiredFiles.length
      || changedFiles.some((fileName) => !BUNDLE_FILES.includes(fileName))
      || new Set(changedFiles).size !== changedFiles.length) {
      throw new TypeError("A bundle save must include every changed file in deterministic order.");
    }
    if (recovery && recovery.adapterId !== adapterId) {
      throw new StaleBundleError(recovery.failedFile || BUNDLE_FILES[0], recovery);
    }
    if (recovery && recovery.eventTimestamp !== eventTimestamp) {
      throw new StaleBundleError(recovery.failedFile || BUNDLE_FILES[0], recovery);
    }
    if (recovery) {
      assertBundle(recovery.next, "The partial-save recovery destination");
      for (const fileName of BUNDLE_FILES) {
        if (bundleSource(recovery.next, fileName) !== bundleSource(next, fileName)) {
          throw new StaleBundleError(fileName, recovery);
        }
      }
    }

    const persistedFiles = [...(recovery?.persistedFiles ?? [])];
    if (persistedFiles.some((fileName, index) => changes[index] !== fileName)) {
      throw new StaleBundleError(recovery?.failedFile || BUNDLE_FILES[0], recovery);
    }
    let observed = await read();
    assertBundle(observed, "The stored bundle");
    assertSaveBase(observed, base, recovery);

    for (let index = persistedFiles.length; index < changes.length; index += 1) {
      const fileName = changes[index];
      let current;
      try {
        current = await read();
        assertBundle(current, "The stored bundle");
      } catch (error) {
        if (persistedFiles.length === 0) throw error;
        throw new AmbiguousSaveError({
          adapterId,
          base,
          next,
          persistedFiles,
          failedFile: fileName,
          eventTimestamp,
          expected: observed,
          observed: null,
          observationUnavailable: true,
        });
      }
      if (!snapshotsMatch(current, observed)) {
        const partial = makeRecovery({
          adapterId,
          base,
          next,
          persistedFiles,
          failedFile: fileName,
          eventTimestamp,
          expected: observed,
          observed: current,
          ambiguous: false,
          observationUnavailable: false,
        });
        throw new StaleBundleError(firstChangedFile(current, observed), partial);
      }
      observed = snapshot(current);
      const expectedAfter = snapshot(observed);
      if (fileName === BUNDLE_FILES[0]) expectedAfter.boardSource = next.boardSource;
      if (fileName === BUNDLE_FILES[1]) expectedAfter.configSource = next.configSource;
      if (fileName === BUNDLE_FILES[2]) expectedAfter.historySource = next.historySource;
      try {
        await writeFile(fileName, bundleSource(next, fileName));
      } catch {
        let after;
        try {
          after = await read();
          assertBundle(after, "The stored bundle after the failed write");
        } catch {
          throw new AmbiguousSaveError({
            adapterId,
            base,
            next,
            persistedFiles,
            failedFile: fileName,
            eventTimestamp,
            expected: observed,
            observed: null,
            observationUnavailable: true,
          });
        }
        if (snapshotsMatch(after, observed)) {
          throw new PartialSaveError({
            adapterId,
            base,
            next,
            persistedFiles,
            failedFile: fileName,
            eventTimestamp,
            expected: observed,
            observed: after,
          });
        }
        if (bundleSourcesMatch(after, expectedAfter)) {
          persistedFiles.push(fileName);
          observed = snapshot(after);
          continue;
        }
        throw new AmbiguousSaveError({
          adapterId,
          base,
          next,
          persistedFiles,
          failedFile: fileName,
          eventTimestamp,
          expected: expectedAfter,
          observed: after,
          observationUnavailable: false,
        });
      }
      let after;
      try {
        after = await read();
        assertBundle(after, "The stored bundle after the write");
      } catch {
        throw new AmbiguousSaveError({
          adapterId,
          base,
          next,
          persistedFiles,
          failedFile: fileName,
          eventTimestamp,
          expected: expectedAfter,
          observed: null,
          observationUnavailable: true,
        });
      }
      if (!bundleSourcesMatch(after, expectedAfter)) {
        const partial = makeRecovery({
          adapterId,
          base,
          next,
          persistedFiles,
          failedFile: fileName,
          eventTimestamp,
          expected: expectedAfter,
          observed: after,
          ambiguous: false,
          observationUnavailable: false,
        });
        throw new StaleBundleError(firstChangedFile(after, expectedAfter), partial);
      }
      persistedFiles.push(fileName);
      observed = snapshot(after);
    }
    let final;
    try {
      final = await read();
      assertBundle(final, "The final stored bundle");
    } catch {
      throw new AmbiguousSaveError({
        adapterId,
        base,
        next,
        persistedFiles,
        failedFile: changes.at(-1) || BUNDLE_FILES[0],
        eventTimestamp,
        expected: observed,
        observed: null,
        observationUnavailable: true,
      });
    }
    if (!bundleSourcesMatch(final, next) || !snapshotsMatch(final, observed)) {
      const partial = makeRecovery({
        adapterId,
        base,
        next,
        persistedFiles,
        failedFile: changes.at(-1) || BUNDLE_FILES[0],
        eventTimestamp,
        expected: observed,
        observed: final,
        ambiguous: false,
        observationUnavailable: false,
      });
      throw new StaleBundleError(firstChangedFile(final, observed), partial);
    }
    return [...persistedFiles];
  }

  function makeRecovery({
    adapterId,
    base,
    next,
    persistedFiles,
    failedFile,
    eventTimestamp,
    expected,
    observed,
    ambiguous,
    observationUnavailable,
  }) {
    return {
      adapterId,
      base: snapshot(base),
      next: snapshot(next),
      persistedFiles: [...persistedFiles],
      failedFile,
      eventTimestamp,
      expected: snapshot(expected),
      observed: observed === null ? null : snapshot(observed),
      ambiguous,
      observationUnavailable,
      canRetry: false,
    };
  }

  function serializeError(error) {
    if (error instanceof BundleStorageError) {
      return {
        message: error.message,
        code: error.code,
        canRetry: error.canRetry,
        recovery: error.recovery,
      };
    }
    return {
      message: "The storage operation failed. Reload the bundle and try again.",
      code: "storage-error",
      canRetry: false,
      recovery: null,
    };
  }

  return Object.freeze({
    BUNDLE_FILES,
    AmbiguousSaveError,
    BundleStorageError,
    DisconnectedStorageError,
    PartialSaveError,
    StaleBundleError,
    UnsupportedStorageOperationError,
    assertBundle,
    assertSaveBase,
    bundleSource,
    createCapabilities,
    createDescriptor,
    persistBundleChanges,
    serializeError,
  });
});
