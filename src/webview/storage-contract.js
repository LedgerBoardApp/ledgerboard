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
      const recoveryText = recovery
        ? `${fileName} is stale. The partial-save recovery state no longer matches the stored files. Reload before retrying.`
        : `${fileName} changed outside LedgerBoard. The complete base bundle is stale. Reload before saving.`;
      super(
        recoveryText,
        "stale-bundle",
        { canRetry: false },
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
    constructor({ adapterId, base, next, persistedFiles, failedFile, eventTimestamp }) {
      const persisted = persistedFiles.length > 0 ? persistedFiles.join(", ") : "none";
      const remaining = BUNDLE_FILES
        .filter((fileName) => bundleSource(base, fileName) !== bundleSource(next, fileName))
        .filter((fileName) => !persistedFiles.includes(fileName));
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
          },
        },
      );
      this.name = "PartialSaveError";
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
      return;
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
  }

  async function persistBundleChanges({
    adapterId,
    base,
    next,
    changedFiles,
    eventTimestamp,
    recovery = null,
    writeFile,
  }) {
    assertBundle(base, "The save base");
    assertBundle(next, "The save destination");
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
    const changes = BUNDLE_FILES.filter((fileName) => changedFiles.includes(fileName));
    for (const fileName of changes) {
      if (persistedFiles.includes(fileName)) continue;
      try {
        await writeFile(fileName, bundleSource(next, fileName));
        persistedFiles.push(fileName);
      } catch {
        throw new PartialSaveError({
          adapterId,
          base,
          next,
          persistedFiles,
          failedFile: fileName,
          eventTimestamp,
        });
      }
    }
    return [...persistedFiles];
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
      message: error instanceof Error ? error.message : String(error),
      code: "storage-error",
      canRetry: false,
      recovery: null,
    };
  }

  return Object.freeze({
    BUNDLE_FILES,
    BundleStorageError,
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
