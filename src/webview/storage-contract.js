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
    "conditionalWrite",
  ]);

  const CAPABILITY_DEFAULTS = Object.freeze(
    Object.fromEntries(CAPABILITY_KEYS.map((key) => [key, false])),
  );

  function bundleSource(bundle, fileName) {
    if (fileName === BUNDLE_FILES[0]) return bundle.boardSource;
    if (fileName === BUNDLE_FILES[1]) return bundle.configSource;
    if (fileName === BUNDLE_FILES[2]) return bundle.historySource;
    throw new Error(`Unknown board file: ${fileName}`);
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
        : `${fileName} changed outside LedgerBoard. The board files used for the save are out of date. Reload before saving.`;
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
        `The save is incomplete because ${failedFile} could not be saved. `
          + `Files saved: ${persisted}. Remaining files: ${remaining.join(", ")}. `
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

  function snapshotChangedFiles(current, expected) {
    assertBundle(current, "The current board files");
    assertBundle(expected, "The expected board files");
    const changed = BUNDLE_FILES.filter((fileName) => (
      bundleSource(current, fileName) !== bundleSource(expected, fileName)
      || current.revision?.files?.[fileName] !== expected.revision?.files?.[fileName]
    ));
    if (current.revision?.aggregate !== expected.revision?.aggregate) {
      const completeFileRevisions = BUNDLE_FILES.every((name) =>
        typeof current.revision?.files?.[name] === "string"
        && typeof expected.revision?.files?.[name] === "string");
      if (!completeFileRevisions || changed.length === 0) return [...BUNDLE_FILES];
    }
    return changed;
  }

  function canReconcileSave(error) {
    return error?.code === "stale-conflict" && Boolean(error.current) && !error.documentDiskDivergence
      && (!error.recovery || Boolean(error.recovery.observed) && !error.recovery.observationUnavailable);
  }

  function assertRevisions(snapshot, capabilities) {
    if (!capabilities.revisions) return;
    const revision = snapshot.revision;
    const aggregate = typeof revision?.aggregate === "string" && revision.aggregate.length > 0;
    const perFile = BUNDLE_FILES.every((name) =>
      typeof revision?.files?.[name] === "string" && revision.files[name].length > 0);
    if (!aggregate && !perFile) {
      throw new BundleStorageError("The storage did not provide a version for all three board files.", "revision-mismatch");
    }
  }

  class SaveConflictError extends BundleStorageError {
    constructor(
      current,
      expected,
      base,
      next,
      recovery = null,
      { currentLabel = "Stored files", expectedLabel = "Files you checked" } = {},
    ) {
      const changedFiles = snapshotChangedFiles(current, expected);
      super(
        `The board files you checked changed: ${changedFiles.join(", ")}. Keep local changes, reload, or download a comparison before replacing.`,
        "stale-conflict",
        { recovery },
      );
      this.expected = expected;
      this.changedFiles = changedFiles;
      this.current = current;
      this.currentLabel = currentLabel;
      this.expectedLabel = expectedLabel;
      this.documentDiskDivergence = currentLabel === "Stored files"
        && expectedLabel === "Open editor buffers";
      this.base = base;
      this.next = next;
    }
  }

  class IncompleteWriteError extends BundleStorageError {
    constructor(message, code, recovery, canRetry, current) {
      super(message, code, { recovery, canRetry });
      this.current = current;
    }
  }

  async function commitReviewedBundle({
    adapterId, capabilities, operationId, eventTimestamp, base, reviewed, next, events,
    changedFiles, validate, read: readBundle, writeFile, recovery = null, signal,
  }) {
    async function read() {
      for (let delay = 25; ; delay *= 2) {
        try { return await readBundle(); } catch (error) {
          if (delay > 200 || !["NotReadableError", "NotFoundError", "FileNotFound", "Unavailable", "missing-bundle-file"]
            .some((code) => code === error?.name || code === error?.code)) throw error;
          throwIfSaveAborted(signal);
          await new Promise((resolve) => setTimeout(resolve, delay));
          throwIfSaveAborted(signal);
        }
      }
    }
    throwIfSaveAborted(signal);
    assertBundle(base, "The save base");
    assertBundle(next, "The save destination");
    if (typeof validate !== "function") {
      throw new TypeError("A save requires a check of all three board files.");
    }
    try {
      validate(next);
    } catch (error) {
      throw new BundleStorageError(
        error instanceof Error
          ? error.message
          : "The board files could not be checked.",
        "validation-failure",
      );
    }
    if (capabilities.conditionalWrite && !capabilities.revisions) {
      throw new BundleStorageError("Conditional replacement requires provider revisions.", "unsupported-operation");
    }
    assertRevisions(base, capabilities);
    if (typeof operationId !== "string" || !operationId || typeof eventTimestamp !== "string"
      || !eventTimestamp || !Array.isArray(events)) {
      throw new TypeError("A save requires an operation ID, event timestamp, and prepared history events.");
    }
    if (!capabilities.conditionalWrite && !reviewed && !recovery) {
      throw new BundleStorageError(
        "This adapter requires explicit review before replacing files.",
        "review-required",
      );
    }
    const expected = recovery ? recovery.expected : (reviewed || base);
    assertBundle(expected, "The board files you checked");
    assertRevisions(expected, capabilities);
    if (recovery && (recovery.adapterId !== adapterId || recovery.operationId !== operationId
      || recovery.eventTimestamp !== eventTimestamp || recovery.ambiguous || recovery.canRetry === false
      || JSON.stringify(recovery.base) !== JSON.stringify(base)
      || JSON.stringify(recovery.next) !== JSON.stringify(next)
      || JSON.stringify(recovery.events) !== JSON.stringify(events))) {
      throw new BundleStorageError("This save cannot be retried safely. Compare or export the recovery data.", "retry-ineligible");
    }
    const persistedFiles = [...(recovery?.persistedFiles || [])];
    const files = BUNDLE_FILES.filter((name) => changedFiles.includes(name));
    const originalReview = reviewed || recovery?.reviewed || base;
    const requiredFiles = BUNDLE_FILES.filter((name) =>
      bundleSource(originalReview, name) !== bundleSource(next, name));
    if (JSON.stringify(files) !== JSON.stringify(requiredFiles)) {
      throw new BundleStorageError("The save does not include every changed file.", "validation-failure");
    }
    if (persistedFiles.some((file, index) => files[index] !== file)) {
      throw new BundleStorageError("The completed files are not a valid save prefix.", "retry-ineligible");
    }
    if (recovery && (
      snapshotChangedFiles(recovery.reviewed, originalReview).length > 0
      || files[persistedFiles.length] !== recovery.failedFile
      || BUNDLE_FILES.some((name) =>
        bundleSource(expected, name) !== bundleSource(persistedFiles.includes(name) ? next : originalReview, name)
        || (!persistedFiles.includes(name)
          && expected.revision?.files?.[name] !== originalReview.revision?.files?.[name]))
    )) {
      throw new BundleStorageError("The recorded partial state is not a valid save prefix.", "retry-ineligible");
    }
    let expectedSnapshot = expected;
    if (files.length === persistedFiles.length) {
      throwIfSaveAborted(signal);
      const current = await read();
      throwIfSaveAborted(signal);
      assertRevisions(current, capabilities);
      if (snapshotChangedFiles(current, expectedSnapshot).length) {
        throw new SaveConflictError(current, expectedSnapshot, base, next, recovery);
      }
      return { snapshot: current, persistedFiles };
    }
    for (const fileName of files.slice(persistedFiles.length)) {
      throwIfSaveAborted(signal);
      let current;
      try {
        current = await read();
        throwIfSaveAborted(signal);
        assertRevisions(current, capabilities);
      } catch (error) {
        throwIfSaveAborted(signal);
        if (!persistedFiles.length) throw error;
        const record = {
          adapterId, operationId, eventTimestamp, base, reviewed: originalReview, next, events,
          persistedFiles: [...persistedFiles], failedFile: fileName, expected: expectedSnapshot,
          observed: null, ambiguous: true, observationUnavailable: true, canRetry: false,
        };
        if (error instanceof SaveConflictError) {
          record.observationUnavailable = false;
          error.recovery = record;
          throw error;
        }
        throw new IncompleteWriteError(
          `The save stopped before ${fileName}; the current board files could not be read. Compare or download a copy before continuing.`,
          "write-ambiguous", record, false, null,
        );
      }
      if (snapshotChangedFiles(current, expectedSnapshot).length) {
        const partial = persistedFiles.length ? {
          adapterId, operationId, eventTimestamp, base, reviewed: originalReview, next, events, persistedFiles: [...persistedFiles],
          failedFile: fileName, expected: expectedSnapshot, observed: current,
          ambiguous: false, observationUnavailable: false, canRetry: false,
        } : recovery;
        throw new SaveConflictError(current, expectedSnapshot, base, next, partial);
      }
      const record = {
        adapterId, operationId, eventTimestamp, base, reviewed: originalReview, next, events, persistedFiles: [...persistedFiles],
        failedFile: fileName, expected: current, observed: current,
        ambiguous: false, observationUnavailable: false, canRetry: false,
      };
      let committedRevision;
      try {
        throwIfSaveAborted(signal);
        committedRevision = await writeFile(fileName, bundleSource(next, fileName), current.revision);
        throwIfSaveAborted(signal);
      } catch (error) {
        throwIfSaveAborted(signal);
        const persisted = persistedFiles.length ? persistedFiles.join(", ") : "none";
        const remaining = files.slice(persistedFiles.length).join(", ");
        let observed = null;
        try {
          observed = await read();
        } catch (readError) {
          if (readError instanceof SaveConflictError) {
            observed = readError.current;
          } else {
            record.observationUnavailable = true;
          }
        }
        record.observed = observed;
        const unchangedAfterFailure = observed !== null
          && snapshotChangedFiles(observed, current).length === 0;
        const explicitlyAmbiguous = error instanceof BundleStorageError
          && error.code === "write-ambiguous"
          && error.canRetry === false;
        record.canRetry = !explicitlyAmbiguous
          && unchangedAfterFailure
          && (!(error instanceof ProviderEventError) || error.notCommitted);
        record.ambiguous = !record.canRetry;
        throw new IncompleteWriteError(
          error instanceof ProviderEventError
            ? `${error.message} Files saved: ${persisted}. Remaining files: ${remaining}. Compare or download a copy before continuing.`
            : record.canRetry
            ? `The save stopped at ${fileName}. Files saved: ${persisted}. Remaining files: ${remaining}. Retry is available after checking all three board files.`
            : `The result of writing ${fileName} is unknown. Files saved: ${persisted}. Remaining files: ${remaining}. Reload, compare, or download a copy before continuing.`,
          error instanceof ProviderEventError && !record.canRetry
            ? error.code
            : record.canRetry
              ? "partial-write"
              : "write-ambiguous",
          record, record.canRetry, observed,
        );
      }
      let after;
      try {
        after = await read();
        throwIfSaveAborted(signal);
        assertRevisions(after, capabilities);
        if (capabilities.conditionalWrite) {
          assertRevisions({ ...after, revision: committedRevision }, capabilities);
        }
      } catch (error) {
        throwIfSaveAborted(signal);
        record.ambiguous = true;
        record.observationUnavailable = true;
        record.observed = null;
        record.canRetry = false;
        if (error instanceof SaveConflictError) {
          record.observationUnavailable = false;
          error.recovery = record;
          throw error;
        }
        throw new IncompleteWriteError(
          `The result of writing ${fileName} could not be verified. Reload, compare, or export before continuing.`,
          "write-ambiguous",
          record, false, null,
        );
      }
      const expectedAfter = { ...current };
      if (fileName === BUNDLE_FILES[0]) expectedAfter.boardSource = next.boardSource;
      if (fileName === BUNDLE_FILES[1]) expectedAfter.configSource = next.configSource;
      if (fileName === BUNDLE_FILES[2]) expectedAfter.historySource = next.historySource;
      if (committedRevision) {
        expectedAfter.revision = committedRevision;
      } else if (current.revision) {
        expectedAfter.revision = {
          aggregate: after.revision?.aggregate,
          files: { ...current.revision.files, [fileName]: after.revision?.files?.[fileName] },
        };
      }
      if (snapshotChangedFiles(after, expectedAfter).length) {
        record.ambiguous = true;
        record.observed = after;
        record.canRetry = false;
        throw new SaveConflictError(after, expectedAfter, base, next, record);
      }
      persistedFiles.push(fileName);
      expectedSnapshot = after;
    }
    throwIfSaveAborted(signal);
    return { snapshot: expectedSnapshot, persistedFiles };
  }

  function throwIfSaveAborted(signal) {
    if (signal?.aborted) signal.throwIfAborted();
  }

  class MissingBundleFileError extends BundleStorageError {
    constructor(fileName) {
      super(`${fileName} is missing from the selected board files.`, "missing-bundle-file");
      this.fileName = fileName;
    }
  }

  class ProviderEventError extends BundleStorageError {
    constructor(code, notCommitted = false) {
      const messages = {
        "revision-mismatch": "The provider revision changed.",
        "provider-conflict": "The provider reported a conflicting change.",
        "reconnect-required": "The storage connection needs to be restored.",
        "offline-pending": "Changes remain pending while storage is offline.",
      };
      if (!Object.hasOwn(messages, code)) throw new TypeError("Unknown provider event.");
      super(messages[code], code);
      this.notCommitted = notCommitted === true;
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
        : `did not match the files you checked after ${failedFile} stopped`;
      super(
        `The result of saving the board files ${operation}. `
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
      throw new TypeError(`${label} must contain all three Markdown board files.`);
    }
    for (const fileName of BUNDLE_FILES) {
      if (typeof bundleSource(bundle, fileName) !== "string") {
        throw new TypeError(`${label} must contain ${fileName} as a string.`);
      }
    }
  }

  function assertSaveBase(current, base, recovery = null) {
    assertBundle(current, "The current board files");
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
      throw new TypeError("Partial-save recovery must report which files were saved.");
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
      throw new TypeError("Saving a board requires reading all three board files.");
    }
    if (typeof writeFile !== "function") {
      throw new TypeError("Saving a board requires writing the files.");
    }
    const requiredFiles = BUNDLE_FILES.filter(
      (fileName) => bundleSource(base, fileName) !== bundleSource(next, fileName),
    );
    const changes = BUNDLE_FILES.filter((fileName) => changedFiles.includes(fileName));
    if (changes.some((fileName, index) => requiredFiles[index] !== fileName)
      || changes.length !== requiredFiles.length
      || changedFiles.some((fileName) => !BUNDLE_FILES.includes(fileName))
      || new Set(changedFiles).size !== changedFiles.length) {
      throw new TypeError("Saving a board must include every changed file in the same order each time.");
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
    assertBundle(observed, "The stored board files");
    assertSaveBase(observed, base, recovery);

    for (let index = persistedFiles.length; index < changes.length; index += 1) {
      const fileName = changes[index];
      let current;
      try {
        current = await read();
        assertBundle(current, "The stored board files");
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
          assertBundle(after, "The stored board files after the failed write");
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
        assertBundle(after, "The stored board files after the write");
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
      assertBundle(final, "The final stored board files");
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
        ...(error instanceof SaveConflictError ? {
          changedFiles: error.changedFiles,
          current: error.current,
          expected: error.expected,
          currentLabel: error.currentLabel,
          expectedLabel: error.expectedLabel,
          documentDiskDivergence: error.documentDiskDivergence,
          base: error.base,
          next: error.next,
        } : error instanceof IncompleteWriteError ? { current: error.current }
          : error instanceof MissingBundleFileError ? { fileName: error.fileName } : {}),
      };
    }
    return {
      message: "The storage operation failed. Reload the board files and try again.",
      code: "storage-error",
      canRetry: false,
      recovery: null,
    };
  }

  const EXTERNAL_CHANGE_TIMING = Object.freeze({
    quietMs: 250,
    stabilityMs: 150,
    maxWaitMs: 2000,
    maxAttempts: 6,
  });

  /**
   * Turns raw file-change notifications into one report per stable external
   * edit. Each notification restarts a short quiet period, bounded by
   * `maxWaitMs`, so a burst of writes settles once. The bundle is then read
   * twice, `stabilityMs` apart, and is only reported when both reads agree,
   * so a file that is still being written is never parsed. Content equal to
   * the last acknowledged bundle, such as LedgerBoard's own save, is dropped,
   * and `hold()` defers settling while the host is writing the bundle itself.
   */
  function createExternalChangeMonitor({
    read,
    onChange,
    onError,
    quietMs = EXTERNAL_CHANGE_TIMING.quietMs,
    stabilityMs = EXTERNAL_CHANGE_TIMING.stabilityMs,
    maxWaitMs = EXTERNAL_CHANGE_TIMING.maxWaitMs,
    maxAttempts = EXTERNAL_CHANGE_TIMING.maxAttempts,
    setTimer = (callback, delay) => setTimeout(callback, delay),
    clearTimer = (handle) => clearTimeout(handle),
  }) {
    const pending = new Set();
    let known = null;
    let quietTimer = null;
    let deadlineTimer = null;
    let holds = 0;
    let settling = false;
    let disposed = false;

    function clearTimers() {
      if (quietTimer !== null) clearTimer(quietTimer);
      if (deadlineTimer !== null) clearTimer(deadlineTimer);
      quietTimer = null;
      deadlineTimer = null;
    }

    function schedule() {
      if (disposed) return;
      if (quietTimer !== null) clearTimer(quietTimer);
      quietTimer = setTimer(trigger, quietMs);
      if (deadlineTimer === null) deadlineTimer = setTimer(trigger, maxWaitMs);
    }

    function trigger() {
      clearTimers();
      if (holds > 0 || settling) return;
      void settle();
    }

    function wait() {
      return new Promise((resolve) => {
        setTimer(resolve, stabilityMs);
      });
    }

    async function attemptRead() {
      try {
        return { bundle: snapshot(await read()) };
      } catch (error) {
        return { error };
      }
    }

    async function readStableBundle() {
      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        const first = await attemptRead();
        await wait();
        if (disposed || holds > 0) return null;
        const second = await attemptRead();
        if (first.bundle && second.bundle && bundleSourcesMatch(first.bundle, second.bundle)) {
          return second;
        }
        if (attempt === maxAttempts) return second.error ? second : { unstable: true };
      }
    }

    async function settle() {
      settling = true;
      const fileNames = [...pending];
      pending.clear();
      const outcome = await readStableBundle();
      settling = false;
      if (disposed) return;
      if (!outcome || outcome.unstable) {
        fileNames.forEach((fileName) => pending.add(fileName));
      } else if (outcome.error) {
        known = null;
        onError({ error: outcome.error, fileNames });
      } else if (!known || !bundleSourcesMatch(known, outcome.bundle)) {
        const changed = known
          ? BUNDLE_FILES.filter((fileName) =>
            bundleSource(known, fileName) !== bundleSource(outcome.bundle, fileName))
          : fileNames;
        known = outcome.bundle;
        onChange({ bundle: outcome.bundle, fileNames: changed });
      }
      if (pending.size > 0 && holds === 0) schedule();
    }

    return Object.freeze({
      notify(fileName) {
        if (disposed) return;
        pending.add(fileName);
        if (!settling) schedule();
      },
      acknowledge(bundle) {
        known = snapshot(bundle);
      },
      hold() {
        holds += 1;
        let released = false;
        return () => {
          if (released) return;
          released = true;
          holds -= 1;
          if (holds === 0 && pending.size > 0 && !settling) schedule();
        };
      },
      dispose() {
        disposed = true;
        clearTimers();
        pending.clear();
      },
    });
  }

  return Object.freeze({
    BUNDLE_FILES,
    EXTERNAL_CHANGE_TIMING,
    AmbiguousSaveError,
    BundleStorageError,
    DisconnectedStorageError,
    PartialSaveError,
    StaleBundleError,
    UnsupportedStorageOperationError,
    MissingBundleFileError,
    ProviderEventError,
    SaveConflictError,
    assertBundle,
    assertSaveBase,
    bundleSource,
    createCapabilities,
    createDescriptor,
    createExternalChangeMonitor,
    persistBundleChanges,
    commitReviewedBundle,
    canReconcileSave,
    serializeError,
  });
});
