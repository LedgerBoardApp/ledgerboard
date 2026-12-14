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

  async function readRememberedDirectory() {
    const database = await openDirectoryDatabase();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(DIRECTORY_STORE, "readonly");
      const request = transaction.objectStore(DIRECTORY_STORE).get(DIRECTORY_KEY);
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        database.close();
        resolve(request.result ?? null);
      };
    });
  }

  async function rememberDirectory(handle) {
    const database = await openDirectoryDatabase();
    await new Promise((resolve, reject) => {
      const transaction = database.transaction(DIRECTORY_STORE, "readwrite");
      const STORE = transaction.objectStore(DIRECTORY_STORE);
      STORE.put({ handle }, DIRECTORY_KEY);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
      transaction.oncomplete = () => resolve();
    });
    database.close();
    rememberedHandle = handle;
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
          sample: Boolean(importedBundle.sample),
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

  function dispatchExternalFailure(error, fileNames) {
    const fileName = fileNames[0] ?? error?.fileName;
    dispatch({
      type: "externalChange",
      status: "invalid",
      fileName,
      fileNames: fileNames.length > 0 ? fileNames : [fileName].filter(Boolean),
      message: errorMessage(error),
      line: errorLine(error),
      canNormalize: Boolean(error && typeof error === "object" && error.canNormalize),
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
      if (typeof file.lastModified === "number" && typeof file.size === "number") {
        return `${file.lastModified}:${file.size}`;
      }
      return `text:${await file.text()}`;
    } catch (error) {
      if (error instanceof DOMException && error.name === "NotFoundError") return "missing";
      return null;
    }
  }

  // Browsers expose no file watcher for a granted folder, so the open folder
  // is polled for cheap metadata changes while the tab is visible. Content is
  // only read once a signature changes, and the shared monitor decides whether
  // the settled content is an external edit.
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
          dispatchExternalFailure(error, fileNames);
          return;
        }
        dispatch({ type: "externalChange", status: "valid", fileName: fileNames[0], fileNames });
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

  async function writeText(handle, content) {
    const writable = await handle.createWritable();
    try {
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
      plan = model.planBundleSave({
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
    if (stage.current.historySource !== stage.base.historySource) {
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

  async function handleMessage(message) {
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
      case "openSample":
        await openSample();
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

  const drawLink = window.LedgerBoardDrawLink;
  const drawSessions = new Map();
  let nextDrawToken = 0;

  function drawFailure(code, message, extra = {}) {
    const error = new Error(message);
    error.drawCode = code;
    Object.assign(error, extra);
    return error;
  }

  function isDomError(error, ...names) {
    return Boolean(error) && typeof error === "object" && names.includes(error.name);
  }

  async function readOptionalText(handle) {
    try {
      return await readText(handle);
    } catch (error) {
      if (isDomError(error, "NotFoundError")) return null;
      throw error;
    }
  }

  async function noteFolder(directory, create = false) {
    try {
      return await directory.getDirectoryHandle(drawLink.NOTE_DIRECTORY, { create });
    } catch (error) {
      if (!create && isDomError(error, "NotFoundError")) return null;
      if (isDomError(error, "TypeMismatchError")) {
        throw drawFailure("failed", `${drawLink.NOTE_DIRECTORY} in this board folder is a file, not a folder. Rename it to keep decision notes beside the board.`);
      }
      throw error;
    }
  }

  async function readFolderNote(directory, fileName) {
    const folder = await noteFolder(directory);
    if (!folder) return null;
    let handle;
    try {
      handle = await folder.getFileHandle(fileName);
    } catch (error) {
      if (isDomError(error, "NotFoundError")) return null;
      if (isDomError(error, "TypeMismatchError")) {
        throw drawFailure("failed", `${drawLink.NOTE_DIRECTORY}/${fileName} is a folder, not a note file. It is left unchanged.`);
      }
      throw error;
    }
    return readOptionalText(handle);
  }

  async function ensureWritePermission(handle, path) {
    if (typeof handle?.queryPermission !== "function") return;
    let permission = await handle.queryPermission({ mode: "readwrite" });
    if (permission !== "granted" && typeof handle.requestPermission === "function") {
      permission = await handle.requestPermission({ mode: "readwrite" });
    }
    if (permission !== "granted") {
      throw drawFailure("denied", `Permission to write ${path} was not granted. Your version is kept here; retry or download it.`);
    }
  }

  async function writeNote(handle, source, path) {
    try {
      await writeText(handle, source);
    } catch (error) {
      if (isDomError(error, "NotAllowedError", "SecurityError")) {
        throw drawFailure("denied", `Permission to write ${path} was denied. Your version is kept here; retry or download it.`);
      }
      if (isDomError(error, "AbortError")) {
        throw drawFailure("cancelled", `Writing ${path} was cancelled. Your version is kept here; retry or download it.`);
      }
      const observed = await readOptionalText(handle).catch(() => null);
      if (observed === source) return;
      throw drawFailure(
        "uncertain",
        `Writing ${path} failed (${errorMessage(error)}), and LedgerBoard cannot confirm what the file contains now. Your version is kept here; Retry save rechecks the file before writing.`,
      );
    }
    const readback = await readOptionalText(handle).catch(() => null);
    if (readback !== source) {
      throw drawFailure(
        "uncertain",
        `${path} was written, but reading it back did not return your version. Your version is kept here; Retry save rechecks the file before writing.`,
      );
    }
  }

  function sampleNote(id) {
    const notes = window.LedgerBoardDrawSample?.notes ?? {};
    return Object.prototype.hasOwnProperty.call(notes, id) ? notes[id] : null;
  }

  async function openTicketNote(ticket) {
    const id = ticket?.id;
    const path = drawLink.notePathForTicket(id);
    const title = ticket.title || "";
    const fileName = drawLink.noteFileNameForTicket(id);
    if (!directoryHandle && importedBundle?.sample) {
      const source = sampleNote(id);
      return {
        token: null,
        persistence: "sample",
        path,
        title,
        source,
        association: source === null ? null : drawLink.classifyTicketNote(source, id),
      };
    }
    if (providerAdapter || (!directoryHandle && importedBundle)) {
      return {
        token: null,
        persistence: "memory",
        path,
        title,
        source: null,
        association: {
          status: "unavailable",
          message: providerAdapter
            ? `${providerName()} boards do not store decision notes, so ${path} cannot be read or saved here.`
            : `This board was imported without folder access, so ${path} cannot be read. To edit an existing note, open it in LedgerBoard Draw.`,
        },
      };
    }
    if (!directoryHandle) {
      throw drawFailure("unavailable", "Open a board folder before opening a decision note.");
    }
    const source = await readFolderNote(directoryHandle, fileName);
    const token = `note-${++nextDrawToken}`;
    drawSessions.set(token, { kind: "folder", directory: directoryHandle, fileName, path });
    return {
      token,
      persistence: "folder",
      path,
      title,
      source,
      association: source === null ? null : drawLink.classifyTicketNote(source, id),
    };
  }

  async function openNoteFile() {
    let handles;
    try {
      handles = await window.showOpenFilePicker({
        multiple: false,
        types: [{ description: "Markdown decision note", accept: { "text/markdown": [".md"] } }],
      });
    } catch (error) {
      if (isDomError(error, "AbortError")) throw drawFailure("cancelled", "No note file was chosen.");
      throw error;
    }
    const handle = handles[0];
    const source = await readText(handle);
    const path = handle.name || "decision-note.md";
    const token = `note-${++nextDrawToken}`;
    drawSessions.set(token, { kind: "file", handle, path });
    return { token, persistence: "file", path, title: path, source };
  }

  function drawEntry(token) {
    const entry = drawSessions.get(token);
    if (!entry) {
      throw drawFailure("unavailable", "This note is no longer connected to a file. Download your version to keep it.");
    }
    return entry;
  }

  async function readDrawCurrent(entry) {
    return entry.kind === "folder"
      ? readFolderNote(entry.directory, entry.fileName)
      : readOptionalText(entry.handle);
  }

  async function saveDrawNote({ token, base, source }) {
    const entry = drawEntry(token);
    await ensureWritePermission(entry.kind === "folder" ? entry.directory : entry.handle, entry.path);
    const current = await readDrawCurrent(entry);
    const plan = drawLink.planNoteSave({ base, current, proposed: source });
    if (plan.action === "conflict") {
      throw drawFailure("conflict", drawLink.describeConflict(plan.reason, entry.path), { reason: plan.reason });
    }
    if (plan.action !== "unchanged") {
      const handle = entry.kind === "folder"
        ? await (await noteFolder(entry.directory, true)).getFileHandle(entry.fileName, { create: plan.action === "create" })
        : entry.handle;
      if (plan.action === "create" && await readOptionalText(handle)) {
        throw drawFailure("conflict", drawLink.describeConflict("created", entry.path), { reason: "created" });
      }
      await writeNote(handle, source, entry.path);
    }
    return { token, source, path: entry.path };
  }

  async function handleDrawMessage(message) {
    try {
      switch (message.type) {
        case "drawOpenTicket":
          dispatch({ type: "drawOpened", requestId: message.requestId, session: await openTicketNote(message.ticket) });
          return;
        case "drawOpenFile":
          dispatch({ type: "drawOpened", requestId: message.requestId, session: await openNoteFile() });
          return;
        case "drawSave":
          dispatch({ type: "drawSaved", requestId: message.requestId, ...await saveDrawNote(message) });
          return;
        case "drawRead":
          dispatch({
            type: "drawCurrent",
            requestId: message.requestId,
            token: message.token,
            current: await readDrawCurrent(drawEntry(message.token)),
          });
          return;
        case "drawClose":
          drawSessions.delete(message.token);
          return;
      }
    } catch (error) {
      dispatch({
        type: "drawError",
        requestId: message.requestId,
        code: error?.drawCode || (isDomError(error, "NotAllowedError", "SecurityError") ? "denied" : "failed"),
        reason: error?.reason || null,
        message: error?.drawCode ? error.message : `The decision note could not be read or written: ${errorMessage(error)}`,
      });
    }
  }

  async function openSample() {
    const sample = window.LedgerBoardDrawSample;
    if (!sample) throw new Error("The example board is unavailable in this build.");
    if (providerAdapter) {
      await disconnectProviderAdapter();
      pendingSaveRecovery = null;
    }
    directoryHandle = null;
    importedBundle = {
      rootName: sample.rootName,
      ...sample.board,
      needsExport: false,
      sample: true,
    };
    await load();
    await reportDirectoryState({
      message: "The example board is in memory only. Nothing is saved to this device unless you export or download it.",
    });
  }

  const api = {
    mode: "standalone",
    getState: () => viewState,
    setState: (nextState) => {
      viewState = nextState;
    },
    postMessage: (message) => {
      if (typeof message?.type === "string" && message.type.startsWith("draw")) {
        void handleDrawMessage(message);
        return;
      }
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
