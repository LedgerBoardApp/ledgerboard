/**
 * Browser-side VS Code API stub for the webview harness.
 *
 * Loads before `board-model.js` and `app.js`, so the app sees a working
 * `acquireVsCodeApi()`. All bundle state lives in this page, which keeps every
 * spec isolated. `window.ledgerboardHarness` lets specs drive host-side events
 * such as external file changes and load failures.
 */
(function initializeWebviewHarness() {
  "use strict";

  const element = document.getElementById("harnessBundle");
  const initial = JSON.parse(element ? element.textContent : "{}");
  const state = { ...initial };
  const posted = [];
  let reviewedSave = null;
  let operationNumber = 0;
  let holdStageResponses = false;
  let holdSaveResponses = false;
  let holdExternalReloads = false;
  let snapshotExternalReloads = false;
  const heldExternalReloads = [];
  const queuedStageFailures = [];
  const heldStageResponses = [];
  const heldSaveResponses = [];
  const storage = {
    adapterId: "vscode-workspace",
    capabilities: {
      directoryPersistence: true,
      externalChangeDetection: true,
      revisions: false,
      offlineQueueing: false,
      deletion: false,
      multiFileTransactions: false,
      conditionalWrite: false,
    },
  };

  function dispatch(data) {
    window.dispatchEvent(new MessageEvent("message", { data }));
  }

  function validateState() {
    return window.LedgerBoardModel.validateBundleSources(
      state.boardSource,
      state.configSource,
      state.historySource,
    );
  }

  function externalFailure(error, fileNames) {
    return {
      type: "externalChange",
      status: "invalid",
      fileName: fileNames[0],
      fileNames,
      message: error.message,
      line: typeof error.line === "number" ? error.line : null,
      canNormalize: Boolean(error.canNormalize),
      bundle: { boardSource: state.boardSource, configSource: state.configSource, historySource: state.historySource },
    };
  }

  // Mirrors the extension host's external-change monitor: the host reports a
  // settled write once, after validating it, and never posts a half-written
  // bundle to the webview.
  function externalWrite(sources, fileNames = Object.keys(sources).map((key) => ({
    boardSource: "BOARD.md",
    configSource: "KANBAN-CONFIG.md",
    historySource: "KANBAN-HISTORY.md",
  })[key])) {
    Object.assign(state, sources);
    try {
      validateState();
      dispatch({ type: "externalChange", status: "valid", fileName: fileNames[0], fileNames,
        bundle: { boardSource: state.boardSource, configSource: state.configSource, historySource: state.historySource } });
    } catch (error) {
      dispatch(externalFailure(error, fileNames));
    }
  }

  function load({ external = false, fileNames = [], sources = state } = {}) {
    // The extension host validates before posting, and reports a load error
    // with a normalization hint when the bundle is unusable. An external
    // refresh reports the failure as an invalid external change instead, so
    // the last valid board stays on screen. Mirror that here so specs
    // exercise the same webview code paths.
    try {
      const validation = window.LedgerBoardModel.validateBundleSources(
        sources.boardSource,
        sources.configSource,
        sources.historySource,
      );
      dispatch({
        type: "load",
        bundle: {
          ...sources,
          storage,
          bundleVersion: validation.bundleVersion,
          declaredBundleVersion: validation.declaredBundleVersion,
          requiresMigration: validation.requiresMigration,
          warnings: validation.warnings,
        },
      });
    } catch (error) {
      if (external) {
        dispatch(externalFailure(error, fileNames));
        return;
      }
      dispatch({
        type: "loadError",
        message: error.message,
        canNormalize: Boolean(error.canNormalize),
      });
    }
  }

  function stageSave(request) {
    const model = window.LedgerBoardModel;
    if (!request || !request.base) {
      throw new Error("The harness received an empty save request.");
    }
    const current = {
        boardSource: state.boardSource,
        configSource: state.configSource,
        historySource: state.historySource,
    };
    const plan = request.merge
      ? model.planBundleMergeSave({ request, current, at: "2026-04-03T12:00:00.000Z" })
      : model.planBundleSave({ ...request, current: request.base, at: "2026-04-03T12:00:00.000Z" });
    reviewedSave = {
      operationId: `harness-save-${++operationNumber}`,
      base: request.base,
      current,
      next: plan.bundle,
      events: plan.events,
      changedFiles: window.LedgerBoardStorage.BUNDLE_FILES.filter((name) =>
        window.LedgerBoardStorage.bundleSource(current, name)
        !== window.LedgerBoardStorage.bundleSource(plan.bundle, name)),
      eventTimestamp: "2026-04-03T12:00:00.000Z",
      ...(plan.semantic ? { conflicts: plan.conflicts, changes: plan.changes, safeChanges: plan.safeChanges, semantic: true } : {}),
    };
    return reviewedSave;
  }

  async function saveReviewed(operationId) {
    const stage = reviewedSave;
    if (!stage || stage.operationId !== operationId) throw new Error("Review is no longer available.");
    if (!stage.semantic && stage.base.historySource !== stage.current.historySource) throw new Error("History changed.");
    const contract = window.LedgerBoardStorage;
    await contract.commitReviewedBundle({
      adapterId: storage.adapterId,
      capabilities: storage.capabilities,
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
      read: async () => ({ ...state }),
      writeFile: async (name, value) => {
        if (name === "BOARD.md") state.boardSource = value;
        if (name === "KANBAN-CONFIG.md") state.configSource = value;
        if (name === "KANBAN-HISTORY.md") state.historySource = value;
      },
    });
    reviewedSave = null;
    return { ...state, events: stage.events };
  }

  // Diagram files mirror the extension host's DiagramFileStore: a save re-reads
  // the file and refuses to overwrite text that changed since it was opened.
  const diagramFiles = new Map();
  const diagramOpenQueue = [];
  const diagramExports = [];
  let diagramFileNumber = 0;
  let holdDiagramSaves = false;
  const heldDiagramSaves = [];
  let diagramOneDriveSession;

  function diagramFileId(name) {
    for (const [fileId, file] of diagramFiles) {
      if (file.name === name) return fileId;
    }
    const fileId = `harness-diagram-${++diagramFileNumber}`;
    diagramFiles.set(fileId, { name, source: "" });
    return fileId;
  }

  function handleDiagramMessage(message) {
    const reply = (result) => dispatch({ type: "diagramResult", requestId: message.requestId, ...result });
    if (message.type.startsWith("diagramOneDrive") && window.__ledgerboardDiagramOneDriveConnect) {
      if (!diagramOneDriveSession) {
        diagramOneDriveSession = window.LedgerBoardDiagramOneDrive.createOneDriveDiagramSession({
          readDiagram: window.LedgerBoardDiagram.readDiagram, connect: window.__ledgerboardDiagramOneDriveConnect,
        });
      }
      void diagramOneDriveSession.request(message).then(reply);
    } else if (message.type.startsWith("diagramOneDrive")) {
      reply({ ok: message.type === "diagramOneDriveStatus", available: false });
    } else if (message.type === "diagramList") {
      const entries = [...diagramFiles].filter(([, file]) => file.gallery)
        .map(([fileId, file]) => ({ fileId, name: file.name }));
      reply({ ok: true, entries, truncated: false });
    } else if (message.type === "diagramRead") {
      const file = diagramFiles.get(message.fileId);
      reply(file ? { ok: true, file: { ...file, fileId: message.fileId } }
        : { ok: false, code: "stale", message: "The diagram was deleted." });
    } else if (message.type === "diagramWatch") {
      reply({ ok: true });
    } else if (message.type === "diagramOpen") {
      const next = diagramOpenQueue.shift();
      if (!next) {
        reply({ ok: false, cancelled: true });
        return;
      }
      const fileId = diagramFileId(next.name);
      diagramFiles.get(fileId).source = next.source;
      reply({ ok: true, file: { fileId, name: next.name, source: next.source } });
    } else if (message.type === "diagramSave") {
      if (holdDiagramSaves) {
        heldDiagramSaves.push(message);
        return;
      }
      const file = diagramFiles.get(message.fileId);
      if (!file) {
        reply({ ok: false, code: "error", message: "This diagram is no longer linked to a file. Use Save as." });
      } else if (file.source !== message.expectedSource) {
        reply({ ok: false, code: "stale", message: `${file.name} changed outside LedgerBoard. Nothing was overwritten. Use Save as, or reopen the file.` });
      } else {
        file.source = message.source;
        reply({ ok: true, file: { fileId: message.fileId, name: file.name, source: file.source } });
      }
    } else if (message.type === "diagramSaveAs" || message.type === "diagramCreate") {
      const name = message.suggestedName ?? "new-linked.ledger.json";
      const fileId = diagramFileId(name);
      diagramFiles.get(fileId).source = message.source;
      diagramFiles.get(fileId).gallery = message.type === "diagramCreate";
      reply({ ok: true, file: { fileId, name, source: message.source } });
    } else if (message.type === "diagramExport") {
      diagramExports.push({ name: message.suggestedName, source: message.source, format: message.format });
      reply({ ok: true, file: { name: message.suggestedName } });
    }
  }

  const vscode = {
    getState: () => null,
    setState: () => undefined,
    postMessage: (message) => {
      posted.push(message);
      if (message.type.startsWith("diagramDrive") && window.LedgerBoardDiagramDriveHost) {
        const { type, source, id, otherId, requestId } = message;
        void window.LedgerBoardDiagramDriveHost.handle({ type, source, id, otherId })
          .then((result) => dispatch({ ...result, type: "diagramResult", requestId }));
        return;
      }
      if (message.type.startsWith("diagramDrive")) {
        dispatch({ type: "diagramResult", requestId: message.requestId, ok: false, available: false });
        return;
      }
      if (message.type.startsWith("diagram")) {
        handleDiagramMessage(message);
        return;
      }
      if (message.type === "ready" || message.type === "reload" || message.type === "selectBoard") {
        if (message.external && holdExternalReloads) {
          heldExternalReloads.push({
            ...message,
            sources: snapshotExternalReloads ? { ...state } : undefined,
          });
          return;
        }
        load({ external: Boolean(message.external), fileNames: message.fileNames || [] });
        return;
      }
      if (message.type === "normalize") {
        const model = window.LedgerBoardModel;
        try {
          state.boardSource = model.normalizeBoardSource(state.boardSource).source;
          load();
        } catch (error) {
          dispatch({ type: "loadError", message: error.message, canNormalize: false });
        }
        return;
      }
      if (message.type === "repair") {
        const repair = window.LedgerBoardModel.planBundleRepair(
          state.boardSource,
          state.configSource,
          state.historySource,
        );
        if (!repair.canApply) {
          const issue = repair.remainingIssues[0];
          dispatch({
            type: "loadError",
            message: issue?.diagnosis || "LedgerBoard cannot safely repair this bundle.",
            canNormalize: false,
          });
          return;
        }
        state.boardSource = repair.boardSource;
        state.configSource = repair.configSource;
        state.historySource = repair.historySource;
        load();
        return;
      }
      if (message.type === "stageSave") {
        const failure = queuedStageFailures.shift();
        if (failure) {
          dispatch({ type: "saveError", requestId: message.requestId, ...failure });
          return;
        }
        try {
          const review = stageSave(message.request);
          const response = { type: "saveReview", requestId: message.requestId, review };
          if (holdStageResponses) {
            heldStageResponses.push(response);
            return;
          }
          dispatch(response);
        } catch (error) {
          dispatch({ type: "saveError", requestId: message.requestId, message: error.message });
        }
      }
      if (message.type === "confirmSave") {
        if (holdSaveResponses) {
          heldSaveResponses.push(message);
          return;
        }
        void saveReviewed(message.operationId)
          .then((result) => dispatch({ type: "saveResult", requestId: message.requestId, result }))
          .catch((error) => dispatch({
            type: "saveError",
            requestId: message.requestId,
            ...window.LedgerBoardStorage.serializeError(error),
          }));
      }
    },
  };

  window.acquireVsCodeApi = () => vscode;

  window.ledgerboardHarness = {
    posted,
    lastPosted: (type) => posted.filter((message) => message.type === type).at(-1) ?? null,
    boardSource: () => state.boardSource,
    configSource: () => state.configSource,
    historySource: () => state.historySource,
    externalChange: (fileName) => dispatch({ type: "externalChange", fileName, status: "valid",
      bundle: { boardSource: state.boardSource, configSource: state.configSource, historySource: state.historySource } }),
    externalWrite,
    holdExternalReloads: ({ snapshot = false } = {}) => {
      holdExternalReloads = true;
      snapshotExternalReloads = snapshot;
    },
    releaseExternalReloads: () => {
      holdExternalReloads = false;
      heldExternalReloads.splice(0).forEach((message) => load({
        external: true,
        fileNames: message.fileNames || [],
        sources: message.sources,
      }));
    },
    openNewCard: () => dispatch({ type: "openNewCard" }),
    loadError: (message, canNormalize) => dispatch({ type: "loadError", message, canNormalize }),
    saveError: (failure) => dispatch(typeof failure === "string"
      ? { type: "saveError", message: failure }
      : { type: "saveError", ...failure }),
    holdStageSave: () => { holdStageResponses = true; },
    resumeStageSave: () => { holdStageResponses = false; },
    releaseStageSave: () => {
      holdStageResponses = false;
      heldStageResponses.splice(0).forEach(dispatch);
    },
    queueStageFailures: (failures) => { queuedStageFailures.push(...failures); },
    holdConfirmedSave: () => { holdSaveResponses = true; },
    releaseConfirmedSave: () => {
      holdSaveResponses = false;
      const messages = heldSaveResponses.splice(0);
      messages.forEach((message) => {
        void saveReviewed(message.operationId)
          .then((result) => dispatch({ type: "saveResult", requestId: message.requestId, result }))
          .catch((error) => dispatch({
            type: "saveError",
            requestId: message.requestId,
            ...window.LedgerBoardStorage.serializeError(error),
          }));
      });
    },
    corruptDisk: (boardSource) => { state.boardSource = boardSource; },
    replaceSources: (sources) => { Object.assign(state, sources); },
    queueDiagramOpen: (name, source) => { diagramOpenQueue.push({ name, source }); },
    addGalleryDiagram: (name, source) => diagramFiles.set(diagramFileId(name), { name, source, gallery: true }),
    diagramSource: (name) => [...diagramFiles.values()].find((file) => file.name === name)?.source ?? null,
    writeDiagramExternally: (name, source) => { diagramFiles.get(diagramFileId(name)).source = source; },
    signalDiagramChange: (name) => dispatch({ type: "diagramChanged", fileId: diagramFileId(name) }),
    holdDiagramSaves: () => { holdDiagramSaves = true; },
    heldDiagramSaveCount: () => heldDiagramSaves.length,
    releaseDiagramSaves: () => {
      holdDiagramSaves = false;
      for (const message of heldDiagramSaves.splice(0)) handleDiagramMessage(message);
    },
    diagramExports,
    replyToDiagramModel: (requestId, result) => dispatch({ type: "diagramResult", requestId, ...result }),
    showDiagrams: (file) => dispatch({ type: "showDiagrams", ...(file ? { file } : {}) }),
  };
})();
