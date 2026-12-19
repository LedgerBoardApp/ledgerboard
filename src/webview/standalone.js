(function initializeStandaloneHost() {
  "use strict";

  if (typeof window.acquireVsCodeApi === "function") return;

  const storage = window.LedgerBoardStorage;
  const oneDrive = window.LedgerBoardOneDrive;
  const googleDrive = window.LedgerBoardGoogleDrive;
  if (oneDrive && oneDrive.captureOAuthCallback()) {
    window.__ledgerboardOneDriveOAuthCallback = true;
    return;
  }
  if (googleDrive?.captureOAuthCallback?.()) {
    window.__ledgerboardGoogleDriveOAuthCallback = true;
    return;
  }
  const FILES = {
    board: "BOARD.md",
    config: "KANBAN-CONFIG.md",
    history: "KANBAN-HISTORY.md",
  };
  const DIRECTORY_DATABASE = "ledgerboard-standalone";
  const DIRECTORY_STORE = "directory";
  const DIRECTORY_KEY = "selected-directory";
  const DIAGRAM_DIRECTORY_KEY = "diagram-directory";
  let directoryHandle = null;
  let normalizationDirectory = null;
  let importedBundle = null;
  let providerAdapter = null;
  let providerConnected = false;
  let rememberedHandle = null;
  let directoryPersistenceAvailable = canRememberDirectories();
  let pendingSaveRecovery = null;
  let viewState = null;
  let stagedSave = null;
  let stagedRecovery = null;
  let nextOperation = 0;
  let activeSaveOperation = null;
  let connectionAttempt = 0;
  let folderWatch = null;
  const FOLDER_POLL_INTERVAL_MS = 1000;

  function storageDescriptor(imported = Boolean(importedBundle)) {
    if (providerAdapter) return providerAdapter.descriptor;
    return storage.createDescriptor(
      imported ? "browser-import" : "browser-folder",
      {
        directoryPersistence: !imported && directoryPersistenceAvailable,
        externalChangeDetection: !imported,
        revisions: false,
        offlineQueueing: false,
        deletion: false,
        multiFileTransactions: false,
        conditionalWrite: false,
      },
    );
  }

  function providerName(adapter = providerAdapter) {
    if (adapter?.descriptor?.adapterId === "onedrive-app-folder") return "OneDrive";
    if (adapter?.descriptor?.adapterId === "google-drive-appdata") return "Google Drive";
    return "Connected provider";
  }

  function providerStorageMode(adapter = providerAdapter) {
    if (adapter?.descriptor?.adapterId === "onedrive-app-folder") return "onedrive";
    if (adapter?.descriptor?.adapterId === "google-drive-appdata") return "google-drive";
    return "provider";
  }

  function providerRootName(adapter = providerAdapter) {
    if (adapter?.descriptor?.adapterId === "google-drive-appdata") return "Google Drive app data";
    if (adapter?.descriptor?.adapterId === "onedrive-app-folder") return "OneDrive app folder";
    return "Connected provider";
  }

  async function disconnectProviderAdapter() {
    const adapter = providerAdapter;
    if (!adapter) return;
    try {
      await adapter.disconnect();
    } finally {
      if (providerAdapter === adapter) {
        providerAdapter = null;
        providerConnected = false;
      }
    }
  }

  function dispatch(data) {
    window.dispatchEvent(new MessageEvent("message", { data }));
  }

  function throwIfSaveAborted(signal) {
    if (!signal?.aborted) return;
    if (typeof signal.throwIfAborted === "function") signal.throwIfAborted();
    const error = new DOMException("The save operation was cancelled.", "AbortError");
    throw error;
  }

  function beginSaveOperation(requestId) {
    activeSaveOperation?.controller.abort();
    activeSaveOperation = null;
    if (!requestId) return null;
    const operation = {
      requestId,
      controller: new AbortController(),
    };
    activeSaveOperation = operation;
    return operation;
  }

  function isCurrentSaveOperation(operation) {
    return !operation || activeSaveOperation === operation;
  }

  function finishSaveOperation(requestId) {
    if (!requestId || activeSaveOperation?.requestId === requestId) {
      activeSaveOperation = null;
    }
  }

  function errorMessage(error) {
    return error instanceof Error ? error.message : String(error);
  }

  function canRememberDirectories() {
    return Boolean(window.indexedDB);
  }

  function canChooseDirectories() {
    return Boolean(window.isSecureContext)
      && typeof window.showDirectoryPicker === "function";
  }

  function openDirectoryDatabase() {
    if (!canRememberDirectories()) {
      return Promise.reject(new Error("This browser cannot remember a board folder."));
    }
    return new Promise((resolve, reject) => {
      const request = window.indexedDB.open(DIRECTORY_DATABASE, 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(DIRECTORY_STORE)) {
          request.result.createObjectStore(DIRECTORY_STORE);
        }
      };
      request.onerror = () => reject(request.error);
      request.onsuccess = () => resolve(request.result);
    });
  }

  async function readRememberedDirectory(key = DIRECTORY_KEY) {
    const database = await openDirectoryDatabase();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(DIRECTORY_STORE, "readonly");
      const request = transaction.objectStore(DIRECTORY_STORE).get(key);
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        database.close();
        resolve(request.result ?? null);
      };
    });
  }

  async function rememberDirectory(handle, key = DIRECTORY_KEY) {
    const database = await openDirectoryDatabase();
    await new Promise((resolve, reject) => {
      const transaction = database.transaction(DIRECTORY_STORE, "readwrite");
      const STORE = transaction.objectStore(DIRECTORY_STORE);
      STORE.put({ handle }, key);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
      transaction.oncomplete = () => resolve();
    });
    database.close();
    if (key === DIRECTORY_KEY) rememberedHandle = handle;
  }

  async function forgetDirectory() {
    if (canRememberDirectories()) {
      const database = await openDirectoryDatabase();
      await new Promise((resolve, reject) => {
        const transaction = database.transaction(DIRECTORY_STORE, "readwrite");
        const STORE = transaction.objectStore(DIRECTORY_STORE);
        STORE.delete(DIRECTORY_KEY);
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error);
        transaction.oncomplete = () => resolve();
      });
      database.close();
    }
    directoryHandle = null;
    rememberedHandle = null;
  }

  async function directoryPermission(handle) {
    if (!handle || typeof handle.queryPermission !== "function") return "unknown";
    try {
      return await handle.queryPermission({ mode: "readwrite" });
    } catch {
      return "unknown";
    }
  }

  async function reportDirectoryState({ refresh = false, message = "" } = {}) {
    let canPersist = directoryPersistenceAvailable;
    if (refresh && canPersist) {
      try {
        const saved = await readRememberedDirectory();
        rememberedHandle = saved?.handle ?? null;
      } catch {
        canPersist = false;
        directoryPersistenceAvailable = false;
        rememberedHandle = null;
        message ||= "This browser could not read a remembered folder handle.";
      }
    }
    const permission = rememberedHandle
      ? await directoryPermission(rememberedHandle)
      : "unavailable";
    dispatch({
      type: "directoryState",
      canChoose: canChooseDirectories(),
      canPersist,
      storageMode: providerAdapter ? providerStorageMode() : importedBundle ? "imported" : "direct",
      hasSavedBoard: Boolean(rememberedHandle),
      folderName: rememberedHandle?.name || "",
      permission,
      message,
      storage: storageDescriptor(),
    });
    return permission;
  }

  async function requiredFileHandle(directory, fileName) {
    try {
      return await directory.getFileHandle(fileName);
    } catch (error) {
      if (error instanceof DOMException && error.name === "NotFoundError") {
        throw new storage.MissingBundleFileError(fileName);
      }
      throw error;
    }
  }

  async function readText(handle) {
    return (await handle.getFile()).text();
  }

  async function readBundle(directory = directoryHandle) {
    if (providerAdapter && !directory) {
      const bundle = await providerAdapter.read();
      return {
        handles: null,
        bundle: {
          ...bundle,
          rootName: providerRootName(),
          storageMode: providerStorageMode(),
          needsExport: false,
        },
      };
    }
    if (!directory && importedBundle) {
      return {
        handles: null,
        bundle: {
          rootName: importedBundle.rootName,
          boardSource: importedBundle.boardSource,
          configSource: importedBundle.configSource,
          historySource: importedBundle.historySource,
          storageMode: "imported",
          needsExport: importedBundle.needsExport,
        },
      };
    }
    if (!directory) {
      throw new Error("Choose a board folder before loading files.");
    }
    const names = Object.values(FILES);
    const handles = await Promise.all(names.map(async (name) => {
      try {
        return await requiredFileHandle(directory, name);
      } catch (error) {
        if (error instanceof storage.MissingBundleFileError) return null;
        throw error;
      }
    }));
    if (handles.some((handle) => !handle)) {
      const error = new storage.MissingBundleFileError(
        names.find((name, index) => !handles[index]),
      );
      error.folderFiles = names.map((name, index) => ({ name, found: Boolean(handles[index]) }));
      error.folderName = directory.name || "Selected folder";
      throw error;
    }
    const [boardHandle, configHandle, historyHandle] = handles;
    const [boardSource, configSource, historySource] = await Promise.all([
      readText(boardHandle),
      readText(configHandle),
      readText(historyHandle),
    ]);
    return {
      handles: { boardHandle, configHandle, historyHandle },
      bundle: {
        rootName: directory.name || "Local board",
        boardSource,
        configSource,
        historySource,
        storageMode: "direct",
        needsExport: false,
      },
    };
  }

  function errorLine(error) {
    return error && typeof error === "object" && typeof error.line === "number" ? error.line : null;
  }

  function dispatchExternalFailure(error, fileNames, bundle) {
    const fileName = fileNames[0] ?? error?.fileName;
    dispatch({
      type: "externalChange",
      status: "invalid",
      fileName,
      fileNames: fileNames.length > 0 ? fileNames : [fileName].filter(Boolean),
      message: errorMessage(error),
      line: errorLine(error),
      canNormalize: Boolean(error && typeof error === "object" && error.canNormalize),
      ...(bundle ? { bundle } : {}),
    });
  }

  function stopFolderWatch() {
    if (!folderWatch) return;
    window.clearInterval(folderWatch.timer);
    folderWatch.monitor.dispose();
    folderWatch = null;
  }

  async function fileSignature(directory, fileName) {
    try {
      const file = await (await directory.getFileHandle(fileName)).getFile();
      const text = await file.text();
      if (window.crypto?.subtle) {
        const hash = await window.crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
        return Array.from(new Uint8Array(hash), (value) => value.toString(16).padStart(2, "0")).join("");
      }
      return `text:${text}`;
    } catch (error) {
      if (error instanceof DOMException && error.name === "NotFoundError") return "missing";
      return null;
    }
  }

  // Browsers expose no file watcher for a granted folder, so the open folder
  // is polled while the tab is visible. Content hashes avoid missing same-size
  // edits with identical metadata; the shared monitor confirms stable content.
  async function pollFolder(watch) {
    if (watch.polling || folderWatch !== watch || document.visibilityState === "hidden") return;
    watch.polling = true;
    try {
      for (const fileName of Object.values(FILES)) {
        const signature = await fileSignature(watch.directory, fileName);
        if (folderWatch !== watch || signature === null) continue;
        const previous = watch.signatures.get(fileName);
        watch.signatures.set(fileName, signature);
        if (previous !== undefined && previous !== signature) watch.monitor.notify(fileName);
      }
    } finally {
      watch.polling = false;
    }
  }

  function startFolderWatch(directory, bundle) {
    if (folderWatch?.directory === directory) {
      folderWatch.monitor.acknowledge(bundle);
      return;
    }
    stopFolderWatch();
    const watch = { directory, signatures: new Map(), polling: false, timer: null, monitor: null };
    watch.monitor = storage.createExternalChangeMonitor({
      read: async () => (await readBundle(directory)).bundle,
      onChange: ({ bundle: next, fileNames }) => {
        if (folderWatch !== watch) return;
        try {
          window.LedgerBoardModel.validateBundleSources(next.boardSource, next.configSource, next.historySource);
        } catch (error) {
          dispatchExternalFailure(error, fileNames, next);
          return;
        }
        dispatch({ type: "externalChange", status: "valid", fileName: fileNames[0], fileNames, bundle: next });
      },
      onError: ({ error, fileNames }) => {
        if (folderWatch === watch) dispatchExternalFailure(error, fileNames);
      },
    });
    watch.monitor.acknowledge(bundle);
    watch.timer = window.setInterval(() => void pollFolder(watch), FOLDER_POLL_INTERVAL_MS);
    folderWatch = watch;
    // Prime the signatures, then confirm nothing changed between the load and
    // the first poll; identical content is dropped by the monitor.
    void pollFolder(watch).then(() => {
      if (folderWatch === watch) watch.monitor.notify(FILES.board);
    });
  }

  function pollOpenFolder() {
    if (folderWatch) void pollFolder(folderWatch);
  }

  window.addEventListener("focus", pollOpenFolder);
  document.addEventListener("visibilitychange", pollOpenFolder);

  async function withFolderWatchHeld(operation) {
    const release = folderWatch?.monitor.hold();
    try {
      return await operation();
    } finally {
      release?.();
    }
  }

  async function sameDirectory(left, right) {
    if (left === right) return true;
    if (!left || !right || typeof left.isSameEntry !== "function") return false;
    try {
      return await left.isSameEntry(right);
    } catch {
      return false;
    }
  }

  async function load(directory = directoryHandle, resumeAttempt = null, replacing = false) {
    const loaded = await readBundle(directory);
    if (resumeAttempt !== null && resumeAttempt !== connectionAttempt) return false;
    let validation;
    try {
      validation = window.LedgerBoardModel.validateBundleSources(
        loaded.bundle.boardSource,
        loaded.bundle.configSource,
        loaded.bundle.historySource,
      );
    } catch (error) {
      if (error.canNormalize && !directoryHandle && !importedBundle && !providerAdapter) {
        normalizationDirectory = directory;
      }
      throw error;
    }
    if (replacing && providerAdapter) {
      await disconnectProviderAdapter();
      if (resumeAttempt !== null && resumeAttempt !== connectionAttempt) return false;
      pendingSaveRecovery = null;
    }
    if (providerAdapter?.stagedRecovery && (
      !pendingSaveRecovery || pendingSaveRecovery.provider !== providerAdapter
    )) {
      pendingSaveRecovery = {
        provider: providerAdapter,
        directory: null,
        recovery: providerAdapter.stagedRecovery,
      };
    }
    const recoveryMatchesTarget = pendingSaveRecovery && (
      providerAdapter
        ? pendingSaveRecovery.provider === providerAdapter
          && pendingSaveRecovery.recovery?.adapterId === providerAdapter.descriptor.adapterId
        : await sameDirectory(pendingSaveRecovery.directory, directory)
    );
    if (resumeAttempt !== null && resumeAttempt !== connectionAttempt) return false;
    directoryHandle = directory;
    normalizationDirectory = null;
    let recovery = null;
    if (recoveryMatchesTarget) {
      recovery = pendingSaveRecovery.recovery;
      if (recovery.canRetry) {
        try {
          storage.assertSaveBase(
            loaded.bundle,
            recovery.base,
            recovery,
          );
        } catch {
          recovery = {
            ...recovery,
            observed: loaded.bundle,
            observationUnavailable: false,
            ambiguous: false,
            canRetry: false,
          };
          pendingSaveRecovery = { ...pendingSaveRecovery, recovery };
        }
      }
      stagedRecovery = recovery;
    } else if (pendingSaveRecovery) {
      pendingSaveRecovery = null;
      stagedRecovery = null;
      stagedSave = null;
    }
    const displayedBundle = recovery
      ? { ...loaded.bundle, ...recovery.next }
      : loaded.bundle;
    if (!recovery) {
      stagedSave = null;
      stagedRecovery = null;
    }
    if (loaded.bundle.storageMode === "direct" && directory) {
      startFolderWatch(directory, loaded.bundle);
    } else {
      stopFolderWatch();
    }
    dispatch({
      type: "load",
      bundle: {
        ...displayedBundle,
        storage: storageDescriptor(!directory && Boolean(importedBundle)),
        bundleVersion: validation.bundleVersion,
        declaredBundleVersion: validation.declaredBundleVersion,
        requiresMigration: validation.requiresMigration,
        warnings: validation.warnings,
        recovery,
      },
    });
    return true;
  }

  async function selectBoard() {
    if (!canChooseDirectories()) {
      throw new Error(
        "This browser cannot open local folders. Use a current offline installation of Chrome or Edge.",
      );
    }
    const attempt = connectionAttempt;
    const selected = await window.showDirectoryPicker({ mode: "readwrite" });
    if (attempt !== connectionAttempt || !await load(selected, attempt, true)) return;
    importedBundle = null;
    await rememberLoadedDirectory();
  }

  async function rememberLoadedDirectory() {
    if (importedBundle) {
      await reportDirectoryState();
      return;
    }
    if (!canRememberDirectories()) {
      await reportDirectoryState({
        message: "The folder is open, but this browser cannot remember it for another visit.",
      });
      return;
    }
    try {
      await rememberDirectory(directoryHandle);
      directoryPersistenceAvailable = true;
      await reportDirectoryState();
    } catch {
      directoryPersistenceAvailable = false;
      rememberedHandle = null;
      await reportDirectoryState({
        message: "The folder is open, but the browser could not remember it. It remains usable for this session.",
      });
    }
  }

  async function openRememberedBoard() {
    const attempt = connectionAttempt;
    if (!rememberedHandle) {
      throw new Error("No previous board folder is available. Choose a folder again.");
    }
    let permission = await directoryPermission(rememberedHandle);
    if (["prompt", "denied", "unknown"].includes(permission)
        && typeof rememberedHandle.requestPermission === "function") {
      permission = await rememberedHandle.requestPermission({ mode: "readwrite" });
    }
    if (permission !== "granted") {
      throw new Error("Folder access was not granted. Reauthorize previous board or choose another folder to try again.");
    }
    if (!await load(rememberedHandle, attempt, true)) return;
    importedBundle = null;
    await reportDirectoryState();
  }

  async function resumeRememberedBoard() {
    const attempt = connectionAttempt;
    const permission = await reportDirectoryState({ refresh: true });
    if (attempt !== connectionAttempt || !canChooseDirectories() || permission !== "granted") return;
    try {
      await load(rememberedHandle, attempt);
    } catch (error) {
      if (attempt === connectionAttempt) throw error;
    }
    await reportDirectoryState();
  }

  async function importBoardFiles(files) {
    const candidates = Array.from(files || []);
    if (candidates.length === 0) {
      throw new Error("No Markdown files were selected for import.");
    }
    const canonicalNames = new Set(Object.values(FILES));
    const selectedFiles = new Map();
    for (const file of candidates) {
      const fileName = file?.name?.split(/[\\/]/).at(-1);
      if (!canonicalNames.has(fileName)) continue;
      if (selectedFiles.has(fileName)) {
        throw new Error(`${fileName} appears more than once in the selected import.`);
      }
      selectedFiles.set(fileName, file);
    }
    const missing = [...canonicalNames].filter((fileName) => !selectedFiles.has(fileName));
    if (missing.length > 0) {
      throw new Error(`The imported bundle is missing ${missing.join(", ")}.`);
    }
    const [boardSource, configSource, historySource] = await Promise.all([
      selectedFiles.get(FILES.board).text(),
      selectedFiles.get(FILES.config).text(),
      selectedFiles.get(FILES.history).text(),
    ]);
    if (providerAdapter) {
      await disconnectProviderAdapter();
      pendingSaveRecovery = null;
    }
    window.LedgerBoardModel.validateBundleSources(boardSource, configSource, historySource);
    const folderName = selectedFiles.get(FILES.board).webkitRelativePath?.split("/")[0];
    directoryHandle = null;
    importedBundle = {
      rootName: folderName || "Imported board bundle",
      boardSource,
      configSource,
      historySource,
      needsExport: false,
    };
    await load();
    await reportDirectoryState({
      message: "Bundle loaded in this tab. Changes are not saved to the original folder until exported.",
    });
  }

  async function closeImportedBoard() {
    stopFolderWatch();
    importedBundle = null;
    directoryHandle = null;
    dispatch({ type: "disconnected" });
    await reportDirectoryState({
      message: "The imported bundle was closed without changing the original files.",
    });
  }

  async function disconnectBoard() {
    if (providerAdapter) {
      const name = providerName();
      let revocationWarning = "";
      try {
        await disconnectProviderAdapter();
      } catch {
        revocationWarning = " The local connection was cleared, but provider session "
          + "revocation could not be confirmed. Use the provider account controls to revoke access if needed.";
      }
      pendingSaveRecovery = null;
      stagedRecovery = null;
      dispatch({ type: "disconnected" });
      await reportDirectoryState({
        message: `${name} was disconnected. Provider files were not changed.${revocationWarning}${
          rememberedHandle
            ? ` ${rememberedHandle.name || "The remembered local board folder"} remains available.`
            : ""
        }`,
      });
      return;
    }
    stopFolderWatch();
    await forgetDirectory();
    dispatch({ type: "disconnected" });
    await reportDirectoryState({
      message: "The remembered folder was disconnected. LedgerBoard did not delete its files.",
    });
  }

  function writeUint16(target, offset, value) {
    target[offset] = value & 0xff;
    target[offset + 1] = (value >>> 8) & 0xff;
  }

  function writeUint32(target, offset, value) {
    target[offset] = value & 0xff;
    target[offset + 1] = (value >>> 8) & 0xff;
    target[offset + 2] = (value >>> 16) & 0xff;
    target[offset + 3] = (value >>> 24) & 0xff;
  }

  function concatenateBytes(parts) {
    const result = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
    let offset = 0;
    for (const part of parts) {
      result.set(part, offset);
      offset += part.length;
    }
    return result;
  }

  function crc32(bytes) {
    let crc = 0xffffffff;
    for (const byte of bytes) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit += 1) {
        crc = (crc & 1) !== 0
          ? (crc >>> 1) ^ 0xedb88320
          : crc >>> 1;
      }
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  function createStoredZip(entries) {
    const encoder = new TextEncoder();
    const localRecords = [];
    const centralRecords = [];
    let offset = 0;
    for (const { name, source } of entries) {
      const fileName = encoder.encode(name);
      const data = encoder.encode(source);
      const checksum = crc32(data);
      const localHeader = new Uint8Array(30);
      writeUint32(localHeader, 0, 0x04034b50);
      writeUint16(localHeader, 4, 20);
      writeUint16(localHeader, 6, 0x0800);
      writeUint16(localHeader, 8, 0);
      writeUint16(localHeader, 10, 0);
      writeUint16(localHeader, 12, 33);
      writeUint32(localHeader, 14, checksum);
      writeUint32(localHeader, 18, data.length);
      writeUint32(localHeader, 22, data.length);
      writeUint16(localHeader, 26, fileName.length);
      writeUint16(localHeader, 28, 0);
      localRecords.push(localHeader, fileName, data);

      const centralHeader = new Uint8Array(46);
      writeUint32(centralHeader, 0, 0x02014b50);
      writeUint16(centralHeader, 4, 20);
      writeUint16(centralHeader, 6, 20);
      writeUint16(centralHeader, 8, 0x0800);
      writeUint16(centralHeader, 10, 0);
      writeUint16(centralHeader, 12, 0);
      writeUint16(centralHeader, 14, 33);
      writeUint32(centralHeader, 16, checksum);
      writeUint32(centralHeader, 20, data.length);
      writeUint32(centralHeader, 24, data.length);
      writeUint16(centralHeader, 28, fileName.length);
      writeUint16(centralHeader, 30, 0);
      writeUint16(centralHeader, 32, 0);
      writeUint16(centralHeader, 34, 0);
      writeUint16(centralHeader, 36, 0);
      writeUint32(centralHeader, 38, 0);
      writeUint32(centralHeader, 42, offset);
      centralRecords.push(centralHeader, fileName);
      offset += localHeader.length + fileName.length + data.length;
    }
    const centralDirectoryOffset = offset;
    const centralDirectory = concatenateBytes(centralRecords);
    const end = new Uint8Array(22);
    writeUint32(end, 0, 0x06054b50);
    writeUint16(end, 4, 0);
    writeUint16(end, 6, 0);
    writeUint16(end, 8, entries.length);
    writeUint16(end, 10, entries.length);
    writeUint32(end, 12, centralDirectory.length);
    writeUint32(end, 16, centralDirectoryOffset);
    writeUint16(end, 20, 0);
    return concatenateBytes([...localRecords, centralDirectory, end]);
  }

  function createBundleArchive() {
    if (!importedBundle) {
      throw new Error("Only an imported in-memory bundle can be exported here.");
    }
    window.LedgerBoardModel.validateBundleSources(
      importedBundle.boardSource,
      importedBundle.configSource,
      importedBundle.historySource,
    );
    return createStoredZip([
      { name: FILES.board, source: importedBundle.boardSource },
      { name: FILES.config, source: importedBundle.configSource },
      { name: FILES.history, source: importedBundle.historySource },
    ]);
  }

  async function exportBundle(pendingBundle) {
    if (pendingBundle) {
      window.LedgerBoardModel.validateBundleSources(
        pendingBundle.boardSource,
        pendingBundle.configSource,
        pendingBundle.historySource,
      );
      dispatch({
        type: "exportBundle",
        archive: createStoredZip([
          { name: FILES.board, source: pendingBundle.boardSource },
          { name: FILES.config, source: pendingBundle.configSource },
          { name: FILES.history, source: pendingBundle.historySource },
        ]),
        fileName: "ledgerboard-pending-bundle.zip",
      });
      await reportDirectoryState({
        message: "A complete pending provider bundle was exported locally. Provider content was not changed.",
      });
      return;
    }
    if (providerAdapter) {
      const exported = await providerAdapter.export();
      dispatch({
        type: "exportBundle",
        archive: exported.bytes,
        fileName: exported.fileName,
      });
      await reportDirectoryState({
        message: "A complete connected-provider bundle was exported. Provider content was not changed.",
      });
      return;
    }
    const archive = createBundleArchive();
    importedBundle.needsExport = false;
    dispatch({
      type: "exportBundle",
      archive,
      fileName: "ledgerboard-board-bundle.zip",
    });
    await reportDirectoryState({
      message: "A complete bundle was exported. The downloaded archive must replace the original files deliberately.",
    });
  }

  async function writeText(handle, content, { writableOptions, beforeWrite } = {}) {
    const writable = await handle.createWritable(writableOptions);
    try {
      if (beforeWrite) await beforeWrite();
      await writable.write(content);
      await writable.close();
    } catch (error) {
      if (typeof writable.abort === "function") {
        try {
          await writable.abort();
        } catch {
          // Preserve the write error; readback classifies whether the commit is known.
        }
      }
      throw error;
    }
  }

  async function stageSave(request, options = {}) {
    throwIfSaveAborted(options.signal);
    if (providerAdapter) {
      const review = await providerAdapter.stageSave(request, options);
      return { ...review, adapterId: providerAdapter.descriptor.adapterId };
    }
    if (!request || !request.base) {
      throw new Error("LedgerBoard received an empty save request.");
    }
    if (stagedRecovery) throw new Error("Resolve the incomplete save before staging another replacement.");

    const current = await readBundle();
    const model = window.LedgerBoardModel;
    const eventTimestamp = new Date().toISOString();
    let plan;
    try {
      plan = request.merge
        ? model.planBundleMergeSave({ request, current: current.bundle, at: eventTimestamp })
        : model.planBundleSave({
          ...request,
          recovery: null,
          current: request.base,
          at: eventTimestamp,
        });
    } catch (error) {
      throw new storage.BundleStorageError(
        error instanceof Error
          ? error.message
          : "The intended bundle could not be validated.",
        "validation-failure",
      );
    }
    const stage = {
      operationId: `browser-${++nextOperation}`,
      base: request.base,
      current: current.bundle,
      next: plan.bundle,
      events: plan.events,
      changedFiles: storage.BUNDLE_FILES.filter(
        (name) => storage.bundleSource(current.bundle, name) !== storage.bundleSource(plan.bundle, name),
      ),
      eventTimestamp,
      adapterId: storageDescriptor().adapterId,
      ...(plan.semantic ? { conflicts: plan.conflicts, changes: plan.changes, safeChanges: plan.safeChanges, semantic: true } : {}),
    };
    throwIfSaveAborted(options.signal);
    stagedSave = stage;
    return stagedSave;
  }

  async function saveReviewed(operationId, retry = false, options = {}) {
    throwIfSaveAborted(options.signal);
    if (providerAdapter) {
      const result = await providerAdapter.saveReviewed(operationId, retry, options);
      stagedRecovery = null;
      pendingSaveRecovery = null;
      return {
        ...result,
        storageMode: providerStorageMode(),
        needsExport: false,
      };
    }
    const stage = stagedSave;
    if (!stage || stage.operationId !== operationId || stage.adapterId !== storageDescriptor().adapterId) {
      throw new Error("The reviewed save is no longer available. Review it again.");
    }
    if (!stage.semantic && stage.current.historySource !== stage.base.historySource) {
      throw new Error("KANBAN-HISTORY.md changed. Reload or compare before saving; history cannot be replaced.");
    }
    if (retry && (
      !stagedRecovery
      || stagedRecovery.ambiguous
      || !stagedRecovery.canRetry
    )) {
      throw new Error("This save cannot be retried safely. Compare or export before reloading.");
    }
    if (!retry && stagedRecovery) throw new Error("Resolve the incomplete save before replacing the bundle.");
    let lastHandles = null;
    const release = folderWatch?.monitor.hold();
    try {
      await storage.commitReviewedBundle({
        adapterId: stage.adapterId,
        capabilities: storageDescriptor().capabilities,
        operationId,
        eventTimestamp: stage.eventTimestamp,
        base: stage.base,
        reviewed: stage.current,
        next: stage.next,
        events: stage.events,
        changedFiles: stage.changedFiles,
        validate: (bundle) => window.LedgerBoardModel.validateBundleSources(
          bundle.boardSource, bundle.configSource, bundle.historySource,
        ),
        recovery: retry ? stagedRecovery : null,
        signal: options.signal,
        read: async () => {
          const loaded = await readBundle();
          lastHandles = loaded.handles;
          return loaded.bundle;
        },
        writeFile: async (fileName, source) => {
          if (importedBundle) {
            if (fileName === FILES.board) importedBundle.boardSource = source;
            if (fileName === FILES.config) importedBundle.configSource = source;
            if (fileName === FILES.history) importedBundle.historySource = source;
            importedBundle.needsExport = true;
            return;
          }
          const fileHandles = {
            [FILES.board]: lastHandles.boardHandle,
            [FILES.config]: lastHandles.configHandle,
            [FILES.history]: lastHandles.historyHandle,
          };
          await writeText(fileHandles[fileName], source);
        },
      });
      folderWatch?.monitor.acknowledge(stage.next);
    } catch (error) {
      if (error instanceof storage.BundleStorageError && error.recovery) {
        stagedRecovery = error.recovery;
        pendingSaveRecovery = { directory: directoryHandle, recovery: error.recovery };
      }
      throw error;
    } finally {
      release?.();
    }
    throwIfSaveAborted(options.signal);
    stagedSave = null;
    stagedRecovery = null;
    pendingSaveRecovery = null;
    return {
      ...stage.next,
      events: stage.events,
      storageMode: importedBundle ? "imported" : "direct",
      needsExport: Boolean(importedBundle?.needsExport),
      storage: storageDescriptor(),
    };
  }

  async function normalize() {
    if (providerAdapter) {
      throw new storage.UnsupportedStorageOperationError(providerAdapter.descriptor.adapterId, "normalize");
    }
    const target = normalizationDirectory || directoryHandle;
    await withFolderWatchHeld(async () => {
      const current = await readBundle(target);
      const normalized = window.LedgerBoardModel.normalizeBoardSource(current.bundle.boardSource);
      if (normalized.changed && importedBundle) {
        importedBundle.boardSource = normalized.source;
        importedBundle.needsExport = true;
      } else if (normalized.changed) {
        await writeText(current.handles.boardHandle, normalized.source);
      }
      await load(target);
    });
    await rememberLoadedDirectory();
  }

  const diagramFiles = new Map();
  const diagramWrites = new Map();
  let diagramDirectory = null;
  let nextDiagramFile = 0;
  const DIAGRAM_BYTE_LIMIT = 4 * 1024 * 1024;
  const DIAGRAM_TYPES = [{ description: "LedgerBoard diagram", accept: { "application/json": [".json"] } }];

  class DiagramFileError extends Error {
    constructor(message, code) {
      super(message);
      this.code = code;
    }
  }

  async function readDiagramHandle(handle) {
    const file = await handle.getFile();
    if (file.size > DIAGRAM_BYTE_LIMIT) throw new DiagramFileError(`${file.name} exceeds the 4 MiB diagram limit.`, "invalid");
    try {
      return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer());
    } catch {
      throw new DiagramFileError(`${file.name} is not valid UTF-8 text.`, "invalid");
    }
  }

  function registerDiagramHandle(handle) {
    for (const [fileId, known] of diagramFiles) {
      if (known === handle) return fileId;
    }
    const fileId = `browser-diagram-${++nextDiagramFile}`;
    diagramFiles.set(fileId, handle);
    return fileId;
  }

  async function writeDiagramHandle(handle, source, expectedSource) {
    if (typeof source !== "string" || new TextEncoder().encode(source).length > DIAGRAM_BYTE_LIMIT) {
      throw new DiagramFileError("The diagram is not text or exceeds the 4 MiB limit.", "invalid");
    }
    const beforeWrite = typeof expectedSource === "string" ? async () => {
      if (await readDiagramHandle(handle) !== expectedSource) {
        throw new DiagramFileError(`${handle.name} changed outside LedgerBoard. Nothing was overwritten.`, "stale");
      }
    } : undefined;
    await writeText(handle, source, { writableOptions: { mode: "exclusive" }, beforeWrite });
    if (await readDiagramHandle(handle) !== source) {
      throw new DiagramFileError(`${handle.name} did not read back as written. Check the file before editing further.`, "error");
    }
    return { fileId: registerDiagramHandle(handle), name: handle.name, source };
  }

  async function saveDiagramHandle(handle, source, expectedSource) {
    const write = async () => {
      if (await readDiagramHandle(handle) !== expectedSource) {
        throw new DiagramFileError(`${handle.name} changed outside LedgerBoard. Nothing was overwritten.`, "stale");
      }
      return writeDiagramHandle(handle, source, expectedSource);
    };
    // Separate grants can refer to the same file. A name is a conservative lock key within the tab.
    const previous = diagramWrites.get(handle.name);
    const next = previous ? previous.then(write, write) : write();
    diagramWrites.set(handle.name, next);
    try {
      return await next;
    } finally {
      if (diagramWrites.get(handle.name) === next) diagramWrites.delete(handle.name);
    }
  }

  async function diagramFolder(boardOnly, create = false) {
    const savedDiagram = !boardOnly && (diagramDirectory
      ?? (canRememberDirectories() ? (await readRememberedDirectory(DIAGRAM_DIRECTORY_KEY))?.handle : null));
    const root = boardOnly ? (!providerAdapter && directoryHandle)
      : savedDiagram || directoryHandle || rememberedHandle
        || (canRememberDirectories() ? (await readRememberedDirectory())?.handle : null);
    if (!root || await directoryPermission(root) !== "granted") {
      throw new DiagramFileError("Choose or reauthorize a local folder to browse its diagrams.", "permission");
    }
    try {
      return await root.getDirectoryHandle("diagrams", { create });
    } catch (error) {
      if (!create && error.name === "NotFoundError") return null;
      throw error;
    }
  }

  async function listDiagramFolder(boardOnly) {
    const folder = await diagramFolder(boardOnly);
    return folder ? window.LedgerBoardDiagram.collectDiagramEntries(folder.values(), registerDiagramHandle)
      : { entries: [], truncated: false };
  }

  async function diagramRequest(message) {
    switch (message.type) {
      case "diagramChooseFolder": {
        if (!canChooseDirectories()) return { ok: false, message: "This browser cannot browse local folders. Open a diagram file instead." };
        diagramDirectory = await window.showDirectoryPicker({ id: "ledgerboard-diagrams", mode: "readwrite" });
        if (canRememberDirectories()) {
          try {
            await rememberDirectory(diagramDirectory, DIAGRAM_DIRECTORY_KEY);
          } catch (error) {
            return { ok: true, message: `This folder is available for this tab only: ${errorMessage(error)}` };
          }
        }
        return { ok: true };
      }
      case "diagramList":
        return { ok: true, ...await listDiagramFolder(message.boardOnly) };
      case "diagramRead": {
        const handle = diagramFiles.get(message.fileId);
        if (!handle) throw new DiagramFileError("This diagram file was not opened in this tab.", "error");
        return { ok: true, file: { fileId: message.fileId, name: handle.name, source: await readDiagramHandle(handle) } };
      }
      case "diagramCreate": {
        const folder = await diagramFolder(message.boardOnly, true);
        const name = `diagram-${window.crypto.randomUUID()}.ledger.json`;
        const handle = await folder.getFileHandle(name, { create: true });
        return { ok: true, file: await writeDiagramHandle(handle, message.source, "") };
      }
      case "diagramOpen": {
        if (typeof window.showOpenFilePicker !== "function" || !window.isSecureContext) return { ok: false, code: "unsupported" };
        const [handle] = await window.showOpenFilePicker({ multiple: false, types: DIAGRAM_TYPES });
        return { ok: true, file: { fileId: registerDiagramHandle(handle), name: handle.name, source: await readDiagramHandle(handle) } };
      }
      case "diagramSave": {
        const handle = diagramFiles.get(message.fileId);
        if (!handle) throw new DiagramFileError("This diagram is no longer linked to a file. Use Save as.", "error");
        if (typeof message.expectedSource !== "string") throw new DiagramFileError("No diagram save base was supplied.", "error");
        return { ok: true, file: await saveDiagramHandle(handle, message.source, message.expectedSource) };
      }
      case "diagramSaveAs": {
        if (typeof window.showSaveFilePicker !== "function" || !window.isSecureContext) return { ok: false, code: "unsupported" };
        const handle = await window.showSaveFilePicker({ suggestedName: message.suggestedName, types: DIAGRAM_TYPES });
        const known = diagramFiles.get(message.fileId);
        if (known && (known === handle || await handle.isSameEntry?.(known))) {
          throw new DiagramFileError("Choose a new file to save a copy. To update the open file, use Save.", "stale");
        }
        return { ok: true, file: await writeDiagramHandle(handle, message.source) };
      }
      default:
        return { ok: false, code: "error", message: "Unknown diagram request." };
    }
  }

  let diagramOneDriveSession;
  let diagramDriveSession;

  function diagramDriveHost() {
    if (window.LedgerBoardDiagramDriveHost) return window.LedgerBoardDiagramDriveHost;
    if (!diagramDriveSession && window.LedgerBoardDiagram?.createDiagramDriveHost && window.LedgerBoardDiagramDriveAuth) {
      diagramDriveSession = window.LedgerBoardDiagram.createDiagramDriveHost(window.LedgerBoardDiagramDriveAuth.createDiagramDriveBroker());
    }
    return diagramDriveSession;
  }

  async function connectDiagramOneDrive({ signal, mode = "app-folder", config }) {
    if (typeof window.__ledgerboardDiagramOneDriveConnect === "function") {
      return window.__ledgerboardDiagramOneDriveConnect({ signal, mode, config });
    }
    if (!window.LedgerBoardOneDrive || !window.LedgerBoardDiagramOneDriveTransport) {
      throw new Error("OneDrive diagram storage is unavailable in this build.");
    }
    if (window.location.protocol !== "https:") {
      throw new Error("Open the hosted LedgerBoard web app over HTTPS to connect OneDrive.");
    }
    const scope = mode === "my-drive" ? "Files.ReadWrite" : "Files.ReadWrite.AppFolder";
    const auth = window.LedgerBoardOneDrive.createPublicClientAuth({ scope });
    await auth.connect(config);
    return window.LedgerBoardDiagramOneDriveTransport.createOneDriveDiagramTransport({
      getAccessToken: () => auth.accessToken(), disconnect: () => auth.disconnect(), signal, mode,
    });
  }

  async function handleDiagramMessage(message) {
    if (message.type.startsWith("diagramOneDrive")) {
      if (!diagramOneDriveSession && window.LedgerBoardDiagramOneDrive) {
        diagramOneDriveSession = window.LedgerBoardDiagramOneDrive.createOneDriveDiagramSession({
          readDiagram: window.LedgerBoardDiagram.readDiagram,
          connect: connectDiagramOneDrive,
        });
      }
      const state = diagramOneDriveSession
        ? await diagramOneDriveSession.request(message)
        : { ok: message.type === "diagramOneDriveStatus", available: false };
      dispatch({ ...state, type: "diagramResult", requestId: message.requestId });
      return;
    }
    let result;
    try {
      result = await diagramRequest(message);
    } catch (error) {
      result = error instanceof DOMException && error.name === "AbortError"
        ? { ok: false, cancelled: true }
        : { ok: false, code: error instanceof DiagramFileError ? error.code : "error", message: errorMessage(error) };
    }
    dispatch({ type: "diagramResult", requestId: message.requestId, ...result });
  }

  async function handleMessage(message) {
    if (typeof message.type === "string" && message.type.startsWith("diagramDrive")) {
      const { type, requestId, source, id, otherId } = message;
      const host = diagramDriveHost();
      const result = host
        ? await host.handle({ type, source, id, otherId })
        : { ok: false, available: false, code: "unavailable", message: "Google Drive diagram versions are unavailable in this build." };
      dispatch({ ...result, type: "diagramResult", requestId });
      return;
    }
    if (typeof message.type === "string" && message.type.startsWith("diagram")) {
      await handleDiagramMessage(message);
      return;
    }
    if (["selectBoard", "openSavedBoard", "importBoardFiles", "disconnectBoard",
      "connectOneDrive", "connectGoogleDrive"].includes(message.type)) {
      connectionAttempt += 1;
    }
    switch (message.type) {
      case "ready":
        await resumeRememberedBoard();
        return;
      case "selectBoard":
        await selectBoard();
        return;
      case "openSavedBoard":
        await openRememberedBoard();
        return;
      case "connectOneDrive":
        await connectOneDrive(message.config);
        return;
      case "connectGoogleDrive":
        await connectGoogleDrive(message.config);
        return;
      case "disconnectBoard":
        if (message.discardRecovery) pendingSaveRecovery = null;
        await disconnectBoard();
        return;
      case "closeImportedBoard":
        await closeImportedBoard();
        return;
      case "importBoardFiles":
        await importBoardFiles(message.files);
        return;
      case "exportBundle":
        await exportBundle(message.pendingBundle);
        return;
      case "reload":
        if (message.external) {
          try {
            await load();
          } catch (error) {
            dispatchExternalFailure(error, message.fileNames || []);
          }
          return;
        }
        if (message.discardRecovery && !providerAdapter) pendingSaveRecovery = null;
        await load();
        return;
      case "normalize":
        await normalize();
        return;
      case "stageSave": {
        const operation = beginSaveOperation(message.requestId);
        const review = await stageSave(message.request, {
          signal: operation?.controller.signal,
        });
        if (!isCurrentSaveOperation(operation)) return;
        dispatch({
          type: "saveReview",
          requestId: message.requestId,
          review,
        });
        finishSaveOperation(message.requestId);
        return;
      }
      case "save":
        throw new storage.UnsupportedStorageOperationError(storageDescriptor().adapterId, "unreviewed save");
      case "confirmSave":
      case "retrySave": {
        const operation = beginSaveOperation(message.requestId);
        const result = await saveReviewed(
          message.operationId,
          message.type === "retrySave",
          { signal: operation?.controller.signal },
        );
        if (!isCurrentSaveOperation(operation)) return;
        dispatch({
          type: "saveResult",
          requestId: message.requestId,
          result,
        });
        finishSaveOperation(message.requestId);
        return;
      }
      case "cancelSave":
        if (message.requestId === activeSaveOperation?.requestId) {
          activeSaveOperation.controller.abort();
          activeSaveOperation = null;
        }
        return;
    }
  }

  async function connectOneDrive(config) {
    if (document.body.dataset.boardCloud === "false") throw new Error("Board cloud storage is unavailable in this build.");
    if (!oneDrive) throw new Error("The OneDrive connector is unavailable in this build.");
    if (providerAdapter
        && providerAdapter.descriptor.adapterId !== oneDrive.ADAPTER_ID) {
      await disconnectProviderAdapter();
      pendingSaveRecovery = null;
    }
    const reconnecting = providerConnected;
    const retainedIncompleteAdapter = Boolean(providerAdapter && !providerConnected);
    let adapter = providerAdapter;
    if (!adapter) {
      const initialBundle = oneDrive.createInitialBundle(window.LedgerBoardModel);
      if (typeof window.__ledgerboardOneDriveAdapterFactory === "function") {
        adapter = window.__ledgerboardOneDriveAdapterFactory({ config, initialBundle });
        if (adapter instanceof Promise) adapter = await adapter;
      } else {
        const auth = oneDrive.createPublicClientAuth({ storage });
        const graph = oneDrive.createGraphTransport({
          auth,
          storage,
        });
        adapter = oneDrive.createAdapter({
          storage,
          model: window.LedgerBoardModel,
          auth,
          graph,
          initialBundle,
          archiveBundle: (bundle) => createStoredZip([
            { name: FILES.board, source: bundle.boardSource },
            { name: FILES.config, source: bundle.configSource },
            { name: FILES.history, source: bundle.historySource },
          ]),
        });
      }
    }
    try {
      await adapter.connect(config);
      let snapshot;
      try {
        snapshot = await adapter.open();
      } catch (error) {
        if (!(error instanceof storage.MissingBundleFileError) || !config?.create) {
          throw error;
        }
        await adapter.create();
        snapshot = await adapter.open();
      }
      window.LedgerBoardModel.validateBundleSources(
        snapshot.boardSource,
        snapshot.configSource,
        snapshot.historySource,
      );
    } catch (error) {
      if (!reconnecting && (
        error?.recovery?.kind === "incomplete-create"
        || retainedIncompleteAdapter
      )) {
        providerAdapter = adapter;
        providerConnected = false;
      } else if (!reconnecting) {
        await adapter.disconnect();
        if (providerAdapter === adapter) providerAdapter = null;
      }
      throw error;
    }
    providerAdapter = adapter;
    providerConnected = true;
    directoryHandle = null;
    importedBundle = null;
    if (reconnecting) {
      dispatch({
        type: "oneDriveState",
        connected: true,
        message: "OneDrive was reconnected. Local edits and any recoverable save state were preserved.",
      });
    } else {
      stagedSave = null;
      stagedRecovery = null;
      await load();
    }
    await reportDirectoryState({
      message: reconnecting
        ? "OneDrive was reconnected after explicit Microsoft consent."
        : "Connected to the OneDrive app folder after explicit Microsoft consent.",
    });
  }

  async function connectGoogleDrive(config) {
    if (!googleDrive) throw new Error("The Google Drive connector is unavailable in this build.");
    if (providerAdapter
        && providerAdapter.descriptor.adapterId !== googleDrive.ADAPTER_ID) {
      await disconnectProviderAdapter();
      pendingSaveRecovery = null;
    }
    const reconnecting = providerConnected;
    const retainedIncompleteAdapter = Boolean(providerAdapter && !providerConnected);
    let adapter = providerAdapter;
    if (!adapter) {
      const initialBundle = googleDrive.createInitialBundle(window.LedgerBoardModel);
      if (typeof window.__ledgerboardGoogleDriveAdapterFactory === "function") {
        adapter = window.__ledgerboardGoogleDriveAdapterFactory({ config, initialBundle });
        if (adapter instanceof Promise) adapter = await adapter;
      } else {
        const auth = googleDrive.createBrokerAuth({ storage });
        const graph = googleDrive.createDriveTransport({ auth, storage });
        adapter = googleDrive.createAdapter({
          storage,
          model: window.LedgerBoardModel,
          auth,
          graph,
          initialBundle,
          archiveBundle: (bundle) => createStoredZip([
            { name: FILES.board, source: bundle.boardSource },
            { name: FILES.config, source: bundle.configSource },
            { name: FILES.history, source: bundle.historySource },
          ]),
        });
      }
    }
    try {
      await adapter.connect(config);
      let snapshot;
      try {
        snapshot = await adapter.open();
      } catch (error) {
        if (!(error instanceof storage.MissingBundleFileError) || !config?.create) throw error;
        await adapter.create();
        snapshot = await adapter.open();
      }
      window.LedgerBoardModel.validateBundleSources(
        snapshot.boardSource,
        snapshot.configSource,
        snapshot.historySource,
      );
    } catch (error) {
      if (!reconnecting && (
        error?.recovery?.kind === "incomplete-create"
        || retainedIncompleteAdapter
      )) {
        providerAdapter = adapter;
        providerConnected = false;
      } else if (!reconnecting) {
        await adapter.disconnect();
        if (providerAdapter === adapter) providerAdapter = null;
      }
      throw error;
    }
    providerAdapter = adapter;
    providerConnected = true;
    directoryHandle = null;
    importedBundle = null;
    if (reconnecting) {
      dispatch({
        type: "googleDriveState",
        connected: true,
        message: "Google Drive was reconnected. Local edits and recovery state were preserved.",
      });
    } else {
      stagedSave = null;
      stagedRecovery = null;
      await load();
    }
    await reportDirectoryState({
      message: reconnecting
        ? "Google Drive was reconnected through the reviewed token broker."
        : "Connected to the Google Drive app-data folder.",
    });
  }

  const api = {
    mode: "standalone",
    getState: () => viewState,
    setState: (nextState) => {
      viewState = nextState;
    },
    postMessage: (message) => {
      const attempt = ["selectBoard", "openSavedBoard", "ready"].includes(message.type)
        ? connectionAttempt + (message.type === "ready" ? 0 : 1)
        : null;
      void handleMessage(message).catch(async (error) => {
        if (attempt !== null && attempt !== connectionAttempt) return;
        const saveFailure = ["save", "stageSave", "confirmSave", "retrySave"].includes(message.type);
        if (saveFailure
            && message.requestId
            && activeSaveOperation?.requestId !== message.requestId) {
          return;
        }
        const openingDirectory = ["selectBoard", "openSavedBoard", "ready"].includes(message.type);
        if (openingDirectory && error?.folderFiles) {
          normalizationDirectory = null;
          dispatch({
            type: "folderRecovery",
            files: error.folderFiles,
            folderName: error.folderName,
          });
          await reportDirectoryState();
          return;
        }
        if (error instanceof DOMException && error.name === "AbortError") {
          if (openingDirectory) {
            await reportDirectoryState({
              message: "The folder was not opened. Choose a board folder or retry the previous board when ready. No files were changed.",
            });
          }
          return;
        }
        if (openingDirectory && error instanceof DOMException && error.name === "NotAllowedError") {
          error = new Error("Folder access was not granted. Reauthorize previous board or choose another folder to try again.");
        }
        if (saveFailure) finishSaveOperation(message.requestId);
        if (saveFailure && error?.recovery) {
          stagedRecovery = error.recovery;
          pendingSaveRecovery = {
            provider: providerAdapter,
            directory: directoryHandle,
            recovery: error.recovery,
          };
        }
        const providerId = providerAdapter?.descriptor?.adapterId || "";
        const oneDriveFailure = message.type === "connectOneDrive"
          || (message.type === "reload" && providerId === "onedrive-app-folder");
        const googleDriveFailure = message.type === "connectGoogleDrive"
          || (message.type === "reload" && providerId === "google-drive-appdata");
        const structuredFailure = error instanceof storage.BundleStorageError
          ? storage.serializeError(error)
          : null;
        const failure = saveFailure
          ? storage.serializeError(error)
          : {
            message: errorMessage(error),
            ...structuredFailure,
            canNormalize: Boolean(error && typeof error === "object" && error.canNormalize),
          };
        dispatch({
          type: saveFailure
            ? "saveError"
            : oneDriveFailure
              ? "oneDriveError"
              : googleDriveFailure
                ? "googleDriveError"
                : "loadError",
          ...failure,
          ...(saveFailure && message.requestId ? { requestId: message.requestId } : {}),
        });
        if (openingDirectory) await reportDirectoryState({ message: errorMessage(error) });
      });
    },
  };

  window.acquireVsCodeApi = () => api;
})();
