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
      dispatch({ type: "externalChange", status: "valid", fileName: fileNames[0], fileNames });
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
    const plan = model.planBundleSave({
      ...request,
      current: request.base,
      at: "2026-04-03T12:00:00.000Z",
    });
    const current = {
        boardSource: state.boardSource,
        configSource: state.configSource,
        historySource: state.historySource,
    };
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
    };
    return reviewedSave;
  }

  async function saveReviewed(operationId) {
    const stage = reviewedSave;
    if (!stage || stage.operationId !== operationId) throw new Error("Review is no longer available.");
    if (stage.base.historySource !== stage.current.historySource) throw new Error("History changed.");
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

  // Decision notes for the VS Code-style host: workspace files keyed by their
  // board-relative path, with injectable dirty editor buffers and write failures.
  const drawFiles = new Map();
  const drawTokens = new Map();
  let drawTokenNumber = 0;
  let drawDirtyBuffer = false;
  let drawWriteFailure = null;

  function handleDrawMessage(message) {
    const link = window.LedgerBoardDrawLink;
    const reply = (payload) => dispatch({ requestId: message.requestId, ...payload });
    const fail = (code, text, reason = null) => reply({ type: "drawError", code, message: text, reason });
    if (message.type === "drawOpenTicket") {
      const path = link.notePathForTicket(message.ticket.id);
      const token = `harness-note-${++drawTokenNumber}`;
      drawTokens.set(token, path);
      const source = drawFiles.has(path) ? drawFiles.get(path) : null;
      reply({
        type: "drawOpened",
        session: {
          token,
          persistence: "vscode",
          path,
          title: message.ticket.title,
          source,
          association: source === null ? null : link.classifyTicketNote(source, message.ticket.id),
        },
      });
      return;
    }
    const path = drawTokens.get(message.token);
    if (message.type === "drawSave") {
      if (!path) return fail("unavailable", "This note is no longer connected to a file.");
      if (drawDirtyBuffer) {
        return fail("dirty-buffer", `${path} has unsaved changes in an editor. Save or revert that editor, then retry. Your version is kept here.`);
      }
      const current = drawFiles.has(path) ? drawFiles.get(path) : null;
      const plan = link.planNoteSave({ base: message.base, current, proposed: message.source });
      if (plan.action === "conflict") return fail("conflict", link.describeConflict(plan.reason, path), plan.reason);
      if (drawWriteFailure) {
        const failure = drawWriteFailure;
        drawWriteFailure = null;
        return fail(failure.code, failure.message);
      }
      drawFiles.set(path, message.source);
      reply({ type: "drawSaved", token: message.token, source: message.source, path });
      return;
    }
    if (message.type === "drawRead") {
      reply({ type: "drawCurrent", token: message.token, current: drawFiles.has(path) ? drawFiles.get(path) : null });
      return;
    }
    if (message.type === "drawExport") {
      reply({ type: "drawExported", path: `exports/${message.fileName}` });
      return;
    }
    if (message.type === "drawClose") {
      drawTokens.delete(message.token);
    }
  }

  const vscode = {
    getState: () => null,
    setState: () => undefined,
    postMessage: (message) => {
      posted.push(message);
      if (typeof message.type === "string" && message.type.startsWith("draw")) {
        handleDrawMessage(message);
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
    externalChange: (fileName) => dispatch({ type: "externalChange", fileName }),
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
    drawFile: (path) => (drawFiles.has(path) ? drawFiles.get(path) : null),
    setDrawFile: (path, source) => {
      if (source === null) drawFiles.delete(path);
      else drawFiles.set(path, source);
    },
    setDrawDirtyBuffer: (dirty) => { drawDirtyBuffer = Boolean(dirty); },
    failNextDrawWrite: (failure) => { drawWriteFailure = failure; },
    drawExternalChange: () => {
      for (const token of drawTokens.keys()) dispatch({ type: "drawExternalChange", token });
    },
  };
})();
