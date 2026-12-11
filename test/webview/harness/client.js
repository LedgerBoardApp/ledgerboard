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
  const storage = {
    adapterId: "vscode-workspace",
    capabilities: {
      directoryPersistence: true,
      externalChangeDetection: true,
      revisions: false,
      offlineQueueing: false,
      deletion: false,
      multiFileTransactions: false,
    },
  };

  function dispatch(data) {
    window.dispatchEvent(new MessageEvent("message", { data }));
  }

  function load() {
    // The extension host validates before posting, and reports a load error
    // with a normalization hint when the bundle is unusable. Mirror that here
    // so specs exercise the same webview code paths.
    try {
      const validation = window.LedgerBoardModel.validateBundleSources(
        state.boardSource,
        state.configSource,
        state.historySource,
      );
      dispatch({
        type: "load",
        bundle: {
          ...state,
          storage,
          bundleVersion: validation.bundleVersion,
          declaredBundleVersion: validation.declaredBundleVersion,
          requiresMigration: validation.requiresMigration,
          warnings: validation.warnings,
        },
      });
    } catch (error) {
      dispatch({
        type: "loadError",
        message: error.message,
        canNormalize: Boolean(error.canNormalize),
      });
    }
  }

  function save(request) {
    const model = window.LedgerBoardModel;
    if (!request || !request.base) {
      throw new Error("The harness received an empty save request.");
    }
    const plan = model.planBundleSave({
      ...request,
      current: {
        boardSource: state.boardSource,
        configSource: state.configSource,
        historySource: state.historySource,
      },
      at: new Date().toISOString(),
    });
    Object.assign(state, plan.bundle);
    return { ...state, events: plan.events };
  }

  const vscode = {
    getState: () => null,
    setState: () => undefined,
    postMessage: (message) => {
      posted.push(message);
      if (message.type === "ready" || message.type === "reload" || message.type === "selectBoard") {
        load();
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
      if (message.type === "save") {
        try {
          dispatch({ type: "saveResult", result: save(message.request) });
        } catch (error) {
          dispatch({ type: "saveError", message: error.message });
        }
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
    openNewCard: () => dispatch({ type: "openNewCard" }),
    loadError: (message, canNormalize) => dispatch({ type: "loadError", message, canNormalize }),
    saveError: (failure) => dispatch(typeof failure === "string"
      ? { type: "saveError", message: failure }
      : { type: "saveError", ...failure }),
    corruptDisk: (boardSource) => { state.boardSource = boardSource; },
  };
})();
