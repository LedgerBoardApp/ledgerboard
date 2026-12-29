(function initializeStandaloneHost() {
  "use strict";

  if (typeof window.acquireVsCodeApi === "function") return;

  const storage = window.LedgerBoardStorage;
  const oneDrive = window.LedgerBoardOneDrive;
  if (document.body.dataset.boardCloud !== "false") window.LedgerBoardDiagramAssets.loadGoogleDrive();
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
  const TAB_PROJECT_KEY = "ledgerboard-tab-project";
  const FOLDER_QUESTIONS_PREFIX = "folder-questions:";
  const folderQuestionIds = new WeakMap();
  let folderQuestionSequence = 0;
  const CONNECTION_MESSAGES = new Set([
    "selectBoard", "openSavedBoard", "newBoard", "resume", "saveDraftToFolder", "importBoardFiles",
    "disconnectBoard", "connectGoogleDrive", "boardCloudOpen",
  ]);
  let directoryHandle = null;
  let normalizationDirectory = null;
  let lastBoardDirectory = null;
  let draftBundle = null;
  let providerAdapter = null;
  let providerConnected = false;
  let rememberedHandle = null;
  let rememberedKind = "board";
  let computerFolderKind = "";
  let pendingComputerFolder = null;
  let directoryPersistenceAvailable = canRememberDirectories();
  let pendingSaveRecovery = null;
  let viewState = null;
  let stagedSave = null;
  let stagedRecovery = null;
  let nextOperation = 0;
  let activeSaveOperation = null;
  let connectionAttempt = 0;
  let folderWatch = null;
  let samplePaused = false;
  let projectStore = null;
  let projectRecord = null;
  let projectFolder = null;
  let projectSync = null;
  let newBoardOpening = null;
  let boardProjectOpening = null;
  let projectAuth = null;
  let projectProvider = null;
  let projectState = null;
  let projectScope = "Files.ReadWrite.AppFolder";
  let projectWaiting = null;
  let projectPlaceAttempt = 0;
  let projectResume = false;
  let projectResumeWork = null;
  let projectResumeSelection = null;
  const pendingRecoveries = new Set();
  let tabToken = null;
  let pendingOwner = null;
  let projectPersistent = null;
  let projectPersistenceAsked = false;
  let projectGithubProvider = null;
  let projectGithubBroker = null;
  let projectGithubSigned = false;
  let projectGithubAuth = null;
  let projectGithubPending = null;
  let projectGithubStatusPending = null;
  const projectConnections = new Map();
  const projectOpenings = new Map();
  const FOLDER_POLL_INTERVAL_MS = 1000;

  function randomId() {
    if (window.crypto?.randomUUID) return window.crypto.randomUUID();
    if (window.crypto?.getRandomValues) return [...window.crypto.getRandomValues(new Uint32Array(4))].map((value) => value.toString(16)).join("-");
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  }

  function tabProject(value) {
    try {
      if (!tabToken) {
        tabToken = typeof window.name === "string" && window.name.startsWith("ledgerboard-tab-")
          ? window.name.slice("ledgerboard-tab-".length) : randomId();
        window.name = `ledgerboard-tab-${tabToken}`;
      }
      if (value !== undefined) {
        window.sessionStorage.setItem(TAB_PROJECT_KEY, JSON.stringify({ token: tabToken, value }));
        return value;
      }
      const saved = JSON.parse(window.sessionStorage.getItem(TAB_PROJECT_KEY) || "null");
      return saved?.token === tabToken ? saved.value : null;
    } catch { return value ?? null; }
  }

  function tabFolderKey() {
    tabProject();
    return tabToken ? `ledgerboard-tab-folder:${tabToken}` : null;
  }

  function holdPendingOwner() {
    const locks = window.navigator?.locks;
    const owner = `ledgerboard-pending-${randomId()}`;
    pendingOwner = owner;
    if (!locks?.request) return;
    void locks.request(owner, () => new Promise(() => {}))
      .catch((error) => console.warn("LedgerBoard could not hold a pending-save lock.", error));
  }

  function validatePending(note) {
    const model = window.LedgerBoardModel;
    const source = (value, field) => {
      if (value === undefined) return;
      if (typeof value !== "string") throw new TypeError(`A pending save has invalid ${field}.`);
      if (field === "boardSource") model.parseBoard(value);
      if (field === "configSource") model.parseConfig(value);
    };
    source(note.boardSource, "boardSource");
    source(note.configSource, "configSource");
    if (note.base !== undefined && note.base !== null) {
      if (typeof note.base !== "object" || Array.isArray(note.base)) throw new TypeError("A pending save has an invalid base.");
      source(note.base.boardSource, "boardSource");
      source(note.base.configSource, "configSource");
    }
    if (note.version !== undefined && (!Number.isInteger(note.version) || note.version < 0)) throw new TypeError("A pending save has an invalid version.");
    if (note.diagram && (typeof note.diagram.path !== "string" || typeof note.diagram.source !== "string"
      || note.diagram.base !== undefined && note.diagram.base !== null && typeof note.diagram.base !== "string")) {
      throw new TypeError("A pending save has an invalid drawing.");
    }
  }

  async function applyPending(record, pending) {
    const store = getProjectStore();
    const current = await store.pending(record.id, undefined, undefined, pending.owner || null);
    if (!current) return;
    validatePending(current);
    if (current.diagram) {
      if (await store.recoverDiagram(record.id, current.diagram)) await store.pending(record.id, null, { diagram: current.diagram }, current.owner || null);
      else console.warn("LedgerBoard could not recover a pending drawing.");
    }
    if (typeof current.boardSource !== "string" && typeof current.configSource !== "string") return;
    const bundle = Object.fromEntries(await Promise.all(Object.values(FILES).map(async (name) => [name, await store.read(record.id, name)])));
    const base = { boardSource: bundle[FILES.board], configSource: bundle[FILES.config], historySource: bundle[FILES.history] };
    await projectSyncHost().save(record.id, { base: current.base ? { ...current.base, historySource: base.historySource } : base, nextBoardSource: current.boardSource,
      nextConfigSource: current.configSource, saveBoard: typeof current.boardSource === "string", saveConfig: typeof current.configSource === "string", merge: true,
      version: current.version, renames: current.renames, saveId: current.saveId, baseSaveId: current.baseSaveId, owner: current.owner });
  }

  async function recoverPending(record, { wait = false } = {}) {
    const store = getProjectStore();
    if (!store || !record) return;
    const locks = window.navigator?.locks;
    for (const pending of await store.pendingNotes(record.id)) {
      try {
        if (!pending.owner || !locks?.request) { await applyPending(record, pending); continue; }
        if (pending.owner === pendingOwner) continue;
        const available = () => locks.request(pending.owner, { ifAvailable: true }, async (lock) => {
          if (!lock) return false;
          await applyPending(record, pending);
          return true;
        });
        if (await available()) continue;
        if (wait) {
          await new Promise((resolve) => window.setTimeout(resolve, 300));
          if (await available()) continue;
        } else continue;
        if (pendingRecoveries.has(pending.owner)) continue;
        pendingRecoveries.add(pending.owner);
        void locks.request(pending.owner, () => applyPending(record, pending)).catch((error) => console.warn("LedgerBoard could not recover a pending save.", error))
          .finally(() => pendingRecoveries.delete(pending.owner));
      } catch (error) {
        console.warn("LedgerBoard could not recover a pending save.", error);
      }
    }
  }

  holdPendingOwner();

  function memoryBundle() {
    return projectRecord ? null : draftBundle;
  }

  function currentStorageMode() {
    return projectRecord ? projectRecord.place ? "project" : "draft" : providerAdapter ? providerStorageMode() : draftBundle ? "draft" : "direct";
  }

  function storageDescriptor(mode = currentStorageMode()) {
    if (providerAdapter) return providerAdapter.descriptor;
    if (projectRecord && mode !== "direct") return storage.createDescriptor("browser-project", {
      directoryPersistence: projectStore.persistent,
      externalChangeDetection: true, revisions: false, offlineQueueing: Boolean(projectRecord.place),
      deletion: true, multiFileTransactions: true, conditionalWrite: false,
    });
    const inMemory = mode === "draft";
    return storage.createDescriptor(
      mode === "draft" ? "browser-draft" : "browser-folder",
      {
        directoryPersistence: !inMemory && directoryPersistenceAvailable,
        externalChangeDetection: !inMemory,
        revisions: false,
        offlineQueueing: false,
        deletion: false,
        multiFileTransactions: false,
        conditionalWrite: false,
      },
    );
  }

  function providerName(adapter = providerAdapter) {
    if (adapter?.descriptor?.adapterId === "google-drive-appdata") return "Google Drive";
    return "Connected provider";
  }

  function providerStorageMode(adapter = providerAdapter) {
    if (adapter?.descriptor?.adapterId === "google-drive-appdata") return "google-drive";
    return "provider";
  }

  function providerRootName(adapter = providerAdapter) {
    if (adapter?.descriptor?.adapterId === "google-drive-appdata") return "Google Drive app data";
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

  async function discardStaleProvider(adapter) {
    if (!adapter || providerAdapter === adapter) return;
    try {
      await adapter.disconnect();
    } catch (error) {
      dispatch({
        type: "notice",
        tone: "warning",
        message: `The previous provider connection could not be fully cleared: ${errorMessage(error)}`,
      });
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
      const transaction = database.transaction(DIRECTORY_STORE, "readwrite");
      const store = transaction.objectStore(DIRECTORY_STORE);
      pruneTabFolders(store, key);
      const request = store.get(key);
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const value = request.result ?? null;
        if (key.startsWith("ledgerboard-tab-folder:") && value) store.put({ ...value, used: Date.now() }, key);
        transaction.oncomplete = () => { database.close(); resolve(value); };
      };
    });
  }

  function pruneTabFolders(store, current = "") {
    const oldest = Date.now() - 30 * 24 * 60 * 60 * 1000;
    const request = store.openCursor();
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return;
      const key = cursor.key;
      if (typeof key === "string" && key.startsWith("ledgerboard-tab-folder:") && key !== current
          && (!cursor.value?.used || cursor.value.used < oldest)) cursor.delete();
      cursor.continue();
    };
  }

  async function rememberDirectory(handle, key = DIRECTORY_KEY, kind = "board") {
    const database = await openDirectoryDatabase();
    await new Promise((resolve, reject) => {
      const transaction = database.transaction(DIRECTORY_STORE, "readwrite");
      const STORE = transaction.objectStore(DIRECTORY_STORE);
      pruneTabFolders(STORE, key);
      STORE.put({ handle, kind, ...(key.startsWith("ledgerboard-tab-folder:") ? { used: Date.now() } : {}) }, key);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
      transaction.oncomplete = () => resolve();
    });
    database.close();
    if (key === DIRECTORY_KEY) { rememberedHandle = handle; rememberedKind = kind; }
  }

  async function assertFolderExists(directory) {
    if (!directory) return;
    try { await directory.entries().next(); }
    catch (error) {
      if (error?.name !== "NotFoundError") throw error;
      throw Object.assign(new Error(`The folder ${directory.name} cannot be found.`), { code: "folder-not-found", folderName: directory.name });
    }
  }

  function folderQuestionsKey(directory) {
    return directory?.name ? `${FOLDER_QUESTIONS_PREFIX}${directory.name}` : null;
  }

  function folderQuestionId(directory) {
    if (!folderQuestionIds.has(directory)) {
      folderQuestionIds.set(directory, window.crypto?.randomUUID?.() || `${Date.now().toString(36)}-${++folderQuestionSequence}`);
    }
    return folderQuestionIds.get(directory);
  }

  function folderQuestionHandle(directory) {
    try { if (typeof structuredClone === "function") return structuredClone(directory); }
    catch (error) {
      if (error?.name !== "DataCloneError") throw error;
    }
    return Object.fromEntries(Object.entries(directory).filter(([, value]) =>
      value === null || ["string", "number", "boolean"].includes(typeof value)));
  }

  async function folderQuestionEntry(directory, entries) {
    for (const entry of entries) {
      if ((entry.id && folderQuestionIds.has(directory) && entry.id === folderQuestionIds.get(directory))
        || await sameDirectory(directory, entry.handle)) {
        folderQuestionIds.set(directory, entry.id);
        return entry;
      }
    }
    return null;
  }

  async function folderQuestions(directory) {
    const key = folderQuestionsKey(directory);
    if (!key || !canRememberDirectories()) return null;
    try {
      const saved = await readRememberedDirectory(key);
      if (!saved) return null;
      const entries = Array.isArray(saved) ? saved : [saved];
      return await folderQuestionEntry(directory, entries);
    }
    catch (error) { console.warn("LedgerBoard could not read the saved folder choices.", error); return null; }
  }

  async function rememberFolderQuestions(directory, questions) {
    const key = folderQuestionsKey(directory);
    if (!key || !canRememberDirectories()) return;
    try {
      const saved = await readRememberedDirectory(key);
      const entries = Array.isArray(saved) ? saved : saved ? [saved] : [];
      const previous = await folderQuestionEntry(directory, entries);
      if (!questions.length && !previous) return;
      const id = previous?.id || folderQuestionId(directory);
      const next = entries.filter((entry) => entry !== previous);
      if (questions.length) next.push({ id, handle: previous?.handle || folderQuestionHandle(directory), questions });
      const database = await openDirectoryDatabase();
      await new Promise((resolve, reject) => {
        const transaction = database.transaction(DIRECTORY_STORE, "readwrite");
        const store = transaction.objectStore(DIRECTORY_STORE);
        if (next.length) store.put(next, key);
        else store.delete(key);
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error);
        transaction.oncomplete = () => resolve();
      });
      database.close();
    } catch (error) {
      dispatch({ type: "notice", tone: "warning", message: "This browser could not remember the choice for another visit. Your copy is still here." });
      console.warn("LedgerBoard could not remember the folder choices.", error);
    }
  }

  async function forgetDirectory() {
    if (canRememberDirectories()) {
      if (rememberedHandle || directoryHandle || diagramDirectory) await rememberFolderQuestions(rememberedHandle || directoryHandle || diagramDirectory, []);
      const database = await openDirectoryDatabase();
      await new Promise((resolve, reject) => {
        const transaction = database.transaction(DIRECTORY_STORE, "readwrite");
        const STORE = transaction.objectStore(DIRECTORY_STORE);
        STORE.delete(DIRECTORY_KEY);
        STORE.delete(DIAGRAM_DIRECTORY_KEY);
        const key = tabFolderKey();
        if (key) STORE.delete(key);
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error);
        transaction.oncomplete = () => resolve();
      });
      database.close();
    }
    directoryHandle = null;
    rememberedHandle = null;
    rememberedKind = "board";
    diagramDirectory = null;
    computerFolderKind = "";
    tabProject({ id: null });
    if (!projectRecord || projectRecord.place === "computer") window.LedgerBoardEntry?.project(null);
  }

  async function directoryPermission(handle) {
    if (handle?.projectId) return "granted";
    if (!handle || typeof handle.queryPermission !== "function") return "unknown";
    try {
      return await handle.queryPermission({ mode: "readwrite" });
    } catch {
      return "unknown";
    }
  }

  async function reportDirectoryState({ refresh = false, message = "", failed = false } = {}) {
    let canPersist = directoryPersistenceAvailable;
    if (refresh && canPersist) {
      try {
        const tab = tabProject();
        const saved = tab?.computer ? await readRememberedDirectory(tab.computer) : tab ? null : await readRememberedDirectory();
        rememberedHandle = saved?.handle ?? null;
        rememberedKind = saved?.kind || "board";
        // Older diagram-only folders were remembered under both keys without a kind.
        if (rememberedHandle && !saved?.kind && canRememberDirectories()) {
          const diagrams = await readRememberedDirectory(DIAGRAM_DIRECTORY_KEY);
          if (await sameDirectory(rememberedHandle, diagrams?.handle)) rememberedKind = "diagram";
        }
        if (projectRecord) {
          window.LedgerBoardEntry?.project(window.LedgerBoardEntry.projectName(projectRecord), projectRecord.kind, false);
        } else if (rememberedHandle) {
          const name = rememberedKind === "diagram" ? rememberedHandle.name
            : tab?.name || (tab?.computer ? rememberedHandle.name : window.LedgerBoardEntry.recent() || rememberedHandle.name);
          window.LedgerBoardEntry?.project(name, rememberedKind, !tab?.computer);
        } else {
          const active = !tab ? await getProjectStore()?.active() : null;
          if (active && active.place !== "computer") window.LedgerBoardEntry?.project(window.LedgerBoardEntry?.projectName(active), active.kind);
          else if (!tab) window.LedgerBoardEntry?.project(null);
        }
      } catch {
        canPersist = false;
        directoryPersistenceAvailable = false;
        rememberedHandle = null;
        message ||= "This browser could not read a remembered folder handle.";
      }
    }
    const directory = directoryHandle || diagramDirectory || (!projectRecord ? rememberedHandle : null);
    const permission = directory
      ? await directoryPermission(directory)
      : "unavailable";
    dispatch({
      type: "directoryState",
      canChoose: canChooseDirectories(),
      canPersist,
      storageMode: currentStorageMode(),
      hasSavedBoard: Boolean(directory),
      folderName: directory?.name || "",
      folderKind: computerFolderKind || rememberedKind,
      folderOpen: Boolean(directoryHandle || diagramDirectory),
      permission,
      message,
      ...(failed ? { failed } : {}),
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
    if (projectRecord && projectFolder && (directory === projectFolder || !directory)) {
      if (projectRecord.kind !== "board") return null;
      const handles = await Promise.all(Object.values(FILES).map((name) => projectFolder.getFileHandle(name)));
      const [boardSource, configSource, historySource] = await Promise.all(handles.map(readText));
      const record = (await getProjectStore().list(projectRecord.id))[0] || projectRecord;
      return {
        handles: { boardHandle: handles[0], configHandle: handles[1], historyHandle: handles[2] },
        bundle: { rootName: projectRecord.name || projectBoardName(configSource) || "Untitled project", boardSource, configSource, historySource,
          storageMode: currentStorageMode(), needsExport: !projectStore.persistent, project: publicProject(record), projectResume: Boolean(projectResume) },
      };
    }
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
    if (!directory && memoryBundle()) {
      const bundle = memoryBundle();
      return {
        handles: null,
        bundle: {
          rootName: bundle.rootName,
          boardSource: bundle.boardSource,
          configSource: bundle.configSource,
          historySource: bundle.historySource,
          storageMode: "draft",
          needsExport: bundle.needsExport,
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
      await assertFolderExists(directory);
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
    const fileName = fileNames[0] ?? window.LedgerBoardModel.bundleFile(error?.fileName);
    dispatch({
      type: "externalChange",
      status: "invalid",
      fileName,
      fileNames: fileNames.length ? fileNames : [fileName].filter(Boolean),
      message: errorMessage(error),
      line: errorLine(error),
      canNormalize: Boolean(error && typeof error === "object" && error.canNormalize),
      ...(bundle ? { bundle } : {}),
    });
  }

  function stopFolderWatch() {
    if (!folderWatch) return;
    window.clearInterval(folderWatch.timer);
    folderWatch.sampleRelease?.();
    folderWatch.monitor.dispose();
    folderWatch = null;
  }

  function setSampleMode(active) {
    const paused = Boolean(active);
    if (samplePaused === paused) return;
    samplePaused = paused;
    const watch = folderWatch;
    if (watch) {
      if (paused) watch.sampleRelease ||= watch.monitor.hold();
      else {
        watch.sampleRelease?.();
        watch.sampleRelease = null;
        if (!watch.signatures.size) watch.monitor.notify(FILES.board);
        if (watch.polling) watch.resumePending = true;
        else void pollFolder(watch);
      }
    }
    if (!paused && !rememberedHandle && directoryPersistenceAvailable) void reportDirectoryState({ refresh: true });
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
    if (samplePaused || watch.polling || folderWatch !== watch || document.visibilityState === "hidden") return;
    watch.polling = true;
    try {
      for (const fileName of Object.values(FILES)) {
        if (samplePaused || folderWatch !== watch) break;
        const signature = await fileSignature(watch.directory, fileName);
        if (samplePaused || folderWatch !== watch || !signature) continue;
        const previous = watch.signatures.get(fileName);
        watch.signatures.set(fileName, signature);
        if (previous && previous !== signature) watch.monitor.notify(fileName);
      }
    } finally {
      watch.polling = false;
      if (watch.resumePending && !samplePaused && folderWatch === watch) {
        watch.resumePending = false;
        void pollFolder(watch);
      }
    }
  }

  function startFolderWatch(directory, bundle) {
    if (folderWatch?.directory === directory) {
      folderWatch.monitor.acknowledge(bundle);
      return;
    }
    stopFolderWatch();
    const watch = { directory, signatures: new Map(), polling: false, resumePending: false, timer: null, monitor: null, sampleRelease: null };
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
        dispatch({ type: "externalChange", status: "valid", fileName: fileNames[0], fileNames, bundle: next, changed: Date.now() });
      },
      onError: ({ error, fileNames }) => {
        if (folderWatch === watch) dispatchExternalFailure(error, fileNames);
      },
    });
    watch.monitor.acknowledge(bundle);
    if (samplePaused) watch.sampleRelease = watch.monitor.hold();
    watch.timer = window.setInterval(() => void pollFolder(watch), FOLDER_POLL_INTERVAL_MS);
    folderWatch = watch;
    // Prime the signatures, then confirm nothing changed between the load and
    // the first poll; identical content is dropped by the monitor.
    void pollFolder(watch).then(() => {
      if (folderWatch === watch && !samplePaused) watch.monitor.notify(FILES.board);
    });
  }

  function pollOpenFolder() {
    if (!samplePaused && folderWatch) void pollFolder(folderWatch);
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

  async function load(directory = directoryHandle, resumeAttempt = null, replacing = false, { expectedBundle, deferOnSample = false, rememberRecent = true } = {}) {
    let loaded;
    try { loaded = await readBundle(directory); }
    catch (error) {
      if (directory) {
        if (!error.folderName) error.folderName = directory.name;
        if (error.name === "NotFoundError" && !error.fileName) error.code = "folder-not-found";
      }
      throw error;
    }
    if (!loaded) return false;
    if (resumeAttempt !== null && resumeAttempt !== connectionAttempt) return false;
    if (deferOnSample && sampleEntry()) return false;
    if (expectedBundle) assertDraftFolderReadback(loaded.bundle, expectedBundle);
    let validation;
    try {
      validation = window.LedgerBoardModel.validateBundleSources(
        loaded.bundle.boardSource,
        loaded.bundle.configSource,
        loaded.bundle.historySource,
      );
    } catch (error) {
      if (error.canNormalize && !directoryHandle && !memoryBundle() && !providerAdapter) {
        normalizationDirectory = directory;
      }
      if (directory) error.folderName = directory.name;
      error.boardSource = loaded.bundle.boardSource;
      error.configSource = loaded.bundle.configSource;
      error.historySource = loaded.bundle.historySource;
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
      const name = projectBoardName(loaded.bundle.configSource, loaded.bundle.rootName || directory.name) || directory.name;
      window.LedgerBoardEntry?.project(name, "board", rememberRecent);
      const tab = tabProject();
      if (tab?.computer && await sameDirectory(directory, rememberedHandle)) tabProject({ ...tab, name });
      startFolderWatch(directory, loaded.bundle);
    } else {
      stopFolderWatch();
    }
    const questions = loaded.bundle.storageMode === "direct" && directory ? await folderQuestions(directory) : null;
    dispatch({
      type: "load",
      bundle: {
        ...displayedBundle,
        storage: storageDescriptor(loaded.bundle.storageMode),
        bundleVersion: validation.bundleVersion,
        declaredBundleVersion: validation.declaredBundleVersion,
        requiresMigration: validation.requiresMigration,
        warnings: validation.warnings,
        recovery,
        ...(questions?.questions?.length ? { questions: questions.questions } : {}),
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
    if (attempt !== connectionAttempt) return;
    const board = await projectFolderFile(selected, FILES.board);
    if (board) {
      lastBoardDirectory = selected;
      const changed = !await sameDirectory(selected, directoryHandle || diagramDirectory) || Boolean(projectRecord);
      const previous = projectRecord;
      if (changed) {
        const loaded = await readBundle(selected);
        try {
          window.LedgerBoardModel.validateBundleSources(loaded.bundle.boardSource, loaded.bundle.configSource, loaded.bundle.historySource);
        } catch (error) {
          if (error.canNormalize && !directoryHandle && !memoryBundle() && !providerAdapter) normalizationDirectory = selected;
          error.folderName = selected.name;
          error.boardSource = loaded.bundle.boardSource;
          error.configSource = loaded.bundle.configSource;
          error.historySource = loaded.bundle.historySource;
          throw error;
        }
        await clearActiveProject({ keepRecent: true, clear: true, notify: false });
      }
      try {
        if (!await load(selected, attempt, true)) return;
        diagramDirectory = null;
        computerFolderKind = "board";
        draftBundle = null;
        await getProjectStore()?.activate(null);
        await rememberLoadedDirectory();
        return;
      } catch (error) {
        if (changed && previous && attempt === connectionAttempt) {
          try {
            await getProjectStore().activate(previous.id);
            await setProject(previous, { resume: true, rememberRecent: false });
          } catch (restore) {
            throw new Error(`${errorMessage(error)} The previous project could not be restored: ${errorMessage(restore)}`);
          }
        }
        throw error;
      }
    }
    if (await projectFolderFile(selected, FILES.config) || await projectFolderFile(selected, FILES.history)) {
      lastBoardDirectory = selected;
      await readBundle(selected);
      return;
    }
    const diagrams = await projectComputerDiagrams(selected);
    if (diagrams.entries.some(([path]) => /\.(?:ledgerdraw|ledger\.json)$/i.test(path))) {
      await openComputerDiagrams(selected, attempt);
      return;
    }
    pendingComputerFolder = selected;
    dispatch({ type: "folderQuestion", name: selected.name });
  }

  async function openComputerDiagrams(directory, attempt = connectionAttempt, { show = true, resume = false } = {}) {
    const changed = !await sameDirectory(directory, diagramDirectory || directoryHandle);
    if (changed && !resume) {
      await clearActiveProject({ keepRecent: true, clear: true, notify: false });
      stopFolderWatch();
      draftBundle = null;
      if (providerAdapter) await disconnectProviderAdapter();
      directoryHandle = null;
    }
    if (attempt !== connectionAttempt) return;
    if (!resume) await getProjectStore()?.activate(null);
    diagramDirectory = directory;
    computerFolderKind = "diagram";
    window.LedgerBoardEntry?.project(directory.name, "diagrams", !resume);
    if (!resume && canRememberDirectories()) {
      try { await rememberDirectory(directory, DIRECTORY_KEY, "diagram"); await rememberDirectory(directory, DIAGRAM_DIRECTORY_KEY); }
      catch { directoryPersistenceAvailable = false; }
    }
    const key = tabFolderKey();
    if (key && canRememberDirectories()) {
      try { await rememberDirectory(directory, key, "diagram"); tabProject({ computer: key }); }
      catch { directoryPersistenceAvailable = false; }
    }
    await reportDirectoryState();
    dispatch({ type: "projectState", project: null, state: "saved", place: "computer", folderName: directory.name });
    if (!resume) dispatch({ type: "diagramTreeChanged" });
    if (show && window.LedgerBoardEntry?.route()?.view !== "diagrams") dispatch({ type: "showDiagrams" });
  }

  async function startComputerFolder() {
    const directory = pendingComputerFolder;
    if (!directory) throw new Error("Choose a folder again.");
    pendingComputerFolder = null;
    await openComputerDiagrams(directory, connectionAttempt, { show: false });
  }

  function shareBoardProject(work) {
    if (boardProjectOpening) return boardProjectOpening;
    const operation = work();
    boardProjectOpening = operation;
    const clear = () => { if (boardProjectOpening === operation) boardProjectOpening = null; };
    void operation.then(clear, clear);
    return operation;
  }

  function initializeComputerBoard(directory) {
    return shareBoardProject(() => initializeComputerBoardWork(directory));
  }

  async function initializeComputerBoardWork(directory) {
    const bundle = window.LedgerBoardModel.createDraftBundle({ timeZone: window.LedgerBoardModel.computerTimeZone() });
    const config = window.LedgerBoardModel.parseConfig(bundle.configSource);
    config.workspace.boardTitle = directory.name;
    bundle.configSource = window.LedgerBoardModel.serializeConfig(bundle.configSource, config);
    for (const name of Object.values(FILES)) if (await projectFolderFile(directory, name)) throw projectFolderConflict(name);
    const created = new Map();
    try {
      for (const name of Object.values(FILES)) {
        const handle = await projectFolderFile(directory, name, true);
        if (handle) created.set(name, handle);
      }
      for (const name of Object.values(FILES)) {
        const handle = created.get(name);
        if (!handle) throw new Error(`${name} could not be created.`);
        if ((await (await handle.getFile()).text()) !== "") throw projectFolderConflict(name);
        await writeText(handle, storage.bundleSource(bundle, name), { writableOptions: { mode: "exclusive" } });
      }
    } catch (error) {
      for (const [name, handle] of created) {
        try {
          const latest = await projectFolderFile(directory, name);
          if (latest && await sameDirectory(latest, handle) && (await (await latest.getFile()).text()) === "") await directory.removeEntry(name);
        } catch { /* Do not delete a file that could not be confirmed empty. */ }
      }
      throw error;
    }
    diagramDirectory = null;
    directoryHandle = directory;
    computerFolderKind = "board";
    if (!await load(directory, connectionAttempt, true)) throw new Error("The board could not be opened after it was created.");
    draftBundle = null;
    await rememberLoadedDirectory();
  }

  async function rememberLoadedDirectory() {
    if (memoryBundle()) {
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
      await rememberDirectory(directoryHandle || diagramDirectory, DIRECTORY_KEY, computerFolderKind || "board");
      const key = tabFolderKey();
      if (key) {
        await rememberDirectory(directoryHandle || diagramDirectory, key, computerFolderKind || "board");
        const name = window.LedgerBoardEntry?.recent() || directoryHandle?.name || diagramDirectory?.name;
        tabProject({ computer: key, ...(name ? { name } : {}) });
      }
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
      throw Object.assign(new Error("Folder access was not granted. Open the previous board or choose another folder to try again."), { code: "permission" });
    }
    await assertFolderExists(rememberedHandle);
    if (rememberedKind === "diagram" && !await projectFolderFile(rememberedHandle, FILES.board)) {
      await openComputerDiagrams(rememberedHandle, attempt);
      return;
    }
    if (!await load(rememberedHandle, attempt, true)) return;
    if (projectRecord) await clearActiveProject({ keepRecent: true, clear: true, notify: false });
    computerFolderKind = "board";
    diagramDirectory = null;
    draftBundle = null;
    await getProjectStore()?.activate(null);
    await reportDirectoryState();
  }

  async function resumeRememberedBoard() {
    const attempt = connectionAttempt;
    const tab = tabProject();
    if (tab && !tab.computer) return;
    const permission = await reportDirectoryState({ refresh: true });
    if (attempt !== connectionAttempt || !canChooseDirectories() || permission !== "granted" || sampleEntry()) return;
    dispatch({ type: "entryReady", opening: true });
    try {
      await assertFolderExists(rememberedHandle);
      if (rememberedKind === "diagram" && !await projectFolderFile(rememberedHandle, FILES.board)) {
        await openComputerDiagrams(rememberedHandle, attempt, { show: window.LedgerBoardEntry?.route()?.view !== "home", resume: true });
      }
      else {
        await load(rememberedHandle, attempt, false, { deferOnSample: true, rememberRecent: false });
        if (attempt !== connectionAttempt) {
          await reportDirectoryState();
          return;
        }
        computerFolderKind = "board";
        diagramDirectory = null;
      }
    } catch (error) {
      if (attempt === connectionAttempt && !sampleEntry()) throw error;
    }
    await reportDirectoryState();
  }

  function sampleEntry() {
    const navigation = window.LedgerBoardDiagramAssets?.navigation?.(true);
    return Boolean(navigation?.sampleRoute());
  }

  function getProjectStore() {
    if (!projectStore && window.LedgerBoardProjectStorage) {
      projectStore = window.LedgerBoardProjectStorage.createStore(window.indexedDB, { cloneDiagram: cloneProjectDiagram });
      projectStore.subscribe((id, path, remote, kind) => {
        if (id === null && kind === "ready") {
          if (!projectRecord && !directoryHandle && !sampleEntry()) void resumeProject().then(() => reportDirectoryState());
          return;
        }
        if (projectRecord?.id !== id) return;
        if (remote && (kind === "place" || kind === "removed")) {
          void getProjectStore().list(id).then((items) => {
            const next = items[0];
            if (next && !next.released && next.place === projectRecord?.place && window.LedgerBoardProjectStorage.sameRemote(next.remote, projectRecord?.remote)) return;
            void clearActiveProject({ keepRecent: true, release: true }).then(() => {
              dispatch({ type: "projectReleased", removed: !next });
              if (next?.released) void reportDirectoryState({ refresh: true });
            });
          });
          return;
        }
        if (kind === "conflicts") {
          if (remote) void projectStore.conflicts(id).then((values) => {
            for (const [name, value] of Object.entries(values)) dispatch({ type: "projectRemote", id,
              kind: projectConflictKind(value), path: name, conflict: value });
          });
          return;
        }
        if (kind === "deletions" && remote) {
          void projectStore.deletions(id).then((values) => dispatch({ type: "projectRemote", id, kind: "deleted",
            paths: Object.entries(values).map(([path, source]) => ({ path, source })) }));
          return;
        }
        // Another tab publishes the first board as a file batch, not as a kind change.
        if (remote && projectRecord.kind === "diagram" && (path === "__board__" || Object.values(FILES).includes(path))) {
          void refreshDiagramBoard(id).catch((error) => dispatch({ type: "loadError", message: errorMessage(error), canNormalize: Boolean(error.canNormalize) }));
          return;
        }
        if (path && !remote && (kind === "storage-error" || projectPersistent !== projectStore.persistent)) {
          projectPersistent = projectStore.persistent;
          if (kind === "storage-error") {
            reportProject({ state: "error", message: "This browser could not keep this change. Your copy is still here." });
          } else {
            if (projectPersistent && projectState?.state === "error") projectState = { state: projectRecord.place ? "saving" : "local" };
            reportProject();
          }
        }
        if (remote && (kind === undefined || kind === "remote") && (path === "__board__" || Object.values(FILES).includes(path))) {
          void readBundle().then(async (loaded) => {
            if (!loaded) return;
            const revisions = await projectStore.revisions(id);
            const version = (await projectStore.list(id))[0]?.version ?? 0;
            const base = Object.fromEntries(Object.values(FILES).map((name, index) => [
              ["boardSource", "configSource", "historySource"][index], revisions.find((item) => item.path === name)?.source ?? loaded.bundle[["boardSource", "configSource", "historySource"][index]],
            ]));
            dispatch({ type: "externalChange", status: "valid", fileNames: path === "__board__" ? Object.values(FILES) : [path],
              bundle: loaded.bundle, base, version, project: true });
          });
          return;
        }
        if (!path?.startsWith("diagrams/")) return;
        const file = [...diagramTreePaths].find(([, value]) => `diagrams/${value}` === path);
        if (file) dispatch({ type: "diagramChanged", fileId: file[0] });
        dispatch({ type: "diagramTreeChanged" });
      });
      window.addEventListener("online", () => { if (["onedrive", "github"].includes(projectRecord?.place)) void projectSyncHost().flush(projectRecord.id); });
    }
    return projectStore;
  }

  function cloneProjectDiagram(source, id, local) {
    window.LedgerBoardDiagramAssets.load();
    const model = window.LedgerBoardDiagram;
    const result = model.readDiagram(source);
    if (result.kind !== "editable") return source;
    const document = result.document;
    const mine = local ? model.readDiagram(local) : null;
    const tickets = new Set(mine?.kind === "editable" ? mine.document.tickets ?? [] : []);
    return model.writeDiagram({ ...document, id, title: `${document.title} (other)`, tickets: (document.tickets ?? []).filter((ticket) => !tickets.has(ticket)) });
  }

  function publicProject(record = projectRecord) {
    if (!record) return null;
    return { id: record.id, name: record.name, kind: record.kind, place: record.place, path: record.locationPath ?? [],
      version: record.version ?? 0, persistent: Boolean(projectStore?.persistent), ...(record.diagramTitle ? { diagramTitle: record.diagramTitle } : {}) };
  }

  function reportProject(state = projectState, configSource = null) {
    projectState = state;
    dispatch({ type: "projectState", project: publicProject(), state: state ?? (projectRecord?.place ? "saved" : "local"),
      ...(configSource !== null ? { configSource } : {}) });
  }

  function requestProjectPersistence() {
    const storage = window.navigator.storage;
    if (projectPersistenceAsked || typeof storage?.persist !== "function") return;
    projectPersistenceAsked = true;
    void Promise.resolve().then(() => storage.persist()).catch(() => {
      console.warn("LedgerBoard could not request persistent browser storage.");
    });
  }

  function projectName(name) {
    return window.LedgerBoardProjectStorage.projectName(name);
  }

  function projectConflictKind(value) {
    return value.kind === "diagram" ? "diagram-conflict" : value.kind === "board-deleted" ? "board-deleted"
      : value.kind === "board-invalid" ? "board-invalid" : window.LedgerBoardModel.fieldQuestion(value) ? "field-conflict" : "file-conflict";
  }

  function projectBoardName(source, current = "", original = "") {
    const title = window.LedgerBoardModel.parseConfig(source).workspace?.boardTitle || "";
    if (original && title === original && current.startsWith(`${original} (`) && /^\(\d+\)$/.test(current.slice(original.length + 1))) return current;
    return title === "Untitled board" ? current : title;
  }

  function setProjectFolder(record) {
    projectFolder = window.LedgerBoardProjectStorage.folder(getProjectStore(), record.id, record.name || "Untitled project");
  }

  async function setProjectBoardName(name, record = projectRecord) {
    if (record?.kind !== "board") return null;
    const store = getProjectStore();
    const source = await store.read(record.id, FILES.config);
    if (source === null) return null;
    const config = window.LedgerBoardModel.parseConfig(source);
    if (config.workspace.boardTitle === name) return source;
    config.workspace.boardTitle = name;
    const next = window.LedgerBoardModel.serializeConfig(source, config);
    await store.write(record.id, FILES.config, next);
    return next;
  }

  function projectSyncHost() {
    if (!projectSync) {
      const store = getProjectStore();
      projectSync = window.LedgerBoardProjectStorage.createSync({
        store, provider: {
          write: (record, ...args) => projectRemoteProvider(record.remote).write(record, ...args),
          remove: (record, ...args) => projectRemoteProvider(record.remote).remove(record, ...args),
          tree: (record) => projectRemoteProvider(record.remote).tree(record),
          read: (record, ...args) => projectRemoteProvider(record.remote).read(record, ...args),
          readMany: (record, entries) => {
            const provider = projectRemoteProvider(record.remote);
            return provider.readMany ? provider.readMany(record, entries) : window.LedgerBoardProjectStorage.mapFiles(entries, async ([path, item]) => provider.read(record, path, item));
          },
          commit: (record, changes, message) => projectRemoteProvider(record.remote).commit(record, changes, message),
          supportsCommit: (record) => record.place === "github",
          timing: (place) => place === "github" ? { delay: 30000, max: 300000 } : null,
        },
        numbering: window.LedgerBoardModel,
        authorized: (record) => record.place === "github" ? projectGithubSigned : projectConnection(record.remote?.root === "drive" ? "Files.ReadWrite" : "Files.ReadWrite.AppFolder").signed,
        merge: (value) => window.LedgerBoardModel.mergeBoardBundles(value),
        plan: (value) => window.LedgerBoardModel.planBundleMergeSave(value),
        cloneDiagram: cloneProjectDiagram,
        onState: (value) => {
          if (projectRecord?.id === value.id) {
            if (value.state === "saved") projectState = { state: "saved" };
            else projectState = value;
            reportProject(projectState);
          }
          if (value.state === "saved" && ["onedrive", "github"].includes(value.place)) requestProjectPersistence();
        },
        onRemote: (value) => {
          if (projectRecord?.id !== value.id) return;
          if (value.kind === "renamed") {
            void getProjectStore().list(value.id).then((items) => {
              if (items[0] && projectRecord?.id === value.id) { projectRecord = items[0]; reportProject(); }
            });
          }
          if (value.kind === "board") {
            void (value.bundle ? Promise.resolve({ bundle: value.bundle }) : readBundle()).then(async (loaded) => {
              if (!loaded || projectRecord?.id !== value.id) return;
              const name = projectBoardName(loaded.bundle.configSource, projectRecord.name, projectRecord.importedTitle);
              if (name && name !== projectRecord.name) {
                projectRecord = await getProjectStore().update(projectRecord.id, { name });
                window.LedgerBoardEntry?.project(name, projectRecord.kind);
                reportProject();
              }
              dispatch({ type: "externalChange", status: "valid", fileNames: value.paths, bundle: loaded.bundle, base: value.base,
                version: value.version, renames: value.renames, project: true });
            });
          } else if (value.kind === "board-conflict") {
            dispatch({ type: "externalChange", status: "valid", fileNames: value.paths, bundle: value.bundle, base: value.base,
              version: value.version, project: true, projectConflict: true, conflicts: value.conflicts, remote: value.remote });
          }
          dispatch({ type: "projectRemote", ...value });
        },
      });
    }
    return projectSync;
  }

  function projectAuthHost(scope = projectScope) {
    const connection = projectConnection(scope);
    projectScope = scope;
    projectAuth = connection.auth;
    projectProvider = connection.provider;
    return projectAuth;
  }

  function projectConnection(scope) {
    if (projectConnections.has(scope)) return projectConnections.get(scope);
    const auth = oneDrive.createPublicClientAuth({
      scope, timeout: 0, onWaiting: (value) => {
        projectWaiting = value;
        dispatch({ type: "projectAuthState", ...value });
      },
    });
    auth.configure({ clientId: "803d089f-40cb-4624-a7a7-0aa57ae720db", tenant: "common" });
    const provider = window.LedgerBoardProjectOneDrive.createProvider({ auth });
    const connection = { auth, provider, signed: false };
    projectConnections.set(scope, connection);
    return connection;
  }

  function githubBroker() {
    window.LedgerBoardDiagramAssets?.load();
    if (!projectGithubBroker) projectGithubBroker = window.__ledgerboardDiagramGithubBroker ?? window.LedgerBoardDiagramGithubAuth?.createDiagramGithubBroker();
    return projectGithubBroker;
  }

  function projectGithub() {
    if (!projectGithubProvider) {
      if (!window.LedgerBoardProjectGithub) throw new Error("GitHub is unavailable in this build.");
      const broker = githubBroker();
      if (!broker) throw new Error("GitHub is unavailable in this build.");
      projectGithubProvider = window.LedgerBoardProjectGithub.createProvider({ broker, onAuthFailure: projectGithubForget });
    }
    return projectGithubProvider;
  }

  async function projectGithubStatus() {
    const provider = projectGithub();
    if (projectGithubSigned) return { login: projectGithubSigned };
    if (!provider.hasSession()) return null;
    if (!projectGithubStatusPending) {
      projectGithubStatusPending = provider.status().then((result) => {
        projectGithubSigned = result?.login || false;
        return result || null;
      }).finally(() => { projectGithubStatusPending = null; });
    }
    return projectGithubStatusPending;
  }

  function projectGithubForget() {
    projectGithubSigned = false;
    const provider = projectGithub();
    if (provider.hasSession()) provider.forget();
  }

  function projectGithubResume(record) {
    if (!projectGithub().hasSession()) return;
    void projectGithubStatus().then((result) => {
      if (projectRecord?.id !== record.id) return;
      if (result?.login) {
        projectSyncHost().place(record.id, "github");
        void projectSyncHost().check(record.id, { force: true });
        void projectSyncHost().flush(record.id);
      } else {
        projectSyncHost().place(record.id, "github", "auth");
      }
    }).catch((error) => {
      if (projectRecord?.id !== record.id) return;
      const auth = ["reconnect", "invalid-session", "disconnected"].includes(error?.code);
      projectSyncHost().place(record.id, "github", auth ? "auth" : "offline");
      if (error?.code !== "offline" && error?.code !== "configuration-error" && !auth) {
        dispatch({ type: "projectState", project: publicProject(), state: { state: "error", code: error?.code, message: errorMessage(error) } });
      }
    });
  }

  function projectGithubConnect(message = {}) {
    const provider = projectGithub();
    if (message.fresh) projectGithubForget();
    if (projectGithubSigned) return Promise.resolve({ login: projectGithubSigned });
    if (projectGithubPending) {
      if (message.retry) projectGithubAuth?.retry?.();
      return projectGithubPending;
    }
    if (projectRecord?.place === "github") projectSyncHost().clearError(projectRecord.id);
    projectGithubAuth = { retry: null, cancel: null };
    const attempt = provider.connect({ onState: (value) => {
      projectGithubAuth = value;
      dispatch({ type: "projectAuthState", provider: "github", ...value });
    } }).then((value) => {
      if (typeof value?.login !== "string" || !value.login) throw new Error("GitHub did not confirm sign-in.");
      projectGithubSigned = value.login;
      return value;
    });
    projectGithubPending = attempt;
    void attempt.finally(() => { if (projectGithubPending === attempt) projectGithubPending = null; }).catch(() => {});
    return attempt;
  }

  async function setProject(record, { resume = false, rememberRecent = true } = {}) {
    const previous = projectRecord;
    const current = projectSyncHost().state(record.id);
    projectRecord = record;
    tabProject({ id: record.id });
    window.LedgerBoardEntry?.project(window.LedgerBoardEntry.projectName(record), record.kind, rememberRecent);
    setProjectFolder(record);
    projectResume = resume;
    projectPersistent = getProjectStore().persistent;
    if (record.place === "onedrive") {
      projectAuthHost(record.remote?.root === "drive" ? "Files.ReadWrite" : "Files.ReadWrite.AppFolder");
      if (previous?.id !== record.id || previous.place !== record.place) {
        projectSyncHost().place(record.id, "onedrive", resume && !projectConnection(projectScope).signed ? "auth" : "saving");
      }
    } else if (record.place === "github") {
      if (resume) projectGithubResume(record);
      if (previous?.id !== record.id || previous.place !== record.place) {
        projectSyncHost().place(record.id, "github", resume && !projectGithubSigned && !projectGithub().hasSession() ? "auth" : "saving");
      }
    } else projectSyncHost().place(record.id, null);
    const signed = record.place === "github" ? projectGithubSigned : record.place === "onedrive" ? projectConnection(projectScope).signed : false;
    const hasSession = record.place === "github" && projectGithub().hasSession();
    projectState = ["onedrive", "github"].includes(record.place) && previous?.id === record.id && previous.place === record.place
      ? current : ["onedrive", "github"].includes(record.place) ? { state: resume && !signed && !hasSession ? "auth" : "saving" } : { state: "local" };
    reportProject();
    if (["onedrive", "github"].includes(record.place)) void getProjectStore().deletions(record.id).then((values) => {
      if (projectRecord?.id === record.id && Object.keys(values).length) dispatch({ type: "projectRemote", id: record.id, kind: "deleted",
        paths: Object.entries(values).map(([path, source]) => ({ path, source })) });
    });
  }

  function ensureProject(kind, options = {}) {
    return kind === "board" && (options.fresh || projectRecord?.kind !== "board")
      ? shareBoardProject(() => ensureProjectWork(kind, options)) : ensureProjectWork(kind, options);
  }

  async function ensureProjectWork(kind, { fresh = false, resume = false } = {}) {
    const store = getProjectStore();
    if (!store) return null;
    if (projectRecord && !fresh && (kind !== "board" || projectRecord.kind === "board")) return projectRecord;
    const previous = projectRecord;
    let record = projectRecord;
    let created = false;
    let changedKind = false;
    try {
      if (!record || fresh) {
        record = await store.create(kind === "board" ? { kind, active: false } : { kind });
        created = kind === "board";
      } else if (kind === "board") {
        const name = record.name || record.diagramTitle || "";
        record = await store.update(record.id, { kind: "board", ...(name && !record.name ? { name } : {}) });
        changedKind = true;
      }
      if (kind === "board") {
        const bundle = window.LedgerBoardModel.createDraftBundle({ timeZone: window.LedgerBoardModel.computerTimeZone() });
        const entries = [];
        for (const [index, name] of Object.values(FILES).entries()) {
          if (await store.read(record.id, name) === null) {
            let source = [bundle.boardSource, bundle.configSource, bundle.historySource][index];
            if (name === FILES.config && (record.name || record.diagramTitle)) {
              const config = window.LedgerBoardModel.parseConfig(source);
              config.workspace.boardTitle = record.name || record.diagramTitle;
              source = window.LedgerBoardModel.serializeConfig(source, config);
            }
            entries.push([name, source]);
          }
        }
        if (entries.length) await store.batch(record.id, entries);
      }
      if (previous && fresh) await clearActiveProject({ keepRecent: true, clear: true, notify: false });
      if (kind === "board") await store.activate(record.id);
      await setProject(record, { resume });
      if (kind === "board" && !await load()) throw new Error("The board could not be opened.");
    } catch (error) {
      if (created) {
        try { await store.erase(record.id); }
        catch (cleanup) { console.warn("LedgerBoard could not remove the unfinished project.", cleanup); }
      }
      if (previous && (fresh || changedKind)) {
        try {
          if (changedKind) await store.update(previous.id, { kind: previous.kind, ...(previous.name ? {} : { name: "" }) });
          await store.activate(previous.id);
          await setProject(previous, { resume: true, rememberRecent: false });
        } catch (restore) {
          throw new Error(`${errorMessage(error)} The previous project could not be restored: ${errorMessage(restore)}`);
        }
      }
      throw error;
    }
    await reportDirectoryState();
    return record;
  }

  async function refreshDiagramBoard(id) {
    const record = (await getProjectStore().list(id))[0];
    if (record?.kind !== "board" || projectRecord?.id !== id || projectRecord.kind !== "diagram") return;
    await setProject(record, { resume: true, rememberRecent: false });
    if (projectRecord?.id === id) await load();
  }

  async function projectOwnsDiagram(record, id) {
    if (!record || record.incomplete || record.released) return false;
    const files = await getProjectStore().entries(record.id);
    return files.some((file) => file.path.startsWith("diagrams/") && !file.path.startsWith("diagrams/packs/")
      && /\.(?:ledgerdraw|ledger\.json)$/i.test(file.path) && window.LedgerBoardDiagramLinks.metadata(file.source)?.id === id);
  }

  async function findDiagramProject(id, preferred) {
    if (!/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(id || "")) return null;
    if (await projectOwnsDiagram(preferred, id)) return preferred;
    const store = getProjectStore();
    for (const candidate of await store.list()) {
      if (candidate.id !== preferred?.id && await projectOwnsDiagram(candidate, id)) return candidate;
    }
    return null;
  }

  /*! @ledgerboard-name:resumeProject */
  async function resumeProject() {
    const store = getProjectStore();
    if (!store) return false;
    const tab = tabProject();
    const target = window.location.hash.startsWith("#d=") ? window.location.hash.slice(3) : "";
    let record = tab?.id ? (await store.list(tab.id))[0] : tab ? null : await store.active();
    if (tab?.id && !record) {
      const active = await store.active();
      window.LedgerBoardEntry?.project(null, undefined, !active);
      tabProject({ id: null });
    } else if (tab && !tab.id && !tab.computer) {
      window.LedgerBoardEntry?.project(null, undefined, false);
    }
    if (target) {
      const owner = await findDiagramProject(target, record);
      if (owner && owner.id !== record?.id) {
        record = owner;
        await store.activate(record.id);
      }
    }
    if (!record) return false;
    if (record.place === "computer") {
      if (record.name) window.LedgerBoardEntry?.project(record.name, "board");
      return false;
    }
    await recoverPending(record, { wait: true });
    if (record.kind === "board") {
      const source = await store.read(record.id, FILES.config);
      if (source !== null) {
        const name = projectBoardName(source, record.name, record.importedTitle);
        if (name !== record.name) record.name = (await store.update(record.id, { name })).name;
      }
    }
    await setProject(record, { resume: true, rememberRecent: !tab?.id || tab.id !== record.id });
    if (record.kind === "board") {
      await load();
    }
    if (["onedrive", "github"].includes(record.place)) {
      const conflicts = await projectSyncHost().conflicts(record.id);
      const files = await store.entries(record.id);
      const revisions = new Map((await store.revisions(record.id)).map((value) => [value.path, value]));
      const unsent = files.some((file) => !revisions.get(file.path)?.revision || revisions.get(file.path)?.source !== file.source)
        || [...revisions.values()].some((value) => value.deleted && value.revision);
      if (unsent) {
        if (!(record.place === "github" ? projectGithubSigned || projectGithub().hasSession() : projectConnection(projectScope).signed) && !Object.keys(conflicts).length) {
          projectState = { state: "auth", pending: true };
          reportProject();
        }
        void projectSyncHost().flush(record.id);
      }
      if (Object.keys(conflicts).length) {
        projectState = { state: "conflict", conflicts: Object.keys(conflicts) };
        reportProject();
      }
      for (const [path, value] of Object.entries(conflicts)) dispatch({ type: "projectRemote", id: record.id, kind: projectConflictKind(value), path, conflict: value });
      if (record.place === "github" ? projectGithubSigned : projectConnection(projectScope).signed) void projectSyncHost().check(record.id);
    }
    await reportDirectoryState();
    dispatch({ type: "diagramTreeChanged" });
    return true;
  }

  async function projectDiagram(title) {
    if (!projectRecord || projectRecord.kind !== "diagram" || projectRecord.name || typeof title !== "string") return;
    const next = title.trim();
    if (!next || next === "Untitled diagram" || projectRecord.diagramTitle === next) return;
    projectRecord = await getProjectStore().update(projectRecord.id, { diagramTitle: next });
    window.LedgerBoardEntry?.project(window.LedgerBoardEntry.projectName(projectRecord), "diagrams");
    reportProject();
  }

  async function projectRename(name, current = projectRecord) {
    if (!current) throw new Error("No project is open in this browser.");
    const next = projectName(name);
    const configSource = await setProjectBoardName(next, current);
    const record = await getProjectStore().update(current.id, { name: next });
    if (projectRecord?.id === record.id) {
      projectRecord = record;
      window.LedgerBoardEntry?.project(next, record.kind);
      setProjectFolder(record);
      reportProject(projectState, configSource);
    }
    return { ...publicProject(record), ...(configSource !== null ? { configSource } : {}) };
  }

  async function projectComputerDiagrams(directory) {
    const entries = [];
    const folders = [];
    async function visit(folder, prefix) {
      for await (const [name, handle] of folder.entries()) {
        const path = prefix ? `${prefix}/${name}` : name;
        if (handle.kind === "directory") {
          if (path.startsWith("diagrams/")) folders.push(path);
          await visit(handle, path);
        } else if (/^diagrams\/.*\.(?:ledgerdraw|ledger\.json|ledgerpack\.json)$/i.test(path)) entries.push([path, handle]);
      }
    }
    try { await visit(await directory.getDirectoryHandle("diagrams"), "diagrams"); }
    catch (error) { if (error?.name !== "NotFoundError") throw error; }
    return { entries: await window.LedgerBoardProjectStorage.mapFiles(entries, async ([path, handle]) => [path, await readText(handle)]), folders };
  }

  async function projectFromComputer() {
    const directory = directoryHandle || diagramDirectory;
    if (!directory) return null;
    const record = await getProjectStore().create({ name: directoryHandle ? directoryHandle.name : diagramDirectory?.name || "Untitled project", kind: directoryHandle ? "board" : "diagram", incomplete: true, active: false });
    const entries = [];
    try {
      if (directoryHandle) {
        const bundle = await readBundle(directoryHandle);
        if (!bundle) throw new Error("This folder has no board or diagrams.");
        for (const name of Object.values(FILES)) entries.push([name, storage.bundleSource(bundle.bundle, name)]);
        const name = projectBoardName(bundle.bundle.configSource, record.name, record.importedTitle);
        if (name) await getProjectStore().update(record.id, { name });
      }
      const diagrams = await projectComputerDiagrams(directory);
      for (const path of diagrams.folders) await getProjectStore().mkdir(record.id, path);
      entries.push(...diagrams.entries);
      if (!directoryHandle && !entries.length) throw new Error("This folder has no board or diagrams.");
      await getProjectStore().batch(record.id, entries);
      return await getProjectStore().update(record.id, { incomplete: false });
    } catch (error) {
      await getProjectStore().erase(record.id);
      throw error;
    }
  }

  async function projectCopy(record, target) {
    const store = getProjectStore();
    const provider = projectRemoteProvider(target.remote);
    const files = await store.entries(record.id);
    if (target.remote?.repository) {
      const listed = await provider.list(target.remote.repository, target.remote.branch, target.remote.folder);
      const project = listed.projects?.find((item) => item.folder === (target.remote.folder || ""));
      if (project?.files?.length) {
        const same = record.remote?.repository?.toLowerCase() === target.remote.repository.toLowerCase() && (record.remote.folder || "") === (target.remote.folder || "");
        const baseline = new Map((await store.revisions(record.id)).filter((item) => !item.deleted && item.revision).map((item) => [item.path, item.revision]));
        if (!same || project.files.length !== baseline.size || project.files.some((file) => baseline.get(file.path) !== file.revision)) {
          throw await projectGithubExists(provider, target.remote, project);
        }
      }
      const changes = { additions: files.map((file) => ({ path: file.path, source: file.source })), deletions: [] };
      if (!changes.additions.length) throw new Error("This project has no files to save.");
      const head = listed.head ?? null;
      const next = { ...target, remote: { ...target.remote, head } };
      const result = await provider.commit(next, changes, window.LedgerBoardProjectStorage.commitMessage(record, changes.additions, changes.deletions, files, new Map(), window.LedgerBoardModel));
      for (const file of files) {
        if (result.files[file.path] !== await window.LedgerBoardProjectStorage.gitHash(file.source)) throw new Error("GitHub could not confirm the copied files. Your project is still here.");
        await store.commit(record.id, file.path, file.source, result.files[file.path]);
      }
      return { head: result.head, files: result.files };
    }
    const next = new Map();
    const diagrams = files.filter((file) => file.path.startsWith("diagrams/")).sort((left, right) => Number(right.path.startsWith("diagrams/packs/")) - Number(left.path.startsWith("diagrams/packs/")));
    const copy = async (file) => { next.set(file.path, { source: file.source, revision: await provider.write(target, file.path, file.source) }); };
    await window.LedgerBoardProjectStorage.mapFiles(diagrams, copy);
    for (const name of [FILES.config, FILES.board, FILES.history]) {
      const file = files.find((entry) => entry.path === name);
      if (file) await copy(file);
    }
    for (const [path, value] of next) await store.commit(record.id, path, value.source, value.revision);
  }

  async function projectGithubExists(provider, remote, project) {
    const folder = remote.folder || "";
    const parent = folder.split("/").slice(0, -1).join("/");
    const siblings = await provider.list(remote.repository, remote.branch, parent || undefined);
    const names = new Set([project.folder, ...(siblings.projects || []).map((item) => item.folder)]);
    const folderName = window.LedgerBoardProjectGithub.nextFolder(folder.split("/").at(-1), [...names].filter((name) => name.split("/").slice(0, -1).join("/") === parent)
      .map((name) => name.split("/").at(-1)));
    return Object.assign(new Error("This GitHub folder already has a project. Choose another folder; nothing was changed."),
      { code: "exists", suggested: parent ? `${parent}/${folderName}` : folderName });
  }

  async function projectGithubSave(message) {
    if (!message?.repository) throw Object.assign(new Error("Choose a GitHub repository."), { code: "invalid-repository" });
    const previousActive = await getProjectStore().active();
    const fromComputer = !projectRecord && Boolean(directoryHandle || diagramDirectory);
    let record = projectRecord;
    if (!record) {
      if (fromComputer) record = await projectFromComputer();
      else record = await ensureProject("diagram");
    }
    const original = record;
    const attempt = ++projectPlaceAttempt;
    const name = projectName(message.name || record.name || "Untitled project");
    const configSource = record.kind === "board" ? (await projectRename(name, record)).configSource : null;
    const remote = { repository: message.repository, branch: message.branch, folder: typeof message.folder === "string" ? message.folder : name };
    const provider = projectGithub();
    let listed;
    try {
      listed = await provider.list(remote.repository, remote.branch, remote.folder);
      if (attempt !== projectPlaceAttempt) return publicProject();
      if (listed.mayWrite === false) throw Object.assign(new Error("This repository is read only. Choose another repository or place to save."), { code: "forbidden" });
      if (listed.private === false && !message.confirmPublic) throw new Error("Anyone can see this project in a public repository. Confirm before saving.");
      const existing = listed.projects?.find((item) => item.folder === (remote.folder || ""));
      if (existing?.files?.length && !(original.place === "github" && window.LedgerBoardProjectStorage.sameRemote(original.remote, remote))) {
        if (original.remote?.repository?.toLowerCase() !== remote.repository.toLowerCase() || (original.remote.folder || "") !== (remote.folder || "")) {
          throw await projectGithubExists(provider, remote, existing);
        }
      }
      if (original.place === "github" && window.LedgerBoardProjectStorage.sameRemote(original.remote, remote)) {
        projectSyncHost().place(record.id, "github");
        await projectSyncHost().flush(record.id);
        const status = projectSyncHost().state(record.id);
        if (["error", "auth"].includes(status.state)) throw Object.assign(new Error(status.message || "GitHub could not save. Your copy is still here."), { code: status.code || status.state, detail: status.detail });
        return { ...publicProject(), ...(configSource !== null ? { configSource } : {}) };
      }
      if (original.place || fromComputer) {
        const result = await projectCopy(original, { ...original, remote });
        remote.head = result.head;
      } else remote.head = listed.head ?? null;
    } catch (error) {
      if (fromComputer) {
        await getProjectStore().erase(original.id);
        await getProjectStore().activate(previousActive?.id || null);
      }
      throw error;
    }
    if (attempt !== projectPlaceAttempt) {
      if (fromComputer) await getProjectStore().erase(original.id);
      return publicProject();
    }
    const next = await getProjectStore().update(record.id, { name, place: "github", remote, locationPath: [remote.repository, ...remote.folder.split("/").filter(Boolean)], moveTarget: null });
    if (fromComputer) { await getProjectStore().activate(next.id); directoryHandle = null; diagramDirectory = null; }
    await setProject(next);
    projectSyncHost().place(next.id, "github", original.place || fromComputer ? "saved" : "saving");
    if (original.place || fromComputer) void projectSyncHost().flush(next.id);
    else await projectSyncHost().flush(next.id);
    const status = projectSyncHost().state(next.id);
    if (["error", "auth"].includes(status.state)) throw Object.assign(new Error(status.message || "GitHub could not save. Your copy is still here."), { code: status.code || status.state, detail: status.detail });
    return { ...publicProject(), ...(configSource !== null ? { configSource } : {}) };
  }

  async function projectConnect(message) {
    if (message.place === "github") return projectGithubSave(message);
    const previousActive = await getProjectStore().active();
    const fromComputer = !projectRecord && Boolean(directoryHandle || diagramDirectory);
    let record = projectRecord;
    if (!record) {
      if (fromComputer) {
        try { record = await projectFromComputer(); }
        catch (error) {
          await getProjectStore().activate(previousActive?.id || null);
          throw error;
        }
      }
      else record = await ensureProject("diagram");
    }
    const attempt = ++projectPlaceAttempt;
    const original = record;
    const name = projectName(message.name || record.name || "Untitled project");
    const configSource = record.kind === "board" ? (await projectRename(name, record)).configSource : null;
    const samePlace = record.place === "onedrive" && (
      !message.custom && record.remote?.root === "app"
      || message.custom && record.remote?.root === "drive"
        && JSON.stringify(record.remote.path.slice(0, -1)) === JSON.stringify(message.parent || [])
    );
    if (samePlace) {
      const auth = projectAuthHost(record.remote?.root === "drive" ? "Files.ReadWrite" : "Files.ReadWrite.AppFolder");
      auth.configure({ clientId: "803d089f-40cb-4624-a7a7-0aa57ae720db", tenant: "common" });
      if (!projectConnection(projectScope).signed || projectState?.state === "auth") {
        if (message.retry) await auth.retry();
        else await auth.connect({ clientId: "803d089f-40cb-4624-a7a7-0aa57ae720db", tenant: "common" });
        projectConnection(projectScope).signed = true;
      }
      if (attempt === projectPlaceAttempt) { projectSyncHost().place(record.id, "onedrive"); projectSyncHost().schedule(record.id); }
      if (attempt === projectPlaceAttempt) void projectSyncHost().check(record.id, { force: true });
      return { ...publicProject(), ...(configSource !== null ? { configSource } : {}) };
    }
    if (!window.LedgerBoardProjectOneDrive || !oneDrive) throw new Error("OneDrive is unavailable in this build.");
    const auth = projectAuthHost(message.custom ? "Files.ReadWrite" : "Files.ReadWrite.AppFolder");
    try {
      if (message.retry) await auth.retry();
      else await auth.connect({ clientId: "803d089f-40cb-4624-a7a7-0aa57ae720db", tenant: "common" });
    } catch (error) {
      if (fromComputer) {
        await getProjectStore().erase(original.id);
        await getProjectStore().activate(previousActive?.id || null);
      }
      throw error;
    }
    projectConnection(projectScope).signed = true;
    if (attempt !== projectPlaceAttempt) {
      if (fromComputer) await getProjectStore().erase(original.id);
      return publicProject();
    }
    let folder;
    try {
      const parent = message.parent ?? [];
      const target = record.moveTarget;
      folder = target && target.place.root === (message.custom || parent.length ? "drive" : "app")
        && JSON.stringify(target.place.path.slice(0, -1)) === JSON.stringify(parent)
        ? target : await projectProvider.projectFolder(name, parent, Boolean(message.custom));
      if (original.place === "onedrive" || !fromComputer) await getProjectStore().update(record.id, { moveTarget: folder });
      if (["onedrive", "github"].includes(original.place) || fromComputer) await projectCopy(original, { ...original, remote: folder.place });
    } catch (error) {
      if (fromComputer) {
        await getProjectStore().erase(original.id);
        await getProjectStore().activate(previousActive?.id || null);
        projectRecord = null;
        projectFolder = null;
      }
      throw error;
    }
    if (attempt !== projectPlaceAttempt) {
      if (fromComputer) await getProjectStore().erase(original.id);
      return publicProject();
    }
    const finalConfig = folder.renamed && record.kind === "board" ? (await projectRename(folder.name, record)).configSource : configSource;
    const next = await getProjectStore().update(record.id, {
      name: folder.name, place: "onedrive", remote: folder.place, locationPath: folder.path, moveTarget: null,
    });
    if (fromComputer) {
      await getProjectStore().activate(next.id);
      directoryHandle = null;
      diagramDirectory = null;
    }
    await setProject(next);
    projectSyncHost().place(next.id, "onedrive");
    if (["onedrive", "github"].includes(original.place) || fromComputer) {
      projectSyncHost().place(next.id, "onedrive", "saved");
      void projectSyncHost().flush(next.id);
    } else projectSyncHost().schedule(next.id);
    return { ...publicProject(), renamed: folder.renamed, ...(finalConfig !== null ? { configSource: finalConfig } : {}) };
  }

  async function projectSummary() {
    let files = projectRecord ? await getProjectStore().entries(projectRecord.id) : [];
    if (!projectRecord && (directoryHandle || diagramDirectory)) {
      const directory = directoryHandle || diagramDirectory;
      if (directoryHandle && await projectFolderFile(directory, FILES.board)) {
        const bundle = await readBundle(directory);
        if (bundle) files.push({ path: FILES.board, source: bundle.bundle.boardSource });
      }
      const diagrams = await projectComputerDiagrams(directory);
      files.push(...diagrams.entries.map(([path, source]) => ({ path, source })));
    }
    const diagrams = files.filter((file) => file.path.startsWith("diagrams/") && !file.path.startsWith("diagrams/packs/") && /\.(ledgerdraw|ledger\.json)$/i.test(file.path));
    return { board: files.some((file) => file.path === FILES.board), diagrams: diagrams.length,
      links: diagrams.reduce((total, file) => total + (window.LedgerBoardDiagramLinks.metadata(file.source)?.tickets?.length ?? 0), 0) };
  }

  function projectRemoteProvider(remote) {
    if (remote?.repository) return projectGithub();
    return projectConnection(remote?.root === "drive" ? "Files.ReadWrite" : "Files.ReadWrite.AppFolder").provider;
  }

  function projectRemoteRecord(remote) {
    return { remote };
  }

  function projectItem(record) {
    return { id: record.id, local: true, kind: record.kind, name: record.name || record.diagramTitle || "Untitled project",
      place: record.place || "local", path: record.locationPath || [], changed: record.changed, remote: record.remote, legacy: record.legacy };
  }

  function projectRemoteItem(item, path, root = "app") {
    return { key: `remote:${item.id}`, name: item.name, kind: "unknown", place: "onedrive", path: [...path, item.name],
      changed: item.lastModifiedDateTime, remote: { root, path: [...path, item.name], id: item.id }, entry: item };
  }

  async function projectList(message = {}) {
    const store = getProjectStore();
    const local = (await store.list()).filter((record) => !record.incomplete && !record.released).map(projectItem);
    if (rememberedHandle && !local.some((item) => item.place === "computer")) {
      local.push({ key: "computer", name: rememberedHandle.name, kind: rememberedKind, place: "computer", path: [rememberedHandle.name] });
    }
    const auth = projectAuthHost("Files.ReadWrite.AppFolder");
    try {
      if (message.signIn && !projectConnection("Files.ReadWrite.AppFolder").signed) {
        await auth.connect({ clientId: "803d089f-40cb-4624-a7a7-0aa57ae720db", tenant: "common" });
        projectConnection("Files.ReadWrite.AppFolder").signed = true;
      }
      if (!projectConnection("Files.ReadWrite.AppFolder").signed) return { local, remote: [], signed: false };
      const root = await projectProvider.root("app");
      const items = await projectProvider.list(root);
      const legacy = window.LedgerBoardProjectStorage.legacyFiles(items);
      const remote = items.filter((item) => item.folder).map((item) => projectRemoteItem(item, []));
      if (legacy.board) {
        const config = await projectProvider.read(projectRemoteRecord({ root: "app", path: [] }), FILES.config);
        const name = config ? window.LedgerBoardModel.parseConfig(config.source).workspace?.boardTitle : "";
        remote.push({ key: "legacy:board", name: name || "Board saved earlier", kind: "board", place: "onedrive", legacy: "board",
          path: [], changed: items.find((item) => item.name === FILES.board)?.lastModifiedDateTime });
      }
      if (legacy.versions.length) remote.push({ key: "legacy:diagrams", name: "Diagrams saved earlier", kind: "diagram", place: "onedrive", legacy: "diagrams",
        path: [], changed: legacy.versions.map((item) => item.lastModifiedDateTime).filter(Boolean).sort().at(-1) });
      const found = remote.filter((item) => item.legacy || !local.some((current) => window.LedgerBoardProjectStorage.sameRemote(current.remote, item.remote)));
      return { local, remote: found, signed: true, defaultPath: projectProvider.location(root) };
    } catch (error) {
      return { local, remote: [], signed: projectConnection("Files.ReadWrite.AppFolder").signed, remoteError: error?.code || "error", message: errorMessage(error) };
    }
  }

  async function projectGithubRepositories() {
    const provider = projectGithub();
    const repositories = await provider.repositories();
    return { repositories, signed: Boolean(projectGithubSigned), installUrl: provider.installUrl };
  }

  async function projectGithubProjects(message) {
    const provider = projectGithub();
    const listed = await provider.list(message.repository, message.branch, message.folder);
    const projects = listed.projects.map((project) => {
      const folder = project.folder || "";
      const remote = { repository: message.repository, branch: message.branch || listed.defaultBranch, folder, head: listed.head };
      return { key: `github:${message.repository}:${remote.branch}:${folder}`, name: folder ? folder.split("/").at(-1) : message.repository.split("/").at(-1),
        folder,
        kind: project.files.some((file) => file.path === FILES.board) ? "board" : "diagram", place: "github",
        path: [message.repository, ...folder.split("/").filter(Boolean)], remote, entry: project, changed: project.modified || listed.modified };
    });
    return { projects, head: listed.head, defaultBranch: listed.defaultBranch, private: listed.private, mayWrite: listed.mayWrite, truncated: listed.truncated };
  }

  function projectOpenAborted(signal) {
    if (signal?.aborted) throw new DOMException("The project was not opened.", "AbortError");
  }

  async function projectRemoteFiles(item, context = {}) {
    const remote = item.remote || { root: "app", path: [] };
    const provider = projectRemoteProvider(remote);
    const record = projectRemoteRecord(remote);
    const files = new Map();
    if (remote.repository) {
      const tree = await provider.tree(record);
      projectOpenAborted(context.signal);
      remote.head = tree.head ?? remote.head;
      const eligible = tree.filter((entry) => !entry.directory && window.LedgerBoardProjectStorage.managed(entry.path));
      const reads = await provider.readMany(record, eligible.map((entry) => [entry.path, entry]));
      for (const [index, entry] of eligible.entries()) {
        if (reads[index]) files.set(entry.path, { ...reads[index], path: entry.path, modified: entry.modified });
        if (context.progress) context.progress(index + 1, eligible.length);
      }
      return files;
    }
    if (item.legacy) {
      const root = await provider.root("app", context.signal);
      const items = await provider.list(root, context.signal);
      projectOpenAborted(context.signal);
      const board = item.legacy === "board" ? Object.values(FILES).flatMap((name) => {
        const found = items.find((entry) => entry.name === name);
        return found ? [{ name, item: found }] : [];
      }) : [];
      const versions = window.LedgerBoardProjectStorage.legacyVersions(items);
      const reads = await window.LedgerBoardProjectStorage.mapFiles([...board, ...versions], async (entry) => provider.read(record, entry.name, {
        item: entry.item || entry, revision: provider.revision((entry.item || entry).eTag),
      }, context.signal), { signal: context.signal, progress: context.progress });
      if (item.legacy === "board") {
        for (const [index, entry] of board.entries()) {
          const value = reads[index];
          if (value) files.set(entry.name, { ...value, path: entry.name });
        }
      }
      const names = new Set(files.keys());
      for (const [index, version] of versions.entries()) {
        const value = reads[board.length + index];
        if (!value) continue;
        const metadata = window.LedgerBoardDiagramLinks.metadata(value.source);
        if (item.legacy === "board" && files.has(FILES.board)) {
          const tickets = new Set(window.LedgerBoardModel.parseBoard(files.get(FILES.board).source).columns.flatMap((column) => column.cards.map((card) => card.id)));
          if (!metadata?.tickets?.some((id) => tickets.has(id))) continue;
        }
        const path = window.LedgerBoardProjectStorage.diagramPath(metadata?.title, version.extension, names);
        names.add(path);
        files.set(path, { ...value, path, title: metadata?.title, tickets: metadata?.tickets });
      }
      return files;
    }
    const tree = await provider.tree(record, item.entry, context.signal);
    projectOpenAborted(context.signal);
    for (const entry of tree) if (entry.directory) files.set(entry.path, { path: entry.path, directory: true });
    const eligible = tree.filter((entry) => !entry.directory && window.LedgerBoardProjectStorage.managed(entry.path));
    const reads = await window.LedgerBoardProjectStorage.mapFiles(eligible, (entry) => provider.read(record, entry.path, entry, context.signal),
      { signal: context.signal, progress: context.progress });
    for (const [index, entry] of eligible.entries()) {
      const value = reads[index];
      if (value) files.set(entry.path, { ...value, path: entry.path, modified: entry.modified });
    }
    return files;
  }

  async function projectDetails(item) {
    const store = getProjectStore();
    const local = item.local ? (await store.list(item.id))[0] : null;
    let files;
    if (local) files = new Map((await store.entries(local.id)).map((file) => [file.path, file]));
    else if (item.remote || item.legacy) {
      const remote = item.remote || { root: "app", path: [] };
      const provider = projectRemoteProvider(remote);
      const record = projectRemoteRecord(remote);
      if (item.folderOnly) return { project: await provider.project(record, item.entry) };
      if (item.legacy === "diagrams") {
        const root = await provider.root("app");
        const versions = window.LedgerBoardProjectStorage.legacyVersions(await provider.list(root));
        const previews = [];
        for (const version of versions.slice(0, 1)) {
          const value = await provider.read(record, version.name, { item: version, revision: provider.revision(version.eTag) });
          if (value) previews.push({ source: value.source, title: window.LedgerBoardDiagramLinks.metadata(value.source)?.title || version.name });
        }
        return { project: true, board: false, tickets: 0, diagrams: versions.length, links: 0, previews };
      }
      if (item.legacy === "board") {
        const board = await provider.read(record, FILES.board);
        const config = await provider.read(record, FILES.config);
        if (!board) return { project: false };
        const name = config ? window.LedgerBoardModel.parseConfig(config.source).workspace?.boardTitle : "";
        return { project: true, board: true, name, tickets: window.LedgerBoardModel.parseBoard(board.source).columns.flatMap((column) => column.cards).length, diagrams: 0, links: 0, previews: [] };
      }
      const tree = await provider.tree(record, item.entry);
      const board = tree.some((entry) => entry.path === FILES.board);
      const diagrams = tree.filter((entry) => !entry.directory && entry.path.startsWith("diagrams/") && !entry.path.startsWith("diagrams/packs/") && /\.(ledgerdraw|ledger\.json)$/i.test(entry.path));
      if (!board && !diagrams.length) return { project: false };
      const previews = [];
      let tickets = 0;
      let links = 0;
      if (remote.repository) {
        const config = tree.find((entry) => entry.path === FILES.config);
        const paths = [...(board ? [FILES.board] : []), ...(board && config ? [FILES.config] : []), ...diagrams.slice(0, 1).map((entry) => entry.path)];
        const values = await provider.readMany(record, paths.map((path) => [path, tree.find((entry) => entry.path === path)]));
        if (board && values[0]) tickets = window.LedgerBoardModel.parseBoard(values[0].source).columns.flatMap((column) => column.cards).length;
        const name = board && config && values[1] ? window.LedgerBoardModel.parseConfig(values[1].source).workspace?.boardTitle : "";
        if (diagrams.length && values[paths.length - 1]) {
          const value = values[paths.length - 1];
          const metadata = window.LedgerBoardDiagramLinks.metadata(value.source);
          links += metadata?.tickets?.length ?? 0;
          previews.push({ source: value.source, title: metadata?.title || diagrams[0].path.split("/").at(-1) });
        }
        return { project: true, board, name, tickets, diagrams: diagrams.length, links, previews };
      }
      if (board) {
        const value = await provider.read(record, FILES.board, tree.find((entry) => entry.path === FILES.board));
        if (value) tickets = window.LedgerBoardModel.parseBoard(value.source).columns.flatMap((column) => column.cards).length;
      }
      for (const entry of diagrams.slice(0, 1)) {
        const value = await provider.read(record, entry.path, entry);
        if (value) {
          const metadata = window.LedgerBoardDiagramLinks.metadata(value.source);
          links += metadata?.tickets?.length ?? 0;
          previews.push({ source: value.source, title: metadata?.title || entry.path.split("/").at(-1) });
        }
      }
      return { project: true, board, tickets, diagrams: diagrams.length, links, previews };
    } else return { project: true };
    const board = files.get(FILES.board);
    const diagrams = [...files.values()].filter((file) => file.path.startsWith("diagrams/") && !file.path.startsWith("diagrams/packs/") && /\.(ledgerdraw|ledger\.json)$/i.test(file.path));
    const metadata = diagrams.map((file) => ({ file, value: window.LedgerBoardDiagramLinks.metadata(file.source) }));
    return { project: Boolean(board || diagrams.length), board: Boolean(board), tickets: board ? window.LedgerBoardModel.parseBoard(board.source).columns.flatMap((column) => column.cards).length : 0,
      diagrams: diagrams.length, links: metadata.reduce((total, entry) => total + (entry.value?.tickets?.length ?? 0), 0),
      previews: metadata.slice(0, 1).map(({ file, value }) => ({ source: file.source, title: value?.title || file.path.split("/").at(-1) })) };
  }

  async function projectLegacyMarker(legacy, signal) {
    const provider = projectRemoteProvider({ root: "app" });
    const root = await provider.root("app", signal);
    for (const item of (await provider.list(root, signal)).filter((entry) => entry.folder)) {
      projectOpenAborted(signal);
      const record = projectRemoteRecord({ root: "app", path: [item.name], id: item.id });
      const found = await provider.meta(record, ".ledgerboard-project.json", signal);
      if (!found) continue;
      const value = await provider.read(record, ".ledgerboard-project.json", found, signal);
      if (!value) continue;
      let marker;
      try { marker = JSON.parse(value.source); } catch { continue; }
      if (marker.legacy === legacy) return { remote: record.remote, marker };
    }
    return null;
  }

  async function startProjectOpen(item, opening) {
    const controller = new AbortController();
    const store = getProjectStore();
    const context = { signal: controller.signal, created: new Set(), remoteFolder: null, pendingWrites: null,
      progress: (done, total) => { if (opening && !controller.signal.aborted) dispatch({ type: "projectOpenProgress", opening, done, total }); } };
    if (opening) projectOpenings.set(opening, controller);
    try { return await projectOpen(item, context); }
    catch (error) {
      if (!controller.signal.aborted) throw error;
      try {
        if (context.pendingWrites) await Promise.allSettled([context.pendingWrites]);
        if (context.remoteFolder) {
          const { record, known } = context.remoteFolder;
          const provider = projectRemoteProvider(record.remote);
          if (provider.removeFolder && !await provider.removeFolder(record, known)) dispatch({
            type: "notice", tone: "warning", message: "The cancelled copy was kept because it contains other files.",
          });
        }
      } catch (cleanup) {
        dispatch({ type: "notice", tone: "warning", message: `The cancelled OneDrive copy could not be removed: ${errorMessage(cleanup)}` });
      } finally {
        for (const id of context.created) await store.erase(id);
      }
      return { ok: false, cancelled: true };
    } finally { if (opening && projectOpenings.get(opening) === controller) projectOpenings.delete(opening); }
  }

  async function projectLegacyCopies(record, files, context) {
    const provider = projectRemoteProvider(record.remote);
    const pending = window.LedgerBoardProjectStorage.mapFiles([...files].filter((file) => !file.directory), async (file) => {
      if (context.signal.aborted) return null;
      const known = { source: file.source };
      context.remoteFolder?.known.set(file.path, known);
      const revision = await provider.write(record, file.path, file.source);
      known.revision = revision;
      return { path: file.path, source: file.source, revision };
    });
    context.pendingWrites = pending;
    const values = await pending;
    projectOpenAborted(context.signal);
    return values.filter(Boolean);
  }

  async function projectOpen(item, context = {}) {
    projectOpenAborted(context.signal);
    const store = getProjectStore();
    if (item.place === "computer" || item.key === "computer") {
      await openRememberedBoard();
      return { project: null };
    }
    if (item.local) {
      const record = (await store.list(item.id))[0];
      if (!record) throw new Error("This project is no longer on this device.");
      projectOpenAborted(context.signal);
      const same = projectRecord?.id === record.id;
      const previous = projectRecord;
      const previousFolder = { directoryHandle, diagramDirectory, computerFolderKind, draftBundle };
      if (!same) {
        await store.activate(record.id);
        await clearActiveProject({ keepRecent: true, clear: true, notify: false });
        directoryHandle = null;
        diagramDirectory = null;
        computerFolderKind = "";
        draftBundle = null;
      }
      try {
        if (same) await store.activate(record.id);
        await setProject(record, { resume: true });
        if (record.kind === "board" && !same && !await load()) throw new Error("The board could not be opened.");
        await reportDirectoryState();
        dispatch({ type: "diagramTreeChanged" });
        if (record.place === "github" && projectGithubSigned || record.place === "onedrive" && projectConnection(record.remote?.root === "drive" ? "Files.ReadWrite" : "Files.ReadWrite.AppFolder").signed) void projectSyncHost().check(record.id, { force: true });
        return { project: publicProject() };
      } catch (error) {
        if (!same) {
          try {
            await store.activate(previous?.id || null);
            if (previous) await setProject(previous, { resume: true, rememberRecent: false });
            else await clearActiveProject({ keepRecent: true, clear: true, notify: false });
            directoryHandle = previousFolder.directoryHandle;
            diagramDirectory = previousFolder.diagramDirectory;
            computerFolderKind = previousFolder.computerFolderKind;
            draftBundle = previousFolder.draftBundle;
          } catch (restore) {
            throw new Error(`${errorMessage(error)} The previous project could not be restored: ${errorMessage(restore)}`);
          }
        }
        throw error;
      }
    }
    let record = item.legacy ? (await store.list()).find((current) => !current.released && current.legacy === item.legacy) : (await store.list()).find((current) => !current.released && window.LedgerBoardProjectStorage.sameRemote(current.remote, item.remote));
    if (record && !record.incomplete) return projectOpen({ local: true, id: record.id }, context);
    const remote = item.remote || { root: "app", path: [] };
    const provider = projectRemoteProvider(remote);
    if (item.legacy) {
      const existing = record?.remote ? { remote: record.remote } : await projectLegacyMarker(item.legacy, context.signal);
      if (existing) {
        if (!record) { record = await store.create({ name: item.name, kind: item.legacy === "board" ? "board" : "diagram", active: false, incomplete: true }); context.created?.add(record.id); }
        projectOpenAborted(context.signal);
        record = await store.update(record.id, { place: "onedrive", remote: existing.remote, legacy: item.legacy, locationPath: ["Apps", "LedgerBoard", existing.remote.path.at(-1)] });
        const saved = await projectRemoteFiles({ remote: existing.remote }, context);
        projectOpenAborted(context.signal);
        for (const file of saved.values()) if (file.directory) await store.mkdir(record.id, file.path);
        await store.accept(record.id, [...saved.values()].filter((file) => !file.directory).map((file) => ({ path: file.path, source: file.source, revision: file.revision })));
        if (record.incomplete) {
          const originals = await projectRemoteFiles(item, context);
          const missing = [...originals.values()].filter((file) => !file.directory && !saved.has(file.path));
          const copies = await projectLegacyCopies(record, missing, context);
          await store.accept(record.id, copies);
          record = await store.update(record.id, { incomplete: false });
        }
        return projectOpen({ local: true, id: record.id }, context);
      }
    }
    const files = await projectRemoteFiles(item, context);
    projectOpenAborted(context.signal);
    const board = files.has(FILES.board);
    const diagrams = [...files.keys()].some((path) => path.startsWith("diagrams/") && /\.(ledgerdraw|ledger\.json)$/i.test(path));
    if (!board && !diagrams) throw new Error("This folder has no board or diagrams.");
    let name = item.name;
    if (board && files.has(FILES.config)) name = projectBoardName(files.get(FILES.config).source, name) || name;
    const kind = board ? "board" : "diagram";
    if (item.legacy) {
      if (!record) { record = await store.create({ name, kind, active: false, incomplete: true }); context.created?.add(record.id); }
      record = await store.update(record.id, { legacy: item.legacy, incomplete: true });
      const folder = await provider.projectFolder(name);
      context.remoteFolder = { record: { remote: folder.place }, known: new Map() };
      projectOpenAborted(context.signal);
      record = await store.update(record.id, { place: "onedrive", remote: folder.place, locationPath: folder.path });
      const marker = { source: JSON.stringify({ legacy: item.legacy }) };
      context.remoteFolder?.known.set(".ledgerboard-project.json", marker);
      marker.revision = await provider.write(record, ".ledgerboard-project.json", marker.source);
      projectOpenAborted(context.signal);
      const copies = await projectLegacyCopies(record, files.values(), context);
      await store.accept(record.id, copies);
      record = await store.update(record.id, { incomplete: false });
    } else {
      record = await store.create({ name, kind, active: false, incomplete: true });
      context.created?.add(record.id);
      projectOpenAborted(context.signal);
      record = await store.update(record.id, { place: remote.repository ? "github" : "onedrive", remote, locationPath: item.path || [] });
      for (const file of files.values()) if (file.directory) await store.mkdir(record.id, file.path);
      await store.accept(record.id, [...files.values()].filter((file) => !file.directory).map((file) => ({ path: file.path, source: file.source, revision: file.revision })));
      record = await store.update(record.id, { incomplete: false });
    }
    projectOpenAborted(context.signal);
    if (item.changed) await store.update(record.id, { changed: Date.parse(item.changed) || record.changed });
    return projectOpen({ local: true, id: record.id }, context);
  }

  async function clearActiveProject({ keepRecent = false, release = false, clear = false, notify = true } = {}) {
    if (!projectRecord && !clear) return;
    const previous = projectRecord;
    if (!release && !clear && projectRecord) await getProjectStore().activate(null);
    if (!keepRecent) window.LedgerBoardEntry?.project(null);
    projectRecord = null;
    projectFolder = null;
    projectState = null;
    diagramDirectory = null;
    if (clear && notify) dispatch({ type: "projectCleared", ...(previous ? { id: previous.id } : {}) });
    if (notify) dispatch({ type: "projectState", project: null, state: "local" });
    if (!clear) dispatch({ type: "diagramTreeChanged" });
  }

  async function projectRemove(message) {
    if (!projectRecord) {
      if (directoryHandle || diagramDirectory || rememberedHandle) {
        const name = directoryHandle?.name || diagramDirectory?.name || rememberedHandle?.name || "Untitled project";
        if (message.check) return { confirm: false };
        tabProject({ id: null });
        await forgetDirectory();
        dispatch({ type: "projectReleased", removed: true, name, place: "computer" });
      }
      return {};
    }
    const record = projectRecord;
    const store = getProjectStore();
    const files = await store.entries(record.id);
    const revisions = new Map((await store.revisions(record.id)).map((value) => [value.path, value]));
    const unsent = !record.place && files.length > 0 || ["onedrive", "github"].includes(record.place) && (files.some((file) => !revisions.get(file.path)?.revision || revisions.get(file.path)?.source !== file.source)
      || [...revisions.values()].some((file) => file.deleted && file.revision));
    const name = window.LedgerBoardEntry?.projectName(record) || record.name || "Untitled project";
    const reason = unsent ? ["onedrive", "github"].includes(record.place) ? "unsent" : "local" : null;
    if (message.check) return { confirm: Boolean(unsent), reason, name, place: record.place || "local" };
    if (unsent && !message.confirm) return { confirm: true, reason, name, place: record.place || "local" };
    tabProject({ id: null });
    await clearActiveProject();
    projectSyncHost().place(record.id, null);
    await store.erase(record.id);
    dispatch({ type: "projectReleased", removed: true, name, place: record.place || "local" });
    return { name, place: record.place || "local" };
  }

  async function projectDisconnect() {
    if (projectRecord?.place === "github") {
      await projectGithub().disconnect();
      projectGithubSigned = false;
      projectSyncHost().place(projectRecord.id, "github", "auth");
      return {};
    }
    if (projectRecord?.place !== "onedrive") return {};
    const scope = projectRecord.remote?.root === "drive" ? "Files.ReadWrite" : "Files.ReadWrite.AppFolder";
    const connection = projectConnection(scope);
    await connection.auth.disconnect();
    connection.signed = false;
    projectSyncHost().place(projectRecord.id, "onedrive", "auth");
    return {};
  }

  async function projectFolderFile(directory, path, create = false) {
    const parts = path.split("/");
    let parent = directory;
    for (const segment of parts.slice(0, -1)) {
      try { parent = await parent.getDirectoryHandle(segment, { create }); }
      catch (error) { if (error.name === "NotFoundError") return null; throw error; }
    }
    try { return await parent.getFileHandle(parts.at(-1), { create }); }
    catch (error) { if (error.name === "NotFoundError") return null; throw error; }
  }

  async function projectFolderDirectory(directory, path) {
    let parent = directory;
    for (const segment of path.split("/")) parent = await parent.getDirectoryHandle(segment, { create: true });
    return parent;
  }

  function projectFolderConflict(path) {
    return Object.assign(new Error(Object.values(FILES).includes(path)
      ? `A board already exists in that folder; ${path} already exists and nothing was changed.`
      : `${path} already exists; nothing was changed.`), { code: "exists" });
  }

  function projectFolderFailure(error) {
    if (error?.code === "exists") return error;
    return new Error("The project could not be saved in that folder. Some files are already there, and your project is still here.");
  }

  async function projectComputer(message) {
    if (!projectRecord) await ensureProject("diagram");
    if (!canChooseDirectories()) throw new Error("This browser cannot open local folders. Use Chrome or Edge.");
    let target;
    try {
      target = await window.showDirectoryPicker({ mode: "readwrite" });
    } catch (error) {
      if (error?.name === "AbortError") throw new Error("The project was not saved. Choose a folder again when ready; no existing files were overwritten.");
      if (error?.name === "NotAllowedError") throw new Error("Folder access was not granted. Your project is still here.");
      throw error;
    }
    let files = await getProjectStore().entries(projectRecord.id);
    const known = new Set(files.map((file) => file.path));
    const name = projectRecord.kind === "board" && message.name ? projectName(message.name) : projectRecord.name || message.name?.trim() || "";
    let configSource = null;
    const expected = new Map(files.map((file) => [file.path, file.source]));
    if (known.has(FILES.board)) {
      for (const path of Object.values(FILES)) {
        if (message.bundle && typeof storage.bundleSource(message.bundle, path) === "string") expected.set(path, storage.bundleSource(message.bundle, path));
      }
    }
    if (known.has(FILES.board) && name) {
      const source = expected.get(FILES.config);
      if (typeof source === "string") {
        const config = window.LedgerBoardModel.parseConfig(source);
        if (config.workspace.boardTitle !== name) {
          config.workspace.boardTitle = name;
          const renamed = window.LedgerBoardModel.serializeConfig(source, config);
          expected.set(FILES.config, renamed);
          configSource = renamed;
        }
      }
    }
    for (const path of new Set([...Object.values(FILES), ...known])) {
      const existing = await projectFolderFile(target, path);
      if (existing && (!expected.has(path) || (await (await existing.getFile()).text()) !== expected.get(path))) throw projectFolderConflict(path);
    }
    if (name) await projectRename(name);
    if (configSource) files = files.map((file) => file.path === FILES.config ? { ...file, source: configSource } : file);
    try {
      const folders = await getProjectStore().folders(projectRecord.id);
      for (const folder of folders.sort((left, right) => left.path.split("/").length - right.path.split("/").length)) {
        await projectFolderDirectory(target, folder.path);
      }
      for (const file of files.filter((item) => !Object.values(FILES).includes(item.path))) {
        const existing = await projectFolderFile(target, file.path);
        if (existing) {
          if ((await (await existing.getFile()).text()) !== file.source) throw projectFolderConflict(file.path);
          continue;
        }
        await writeText(await projectFolderFile(target, file.path, true), file.source, { writableOptions: { mode: "exclusive" } });
      }
      if (known.has(FILES.board)) {
        const sources = new Map(files.map((file) => [file.path, file.source]));
        draftBundle = { rootName: projectRecord.name || "Untitled project", needsExport: true,
          boardSource: sources.get(FILES.board), configSource: sources.get(FILES.config), historySource: sources.get(FILES.history) };
        try {
          const bundle = message.bundle ? { ...message.bundle, ...(configSource ? { configSource } : {}) } : draftBundle;
          await saveDraftToFolder(bundle, target, { project: true });
        } finally {
          draftBundle = null;
        }
      }
    } catch (error) {
      throw projectFolderFailure(error);
    }
    const id = projectRecord.id;
    const place = projectRecord.place;
    if (name) await getProjectStore().update(id, { name });
    await getProjectStore().activate(null);
    await getProjectStore().update(id, { released: true });
    window.LedgerBoardEntry?.project(name || target.name, known.has(FILES.board) ? "board" : "diagrams");
    projectRecord = null;
    projectFolder = null;
    projectState = null;
    diagramDirectory = null;
    directoryHandle = known.has(FILES.board) ? target : null;
    computerFolderKind = known.has(FILES.board) ? "board" : "diagram";
    projectSyncHost().place(id, null);
    if (known.has(FILES.board)) await rememberLoadedDirectory();
    else {
      diagramDirectory = target;
      if (canRememberDirectories()) {
        try {
          await rememberDirectory(target, DIRECTORY_KEY, "diagram");
          await rememberDirectory(target, DIAGRAM_DIRECTORY_KEY);
          const key = tabFolderKey();
          if (key) { await rememberDirectory(target, key, "diagram"); tabProject({ computer: key }); }
        } catch { /* The selected folder remains available in this tab. */ }
      }
    }
    await reportDirectoryState();
    dispatch({ type: "projectState", project: null, state: "saved", place: "computer", folderName: target.name, previousPlace: place });
    dispatch({ type: "diagramTreeChanged" });
    return { ok: true, folderName: target.name, previousPlace: place };
  }

  function startNewBoard() {
    if (newBoardOpening) return newBoardOpening;
    const operation = startNewBoardWork();
    newBoardOpening = operation;
    const clear = () => { if (newBoardOpening === operation) newBoardOpening = null; };
    void operation.then(clear, clear);
    return operation;
  }

  async function startNewBoardWork() {
    const attempt = connectionAttempt;
    if (diagramDirectory && !directoryHandle && !projectRecord) {
      await initializeComputerBoard(diagramDirectory);
      return;
    }
    const join = projectRecord?.kind === "diagram";
    const fresh = Boolean(projectRecord || directoryHandle);
    const previous = { directoryHandle, diagramDirectory, computerFolderKind, draftBundle, normalizationDirectory,
      pendingSaveRecovery, stagedSave, stagedRecovery, providerAdapter, providerConnected };
    activeSaveOperation?.controller.abort();
    activeSaveOperation = null;
    if (providerAdapter) {
      providerAdapter = null;
      providerConnected = false;
    }
    if (attempt !== connectionAttempt) return;
    stopFolderWatch();
    directoryHandle = null;
    diagramDirectory = null;
    computerFolderKind = "";
    normalizationDirectory = null;
    pendingSaveRecovery = null;
    stagedSave = null;
    stagedRecovery = null;
    try {
      if (window.LedgerBoardProjectStorage) {
        await ensureProject("board", { fresh: !join && fresh });
      } else {
        draftBundle = { ...window.LedgerBoardModel.createDraftBundle({ timeZone: window.LedgerBoardModel.computerTimeZone() }), rootName: "Untitled project", needsExport: true };
        await load();
      }
      await reportDirectoryState();
    } catch (error) {
      if (attempt !== connectionAttempt) throw error;
      directoryHandle = previous.directoryHandle;
      diagramDirectory = previous.diagramDirectory;
      computerFolderKind = previous.computerFolderKind;
      draftBundle = previous.draftBundle;
      normalizationDirectory = previous.normalizationDirectory;
      pendingSaveRecovery = previous.pendingSaveRecovery;
      stagedSave = previous.stagedSave;
      stagedRecovery = previous.stagedRecovery;
      providerAdapter = previous.providerAdapter;
      providerConnected = previous.providerConnected;
      if (directoryHandle) {
        try { startFolderWatch(directoryHandle, (await readBundle(directoryHandle)).bundle); }
        catch (restore) { console.warn("LedgerBoard could not resume watching the previous folder.", restore); }
      }
      throw error;
    }
    if (previous.providerAdapter) void discardStaleProvider(previous.providerAdapter);
  }

  function draftFolderFailure(error, created, written, project = false) {
    if (project) return projectFolderFailure(error);
    const remaining = created.size
      ? ` Files already created were left in the folder.${written.size ? ` Completed writes: ${[...written].join(", ")}.` : ""} Choose another folder or export a ZIP; your draft is still in this tab.`
      : " Your draft is still in this tab.";
    return new Error(`The draft could not be saved: ${errorMessage(error).replace(/\.$/, "")}.${remaining}`);
  }

  function draftPickerError(error) {
    return error?.name === "AbortError"
      ? "The draft was not saved. Choose a folder again when ready; no existing files were overwritten."
      : error?.name === "NotAllowedError"
        ? "Folder access was not granted. Your draft is still in this tab."
        : errorMessage(error);
  }

  function assertDraftSaveCurrent(attempt) {
    if (attempt !== connectionAttempt || !draftBundle) {
      throw new DOMException("The draft folder save was superseded.", "AbortError");
    }
  }

  async function assertDraftFileEmpty(directory, name, handle, attempt, expectedStamp) {
    assertDraftSaveCurrent(attempt);
    const latest = await directory.getFileHandle(name);
    assertDraftSaveCurrent(attempt);
    if (latest !== handle) {
      if (typeof handle.isSameEntry !== "function") {
        throw new Error(`${name} changed or could not be confirmed as the same file; it was not overwritten.`);
      }
      if (!await handle.isSameEntry(latest)) {
        throw new Error(`${name} was replaced while the draft was being saved; it was not overwritten.`);
      }
    }
    assertDraftSaveCurrent(attempt);
    const file = await latest.getFile();
    const stamp = typeof file.lastModified === "number" ? file.lastModified : null;
    if (file.size > 0 || (await file.text()) !== ""
        || (expectedStamp !== undefined && expectedStamp !== stamp)) {
      throw new Error(`${name} changed while the draft was being saved; it was not overwritten.`);
    }
    assertDraftSaveCurrent(attempt);
    return stamp;
  }

  async function assertProjectFile(directory, name, handle, attempt, expected) {
    assertDraftSaveCurrent(attempt);
    const latest = await directory.getFileHandle(name);
    if (latest !== handle && (typeof handle.isSameEntry !== "function" || !await handle.isSameEntry(latest))) {
      throw projectFolderConflict(name);
    }
    if ((await (await latest.getFile()).text()) !== expected) throw projectFolderConflict(name);
    assertDraftSaveCurrent(attempt);
  }

  function assertDraftFolderReadback(bundle, expected) {
    for (const name of Object.values(FILES)) {
      if (storage.bundleSource(bundle, name) !== storage.bundleSource(expected, name)) {
        throw new Error(`${name} did not match after readback; it changed while the draft was being saved.`);
      }
    }
  }

  async function saveDraftToFolder(bundle, selectedDirectory = null, { project = false } = {}) {
    if (!draftBundle) throw new Error("No draft is open in this tab.");
    if (!canChooseDirectories()) throw new Error("This browser cannot open local folders. Export the draft ZIP instead.");
    const attempt = connectionAttempt;
    const directory = selectedDirectory || await window.showDirectoryPicker({ mode: "readwrite" });
    if (attempt !== connectionAttempt || !draftBundle) return;
    const model = window.LedgerBoardModel;
    const current = {
      boardSource: draftBundle.boardSource,
      configSource: draftBundle.configSource,
      historySource: draftBundle.historySource,
    };
    const next = project ? { ...bundle } : model.planBundleSave({
      base: current,
      current,
      nextBoardSource: bundle.boardSource,
      nextConfigSource: bundle.configSource,
      saveBoard: current.boardSource !== bundle.boardSource,
      saveConfig: current.configSource !== bundle.configSource,
      duplicateSources: current.boardSource !== bundle.boardSource ? bundle.duplicateSources : undefined,
      at: new Date().toISOString(),
    }).bundle;
    const names = Object.values(FILES);
    const existing = new Map();
    for (const name of names) {
      try {
        const handle = await directory.getFileHandle(name);
        existing.set(name, handle);
      } catch (error) {
        if (error?.name !== "NotFoundError") throw error;
      }
    }
    if (attempt !== connectionAttempt || !draftBundle) return;
    for (const [name, handle] of existing) {
      if (!project || (await (await handle.getFile()).text()) !== storage.bundleSource(next, name)) {
        if (project) throw projectFolderConflict(name);
        throw new Error(`${name} already exists. Choose a different folder; nothing was overwritten.`);
      }
    }
    const handles = new Map();
    const created = new Map();
    const written = new Set();
    try {
      for (const name of names) {
        if (existing.has(name)) { handles.set(name, existing.get(name)); continue; }
        const handle = await directory.getFileHandle(name, { create: true });
        const stamp = await assertDraftFileEmpty(directory, name, handle, attempt);
        handles.set(name, handle);
        created.set(name, stamp);
      }
      for (const name of names) {
        assertDraftSaveCurrent(attempt);
        const handle = handles.get(name);
        const stamp = created.get(name);
        if (existing.has(name)) {
          await assertProjectFile(directory, name, handle, attempt, storage.bundleSource(next, name));
          continue;
        }
        await assertDraftFileEmpty(directory, name, handle, attempt, stamp);
        await writeText(handle, storage.bundleSource(next, name), {
          writableOptions: { mode: "exclusive" },
          beforeWrite: () => assertDraftFileEmpty(directory, name, handle, attempt, stamp),
        });
        written.add(name);
      }
      assertDraftSaveCurrent(attempt);
      const loaded = await readBundle(directory);
      assertDraftSaveCurrent(attempt);
      assertDraftFolderReadback(loaded.bundle, next);
      model.validateBundleSources(
        loaded.bundle.boardSource, loaded.bundle.configSource, loaded.bundle.historySource,
      );
    } catch (error) {
      if (attempt !== connectionAttempt || !draftBundle) return;
      if (project) for (const [name, stamp] of created) {
        if (written.has(name)) continue;
        try {
          const handle = handles.get(name);
          const latest = await directory.getFileHandle(name);
          const file = await latest.getFile();
          if (latest === handle || typeof handle.isSameEntry === "function" && await handle.isSameEntry(latest)) {
            if (file.size === 0 && (await file.text()) === "" && (stamp === undefined || stamp === file.lastModified)) await directory.removeEntry(name);
          }
        } catch { /* Keep anything that cannot be confirmed empty. */ }
      }
      throw draftFolderFailure(error, created, written, project);
    }
    if (attempt !== connectionAttempt || !draftBundle) return;
    try {
      if (!await load(directory, attempt, false, { expectedBundle: next })) return;
    } catch (error) {
      if (attempt !== connectionAttempt || !draftBundle) return;
      if (directoryHandle === directory) {
        directoryHandle = null;
        stopFolderWatch();
      }
      throw draftFolderFailure(error, created, written, project);
    }
    if (attempt !== connectionAttempt || !draftBundle) return;
    draftBundle = null;
    normalizationDirectory = null;
    stagedSave = null;
    stagedRecovery = null;
    pendingSaveRecovery = null;
    dispatch({ type: "draftFolderSaved" });
    await rememberLoadedDirectory();
  }

  function importedProjectName(value) {
    const name = String(value || "").replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-").replace(/[. ]+$/g, "").trim();
    const safe = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name) ? `${name} project` : name;
    return safe.slice(0, 100).trim() || "Untitled project";
  }

  async function importBoardFiles(message) {
    const attempt = connectionAttempt;
    const selected = new Map(Array.isArray(message?.files) ? message.files : []);
    const missing = Object.values(FILES).find((name) => !selected.has(name));
    if (missing) throw new storage.MissingBundleFileError(missing);
    const boardSource = selected.get(FILES.board);
    const configSource = selected.get(FILES.config);
    const historySource = selected.get(FILES.history);
    const model = window.LedgerBoardModel;
    let validated;
    try { validated = model.validateBundleSources(boardSource, configSource, historySource); }
    catch (error) {
      error.boardSource = boardSource;
      error.configSource = configSource;
      error.historySource = historySource;
      throw error;
    }
    const base = importedProjectName(validated.config.workspace?.boardTitle === "Untitled board" ? message.name : validated.config.workspace?.boardTitle || message.name);
    const store = getProjectStore();
    if (!store) throw new Error("This browser cannot keep a project.");
    const names = new Set((await store.list()).filter((item) => !item.released).map((item) => (item.name || "").toLowerCase()));
    let name = base;
    for (let index = 2; names.has(name.toLowerCase()); index++) name = `${base} (${index})`;
    const original = validated.config.workspace?.boardTitle;
    const record = await store.create({ name, kind: "board", active: false, incomplete: true,
      ...(original && original !== "Untitled board" && original !== name ? { importedTitle: original } : {}) });
    const previous = projectRecord;
    const previousFolder = { directoryHandle, diagramDirectory, computerFolderKind, draftBundle, providerAdapter, providerConnected };
    const previousActive = await store.active();
    let switched = false;
    try {
      const folders = new Set(Array.isArray(message.folders) ? message.folders : []);
      for (const path of selected.keys()) {
        const parts = path.split("/");
        for (let index = 1; index < parts.length; index++) folders.add(parts.slice(0, index).join("/"));
      }
      for (const path of [...folders].filter((path) => path !== "diagrams").sort((left, right) => left.split("/").length - right.split("/").length)) await store.mkdir(record.id, path);
      await store.batch(record.id, [...selected]);
      const saved = await store.update(record.id, { incomplete: false });
      if (attempt !== connectionAttempt) { await store.erase(record.id); return; }
      switched = true;
      if (providerAdapter) { providerAdapter = null; providerConnected = false; }
      stopFolderWatch();
      await store.activate(record.id);
      if (attempt !== connectionAttempt) throw new DOMException("The project open was replaced.", "AbortError");
      await clearActiveProject({ keepRecent: true, clear: true, notify: false });
      directoryHandle = null;
      diagramDirectory = null;
      computerFolderKind = "";
      draftBundle = null;
      await setProject(saved, { resume: true });
      if (!await load()) throw new Error("This copy could not be opened.");
      await reportDirectoryState();
      dispatch({ type: "diagramTreeChanged" });
      if (previousFolder.providerAdapter) void discardStaleProvider(previousFolder.providerAdapter);
    } catch (error) {
      if (switched) {
        try {
          const active = await store.active();
          if (projectRecord?.id === record.id || active?.id === record.id
              || projectRecord === previous && (!active?.id || active.id === previousActive?.id)) {
            await store.activate(previousActive?.id || null);
            if (previous) await setProject(previous, { resume: true, rememberRecent: false });
            else await clearActiveProject({ keepRecent: true, clear: true, notify: false });
            directoryHandle = previousFolder.directoryHandle;
            diagramDirectory = previousFolder.diagramDirectory;
            computerFolderKind = previousFolder.computerFolderKind;
            draftBundle = previousFolder.draftBundle;
            providerAdapter = previousFolder.providerAdapter;
            providerConnected = previousFolder.providerConnected;
            if (directoryHandle) {
              try { startFolderWatch(directoryHandle, (await readBundle(directoryHandle)).bundle); }
              catch (restore) { console.warn("LedgerBoard could not resume watching the previous folder.", restore); }
            }
          }
        } catch (restore) {
          error = new Error(`${errorMessage(error)} The previous project could not be restored: ${errorMessage(restore)}`);
        }
      }
      await store.erase(record.id);
      throw error;
    }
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
    const bundle = memoryBundle();
    if (!bundle) {
      throw new Error("Only a board kept in this tab can be downloaded here.");
    }
    window.LedgerBoardModel.validateBundleSources(
      bundle.boardSource,
      bundle.configSource,
      bundle.historySource,
    );
    return createStoredZip([
      { name: FILES.board, source: bundle.boardSource },
      { name: FILES.config, source: bundle.configSource },
      { name: FILES.history, source: bundle.historySource },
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
        fileName: "ledgerboard-pending-board.zip",
      });
      await reportDirectoryState({
        message: "A copy of the pending board files is downloaded. Provider content was not changed.",
      });
      return;
    }
    if (projectRecord && projectRecord.kind === "board") {
      const files = await getProjectStore().entries(projectRecord.id);
      const sources = new Map(files.map((file) => [file.path, file.source]));
      window.LedgerBoardModel.validateBundleSources(sources.get(FILES.board), sources.get(FILES.config), sources.get(FILES.history));
      dispatch({ type: "exportBundle", archive: createStoredZip(files.map((file) => ({ name: file.path, source: file.source }))),
        fileName: "ledgerboard-board.zip" });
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
        message: "A copy of the board files is downloaded. Provider content was not changed.",
      });
      return;
    }
    const archive = createBundleArchive();
    const bundle = memoryBundle();
    bundle.needsExport = false;
    dispatch({
      type: "exportBundle",
      archive,
      fileName: "ledgerboard-board.zip",
    });
    await reportDirectoryState({
      message: draftBundle
        ? "A copy of the draft is downloaded. Keep it; no folder was changed."
        : "A copy of the board files is downloaded. Replace the original files only when you are ready.",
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
      plan = request.replaceInvalid ? model.planBundleSave({ ...request, current: request.base, at: eventTimestamp })
        : request.merge
        ? model.planBundleMergeSave({ request: { ...request, keepNewTickets: projectRecord?.place === "onedrive" || request.keepNewTickets }, current: current.bundle, at: eventTimestamp })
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
          : "The board files could not be checked.",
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
      ...(request.replaceInvalid ? { conflicts: [], changes: [], safeChanges: true, semantic: true }
        : plan.semantic ? { conflicts: plan.conflicts, changes: plan.changes, safeChanges: plan.safeChanges, semantic: true, ...(plan.renames ? { renames: plan.renames } : {}) } : {}),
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
      throw new Error("The save you checked is no longer available. Check it again.");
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
    if (!retry && stagedRecovery) throw new Error("Resolve the incomplete save before replacing the board files.");
    let lastHandles = null;
    const projectWrites = new Map();
    const watch = folderWatch?.monitor;
    const release = watch?.hold();
    let written;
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
          if (!projectRecord || !projectWrites.size) return loaded.bundle;
          const bundle = { ...loaded.bundle };
          for (const [name, source] of projectWrites) {
            if (name === FILES.board) bundle.boardSource = source;
            if (name === FILES.config) bundle.configSource = source;
            if (name === FILES.history) bundle.historySource = source;
          }
          return bundle;
        },
        writeFile: async (fileName, source) => {
          if (projectRecord) { projectWrites.set(fileName, source); return; }
          const bundle = memoryBundle();
          if (bundle) {
            if (fileName === FILES.board) bundle.boardSource = source;
            if (fileName === FILES.config) bundle.configSource = source;
            if (fileName === FILES.history) bundle.historySource = source;
            bundle.needsExport = true;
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
      if (projectRecord && projectWrites.size) await getProjectStore().batch(projectRecord.id, [...projectWrites]);
      if (projectRecord?.place === "onedrive" && stage.renames) await projectSyncHost().renameTickets(projectRecord.id, stage.renames, stage.next);
      if (projectRecord?.kind === "board" && projectWrites.has(FILES.config)) {
        const name = projectBoardName(projectWrites.get(FILES.config), projectRecord.name, projectRecord.importedTitle);
        if (name !== projectRecord.name) {
          projectRecord = await getProjectStore().update(projectRecord.id, { name });
          setProjectFolder(projectRecord);
          reportProject();
        }
      }
      if (projectRecord) await getProjectStore().pending(projectRecord.id, null, undefined, pendingOwner);
      written = stage.next;
    } catch (error) {
      if (!projectRecord && storage.canReconcileSave(error)) {
        stagedRecovery = null;
        pendingSaveRecovery = null;
      } else if (error instanceof storage.BundleStorageError && error.recovery) {
        stagedRecovery = error.recovery;
        pendingSaveRecovery = { directory: directoryHandle, recovery: stagedRecovery };
        if (error.canRetry) written = stagedRecovery.observed;
      }
      throw error;
    } finally {
      if (written) watch?.acknowledge(written);
      release?.();
    }
    throwIfSaveAborted(options.signal);
    stagedSave = null;
    stagedRecovery = null;
    pendingSaveRecovery = null;
    return {
      ...stage.next,
      events: stage.events,
      storageMode: currentStorageMode(),
      needsExport: projectRecord ? !projectStore.persistent : Boolean(memoryBundle()?.needsExport),
      storage: storageDescriptor(),
      ...(!projectRecord && stage.renames ? { renames: stage.renames } : {}),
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
      const bundle = memoryBundle();
      if (normalized.changed && bundle) {
        bundle.boardSource = normalized.source;
        bundle.needsExport = true;
      } else if (normalized.changed) {
        await writeText(current.handles.boardHandle, normalized.source);
      }
      await load(target);
    });
    await rememberLoadedDirectory();
  }

  const diagramFiles = new Map();
  const diagramFileIds = new WeakMap();
  const diagramWrites = new Map();
  // Diagrams in the folder tree are also tracked by path, so their fileIds stay
  // valid when the file or a folder above it is renamed or moved.
  const diagramTreeIds = new Map();
  const diagramTreePaths = new Map();
  const retiredDiagrams = new Map();
  let diagramTreeOwner = null;
  let diagramMutations = Promise.resolve();
  let pendingDiagramMutations = 0;
  let diagramDirectory = null;
  let nextDiagramFile = 0;
  const DIAGRAM_BYTE_LIMIT = 4 * 1024 * 1024;
  const DIAGRAM_COPY_BYTE_LIMIT = 64 * 1024 * 1024;
  const DIAGRAM_STAT_BATCH = 32;
  const DIAGRAM_TYPES = [{ description: "LedgerBoard diagram", accept: { "application/json": [".ledgerdraw", ".json"] } }];
  const PACK_TYPES = [{ description: "LedgerBoard shape pack", accept: { "application/json": [".ledgerpack.json"] } }];

  class DiagramFileError extends Error {
    constructor(message, code) {
      super(message);
      this.code = code;
    }
  }

  function diagramTreeRules() {
    if (!window.LedgerBoardDiagramTreeRules) window.LedgerBoardDiagramAssets?.loadTreeRules();
    const rules = window.LedgerBoardDiagramTreeRules;
    if (!rules) throw new DiagramFileError("The diagram folder rules did not load. Reload LedgerBoard.", "error");
    return rules;
  }

  function diagramFailureCode(error) {
    if (error instanceof DiagramFileError) return error.code;
    if (["invalid", "exists", "stale", "permission", "unmanaged", "unsupported", "error"].includes(error?.code)) return error.code;
    if (error?.name === "NotAllowedError" || error?.name === "SecurityError") return "permission";
    return error?.name === "NotFoundError" ? "stale" : "error";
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

  function bindDiagramHandle(fileId, handle) {
    diagramFiles.set(fileId, handle);
    diagramFileIds.set(handle, fileId);
    return fileId;
  }

  function registerDiagramHandle(handle) {
    const known = diagramFileIds.get(handle);
    return known && diagramFiles.has(known) ? known : bindDiagramHandle(`browser-diagram-${++nextDiagramFile}`, handle);
  }

  function registerTreeDiagram(path, handle) {
    const key = diagramTreeRules().nameKey(path);
    const fileId = diagramTreeIds.get(key) ?? `browser-diagram-${++nextDiagramFile}`;
    diagramTreeIds.set(key, fileId);
    diagramTreePaths.set(fileId, path);
    return bindDiagramHandle(fileId, handle);
  }

  /** Ends every tracked diagram at or below a path; its fileId then reports that the file moved. */
  function retireDiagramTree(prefix) {
    const rules = diagramTreeRules();
    for (const [fileId, path] of [...diagramTreePaths]) {
      if (!rules.isWithinTreePath(path, prefix)) continue;
      diagramTreePaths.delete(fileId);
      diagramTreeIds.delete(rules.nameKey(path));
      diagramFiles.delete(fileId);
      retiredDiagrams.set(fileId, rules.treeLeafName(path));
    }
  }

  function requireDiagramHandle(fileId, missing) {
    const handle = diagramFiles.get(fileId);
    if (handle) return handle;
    const retired = retiredDiagrams.get(fileId);
    if (retired) throw new DiagramFileError(`${retired} was moved or deleted. Use Save as to keep your diagram.`, "stale");
    throw new DiagramFileError(missing, "error");
  }

  function assertDiagramSource(source) {
    if (typeof source !== "string" || new TextEncoder().encode(source).length > DIAGRAM_BYTE_LIMIT) {
      throw new DiagramFileError("The diagram is not text or exceeds the 4 MiB limit.", "invalid");
    }
  }

  async function writeDiagramText(handle, source, expectedSource) {
    assertDiagramSource(source);
    const beforeWrite = typeof expectedSource === "string" ? async () => {
      if (await readDiagramHandle(handle) !== expectedSource) {
        throw new DiagramFileError(`${handle.name} changed outside LedgerBoard. Nothing was overwritten.`, "stale");
      }
    } : undefined;
    await writeText(handle, source, { writableOptions: { mode: "exclusive" }, beforeWrite });
    if (await readDiagramHandle(handle) !== source) {
      throw new DiagramFileError(`${handle.name} did not read back as written. Check the file before editing further.`, "error");
    }
  }

  async function writeDiagramHandle(handle, source, expectedSource) {
    await writeDiagramText(handle, source, expectedSource);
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

  async function diagramRootHandle(boardOnly) {
    if (boardOnly) return projectFolder || (!providerAdapter && (directoryHandle || (computerFolderKind === "diagram" ? diagramDirectory : null))) || null;
    if (projectFolder && !diagramDirectory) return projectFolder;
    const savedDiagram = diagramDirectory
      ?? (canRememberDirectories() ? (await readRememberedDirectory(DIAGRAM_DIRECTORY_KEY))?.handle : null);
    return savedDiagram || directoryHandle || rememberedHandle
      || (canRememberDirectories() ? (await readRememberedDirectory())?.handle : null) || null;
  }

  /** Paths are relative to one folder, so tracked paths are dropped when the diagrams folder changes. */
  async function adoptDiagramTreeRoot(root) {
    if (diagramTreeOwner === root) return;
    const same = Boolean(diagramTreeOwner) && typeof root.isSameEntry === "function"
      && await root.isSameEntry(diagramTreeOwner).catch(() => false);
    if (!same) {
      diagramTreeIds.clear();
      diagramTreePaths.clear();
    }
    diagramTreeOwner = root;
  }

  async function diagramFolderAt(root, create) {
    if (!root || await directoryPermission(root) !== "granted") {
      throw new DiagramFileError("Choose a local folder to browse its diagrams.", "permission");
    }
    await adoptDiagramTreeRoot(root);
    try {
      return await root.getDirectoryHandle(diagramTreeRules().DIAGRAMS_FOLDER, { create });
    } catch (error) {
      if (!create && error.name === "NotFoundError") return null;
      throw error;
    }
  }

  async function diagramFolder(boardOnly, create = false) {
    return diagramFolderAt(await diagramRootHandle(boardOnly), create);
  }

  async function existingDiagramFolder(boardOnly) {
    const folder = await diagramFolder(boardOnly);
    if (!folder) throw new DiagramFileError("The diagrams folder was moved or deleted. Refresh the list.", "stale");
    return folder;
  }

  async function listDiagramFolder(boardOnly) {
    await diagramTreeIdle();
    const folder = await diagramFolder(boardOnly);
    return folder
      ? window.LedgerBoardDiagramAssets.load().collectDiagramEntries(folder.values(), (handle) => registerTreeDiagram(handle.name, handle))
      : { entries: [], truncated: false };
  }

  async function packFolder(boardOnly, create = false) {
    const directory = await diagramFolder(boardOnly, create);
    if (!directory) return null;
    const rules = diagramTreeRules();
    const found = await findDiagramChild(directory, rules.PACK_FOLDER);
    if (!found) return create ? directory.getDirectoryHandle(rules.PACK_FOLDER, { create: true }) : null;
    if (packHandleKind(found) === "link") throw new DiagramFileError("The packs folder is a link. LedgerBoard does not follow links.", "invalid");
    if (packHandleKind(found) !== "directory") throw new DiagramFileError("packs is not a regular folder. LedgerBoard cannot use it for shape packs.", "invalid");
    return found;
  }

  function packHandleKind(handle) {
    if (handle?.isSymbolicLink === true || handle?.kind === "link" || handle?.kind === "symlink") return "link";
    return handle?.kind === "file" || handle?.kind === "directory" ? handle.kind : "other";
  }

  function packAdapter() {
    return {
      async *entries(folder) {
        for await (const handle of folder.values()) yield { name: handle.name, kind: packHandleKind(handle), ref: handle };
      },
      async stat(handle) {
        const kind = packHandleKind(handle);
        const file = kind === "file" ? await handle.getFile() : null;
        return { kind, size: file?.size ?? 0, ...(file ? { modified: file.lastModified } : {}) };
      },
      read: readDiagramHandle,
      async write(folder, name, source) {
        const existing = await findDiagramChild(folder, name);
        if (existing) throw new DiagramFileError(`${name} already exists. Nothing was overwritten.`, "exists");
        const handle = await folder.getFileHandle(name, { create: true });
        try {
          await writeText(handle, source, { writableOptions: { mode: "exclusive" }, beforeWrite: async () => {
            if ((await handle.getFile()).size !== 0) throw new DiagramFileError(`${name} already exists. Nothing was overwritten.`, "exists");
          } });
          if (await readDiagramHandle(handle) !== source) {
            throw new DiagramFileError(`${name} did not read back as written. Check the file before continuing.`, "error");
          }
        } catch (error) {
          try {
            const current = await readDiagramHandle(handle);
            if (!current || (current.length < source.length && source.startsWith(current))) await folder.removeEntry(name);
          } catch {
            // Preserve the original failure and never remove data that could not be checked.
          }
          throw error;
        }
      },
      remove: (folder, entry) => folder.removeEntry(entry.name),
    };
  }

  function packParser() {
    const parse = window.LedgerBoardDiagramAssets.load().parsePackSource;
    if (typeof parse !== "function") throw new DiagramFileError("The shape pack validator did not load. Reload LedgerBoard.", "error");
    return parse;
  }

  function publicPackListing(listing) {
    return { ...listing, entries: listing.entries.map(({ ref, ...entry }) => entry) };
  }

  async function listPacks(boardOnly) {
    await diagramTreeIdle();
    let folder;
    try {
      folder = await packFolder(boardOnly);
    } catch (error) {
      if (diagramFailureCode(error) !== "permission") throw error;
      return { entries: [], count: 0, total: 0, truncated: false, rootAvailable: false };
    }
    return { ...publicPackListing(await diagramTreeRules().listPackFiles(folder, packAdapter())), rootAvailable: true };
  }

  async function readPack(boardOnly, name) {
    await diagramTreeIdle();
    return diagramTreeRules().readPackFile(await packFolder(boardOnly), name, packAdapter());
  }

  function writePack(message) {
    const rules = diagramTreeRules();
    rules.packInput(message.name, message.source, packParser());
    return mutateDiagramTree(async () => rules.writePackFile(await packFolder(message.boardOnly, true), message.name, message.source,
      packAdapter(), packParser()));
  }

  function deletePack(message) {
    return mutateDiagramTree(async () => diagramTreeRules().deletePackFile(await packFolder(message.boardOnly), message.name, packAdapter()));
  }

  async function openPack() {
    if (typeof window.showOpenFilePicker !== "function" || !window.isSecureContext) return { ok: false, code: "unsupported" };
    const [handle] = await window.showOpenFilePicker({ multiple: false, types: PACK_TYPES });
    if (!handle) return { ok: false, cancelled: true };
    const problem = diagramTreeRules().packFileNameProblem(handle.name);
    if (problem) throw new DiagramFileError(problem, "invalid");
    if (packHandleKind(handle) === "link") throw new DiagramFileError(`${handle.name} is a link. LedgerBoard does not follow links.`, "invalid");
    if (packHandleKind(handle) !== "file") throw new DiagramFileError(`${handle.name} is not a regular shape pack file.`, "invalid");
    const file = await handle.getFile();
    if (file.size > DIAGRAM_BYTE_LIMIT) throw new DiagramFileError(`${handle.name} exceeds the 4 MiB pack limit.`, "invalid");
    const source = await readDiagramHandle(handle);
    if (source.charCodeAt(0) === 0xfeff) throw new DiagramFileError(`${handle.name} has a byte-order mark. Use UTF-8 without a byte-order mark.`, "invalid");
    return { ok: true, file: { name: handle.name, source } };
  }

  async function protectPackFolder(entry) {
    if (entry.type !== "folder" || entry.path.includes("/") || !diagramTreeRules().isPackFolderName(entry.name)) return;
    for await (const child of entry.handle.values()) {
      if (diagramTreeRules().isPackFileName(child.name)) {
        throw new DiagramFileError("packs holds shape packs. Use Shapes and icons to remove them before changing this folder.", "unmanaged");
      }
    }
  }

  // Tree changes run one at a time, after every save in progress, and reads wait for them.
  function mutateDiagramTree(operation) {
    pendingDiagramMutations += 1;
    const run = async () => {
      await Promise.allSettled([...diagramWrites.values()]);
      return operation();
    };
    const next = diagramMutations.then(run).finally(() => { pendingDiagramMutations -= 1; });
    diagramMutations = next.catch(() => undefined);
    return next;
  }

  async function diagramTreeIdle() {
    while (pendingDiagramMutations > 0) await diagramMutations;
  }

  function diagramTreeSegments(path, allowRoot = false) {
    const parsed = diagramTreeRules().parseTreePath(path, { allowRoot });
    if (parsed.problem) throw new DiagramFileError(parsed.problem, "invalid");
    return parsed.segments;
  }

  /** Finds a child by exact name, or by the name a case-insensitive file system would treat as the same. */
  async function findDiagramChild(folder, name) {
    const rules = diagramTreeRules();
    const key = rules.nameKey(name);
    let match = null;
    for await (const child of folder.values()) {
      if (child.name === name) return child;
      if (!match && rules.nameKey(child.name) === key) match = child;
    }
    return match;
  }

  async function requireFreeDiagramName(folder, folderPath, name, currentName) {
    const conflict = await findDiagramChild(folder, name);
    if (conflict && conflict.name !== currentName) {
      throw new DiagramFileError(
        `${diagramTreeRules().joinTreePath(folderPath, conflict.name)} already exists. Nothing was overwritten.`, "exists");
    }
  }

  async function ensureDiagramFolder(directory, segments) {
    const rules = diagramTreeRules();
    let handle = directory;
    let path = "";
    for (const segment of segments) {
      const child = await findDiagramChild(handle, segment);
      path = rules.joinTreePath(path, child?.name ?? segment);
      if (child && child.kind !== "directory") throw new DiagramFileError(`${path} already exists and is not a folder.`, "exists");
      handle = child ?? await handle.getDirectoryHandle(segment, { create: true });
    }
    return { handle, path };
  }

  /** Resolves a tree path to an existing diagram or folder, using the names stored on disk. */
  async function locateDiagramEntry(directory, segments) {
    const rules = diagramTreeRules();
    let parent = directory;
    let parentPath = "";
    for (const [index, segment] of segments.entries()) {
      const child = await findDiagramChild(parent, segment);
      const path = rules.joinTreePath(parentPath, child?.name ?? segment);
      if (!child) throw new DiagramFileError(`${path} was moved or deleted. Refresh the list.`, "stale");
      if (index < segments.length - 1) {
        if (child.kind !== "directory") throw new DiagramFileError(`${path} is not a folder.`, "invalid");
        parent = child;
        parentPath = path;
        continue;
      }
      if (child.kind === "directory") return { handle: child, type: "folder", name: child.name, path, parent, parentPath };
      if (rules.isValidDiagramName(child.name)) return { handle: child, type: "file", name: child.name, path, parent, parentPath };
      throw new DiagramFileError(`${path} is not a diagram or a folder LedgerBoard manages.`, "invalid");
    }
    throw new DiagramFileError("Choose a diagram or folder.", "invalid");
  }

  async function resolveTreeDiagram(directory, path) {
    const segments = path.split("/");
    let folder = directory;
    for (const segment of segments.slice(0, -1)) folder = await folder.getDirectoryHandle(segment);
    return folder.getFileHandle(segments[segments.length - 1]);
  }

  /**
   * Lists every diagram and folder under the diagrams folder, breadth first so a
   * capped listing keeps the shallow entries, and returns them in tree order.
   */
  async function readDiagramTree(boardOnly) {
    await diagramTreeIdle();
    const rules = diagramTreeRules();
    const root = await diagramRootHandle(boardOnly);
    const rootLabel = typeof root?.name === "string" && root.name ? rules.joinTreePath(root.name, rules.DIAGRAMS_FOLDER) : "";
    let directory;
    try {
      directory = await diagramFolderAt(root, false);
    } catch (error) {
      if (diagramFailureCode(error) !== "permission") throw error;
      return { entries: [], truncated: false, rootAvailable: false, rootLabel };
    }
    const tree = { entries: [], truncated: false, rootAvailable: Boolean(root), rootLabel };
    if (boardOnly) tree.folderExists = false;
    if (!directory) return tree;
    if (boardOnly) tree.folderExists = true;
    const files = [];
    const folders = [{ handle: directory, path: "", depth: 0 }];
    for (let index = 0; index < folders.length && !tree.truncated; index += 1) {
      const folder = folders[index];
      for await (const handle of folder.handle.values()) {
        const isFolder = handle.kind === "directory" && rules.isValidFolderName(handle.name);
        if (!isFolder && !(handle.kind === "file" && rules.isValidDiagramName(handle.name))) continue;
        if (folder.path === "" && isFolder && rules.isPackFolderName(handle.name)) {
          const children = [];
          for await (const child of handle.values()) {
            children.push({ name: child.name });
            if (!rules.isPackFileName(child.name)) break;
          }
          if (!rules.packFolderVisible(handle.name, children)) continue;
        }
        if (folder.depth >= rules.TREE_DEPTH_LIMIT || tree.entries.length >= rules.TREE_ENTRY_LIMIT) {
          tree.truncated = true;
          break;
        }
        const path = rules.joinTreePath(folder.path, handle.name);
        if (isFolder) {
          tree.entries.push({ path, type: "folder", name: handle.name });
          folders.push({ handle, path, depth: folder.depth + 1 });
        } else {
          const entry = { path, type: "file", name: handle.name, fileId: registerTreeDiagram(path, handle) };
          tree.entries.push(entry);
          files.push({ entry, handle });
        }
      }
    }
    for (let start = 0; start < files.length; start += DIAGRAM_STAT_BATCH) {
      await Promise.all(files.slice(start, start + DIAGRAM_STAT_BATCH).map(async ({ entry, handle }) => {
        try {
          const file = await handle.getFile();
          entry.size = file.size;
          entry.modified = file.lastModified;
        } catch {
          // A file removed during the listing keeps its entry; the next refresh drops it.
        }
      }));
    }
    tree.entries = rules.sortTreeEntries(tree.entries);
    return tree;
  }

  /** Writes a new, empty file. A failed write removes the file again only while it is still empty. */
  async function writeNewDiagram(folder, handle, source) {
    try {
      await writeDiagramText(handle, source, "");
    } catch (error) {
      try {
        if ((await handle.getFile()).size === 0) await folder.removeEntry(handle.name);
      } catch {
        // The original error explains the failure; an empty file left behind holds no data.
      }
      throw error;
    }
  }

  function createGalleryDiagram(message) {
    assertDiagramSource(message.source);
    return mutateDiagramTree(async () => {
      const folder = await diagramFolder(message.boardOnly, true);
      const name = `diagram-${window.crypto.randomUUID()}.ledger.json`;
      const handle = await folder.getFileHandle(name, { create: true });
      await writeNewDiagram(folder, handle, message.source);
      retireDiagramTree(name);
      return { fileId: registerTreeDiagram(name, handle), name, source: message.source };
    });
  }

  function createTreeDiagram(message) {
    const rules = diagramTreeRules();
    const segments = diagramTreeSegments(message.path);
    const requested = segments[segments.length - 1];
    const problem = rules.diagramNameProblem(requested);
    if (problem) throw new DiagramFileError(problem, "invalid");
    assertDiagramSource(message.source);
    const unique = message.unique === true;
    return mutateDiagramTree(async () => {
      const parent = await ensureDiagramFolder(await diagramFolder(message.boardOnly, true), segments.slice(0, -1));
      const taken = new Set();
      for await (const child of parent.handle.values()) taken.add(rules.nameKey(child.name));
      const name = unique ? rules.uniqueTreeName(requested, taken) : taken.has(rules.nameKey(requested)) ? null : requested;
      if (!name) {
        throw new DiagramFileError(unique
          ? `No free name is left for ${requested}. Nothing was created.`
          : `${rules.joinTreePath(parent.path, requested)} already exists. Nothing was overwritten.`, "exists");
      }
      const path = rules.joinTreePath(parent.path, name);
      const handle = await parent.handle.getFileHandle(name, { create: true });
      await writeNewDiagram(parent.handle, handle, message.source);
      retireDiagramTree(path);
      return { fileId: registerTreeDiagram(path, handle), name, path, source: message.source };
    });
  }

  function sameBytes(left, right) {
    if (left.length !== right.length) return false;
    for (let index = 0; index < left.length; index += 1) {
      if (left[index] !== right[index]) return false;
    }
    return true;
  }

  /**
   * Lists a file or folder and everything below it, of any kind, parents
   * first, refusing anything too large to copy in a browser. Each file's size
   * and modification time are part of its `stamp`, so a later listing shows
   * whether anything changed.
   */
  async function listDiagramEntryTree(entry) {
    const rules = diagramTreeRules();
    const items = [{ path: entry.path, name: entry.name, kind: entry.handle.kind, handle: entry.handle, parent: entry.parent }];
    let bytes = 0;
    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];
      if (item.kind === "file") {
        const file = await item.handle.getFile();
        bytes += file.size;
        item.stamp = `${file.size} ${file.lastModified}`;
      } else {
        for await (const child of item.handle.values()) {
          items.push({
            path: rules.joinTreePath(item.path, child.name), name: child.name, kind: child.kind, handle: child, parent: item.handle,
          });
        }
      }
      if (bytes > DIAGRAM_COPY_BYTE_LIMIT || items.length > rules.TREE_ENTRY_LIMIT) {
        throw new DiagramFileError(`${entry.name} is too large to move in this browser. Move it with your file manager.`,
          "unsupported");
      }
    }
    return items;
  }

  function diagramTreeSignature(items) {
    return items.map((item) => `${item.kind} ${item.path} ${item.stamp ?? ""}`).sort().join("\n");
  }

  /** Orders entries so that everything inside a folder comes before the folder itself. */
  function deepestFirst(items) {
    const rules = diagramTreeRules();
    const depth = (item) => item.path.split("/").length;
    return [...items].sort((left, right) => depth(right) - depth(left) || rules.compareNames(left.path, right.path));
  }

  async function requireAbsentDiagramEntry(folder, name, path) {
    for (const lookup of ["getFileHandle", "getDirectoryHandle"]) {
      try {
        await folder[lookup](name);
      } catch (error) {
        if (error?.name === "NotFoundError") continue;
        if (error?.name !== "TypeMismatchError") throw error;
      }
      throw new DiagramFileError(`${path} already exists. Nothing was overwritten.`, "exists");
    }
  }

  /**
   * Copies listed entries byte for byte below `folder`, reading every copied
   * file back. Records each entry it creates in `created`, so a failed copy can
   * remove exactly what it made.
   */
  async function copyDiagramEntries(items, folder, folderPath, name, created) {
    const rules = diagramTreeRules();
    const rootPath = rules.joinTreePath(folderPath, name);
    const targets = new Map();
    for (const [index, item] of items.entries()) {
      const into = index === 0 ? folder : targets.get(rules.parentTreePath(item.path));
      const targetName = index === 0 ? name : item.name;
      const targetPath = index === 0 ? rootPath : `${rootPath}/${item.path.slice(items[0].path.length + 1)}`;
      await requireAbsentDiagramEntry(into, targetName, targetPath);
      if (item.kind === "directory") {
        targets.set(item.path, await into.getDirectoryHandle(targetName, { create: true }));
        created.push({ parent: into, name: targetName, path: targetPath });
        continue;
      }
      const bytes = new Uint8Array(await (await item.handle.getFile()).arrayBuffer());
      const target = await into.getFileHandle(targetName, { create: true });
      created.push({ parent: into, name: targetName, path: targetPath });
      await writeText(target, bytes, { writableOptions: { mode: "exclusive" } });
      if (!sameBytes(bytes, new Uint8Array(await (await target.getFile()).arrayBuffer()))) {
        throw new DiagramFileError(`The copy of ${item.name} did not read back as written.`, "error");
      }
    }
  }

  /** Removes entries one at a time, never recursively, and reports how many went before one could not. */
  async function removeDiagramEntries(items) {
    let removed = 0;
    for (const item of items) {
      try {
        await item.parent.removeEntry(item.name);
      } catch (error) {
        return { removed, failed: item, error };
      }
      removed += 1;
    }
    return { removed };
  }

  /**
   * Moves by copying and then removing the original, for browsers without
   * FileSystemHandle.move(). The original is removed only after the whole copy
   * reads back and only if it is still exactly what was copied; a failed copy
   * removes only what it created, so no data is lost.
   */
  async function copyThenRemoveDiagram(entry, folder, folderPath, name) {
    const path = diagramTreeRules().joinTreePath(folderPath, name);
    if (entry.parent === folder && diagramTreeRules().nameKey(name) === diagramTreeRules().nameKey(entry.name)) {
      throw new DiagramFileError("This browser cannot change only the capitalization of a name. Choose another name.",
        "unsupported");
    }
    const items = await listDiagramEntryTree(entry);
    const created = [];
    try {
      await copyDiagramEntries(items, folder, folderPath, name, created);
    } catch (error) {
      const cleanup = await removeDiagramEntries([...created].reverse());
      const leftover = cleanup.failed ? ` Part of the copy is left in ${path}; delete it if you do not need it.` : "";
      throw new DiagramFileError(`${entry.path} could not be copied to ${path}, so nothing was moved. ${errorMessage(error)}${leftover}`,
        diagramFailureCode(error));
    }
    const kept = (reason) => new DiagramFileError(`${entry.path} was copied to ${path}, but the original could not be removed. `
      + `Both are kept; delete the one you do not need. ${reason}`, "error");
    let current;
    try {
      current = await listDiagramEntryTree(entry);
    } catch (error) {
      throw kept(errorMessage(error));
    }
    if (diagramTreeSignature(current) !== diagramTreeSignature(items)) throw kept(`${entry.path} changed while it was being copied.`);
    const { removed, error } = await removeDiagramEntries(deepestFirst(current));
    if (!error) return;
    if (removed === 0) throw kept(errorMessage(error));
    const partial = new DiagramFileError(`${entry.path} was copied to ${path}, but only part of the original could be removed. `
      + `Everything is in ${path}; delete what is left of ${entry.path}. ${errorMessage(error)}`, "error");
    partial.copied = true;
    throw partial;
  }

  /** Points every tracked fileId under a moved path at its new location. */
  async function remapDiagramTree(directory, from, to) {
    const rules = diagramTreeRules();
    const depth = from.split("/").length;
    const moved = [];
    for (const [fileId, path] of diagramTreePaths) {
      if (rules.isWithinTreePath(path, from)) moved.push([fileId, [to, ...path.split("/").slice(depth)].join("/")]);
    }
    for (const [fileId] of moved) {
      diagramTreeIds.delete(rules.nameKey(diagramTreePaths.get(fileId)));
      diagramTreePaths.delete(fileId);
    }
    retireDiagramTree(to);
    for (const [fileId, path] of moved) {
      try {
        const handle = await resolveTreeDiagram(directory, path);
        diagramTreeIds.set(rules.nameKey(path), fileId);
        diagramTreePaths.set(fileId, path);
        bindDiagramHandle(fileId, handle);
      } catch {
        diagramFiles.delete(fileId);
        retiredDiagrams.set(fileId, rules.treeLeafName(path));
      }
    }
  }

  async function relocatedTreeEntry(directory, type, path) {
    if (type === "folder") return { path };
    const fileId = diagramTreeIds.get(diagramTreeRules().nameKey(path));
    return { path, fileId: fileId ?? registerTreeDiagram(path, await resolveTreeDiagram(directory, path)) };
  }

  async function relocateDiagramEntry(directory, entry, folder, folderPath, name) {
    const path = diagramTreeRules().joinTreePath(folderPath, name);
    let moved = false;
    if (typeof entry.handle.move === "function") {
      try {
        await entry.handle.move(folder, name);
        moved = true;
      } catch (error) {
        if (error?.name !== "NotSupportedError") throw error;
      }
    }
    if (!moved) {
      try {
        await copyThenRemoveDiagram(entry, folder, folderPath, name);
      } catch (error) {
        // Once the whole copy exists, open diagrams follow it even if part of the original is left behind.
        if (error?.copied) await remapDiagramTree(directory, entry.path, path);
        throw error;
      }
    }
    await remapDiagramTree(directory, entry.path, path);
    return relocatedTreeEntry(directory, entry.type, path);
  }

  /** Counts how many levels of diagrams and folders lie below a folder, stopping past the depth limit. */
  async function diagramSubtreeHeight(folder) {
    const rules = diagramTreeRules();
    let level = [folder];
    let height = 0;
    while (level.length > 0 && height <= rules.TREE_DEPTH_LIMIT) {
      const next = [];
      let found = false;
      for (const current of level) {
        for await (const child of current.values()) {
          if (child.kind === "directory" && rules.isValidFolderName(child.name)) {
            found = true;
            next.push(child);
          } else if (child.kind === "file" && rules.isValidDiagramName(child.name)) {
            found = true;
          }
        }
      }
      if (!found) break;
      height += 1;
      level = next;
    }
    return height;
  }

  function newDiagramFolder(message) {
    const segments = diagramTreeSegments(message.path);
    return mutateDiagramTree(async () => ({
      path: (await ensureDiagramFolder(await diagramFolder(message.boardOnly, true), segments)).path,
    }));
  }

  function renameDiagramEntry(message) {
    const rules = diagramTreeRules();
    const segments = diagramTreeSegments(message.path);
    return mutateDiagramTree(async () => {
      const directory = await existingDiagramFolder(message.boardOnly);
      const entry = await locateDiagramEntry(directory, segments);
      await protectPackFolder(entry);
      const { name, problem } = rules.renamedEntryName(entry.name, message.name, entry.type);
      if (problem) throw new DiagramFileError(problem, "invalid");
      if (name === entry.name) return relocatedTreeEntry(directory, entry.type, entry.path);
      await requireFreeDiagramName(entry.parent, entry.parentPath, name, entry.name);
      return relocateDiagramEntry(directory, entry, entry.parent, entry.parentPath, name);
    });
  }

  function moveDiagramEntry(message) {
    const rules = diagramTreeRules();
    const segments = diagramTreeSegments(message.path);
    const folderSegments = diagramTreeSegments(message.folder, true);
    return mutateDiagramTree(async () => {
      const directory = await existingDiagramFolder(message.boardOnly);
      const entry = await locateDiagramEntry(directory, segments);
      await protectPackFolder(entry);
      const target = folderSegments.length > 0
        ? await locateDiagramEntry(directory, folderSegments)
        : { handle: directory, path: "", type: "folder" };
      if (target.type !== "folder") throw new DiagramFileError(`${target.path} is not a folder.`, "invalid");
      if (entry.type === "folder" && rules.isWithinTreePath(target.path, entry.path)) {
        throw new DiagramFileError(`${entry.name} cannot move into itself.`, "invalid");
      }
      if (rules.nameKey(target.path) === rules.nameKey(entry.parentPath)) {
        return relocatedTreeEntry(directory, entry.type, entry.path);
      }
      const height = entry.type === "folder" ? await diagramSubtreeHeight(entry.handle) : 0;
      if (folderSegments.length + 1 + height > rules.TREE_DEPTH_LIMIT) {
        throw new DiagramFileError(
          `Moving ${entry.name} there would nest diagrams more than ${rules.TREE_DEPTH_LIMIT} levels deep.`, "invalid");
      }
      await requireFreeDiagramName(target.handle, target.path, entry.name);
      return relocateDiagramEntry(directory, entry, target.handle, target.path, entry.name);
    });
  }

  /** Walks everything below a folder, refusing a delete that would remove anything LedgerBoard does not manage. */
  async function surveyDiagramFolder(entry) {
    const rules = diagramTreeRules();
    let survey;
    try {
      survey = await rules.surveyTreeFolder(entry.path, entry.handle, async (folder) => {
        const children = [];
        for await (const child of folder.values()) children.push({ name: child.name, kind: child.kind, ref: child });
        return children;
      });
    } catch (error) {
      throw new DiagramFileError(
        `LedgerBoard could not check everything in ${entry.path}, so nothing was deleted. ${errorMessage(error)}`,
        diagramFailureCode(error));
    }
    const problem = rules.folderDeleteProblem(entry.path, survey);
    if (problem) throw new DiagramFileError(problem, "unmanaged");
    return survey;
  }

  /**
   * Removes a diagram or folder permanently; browsers have no trash, so the UI
   * confirms first. A folder is removed only when everything inside it is a
   * diagram or a folder, checked twice, and then one entry at a time without
   * recursion, so nothing that was not just checked can be removed.
   */
  function deleteDiagramEntry(message) {
    const segments = diagramTreeSegments(message.path);
    return mutateDiagramTree(async () => {
      const entry = await locateDiagramEntry(await existingDiagramFolder(message.boardOnly), segments);
      await protectPackFolder(entry);
      const items = [entry];
      if (entry.type === "folder") {
        const checked = await surveyDiagramFolder(entry);
        const survey = await surveyDiagramFolder(entry);
        if (survey.signature !== checked.signature) {
          throw new DiagramFileError(
            `${entry.path} changed while it was being deleted, so nothing was deleted. Refresh the list and try again.`, "stale");
        }
        items.unshift(...deepestFirst([...survey.files, ...survey.folders]));
      }
      const { removed, failed, error } = await removeDiagramEntries(items);
      for (const item of items.slice(0, removed)) retireDiagramTree(item.path);
      if (!error) return {};
      if (removed === 0) {
        throw new DiagramFileError(`${entry.path} could not be deleted, so nothing was removed. ${errorMessage(error)}`,
          diagramFailureCode(error));
      }
      throw new DiagramFileError(`Only part of ${entry.path} was deleted because ${failed.path} could not be removed. `
        + `Refresh the list to see what is left. ${errorMessage(error)}`, "error");
    });
  }

  async function diagramRequest(message) {
    if (projectResumeWork && /^(diagramList|diagramLinks|diagramTree|diagramRoute|diagramPack)/.test(message.type)) await projectResumeWork;
    switch (message.type) {
      case "diagramRoute": {
        const owner = await findDiagramProject(message.id, projectRecord);
        if (!owner || owner.id === projectRecord?.id) return { ok: true, changed: false };
        await projectOpen({ local: true, id: owner.id });
        return { ok: true, changed: true };
      }
      case "diagramChooseFolder": {
        if (!canChooseDirectories()) return { ok: false, message: "This browser cannot browse local folders. Open a diagram file instead." };
        await selectBoard();
        return { ok: true, ...(pendingComputerFolder ? { question: true } : {}) };
      }
      case "diagramList":
        return { ok: true, ...await listDiagramFolder(message.boardOnly) };
      case "diagramLinks":
      case "diagramTree":
        return { ok: true, ...await readDiagramTree(message.boardOnly) };
      case "diagramPackList":
        return { ok: true, ...await listPacks(message.boardOnly) };
      case "diagramPackRead":
        return { ok: true, file: await readPack(message.boardOnly, message.name) };
      case "diagramPackWrite":
        return { ok: true, file: await writePack(message) };
      case "diagramPackDelete":
        return { ok: true, ...await deletePack(message) };
      case "diagramPackOpen":
        return openPack();
      case "diagramRead": {
        await diagramTreeIdle();
        const handle = requireDiagramHandle(message.fileId, "This diagram file was not opened in this tab.");
        return { ok: true, file: { fileId: message.fileId, name: handle.name, source: await readDiagramHandle(handle) } };
      }
      case "diagramCreate":
        return { ok: true, file: await (message.path === undefined ? createGalleryDiagram(message) : createTreeDiagram(message)) };
      case "diagramNewFolder":
        return { ok: true, ...await newDiagramFolder(message) };
      case "diagramRename":
        return { ok: true, ...await renameDiagramEntry(message) };
      case "diagramMove":
        return { ok: true, ...await moveDiagramEntry(message) };
      case "diagramDelete":
        return { ok: true, ...await deleteDiagramEntry(message) };
      case "diagramOpen": {
        if (typeof window.showOpenFilePicker !== "function" || !window.isSecureContext) return { ok: false, code: "unsupported" };
        const [handle] = await window.showOpenFilePicker({ multiple: false, types: DIAGRAM_TYPES });
        if (!handle) return { ok: false, cancelled: true };
        return { ok: true, file: { fileId: registerDiagramHandle(handle), name: handle.name, source: await readDiagramHandle(handle) } };
      }
      case "diagramSave": {
        await diagramTreeIdle();
        const handle = requireDiagramHandle(message.fileId, "This diagram is no longer linked to a file. Use Save as.");
        if (typeof message.expectedSource !== "string") throw new DiagramFileError("No diagram save base was supplied.", "error");
        const record = projectRecord;
        const path = diagramTreePaths.get(message.fileId);
        let file;
        let renames;
        if (record && path) {
          assertDiagramSource(message.source);
          const store = getProjectStore();
          const saved = await store.saveDiagram(record.id, `diagrams/${path}`, message.source, message.expectedSource);
          if (!saved) throw new DiagramFileError(`${handle.name} changed outside LedgerBoard. Nothing was overwritten.`, "stale");
          if (await store.read(record.id, `diagrams/${path}`) !== saved.source) {
            throw new DiagramFileError(`${handle.name} changed outside LedgerBoard. Nothing was overwritten.`, "stale");
          }
          file = { fileId: message.fileId, name: handle.name, source: saved.source };
          if (Object.keys(saved.renames).length) renames = saved.renames;
        } else file = await saveDiagramHandle(handle, message.source, message.expectedSource);
        if (record && path) await getProjectStore().pending(record.id, null, { diagram: { path: `diagrams/${path}`, source: message.source } }, pendingOwner);
        return { ok: true, file, ...(renames ? { renames } : {}) };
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

  let diagramDriveSession;

  function diagramDriveHost() {
    if (window.LedgerBoardDiagramDriveHost) return window.LedgerBoardDiagramDriveHost;
    window.LedgerBoardDiagramAssets.load();
    if (window.LedgerBoardDiagramDriveHost) return window.LedgerBoardDiagramDriveHost;
    if (!diagramDriveSession && window.LedgerBoardDiagram?.createDiagramDriveHost && window.LedgerBoardDiagramDriveAuth) {
      diagramDriveSession = window.LedgerBoardDiagram.createDiagramDriveHost(window.LedgerBoardDiagramDriveAuth.createDiagramDriveBroker());
    }
    return diagramDriveSession;
  }

  async function handleDiagramMessage(message) {
    let result;
    try {
      result = await diagramRequest(message);
    } catch (error) {
      result = error instanceof DOMException && error.name === "AbortError"
        ? { ok: false, cancelled: true }
        : { ok: false, code: diagramFailureCode(error), message: errorMessage(error) };
    }
    dispatch({ type: "diagramResult", requestId: message.requestId, ...result });
  }

  function snapshotPendingProject(message) {
    if (!projectRecord || message.projectId !== projectRecord.id || !message.bundle) return false;
    return getProjectStore().pendingNow(projectRecord.id, { ...message.bundle, ...(pendingOwner ? { owner: pendingOwner } : {}) });
  }

  async function handleMessage(message) {
    if (projectResumeSelection && ["projectEnsure", "newBoard"].includes(message.type)) await projectResumeSelection;
    if (message.type === "boardQuestions" && !projectRecord && directoryHandle) {
      await rememberFolderQuestions(directoryHandle, Array.isArray(message.questions) ? message.questions : []);
      return;
    }
    if (message.type === "projectDiagram") {
      await projectDiagram(message.title);
      return;
    }
    if (["projectEnsure", "projectRename", "projectConnect", "projectComputer", "folderStart", "projectFolders", "projectSummary", "projectCancel", "projectRetry", "projectFlush", "projectCheck", "projectCurrent", "projectConflicts", "projectResolve", "projectRestore", "projectDismissDeletions", "projectList", "projectDetails", "projectOpen", "projectOpenCancel", "projectRemove", "projectDisconnect", "projectGithubConnect", "projectGithubStatus", "projectGithubRepositories", "projectGithubBranches", "projectGithubProjects"].includes(message.type)) {
      try {
        let result = {};
        if (message.type === "projectEnsure") {
          if (message.kind === "board" && diagramDirectory && !directoryHandle && !projectRecord) {
            await initializeComputerBoard(diagramDirectory);
            result = { project: null };
          } else {
            const record = await ensureProject(message.kind || "diagram");
            if (message.diagram && typeof message.diagram.source === "string") {
              const extension = /\.ledger\.json$/i.test(message.diagram.name || "") ? ".ledger.json" : ".ledgerdraw";
              const title = message.diagram.name?.replace(/\.(?:ledgerdraw|ledger\.json)$/i, "") || "Untitled diagram";
              const path = window.LedgerBoardProjectStorage.diagramPath(title, extension, new Set((await getProjectStore().entries(record.id)).map((file) => file.path)));
              await getProjectStore().write(record.id, path, message.diagram.source);
              if (!record.name && !record.diagramTitle && title !== "Untitled diagram") {
                const next = await getProjectStore().update(record.id, { diagramTitle: title });
                if (projectRecord?.id === record.id) { projectRecord = next; reportProject(); }
              }
            }
            result = { project: publicProject(projectRecord?.id === record.id ? projectRecord : record) };
          }
        }
        if (message.type === "projectRename") result = { project: await projectRename(message.name) };
        if (message.type === "projectConnect") result = { project: await projectConnect(message) };
        if (message.type === "projectGithubConnect") result = { login: (await projectGithubConnect(message)).login };
        if (message.type === "projectGithubStatus") result = { login: (await projectGithubStatus())?.login || null };
        if (message.type === "projectGithubRepositories") result = await projectGithubRepositories();
        if (message.type === "projectGithubBranches") result = { branches: await projectGithub().branches(message.repository) };
        if (message.type === "projectGithubProjects") result = await projectGithubProjects(message);
        if (message.type === "projectComputer") result = await projectComputer(message);
        if (message.type === "folderStart") { await startComputerFolder(); result = {}; }
        if (message.type === "projectFolders") {
          const auth = projectAuthHost("Files.ReadWrite");
          if (!projectConnection("Files.ReadWrite").signed) {
            await auth.connect({ clientId: "803d089f-40cb-4624-a7a7-0aa57ae720db", tenant: "common" });
            projectConnection("Files.ReadWrite").signed = true;
          }
          const folders = window.LedgerBoardProjectStorage.sortFolders(await projectProvider.directory(message.path || []));
          const local = await getProjectStore().list();
          result = { folders: folders.map((folder) => ({ ...folder, project: local.some((record) => window.LedgerBoardProjectStorage.sameRemote(record.remote, { root: "drive", path: folder.path, id: folder.id })) })) };
        }
        if (message.type === "projectSummary") result = await projectSummary();
        if (message.type === "projectList") result = await projectList(message);
        if (message.type === "projectDetails") result = await projectDetails(message.item);
        if (message.type === "projectOpen") result = await startProjectOpen(message.item, message.opening);
        if (message.type === "projectOpenCancel") { projectOpenings.get(message.opening)?.abort(); result = { ok: true }; }
        if (message.type === "projectRemove") result = await projectRemove(message);
        if (message.type === "projectDisconnect") result = await projectDisconnect();
        if (message.type === "projectCancel") {
          projectPlaceAttempt++;
          if (message.place === "github") projectGithubAuth?.cancel?.();
          else projectAuth?.cancel();
          result = { ok: true };
        }
        if (message.type === "projectRetry") {
          if (message.place === "github") {
            if (!projectGithubSigned) result = { login: (await projectGithubConnect({ ...message, retry: true })).login };
          } else if (projectAuth) {
            projectAuth.cancel();
            result = { project: await projectConnect({ ...message, retry: true }) };
          } else result = { project: await projectConnect(message) };
        }
        if (message.type === "projectFlush" && projectRecord?.place === "github") {
          await projectSyncHost().flush(projectRecord.id);
        } else if (message.type === "projectFlush" && projectRecord) {
          const values = await getProjectStore().conflicts(projectRecord.id);
          if (Object.values(values).some((value) => !window.LedgerBoardModel.fieldQuestion(value))) result = { conflicts: values };
          else {
            projectSyncHost().clearConflict(projectRecord.id);
            await projectSyncHost().check(projectRecord.id, { force: true });
            void projectSyncHost().flush(projectRecord.id);
          }
        }
        if (message.type === "projectCheck" && projectRecord) await projectSyncHost().check(projectRecord.id, { force: Boolean(message.force) });
        if (message.type === "projectCurrent" && projectRecord) {
          const record = (await getProjectStore().list(projectRecord.id))[0];
          result = { bundle: (await readBundle())?.bundle, version: record?.version ?? 0 };
        }
        if (message.type === "projectConflicts" && projectRecord) {
          const conflicts = await getProjectStore().conflicts(projectRecord.id);
          for (const [path, value] of Object.entries(conflicts)) if (value.kind === "diagram" || value.kind === "board-deleted" || value.kind === "board-invalid") {
            conflicts[path] = { ...value, local: await getProjectStore().read(projectRecord.id, path), localChanged: await getProjectStore().stat(projectRecord.id, path) };
          }
          result = { conflicts };
        }
        if (message.type === "projectResolve" && projectRecord) await projectSyncHost().resolve(projectRecord.id, message.path, message.choice, { bundle: message.bundle, ids: message.ids });
        if (message.type === "projectRestore" && projectRecord) await projectSyncHost().restore(projectRecord.id, message.paths);
        if (message.type === "projectDismissDeletions" && projectRecord) await projectSyncHost().dismiss(projectRecord.id, message.paths);
        dispatch({ type: "diagramResult", requestId: message.requestId, ok: true, ...result });
      } catch (error) {
        dispatch({ type: "diagramResult", requestId: message.requestId, ok: false, code: error?.code || "error", message: errorMessage(error),
          ...(error?.detail ? { detail: error.detail } : {}), ...(error?.suggested ? { suggested: error.suggested } : {}) });
      }
      return;
    }
    if (message.type === "boardCloudOpen") {
      connectionAttempt += 1;
      try {
        const bundle = message.bundle;
        window.LedgerBoardModel.validateBundleSources(bundle?.boardSource, bundle?.configSource, bundle?.historySource);
        await importBoardFiles({
          name: `${message.provider || "Cloud"} board`,
          files: Object.values(FILES).map((path) => [path, storage.bundleSource(bundle, path)]),
        });
        dispatch({ type: "diagramResult", requestId: message.requestId, ok: true });
      } catch (error) {
        dispatch({ type: "diagramResult", requestId: message.requestId, ok: false, message: errorMessage(error) });
      }
      return;
    }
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
    if (CONNECTION_MESSAGES.has(message.type)) connectionAttempt += 1;
    switch (message.type) {
      case "ready": {
        const navigation = window.LedgerBoardDiagramAssets?.navigation?.(true);
        if (navigation?.sampleRoute()) {
          setSampleMode(true);
          await reportDirectoryState({ refresh: false });
        } else {
          if (!projectResumeWork) projectResumeWork = (async () => {
            try {
              projectResumeSelection = resumeProject();
              if (!await projectResumeSelection) await resumeRememberedBoard();
            } finally {
              projectResumeSelection = null;
              projectResumeWork = null;
            }
          })();
          await projectResumeWork;
        }
        return;
      }
      case "resume":
        setSampleMode(false);
        if (!projectResumeWork) projectResumeWork = (async () => {
          try {
            projectResumeSelection = resumeProject();
            if (!await projectResumeSelection) await resumeRememberedBoard();
          } finally {
            projectResumeSelection = null;
            projectResumeWork = null;
          }
        })();
        await projectResumeWork;
        return;
      case "sampleMode":
        setSampleMode(message.active);
        return;
      case "selectBoard":
        await selectBoard();
        return;
      case "openSavedBoard":
        await openRememberedBoard();
        return;
      case "newBoard":
        await startNewBoard();
        dispatch({ type: "boardOpened" });
        return;
      case "saveDraftToFolder":
        await saveDraftToFolder(message.bundle);
        return;
      case "connectGoogleDrive":
        await connectGoogleDrive(message.config);
        return;
      case "disconnectBoard":
        if (message.discardRecovery) pendingSaveRecovery = null;
        await disconnectBoard();
        return;
      case "importBoardFiles":
        await importBoardFiles(message);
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
        if (lastBoardDirectory && !directoryHandle) await load(lastBoardDirectory, null, true);
        else await load();
        return;
      case "normalize":
        await normalize();
        return;
      case "projectSave": {
        if (!projectRecord || projectRecord.kind !== "board") throw new Error("This project is no longer open.");
        const operation = beginSaveOperation(message.requestId);
        const planned = await projectSyncHost().save(projectRecord.id, { ...message.request, owner: pendingOwner || message.request.owner });
        if (!isCurrentSaveOperation(operation)) return;
        if (Number.isInteger(planned?.version)) projectRecord.version = planned.version;
        if (planned?.bundle?.configSource) {
          const name = projectBoardName(planned.bundle.configSource, projectRecord.name, projectRecord.importedTitle);
          if (name !== projectRecord.name) {
            projectRecord = await getProjectStore().update(projectRecord.id, { name });
            setProjectFolder(projectRecord);
            reportProject();
          }
        }
        dispatch({ type: "saveResult", requestId: message.requestId, result: {
          ...planned?.bundle, events: planned?.events || [], conflicts: planned?.conflicts || [], changes: planned?.changes || [],
          version: planned?.version ?? 0, ...(planned?.renames ? { renames: planned.renames } : {}), semantic: true,
          storageMode: currentStorageMode(), needsExport: !projectStore.persistent, storage: storageDescriptor(),
        } });
        finishSaveOperation(message.requestId);
        return;
      }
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

  async function connectGoogleDrive(config) {
    if (!googleDrive) throw new Error("The Google Drive connector is unavailable in this build.");
    const attempt = connectionAttempt;
    if (providerAdapter
        && providerAdapter.descriptor.adapterId !== googleDrive.ADAPTER_ID) {
      await disconnectProviderAdapter();
      if (attempt !== connectionAttempt) return;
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
    if (attempt !== connectionAttempt) {
      await discardStaleProvider(adapter);
      return;
    }
    try {
      await adapter.connect(config);
      if (attempt !== connectionAttempt) {
        await discardStaleProvider(adapter);
        return;
      }
      let snapshot;
      try {
        snapshot = await adapter.open();
      } catch (error) {
        if (attempt !== connectionAttempt) {
          await discardStaleProvider(adapter);
          return;
        }
        if (!(error instanceof storage.MissingBundleFileError) || !config?.create) throw error;
        await adapter.create();
        if (attempt !== connectionAttempt) {
          await discardStaleProvider(adapter);
          return;
        }
        snapshot = await adapter.open();
      }
      if (attempt !== connectionAttempt) {
        await discardStaleProvider(adapter);
        return;
      }
      window.LedgerBoardModel.validateBundleSources(
        snapshot.boardSource,
        snapshot.configSource,
        snapshot.historySource,
      );
    } catch (error) {
      if (attempt !== connectionAttempt) {
        await discardStaleProvider(adapter);
        return;
      }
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
    if (reconnecting) {
      dispatch({
        type: "googleDriveState",
        connected: true,
        message: "Google Drive was reconnected. Local edits and recovery state were preserved.",
      });
    } else {
      stagedSave = null;
      stagedRecovery = null;
      if (!await load(undefined, attempt)) return;
      draftBundle = null;
    }
    if (attempt !== connectionAttempt) return;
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
      if (message.type === "projectSnapshot") return snapshotPendingProject(message);
      const attempt = CONNECTION_MESSAGES.has(message.type) || message.type === "ready"
        ? connectionAttempt + (message.type === "ready" ? 0 : 1)
        : null;
      void handleMessage(message).catch(async (error) => {
        if (attempt !== null && attempt !== connectionAttempt) return;
        const saveFailure = ["save", "stageSave", "confirmSave", "retrySave", "projectSave"].includes(message.type);
        if (saveFailure
            && message.requestId
            && activeSaveOperation?.requestId !== message.requestId) {
          return;
        }
        const openingDirectory = ["selectBoard", "openSavedBoard", "ready", "resume"].includes(message.type);
        if (message.type === "saveDraftToFolder") {
          dispatch({ type: "draftFolderError", message: draftPickerError(error) });
          return;
        }
        if (openingDirectory && error?.folderFiles) {
          normalizationDirectory = null;
          dispatch({
            type: "folderRecovery",
            files: error.folderFiles,
            folderName: error.folderName,
            ...(message.type === "ready" ? { startup: true } : {}),
          });
          await reportDirectoryState();
          return;
        }
        if (["selectBoard", "openSavedBoard"].includes(message.type) && message.entryAction
            && (["NotAllowedError", "SecurityError"].includes(error?.name) || error?.code === "permission")) {
          dispatch({ type: "entryRecovery", kind: "folder", code: error.code || error.name });
          await reportDirectoryState();
          return;
        }
        if (["selectBoard", "openSavedBoard"].includes(message.type)
            && (["NotAllowedError", "SecurityError"].includes(error?.name) || error?.code === "permission")
            && !directoryHandle && projectRecord?.kind !== "board") {
          await reportDirectoryState({ message: "Folder access was not granted. Open the previous board or choose another folder to try again.", failed: true });
          return;
        }
        if (error instanceof DOMException && error.name === "AbortError") {
          if (openingDirectory) {
            await reportDirectoryState({
              message: "The folder was not opened. Choose a board folder or retry the previous board when ready. No files were changed.",
              failed: true,
            });
          }
          return;
        }
        if (openingDirectory && error instanceof DOMException && error.name === "NotAllowedError") {
          error = Object.assign(new Error("Folder access was not granted. Open the previous board or choose another folder to try again."), { code: "permission" });
        }
        if (saveFailure) finishSaveOperation(message.requestId);
        if (saveFailure && error?.recovery && (projectRecord || !storage.canReconcileSave(error))) {
          stagedRecovery = error.recovery;
          pendingSaveRecovery = {
            provider: providerAdapter,
            directory: directoryHandle,
            recovery: error.recovery,
          };
        }
        const providerId = providerAdapter?.descriptor?.adapterId || "";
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
            code: error?.code || (error?.name === "NotFoundError" ? "folder-not-found" : null),
            operation: message.type === "newBoard" ? "new-board" : null,
            filesAgain: message.type === "importBoardFiles",
            fileName: window.LedgerBoardModel.bundleFile(error?.fileName),
            folderName: error?.folderName || null,
            line: errorLine(error),
            ticketId: error?.ticketId || null,
            reference: error?.reference || null,
            field: error?.field || null,
            boardSource: error?.boardSource || null,
            configSource: error?.configSource || null,
            historySource: error?.historySource || null,
            canNormalize: Boolean(error && typeof error === "object" && error.canNormalize),
          };
        dispatch({
          type: saveFailure
            ? "saveError"
            : googleDriveFailure ? "googleDriveError" : "loadError",
          ...failure,
          ...(saveFailure && message.requestId ? { requestId: message.requestId } : {}),
          ...(message.type === "ready" ? { startup: true } : {}),
        });
        if (openingDirectory) await reportDirectoryState({ message: errorMessage(error), failed: true });
      }).finally(() => {
        if (message.type === "ready") dispatch({ type: "entryReady", opening: false });
      });
    },
  };

  window.acquireVsCodeApi = () => api;
})();
