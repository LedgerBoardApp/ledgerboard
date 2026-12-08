(function initializeStandaloneHost() {
  "use strict";

  if (typeof window.acquireVsCodeApi === "function") return;

  const FILES = {
    board: "BOARD.md",
    config: "KANBAN-CONFIG.md",
    history: "KANBAN-HISTORY.md",
  };
  const DIRECTORY_DATABASE = "ledgerboard-standalone";
  const DIRECTORY_STORE = "directory";
  const DIRECTORY_KEY = "selected-directory";
  let directoryHandle = null;
  let rememberedHandle = null;
  let viewState = null;

  function dispatch(data) {
    window.dispatchEvent(new MessageEvent("message", { data }));
  }

  function errorMessage(error) {
    return error instanceof Error ? error.message : String(error);
  }

  function canRememberDirectories() {
    return Boolean(window.indexedDB);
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
    let canPersist = canRememberDirectories();
    if (refresh && canPersist) {
      try {
        const saved = await readRememberedDirectory();
        rememberedHandle = saved?.handle ?? null;
      } catch {
        canPersist = false;
        rememberedHandle = null;
        message ||= "This browser could not read a remembered folder handle.";
      }
    }
    const permission = rememberedHandle
      ? await directoryPermission(rememberedHandle)
      : "unavailable";
    dispatch({
      type: "directoryState",
      canChoose: typeof window.showDirectoryPicker === "function",
      canPersist,
      hasSavedBoard: Boolean(rememberedHandle),
      folderName: rememberedHandle?.name || "",
      permission,
      message,
    });
  }

  async function requiredFileHandle(directory, fileName) {
    try {
      return await directory.getFileHandle(fileName);
    } catch (error) {
      if (error instanceof DOMException && error.name === "NotFoundError") {
        throw new Error(`${fileName} is missing from the selected folder.`);
      }
      throw error;
    }
  }

  async function readText(handle) {
    return (await handle.getFile()).text();
  }

  async function readBundle(directory = directoryHandle) {
    if (!directory) {
      throw new Error("Choose a board folder before loading files.");
    }
    const [boardHandle, configHandle, historyHandle] = await Promise.all([
      requiredFileHandle(directory, FILES.board),
      requiredFileHandle(directory, FILES.config),
      requiredFileHandle(directory, FILES.history),
    ]);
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
      },
    };
  }

  async function load(directory = directoryHandle) {
    const loaded = await readBundle(directory);
    directoryHandle = directory;
    window.LedgerBoardModel.validateBundleSources(
      loaded.bundle.boardSource,
      loaded.bundle.configSource,
      loaded.bundle.historySource,
    );
    dispatch({ type: "load", bundle: loaded.bundle });
  }

  async function selectBoard() {
    if (typeof window.showDirectoryPicker !== "function") {
      throw new Error(
        "This browser cannot open local folders. Use a current offline installation of Chrome or Edge.",
      );
    }
    const selected = await window.showDirectoryPicker({ mode: "readwrite" });
    await load(selected);
    await rememberLoadedDirectory();
  }

  async function rememberLoadedDirectory() {
    if (!canRememberDirectories()) {
      await reportDirectoryState({
        message: "The folder is open, but this browser cannot remember it for another visit.",
      });
      return;
    }
    try {
      await rememberDirectory(directoryHandle);
      await reportDirectoryState();
    } catch {
      rememberedHandle = null;
      await reportDirectoryState({
        message: "The folder is open, but the browser could not remember it. It remains usable for this session.",
      });
    }
  }

  async function openRememberedBoard() {
    if (!rememberedHandle) {
      throw new Error("No previous board folder is available. Choose a folder again.");
    }
    let permission = await directoryPermission(rememberedHandle);
    if (["prompt", "denied", "unknown"].includes(permission)
        && typeof rememberedHandle.requestPermission === "function") {
      permission = await rememberedHandle.requestPermission({ mode: "readwrite" });
    }
    if (permission === "denied") {
      throw new Error("Folder access is blocked. Choose the folder again to review browser permission.");
    }
    if (permission !== "granted" && permission !== "unknown") {
      throw new Error("Folder permission is unavailable. Reauthorize the folder from a supported browser.");
    }
    await load(rememberedHandle);
    await reportDirectoryState();
  }

  async function disconnectBoard() {
    await forgetDirectory();
    dispatch({ type: "disconnected" });
    await reportDirectoryState({
      message: "The remembered folder was disconnected. LedgerBoard did not delete its files.",
    });
  }

  async function writeText(handle, content) {
    const writable = await handle.createWritable();
    await writable.write(content);
    await writable.close();
  }

  async function save(request) {
    if (!request || !request.base) {
      throw new Error("LedgerBoard received an empty save request.");
    }

    const current = await readBundle();
    const model = window.LedgerBoardModel;
    const { bundle, handles } = current;
    if (request.saveBoard && bundle.boardSource !== request.base.boardSource) {
      throw new Error(`${FILES.board} changed outside LedgerBoard. Reload before saving.`);
    }
    if (request.saveConfig && bundle.configSource !== request.base.configSource) {
      throw new Error(`${FILES.config} changed outside LedgerBoard. Reload before saving.`);
    }

    const nextBoardSource = request.saveBoard ? request.nextBoardSource : bundle.boardSource;
    const nextConfigSource = request.saveConfig ? request.nextConfigSource : bundle.configSource;
    const events = request.saveBoard
      ? model.diffBoardEvents(
        model.parseBoard(bundle.boardSource),
        model.parseBoard(nextBoardSource),
        new Date().toISOString(),
        request.duplicateSources,
      )
      : [];
    if (events.length > 0 && bundle.historySource !== request.base.historySource) {
      throw new Error(`${FILES.history} changed outside LedgerBoard. Reload before saving.`);
    }
    const nextHistorySource = model.appendHistory(bundle.historySource, events);
    model.validateBundleSources(nextBoardSource, nextConfigSource, nextHistorySource);

    const writes = [];
    if (request.saveBoard) writes.push(writeText(handles.boardHandle, nextBoardSource));
    if (request.saveConfig) writes.push(writeText(handles.configHandle, nextConfigSource));
    if (events.length > 0) writes.push(writeText(handles.historyHandle, nextHistorySource));
    await Promise.all(writes);

    return {
      boardSource: nextBoardSource,
      configSource: nextConfigSource,
      historySource: nextHistorySource,
      events,
    };
  }

  async function normalize() {
    const current = await readBundle();
    const normalized = window.LedgerBoardModel.normalizeBoardSource(current.bundle.boardSource);
    if (normalized.changed) {
      await writeText(current.handles.boardHandle, normalized.source);
    }
    await load();
    await rememberLoadedDirectory();
  }

  async function handleMessage(message) {
    switch (message.type) {
      case "ready":
        await reportDirectoryState({ refresh: true });
        return;
      case "selectBoard":
        await selectBoard();
        return;
      case "openSavedBoard":
        await openRememberedBoard();
        return;
      case "disconnectBoard":
        await disconnectBoard();
        return;
      case "reload":
        await load();
        return;
      case "normalize":
        await normalize();
        return;
      case "save":
        dispatch({ type: "saveResult", result: await save(message.request) });
        return;
    }
  }

  const api = {
    mode: "standalone",
    getState: () => viewState,
    setState: (nextState) => {
      viewState = nextState;
    },
    postMessage: (message) => {
      void handleMessage(message).catch((error) => {
        if (error instanceof DOMException && error.name === "AbortError") return;
        const saveFailure = message.type === "save";
        dispatch({
          type: saveFailure ? "saveError" : "loadError",
          message: errorMessage(error),
          canNormalize: Boolean(error && typeof error === "object" && error.canNormalize),
        });
      });
    },
  };

  window.acquireVsCodeApi = () => api;
})();
