(function startKanbanApp() {
  "use strict";

  if (window.__ledgerboardOneDriveOAuthCallback) return;

  if (document.fonts) {
    void document.fonts.load('400 16px Schibsted');
    void document.fonts.load('500 14px "Atkinson Mono"');
    void document.fonts.ready?.then(() => layoutBoardMembers());
  }

  function folderSavedCopy() {
    const folder = state.directoryFolderName || state.rootName;
    if (hasProviderStorage()) return `Saved in ${providerName()}, ${formatTime(new Date())}`;
    return folder ? `Saved in the folder ${folder}, ${formatTime(new Date())}` : `Saved in this folder, ${formatTime(new Date())}`;
  }

  function sampleHasProject() {
    return Boolean(realState?.project || realState?.board || realState?.directoryFolderOpen || diagramEditor?.suspendedDiagram() || entry?.recent());
  }

  function sampleProjectName() {
    const unnamed = (name) => !name || ["Untitled project", "Untitled board", "Untitled diagram"].includes(name);
    const name = entry?.projectName(realState?.project, realState?.board ? realState.config.workspace?.boardTitle : "");
    if (!unnamed(name)) return name;
    const folder = realState?.rootName || realState?.directoryFolderName;
    if (!unnamed(folder)) return folder;
    const recent = entry?.recent();
    return !unnamed(recent) ? recent : "my project";
  }

  function avatarFill(color, id, demo = false) {
    return ((demo || sampleActive()) && sample.avatar(color, id)) || `color-mix(in srgb, ${color} 35%, var(--avatar-base))`;
  }

  function paintPersonAvatar(avatar, person, demo = false) {
    avatar.style.setProperty("--person-color", sampleColor(person.color, person.id, demo));
    avatar.style.setProperty("--person-fill", avatarFill(person.color, person.id, demo));
    avatar.style.setProperty("--person-ink", "var(--avatar-ink)");
    avatar.dataset.initials = initials(person.name);
    avatar.setAttribute("aria-hidden", "true");
  }

  const model = window.LedgerBoardModel;
  const menuPosition = window.LedgerBoardMenuPosition;
  const vscode = acquireVsCodeApi();
  const startupProfile = window.ledgerboardStartupProfile === true || document.body.dataset.ledgerboardProfile === "true";
  const startupMarks = new Set();
  const standalone = vscode.mode === "standalone";
  const navigation = window.LedgerBoardDiagramAssets.navigation(standalone);
  const entry = window.LedgerBoardEntry;
  const googleDriveAvailable = standalone && Boolean(window.LedgerBoardGoogleDrive) && document.body.dataset.boardCloud !== "false";
  startupMark("webview-start");
  const BOARD_FILE = "BOARD.md";
  const AUTOSAVE_DELAY_MS = 1000;
  const ORDINARY_AUTOSAVE_DELAY_MS = 1500;
  const SAVE_CHECK_TIMEOUT_MS = 15_000;
  const SAVE_WRITE_TIMEOUT_MS = 30_000;
  const SAVE_STAGE_RETRY_LIMIT = 2;
  const SAVE_STAGE_RETRY_DELAY_MS = 500;
  // Keep custom symbols legible on the board lane without losing their hues.
  const COLUMN_COLORS = Array.from({ length: 10 }, (_, index) => `color-mix(in oklab, var(--c-extra-${index}) 75%, var(--ink))`);
  const COLUMN_SYMBOLS = { inbox: "board-inbox", next: "board-next", doing: "board-doing", blocked: "board-blocked", done: "board-done" };
  const DEFAULT_COLUMN_COLORS = { inbox: "var(--status-slate)", next: "var(--status-slate)", blocked: "var(--status-review)", done: "var(--success)" };
  const REPORT_COLUMN_COLORS = { inbox: "var(--c-inbox)", next: "var(--c-next)", blocked: "var(--amber)", done: "var(--green)" };
  const ANALYTICS_BAR_LIMIT = 8;
  const EMPTY_COLUMN_COPY = { next: "Ready to start", doing: "Work in progress", blocked: "Waiting for review", done: "Finished work" };
  const UPDATE_EXPORT_TIMEOUT_MS = 15_000;
  const MERGE_RETRY_LIMIT = 2;
  const updateSafetyWaiters = new Set();
  const directoryRows = new WeakMap();
  const settingsFieldValues = new WeakMap();
  let updateSafetyCheckQueued = false;
  let projectFolderPath = [];
  let projectCustom = false;
  let projectPlaceMode = "place";
  let projectPlaceMove = false;
  let projectPlaceNameEdited = false;
  let projectFolderOpen = false;
  let projectFolderGeneration = 0;
  let projectFolderItems = [];
  let projectFolderLoaded = false;
  let projectDetailsQueue = [];
  let projectDetailsRunning = 0;
  let projectDetailsObserver = null;
  let projectDetailsBatch = 0;
  let projectOpenGeneration = 0;
  let projectOpenSigned = false;
  let projectOpenLoaded = false;
  let projectOpenRequest = null;
  let projectOpening = null;
  let projectOpeningSequence = 0;
  let projectPlaceOpener = null;
  let projectCancelled = false;
  let projectGithubActive = false;
  let projectGithubSigned = false;
  let projectGithubRepos = [];
  let projectGithubSelection = null;
  let projectGithubGeneration = 0;
  let projectGithubFolderEdited = false;
  let projectGithubInstallRefresh = false;
  let projectGithubReconnect = false;
  let projectGithubIssue = null;
  let projectRemovedEmpty = false;
  let appConfirmation = null;
  let boardTroubleState = null;
  let boardOpeningTimer = null;
  const overlayHistory = createOverlayHistory();

  function createOverlayHistory() {
    const key = "ledgerboardOverlay";
    const session = String(performance.timeOrigin);
    let sequence = 0;
    let stack = [];
    let cleanup = null;
    let scheduled = false;
    let popping = false;
    let routes = [];
    const nativeShow = HTMLDialogElement.prototype.show;
    const nativeModal = HTMLDialogElement.prototype.showModal;
    const nativeClose = HTMLDialogElement.prototype.close;

    function marker(state) {
      return state?.[key]?.session === session ? state[key] : null;
    }

    function push(record) {
      if (stack.includes(record)) return;
      stack.push(record);
      const next = { ...(history.state && typeof history.state === "object" ? history.state : {}),
        [key]: { session, id: record.id, depth: stack.length } };
      try {
        history.pushState(next, "");
        record.pushed = true;
      } catch (error) {
        console.warn("LedgerBoard could not add a Back step for the open dialog.", error);
      }
    }

    function drain() {
      for (const route of routes.splice(0)) route();
    }

    function schedule() {
      if (scheduled || cleanup) return;
      scheduled = true;
      window.setTimeout(() => {
        scheduled = false;
        if (cleanup || popping) return;
        let count = 0;
        while (stack.length && stack.at(-1).closed) {
          const item = stack.pop();
          if (item.pushed) count += 1;
        }
        if (count && marker(history.state)) {
          cleanup = { count };
          history.go(-count);
        } else drain();
      }, 0);
    }

    function record(element) {
      if (!element.open || element === elements.cardDialog && !state.board) return;
      if (stack.some((item) => item.element === element && !item.closed)) return;
      if (cleanup) {
        routes.push(() => record(element));
        return;
      }
      const item = { element, id: `${session}:${++sequence}`, url: location.href, closed: false, pushed: false };
      push(item);
    }

    function close(element) {
      const item = stack.find((entry) => entry.element === element && !entry.closed);
      if (!item) return;
      item.closed = true;
      if (!popping) schedule();
    }

    function closeFromHistory(element) {
      if (element === elements.cardDialog) { closeCardDialog({ restore: true }); return; }
      if (element === elements.settingsView) { closeSettings(); return; }
      const cancel = new Event("cancel", { cancelable: true });
      if (element.dispatchEvent(cancel) && element.open) nativeClose.call(element);
    }

    function pop(event) {
      if (cleanup) {
        cleanup = null;
        drain();
        return true;
      }
      const target = marker(event.state);
      if (!target && stack.some((item) => !item.closed) && stack.at(-1)?.url !== location.href) return false;
      if (target && !stack.length) {
        const base = { ...event.state };
        delete base[key];
        history.replaceState(base, "");
        if (target.depth > 1) {
          cleanup = { count: target.depth };
          history.go(-(target.depth - 1));
        }
        return false;
      }
      const index = target ? stack.findIndex((item) => item.id === target.id) : -1;
      if (index === stack.length - 1 && !stack[index]?.closed) return false;
      if (stack.length && stack.some((item) => !item.closed) && (!target || index >= 0)) {
        const removed = stack.splice(index + 1);
        popping = true;
        try { for (const item of [...removed].reverse()) if (!item.closed && item.element.open) closeFromHistory(item.element); }
        finally { popping = false; }
        const kept = removed.filter((item) => !item.closed && item.element.open);
        if (kept.length) {
          stack.push(...kept);
          const top = kept.at(-1);
          const count = removed.slice(0, removed.indexOf(top) + 1).filter((item) => item.pushed).length;
          if (count) {
            cleanup = { count };
            history.go(count);
          }
        }
        if (target && stack.at(-1)?.closed) {
          let count = 0;
          while (stack.at(-1)?.closed) {
            const item = stack.pop();
            if (item.pushed) count += 1;
          }
          if (count) {
            cleanup = { count };
            history.go(-count);
          }
        }
        if (!cleanup) drain();
        return true;
      }
      return false;
    }

    function takeover() {
      const current = marker(history.state);
      const item = current && stack.find((entry) => entry.id === current.id);
      if (!item?.closed || !item.pushed || stack.at(-1) !== item || cleanup) return null;
      while (stack.at(-1)?.closed) stack.pop();
      const base = { ...history.state };
      delete base[key];
      return base;
    }

    function clear(except = null) {
      for (const item of [...stack].reverse()) {
        if (!item.closed && item.element !== except && item.element.open) {
          if (item.element === elements.cardDialog) closeCardDialog({ restore: false });
          else if (item.element === elements.settingsView) closeSettings();
          else closeFromHistory(item.element);
        }
      }
    }

    function route(callback) {
      if (cleanup) routes.push(callback);
      else callback();
    }

    function install() {
      if (!standalone) return;
      if (history.state?.[key] && !marker(history.state)) {
        const depth = history.state[key].depth;
        const base = { ...history.state };
        delete base[key];
        history.replaceState(base, "");
        if (Number.isInteger(depth) && depth > 0) history.go(-depth);
      }
      function opened(method) {
        return function (...args) {
          const was = this.open;
          const result = method.apply(this, args);
          if (!was && this.open) record(this);
          return result;
        };
      }
      function closed(...args) {
        const was = this.open;
        const result = nativeClose.apply(this, args);
        if (was) close(this);
        return result;
      }
      HTMLDialogElement.prototype.show = opened(nativeShow);
      HTMLDialogElement.prototype.showModal = opened(nativeModal);
      HTMLDialogElement.prototype.close = closed;
      document.addEventListener("close", (event) => {
        if (event.target instanceof HTMLDialogElement && !event.target.open) close(event.target);
      }, true);
      for (const dialog of document.querySelectorAll("dialog[open]")) record(dialog);
      window.LedgerBoardOverlayHistory = Object.freeze({ takeover, route });
    }
    return { install, pop, clear, route };
  }
  let initialDirectoryKnown = false;
  let entryChooserPending = false;
  let entryContinueRequested = false;
  const projectConflicts = new Map();
  const projectFieldSnapshots = new Map();

  function boardConflict(value) {
    return model.fieldQuestion(value) || ["bundle-invalid", "reference"].includes(value?.kind);
  }

  function createBoardState({ sample = false } = {}) {
    const conflicts = sample ? new Map() : projectConflicts;
    return {
    rootName: "",
    boardSource: "",
    configSource: "",
    historySource: "",
    board: null,
    boardIdentity: null,
    diagramWorkspace: "",
    config: model.createDefaultConfig(),
    historyEvents: [],
    dirtyBoard: false,
    dirtyConfig: false,
    autoSaveMove: false,
    autoSaveEligible: true,
    get mergeConflicts() { return [...conflicts.values()].filter(boardConflict); },
    set mergeConflicts(values) {
      const next = new Map(values.map((value) => [value.id, value]));
      for (const [id, value] of conflicts) if (boardConflict(value) && !next.has(id)) conflicts.delete(id);
      for (const [id, value] of next) if (boardConflict(value)) {
        const held = conflicts.get(id)?.held;
        const current = freshFieldQuestion(value, conflicts.get(id));
        if (current) conflicts.set(id, { ...current, ...(held ? { held } : {}) });
        else conflicts.delete(id);
      }
    },
    mergeExternal: null,
    mergeResolutions: {},
    mergeAutoBlocked: false,
    mergeRetries: 0,
    mergeRenderPending: false,
    externalSummary: [],
    boardRevision: 0,
    configRevision: 0,
    autosaveTimer: null,
    saveTimeoutTimer: null,
    saveRetryTimer: null,
    saveOperationSequence: 0,
    activeSaveOperation: null,
    saveInFlight: false,
    saveQueued: false,
    pendingBoardLoad: null,
    reloadAfterPanelSave: false,
    ticketEditDirty: false,
    saveOutcomeUnknown: false,
    pendingSave: null,
    saveFailureCount: 0,
    saveTicketIssue: null,
    aboutOpener: null,
    duplicateSources: {},
    reorderedCardIds: new Set(),
    pendingDeletionCardId: null,
    deleteConfirmationFocusTarget: null,
    actionMenuCardId: null,
    actionMenuTrigger: null,
    currentView: standalone ? navigation.initialView() : "board",
    settingsContext: "board",
    settingsPane: "general",
    settingsOpener: null,
    cardOpener: null,
    cardFocusId: null,
    cardRestored: true,
    mobileColumn: "inbox",
    mobileColumnIntent: null,
    editingCardId: null,
    pendingNewCard: false,
    editingColumnId: null,
    editingColumnValue: "",
    editingColumnError: "",
    draggedCardId: null,
    quickAdd: null,
    quickAddNode: null,
    quickAddOpener: null,
    storageMode: "direct",
    needsExport: false,
    draftHintDismissed: false,
    draftFolderSaving: false,
    project: null,
    projectStatus: null,
    projectFailure: null,
    projectVersion: 0,
    projectRenames: null,
    projectSaveId: null,
    projectMergeBase: null,
    projectBoardConflictPath: null,
    projectExternalPending: null,
    storage: null,
    providerFailure: null,
    storageRecovery: null,
    saveReview: null,
    recoveryFailure: null,
    retryPending: null,
    baseRevision: null,
    requiresMigration: false,
    exportPending: false,
    directoryCanChoose: !standalone || (Boolean(window.isSecureContext) && typeof window.showDirectoryPicker === "function"),
    suppressCardClick: null,
    analytics: null,
    analyticsDetails: false,
    analyticsDrilldown: null,
    analyticsOpener: null,
    ticketColumnFilter: null,
    ticketOpenFilter: false,
    pendingColumnRemoval: null,
    columnRemovalFocusTarget: null,
    pendingLabelRemovalId: null,
    labelRemovalFocusTarget: null,
    externalChange: null,
    externalReloadPending: null,
    };
  }
  let state = createBoardState();
  let boardPreview = null;
  let boardQuickAddPending = null;
  let boardOpening = false;
  let boardPreviewKey = "";
  let boardSwitch = null;
  let realState = null;
  let sampleState = null;
  let sampleUi = null;
  let sampleReturnView = null;
  let sampleReturnFocus = null;
  let sampleTicketFocus = false;
  let sampleRoute = null;
  const sampleHostMessages = [];
  const linkedTickets = new Set();
  const sample = window.LedgerBoardSample;
  const projectSaveWaiters = new Set();
  const projectDeletionNotices = new Map();
  const projectDecisionActions = new Map();
  let projectConflictPath = null;
  let projectBoardConflict = null;
  let projectDecisionBusy = false;
  let projectDecisionReady = 0;
  let projectDecisionTimer = null;
  let projectDecisionForce = false;
  let projectDecisionShown = null;
  const projectDecisionSession = new Set();
  let projectDecisionBatch = [];
  const fileTyping = new Map();

  const elements = collectElements();
  if (standalone) document.getElementById("diagramOneDriveVersions")?.remove();
  let boardRenderPending = null;
  // These notices sit above the board; showing one mid-press moves the control under the pointer.
  let externalNoticePending = false;
  const boardPress = window.LedgerBoardPress.guard(elements.kanbanBoard, flushBoardRender);
  const boardLinksByTicket = new Map();
  const diagramLinks = window.LedgerBoardDiagramLinks.create({
    post: (message) => vscode.postMessage(message),
    getSample: () => sample,
    onChange: () => {
      const cards = state.board?.columns.flatMap((column) => column.cards) ?? [];
      const current = new Set(cards.map((card) => card.id));
      for (const id of boardLinksByTicket.keys()) if (!current.has(id)) boardLinksByTicket.delete(id);
      let changed = false;
      for (const card of cards) {
        const signature = diagramLinks.linked(card.id).map((file) => `${file.fileId}:${file.title}`).join("|");
        if ((boardLinksByTicket.get(card.id) ?? "") === signature) continue;
        boardLinksByTicket.set(card.id, signature);
        const button = elements.kanbanBoard.querySelector(`[data-card-id="${card.id}"]`);
        if (button) {
          refreshCardDiagram(card, button);
          changed = true;
        }
      }
      if (changed) scheduleCardPreviews();
      for (const art of document.querySelectorAll("[data-diagram-file]")) {
        const file = diagramLinks.find(art.dataset.diagramFile);
        if (file) diagramLinks.paint(art, file);
      }
      renderTicketDiagrams();
      renderDiagramTray();
      if (sampleActive()) diagramGallery?.onSampleChange();
    },
  });
  const ticketPanel = window.LedgerBoardTicketPanel.create({
    elements, model, getBoard: () => state.board, getState: () => state,
    getOptions: () => state.config,
    apply: applyPanelField,
    render: () => {
      if (elements.cardDialog.open) {
        elements.appShell.dataset.ticketPanel = "true";
        elements.appShell.dataset.ticketId = state.editingCardId || "";
      } else {
        delete elements.appShell.dataset.ticketPanel;
        delete elements.appShell.dataset.ticketId;
      }
      renderBoard();
      populateAreaFilter();
    },
    safety: () => {
      updateDirtyState();
      scheduleUpdateSafetyCheck();
      if (!ticketPanel.pending()) resumeExternalRefresh();
    },
    reveal: (cardId, column) => {
      if (column) {
        const label = state.board?.columns.find((item) => item.id === column)?.label || column;
        setStatus(`${cardId} moved to ${label}`);
      }
      if (cardId) focusCard(cardId, { focus: false });
    },
    restore: (cardId, opener) => {
      state.cardOpener = opener;
      restoreCardFocus(cardId);
    },
    error: showError,
    duplicate: duplicateTicket,
    move: moveTicketToPosition,
    remove: requestCardDeletion,
  });
  let diagramPickerTicket = null;
  let diagramTrayOpen = false;
  let diagramTraySignature = null;
  let diagramPanelSignature = "";
  const diagramLinkQueues = new Map();
  const projectTicketRenameWaiters = new Map();
  let fileDropTarget = null;
  let draggedDiagram = null;
  let diagramReturnTicket = null;
  let diagramReturnPanel = false;
  let diagramTransitionFile = null;
  let projectDiagramTitle = null;
  let cardPreviewFrame = 0;
  let cardPreviewObserver = null;
  let boardMembersLayoutFrame = 0;
  let sampleReturnTicket = sample.ticketId;
  let sampleReturnToGallery = false;
  let startScreen;
  let diagramEditor;
  let diagramGallery;
  let diagramContextKey = null;
  let diagramOneDrive;
  initialize();

  function ensureDiagrams() {
    if (diagramEditor) return { editor: diagramEditor, gallery: diagramGallery };
    startupMark("diagrams-start");
    window.LedgerBoardDiagramAssets.load();
    diagramEditor = window.LedgerBoardDiagramEditor.create({
      postMessage: (message) => vscode.postMessage(message),
      standalone,
      showToast: (message, tone) => showToast(message, tone),
      onStateChange: () => {
        const current = diagramEditor?.store.getState();
        if (current?.file?.sample && current.document && sample.remember(current.document)) void diagramLinks.refresh();
        if (state.project?.kind === "diagram" && !state.project.name && current?.document?.title && !current.file?.sample
            && projectDiagramTitle !== current.document.title) {
          projectDiagramTitle = current.document.title;
          entry?.project(projectDiagramTitle === "Untitled diagram" ? "Untitled project" : projectDiagramTitle, "diagrams");
          vscode.postMessage({ type: "projectDiagram", title: projectDiagramTitle });
        }
        diagramGallery?.onDocumentChange(state.currentView === "diagrams");
        diagramOneDrive?.update();
        startScreen?.updateContinue();
        scheduleUpdateSafetyCheck();
      },
    });
    diagramGallery = window.LedgerBoardDiagramGallery.create({
      editor: diagramEditor,
      standalone,
      openProject: standalone ? (returnTo) => openProjectDialog({ currentTarget: returnTo }) : undefined,
      openOneDrive: (action, returnTo) => action === "save"
        ? openProjectPlace({ currentTarget: returnTo })
        : openProjectDialog({ currentTarget: returnTo }),
      openProjectPlace: standalone ? openProjectPlace : undefined,
      openGithub: standalone ? (action, returnTo) => {
        if (action === "save") openProjectPlace({ currentTarget: returnTo }, { provider: "github" });
        else openProjectPlace({ currentTarget: returnTo }, { mode: "open", provider: "github" });
      } : undefined,
      githubAvailable: () => standalone,
      findTicket: (id) => state.board ? model.findCard(state.board, id)?.card : null,
      openTicket: (id) => {
        if (sampleActive()) {
          sampleReturnTicket = id;
          backToSampleTicket();
          return;
        }
        setView("board");
        openCardDialog(id);
      },
      allTickets: ticketList,
      createTicket: standalone ? createLinkedTicket : null,
      ticketStatus: (columnId) => columnStatus(columnId, state.board?.columns.findIndex((column) => column.id === columnId) ?? -1),
      ticketLinks: (file) => diagramLinks.find(file?.fileId)?.tickets ?? file?.tickets ?? [],
      linkTicket: (file, id, linked) => changeDiagramLink(file, id, linked),
      showView: setView,
      showToast,
      backToTicket: backToDiagramTicket,
      backLabel: () => diagramReturnTicket ? `Back to ticket ${diagramReturnTicket}` : null,
      sample: {
        active: sampleActive, back: backToSampleTicket,
        gallery: () => openSample("diagrams"),
        ticket: () => sampleReturnTicket,
        backLabel: () => sampleReturnToGallery ? "Back to diagrams" : `Back to ticket ${sampleReturnTicket}`,
        files: () => diagramLinks.list().map((file) => ({ ...file, type: "file", path: file.name })),
        order: () => sample.diagrams().map((file) => file.id),
        source: (id) => sample.source(id),
        open: (id) => {
          sampleReturnToGallery = true;
          openSample("diagram", { diagramId: id });
        },
        new: (options = {}) => {
          sampleReturnToGallery = true;
          const file = sample.newDiagram(options.name || "Untitled diagram", options.ticket, options);
          void diagramLinks.refresh();
          openSample("diagram", { diagramId: file.id });
          return Promise.resolve({ ok: true, file });
        },
      },
      onLinkedTickets: (ids) => { linkedTickets.clear(); for (const id of ids) linkedTickets.add(id); },
    });
    if (!standalone) diagramOneDrive = window.LedgerBoardDiagramOneDrivePanel?.create(diagramEditor);
    if (standalone) diagramGallery.start({ followInitial: navigation.isDiagramPath() });
    diagramOneDrive?.start();
    window.LedgerBoardDiagramDrivePanel?.create(diagramEditor);
    startupMark("diagrams-ready");
    return { editor: diagramEditor, gallery: diagramGallery };
  }

  function startupMark(name, { once = false } = {}) {
    if (!startupProfile || (once && startupMarks.has(name))) return;
    startupMarks.add(name);
    const at = performance.timeOrigin + performance.now();
    performance.mark(`ledgerboard:${name}`);
    vscode.postMessage({ type: "startupTiming", name, at });
  }

  function collectElements() {
    const ids = [
      "appShell", "boardTitle", "boardWorkspace", "boardAnnouncer", "connectedBoardHeading",
      "globalViewTabs", "globalBoardActions", "boardToolGroup", "projectName", "boardMarkSlot", "workspaceNavSlot", "workspaceThemeSlot",
      "boardTab", "boardSettingsButton", "analyticsTab", "boardRenameButton", "boardMembers",
      "boardActionsToggle", "boardActionsMenu", "boardToolbar", "boardSearchControl", "showSearchButton",
      "boardLinkDiagramsButton", "boardOpenProjectButton", "boardDiagramTray", "boardDiagramTrayClose", "boardDiagramTrayList", "boardDiagramTrayNew", "boardDiagramTrayHint",
      "boardAnalyticsButton", "analyticsBackButton", "projectSaveButton", "sampleStartOwnButton", "draftSaveShortcut", "openAnotherBoardButton", "projectGuideButton",
      "projectPlaceButton", "projectRenameButton", "projectPlaceDialog", "projectPlaceTitle", "projectPlaceClose", "projectPlaceNameField", "projectPlaceName",
      "projectPlaceComputer", "projectPlaceOneDrive", "projectPlaceOneDrivePath", "projectPlaceGithub", "projectPlaceSummary", "projectPlaceMore", "projectPlacePlaces", "projectPlaceAnother", "projectPlaceZip", "projectPlaceInput",
      "projectFolderQuestion", "projectFolderQuestionCopy", "projectFolderStart", "projectFolderAnother",
      "projectGithub", "projectGithubForm", "projectGithubSearchField", "projectGithubSearch", "projectGithubRepositories", "projectGithubFolder", "projectGithubSave",
      "projectGithubBranchDetails", "projectGithubBranch", "projectGithubPublic", "projectGithubRights", "projectGithubProjects", "projectGithubInstall", "projectGithubAccess",
      "projectGithubQuestion", "projectGithubIssue", "projectGithubDetails", "projectGithubAdvanced", "projectGithubOptions", "projectGithubInstallRow",
      "projectPlaceFolders", "projectPlaceFolderList", "projectPlaceBack", "projectPlacePath", "projectPlaceFolderCopy", "projectPlaceHere", "projectPlaceMessage", "projectPlaceWait", "projectPlaceCancel", "projectPlaceRetry",
      "projectOpenList", "projectOpenDeviceHeading", "projectOpenLocal", "projectOpenRemote", "projectOpenSignIn", "projectOpenProgress",
      "projectRenameDialog", "projectRenameForm", "projectRenameName", "projectRenameClose", "projectRenameCancel",
      "appConfirmDialog", "appConfirmTitle", "appConfirmCopy", "appConfirmActions",
      "boardImportTroubleDialog", "boardImportTroubleTitle", "boardImportTroubleCopy", "boardImportTroubleLine", "boardImportTroubleDetails",
      "boardImportTroubleRetry", "boardImportTroubleClose", "boardImportTroubleInput",
      "projectConflictDialog", "projectConflictTitle", "projectConflictCount", "projectConflictCopy", "projectConflictPictures", "projectConflictMinePicture", "projectConflictOtherPicture",
      "projectConflictMineLabel", "projectConflictOtherLabel", "projectConflictMineTime", "projectConflictOtherTime", "projectConflictBothCopy",
      "projectConflictMessage", "projectConflictClose", "projectConflictMine", "projectConflictOther", "projectConflictBoth", "projectConflictKeep", "projectConflictSave",
      "projectConflictBulk", "projectConflictAllMine", "projectConflictAllOther", "projectConflictDetails", "projectConflictTechnical", "projectConflictMarkdown",
      "projectConflictExport", "projectConflictReview", "projectConflictLook",
      "connectOneDriveMenuButton", "connectGoogleDriveMenuButton", "welcomeOneDriveButton", "welcomeGitHubButton", "welcomeSampleButton",
      "filtersToggle", "filtersPopover", "filterCount", "filterSummary", "filterReset", "filterApply",
      "filtersTitle", "boardGuideButton", "connectionState", "connectionLabel", "boardAnalyticsTools",
      "saveState", "saveStateIcon", "saveStateScope", "saveStateLabel", "saveStateDetail", "saveStatePhrase", "saveStateAction", "projectSaveAnnouncer",
      "reloadButton", "repairButton", "connectButton", "connectButtonLabel", "disconnectBoardButton", "projectDisconnectButton", "projectRemoveButton", "exportBundleButton",
      "saveButton", "boardView", "settingsView", "diagramsView", "newBoardButton",
      "draftBoardHeading", "draftBoardTitle", "draftBoardStatus", "draftMetaDivider", "draftSaveButton", "draftRenameButton",
      "draftHint", "draftHintCopy", "draftHintDismissButton", "freshBoardDialog", "freshBoardCopy", "continueDraftButton",
      "startFreshBoardButton",
      "connectGoogleDriveButton", "googleDriveConnectDialog", "googleDriveConnectForm",
      "googleDriveBrokerUrl", "googleDriveCreateBundle", "cancelGoogleDriveButton",
      "submitGoogleDriveButton",
      "saveReviewDialog", "saveReviewDetails", "saveReviewComparison", "saveReviewNotice",
      "keepLocalButton", "reviewReloadButton", "exportRecoveryButton", "replaceReviewedButton", "retryReviewedButton", "reviewLatestButton",
      "analyticsView", "analyticsCoverage", "analyticsRangeSummary",
      "analyticsScope", "analyticsScopeValue", "analyticsDetailedToggle", "analyticsOverview", "analyticsDetails", "analyticsTitle",
      "overviewTitle", "overviewCompletionCount", "overviewProgress", "overviewCompletedLink", "overviewColumns",
      "overviewWorkload", "overviewCritical", "overviewCriticalTitle",
      "analyticsRange", "analyticsCustomRange", "analyticsStartDate", "analyticsEndDate",
      "analyticsSearch", "analyticsStatus", "analyticsPriority", "analyticsArea", "analyticsAssignee",
      "analyticsAggregation", "analyticsShowAssignees",
      "analyticsExport", "analyticsForecastDate", "metricActive", "metricBlocked", "metricAging",
      "analyticsOverviewToggle", "analyticsMoreButton", "analyticsMoreMenu", "analyticsShowNames",
      "analyticsDefinitionsButton", "analyticsMobilePeriod", "analyticsFiltersToggle", "analyticsFilterFields", "analyticsClear", "analyticsFlowToggle",
      "analyticsWorth", "analyticsForecastLabel", "analyticsDrilldownPanel", "analyticsDrilldownClose",
      "metricCompletedLabel", "metricCompletedRange", "metricNetWork", "metricRework", "metricCycle",
      "metricForecast", "metricForecastDetail", "analyticsHealthSummary", "analyticsDefinitions",
      "statusTotal", "statusChart", "priorityChart", "throughputChart", "completedWorkTotal",
      "entityChart", "entityChartMore", "cumulativeFlow",
      "agingWork", "workload", "workloadMore", "timeInStatus", "qualityChecks", "insights", "forecast",
      "recentActivity", "analyticsDrilldown", "analyticsDrilldownTitle",
      "searchInput", "areaFilter", "assigneeFilter", "priorityFilter", "activeCount", "blockedCount",
      "doingCount", "addCardButton", "mobileColumnTabs", "boardCanvas", "welcomePanel",
      "welcomeTitle", "welcomeCopy", "welcomeRetryButton", "welcomeLine", "welcomeDetails", "welcomeHelp",
      "welcomeConnectButton", "welcomeNewBoardButton", "openSavedBoardButton", "welcomeNormalizeButton", "welcomeRepairButton",
      "importBoardFilesInput",
      "browserNote", "directoryPermissionNote", "folderPermissionGuide", "kanbanBoard",
      "folderRecoveryPanel", "folderRecoveryTitle", "folderRecoveryCopy", "folderRecoveryFiles",
      "folderRecoveryChooseButton", "folderRecoveryKeepButton", "folderRecoveryGuide",
      "settingsContent", "configBoardTitle", "configTimezone",
      "settingsCloseIcon", "settingsCloseButton", "settingsGeneralTab", "settingsPeopleTab", "settingsColumnsTab", "settingsNoticeSlot",
      "configAccent", "configAccentValue", "configAccentReset", "peopleList", "addPersonButton", "entityList", "addEntityButton",
      "columnList", "addColumnButton", "columnsLimitMessage",
      "columnValidationMessage", "columnRemovalDialog", "columnRemovalMessage", "columnRemovalTargetField",
      "columnRemovalTarget", "cancelColumnRemovalButton", "confirmColumnRemovalButton",
      "columnEditValidationMessage",
      "labelRemovalDialog", "labelRemovalMessage", "cancelLabelRemovalButton", "confirmLabelRemovalButton",
      "statusMessage", "unsavedIndicator", "lastLoadedLabel", "sampleFooter", "sampleFooterMessage", "sampleReturn", "sampleReturnLabel",
      "sampleMeta", "sampleMetaDivider", "sampleFilesButton", "sampleFilesDialog", "sampleFilesClose", "sampleBoardSource", "sampleConfigSource", "sampleHistorySource", "cardDialog", "cardForm",
      "cardDialogEyebrow", "cardDialogTitle", "cardId", "cardTitle", "cardDescription",
      "cardArea", "cardAssignee", "cardColumn", "cardPriority", "cardPanelMore", "cardPanelMenu", "cardPanelClose",
      "duplicateCardButton", "moveCardTopButton", "moveCardBottomButton", "deleteCardButton", "cardTitleError", "cardDescriptionError",
      "cardDiagramContent", "cardDiagramHint", "cardDiagramLinks", "cardDiagramChoose", "cardDiagramDraw", "cardDiagramPick", "cardDiagramPickChoice", "cardDiagramInput",
      "cardDiagramPicker", "cardDiagramSearch", "cardDiagramChoices", "cardDiagramCancel", "cardDiagramPicture", "cardDiagramPictureLabel",
      "deleteConfirmationDialog", "deleteConfirmationMessage", "cancelDeleteCardButton", "confirmDeleteCardButton",
      "cardActionMenu", "cardActionMenuCardId", "cardActionMenuCardTitle", "cardActionMenuEntitySwatch",
      "cardActionMenuEntityName", "cardActionMenuAssignee", "cardActionMenuAvatar", "cardActionMenuAssigneeName",
      "duplicateCardActionButton", "deleteCardActionButton", "editCardActionButton", "diagramCardActionButton",
      "moveCardTopActionButton", "moveCardBottomActionButton",
      "externalChangeNotice", "externalChangeMessage", "externalCompareButton", "externalLoadButton",
      "externalRepairButton", "externalDismissButton",
      "cardExternalNotice", "cardNoticeSlot",
      "toastRegion",
      "aboutButton", "welcomeAboutButton", "aboutDialog", "aboutVersion", "aboutChannel", "aboutStorageDetails", "aboutStorageNote",
      "aboutRevision", "aboutWhatsNewLink", "closeAboutButton",
    ];
    return Object.assign(Object.fromEntries(ids.map((id) => [id, document.getElementById(id)])), {
      diagramsTab: document.querySelector('.view-tab[data-view="diagrams"]'),
    });
  }

  function initialize() {
    if (standalone) overlayHistory.install();
    window.LedgerBoardConfirm = ({ title, copy, confirmLabel = "Continue", cancelLabel = "Keep it" }) => showAppConfirmation({
      title, copy, opener: document.activeElement, actions: [{ id: "cancel", label: cancelLabel, primary: true }, { id: "confirm", label: confirmLabel, danger: true }],
    }).then((answer) => answer === "confirm");
    if (standalone) {
      window.LedgerBoardDiagramAssets.loadLanding();
      startScreen = window.LedgerBoardStart.create({
        setView,
        getView: () => state.currentView,
        gallery: navigation,
        getBoard: () => (realState || state).board ? {
          title: (realState || state).config.workspace?.boardTitle !== "Untitled board" && (realState || state).config.workspace?.boardTitle
            || (realState || state).rootName || "Untitled project",
        } : null,
        getDiagram: () => {
          if (diagramEditor?.sampleActive()) return diagramEditor.suspendedDiagram();
          if (projectRemovedEmpty && !state.project) return null;
          const document = (state.project?.kind === "diagram" || diagramEditor?.isOpen()) && diagramEditor?.store.getState().document;
          return document ? { title: document.title || "Untitled diagram" } : null;
        },
        getProject: () => state.project,
        newBoard: requestNewBoard,
        openFolder: () => connectRepository({ folder: true }),
        openSavedFolder: openSavedRepository,
        openProject: openProjectDialog,
        newDiagram: async (options) => {
          if (guardDirectoryAccess()) return null;
          if (!await settleProjectWork()) return null;
          const diagrams = ensureDiagrams();
          if (options) return diagrams.gallery.newDiagram({ ...options, draft: !diagrams.gallery.directory?.state.rootAvailable });
          return diagrams.gallery.newFromStart();
        },
        openDiagram: async (options) => {
          if (!await settleProjectWork()) return null;
          return ensureDiagrams().editor.openFromDevice(options);
        },
        openCloud: (provider, kind, opener) => openProjectPlace({ currentTarget: opener }, { mode: "open", provider }),
        about: openAbout,
        sample: (route = "board", diagramId) => openSample(route, { diagramId }),
        measurePictures: positionCardPreviews,
        dropFeedback: updateDropFeedback,
        clearDrop: clearDropFeedback,
      });
      entry?.connect({
        sample: () => openSample("board"),
        board: () => { setView("board"); requestNewBoard(); },
        diagram: async () => {
          setView("diagrams");
          if (guardDirectoryAccess()) return null;
          if (!await settleProjectWork()) return null;
          return ensureDiagrams().gallery.newFromStart();
        },
        continue: () => {
          entryContinueRequested = true;
          const openDiagram = diagramEditor?.store.getState().document;
          const view = state.project?.kind === "diagram"
            || openDiagram && (!state.board || startScreen?.workspace() === "diagrams")
            || !state.project && !state.board && !openDiagram && entry?.recentKind() === "diagrams" ? "diagrams" : "board";
          setView(view);
          if (initialDirectoryKnown) {
            if (state.directoryHasSavedBoard && !state.board && !state.project) {
              entryContinueRequested = false;
              void openSavedRepository({ entryAction: true });
            } else if (!state.board && !state.project) {
              entryContinueRequested = false;
              vscode.postMessage({ type: "resume" });
            } else showInitialEmpty();
          }
        },
        folder: () => {
          entryChooserPending = true;
          setView("board");
          return connectRepository({ entryAction: true, folder: true });
        },
        zip: () => chooseImportFiles(elements.importBoardFilesInput, ".zip,application/zip"),
        menu: () => openProjectDialog(),
        file: async () => {
          entryChooserPending = true;
          setView("diagrams");
          if (!await settleProjectWork()) return;
          return ensureDiagrams().editor.openFromDevice({
            onPermission: (error) => { entryChooserPending = false; entry?.recover("file", error); },
          });
        },
      });
      navigation.start();
    }
    window.addEventListener("popstate", (event) => { if (!standalone || !overlayHistory.pop(event)) followStandaloneLocation(); });
    window.addEventListener("hashchange", followStandaloneLocation);
    configureHostCopy();
    if (navigation.sampleRoute()) openSample(navigation.sampleRoute(), { fromLocation: true, diagramId: navigation.sampleDiagramId() });
    else if (standalone) setView(navigation.initialView(), { fromLocation: true });
    bindEvents();
    updateAnalyticsRangeVisibility();
    populateColumnSelect();
    applyConfig();
    placeWorkspaceControls();
    renderAbout();
    exposeUpdateSafety();
    window.addEventListener("message", handleExtensionMessage);
    startupMark("webview-ready");
    if (standalone && state.currentView === "home") entry?.ready();
    vscode.postMessage({ type: "ready" });
  }

  function followStandaloneLocation() {
    if (navigation.sampleRoute()) {
      openSample(navigation.sampleRoute(), { fromLocation: true, diagramId: navigation.sampleDiagramId() });
      return;
    }
    if (sampleState && state === sampleState) {
      leaveSample({ fromLocation: true });
      return;
    }
    if (!standalone) return;
    setView(navigation.initialView(), { fromLocation: true });
  }

  function sampleActive() { return Boolean(sampleState && state === sampleState); }

  function sampleColor(color, id, demo = false) {
    return demo || sampleActive() ? sample.color(color, id) : color;
  }

  function notifySampleMode(active) {
    if (standalone) vscode.postMessage({ type: "sampleMode", active });
  }

  function suspendRealNotices() {
    const holder = document.createElement("div");
    holder.hidden = true;
    holder.append(...elements.toastRegion.children);
    document.body.append(holder);
    realState.sampleNotices = {
      holder,
      folder: elements.folderRecoveryPanel.hidden,
      repair: elements.repairButton.hidden,
      review: elements.saveReviewDialog.open,
      dialogs: [elements.deleteConfirmationDialog, elements.columnRemovalDialog, elements.labelRemovalDialog,
        elements.googleDriveConnectDialog, elements.freshBoardDialog, elements.projectPlaceDialog]
        .filter((dialog) => dialog.open),
      status: {
        save: elements.saveState.dataset.state, icon: elements.saveStateIcon.textContent,
        label: elements.saveStateLabel.textContent, detail: elements.saveStateDetail.textContent,
        message: elements.statusMessage.textContent, connection: elements.connectionState.dataset.state,
        connectionLabel: elements.connectionLabel.textContent, loaded: elements.lastLoadedLabel.textContent,
      },
    };
    elements.folderRecoveryPanel.hidden = true;
    elements.repairButton.hidden = true;
    if (elements.saveReviewDialog.open) elements.saveReviewDialog.close();
    realState.sampleNotices.dialogs.forEach((dialog) => dialog.close());
  }

  function restoreRealNotices() {
    const notices = state.sampleNotices;
    delete state.sampleNotices;
    if (!notices) return;
    elements.toastRegion.replaceChildren(...notices.holder.children);
    notices.holder.remove();
    placeToastRegion();
    elements.folderRecoveryPanel.hidden = notices.folder;
    elements.repairButton.hidden = notices.repair;
    if (notices.review && state.saveReview) showSaveReview(state.saveReview, state.recoveryFailure);
    notices.dialogs.forEach((dialog) => { if (!dialog.open) dialog.showModal(); });
    const saved = notices.status;
    elements.saveState.dataset.state = saved.save;
    elements.saveStateIcon.textContent = saved.icon;
    elements.saveStateLabel.textContent = saved.label;
    elements.saveStateDetail.textContent = saved.detail;
    elements.statusMessage.textContent = saved.message;
    elements.connectionState.dataset.state = saved.connection;
    elements.connectionLabel.textContent = saved.connectionLabel;
    elements.lastLoadedLabel.textContent = saved.loaded;
  }

  function restoreSuspendedCard() {
    const saved = state.sampleCard;
    if (!saved) return;
    if (!suspendedCardDirty(saved)) {
      if (!saved.reopen) {
        delete state.sampleCard;
        return;
      }
    }
    if (!state.board || saved.boardIdentity !== state.boardIdentity) return;
    if (saved.id && !model.findCard(state.board, saved.id)) return;
    openCardDialog(saved.id);
    if (suspendedCardDirty(saved)) ticketPanel.fromSuspended(saved);
    elements.cardExternalNotice.hidden = saved.externalNotice;
    if (saved.externalText) elements.cardExternalNotice.textContent = saved.externalText;
    delete state.sampleCard;
  }

  function boardUi() {
    return {
      search: elements.searchInput.value, area: elements.areaFilter.value,
      assignee: elements.assigneeFilter.value, priority: elements.priorityFilter.value,
      filtersOpen: !elements.filtersPopover.hidden, searchOpen: elements.boardSearchControl.classList.contains("is-mobile-open"),
      analytics: Object.fromEntries(["analyticsRange", "analyticsStartDate", "analyticsEndDate", "analyticsSearch", "analyticsStatus",
        "analyticsPriority", "analyticsArea", "analyticsAssignee", "analyticsAggregation", "analyticsForecastDate", "analyticsShowAssignees"]
        .map((id) => [id, id === "analyticsShowAssignees" ? elements[id].checked : elements[id].value])),
      view: captureViewState(),
    };
  }

  function restoreBoardUi(ui, { view = true } = {}) {
    if (!ui) return;
    elements.searchInput.value = ui.search;
    elements.areaFilter.value = ui.area;
    elements.assigneeFilter.value = ui.assignee;
    elements.priorityFilter.value = ui.priority;
    if (ui.analytics) for (const [id, value] of Object.entries(ui.analytics)) {
      if (id === "analyticsShowAssignees") elements[id].checked = value;
      else elements[id].value = value;
    }
    if (ui.filtersOpen) openFilters();
    if (ui.searchOpen) showMobileSearch();
    if (view && ui.view) restoreViewState(ui.view);
  }

  async function openSample(route = "board", { fromLocation = false, diagramId = sample.diagramId } = {}) {
    const projectCardPending = !sampleActive() && Boolean(state.project && elements.cardDialog.open && cardDirty());
    if (!sampleActive() && state.project) {
      beginBoardSwitch("sample");
      if (!await settleProjectWork({ sample: true })) {
        finishBoardSwitch({ restore: true });
        return;
      }
    }
    diagramId ||= sample.diagramId;
    if (!sampleState) {
      const contents = sample.create();
      sampleState = createBoardState({ sample: true });
      Object.assign(sampleState, contents, { storageMode: "sample", rootName: "Website launch", mobileColumn: contents.board.columns[0].id, analyticsDetails: false });
    }
    if (!sampleActive()) {
      finishBoardSwitch();
      realState = state;
      sampleReturnView = state.currentView === "home" ? startScreen?.workspace() || "home" : state.currentView;
      sampleReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      suspendRealNotices();
      realState.sampleUi = boardUi();
      realState.sampleWelcome = { hidden: elements.welcomePanel.hidden, state: elements.welcomePanel.dataset.state };
      elements.welcomePanel.hidden = true;
      clearAutosaveTimer();
      clearSaveOperationTimers();
      if (elements.cardDialog.open) {
        const wasPending = projectCardPending || cardDirty();
        ticketPanel.flush();
        if (wasPending || cardDirty()) {
          realState.sampleCard = {
            ...ticketPanel.suspended(),
            title: elements.cardDialogTitle.textContent, boardIdentity: state.boardIdentity,
            externalNotice: elements.cardExternalNotice.hidden,
            externalText: elements.cardExternalNotice.textContent, reopen: wasPending,
          };
        }
        closeCardDialog({ restore: false, force: true });
      }
      if (elements.settingsView.open) elements.settingsView.close();
      diagramEditor?.pauseForSample();
      for (const id of ["analyticsSearch", "analyticsStatus", "analyticsPriority", "analyticsArea", "analyticsAssignee", "analyticsForecastDate"]) elements[id].value = "";
      elements.analyticsRange.value = "30";
      elements.analyticsAggregation.value = "week";
      elements.analyticsStartDate.value = "";
      elements.analyticsEndDate.value = "";
      elements.analyticsShowAssignees.checked = true;
      state = sampleState;
      refreshProjectDeletionNotice(realState.project?.id);
      if (!sampleUi) clearTicketFilters();
      state.currentView = ["diagram", "diagrams"].includes(route) ? "diagrams" : route === "analytics" ? "analytics" : "board";
      document.body.dataset.sample = "true";
      notifySampleMode(true);
      applyConfig();
      populateColumnSelect();
      populateAreaFilter();
      populateAssigneeFilter();
      populateEntityOptions();
      populatePersonOptions();
      if (sampleUi) restoreBoardUi(sampleUi, { view: false });
      renderAll();
      renderExternalNotice();
      renderMergeConflicts();
      renderExternalSummary();
      if (sampleUi) restoreBoardUi(sampleUi);
      updateDraftControls();
      updateStorageDiagnostics();
      updateDirtyState();
      updateSaveState("sample", "Interactive preview", "Changes stay in this tab until you reload.");
      setStatus("Interactive preview · Changes stay in this tab until you reload.");
      elements.addCardButton.disabled = false;
      updateSampleFooter();
      clearAnalyticsDrilldown();
      state.analyticsDetails = false;
    }
    if (route === "board" && sampleRoute === "diagram") sampleTicketFocus = true;
    sampleRoute = route;
    if (sampleTicketFocus && route === "board") state.mobileColumn = model.findCard(state.board, sampleReturnTicket)?.column.id || firstColumnId();
    if (route !== "board" && elements.sampleFilesDialog.open) elements.sampleFilesDialog.close();
    if (route === "diagram") {
      const tickets = sample.diagrams().find((file) => file.id === diagramId)?.tickets ?? [];
      if (tickets.length && !tickets.includes(sampleReturnTicket)) sampleReturnTicket = tickets[0];
      if (fromLocation) sampleReturnToGallery = !tickets.length;
      setView("diagrams", { fromLocation: true });
      diagramEditor?.openSample(sample.diagram(window.LedgerBoardDiagram, diagramId));
    } else if (route === "diagrams") {
      setView("diagrams", { fromLocation: true });
      void diagramEditor?.closeDiagram();
    } else {
      setView(route === "analytics" ? "analytics" : "board", { fromLocation: true });
    }
    if (route === "board" && sampleTicketFocus) {
      sampleTicketFocus = false;
      window.requestAnimationFrame(() => (document.querySelector(`[data-sample-link="${sampleReturnTicket}"]`) || findVisibleCard(sampleReturnTicket))?.focus({ preventScroll: true }));
    }
    if (!fromLocation) navigation.write(route === "diagram" ? (diagramId === sample.diagramId ? "flow" : `sample/diagram/${diagramId}`)
      : route === "analytics" ? "example/analytics" : route === "diagrams" ? "example/diagrams" : "example");
    diagramGallery?.onSampleChange();
    updateSampleFooter();
    if (standalone) entry?.ready();
  }

  function leaveSample({ fromLocation = false, home = false } = {}) {
    if (!sampleActive() || !realState) return;
    sampleUi = boardUi();
    if (elements.cardDialog.open) closeCardDialog({ restore: false, force: true });
    if (elements.settingsView.open) elements.settingsView.close();
    if (elements.sampleFilesDialog.open) elements.sampleFilesDialog.close();
    state = realState;
    realState = null;
    delete document.body.dataset.sample;
    notifySampleMode(false);
    sampleRoute = null;
    diagramEditor?.leaveSample();
    if (state.sampleWelcome) {
      elements.welcomePanel.hidden = state.sampleWelcome.hidden;
      if (state.sampleWelcome.state) elements.welcomePanel.dataset.state = state.sampleWelcome.state;
      else delete elements.welcomePanel.dataset.state;
      delete state.sampleWelcome;
    } else elements.welcomePanel.hidden = Boolean(state.board);
    if (state.currentView === "settings") state.currentView = "board";
    applyConfig();
    populateColumnSelect();
    populateAreaFilter();
    populateAssigneeFilter();
    populateEntityOptions();
    populatePersonOptions();
    restoreBoardUi(state.sampleUi, { view: false });
    renderAll();
    renderExternalNotice();
    renderMergeConflicts();
    renderExternalSummary();
    updateDraftControls();
    updateStorageDiagnostics();
    updateDirtyState();
    restoreBoardUi(state.sampleUi);
    delete state.sampleUi;
    const locationHome = fromLocation && standalone && navigation.initialView() === "home";
    if (!home && !locationHome) restoreSuspendedCard();
    restoreRealNotices();
    if (home || locationHome) setView("home", { fromLocation: true });
    else if ((sampleReturnView === "diagrams" || !state.board) && diagramEditor?.store.getState().open) setView("diagrams", { fromLocation: true });
    else if (state.board) setView("board", { fromLocation: true });
    else if (standalone && !state.board) setView("home", { fromLocation: true });
    else setView("board", { fromLocation: true });
    if (!fromLocation) navigation.write(state.currentView);
    if (home) document.getElementById("startWelcome")?.focus({ preventScroll: true });
    else if (sampleReturnFocus?.isConnected && sampleReturnFocus.getClientRects().length) sampleReturnFocus.focus({ preventScroll: true });
    else if (state.currentView === "home") document.getElementById("landingSample")?.focus({ preventScroll: true });
    else if (state.currentView === "board" && !elements.cardDialog.open) (isDraft() ? elements.draftBoardTitle : elements.boardTitle).focus({ preventScroll: true });
    const messages = sampleHostMessages.splice(0);
    for (const message of messages) handleExtensionMessage({ data: message });
    if (state.activeSaveOperation) {
      const operation = state.activeSaveOperation;
      state.saveTimeoutTimer = window.setTimeout(() => expireSaveOperation(operation),
        operation.phase === "stage" ? SAVE_CHECK_TIMEOUT_MS : SAVE_WRITE_TIMEOUT_MS);
    } else if ((state.dirtyBoard || state.dirtyConfig) && !state.pendingSave && !state.storageRecovery && !state.saveOutcomeUnknown) {
      scheduleAutosave();
    }
    diagramGallery?.onSampleChange();
    updateSampleFooter();
  }

  function updateSampleFooter() {
    const active = sampleActive();
    const diagram = active ? diagramEditor?.suspendedDiagram() : null;
    const own = sampleHasProject();
    elements.sampleFooter.hidden = !active;
    elements.sampleReturn.hidden = !active || (!realState?.board && !diagram);
    elements.sampleMeta.hidden = !active;
    elements.sampleMetaDivider.hidden = !active;
    elements.sampleFilesButton.hidden = !active;
    const ownLabel = own ? `Back to ${sampleProjectName()}` : "Start my own";
    setText(elements.sampleStartOwnButton, ownLabel);
    elements.sampleStartOwnButton.dataset.own = String(own);
    if (elements.sampleStartOwnButton.getAttribute("aria-label") !== ownLabel) elements.sampleStartOwnButton.setAttribute("aria-label", ownLabel);
    elements.sampleFooterMessage.textContent = state.currentView === "diagrams"
      ? "Interactive preview · No files are read or saved. Changes last until you reload."
      : "Interactive preview · Changes stay in this tab until you reload.";
    elements.sampleReturnLabel.textContent = diagram && sampleReturnView === "diagrams" ? "Return to my diagram"
      : realState?.board
      ? `Back to ${sampleProjectName()}`
      : diagram ? "Return to my diagram" : "Return to Home";
    if (active) {
      elements.statusMessage.textContent = "Interactive preview · Changes stay in this tab until you reload.";
      elements.connectionState.dataset.state = "online";
    }
  }

  function openSampleFiles() {
    if (!sampleActive()) return;
    elements.sampleBoardSource.textContent = model.serializeBoard(state.board);
    elements.sampleConfigSource.textContent = model.serializeConfig(state.configSource, state.config);
    elements.sampleHistorySource.textContent = model.appendHistory(state.historySource, analyticsHistoryEvents());
    elements.sampleFilesDialog.showModal();
    document.getElementById("sampleFilesTitle").focus();
  }

  function backToSampleTicket() {
    if (!sampleActive()) return;
    if (sampleReturnToGallery) {
      openSample("diagrams");
      return;
    }
    sampleTicketFocus = true;
    openSample("board");
  }

  function configureHostCopy() {
    if (!standalone) return;
    elements.saveStateDetail.textContent = "Choose a local board folder";
    elements.connectionLabel.textContent = "Folder not selected";
    elements.connectButtonLabel.textContent = standaloneConnectLabel();
    elements.welcomeTitle.textContent = "Open a project";
    elements.welcomeCopy.textContent = "Start a new board or open an existing one.";
    elements.welcomeNewBoardButton.hidden = false;
    elements.welcomeConnectButton.classList.replace("primary-button", "secondary-button");
    elements.welcomeSampleButton.hidden = false;
    elements.welcomeOneDriveButton.hidden = !standalone;
    elements.welcomeGitHubButton.hidden = !standalone;
    elements.connectGoogleDriveButton.hidden = !googleDriveAvailable;
    elements.browserNote.textContent = "Local files stay on your device. OneDrive or GitHub is contacted only when you choose to open or save there.";
    if (!sampleActive()) elements.statusMessage.textContent = "Start a new board or open a project.";
    elements.addCardButton.setAttribute("aria-keyshortcuts", "n");
    elements.searchInput.setAttribute("aria-keyshortcuts", "/");
    updateDraftControls();
  }

  function bindEvents() {
    observeBoardToolbar();
    elements.connectButton.addEventListener("click", connectRepository);
    elements.welcomeConnectButton.addEventListener("click", () => {
      if (elements.welcomePanel.dataset.state === "error") {
        if (standalone) void connectRepository({ folder: true });
        else vscode.postMessage({ type: "openBoardFile", fileName: boardTroubleState?.file || "BOARD.md", line: boardTroubleState?.line });
      } else void connectRepository();
    });
    elements.newBoardButton.addEventListener("click", () => {
      if (sampleActive()) leaveSample();
      requestNewBoard();
    });
    elements.welcomeNewBoardButton.addEventListener("click", requestNewBoard);
    elements.continueDraftButton.addEventListener("click", () => {
      elements.freshBoardDialog.close();
      if (standalone) setView("board");
    });
    elements.startFreshBoardButton.addEventListener("click", startNewBoard);
    elements.draftSaveButton.addEventListener("click", openDraftSave);
    elements.draftSaveShortcut.addEventListener("click", openDraftSave);
    elements.projectPlaceButton.addEventListener("click", openProjectPlace);
    elements.projectDisconnectButton.addEventListener("click", () => {
      closeBoardActions();
      void projectRequest("projectDisconnect").then((reply) => {
        if (!reply.ok) showToast(reply.message || "The account could not be disconnected.", "error");
        else {
          projectOpenSigned = false;
          projectOpenLoaded = false;
          if (state.project?.place === "github") projectGithubSigned = false;
          showToast(`Signed out of ${state.project?.place === "github" ? "GitHub" : "OneDrive"}. Your project is still here.`, "success");
        }
      });
    });
    elements.projectRemoveButton.addEventListener("click", () => {
      closeBoardActions();
      void projectRequest("projectRemove", { check: true }).then(async (reply) => {
        if (!reply.ok) { showToast(reply.message || "The project could not be removed.", "error"); return; }
        if (reply.confirm) {
          const name = reply.name || state.project?.name || "Untitled board";
          const local = reply.reason === "local";
          const actions = [{ id: "keep", label: "Keep it", primary: true }];
          if (local) actions.push({ id: "download", label: "Download a copy", stay: true, run: downloadProjectCopy });
          actions.push({ id: "remove", label: local ? "Remove" : "Remove anyway", danger: true });
          const answer = await showAppConfirmation({
            title: local ? `Remove “${name}”?` : `Remove “${name}” from this device?`,
            copy: local ? "It is only in this browser. If you remove it, it is gone for good."
              : `Your last changes have not reached ${state.project?.place === "github" ? "GitHub" : "OneDrive"} yet. They would be lost.`,
            actions,
          });
          if (answer !== "remove") return;
        }
        const removed = await projectRequest("projectRemove", { confirm: true });
        if (!removed.ok) showToast(removed.message || "The project could not be removed.", "error");
      });
    });
    elements.appConfirmDialog.addEventListener("cancel", (event) => { event.preventDefault(); appConfirmation?.finish("cancel"); });
    elements.appConfirmDialog.addEventListener("close", () => { if (!elements.appConfirmDialog.open) appConfirmation?.finish("cancel"); });
    elements.boardImportTroubleRetry.addEventListener("click", () => chooseImportFiles(elements.boardImportTroubleInput));
    elements.boardImportTroubleClose.addEventListener("click", () => elements.boardImportTroubleDialog.close());
    elements.boardImportTroubleInput.addEventListener("change", importSelectedFiles);
    elements.projectPlaceClose.addEventListener("click", () => elements.projectPlaceDialog.close());
    elements.projectPlaceDialog.addEventListener("close", () => {
      if (projectOpening) {
        finishProjectOpening(projectOpening, true);
        if (boardSwitch?.kind === "project") finishBoardSwitch({ restore: true });
      }
      projectOpenGeneration++;
      projectFolderGeneration++;
      projectGithubGeneration++;
      delete elements.projectPlaceDialog.dataset.github;
      projectDetailsQueue = [];
      projectDetailsObserver?.disconnect();
      projectOpenLoaded = false;
      projectOpenRequest = null;
      projectFolderLoaded = false;
      projectPlaceBusy(false);
      const active = document.activeElement;
      if (active !== document.body && active !== document.documentElement && !elements.projectPlaceDialog.contains(active) && active !== projectPlaceOpener) return;
      if (projectPlaceOpener?.getClientRects().length) projectPlaceOpener.focus();
      else if (state.currentView !== "home") elements.boardActionsToggle.focus();
    });
    elements.projectPlaceComputer.addEventListener("click", chooseProjectComputer);
    elements.projectPlaceZip.addEventListener("click", () => chooseImportFiles(elements.projectPlaceInput, ".zip,application/zip"));
    elements.projectPlaceInput.addEventListener("change", importSelectedFiles);
    for (const button of [elements.cardDiagramPick, elements.cardDiagramPickChoice]) {
      button.addEventListener("click", () => {
        if (state.editingCardId) chooseImportFiles(elements.cardDiagramInput, ".ledgerdraw,.json", state.editingCardId);
      });
    }
    elements.cardDiagramInput.addEventListener("change", importSelectedFiles);
    elements.boardOpenProjectButton.addEventListener("click", openProjectDialog);
    elements.projectFolderStart.addEventListener("click", () => {
      const fromDrawing = state.currentView === "diagrams" && diagramEditor?.isOpen();
      projectPlaceBusy(true);
      void projectRequest("folderStart").then((reply) => {
        projectPlaceBusy(false);
        if (!reply.ok) { projectPlaceMessage(reply.message || "The project could not be started.", "error"); return; }
        elements.projectPlaceDialog.close();
        if (fromDrawing || state.currentView !== "diagrams") setView("board");
      });
    });
    elements.projectFolderAnother.addEventListener("click", () => {
      if (elements.projectPlaceDialog.open) elements.projectPlaceDialog.close();
      void connectRepository({ folder: true });
    });
    elements.projectPlaceOneDrive.addEventListener("click", () => {
      projectGithubActive = false;
      elements.projectGithub.hidden = true;
      delete elements.projectPlaceDialog.dataset.github;
      if (projectPlaceMode === "open") {
        if (projectOpenLoaded && projectOpenSigned) focusProjectList();
        else void loadProjectList(true);
      }
      else chooseProjectOneDrive();
    });
    elements.projectPlaceGithub.addEventListener("click", chooseProjectGithub);
    elements.projectPlaceAnother.addEventListener("click", () => { showProjectPlaces(); elements.projectPlaceComputer.focus(); });
    elements.projectGithubSearch.addEventListener("input", renderProjectGithubRepositories);
    elements.projectPlaceName.addEventListener("input", () => {
      projectPlaceNameEdited = true;
      syncProjectPlaceName();
    });
    elements.projectGithubFolder.addEventListener("input", () => { projectGithubFolderEdited = true; projectGithubIssue = null; projectGithubControls(); });
    elements.projectGithubBranchDetails.addEventListener("toggle", () => { if (elements.projectGithubBranchDetails.open) void loadProjectGithubBranches(); });
    elements.projectGithubAdvanced.addEventListener("toggle", () => {
      if (projectPlaceMode === "open" && elements.projectGithubAdvanced.open) {
        elements.projectGithubBranchDetails.open = true;
        void loadProjectGithubBranches();
      }
    });
    elements.projectGithubBranch.addEventListener("change", () => { if (projectPlaceMode === "open") void loadProjectGithubProjects(); });
    elements.projectGithubForm.addEventListener("submit", (event) => {
      event.preventDefault();
      if (projectPlaceMode === "open") void loadProjectGithubProjects();
      else saveProjectGithub();
    });
    elements.projectGithubInstall.addEventListener("click", () => { projectGithubInstallRefresh = true; });
    elements.projectPlaceMore.addEventListener("click", () => browseProjectFolders([], { open: projectPlaceMode === "open" }));
    elements.projectPlaceBack.addEventListener("click", () => {
      if (projectFolderPath.length) browseProjectFolders(projectFolderPath.slice(0, -1), { open: projectFolderOpen });
      else showProjectPlaces();
    });
    elements.projectPlaceHere.addEventListener("click", () => {
      if (projectFolderOpen) void openProjectFolder();
      else chooseProjectOneDrive(true);
    });
    elements.projectOpenSignIn.addEventListener("click", () => void loadProjectList(!projectOpenSigned, projectOpenSigned));
    elements.projectPlaceCancel.addEventListener("click", () => {
      projectCancelled = true;
      void projectRequest("projectCancel", { place: projectGithubActive ? "github" : "onedrive" });
      projectPlaceMessage("Sign-in cancelled. Your work is still here.");
      if (projectGithubActive) elements.projectPlaceGithub.querySelector("small").textContent = "A repository you pick";
      elements.projectPlaceWait.hidden = true;
      projectPlaceBusy(false);
      (projectGithubActive ? elements.projectPlaceGithub : elements.projectPlaceOneDrive).focus();
    });
    elements.projectPlaceRetry.addEventListener("click", () => {
      projectCancelled = false;
      if (projectGithubActive) { const generation = projectGithubGeneration; void projectRequest("projectRetry", { place: "github" }).then((reply) => { if (generation === projectGithubGeneration) projectGithubConnected(reply); }); return; }
      void projectRequest("projectRetry", { name: projectPlaceName(), custom: projectCustom, parent: projectFolderPath }).then(projectPlaceResult);
    });
    elements.projectRenameButton.addEventListener("click", openProjectRename);
    elements.projectRenameClose.addEventListener("click", () => elements.projectRenameDialog.close());
    elements.projectRenameCancel.addEventListener("click", () => elements.projectRenameDialog.close());
    elements.projectRenameForm.addEventListener("submit", (event) => {
      event.preventDefault();
      const name = elements.projectRenameName.value.trim();
      if (!name) return;
      void settleProjectWork().then(async (ready) => {
        if (!ready) return;
        const reply = await projectRequest("projectRename", { name });
        if (!reply.ok) { showToast(reply.message, "error"); return; }
        applyProjectName(reply.project);
        elements.projectRenameDialog.close();
      });
    });
    elements.projectConflictClose.addEventListener("click", closeProjectDecision);
    elements.projectConflictDialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      closeProjectDecision();
    });
    elements.projectConflictDialog.addEventListener("close", () => {
      if (elements.projectConflictDialog.open) return;
      const item = holdProjectDecisions();
      if (item && (model.fieldQuestion(item) || ["bundle-invalid", "reference"].includes(item.kind))) {
        if (!elements.saveStateAction.hidden) elements.saveStateAction.focus({ preventScroll: true });
      }
      projectDecisionSession.clear();
      projectDecisionForce = false;
      projectDecisionShown = null;
      elements.projectConflictDialog.style.removeProperty("--project-conflict-top");
      delete elements.projectConflictDialog.dataset.positioned;
    });
    elements.projectConflictMine.addEventListener("click", () => runProjectDecision(projectDecisionActions.get("mine")));
    elements.projectConflictOther.addEventListener("click", () => runProjectDecision(projectDecisionActions.get("other")));
    elements.projectConflictBoth.addEventListener("click", () => runProjectDecision(projectDecisionActions.get("both")));
    elements.projectConflictKeep.addEventListener("click", () => runProjectDecision(() => resolveProjectConflict("keep")));
    elements.projectConflictSave.addEventListener("click", () => runProjectDecision(() => resolveProjectConflict("save")));
    elements.projectConflictAllMine.addEventListener("click", () => runProjectDecision(projectDecisionActions.get("all-mine")));
    elements.projectConflictAllOther.addEventListener("click", () => runProjectDecision(projectDecisionActions.get("all-other")));
    elements.projectConflictExport.addEventListener("click", exportMergeRecovery);
    elements.projectConflictReview.addEventListener("click", () => {
      const review = semanticReview();
      if (review) showSaveReview(review);
    });
    elements.projectConflictLook.addEventListener("click", () => {
      const path = projectConflictPath;
      projectConflictPath = null;
      elements.projectConflictDialog.close();
      if (state.project) void projectRequest("projectCheck", { force: true });
      else requestExternalRefresh(state.externalChange?.fileNames || (path ? [path] : []));
    });
    elements.draftHintDismissButton.addEventListener("click", () => {
      state.draftHintDismissed = true;
      updateDraftHint();
      elements.addCardButton.focus();
    });
    elements.draftRenameButton.addEventListener("click", (event) => {
      openSettings("general", event.currentTarget);
      elements.configBoardTitle.focus();
      elements.configBoardTitle.select();
    });
    elements.boardRenameButton.addEventListener("click", (event) => {
      openSettings("general", event.currentTarget);
      elements.configBoardTitle.focus();
      elements.configBoardTitle.select();
    });
    elements.boardGuideButton.addEventListener("click", () => openSample("board"));
    elements.projectGuideButton.addEventListener("click", () => {
      closeBoardActions({ restoreFocus: true });
      if (standalone) startScreen.openGuide("guide", elements.boardActionsToggle);
      else {
        const dialog = document.getElementById("startGuideDialog");
        entry?.guideKeys();
        for (const pane of dialog.querySelectorAll(":scope > section")) pane.hidden = pane.id !== "startGuidePane";
        dialog.setAttribute("aria-labelledby", "startGuideTitle");
        document.getElementById("startGuideKeep").textContent = "Everything is saved in the workspace folder.";
        document.getElementById("startGuideSampleButton").hidden = Boolean(state.board);
        dialog.showModal();
        document.getElementById("startGuideTitle").focus();
      }
    });
    if (!standalone) {
      document.getElementById("startGuideClose").addEventListener("click", () => document.getElementById("startGuideDialog").close());
      document.getElementById("startGuideDialog").addEventListener("close", () => {
        if (!elements.aboutDialog.open && (document.activeElement === document.body || document.activeElement === elements.boardActionsToggle
          || document.getElementById("startGuideDialog").contains(document.activeElement))) elements.boardActionsToggle.focus();
      });
      document.getElementById("startGuideSampleButton").addEventListener("click", () => {
        document.getElementById("startGuideDialog").close();
        openSample("board");
      });
      document.getElementById("startBuildButton").addEventListener("click", () => {
        document.getElementById("startGuideDialog").close();
        openAbout({ currentTarget: elements.boardActionsToggle });
      });
    }
    elements.welcomeSampleButton.addEventListener("click", () => openSample("board"));
    elements.sampleStartOwnButton.addEventListener("click", () => {
      if (sampleActive()) {
        if (sampleHasProject()) {
          const suspended = Boolean(realState?.project || realState?.board || realState?.directoryFolderOpen || diagramEditor?.suspendedDiagram());
          leaveSample();
          if (!suspended) entry?.requestContinue();
          return;
        }
        leaveSample();
      }
      requestNewBoard();
    });
    elements.openAnotherBoardButton.addEventListener("click", () => {
      if (sampleActive()) leaveSample();
      connectRepository();
    });
    elements.projectSaveButton.addEventListener("click", () => {
      closeBoardActions({ restoreFocus: true });
      if (state.project?.place) void settleProjectWork().then((ready) => { if (ready) void projectRequest("projectFlush"); });
      else persistChanges({ manual: true });
    });
    elements.connectOneDriveMenuButton.addEventListener("click", openProjectDialog);
    elements.connectGoogleDriveMenuButton.addEventListener("click", openGoogleDriveConnection);
    elements.welcomeOneDriveButton.addEventListener("click", openProjectDialog);
    elements.welcomeGitHubButton.addEventListener("click", (event) => openProjectPlace(event, { mode: "open", provider: "github" }));
    elements.analyticsBackButton.addEventListener("click", () => {
      setView("board");
      document.querySelector('.view-tab[data-view="board"]').focus();
    });
    elements.boardAnalyticsButton.addEventListener("click", () => setView("analytics"));
    elements.boardLinkDiagramsButton.addEventListener("click", () => toggleDiagramTray());
    elements.boardDiagramTrayNew.addEventListener("click", () => {
      toggleDiagramTray(false);
      void ensureDiagrams().editor.createNew({ noDraft: true }).then((result) => {
        if (!result?.ok) showToast(result?.message || "The diagram could not be started.", "warning");
      });
    });
    elements.boardDiagramTrayClose.addEventListener("click", () => toggleDiagramTray(false));
    elements.cardDiagramChoose.addEventListener("click", toggleDiagramPicker);
    elements.cardDiagramCancel.addEventListener("click", () => {
      toggleDiagramPicker();
      elements.cardDiagramChoose.focus();
    });
    elements.cardDiagramDraw.addEventListener("click", () => {
      if (diagramLinks.available() && diagramLinks.folder()) drawLinkedDiagram();
      else drawLinkedDiagram();
    });
    elements.cardDiagramSearch.addEventListener("input", renderDiagramChoices);
    elements.cardDiagramPicture.addEventListener("change", () => {
      if (!state.editingCardId) return;
      applyPanelField(state.editingCardId, "diagramPicture", elements.cardDiagramPicture.checked ? "" : "off");
    });
    elements.saveStateAction.addEventListener("click", () => {
      if (state.mergeConflicts.some(model.fieldQuestion)) {
        openPendingProjectConflict(true);
      } else if (!state.project && [...projectConflicts.values()].some((item) => item.kind === "board-invalid")) {
        openPendingProjectConflict(true);
      } else if (["onedrive", "github"].includes(state.project?.place)) {
        const status = projectBarStatus();
        const phrase = elements.saveStateAction.getAttribute("aria-label");
        const phone = window.matchMedia("(max-width: 760px)").matches;
        if (status === "auth") {
          openProjectPlace();
          if (state.project.place === "github") chooseProjectGithub({ reconnect: true, fresh: ["reconnect", "invalid-session", "disconnected"].includes(state.projectStatus?.code) });
          else chooseProjectOneDrive(projectCustom);
        }
        else if (state.project.place === "github" && status === "error") {
          openProjectPlace();
          chooseProjectGithub({ issue: state.projectStatus });
          if (state.projectStatus?.code === "protected") elements.projectGithubBranchDetails.open = true;
        }
        else if (status === "gone") openProjectPlace();
        else if (status === "conflict") {
          if (phone) showToast(phrase, "warning");
          if (!openPendingProjectConflict(true)) void projectRequest("projectFlush");
        } else if (state.project.place === "github" && status === "saving" && (state.projectStatus?.waiting || state.dirtyBoard || state.dirtyConfig || state.saveInFlight || ticketPanel.pending())) {
          void settleProjectWork().then((ready) => { if (ready) void projectRequest("projectFlush"); });
        } else if (["offline", "error", "full", "retry"].includes(status)) {
          if (phone) showToast(phrase, ["error", "full"].includes(status) ? "error" : "warning");
          void projectRequest("projectFlush");
        } else {
          openProjectPlace();
          if (phone && status !== "saved") projectPlaceMessage(phrase);
        }
      } else if (standalone && !state.project && state.board && state.directoryHasSavedBoard) {
        openProjectPlace();
      } else if (state.project && projectStatus() === "error") {
        persistChanges({ manual: true, retry: true });
      } else if (state.mergeConflicts.length) {
        openPendingProjectConflict(true);
      } else if (state.externalChange) {
        elements.externalChangeNotice.scrollIntoView({ block: "nearest" });
        elements.externalCompareButton.focus();
      } else if (state.saveTicketIssue) {
        focusTicketIssue(state.saveTicketIssue);
      } else if (state.saveReview) showSaveReview(state.saveReview, state.recoveryFailure);
      else if (state.requiresMigration && !standalone) elements.repairButton.click();
      else if (state.storageRecovery || state.saveOutcomeUnknown) {
        if (state.saveReview) showSaveReview(state.saveReview, state.recoveryFailure);
        else persistChanges({ manual: true, retry: true });
      } else {
        persistChanges({ manual: true, retry: true });
      }
    });
    elements.sampleReturn.addEventListener("click", () => leaveSample());
    elements.sampleFilesButton.addEventListener("click", openSampleFiles);
    elements.sampleFilesClose.addEventListener("click", () => elements.sampleFilesDialog.close());
    elements.sampleFilesDialog.addEventListener("close", () => {
      if (sampleActive()) focusBoardAction(elements.sampleFilesButton);
    });
    elements.boardActionsToggle.addEventListener("click", () => {
      if (elements.boardActionsMenu.hidden) openBoardActions();
      else closeBoardActions({ restoreFocus: true });
    });
    elements.boardActionsToggle.addEventListener("keydown", (event) => {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        openBoardActions();
        if (event.key === "ArrowUp") boardActionItems().at(-1)?.focus();
      }
    });
    elements.boardActionsMenu.addEventListener("keydown", handleBoardActionsKeydown);
    elements.boardActionsMenu.addEventListener("click", (event) => {
      if (!(event.target instanceof Element) || !event.target.closest("button")) return;
      if (elements.boardActionsMenu.hidden) return;
      closeBoardActions({ restoreFocus: !document.querySelector("dialog:modal") && elements.boardActionsMenu.contains(document.activeElement) });
    });
    elements.filtersToggle.addEventListener("click", () => {
      if (elements.filtersPopover.hidden) openFilters();
      else closeFilters({ restoreFocus: true });
    });
    elements.filterReset.addEventListener("click", () => {
      resetTicketFilters();
      elements.filtersToggle.focus();
    });
    elements.filterApply.addEventListener("click", () => {
      closeFilters({ restoreFocus: true });
      revealFirstFilteredColumn();
    });
    elements.showSearchButton.addEventListener("click", () => {
      if (elements.boardSearchControl.classList.contains("is-mobile-open")) hideMobileSearch({ restoreFocus: true });
      else showMobileSearch();
    });
    elements.folderRecoveryChooseButton.addEventListener("click", () => connectRepository({ folder: true }));
    elements.welcomeRetryButton.addEventListener("click", retryBoardOpen);
    elements.folderRecoveryKeepButton.addEventListener("click", () => {
      elements.folderRecoveryPanel.hidden = true;
      focusBoardAction(elements.connectButton);
    });
    if (googleDriveAvailable) {
      elements.connectGoogleDriveButton.addEventListener("click", openGoogleDriveConnection);
      elements.cancelGoogleDriveButton.addEventListener("click", closeGoogleDriveConnection);
      elements.googleDriveConnectForm.addEventListener("submit", connectGoogleDrive);
      elements.googleDriveConnectDialog.addEventListener("cancel", (event) => {
        event.preventDefault();
        closeGoogleDriveConnection();
      });
    }
    elements.openSavedBoardButton.addEventListener("click", openSavedRepository);
    elements.disconnectBoardButton.addEventListener("click", disconnectRepository);
    elements.exportBundleButton.addEventListener("click", () => {
      try {
        exportBundle();
      } finally {
        closeBoardActions({ restoreFocus: !document.querySelector("dialog:modal") });
      }
    });
    elements.importBoardFilesInput.addEventListener("change", importSelectedFiles);
    if (standalone) bindFileDrops();
    elements.welcomeNormalizeButton.addEventListener("click", () => vscode.postMessage({ type: "normalize" }));
    elements.repairButton.addEventListener("click", () => vscode.postMessage({ type: "repair" }));
    elements.welcomeRepairButton.addEventListener("click", () => vscode.postMessage({ type: "repair" }));
    elements.reloadButton.addEventListener("click", reloadRepository);
    elements.saveButton.addEventListener("click", () => persistChanges({ manual: true }));
    for (const button of [elements.settingsCloseIcon, elements.settingsCloseButton]) button.addEventListener("click", closeSettings);
    elements.settingsView.addEventListener("cancel", (event) => {
      event.preventDefault();
      closeSettings();
    });
    for (const [drawer, close] of [[elements.settingsView, () => closeSettings()]]) {
      drawer.addEventListener("keydown", (event) => {
        if (event.key !== "Tab") return;
        const focusable = [...drawer.querySelectorAll(
          'button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
        )].filter((element) => element.tabIndex >= 0 && element.getClientRects().length && !element.closest("[hidden]"));
        if (!focusable.length) return;
        const first = focusable[0];
        const last = focusable.at(-1);
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      });
      drawer.addEventListener("click", (event) => {
        if (event.target !== drawer) return;
        const bounds = drawer.getBoundingClientRect();
        if (event.clientX < bounds.left || event.clientX > bounds.right
          || event.clientY < bounds.top || event.clientY > bounds.bottom) close();
      });
    }
    document.querySelectorAll(".settings-tab").forEach((button) => {
      button.addEventListener("click", () => showSettingsPane(button.dataset.settingsPane));
      button.addEventListener("keydown", (event) => {
        const tabs = [elements.settingsGeneralTab, elements.settingsPeopleTab, elements.settingsColumnsTab];
        const index = tabs.indexOf(button);
        const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1
          : event.key === "ArrowRight" ? (index + 1) % tabs.length
          : event.key === "ArrowLeft" ? (index + tabs.length - 1) % tabs.length : -1;
        if (next < 0) return;
        event.preventDefault();
        showSettingsPane(tabs[next].dataset.settingsPane);
        tabs[next].focus();
      });
    });
    elements.keepLocalButton.addEventListener("click", cancelSaveReview);
    elements.saveReviewDialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      cancelSaveReview();
    });
    elements.reviewReloadButton.addEventListener("click", () => {
      cancelSaveReview();
      reloadRepository();
    });
    elements.exportRecoveryButton.addEventListener("click", exportRecovery);
    elements.replaceReviewedButton.addEventListener("click", confirmReviewedSave);
    elements.retryReviewedButton.addEventListener("click", retryReviewedSave);
    elements.reviewLatestButton.addEventListener("click", reviewLatestBundle);
    elements.aboutButton.addEventListener("click", openAbout);
    elements.welcomeAboutButton.addEventListener("click", openAbout);
    elements.closeAboutButton.addEventListener("click", () => elements.aboutDialog.close());
    elements.aboutDialog.addEventListener("close", restoreAboutFocus);
    document.querySelectorAll("dialog").forEach((dialog) => {
      dialog.addEventListener("close", () => {
        scheduleUpdateSafetyCheck();
        placeToastRegion();
        placeDrawerNotices();
        if (dialog === elements.cardDialog && !dialog.open) restoreCardFocus();
        if (dialog !== elements.projectConflictDialog) renderMergeConflicts();
      });
    });
    elements.externalCompareButton.addEventListener("click", () => persistChanges({ manual: true }));
    elements.externalLoadButton.addEventListener("click", reloadRepository);
    elements.externalRepairButton.addEventListener("click", () => vscode.postMessage({ type: "repair" }));
    elements.externalDismissButton.addEventListener("click", dismissExternalChange);
    [
      elements.cardDialog,
      elements.deleteConfirmationDialog,
      elements.columnRemovalDialog,
      elements.labelRemovalDialog,
      elements.saveReviewDialog,
      elements.freshBoardDialog,
      elements.projectPlaceDialog,
    ].forEach((dialog) => dialog.addEventListener("close", resumeExternalRefresh));
    elements.addCardButton.addEventListener("click", () => openQuickAdd(globalQuickAddColumn(), elements.addCardButton));
    elements.searchInput.addEventListener("input", () => {
      renderBoard();
      if (elements.searchInput.value.trim()) revealFirstFilteredColumn();
    });
    elements.areaFilter.addEventListener("change", renderBoard);
    elements.assigneeFilter.addEventListener("change", () => {
      renderBoard();
      renderBoardMembers();
    });
    elements.priorityFilter.addEventListener("change", renderBoard);
    elements.boardCanvas.addEventListener("scroll", syncMobileColumnFromScroll, { passive: true });
    elements.boardCanvas.addEventListener("scroll", () => {
      if (!elements.cardDialog.open && elements.boardCanvas.scrollLeft === 0) delete elements.appShell.dataset.ticketScroll;
    }, { passive: true });
    elements.boardCanvas.addEventListener("pointerdown", clearMobileColumnIntent, { passive: true });
    elements.boardCanvas.addEventListener("touchstart", clearMobileColumnIntent, { passive: true });
    elements.boardCanvas.addEventListener("wheel", (event) => {
      if (event.deltaX || (event.shiftKey && event.deltaY)) clearMobileColumnIntent();
    }, { passive: true });
    elements.boardCanvas.addEventListener("keydown", (event) => {
      if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) clearMobileColumnIntent();
    });
    [
      elements.analyticsRange,
      elements.analyticsStartDate,
      elements.analyticsEndDate,
      elements.analyticsStatus,
      elements.analyticsPriority,
      elements.analyticsArea,
      elements.analyticsAssignee,
      elements.analyticsAggregation,
      elements.analyticsShowAssignees,
      elements.analyticsForecastDate,
    ].forEach((control) => {
      control.addEventListener("change", () => {
        updateAnalyticsRangeVisibility();
        if ([elements.analyticsRange, elements.analyticsStartDate, elements.analyticsEndDate].includes(control)) syncAnalyticsAggregation();
        renderAnalytics();
      });
    });
    elements.analyticsSearch.addEventListener("input", () => {
      renderAnalytics();
    });
    elements.analyticsExport.addEventListener("click", () => { closeAnalyticsMore(); exportAnalytics(); });
    elements.analyticsDetailedToggle.addEventListener("click", () => setAnalyticsDetails(true));
    elements.analyticsOverviewToggle.addEventListener("click", () => setAnalyticsDetails(false));
    elements.analyticsMoreButton.addEventListener("click", toggleAnalyticsMore);
    elements.analyticsMoreMenu.addEventListener("keydown", handleAnalyticsMoreKeydown);
    elements.analyticsShowNames.addEventListener("click", () => {
      elements.analyticsShowAssignees.checked = !elements.analyticsShowAssignees.checked;
      syncAnalyticsControls();
      renderAnalytics();
    });
    elements.analyticsDefinitionsButton.addEventListener("click", () => {
      const open = elements.analyticsDefinitions.hidden;
      elements.analyticsDefinitions.hidden = !open;
      elements.analyticsDefinitionsButton.setAttribute("aria-expanded", String(open));
    });
    elements.analyticsFiltersToggle.addEventListener("click", () => {
      const open = elements.analyticsFiltersToggle.getAttribute("aria-expanded") !== "true";
      elements.analyticsFiltersToggle.setAttribute("aria-expanded", String(open));
    });
    elements.analyticsClear.addEventListener("click", () => {
      for (const control of [elements.analyticsSearch, elements.analyticsStatus, elements.analyticsPriority, elements.analyticsArea, elements.analyticsAssignee]) control.value = "";
      renderAnalytics();
      elements.analyticsSearch.focus();
    });
    elements.analyticsFlowToggle.addEventListener("click", () => {
      const open = !elements.cumulativeFlow.classList.contains("show-table");
      elements.cumulativeFlow.classList.toggle("show-table", open);
      elements.analyticsFlowToggle.textContent = open ? "Show as a chart" : "Show as a table";
      elements.analyticsFlowToggle.setAttribute("aria-expanded", String(open));
      if (open) state.analyticsFlowTable?.();
      else elements.cumulativeFlow.querySelector(".reports-flow-table")?.replaceChildren();
    });
    for (const button of document.querySelectorAll("[data-aggregation]")) button.addEventListener("click", () => {
      elements.analyticsAggregation.value = button.dataset.aggregation;
      renderAnalytics();
    });
    elements.analyticsDrilldownClose.addEventListener("click", () => closeAnalyticsDrilldown());
    window.matchMedia("(max-width: 760px)").addEventListener("change", syncAnalyticsPlacement);
    syncAnalyticsPlacement();
    elements.addPersonButton.addEventListener("click", addPerson);
    elements.addEntityButton.addEventListener("click", addEntity);
    elements.addColumnButton.addEventListener("click", addColumn);
    elements.cancelColumnRemovalButton.addEventListener("click", cancelColumnRemoval);
    elements.confirmColumnRemovalButton.addEventListener("click", confirmColumnRemoval);
    elements.columnRemovalDialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      cancelColumnRemoval();
    });
    elements.cancelLabelRemovalButton.addEventListener("click", cancelLabelRemoval);
    elements.confirmLabelRemovalButton.addEventListener("click", confirmLabelRemoval);
    elements.labelRemovalDialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      cancelLabelRemoval();
    });

    document.querySelectorAll(".view-tab").forEach((button) => {
      button.addEventListener("click", () => {
        setView(button.dataset.view, { tab: true });
      });
    });
    elements.boardSettingsButton.addEventListener("click", () => openSettings("general", elements.boardSettingsButton));

    elements.cancelDeleteCardButton.addEventListener("click", cancelCardDeletion);
    elements.confirmDeleteCardButton.addEventListener("click", confirmCardDeletion);
    elements.deleteConfirmationDialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      cancelCardDeletion();
    });
    elements.editCardActionButton.addEventListener("click", editCardFromActionMenu);
    elements.duplicateCardActionButton.addEventListener("click", duplicateCardFromActionMenu);
    elements.moveCardTopActionButton.addEventListener("click", () => moveCardFromActionMenu("top"));
    elements.moveCardBottomActionButton.addEventListener("click", () => moveCardFromActionMenu("bottom"));
    elements.diagramCardActionButton.addEventListener("click", () => {
      const id = state.actionMenuCardId;
      const file = id && sampleActive() ? diagramLinks.linked(id)[0] : null;
      if (sampleActive() && !file) return;
      closeCardActionMenu();
      if (file) openLinkedDiagram(file, id);
      else if (id) {
        diagramReturnTicket = id;
        diagramReturnPanel = false;
        ensureDiagrams().gallery.showForTicket(id);
      }
    });
    elements.deleteCardActionButton.addEventListener("click", deleteCardFromActionMenu);
    elements.cardActionMenu.addEventListener("keydown", handleCardActionMenuKeydown);
    document.addEventListener("pointerdown", dismissCardActionMenuOnOutsideClick);
    document.addEventListener("pointerdown", dismissBoardTools);
    document.addEventListener("focusin", dismissBoardTools);
    document.addEventListener("dragend", finishCardDrag);
    window.addEventListener("blur", finishCardDrag);
    if (standalone) {
      const check = () => {
        if (document.visibilityState === "hidden" || !state.project?.place || sampleActive()) return;
        const ready = diagramEditor?.store.getState().file?.fileId ? diagramEditor.flush() : Promise.resolve();
        void Promise.resolve(ready).then(() => vscode.postMessage({ type: "projectCheck" })).catch((error) => showToast(error.message || String(error), "warning"));
      };
      const github = () => {
        if (document.visibilityState === "hidden" || !projectGithubActive || !projectGithubSigned || !projectGithubInstallRefresh) return;
        projectGithubInstallRefresh = false;
        void loadProjectGithubRepositories();
      };
      window.addEventListener("focus", () => { check(); github(); });
      document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") { check(); github(); } });
    }
    document.querySelectorAll("[data-close-dialog]").forEach((button) => {
      button.addEventListener("click", () => {
        const dialog = button.closest("dialog");
        if (dialog !== elements.cardDialog) dialog.close();
      });
    });
    const guide = document.getElementById("startGuideDialog");
    guide?.addEventListener("click", (event) => {
      if (event.target !== guide) return;
      const bounds = guide.getBoundingClientRect();
      if (event.clientX < bounds.left || event.clientX >= bounds.right || event.clientY < bounds.top || event.clientY >= bounds.bottom) guide.close();
    });

    elements.configBoardTitle.addEventListener("input", (event) => {
      state.config.workspace.boardTitle = model.normalizeText(event.target.value);
      if (state.project?.kind === "board") state.project = { ...state.project, name: state.config.workspace.boardTitle };
      markDirty("config");
      applyConfig();
      if (state.project || standalone && state.directoryHasSavedBoard) startScreen?.updateContinue();
    });
    elements.configBoardTitle.addEventListener("change", () => { elements.configBoardTitle.value = model.normalizeText(elements.configBoardTitle.value); });
    elements.configTimezone.addEventListener("input", (event) => {
      state.config.workspace.timezone = event.target.value;
      markDirty("config");
    });
    elements.configAccent.addEventListener("input", (event) => {
      state.config.appearance.accent = event.target.value;
      elements.configAccentValue.value = event.target.value;
      elements.configAccentReset.hidden = !boardAccent(event.target.value);
      markDirty("config");
      applyConfig();
    });
    elements.configAccentReset.addEventListener("click", () => {
      state.config.appearance.accent = "#f56843";
      elements.configAccent.value = "#f56843";
      elements.configAccentValue.value = "#f56843";
      elements.configAccentReset.hidden = true;
      markDirty("config");
      applyConfig();
      elements.configAccent.focus();
    });
    document.querySelectorAll("input[name='density']").forEach((input) => {
      input.addEventListener("change", (event) => {
        if (event.target.checked) {
          state.config.appearance.density = event.target.value;
          markDirty("config");
          applyConfig();
        }
      });
    });

    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && document.querySelector("dialog:modal")) return;
      if (event.key === "Escape" && !elements.analyticsMoreMenu.hidden) {
        event.preventDefault(); event.stopPropagation(); closeAnalyticsMore(true); return;
      }
      if (event.key === "Escape" && elements.analyticsFiltersToggle.getAttribute("aria-expanded") === "true" && window.matchMedia("(max-width: 760px)").matches) {
        event.preventDefault(); event.stopPropagation(); closeAnalyticsFilters(); return;
      }
      if (event.key === "Escape" && !elements.cardPanelMenu.hidden) {
        ticketPanel.onKeydown(event);
        return;
      }
      if (event.key === "Escape" && event.target instanceof HTMLSelectElement
          && window.CSS?.supports?.("selector(select:open)") && event.target.matches(":open")) return;
      if (event.key === "Escape" && !elements.filtersPopover.hidden) {
        event.preventDefault();
        event.stopPropagation();
        closeFilters({ restoreFocus: true });
        return;
      }
      if (event.key === "Escape" && !elements.boardActionsMenu.hidden) {
        event.preventDefault();
        event.stopPropagation();
        closeBoardActions({ restoreFocus: true });
        return;
      }
      if (event.key === "Escape" && event.target === elements.searchInput
          && elements.boardSearchControl.classList.contains("is-mobile-open")) {
        event.preventDefault();
        elements.searchInput.value = "";
        renderBoard();
        hideMobileSearch({ restoreFocus: true });
        return;
      }
      if (event.key === "Escape" && !elements.cardActionMenu.hidden) {
        event.preventDefault();
        event.stopPropagation();
        closeCardActionMenu({ restoreFocus: true });
        return;
      }
      if (event.key === "Escape" && state.draggedCardId) {
        finishCardDrag();
        return;
      }
      if (event.key === "Escape" && elements.cardDialog.open) {
        ticketPanel.onKeydown(event);
        return;
      }
      if (event.key === "Escape" && !elements.analyticsDrilldownPanel.hidden) {
        event.preventDefault(); event.stopPropagation(); closeAnalyticsDrilldown(); return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        if (state.currentView === "diagrams") {
          void diagramEditor?.save();
          return;
        }
        if (ticketPanel.pending() || state.dirtyBoard || state.dirtyConfig) {
          persistChanges({ manual: true });
        }
      }
      handleBoardShortcut(event);
    });
    document.addEventListener("pointerdown", (event) => {
      if (!elements.analyticsMoreMenu.hidden && !event.target.closest(".reports-more")) closeAnalyticsMore();
      if (elements.analyticsFiltersToggle.getAttribute("aria-expanded") === "true" && window.matchMedia("(max-width: 760px)").matches
          && !event.target.closest("#analyticsFilters")) closeAnalyticsFilters();
    });

    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") {
        leaveProject();
        if (state.dirtyBoard || state.dirtyConfig) persistChanges();
      }
      if (document.visibilityState === "hidden" && state.project?.place === "github") {
        const ready = diagramEditor?.store.getState().file?.fileId ? diagramEditor.flush() : Promise.resolve();
        void Promise.resolve(ready).then(() => projectRequest("projectFlush")).catch((error) => showToast(error.message || String(error), "warning"));
      }
    });

    window.addEventListener("beforeunload", (event) => {
      const covered = leaveProject();
      const boardDirty = state.dirtyBoard || state.dirtyConfig;
      if (hasUnsavedLocalWork() && !(state.project && state.project.persistent !== false && (!boardDirty || covered.board)
          && (!diagramEditor?.hasUnsavedWork() || covered.diagram) && !state.storageRecovery && !state.saveOutcomeUnknown)
          || !sampleActive() && (ticketPanel.pending() || suspendedCardDirty(state.sampleCard) || state.editingColumnId
          || (state.storageMode === "draft" && state.needsExport) || memoryDiagram(state.project))) {
        event.preventDefault();
        event.returnValue = "";
      }
    });
    window.addEventListener("pagehide", () => {
      leaveProject();
      if (state.project?.place === "github") {
        if (state.dirtyBoard || state.dirtyConfig) persistChanges();
        void projectRequest("projectFlush");
      }
    });
    window.addEventListener("resize", () => {
      const selected = state.mobileColumn;
      closeCardActionMenu();
      revealMobileColumn({ instant: true });
      positionFilters();
      layoutBoardMembers();
      window.requestAnimationFrame(() => {
        if (window.innerWidth <= 760 && state.board?.columns.some((column) => column.id === selected)) {
          selectMobileColumn(selected);
        }
      });
    });
    document.addEventListener("scroll", handleCardActionMenuScroll, true);
  }

  function handleBoardShortcut(event) {
    const key = typeof event.key === "string" ? event.key.toLowerCase() : "";
    const target = event.target instanceof Element ? event.target : document.activeElement;
    if (event.altKey && ["arrowleft", "arrowright", "arrowup", "arrowdown"].includes(key)) {
      const card = target?.closest?.(".kanban-card[data-card-id]");
      if (!card || state.currentView !== "board" || !state.board || elements.boardView.hidden
          || document.querySelector("dialog:modal")) return;
      event.preventDefault();
      event.stopPropagation();
      if (boardSwitch) return;
      if (event.isComposing || event.repeat || event.ctrlKey || event.metaKey) return;
      const found = model.findCard(state.board, card.dataset.cardId);
      if (!found) return;
      if (key === "arrowup" || key === "arrowdown") {
        const up = key === "arrowup";
        const visible = [...card.closest(".card-list").querySelectorAll(".kanban-card[data-card-id]:not(.is-filtered-out)")];
        const visibleIndex = visible.findIndex((item) => item.dataset.cardId === card.dataset.cardId);
        const neighbor = visible[visibleIndex + (up ? -1 : 1)];
        if (!neighbor) {
          setStatus(`No further ticket ${up ? "above" : "below"}.`);
          return;
        }
        const neighborIndex = found.column.cards.findIndex((item) => item.id === neighbor.dataset.cardId);
        const targetIndex = neighborIndex + (up ? 0 : 1);
        try {
          moveTicket(card.dataset.cardId, found.column.id, targetIndex);
          focusCard(card.dataset.cardId);
          setStatus(`${card.dataset.cardId} moved ${up ? "up" : "down"} in ${found.column.label}.`);
        } catch (error) {
          showError(error);
        }
        return;
      }
      const columnIndex = state.board.columns.findIndex((column) => column.id === found.column.id);
      const destination = state.board.columns[columnIndex + (key === "arrowleft" ? -1 : 1)];
      if (!destination) {
        setStatus(`No further column to the ${key === "arrowleft" ? "left" : "right"}.`);
        return;
      }
      if (state.ticketColumnFilter && state.ticketColumnFilter !== destination.id) state.ticketColumnFilter = null;
      try {
        moveTicket(card.dataset.cardId, destination.id);
        selectMobileColumn(destination.id, { force: true });
        focusCard(card.dataset.cardId);
        setStatus(`${card.dataset.cardId} moved to ${destination.label}`);
      } catch (error) {
        showError(error);
      }
      return;
    }
    if (state.currentView !== "board" || elements.boardView.hidden || (!state.board && !standalone && !state.diagramWorkspace)
        || event.defaultPrevented || event.isComposing || event.repeat || event.ctrlKey || event.metaKey) return;
    if (event.altKey) return;
    if (target?.isContentEditable || target?.closest?.(
      'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="searchbox"], [role="combobox"]',
    ) || document.querySelector("dialog:modal") || state.editingColumnId || state.draggedCardId
        || !elements.cardActionMenu.hidden) return;
    if (boardSwitch && !boardSwitch.preview && key !== "n" && key !== "/") return;
    if (key !== "n" && key !== "/") {
      if (boardOpening && standalone && (!state.board || boardSwitch?.preview) && !state.quickAdd && !boardQuickAddPending
          && (target === document.body || target?.id === "startNewBoardButton") && typeof event.key === "string"
          && event.key.length === 1 && event.key !== " ") {
        event.preventDefault();
        openQuickAdd(globalQuickAddColumn(), elements.addCardButton);
        const title = state.quickAddNode?.querySelector("textarea");
        if (title) {
          title.value = event.key;
          title.dispatchEvent(new Event("input", { bubbles: true }));
        }
      }
      return;
    }
    if (key === "n") {
      if (boardSwitch && !boardSwitch.preview) return;
      if (elements.addCardButton.disabled) return;
      event.preventDefault();
      openQuickAdd(globalQuickAddColumn(), elements.addCardButton);
    } else if (state.board && !boardSwitch && !elements.searchInput.disabled) {
      event.preventDefault();
      showMobileSearch();
    }
  }

  function placeWorkspaceControls() {
    const workspace = ["board", "settings", "analytics"].includes(state.currentView);
    const context = state.currentView === "settings" ? state.settingsContext : state.currentView;
    const active = document.activeElement;
    const preview = Boolean(boardSwitch?.preview);
    elements.appShell.dataset.boardLoaded = String(Boolean(state.board));
    elements.appShell.dataset.diagramWorkspace = String(Boolean(state.diagramWorkspace));
    elements.appShell.dataset.project = String(Boolean(state.project));
    elements.appShell.dataset.view = state.currentView;
    elements.boardWorkspace.hidden = !workspace;
    elements.boardToolbar.dataset.view = context;
    elements.boardToolGroup.hidden = context !== "board" || !state.board && !standalone && !state.diagramWorkspace
      || standalone && !state.board && (!elements.folderRecoveryPanel.hidden || directoryNeedsPermission() || elements.welcomePanel.dataset.state === "error");
    for (const control of [elements.boardSearchControl, elements.showSearchButton, elements.filtersToggle, elements.boardAnalyticsButton, elements.boardLinkDiagramsButton]) {
      control.hidden = !state.board || preview;
    }
    if (!state.board || preview) elements.boardMembers.hidden = true;
    elements.boardOpenProjectButton.hidden = !standalone || Boolean(state.project || state.board || state.directoryFolderOpen);
    elements.addCardButton.disabled = !state.board && !standalone && !state.diagramWorkspace;
    elements.boardAnalyticsTools.hidden = context !== "analytics" || !state.board;
    elements.filterSummary.hidden = context !== "board" || !boardHasFilters();
    elements.boardSettingsButton.setAttribute("aria-expanded", String(state.currentView === "settings"));
    elements.boardSettingsButton.setAttribute("aria-controls", "settingsView");
    elements.boardSettingsButton.setAttribute("aria-haspopup", "dialog");
    elements.boardTab.querySelector(".view-tab-label").textContent = "Board";
    elements.boardTab.setAttribute("aria-label", "Board");
    elements.globalViewTabs.hidden = standalone;
    elements.boardRenameButton.hidden = !state.board || isDraft();
    elements.draftRenameButton.hidden = !isDraft();
    elements.boardSettingsButton.hidden = !state.board || preview;
    elements.connectButton.hidden = standalone && !state.board && !state.directoryCanChoose;
    elements.newBoardButton.hidden = !standalone || !state.board;
    elements.openAnotherBoardButton.hidden = !standalone || !state.board || (!sampleActive() && !hasProviderStorage());
    elements.projectSaveButton.hidden = !state.board || sampleActive() || isDraft() || elements.saveButton.disabled;
    elements.connectOneDriveMenuButton.hidden = true;
    elements.connectGoogleDriveMenuButton.hidden = !standalone || !googleDriveAvailable || sampleActive() || Boolean(state.board);
    elements.reloadButton.hidden = !state.board || isDraft() || sampleActive();
    if (!standalone && !state.board) elements.disconnectBoardButton.hidden = true;
    elements.sampleFilesButton.hidden = !sampleActive();
    elements.sampleStartOwnButton.hidden = !sampleActive();
    elements.draftSaveShortcut.hidden = !isDraft() || state.currentView === "diagrams";
    elements.saveState.hidden = !state.board && elements.saveState.dataset.state !== "error"
      && !(state.directoryFolderOpen && state.directoryFolderKind === "diagram" && elements.saveState.dataset.state === "saved");
    elements.saveButton.hidden = sampleActive() || !state.board || elements.saveButton.disabled || state.currentView === "diagrams";
    if (state.mergeConflicts.some(model.fieldQuestion)) elements.saveButton.hidden = true;
    if (state.project) {
      elements.draftRenameButton.hidden = true;
      elements.boardRenameButton.hidden = true;
      elements.projectRenameButton.hidden = false;
      elements.projectPlaceButton.hidden = false;
      elements.draftSaveShortcut.hidden = Boolean(state.project.place);
      elements.saveButton.hidden = true;
      elements.projectSaveButton.hidden = !projectGithubCanSave();
      elements.draftSaveButton.hidden = true;
      elements.reloadButton.hidden = true;
      elements.exportBundleButton.hidden = !state.board && state.currentView !== "diagrams";
      elements.exportBundleButton.querySelector("span").textContent = "Download a copy";
      elements.disconnectBoardButton.hidden = true;
      elements.projectDisconnectButton.hidden = !["onedrive", "github"].includes(state.project.place);
      elements.projectDisconnectButton.querySelector("span").textContent = `Sign out of ${state.project.place === "github" ? "GitHub" : "OneDrive"}`;
      elements.projectRemoveButton.hidden = false;
      updateProjectBar();
    } else {
      elements.projectRenameButton.hidden = true;
      elements.projectPlaceButton.hidden = !standalone || !(state.board && state.directoryHasSavedBoard) && !(state.directoryFolderOpen && state.directoryFolderKind === "diagram")
        && !(state.currentView === "diagrams" && diagramEditor?.store.getState().file?.draft);
      elements.projectDisconnectButton.hidden = true;
      elements.projectRemoveButton.hidden = !standalone || !state.directoryHasSavedBoard || !(state.board || state.directoryFolderOpen && state.directoryFolderKind === "diagram");
      if (standalone && state.directoryHasSavedBoard) elements.disconnectBoardButton.hidden = true;
      elements.exportBundleButton.querySelector("span").textContent = "Download a copy";
      updateProjectBar();
    }
    elements.boardActionsToggle.disabled = boardOpening || Boolean(boardSwitch && !preview);
    if (state.board) {
      if (standalone && !hasProviderStorage()) elements.connectButton.setAttribute("aria-label", "Open a project");
      else elements.connectButton.removeAttribute("aria-label");
      if (standalone && elements.connectButton.nextElementSibling !== elements.openAnotherBoardButton) {
        elements.boardActionsMenu.insertBefore(elements.connectButton, elements.openAnotherBoardButton);
      }
    } else {
      elements.connectButton.removeAttribute("aria-label");
      if (standalone && elements.connectButton.nextElementSibling !== elements.connectGoogleDriveMenuButton) {
        elements.boardActionsMenu.insertBefore(elements.connectButton, elements.connectGoogleDriveMenuButton);
      }
    }
    if (standalone) {
      elements.connectButton.hidden = sampleActive();
      elements.connectButtonLabel.textContent = standaloneConnectLabel();
      if (state.rootName && !hasProviderStorage()) elements.connectButton.title = state.rootName;
      else elements.connectButton.removeAttribute("title");
      const header = document.getElementById("startHeader");
      const nav = document.getElementById("startNav");
      const home = document.getElementById("startHomeLink");
      const guide = document.getElementById("startGuideButton");
      const theme = document.getElementById("startThemeButton");
      const utilities = header.querySelector(".start-utilities");
      const landingVisible = state.currentView === "home";
      if (landingVisible) {
        if (home.parentElement !== nav) nav.prepend(home);
        if (nav.parentElement !== header) header.insertBefore(nav, header.querySelector(".site-links"));
        if (guide.parentElement !== utilities) utilities.prepend(guide);
        if (theme.parentElement !== utilities) utilities.append(theme);
        elements.boardMarkSlot.querySelector(".brand-mark").hidden = false;
        header.hidden = false;
      } else {
        header.hidden = true;
        if (home.parentElement !== elements.boardMarkSlot) elements.boardMarkSlot.append(home);
        if (nav.parentElement !== elements.workspaceNavSlot) elements.workspaceNavSlot.append(nav);
        nav.hidden = false;
        if (theme.parentElement !== elements.workspaceThemeSlot) elements.workspaceThemeSlot.append(theme);
        if (guide.parentElement !== header) header.append(guide);
        elements.boardMarkSlot.querySelector(".brand-mark").hidden = true;
      }
    }
    const menu = elements.boardActionsMenu;
    const items = [...menu.children];
    let last = -1;
    let divider = -1;
    items.forEach((item, index) => {
      if (item.classList.contains("menu-divider")) {
        item.hidden = true;
        divider = index;
      } else if (!item.hidden && !item.disabled) {
        if (last >= 0 && divider >= 0) items[divider].hidden = false;
        last = index;
        divider = -1;
      }
    });
    if (elements.settingsView.open) placeDrawerNotices();
    if (preview) {
      elements.boardOpenProjectButton.hidden = true;
      elements.projectRenameButton.hidden = true;
      elements.projectPlaceButton.hidden = true;
      elements.projectSaveButton.hidden = true;
      elements.projectRemoveButton.hidden = true;
      elements.projectDisconnectButton.hidden = true;
      elements.exportBundleButton.hidden = true;
      elements.draftSaveShortcut.hidden = true;
      elements.saveState.hidden = true;
      elements.draftBoardHeading.hidden = false;
      elements.connectedBoardHeading.hidden = true;
      elements.draftBoardTitle.hidden = false;
      elements.boardTitle.hidden = true;
      elements.draftBoardStatus.hidden = true;
      elements.draftMetaDivider.hidden = true;
      elements.draftSaveButton.hidden = true;
      elements.boardView.setAttribute("aria-labelledby", "draftBoardTitle");
      elements.draftBoardTitle.textContent = "Untitled project";
      setProjectName("Untitled project");
    }
    if (active instanceof HTMLElement && active.isConnected && active !== document.body
        && active.getClientRects().length && document.activeElement !== active) active.focus({ preventScroll: true });
  }

  function openBoardActions() {
    closeFilters();
    elements.boardActionsMenu.hidden = false;
    elements.boardActionsToggle.setAttribute("aria-expanded", "true");
    boardActionItems()[0]?.focus();
  }

  function closeBoardActions({ restoreFocus = false } = {}) {
    if (elements.boardActionsMenu.hidden) return;
    elements.boardActionsMenu.hidden = true;
    elements.boardActionsToggle.setAttribute("aria-expanded", "false");
    if (restoreFocus) elements.boardActionsToggle.focus();
  }

  function boardActionItems() {
    return [...elements.boardActionsMenu.querySelectorAll("button:not([hidden]):not(:disabled)")]
      .filter((button) => getComputedStyle(button).display !== "none");
  }

  function focusBoardAction(button) {
    if (button?.getClientRects().length) button.focus();
    else if (elements.boardActionsToggle.getClientRects().length) elements.boardActionsToggle.focus();
  }

  function handleBoardActionsKeydown(event) {
    const items = boardActionItems();
    const current = items.indexOf(document.activeElement);
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const direction = event.key === "ArrowDown" ? 1 : -1;
      items[(current + direction + items.length) % items.length]?.focus();
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      (event.key === "Home" ? items[0] : items.at(-1))?.focus();
    } else if (event.key === "Tab") {
      closeBoardActions({ restoreFocus: true });
    }
  }

  function openFilters({ focus = "area" } = {}) {
    closeBoardActions();
    hideMobileSearch();
    elements.filtersPopover.hidden = false;
    elements.filtersToggle.setAttribute("aria-expanded", "true");
    elements.boardMembers.querySelector(".board-person-overflow")?.setAttribute("aria-expanded", "true");
    positionFilters();
    (focus === "assignee" ? elements.assigneeFilter : elements.areaFilter).focus();
  }

  function positionFilters() {
    if (elements.filtersPopover.hidden) return;
    const button = elements.filtersToggle.getBoundingClientRect();
    const group = elements.boardToolGroup.getBoundingClientRect();
    const width = elements.filtersPopover.getBoundingClientRect().width;
    const left = Math.max(0, Math.min(button.left - group.left, group.width - width));
    elements.filtersPopover.style.setProperty("--filters-left", `${left}px`);
  }

  function closeFilters({ restoreFocus = false } = {}) {
    if (elements.filtersPopover.hidden) return;
    elements.filtersPopover.hidden = true;
    elements.filtersToggle.setAttribute("aria-expanded", "false");
    elements.boardMembers.querySelector(".board-person-overflow")?.setAttribute("aria-expanded", "false");
    if (restoreFocus) elements.filtersToggle.focus();
  }

  function dismissBoardTools(event) {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (!target.closest("#filtersPopover, #filtersToggle, .board-person-overflow")) closeFilters();
    if (!target.closest("#boardActionsMenu, #boardActionsToggle, dialog")) closeBoardActions();
    if (!target.closest("#boardSearchControl, #showSearchButton, #filtersPopover, #filtersToggle")) hideMobileSearch();
  }

  function showMobileSearch() {
    closeFilters();
    closeBoardActions();
    elements.boardSearchControl.classList.add("is-mobile-open");
    elements.showSearchButton.setAttribute("aria-expanded", "true");
    elements.showSearchButton.setAttribute("aria-label", "Close search");
    elements.showSearchButton.querySelector("use").setAttribute("href", "#board-close");
    elements.searchInput.focus();
    layoutBoardMembers();
  }

  function hideMobileSearch({ restoreFocus = false } = {}) {
    if (!elements.boardSearchControl.classList.contains("is-mobile-open")) return;
    elements.boardSearchControl.classList.remove("is-mobile-open");
    elements.showSearchButton.setAttribute("aria-expanded", "false");
    elements.showSearchButton.setAttribute("aria-label", "Show search");
    elements.showSearchButton.querySelector("use").setAttribute("href", "#board-search");
    if (restoreFocus) elements.showSearchButton.focus();
    layoutBoardMembers();
  }

  function populateColumnSelect() {
    const selected = elements.cardColumn.value;
    elements.cardColumn.replaceChildren();
    currentColumns().forEach((column) => {
      const option = document.createElement("option");
      option.value = column.id;
      option.textContent = column.label;
      elements.cardColumn.append(option);
    });
    if (currentColumns().some((column) => column.id === selected)) elements.cardColumn.value = selected;
  }

  function currentColumns() {
    if (boardSwitch?.preview) return boardSwitch.preview.columns.map(({ id, label }) => ({ id, label }));
    if (state.board) {
      return state.board.columns.map(({ id, label }) => ({ id, label }));
    }
    return state.config.columns.map(({ id, name }) => ({ id, label: name }));
  }

  function firstColumnId() {
    return currentColumns()[0]?.id || "";
  }

  function globalQuickAddColumn() {
    return window.innerWidth <= 760 && displayBoard()?.columns.some((column) => column.id === state.mobileColumn)
      ? state.mobileColumn : firstColumnId();
  }

  function directoryNeedsPermission() {
    return state.directoryHasSavedBoard && ["prompt", "denied", "unknown"].includes(state.directoryPermission);
  }

  function directoryBlocked() {
    return standalone && !state.board && !sampleActive() && (directoryNeedsPermission()
      || ["folder-not-found", "permission"].includes(boardTroubleState?.failure?.code));
  }

  function guardDirectoryAccess() {
    if (!directoryBlocked()) return false;
    if (state.currentView === "home") setView("board");
    if (directoryNeedsPermission()) showDirectoryPermission();
    else syncBoardTroubleSurface();
    const missing = boardTroubleState?.failure?.code === "folder-not-found";
    (missing ? elements.welcomeConnectButton : elements.welcomeRetryButton).focus({ preventScroll: true });
    return true;
  }

  function displayBoard() {
    if (boardSwitch?.preview) return boardSwitch.preview;
    if (state.board) return state.board;
    if (!standalone && !state.diagramWorkspace || state.directoryOpening || directoryNeedsPermission()
        || !elements.folderRecoveryPanel.hidden || elements.welcomePanel.dataset.state === "error") return null;
    if (!boardPreview) boardPreview = model.parseBoard(model.createDraftBundle().boardSource);
    return boardPreview;
  }

  function beginBoardSwitch(kind, { preview = false, target = null } = {}) {
    if (boardSwitch) return boardSwitch;
    const bundle = preview ? model.createDraftBundle({ timeZone: model.computerTimeZone() }) : null;
    boardSwitch = {
      kind, target, preview: bundle ? model.parseBoard(bundle.boardSource) : null,
      config: bundle ? model.parseConfig(bundle.configSource) : null,
      previousProject: state.project, previousStatus: state.projectStatus, previousFailure: state.projectFailure,
      previousUi: preview && state.board ? boardUi() : null, previousMobileColumn: state.mobileColumn,
      previousQuickAdd: state.quickAdd ? { ...state.quickAdd } : null,
      previousQuickAddOpener: state.quickAddOpener,
      previousCardId: preview && state.board && elements.cardDialog.open ? state.editingCardId : null,
      projectMessages: [], cleared: false,
    };
    if (preview && state.board) {
      closeQuickAdd({ keepPending: true });
      state.mobileColumn = firstColumnId();
      clearTicketFilters();
      state.editingColumnId = null;
      state.editingColumnValue = "";
      state.editingColumnError = "";
      clearColumnHeaderValidation();
      if (elements.cardDialog.open) closeCardDialog({ restore: false, force: true });
      if (state.draggedCardId) finishCardDrag();
      closeCardActionMenu();
    }
    if (state.board) {
      elements.boardView.inert = !preview;
      elements.boardToolGroup.inert = !preview;
      elements.cardDialog.inert = true;
    }
    if (state.draggedCardId) finishCardDrag();
    if (preview) {
      renderBoard({ animate: false });
      updateDraftControls();
      placeWorkspaceControls();
    } else if (state.board) placeWorkspaceControls();
    return boardSwitch;
  }

  function finishBoardSwitch({ restore = false, switching = boardSwitch } = {}) {
    if (!switching || boardSwitch !== switching) return;
    boardSwitch = null;
    elements.boardView.inert = false;
    elements.boardToolGroup.inert = false;
    elements.cardDialog.inert = false;
    if (restore) {
      state.project = switching.previousProject;
      state.projectStatus = switching.previousStatus;
      state.projectFailure = switching.previousFailure;
      if (switching.preview) {
        if (state.board) closeQuickAdd({ keepPending: true });
        state.mobileColumn = state.board?.columns.some((column) => column.id === switching.previousMobileColumn)
          ? switching.previousMobileColumn : state.board?.columns[0]?.id || firstColumnId();
        restoreBoardUi(switching.previousUi, { view: false });
      }
      if (switching.previousQuickAdd && state.board) {
        openQuickAdd(switching.previousQuickAdd.columnId, switching.previousQuickAddOpener, { focus: false });
        if (state.quickAddNode) {
          const title = state.quickAddNode.querySelector("textarea");
          title.value = switching.previousQuickAdd.title;
          state.quickAdd.title = switching.previousQuickAdd.title;
        }
      }
      if (state.board) {
        renderBoard({ animate: false });
        updateDraftControls();
        placeWorkspaceControls();
        applyConfig();
        if (switching.previousCardId) openCardDialog(switching.previousCardId);
      }
      return;
    }
    for (const message of switching.projectMessages) {
      if (switching.target && message.project?.id && switching.target !== message.project.id) continue;
      if (state.project && message.project && state.project.id !== message.project.id) continue;
      if (state.project && state.project.id !== switching.previousProject?.id
          && (!message.project || message.project.id === switching.previousProject?.id)) continue;
      if (switching.kind === "folder" && !state.project && message.project) continue;
      handleExtensionMessage({ data: message });
    }
    if (switching.cleared && !state.board) resetProjectSurface();
  }

  function boardSwitchMatches(payload) {
    if (!boardSwitch) return false;
    if (boardSwitch.target && payload.project?.id && boardSwitch.target !== payload.project.id) return false;
    return true;
  }

  function isDraft() {
    return standalone && state.storageMode === "draft";
  }

  function projectStatus() {
    return typeof state.projectStatus === "string" ? state.projectStatus : state.projectStatus?.state ?? "local";
  }

  function projectBoardPending() {
    return Boolean(state.dirtyBoard || state.dirtyConfig || state.saveInFlight || ticketPanel.pending());
  }

  function projectBarStatus() {
    let status = projectStatus();
    if (status === "saved" && projectBoardPending()) status = "saving";
    if (state.projectFailure) status = "error";
    return status;
  }

  function refreshDiagramContext(force = false, { gallery = true } = {}) {
    const key = state.project ? `project:${state.project.id}:${state.project.place || "local"}:${state.project.name || ""}`
      : `${state.storageMode}:${state.rootName || state.directoryFolderName || ""}`;
    if (!force && key === diagramContextKey) return;
    diagramContextKey = key;
    if (standalone && !state.board) diagramLinks.start(state.project?.id || state.directoryFolderName || null, { poll: true });
    if (gallery) diagramGallery?.refreshContext();
  }

  function resetProjectSurface({ preserveBoard = false } = {}) {
    if (boardSwitch && !preserveBoard) {
      boardSwitch.cleared = true;
      return;
    }
    projectFieldSnapshots.clear();
    diagramEditor?.forceClose?.();
    diagramGallery?.refreshContext({ reset: true });
    diagramLinks.reset();
    diagramLinkQueues.clear();
    linkedTickets.clear();
    diagramContextKey = "";
    diagramReturnTicket = null;
    diagramReturnPanel = false;
    diagramTransitionFile = null;
    diagramPickerTicket = null;
    diagramPanelSignature = "";
    diagramTraySignature = null;
    if (diagramTrayOpen) toggleDiagramTray(false);
    clearTicketFilters();
    if (state.board && !preserveBoard) showDisconnectedBoard({ silent: true });
    else if (!preserveBoard) {
      closeQuickAdd();
      state.pendingNewCard = false;
      state.editingCardId = null;
      elements.folderRecoveryPanel.hidden = true;
      elements.welcomePanel.hidden = true;
      renderBoard();
      updateDraftControls();
    }
    startScreen?.updateContinue();
  }

  function projectRequest(type, data = {}) {
    return ensureDiagrams().editor.request(type, data);
  }

  function projectPlaceDefaultName() {
    const title = state.board ? state.config.workspace.boardTitle : "";
    return state.project?.name || state.project?.diagramTitle || (title !== "Untitled board" ? title : "")
      || (state.directoryFolderOpen ? state.directoryFolderName : "") || "Untitled project";
  }

  function projectPlaceName() {
    return elements.projectPlaceName.value.trim() || projectPlaceDefaultName();
  }

  function syncProjectPlaceName() {
    if (!elements.projectPlaceDialog.open || projectPlaceMode !== "place") return;
    if (!projectPlaceNameEdited) {
      const name = projectPlaceDefaultName();
      if (elements.projectPlaceName.value !== name) elements.projectPlaceName.value = name;
    }
    if (projectGithubActive && !projectGithubFolderEdited) {
      const folder = projectGithubDefaultFolder();
      if (elements.projectGithubFolder.value !== folder) elements.projectGithubFolder.value = folder;
    }
  }

  function projectConflictPicture(node, source, label) {
    const links = window.LedgerBoardDiagramLinks;
    node.replaceChildren();
    if (!source) return;
    const dark = document.documentElement.classList.contains("dark");
    const draw = () => {
      const description = links.describeThumbnail(source, dark);
      node.replaceChildren(links.svg(description, label));
    };
    window.LedgerBoardDiagramAssets.loadModel();
    if (window.LedgerBoardDiagram?.renderPage) draw();
    else void window.LedgerBoardDiagramAssets.loadThumbnailsAsync().then(draw);
  }

  function projectBusy() {
    const active = document.activeElement;
    return Boolean(active?.matches?.('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="searchbox"], [role="combobox"]')
      || active?.isContentEditable || state.editingColumnId || state.draggedCardId
      || diagramEditor?.store.hasOpenGesture?.() || document.getElementById("studioCanvasHost")?.matches("[data-gesture], [data-editing]")
      || [...document.querySelectorAll("dialog:modal")].some((dialog) => dialog !== elements.projectConflictDialog)
      || !elements.boardActionsMenu.hidden || !elements.filtersPopover.hidden || !elements.cardActionMenu.hidden
      || document.querySelector('.studio-menu:not([hidden]), .studio-popover:not([hidden])'));
  }

  function projectConflictTime(value, where) {
    const date = typeof value === "number" ? value : Date.parse(value);
    const place = state.project?.place === "github" ? "in GitHub" : state.project?.place === "onedrive" ? "in OneDrive" : "in the file";
    if (!Number.isFinite(date)) return where === "here" ? "here, just now" : place;
    if (where === "here" && Date.now() - date < 60_000) return "here, just now";
    return `${where === "here" ? "here" : place}, ${new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(date)}`;
  }

  function renderProjectDecision({ title, copy, choices = [], keep = null, count = "", all = null, details = null } = {}) {
    const wasOpen = elements.projectConflictDialog.open;
    const previous = elements.projectConflictTitle.textContent;
    elements.projectConflictDialog.dataset.kind = model.fieldQuestion(projectConflicts.get(projectConflictPath)) ? "field" : "diagram";
    elements.projectConflictTitle.textContent = title;
    if (copy instanceof Node) elements.projectConflictCopy.replaceChildren(copy);
    else elements.projectConflictCopy.textContent = copy;
    elements.projectConflictCount.textContent = count;
    elements.projectConflictCount.hidden = !count;
    elements.projectConflictPictures.hidden = !choices.length;
    elements.projectConflictMine.hidden = !choices.some((choice, index) => (choice.id || (index ? "other" : "mine")) === "mine");
    elements.projectConflictOther.hidden = !choices.some((choice, index) => (choice.id || (index ? "other" : "mine")) === "other");
    projectDecisionActions.clear();
    for (const [index, choice] of choices.slice(0, 2).entries()) {
      const id = choice.id || (index ? "other" : "mine");
      const button = id === "other" ? elements.projectConflictOther : elements.projectConflictMine;
      const content = id === "other" ? elements.projectConflictOtherPicture : elements.projectConflictMinePicture;
      const label = id === "other" ? elements.projectConflictOtherLabel : elements.projectConflictMineLabel;
      const time = id === "other" ? elements.projectConflictOtherTime : elements.projectConflictMineTime;
      button.style.order = String(index);
      label.textContent = choice.label || (index ? "The other one" : "Mine");
      time.textContent = choice.when || "";
      time.hidden = !choice.when;
      content.dataset.kind = choice.kind || "value";
      content.replaceChildren();
      if (choice.kind === "picture") projectConflictPicture(content, choice.source, choice.title || label.textContent);
      else if (choice.content instanceof Node) content.append(choice.content);
      else if (choice.content !== undefined) content.textContent = String(choice.content);
      button.setAttribute("aria-label", choice.accessible || (choice.kind === "picture" && choice.when
        ? `${label.textContent}, ${choice.when}` : label.textContent));
      button.setAttribute("aria-describedby", `${content.id} ${time.id}`);
      if (choice.action) projectDecisionActions.set(id, choice.action);
    }
    elements.projectConflictBoth.hidden = !keep;
    elements.projectConflictBothCopy.hidden = !keep?.copy;
    elements.projectConflictBoth.dataset.kind = keep?.kind || "";
    if (keep) {
      elements.projectConflictBoth.textContent = keep.label || "Keep both";
      elements.projectConflictBothCopy.textContent = keep.copy || "";
      if (keep.action) projectDecisionActions.set("both", keep.action);
    }
    elements.projectConflictAllMine.hidden = elements.projectConflictAllOther.hidden = !all;
    elements.projectConflictBulk.hidden = !all;
    if (all) {
      elements.projectConflictAllMine.textContent = all.mine || "Use mine for all";
      elements.projectConflictAllOther.textContent = all.other || "Use the others for all";
      if (all.mineAction) projectDecisionActions.set("all-mine", all.mineAction);
      if (all.otherAction) projectDecisionActions.set("all-other", all.otherAction);
    }
    elements.projectConflictDetails.hidden = !details;
    if (details) {
      elements.projectConflictTechnical.textContent = details.message || "";
      elements.projectConflictTechnical.hidden = !details.message;
      elements.projectConflictMarkdown.textContent = details.markdown || "";
      elements.projectConflictExport.hidden = !details.export;
      elements.projectConflictReview.hidden = !details.review;
    }
    if (!wasOpen || previous !== title) elements.projectConflictDetails.open = false;
    elements.projectConflictKeep.hidden = true;
    elements.projectConflictSave.hidden = true;
    elements.projectConflictLook.hidden = true;
    elements.projectConflictMessage.hidden = true;
    if (!elements.projectConflictDialog.open) {
      elements.projectConflictDialog.style.removeProperty("--project-conflict-top");
      delete elements.projectConflictDialog.dataset.positioned;
      if (!projectDecisionBusy && Date.now() >= projectDecisionReady) setProjectDecisionButtons(false);
      elements.projectConflictDialog.showModal();
      elements.projectConflictDialog.style.setProperty("--project-conflict-top", `${Math.max(14, elements.projectConflictDialog.getBoundingClientRect().top)}px`);
      elements.projectConflictDialog.dataset.positioned = "true";
    }
    if (!wasOpen || previous !== title || projectDecisionShown !== projectConflictPath) elements.projectConflictTitle.focus({ preventScroll: true });
    projectDecisionShown = projectConflictPath;
  }

  function runProjectDecision(action) {
    if (!action || projectDecisionBusy || Date.now() < projectDecisionReady) return;
    projectDecisionBusy = true;
    setProjectDecisionButtons(true);
    if (projectDecisionTimer) clearTimeout(projectDecisionTimer);
    Promise.resolve().then(action).catch(showError).finally(() => {
      projectDecisionBusy = false;
      projectDecisionReady = Date.now() + 300;
      projectDecisionTimer = setTimeout(() => setProjectDecisionButtons(false), 300);
    });
  }

  function setProjectDecisionButtons(disabled) {
    for (const button of [elements.projectConflictMine, elements.projectConflictOther, elements.projectConflictBoth,
      elements.projectConflictKeep, elements.projectConflictSave, elements.projectConflictLook,
      elements.projectConflictAllMine, elements.projectConflictAllOther]) button.disabled = disabled;
  }

  function projectDecisionItems(force = false) {
    return [...projectConflicts].filter(([, value]) => ["diagram", "board-deleted", "board-invalid"].includes(value.kind)
      || model.fieldQuestion(value) || ["bundle-invalid", "reference"].includes(value.kind)).filter(([, value]) => force || !value.held);
  }

  function freshFieldQuestion(value, previous) {
    if (!model.fieldQuestion(value) || !state.board || !value.field || value.field.split(".").some((part) =>
      ["__proto__", "constructor", "prototype"].includes(part))) return value;
    const live = model.questionValue({ board: state.board, config: state.config }, value);
    const snapshot = projectFieldSnapshots.get(value.id);
    if (snapshot && !model.sameMergeValue(live, snapshot.visible)) projectFieldSnapshots.delete(value.id);
    const local = projectFieldSnapshots.has(value.id) ? model.questionValue(snapshot.bundle, value) : live;
    if (model.sameMergeValue(local, value.external)) return null;
    const next = { ...value, local };
    if (value.kind === "delete-edit" && value.scope === "ticket") next.deleted = local === null ? "here" : value.external === null ? "there" : value.deleted;
    if (previous?.localChanged && model.sameMergeValue(previous.local, local)) next.localChanged = previous.localChanged;
    else if (previous && !model.sameMergeValue(previous.local, local)) next.localChanged = Date.now();
    return next;
  }

  function rememberProjectConflict(path, value) {
    if (!path || !value) return null;
    const previous = projectConflicts.get(path);
    const current = freshFieldQuestion(value, previous);
    if (!current) { projectConflicts.delete(path); return null; }
    projectConflicts.set(path, { ...current, ...(previous?.held ? { held: true } : {}) });
    return projectConflicts.get(path);
  }

  function holdProjectDecisions() {
    if (!projectConflictPath || !projectConflicts.has(projectConflictPath)) return null;
    const item = projectConflicts.get(projectConflictPath);
    for (const [id, value] of projectConflicts) if (!value.held) projectConflicts.set(id, { ...value, held: true });
    return item;
  }

  function closeProjectDecision() {
    holdProjectDecisions();
    elements.projectConflictDialog.close();
  }

  function projectDecisionCount(path, force) {
    if (!elements.projectConflictDialog.open) projectDecisionSession.clear();
    if (force) projectDecisionForce = true;
    if (path) projectDecisionSession.add(path);
    for (const [id] of projectDecisionItems(true)) projectDecisionSession.add(id);
    const total = projectDecisionSession.size;
    return total > 1 ? `${[...projectDecisionSession].indexOf(path) + 1} of ${total}` : "";
  }

  function decisionTitle(question) {
    if (question.scope === "ticket") return question.base?.title || question.title || question.ticketId;
    const path = question.field.split(".");
    if (["columns", "entities", "people"].includes(path[0])) return typeof question.base === "string" ? question.base
      : question.local || question.external || path[1];
    return path.at(-1);
  }

  function decisionField(question) {
    return { title: "title", description: "text", assignee: "person", priority: "priority", area: "label",
      column: "column", details: "details" }[question.field] || question.field.split(".").at(-1);
  }

  function decisionWords(value) {
    return typeof value === "string" ? value.match(/\s+|[^\s]+/g) || [] : [];
  }

  function decisionText(value, opposite) {
    const holder = document.createElement("span");
    if (!value) { holder.textContent = "No details"; return holder; }
    const words = decisionWords(value);
    const mine = words.filter((word) => /\S/.test(word));
    const other = decisionWords(opposite).filter((word) => /\S/.test(word));
    const matched = new Set();
    if (mine.length * other.length <= 160_000) {
      const lengths = Array.from({ length: mine.length + 1 }, () => new Uint16Array(other.length + 1));
      for (let left = mine.length - 1; left >= 0; left--) for (let right = other.length - 1; right >= 0; right--) {
        lengths[left][right] = mine[left] === other[right] ? lengths[left + 1][right + 1] + 1
          : Math.max(lengths[left + 1][right], lengths[left][right + 1]);
      }
      for (let left = 0, right = 0; left < mine.length && right < other.length;) {
        if (mine[left] === other[right]) { matched.add(left++); right++; }
        else if (lengths[left][right + 1] > lengths[left + 1][right]) right++;
        else left++;
      }
    } else {
      let right = 0;
      for (const [left, word] of mine.entries()) {
        const next = other.indexOf(word, right);
        if (next >= 0) { matched.add(left); right = next + 1; }
      }
    }
    let index = 0;
    for (let at = 0; at < words.length;) {
      const word = words[at];
      if (!/\S/.test(word)) { holder.append(document.createTextNode(word)); at++; continue; }
      if (matched.has(index++)) { holder.append(document.createTextNode(word)); at++; continue; }
      const start = at++;
      let end = start;
      while (at < words.length && !/\S/.test(words[at])) at++;
      while (at < words.length && /\S/.test(words[at]) && !matched.has(index)) {
        end = at++;
        index++;
        while (at < words.length && !/\S/.test(words[at])) at++;
      }
      const mark = document.createElement("mark");
      mark.textContent = words.slice(start, end + 1).join("");
      holder.append(mark);
      if (at > end + 1) holder.append(document.createTextNode(words.slice(end + 1, at).join("")));
    }
    return holder;
  }

  function decisionColumn(id, name) {
    const holder = document.createElement("span");
    holder.className = "project-conflict-value";
    const column = state.config.columns.find((item) => item.id === id);
    if (COLUMN_SYMBOLS[id]) holder.append(createBoardIcon(COLUMN_SYMBOLS[id]));
    holder.append(document.createTextNode(name || column?.name || id || "No column"));
    return holder;
  }

  function decisionLabel(id, name) {
    const holder = document.createElement("span");
    holder.className = "project-conflict-value";
    const label = state.config.entities.find((item) => item.id === id);
    const swatch = document.createElement("i");
    swatch.className = "project-conflict-swatch";
    swatch.style.background = label?.color || "var(--ink-3)";
    holder.append(swatch, document.createTextNode(name || label?.name || id || "No label"));
    return holder;
  }

  function decisionCard(card) {
    const holder = document.createElement("span");
    holder.className = "project-conflict-card";
    if (!card) { holder.textContent = "No ticket"; return holder; }
    const id = document.createElement("small");
    id.textContent = card.id;
    const title = document.createElement("strong");
    title.textContent = card.title;
    holder.append(id, title);
    if (card.detailValues?.description) {
      const copy = document.createElement("span");
      copy.textContent = card.detailValues.description;
      holder.append(copy);
    }
    return holder;
  }

  function decisionValue(question, value, opposite) {
    if (question.field === "ticket") return decisionCard(value);
    if (question.field === "description") return decisionText(value, opposite);
    if (question.field === "assignee") {
      if (!value) return "No one yet";
      const person = state.config.people.find((item) => item.id === value);
      if (!person) return value;
      const holder = document.createElement("span");
      holder.className = "project-conflict-value";
      const avatar = document.createElement("span");
      avatar.className = "person-avatar";
      paintPersonAvatar(avatar, person);
      holder.append(avatar, document.createTextNode(person.name));
      return holder;
    }
    if (question.field === "priority") {
      const holder = document.createElement("span");
      holder.className = "card-priority";
      holder.dataset.priority = value || "";
      const bars = document.createElement("span");
      bars.className = "priority-bars";
      bars.setAttribute("aria-hidden", "true");
      for (let index = 0; index < 4; index++) {
        const bar = document.createElement("i");
        bar.classList.toggle("on", index < 5 - Number(String(value).slice(1)));
        bars.append(bar);
      }
      holder.append(bars, document.createTextNode(value || "No priority"));
      return holder;
    }
    if (question.field === "area") return decisionLabel(value);
    if (question.field === "column") return decisionColumn(value);
    if (question.scope === "config") {
      const path = question.field.split(".");
      if (path.length === 3 && path[2] === "name" && path[0] === "columns") return decisionColumn(path[1], value);
      if (path.length === 3 && path[2] === "name" && path[0] === "entities") return decisionLabel(path[1], value);
    }
    if (Array.isArray(value)) return value.join("\n");
    if (value === null || value === undefined || value === "") return question.field === "description" ? "No details" : "Nothing";
    return typeof value === "object" ? JSON.stringify(value, null, 2) : String(value);
  }

  function decisionDetails(value) {
    const current = currentBundle();
    const local = state.board ? localBundle() : current;
    const remote = state.mergeExternal || (model.fieldQuestion(value) && state.project
      ? model.applyBoardQuestions(local, { [value.id]: value }, "external") : value.remote);
    const field = model.fieldQuestion(value);
    const other = state.project?.place === "github" ? "On another computer" : state.project?.place === "onedrive" ? "In OneDrive" : "In the file";
    const markdown = remote && typeof remote === "object" ? Object.entries({
      Here: local, [other]: remote,
    }).map(([label, bundle]) => `${label}\n${window.LedgerBoardStorage.BUNDLE_FILES.map((name) =>
      `${name}\n${window.LedgerBoardStorage.bundleSource(bundle, name) || ""}`).join("\n\n")}`).join("\n\n")
      : field ? `Here\n${typeof value.local === "string" ? value.local : JSON.stringify(value.local, null, 2) || "(empty)"}\n\n${other}\n${typeof value.external === "string" ? value.external : JSON.stringify(value.external, null, 2) || "(empty)"}` : "";
    return { message: value.message || "", markdown, export: Boolean(state.board), review: Boolean(state.board) };
  }

  function showInvalidDecision(path, value, force) {
    if (value.kind === "reference") {
      renderProjectDecision({ title: "This change could not be compared.", copy: "Your copy is still here. No files were changed.",
        details: decisionDetails(value), count: projectDecisionCount(path, force) });
      return;
    }
    const file = value.path || model.bundleFile(value.fileName) || "BOARD.md";
    const where = state.project?.place === "github" ? " in GitHub" : state.project?.place === "onedrive" ? " in OneDrive" : "";
    renderProjectDecision({ title: `${file}${where} cannot be read.`, copy: state.project ? "Your copy is still here." : "Your version is still here. Fix the file or save yours again.",
      details: decisionDetails(value), count: projectDecisionCount(path, force) });
    elements.projectConflictKeep.hidden = true;
    elements.projectConflictLook.hidden = false;
    elements.projectConflictSave.hidden = false;
    elements.projectConflictSave.textContent = "Save mine again";
  }

  function showFieldDecision(path, question, force) {
    const title = decisionTitle(question);
    const field = decisionField(question);
    const where = ["onedrive", "github"].includes(state.project?.place) ? "on another computer" : "in the file";
    const items = projectDecisionItems(true);
    const count = projectDecisionCount(path, force);
    const plural = { title: "titles", text: "texts", person: "people", priority: "priorities", label: "labels",
      column: "columns", details: "details" }[field] || `${field}s`;
    const deleted = question.kind === "delete-edit" && question.scope === "ticket";
    const removedHere = deleted && question.local === null;
    const heading = deleted ? removedHere ? `You deleted “${title}”` : `“${title}” was deleted ${where}`
      : question.scope === "config" && question.field.startsWith("workspace.") ? "The board has two different names"
        : question.scope === "config" && question.field.startsWith("columns.") ? `The column “${title}” has two different names`
        : question.scope === "config" && question.field.startsWith("entities.") ? `The label “${title}” has two different names`
          : question.scope === "config" && question.field.startsWith("people.") ? `${title} has two different names`
          : `“${title}” has two different ${plural}`;
    let copy = deleted ? removedHere ? `It was changed ${where} meanwhile.` : "You changed it here meanwhile."
      : question.scope === "ticket" ? ` was changed here and ${where}. Which ${field} is right?`
        : `It was changed here and ${where}. Which name is right?`;
    if (question.scope === "ticket" && !deleted) {
      const content = document.createElement("span");
      const ticket = document.createElement("span");
      ticket.className = "project-conflict-ticket-id";
      ticket.textContent = question.ticketId;
      content.append(ticket, document.createTextNode(copy));
      copy = content;
    }
    const mine = question.local;
    const other = question.external;
    const choices = [
      { id: "mine", label: deleted ? removedHere ? "Delete it there too" : "Keep the ticket" : "Mine",
        when: projectConflictTime(question.localChanged, "here"), kind: question.field === "description" ? "text" : "value",
        content: decisionValue(question, mine, other), action: () => resolveProjectConflict("mine") },
      { id: "other", label: deleted ? removedHere ? "Keep the ticket" : "Delete it here too" : "The other one",
        when: projectConflictTime(question.remoteChanged, "there"), kind: question.field === "description" ? "text" : "value",
        content: decisionValue(question, other, mine), action: () => resolveProjectConflict("other") },
    ];
    if (deleted && removedHere) choices.reverse();
    const keep = question.field === "description" ? { label: "Keep both texts", kind: "text", copy: "Mine first, then the other one.",
      action: () => resolveProjectConflict("both") } : null;
    const fieldItems = items.filter(([, item]) => model.fieldQuestion(item));
    projectDecisionBatch = fieldItems.map(([id]) => id);
    const numbers = ["", "", "both", "all three", "all four", "all five", "all six", "all seven", "all eight", "all nine"];
    const allLabel = fieldItems.length === 2 ? "both" : fieldItems.length < numbers.length ? numbers[fieldItems.length] : `all ${fieldItems.length}`;
    const rest = projectDecisionSession.size > items.length;
    const all = fieldItems.length > 1 ? {
      mine: rest ? "Use mine for the rest" : `Use mine for ${allLabel}`,
      other: rest ? "Use the others for the rest" : `Use the others for ${allLabel}`,
      mineAction: () => resolveAllBoardConflicts("mine"), otherAction: () => resolveAllBoardConflicts("other"),
    } : null;
    const files = !standalone || state.storage?.adapterId === "browser-folder";
    renderProjectDecision({ title: heading, copy, choices, keep, count, all, details: !state.project && files ? decisionDetails(question) : null });
  }

  function showProjectConflict(path, value, { force = false } = {}) {
    if (!path || !value) return;
    value = rememberProjectConflict(path, value);
    if (!value) {
      if (projectConflictPath === path) {
        projectConflictPath = null;
        if (!openPendingProjectConflict(force)) elements.projectConflictDialog.close();
      }
      return;
    }
    if (state.currentView === "home" || sampleActive() || value.held && !force || !force && projectBusy()) return;
    projectConflictPath = path;
    if (model.fieldQuestion(value)) { showFieldDecision(path, value, force); return; }
    if (["bundle-invalid", "reference", "board-invalid"].includes(value.kind)) { showInvalidDecision(path, value, force); return; }
    const board = value.kind === "board-deleted" || value.kind === "board-invalid";
    const title = board ? "" : window.LedgerBoardProjectStorage.diagramTitle(value.local, "") || window.LedgerBoardProjectStorage.diagramTitle(value.remote, path.split("/").at(-1).replace(/\.(?:ledgerdraw|ledger\.json)$/i, ""));
    const count = projectDecisionCount(path, force);
    const heading = value.kind === "board-deleted" ? `This board was deleted in ${state.project?.place === "github" ? "GitHub" : "OneDrive"}.` : `“${title}” changed in both places.`;
    const copy = board ? `Your board is still here. Keep it on this device or save it to ${state.project?.place === "github" ? "GitHub" : "OneDrive"} again.`
      : "Nothing is lost. Which one do you want to use?";
    const choices = board ? [] : [
      { id: "mine", label: "Mine", when: projectConflictTime(value.localChanged, "here"), kind: "picture", source: value.local, title, action: () => resolveProjectConflict("mine") },
      { id: "other", label: "The other one", when: projectConflictTime(value.remoteChanged, "there"), kind: "picture", source: value.remote, title, action: () => resolveProjectConflict("other") },
    ];
    const keep = board ? null : { label: "Keep both", copy: `The other one is added as “${title} (other)”.`, action: () => resolveProjectConflict("keep-both") };
    const details = value.kind === "board-invalid" ? decisionDetails(value) : null;
    renderProjectDecision({ title: heading, copy, choices, keep, count, details });
    if (board) {
      elements.projectConflictKeep.hidden = false;
      elements.projectConflictSave.hidden = false;
      elements.projectConflictLook.hidden = value.kind !== "board-invalid";
      elements.projectConflictSave.textContent = value.kind === "board-invalid" ? "Save mine again" : "Save it again";
    }
  }

  function openPendingProjectConflict(force = false) {
    for (const item of projectDecisionItems(force)) {
      if (force) projectDecisionForce = true;
      if (item[1].kind === "diagram") {
        void projectRequest("projectConflicts").then((reply) => {
          if (reply.ok && reply.conflicts?.[item[0]]) showProjectConflict(item[0], reply.conflicts[item[0]], { force });
          else showProjectConflict(...item, { force });
        });
      } else {
        showProjectConflict(...item, { force });
        if (!projectConflicts.has(item[0])) continue;
      }
      return true;
    }
    return false;
  }

  function showPendingProjectBoardConflict(force = false) {
    if (!projectBoardConflict) return;
    const value = projectBoardConflict;
    for (const conflict of value.conflicts || []) if (model.fieldQuestion(conflict)) rememberProjectConflict(conflict.id, conflict);
    if (state.currentView === "home" || sampleActive() || !force && projectBusy()) return;
    openPendingProjectConflict(force);
  }

  function hardMergeConflicts(conflicts = state.mergeConflicts) {
    return conflicts.filter((conflict) => !model.fieldQuestion(conflict));
  }

  function persistFileQuestions(conflicts = state.mergeConflicts) {
    if (state.project || !state.board || !["browser-folder", "vscode-workspace"].includes(state.storage?.adapterId)) return;
    const questions = conflicts.filter(model.fieldQuestion);
    vscode.postMessage({ type: "boardQuestions", questions });
  }

  function restoreFileQuestions(payload) {
    const questions = Array.isArray(payload.questions) ? payload.questions.filter(model.fieldQuestion) : [];
    if (!questions.length) return;
    const values = Object.fromEntries(questions.map((question) => [question.id, question]));
    const raw = { boardSource: payload.boardSource, configSource: payload.configSource, historySource: payload.historySource };
    const shown = model.applyBoardQuestions(raw, values, "local");
    const refreshed = model.reconcileBoardQuestions({ bundle: shown, external: raw, pending: values, incoming: true,
      when: { remoteChanged: Date.now() } });
    state.board = model.parseBoard(refreshed.bundle.boardSource);
    state.config = model.parseConfig(refreshed.bundle.configSource);
    state.mergeConflicts = Object.values(refreshed.questions);
    state.mergeExternal = raw;
    state.projectMergeBase = raw;
    persistFileQuestions();
  }

  async function resolveProjectConflict(choice) {
    const path = projectConflictPath;
    if (!path) return;
    const value = projectConflicts.get(path);
    if (model.fieldQuestion(value)) {
      if (state.project) {
        projectConflicts.delete(path);
        const reply = await projectRequest("projectResolve", { path, choice });
        if (!reply.ok) {
          projectConflicts.set(path, value);
          elements.projectConflictMessage.textContent = reply.message || "The choice could not be saved. Both versions are still here.";
          elements.projectConflictMessage.hidden = false;
          return;
        }
      } else chooseConflict(value, choice === "other" ? "external" : choice === "both" ? "combine" : choice);
      projectConflictPath = null;
      if (!openPendingProjectConflict(projectDecisionForce)) elements.projectConflictDialog.close();
      return;
    }
    if (!state.project && value && ["board-invalid", "bundle-invalid", "reference"].includes(value.kind)) {
      if (choice === "save") {
        state.externalChange = null;
        state.mergeAutoBlocked = false;
        state.mergeConflicts = state.mergeConflicts.filter((item) => item.id !== path);
        projectConflicts.delete(path);
        persistChanges({ manual: true, resolved: true, replaceInvalid: true });
      }
      if (choice === "keep") projectConflicts.set(path, { ...value, held: true });
      projectConflictPath = null;
      if (!openPendingProjectConflict(projectDecisionForce)) elements.projectConflictDialog.close();
      return;
    }
    const reply = await projectRequest("projectResolve", { path, choice });
    if (!reply.ok) {
      elements.projectConflictMessage.textContent = reply.message || "The choice could not be saved. Both versions are still here.";
      elements.projectConflictMessage.hidden = false;
      return;
    }
    if (choice === "keep") {
      projectConflicts.set(path, { ...projectConflicts.get(path), held: true });
      for (const [id, item] of projectConflicts) if (!item.held) projectConflicts.set(id, { ...item, held: true });
    }
    else projectConflicts.delete(path);
    projectConflictPath = null;
    if (choice === "other" || choice === "keep-both") {
      diagramGallery?.refreshContext();
      if (diagramEditor?.store.getState().file?.fileId) void diagramEditor.flush();
    }
    if (choice === "keep" || !openPendingProjectConflict(projectDecisionForce)) elements.projectConflictDialog.close();
  }

  async function resolveAllBoardConflicts(choice) {
    const fields = projectDecisionBatch.map((id) => [id, projectConflicts.get(id)]).filter(([, value]) => model.fieldQuestion(value));
    if (state.project) {
      const reply = await projectRequest("projectResolve", { path: "__questions__", choice, ids: fields.map(([id]) => id) });
      if (!reply.ok) {
        elements.projectConflictMessage.textContent = reply.message || "The choice could not be saved. Both versions are still here.";
        elements.projectConflictMessage.hidden = false;
        return;
      }
      for (const [path] of fields) projectConflicts.delete(path);
    } else {
      for (const [, value] of fields) chooseConflict(value, choice === "other" ? "external" : "mine", false);
      if (fields.length) persistChanges({ manual: true, resolved: true });
    }
    projectConflictPath = null;
    if (!openPendingProjectConflict(projectDecisionForce)) elements.projectConflictDialog.close();
  }

  function projectDeletionNotice(id, paths) {
    const notice = projectDeletionNotices.get(id) || { paths: new Map(), toast: null };
    projectDeletionNotices.set(id, notice);
    if (paths.length) for (const item of paths) notice.paths.set(item.path, item.source);
    else { notice.paths.clear(); notice.toast?.remove(); notice.toast = null; }
    refreshProjectDeletionNotice(id);
  }

  function refreshProjectDeletionNotice(id = state.project?.id) {
    const notice = projectDeletionNotices.get(id);
    if (!notice) return;
    if (state.currentView === "home" || sampleActive() || state.project?.id !== id) {
      if (notice.toast) notice.toast.hidden = true;
      return;
    }
    if (!notice.paths.size) return;
    const text = `${notice.paths.size === 1 ? "A file was" : `${notice.paths.size} files were`} deleted in ${state.project?.place === "github" ? "GitHub" : "OneDrive"}.`;
    if (notice.toast) {
      notice.toast.hidden = false;
      notice.toast.querySelector("span").textContent = text;
      if (!notice.toast.isConnected) { placeToastRegion(); elements.toastRegion.append(notice.toast); }
      return;
    }
    const paths = () => [...notice.paths.keys()];
    notice.toast = showToast(text, "warning", {
      persistent: true,
      undo: async () => {
        const reply = await projectRequest("projectRestore", { paths: paths() });
        if (!reply.ok) { showToast(reply.message || "The files could not be restored.", "error"); return false; }
        projectDeletionNotices.delete(id);
        return true;
      },
      close: async () => {
        const reply = await projectRequest("projectDismissDeletions", { paths: paths() });
        if (!reply.ok) { showToast(reply.message || "The message could not be closed.", "error"); return false; }
        projectDeletionNotices.delete(id);
        return true;
      },
    });
  }

  function applyProjectName(project) {
    if (!project || project.id !== state.project?.id) return;
    state.project = { ...state.project, name: project.name };
    syncProjectPlaceName();
    if (state.board && project.configSource) {
      const config = model.parseConfig(project.configSource);
      if (!state.dirtyConfig) {
        state.config = config;
        state.configSource = project.configSource;
      } else state.config.workspace.boardTitle = config.workspace.boardTitle;
      renderSettings();
    }
    applyConfig();
    startScreen?.updateContinue();
  }

  function leaveProject() {
    if (ticketPanel.pending()) ticketPanel.flush();
    const diagram = diagramEditor?.snapshot?.();
    const board = state.dirtyBoard || state.dirtyConfig;
    if (!board && !diagram) return { board: false, diagram: false };
    const written = snapshotProject(diagram);
    return { board: Boolean(board && written), diagram: Boolean(diagram && written) };
  }

  function snapshotProject(diagram = diagramEditor?.snapshot?.()) {
    if (!state.project || state.project.persistent === false) return false;
    const board = state.board && (state.dirtyBoard || state.dirtyConfig);
    if (!board && !diagram) return false;
    const { historySource, ...base } = currentBundle();
    return vscode.postMessage({ type: "projectSnapshot", projectId: state.project.id, bundle: {
      ...(board ? { ...localBundle(), base, version: state.projectVersion, renames: state.projectRenames,
        saveId: projectSaveIdentity() } : {}), ...(diagram ? { diagram } : {}),
    } }) === true;
  }

  function projectSaveIdentity() {
    if (!state.project || state.project.persistent === false) return null;
    if (state.saveInFlight && state.pendingSave?.request?.saveId) return state.pendingSave.request.saveId;
    if (!state.projectSaveId) {
      state.projectSaveId = window.crypto?.randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    }
    return state.projectSaveId;
  }

  function openProjectDialog(event) {
    if (!standalone) return;
    openProjectPlace(event, { mode: "open" });
  }

  function showFolderQuestion(message) {
    if (!elements.projectPlaceDialog.open) openProjectPlace(null, { mode: "open" });
    elements.projectPlacePlaces.hidden = true;
    elements.projectPlaceZip.parentElement.hidden = true;
    elements.projectPlaceMore.hidden = true;
    elements.projectOpenList.hidden = true;
    elements.projectFolderQuestion.hidden = false;
    document.getElementById("projectPlaceCopy").hidden = true;
    elements.projectFolderQuestionCopy.textContent = `The folder “${message.name}” has no board or diagrams yet.`;
    elements.projectFolderStart.focus();
  }

  function openProjectPlace(event, { mode = "place", provider = "" } = {}) {
    if (!standalone) return;
    for (const toast of elements.toastRegion.querySelectorAll(".toast")) {
      if (![...projectDeletionNotices.values()].some((notice) => notice.toast === toast)) toast.remove();
    }
    projectPlaceOpener = event?.currentTarget instanceof HTMLElement ? event.currentTarget : document.activeElement;
    projectPlaceMode = mode;
    projectPlaceMove = mode === "place" && Boolean(state.project?.place || state.directoryFolderOpen);
    projectPlaceNameEdited = false;
    projectFolderPath = [];
    projectFolderOpen = false;
    projectFolderLoaded = false;
    projectCustom = false;
    projectOpenGeneration++;
    projectOpenLoaded = false;
    projectOpenRequest = null;
    projectGithubGeneration++;
    projectGithubActive = false;
    projectGithubSelection = null;
    projectGithubFolderEdited = false;
    projectGithubIssue = null;
    elements.projectGithub.hidden = true;
    elements.projectGithubProjects.hidden = true;
    elements.projectGithubBranchDetails.open = false;
    elements.projectGithubAdvanced.open = false;
    delete elements.projectPlaceDialog.dataset.github;
    elements.projectPlaceAnother.hidden = true;
    elements.projectGithubAccess.hidden = true;
    elements.projectGithubInstallRow.querySelectorAll("span").forEach((node) => { node.hidden = false; });
    elements.projectGithubForm.append(elements.projectGithubInstallRow);
    if (mode === "open") elements.projectGithubAdvanced.append(elements.projectGithubOptions);
    else elements.projectGithubForm.insertBefore(elements.projectGithubOptions, elements.projectGithubInstallRow);
    if (mode === "place" && !state.project && !state.board && !state.directoryFolderOpen) {
      const document = diagramEditor?.store.getState().document;
      const file = diagramEditor?.store.getState().file;
      const diagram = document && !file?.sample ? { name: document.title || file?.name, source: window.LedgerBoardDiagram.writeDiagram(document) } : null;
      void projectRequest("projectEnsure", { kind: state.board ? "board" : "diagram", diagram }).then((reply) => {
        if (reply.ok) openProjectPlace(event, { mode, provider });
        else showToast(reply.message || "The project could not be opened.", "error");
      });
      return;
    }
    closeBoardActions();
    const named = Boolean(state.project?.name || state.board && state.config.workspace.boardTitle && state.config.workspace.boardTitle !== "Untitled board"
      || state.directoryFolderOpen && state.directoryFolderName);
    elements.projectPlaceDialog.dataset.mode = mode;
    elements.projectPlaceTitle.textContent = mode === "open" ? "Open a project" : "Where should this project live?";
    const copy = document.getElementById("projectPlaceCopy");
    copy.hidden = false;
    copy.textContent = mode === "open" ? "The board, its diagrams and their links all open together."
      : projectPlaceMove ? "Moving copies everything. The old copy stays where it was." : "Choose once. After that every change saves by itself. You can move it later.";
    if (mode === "place" && !state.project?.place && !(state.board && state.directoryHasSavedBoard) && window.LedgerBoardEntry?.safari?.()) copy.textContent = "Safari removes it if you do not come back for a week.";
    elements.projectPlaceNameField.hidden = mode === "open" || named;
    elements.projectPlaceName.value = projectPlaceDefaultName();
    elements.projectPlaceComputer.querySelector("span").textContent = state.directoryCanChoose
      ? mode === "open" ? "Pick the folder it is in." : "In a folder you pick. No account needed."
      : mode === "open" ? "Pick a ZIP copy or the files of a project. It becomes a copy in this browser." : "Download a copy";
    elements.projectPlaceZip.parentElement.hidden = mode !== "open" || !state.directoryCanChoose;
    elements.projectPlaceOneDrive.querySelector("span").textContent = mode === "open"
      ? projectOpenSigned ? "Your projects are below." : "Sign in to see your projects." : "Open it on any computer you sign in to.";
    elements.projectPlaceGithub.querySelector("span").textContent = mode === "open" ? "Sign in and pick a repository." : "Beside your code, with every change in its history.";
    elements.projectPlaceOneDrivePath.textContent = mode === "open" ? "Apps / LedgerBoard" : "A folder for your project";
    const place = state.project?.place || (state.directoryFolderOpen ? "computer" : "");
    for (const [place, button] of [["computer", elements.projectPlaceComputer], ["onedrive", elements.projectPlaceOneDrive], ["github", elements.projectPlaceGithub]]) {
      if (mode === "place" && state.project?.place === place || mode === "place" && !state.project && place === "computer" && state.directoryHasSavedBoard) button.setAttribute("aria-current", "true");
      else button.removeAttribute("aria-current");
      const label = button.querySelector("small");
      if (place === "computer") label.textContent = state.directoryCanChoose ? "Any folder" : mode === "open" ? "No account needed" : "One ZIP file with everything in it.";
      if (place === "onedrive" && mode === "place" && state.project?.place === place && state.project.path?.length) label.textContent = `It lives here now · ${state.project.path.join(" / ")}`;
      else if (place === "onedrive") label.textContent = mode === "open" ? "Apps / LedgerBoard" : "A folder for your project";
      if (place === "github") label.textContent = state.project?.place === "github" && mode === "place" && state.project.path?.length
        ? `It lives here now · ${state.project.path.join(" / ")}` : "A repository you pick";
      if (mode === "place" && place === state.project?.place && place !== "onedrive" || mode === "place" && !state.project && place === "computer" && state.directoryHasSavedBoard) label.textContent = "It lives here now";
      if (place === "github" && mode === "place" && state.project?.place === "github" && state.project.path?.length) label.textContent = `It lives here now · ${state.project.path.join(" / ")}`;
    }
    elements.projectPlaceMore.hidden = mode === "open" && !projectOpenSigned;
    elements.projectPlacePlaces.hidden = false;
    elements.projectPlaceZip.parentElement.hidden = projectPlaceMode !== "open" || !state.directoryCanChoose;
    elements.projectPlaceFolders.hidden = true;
    elements.projectFolderQuestion.hidden = true;
    elements.projectPlaceMessage.hidden = true;
    elements.projectPlaceWait.hidden = true;
    elements.projectOpenList.hidden = true;
    elements.projectOpenDeviceHeading.hidden = false;
    elements.projectOpenLocal.hidden = false;
    elements.projectOpenProgress.textContent = "";
    elements.projectPlaceSummary.hidden = mode === "open";
    elements.projectPlaceHere.textContent = "Save here";
    if (mode === "open") { elements.projectOpenLocal.replaceChildren(); elements.projectOpenRemote.replaceChildren(); }
    if (!elements.projectPlaceDialog.open) elements.projectPlaceDialog.showModal();
    if (mode === "open") { elements.projectPlaceTitle.focus(); void loadProjectList(); }
    else if (!named) { elements.projectPlaceName.focus(); elements.projectPlaceName.select(); }
    else elements.projectPlaceTitle.focus();
    if (mode === "place") renderProjectSummary();
    if (mode === "place" && place === "computer") elements.projectPlaceComputer.querySelector("small").textContent = "It lives here now";
    if (provider === "github") chooseProjectGithub();
  }

  function renderProjectSummary() {
    const summary = elements.projectPlaceSummary;
    summary.replaceChildren();
    const text = (value) => summary.append(document.createTextNode(value));
    const bold = (value) => { const node = document.createElement("b"); node.textContent = value; summary.append(node); };
    const icon = (symbol, color) => {
      const node = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      node.setAttribute("aria-hidden", "true"); node.classList.add(color);
      const use = document.createElementNS("http://www.w3.org/2000/svg", "use"); use.setAttribute("href", `#${symbol}`); node.append(use); summary.append(node);
    };
    text("One folder holds this project.");
    void projectRequest("projectSummary").then((reply) => {
      if (!reply.ok || !elements.projectPlaceDialog.open) return;
      summary.replaceChildren();
      if (!reply.diagrams) { text(reply.board ? "One folder holds the board, its diagrams and their links." : "One folder holds this project."); return; }
      text("One folder holds ");
      if (reply.board) { icon("start-board-icon", "is-b"); bold("the board"); text(", "); }
      icon("start-diagram-icon", "is-d"); bold(`${reply.diagrams} diagram${reply.diagrams === 1 ? "" : "s"}`);
      if (reply.board) { text(" and "); icon("board-chain", "is-d"); bold(`${reply.links} link${reply.links === 1 ? "" : "s"}`); }
      text(".");
    });
  }

  function projectPlaceBusy(busy) {
    for (const button of [elements.projectPlaceComputer, elements.projectPlaceOneDrive, elements.projectPlaceGithub, elements.projectPlaceMore]) button.disabled = busy;
    if (projectGithubActive && !projectGithubSigned) elements.projectPlaceGithub.disabled = false;
    if (busy) elements.projectGithubSave.disabled = true;
    else projectGithubControls();
  }

  function projectPlaceMessage(message, tone = "") {
    if (projectGithubActive && projectGithubSelection && !elements.projectGithub.hidden && message) {
      projectGithubIssue = { message, tone };
      elements.projectPlaceMessage.hidden = true;
    } else {
      elements.projectPlaceMessage.textContent = message;
      elements.projectPlaceMessage.dataset.tone = tone;
      elements.projectPlaceMessage.hidden = !message;
    }
    projectGithubControls();
  }

  function projectPlaceResult(reply) {
    projectPlaceBusy(false);
    if (!reply?.ok) {
      if (reply?.code === "consent-denied") {
        projectPlaceMessage("Sign-in cancelled. Your work is still here.");
        if (elements.projectPlaceDialog.open && !projectGithubActive) elements.projectPlaceOneDrive.focus();
      }
      else if (projectGithubActive && reply?.code === "exists" && reply.suggested) {
        projectGithubIssue = { message: `That folder already has a project. The next free name is ${reply.suggested}.`, tone: "error" };
        elements.projectGithubFolder.value = reply.suggested;
        projectGithubFolderEdited = true;
        projectGithubControls();
      } else if (projectGithubActive && reply?.code === "forbidden") {
        projectGithubIssue = { code: "forbidden", message: reply.message, tone: "error" };
        projectGithubControls();
      } else if (projectGithubActive && reply?.code === "protected") {
        projectGithubIssue = { code: "protected", message: reply.message, detail: reply.detail, tone: "error" };
        elements.projectGithubBranchDetails.open = true;
        projectGithubControls();
      } else projectPlaceMessage(reply?.message || "The project could not be saved. Your work is still here.", "error");
      elements.projectPlaceWait.hidden = projectGithubActive || projectCancelled;
      return;
    }
    elements.projectPlaceWait.hidden = true;
    applyProjectName(reply.project);
    if (elements.projectPlaceDialog.open) elements.projectPlaceDialog.close();
    if (reply.renamed || reply.project?.renamed) {
      showToast(`That name was taken. Your project is saved as ${reply.project?.name || projectPlaceName()}.`, "info");
    } else if (projectPlaceMove) showToast("The project was moved. The old copy stays where it was.", "success");
  }

  function projectGithubSlug(name) {
    return window.LedgerBoardProjectGithub?.folderName(name) || "project";
  }

  function projectGithubDefaultFolder(repository = projectGithubSelection?.fullName) {
    if (projectPlaceMode === "open") return "";
    return state.project?.place === "github" && (!repository || state.project.path?.[0] === repository) && state.project.path?.length > 1
      ? state.project.path.slice(1).join("/") : projectGithubSlug(projectPlaceName());
  }

  function projectGithubControls() {
    const selected = projectGithubSelection;
    const open = projectPlaceMode === "open";
    const publicRepo = selected?.private === false;
    const readonly = selected?.push === false || selected?.mayWrite === false;
    const empty = projectGithubActive && projectGithubSigned && !projectGithubRepos.length;
    const current = state.project?.place === "github" && state.project.path?.[0];
    const access = projectGithubIssue?.code === "forbidden" && (current || selected?.fullName);
    const protectedBranch = projectGithubIssue?.code === "protected";
    elements.projectGithub.dataset.empty = String(empty);
    elements.projectGithubRepositories.dataset.many = String(projectGithubRepos.length > 3);
    elements.projectGithubQuestion.hidden = empty;
    elements.projectGithubSearchField.hidden = projectGithubRepos.length <= 5;
    elements.projectGithubSave.textContent = open ? "Look here" : "Save here";
    elements.projectGithubSave.disabled = !selected || !open && readonly;
    elements.projectGithubFolder.closest(".project-github-folder").hidden = empty;
    elements.projectGithubOptions.hidden = empty;
    elements.projectGithubAdvanced.hidden = !open || empty || !selected;
    elements.projectGithubPublic.hidden = open || !publicRepo;
    elements.projectGithubRights.hidden = !readonly || open;
    elements.projectGithubRights.textContent = readonly ? "This repository is read only. Choose another repository or place to save." : "";
    elements.projectGithubProjects.hidden = !open || !selected;
    elements.projectGithubIssue.hidden = !projectGithubIssue?.message || Boolean(access);
    elements.projectGithubIssue.textContent = projectGithubIssue?.message || "";
    elements.projectGithubIssue.dataset.tone = projectGithubIssue?.tone || "";
    elements.projectGithubDetails.hidden = !projectGithubIssue?.detail;
    elements.projectGithubDetails.querySelector("p").textContent = projectGithubIssue?.detail || "";
    elements.projectGithubAccess.hidden = !access;
    elements.projectGithubAccess.textContent = access ? `LedgerBoard can no longer reach ${current || selected.fullName}. Give it access again, or choose another place. Your copy is still here.` : "";
    const install = elements.projectGithubInstallRow;
    install.dataset.main = String(Boolean(access || empty));
    install.querySelectorAll("span").forEach((node) => { node.hidden = Boolean(access || empty); });
    elements.projectGithubInstall.textContent = empty ? "Choose repositories on GitHub" : "Give LedgerBoard access to another repository";
    if (access) elements.projectGithubForm.insertBefore(install, elements.projectGithubForm.querySelector("fieldset"));
    else if (!open && selected && !empty) elements.projectGithubOptions.append(install);
    else elements.projectGithubForm.append(install);
    if (open) elements.projectGithubAdvanced.append(elements.projectGithubOptions);
    else if (!access && install.parentElement === elements.projectGithubForm) elements.projectGithubForm.insertBefore(elements.projectGithubOptions, install);
    else elements.projectGithubForm.append(elements.projectGithubOptions);
    if (protectedBranch) elements.projectGithubBranchDetails.open = true;
    if (open && elements.projectGithubAdvanced.open) elements.projectGithubBranchDetails.open = true;
    if (projectGithubIssue && selected) elements.projectPlaceMessage.hidden = true;
  }

  function chooseProjectGithub(options = {}) {
    if (projectGithubActive && !elements.projectGithub.hidden && projectGithubSigned && !options.reconnect) {
      elements.projectGithub.querySelector("input:checked")?.focus();
      return;
    }
    projectGithubActive = true;
    projectGithubReconnect = options?.reconnect === true;
    projectGithubIssue = options?.issue || null;
    projectGithubGeneration++;
    projectCancelled = false;
    elements.projectPlaceDialog.dataset.github = "true";
    elements.projectPlaceAnother.hidden = false;
    elements.projectGithub.hidden = true;
    elements.projectOpenList.hidden = true;
    elements.projectPlaceMore.hidden = true;
    elements.projectPlaceSummary.hidden = projectPlaceMode === "open";
    if (!projectGithubFolderEdited) elements.projectGithubFolder.value = projectGithubDefaultFolder();
    projectPlaceBusy(true);
    projectPlaceMessage("Waiting for GitHub");
    elements.projectPlaceGithub.querySelector("small").textContent = "Waiting for GitHub…";
    elements.projectPlaceWait.hidden = false;
    const generation = projectGithubGeneration;
    void projectRequest("projectGithubConnect", { fresh: Boolean(options.fresh) }).then((reply) => { if (generation === projectGithubGeneration) projectGithubConnected(reply); });
  }

  function projectGithubConnected(reply) {
    if (!projectGithubActive || !elements.projectPlaceDialog.open || projectCancelled) return;
    if (!reply?.ok) {
      projectPlaceBusy(false);
      elements.projectPlaceWait.hidden = true;
      elements.projectPlaceGithub.querySelector("small").textContent = "A repository you pick";
      if (reply?.code === "configuration-error") {
        const message = "GitHub sign-in is not switched on for this site yet.";
        elements.projectPlaceGithub.querySelector("small").textContent = message;
        projectPlaceMessage(message);
      } else if (reply?.code === "cancelled") projectPlaceMessage("Sign-in cancelled. Your work is still here.");
      else if (reply?.code === "offline") projectPlaceMessage("GitHub sign-in does not work right now. Try again later.", "error");
      else projectPlaceMessage(reply?.message || "GitHub could not sign in. Try again.", "error");
      return;
    }
    if (projectGithubSigned && !elements.projectGithub.hidden && !projectGithubReconnect) return;
    projectGithubSigned = true;
    projectPlaceBusy(false);
    elements.projectPlaceWait.hidden = true;
    elements.projectPlaceGithub.querySelector("small").textContent = "A repository you pick";
    if (projectGithubReconnect && state.project?.place === "github") {
      projectGithubReconnect = false;
      elements.projectPlaceDialog.close();
      void projectRequest("projectFlush");
      return;
    }
    for (const button of [elements.projectPlaceComputer, elements.projectPlaceOneDrive, elements.projectPlaceGithub]) {
      if (button === elements.projectPlaceGithub) button.setAttribute("aria-current", "true");
      else button.removeAttribute("aria-current");
    }
    elements.projectGithub.hidden = false;
    elements.projectPlaceSummary.hidden = true;
    projectPlaceMessage("");
    void loadProjectGithubRepositories();
  }

  async function loadProjectGithubRepositories() {
    const generation = projectGithubGeneration;
    projectPlaceBusy(true);
    const reply = await projectRequest("projectGithubRepositories");
    if (generation !== projectGithubGeneration || !projectGithubActive || !elements.projectPlaceDialog.open) return;
    projectPlaceBusy(false);
    if (!reply.ok) {
      if (["reconnect", "invalid-session", "disconnected"].includes(reply.code)) projectGithubSigned = false;
      projectPlaceMessage(reply.message || "GitHub could not list repositories. Try again.", "error"); return;
    }
    projectGithubRepos = window.LedgerBoardProjectGithub.repositoriesOrder(Array.isArray(reply.repositories) ? reply.repositories : []);
    if (reply.installUrl) elements.projectGithubInstall.href = reply.installUrl;
    elements.projectGithubSearchField.hidden = projectGithubRepos.length <= 5;
    renderProjectGithubRepositories();
    if (projectGithubRepos.length) {
      const current = state.project?.place === "github" ? state.project.path?.[0] : null;
      const writable = projectGithubRepos.filter((repo) => repo.push !== false && repo.mayWrite !== false);
      const selected = projectGithubRepos.find((repo) => repo.fullName === projectGithubSelection?.fullName)
        || projectGithubRepos.find((repo) => repo.fullName === current)
        || (writable.length === 1 ? writable[0] : null);
      if (selected) {
        selectProjectGithubRepository(selected);
        elements.projectGithubRepositories.querySelector("input:checked")?.focus({ preventScroll: !elements.projectPlaceGithub.matches(":focus-visible") });
      } else {
        projectGithubControls();
        if (!elements.projectGithubSearchField.hidden) elements.projectGithubSearch.focus();
        else elements.projectGithubRepositories.querySelector("input")?.focus();
      }
    } else {
      projectGithubSelection = null;
      projectGithubControls();
      const empty = document.createElement("p"); empty.textContent = "No repositories yet. Give LedgerBoard access to one.";
      elements.projectGithubRepositories.append(empty);
      elements.projectGithubInstall.focus();
    }
  }

  function renderProjectGithubRepositories() {
    const query = elements.projectGithubSearch.value.trim().toLowerCase();
    const repos = projectGithubRepos.filter((repo) => repo.fullName.toLowerCase().includes(query));
    elements.projectGithubRepositories.replaceChildren();
    for (const repository of repos) {
      const label = document.createElement("label");
      const radio = document.createElement("input");
      radio.type = "radio"; radio.name = "projectGithubRepository"; radio.value = repository.fullName;
      radio.checked = projectGithubSelection?.fullName === repository.fullName;
      radio.setAttribute("aria-label", `${repository.fullName}, ${repository.private === false ? "Public" : "Private"}`);
      radio.addEventListener("change", () => selectProjectGithubRepository(repository));
      const card = document.createElement("span");
      const title = document.createElement("b"); title.textContent = repository.fullName;
      const badge = document.createElement("small"); badge.textContent = repository.private === false ? "Public" : "Private";
      if (repository.push === false) badge.textContent += " · Read only";
      card.append(title, badge);
      label.append(radio, card);
      elements.projectGithubRepositories.append(label);
    }
    if (!repos.length && query) {
      const empty = document.createElement("p"); empty.textContent = "No repositories match. Give LedgerBoard access to another one below.";
      elements.projectGithubRepositories.append(empty);
    }
  }

  function selectProjectGithubRepository(repository) {
    if (projectGithubSelection && projectGithubSelection.fullName !== repository.fullName) {
      projectGithubIssue = null;
      projectPlaceMessage("");
    }
    projectGithubSelection = repository;
    const branch = repository.defaultBranch || "main";
    const option = document.createElement("option"); option.value = branch; option.textContent = branch;
    elements.projectGithubBranch.replaceChildren(option);
    if (!projectGithubFolderEdited && projectPlaceMode !== "open") elements.projectGithubFolder.value = projectGithubDefaultFolder(repository.fullName);
    if (projectPlaceMode === "open" && !projectGithubFolderEdited) elements.projectGithubFolder.value = "";
    projectGithubControls();
    for (const radio of elements.projectGithubRepositories.querySelectorAll("input")) radio.checked = radio.value === repository.fullName;
    if (projectPlaceMode === "open") void loadProjectGithubProjects();
    if (elements.projectGithubBranchDetails.open) void loadProjectGithubBranches();
  }

  async function loadProjectGithubBranches() {
    const selected = projectGithubSelection;
    if (!selected) return;
    const reply = await projectRequest("projectGithubBranches", { repository: selected.fullName });
    if (projectGithubSelection !== selected || !elements.projectPlaceDialog.open) return;
    if (!reply.ok) { projectPlaceMessage(reply.message || "GitHub could not list branches. Try again.", "error"); return; }
    const current = elements.projectGithubBranch.value;
    const names = [...new Set([selected.defaultBranch || "main", ...(Array.isArray(reply.branches) ? reply.branches : [])])];
    elements.projectGithubBranch.replaceChildren();
    for (const name of names) {
      const option = document.createElement("option"); option.value = name; option.textContent = name;
      elements.projectGithubBranch.append(option);
    }
    if (names.includes(current)) elements.projectGithubBranch.value = current;
    if (projectPlaceMode === "open" && elements.projectGithubAdvanced.open) elements.projectGithubBranchDetails.open = true;
  }

  async function loadProjectGithubProjects() {
    const selected = projectGithubSelection;
    if (!selected || projectPlaceMode !== "open") return;
    const generation = projectGithubGeneration;
    const folder = elements.projectGithubFolder.value.trim();
    const branch = elements.projectGithubBranch.value || selected.defaultBranch || "main";
    elements.projectGithubProjects.hidden = false;
    elements.projectGithubProjects.replaceChildren();
    const loading = document.createElement("p"); loading.textContent = "Looking for projects…"; elements.projectGithubProjects.append(loading);
    const reply = await projectRequest("projectGithubProjects", { repository: selected.fullName, branch, ...(folder ? { folder } : {}) });
    if (generation !== projectGithubGeneration || projectGithubSelection !== selected || !elements.projectPlaceDialog.open) return;
    if (!reply.ok) { projectPlaceMessage(reply.message || "GitHub could not find projects. Try again.", "error"); elements.projectGithubProjects.replaceChildren(); return; }
    projectPlaceMessage("");
    renderProjectList(elements.projectGithubProjects, reply.projects || []);
    for (const button of elements.projectGithubProjects.querySelectorAll("button")) button.projectDetails?.();
    if (reply.truncated) projectPlaceMessage("Some folders could not be listed. Enter a folder to look in.");
    if (!projectDetailsObserver) for (const button of elements.projectGithubProjects.querySelectorAll("button")) button.projectDetails?.();
  }

  async function saveProjectGithub() {
    const selected = projectGithubSelection;
    if (!selected || elements.projectGithubSave.disabled || !await settleProjectWork()) return;
    projectPlaceBusy(true);
    projectPlaceMessage("");
    const reply = await projectRequest("projectConnect", { place: "github", name: projectPlaceName(), repository: selected.fullName,
      branch: elements.projectGithubBranch.value || selected.defaultBranch || "main", folder: elements.projectGithubFolder.value.trim(),
      confirmPublic: selected.private === false });
    projectPlaceResult(reply);
  }

  function showAppConfirmation({ title, copy, actions, opener = elements.boardActionsToggle }) {
    if (appConfirmation) return appConfirmation.promise;
    const dialog = elements.appConfirmDialog;
    elements.appConfirmTitle.textContent = title;
    elements.appConfirmCopy.textContent = copy;
    elements.appConfirmActions.replaceChildren();
    let resolve;
    const promise = new Promise((done) => { resolve = done; });
    const finish = (answer) => {
      if (!appConfirmation) return;
      if (dialog.open) dialog.close();
      if (opener?.getClientRects().length) opener.focus();
      appConfirmation = null;
      resolve(answer);
    };
    appConfirmation = { promise, finish };
    for (const action of actions) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = action.primary ? "primary-button" : action.danger ? "danger-button" : "secondary-button";
      button.textContent = action.label;
      if (action.primary) button.autofocus = true;
      button.addEventListener("click", () => {
        if (action.run) Promise.resolve().then(action.run).catch(showError);
        if (!action.stay) finish(action.id);
      });
      elements.appConfirmActions.append(button);
    }
    dialog.showModal();
    elements.appConfirmActions.querySelector("[autofocus]")?.focus();
    return promise;
  }

  async function askBoardQuestion(title, copy, confirmLabel, opener = document.activeElement) {
    const target = {
      identity: state.boardIdentity, project: state.project?.id, storage: state.storageMode,
      board: state.boardSource, config: state.configSource, history: state.historySource,
      external: state.externalChange, merge: state.mergeExternal, recovery: state.storageRecovery,
    };
    const answer = await showAppConfirmation({ title, copy, opener, actions: [
      { id: "cancel", label: "Keep it", primary: true },
      { id: "confirm", label: confirmLabel, danger: true },
    ] });
    if (answer !== "confirm") return false;
    if (target.identity !== state.boardIdentity || target.project !== state.project?.id || target.storage !== state.storageMode
        || target.external !== state.externalChange || target.merge !== state.mergeExternal || target.recovery !== state.storageRecovery
        || (target.board !== state.boardSource || target.config !== state.configSource || target.history !== state.historySource)
          && (hasPendingBoardChanges() || state.externalChange || state.mergeExternal)) {
      showToast("The board changed while this question was open. Check it and try again.", "warning");
      return false;
    }
    return true;
  }

  function chooseProjectOneDrive(custom = false) {
    if (state.dirtyBoard || state.dirtyConfig || state.saveInFlight) {
      void settleProjectWork().then((ready) => { if (ready) startProjectOneDrive(custom); });
      return;
    }
    startProjectOneDrive(custom);
  }

  function startProjectOneDrive(custom) {
    projectCancelled = false;
    projectCustom = custom;
    projectPlaceBusy(true);
    projectPlaceMessage(projectAuthMessage("Waiting for Microsoft"));
    elements.projectPlaceWait.hidden = false;
    void projectRequest("projectConnect", { name: projectPlaceName(), custom, parent: projectFolderPath }).then(projectPlaceResult);
  }

  function projectAuthMessage(message) {
    const phrase = elements.saveStateAction.getAttribute("aria-label");
    return window.matchMedia("(max-width: 760px)").matches && projectStatus() === "auth" && phrase
      ? `${phrase}. ${message}` : message;
  }

  function chooseProjectComputer() {
    if (projectPlaceMode === "open") {
      if (!state.directoryCanChoose) { chooseImportFiles(elements.projectPlaceInput); return; }
      elements.projectPlaceDialog.close();
      if (state.currentView === "home") setView("board");
      void connectRepository({ folder: true });
      return;
    }
    if (!state.project && !state.board && !state.directoryFolderOpen) return;
    if (!state.directoryCanChoose) { downloadProjectCopy(); return; }
    if (!state.project && state.directoryFolderOpen) { projectPlaceMessage("This project already lives in that folder."); return; }
    void saveProjectToComputer();
  }

  function downloadProjectCopy() {
    if (state.board) return exportBundle();
    if (diagramEditor?.isOpen()) return diagramEditor.downloadCopy();
  }

  async function saveProjectToComputer() {
    if (state.draftFolderSaving || !await settleProjectWork()) return;
    const previous = state.project;
    state.draftFolderSaving = true;
    projectPlaceBusy(true);
    projectPlaceMessage("");
    try {
      const bundle = state.board ? localBundle() : null;
      if (bundle) model.validateBundleSources(bundle.boardSource, bundle.configSource, bundle.historySource);
      const reply = await projectRequest("projectComputer", { name: projectPlaceName(), bundle });
      if (!reply.ok) {
        projectPlaceMessage(reply.message || "The folder could not be saved.", "error");
        return;
      }
      elements.projectPlaceDialog.close();
      if (["onedrive", "github"].includes(previous?.place)) showToast(`${previous.name || projectPlaceName()} is now in the folder ${reply.folderName || projectPlaceName()}. The copy in ${previous.place === "github" ? "GitHub" : "OneDrive"} stays where it was.`, "success");
    } catch (error) {
      projectPlaceMessage(error.message || String(error), "error");
    } finally {
      state.draftFolderSaving = false;
      projectPlaceBusy(false);
      if (elements.projectPlaceDialog.open) elements.projectPlaceComputer.focus();
    }
  }

  function showProjectPlaces() {
    elements.projectFolderQuestion.hidden = true;
    projectFolderGeneration++;
    projectDetailsQueue = [];
    projectFolderPath = [];
    projectFolderOpen = false;
    elements.projectPlaceFolders.hidden = true;
    projectGithubActive = false;
    projectGithubGeneration++;
    projectGithubIssue = null;
    delete elements.projectPlaceDialog.dataset.github;
    elements.projectPlaceAnother.hidden = true;
    elements.projectPlaceGithub.querySelector("small").textContent = "A repository you pick";
    elements.projectGithub.hidden = true;
    elements.projectGithubProjects.hidden = true;
    elements.projectPlacePlaces.hidden = false;
    elements.projectPlaceZip.parentElement.hidden = projectPlaceMode !== "open" || !state.directoryCanChoose;
    elements.projectPlaceNameField.hidden = projectPlaceMode === "open" || Boolean(state.project?.name || state.board && state.config.workspace.boardTitle && state.config.workspace.boardTitle !== "Untitled board");
    elements.projectPlaceSummary.hidden = projectPlaceMode === "open";
    elements.projectOpenList.hidden = projectPlaceMode !== "open" || !projectOpenLoaded || !projectOpenSigned && !elements.projectOpenLocal.querySelector(".project-open-row");
    elements.projectPlaceMore.hidden = projectPlaceMode === "open" && !projectOpenSigned;
    elements.projectPlaceHere.disabled = false;
    projectPlaceBusy(false);
    projectPlaceMessage("");
    elements.projectPlaceWait.hidden = true;
    if (projectPlaceMode === "open") {
      if (projectOpenLoaded && projectOpenSigned) {
        for (const button of elements.projectOpenList.querySelectorAll("button")) projectDetailsObserver?.observe(button);
        focusProjectList();
      }
      else { elements.projectPlaceOneDrive.focus(); void loadProjectList(); }
    }
    else elements.projectPlaceMore.focus();
  }

  function projectFolderRow(folder) {
    const button = document.createElement("button");
    button.type = "button"; button.className = "project-folder-row"; button.title = folder.name;
    const icon = (symbol) => {
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("aria-hidden", "true");
      const use = document.createElementNS("http://www.w3.org/2000/svg", "use"); use.setAttribute("href", `#${symbol}`); svg.append(use);
      return svg;
    };
    const name = document.createElement("span"); name.textContent = folder.name;
    const badge = document.createElement("small"); badge.textContent = folder.project ? "Project" : "";
    button.append(icon(folder.project ? "start-board-icon" : "board-folder"), name, badge, icon("start-arrow"));
    button.addEventListener("click", () => browseProjectFolders(folder.path, { open: projectFolderOpen }));
    return button;
  }

  function renderProjectFolderPath(path) {
    elements.projectPlacePath.replaceChildren();
    const parts = ["OneDrive", ...path];
    const shown = window.matchMedia("(max-width: 760px)").matches ? parts.slice(-2) : parts;
    shown.forEach((name, index) => {
      if (index) { const separator = document.createElement("span"); separator.textContent = "/"; elements.projectPlacePath.append(separator); }
      const button = document.createElement("button"); button.type = "button"; button.textContent = name; button.title = name;
      const position = parts.length - shown.length + index;
      button.addEventListener("click", () => browseProjectFolders(position === 0 ? [] : path.slice(0, position), { open: projectFolderOpen }));
      elements.projectPlacePath.append(button);
    });
  }

  function browseProjectFolders(path, { open = projectFolderOpen } = {}) {
    const generation = ++projectFolderGeneration;
    projectDetailsQueue = [];
    projectDetailsObserver?.disconnect();
    projectFolderPath = path;
    projectCustom = true;
    projectFolderOpen = open;
    projectFolderLoaded = false;
    projectPlaceBusy(true);
    projectPlaceMessage("");
    elements.projectPlaceWait.hidden = true;
    elements.projectPlacePlaces.hidden = true;
    elements.projectPlaceZip.parentElement.hidden = true;
    elements.projectPlaceNameField.hidden = true;
    elements.projectPlaceSummary.hidden = true;
    elements.projectOpenList.hidden = true;
    elements.projectPlaceMore.hidden = true;
    elements.projectPlaceFolders.hidden = false;
    elements.projectPlaceBack.hidden = false;
    elements.projectPlaceHere.textContent = open ? "Open" : "Save here";
    elements.projectPlaceHere.disabled = true;
    elements.projectPlaceFolderCopy.textContent = open ? "Open a project from this folder." : `Saves in ${["OneDrive", ...path, projectPlaceName()].join(" / ")}`;
    renderProjectFolderPath(path);
    elements.projectPlaceFolderList.replaceChildren();
    const loading = document.createElement("p"); loading.className = "project-folder-empty"; loading.textContent = `Looking in ${path.at(-1) || "OneDrive"}…`;
    elements.projectPlaceFolderList.append(loading);
    void projectRequest("projectFolders", { path }).then((reply) => {
      if (generation !== projectFolderGeneration || !elements.projectPlaceDialog.open) return;
      projectPlaceBusy(false);
      elements.projectPlaceFolderList.replaceChildren();
      if (!reply.ok) {
        const message = document.createElement("p"); message.className = "project-folder-empty"; message.textContent = "OneDrive did not answer. Try again";
        const retry = document.createElement("button"); retry.type = "button"; retry.className = "secondary-button"; retry.textContent = "Try again";
        retry.addEventListener("click", () => browseProjectFolders(path, { open }));
        elements.projectPlaceFolderList.append(message, retry);
        elements.projectPlaceWait.hidden = true;
        retry.focus();
        return;
      }
      projectFolderLoaded = true;
      projectPlaceMessage("");
      elements.projectPlaceWait.hidden = true;
      projectFolderItems = reply.folders || [];
      for (const folder of projectFolderItems) elements.projectPlaceFolderList.append(projectFolderRow(folder));
      if (!projectFolderItems.length) {
        const empty = document.createElement("p"); empty.className = "project-folder-empty"; empty.textContent = "No folders in here."; elements.projectPlaceFolderList.append(empty);
      }
      elements.projectPlaceHere.disabled = !path.length && open;
      if (projectFolderItems.length) elements.projectPlaceFolderList.querySelector("button")?.focus();
      else elements.projectPlaceHere.focus();
      for (const folder of projectFolderItems) queueProjectDetails({ remote: { root: "drive", path: folder.path, id: folder.id }, entry: { id: folder.id, name: folder.name, folder: {} },
        key: `folder:${folder.id}`, kind: "unknown", folderOnly: true }, (details) => {
        if (generation !== projectFolderGeneration) return;
        if (!details.project) return;
        folder.project = true;
        const old = [...elements.projectPlaceFolderList.children].find((row) => row.title === folder.name);
        if (old) {
          old.querySelector("svg use")?.setAttribute("href", "#start-board-icon");
          old.querySelector("small").textContent = "Project";
        }
      });
    });
  }

  async function openProjectFolder() {
    if (!projectFolderPath.length || elements.projectPlaceHere.disabled) return;
    await openProjectItem({ remote: { root: "drive", path: projectFolderPath }, name: projectFolderPath.at(-1), path: projectFolderPath, kind: "unknown" });
  }

  function projectDate(value) {
    return window.LedgerBoardProjectStorage.relativeDate(value);
  }

  function projectOpenPlace(item) {
    if (item.place === "computer") return "This computer";
    if (item.local) return item.place === "local" ? "Only in this browser" : item.place === "github" ? "GitHub" : "OneDrive";
    return "";
  }

  function projectOpenPicture(holder, item, reply) {
    holder.replaceChildren();
    const preview = reply?.previews?.find((value) => value.source);
    if (preview) {
      projectConflictPicture(holder, preview.source, preview.title || item.name);
      holder.dataset.kind = "diagram";
      return;
    }
    holder.dataset.kind = "board";
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("aria-hidden", "true");
    const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
    use.setAttribute("href", "#start-board-icon");
    svg.append(use);
    holder.append(svg);
  }

  function projectOpenRow(item) {
    const button = document.createElement("button");
    button.type = "button"; button.className = "project-open-row"; button.title = item.name;
    button.projectItem = item;
    button.projectItemKey = item.key || item.id || item.remote?.id || item.name;
    const name = document.createElement("strong"); name.textContent = item.name;
    const details = document.createElement("small"); details.className = "project-open-details";
    const date = projectDate(item.changed);
    details.textContent = [projectOpenPlace(item), item.folder || "", date].filter(Boolean).join(" · ");
    const pictures = document.createElement("span"); pictures.className = "project-open-pictures";
    projectOpenPicture(pictures, item);
    const arrow = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    arrow.classList.add("project-open-arrow"); arrow.setAttribute("aria-hidden", "true");
    const use = document.createElementNS("http://www.w3.org/2000/svg", "use"); use.setAttribute("href", "#start-arrow"); arrow.append(use);
    button.append(pictures, name, details, arrow);
    button.addEventListener("click", () => void openProjectItem(button.projectItem, button));
    return { button, details, pictures };
  }

  function queueProjectDetails(item, apply, options = {}) {
    const job = { item, apply, generation: projectOpenGeneration, priority: options.priority ?? projectDetailsBatch,
      order: options.order ?? 0, visible: options.visible || (() => true), drop: options.drop };
    projectDetailsQueue.push(job);
    void drainProjectDetails();
    return job;
  }

  async function drainProjectDetails() {
    if (projectDetailsRunning >= 3 || !projectDetailsQueue.length) return;
    projectDetailsQueue.sort((left, right) => right.priority - left.priority || left.order - right.order);
    const next = projectDetailsQueue.shift();
    if (next.generation !== projectOpenGeneration || !next.visible()) {
      next.drop?.();
      void drainProjectDetails();
      return;
    }
    next.started = true;
    projectDetailsRunning++;
    try {
      const reply = await projectRequest("projectDetails", { item: next.item });
      if (reply.ok && elements.projectPlaceDialog.open && next.generation === projectOpenGeneration) next.apply(reply);
    } finally {
      projectDetailsRunning--;
      void drainProjectDetails();
    }
  }

  function focusProjectList() {
    if (!elements.projectPlaceDialog.open || !elements.projectPlaceFolders.hidden || projectGithubActive) return;
    const first = [...elements.projectOpenList.querySelectorAll("button.project-open-row")].find((button) => !button.hidden && button.getClientRects().length);
    (first || elements.projectPlaceOneDrive).focus();
  }

  function renderProjectList(host, items) {
    const key = (item) => item.key || item.id || item.remote?.id || item.name;
    const current = [...host.querySelectorAll(".project-open-row")];
    if (items.length && current.length === items.length && current.every((button, index) => button.projectItemKey === key(items[index]))) {
      for (const [index, button] of current.entries()) {
        const previous = button.projectItem;
        button.projectItem = items[index];
        if (previous.name !== items[index].name || previous.changed !== items[index].changed) button.projectDetailsRefresh?.();
      }
      return;
    }
    host.replaceChildren();
    if (!items.length) {
      const empty = document.createElement("p");
      empty.textContent = host === elements.projectOpenLocal ? "No projects here yet." : host === elements.projectGithubProjects
        ? "No projects here yet. Anything you save to GitHub shows up here." : "No projects in OneDrive yet.";
      host.append(empty); return;
    }
    for (const [index, item] of items.entries()) {
      const { button, details, pictures } = projectOpenRow(item);
      host.append(button);
      let queued = false;
      let loaded = false;
      let visible = false;
      let job = null;
      let result = null;
      const drop = () => { if (job && !job.started) { projectDetailsQueue = projectDetailsQueue.filter((entry) => entry !== job); queued = false; job = null; } };
      const apply = (reply) => {
        result = reply;
        if (!reply.project) { button.hidden = true; return; }
        const current = button.projectItem;
        if (reply.name && current.place === "github") {
          button.title = reply.name;
          button.querySelector("strong").textContent = reply.name;
          current.name = reply.name;
        }
        const date = projectDate(current.changed);
        const diagrams = reply.diagrams ? `${reply.diagrams} diagram${reply.diagrams === 1 ? "" : "s"}` : "";
        const tickets = reply.tickets ? `${reply.tickets} ticket${reply.tickets === 1 ? "" : "s"}` : "";
        const counts = [tickets, diagrams].filter(Boolean).join(", ");
        button.projectDetailsText([projectOpenPlace(current), current.folder || "", counts, date].filter(Boolean).join(" · "));
        projectOpenPicture(pictures, current, reply);
      };
      const detail = (priority = projectDetailsBatch) => {
        if (loaded || queued) return;
        queued = true;
        job = queueProjectDetails(item, (reply) => { loaded = true; apply(reply); }, { priority, order: (host === elements.projectOpenRemote ? 10000 : 0) + index,
          visible: () => visible, drop: () => { queued = false; job = null; } });
      };
      if (projectDetailsObserver) projectDetailsObserver.observe(button);
      button.addEventListener("focus", () => { visible = true; detail(++projectDetailsBatch); });
      button.projectDetails = () => { visible = true; detail(++projectDetailsBatch); };
      button.projectDetailsVisible = (value) => { visible = value; if (value) detail(); else drop(); };
      button.projectDetailsOrder = (host === elements.projectOpenRemote ? 10000 : 0) + index;
      button.projectDetailsText = (text) => {
        if (projectOpening?.row === button) projectOpening.baseline = text;
        else details.textContent = text;
      };
      button.projectDetailsRefresh = () => {
        button.title = button.projectItem.name;
        button.querySelector("strong").textContent = button.projectItem.name;
        if (result) apply(result);
        else button.projectDetailsText([projectOpenPlace(button.projectItem), projectDate(button.projectItem.changed)].filter(Boolean).join(" · "));
      };
    }
  }

  async function loadProjectList(signIn = false, force = false) {
    const generation = projectOpenGeneration;
    if (projectOpenLoaded && projectOpenSigned && !force) { focusProjectList(); return; }
    if (projectOpenRequest) {
      const active = projectOpenRequest;
      if (signIn && !active.signIn && !projectOpenSigned) {
        await active.promise;
        if (generation === projectOpenGeneration && elements.projectPlaceDialog.open && !projectOpenSigned) return loadProjectList(true, force);
        if (generation === projectOpenGeneration && projectOpenSigned) focusProjectList();
      }
      return active.promise;
    }
    if (signIn) {
      projectPlaceBusy(true);
      projectPlaceMessage(projectAuthMessage("Waiting for Microsoft"));
      elements.projectPlaceWait.hidden = false;
    }
    if (!projectDetailsObserver && "IntersectionObserver" in window) {
      projectDetailsObserver = new IntersectionObserver((entries) => {
        projectDetailsBatch++;
        for (const entry of entries.sort((left, right) => left.target.projectDetailsOrder - right.target.projectDetailsOrder)) entry.target.projectDetailsVisible?.(entry.isIntersecting);
      }, { root: elements.projectPlaceDialog, rootMargin: "0px 0px 80px 0px" });
    }
    const pending = projectRequest("projectList", { signIn });
    projectOpenRequest = { promise: pending, signIn };
    try {
      const reply = await pending;
      if (generation !== projectOpenGeneration || !elements.projectPlaceDialog.open) return;
      projectOpenSigned = Boolean(reply.signed);
      projectOpenLoaded = Boolean(reply.ok && (!reply.signed || !reply.remoteError));
      if (projectPlaceMode === "open") elements.projectPlaceMore.hidden = !reply.signed;
      if (reply.signed) {
        elements.projectPlaceOneDrive.querySelector("span").textContent = "Your projects are below.";
        if (reply.defaultPath?.length) elements.projectPlaceOneDrivePath.textContent = reply.defaultPath.join(" / ");
      } else {
        elements.projectPlaceOneDrive.querySelector("span").textContent = "Sign in to see your projects.";
        elements.projectPlaceOneDrivePath.textContent = "Apps / LedgerBoard";
      }
      if (!reply.ok) {
        projectPlaceMessage(reply.code === "consent-denied" ? "Sign-in cancelled. Your work is still here." : "OneDrive did not answer. Try again.", "error");
        elements.projectOpenSignIn.hidden = Boolean(!reply.local?.length && !signIn);
        if (signIn && reply.code === "consent-denied" && elements.projectPlaceDialog.open) elements.projectPlaceOneDrive.focus();
        return;
      }
      renderProjectList(elements.projectOpenLocal, reply.local || []);
      if (projectPlaceMode === "open" && !projectGithubActive) {
        const selected = reply.signed && reply.remote?.length ? elements.projectPlaceOneDrive
          : reply.local?.length ? elements.projectPlaceComputer : null;
        for (const button of [elements.projectPlaceComputer, elements.projectPlaceOneDrive, elements.projectPlaceGithub]) {
          if (button === selected) button.setAttribute("aria-current", "true");
          else button.removeAttribute("aria-current");
        }
      }
      if (reply.remoteError || !reply.signed) {
        elements.projectOpenRemote.replaceChildren();
        if (reply.remoteError) {
          const message = document.createElement("p"); message.textContent = "OneDrive did not answer. Try again.";
          elements.projectOpenRemote.append(message);
        }
      } else renderProjectList(elements.projectOpenRemote, reply.remote || []);
      const newcomer = !reply.signed && !reply.local?.length && !reply.remoteError;
      const emptyDevice = !reply.local?.length;
      elements.projectOpenList.hidden = projectGithubActive || newcomer || !elements.projectFolderQuestion.hidden;
      elements.projectOpenDeviceHeading.hidden = emptyDevice;
      elements.projectOpenLocal.hidden = emptyDevice;
      elements.projectOpenSignIn.hidden = newcomer || Boolean(reply.signed && !reply.remoteError);
      elements.projectOpenSignIn.textContent = reply.signed ? "Try again" : "Sign in to OneDrive";
      if (reply.signed && !reply.remoteError) projectPlaceMessage("");
      else if (!signIn && !reply.remoteError) projectPlaceMessage("");
      if (reply.remoteError && signIn) projectPlaceMessage(reply.message || "OneDrive did not answer. Try again.", "error");
      if (!projectDetailsObserver) for (const button of elements.projectOpenList.querySelectorAll("button")) button.projectDetails?.();
    } catch (error) {
      if (generation === projectOpenGeneration) projectPlaceMessage(error.message || "The projects could not be read.", "error");
    } finally {
      if (generation === projectOpenGeneration) {
        if (projectOpenRequest?.promise === pending) projectOpenRequest = null;
        if (!projectOpening) projectPlaceBusy(false);
        elements.projectPlaceWait.hidden = true;
        if (signIn && projectOpenSigned) focusProjectList();
      }
    }
  }

  function finishProjectOpening(opening, cancel = false) {
    if (projectOpening !== opening) return;
    projectOpening = null;
    if (opening.row) {
      opening.row.removeAttribute("aria-busy");
      opening.row.projectDetailsText?.(opening.baseline);
      if (opening.row === elements.projectPlaceHere) opening.row.textContent = opening.baseline;
    }
    elements.projectOpenProgress.textContent = "";
    if (cancel) void projectRequest("projectOpenCancel", { opening: opening.token });
  }

  function updateProjectOpening(message) {
    const opening = projectOpening;
    if (!opening || opening.token !== message.opening || !elements.projectPlaceDialog.open) return;
    if (Number.isInteger(message.total) && message.total >= 0) {
      const text = `Opening… ${message.done} of ${message.total}`;
      if (opening.row?.classList.contains("project-open-row")) opening.row.querySelector(".project-open-details").textContent = text;
      else if (opening.row === elements.projectPlaceHere) opening.row.textContent = text;
    }
  }

  async function openProjectItem(item, row = null) {
    if (projectOpening?.row === row && row) return;
    if (projectOpening) finishProjectOpening(projectOpening, true);
    if (keepUnfinishedCard()) return;
    const same = item.local && item.id === state.project?.id;
    if (!same) beginBoardSwitch("project", { target: item.local ? item.id : null });
    const generation = projectOpenGeneration;
    if (!await settleProjectWork()) {
      if (!same) finishBoardSwitch({ restore: true });
      return;
    }
    if (generation !== projectOpenGeneration || !elements.projectPlaceDialog.open) {
      if (!same) finishBoardSwitch({ restore: true });
      return;
    }
    row ||= projectFolderOpen ? elements.projectPlaceHere : null;
    const opening = { token: `project-open-${++projectOpeningSequence}`, row, baseline: row?.querySelector(".project-open-details")?.textContent ?? row?.textContent ?? "" };
    projectOpening = opening;
    elements.projectOpenProgress.textContent = `Opening ${item.name}`;
    if (row) {
      row.setAttribute("aria-busy", "true");
      if (row.classList.contains("project-open-row")) row.querySelector(".project-open-details").textContent = "Opening…";
      else row.textContent = "Opening…";
    }
    projectPlaceBusy(true);
    projectPlaceMessage("");
    try {
      const reply = await projectRequest("projectOpen", { item, opening: opening.token });
      if (projectOpening !== opening || generation !== projectOpenGeneration) return;
      if (!reply.ok) {
        if (!same) finishBoardSwitch({ restore: true });
        if (!reply.cancelled) projectPlaceMessage(reply.message || "The project could not be opened.", "error");
        return;
      }
      if (!same && boardSwitch) {
        if (reply.project?.id) boardSwitch.target = reply.project.id;
        if (reply.project?.kind === "diagram" || !state.board || state.project?.id === reply.project?.id) {
          finishBoardSwitch();
          if (reply.project?.kind === "diagram" && state.board) resetProjectSurface();
        }
      }
      finishProjectOpening(opening);
      elements.projectPlaceDialog.close();
      if (reply.project?.kind === "diagram") {
        setView("diagrams");
        if (diagramGallery) void diagramGallery.reveal();
      } else if (reply.project?.kind === "board" || item.place === "computer") setView("board");
      startScreen?.updateContinue();
    } finally {
      finishProjectOpening(opening);
      if (generation === projectOpenGeneration && !projectOpening) projectPlaceBusy(false);
    }
  }

  function openProjectRename() {
    if (!state.project) return;
    closeBoardActions();
    elements.projectRenameName.value = entry?.projectName(state.project, state.board ? state.config.workspace.boardTitle : "", diagramEditor?.store.getState().document?.title) || "Untitled project";
    elements.projectRenameDialog.showModal();
    elements.projectRenameName.focus();
    elements.projectRenameName.select();
  }

  function updateProjectBar() {
    if (!standalone) return;
    if (!state.project) {
      elements.saveState.setAttribute("aria-live", "polite");
      elements.projectSaveAnnouncer.textContent = "";
      if (elements.saveStateIcon.querySelector("svg") && !elements.saveStateIcon.querySelector('[href="#board-folder"]')) elements.saveStateIcon.replaceChildren();
      delete elements.saveState.dataset.place;
      delete elements.saveState.dataset.projectState;
      if (state.storageMode === "project") state.storageMode = "direct";
      updateFileConflictBar();
      return;
    }
    elements.saveState.setAttribute("aria-live", "off");
    const status = projectBarStatus();
    const local = !state.project.place;
    const github = state.project.place === "github";
    const boardPending = projectBoardPending();
    const provider = github ? "GitHub" : "OneDrive";
    const pending = github && status === "saving" && (state.projectStatus?.waiting || boardPending);
    const labels = { local: state.project.persistent === false ? "Gone when this tab closes" : "Only in this browser",
      saving: pending ? "Saves in a moment" : "Saving", saved: `Saved to ${provider}`,
      auth: boardPending || state.projectStatus?.pending ? `Sign in to ${provider} to save` : `Sign in to ${provider}`,
      offline: "Will save when the connection is back", conflict: "Changed in both places",
      gone: `This project is no longer in ${provider}. Your copy is still here.`,
      full: "OneDrive is full. Your copy is safe here.", retry: `${provider} is busy. Your changes will save shortly.`,
      error: "Could not save. Your copy is still here." };
    const comparison = state.mergeConflicts.some((item) => item.kind === "reference");
    const phrase = comparison ? "Could not be compared" : labels[status] || (local ? "Only in this browser" : `Saved to ${provider}`);
    const short = { saving: pending ? "Save now" : "Saving", auth: "Sign in", offline: "Offline", full: "Full",
      conflict: "Choose", gone: "Not saved", retry: "Not saved", error: "Not saved" }[status] || "";
    const accessible = comparison ? "Could not be compared. Your copy is still here."
      : status === "conflict" ? state.mergeConflicts.some(model.fieldQuestion) ? "Choose which change to keep" : "Changed in both places. Your copy is still here."
        : status === "saved" ? `Saved to ${provider}. Change where this project lives` : github && status === "error" ? state.projectStatus?.message || phrase : phrase;
    elements.saveState.dataset.state = status === "saved" || local && !boardPending ? "saved" : status === "saving" ? "saving" : ["conflict", "error", "full"].includes(status) ? "error" : "pending";
    elements.saveState.dataset.projectState = status;
    elements.saveState.dataset.place = state.project.place || "local";
    if (github || state.project.place === "onedrive" && status !== "saving") {
      const href = github ? "#landing-github" : "#landing-onedrive";
      if (elements.saveStateIcon.querySelector("use")?.getAttribute("href") !== href) {
        const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
        icon.setAttribute("aria-hidden", "true"); icon.classList.add("project-cloud-icon");
        const use = document.createElementNS("http://www.w3.org/2000/svg", "use"); use.setAttribute("href", href); icon.append(use);
        elements.saveStateIcon.replaceChildren(icon);
      }
    } else if (elements.saveStateIcon.childElementCount || elements.saveStateIcon.textContent) elements.saveStateIcon.replaceChildren();
    setText(elements.saveStateLabel, phrase);
    setText(elements.saveStateDetail, state.projectFailure || state.projectStatus?.message || (local && state.project.persistent === false ? "It will be gone when this tab closes." : phrase));
    elements.saveStateDetail.setAttribute("aria-hidden", "true");
    elements.saveStateDetail.parentElement.hidden = true;
    elements.saveStateScope.hidden = true;
    elements.saveStatePhrase.hidden = !(local || status === "conflict" || pending) || ["auth", "error"].includes(status);
    elements.saveStateAction.hidden = local && !["auth", "conflict", "error"].includes(status);
    setText(elements.saveStatePhrase, elements.saveStatePhrase.hidden ? "" : phrase);
    setText(elements.saveStateAction, elements.saveStateAction.hidden ? "" : pending ? "Save now" : status === "conflict" ? "Choose" : phrase);
    const actionLabel = pending ? "Save now" : accessible;
    if (elements.saveStateAction.getAttribute("aria-label") !== actionLabel) elements.saveStateAction.setAttribute("aria-label", actionLabel);
    if (elements.saveStateAction.dataset.short !== short) elements.saveStateAction.dataset.short = short;
    if (elements.projectSaveAnnouncer.textContent !== phrase) elements.projectSaveAnnouncer.textContent = phrase;
    elements.saveState.title = local && window.LedgerBoardEntry?.safari?.() ? "Safari removes it if you do not come back for a week." : elements.saveStateDetail.textContent;
    elements.saveState.hidden = false;
    elements.draftSaveShortcut.textContent = "Choose where to save";
    elements.draftSaveShortcut.setAttribute("aria-label", "Choose where to save");
    elements.draftSaveShortcut.hidden = !local;
    elements.saveButton.hidden = true;
    elements.projectSaveButton.hidden = !projectGithubCanSave();
  }

  function projectGithubCanSave() {
    return state.project?.place === "github" && (state.projectStatus?.waiting || projectBoardPending());
  }

  function draftHasContent() {
    if (!isDraft() || !state.board) return false;
    const initial = model.createDraftBundle({ timeZone: state.config.workspace.timezone });
    return model.serializeBoard(state.board) !== initial.boardSource
      || JSON.stringify(state.config) !== JSON.stringify(model.parseConfig(initial.configSource))
      || state.historySource !== initial.historySource;
  }

  function settleProjectWaiters(ready) {
    for (const resolve of projectSaveWaiters) resolve(ready);
    projectSaveWaiters.clear();
  }

  async function settleProjectWork({ sample = false, discardBoard = false } = {}) {
    if (!state.project) {
      if (!discardBoard && state.board && (state.dirtyBoard || state.dirtyConfig) && canAutosaveMove() && !hasProviderStorage()
          && state.storageMode !== "draft") {
        if (!state.saveInFlight) persistChanges({ manual: true, quiet: true });
        if (state.saveInFlight) {
          const ready = await new Promise((resolve) => projectSaveWaiters.add(resolve));
          if (!ready) return false;
        }
      }
      if (diagramEditor?.store.getState().file?.fileId) {
        const result = await diagramEditor.flush();
        if (!result?.ok && !sample) { showToast("Keep the diagram before switching projects.", "warning"); return false; }
      }
      return true;
    }
    const project = state.project.id;
    if (!ticketPanel.flush({ focus: !sample }) && !sample) return false;
    while (state.project?.id === project && (state.dirtyBoard || state.dirtyConfig || state.saveInFlight)) {
      if (!state.saveInFlight) persistChanges({ manual: true, quiet: true });
      if (state.saveInFlight) {
        const ready = await new Promise((resolve) => projectSaveWaiters.add(resolve));
        if (!ready) return false;
      } else if (state.dirtyBoard || state.dirtyConfig) return false;
    }
    if (state.project?.id !== project) return false;
    if (diagramEditor?.store.getState().file?.fileId) {
      const result = await diagramEditor.flush();
      if (!result?.ok) {
        if (sample && ["pending", "gesture", "sample"].includes(result?.reason)) return true;
        showToast("The diagram could not be saved to this project. Keep it before switching.", "warning");
        return false;
      }
    }
    return true;
  }

  function requestNewBoard() {
    if (!standalone || boardOpening) return;
    if (guardDirectoryAccess()) return;
    if (keepUnfinishedCard()) return;
    if (state.currentView !== "board") setView("board");
    if (state.project) {
      if (!state.board && state.project.kind === "diagram") {
        startNewBoard({ columnId: state.quickAdd?.columnId || null });
        return;
      }
      if (!state.project.place && !draftHasContent() && !hasPendingBoardChanges()) {
        setView("board");
        if (state.quickAdd) openQuickAdd(state.quickAdd.columnId);
        else openQuickAdd(firstColumnId(), elements.addCardButton);
        return;
      }
      if (state.project.persistent === false && draftHasContent()) {
        elements.freshBoardCopy.textContent = "This project exists only in this tab. Choose where to save or export a ZIP before starting another.";
        elements.continueDraftButton.textContent = "Continue my project";
        elements.freshBoardDialog.showModal();
        return;
      }
      startNewBoard({ columnId: firstColumnId() });
      return;
    }
    if (isDraft() && !draftHasContent() && !hasPendingBoardChanges()) {
      setView("board");
      if (state.quickAdd) openQuickAdd(state.quickAdd.columnId);
      else openQuickAdd(firstColumnId(), elements.addCardButton);
      return;
    }
    if (state.board && (hasPendingBoardChanges() || (isDraft() && draftHasContent()))) {
      elements.freshBoardCopy.textContent = isDraft()
        ? "This tab keeps one draft at a time. Starting fresh replaces the current draft. Save it to a folder or export a ZIP to keep it."
        : hasProviderStorage()
            ? "Starting fresh replaces the connected board in this tab. Save or export any unsaved work first."
            : "Starting fresh replaces the board in this tab. Save any unsaved changes first, or discard them to continue.";
      elements.continueDraftButton.textContent = isDraft() ? "Continue my draft" : "Keep current board";
      elements.freshBoardDialog.showModal();
      return;
    }
    startNewBoard({ columnId: state.quickAdd?.columnId || null });
  }

  async function startNewBoard({ columnId = null, focus = true, opener = null } = {}) {
    if (!standalone || boardOpening) return;
    if (guardDirectoryAccess()) return;
    if (keepUnfinishedCard()) return;
    beginBoardSwitch("new", { preview: true });
    state.directoryOpening = false;
    boardOpening = true;
    elements.boardActionsToggle.disabled = true;
    if (!state.board && elements.welcomePanel.dataset.state === "error") {
      elements.welcomePanel.dataset.state = "ready";
      elements.welcomePanel.hidden = true;
    }
    placeWorkspaceControls();
    if (columnId) {
      boardQuickAddPending = { columnId, focus, opener };
      renderBoard({ animate: false });
      if (!state.board || boardSwitch?.preview) openQuickAdd(columnId, opener || elements.addCardButton, { focus });
    }
    if (!await settleProjectWork({ discardBoard: elements.freshBoardDialog.open })) {
      boardOpening = false;
      elements.boardActionsToggle.disabled = false;
      boardQuickAddPending = null;
      finishBoardSwitch({ restore: true });
      return;
    }
    if (elements.freshBoardDialog.open) elements.freshBoardDialog.close();
    clearAutosaveTimer();
    abandonSaveOperation({ notifyHost: true });
    state.saveInFlight = false;
    state.saveQueued = false;
    state.pendingSave = null;
    state.exportPending = false;
    state.draftHintDismissed = false;
    if (!boardSwitch?.preview && state.board || !state.quickAdd) closeQuickAdd({ keepPending: true });
    clearTicketFilters();
    vscode.postMessage({ type: "newBoard" });
  }

  function openDraftSave() {
    if (state.project || isDraft()) openProjectPlace();
  }

  function updateDraftControls() {
    const draft = isDraft() && !state.project;
    const projectDraft = Boolean(state.project && !state.project.place);
    const preview = Boolean(boardSwitch?.preview);
    elements.configBoardTitle.maxLength = standalone ? 120 : 80;
    elements.appShell.dataset.draft = String(draft);
    elements.draftBoardHeading.hidden = !draft && !projectDraft;
    elements.connectedBoardHeading.hidden = draft;
    elements.draftBoardTitle.hidden = !draft && !projectDraft;
    elements.boardTitle.hidden = draft || projectDraft;
    elements.draftBoardStatus.hidden = !draft;
    elements.draftBoardStatus.textContent = projectDraft ? state.project.persistent === false ? "Gone when this tab closes" : "Only in this browser" : "Draft in this tab";
    elements.draftMetaDivider.hidden = !draft;
    elements.draftSaveButton.hidden = !draft;
    elements.boardView.setAttribute("aria-labelledby", draft || projectDraft ? "draftBoardTitle" : "boardTitle");
    elements.newBoardButton.hidden = !standalone || !state.board || preview;
    elements.welcomeNewBoardButton.hidden = !standalone || Boolean(state.board)
      || elements.welcomePanel.dataset.state === "error" && boardTroubleState?.failure?.operation !== "new-board";
    if (standalone) {
      labelBoardSaveControls(state.currentView === "diagrams");
      elements.draftBoardTitle.textContent = entry?.projectName(state.project, state.config.workspace?.boardTitle) || "Untitled project";
      if (state.project) {
        setProjectName(entry?.projectName(state.project, state.board ? state.config.workspace?.boardTitle : "", diagramEditor?.store.getState().document?.title) || "Untitled project");
        elements.boardActionsToggle.setAttribute("aria-label", `${elements.projectName.textContent}, project menu`);
      }
      if (state.board) {
        elements.connectButtonLabel.textContent = standalone ? standaloneConnectLabel() : draft
          ? state.directoryCanChoose ? "Open board folder" : "Open a project"
          : elements.connectButtonLabel.textContent;
        elements.reloadButton.disabled = draft;
        if (draft) elements.disconnectBoardButton.hidden = true;
      }
    }
    if (preview) {
      elements.draftBoardHeading.hidden = false;
      elements.connectedBoardHeading.hidden = true;
      elements.draftBoardTitle.hidden = false;
      elements.boardTitle.hidden = true;
      elements.draftBoardStatus.hidden = true;
      elements.draftBoardTitle.textContent = "Untitled project";
      elements.boardView.setAttribute("aria-labelledby", "draftBoardTitle");
      setProjectName("Untitled project");
    }
    updateDraftHint();
    placeWorkspaceControls();
  }

  function updateDraftHint() {
    if (standalone) {
      elements.draftHint.hidden = Boolean(!boardSwitch?.preview && (state.project || state.board || state.directoryFolderOpen) || state.draftHintDismissed || sampleActive());
      if (elements.draftHint.parentElement !== elements.boardToolGroup) elements.boardToolGroup.insertBefore(elements.draftHint, elements.addCardButton);
      return;
    }
    const empty = state.board?.columns.every((column) => column.cards.length === 0);
    const first = state.board?.columns[0];
    if (first) elements.draftHintCopy.textContent = `Add it to ${first.label}, then move it across the board as work progresses.`;
    elements.boardGuideButton.firstChild.textContent = "Explore sample board";
    elements.draftHint.hidden = !empty || state.draftHintDismissed || boardHasFilters() || sampleActive();
    if (elements.draftHint.hidden) {
      if (!standalone && elements.draftHint.parentElement !== elements.boardView) elements.boardView.append(elements.draftHint);
    } else if (first) {
      const list = elements.kanbanBoard.querySelector(`.card-list[data-column="${first.id}"]`);
      if (list && elements.draftHint.parentElement !== list) list.append(elements.draftHint);
    }
  }

  function boardHasFilters() {
    return Boolean(elements.searchInput.value || elements.areaFilter.value
      || elements.assigneeFilter.value || elements.priorityFilter.value
      || state.ticketColumnFilter || state.ticketOpenFilter);
  }

  function clearTicketFilters() {
    elements.searchInput.value = "";
    elements.areaFilter.value = "";
    elements.assigneeFilter.value = "";
    elements.priorityFilter.value = "";
    state.ticketColumnFilter = null;
    state.ticketOpenFilter = false;
    renderBoardMembers();
  }

  function resetTicketFilters() {
    clearTicketFilters();
    renderBoard();
    closeFilters({ restoreFocus: true });
  }

  function renderFilterSummary(total = 0, visible = 0) {
    const filters = [];
    const query = elements.searchInput.value.trim();
    if (query) filters.push({ key: "search", label: `Search: ${query}` });
    if (elements.areaFilter.value) filters.push({ key: "area", label: `Label: ${getEntity(elements.areaFilter.value).name}` });
    if (state.ticketColumnFilter) filters.push({ key: "column", label: statusLabel(state.ticketColumnFilter) });
    if (state.ticketOpenFilter) filters.push({ key: "open", label: "Open tickets" });
    if (elements.assigneeFilter.value) filters.push({
      key: "assignee",
      label: `Person: ${elements.assigneeFilter.value === "__unassigned__" ? "No one yet" : getPerson(elements.assigneeFilter.value).name}`,
    });
    if (elements.priorityFilter.value) filters.push({ key: "priority", label: elements.priorityFilter.value });
    const selected = filters.filter((filter) => filter.key !== "search").length;
    elements.filterCount.textContent = String(selected);
    elements.filterCount.hidden = selected === 0;
    elements.filtersToggle.classList.toggle("is-applied", selected > 0);
    elements.filterSummary.hidden = state.currentView !== "board" || filters.length === 0;
    elements.filterSummary.replaceChildren();
    if (!filters.length) return;
    const copy = document.createElement("span");
    copy.textContent = `${visible} of ${total} ${total === 1 ? "ticket" : "tickets"}`;
    elements.filterSummary.append(copy);
    filters.forEach((filter) => {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "filter-pill";
      chip.setAttribute("aria-label", `Remove filter: ${filter.label}`);
      const text = document.createElement("span");
      text.textContent = filter.label;
      chip.append(text, createBoardIcon("board-close"));
      chip.addEventListener("click", () => {
        if (filter.key === "column") state.ticketColumnFilter = null;
        else if (filter.key === "open") state.ticketOpenFilter = false;
        else {
          const input = { search: elements.searchInput, area: elements.areaFilter, assignee: elements.assigneeFilter, priority: elements.priorityFilter }[filter.key];
          input.value = "";
        }
        renderBoard();
        (elements.filterSummary.querySelector("button") || elements.filtersToggle).focus();
      });
      elements.filterSummary.append(chip);
    });
    const clear = document.createElement("button");
    clear.type = "button";
    clear.className = "filter-clear";
    clear.textContent = "Clear all";
    clear.addEventListener("click", resetTicketFilters);
    elements.filterSummary.append(clear);
  }

  function revealFirstFilteredColumn() {
    const card = elements.kanbanBoard.querySelector(".kanban-card:not(.is-filtered-out)");
    if (card) selectMobileColumn(card.closest(".kanban-column").dataset.column);
  }

  function showTicketScope({ column, assignee, open = false }) {
    clearTicketFilters();
    state.ticketColumnFilter = column || null;
    state.ticketOpenFilter = open;
    if (assignee !== undefined) elements.assigneeFilter.value = assignee ?? "__unassigned__";
    setView("board");
    renderBoard();
    const card = elements.kanbanBoard.querySelector(".kanban-card:not(.is-filtered-out)");
    const target = column || card?.closest(".kanban-column")?.dataset.column || firstColumnId();
    selectMobileColumn(target);
    if (window.innerWidth > 760 && elements.boardCanvas.scrollWidth > elements.boardCanvas.clientWidth) {
      const lane = [...elements.kanbanBoard.children].find((item) => item.dataset.column === target);
      if (lane) elements.boardCanvas.scrollLeft = lane.offsetLeft - elements.kanbanBoard.offsetLeft;
    }
    elements.boardTab.focus({ preventScroll: true });
  }

  function renderBoardMembers() {
    const focused = document.activeElement?.dataset?.personFilter;
    const overflowFocused = document.activeElement?.classList.contains("board-person-overflow");
    elements.boardMembers.replaceChildren();
    const people = state.config.people;
    elements.boardMembers.hidden = !state.board || Boolean(boardSwitch?.preview) || people.length === 0;
    if (!state.board || boardSwitch?.preview || !people.length) return;
    people.forEach((person) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "board-person";
      button.dataset.personFilter = person.id;
      button.setAttribute("aria-label", `Filter by ${person.name}`);
      button.setAttribute("aria-pressed", String(elements.assigneeFilter.value === person.id));
      button.title = person.name;
      const avatar = document.createElement("span");
      avatar.className = "person-avatar";
      paintPersonAvatar(avatar, person);
      button.append(avatar);
      button.addEventListener("click", () => {
        elements.assigneeFilter.value = elements.assigneeFilter.value === person.id ? "" : person.id;
        renderBoard();
        renderBoardMembers();
        if (elements.assigneeFilter.value) revealFirstFilteredColumn();
      });
      elements.boardMembers.append(button);
    });
    const overflow = document.createElement("button");
    overflow.type = "button";
    overflow.className = "board-person-overflow";
    overflow.setAttribute("aria-expanded", String(!elements.filtersPopover.hidden));
    overflow.setAttribute("aria-controls", "filtersPopover");
    overflow.addEventListener("click", () => openFilters({ focus: "assignee" }));
    elements.boardMembers.append(overflow);
    elements.boardMembers.title = `Filter by person: ${people.map((person) => person.name).join(", ")}`;
    elements.boardMembers.setAttribute("aria-description", people.map((person) => person.name).join(", "));
    layoutBoardMembers();
    if (focused) {
      const button = [...elements.boardMembers.children].find((item) => item.dataset.personFilter === focused && !item.hidden);
      (button || (overflow.hidden ? null : overflow))?.focus({ preventScroll: true });
    } else if (overflowFocused && !overflow.hidden) overflow.focus({ preventScroll: true });
  }

  function scheduleBoardMemberLayout() {
    if (boardMembersLayoutFrame) return;
    boardMembersLayoutFrame = window.requestAnimationFrame(() => {
      boardMembersLayoutFrame = 0;
      layoutBoardMembers();
    });
  }

  function observeBoardToolbar() {
    const group = elements.boardToolGroup;
    if (window.MutationObserver) {
      const observer = new window.MutationObserver((records) => {
        if (records.some((record) => !elements.boardMembers.contains(record.target))) scheduleBoardMemberLayout();
      });
      observer.observe(group, { attributes: true, childList: true, subtree: true, attributeFilter: ["hidden", "class", "style"] });
    }
    if (window.ResizeObserver) {
      const observer = new window.ResizeObserver(scheduleBoardMemberLayout);
      observer.observe(group);
      for (const child of group.children) {
        if (child !== elements.boardMembers && child.id !== "filtersPopover" && !child.classList.contains("toolbar-gap")) observer.observe(child);
      }
    }
    if (document.fonts?.addEventListener) document.fonts.addEventListener("loadingdone", scheduleBoardMemberLayout);
  }

  function layoutBoardMembers() {
    const group = elements.boardToolGroup;
    const members = elements.boardMembers;
    const faces = [...members.querySelectorAll(".board-person")];
    const overflow = members.querySelector(".board-person-overflow");
    if (group.hidden || !faces.length || !overflow) return;
    const groupWidth = group.getBoundingClientRect().width;
    if (!groupWidth) return;
    const style = getComputedStyle(group);
    const gap = Number.parseFloat(style.columnGap) || 0;
    const children = [...group.children].filter((child) => child !== members && child.id !== "filtersPopover"
      && !child.hidden && getComputedStyle(child).display !== "none" && getComputedStyle(child).position !== "absolute");
    const fixed = children.reduce((width, child) => width + (child.classList.contains("toolbar-gap") ? 0 : child.getBoundingClientRect().width), 0);
    const membersStyle = getComputedStyle(members);
    const padding = (Number.parseFloat(membersStyle.paddingLeft) || 0) + (Number.parseFloat(membersStyle.paddingRight) || 0);
    const available = groupWidth - fixed - gap * children.length - padding;
    const faceStyle = getComputedStyle(faces[0]);
    const faceWidth = (Number.parseFloat(faceStyle.width) || 0) + (Number.parseFloat(faceStyle.marginLeft) || 0);
    const overflowStyle = getComputedStyle(overflow);
    const overflowWidth = (Number.parseFloat(overflowStyle.width) || 0) + (Number.parseFloat(overflowStyle.marginLeft) || 0);
    if (faceWidth <= 0) return;
    let capacity = Math.max(0, Math.floor(available / faceWidth));
    if (faces.length > capacity) capacity = Math.max(0, Math.floor((available - overflowWidth) / faceWidth));
    const selected = elements.assigneeFilter.value;
    const visible = new Set(faces.slice(0, capacity).map((face) => face.dataset.personFilter));
    if (faces.some((face) => face.dataset.personFilter === selected) && !visible.has(selected)) {
      if (capacity) {
        visible.delete(faces[capacity - 1].dataset.personFilter);
        visible.add(selected);
      }
    }
    const active = document.activeElement;
    faces.forEach((face) => {
      face.hidden = !visible.has(face.dataset.personFilter);
      face.setAttribute("aria-pressed", String(face.dataset.personFilter === selected));
    });
    const hidden = faces.length - visible.size;
    overflow.hidden = hidden === 0 || available < overflowWidth;
    overflow.textContent = `+${hidden}`;
    overflow.setAttribute("aria-label", `Show ${hidden} more people`);
    overflow.title = `Show ${hidden} more people`;
    if (active?.dataset.personFilter && !visible.has(active.dataset.personFilter) && !overflow.hidden) {
      overflow.focus({ preventScroll: true });
    }
  }

  async function connectRepository(options = {}) {
    if (standalone && state.storageMode === "google-drive" && !options.folder) {
      openGoogleDriveConnection();
      return;
    }
    if (standalone && !options.folder && !options.entryAction) {
      openProjectDialog(options);
      return;
    }
    if (keepUnfinishedCard()) return;
    const switching = beginBoardSwitch("folder");
    if (!await settleProjectWork()) {
      finishBoardSwitch({ restore: true, switching });
      return;
    }
    if (boardSwitch !== switching) return;
    if (state.storageMode === "google-drive") {
      finishBoardSwitch({ restore: true, switching });
      openGoogleDriveConnection();
      return;
    }
    if (hasPendingBoardChanges()
        && !await askBoardQuestion("Leave this board?", "Changes that are not saved or exported would be lost. Keep a copy before opening another board.", "Leave board")) {
      finishBoardSwitch({ restore: true, switching });
      return;
    }
    if (boardSwitch !== switching) return;
    if (standalone && !state.directoryCanChoose) {
      finishBoardSwitch({ restore: true, switching });
      chooseImportFiles(elements.importBoardFilesInput);
      return;
    }
    vscode.postMessage({ type: "selectBoard", ...(options?.entryAction ? { entryAction: true } : {}) });
  }

  async function openSavedRepository({ entryAction = false } = {}) {
    if (keepUnfinishedCard()) return;
    const switching = beginBoardSwitch("folder");
    if (!await settleProjectWork()) {
      finishBoardSwitch({ restore: true, switching });
      return;
    }
    if (boardSwitch !== switching) return;
    if (hasPendingBoardChanges()
        && !await askBoardQuestion("Leave this board?", "Changes that are not saved or exported would be lost. Keep a copy before opening another board.", "Leave board")) {
      finishBoardSwitch({ restore: true, switching });
      return;
    }
    if (boardSwitch !== switching) return;
    vscode.postMessage({ type: "openSavedBoard", ...(entryAction ? { entryAction: true } : {}) });
  }

  async function openGoogleDriveConnection() {
    if (!googleDriveAvailable) return;
    if (keepUnfinishedCard()) return;
    if (state.storageMode !== "google-drive"
        && hasPendingBoardChanges()
        && !await askBoardQuestion("Connect Google Drive?", "Changes that are not saved or exported would be lost when this board is replaced.", "Connect")) {
      return;
    }
    if (!elements.googleDriveConnectDialog.open) {
      state.googleDriveFocusTarget = document.activeElement;
      elements.googleDriveConnectDialog.showModal();
      elements.googleDriveBrokerUrl.focus();
    }
  }

  function closeGoogleDriveConnection() {
    if (elements.googleDriveConnectDialog.open) elements.googleDriveConnectDialog.close();
    state.googleDriveFocusTarget?.focus?.();
    state.googleDriveFocusTarget = null;
  }

  function connectGoogleDrive(event) {
    event.preventDefault();
    if (!googleDriveAvailable) return;
    const brokerUrl = elements.googleDriveBrokerUrl.value.trim();
    if (!brokerUrl) {
      elements.googleDriveBrokerUrl.focus();
      return;
    }
    closeGoogleDriveConnection();
    updateSaveState("saving", "Connecting…", "Waiting for Google consent");
    vscode.postMessage({
      type: "connectGoogleDrive",
      config: {
        brokerUrl,
        create: elements.googleDriveCreateBundle.checked,
        reconnect: state.storageMode === "google-drive",
      },
    });
  }

  async function disconnectRepository() {
    if (keepUnfinishedCard()) return;
    const message = hasProviderStorage() && state.storageRecovery
      ? `Disconnecting ${providerName()} would lose the unfinished save in this tab. Export a copy first if you need it.`
      : state.storageRecovery
        ? "The unfinished save would stay in this tab when you close the board."
      : "Changes that are not saved or exported would be lost when you close this board.";
    if ((hasPendingBoardChanges() || state.storageRecovery) && !await askBoardQuestion("Close this board?", message, "Close board")) {
      return;
    }
    vscode.postMessage({
      type: "disconnectBoard",
      discardRecovery: !state.storageRecovery,
    });
  }

  function importSelectedFiles(event) {
    const files = Array.from(event.target.files ?? []);
    const ticket = event.target.dataset.ticket || null;
    delete event.target.dataset.ticket;
    event.target.value = "";
    if (event.target === elements.boardImportTroubleInput) elements.boardImportTroubleDialog.close();
    if (files.length) void importFiles(files, { ticket });
  }

  function chooseImportFiles(input, accept = ".md,.zip,.ledgerdraw,.json,text/markdown,application/zip", ticket = null) {
    input.accept = accept;
    if (ticket) input.dataset.ticket = ticket;
    else delete input.dataset.ticket;
    input.click();
  }

  function fileTarget(event) {
    return window.LedgerBoardDiagramAssets.loadProjectFiles().dropTarget(event, sampleActive(), elements.cardDialog.open, state.editingCardId);
  }

  function clearFileDrop() {
    if (fileDropTarget) delete fileDropTarget.dataset.fileDrop;
    fileDropTarget = null;
    delete document.body.dataset.fileDrop;
  }

  function showFileDrop(event) {
    const { ticket, node = null } = fileTarget(event);
    if (node !== fileDropTarget) {
      if (fileDropTarget) delete fileDropTarget.dataset.fileDrop;
      fileDropTarget = node || null;
      if (fileDropTarget) fileDropTarget.dataset.fileDrop = "true";
    }
    document.body.dataset.fileDrop = ticket ? "ticket" : "page";
  }

  function bindFileDrops() {
    entry.files((event) => {
      if (event.type === "dragenter" || event.type === "dragover") { showFileDrop(event); return; }
      if (event.type !== "drop") { clearFileDrop(); return; }
      const ticket = fileTarget(event).ticket || null;
      clearFileDrop();
      const payload = event.payload || {};
      return Promise.resolve().then(() => payload.items?.length ? window.LedgerBoardDiagramAssets.loadProjectFiles().dropped(payload) : payload.direct || []).then((files) => {
        if (files.length) return importFiles(files, { ticket });
      }).catch((error) => showToast(error.message || "The files could not be read.", "error"));
    });
  }

  function fileImportFailure(error) {
    if (boardSwitch) finishBoardSwitch({ restore: true });
    const failure = { ...error, message: error.message || String(error), code: error.code, fileName: model.bundleFile(error.fileName), filesAgain: true };
    if (failure.code === "duplicate-import-file" && !failure.fileName) {
      failure.fileName = model.bundleFile(failure.message.match(/(?:BOARD|KANBAN-CONFIG|KANBAN-HISTORY)\.md/i)?.[0]);
    }
    showLoadError(failure.message, false, false, failure);
  }

  async function importDiagrams(files, ticket) {
    if (sampleActive()) { leaveSample({ home: true }); ticket = null; }
    if (elements.projectPlaceDialog.open) elements.projectPlaceDialog.close();
    const name = window.LedgerBoardDiagramAssets.loadProjectFiles().diagramName;
    if (ticket) {
      if (diagramPickerTicket === ticket) {
        diagramPickerTicket = null;
        renderTicketDiagrams();
        elements.cardDiagramChoose.focus();
      }
      for (const file of files) {
        await changeDiagramLink({ ...file, name: name(file), gallery: false }, ticket, true);
      }
      return;
    }
    if (files.length === 1) {
      if (!standalone) return;
      setView("diagrams");
      await ensureDiagrams().editor.openExternal(files[0]);
      return;
    }
    if (!state.project && !state.directoryFolderOpen && standalone) {
      const reply = await projectRequest("projectEnsure", { kind: "diagram" });
      if (!reply.ok) { showToast(reply.message || "A project could not be opened for these diagrams.", "error"); return; }
    }
    const copied = [];
    for (const file of files) {
      const result = await diagramLinks.request("diagramCreate", { path: name(file), source: file.source, unique: true, boardOnly: Boolean(state.board) });
      if (result.ok && result.file) copied.push(result.file);
      else showToast(result.message || `${file.name} could not be added to this project.`, "error");
    }
    if (!copied.length) return;
    await diagramLinks.refresh();
    setView("diagrams");
    const diagrams = ensureDiagrams();
    await diagrams.editor.openEntry(copied[0]);
    void diagrams.gallery.directory?.refresh?.();
    if (copied.length > 1) showToast(`${copied.length} diagrams were added to this project.`, "success");
  }

  async function importFiles(files, { ticket = null } = {}) {
    if (!files.length) return;
    let reader, classified;
    try {
      reader = window.LedgerBoardDiagramAssets.loadProjectFiles();
      classified = await reader.classify(files);
    } catch (error) {
      if (["missing-bundle-file", "duplicate-import-file", "file-encoding"].includes(error.code)) {
        fileImportFailure(error);
      } else showToast(error.message || "The files could not be opened.", "error");
      return;
    }
    if (classified.kind === "other") {
      showToast(classified.message, "warning");
      return;
    }
    if (classified.kind === "icons") {
      await reader.importIcons(classified.files, diagramLinks, standalone, diagramEditor, showToast);
      return;
    }
    if (classified.kind === "diagrams") {
      if (classified.message) showToast(classified.message, "warning");
      await importDiagrams(classified.files, ticket);
      return;
    }
    if (keepUnfinishedCard()) return;
    if (!sampleActive() && diagramEditor?.store.getState().open && !diagramEditor.store.getState().file?.fileId
        && diagramEditor.hasUnsavedWork() && !await diagramEditor.leaveCurrent()) return;
    const switching = beginBoardSwitch("folder");
    if (!await settleProjectWork()) {
      finishBoardSwitch({ restore: true, switching });
      return;
    }
    if (boardSwitch !== switching) return;
    if (hasPendingBoardChanges()
        && !await askBoardQuestion("Open another project?", "Changes that are not saved or exported would be lost when this board is replaced.", "Open project")) {
      finishBoardSwitch({ restore: true, switching });
      return;
    }
    if (boardSwitch !== switching) return;
    if (sampleActive()) leaveSample({ home: true });
    if (elements.projectPlaceDialog.open) elements.projectPlaceDialog.close();
    setView("board");
    vscode.postMessage({ type: "importBoardFiles", files: [...classified.files], folders: classified.folders, name: classified.name });
  }

  function hasPendingBoardChanges() {
    const fieldOnly = state.mergeConflicts.some(model.fieldQuestion) && (() => {
      const projected = model.applyBoardQuestions(localBundle(), state.mergeConflicts, "external");
      const baseline = state.mergeExternal || currentBundle();
      return projected.boardSource === baseline.boardSource && projected.configSource === baseline.configSource;
    })();
    return (state.dirtyBoard && !fieldOnly && !(elements.cardDialog.open && state.ticketEditDirty && canAutosaveMove() && !hasProviderStorage()
      && state.storageMode !== "draft" && !state.mergeConflicts.length)) || state.dirtyConfig && !fieldOnly
      || (isDraft() && state.needsExport && draftHasContent());
  }

  function hasProviderStorage() {
    return Boolean(state.storage?.adapterId)
      && !["vscode-workspace", "browser-folder", "browser-draft", "browser-project"].includes(
        state.storage.adapterId,
      );
  }

  function standaloneConnectLabel() {
    return hasProviderStorage() ? `Reconnect ${providerName()}` : "Open a project";
  }

  function providerName() {
    if (state.storage?.adapterId === "google-drive-appdata") return "Google Drive";
    return "Connected provider";
  }

  function pendingProviderBundle() {
    const currentBoardSource = model.serializeBoard(state.board);
    const currentConfigSource = model.serializeConfig(state.configSource, state.config);
    const review = state.saveReview;
    const recovery = state.storageRecovery;
    const reviewedIntent = review?.next || recovery?.next;
    if (reviewedIntent
        && currentBoardSource === reviewedIntent.boardSource
        && currentConfigSource === reviewedIntent.configSource) {
      return {
        boardSource: reviewedIntent.boardSource,
        configSource: reviewedIntent.configSource,
        historySource: reviewedIntent.historySource,
      };
    }
    if (reviewedIntent) {
      return model.planBundleSave({
        base: reviewedIntent,
        current: reviewedIntent,
        nextBoardSource: currentBoardSource,
        nextConfigSource: currentConfigSource,
        saveBoard: currentBoardSource !== reviewedIntent.boardSource,
        saveConfig: currentConfigSource !== reviewedIntent.configSource,
        duplicateSources: state.duplicateSources,
        reorderedCardIds: pendingReorderedCardIds(),
        at: new Date().toISOString(),
      }).bundle;
    }
    const base = review?.base || recovery?.base || {
      boardSource: state.boardSource,
      configSource: state.configSource,
      historySource: state.historySource,
      revision: state.baseRevision || undefined,
    };
    const saveBoard = currentBoardSource !== base.boardSource;
    const saveConfig = currentConfigSource !== base.configSource;
    const plan = model.planBundleSave({
      base,
      current: base,
      nextBoardSource: currentBoardSource,
      nextConfigSource: currentConfigSource,
      saveBoard,
      saveConfig,
      duplicateSources: state.retryPending?.duplicateSources || state.duplicateSources,
      reorderedCardIds: pendingReorderedCardIds(),
      at: review?.eventTimestamp || recovery?.eventTimestamp || new Date().toISOString(),
    });
    return plan.bundle;
  }

  function exportBundle() {
    if (!ticketPanel.flush({ focus: true })) return;
    if (!state.project && !["draft", "google-drive", "provider"].includes(state.storageMode)
        || (state.saveInFlight && !isDraft() && !state.project)) return;
    if (state.project && !state.board) { downloadProjectCopy(); return; }
    if (hasProviderStorage()
        && (state.dirtyBoard || state.dirtyConfig || state.storageRecovery)) {
      try {
        vscode.postMessage({
          type: "exportBundle",
          pendingBundle: pendingProviderBundle(),
        });
      } catch (error) {
        showError(error);
      }
      return;
    }
    if (state.dirtyBoard || state.dirtyConfig || state.saveInFlight) {
      state.exportPending = true;
      if (!state.saveInFlight) persistChanges({ manual: !isDraft() });
      return;
    }
    vscode.postMessage({ type: "exportBundle" });
  }

  function finishPendingExport() {
    if (!state.exportPending || state.dirtyBoard || state.dirtyConfig || state.pendingSave) return;
    state.exportPending = false;
    try { vscode.postMessage({ type: "exportBundle" }); }
    catch (error) { showError(error); }
    return true;
  }

  async function reloadRepository() {
    const panelSave = elements.cardDialog.open && (cardDirty() || state.ticketEditDirty);
    if (keepUnfinishedCard({ save: panelSave })) return;
    if (panelSave && state.saveInFlight && canAutosaveMove() && !hasProviderStorage()
        && state.storageMode !== "draft" && !state.mergeConflicts.length) {
      state.reloadAfterPanelSave = true;
      return;
    }
    if (state.recoveryFailure?.documentDiskDivergence) {
      updateSaveState(
        "error",
        "Resolve editor changes",
        "Save or close the changed editor tabs, then review the latest files",
      );
      if (state.saveReview) {
        showSaveReview(state.saveReview, state.recoveryFailure);
      }
      return;
    }
    const preserveProviderRecovery = hasProviderStorage() && Boolean(state.storageRecovery);
    if ((state.dirtyBoard || state.dirtyConfig) && canAutosaveMove() && !hasProviderStorage()
        && state.storageMode !== "draft") {
      if (!await settleProjectWork()) return;
    }
    if ((state.dirtyBoard || state.dirtyConfig)
        && !preserveProviderRecovery
        && !await askBoardQuestion("Reload this board?", "Changes that could not be saved would be lost when the files are read again.", "Reload board")) {
      return;
    }
    vscode.postMessage({
      type: "reload",
      discardRecovery: Boolean(state.storageRecovery) && !preserveProviderRecovery,
    });
  }

  function loadRepository(payload) {
    startupMark("board-load-start", { once: true });
    if (boardSwitch?.kind === "new" && payload.projectResume) return;
    if (boardSwitch && !boardSwitchMatches(payload)) return;
    if (boardSwitch?.previousProject?.id && payload.project?.id === boardSwitch.previousProject.id
        && (boardSwitch.kind !== "new" || boardSwitch.previousProject.kind !== "diagram" || payload.project.kind !== "board")) return;
    const initialLoad = !state.board || Boolean(boardSwitch?.preview);
    const differentBoard = state.board && !sameBoardOrigin(payload);
    if (state.sampleCard && (differentBoard || (!suspendedCardDirty(state.sampleCard) && !state.sampleCard.reopen))) delete state.sampleCard;
    if (differentBoard) {
      if (keepUnfinishedCard({ save: Boolean(elements.cardDialog.open && (cardDirty() || state.ticketEditDirty)) })) return;
      if (state.saveInFlight && (state.pendingBoardLoad || (elements.cardDialog.open && state.ticketEditDirty))
          && canAutosaveMove() && !hasProviderStorage() && state.storageMode !== "draft") {
        state.pendingBoardLoad = payload;
        return;
      }
    }
    if (differentBoard) fileTyping.clear();
    if (differentBoard && elements.cardDialog.open) closeCardDialog({ restore: false });
    if (!state.externalReloadPending && elements.cardDialog.open && !ticketPanel.flush({ focus: true })) return;
    if (state.quickAdd && state.board && !sameBoardOrigin(payload) && !boardSwitch?.preview) closeQuickAdd();
    elements.folderRecoveryPanel.hidden = true;
    const externalRefresh = state.externalReloadPending;
    state.externalReloadPending = null;
    if (externalRefresh) {
      // Reading the bundle is asynchronous: a move, edit, or save can happen
      // after the refresh request but before its response reaches this tab.
      if (hasUnsavedBoardWork() || hasEditInProgress()) {
        handleExternalChange({ fileNames: externalRefresh.fileNames, status: "valid", bundle: payload });
        return;
      }
      if (state.boardRevision !== externalRefresh.boardRevision
          || state.configRevision !== externalRefresh.configRevision) {
        requestExternalRefresh(externalRefresh.fileNames);
        return;
      }
    }
    state.externalChange = null;
    renderExternalNotice();
    if (!externalRefresh) {
      state.mergeConflicts = [];
      state.mergeExternal = null;
      state.mergeResolutions = {};
      state.externalSummary = [];
      renderMergeConflicts();
      renderExternalSummary();
    }
    clearAutosaveTimer();
    abandonSaveOperation({ notifyHost: true });
    const {
      rootName, boardSource, configSource, historySource,
      storageMode = "direct", needsExport = false,
      bundleVersion = model.BUNDLE_FORMAT_VERSION,
      requiresMigration = false,
      warnings = [],
    } = payload;
    const previousProjectId = state.project?.id;
    if (payload.project) {
      state.project = payload.project;
      if (initialLoad || previousProjectId !== payload.project.id) {
        state.projectVersion = payload.project.version ?? 0;
        state.projectRenames = null;
        state.projectSaveId = null;
      } else if (Number.isInteger(payload.project.version)) state.projectVersion = payload.project.version;
      if (payload.projectResume) state.projectStatus = payload.project.place ? "auth" : "local";
    } else if (!externalRefresh && !sampleActive()) {
      state.project = null;
      state.projectStatus = null;
      state.projectVersion = 0;
      state.projectRenames = null;
      state.projectSaveId = null;
    }
    if (previousProjectId && previousProjectId !== state.project?.id) {
      projectDeletionNotices.get(previousProjectId)?.toast?.remove();
      projectDeletionNotices.delete(previousProjectId);
      projectConflicts.clear();
      projectFieldSnapshots.clear();
      projectConflictPath = null;
      projectBoardConflict = null;
    }
    const config = model.parseConfig(configSource);
    const board = model.parseBoard(boardSource);
    const history = model.parseHistory(historySource);
    startupMark("board-parsed", { once: true });
    if (boardSwitch && state.board && (differentBoard || boardSwitch.kind === "new")) resetProjectSurface({ preserveBoard: true });
    if (boardSwitchMatches(payload)) finishBoardSwitch();

    if (!externalRefresh || state.rootName !== rootName || state.storageMode !== storageMode
        || state.boardSource !== boardSource || state.configSource !== configSource || state.historySource !== historySource) {
      clearAnalyticsDrilldown();
    }
    if (state.rootName && (state.rootName !== rootName || state.storageMode !== storageMode)) {
      state.analyticsDetails = false;
      state.ticketColumnFilter = null;
      state.ticketOpenFilter = false;
    }
    if (!state.boardIdentity || !sameBoardOrigin(payload, previousProjectId)) state.boardIdentity = {};
    state.rootName = rootName;
    state.boardSource = boardSource;
    state.configSource = configSource;
    state.historySource = historySource;
    state.board = board;
    state.config = config;
    state.historyEvents = history.events;
    if (!externalRefresh) state.mobileColumnIntent = null;
    state.storageMode = storageMode;
    state.needsExport = needsExport;
    state.draftFolderSaving = false;
    state.storage = payload.storage || null;
    if (!state.project && !externalRefresh) restoreFileQuestions(payload);
    state.providerFailure = null;
    state.saveTicketIssue = null;
    state.storageRecovery = payload.recovery || null;
    state.saveReview = null;
    state.recoveryFailure = null;
    state.retryPending = null;
    state.baseRevision = payload.revision || null;
    state.requiresMigration = requiresMigration;
    state.exportPending = false;
    state.dirtyBoard = Boolean(
      state.storageRecovery
      && state.storageRecovery.base.boardSource !== state.storageRecovery.next.boardSource,
    );
    state.dirtyConfig = Boolean(
      state.storageRecovery
      && state.storageRecovery.base.configSource !== state.storageRecovery.next.configSource,
    );
    if (differentBoard || !state.dirtyBoard) state.ticketEditDirty = false;
    if (differentBoard) state.reloadAfterPanelSave = false;
    if (state.storageRecovery?.operationId) {
      const names = window.LedgerBoardStorage.BUNDLE_FILES;
      const source = window.LedgerBoardStorage.bundleSource;
      state.saveReview = {
        operationId: state.storageRecovery.operationId,
        base: state.storageRecovery.base,
        current: state.storageRecovery.reviewed,
        next: state.storageRecovery.next,
        events: state.storageRecovery.events,
        changedFiles: names.filter((name) =>
          source(state.storageRecovery.reviewed, name)
          !== source(state.storageRecovery.next, name)),
        eventTimestamp: state.storageRecovery.eventTimestamp,
      };
      state.recoveryFailure = {
        code: state.storageRecovery.ambiguous ? "write-ambiguous" : "partial-write",
        message: state.storageRecovery.ambiguous
          ? "The unfinished save outcome is still unknown."
          : "The unfinished save has a verified partial state.",
        canRetry: state.storageRecovery.canRetry === true,
        recovery: state.storageRecovery,
        current: state.storageRecovery.observed ?? null,
        expected: state.storageRecovery.expected,
        currentLabel: state.storageRecovery.observed
          ? "Files found in the folder"
          : "Current files unavailable; showing the files you checked",
        expectedLabel: "Expected part of the save",
      };
      state.retryPending = state.storageRecovery.canRetry ? {
        saveBoard: state.dirtyBoard,
        saveConfig: state.dirtyConfig,
        boardRevision: 0,
        configRevision: 0,
        manual: true,
        duplicateSources: undefined,
      } : null;
    } else {
      state.saveReview = null;
      state.recoveryFailure = null;
      state.retryPending = null;
    }
    state.boardRevision = 0;
    state.configRevision = 0;
    state.autoSaveMove = false;
    state.autoSaveEligible = true;
    state.mergeAutoBlocked = false;
    state.mergeRetries = 0;
    state.saveInFlight = false;
    state.saveQueued = false;
    state.saveOutcomeUnknown = false;
    state.pendingSave = null;
    state.duplicateSources = {};
    state.reorderedCardIds.clear();
    state.editingColumnId = null;
    state.editingColumnValue = "";
    state.editingColumnError = "";
    clearColumnHeaderValidation();
    state.pendingColumnRemoval = null;
    state.pendingLabelRemovalId = null;
    state.labelRemovalFocusTarget = null;
    const quickColumn = boardQuickAddPending?.columnId || state.quickAdd?.columnId;
    state.mobileColumn = board.columns.some((column) => column.id === quickColumn)
      ? quickColumn : storageMode === "draft" ? board.columns[0].id
      : board.columns.some((column) => column.id === state.mobileColumn) ? state.mobileColumn : board.columns[0].id;

    elements.welcomePanel.hidden = true;
    elements.welcomePanel.dataset.state = "ready";
    delete elements.welcomePanel.dataset.recovery;
    orderWelcomeActions(false);
    elements.welcomeTitle.textContent = "Open a project";
    elements.welcomeCopy.replaceChildren(
      document.createTextNode("Open a board to load "),
      createBoldText("BOARD.md"),
      document.createTextNode(", "),
      createBoldText("KANBAN-CONFIG.md"),
      document.createTextNode(", and "),
      createBoldText("KANBAN-HISTORY.md"),
      document.createTextNode("."),
    );
    elements.welcomeConnectButton.textContent = "Open a project";
    elements.welcomeConnectButton.className = "primary-button large-button";
    elements.welcomeRetryButton.hidden = true;
    elements.welcomeDetails.hidden = true;
    elements.welcomeLine.hidden = true;
    elements.welcomeHelp.hidden = true;
    boardTroubleState = null;
    elements.welcomeNewBoardButton.hidden = !standalone;
    entryChooserPending = false;
    elements.connectGoogleDriveButton.hidden = !googleDriveAvailable;
    elements.welcomeNormalizeButton.hidden = true;
    elements.welcomeRepairButton.hidden = true;
    elements.repairButton.hidden = standalone || !requiresMigration;
    updateStorageDiagnostics();
    elements.connectButtonLabel.textContent = standalone ? standaloneConnectLabel() : storageMode === "draft"
      ? state.directoryCanChoose ? "Open board folder" : "Open a project"
      : hasProviderStorage()
        ? `Reconnect ${providerName()}`
        : rootName;
    elements.connectButton.hidden = false;
    elements.connectionState.dataset.state = "online";
    elements.connectionLabel.textContent = storageMode === "draft"
      ? "Draft in this tab"
      : hasProviderStorage()
      ? state.storage?.adapterId === "google-drive-appdata"
        ? "Google Drive app data connected"
        : `${providerName()} app folder connected`
      : `${BOARD_FILE} connected`;
    elements.reloadButton.disabled = storageMode === "draft";
    elements.addCardButton.disabled = false;
    elements.lastLoadedLabel.textContent = `Loaded ${new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(new Date())}`;
    elements.openSavedBoardButton.hidden = true;
    elements.exportBundleButton.hidden = ![
      "draft", "google-drive", "provider",
    ].includes(storageMode);
    elements.disconnectBoardButton.querySelector("span").textContent = storageMode === "draft"
      ? "Forget this folder"
      : hasProviderStorage()
        ? `Disconnect ${providerName()}`
        : "Forget this folder";
    if (standalone) {
      elements.disconnectBoardButton.hidden = false;
      elements.directoryPermissionNote.textContent = state.storage?.adapterId === "google-drive-appdata"
        ? "The reviewed broker owns Google OAuth credentials; this tab holds only a short-lived token."
        : hasProviderStorage()
          ? `This session owns the ${providerName()} token in memory. Disconnect clears the connector token.`
          : "The remembered permission covers this entire folder and its subdirectories.";
      elements.directoryPermissionNote.hidden = storageMode === "draft";
    }

    applyConfig();
    placeWorkspaceControls();
    renderAll();
    if (!state.project && state.mergeConflicts.some(model.fieldQuestion)) setMergeConflicts(state.mergeConflicts);
    startupMark("board-rendered", { once: true });
    updateDirtyState();
    updateDraftControls();
    startupMark("first-action-ready", { once: true });
    const compatibilityWarnings = warnings.filter((warning) => [
      "bundle-migration-available",
      "unknown-config-field",
      "unknown-history-field",
      "unsupported-detail",
    ].includes(warning.code));
    if (state.storageRecovery) {
      updateSaveState(
        "error",
        state.storageRecovery.ambiguous
          ? "Save outcome unknown"
          : state.storageRecovery.canRetry === false
            ? "Save blocked"
            : "Save incomplete",
        state.storageRecovery.canRetry === false
          ? "The unfinished storage operation could not be verified. Reload or compare before continuing."
          : "An unfinished storage operation survived reconnect. Retry to finish it or reload to discard it.",
      );
    } else {
      updateSaveState(
        "saved",
        storageMode === "draft" ? "Draft in this tab" : compatibilityWarnings.length > 0 ? "Compatibility review" : "Up to date",
        storageMode === "draft" ? "Save to a folder or export a ZIP to keep it" : folderSavedCopy(),
      );
    }
    const hasUnknownFields = compatibilityWarnings.some((warning) => [
      "unknown-config-field",
      "unknown-history-field",
      "unsupported-detail",
    ].includes(warning.code));
    const compatibilityDetail = [
      requiresMigration ? "The settings file is from an older version and can be updated. Nothing was changed yet." : "",
      hasUnknownFields ? "Unknown extension fields are preserved." : "",
    ].filter(Boolean).join(" ");
    const compatibilityMessage = compatibilityWarnings.length > 0
      ? `This board opened with ${compatibilityWarnings.length} ${compatibilityWarnings.length === 1 ? "warning" : "warnings"}. ${compatibilityDetail}`
      : "";
    if (externalRefresh) {
      if (payload.boardSource && state.externalSummary.length === 0 && externalRefresh.base) {
        state.externalSummary = model.describeBundleChanges(externalRefresh.base, payload);
      }
      setStatus(
        `${externalFileList(externalRefresh.fileNames)} changed outside LedgerBoard. The board was refreshed.`
          + (compatibilityMessage ? ` ${compatibilityMessage}` : ""),
        compatibilityWarnings.length > 0 ? "warning" : "online",
      );
      renderExternalSummary();
      if (!state.externalSummary.length) showToast("Board refreshed from external changes.", "info");
      restoreViewState(externalRefresh.view);
    } else {
      const status = state.project ? (["onedrive", "github"].includes(state.project.place) ? `This project is saved to ${state.project.place === "github" ? "GitHub" : "OneDrive"}.` : "This project is kept in this browser.")
        : storageMode === "draft"
        ? `${compatibilityMessage ? `${compatibilityMessage} ` : ""}Draft in this tab. Save to a folder or export a ZIP before reloading or closing.`
        : `${compatibilityMessage || folderSavedCopy()}`;
      setStatus(
        (initialLoad && !standalone ? "Board ready. " : "") + status
          + (state.storageRecovery ? " An unfinished storage operation remains." : ""),
        compatibilityWarnings.length > 0 || state.storageRecovery ? "warning" : "online",
      );
      if (state.storageRecovery || compatibilityWarnings.length > 0) {
        showToast(state.storageRecovery ? "An unfinished storage operation was restored for review." : compatibilityMessage, "warning");
      }
    }
    if (state.saveReview && state.recoveryFailure) {
      showSaveReview(state.saveReview, state.recoveryFailure);
    }
    const pendingQuickAdd = boardQuickAddPending;
    boardQuickAddPending = null;
    if (boardOpening) {
      boardOpening = false;
      elements.boardActionsToggle.disabled = false;
    }
    if (pendingQuickAdd) {
      if (!pendingQuickAdd.cancelled) {
        openQuickAdd(pendingQuickAdd.columnId, pendingQuickAdd.opener || elements.addCardButton, { focus: pendingQuickAdd.focus && state.currentView === "board" });
        selectMobileColumn(pendingQuickAdd.columnId);
        if (pendingQuickAdd.submit && state.quickAdd) {
          state.quickAdd.title = pendingQuickAdd.title;
          state.quickAddNode.querySelector("textarea").value = pendingQuickAdd.title;
          state.quickAdd.submit = true;
          submitQuickAdd();
          closeQuickAdd({ restoreFocus: true });
        }
      }
    } else if (isDraft()) {
      if (!payload.projectResume && !["diagrams", "home"].includes(state.currentView)) setView("board");
      if (board.columns.every((column) => column.cards.length === 0) && !payload.projectResume && state.currentView === "board") openQuickAdd(firstColumnId(), elements.addCardButton);
      else if (!payload.projectResume && state.currentView === "board") elements.draftBoardTitle.focus();
    } else if (state.currentView === "board" && !externalRefresh && !payload.projectResume && board.columns.every((column) => column.cards.length === 0)
        && !sampleActive()) {
      openQuickAdd(firstColumnId(), elements.addCardButton, { focus: state.currentView !== "home" });
    }
    if (state.quickAdd?.submit) submitQuickAdd();
    startScreen?.updateContinue();
    if (state.pendingNewCard) {
      state.pendingNewCard = false;
      openQuickAdd(firstColumnId(), elements.addCardButton);
    }
    if (standalone && state.currentView === "board") entry?.ready(initialLoad ? "Board ready." : undefined);
    else entry?.ready();
  }

  function createBoldText(value) {
    const element = document.createElement("strong");
    element.textContent = value;
    return element;
  }

  function handleExtensionMessage(event) {
    const message = event.data;
    if (sampleActive() && ["load", "loadError", "saveResult", "saveReview", "saveError", "folderRecovery", "externalChange",
      "directoryState", "draftFolderSaved", "draftFolderError", "oneDriveState", "oneDriveError", "googleDriveState",
      "googleDriveError", "disconnected", "notice", "openNewCard", "showDiagrams", "projectRemote"].includes(message.type)) {
      if ((message.type !== "saveResult" && message.type !== "saveReview" && message.type !== "saveError") || acceptsSaveResponse(message, realState)) {
        sampleHostMessages.push(message);
      }
      return;
    }
    if (message.startup && state.currentView === "home" && ["folderRecovery", "loadError"].includes(message.type)) return;
    if (message.type === "load") {
      projectRemovedEmpty = false;
      const external = Boolean(state.externalReloadPending);
      const blocked = directoryBlocked();
      try {
        loadRepository(message.bundle);
        refreshDiagramContext(external);
        if (blocked) {
          syncBoardTroubleSurface();
          if (["diagrams", "analytics"].includes(state.currentView)) setView(state.currentView, { fromLocation: true });
        }
      } catch (error) {
        if (boardSwitch) {
          finishBoardSwitch({ restore: true });
          boardOpening = false;
          elements.boardActionsToggle.disabled = false;
          boardQuickAddPending = null;
        }
        showError(error);
      }
    } else if (message.type === "saveResult" && acceptsSaveResponse(message)) {
      completeSave(message.result);
    } else if (message.type === "saveReview" && acceptsSaveResponse(message)) {
      acceptSaveReview(message.review);
    } else if (message.type === "saveError" && acceptsSaveResponse(message)) {
      failSave(message);
    } else if (message.type === "folderRecovery" && standalone) {
      if (boardSwitch) finishBoardSwitch({ restore: true });
      showFolderRecovery(message);
    } else if (message.type === "folderQuestion" && standalone) {
      if (boardSwitch) finishBoardSwitch({ restore: true });
      showFolderQuestion(message);
    } else if (message.type === "loadError") {
      const opening = boardOpening;
      boardOpening = false;
      elements.boardActionsToggle.disabled = false;
      boardQuickAddPending = null;
      if (boardSwitch) finishBoardSwitch({ restore: true });
      showLoadError(message.message, message.canNormalize, opening, message);
    } else if (message.type === "boardOpened") {
      boardOpening = false;
      elements.boardActionsToggle.disabled = false;
      if (boardSwitch?.kind === "new") finishBoardSwitch();
    } else if (message.type === "notice") {
      showToast(message.message, message.tone);
    } else if (message.type === "externalChange") {
      handleExternalChange(message);
    } else if (message.type === "openNewCard") {
      if (state.board) openQuickAdd(firstColumnId(), elements.addCardButton);
      else state.pendingNewCard = true;
    } else if (message.type === "directoryState") {
      if (boardSwitch?.kind === "folder") {
        if (message.folderOpen && message.folderKind === "diagram") {
          finishBoardSwitch();
          if (state.board) resetProjectSurface();
        } else if (message.failed || message.message && !message.folderOpen) {
          finishBoardSwitch({ restore: true });
        }
      }
      updateDirectoryState(message);
    } else if (message.type === "entryReady") {
      initialDirectoryKnown = true;
      state.directoryOpening = Boolean(message.opening && state.directoryHasSavedBoard && !state.board);
      if (entryContinueRequested && !state.directoryOpening && !state.board && !state.project) {
        entryContinueRequested = false;
        if (state.directoryHasSavedBoard) {
          state.directoryOpening = true;
          void openSavedRepository({ entryAction: true });
        } else vscode.postMessage({ type: "resume" });
      }
      if (state.currentView === "board" && !entryChooserPending) showInitialEmpty();
      if (["diagrams", "analytics"].includes(state.currentView)) setView(state.currentView, { fromLocation: true });
      startScreen?.updateContinue();
      entry?.ready();
    } else if (message.type === "entryRecovery") {
      const chooser = entryChooserPending;
      entryChooserPending = false;
      if (boardSwitch) finishBoardSwitch({ restore: true });
      if (message.kind === "folder") {
        state.directoryOpening = false;
        if (!chooser && state.directoryHasSavedBoard && directoryNeedsPermission()) {
          showDirectoryPermission("Folder access was not granted.");
          return;
        }
        if (state.currentView === "board") showInitialEmpty();
      }
      entry?.recover(message.kind, { name: message.code });
    } else if (message.type === "projectState") {
      if (sampleActive()) { sampleHostMessages.push(message); return; }
      if (boardSwitch) { boardSwitch.projectMessages.push(message); return; }
      if (message.project?.id !== state.project?.id) {
        state.projectFailure = null;
        state.projectVersion = message.project?.version ?? 0;
        state.projectRenames = null;
        projectDiagramTitle = null;
        if (state.project?.id) {
          projectDeletionNotices.get(state.project.id)?.toast?.remove();
          projectDeletionNotices.delete(state.project.id);
          projectConflicts.clear();
          projectFieldSnapshots.clear();
          projectBoardConflict = null;
        }
      }
      state.project = message.project;
      state.projectStatus = message.state;
      if (message.project?.place === "github" && message.state?.state === "auth" && ["reconnect", "invalid-session", "disconnected"].includes(message.state.code)) projectGithubSigned = false;
      if (state.project && Array.isArray(message.state?.conflicts)) {
        const known = new Set(message.state.conflicts);
        for (const [id, value] of projectConflicts) if (model.fieldQuestion(value) && !known.has(id)) projectConflicts.delete(id);
        if (message.state.state === "conflict" && ![...projectConflicts.values()].some(model.fieldQuestion) && known.size) {
          void projectRequest("projectConflicts").then((reply) => {
            if (!reply.ok) return;
            for (const [id, value] of Object.entries(reply.conflicts || {})) if (model.fieldQuestion(value)) rememberProjectConflict(id, value);
            openPendingProjectConflict();
          });
        }
      }
      if (message.project) projectRemovedEmpty = false;
      if (entryContinueRequested && message.project) {
        entryContinueRequested = false;
        if (message.project.kind === "diagram" && !state.board) setView("diagrams");
      }
      if (message.configSource && message.project) applyProjectName({ ...message.project, configSource: message.configSource });
      if (message.project) syncProjectPlaceName();
      if (state.project && /saved|connected|kept in this browser/i.test(elements.statusMessage.textContent)) elements.statusMessage.textContent = "";
      if (state.board && state.project) state.storageMode = state.project.place ? "project" : "draft";
      updateDraftControls();
      updateProjectBar();
      if (!state.project) applyConfig();
      if (!state.project && message.place === "computer" && message.state === "saved") {
        state.storageMode = "direct";
        updateSaveState("saved", "Saved", "Saved in this folder.");
      }
      startScreen?.updateContinue();
      if (state.project) refreshDiagramContext();
      if (state.project) refreshProjectDeletionNotice(message.project.id);
    } else if (message.type === "projectOpenProgress") {
      updateProjectOpening(message);
    } else if (message.type === "projectAuthState") {
      if (!elements.projectPlaceDialog.open) return;
      if (!projectGithubActive && (!elements.projectPlaceFolders.hidden && projectFolderLoaded || projectPlaceMode === "open" && projectOpenLoaded && projectOpenSigned)) return;
      const github = message.provider === "github";
      const waiting = github ? message.state === "closed" ? "The GitHub window closed. Try again, or keep waiting." : "Waiting for GitHub" : message.message || "Waiting for Microsoft";
      projectPlaceMessage(projectAuthMessage(waiting));
      elements.projectPlaceWait.hidden = false;
    } else if (message.type === "projectRemote") {
      if (message.id !== state.project?.id) return;
      if (["diagram-conflict", "board-deleted", "board-invalid"].includes(message.kind)) showProjectConflict(message.path, message.conflict);
      if (message.kind === "field-conflict" && model.fieldQuestion(message.conflict)) {
        rememberProjectConflict(message.path, message.conflict);
        if (projectConflictPath === message.path && elements.projectConflictDialog.open) {
          renderMergeConflicts();
        } else if (!elements.projectConflictDialog.open) openPendingProjectConflict();
      }
      if (message.kind === "ticket-renamed") {
        const messages = Object.entries(message.renames || {}).map(([old, next]) => `${old} was already taken. Yours is ${next} now.`);
        if (messages.length) showToast(messages.join(" "), "info");
        diagramEditor?.handleHostMessage(message);
      }
      if (message.kind === "board-conflict") {
        const path = message.path || message.paths?.[0];
        if (path) {
          const pending = state.projectBoardConflictPath === path && state.mergeConflicts.length > 0;
          state.projectBoardConflictPath = path;
          projectBoardConflict = { path, remote: message.conflict?.remote || message.bundle, base: message.conflict?.base || message.base, conflicts: message.conflict?.conflicts || message.conflicts };
          for (const conflict of message.conflicts || []) if (model.fieldQuestion(conflict)) rememberProjectConflict(conflict.id, conflict);
          if (!pending || !elements.projectConflictDialog.open) showPendingProjectBoardConflict();
        }
      }
      if (message.kind === "board-resolved") {
        projectBoardConflict = null;
        state.projectBoardConflictPath = null;
        if (message.bundle && !state.dirtyBoard && !state.dirtyConfig) applyProjectBoard(message.bundle, { force: true });
      }
      if (message.kind === "deleted" && Array.isArray(message.paths)) projectDeletionNotice(message.id, message.paths);
      if (message.kind === "gone" && state.currentView !== "home") {
        showToast(`This project is no longer in ${state.project?.place === "github" ? "GitHub" : "OneDrive"}. Your copy is still here.`, "warning");
      }
    } else if (message.type === "draftFolderSaved") {
      state.draftFolderSaving = false;
      focusBoardAction(elements.connectButton);
      if (!elements.projectPlaceDialog.open) showToast("Draft saved to the selected folder after readback.", "success");
    } else if (message.type === "draftFolderError") {
      state.draftFolderSaving = false;
      updateDraftControls();
      if (elements.projectPlaceDialog.open) projectPlaceMessage(message.message, "error");
      else showToast(message.message, "error");
    } else if (message.type === "googleDriveState") {
      handleGoogleDriveState(message);
    } else if (message.type === "googleDriveError") {
      handleGoogleDriveError(message);
    } else if (message.type === "projectCleared") {
      if (!boardSwitch && message.id && state.project?.id && message.id !== state.project.id) return;
      resetProjectSurface();
    } else if (message.type === "projectReleased") {
      if (message.removed) {
        projectRemovedEmpty = true;
        state.project = null;
        state.projectStatus = null;
        state.projectFailure = null;
        state.directoryHasSavedBoard = false;
        state.directoryFolderOpen = false;
        state.directoryFolderName = "";
        entry?.project(null);
      }
      resetProjectSurface();
      if (message.removed) {
        setView("home");
        startScreen?.updateContinue();
        if (message.name) {
          const copy = message.place === "onedrive" ? " It is still in OneDrive."
            : message.place === "github" ? " It is still in GitHub."
            : message.place === "computer" ? " The folder is still on this computer." : "";
          showToast(`“${message.name}” was removed from this device.${copy}`, "success");
        }
      }
    } else if (message.type === "disconnected") {
      resetProjectSurface();
      showDisconnectedBoard();
      refreshDiagramContext(true);
    } else if (message.type === "exportBundle") {
      downloadBundle(message);
    } else if (message.type === "diagramResult" && diagramLinks.handle(message)) {
      return;
    } else if (message.type === "diagramResult" || message.type === "diagramChanged") {
      diagramLinks.handle(message);
      diagramEditor?.handleHostMessage(message);
    } else if (message.type === "diagramTreeChanged") {
      diagramLinks.handle(message);
      diagramGallery?.handleHostMessage(message);
      diagramEditor?.handleHostMessage(message);
    } else if (message.type === "diagramWorkspace") {
      state.diagramWorkspace = typeof message.name === "string" ? message.name : "";
      if (state.diagramWorkspace) {
        setProjectName(state.diagramWorkspace);
        elements.welcomePanel.hidden = true;
        entry?.ready();
      }
      placeWorkspaceControls();
      if (state.currentView === "board") renderBoard({ animate: false });
    } else if (message.type === "showDiagrams") {
      if (boardSwitch && ["folder", "project"].includes(boardSwitch.kind)) {
        finishBoardSwitch();
        if (state.board) resetProjectSurface();
      }
      setView("diagrams");
      void diagramGallery?.reveal(message.file);
    }
  }

  function updateDirectoryState(message) {
    if (!standalone) return;
    state.directoryCanChoose = Boolean(message.canChoose);
    startScreen?.updateDirectory(message);
    if (message.storage) {
      state.storage = message.storage;
      if (state.board) updateStorageDiagnostics();
    }
    const hasSavedBoard = Boolean(message.hasSavedBoard);
    state.directoryHasSavedBoard = hasSavedBoard;
    state.directoryPermission = message.permission;
    state.directoryFolderOpen = Boolean(message.folderOpen);
    state.directoryFolderKind = message.folderKind || "";
    state.directoryFolderName = message.folderName || "";
    if (message.folderName && !state.board && !state.project && hasSavedBoard) setProjectName(directoryNeedsPermission() ? permissionProjectName() : message.folderName);
    if (message.folderOpen && message.folderKind === "diagram") {
      setProjectName(message.folderName || "Untitled project");
      updateSaveState("saved", "Saved", "Saved in this folder.");
      const tree = diagramGallery?.directory?.state;
      const listed = tree?.status === "ready" && tree.rootAvailable && tree.rootLabel === `${message.folderName}/diagrams`;
      refreshDiagramContext(false, { gallery: !listed });
      if (state.currentView === "board") showInitialEmpty();
    }
    if (boardTroubleState?.failure?.code === "permission" && (message.folderOpen || !hasSavedBoard && message.permission === "granted")) {
      boardTroubleState = null;
      elements.welcomePanel.hidden = true;
      elements.welcomePanel.dataset.state = "ready";
      syncBoardTroubleSurface();
      if (state.currentView === "diagrams") setView("diagrams", { fromLocation: true });
    }
    updateDraftControls();
    elements.folderPermissionGuide.hidden = !message.canChoose;
    elements.welcomeConnectButton.hidden = false;
    elements.welcomeConnectButton.disabled = false;
    elements.welcomeConnectButton.textContent = "Open a project";
    if (elements.welcomePanel.dataset.state === "error") {
      syncBoardTroubleSurface();
      if (directoryNeedsPermission() && /not granted|not allowed|denied/i.test(message.message || "")) {
        showDirectoryPermission(message.message);
      }
      return;
    }
    elements.openSavedBoardButton.hidden = Boolean(state.board) || !hasSavedBoard;
    elements.openSavedBoardButton.textContent = message.permission === "granted"
      ? "Open previous board"
      : `Open ${message.folderName || "previous board"}`;
    elements.connectButton.hidden = sampleActive();
    elements.disconnectBoardButton.hidden = !hasSavedBoard && !state.board;
    let copy = message.message || "";
    if (hasSavedBoard) {
      const action = message.permission === "granted"
        ? "is available without reselecting"
        : `is not open yet. Choose Open ${message.folderName || "previous board"} to let your browser use it again`;
      copy ||= `${message.folderName || "The previous board folder"} ${action}.`;
    } else if (copy === "") {
      copy = "Choose a dedicated folder. The permission covers that folder and its subdirectories.";
    }
    elements.directoryPermissionNote.textContent = copy;
    elements.directoryPermissionNote.hidden = isDraft();
    if (state.currentView === "board") showInitialEmpty();
    if (["diagrams", "analytics"].includes(state.currentView) && directoryNeedsPermission()) showDirectoryPermission();
    if (projectRemovedEmpty && !state.board) showProjectRemovedEmpty();
  }

  function showDirectoryPermission(message = "") {
    if (!standalone || state.board || sampleActive() || state.currentView === "home" || !directoryNeedsPermission()) return;
    const name = permissionProjectName();
    if (boardTroubleState?.failure?.code === "permission" && !/not granted|not allowed|denied/i.test(message)) return;
    showLoadError("", false, false, { code: "permission", folderName: name, denied: /not granted|not allowed|denied/i.test(message) });
  }

  function permissionProjectName() {
    const recent = entry?.recent();
    return recent && recent !== "Untitled project" ? recent : state.directoryFolderName || recent || "this project";
  }

  function showInitialEmpty() {
    if (!standalone || state.board || entryChooserPending || elements.welcomePanel.dataset.state === "error") return;
    if (!elements.folderRecoveryPanel.hidden) return;
    orderWelcomeActions(false);
    if (!state.directoryOpening) {
      if (boardOpeningTimer !== null) window.clearTimeout(boardOpeningTimer);
      boardOpeningTimer = null;
    }
    if (directoryNeedsPermission()) {
      showDirectoryPermission();
      return;
    }
    delete elements.welcomePanel.dataset.recovery;
    elements.welcomePanel.hidden = !state.directoryOpening && !directoryNeedsPermission();
    elements.welcomePanel.dataset.state = directoryNeedsPermission() ? "permission" : "ready";
    const name = permissionProjectName();
    elements.welcomeTitle.textContent = directoryNeedsPermission() ? `Open ${name} again` : "Opening your previous project…";
    elements.welcomeCopy.textContent = directoryNeedsPermission()
      ? `Choose Open ${name} to let your browser use the folder again, or open another project.`
      : "";
    if (state.directoryOpening && boardOpeningTimer === null) {
      elements.welcomePanel.hidden = true;
      boardOpeningTimer = window.setTimeout(() => {
        boardOpeningTimer = null;
        if (!state.directoryOpening || state.board || elements.welcomePanel.dataset.state === "error") return;
        elements.welcomePanel.hidden = false;
        const name = state.directoryFolderName || entry?.recent() || "your project";
        elements.welcomeTitle.textContent = `Opening ${name}…`;
        elements.welcomeTitle.focus({ preventScroll: true });
      }, 1_100);
    }
    elements.welcomeNewBoardButton.hidden = true;
    renderBoard();
    placeWorkspaceControls();
    if (projectRemovedEmpty) showProjectRemovedEmpty();
  }

  function showProjectRemovedEmpty() {
    elements.welcomePanel.hidden = true;
    for (const element of [elements.openSavedBoardButton, elements.welcomeOneDriveButton, elements.welcomeGitHubButton,
      elements.connectGoogleDriveButton,
      elements.browserNote, elements.directoryPermissionNote, elements.welcomeAboutButton]) element.hidden = true;
  }

  function storageAdapterName() {
    if (sampleActive()) return "In-memory sample adapter";
    if (state.storage?.adapterId === "google-drive-appdata") return "Google Drive app-data adapter";
    if (hasProviderStorage()) return "Connected provider adapter";
    if (state.storage?.adapterId === "browser-draft") return "Browser-draft adapter";
    if (state.storage?.adapterId === "browser-project") return "Browser-project adapter";
    if (state.storage?.adapterId === "browser-folder") return "Browser-folder adapter";
    return "VS Code workspace adapter";
  }

  function storageExternalChanges() {
    if (sampleActive()) return "This preview does not read or watch files.";
    if (state.project) return ["onedrive", "github"].includes(state.project.place) ? `Changes save to ${state.project.place === "github" ? "GitHub" : "OneDrive"} when connected.` : "Choose a place to save this project outside this browser.";
    if (state.storage?.capabilities?.externalChangeDetection) return "Live external-change detection is available.";
    if (isDraft()) return "This draft exists only in this tab; live external-change detection is unavailable.";
    return "Reload checks all three board files because LedgerBoard cannot watch for changes here.";
  }

  function updateStorageDiagnostics() {
    if (!state.board) {
      elements.aboutStorageDetails.hidden = true;
      return;
    }
    const persistence = sampleActive()
      ? "This preview is in memory and resets on reload."
      : state.project
      ? state.project.persistent === false ? "The working copy is kept only in this tab." : "The working copy is kept in this browser."
      : state.storage?.capabilities?.directoryPersistence
      ? "Folder persistence is available."
      : isDraft()
        ? "No folder is connected."
        : "Folder persistence is unavailable for this session.";
    const external = storageExternalChanges();
    const privacy = "No credentials enter the board model, and local mode makes no network requests.";
    elements.browserNote.textContent = `${persistence} ${external} ${privacy}`;
    elements.aboutStorageDetails.hidden = !standalone || (!state.storage && !sampleActive());
    elements.aboutStorageNote.textContent = `${storageAdapterName()}. ${persistence} ${external} ${privacy}`;
  }

  function handleGoogleDriveState(message) {
    if (!standalone) return;
    elements.connectButtonLabel.textContent = "Reconnect Google Drive";
    elements.connectButton.hidden = false;
    elements.connectionState.dataset.state = "online";
    elements.connectionLabel.textContent = "Google Drive app data connected";
    state.saveInFlight = false;
    state.providerFailure = null;
    updateDirtyState();
    if (state.dirtyBoard || state.dirtyConfig) {
      updateSaveState("pending", "Google Drive reconnected", "Review or retry the pending save");
    } else if (state.board) {
      updateSaveState("saved", "Google Drive reconnected", "The loaded bundle remains unchanged");
    }
    setStatus(
      message.message || "Google Drive was reconnected. Pending local work remains in this tab.",
      "online",
    );
    showToast("Google Drive reconnected.", "success");
    focusBoardAction(elements.connectButton);
  }

  function handleGoogleDriveError(failure) {
    if (!standalone) return;
    state.saveInFlight = false;
    restoreReorderedCardIds(state.pendingSave);
    state.pendingSave = null;
    state.providerFailure = failure;
    updateDirtyState();
    const creationFailure = failure?.recovery?.kind === "incomplete-create";
    const reconnect = ["consent-denied", "reconnect-required", "configuration-error"].includes(failure?.code);
    updateSaveState(
      "error",
      creationFailure
        ? failure?.canRetry ? "Google Drive setup incomplete" : "Google Drive setup needs review"
        : reconnect ? "Google Drive reconnect required" : "Google Drive operation blocked",
      creationFailure
        ? failure?.canRetry
          ? "Reconnect to retry the missing app-data files"
          : "The app-data result is ambiguous; compare or resolve it with the provider"
        : reconnect
          ? "Review broker consent and reconnect Google Drive"
          : "Reload, export, or retry after reviewing the complete bundle",
    );
    elements.connectionState.dataset.state = reconnect || failure?.code === "provider-conflict"
      ? "warning"
      : "offline";
    elements.connectionLabel.textContent = reconnect
      ? "Google consent required"
      : failure?.code === "offline-pending"
        ? "Google Drive offline"
        : "Google Drive needs review";
    if (state.storageMode === "google-drive") {
      elements.connectButtonLabel.textContent = "Reconnect Google Drive";
    }
    setStatus(failure?.message || "The Google Drive operation did not complete.", "warning");
    showToast(failure?.message || "The Google Drive operation did not complete.", "error");
    if (!state.board) {
      elements.welcomePanel.dataset.state = "error";
      elements.welcomePanel.hidden = false;
      elements.welcomeTitle.textContent = "Google Drive could not open.";
      elements.welcomeCopy.textContent = failure?.message || "Choose another project or try Google Drive again.";
      elements.connectGoogleDriveButton.hidden = false;
      elements.connectGoogleDriveButton.textContent = creationFailure
        ? failure?.canRetry ? "Retry Google Drive setup" : "Review Google Drive setup"
        : "Connect Google Drive";
      renderBoard();
      elements.connectGoogleDriveButton.focus();
    } else {
      focusBoardAction(elements.connectButton);
    }
  }

  function showDisconnectedBoard({ silent = false } = {}) {
    if (!standalone) return;
    if (keepUnfinishedCard()) return;
    closeQuickAdd();
    elements.folderRecoveryPanel.hidden = true;
    const disconnectedProvider = state.storageMode === "google-drive";
    const disconnectedName = state.storageMode === "google-drive" ? "Google Drive" : "OneDrive";
    clearAutosaveTimer();
    abandonSaveOperation({ notifyHost: false });
    state.rootName = "";
    state.boardSource = "";
    state.configSource = "";
    state.historySource = "";
    state.board = null;
    state.boardIdentity = null;
    state.config = model.createDefaultConfig();
    state.historyEvents = [];
    clearAnalyticsDrilldown();
    state.dirtyBoard = false;
    state.dirtyConfig = false;
    state.ticketEditDirty = false;
    state.pendingBoardLoad = null;
    state.reloadAfterPanelSave = false;
    state.autoSaveMove = false;
    state.saveInFlight = false;
    state.saveOutcomeUnknown = false;
    state.pendingSave = null;
    state.duplicateSources = {};
    state.reorderedCardIds.clear();
    state.storageRecovery = null;
    elements.welcomePanel.hidden = true;
    elements.welcomePanel.dataset.state = "ready";
    elements.welcomeTitle.textContent = "Open a project";
    elements.welcomeCopy.textContent = "Start a new project or open one you already have.";
    elements.connectGoogleDriveButton.hidden = !standalone || !googleDriveAvailable;
    elements.welcomeNormalizeButton.hidden = true;
    elements.welcomeRepairButton.hidden = true;
    elements.repairButton.hidden = true;
    elements.kanbanBoard.replaceChildren();
    elements.mobileColumnTabs.replaceChildren();
    elements.reloadButton.disabled = true;
    elements.addCardButton.disabled = !standalone;
    elements.saveButton.disabled = true;
    elements.connectButtonLabel.textContent = "Open a project";
    elements.connectionState.dataset.state = "offline";
    elements.connectionLabel.textContent = "Folder not selected";
    elements.lastLoadedLabel.textContent = "";
    elements.openSavedBoardButton.hidden = true;
    elements.disconnectBoardButton.hidden = true;
    elements.exportBundleButton.hidden = true;
    state.storageMode = "direct";
    state.needsExport = false;
    state.draftHintDismissed = false;
    state.draftFolderSaving = false;
    state.storage = null;
    state.mobileColumnIntent = null;
    state.providerFailure = null;
    state.storageRecovery = null;
    state.baseRevision = null;
    state.requiresMigration = false;
    state.exportPending = false;
    elements.aboutStorageDetails.hidden = true;
    updateDraftControls();
    startScreen?.updateContinue();
    applyConfig();
    renderBoard();
    if (projectRemovedEmpty) showProjectRemovedEmpty();
    updateStats();
    updateSaveState("idle", "Not connected", "Choose a local board folder");
    if (!silent) setStatus(
      disconnectedProvider
        ? `${disconnectedName} was disconnected. Provider files and the remembered local folder were not deleted.`
        : "The remembered folder was disconnected. Local files were not deleted.",
      "offline",
    );
    if (state.currentView !== "diagrams") setView("board");
    if (!silent) showToast(
      disconnectedProvider
        ? `${disconnectedName} disconnected. Provider files were not deleted.`
        : "Board folder disconnected. Local files were not deleted.",
      "success",
    );
    entry?.ready();
  }

  function downloadBundle(message) {
    const blob = new Blob([new Uint8Array(message.archive)], { type: "application/zip" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = message.fileName || "ledgerboard-board.zip";
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
    state.needsExport = false;
    updateDirtyState();
    showToast(state.project
      ? state.project.persistent === false ? "Complete project copy downloaded. Keep it before closing this tab." : "Complete project copy downloaded."
      : isDraft() ? "Complete draft ZIP download started. Keep it before closing this tab."
        : "The copy of the board files is downloaded. Replace the original files only when you are ready.", "success");
  }

  function showFolderRecovery(message) {
    state.directoryOpening = false;
    if (!state.board) {
      const missing = message.files.filter((file) => !file.found);
      const file = missing[0]?.name || "BOARD.md";
      const failure = { code: "missing-bundle-file", fileName: file, folderName: message.folderName, message: `${file} is missing.`, folderFiles: message.files };
      if (missing.length === 0) return;
      showLoadError(failure.message, false, false, failure);
      elements.folderRecoveryPanel.hidden = true;
      return;
    }
    const empty = message.files.every((file) => !file.found);
    const title = empty ? "No LedgerBoard files found" : "This board folder is incomplete";
    elements.folderRecoveryTitle.textContent = title;
    elements.folderRecoveryCopy.textContent = `${message.folderName}: all three files must be at the root of the selected folder. No files were changed.`
      + (state.board ? " Your current board and edits remain active." : "");
    elements.folderRecoveryFiles.replaceChildren(...message.files.map((file) => {
      const item = document.createElement("li");
      item.textContent = `${file.name}: ${file.found ? "Found" : "Missing"}`;
      return item;
    }));
    elements.folderRecoveryKeepButton.hidden = !state.board;
    elements.folderRecoveryPanel.hidden = false;
    elements.welcomePanel.hidden = Boolean(state.board) || !state.directoryHasSavedBoard;
    elements.welcomePanel.dataset.recovery = "true";
    elements.welcomeNormalizeButton.hidden = true;
    elements.welcomeRepairButton.hidden = true;
    placeWorkspaceControls();
    setStatus(title, "warning");
    if (!state.board) {
      initialDirectoryKnown = true;
      showInitialEmpty();
      entry?.ready();
    }
    if (state.currentView !== "diagrams") {
      setView("board");
      elements.folderRecoveryChooseButton.focus();
    }
  }

  function syncBoardTroubleSurface() {
    const blocked = directoryBlocked();
    const trouble = Boolean(boardTroubleState);
    const host = blocked && state.currentView === "diagrams" ? document.getElementById("diagramsTrouble")
      : trouble && state.currentView === "analytics" ? document.getElementById("analyticsTrouble") : elements.boardCanvas;
    if (elements.welcomePanel.parentElement !== host) host.prepend(elements.welcomePanel);
    elements.diagramsView.dataset.folderBlocked = String(blocked && state.currentView === "diagrams");
    elements.analyticsView.dataset.boardTrouble = String(trouble && state.currentView === "analytics");
    const missingFolder = elements.welcomePanel.dataset.state === "error" && (boardTroubleState?.failure?.code === "folder-not-found"
      || /folder|directory/i.test(boardTroubleState?.message || "") && /notfound|not found|cannot be found/i.test(boardTroubleState?.message || ""));
    orderWelcomeActions(missingFolder);
    if (elements.welcomePanel.dataset.state !== "error" || !boardTroubleState) return;
    const { failure, message, canNormalize } = boardTroubleState;
    const permission = failure.code === "permission" || /notallowed|reauthori/i.test(message || "");
    const operational = failure.operation === "new-board";
    const filesAgain = failure.filesAgain === true;
    elements.folderRecoveryPanel.hidden = true;
    elements.welcomeRetryButton.hidden = operational;
    elements.welcomeRetryButton.textContent = permission ? `Open ${permissionProjectName()}` : filesAgain ? "Choose the files again" : "Try again";
    elements.welcomeRetryButton.className = permission || !missingFolder ? "primary-button large-button" : "secondary-button large-button";
    elements.welcomeConnectButton.hidden = false;
    elements.welcomeConnectButton.textContent = standalone ? filesAgain ? "Open a project" : missingFolder ? "Choose the folder" : "Choose another folder" : `Open ${boardTroubleState?.file || "BOARD.md"}`;
    elements.welcomeConnectButton.className = missingFolder && !permission ? "primary-button large-button" : "secondary-button large-button";
    elements.welcomeNewBoardButton.hidden = !standalone || !operational;
    for (const element of [elements.openSavedBoardButton, elements.welcomeSampleButton,
      elements.welcomeOneDriveButton, elements.welcomeGitHubButton, elements.connectGoogleDriveButton,
      elements.folderPermissionGuide, elements.welcomeAboutButton, elements.browserNote, elements.directoryPermissionNote]) {
      element.hidden = true;
    }
    elements.welcomeNormalizeButton.hidden = !canNormalize;
    elements.welcomeRepairButton.hidden = standalone || boardTroubleState?.canRepair === false;
    elements.repairButton.hidden = true;
  }

  function orderWelcomeActions(missingFolder) {
    if (missingFolder) {
      if (elements.welcomeConnectButton.nextElementSibling !== elements.welcomeRetryButton) elements.welcomeRetryButton.before(elements.welcomeConnectButton);
    } else if (elements.welcomeConnectButton.previousElementSibling !== elements.welcomeNewBoardButton) {
      elements.welcomeNewBoardButton.after(elements.welcomeConnectButton);
    }
  }

  function renderTroubleCopy(node, copy) {
    const parts = String(copy || "").split("## Next");
    node.replaceChildren(parts[0]);
    if (parts.length > 1) {
      const code = document.createElement("code");
      code.textContent = "## Next";
      node.append(code, parts[1]);
    }
  }

  function importTrouble(failure, message, trouble) {
    if (failure.code === "missing-bundle-file" && message === "This ZIP copy has no BOARD.md.") {
      trouble.title = message;
      trouble.copy = "Choose a ZIP copy that contains the three project files. Nothing was changed.";
    } else if (failure.code === "file-encoding") {
      trouble.title = message;
      trouble.copy = "Choose UTF-8 project files and try again. Nothing was changed.";
    }
    return trouble;
  }

  function showLoadError(message, canNormalize = false, opening = false, failure = {}) {
    if (!state.board || !failure.filesAgain) {
      elements.folderRecoveryPanel.hidden = true;
      state.externalReloadPending = null;
      state.externalChange = null;
      renderExternalNotice();
    }
    if (failure.code === "permission" || /notallowed|reauthori/i.test(message || "")) {
      failure = { ...failure, code: "permission", denied: Boolean(failure.denied) || /not granted|not allowed|denied|notallowed/i.test(message || "") };
      message = "";
    }
    const operational = failure.operation === "new-board";
    if (state.board) {
      if (operational) {
        setStatus(`${message} Your current board remains active.`, "warning");
        showToast(`${message} Your current board remains active.`, "error");
        focusBoardAction(elements.connectButton);
        return;
      }
      const trouble = importTrouble(failure, message, model.boardTrouble({ ...failure, message }, { boardSource: failure.boardSource || state.boardSource,
        configSource: failure.configSource || state.configSource, historySource: failure.historySource || state.historySource }));
      const status = failure.code === "permission" ? "Your browser did not allow access to that folder." : `${trouble.title}.`;
      setStatus(`${status} ${failure.filesAgain ? "Your current board is unchanged." : "Your current board remains active."}`, "warning");
      if (failure.filesAgain) {
        elements.boardImportTroubleTitle.textContent = trouble.title;
        renderTroubleCopy(elements.boardImportTroubleCopy, trouble.copy);
        elements.boardImportTroubleLine.hidden = !trouble.line || trouble.text === null;
        elements.boardImportTroubleLine.querySelector("i").textContent = trouble.line || "";
        elements.boardImportTroubleLine.querySelector("span").textContent = trouble.text || "";
        elements.boardImportTroubleDetails.hidden = !message || message === trouble.copy || message === trouble.title;
        elements.boardImportTroubleDetails.open = false;
        elements.boardImportTroubleDetails.querySelector("p").textContent = message || "";
        if (!elements.boardImportTroubleDialog.open) elements.boardImportTroubleDialog.showModal();
        elements.boardImportTroubleRetry.focus();
      } else {
        showToast(`${failure.code === "permission" ? status : trouble.copy} Your current board remains active.`, "error");
        focusBoardAction(elements.connectButton);
      }
      return;
    }
    if (boardOpeningTimer !== null) window.clearTimeout(boardOpeningTimer);
    boardOpeningTimer = null;
    state.directoryOpening = false;
    boardTroubleState = { message, canNormalize, opening, failure };
    const trouble = operational ? { title: "A new board could not be started", copy: message }
      : model.boardTrouble({ ...failure, message }, { boardSource: failure.boardSource || state.boardSource,
        configSource: failure.configSource || state.configSource, historySource: failure.historySource || state.historySource });
    importTrouble(failure, message, trouble);
    boardTroubleState.file = trouble.file;
    boardTroubleState.line = trouble.line;
    boardTroubleState.canRepair = trouble.canRepair;
    if (failure.folderName && failure.code !== "permission") state.directoryFolderName = failure.folderName;
    if (failure.code === "permission" || failure.folderName || state.directoryFolderName) setProjectName(failure.code === "permission" ? permissionProjectName() : failure.folderName || state.directoryFolderName);
    clearAutosaveTimer();
    abandonSaveOperation({ notifyHost: false });
    state.board = null;
    state.historyEvents = [];
    state.dirtyBoard = false;
    state.dirtyConfig = false;
    state.autoSaveMove = false;
    state.saveInFlight = false;
    state.saveOutcomeUnknown = false;
    state.pendingSave = null;
    state.duplicateSources = {};
    state.reorderedCardIds.clear();
    state.storageRecovery = null;
    state.baseRevision = null;
    state.editingColumnId = null;
    state.editingColumnValue = "";
    state.editingColumnError = "";
    clearColumnHeaderValidation();
    elements.kanbanBoard.replaceChildren();
    elements.mobileColumnTabs.replaceChildren();
    elements.kanbanBoard.style.removeProperty("grid-template-columns");
    clearMobileColumnIntent();
    elements.aboutStorageDetails.hidden = true;
    elements.welcomePanel.hidden = false;
    elements.welcomePanel.dataset.state = "error";
    elements.welcomeTitle.textContent = trouble.title;
    renderTroubleCopy(elements.welcomeCopy, trouble.copy);
    elements.welcomeLine.hidden = !trouble.line || trouble.text === null;
    elements.welcomeLine.querySelector("i").textContent = trouble.line || "";
    elements.welcomeLine.querySelector("span").textContent = trouble.text || "";
    elements.welcomeDetails.hidden = !message || message === trouble.copy || message === trouble.title;
    elements.welcomeDetails.open = false;
    elements.welcomeDetails.querySelector("p").textContent = message || "";
    elements.welcomeHelp.hidden = !trouble.help;
    const missingFolder = failure.code === "folder-not-found" || /folder|directory/i.test(message || "") && /notfound|not found|cannot be found/i.test(message || "");
    syncBoardTroubleSurface();
    elements.reloadButton.disabled = false;
    elements.addCardButton.disabled = true;
    if (state.currentView === "home" || state.currentView === "settings") setView("board");
    syncBoardTroubleSurface();
    placeWorkspaceControls();
    updateStats();
    updateDirtyState();
    updateSaveState("idle", "", "");
    elements.saveState.hidden = true;
    setStatus("");
    entry?.ready();
    if (state.currentView !== "diagrams" || directoryBlocked()) (operational ? elements.welcomeNewBoardButton : missingFolder ? elements.welcomeConnectButton : elements.welcomeRetryButton).focus({ preventScroll: true });
  }

  function retryBoardOpen() {
    if (boardTroubleState?.failure?.filesAgain) {
      chooseImportFiles(elements.importBoardFilesInput);
      return;
    }
    if (boardTroubleState?.failure?.code === "missing-bundle-file" && state.directoryHasSavedBoard) {
      void openSavedRepository();
      return;
    }
    if (standalone && state.directoryHasSavedBoard && !state.board) {
      void openSavedRepository();
      return;
    }
    if (standalone && !state.board) {
      vscode.postMessage({ type: "reload" });
      return;
    }
    if (!standalone) {
      vscode.postMessage({ type: "reload" });
      return;
    }
    reloadRepository();
  }

  /**
   * Applies a stable external edit reported by the host. A clean board
   * refreshes in place and keeps filters, scroll position, and focus. Unsaved
   * local work is never replaced: the user gets a compare-or-load decision
   * instead. An open dialog or inline edit defers the refresh until it closes,
   * and malformed external content keeps the last valid board on screen.
   */
  function handleExternalChange(message) {
    const fileNames = mergeFileNames([], message.fileNames?.length ? message.fileNames : [message.fileName]);
    if (!state.board) {
      if (elements.welcomePanel.dataset.state !== "error") return;
      if (message.status === "invalid") {
        state.externalReloadPending = null;
        showLoadError(externalFailureMessage(fileNames, message), message.canNormalize, false,
          { ...message, boardSource: message.bundle?.boardSource, configSource: message.bundle?.configSource, historySource: message.bundle?.historySource });
      } else {
        requestExternalRefresh(fileNames);
      }
      return;
    }
    if (message.status === "invalid") {
      state.externalReloadPending = null;
      showExternalInvalid(fileNames, message);
      return;
    }
    if (state.project && message.bundle) {
      handleProjectExternal(message);
      return;
    }
    if (message.bundle) {
      if (state.mergeConflicts.some(model.fieldQuestion)) {
        if (ticketPanel.pending()) ticketPanel.flush({ focus: false });
        captureFileTyping(message.bundle);
        if (receiveFileQuestions(message.bundle, message.changed)) return;
      } else captureFileTyping(message.bundle);
      if (message.base) state.projectMergeBase = message.base;
      state.mergeExternal = bundleSnapshot(message.bundle);
      if (state.mergeConflicts.some((conflict) => conflict.kind === "bundle-invalid")) {
        state.mergeConflicts = state.mergeConflicts.filter((conflict) => conflict.kind !== "bundle-invalid");
        projectConflicts.delete("bundle:invalid");
        state.mergeAutoBlocked = false;
        if (projectConflictPath === "bundle:invalid") {
          projectConflictPath = null;
          elements.projectConflictDialog.close();
        }
        renderMergeConflicts();
      }
      if (state.externalChange?.kind === "invalid") {
        state.externalChange = null;
        renderExternalNotice();
      }
      if (ticketPanel.pending()) {
        elements.cardExternalNotice.textContent = "A board file changed outside LedgerBoard. Your typing is kept; review after applying it.";
        elements.cardExternalNotice.hidden = false;
      } else if (suspendedCardDirty(state.sampleCard)) {
        state.sampleCard.externalText = "A board file changed outside LedgerBoard. Your typing is kept; review after applying it.";
        state.sampleCard.externalNotice = false;
      }
      const result = inspectSemanticExternal(message.bundle);
      if (message.projectConflict && (result?.conflicts.length || message.conflicts?.length)) {
        if (state.project && message.fileNames?.[0]) state.projectBoardConflictPath = message.fileNames[0];
        state.externalChange = null;
        renderExternalNotice();
        setMergeConflicts(result?.conflicts.length ? result.conflicts : message.conflicts);
        state.mergeAutoBlocked = true;
        return;
      }
      if (ticketPanel.pending() && result?.changes.some((change) => change.kind === "ticket-deleted" && change.ticketId === state.editingCardId)) {
        elements.cardExternalNotice.textContent = "This ticket was deleted outside LedgerBoard. Your text is still here to copy.";
        elements.cardExternalNotice.hidden = false;
      }
      if (result?.conflicts.some((conflict) => ["bundle-invalid", "reference"].includes(conflict.kind))
        && !hasUnsavedBoardWork()) {
        state.externalChange = null;
        renderExternalNotice();
        setMergeConflicts(result.conflicts);
        state.mergeAutoBlocked = true;
        return;
      }
      if (result?.conflicts.length && hasUnsavedBoardWork()) {
        state.externalChange = null;
        renderExternalNotice();
        setMergeConflicts(result.conflicts);
        if (!state.saveInFlight && !state.mergeAutoBlocked) scheduleAutosave();
        return;
      }
      if (hasUnsavedBoardWork() && result?.changes.length) {
        state.externalChange = null;
        renderExternalNotice();
        if (state.mergeConflicts.length) setMergeConflicts(state.mergeConflicts);
        else if (!state.saveInFlight) scheduleAutosave();
        return;
      }
      if (hasUnsavedBoardWork() && !result?.changes.length && state.mergeConflicts.length) return;
      if (hasUnsavedBoardWork() && message.fileNames?.length && !result?.changes.length) {
        state.externalChange = null;
        renderExternalNotice();
        if (!state.saveInFlight) scheduleAutosave();
        return;
      }
    }
    if (hasUnsavedBoardWork()) {
      showExternalConflict(fileNames);
      return;
    }
    if (hasEditInProgress()) {
      state.externalChange = {
        kind: "deferred",
        fileNames: mergeFileNames(
          state.externalChange?.kind === "deferred" ? state.externalChange.fileNames : [],
          fileNames,
        ),
      };
      renderExternalNotice();
      setStatus(
        `${externalFileList(state.externalChange.fileNames)} changed outside LedgerBoard. `
          + "The board refreshes when you finish the current edit.",
        "warning",
      );
      return;
    }
    requestExternalRefresh(fileNames);
  }

  function receiveFileQuestions(external, changed) {
    if (state.project || !state.board) return false;
    const pending = model.boardQuestions(Object.fromEntries(state.mergeConflicts.map((item) => [item.id, item])));
    if (!Object.keys(pending).length) return false;
    const current = localBundle();
    const local = model.reconcileBoardQuestions({ bundle: current, pending });
    const base = preserveFileTyping(state.projectMergeBase || currentBundle(), "local");
    const result = model.mergeBoardBundles({ base, local: current,
      external, keepNewTickets: true, resolutions: state.mergeResolutions, pending });
    if (result.conflicts.some((item) => ["bundle-invalid", "reference"].includes(item.kind))) {
      state.mergeExternal = bundleSnapshot(external);
      setMergeConflicts([...Object.values(local.questions), ...result.conflicts.filter((item) => !model.fieldQuestion(item))]);
      state.mergeAutoBlocked = true;
      return true;
    }
    const fields = { ...model.boardQuestions(Object.fromEntries(result.conflicts.map((item) => [item.id, item]))), ...local.questions };
    const ordinary = model.applyBoardQuestions(result.bundle, fields, "local");
    const questions = model.reconcileBoardQuestions({ bundle: ordinary, external, conflicts: result.conflicts,
      pending: local.questions, incoming: true, when: { remoteChanged: changed || Date.now() } });
    state.projectMergeBase = bundleSnapshot(preserveFileTyping(external, "local"));
    state.mergeExternal = bundleSnapshot(external);
    state.board = model.parseBoard(preserveFileTyping(questions.bundle, "local").boardSource);
    state.config = model.parseConfig(questions.bundle.configSource);
    state.historyEvents = model.parseHistory(questions.bundle.historySource).events;
    state.historySource = questions.bundle.historySource;
    const projected = preserveFileTyping(model.applyBoardQuestions(external, questions.questions, "external", external), "local");
    state.boardSource = projected.boardSource;
    state.configSource = projected.configSource;
    setMergeConflicts([...Object.values(questions.questions), ...result.conflicts.filter((conflict) => !model.fieldQuestion(conflict))]);
    state.mergeAutoBlocked = hardMergeConflicts().length > 0;
    state.externalChange = null;
    renderExternalNotice();
    renderBoard();
    if (elements.cardDialog.open) ticketPanel.sync();
    renderAnalytics();
    if (state.dirtyBoard || state.dirtyConfig) scheduleAutosave();
    return true;
  }

  function fileTypingActive(field, ticketId = state.editingCardId) {
    return elements.cardDialog.open && ticketId === state.editingCardId && (ticketPanel.pending(field)
      || document.activeElement === elements[field === "title" ? "cardTitle" : "cardDescription"]);
  }

  function fileTypingPending(field, ticketId = state.editingCardId) {
    return elements.cardDialog.open && ticketId === state.editingCardId && ticketPanel.pending(field);
  }

  function captureFileTyping(external) {
    if (state.project || !elements.cardDialog.open || !state.editingCardId) return;
    const baseline = state.projectMergeBase || currentBundle();
    for (const field of ["title", "description"]) {
      const id = `ticket:${state.editingCardId}:${field}`;
      if (!fileTypingActive(field)) { fileTyping.delete(id); continue; }
      const question = { id, scope: "ticket", kind: "field", ticketId: state.editingCardId, field };
      // Invalid text cannot be a question yet, but it must keep its old comparison base.
      const old = fileTyping.get(id)?.local ?? model.questionValue(baseline, question);
      const value = model.questionValue(external, question);
      if (old === null || value === null) continue;
      fileTyping.set(id, { ...question, local: old, external: value });
    }
  }

  function preserveFileTyping(bundle, side) {
    const values = Object.fromEntries([...fileTyping].filter(([, question]) => fileTypingPending(question.field, question.ticketId)));
    return model.applyBoardQuestions(bundle, values, side);
  }

  function renameProjectTickets(renames = {}) {
    if (!state.board || !renames || !Object.keys(renames).length) return;
    for (const [from, to] of Object.entries(renames)) {
      const waiter = projectTicketRenameWaiters.get(from);
      if (waiter) { waiter.id = to; projectTicketRenameWaiters.delete(from); projectTicketRenameWaiters.set(to, waiter); }
    }
    const editing = state.editingCardId;
    const focus = state.cardFocusId;
    if (Object.hasOwn(renames, editing)) ticketPanel.rename(renames[editing]);
    if (Object.hasOwn(renames, focus)) state.cardFocusId = renames[focus];
    if (Object.hasOwn(renames, diagramReturnTicket)) diagramReturnTicket = renames[diagramReturnTicket];
    if (Object.hasOwn(renames, diagramPickerTicket)) diagramPickerTicket = renames[diagramPickerTicket];
    if (Object.hasOwn(renames, state.actionMenuCardId)) state.actionMenuCardId = renames[state.actionMenuCardId];
    state.reorderedCardIds = new Set([...state.reorderedCardIds].map((id) => renames[id] || id));
    state.duplicateSources = Object.fromEntries(Object.entries(state.duplicateSources).map(([id, source]) => [renames[id] || id, renames[source] || source]));
  }

  async function storedTicket(id) {
    if (!state.project || !state.board || !id || sampleActive()) return id;
    const stored = (ticket) => model.findCard(model.parseBoard(state.boardSource), ticket);
    if (stored(id)) return id;
    const waiter = { id };
    projectTicketRenameWaiters.set(id, waiter);
    try {
      if (!await settleProjectWork()) return null;
      return stored(waiter.id) ? waiter.id : null;
    } finally {
      if (projectTicketRenameWaiters.get(waiter.id) === waiter) projectTicketRenameWaiters.delete(waiter.id);
    }
  }

  function applyProjectBoard(bundle, { force = false, renames = {} } = {}) {
    if (!state.project || !state.board || !bundle?.boardSource || !bundle.configSource || !bundle.historySource) return;
    if (!force && (state.dirtyBoard || state.dirtyConfig)) return;
    projectFieldSnapshots.clear();
    renames ||= {};
    const boardChanged = bundle.boardSource !== state.boardSource;
    const configChanged = bundle.configSource !== state.configSource;
    const historyChanged = bundle.historySource !== state.historySource;
    if (Number.isInteger(bundle.version)) state.projectVersion = bundle.version;
    if (!boardChanged && !configChanged && !historyChanged && !Object.keys(renames).length) return;
    const view = captureViewState();
    if (view.focusCardId && Object.hasOwn(renames, view.focusCardId)) view.focusCardId = renames[view.focusCardId];
    renameProjectTickets(renames);
    if (boardChanged) state.board = model.parseBoard(bundle.boardSource);
    if (configChanged) state.config = model.parseConfig(bundle.configSource);
    if (historyChanged) state.historyEvents = model.parseHistory(bundle.historySource).events;
    state.boardSource = bundle.boardSource;
    state.configSource = bundle.configSource;
    state.historySource = bundle.historySource;
    if (boardChanged || configChanged || Object.keys(renames).length) {
      if (configChanged) renderAll();
      else renderBoard();
      restoreViewState(view);
    }
    if (historyChanged) renderAnalytics();
    renderMergeConflicts();
  }

  function deferProjectExternal(message) {
    state.projectExternalPending = message;
    const current = projectConflicts.get(projectConflictPath);
    if (projectConflictPath && elements.projectConflictDialog.open && model.fieldQuestion(current)) {
      projectFieldSnapshots.set(projectConflictPath, {
        visible: model.questionValue({ board: state.board, config: state.config }, current), bundle: message.bundle,
      });
      renderMergeConflicts();
    }
  }

  function handleProjectExternal(message) {
    if (!state.project || !message.bundle) return;
    if (state.saveInFlight) {
      deferProjectExternal(message);
      return;
    }
    if (state.dirtyBoard || state.dirtyConfig) {
      deferProjectExternal(message);
      if (!state.saveInFlight) scheduleAutosave();
      return;
    }
    if (ticketPanel.pending() && state.editingCardId) {
      if (ticketPanel.flush({ focus: false }) && (state.dirtyBoard || state.dirtyConfig)) {
        deferProjectExternal(message);
        scheduleAutosave();
        return;
      }
      if (ticketPanel.pending()) {
        deferProjectExternal(message);
        return;
      }
    }
    applyProjectBoard({ ...message.bundle, version: message.version }, { renames: message.renames });
    if (message.projectConflict && message.conflicts?.length) {
      if (message.fileNames?.[0]) state.projectBoardConflictPath = message.fileNames[0];
      state.mergeExternal = bundleSnapshot(message.remote || message.bundle);
      setMergeConflicts(message.conflicts);
      state.mergeAutoBlocked = hardMergeConflicts().length > 0;
    }
  }

  function bundleSnapshot(bundle) {
    return {
      boardSource: bundle.boardSource,
      configSource: bundle.configSource,
      historySource: bundle.historySource,
    };
  }

  function currentBundle() {
    return { boardSource: state.boardSource, configSource: state.configSource, historySource: state.historySource };
  }

  function localBundle() {
    return {
      boardSource: model.serializeBoard(state.board),
      configSource: model.serializeConfig(state.configSource, state.config),
      historySource: state.historySource,
    };
  }

  function inspectSemanticExternal(external) {
    if (!state.board) return null;
    const bundle = bundleSnapshot(external);
    const base = state.projectMergeBase || currentBundle();
    const local = localBundle();
    try {
      const result = model.mergeBoardBundles({ base, local, external: bundle, resolutions: state.mergeResolutions,
        keepNewTickets: projectKeepsNewTickets(), pending: model.boardQuestions(Object.fromEntries(state.mergeConflicts.map((item) => [item.id, item]))) });
      if (projectKeepsNewTickets() && state.mergeConflicts.some((conflict) => conflict.kind === "id-collision")) {
        setMergeConflicts(state.mergeConflicts.filter((conflict) => conflict.kind !== "id-collision"));
      }
      if (result.changes.length) {
        state.externalSummary = result.changes;
        if (!hasUnsavedBoardWork()) renderExternalSummary();
      }
      return result;
    } catch (error) {
      if (hasUnsavedBoardWork()) showError(error);
      return null;
    }
  }

  function setMergeConflicts(conflicts) {
    state.mergeConflicts = conflicts;
    if (!state.project) persistFileQuestions(conflicts);
    renderMergeConflicts();
    if (conflicts.length) {
      updateSaveState("pending", mergeConflictLabel(), state.dirtyBoard || state.dirtyConfig
        ? "Your edits are kept. Resolve only the affected fields."
        : "The board files from outside LedgerBoard need a look. No files were changed.");
      setStatus(state.dirtyBoard || state.dirtyConfig
        ? "A change needs a decision. Unrelated edits can still save; nothing was overwritten."
        : "The board files from outside LedgerBoard need a look. No files were changed.", "warning");
    }
  }

  function mergeConflictLabel() {
    return state.mergeConflicts.some((item) => item.kind === "reference") ? "Could not be compared"
      : state.mergeConflicts.some(model.fieldQuestion) ? "Changed in both places"
      : `${state.mergeConflicts.length} ${state.mergeConflicts.length === 1 ? "change needs" : "changes need"} a decision`;
  }

  function renderMergeConflicts() {
    if (projectConflictPath && elements.projectConflictDialog.open) {
      const current = projectConflicts.get(projectConflictPath);
      if (!current) {
        projectConflictPath = null;
        if (!openPendingProjectConflict(projectDecisionForce)) elements.projectConflictDialog.close();
      } else if (model.fieldQuestion(current)) {
        showProjectConflict(projectConflictPath, current, { force: projectDecisionForce });
      }
    } else if (state.mergeConflicts.some((item) => model.fieldQuestion(item) || ["bundle-invalid", "reference"].includes(item.kind))
      && !projectBusy()) openPendingProjectConflict();
  }

  function renderExternalSummary() {
    if (state.externalSummary.length && state.currentView !== "board" && !boardPress.held()) showToast(state.externalSummary[0].message, "info");
  }

  function semanticReview() {
    if (state.saveReview?.operationId) return state.saveReview;
    const field = projectConflictPath && projectConflicts.get(projectConflictPath);
    const current = state.mergeExternal || (model.fieldQuestion(field) ? model.applyBoardQuestions(localBundle(), { [field.id]: field }, "external") : currentBundle());
    const local = localBundle();
    return {
      base: currentBundle(), current, next: local, events: [], operationId: null,
      changedFiles: window.LedgerBoardStorage.BUNDLE_FILES.filter((name) =>
        window.LedgerBoardStorage.bundleSource(current, name) !== window.LedgerBoardStorage.bundleSource(local, name)),
    };
  }

  function exportMergeRecovery() {
    if (!ticketPanel.flush({ focus: true })) return;
    const content = sanitizeRecoveryExport({
      base: currentBundle(),
      local: state.board ? localBundle() : null,
      external: state.mergeExternal || (state.project ? model.applyBoardQuestions(localBundle(), state.mergeConflicts, "external") : null),
      conflicts: state.mergeConflicts,
    });
    downloadRecovery(content);
  }

  function setTicketField(board, conflict, value) {
    const found = model.findCard(board, conflict.ticketId);
    if (conflict.field === "ticket") {
      if (value === null) {
        if (found) found.column.cards.splice(found.cardIndex, 1);
        return;
      }
      if (!value) return;
      const card = { ...value, detailValues: { ...value.detailValues }, rawDetailLines: [...value.rawDetailLines] };
      if (found) {
        if (found.column.id === card.columnId) found.column.cards.splice(found.cardIndex, 1, card);
        else {
          found.column.cards.splice(found.cardIndex, 1);
          insertMergeCard(board, card);
        }
      } else {
        insertMergeCard(board, card);
      }
      return;
    }
    if (!found || value === undefined) return;
    if (conflict.field === "column") {
      model.moveCard(board, conflict.ticketId, value);
      return;
    }
    if (["description", "assignee", "diagramPicture"].includes(conflict.field)) {
      found.card.detailValues[conflict.field] = value ?? "";
    } else if (conflict.field === "details") {
      found.card.rawDetailLines = [...(found.card.rawDetailLines || []).filter((line) => {
        const match = line.match(/^\s{4}- \*\*([^*]+):\*\*/);
        return Boolean(match && ["description", "assignee", "diagram picture"].includes(match[1].toLowerCase()));
      }), ...(Array.isArray(value) ? value : [])];
    } else {
      found.card[conflict.field] = value;
    }
  }

  function insertMergeCard(board, card) {
    const column = board.columns.find((item) => item.id === card.columnId);
    if (!column) return;
    const externalBoard = state.mergeExternal ? model.analyzeBoardSource(state.mergeExternal.boardSource).board : null;
    const external = externalBoard ? model.findCard(externalBoard, card.id) : null;
    const index = external?.column.id === card.columnId ? external.cardIndex : column.cards.length;
    column.cards.splice(index, 0, card);
  }

  function configMergePath(config, field) {
    const segments = model.configQuestionPath(field);
    let target = config;
    for (let index = 0; index < segments.length - 1; index += 1) {
      const segment = segments[index];
      if (Array.isArray(target)) target = target.find((item) => item.id === segment);
      else target = target && Object.hasOwn(target, segment) ? target[segment] : undefined;
    }
    return { target, key: segments.at(-1) };
  }

  function setConfigField(config, conflict, value) {
    const field = conflict.field;
    if (field.endsWith(".order")) {
      const path = configMergePath(config, field.slice(0, -6));
      const directory = path.target?.[path.key];
      if (Array.isArray(directory) && Array.isArray(value)) {
        const priority = new Map(value.map((id, index) => [id, index]));
        directory.sort((a, b) => (priority.get(a.id) ?? Infinity) - (priority.get(b.id) ?? Infinity));
      }
      return;
    }
    const { target, key } = configMergePath(config, field);
    if (!target) return;
    if (key === "__proto__" || key === "constructor" || key === "prototype") throw new Error("This settings field cannot be changed.");
    if (Array.isArray(target)) {
      const index = target.findIndex((item) => item.id === key);
      if (value === null || value === undefined) {
        if (index >= 0) target.splice(index, 1);
      } else if (index >= 0) target.splice(index, 1, value);
      else target.push(value);
    } else if (value === null || value === undefined) {
      delete target[key];
    } else {
      target[key] = value;
    }
  }

  function applyConflictToDraft(board, config, conflict, choice = "external") {
    if (conflict.kind === "bundle-invalid" || conflict.kind === "reference") return;
    const value = choice === "mine" ? conflict.local : choice === "external" ? conflict.external : choice;
    if (conflict.scope === "ticket") {
      if (conflict.kind === "id-collision") {
        if (choice === "external" && conflict.external) setTicketField(board, { ...conflict, field: "ticket" }, conflict.external);
        if (choice === "mine" && conflict.local) setTicketField(board, { ...conflict, field: "ticket" }, conflict.local);
      } else if (conflict.kind === "delete-edit") {
        setTicketField(board, conflict, choice === "delete" ? null : choice === "keep-edited"
          ? conflict.local ?? conflict.external : value);
      } else {
        setTicketField(board, conflict, value);
      }
    } else if (conflict.scope === "config") {
      setConfigField(config, conflict, value);
      if (conflict.field.startsWith("columns.") && !sameColumnConfig(board, config)) {
        const aligned = model.reconfigureColumns(board, config.columns);
        board.lines = aligned.lines;
        board.columns = aligned.columns;
      }
    }
  }

  function sameColumnConfig(board, config) {
    return board.columns.length === config.columns.length && board.columns.every((column, index) =>
      column.id === config.columns[index].id && column.label === config.columns[index].name);
  }

  function draftForSave() {
    const board = model.parseBoard(model.serializeBoard(state.board));
    const config = model.parseConfig(model.serializeConfig(state.configSource, state.config));
    if (!state.project) state.mergeConflicts.forEach((conflict) => applyConflictToDraft(board, config, conflict, "external"));
    if (!state.project) for (const question of fileTyping.values()) if (fileTypingPending(question.field, question.ticketId)) {
      applyConflictToDraft(board, config, question, "external");
    }
    return {
      boardSource: model.serializeBoard(board),
      configSource: model.serializeConfig(state.configSource, config),
    };
  }

  function chooseConflict(conflict, choice, save = true) {
    if (choice === "combine") {
      const current = model.findCard(state.board, conflict.ticketId)?.card?.detailValues.description;
      choice = { choice: "combine", value: [current, conflict.external].filter(Boolean).join("\n\n") };
    }
    const choiceKey = typeof choice === "object" ? choice.choice : choice;
    if (conflict.kind === "id-collision" && choice === "keep-both") {
      const current = model.findCard(state.board, conflict.ticketId)?.card;
      const proposal = current && current.title !== conflict.external?.title ? current : conflict.local;
      if (!proposal) return;
      const externalBoard = state.mergeExternal ? model.parseBoard(state.mergeExternal.boardSource) : null;
      const occupied = new Set([
        ...state.board.columns.flatMap((column) => column.cards.map((card) => card.id)),
        ...(externalBoard?.columns.flatMap((column) => column.cards.map((card) => card.id)) || []),
        ...state.historyEvents.map((event) => event.card),
        ...(state.mergeExternal ? model.parseHistory(state.mergeExternal.historySource).events.map((event) => event.card) : []),
      ]);
      let number = [...occupied].map((id) => Number(id.slice(3))).filter(Number.isFinite)
        .reduce((maximum, value) => Math.max(maximum, value), 0) + 1;
      while (occupied.has(`AO-${String(number).padStart(3, "0")}`)) number += 1;
      const newId = `AO-${String(number).padStart(3, "0")}`;
      setTicketField(state.board, { ...conflict, field: "ticket" }, conflict.external);
      const column = state.board.columns.find((item) => item.id === proposal.columnId);
      if (column) {
        const anchor = column.cards.findIndex((card) => card.id === conflict.ticketId);
        column.cards.splice(anchor < 0 ? column.cards.length : anchor + 1, 0, {
          ...proposal, id: newId, detailValues: { ...proposal.detailValues }, rawDetailLines: [...proposal.rawDetailLines],
        });
      }
      state.mergeResolutions[conflict.id] = { choice: "keep-both", renamedId: newId };
    } else {
      const previousConfig = structuredClone(state.config);
      try {
        const value = typeof choice === "object" ? choice.value : choice;
        if (choice !== "mine" || !model.fieldQuestion(conflict)) applyConflictToDraft(state.board, state.config, conflict, value);
      } catch (error) {
        state.config = previousConfig;
        showError(error);
        return;
      }
      state.mergeResolutions[conflict.id] = choice;
    }
    state.mergeConflicts = state.mergeConflicts.filter((item) => item.id !== conflict.id);
    projectConflicts.delete(conflict.id);
    persistFileQuestions(state.mergeConflicts);
    state.mergeAutoBlocked = false;
    if (conflict.scope === "ticket") markDirty("board", { autosave: false });
    if (conflict.scope === "config") markDirty("config", { autosave: false });
    if (state.mergeConflicts.length === 0) {
      state.mergeExternal = null;
      state.externalChange = null;
      renderExternalNotice();
      if (state.project && state.projectBoardConflictPath) {
        const path = state.projectBoardConflictPath;
        state.projectBoardConflictPath = null;
        projectBoardConflict = null;
        void settleProjectWork().then((ready) => {
          if (ready) void projectRequest("projectResolve", { path, choice: "merged", bundle: localBundle() });
        });
      }
    }
    renderMergeConflicts();
    renderAll();
    state.autoSaveEligible = true;
    if (save) persistChanges({ manual: true, resolved: true });
  }

  function mergeFileNames(current, next) {
    return [...new Set([...current, ...next].filter(Boolean))];
  }

  function externalFileList(fileNames) {
    const names = (fileNames || []).filter(Boolean);
    if (names.length === 0) return "A board file";
    if (names.length === 1) return names[0];
    return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  }

  function externalFailureMessage(fileNames, failure) {
    const location = failure.line ? ` (line ${failure.line})` : "";
    return `${externalFileList(fileNames)} changed outside LedgerBoard but cannot be loaded${location}: `
      + `${failure.message || "The board files cannot be opened."}`;
  }

  // Unsaved work anywhere in this tab: the board files or the open diagram.
  // Page reloads and updates check this; board refreshes check only the board.
  /*! @ledgerboard-name:hasUnsavedLocalWork */
  function hasUnsavedLocalWork() {
    if (sampleActive()) return updateSafety().status !== "clean";
    return hasUnsavedBoardWork() || ticketPanel.pending() || Boolean(diagramEditor?.hasUnsavedWork());
  }

  function hasUnsavedBoardWork() {
    if (sampleActive()) return Boolean(realState && (realState.dirtyBoard || realState.dirtyConfig || realState.saveInFlight
      || realState.pendingSave || realState.storageRecovery || realState.saveOutcomeUnknown || hardMergeConflicts(realState.mergeConflicts).length
      || (realState.storageMode === "draft" && realState.needsExport)));
    return state.dirtyBoard || state.dirtyConfig || state.saveInFlight || Boolean(state.pendingSave)
      || Boolean(state.storageRecovery) || state.saveOutcomeUnknown || hardMergeConflicts().length > 0;
  }

  function hasEditInProgress() {
    return ticketPanel.pending() || suspendedCardDirty(state.sampleCard) || Boolean(state.editingColumnId) || Boolean(state.draggedCardId)
      || !elements.cardActionMenu.hidden
      || [
        elements.deleteConfirmationDialog,
        elements.columnRemovalDialog,
        elements.labelRemovalDialog,
        elements.saveReviewDialog,
        elements.freshBoardDialog,
      ].some((dialog) => dialog.open);
  }

  function saveLifecycleOwnsState() {
    return state.saveInFlight || Boolean(state.pendingSave) || Boolean(state.storageRecovery)
      || state.saveOutcomeUnknown || elements.saveReviewDialog.open;
  }

  function showExternalConflict(fileNames) {
    if (state.autoSaveMove) {
      clearAutosaveTimer();
      state.autoSaveMove = false;
    }
    state.externalChange = {
      kind: "conflict",
      fileNames: mergeFileNames(
        ["conflict", "deferred"].includes(state.externalChange?.kind) ? state.externalChange.fileNames : [],
        fileNames,
      ),
    };
    renderExternalNotice();
    const list = externalFileList(state.externalChange.fileNames);
    if (!saveLifecycleOwnsState()) {
      updateSaveState("error", "External change", `${list} changed. Compare before saving.`);
    }
    setStatus(
      `${list} changed outside LedgerBoard. Your unsaved changes are kept. `
        + "Compare before saving, or load the external version.",
      "warning",
    );
  }

  function showExternalInvalid(fileNames, failure) {
    if (state.autoSaveMove) {
      clearAutosaveTimer();
      state.autoSaveMove = false;
    }
    state.externalChange = {
      kind: "invalid",
      fileNames,
      message: externalFailureMessage(fileNames, failure),
    };
    if (failure.bundle) state.mergeExternal = bundleSnapshot(failure.bundle);
    const path = fileNames[0] || "BOARD.md";
    const previous = projectConflicts.get("bundle:invalid");
    const conflict = { id: "bundle:invalid", scope: "bundle", kind: "bundle-invalid", field: "bundle", path,
      message: failure.message || state.externalChange.message,
      ...(previous?.path === path && previous.held ? { held: true } : {}) };
    setMergeConflicts([...state.mergeConflicts.filter((item) => item.id !== conflict.id), conflict]);
    if (previous?.path !== path) projectConflicts.set(conflict.id, conflict);
    state.mergeAutoBlocked = true;
    renderExternalNotice();
    if (!projectBusy()) openPendingProjectConflict();
    if (ticketPanel.pending()) {
      elements.cardExternalNotice.textContent = `${externalFileList(fileNames)} cannot be read. Your version is kept.`;
      elements.cardExternalNotice.hidden = false;
    }
    if (!saveLifecycleOwnsState()) {
      updateSaveState(
        "error",
        "External file invalid",
        `${externalFileList(fileNames)} cannot be loaded. Showing the last valid board.`,
      );
    }
    setStatus(
      `${state.externalChange.message} The board still shows the last valid version. No file was changed.`,
      "warning",
    );
  }

  function renderExternalNotice() {
    if (boardPress.held()) {
      externalNoticePending = true;
      return;
    }
    const notice = state.externalChange;
    elements.externalChangeNotice.hidden = !notice || notice.kind === "invalid";
    if (notice?.kind === "deferred" && elements.cardDialog.open && !ticketPanel.pending()) elements.cardExternalNotice.hidden = true;
    if (!notice) {
      delete elements.externalChangeNotice.dataset.kind;
      return;
    }
    const list = externalFileList(notice.fileNames);
    elements.externalChangeNotice.dataset.kind = notice.kind;
    elements.externalChangeMessage.textContent = notice.kind === "conflict"
      ? `${list} changed outside LedgerBoard while you have unsaved changes. Nothing was overwritten. `
        + "Compare both versions before saving, or load the external version and discard your changes."
      : notice.kind === "invalid"
        ? `${notice.message} The board still shows the last valid version and no file was changed. `
          + "Fix the file and the board refreshes automatically."
        : `${list} changed outside LedgerBoard. The board refreshes when you finish the current edit.`;
    elements.externalCompareButton.hidden = notice.kind !== "conflict";
    elements.externalLoadButton.hidden = notice.kind !== "conflict";
    elements.externalRepairButton.hidden = notice.kind !== "invalid" || standalone;
    elements.externalDismissButton.hidden = notice.kind === "deferred";
    elements.externalDismissButton.textContent = notice.kind === "conflict" ? "Keep editing" : "Dismiss";
  }

  function dismissExternalChange() {
    state.externalChange = null;
    renderExternalNotice();
    focusNoticeTarget(state.board ? elements.searchInput : elements.reloadButton);
  }

  function focusNoticeTarget(fallback) {
    const target = elements.settingsView.open ? elements.settingsView.querySelector('[aria-selected="true"]')
      : elements.cardDialog.open ? elements.cardTitle : fallback;
    target?.focus();
  }

  function resumeExternalRefresh() {
    flushMergeRender();
    const pending = state.externalChange;
    if (pending?.kind !== "deferred" || hasEditInProgress()) return;
    if (hasUnsavedBoardWork()) {
      if (state.mergeExternal) {
        state.externalChange = null;
        renderExternalNotice();
        handleExternalChange({ fileNames: pending.fileNames, status: "valid", bundle: state.mergeExternal });
        return;
      }
      showExternalConflict(pending.fileNames);
      return;
    }
    state.externalChange = null;
    renderExternalNotice();
    requestExternalRefresh(pending.fileNames);
  }

  function requestExternalRefresh(fileNames) {
    if (state.externalReloadPending) {
      state.externalReloadPending.fileNames = mergeFileNames(state.externalReloadPending.fileNames, fileNames);
      return;
    }
    state.externalReloadPending = {
      fileNames,
      view: captureViewState(),
      base: currentBundle(),
      boardRevision: state.boardRevision,
      configRevision: state.configRevision,
    };
    vscode.postMessage({ type: "reload", external: true, fileNames });
  }

  function captureViewState() {
    const active = document.activeElement;
    return {
      scrollX: window.scrollX,
      scrollY: window.scrollY,
      canvasLeft: elements.boardCanvas.scrollLeft,
      canvasTop: elements.boardCanvas.scrollTop,
      boardLeft: elements.kanbanBoard.scrollLeft,
      lists: Object.fromEntries([...elements.kanbanBoard.querySelectorAll(".card-list")]
        .map((list) => [list.dataset.column, list.scrollTop])),
      focusCardId: active?.closest?.(".kanban-card, .overview-card, [data-analytics-card-id]")?.dataset.cardId
        || active?.closest?.(".overview-card, [data-analytics-card-id]")?.dataset.overviewCardId
        || active?.closest?.("[data-analytics-card-id]")?.dataset.analyticsCardId || null,
      focusOverviewColumn: active?.closest?.("[data-overview-column]")?.dataset.overviewColumn || null,
      focusOverviewAssignee: active?.closest?.("[data-overview-assignee]")?.dataset.overviewAssignee || null,
      focusId: active && active !== document.body && active.id ? active.id : null,
    };
  }

  function restoreViewState(view) {
    if (!view) return;
    elements.boardCanvas.scrollLeft = view.canvasLeft;
    elements.boardCanvas.scrollTop = view.canvasTop;
    elements.kanbanBoard.scrollLeft = view.boardLeft;
    elements.kanbanBoard.querySelectorAll(".card-list").forEach((list) => {
      if (Object.hasOwn(view.lists, list.dataset.column)) list.scrollTop = view.lists[list.dataset.column];
    });
    window.scrollTo(view.scrollX, view.scrollY);
    const target = view.focusCardId ? findVisibleCard(view.focusCardId)
      : view.focusOverviewColumn ? [...elements.overviewColumns.querySelectorAll("[data-overview-column]")]
        .find((item) => item.dataset.overviewColumn === view.focusOverviewColumn)
      : view.focusOverviewAssignee ? [...elements.overviewWorkload.querySelectorAll("[data-overview-assignee]")]
        .find((item) => item.dataset.overviewAssignee === view.focusOverviewAssignee)
      : view.focusId ? document.getElementById(view.focusId) : null;
    if (target && document.activeElement !== target) target.focus({ preventScroll: true });
    else if (!target && view.focusCardId && state.currentView === "analytics") {
      focusAnalyticsTarget();
    }
  }

  function renderAll() {
    if (state.currentView === "settings") renderSettings();
    populateColumnSelect();
    populateAreaFilter();
    populateAssigneeFilter();
    populateEntityOptions();
    populatePersonOptions();
    renderBoardMembers();
    renderBoard();
    if (state.currentView !== "analytics") {
      if (state.analytics) renderAnalytics();
      else updateAnalyticsSummary();
    } else if (!state.analytics) renderAnalytics();
  }

  function renderBoard({ animate = true } = {}) {
    if (boardPress.held()) {
      boardRenderPending = { animate: (boardRenderPending?.animate ?? true) && animate };
      return;
    }
    if (state.draggedCardId) finishCardDrag();
    closeCardActionMenu();
    updateDraftHint();
    if (elements.draftHint.parentElement !== elements.boardView) elements.boardView.append(elements.draftHint);
    const focusedInput = captureBoardInputFocus();
    const focusedCard = document.activeElement?.closest?.(".kanban-card[data-card-id]")?.dataset.cardId
      || document.activeElement?.closest?.(".overview-card[data-overview-card-id]")?.dataset.overviewCardId
      || document.activeElement?.closest?.("[data-analytics-card-id]")?.dataset.analyticsCardId;
    const oldEditor = elements.kanbanBoard.querySelector(".column-title-editor");
    if (oldEditor) oldEditor.dataset.redrawing = "true";
    const oldCards = animate ? captureCardPositions() : new Map();
    const oldScroll = new Map([...elements.kanbanBoard.querySelectorAll(".card-list")].map((list) => [list.dataset.column, list.scrollTop]));
    const board = displayBoard();
    if (!board) {
      elements.kanbanBoard.replaceChildren();
      elements.mobileColumnTabs.replaceChildren();
      updateStats();
      renderFilterSummary();
      ticketPanel.sync();
      return;
    }
    if (state.board && !boardSwitch?.preview) diagramLinks.start(sampleActive() ? "sample" : state.project?.id || state.boardIdentity || state.rootName || "board",
      { sample: sampleActive(), poll: standalone });

    if (state.ticketColumnFilter && !board.columns.some((column) => column.id === state.ticketColumnFilter)) {
      state.ticketColumnFilter = null;
    }
    const scroll = elements.boardCanvas.scrollLeft;
    elements.kanbanBoard.replaceChildren();
    elements.mobileColumnTabs.replaceChildren();
    elements.kanbanBoard.style.setProperty("--column-count", board.columns.length);
    elements.kanbanBoard.dataset.empty = String(board.columns.every((column) => column.cards.length === 0));
    const query = elements.searchInput.value.trim().toLowerCase();
    const area = elements.areaFilter.value;
    const assignee = elements.assigneeFilter.value;
    const priority = elements.priorityFilter.value;
    let visibleTotal = 0;

    board.columns.forEach((column, columnIndex) => {
      const columnElement = document.createElement("section");
      columnElement.className = "kanban-column";
      columnElement.dataset.column = column.id;
      columnElement.id = `column-${column.id}`;
      columnElement.style.setProperty("--column-color", columnColor(column.id, columnIndex));
      if (column.id === state.mobileColumn) {
        columnElement.classList.add("is-mobile-active");
      }

      const header = document.createElement("header");
      header.className = "column-header";
      header.dataset.editing = String(state.editingColumnId === column.id);
      const status = createBoardIcon(columnStatus(column.id, columnIndex).icon, "column-status");
      const titleBlock = document.createElement("div");
      titleBlock.className = "column-title-block";
      const title = document.createElement("h2");
      if (state.editingColumnId === column.id) {
        const editor = document.createElement("span");
        editor.className = "column-title-editor";
        const input = document.createElement("input");
        input.type = "text";
        input.className = "column-header-edit";
        input.value = state.editingColumnValue;
        input.maxLength = model.MAX_COLUMN_NAME_LENGTH;
        input.title = "Enter to save · Esc to cancel";
        input.setAttribute("aria-label", `Edit ${column.label} column name`);
        input.setAttribute("aria-describedby", "columnEditShortcut columnEditValidationMessage");
        input.setAttribute("aria-invalid", String(Boolean(state.editingColumnError)));
        input.addEventListener("input", () => updateColumnHeaderEdit(input, column.id));
        input.addEventListener("keydown", (event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            commitColumnHeaderEdit(input, column.id, { restoreFocus: true });
          } else if (event.key === "Escape") {
            event.preventDefault();
            cancelColumnHeaderEdit(column.id);
          }
        });
        const actions = document.createElement("span");
        actions.className = "column-edit-actions";
        const saveButton = document.createElement("button");
        saveButton.type = "button";
        saveButton.className = "column-edit-action column-edit-confirm";
        saveButton.textContent = "✓";
        saveButton.title = "Save column name";
        saveButton.setAttribute("aria-label", "Save column name");
        saveButton.addEventListener("click", () => {
          commitColumnHeaderEdit(input, column.id, { restoreFocus: true });
        });
        const cancelButton = document.createElement("button");
        cancelButton.type = "button";
        cancelButton.className = "column-edit-action column-edit-cancel";
        cancelButton.textContent = "×";
        cancelButton.title = "Cancel column name edit";
        cancelButton.setAttribute("aria-label", "Cancel column name edit");
        cancelButton.addEventListener("click", () => cancelColumnHeaderEdit(column.id));
        actions.append(saveButton, cancelButton);
        editor.append(input, actions);
        editor.addEventListener("focusout", (event) => {
          const nextTarget = event.relatedTarget;
          const stayingInsideEditor = nextTarget instanceof Node && editor.contains(nextTarget);
          if (!editor.dataset.redrawing && state.editingColumnId === column.id && !stayingInsideEditor) {
            commitColumnHeaderEdit(input, column.id);
          }
        });
        title.append(editor);
        const shortcut = document.createElement("span");
        shortcut.className = "column-edit-shortcut";
        shortcut.id = "columnEditShortcut";
        shortcut.textContent = "Enter to save · Esc to cancel";
        shortcut.hidden = true;
        titleBlock.append(title, shortcut);
      } else {
        const editButton = document.createElement("button");
        editButton.type = "button";
        editButton.className = "column-title-edit";
        editButton.title = `Edit ${column.label} column name`;
        editButton.setAttribute("aria-label", `Edit ${column.label} column name`);
        if (!state.board || boardSwitch?.preview) editButton.disabled = true;
        editButton.addEventListener("click", () => startColumnHeaderEdit(column.id));
        const label = document.createElement("span");
        label.className = "column-title-text";
        label.textContent = column.label;
        const cue = document.createElement("span");
        cue.className = "column-edit-cue";
        cue.setAttribute("aria-hidden", "true");
        editButton.append(label, cue);
        title.append(editButton);
      }
      if (!title.parentElement) titleBlock.append(title);
      const count = document.createElement("span");
      count.className = "column-count";
      count.textContent = String(column.cards.length);
      const addButton = document.createElement("button");
      addButton.type = "button";
      addButton.className = "column-add-button";
      addButton.textContent = "+";
      addButton.title = `Add ticket to ${column.label}`;
      addButton.setAttribute("aria-label", `Add ticket to ${column.label}`);
      addButton.addEventListener("click", () => openQuickAdd(column.id, addButton));
      header.append(status, titleBlock, count, addButton);

      const cardList = document.createElement("div");
      cardList.className = "card-list";
      cardList.dataset.column = column.id;
      bindDropZone(cardList, column);

      let visibleCount = 0;
      column.cards.forEach((card) => {
        const visible = cardMatches(card, query, area, assignee, priority);
        const cardElement = createCardElement(card);
        if (!visible) {
          cardElement.classList.add("is-filtered-out");
          cardElement.querySelector(".kanban-card")?.classList.add("is-filtered-out");
        } else {
          visibleCount += 1;
          visibleTotal += 1;
        }
        cardList.append(cardElement);
      });

      if (column.cards.length === 0 && state.quickAdd?.columnId !== column.id
          && (boardQuickAddPending?.cancelled || boardQuickAddPending?.columnId !== column.id)) {
        cardList.append(createEmptyColumn(column));
      } else if (visibleCount === 0) {
        if (column.cards.length > 0) {
          const empty = document.createElement("div");
          empty.className = "empty-column";
          const copy = document.createElement("div");
          const strong = document.createElement("strong");
          strong.textContent = "No matching tickets";
          copy.append(strong, document.createTextNode("Adjust the search or filters."));
          empty.append(copy);
          cardList.append(empty);
        }
      }
      if (state.quickAdd?.columnId === column.id && state.quickAddNode) cardList.append(state.quickAddNode);
      if (oldScroll.has(column.id)) cardList.scrollTop = oldScroll.get(column.id);

      columnElement.append(header, cardList);
      elements.kanbanBoard.append(columnElement);
      elements.mobileColumnTabs.append(createMobileColumnTab(column));
    });

    updateDraftHint();
    updateStats();
    renderFilterSummary(board.columns.reduce((sum, column) => sum + column.cards.length, 0), visibleTotal);
    layoutBoardMembers();
    if (scroll > 0 && elements.boardCanvas.scrollWidth > elements.boardCanvas.clientWidth) {
      elements.boardCanvas.scrollLeft = scroll;
    } else {
      revealMobileColumn({ instant: true });
    }
    if (animate && oldCards.size && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const after = captureCardPositions();
      const moves = [];
      for (const [id, before] of oldCards) {
        const next = after.get(id);
        if (!next || (!before.visible && !next.visible)
          || Math.abs(before.left - next.left) + Math.abs(before.top - next.top) < 2) continue;
        moves.push([next.card, before, next]);
      }
      for (const [card, before, next] of moves) card.animate(
        [{ transform: `translate(${before.left - next.left}px, ${before.top - next.top}px)` }, { transform: "none" }],
        { duration: 240, easing: "cubic-bezier(.2,.8,.2,1)" },
      );
    }
    if (state.currentView === "analytics") {
      if (state.analyticsDetails) renderAnalytics();
      else {
        if (!state.analyticsDetails) renderAnalyticsOverview();
        renderAnalyticsMode();
      }
    }
    restoreBoardInputFocus(focusedInput);
    if (focusedCard && document.activeElement === document.body) findVisibleCard(focusedCard)?.focus({ preventScroll: true });
    ticketPanel.sync();
    renderTicketDiagrams();
    renderDiagramTray();
    if (!cardPreviewObserver && window.ResizeObserver) {
      cardPreviewObserver = new window.ResizeObserver(() => positionCardPreviews());
      cardPreviewObserver.observe(elements.kanbanBoard);
    }
    scheduleCardPreviews();
  }

  function flushBoardRender() {
    if (state.draggedCardId || boardPress.held()) return;
    if (externalNoticePending) {
      externalNoticePending = false;
      renderExternalNotice();
    }
    if (boardRenderPending) {
      const options = boardRenderPending;
      boardRenderPending = null;
      renderBoard(options);
    }
  }

  function captureCardPositions() {
    const positions = new Map();
    const canvas = elements.boardCanvas.getBoundingClientRect();
    const lists = new Map([...elements.kanbanBoard.querySelectorAll(".card-list")]
      .map((list) => [list, list.getBoundingClientRect()]));
    for (const card of elements.kanbanBoard.querySelectorAll(".kanban-card[data-card-id]:not(.is-filtered-out)")) {
      const rect = card.getBoundingClientRect();
      const list = lists.get(card.closest(".card-list"));
      const visible = Boolean(list?.width && list.height && rect.width && rect.height
        && rect.bottom > Math.max(0, list.top, canvas.top) && rect.top < Math.min(window.innerHeight, list.bottom, canvas.bottom)
        && rect.right > Math.max(0, list.left, canvas.left) && rect.left < Math.min(window.innerWidth, list.right, canvas.right));
      positions.set(card.dataset.cardId, { card, left: rect.left, top: rect.top, visible });
    }
    return positions;
  }

  function scheduleCardPreviews() {
    if (!cardPreviewFrame) cardPreviewFrame = window.requestAnimationFrame(() => {
      cardPreviewFrame = 0;
      positionCardPreviews();
    });
  }

  function positionCardPreviews(host = elements.kanbanBoard) {
    const positions = [];
    if (!host) return;
    for (const shell of host.querySelectorAll(".kanban-card-shell:has(.card-linked-preview)")) {
      const space = shell.querySelector(".card-linked-space");
      const action = shell.querySelector(".card-linked-preview");
      if (space?.getClientRects().length) {
        const top = space.getBoundingClientRect().top - shell.getBoundingClientRect().top;
        positions.push([action, `${top}px`]);
        const art = shell.querySelector(".card-demo-picture");
        if (art) positions.push([art, `${top}px`]);
      }
    }
    for (const [node, top] of positions) if (node.style.top !== top) node.style.top = top;
  }

  function captureBoardInputFocus() {
    const input = document.activeElement;
    if (!(input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement)) return null;
    const column = input.closest(".kanban-column")?.dataset.column;
    if (input.matches(".column-header-edit") && column) {
      return { input, column, start: input.selectionStart, end: input.selectionEnd, direction: input.selectionDirection };
    }
    if (input.closest("#quickAddComposer")) {
      return { input, start: input.selectionStart, end: input.selectionEnd, direction: input.selectionDirection };
    }
    return null;
  }

  function restoreBoardInputFocus(focus) {
    if (!focus) return;
    const input = focus.column
      ? elements.kanbanBoard.querySelector(`.kanban-column[data-column="${focus.column}"] .column-header-edit`)
      : focus.input.isConnected ? focus.input : null;
    if (!input) return;
    input.focus({ preventScroll: true });
    input.setSelectionRange(focus.start, focus.end, focus.direction);
    if (!focus.column) input.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  function createBoardIcon(symbol, className = "board-icon") {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", className);
    svg.setAttribute("aria-hidden", "true");
    const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
    use.setAttribute("href", `#${symbol}`);
    svg.append(use);
    return svg;
  }

  function openQuickAdd(columnId = firstColumnId(), opener = document.activeElement, { focus = true } = {}) {
    if (boardSwitch && !boardSwitch.preview) return;
    if (guardDirectoryAccess()) return;
    if (!state.board || boardSwitch?.preview) {
      if (!(state.directoryOpening ? currentColumns() : displayBoard()?.columns || []).some((column) => column.id === columnId)) return;
      if (elements.cardDialog.open && !ticketPanel.flush({ focus: true })) return;
      if (standalone && !boardOpening) {
        void startNewBoard({ columnId, focus, opener });
        return;
      }
      if (standalone || state.diagramWorkspace) {
        const initialize = !standalone && !boardQuickAddPending;
        boardQuickAddPending = { columnId, focus, opener };
        renderBoard({ animate: false });
        if (initialize) vscode.postMessage({ type: "initializeDiagramBoard" });
      } else return;
      if (!displayBoard()) return;
    }
    if (!displayBoard().columns.some((column) => column.id === columnId)) return;
    if (elements.cardDialog.open && !ticketPanel.flush({ focus: true })) return;
    if (state.quickAdd?.columnId === columnId && state.quickAddNode?.isConnected) {
      selectMobileColumn(columnId);
      if (focus) state.quickAddNode.querySelector("textarea").focus();
      return;
    }
    if (state.quickAdd && state.quickAddNode) {
      state.quickAdd.columnId = columnId;
      state.quickAddNode.dataset.column = columnId;
      state.quickAddOpener = opener instanceof HTMLElement ? opener : null;
      const list = elements.kanbanBoard.querySelector(`.card-list[data-column="${columnId}"]`);
      if (list) list.insertBefore(state.quickAddNode, elements.draftHint.parentElement === list ? elements.draftHint : null);
      list?.querySelector(".draft-first-ticket")?.remove();
      list?.querySelector(".empty-column")?.remove();
      if (focus) state.quickAddNode.querySelector("textarea").focus();
      selectMobileColumn(columnId);
      renderBoard({ animate: false });
      return;
    }
    const composer = document.createElement("form");
    composer.className = "quick-add";
    composer.id = "quickAddComposer";
    composer.setAttribute("aria-label", "New ticket");
    composer.dataset.column = columnId;
    const title = document.createElement("textarea");
    title.rows = 2;
    title.maxLength = 500;
    title.placeholder = "What needs doing?";
    title.setAttribute("aria-label", "Ticket title");
    title.required = true;
    const hint = document.createElement("span");
    hint.className = "quick-add-hint";
    hint.id = "quickAddHint";
    hint.textContent = "Enter to add · Shift+Enter for a new line";
    title.setAttribute("aria-describedby", hint.id);
    const actions = document.createElement("div");
    actions.className = "quick-add-actions";
    const add = document.createElement("button");
    add.type = "submit";
    add.className = "primary-button";
    add.textContent = "Add";
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "secondary-button";
    cancel.textContent = "Cancel";
    actions.append(add, cancel);
    composer.append(title, hint, actions);
    state.quickAdd = { columnId, title: "" };
    state.quickAddNode = composer;
    state.quickAddOpener = opener instanceof HTMLElement ? opener : null;
    title.addEventListener("input", () => {
      state.quickAdd.title = title.value;
      state.quickAdd.submit = false;
      title.setCustomValidity("");
      hint.textContent = "Enter to add · Shift+Enter for a new line";
    });
    title.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        if (!event.repeat) submitQuickAdd();
      } else if (event.key === "Escape") {
        event.preventDefault();
        closeQuickAdd({ restoreFocus: true });
      }
    });
    composer.addEventListener("submit", (event) => {
      event.preventDefault();
      submitQuickAdd();
    });
    cancel.addEventListener("click", () => closeQuickAdd({ restoreFocus: true }));
    const list = elements.kanbanBoard.querySelector(`.card-list[data-column="${columnId}"]`);
    list?.querySelector(".draft-first-ticket")?.remove();
    list?.querySelector(".empty-column")?.remove();
    if (list) list.insertBefore(composer, elements.draftHint.parentElement === list ? elements.draftHint : null);
    selectMobileColumn(columnId);
    if (focus) title.focus({ preventScroll: true });
  }

  function submitQuickAdd() {
    if (!state.quickAdd || !state.quickAddNode || boardSwitch && !boardSwitch.preview) return;
    const title = state.quickAddNode.querySelector("textarea");
    const hint = state.quickAddNode.querySelector("#quickAddHint");
    if (!title.value.trim()) {
      title.setCustomValidity("Ticket title is required.");
      hint.textContent = title.validationMessage;
      title.reportValidity();
      return;
    }
    if (!state.board || boardSwitch?.preview) {
      state.quickAdd.submit = true;
      return;
    }
    const [first, ...lines] = title.value.replace(/\r\n|[\r\n\u2028\u2029]/g, "\n").split("\n");
    const values = {
      title: model.normalizeText(first, "title"),
      area: state.config.entities[0]?.id || "meta",
      columnId: state.quickAdd.columnId,
      priority: "P2",
      detailValues: { description: model.normalizeText(lines.join("\n"), "description"), assignee: "" },
    };
    try {
      validateCardForm(values);
      if (values.title.length > model.MAX_TITLE_LENGTH) {
        title.setCustomValidity(`Ticket titles can contain at most ${model.MAX_TITLE_LENGTH} characters. Shorten it to save.`);
        hint.textContent = title.validationMessage;
        title.reportValidity();
        return;
      }
      const id = addNewCard(values);
      model.validateBoard(state.board);
      markDirty("board");
      state.quickAdd.title = "";
      state.quickAdd.submit = false;
      title.value = "";
      title.setCustomValidity("");
      renderBoard();
      populateAreaFilter();
      title.focus({ preventScroll: true });
      elements.boardAnnouncer.textContent = `${id} added.`;
    } catch (error) {
      if (error.message === "Ticket title is required.") {
        title.setCustomValidity(error.message);
        hint.textContent = error.message;
        title.reportValidity();
      } else showError(error);
    }
  }

  function closeQuickAdd({ restoreFocus = false, keepPending = false } = {}) {
    if (!state.quickAdd) return;
    const column = state.quickAdd.columnId;
    const opener = state.quickAddOpener;
    if (restoreFocus && !keepPending && boardQuickAddPending?.columnId === column) {
      if (state.quickAdd.submit && state.quickAdd.title.trim()) {
        boardQuickAddPending.title = state.quickAdd.title;
        boardQuickAddPending.submit = true;
        boardQuickAddPending.focus = false;
      } else boardQuickAddPending.cancelled = true;
    }
    state.quickAdd = null;
    state.quickAddNode?.remove();
    state.quickAddNode = null;
    state.quickAddOpener = null;
    if (displayBoard()?.columns.every((item) => item.cards.length === 0)) {
      renderBoard({ animate: false });
    }
    if (restoreFocus) {
      const target = opener?.isConnected && opener.getClientRects().length ? opener
        : elements.kanbanBoard.querySelector(`.kanban-column[data-column="${column}"] .column-add-button`);
      target?.focus({ preventScroll: true });
    }
  }

  function startColumnHeaderEdit(columnId) {
    if (boardSwitch) return;
    const column = state.board?.columns.find((item) => item.id === columnId);
    if (!column) {
      showError(new Error("Could not find the selected board column. Reload the board and try again."));
      return;
    }

    state.editingColumnId = columnId;
    state.editingColumnValue = column.label;
    state.editingColumnError = "";
    clearColumnHeaderValidation();
    renderBoard();
    const input = document.querySelector(
      `.kanban-column[data-column="${columnId}"] .column-header-edit`,
    );
    input?.focus();
    input?.select();
  }

  function updateColumnHeaderEdit(input, columnId) {
    if (state.editingColumnId !== columnId) {
      return;
    }
    state.editingColumnValue = input.value;
    const error = columnHeaderValidationError(columnId, input.value);
    state.editingColumnError = error;
    input.setAttribute("aria-invalid", String(Boolean(error)));
    if (error) {
      showColumnHeaderValidation(error);
    } else {
      clearColumnHeaderValidation();
    }
  }

  function columnHeaderValidationError(columnId, value) {
    const candidate = {
      ...state.config,
      columns: state.config.columns.map((column) => (
        column.id === columnId ? { ...column, name: model.normalizeText(value) } : column
      )),
    };
    try {
      model.validateConfig(candidate);
      return "";
    } catch (error) {
      return error.message || String(error);
    }
  }

  function commitColumnHeaderEdit(input, columnId, { restoreFocus = false } = {}) {
    if (state.editingColumnId !== columnId) {
      return true;
    }
    const column = state.config.columns.find((item) => item.id === columnId);
    if (!column) {
      cancelColumnHeaderEdit(columnId);
      showError(new Error("Could not find the selected board column. Reload the board and try again."));
      return false;
    }

    const nextName = model.normalizeText(input.value);
    const error = columnHeaderValidationError(columnId, nextName);
    if (error) {
      state.editingColumnValue = input.value;
      state.editingColumnError = error;
      input.setAttribute("aria-invalid", "true");
      showColumnHeaderValidation(error);
      showError(new Error(error));
      return false;
    }

    state.editingColumnValue = nextName;
    input.value = nextName;
    if (nextName === column.name) {
      finishColumnHeaderEdit(columnId, restoreFocus);
      return true;
    }

    const nextConfig = {
      ...state.config,
      columns: state.config.columns.map((item) => (
        item.id === columnId ? { ...item, name: nextName } : item
      )),
    };
    let nextBoard;
    try {
      nextBoard = model.reconfigureColumns(state.board, nextConfig.columns);
    } catch (error) {
      state.editingColumnError = error.message || String(error);
      input.setAttribute("aria-invalid", "true");
      showColumnHeaderValidation(state.editingColumnError);
      showError(error);
      return false;
    }

    state.config = nextConfig;
    state.board = nextBoard;
    state.editingColumnId = null;
    state.editingColumnValue = "";
    state.editingColumnError = "";
    clearColumnHeaderValidation();
    markDirty("board");
    markDirty("config");
    renderAll();
    if (restoreFocus) {
      focusColumnHeaderButton(columnId);
    }
    resumeExternalRefresh();
    return true;
  }

  function cancelColumnHeaderEdit(columnId) {
    if (state.editingColumnId !== columnId) {
      return;
    }
    finishColumnHeaderEdit(columnId, true);
  }

  function finishColumnHeaderEdit(columnId, restoreFocus) {
    state.editingColumnId = null;
    state.editingColumnValue = "";
    state.editingColumnError = "";
    clearColumnHeaderValidation();
    renderBoard();
    if (restoreFocus) {
      focusColumnHeaderButton(columnId);
    }
    resumeExternalRefresh();
  }

  function focusColumnHeaderButton(columnId) {
    document.querySelector(
      `.kanban-column[data-column="${columnId}"] .column-title-edit`,
    )?.focus();
  }

  function showColumnHeaderValidation(message) {
    elements.columnEditValidationMessage.textContent = message;
    elements.columnEditValidationMessage.hidden = false;
  }

  function clearColumnHeaderValidation() {
    elements.columnEditValidationMessage.textContent = "";
    elements.columnEditValidationMessage.hidden = true;
  }

  function createCardElement(card, overview = false, demo = null) {
    const entity = demo?.config.entities.find((item) => item.id === card.area) || getEntity(card.area);
    const person = card.detailValues.assignee ? demo?.config.people.find((item) => item.id === card.detailValues.assignee) || getPerson(card.detailValues.assignee) : null;
    const button = document.createElement("button");
    button.type = "button";
    button.className = overview ? "overview-card" : "kanban-card";
    button.classList.toggle("is-complete", card.checked || card.columnId === "done");
    button.classList.toggle("is-open", !demo && Boolean(elements.cardDialog.open && state.editingCardId === card.id));
    button.draggable = !overview;
    if (overview) button.dataset.overviewCardId = card.id;
    else if (demo) button.dataset.demoCardId = card.id;
    else button.dataset.cardId = card.id;
    if (!demo) {
      button.setAttribute("aria-haspopup", "dialog");
      button.setAttribute("aria-controls", "cardDialog");
      button.setAttribute("aria-expanded", String(elements.cardDialog.open && state.editingCardId === card.id));
    }
    button.style.setProperty("--entity-color", sampleColor(entity.color, entity.id, Boolean(demo)));
    if (demo || sampleActive()) {
      const fill = sample.labelFill(entity.color, entity.id);
      if (fill) button.style.setProperty("--entity-fill", fill);
    }

    const topline = document.createElement("div");
    topline.className = "card-topline";
    const entityLabel = document.createElement("span");
    entityLabel.className = "card-entity";
    entityLabel.title = entity.name;
    const swatch = document.createElement("span");
    swatch.className = "entity-swatch";
    const entityName = document.createElement("span");
    entityName.textContent = entity.name;
    entityLabel.append(swatch, entityName);
    const id = document.createElement("span");
    id.className = "card-id";
    id.textContent = card.id;
    if (demo) topline.append(id, " ", entityLabel);
    else topline.append(entityLabel, " ", id);

    const title = document.createElement("h3");
    title.textContent = card.title;
    button.append(topline, " ", title);

    if (card.detailValues.description) {
      const description = document.createElement("p");
      description.className = "card-description";
      description.textContent = card.detailValues.description;
      button.append(" ", description);
    }

    const footer = document.createElement("div");
    footer.className = "card-footer";
    const priority = document.createElement("span");
    priority.className = "card-priority";
    priority.dataset.priority = card.priority;
    const bars = document.createElement("span");
    bars.className = "priority-bars";
    bars.setAttribute("aria-hidden", "true");
    for (let index = 0; index < 4; index += 1) {
      const bar = document.createElement("i");
      bar.classList.toggle("on", index < 5 - Number(card.priority.slice(1)));
      bars.append(bar);
    }
    const priorityLabel = document.createElement("span");
    priorityLabel.textContent = card.priority;
    priority.append(bars, priorityLabel);
    footer.append(priority);
    const assignee = document.createElement("span");
    assignee.className = "card-assignee";
    if (person) {
      const avatar = document.createElement("span");
      avatar.className = "person-avatar";
      paintPersonAvatar(avatar, person, Boolean(demo));
      const name = document.createElement("span");
      name.className = "person-name";
      const short = document.createElement("span");
      short.className = "person-short-name";
      short.textContent = person.name.split(/\s+/)[0];
      const full = document.createElement("span");
      full.className = "visually-hidden";
      full.textContent = person.name;
      name.append(short, " ", full);
      name.title = person.name;
      assignee.title = person.name;
      assignee.append(avatar, name);
    } else {
      assignee.textContent = "No one yet";
    }
    footer.append(" ", assignee);
    const customDetailCount = card.rawDetailLines.filter((line) => {
      const match = line.match(/^\s{4}- \*\*([^*]+):\*\*/);
      return match && !["description", "assignee", "diagram picture"].includes(match[1].trim().toLowerCase());
    }).length;
    if (customDetailCount > 0) {
      const custom = document.createElement("span");
      custom.className = "card-custom-detail";
      custom.textContent = `${customDetailCount} custom`;
      custom.title = `${customDetailCount} custom detail ${customDetailCount === 1 ? "field is" : "fields are"} preserved in Markdown but not editable here.`;
      footer.append(" ", custom);
    }
    button.append(" ", footer);
    button.setAttribute("aria-label", [
      ...(demo ? [card.id, entity.name] : [entity.name, card.id]), card.title, card.detailValues.description, card.priority,
      person?.name || "No one yet", customDetailCount ? `${customDetailCount} custom` : "",
    ].filter(Boolean).join(", "));

    if (demo) {
      button.addEventListener("click", () => demo.select(card.id));
      button.addEventListener("keydown", (event) => {
        if (event.altKey && ["ArrowLeft", "ArrowRight"].includes(event.key)) {
          event.preventDefault();
          demo.move(card.id, event.key === "ArrowRight" ? 1 : -1);
        }
      });
      button.addEventListener("dragstart", (event) => demo.drag(card.id, event));
      button.addEventListener("dragend", () => button.classList.remove("is-dragging"));
      return refreshCardDiagram(card, button, demo);
    }

    button.addEventListener("pointerdown", () => {
      if (!state.draggedCardId) state.suppressCardClick = null;
    });
    button.addEventListener("click", (event) => {
      const trailingDragClick = event.detail > 0 && state.suppressCardClick === card.id;
      state.suppressCardClick = null;
      if (!trailingDragClick) openCardDialog(card.id, card.columnId);
    });
    if (overview) return button;
    button.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      openCardActionMenu(card, button, { x: event.clientX, y: event.clientY });
    });
    button.addEventListener("keydown", (event) => {
      if (["Enter", " ", "ContextMenu"].includes(event.key)) state.suppressCardClick = null;
      if (event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey)) {
        event.preventDefault();
        openCardActionMenu(card, button);
      }
    });
    button.addEventListener("dragstart", (event) => {
      draggedDiagram = null;
      if (state.draggedCardId) finishCardDrag();
      closeCardActionMenu();
      clearDropFeedback();
      state.draggedCardId = card.id;
      state.suppressCardClick = card.id;
      button.classList.add("is-dragging");
      if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", card.id);
      }
    });
    button.addEventListener("dragend", finishCardDrag);

    return refreshCardDiagram(card, button);
  }

  function refreshCardDiagram(card, button, demo = null) {
    const links = demo ? demo.links(card.id) : diagramLinks.linked(card.id);
    const done = card.checked || card.columnId === "done";
    const showPicture = !done && card.detailValues.diagramPicture !== "off";
    let shell = button.parentElement?.classList.contains("kanban-card-shell") ? button.parentElement : null;
    let space = button.querySelector(".card-linked-space");
    if (links.length && showPicture) {
      if (!space) {
        space = document.createElement("div");
        space.className = "card-linked-space";
        space.setAttribute("aria-hidden", "true");
        button.querySelector("h3").after(space);
      }
    } else space?.remove();
    if (!links.length) {
      if (shell) {
        const focused = shell.contains(document.activeElement);
        if (demo) shell.querySelector(".card-demo-picture")?.remove();
        shell.replaceWith(button);
        if (focused) button.focus({ preventScroll: true });
      }
      return button;
    }
    if (!shell) {
      const focused = document.activeElement === button;
      shell = document.createElement("article");
      shell.className = "kanban-card-shell";
      if (button.parentElement) button.replaceWith(shell);
      shell.append(button);
      if (focused) button.focus({ preventScroll: true });
    }
    shell.classList.toggle("is-filtered-out", button.classList.contains("is-filtered-out"));
    const signature = `${links[0].fileId}:${links[0].title}:${links.length}:${showPicture}:${done}`;
    const old = shell.querySelector(".card-linked-action");
    if (old?.dataset.diagramSignature === signature) return shell;
    if (demo) shell.querySelector(".card-demo-picture")?.remove();
    const focused = document.activeElement === old;
    const action = document.createElement("a");
    action.className = `card-linked-action${showPicture ? " card-linked-preview" : done ? " card-linked-done" : ""}`;
    action.href = demo ? navigation.locationFor(`sample/diagram/${links[0].id}`)?.href || "#flow"
      : sampleActive() && links[0].id === sample.diagramId ? navigation.locationFor("flow")?.href || "#flow" : "#diagrams";
    if (!demo) action.dataset.linkedTicket = card.id;
    action.dataset.diagramSignature = signature;
    if (!demo && sampleActive()) action.dataset.sampleLink = card.id;
    if (!showPicture) action.setAttribute("aria-label", `Linked diagrams for ${card.id}`);
    if (!showPicture) {
      action.append(createBoardIcon("board-diagram"));
      const label = document.createElement("span");
      label.textContent = "Linked diagrams";
      if (done) label.className = "visually-hidden";
      action.append(label);
    }
    action.addEventListener("click", (event) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
      event.preventDefault();
      if (demo) demo.open(links[0]);
      else openLinkedDiagram(links[0], card.id);
    });
    if (old) old.replaceWith(action);
    else shell.append(action);
    if (showPicture) picture(action, { ...links[0], extra: links.length - 1 }, { caption: true, demo, artHost: demo ? shell : action });
    if (focused) action.focus({ preventScroll: true });
    return shell;
  }

  function finishCardDrag() {
    const wasDragging = Boolean(state.draggedCardId);
    if (wasDragging) {
      state.draggedCardId = null;
      document.querySelectorAll(".kanban-card.is-dragging").forEach((card) => card.classList.remove("is-dragging"));
    }
    clearDropFeedback();
    if (wasDragging) {
      window.setTimeout(resumeExternalRefresh, 0);
      if (boardRenderPending || externalNoticePending) window.requestAnimationFrame(flushBoardRender);
    }
  }

  function avatarTextColor(color) {
    const luminance = colorLuminance(color);
    // The black/white crossover keeps initials at least 4.5:1 on any configured color.
    return luminance > 0.179 ? "#000" : "#fff";
  }

  function colorLuminance(color) {
    const [red, green, blue] = [1, 3, 5]
      .map((index) => parseInt(color.slice(index, index + 2), 16) / 255)
      .map((channel) => channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  }

  function openCardActionMenu(card, trigger, pointer = null) {
    closeCardActionMenu();
    state.actionMenuCardId = card.id;
    state.actionMenuTrigger = trigger;
    trigger.setAttribute("aria-expanded", "true");
    trigger.setAttribute("aria-haspopup", "menu");
    trigger.setAttribute("aria-controls", "cardActionMenu");
    populateCardActionMenuContext(card);
    elements.cardActionMenu.hidden = false;
    positionCardActionMenu(trigger, pointer);
    elements.editCardActionButton.focus();
  }

  function closeCardActionMenu({ restoreFocus = false } = {}) {
    const trigger = state.actionMenuTrigger;
    if (trigger?.isConnected) {
      trigger.setAttribute("aria-expanded", String(elements.cardDialog.open && state.editingCardId === trigger.dataset.cardId));
      trigger.setAttribute("aria-haspopup", "dialog");
      trigger.setAttribute("aria-controls", "cardDialog");
    }
    state.actionMenuCardId = null;
    state.actionMenuTrigger = null;
    const wasOpen = !elements.cardActionMenu.hidden;
    elements.cardActionMenu.hidden = true;
    if (restoreFocus && trigger?.isConnected) {
      trigger.focus();
    }
    // A menu action may open a dialog next, so check for a deferred refresh
    // only after that action has run.
    if (wasOpen) window.setTimeout(resumeExternalRefresh, 0);
  }

  function populateCardActionMenuContext(card) {
    const entity = getEntity(card.area);
    const person = card.detailValues.assignee ? getPerson(card.detailValues.assignee) : null;
    const found = model.findCard(state.board, card.id);
    const atTop = !found || found.cardIndex === 0;
    const atBottom = !found || found.cardIndex === found.column.cards.length - 1;
    elements.moveCardTopActionButton.disabled = atTop;
    elements.moveCardTopActionButton.setAttribute("aria-disabled", String(atTop));
    elements.moveCardBottomActionButton.disabled = atBottom;
    elements.moveCardBottomActionButton.setAttribute("aria-disabled", String(atBottom));
    const unlinkedSample = sampleActive() && !diagramLinks.linked(card.id).length;
    elements.diagramCardActionButton.disabled = unlinkedSample;
    elements.diagramCardActionButton.setAttribute("aria-disabled", String(unlinkedSample));
    elements.cardActionMenu.style.setProperty("--menu-entity-color", sampleColor(entity.color, entity.id));
    elements.cardActionMenu.style.setProperty("--menu-person-color", person ? avatarFill(person.color, person.id) : "");
    elements.cardActionMenu.style.setProperty("--menu-person-ink", person ? "var(--avatar-ink)" : "");
    elements.cardActionMenu.setAttribute("aria-label", `Actions for ${card.id}: ${card.title}`);
    elements.cardActionMenuCardId.textContent = card.id;
    elements.cardActionMenuCardTitle.textContent = card.title;
    elements.cardActionMenuEntityName.textContent = entity.name;
    elements.cardActionMenuEntitySwatch.style.background = sampleColor(entity.color, entity.id);
    elements.cardActionMenuAssignee.hidden = !person;
    if (person) {
      paintPersonAvatar(elements.cardActionMenuAvatar, person);
      elements.cardActionMenuAvatar.textContent = initials(person.name);
      elements.cardActionMenuAvatar.style.background = avatarFill(person.color, person.id);
      elements.cardActionMenuAssigneeName.textContent = person.name;
    }
  }

  function positionCardActionMenu(trigger, pointer) {
    const menu = elements.cardActionMenu;
    const { left, top } = menuPosition.calculateContextMenuPosition({
      pointer,
      triggerBounds: trigger.getBoundingClientRect(),
      menuBounds: menu.getBoundingClientRect(),
      viewport: { width: window.innerWidth, height: window.innerHeight },
    });
    menu.style.left = `${Math.floor(left)}px`;
    menu.style.top = `${Math.floor(top)}px`;
  }

  function dismissCardActionMenuOnOutsideClick(event) {
    if (elements.cardActionMenu.hidden || !(event.target instanceof Node)) {
      return;
    }
    if (!elements.cardActionMenu.contains(event.target) && !state.actionMenuTrigger?.contains(event.target)) {
      closeCardActionMenu();
    }
  }

  function handleCardActionMenuScroll(event) {
    if (elements.cardActionMenu.hidden) return;
    const trigger = state.actionMenuTrigger;
    const list = trigger?.closest(".card-list");
    if (!trigger?.isConnected || !(event.target instanceof Node) || !event.target.contains(trigger)) {
      closeCardActionMenu();
      return;
    }
    const bounds = trigger.getBoundingClientRect();
    const listBounds = list?.getBoundingClientRect();
    // Revealing a ticket in a long column can queue a scroll event just before its menu opens.
    if (bounds.bottom <= Math.max(12, listBounds?.top ?? 0)
        || bounds.top >= Math.min(window.innerHeight - 12, listBounds?.bottom ?? window.innerHeight)) {
      closeCardActionMenu();
    }
  }

  function handleCardActionMenuKeydown(event) {
    const actions = [
      elements.editCardActionButton,
      elements.duplicateCardActionButton,
      elements.moveCardTopActionButton,
      elements.moveCardBottomActionButton,
      elements.diagramCardActionButton,
      elements.deleteCardActionButton,
    ].filter((button) => !button.disabled);
    const current = actions.indexOf(document.activeElement);
    if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      actions[event.key === "Home" ? 0 : actions.length - 1].focus();
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const direction = event.key === "ArrowDown" ? 1 : -1;
      const next = current === -1 ? (direction === 1 ? 0 : actions.length - 1)
        : (current + direction + actions.length) % actions.length;
      actions[next].focus();
    }
  }

  function editCardFromActionMenu() {
    const cardId = state.actionMenuCardId;
    closeCardActionMenu();
    if (cardId) {
      openCardDialog(cardId);
    }
  }

  function duplicateCardFromActionMenu() {
    const sourceCardId = state.actionMenuCardId;
    closeCardActionMenu();
    duplicateTicket(sourceCardId);
  }

  function duplicateTicket(sourceCardId) {
    if (!sourceCardId) {
      showError(new Error("Choose a ticket to duplicate."));
      return;
    }

    try {
      const duplicate = model.duplicateCard(state.board, sourceCardId, state.historyEvents);
      state.duplicateSources[duplicate.id] = sourceCardId;
      markDirty("board");
      renderBoard();
      populateAreaFilter();
      openCardDialog(duplicate.id);
      elements.cardTitle.focus();
      elements.cardTitle.select();
      showToast(`${duplicate.id} duplicated.`, "success");
    } catch (error) {
      showError(error);
    }
  }

  function moveCardFromActionMenu(position) {
    const cardId = state.actionMenuCardId;
    closeCardActionMenu({ restoreFocus: true });
    moveTicketToPosition(cardId, position, { focus: true });
  }

  function moveTicketToPosition(cardId, position, { focus = false } = {}) {
    if (!cardId) return;
    const found = model.findCard(state.board, cardId);
    if (!found) {
      showError(new Error(`Could not find ${cardId}. Reload the board and try again.`));
      return;
    }
    const targetIndex = position === "top" ? 0 : found.column.cards.length;
    if (position === "top" ? found.cardIndex === 0 : found.cardIndex === found.column.cards.length - 1) return;
    try {
      if (moveTicket(cardId, found.column.id, targetIndex)) {
        focusCard(cardId, { focus });
        if (!focus) setStatus(`${cardId} moved to ${position}.`);
      }
    } catch (error) {
      showError(error);
    }
  }

  function focusCard(cardId, { focus = true } = {}) {
    const target = findVisibleCard(cardId);
    if (!target) {
      if (focus && state.currentView === "analytics") focusAnalyticsTarget();
      return;
    }
    const list = target.closest(".card-list");
    if (!list) {
      if (focus) target.focus();
      return;
    }
    if (focus) target.focus({ preventScroll: true });
    const shell = target.closest(".kanban-card-shell") || target;
    const style = getComputedStyle(list);
    const gap = Number.parseFloat(style.rowGap) || 0;
    let top = Number.parseFloat(style.paddingTop) || 0;
    for (const child of list.children) {
      if (!child.getClientRects().length) continue;
      if (child === shell) break;
      top += child.offsetHeight + gap;
    }
    if (top < list.scrollTop) list.scrollTop = top;
    else if (top + shell.offsetHeight > list.scrollTop + list.clientHeight) {
      list.scrollTop = top + shell.offsetHeight - list.clientHeight;
    }
    const column = list.closest(".kanban-column");
    if (column && window.innerWidth <= 760) selectMobileColumn(column.dataset.column);
    else if (column) {
      const canvas = elements.boardCanvas.getBoundingClientRect();
      const lane = column.getBoundingClientRect();
      const visibleRight = elements.cardDialog.open && window.innerWidth > 760 ? elements.cardDialog.getBoundingClientRect().left : canvas.right;
      if (lane.left < canvas.left) elements.boardCanvas.scrollLeft += lane.left - canvas.left;
      else if (lane.right > visibleRight) elements.boardCanvas.scrollLeft += lane.right - visibleRight;
    }
  }

  function focusAnalyticsTarget() {
    const target = state.analyticsDetails && !elements.analyticsDrilldownPanel.hidden ? elements.analyticsDrilldownTitle : elements.overviewCriticalTitle;
    const fallback = state.analyticsDetails && elements.analyticsTitle.getClientRects().length ? elements.analyticsTitle : elements.analyticsBackButton;
    (target.getClientRects().length ? target : fallback).focus({ preventScroll: true });
  }

  function findVisibleCard(cardId) {
    if (state.currentView === "analytics") {
      const target = state.analyticsDetails
        ? [...elements.analyticsDrilldown.querySelectorAll("[data-analytics-card-id]")].find((item) => item.dataset.analyticsCardId === cardId)
        : [...elements.overviewCritical.querySelectorAll("[data-overview-card-id]")].find((item) => item.dataset.overviewCardId === cardId);
      if (target?.getClientRects().length) return target;
    }
    return [...elements.kanbanBoard.querySelectorAll(".kanban-card")]
      .find((card) => card.dataset.cardId === cardId && card.getClientRects().length);
  }

  function deleteCardFromActionMenu() {
    const cardId = state.actionMenuCardId;
    const trigger = state.actionMenuTrigger;
    closeCardActionMenu();
    requestCardDeletion(cardId, trigger);
  }

  function createEmptyColumn(column) {
    const board = displayBoard();
    if (board.columns[0].id === column.id && board.columns.every((item) => item.cards.length === 0)
        && (state.quickAdd || boardQuickAddPending && !boardQuickAddPending.cancelled)) return document.createDocumentFragment();
    if (board.columns[0].id === column.id
        && board.columns.every((item) => item.cards.length === 0) && !boardHasFilters()) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "empty-column draft-first-ticket";
      button.textContent = "What needs doing?";
      button.addEventListener("click", () => openQuickAdd(column.id, button));
      return button;
    }
    const empty = document.createElement("div");
    empty.className = "empty-column";
    if (board.columns.every((item) => item.cards.length === 0) && !boardHasFilters()) {
      empty.textContent = EMPTY_COLUMN_COPY[column.id] || "No tickets yet";
      return empty;
    }
    if (boardHasFilters()) {
      empty.textContent = "No matching tickets";
      return empty;
    }
    const copy = document.createElement("div");
    const strong = document.createElement("strong");
    strong.textContent = `${column.label} is clear`;
    copy.append(strong, document.createTextNode("Add a ticket or move one here."));
    empty.append(copy);
    return empty;
  }

  function createMobileColumnTab(column) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "mobile-column-tab";
    button.dataset.column = column.id;
    button.style.setProperty("--column-color", columnColor(column.id, displayBoard().columns.indexOf(column)));
    button.setAttribute("aria-pressed", String(column.id === state.mobileColumn));
    button.setAttribute("aria-controls", `column-${column.id}`);
    button.setAttribute("aria-label", `${column.label}, ${column.cards.length} ${column.cards.length === 1 ? "ticket" : "tickets"}`);
    if (column.id === state.mobileColumn) {
      button.classList.add("is-active");
    }
    const label = document.createElement("span");
    label.className = "mobile-column-label";
    label.textContent = column.id === "blocked" && column.label === "Review / Blocked" ? "Review" : column.label;
    label.title = column.label;
    const count = document.createElement("span");
    count.className = "mobile-column-count";
    count.textContent = String(column.cards.length);
    button.append(label, count);
    button.addEventListener("click", () => {
      selectMobileColumn(column.id);
    });
    return button;
  }

  function selectMobileColumn(columnId, { force = false } = {}) {
    if (!displayBoard()?.columns.some((column) => column.id === columnId)) return;
    state.mobileColumn = columnId;
    elements.kanbanBoard.querySelectorAll(".kanban-column").forEach((column) => {
      column.classList.toggle("is-mobile-active", column.dataset.column === columnId);
    });
    elements.mobileColumnTabs.querySelectorAll(".mobile-column-tab").forEach((tab) => {
      const active = tab.dataset.column === columnId;
      tab.classList.toggle("is-active", active);
      tab.setAttribute("aria-pressed", String(active));
    });
    revealMobileColumn({ instant: true, force });
  }

  function clearMobileColumnIntent() {
    state.mobileColumnIntent = null;
  }

  function revealMobileColumn({ instant = false, force = false } = {}) {
    if (window.innerWidth > 760 && !force || !displayBoard() || elements.boardView.hidden) return;
    const lane = [...elements.kanbanBoard.querySelectorAll(".kanban-column")]
      .find((column) => column.dataset.column === state.mobileColumn);
    if (!lane) return;
    const left = lane.getBoundingClientRect().left - elements.kanbanBoard.getBoundingClientRect().left;
    const max = Math.max(0, elements.boardCanvas.scrollWidth - elements.boardCanvas.clientWidth);
    const target = Math.max(0, Math.min(left, max));
    state.mobileColumnIntent = { columnId: state.mobileColumn, left: target };
    if (Math.abs(elements.boardCanvas.scrollLeft - target) < 2) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    elements.boardCanvas.scrollTo({ left: target, behavior: instant || reduced ? "instant" : "smooth" });
  }

  function syncMobileColumnFromScroll() {
    if (window.innerWidth > 760 || !displayBoard() || elements.boardView.hidden) return;
    const lanes = [...elements.kanbanBoard.querySelectorAll(".kanban-column")];
    const canvas = elements.boardCanvas.getBoundingClientRect();
    const left = canvas.left + (Number.parseFloat(getComputedStyle(elements.boardCanvas).paddingLeft) || 0);
    const intent = state.mobileColumnIntent;
    if (intent?.columnId === state.mobileColumn && Math.abs(elements.boardCanvas.scrollLeft - intent.left) <= 8) {
      const lane = lanes.find((item) => item.dataset.column === intent.columnId)?.getBoundingClientRect();
      if (lane && Math.min(lane.right, canvas.right) - Math.max(lane.left, canvas.left) > 1) {
        return;
      }
    }
    if (intent) clearMobileColumnIntent();
    const closest = lanes.reduce((best, lane) => {
      const distance = Math.abs(lane.getBoundingClientRect().left - left);
      return !best || distance < best.distance ? { lane, distance } : best;
    }, null);
    if (closest && closest.lane.dataset.column !== state.mobileColumn) {
      state.mobileColumn = closest.lane.dataset.column;
      lanes.forEach((lane) => lane.classList.toggle("is-mobile-active", lane === closest.lane));
      elements.mobileColumnTabs.querySelectorAll(".mobile-column-tab").forEach((tab) => {
        const active = tab.dataset.column === state.mobileColumn;
        tab.classList.toggle("is-active", active);
        tab.setAttribute("aria-pressed", String(active));
        const tabs = elements.mobileColumnTabs.getBoundingClientRect();
        const bounds = tab.getBoundingClientRect();
        if (active && (bounds.left < tabs.left || bounds.right > tabs.right)) {
          tab.scrollIntoView({ block: "nearest", inline: "nearest" });
        }
      });
    }
  }

  function bindDropZone(cardList, column) {
    const over = (event) => {
      if (draggedDiagram || Array.from(event.dataTransfer?.types ?? []).includes("application/x-ledgerboard-diagram")) {
        event.preventDefault();
        event.dataTransfer.dropEffect = "link";
        const card = event.target.closest?.(".kanban-card-shell, .kanban-card");
        document.querySelectorAll(".is-diagram-drop-target").forEach((node) => node.classList.remove("is-diagram-drop-target"));
        card?.classList.add("is-diagram-drop-target");
        return;
      }
      if (!state.draggedCardId) {
        return;
      }
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
      updateDropFeedback(cardList, column, event.clientY);
    };
    cardList.addEventListener("dragenter", over);
    cardList.addEventListener("dragover", over);
    cardList.addEventListener("dragleave", (event) => {
      if (!(event.relatedTarget instanceof Node) || !cardList.contains(event.relatedTarget)) {
        cardList.querySelectorAll(".is-diagram-drop-target").forEach((node) => node.classList.remove("is-diagram-drop-target"));
      }
      if (!(event.relatedTarget instanceof Node) || !cardList.contains(event.relatedTarget)) {
        clearDropFeedback();
      }
    });
    cardList.addEventListener("drop", (event) => {
      const fileId = event.dataTransfer?.getData("application/x-ledgerboard-diagram") || draggedDiagram;
      if (fileId) {
        draggedDiagram = null;
        event.preventDefault();
        const card = event.target.closest?.(".kanban-card-shell, .kanban-card");
        const ticket = card?.querySelector(".kanban-card")?.dataset.cardId || card?.dataset.cardId;
        card?.classList.remove("is-diagram-drop-target");
        const file = diagramLinks.find(fileId);
        if (ticket && file) void changeDiagramLink(file, ticket, true);
        return;
      }
      if (!state.draggedCardId) return;
      event.preventDefault();
      const cardId = state.draggedCardId;
      const targetIndex = updateDropFeedback(cardList, column, event.clientY);
      finishCardDrag();
      try {
        moveTicket(cardId, column.id, targetIndex);
      } catch (error) {
        showError(error);
      }
    });
  }

  function moveTicket(cardId, columnId, targetIndex) {
    if (boardSwitch) return false;
    const source = model.findCard(state.board, cardId);
    if (!source) throw new Error("Card or target column was not found.");
    model.moveCard(state.board, cardId, columnId, targetIndex);
    const destination = model.findCard(state.board, cardId);
    clearDropFeedback();
    const changed = source.column.id !== destination.column.id || source.cardIndex !== destination.cardIndex;
    if (changed) {
      if (source.column.id === destination.column.id) state.reorderedCardIds.add(cardId);
      markDirty("board", { ticketMove: true });
    }
    renderBoard();
    return changed;
  }

  function updateDropFeedback(cardList, column, clientY, { stable = false } = {}) {
    const landing = Boolean(cardList.closest(".landing-columns"));
    const visibleCards = [...cardList.querySelectorAll(`${landing ? ".landing-card" : ".kanban-card"}:not(.is-filtered-out)`)];
    const targetCard = visibleCards.find(
      (card) => clientY < card.getBoundingClientRect().top + card.offsetHeight / 2,
    );
    const targetIndex = targetCard
      ? column.cards.findIndex((card) => card.id === (targetCard.dataset.cardId ?? targetCard.dataset.demoCardId))
      : column.cards.length;
    const columnElement = cardList.closest(landing ? ".landing-column" : ".kanban-column");
    const currentIndicator = cardList.querySelector(".drop-indicator");
    const hasCurrentFeedback = columnElement.classList.contains("is-drag-target")
      && (
        column.cards.length === 0
          ? cardList.querySelector(".empty-column")?.classList.contains("is-drop-target")
          : currentIndicator?.dataset.dropIndex === String(targetIndex)
      );
    if (hasCurrentFeedback) {
      return targetIndex;
    }

    clearDropFeedback(cardList.closest(".landing-columns") || document);
    columnElement.classList.add("is-drag-target");
    if (column.cards.length === 0) {
      cardList.querySelector(".empty-column")?.classList.add("is-drop-target");
      return targetIndex;
    }

    const indicator = document.createElement("div");
    indicator.className = "drop-indicator";
    indicator.dataset.dropIndex = String(targetIndex);
    indicator.setAttribute("aria-hidden", "true");
    const label = document.createElement("span");
    label.className = "drop-indicator-label";
    label.textContent = "Drop ticket here";
    indicator.append(label);
    cardList.insertBefore(indicator, targetCard?.closest(".kanban-card-shell") || targetCard || cardList.querySelector(".empty-column"));
    if (stable) {
      const top = cardList.getBoundingClientRect().top;
      const last = visibleCards.at(-1)?.getBoundingClientRect();
      const position = targetCard ? targetCard.getBoundingClientRect().top - 5 : last ? last.bottom + 5 : top;
      indicator.style.setProperty("--drop-top", `${position - top}px`);
    }
    return targetIndex;
  }

  function clearDropFeedback(host = document) {
    host.querySelectorAll(host === document || !host.classList?.contains("landing-columns") ? ".kanban-column" : ".landing-column")
      .forEach((column) => column.classList.remove("is-drag-target"));
    host.querySelectorAll(".drop-indicator").forEach((indicator) => indicator.remove());
    host.querySelectorAll(".empty-column").forEach((emptyColumn) => emptyColumn.classList.remove("is-drop-target"));
  }

  function cardMatches(card, query, area, assignee, priority) {
    if (state.ticketColumnFilter && card.columnId !== state.ticketColumnFilter) return false;
    if (state.ticketOpenFilter && card.checked) return false;
    if (area && card.area !== area) {
      return false;
    }
    if (assignee === "__unassigned__" && card.detailValues.assignee) {
      return false;
    }
    if (assignee && assignee !== "__unassigned__" && card.detailValues.assignee !== assignee) {
      return false;
    }
    if (priority && card.priority !== priority) {
      return false;
    }
    if (!query) {
      return true;
    }
    const haystack = [
      card.id, card.title, card.area, card.priority,
      card.detailValues.assignee ? getPerson(card.detailValues.assignee).name : "",
      ...Object.values(card.detailValues),
    ].join(" ").toLowerCase();
    return haystack.includes(query);
  }

  function updateStats() {
    const board = displayBoard();
    if (!board) {
      elements.activeCount.textContent = "0";
      elements.blockedCount.textContent = "0";
      elements.doingCount.textContent = "0";
      return;
    }
    const active = board.columns
      .filter((column) => column.id !== "done")
      .reduce((sum, column) => sum + column.cards.length, 0);
    const blocked = board.columns.find((column) => column.id === "blocked")?.cards.length || 0;
    const doing = board.columns.find((column) => column.id === "doing")?.cards.length || 0;
    elements.activeCount.textContent = String(active);
    elements.blockedCount.textContent = String(blocked);
    elements.doingCount.textContent = String(doing);
  }

  function columnColor(columnId, index) {
    if (columnId === "doing") return boardAccent((boardSwitch?.config || state.config).appearance.accent) ? "var(--board-accent-readable, var(--coral))" : "var(--coral)";
    return DEFAULT_COLUMN_COLORS[columnId] || COLUMN_COLORS[Math.max(0, index) % COLUMN_COLORS.length];
  }

  function reportsColumnColor(columnId, index) {
    if (columnId === "doing") return boardAccent(state.config.appearance.accent) ? "var(--board-accent-readable, var(--coral))" : "var(--coral)";
    return REPORT_COLUMN_COLORS[columnId] || COLUMN_COLORS[Math.max(0, index) % COLUMN_COLORS.length];
  }

  function columnStatus(columnId, index) {
    return { icon: COLUMN_SYMBOLS[columnId] || "board-custom", color: columnColor(columnId, index) };
  }

  function populateAreaFilter() {
    const selected = elements.areaFilter.value;
    const areas = new Set(state.config.entities.map((entity) => entity.id));
    if (state.board) {
      state.board.columns.flatMap((column) => column.cards).forEach((card) => areas.add(card.area));
    }
    elements.areaFilter.replaceChildren();
    const all = document.createElement("option");
    all.value = "";
    all.textContent = "All labels";
    elements.areaFilter.append(all);
    [...areas].sort().forEach((area) => {
      const option = document.createElement("option");
      option.value = area;
      option.textContent = getEntity(area).name;
      elements.areaFilter.append(option);
    });
    elements.areaFilter.value = areas.has(selected) ? selected : "";
  }

  function populateEntityOptions() {
    const selected = elements.cardArea.value;
    elements.cardArea.replaceChildren();
    state.config.entities.forEach((entity) => {
      const option = document.createElement("option");
      option.value = entity.id;
      option.textContent = entity.name;
      elements.cardArea.append(option);
    });
    if (selected && !state.config.entities.some((entity) => entity.id === selected)) {
      const option = document.createElement("option");
      option.value = selected;
      option.textContent = `${humanizeArea(selected)} (not configured)`;
      elements.cardArea.append(option);
    }
    elements.cardArea.value = selected || state.config.entities[0]?.id || "";
  }

  function populateAssigneeFilter() {
    const selected = elements.assigneeFilter.value;
    const assignees = new Set(state.config.people.map((person) => person.id));
    if (state.board) {
      state.board.columns.flatMap((column) => column.cards).forEach((card) => {
        if (card.detailValues.assignee) assignees.add(card.detailValues.assignee);
      });
    }
    elements.assigneeFilter.replaceChildren();
    const anyone = document.createElement("option");
    anyone.value = "";
    anyone.textContent = "Anyone";
    const unassigned = document.createElement("option");
    unassigned.value = "__unassigned__";
    unassigned.textContent = "No one yet";
    elements.assigneeFilter.append(anyone, unassigned);
    [...assignees]
      .sort((left, right) => getPerson(left).name.localeCompare(getPerson(right).name))
      .forEach((personId) => {
        const option = document.createElement("option");
        option.value = personId;
        option.textContent = getPerson(personId).name;
        elements.assigneeFilter.append(option);
      });
    elements.assigneeFilter.value = selected === "__unassigned__" || assignees.has(selected) ? selected : "";
  }

  function populatePersonOptions() {
    const selected = elements.cardAssignee.value;
    elements.cardAssignee.replaceChildren();
    const unassigned = document.createElement("option");
    unassigned.value = "";
    unassigned.textContent = "No one yet";
    elements.cardAssignee.append(unassigned);
    state.config.people.forEach((person) => {
      const option = document.createElement("option");
      option.value = person.id;
      option.textContent = person.name;
      elements.cardAssignee.append(option);
    });
    if (selected && !state.config.people.some((person) => person.id === selected)) {
      const option = document.createElement("option");
      option.value = selected;
      option.textContent = `${humanizeArea(selected)} (not configured)`;
      elements.cardAssignee.append(option);
    }
    elements.cardAssignee.value = selected;
  }

  function getEntity(area) {
    return state.config.entities.find((entity) => entity.id === area) || {
      id: area,
      name: humanizeArea(area),
      color: "#7d8890",
    };
  }

  function getPerson(personId) {
    return state.config.people.find((person) => person.id === personId) || {
      id: personId,
      name: humanizeArea(personId),
      color: "#617078",
    };
  }

  function initials(name) {
    return name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part.charAt(0).toUpperCase())
      .join("") || "?";
  }

  function humanizeArea(value) {
    return value
      .split("-")
      .filter(Boolean)
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(" ") || "No one yet";
  }

  function openCardDialog(cardId, defaultColumn) {
    startupMark("first-action", { once: true });
    if (!state.board || boardSwitch) return;
    if (!cardId) {
      openQuickAdd(defaultColumn || firstColumnId());
      return;
    }
    if (!model.findCard(state.board, cardId)) {
      showError(new Error(`Could not find ${cardId}. Reload the board and try again.`));
      return;
    }
    if (!ticketPanel.open(cardId, defaultColumn)) return;
    diagramPickerTicket = null;
    diagramPanelSignature = "";
    renderTicketDiagrams();
    placeDrawerNotices();
  }

  function diagramButton(label, action, { icon = "board-diagram", className = "" } = {}) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = className;
    button.append(createBoardIcon(icon), document.createTextNode(label));
    button.addEventListener("click", action);
    return button;
  }

  function picture(node, file, { caption = false, immediate = false, demo = null, artHost = node } = {}) {
    node.replaceChildren();
    const art = document.createElement("span");
    art.className = "diagram-picture-art";
    if (caption) art.setAttribute("aria-hidden", "true");
    if (demo) art.classList.add("card-demo-picture");
    art.dataset.diagramFile = file.fileId;
    artHost.append(art);
    if (caption) {
      const text = document.createElement("span");
      text.className = "diagram-picture-caption";
      text.append(createBoardIcon("board-diagram"), document.createTextNode(file.title || window.LedgerBoardDiagramLinks.nameOf(file)));
      if (file.extra > 0) {
        const extra = document.createElement("span");
        extra.textContent = `+${file.extra}`;
        text.append(extra);
      }
      text.append(createBoardIcon("board-arrow"));
      node.append(text);
    }
    if (node.isConnected) (demo?.paint || diagramLinks.paint)(art, file, { immediate });
    else window.requestAnimationFrame(() => { if (node.isConnected) (demo?.paint || diagramLinks.paint)(art, file, { immediate }); });
  }

  function ticketPicture(fileId, ticketId, panel = diagramReturnPanel) {
    if (!fileId) return null;
    const pictures = [...document.querySelectorAll(".diagram-picture-art[data-diagram-file]")];
    return pictures.find((node) => node.dataset.diagramFile === fileId && node.closest(panel ? ".card-diagram-picture" : `[data-linked-ticket="${ticketId}"]`)) ?? null;
  }

  function openLinkedDiagram(file, ticketId) {
    if (!file?.fileId) return;
    diagramReturnTicket = ticketId;
    diagramReturnPanel = elements.cardDialog.open && state.editingCardId === ticketId;
    diagramTransitionFile = file.fileId;
    const source = document.activeElement?.closest?.(".card-diagram-picture, .card-linked-action")?.querySelector(".diagram-picture-art")
      ?? ticketPicture(file.fileId, ticketId);
    if (sampleActive()) {
      sampleReturnTicket = ticketId || sample.ticketId;
      sampleReturnToGallery = false;
      const diagrams = ensureDiagrams();
      diagrams.gallery.transition({ source, target: "#studioCanvasHost", change: () => openSample("diagram", { diagramId: file.id }) });
      return;
    }
    const diagrams = ensureDiagrams();
    const change = async () => {
      const result = await diagrams.editor.openEntry(file);
      if (result?.ok) {
        setView("diagrams", { fromLocation: true });
        diagrams.gallery.onDocumentChange(true);
        diagrams.gallery.updateView("diagrams");
      }
      return result;
    };
    const outcome = diagrams.gallery.transition({ source, target: "#studioCanvasHost", change });
    void Promise.resolve(outcome).then((result) => {
      if (!result?.ok && result?.notified !== true) showToast(result?.message || "The diagram could not be opened.", "error");
    });
  }

  function backToDiagramTicket() {
    if (sampleActive()) {
      const source = document.getElementById("studioCanvasHost");
      const fileId = diagramTransitionFile ?? diagramEditor?.store.getState().file?.fileId;
      const target = () => ticketPicture(fileId, sampleReturnTicket, false);
      const change = () => backToSampleTicket();
      if (diagramGallery) diagramGallery.transition({ source, target, change });
      else change();
      return true;
    }
    const id = diagramReturnTicket;
    if (!id) return false;
    const panel = diagramReturnPanel;
    diagramReturnTicket = null;
    diagramReturnPanel = false;
    const fileId = diagramTransitionFile;
    diagramTransitionFile = null;
    diagramGallery?.refreshChrome();
    const change = () => {
      setView("board");
      if (panel) openCardDialog(id);
      else focusCard(id);
    };
    if (diagramGallery) diagramGallery.transition({ source: "#studioCanvasHost", target: () => ticketPicture(fileId, id, panel), change });
    else change();
    return true;
  }

  function ticketList() {
    return (state.board?.columns.flatMap((column) => column.cards.map((card) => ({ ...card, column: column.id }))) ?? [])
      .filter((card) => card.column !== "done" && !card.checked);
  }

  async function createLinkedTicket(title) {
    if (!title?.trim()) return null;
    if (!state.board) {
      const reply = await projectRequest("projectEnsure", { kind: "board" });
      if (!reply.ok) { showToast(reply.message || "The board could not be started.", "error"); return null; }
    }
    if (!state.board) return null;
    const column = state.board.columns[0];
    const values = { title: model.normalizeText(title, "title"), area: state.config.entities[0]?.id || "meta",
      columnId: column.id, priority: "P2", detailValues: { description: "", assignee: "" } };
    const id = addNewCard(values);
    model.validateBoard(state.board);
    markDirty("board");
    renderBoard();
    populateAreaFilter();
    elements.boardAnnouncer.textContent = `${id} added.`;
    return { ...model.findCard(state.board, id).card, column: column.id };
  }

  function changeDiagramLink(file, ticketId, linked, { undo = true } = {}) {
    if (!file || !ticketId || (!file.fileId && !file.name && !file.title)) return Promise.resolve(false);
    const fileId = file.fileId || file.id || (typeof file.source === "string" ? file : file.name);
    let queue = diagramLinkQueues.get(fileId);
    if (!queue) {
      queue = { tail: Promise.resolve(), active: new Map() };
      diagramLinkQueues.set(fileId, queue);
    }
    const latest = queue.active.get(ticketId);
    if (latest?.linked === linked) return latest.operation;
    const operation = queue.tail.then(() => performDiagramLink(file, ticketId, linked, { undo })).catch((error) => {
      showError(error);
      void diagramLinks.refresh();
      return false;
    });
    queue.active.set(ticketId, { linked, operation });
    queue.tail = operation;
    const cleanup = () => {
      if (queue.active.get(ticketId)?.operation === operation) queue.active.delete(ticketId);
      if (queue.tail === operation && !queue.active.size) diagramLinkQueues.delete(fileId);
    };
    void operation.then(cleanup, cleanup);
    return operation;
  }

  async function performDiagramLink(file, ticketId, linked, { undo = true, copied = "" } = {}) {
    if (!file || !ticketId) return false;
    if (linked && !sampleActive()) {
      ticketId = await storedTicket(ticketId);
      if (!ticketId) return false;
    }
    const managed = diagramLinks.find(file.fileId);
    const editorState = diagramEditor?.store.getState();
    const external = !managed && (file.gallery === false || !file.path && (file.fileId || file.name));
    if (external && linked && !sampleActive()) {
      if (!state.project && !state.directoryFolderOpen && !state.rootName && !standalone) {
        showToast("Open a project before linking this diagram.", "warning");
        return false;
      }
      const open = editorState?.open && (editorState.file?.fileId === file.fileId || !file.fileId && editorState.file?.name === file.name);
      const disk = open && editorState.document || typeof file.source === "string" ? null : file.fileId ? await diagramLinks.read(file) : null;
      if (!open && !disk?.ok && typeof file.source !== "string") {
        showToast(disk?.message || "The diagram could not be read. Open it again and try.", "error");
        return false;
      }
      window.LedgerBoardDiagramAssets.loadModel();
      const D = window.LedgerBoardDiagram;
      const source = open ? D.writeDiagram(editorState.document) : file.source ?? disk.file.source;
      const name = window.LedgerBoardDiagramAssets.loadProjectFiles().diagramName(file);
      const copy = await diagramLinks.request("diagramCreate", { path: name, source, unique: true, boardOnly: true });
      if (!copy.ok || !copy.file?.fileId) {
        showToast(copy.message || "A copy could not be added to this project.", "error");
        return false;
      }
      const next = { ...copy.file, title: file.title || window.LedgerBoardDiagramLinks.nameOf(file), gallery: true };
      if (open) diagramEditor.openFile(next, { quiet: true });
      diagramLinks.set(next, source);
      await diagramLinks.refresh();
      return performDiagramLink(next, ticketId, true, { undo, copied: next.title });
    }
    if (external && !linked && !sampleActive()) {
      showToast(`${ticketId} is not linked to ${file.title || window.LedgerBoardDiagramLinks.nameOf(file)}.`, "info");
      return true;
    }
    const current = managed ?? { ...file, title: file.title || window.LedgerBoardDiagramLinks.nameOf(file) };
    const has = current.tickets?.includes(ticketId);
    if (has === linked) {
      showToast(linked ? `${ticketId} is already linked to ${current.title}.` : `${ticketId} is not linked to ${current.title}.`, "info");
      return true;
    }
    if (sampleActive()) {
      const editor = diagramEditor?.store.getState();
      if (editor?.file?.sample && editor.document?.id === current.id) {
        const changed = await diagramEditor.setTicketLink(ticketId, linked);
        if (!changed?.ok) return false;
      } else {
        const tickets = new Set(current.tickets ?? []);
        if (linked) tickets.add(ticketId); else tickets.delete(ticketId);
        sample.setTickets(current.id, [...tickets]);
      }
      diagramLinks.apply(current, ticketId, linked);
      void diagramLinks.refresh();
    } else {
      let result;
      const open = diagramEditor?.store.getState();
      if (open?.file?.fileId === current.fileId && open.open) {
        if (open.document?.version === 1 || open.file?.legacy) {
          const upgraded = await diagramEditor.upgradeLegacy();
          if (!upgraded?.ok || !upgraded.file?.fileId) {
            showToast(upgraded?.message || "Upgrade this diagram to a writable copy before linking it.", "warning");
            return false;
          }
          return upgraded.file.fileId === current.fileId ? performDiagramLink(upgraded.file, ticketId, linked, { undo })
            : changeDiagramLink(upgraded.file, ticketId, linked, { undo });
        }
        result = await diagramEditor.setTicketLink(ticketId, linked);
      } else {
        const disk = await diagramLinks.read(current);
        if (!disk.ok || typeof disk.file?.source !== "string") {
          showToast(disk.message || "The diagram could not be read. Refresh and try again.", "error");
          void diagramLinks.refresh();
          return false;
        }
        window.LedgerBoardDiagramAssets.loadModel();
        const D = window.LedgerBoardDiagram;
        let read;
        try { read = D.readDiagram(disk.file.source); } catch (error) { showError(error); void diagramLinks.refresh(); return false; }
        if (read.kind !== "editable") {
          showToast("This diagram uses a newer format. Update LedgerBoard before linking it.", "warning");
          return false;
        }
        if (read.document.version === 1) {
          const opened = await ensureDiagrams().editor.openEntry(current);
          if (!opened?.ok) return false;
          const upgraded = await diagramEditor.upgradeLegacy();
          if (!upgraded?.ok || !upgraded.file?.fileId) {
            showToast(upgraded?.message || "Upgrade this diagram to a writable copy before linking it.", "warning");
            return false;
          }
          return upgraded.file.fileId === current.fileId ? performDiagramLink(upgraded.file, ticketId, linked, { undo })
            : changeDiagramLink(upgraded.file, ticketId, linked, { undo });
        }
        const tickets = new Set(read.document.tickets);
        if (tickets.has(ticketId) === linked) {
          diagramLinks.set(current, disk.file.source);
          showToast(linked ? `${ticketId} is already linked to ${current.title}.` : `${ticketId} is not linked to ${current.title}.`, "info");
          return true;
        }
        if (linked) tickets.add(ticketId); else tickets.delete(ticketId);
        const metadata = Object.fromEntries(["description", "extensions"].filter((key) => Object.hasOwn(read.document, key)).map((key) => [key, read.document[key]]));
        const next = D.applyTransaction(read.document, [{ op: "setMetadata", metadata: { ...metadata, title: read.document.title, tickets: [...tickets] } }]).document;
        result = await diagramLinks.request("diagramSave", { fileId: current.fileId, expectedSource: disk.file.source, source: D.writeDiagram(next) });
        if (result.ok) diagramLinks.set(current, D.writeDiagram(next));
      }
      if (!result?.ok) {
        showToast(result?.message || "The link could not be saved. The drawing was kept.", "error");
        void diagramLinks.refresh();
        return false;
      }
      if (result.unchanged) {
        showToast(linked ? `${ticketId} is already linked to ${current.title}.` : `${ticketId} is not linked to ${current.title}.`, "info");
        return true;
      }
      if (result.source) diagramLinks.set(current, result.source);
      else diagramLinks.apply(current, ticketId, linked);
      void diagramGallery?.directory?.refresh?.();
      if (linked && !diagramLinks.linked(ticketId).some((entry) => entry.fileId === current.fileId)) {
        await diagramLinks.refresh();
        if (!diagramLinks.linked(ticketId).some((entry) => entry.fileId === current.fileId)) {
          showToast("The link was saved, but it could not be shown on this ticket. Refresh and try again.", "error");
          return false;
        }
      }
    }
    showToast(linked ? copied ? `Copied ${copied} to this project and linked it to ${ticketId}.` : `Linked ${current.title} to ${ticketId}.` : `Removed the link between ${current.title} and ${ticketId}.`,
      "success", undo ? { undo: () => void changeDiagramLink(current, ticketId, !linked, { undo: false }) } : {});
    return true;
  }

  function renderTicketDiagrams() {
    const id = state.editingCardId;
    if (!id || !elements.cardDialog.open) return;
    const card = model.findCard(state.board, id)?.card;
    if (!card) return;
    const links = diagramLinks.linked(id);
    const list = diagramLinks.list();
    const available = diagramLinks.available() && diagramLinks.folder() && list.length > 0;
    if (!available && diagramPickerTicket === id) diagramPickerTicket = null;
    const picking = available && diagramPickerTicket === id;
    const signature = `${id}:${available}:${links.map((file) => `${file.fileId}:${file.title}`).join("|")}:${list.map((file) => `${file.fileId}:${file.title}`).join("|")}:${picking}`;
    if (signature !== diagramPanelSignature) {
      diagramPanelSignature = signature;
      elements.cardDiagramContent.dataset.state = picking ? "picker" : links.length ? "linked" : available ? "empty" : "unavailable";
      elements.cardDiagramHint.textContent = available ? "If a picture would help, link one." : "If a picture would help, draw one.";
      elements.cardDiagramHint.hidden = links.length > 0 || picking;
      elements.cardDiagramChoose.querySelector("span").textContent = links.length ? "Add another" : "Choose a diagram";
      elements.cardDiagramChoose.querySelector("svg").toggleAttribute("hidden", !links.length);
      elements.cardDiagramChoose.hidden = !available || picking;
      elements.cardDiagramDraw.textContent = "Draw a new one";
      elements.cardDiagramDraw.hidden = links.length > 0 || picking;
      elements.cardDiagramPick.hidden = !standalone || available;
      elements.cardDiagramPickChoice.hidden = !standalone;
      elements.cardDiagramLinks.hidden = picking;
      elements.cardDiagramLinks.replaceChildren();
      for (const [index, file] of links.entries()) {
        const row = document.createElement("div");
        row.className = "card-diagram-linked";
        const open = document.createElement("button");
        open.type = "button";
        open.className = "card-diagram-picture";
        open.setAttribute("aria-label", `${file.title}, open linked diagram`);
        open.addEventListener("click", () => openLinkedDiagram(file, id));
        row.append(open);
        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "card-diagram-remove";
        remove.textContent = "Remove the link";
        if (index) remove.setAttribute("aria-label", `Remove link to ${file.title}`);
        remove.addEventListener("click", () => void changeDiagramLink(file, id, false));
        row.append(remove);
        elements.cardDiagramLinks.append(row);
        picture(open, file, { caption: true });
      }
      elements.cardDiagramPicker.hidden = !picking;
      elements.cardDiagramPictureLabel.hidden = !available || !links.length || picking;
      renderDiagramChoices();
    }
    elements.cardDiagramPicture.checked = card.detailValues.diagramPicture !== "off";
  }

  function renderDiagramChoices() {
    const id = state.editingCardId;
    if (!id || diagramPickerTicket !== id) return;
    const query = elements.cardDiagramSearch.value.trim().toLocaleLowerCase();
    const list = diagramLinks.list().filter((file) => file.title.toLocaleLowerCase().includes(query));
    elements.cardDiagramChoices.replaceChildren();
    if (!list.length) {
      const empty = document.createElement("p");
      empty.textContent = query ? "No diagrams match that name." : "No diagrams yet.";
      elements.cardDiagramChoices.append(empty);
    }
    for (const file of list) {
      const linked = file.tickets?.includes(id);
      const button = document.createElement("button");
      button.type = "button";
      button.className = "card-diagram-choice";
      button.setAttribute("aria-label", linked ? `${file.title} is linked` : `Link ${file.title}`);
      button.setAttribute("aria-pressed", String(linked));
      button.addEventListener("click", () => {
        if (linked) { showToast(`${id} is already linked to ${file.title}.`, "info"); return; }
        void changeDiagramLink(file, id, true).then((ok) => {
          if (!ok || diagramPickerTicket !== id) return;
          diagramPickerTicket = null;
          renderTicketDiagrams();
          elements.cardDiagramChoose.focus();
        });
      });
      elements.cardDiagramChoices.append(button);
      picture(button, file);
      const name = document.createElement("span");
      name.className = "card-diagram-choice-name";
      name.textContent = file.title;
      button.append(name);
    }
    elements.cardDiagramChoices.append(elements.cardDiagramPickChoice);
  }

  function toggleDiagramPicker() {
    const id = state.editingCardId;
    if (!id || !ticketPanel.flush({ focus: true })) return;
    diagramPickerTicket = diagramPickerTicket === id ? null : id;
    if (diagramPickerTicket) elements.cardDiagramSearch.value = "";
    renderTicketDiagrams();
    if (diagramPickerTicket) elements.cardDiagramSearch.focus();
  }

  async function drawLinkedDiagram() {
    let id = state.editingCardId;
    if (!id || !ticketPanel.flush({ focus: true })) return;
    const card = model.findCard(state.board, id)?.card;
    if (!card) return;
    if (!sampleActive()) {
      id = await storedTicket(id);
      if (!id) return;
    }
    if (!sampleActive() && (!diagramLinks.available() || (!diagramLinks.folder() && !state.project && !state.directoryFolderOpen))) {
      diagramReturnTicket = id;
      diagramReturnPanel = true;
      closeCardDialog({ restore: false });
      ensureDiagrams().gallery.showForTicket(id);
      return;
    }
    if (sampleActive()) {
      const file = sample.newDiagram(card.title, id);
      diagramReturnTicket = id;
      sampleReturnTicket = id;
      void diagramLinks.refresh().then(() => openLinkedDiagram(diagramLinks.find(file.id), id));
      return;
    }
    void ensureDiagrams().editor.createNew({ name: card.title, ticket: id, noDraft: true }).then((result) => {
      if (!result?.ok || !result.file?.fileId) {
        showToast(result?.message || "Choose a diagrams folder before drawing a linked diagram.", "warning");
        return;
      }
      diagramReturnTicket = id;
      diagramReturnPanel = true;
      setView("diagrams", { fromLocation: true });
      diagramGallery?.onDocumentChange(true);
      diagramGallery?.updateView("diagrams");
      void diagramLinks.refresh();
      window.LedgerBoardStudio.ui.announce(`Created ${card.title} and linked it to ${id}.`);
    });
  }

  function renderDiagramTray() {
    const hidden = !state.board || Boolean(boardSwitch?.preview);
    if (elements.boardLinkDiagramsButton.hidden !== hidden) {
      elements.boardLinkDiagramsButton.hidden = hidden;
      layoutBoardMembers();
    }
    if (hidden && diagramTrayOpen) toggleDiagramTray(false);
    if (!diagramTrayOpen) return;
    const list = diagramLinks.list();
    const signature = list.map((file) => `${file.fileId}:${file.title}:${file.modified ?? ""}:${file.tickets.join(",")}`).join("|");
    if (signature === diagramTraySignature) return;
    diagramTraySignature = signature;
    elements.boardDiagramTrayList.replaceChildren();
    elements.boardDiagramTrayNew.hidden = list.length > 0;
    elements.boardDiagramTrayHint.textContent = list.length ? "Drag one onto a ticket." : "No diagrams yet.";
    for (const file of list) {
      const row = document.createElement("div");
      row.className = "board-diagram-tray-item";
      const button = document.createElement("button");
      button.type = "button";
      button.draggable = true;
      button.className = "board-diagram-tray-picture";
      button.setAttribute("aria-label", `Link ${file.title}`);
      button.addEventListener("dragstart", (event) => {
        draggedDiagram = file.fileId;
        event.dataTransfer.effectAllowed = "link";
        event.dataTransfer.setData("application/x-ledgerboard-diagram", file.fileId);
        event.dataTransfer.setData("text/plain", file.fileId);
      });
      button.addEventListener("dragend", () => { draggedDiagram = null; });
      const choose = () => {
        const open = ticketList();
        if (!open.length) { showToast("Add a ticket before linking a diagram.", "info"); return; }
        const choice = document.createElement("select");
        choice.setAttribute("aria-label", `Choose a ticket for ${file.title}`);
        const blank = document.createElement("option"); blank.value = ""; blank.textContent = "Choose a ticket";
        choice.append(blank);
        for (const card of open) {
          const option = document.createElement("option"); option.value = card.id; option.textContent = `${card.id}: ${card.title}`;
          choice.append(option);
        }
        choice.addEventListener("change", () => {
          if (choice.value) void changeDiagramLink(file, choice.value, true);
          choice.remove();
          button.focus();
        });
        row.append(choice);
        choice.focus();
      };
      button.addEventListener("click", choose);
      row.append(button);
      const footer = document.createElement("div");
      footer.className = "board-diagram-tray-footer";
      const name = document.createElement("h3");
      name.textContent = file.title;
      footer.append(name);
      const status = document.createElement("span");
      status.className = "board-diagram-tray-status";
      if (file.tickets.length) status.textContent = `On ${file.tickets.join(", ")}`;
      footer.append(status);
      const chain = document.createElement("button");
      chain.type = "button";
      chain.className = "board-diagram-tray-chain";
      chain.setAttribute("aria-label", `Link ${file.title} to tickets`);
      chain.title = "Link to tickets";
      chain.append(createBoardIcon("board-chain"));
      chain.addEventListener("click", choose);
      footer.append(chain);
      row.append(footer);
      elements.boardDiagramTrayList.append(row);
      picture(button, file);
    }
  }

  function toggleDiagramTray(open = !diagramTrayOpen) {
    diagramTrayOpen = open;
    elements.boardDiagramTray.hidden = !open;
    elements.boardView.dataset.diagramTray = String(open);
    elements.boardLinkDiagramsButton.setAttribute("aria-expanded", String(open));
    if (open) { diagramTraySignature = null; renderDiagramTray(); }
    else elements.boardLinkDiagramsButton.focus();
  }

  function closeCardDialog({ restore = true, force = false } = {}) {
    if (!ticketPanel.close({ restore, force })) return false;
    diagramPickerTicket = null;
    diagramPanelSignature = "";
    placeDrawerNotices();
    placeToastRegion();
    return true;
  }

  function ticketIssueMessage(issue) {
    const names = { title: "Title", description: "Details", assignee: "Person", priority: "Priority", area: "Label", column: "Column" };
    return `Could not save ${issue.ticketId}: check its ${names[issue.field]} field.`;
  }

  function focusTicketIssue(issue) {
    if (!state.board || !model.findCard(state.board, issue.ticketId)) return;
    if (!["board", "analytics"].includes(state.currentView)) setView("board");
    if (!elements.cardDialog.open || state.editingCardId !== issue.ticketId) openCardDialog(issue.ticketId);
    ticketPanel.focusField(issue.field);
  }

  function reportTicketIssue(issue) {
    state.saveTicketIssue = issue;
    updateSaveState("error", "Save blocked", ticketIssueMessage(issue));
  }

  function cardDirty() {
    return ticketPanel.pending();
  }

  function suspendedCardDirty(saved) {
    return Boolean(saved?.draft && Object.entries(saved.draft).some(([key, value]) =>
      ["title", "description"].includes(key) && value !== saved.values[key]));
  }

  function hasUnfinishedCardEdit() {
    if (sampleActive()) return false;
    if (cardDirty()) return true;
    return suspendedCardDirty(state.sampleCard);
  }

  function sameBoardOrigin(payload, previousProjectId = state.project?.id) {
    if (previousProjectId && payload.project?.id === previousProjectId) return true;
    return state.rootName === payload.rootName
      && state.storageMode === (payload.storageMode || "direct")
      && (state.storage?.adapterId || "") === (payload.storage?.adapterId || "")
      && (!previousProjectId || !payload.project?.id || previousProjectId === payload.project.id);
  }

  function keepUnfinishedCard({ save = false } = {}) {
    if (elements.cardDialog.open && !ticketPanel.flush({ focus: true })) {
      showToast("Finish the ticket title before replacing or reloading this board.", "warning");
      return true;
    }
    if (save && state.dirtyBoard && !state.saveInFlight && canAutosaveMove() && !hasProviderStorage()
        && state.storageMode !== "draft") persistChanges();
    if (!suspendedCardDirty(state.sampleCard)) return false;
    if (state.currentView !== "board") setView("board");
    if (!elements.cardDialog.open) restoreSuspendedCard();
    if (elements.cardDialog.open) elements.cardTitle.focus({ preventScroll: true });
    showToast("Finish the ticket title before replacing or reloading this board.", "warning");
    return true;
  }

  function restoreCardFocus(cardId = state.cardFocusId || state.editingCardId) {
    if (state.cardRestored) return;
    state.cardRestored = true;
    const submitted = state.cardFocusId;
    const id = submitted || cardId;
    const opener = state.cardOpener;
    state.cardFocusId = null;
    state.cardOpener = null;
    if (state.currentView !== "board" && state.currentView !== "analytics" && state.currentView !== "settings") return;
    const card = submitted ? findVisibleCard(submitted) : null;
    if (card) {
      card.focus({ preventScroll: true });
    } else if (opener?.isConnected && opener.getClientRects().length && !opener.closest("[hidden]")) {
      opener.focus({ preventScroll: true });
    } else if (id) {
      focusCard(id);
    } else if (elements.addCardButton.getClientRects().length && !elements.addCardButton.disabled) {
      elements.addCardButton.focus({ preventScroll: true });
    }
  }

  function validateCardForm(values) {
    if (!values.title) {
      throw new Error("Ticket title is required.");
    }
    if (!state.config.entities.some((entity) => entity.id === values.area)) {
      throw new Error("Choose a label from the saved label list.");
    }
    if (values.detailValues.assignee
      && !state.config.people.some((person) => person.id === values.detailValues.assignee)) {
      throw new Error("Choose a person from the saved people list.");
    }
  }

  function applyPanelField(cardId, field, value) {
    const found = model.findCard(state.board, cardId);
    if (!found) return false;
    const id = `ticket:${cardId}:${field}`;
    const typing = fileTyping.get(id);
    if (typing && fileTypingPending(field, cardId)) {
      const baseline = model.applyBoardQuestions(currentBundle(), { [id]: typing }, "local");
      state.boardSource = baseline.boardSource;
      if (state.projectMergeBase) state.projectMergeBase = model.applyBoardQuestions(state.projectMergeBase, { [id]: typing }, "local");
    }
    fileTyping.delete(id);
    if (field === "column") {
      model.moveCard(state.board, cardId, value);
      found.card.checked = value === "done";
    } else if (["description", "assignee", "diagramPicture"].includes(field)) {
      found.card.detailValues = { ...found.card.detailValues, [field]: value };
    } else {
      found.card[field] = value;
    }
    model.validateBoard(state.board);
    markDirty("board", { ticketMove: field === "column" });
    state.ticketEditDirty = true;
    if (field === "diagramPicture") {
      const button = elements.kanbanBoard.querySelector(`[data-card-id="${cardId}"]`);
      if (button) refreshCardDiagram(found.card, button);
      scheduleCardPreviews();
    } else renderBoard();
    return true;
  }

  function addNewCard(values) {
    const card = model.createCard(state.board, { ...values, historyEvents: state.historyEvents });
    card.priority = values.priority;
    card.detailValues = values.detailValues;
    card.columnId = values.columnId;
    card.checked = values.columnId === "done";
    const column = state.board.columns.find((item) => item.id === values.columnId);
    column.cards.push(card);
    return card.id;
  }

  function requestCardDeletion(cardId = state.editingCardId, focusTarget = elements.deleteCardButton) {
    const found = cardId ? model.findCard(state.board, cardId) : null;
    if (!found) {
      showError(new Error("Could not find the selected ticket. Reload the board and try again."));
      return;
    }
    state.pendingDeletionCardId = found.card.id;
    state.deleteConfirmationFocusTarget = focusTarget;
    elements.deleteConfirmationMessage.textContent = `${found.card.id}: ${found.card.title} will be deleted. This cannot be undone.`;
    elements.deleteConfirmationDialog.showModal();
  }

  function cancelCardDeletion() {
    const focusTarget = state.deleteConfirmationFocusTarget;
    state.pendingDeletionCardId = null;
    state.deleteConfirmationFocusTarget = null;
    if (elements.deleteConfirmationDialog.open) {
      elements.deleteConfirmationDialog.close();
    }
    if (focusTarget?.isConnected) {
      focusTarget.focus();
    }
  }

  function confirmCardDeletion() {
    const cardId = state.pendingDeletionCardId;
    if (!cardId) {
      showError(new Error("Choose a ticket to delete."));
      return;
    }
    const found = model.findCard(state.board, cardId);
    if (!found) {
      state.pendingDeletionCardId = null;
      elements.deleteConfirmationDialog.close();
      showError(new Error(`Could not find ${cardId}. Reload the board and try again.`));
      return;
    }
    const { id: columnId } = found.column;
    const cardIndex = found.cardIndex;
    rebaseDuplicateSources(found.card.id);
    found.column.cards.splice(found.cardIndex, 1);
    state.pendingDeletionCardId = null;
    state.deleteConfirmationFocusTarget = null;
    elements.deleteConfirmationDialog.close();
    markDirty("board");
    renderBoard();
    if (elements.cardDialog.open && state.editingCardId === cardId) {
      closeCardDialog({ restore: false, force: true });
      state.editingCardId = null;
    }
    focusCardAfterDeletion(columnId, cardIndex);
    state.cardOpener = document.activeElement;
    showToast(`${found.card.id} deleted.`, "success");
  }

  function rebaseDuplicateSources(cardId) {
    const sourceCardId = state.duplicateSources[cardId];
    delete state.duplicateSources[cardId];
    if (!sourceCardId) {
      return;
    }
    Object.entries(state.duplicateSources).forEach(([duplicateId, duplicateSourceId]) => {
      if (duplicateSourceId === cardId) {
        state.duplicateSources[duplicateId] = sourceCardId;
      }
    });
  }

  function focusCardAfterDeletion(columnId, cardIndex) {
    if (state.currentView === "analytics") {
      focusAnalyticsTarget();
      return;
    }
    const cards = [...document.querySelectorAll(`.card-list[data-column="${columnId}"] .kanban-card`)];
    const nextCard = cards[Math.min(cardIndex, cards.length - 1)];
    if (nextCard) {
      nextCard.focus();
      return;
    }
    document.querySelector(`.kanban-column[data-column="${columnId}"] .column-add-button`)?.focus();
  }

  function renderSettings() {
    const config = state.config;
    syncSettingsInput(elements.configBoardTitle, config.workspace.boardTitle || "");
    syncSettingsInput(elements.configTimezone, config.workspace.timezone || "");
    syncSettingsInput(elements.configAccent, boardAccent(config.appearance.accent) || "#f56843");
    elements.configAccentValue.value = boardAccent(config.appearance.accent) || "#f56843";
    elements.configAccentReset.hidden = !boardAccent(config.appearance.accent);
    const density = config.appearance.density || "comfortable";
    const densityInput = document.querySelector(`input[name='density'][value='${density}']`);
    if (densityInput) {
      densityInput.checked = true;
    }

    renderDirectory(elements.peopleList, config.people, "person");
    renderDirectory(elements.entityList, config.entities, "entity");
    renderBoardMembers();
    renderColumns();
  }

  function syncSettingsInput(input, value) {
    const previous = settingsFieldValues.get(input);
    const editing = input === document.activeElement && input.value !== previous;
    if (!editing || input.value === value) input.value = value;
    settingsFieldValues.set(input, value);
  }

  function renderDirectory(list, entries, type) {
    const active = list.contains(document.activeElement) ? document.activeElement : null;
    const selection = active?.tagName === "INPUT" && active.type === "text"
      ? { value: active.value, start: active.selectionStart, end: active.selectionEnd, direction: active.selectionDirection }
      : null;
    const rows = new Map([...list.children].map((row) => [row.dataset.directoryId, row]));
    entries.forEach((item, index) => {
      let row = rows.get(item.id);
      if (row) {
        rows.delete(item.id);
        syncDirectoryRow(row, item);
      } else {
        row = createDirectoryRow(item, type);
      }
      if (list.children[index] !== row) list.insertBefore(row, list.children[index] || null);
    });
    rows.forEach((row) => row.remove());
    if (active?.isConnected) {
      if (document.activeElement !== active) active.focus({ preventScroll: true });
      if (selection && active.value === selection.value) {
        active.setSelectionRange(selection.start, selection.end, selection.direction);
      }
    }
  }

  function syncDirectoryRow(row, item) {
    const directory = directoryRows.get(row);
    directory.item = item;
    row.dataset.directoryId = item.id;
    for (const field of ["color", "name", "id"]) {
      const input = directory.fields[field];
      // Rebind to the latest model without overwriting a field that is still being edited.
      if (input !== document.activeElement || input.value === directory.values[field]) {
        if (input.value !== item[field]) input.value = item[field];
      }
      directory.values[field] = item[field];
    }
    const { color, remove } = directory.fields;
    color.title = `${item.name} colour`;
    color.setAttribute("aria-label", `${item.name} colour`);
    remove.title = `Remove ${item.name}`;
    remove.setAttribute("aria-label", `Remove ${item.name}`);
    const appearance = directory.fields.appearance;
    appearance.style.setProperty("--person-color", sampleColor(item.color, item.id));
    appearance.style.setProperty("--directory-color", sampleColor(item.color, item.id));
    if (appearance.firstElementChild.classList.contains("person-avatar")) {
      paintPersonAvatar(appearance.firstElementChild, item);
    }
  }

  function renderColumns() {
    const columns = state.config.columns;
    const active = elements.columnList.contains(document.activeElement) ? document.activeElement : null;
    const activeRow = active?.closest(".column-row");
    const activeId = activeRow?.dataset.columnId;
    const activeAction = active?.dataset.columnAction;
    const selection = active?.classList.contains("column-name-input")
      ? { value: active.value, baseline: active.dataset.columnValue, start: active.selectionStart,
        end: active.selectionEnd, direction: active.selectionDirection } : null;
    const atLimit = columns.length >= model.MAX_COLUMNS;
    elements.addColumnButton.disabled = atLimit;
    elements.columnsLimitMessage.hidden = !atLimit;
    elements.columnsLimitMessage.textContent = atLimit
      ? `A board can have a maximum of ${model.MAX_COLUMNS} columns.`
      : "";
    elements.columnList.replaceChildren();
    columns.forEach((column, index) => {
      elements.columnList.append(createColumnRow(column, index));
    });
    if (activeId) {
      const nextRow = [...elements.columnList.children].find((row) => row.dataset.columnId === activeId);
      const next = nextRow?.querySelector(activeAction ? `[data-column-action="${activeAction}"]` : ".column-name-input");
      if (next && !next.disabled) {
        if (selection && selection.value !== selection.baseline) next.value = selection.value;
        next.focus({ preventScroll: true });
        if (selection) next.setSelectionRange(selection.start, selection.end, selection.direction);
      } else if (nextRow) {
        nextRow.querySelector(".column-name-input")?.focus({ preventScroll: true });
      }
    }
  }

  function createColumnRow(column, index) {
    const row = document.createElement("div");
    row.className = "column-row";
    row.dataset.columnId = column.id;

    const order = document.createElement("div");
    order.className = "column-order-actions";
    const moveEarlier = document.createElement("button");
    moveEarlier.type = "button";
    moveEarlier.className = "column-order-button";
    moveEarlier.dataset.columnAction = "earlier";
    moveEarlier.textContent = "↑";
    moveEarlier.title = `Move ${column.name} earlier`;
    moveEarlier.setAttribute("aria-label", `Move ${column.name} earlier`);
    moveEarlier.disabled = index === 0;
    moveEarlier.addEventListener("click", () => moveColumn(index, -1));
    const moveLater = document.createElement("button");
    moveLater.type = "button";
    moveLater.className = "column-order-button";
    moveLater.dataset.columnAction = "later";
    moveLater.textContent = "↓";
    moveLater.title = `Move ${column.name} later`;
    moveLater.setAttribute("aria-label", `Move ${column.name} later`);
    moveLater.disabled = index === state.config.columns.length - 1;
    moveLater.addEventListener("click", () => moveColumn(index, 1));
    order.append(moveEarlier, moveLater);

    const name = document.createElement("input");
    name.type = "text";
    name.className = "column-name-input";
    name.value = column.name;
    name.dataset.columnValue = column.name;
    name.maxLength = model.MAX_COLUMN_NAME_LENGTH;
    name.setAttribute("aria-label", `Column ${index + 1} name`);
    name.addEventListener("input", () => validateColumnNameInput(name, index));
    name.addEventListener("change", () => changeColumnName(column, index, name));
    name.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        name.value = column.name;
        clearColumnValidation();
        name.blur();
      }
    });

    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "remove-column-button";
    remove.dataset.columnAction = "remove";
    remove.textContent = "×";
    remove.title = `Remove ${column.name}`;
    remove.setAttribute("aria-label", `Remove ${column.name}`);
    remove.disabled = state.config.columns.length <= model.MIN_COLUMNS;
    remove.addEventListener("click", () => requestColumnRemoval(index, remove));

    row.append(order, name, remove);
    return row;
  }

  function validateColumnNameInput(input, index) {
    const candidate = {
      ...state.config,
      columns: state.config.columns.map((column, columnIndex) => (
        columnIndex === index ? { ...column, name: model.normalizeText(input.value) } : column
      )),
    };
    try {
      model.validateConfig(candidate);
      input.setAttribute("aria-invalid", "false");
      clearColumnValidation();
      return true;
    } catch (error) {
      input.setAttribute("aria-invalid", "true");
      showColumnValidation(error.message || String(error));
      return false;
    }
  }

  function changeColumnName(column, index, input) {
    if (!validateColumnNameInput(input, index)) {
      return;
    }
    const next = model.normalizeText(input.value);
    if (next === column.name) {
      input.value = column.name;
      return;
    }
    column.name = next;
    applyColumnChanges();
  }

  function moveColumn(index, direction) {
    const targetIndex = index + direction;
    if (targetIndex < 0 || targetIndex >= state.config.columns.length) {
      return;
    }
    const [column] = state.config.columns.splice(index, 1);
    state.config.columns.splice(targetIndex, 0, column);
    applyColumnChanges();
    const row = elements.columnList.children[targetIndex];
    const button = [...(row?.querySelectorAll(".column-order-button") ?? [])].find((item) => !item.disabled);
    (button || row?.querySelector(".column-name-input"))?.focus({ preventScroll: true });
  }

  function nextAvailableColumnName() {
    const names = new Set(state.config.columns.map((column) => column.name.toLocaleLowerCase()));
    let suffix = 1;
    let candidate = "New column";
    while (names.has(candidate.toLocaleLowerCase())) {
      suffix += 1;
      candidate = `New column ${suffix}`;
    }
    return candidate;
  }

  function addColumn() {
    if (state.config.columns.length >= model.MAX_COLUMNS) {
      showColumnValidation(`A board can have a maximum of ${model.MAX_COLUMNS} columns.`);
      return;
    }
    let suffix = state.config.columns.length + 1;
    while (state.config.columns.some((column) => column.id === `column-${suffix}`)) {
      suffix += 1;
    }
    state.config.columns.push({ id: `column-${suffix}`, name: nextAvailableColumnName() });
    applyColumnChanges();
    elements.columnList.lastElementChild?.querySelector(".column-name-input")?.select();
  }

  function requestColumnRemoval(index, focusTarget) {
    if (state.config.columns.length <= model.MIN_COLUMNS) {
      showColumnValidation(`A board must have at least ${model.MIN_COLUMNS} column.`);
      return;
    }
    const column = state.config.columns[index];
    const current = state.board?.columns.find((item) => item.id === column.id);
    const cardCount = current?.cards.length || 0;
    state.pendingColumnRemoval = { id: column.id, index };
    state.columnRemovalFocusTarget = focusTarget;
    elements.columnRemovalMessage.textContent = cardCount > 0
      ? `The ${column.name} column has ${cardCount === 1 ? "1 ticket" : `${cardCount} tickets`}. Choose where to move ${cardCount === 1 ? "it" : "them"} before removing the column.`
      : `The ${column.name} column is empty. No tickets will be lost.`;
    elements.columnRemovalTargetField.hidden = cardCount === 0;
    elements.columnRemovalTarget.replaceChildren();
    state.config.columns
      .filter((item) => item.id !== column.id)
      .forEach((item) => {
        const option = document.createElement("option");
        option.value = item.id;
        option.textContent = item.name;
        elements.columnRemovalTarget.append(option);
      });
    elements.columnRemovalDialog.showModal();
  }

  function cancelColumnRemoval() {
    const focusTarget = state.columnRemovalFocusTarget;
    state.pendingColumnRemoval = null;
    state.columnRemovalFocusTarget = null;
    if (elements.columnRemovalDialog.open) {
      elements.columnRemovalDialog.close();
    }
    if (focusTarget?.isConnected) {
      focusTarget.focus();
    }
  }

  function confirmColumnRemoval() {
    const pending = state.pendingColumnRemoval;
    if (!pending) {
      showColumnValidation("Choose a column to remove.");
      return;
    }
    const current = state.board?.columns.find((column) => column.id === pending.id);
    const targetId = elements.columnRemovalTarget.value;
    if (current?.cards.length > 0 && !targetId) {
      showColumnValidation("Choose a destination for the tickets in this column.");
      return;
    }

    current?.cards.slice().forEach((card) => {
      model.moveCard(state.board, card.id, targetId);
    });
    state.config.columns = state.config.columns.filter((column) => column.id !== pending.id);
    state.pendingColumnRemoval = null;
    state.columnRemovalFocusTarget = null;
    elements.columnRemovalDialog.close();
    applyColumnChanges();
    const nextRow = elements.columnList.children[Math.min(pending.index, elements.columnList.children.length - 1)];
    (nextRow?.querySelector(".remove-column-button:not(:disabled)") || elements.addColumnButton).focus();
  }

  function applyColumnChanges() {
    try {
      state.board = model.reconfigureColumns(state.board, state.config.columns);
      if (!state.board.columns.some((column) => column.id === state.mobileColumn)) {
        state.mobileColumn = state.board.columns[0].id;
        clearMobileColumnIntent();
      }
      clearColumnValidation();
      markDirty("board");
      markDirty("config");
      renderAll();
    } catch (error) {
      showColumnValidation(error.message || String(error));
    }
  }

  function showColumnValidation(message) {
    elements.columnValidationMessage.textContent = message;
    elements.columnValidationMessage.hidden = false;
  }

  function clearColumnValidation() {
    elements.columnValidationMessage.textContent = "";
    elements.columnValidationMessage.hidden = true;
  }

  function createDirectoryRow(item, type) {
    const isPerson = type === "person";
    const row = document.createElement("div");
    row.className = `${type}-row`;
    const appearance = document.createElement("span");
    appearance.className = "directory-color";
    const marker = document.createElement("span");
    marker.className = isPerson ? "person-avatar" : "directory-swatch";
    marker.setAttribute("aria-hidden", "true");
    appearance.append(marker);
    const color = document.createElement("input");
    color.type = "color";
    color.value = item.color;
    color.title = `${item.name} colour`;
    color.setAttribute("aria-label", `${item.name} colour`);
    const updateColor = () => {
      const entry = directoryRows.get(row).item;
      if (entry.color === color.value) {
        return;
      }
      entry.color = color.value;
      appearance.style.setProperty("--person-color", sampleColor(color.value, entry.id));
      appearance.style.setProperty("--directory-color", sampleColor(color.value, entry.id));
      if (isPerson) paintPersonAvatar(marker, entry);
      markDirty("config");
      renderBoard();
      if (isPerson) renderBoardMembers();
      renderAnalytics();
    };
    color.addEventListener("input", updateColor);
    color.addEventListener("change", updateColor);

    const name = document.createElement("input");
    name.type = "text";
    name.value = item.name;
    name.maxLength = 80;
    name.setAttribute("aria-label", isPerson ? "Person name" : "Label name");
    if (isPerson) {
      name.addEventListener("input", (event) => {
        directoryRows.get(row).item.name = model.normalizeText(event.target.value);
        paintPersonAvatar(marker, directoryRows.get(row).item);
        color.title = `${event.target.value} colour`;
        color.setAttribute("aria-label", `${event.target.value} colour`);
        remove.title = `Remove ${event.target.value}`;
        remove.setAttribute("aria-label", `Remove ${event.target.value}`);
        markDirty("config");
        populateAssigneeFilter();
        populatePersonOptions();
        renderBoard();
        renderBoardMembers();
      });
      name.addEventListener("change", (event) => { event.target.value = model.normalizeText(event.target.value); });
    } else {
      name.addEventListener("change", (event) => changeEntityName(directoryRows.get(row).item, event.target));
    }

    const id = document.createElement("input");
    id.type = "text";
    id.value = item.id;
    id.maxLength = 50;
    id.pattern = "[a-z0-9][a-z0-9\\-]*";
    id.className = `${type}-id-input`;
    id.setAttribute("aria-label", isPerson ? "Person ID" : "Label ID");
    id.addEventListener("change", (event) => {
      const entry = directoryRows.get(row).item;
      if (isPerson) {
        changePersonId(entry, event.target);
      } else {
        changeEntityId(entry, event.target);
      }
      row.dataset.directoryId = entry.id;
    });

    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = `remove-${type}-button`;
    remove.textContent = "×";
    remove.title = `Remove ${item.name}`;
    remove.setAttribute("aria-label", `Remove ${item.name}`);
    remove.addEventListener("click", () => {
      const entry = directoryRows.get(row).item;
      if (isPerson) {
        removePerson(entry.id);
      } else {
        requestLabelRemoval(entry.id, remove);
      }
    });

    directoryRows.set(row, { item, fields: { color, name, id, remove, appearance },
      values: { color: item.color, name: item.name, id: item.id } });
    row.dataset.directoryId = item.id;
    appearance.append(color);
    const fields = document.createElement("div");
    fields.className = "directory-fields";
    fields.append(name, id);
    row.append(appearance, fields, remove);
    syncDirectoryRow(row, item);
    return row;
  }

  function changePersonId(person, input) {
    const previous = person.id;
    const next = input.value.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]*$/.test(next)) {
      input.value = previous;
      showError(new Error("Person IDs use lowercase letters, numbers, and hyphens."));
      return;
    }
    if (state.config.people.some((item) => item !== person && item.id === next)) {
      input.value = previous;
      showError(new Error(`The person ID ${next} already exists.`));
      return;
    }
    person.id = next;
    let updatedCards = 0;
    if (state.board) {
      state.board.columns.flatMap((column) => column.cards).forEach((card) => {
        if (card.detailValues.assignee === previous) {
          card.detailValues.assignee = next;
          updatedCards += 1;
        }
      });
    }
    markDirty("config");
    if (updatedCards > 0) markDirty("board");
    populateAssigneeFilter();
    populatePersonOptions();
    renderBoard();
  }

  function addPerson() {
    let suffix = state.config.people.length + 1;
    while (state.config.people.some((person) => person.id === `person-${suffix}`)) {
      suffix += 1;
    }
    state.config.people.push({
      id: `person-${suffix}`,
      name: "New person",
      color: "#7257b5",
    });
    markDirty("config");
    renderSettings();
    populateAssigneeFilter();
    populatePersonOptions();
    const lastRow = elements.peopleList.lastElementChild;
    lastRow?.querySelector("input[type='text']")?.select();
  }

  function personRemoveButton(id) {
    return [...elements.peopleList.children].find((row) => row.dataset.directoryId === id)?.querySelector(".remove-person-button");
  }

  function personTicketCount(id) {
    return state.board?.columns.flatMap((column) => column.cards).filter((card) => card.detailValues.assignee === id).length || 0;
  }

  function personRemovalError(person, usage) {
    showError(new Error(`${person.name} has ${usage} ticket${usage === 1 ? "" : "s"}. Give ${usage === 1 ? "it" : "them"} to someone else first.`));
  }

  async function removePerson(id) {
    const person = state.config.people.find((item) => item.id === id);
    if (!person) return;
    const usage = personTicketCount(id);
    if (usage > 0) {
      personRemovalError(person, usage);
      return;
    }
    if (!await showAppConfirmation({ title: `Remove ${person.name}?`,
      copy: "This person will no longer appear in the people list. No tickets use this person.",
      opener: personRemoveButton(id),
      actions: [{ id: "cancel", label: "Keep person", primary: true }, { id: "remove", label: "Remove person", danger: true }] })
        .then((answer) => answer === "remove")) {
      personRemoveButton(id)?.focus();
      return;
    }
    const index = state.config.people.findIndex((item) => item.id === id);
    if (index < 0) {
      showToast("This person is no longer in the people list.", "warning");
      elements.addPersonButton.focus();
      return;
    }
    const current = state.config.people[index];
    const currentUsage = personTicketCount(id);
    if (currentUsage > 0) {
      personRemovalError(current, currentUsage);
      personRemoveButton(id)?.focus();
      return;
    }
    state.config.people.splice(index, 1);
    markDirty("config");
    renderSettings();
    populateAssigneeFilter();
    populatePersonOptions();
    elements.addPersonButton.focus();
  }

  function changeEntityId(entity, input) {
    const previous = entity.id;
    const next = input.value.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]*$/.test(next)) {
      input.value = previous;
      showError(new Error("Label IDs use lowercase letters, numbers, and hyphens."));
      return;
    }
    if (state.config.entities.some((item) => item !== entity && normalizeDirectoryId(item.id) === next)) {
      input.value = previous;
      showError(new Error(`The label ID "${next}" is already used. Enter a unique label ID.`));
      return;
    }
    entity.id = next;
    let updatedCards = 0;
    if (state.board) {
      state.board.columns.flatMap((column) => column.cards).forEach((card) => {
        if (card.area === previous) {
          card.area = next;
          updatedCards += 1;
        }
      });
    }
    markDirty("config");
    if (updatedCards > 0) {
      markDirty("board");
    }
    populateAreaFilter();
    populateEntityOptions();
    renderBoard();
  }

  function changeEntityName(entity, input) {
    const previous = entity.name;
    const next = model.normalizeText(input.value);
    if (!next) {
      input.value = previous;
      showError(new Error("Label names cannot be blank. Enter a label name."));
      return;
    }
    const conflict = state.config.entities.find(
      (item) => item !== entity && normalizeLabelName(item.name) === normalizeLabelName(next),
    );
    if (conflict) {
      input.value = previous;
      showError(new Error(`A label named "${conflict.name}" already exists. Enter a different label name.`));
      return;
    }
    input.value = next;
    entity.name = next;
    markDirty("config");
    populateAreaFilter();
    populateEntityOptions();
    renderBoard();
    renderAnalytics();
  }

  function normalizeLabelName(name) {
    return typeof name === "string" ? name.trim().toLocaleLowerCase() : "";
  }

  function normalizeDirectoryId(id) {
    return typeof id === "string" ? id.trim().toLocaleLowerCase() : "";
  }

  function nextAvailableLabelName() {
    const names = new Set(state.config.entities.map((entity) => normalizeLabelName(entity.name)));
    let suffix = 1;
    let name = "New label";
    while (names.has(normalizeLabelName(name))) {
      suffix += 1;
      name = `New label ${suffix}`;
    }
    return name;
  }

  function nextAvailableLabelId() {
    const ids = new Set(state.config.entities.map((entity) => normalizeDirectoryId(entity.id)));
    let suffix = state.config.entities.length + 1;
    while (ids.has(`label-${suffix}`)) {
      suffix += 1;
    }
    return `label-${suffix}`;
  }

  function addEntity() {
    state.config.entities.push({
      id: nextAvailableLabelId(),
      name: nextAvailableLabelName(),
      color: "#2e6ea6",
    });
    markDirty("config");
    renderSettings();
    populateAreaFilter();
    populateEntityOptions();
    const lastRow = elements.entityList.lastElementChild;
    lastRow?.querySelector("input[type='text']")?.select();
  }

  function requestLabelRemoval(id, focusTarget) {
    const entity = state.config.entities.find((item) => item.id === id);
    if (!entity) {
      showError(new Error("Could not find the selected label. Reload the board and try again."));
      return;
    }
    const usage = state.board
      ? state.board.columns.flatMap((column) => column.cards).filter((card) => card.area === entity.id)
      : [];
    if (usage.length > 0) {
      showError(new Error(`${entity.name} has ${usage.length} ticket${usage.length === 1 ? "" : "s"}. Give ${usage.length === 1 ? "it" : "them"} another label first.`));
      return;
    }
    state.pendingLabelRemovalId = entity.id;
    state.labelRemovalFocusTarget = focusTarget;
    elements.labelRemovalMessage.textContent = `The ${entity.name} label will be removed. No tickets will be changed.`;
    elements.labelRemovalDialog.showModal();
  }

  function cancelLabelRemoval() {
    const focusTarget = state.labelRemovalFocusTarget;
    state.pendingLabelRemovalId = null;
    state.labelRemovalFocusTarget = null;
    if (elements.labelRemovalDialog.open) {
      elements.labelRemovalDialog.close();
    }
    if (focusTarget?.isConnected) {
      focusTarget.focus();
    }
  }

  function confirmLabelRemoval() {
    const id = state.pendingLabelRemovalId;
    const entity = state.config.entities.find((item) => item.id === id);
    if (!entity) {
      cancelLabelRemoval();
      showError(new Error("Could not find the selected label. Reload the board and try again."));
      return;
    }
    const usage = state.board
      ? state.board.columns.flatMap((column) => column.cards).filter((card) => card.area === entity.id)
      : [];
    if (usage.length > 0) {
      cancelLabelRemoval();
      showError(new Error(`${entity.name} has ${usage.length} ticket${usage.length === 1 ? "" : "s"}. Give ${usage.length === 1 ? "it" : "them"} another label first.`));
      return;
    }
    const index = state.config.entities.indexOf(entity);
    state.config.entities.splice(index, 1);
    if (elements.cardArea.value === entity.id) {
      elements.cardArea.value = "";
    }
    state.pendingLabelRemovalId = null;
    state.labelRemovalFocusTarget = null;
    elements.labelRemovalDialog.close();
    markDirty("config");
    renderSettings();
    populateAreaFilter();
    populateEntityOptions();
    renderBoard();
    renderAnalytics();
    const nextRemoveButton = elements.entityList.children[
      Math.min(index, elements.entityList.children.length - 1)
    ]?.querySelector(".remove-entity-button");
    (nextRemoveButton || elements.addEntityButton).focus();
    showToast(`${entity.name} removed from the label palette.`, "success");
  }

  function boardAccent(value) {
    return typeof value === "string" && /^#[\da-f]{6}$/i.test(value) && !["#e24a35", "#f56843"].includes(value.toLowerCase()) ? value : null;
  }

  function readableBoardAccent(accent, light) {
    const target = light ? 0.28 : 0.24;
    const parts = [1, 3, 5].map((index) => parseInt(accent.slice(index, index + 2), 16));
    let result = accent;
    for (let amount = 0; amount <= 1 && (light ? colorLuminance(result) > target : colorLuminance(result) < target); amount += 0.1) {
      result = `#${parts.map((part) => Math.round(part + ((light ? 0 : 255) - part) * amount).toString(16).padStart(2, "0")).join("")}`;
    }
    return result;
  }

  function boardButtonAccent(accent, light) {
    const page = light ? 1 : 0.008;
    const contrast = (value) => {
      const luminance = colorLuminance(value);
      return (Math.max(page, luminance) + 0.05) / (Math.min(page, luminance) + 0.05);
    };
    if (contrast(accent) >= 3) return accent;
    const parts = [1, 3, 5].map((index) => parseInt(accent.slice(index, index + 2), 16));
    let result = accent;
    for (let amount = 0.05; amount <= 1 && contrast(result) < 3.1; amount += 0.05) {
      result = `#${parts.map((part) => Math.round(part + ((light ? 0 : 255) - part) * amount).toString(16).padStart(2, "0")).join("")}`;
    }
    return result;
  }

  function applyConfig() {
    const accent = boardAccent(state.config.appearance?.accent);
    const density = state.config.appearance?.density || "comfortable";
    const root = document.documentElement.style;
    for (const name of ["--accent", "--accent-dark", "--accent-ink", "--board-accent", "--board-accent-light", "--board-accent-dark", "--board-tab-fill",
      "--board-button", "--board-button-hover", "--board-button-text", "--board-button-light", "--board-button-dark",
      "--board-button-hover-light", "--board-button-hover-dark", "--board-button-text-light", "--board-button-text-dark"]) root.removeProperty(name);
    if (accent) {
      root.setProperty("--board-accent", accent);
      root.setProperty("--board-accent-light", readableBoardAccent(accent, true));
      root.setProperty("--board-accent-dark", readableBoardAccent(accent, false));
      root.setProperty("--board-tab-fill", `color-mix(in srgb, ${accent} 22%, var(--card))`);
      for (const [name, light] of [["light", true], ["dark", false]]) {
        const paint = boardButtonAccent(accent, light);
        root.setProperty(`--board-button-${name}`, paint);
        root.setProperty(`--board-button-hover-${name}`, shadeColor(paint, light ? -18 : 18));
        root.setProperty(`--board-button-text-${name}`, avatarTextColor(paint));
      }
    }
    elements.appShell.dataset.density = density;
    elements.kanbanBoard.querySelectorAll('[data-column="doing"]').forEach((column) => column.style.setProperty("--column-color", accent ? "var(--board-accent-readable, var(--coral))" : "var(--coral)"));
    elements.mobileColumnTabs.querySelectorAll('[data-column="doing"]').forEach((tab) => tab.style.setProperty("--column-color", accent ? "var(--board-accent-readable, var(--coral))" : "var(--coral)"));
    elements.boardTitle.textContent = isDraft() ? "LedgerBoard" : state.config.workspace?.boardTitle || "LedgerBoard";
    elements.draftBoardTitle.textContent = standalone && state.config.workspace?.boardTitle === "Untitled board"
      ? "Untitled project" : state.config.workspace?.boardTitle || "Untitled project";
    const projectName = state.project
      ? entry?.projectName(state.project, state.board ? state.config.workspace?.boardTitle : "", diagramEditor?.store.getState().document?.title)
      : state.directoryFolderName && (directoryBlocked() || state.directoryFolderOpen && !state.board)
        ? directoryNeedsPermission() || boardTroubleState?.failure?.code === "permission" ? permissionProjectName() : state.directoryFolderName
      : state.board ? state.config.workspace?.boardTitle && state.config.workspace.boardTitle !== "Untitled board"
        ? state.config.workspace.boardTitle : state.rootName || "Untitled project" : "LedgerBoard";
    setProjectName(boardSwitch?.preview ? "Untitled project" : projectName || "Untitled project");
    if (boardSwitch?.preview) elements.draftBoardTitle.textContent = "Untitled project";
    const menuLabel = `${elements.projectName.textContent}, project menu${elements.boardActionsToggle.hasAttribute("data-update-available") ? " (update available)" : ""}`;
    if (elements.boardActionsToggle.getAttribute("aria-label") !== menuLabel) elements.boardActionsToggle.setAttribute("aria-label", menuLabel);
    renderBoardMembers();
    document.title = standalone && state.currentView === "home"
      ? "LedgerBoard · Put the diagram on the ticket."
      : standalone && (state.project || state.directoryFolderOpen || state.board)
        ? `LedgerBoard · ${projectName || "Untitled project"}`
        : isDraft()
        ? `LedgerBoard · ${elements.draftBoardTitle.textContent}`
        : elements.boardTitle.textContent;
  }

  function setProjectName(name) {
    // Replacing an identical text node can cancel a WebKit click between pointer down and up.
    setText(elements.projectName, name);
    if (standalone && state.currentView !== "home" && (state.project || state.directoryFolderOpen || state.board)) {
      document.title = `LedgerBoard · ${name || "Untitled project"}`;
    }
  }

  function setText(node, value) {
    if (node.textContent !== value) node.textContent = value;
  }

  function shadeColor(hex, amount) {
    const value = Number.parseInt(hex.slice(1), 16);
    const red = Math.max(0, Math.min(255, (value >> 16) + amount));
    const green = Math.max(0, Math.min(255, ((value >> 8) & 0xff) + amount));
    const blue = Math.max(0, Math.min(255, (value & 0xff) + amount));
    return `#${[red, green, blue].map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;
  }

  function openSettings(pane = "general", opener = document.activeElement) {
    if (state.currentView !== "settings") {
      state.settingsOpener = opener instanceof HTMLElement && opener.closest("#boardActionsMenu")
        ? elements.boardActionsToggle : opener instanceof HTMLElement ? opener : null;
    }
    closeBoardActions();
    setView("settings");
    showSettingsPane(pane);
  }

  function closeSettings() {
    if (state.currentView !== "settings") return;
    const opener = state.settingsOpener;
    setView(state.settingsContext);
    const target = opener?.isConnected && opener.getClientRects().length ? opener : elements.boardActionsToggle;
    if (target?.getClientRects().length) target.focus({ preventScroll: true });
  }

  function showSettingsPane(pane) {
    if (!["general", "people", "columns"].includes(pane)) return;
    state.settingsPane = pane;
    document.querySelectorAll(".settings-tab").forEach((button) => {
      const selected = button.dataset.settingsPane === pane;
      button.setAttribute("aria-selected", String(selected));
      button.tabIndex = selected ? 0 : -1;
    });
    elements.settingsContent.querySelectorAll(".settings-pane").forEach((section) => {
      section.hidden = section.id !== `settings${pane[0].toUpperCase()}${pane.slice(1)}Pane`;
    });
  }

  function placeDrawerNotices() {
    const target = elements.settingsView.open ? elements.settingsNoticeSlot
      : elements.cardDialog.open ? elements.cardNoticeSlot : null;
    for (const panel of [elements.externalChangeNotice, elements.repairButton]) {
      const destination = panel === elements.repairButton && target !== elements.settingsNoticeSlot ? null : target;
      if (destination && panel.parentElement !== destination) {
        if (!panel.drawerHome) panel.drawerHome = { parent: panel.parentElement, next: panel.nextSibling };
        destination.append(panel);
      } else if (!destination && panel.drawerHome) {
        const home = panel.drawerHome;
        home.parent.insertBefore(panel, home.next?.parentElement === home.parent ? home.next : null);
        delete panel.drawerHome;
      }
    }
  }

  function setView(view, { fromLocation = false, anchor, tab = false } = {}) {
    if (view === "diagrams" && projectRemovedEmpty) projectRemovedEmpty = false;
    if (tab && view === "diagrams" && state.currentView === "diagrams" && !elements.diagramsView.hidden && diagramEditor?.store.getState().open) {
      const gallery = ensureDiagrams().gallery;
      void gallery.showAll().then((closed) => {
        if (!closed) return;
        diagramReturnTicket = null;
        diagramReturnPanel = false;
        diagramTransitionFile = null;
        gallery.refreshChrome();
      });
      return;
    }
    if (sampleActive() && view === "home") {
      leaveSample({ fromLocation, home: true });
      return;
    }
    if (sampleActive() && view === "diagrams" && sampleRoute !== "diagram") {
      sampleRoute = "diagrams";
      if (diagramEditor?.sampleActive()) void diagramEditor.closeDiagram();
    }
    if (sampleActive() && ["board", "analytics"].includes(view)) {
      sampleRoute = view;
    }
    const previous = state.currentView;
    if (previous !== view && elements.cardDialog.open && !closeCardDialog({ restore: false })) return;
    if (previous !== view && !fromLocation) overlayHistory.clear(view === "settings" || previous === "settings" ? elements.settingsView : null);
    const boardTabTicket = tab && view === "board" && previous === "diagrams" ? diagramReturnTicket : null;
    if (tab && view === "board" && previous === "diagrams") {
      diagramReturnTicket = null;
      diagramReturnPanel = false;
      diagramTransitionFile = null;
    }
    if (view === "settings" && previous !== "settings") {
      if (["board", "analytics"].includes(previous)) state.settingsContext = previous;
      else state.settingsContext = "board";
      state.settingsPane = "general";
      if (!state.settingsOpener && document.activeElement instanceof HTMLElement
          && document.activeElement !== document.body) state.settingsOpener = document.activeElement;
    }
    state.currentView = view;
    const context = view === "settings" ? state.settingsContext : view;
    if (previous !== view) {
      closeBoardActions();
      closeFilters();
      hideMobileSearch();
    }
    elements.boardView.hidden = context !== "board";
    elements.analyticsView.hidden = context !== "analytics";
    elements.diagramsView.hidden = view !== "diagrams";
    syncBoardTroubleSurface();
    if (["board", "diagrams", "analytics"].includes(view) && directoryNeedsPermission()) showDirectoryPermission();
    startScreen?.show(view, { fromLocation, anchor });
    if (view === "settings") {
      elements.settingsView.hidden = false;
      if (!elements.settingsView.open) elements.settingsView.showModal();
      elements.settingsView.scrollTop = 0;
      placeDrawerNotices();
    } else if (elements.settingsView.open) {
      elements.settingsView.close();
      elements.settingsView.hidden = true;
      state.settingsOpener = null;
      placeDrawerNotices();
    } else {
      elements.settingsView.hidden = true;
    }
    placeWorkspaceControls();
    if (standalone && view === "home") document.title = "LedgerBoard · Put the diagram on the ticket.";
    else if (standalone && previous === "home") applyConfig();
    labelBoardSaveControls(view === "diagrams");
    document.querySelectorAll(".view-tab").forEach((button) => {
      const active = button.dataset.view === view || button.dataset.view === context;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-pressed", String(active));
    });
    elements.boardAnalyticsButton.setAttribute("aria-pressed", String(context === "analytics"));
    if (view === "settings") {
      renderSettings();
      showSettingsPane(state.settingsPane);
    }
    if (context === "analytics") {
      renderAnalytics();
      renderAnalyticsMode();
      if (previous !== view && !directoryBlocked() && !boardTroubleState) {
        elements.analyticsView.scrollTop = 0;
        (state.analyticsDetails ? elements.analyticsTitle : elements.overviewTitle).focus({ preventScroll: true });
      }
    }
    if (view !== "analytics") elements.analyticsDrilldownPanel.hidden = true;
    if (view === "diagrams" && !directoryBlocked() && (initialDirectoryKnown || state.board || state.project || !standalone)) {
      const diagrams = ensureDiagrams();
      const started = diagrams.gallery.ensureStarted();
      if (!standalone) void started.then(() => entry?.ready());
      diagrams.editor.show();
      diagrams.gallery.refreshChrome();
    }
    if (previous === "home" && view !== "home") {
      if (projectBoardConflict) window.requestAnimationFrame(() => showPendingProjectBoardConflict());
      if (projectConflicts.size) window.requestAnimationFrame(() => openPendingProjectConflict());
    }
    refreshProjectDeletionNotice();
    if (standalone && view === "board" && initialDirectoryKnown) showInitialEmpty();
    if (context === "board" && !state.board && state.diagramWorkspace) renderBoard({ animate: false });
    if (context === "board" && state.board) {
      revealMobileColumn({ instant: true });
      layoutBoardMembers();
      restoreSuspendedCard();
      if (previous === "home") entry?.ready("Board ready.");
      if (previous === "home" && state.quickAddNode?.isConnected) state.quickAddNode.querySelector("textarea")?.focus({ preventScroll: true });
      if (previous === "diagrams" && !sampleActive()) {
        const file = diagramEditor?.store.getState().file;
        void diagramLinks.refresh(file?.fileId ? { fileId: file.fileId } : {});
        const ticket = boardTabTicket || diagramReturnTicket;
        const panel = diagramReturnPanel;
        diagramReturnTicket = null;
        diagramReturnPanel = false;
        if (ticket && model.findCard(state.board, ticket)) {
          if (panel && !fromLocation) openCardDialog(ticket);
          else focusCard(ticket);
        }
      }
    }
    if (!fromLocation && view !== "settings") {
      if (!sampleActive()) {
        overlayHistory.route(() => {
          if (diagramGallery) diagramGallery.updateView(view, { anchor });
          else navigation.write(view === "home" && anchor !== undefined ? anchor || "home" : view);
        });
      } else if (["diagrams", "board", "analytics"].includes(view)) {
        overlayHistory.route(() => navigation.write(view === "diagrams" ? "example/diagrams"
          : view === "analytics" ? "example/analytics" : "example"));
      }
    }
    updateSampleFooter();
  }

  // Diagrams save themselves, so beside the diagram's own save chip the board's status and
  // manual save button are named for the board to avoid two competing "saved" signals.
  function labelBoardSaveControls(diagrams) {
    elements.saveStateScope.hidden = !diagrams;
    elements.saveButton.textContent = diagrams ? "Save board" : isDraft() && !state.project ? "Save in tab" : "Save now";
    if (diagrams) elements.saveButton.title = "Save the board's Markdown files now. Diagrams save on their own.";
    else elements.saveButton.removeAttribute("title");
  }

  function renderAnalytics() {
    if (!state.board) {
      return;
    }

    startupMark("analytics-start");
    if (!elements.analyticsForecastDate.value) elements.analyticsForecastDate.value = defaultForecastDate();
    if (!state.analyticsDetails) renderAnalyticsOverview();
    syncAnalyticsFilterOptions();
    syncAnalyticsControls();
    if (elements.analyticsRange.value === "custom") {
      const start = elements.analyticsStartDate.value;
      const end = elements.analyticsEndDate.value;
      const message = start && end && start > end ? "The end date must be on or after the start date."
        : start && end && (Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86400000 >= 3660
          ? "Choose a period of ten years or less." : "";
      if (message) {
        if (elements.analyticsEndDate.validationMessage !== message) {
          elements.analyticsEndDate.setCustomValidity(message);
          showToast(message, "error");
        }
        return;
      }
    }
    elements.analyticsEndDate.setCustomValidity("");
    const analytics = model.buildAnalytics(state.board, analyticsHistoryEvents(), analyticsOptions());
    state.analytics = analytics;
    if (!state.analyticsDetails) {
      updateAnalyticsSummary();
      return;
    }
    syncAnalyticsDrilldown();
    renderAnalyticsHeadline(analytics);
    renderAnalyticsMetrics(analytics);
    elements.statusTotal.textContent = `${analytics.wip.total} open tickets`;
    elements.completedWorkTotal.textContent = `${analytics.completedWork.total} finished`;
    elements.analyticsRangeSummary.textContent = `${formatShortDateKey(analytics.metadata.range.start)} to ${formatShortDateKey(analytics.metadata.range.end)}`;
    const hasMoves = analyticsHistoryEvents().some((event) => event.event !== "baseline");
    const historySince = analyticsHistorySince();
    elements.analyticsCoverage.textContent = hasMoves
      ? `Counted from the moves since ${formatShortDate(historySince)}.`
      : "No moves yet.";

    renderStatusChart(analytics);
    renderPriorityChart(analytics);
    renderCompletedWorkChart(analytics);
    renderEntityChart(analytics);
    renderCumulativeFlow(analytics);
    renderAgingWork(analytics);
    renderWorkload(analytics);
    renderTimeInStatus(analytics);
    renderWorthALook(analytics);
    renderForecast(analytics);
    renderRecentActivity(analytics);
    renderAnalyticsContext(analytics);
    startupMark("analytics-ready");
  }

  function setAnalyticsDetails(details) {
    if (state.analyticsDetails === details) return;
    state.analyticsDetails = details;
    closeAnalyticsMore();
    closeAnalyticsFilters();
    clearAnalyticsDrilldown();
    renderAnalyticsMode();
    renderAnalytics();
    elements.analyticsView.scrollTop = 0;
    window.scrollTo(0, 0);
    if (details) elements.analyticsTitle.focus({ preventScroll: true });
    else elements.overviewTitle.focus({ preventScroll: true });
  }

  function renderAnalyticsMode() {
    elements.analyticsOverview.hidden = state.analyticsDetails;
    elements.analyticsDetails.hidden = !state.analyticsDetails;
    elements.analyticsDetailedToggle.setAttribute("aria-pressed", String(state.analyticsDetails));
    elements.analyticsOverviewToggle.setAttribute("aria-pressed", String(!state.analyticsDetails));
    document.querySelector(".reports-period").hidden = !state.analyticsDetails;
    elements.analyticsMoreButton.parentElement.hidden = !state.analyticsDetails;
    elements.analyticsScopeValue.textContent = state.analyticsDetails ? "Reports" : "All tickets";
    if (state.analyticsDetails && state.analyticsDrilldown) elements.analyticsDrilldownPanel.hidden = false;
  }

  function analyticsPeriod(analytics, { previous = false } = {}) {
    const range = analytics.metadata.range;
    if (elements.analyticsRange.value === "custom") return previous ? `the ${range.days} days before` : `between ${formatChartDate(range.start, true)} and ${formatChartDate(range.end, true)}`;
    return previous ? `the ${range.days} days before` : `the last ${range.days} days`;
  }

  function analyticsInPeriod(analytics) {
    return elements.analyticsRange.value === "custom" ? analyticsPeriod(analytics) : `in ${analyticsPeriod(analytics)}`;
  }

  function analyticsCardIds(cards) {
    return [...new Set(cards.map((card) => typeof card === "string" ? card : card.id).filter(Boolean))];
  }

  function analyticsHistorySince() {
    return analyticsHistoryEvents().reduce((earliest, event) => !earliest || Date.parse(event.at) < Date.parse(earliest) ? event.at : earliest, null);
  }

  function analyticsButton(label, ids, { title, key, className = "" } = {}) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = className;
    button.textContent = label;
    button.dataset.reportKey = key || label;
    button.addEventListener("click", () => showAnalyticsDrilldown(title || label, analyticsCardIds(ids), button));
    return button;
  }

  function analyticsHeadlineButton(label, ids, title, key) {
    const button = analyticsButton(label, ids, { title, key });
    const copy = document.createElement("span");
    copy.textContent = label;
    button.replaceChildren(copy);
    button.setAttribute("aria-label", label);
    button.setAttribute("role", "button");
    return button;
  }

  function renderAnalyticsHeadline(analytics) {
    const open = analytics.wip.cards;
    const waiting = analytics.cards.filter((card) => card.columnId === "blocked");
    const finished = analytics.daily.flatMap((bucket) => bucket.completedCardIds);
    const hasMoves = analyticsHistoryEvents().some((event) => event.event !== "baseline");
    const difference = analytics.comparison.completionChange;
    const historySince = analyticsHistorySince();
    const compare = historySince && boardDateKey(historySince) <= analytics.metadata.range.previousStart
      && (analytics.completedInRange > 0 || analytics.comparison.previous.completed > 0);
    const headline = elements.analyticsTitle;
    headline.replaceChildren();
    headline.append(analyticsHeadlineButton(`${open.length} ${open.length === 1 ? "ticket is" : "tickets are"} open${waiting.length ? "," : "."}`, open, `${open.length} open`, "headline-open"));
    if (waiting.length) headline.append(" ", analyticsHeadlineButton(`${waiting.length} of them waiting.`, waiting, `${waiting.length} waiting`, "headline-waiting"));
    headline.append(" ");
    if (!hasMoves) {
      headline.append("Finished tickets are counted from the first move on.");
      return;
    }
    headline.append(analyticsHeadlineButton(analytics.completedInRange ? `${analytics.completedInRange} ${analytics.completedInRange === 1 ? "was" : "were"} finished` : "None were finished", finished, `${analytics.completedInRange} finished`, "headline-finished"));
    headline.append(` ${analyticsInPeriod(analytics)}${compare ? "," : "."}`);
    if (compare) {
      if (!analytics.completedInRange) headline.append(` ${analytics.comparison.previous.completed} in ${analyticsPeriod(analytics, { previous: true })}.`);
      else if (difference) headline.append(` ${Math.abs(difference)} ${difference > 0 ? "more" : "fewer"} than in ${analyticsPeriod(analytics, { previous: true })}.`);
      else headline.append(` the same as in ${analyticsPeriod(analytics, { previous: true })}.`);
    }
  }

  function renderAnalyticsMetrics(analytics) {
    const open = analytics.wip.cards;
    const waiting = analytics.cards.filter((card) => card.columnId === "blocked");
    const aging = analytics.aging.stale;
    const finished = analytics.daily.flatMap((bucket) => bucket.completedCardIds);
    const created = analytics.daily.flatMap((bucket) => bucket.createdCardIds);
    const oldest = analytics.aging.items[0];
    const metric = (id, value, detail, ids, title) => {
      const node = elements[id];
      node.querySelector("strong").textContent = value;
      if (detail !== undefined) node.querySelector("small").textContent = detail;
      node.classList.toggle("is-none", value === "–");
      if (ids) node.onclick = () => showAnalyticsDrilldown(title || `${ids.length} tickets`, analyticsCardIds(ids), node);
    };
    metric("metricActive", String(analytics.active), "on the board now", open, `${analytics.active} open`);
    const waitingName = statusLabel("blocked");
    metric("metricBlocked", String(analytics.blocked), waitingName === "blocked" ? "in the waiting column" : `in ${waitingName}`, waiting, `${analytics.blocked} waiting`);
    metric("metricAging", !aging.length && analytics.aging.unknown.length ? "–" : String(aging.length), oldest === undefined ? analytics.aging.unknown.length ? `${analytics.aging.unknown.length} ${analytics.aging.unknown.length === 1 ? "ticket has" : "tickets have"} no move into its column yet` : "no moves yet" : `the oldest for ${oldest.lowerBound ? "at least " : ""}${formatAge(oldest.ageDays)}`, aging, `${aging.length} not moved for 14 days`);
    metric("metricCompletedRange", String(analytics.completedInRange), analyticsInPeriod(analytics), finished, `${analytics.completedInRange} finished`);
    const changed = analyticsCardIds([...created, ...finished]);
    metric("metricNetWork", formatSignedNumber(analytics.comparison.netWorkChange), `${created.length} added, ${finished.length} finished`, changed, `${changed.length} added or finished`);
    const done = state.board.columns.find((column) => column.id === "done");
    const doing = state.board.columns.find((column) => column.id === "doing");
    elements.metricRework.querySelector("span").textContent = done ? `Came back from ${done.label}` : "Came back from finished";
    elements.metricCycle.querySelector("span").textContent = doing && done ? `Usual time from ${doing.label} to ${done.label}` : "Usual time to finish";
    metric("metricRework", String(analytics.reworkCount), analyticsInPeriod(analytics), analytics.reopenedCardIds, `${analytics.reworkCount} came back from ${done?.label || "finished"}`);
    metric("metricCycle", analytics.medianCycleDays === null ? "–" : formatDuration(analytics.medianCycleDays), analytics.medianCycleDays === null ? doing && done ? `no moves from ${doing.label} to ${done.label}` : "needs a column for work and a finished column" : "half of them were faster");
    metric("metricForecast", analytics.forecast.available ? formatForecastRange(analytics.forecast) : "–", analytics.forecast.available ? forecastPace(analytics.forecast) : forecastMissing(analytics));
    elements.analyticsForecastLabel.textContent = `by ${formatForecastDate(elements.analyticsForecastDate.value)}`;
  }

  function forecastMissing(analytics) {
    const missing = [];
    if (analytics.rangeDays < 14) missing.push(`${14 - analytics.rangeDays} more days of moves`);
    if (analytics.completedInRange < 5) missing.push(`${5 - analytics.completedInRange} more finished tickets`);
    if (missing.length) return `needs ${missing.join(" and ")}`;
    return "needs a steadier record of finished tickets";
  }

  function formatAge(days) {
    const whole = Math.floor(days);
    return whole < 1 ? "less than a day" : `${whole} ${whole === 1 ? "day" : "days"}`;
  }

  function syncAnalyticsControls() {
    for (const control of [elements.analyticsSearch, elements.analyticsStatus, elements.analyticsPriority, elements.analyticsArea, elements.analyticsAssignee]) {
      control.parentElement.dataset.set = String(Boolean(control.value));
    }
    elements.analyticsClear.hidden = ![elements.analyticsSearch, elements.analyticsStatus, elements.analyticsPriority, elements.analyticsArea, elements.analyticsAssignee].some((control) => control.value);
    const selected = [elements.analyticsSearch, elements.analyticsStatus, elements.analyticsPriority, elements.analyticsArea, elements.analyticsAssignee].filter((control) => control.value).length;
    elements.analyticsFiltersToggle.dataset.set = String(selected > 0);
    elements.analyticsFiltersToggle.querySelector("span").textContent = selected ? ` (${selected})` : "";
    elements.analyticsShowNames.setAttribute("aria-checked", String(elements.analyticsShowAssignees.checked));
    for (const button of document.querySelectorAll("[data-aggregation]")) button.setAttribute("aria-pressed", String(button.dataset.aggregation === elements.analyticsAggregation.value));
    updateAnalyticsRangeVisibility();
  }

  function syncAnalyticsAggregation() {
    const custom = elements.analyticsRange.value === "custom";
    const days = custom && elements.analyticsStartDate.value && elements.analyticsEndDate.value
      ? (Date.parse(`${elements.analyticsEndDate.value}T00:00:00Z`) - Date.parse(`${elements.analyticsStartDate.value}T00:00:00Z`)) / 86400000 + 1
      : Number(elements.analyticsRange.value);
    if (Number.isFinite(days) && days > 0) elements.analyticsAggregation.value = days >= 30 ? "week" : "day";
  }

  function toggleAnalyticsMore() {
    if (!elements.analyticsMoreMenu.hidden) { closeAnalyticsMore(true); return; }
    elements.analyticsMoreMenu.hidden = false;
    elements.analyticsMoreButton.setAttribute("aria-expanded", "true");
    elements.analyticsMoreMenu.querySelector("button").focus();
  }

  function closeAnalyticsMore(restore = false) {
    if (elements.analyticsMoreMenu.hidden) return;
    elements.analyticsMoreMenu.hidden = true;
    elements.analyticsMoreButton.setAttribute("aria-expanded", "false");
    if (restore) elements.analyticsMoreButton.focus();
  }

  function handleAnalyticsMoreKeydown(event) {
    const buttons = [...elements.analyticsMoreMenu.querySelectorAll("button")];
    const index = buttons.indexOf(document.activeElement);
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : (index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
    buttons[next].focus();
  }

  function closeAnalyticsFilters() {
    const mobile = window.matchMedia("(max-width: 760px)").matches;
    elements.analyticsFiltersToggle.setAttribute("aria-expanded", "false");
    if (mobile && elements.analyticsFilterFields.contains(document.activeElement)) elements.analyticsFiltersToggle.focus();
  }

  function syncAnalyticsPlacement() {
    const period = document.querySelector(".reports-period");
    const mobile = window.matchMedia("(max-width: 760px)").matches;
    const target = mobile ? elements.analyticsMobilePeriod : elements.boardAnalyticsTools;
    if (period.parentElement === target) return;
    if (mobile) target.append(period);
    else target.insertBefore(period, elements.analyticsMoreButton.parentElement);
  }

  function renderAnalyticsOverview() {
    const overview = model.buildAnalyticsOverview(state.board);
    const percent = `${overview.percent}%`;
    elements.overviewCompletionCount.textContent = !overview.completionColumn ? "No finished column configured."
      : overview.total ? `${overview.completed} of ${overview.total} ${overview.total === 1 ? "ticket" : "tickets"} finished`
        : "No tickets on this board yet.";
    elements.overviewProgress.style.setProperty("--pct", percent);
    elements.overviewProgress.setAttribute("aria-label", overview.completionColumn ? `${percent} finished` : "No finished column configured");
    elements.overviewProgress.querySelector("strong").textContent = percent;
    const completion = overview.completionColumn;
    elements.overviewCompletedLink.disabled = !completion || overview.completed === 0;
    elements.overviewCompletedLink.onclick = completion ? () => showTicketScope({ column: completion.id }) : null;
    elements.overviewColumns.replaceChildren(...overview.columns.map((column, index) => {
      const row = overviewChartRow(column.label, column.count, overview.total, overviewColumnTone(column.id, index),
        () => showTicketScope({ column: column.id }));
      row.dataset.overviewColumn = column.id;
      return row;
    }));

    const workload = new Map(overview.workload.map((item) => [item.assignee, item.cardIds]));
    const people = new Map(state.config.people.map((person) => [person.id, person]));
    for (const assignee of workload.keys()) {
      if (assignee && !people.has(assignee)) people.set(assignee, getPerson(assignee));
    }
    const rows = [...people.values()].map((person) => {
      const row = overviewChartRow(
        person.name, workload.get(person.id)?.length || 0, overview.total - overview.completed,
        sampleColor(person.color, person.id), () => showTicketScope({ assignee: person.id, open: true }), person, true,
      );
      row.dataset.overviewAssignee = person.id;
      return row;
    });
    const unassigned = overviewChartRow(
      "No one yet", workload.get(null)?.length || 0, overview.total - overview.completed,
      "var(--overview-slate)", () => showTicketScope({ assignee: null, open: true }), null, true,
    );
    unassigned.dataset.overviewAssignee = "__unassigned__";
    rows.push(unassigned);
    elements.overviewWorkload.replaceChildren(...rows);

    const cards = new Map();
    if (overview.critical.length) {
      for (const column of state.board.columns) {
        for (const card of column.cards) cards.set(card.id, card);
      }
    }
    const critical = overview.critical.map((id) => cards.get(id)).filter(Boolean);
    elements.overviewCritical.replaceChildren(...critical.map((card) => createCardElement(card, true)));
    if (!critical.length) {
      const empty = document.createElement("p");
      empty.className = "overview-empty";
      empty.textContent = "No open P1 tickets.";
      elements.overviewCritical.append(empty);
    }
  }

  function overviewColumnTone(id, index) {
    const tones = { inbox: "slate", next: "slate", doing: "warm", blocked: "review", done: "green" };
    return tones[id] ? `var(--overview-${tones[id]})` : columnColor(id, index);
  }

  function overviewChartRow(name, count, total, color, action, person, open = false) {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "overview-row";
    row.style.setProperty("--tone", color);
    row.setAttribute("aria-label", `${name}: ${count} ${open ? "open " : ""}${count === 1 ? "ticket" : "tickets"}`);
    const label = document.createElement("span");
    label.className = "overview-row-label";
    if (person) {
      const avatar = document.createElement("span");
      avatar.className = "overview-avatar person-avatar";
      paintPersonAvatar(avatar, person);
      avatar.title = person.name;
      label.append(avatar);
    }
    const title = document.createElement("span");
    title.textContent = name;
    const value = document.createElement("strong");
    value.textContent = String(count);
    label.append(title, " ", value);
    const track = document.createElement("span");
    track.className = "overview-bar";
    const fill = document.createElement("i");
    fill.style.width = `${100 * count / Math.max(total, 1)}%`;
    track.append(fill);
    row.append(label, track);
    row.addEventListener("click", action);
    return row;
  }

  function updateAnalyticsSummary() {
    if (!state.board) return;
    const active = state.board.columns.flatMap((column) => column.cards).filter((card) => !card.checked).length;
    elements.statusTotal.textContent = `${active} open tickets`;
  }

  function analyticsOptions() {
    const customRange = elements.analyticsRange.value === "custom";
    const selected = (element) => element.value ? [element.value] : [];
    return {
      days: customRange ? undefined : Number.parseInt(elements.analyticsRange.value, 10) || 30,
      startDate: customRange ? elements.analyticsStartDate.value : undefined,
      endDate: customRange ? elements.analyticsEndDate.value : undefined,
      timeZone: state.config.workspace.timezone,
      aggregation: elements.analyticsAggregation.value,
      forecastDate: elements.analyticsForecastDate.value,
      filters: {
        statuses: selected(elements.analyticsStatus),
        priorities: selected(elements.analyticsPriority),
        areas: selected(elements.analyticsArea),
        assignees: selected(elements.analyticsAssignee),
        search: elements.analyticsSearch.value,
      },
    };
  }

  function analyticsHistoryEvents() {
    if (!state.dirtyBoard) {
      return state.historyEvents;
    }

    const persistedBoard = model.parseBoard(state.boardSource);
    const pendingEvents = model.diffBoardEvents(
      persistedBoard,
      state.board,
      new Date().toISOString(),
      state.duplicateSources,
      undefined,
      pendingReorderedCardIds(),
    );
    return [...state.historyEvents, ...pendingEvents];
  }

  function pendingReorderedCardIds() {
    return [...new Set([
      ...state.reorderedCardIds,
      ...(state.pendingSave?.reorderedCardIds || []),
      ...(state.retryPending?.reorderedCardIds || []),
    ])];
  }

  function restoreReorderedCardIds(pending) {
    pending?.reorderedCardIds?.forEach((id) => state.reorderedCardIds.add(id));
  }

  function syncAnalyticsFilterOptions() {
    const cards = state.board.columns.flatMap((column) => column.cards);
    const statuses = state.board.columns.map((column) => ({ value: column.id, label: column.label }));
    const entities = state.config.entities
      .map((entity) => ({ value: entity.id, label: entity.name }))
      .sort((left, right) => left.label.localeCompare(right.label));
    const includeNames = elements.analyticsShowAssignees.checked;
    const people = state.config.people
      .map((person) => ({ value: person.id, label: person.name }))
      .sort((left, right) => left.label.localeCompare(right.label))
      .map((person, index) => ({ value: person.value, label: includeNames ? person.label : `Person ${index + 1}` }));
    const configured = new Set(people.map((person) => person.value));
    for (const card of cards) if (card.detailValues.assignee && !configured.has(card.detailValues.assignee)) {
      people.push({ value: card.detailValues.assignee, label: includeNames ? getPerson(card.detailValues.assignee).name : `Person ${people.length + 1}` });
      configured.add(card.detailValues.assignee);
    }
    populateAnalyticsSelect(elements.analyticsStatus, "Any column", statuses);
    populateAnalyticsSelect(elements.analyticsArea, "Any label", entities);
    populateAnalyticsSelect(elements.analyticsAssignee, "Anyone", [
      { value: "unassigned", label: "No one yet" },
      ...people,
    ]);
  }

  function populateAnalyticsSelect(select, allLabel, options) {
    const selected = select.value;
    const values = options.map((option) => option.value);
    select.replaceChildren();
    const all = document.createElement("option");
    all.value = "";
    all.textContent = allLabel;
    select.append(all);
    options.forEach((option) => {
      const element = document.createElement("option");
      element.value = option.value;
      element.textContent = option.label;
      select.append(element);
    });
    select.value = values.includes(selected) ? selected : "";
    select.title = select.selectedOptions[0]?.textContent || "";
  }

  function updateAnalyticsRangeVisibility() {
    const customRange = elements.analyticsRange.value === "custom";
    elements.analyticsCustomRange.hidden = !customRange;
    if (customRange && !elements.analyticsEndDate.value) {
      const today = boardDateKey(new Date());
      const start = new Date(`${today}T00:00:00Z`);
      start.setUTCDate(start.getUTCDate() - 29);
      elements.analyticsStartDate.value = start.toISOString().slice(0, 10);
      elements.analyticsEndDate.value = today;
    }
  }

  function exportAnalytics() {
    if (!state.board) return;
    if (!ticketPanel.flush({ focus: true })) return;
    renderAnalytics();
    const analytics = state.analytics;
    const includeAssignees = elements.analyticsShowAssignees.checked;
    const exportData = {
      schemaVersion: 1,
      generatedAt: new Date().toISOString(),
      board: state.rootName,
      filters: exportAnalyticsMetadata(analytics.metadata, includeAssignees),
      definitions: analytics.definitions,
      boardHealth: {
        total: analytics.total,
        active: analytics.active,
        done: analytics.done,
        blocked: analytics.blocked,
        completionRate: analytics.completionRate,
        completedInRange: analytics.completedInRange,
        createdInRange: analytics.createdInRange,
        netWorkChange: analytics.comparison.netWorkChange,
        reopenedInRange: analytics.reworkCount,
      },
      distribution: {
        status: analytics.status,
        priority: analytics.priority,
        labels: analytics.labels,
        entities: analytics.labels,
      },
      throughput: exportThroughput(analytics.throughput),
      cumulativeFlow: analytics.cumulativeFlow,
      leadTime: analytics.leadTime,
      cycleTime: analytics.cycleTime,
      timeInStatus: analytics.timeInStatus,
      quality: analytics.quality.summary,
      workload: exportWorkload(analytics.workload, includeAssignees),
      forecast: analytics.forecast,
    };
    const blob = new Blob([JSON.stringify(exportData, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "ledgerboard-analytics.json";
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
    showToast("Downloaded the filtered numbers. No board data was sent anywhere.", "success");
  }

  function exportWorkload(workload, includeAssignees) {
    if (includeAssignees) {
      return workload.map(({ assignee, active, blocked, completed }) => ({ assignee, active, blocked, completed }));
    }
    return aggregateHiddenWorkload(workload).map(({ assignee, active, blocked, completed }) => ({
      assignee,
      active,
      blocked,
      completed,
    }));
  }

  function exportAnalyticsMetadata(metadata, includeAssignees) {
    return {
      ...metadata,
      filters: {
        ...metadata.filters,
        assignees: includeAssignees
          ? metadata.filters.assignees
          : metadata.filters.assignees.map((assignee) => assignee === "unassigned" ? "unassigned" : "assigned"),
      },
    };
  }

  function exportThroughput(throughput) {
    return throughput.map((bucket) => ({
      key: bucket.key,
      activity: bucket.activity,
      created: bucket.created,
      completed: bucket.completed,
      reopened: bucket.reopened,
    }));
  }

  function renderAnalyticsContext(analytics) {
    elements.analyticsHealthSummary.textContent = `${analytics.active} open, ${analytics.blocked} waiting, and ${analytics.completedInRange} finished.`;
    elements.analyticsDefinitions.replaceChildren();
    const column = (id) => statusLabel(id);
    const definitions = [
      ["Days", `Days begin at midnight in the board's time zone, ${analytics.metadata.timeZone}.`],
      ["Open", analytics.completedWork.column ? `Every ticket that is not in ${column("done")}.` : "Every ticket; there is no finished column."],
      ["Finished", analytics.completedWork.column ? `A ticket counts each time it moves to ${column("done")}.` : "A ticket counts when it moves to a finished column; none is set."],
      ["Moves", "Moves are written down from the day the board starts here. What happened before is not guessed."],
      ["Not moved", 'Since the ticket came to its column. "At least" means that it was already there when the first move was written down.'],
      ["Usual time", 'Half were faster, half slower. "Nearly always under": 85 of 100 stayed below it.'],
      ["What could be finished", "From the number finished each week. It needs two weeks and five finished tickets, and it is an estimate."],
    ];
    definitions.forEach(([name, definition]) => {
      const item = document.createElement("p");
      const label = document.createElement("strong");
      label.textContent = `${name}: `;
      item.append(label, document.createTextNode(definition));
      elements.analyticsDefinitions.append(item);
    });
  }

  function renderStatusChart(analytics) {
    elements.statusChart.replaceChildren();
    const wip = analytics.wip;
    if (wip.total === 0) {
      elements.statusChart.append(createAnalyticsEmpty("No open tickets match these filters."));
      setupAnalyticsChart(elements.statusChart, []);
      return;
    }
    const track = document.createElement("div");
    track.className = "status-track";
    wip.columns.forEach((column) => {
      const count = wip.status[column.id];
      if (count === 0) return;
      const ids = wip.cards.filter((card) => card.columnId === column.id).map((card) => card.id);
      const segment = createAnalyticsAction(
        `${count} in ${column.label}`,
        "status-segment",
        ids,
      );
      segment.className = "status-segment";
      segment.dataset.status = column.id;
      segment.style.setProperty("--status-color", reportsColumnColor(column.id, currentColumns().findIndex((item) => item.id === column.id)));
      segment.style.flex = `${count} 1 0`;
      segment.setAttribute("aria-label", `${column.label}: ${count} ${count === 1 ? "ticket" : "tickets"}`);
      track.append(segment);
    });

    const legend = document.createElement("div");
    legend.className = "status-legend";
    wip.columns.forEach((column) => {
      const count = wip.status[column.id];
      const item = createAnalyticsAction(
        `${count} in ${column.label}`,
        "status-legend-item",
        wip.cards.filter((card) => card.columnId === column.id).map((card) => card.id),
        true,
      );
      item.className = "status-legend-item";
      item.tabIndex = -1;
      item.style.setProperty("--legend-color", reportsColumnColor(column.id, currentColumns().findIndex((item) => item.id === column.id)));
      item.setAttribute("aria-label", `${column.label} ${count} ${count === 1 ? "ticket" : "tickets"}`);
      const swatch = document.createElement("i");
      const label = document.createElement("span");
      label.textContent = column.label;
      const value = document.createElement("strong");
      value.textContent = String(count);
      item.append(swatch, label, " ", value);
      legend.append(item);
    });
    elements.statusChart.append(track, legend);
    setupAnalyticsChart(elements.statusChart, [...track.querySelectorAll("button")].map((button) => [button]), {
      label: "Open tickets by column. Use left and right arrow keys.",
    });
  }

  function renderPriorityChart(analytics) {
    elements.priorityChart.replaceChildren();
    const wip = analytics.wip;
    if (wip.total === 0) {
      elements.priorityChart.append(createAnalyticsEmpty("No open tickets match these filters."));
      setupAnalyticsChart(elements.priorityChart, []);
      return;
    }
    const colors = { P1: "var(--coral)", P2: "var(--priority-p2)", P3: "var(--status-slate)", P4: "var(--status-blue)" };
    const maximum = Math.max(1, ...Object.values(wip.priority));
    Object.entries(wip.priority).forEach(([priority, count]) => {
      if (!count) return;
      elements.priorityChart.append(createAnalyticsBar(
        priority,
        count,
        maximum,
        colors[priority],
        wip.cards.filter((card) => card.priority === priority).map((card) => card.id),
        { priority },
      ));
    });
    setupAnalyticsChart(elements.priorityChart, [...elements.priorityChart.querySelectorAll("button")].map((button) => [button]), {
      label: "Open tickets by priority. Use up and down arrow keys.", vertical: true,
    });
  }

  function renderEntityChart(analytics) {
    const wip = analytics.wip;
    const entries = Object.entries(wip.labels)
      .sort((left, right) => right[1] - left[1] || getEntity(left[0]).name.localeCompare(getEntity(right[0]).name));
    const maximum = Math.max(1, ...entries.map(([, count]) => count));
    renderAnalyticsBars(elements.entityChart, elements.entityChartMore, entries, {
      empty: "No open tickets have a label in these filters.",
      label: "Open tickets by label. Use up and down arrow keys.",
      render: ([area, count]) => {
        const entity = getEntity(area);
        return createAnalyticsBar(
          entity.name,
          count,
          maximum,
          sampleColor(entity.color, entity.id),
          wip.cards.filter((card) => card.area === area).map((card) => card.id),
          { entity },
        );
      },
    });
  }

  function renderAnalyticsBars(target, more, rows, options) {
    target.replaceChildren();
    const expanded = target.dataset.expanded === "true";
    const visible = expanded ? rows : rows.slice(0, ANALYTICS_BAR_LIMIT);
    if (!visible.length) target.append(createAnalyticsEmpty(options.empty));
    else visible.forEach((row) => target.append(options.render(row)));
    more.hidden = rows.length <= ANALYTICS_BAR_LIMIT;
    more.textContent = expanded ? "Show fewer" : `Show all ${rows.length}`;
    more.setAttribute("aria-expanded", String(expanded && !more.hidden));
    more.onclick = () => {
      target.dataset.expanded = String(!expanded);
      renderAnalyticsBars(target, more, rows, options);
    };
    setupAnalyticsChart(target, [...target.querySelectorAll("button")].map((button) => [button]), {
      label: options.label, vertical: true,
    });
  }

  function createAnalyticsBar(labelText, value, maximum, color, cardIds, { priority, entity, person } = {}) {
    const row = createAnalyticsAction(`${value} ${labelText}`, "analytics-bar-row", cardIds, value > 0);
    row.className = "analytics-bar-row";
    if (entity) row.title = labelText;
    const label = document.createElement("span");
    label.className = "reports-bar-label";
    label.title = labelText;
    if (priority) {
      const indicator = document.createElement("span");
      indicator.className = "card-priority";
      indicator.dataset.priority = priority;
      const bars = document.createElement("span");
      bars.className = "priority-bars";
      for (let index = 0; index < 4; index += 1) {
        const part = document.createElement("i");
        if (index < 5 - Number(priority.slice(1))) part.className = "on";
        bars.append(part);
      }
      indicator.append(bars);
      label.append(indicator);
    } else if (entity) {
      const chip = document.createElement("span");
      chip.className = "card-entity";
      chip.style.setProperty("--entity-color", color);
      const dot = document.createElement("i");
      dot.className = "entity-swatch";
      const name = document.createElement("span");
      name.textContent = labelText;
      chip.append(dot, name);
      label.append(chip);
    } else if (person) {
      const avatar = document.createElement("span");
      avatar.className = "overview-avatar person-avatar";
      paintPersonAvatar(avatar, person);
      label.append(avatar);
    } else if (labelText === "No one yet") {
      const dot = document.createElement("i");
      dot.className = "reports-person-empty";
      label.append(dot);
    }
    if (!entity) {
      const name = document.createElement("span");
      name.textContent = labelText;
      label.append(name);
    }
    const track = document.createElement("div");
    track.className = "analytics-bar-track";
    const fill = document.createElement("div");
    fill.className = "analytics-bar-fill";
    fill.style.width = `${(value / maximum) * 100}%`;
    fill.style.setProperty("--bar-color", color);
    track.append(fill);
    const count = document.createElement("strong");
    count.textContent = String(value);
    row.append(label, track, count);
    return row;
  }

  function createAnalyticsAction(label, className, cardIds, allowEmpty = false, title = label) {
    if (typeof cardIds !== "function" && !cardIds?.length && !allowEmpty) {
      const item = document.createElement("div");
      item.className = className;
      item.title = label;
      return item;
    }
    const button = document.createElement("button");
    button.type = "button";
    button.className = className;
    button.title = label;
    button.dataset.reportKey = label;
    button.addEventListener("click", () => showAnalyticsDrilldown(title, analyticsCardIds(typeof cardIds === "function" ? cardIds() : cardIds || []), button));
    return button;
  }

  function setupAnalyticsChart(target, rows, { label, vertical = false } = {}) {
    const buttons = rows.flat();
    if (!buttons.length) {
      target.removeAttribute("tabindex");
      target.onkeydown = null;
      return;
    }
    target.tabIndex = 0;
    target.setAttribute("role", "group");
    if (label) target.setAttribute("aria-label", label);
    buttons.forEach((button) => { button.tabIndex = -1; });
    target.onkeydown = (event) => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const active = event.target.closest("button");
      const index = buttons.indexOf(active);
      if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "Enter"].includes(event.key)) return;
      if (event.key === "Enter" && active) return;
      event.preventDefault();
      if (event.key === "Enter" && event.target === target) {
        buttons[0].focus({ preventScroll: true });
        return;
      }
      if (event.key === "Home" || event.key === "End") {
        (event.key === "Home" ? buttons[0] : buttons.at(-1)).focus({ preventScroll: true });
        return;
      }
      let next;
      if (index < 0) next = ["ArrowLeft", "ArrowUp"].includes(event.key) ? buttons.at(-1) : buttons[0];
      else if (vertical) {
        if (!["ArrowUp", "ArrowDown"].includes(event.key)) return;
        next = buttons[Math.max(0, Math.min(buttons.length - 1, index + (event.key === "ArrowDown" ? 1 : -1)))];
      } else {
        const groupIndex = rows.findIndex((row) => row.includes(active));
        const group = rows[groupIndex];
        const itemIndex = group.indexOf(active);
        if (event.key === "ArrowUp" || event.key === "ArrowDown") {
          const offset = event.key === "ArrowUp" ? -1 : 1;
          next = group[Math.max(0, Math.min(group.length - 1, itemIndex + offset))];
        } else {
          const offset = event.key === "ArrowRight" ? 1 : -1;
          const nextGroup = (offset > 0 ? rows.slice(groupIndex + 1) : rows.slice(0, groupIndex).reverse()).find((items) => items.length);
          if (!nextGroup) return;
          next = nextGroup[Math.min(itemIndex, nextGroup.length - 1)];
        }
      }
      next?.focus({ preventScroll: true });
    };
  }

  function renderCompletedWorkChart(analytics) {
    elements.throughputChart.replaceChildren();
    const { completedWork } = analytics;
    if (completedWork.total === 0) {
      elements.throughputChart.append(createAnalyticsEmpty(
        "No finished tickets were recorded in this period.",
      ));
      return;
    }
    const maximum = Math.max(4, ...completedWork.throughput.map((bucket) => bucket.completed));
    const chart = document.createElement("div");
    chart.className = "reports-bars";
    completedWork.throughput.forEach((bucket, index) => {
      const day = createAnalyticsAction(
        `${bucket.completed} finished on ${formatChartDate(bucket.key)}`,
        "activity-day completed-work-period activity-bar",
        bucket.completedCardIds,
        bucket.completed > 0,
      );
      day.className = "activity-day completed-work-period activity-bar";
      day.dataset.value = String(bucket.completed);
      day.dataset.date = bucket.key;
      day.title = `${formatChartDate(bucket.key)}: ${bucket.completed} finished`;
      if (bucket.completed) day.setAttribute("aria-label", day.title);
      else day.setAttribute("aria-hidden", "true");
      const completed = document.createElement("div");
      completed.className = "completed-bar";
      completed.style.height = `${(bucket.completed / maximum) * 100}%`;
      day.append(completed);
      chart.append(day);
    });
    elements.throughputChart.append(chart, analyticsAxis(completedWork.throughput.map((bucket) => bucket.key)));
    setupAnalyticsChart(chart, [...chart.querySelectorAll(".activity-day")].map((day) => day.matches("button") ? [day] : []), {
      label: "Finished tickets by period. Use left and right arrow keys.",
    });
  }

  function renderCumulativeFlow(analytics) {
    elements.cumulativeFlow.replaceChildren();
    state.analyticsFlowTable = null;
    if (analytics.cumulativeFlow.every((row) => row.known === 0)) {
      elements.cumulativeFlow.append(createAnalyticsEmpty(
        "No moves in this period yet.",
      ));
      return;
    }
    const first = analytics.cumulativeFlow.findIndex((row) => row.known > 0);
    const rows = analytics.cumulativeFlow.slice(first);
    const columns = currentColumns().slice().sort((left, right) => Number(left.id === "done") - Number(right.id === "done") || Number(right.id === "inbox") - Number(left.id === "inbox"));
    const chart = document.createElement("div");
    chart.className = "reports-flow";
    const maximum = Math.max(1, ...rows.map((row) => row.known));
    const flowRows = rows.length > 90 ? rows.filter((row, index) => index === 0 || index === rows.length - 1 || new Date(`${row.date}T00:00:00Z`).getUTCDay() === 0) : rows;
    flowRows.forEach((row) => {
      const day = document.createElement("div");
      day.className = "reports-flow-day";
      day.dataset.date = row.date;
      day.title = formatChartDate(row.date);
      day.style.height = `${row.known / maximum * 100}%`;
      for (const column of columns) {
        const count = row[column.id];
        if (!count) continue;
        const action = createAnalyticsAction(
          `${count} in ${column.label} on ${formatChartDate(row.date)}`,
          "reports-flow-segment",
          () => analyticsFlowTickets(analytics, row.date, column.id),
          true,
        );
        action.dataset.reportKey = `flow-${row.date}-${column.id}`;
        action.dataset.value = String(count);
        action.dataset.column = column.id;
        action.style.flexGrow = String(count);
        action.style.setProperty("--flow-color", reportsColumnColor(column.id, currentColumns().findIndex((item) => item.id === column.id)));
        action.setAttribute("aria-label", `${column.label}: ${count} on ${formatChartDate(row.date)}`);
        day.append(action);
      }
      chart.append(day);
    });
    elements.cumulativeFlow.append(chart, analyticsAxis(flowRows.map((row) => row.date)));
    setupAnalyticsChart(chart, [...chart.querySelectorAll(".reports-flow-day")].map((day) => [...day.querySelectorAll("button")]), {
      label: "Tickets by day and column. Use left and right for days and up and down for columns.",
    });
    const table = document.createElement("div");
    table.className = "reports-flow-table";
    elements.cumulativeFlow.append(table);
    state.analyticsFlowTable = () => {
      if (table.childElementCount) return;
      renderAnalyticsTable(
        table,
        ["Date", ...columns.map((column) => column.label), "Known tickets"],
        rows.map((row) => [
          formatChartDate(row.date),
          ...columns.map((column) => String(row[column.id])),
          String(row.known),
        ]),
        "No moves in this period yet.",
        undefined,
        rows.map((row) => Object.fromEntries([
          ...columns.map((column, index) => [index + 1, { label: `${row[column.id]} in ${column.label} on ${formatChartDate(row.date)}`, ids: () => analyticsFlowTickets(analytics, row.date, column.id) }]),
          [columns.length + 1, { label: `${row.known} known on ${formatChartDate(row.date)}`, ids: () => analyticsFlowTickets(analytics, row.date) }],
        ])),
      );
    };
    if (elements.cumulativeFlow.classList.contains("show-table")) state.analyticsFlowTable();
  }

  function analyticsAxis(dates) {
    const axis = document.createElement("div");
    axis.className = "reports-axis";
    const points = dates.length <= 3 ? dates : [dates[0], dates[Math.floor(dates.length / 2)], dates.at(-1)];
    for (const date of points) {
      const label = document.createElement("span");
      label.textContent = formatChartDate(date);
      axis.append(label);
    }
    return axis;
  }

  function analyticsFlowTickets(analytics, date, column) {
    const states = new Map();
    for (const event of analytics.cumulativeFlowEvents) {
      if (event.date > date) break;
      if (event.event === "moved" && event.from && event.from === event.to) continue;
      if (event.event === "deleted") states.delete(event.card);
      else if (event.to) states.set(event.card, event.to);
    }
    return [...states.entries()].filter(([, status]) => !column || status === column).map(([card]) => card);
  }

  function renderAgingWork(analytics) {
    elements.agingWork.replaceChildren();
    if (analytics.aging.items.length === 0) {
      elements.agingWork.append(createAnalyticsEmpty(
        analytics.aging.unknown.length > 0
          ? "These tickets have no move into their current column yet."
          : "No open tickets match these filters.",
      ));
      return;
    }
    analytics.aging.items.slice(0, 5).forEach((item) => {
      const row = createAnalyticsAction(
        `${item.id}: ${item.title}, ${formatAge(item.ageDays)} in ${statusLabel(item.columnId)}`,
        "analytics-record",
        [item.id],
      );
      const id = document.createElement("span");
      id.className = "reports-ticket-id";
      id.textContent = item.id;
      const heading = document.createElement("strong");
      heading.textContent = item.title;
      const detail = document.createElement("span");
      detail.className = "reports-record-detail";
      detail.textContent = `${item.lowerBound ? "at least " : ""}${formatAge(item.ageDays)} in ${statusLabel(item.columnId)}`;
      row.append(id, heading, detail);
      elements.agingWork.append(row);
    });
    if (analytics.aging.unknown.length > 0) {
      const unknown = document.createElement("p");
      unknown.className = "analytics-note";
      unknown.textContent = `${analytics.aging.unknown.length} ${analytics.aging.unknown.length === 1 ? "ticket has" : "tickets have"} no move into their current column yet.`;
      elements.agingWork.append(unknown);
    }
  }

  function renderWorkload(analytics) {
    const includeAssignees = elements.analyticsShowAssignees.checked;
    const rows = includeAssignees ? analytics.workload : aggregateHiddenWorkload(analytics.workload);
    const maximum = Math.max(1, ...rows.map((item) => item.active));
    renderAnalyticsBars(elements.workload, elements.workloadMore, rows, {
      empty: "No open tickets match these filters.",
      label: "Open tickets by person. Use up and down arrow keys.",
      render: (item) => {
        const person = includeAssignees && item.assignee !== "unassigned" ? getPerson(item.assignee) : null;
        const name = item.assignee === "unassigned" ? "No one yet" : includeAssignees ? person.name : "People";
        const row = createAnalyticsBar(name, item.active, maximum, "var(--ink-3)", item.cardIds, { person });
        row.title = `${name}: ${item.active} open, ${item.blocked} waiting, ${item.completed} finished`;
        if (item.completed || item.blocked) {
          const detail = document.createElement("span");
          detail.className = "visually-hidden";
          detail.textContent = `${item.blocked} waiting, ${item.completed} finished`;
          row.append(detail);
        }
        return row;
      },
    });
  }

  function aggregateHiddenWorkload(workload) {
    const grouped = new Map();
    workload.forEach((item) => {
      const key = item.assignee === "unassigned" ? "unassigned" : "assigned";
      const target = grouped.get(key) || {
        assignee: key === "unassigned" ? "unassigned" : "Assigned work",
        active: 0,
        blocked: 0,
        completed: 0,
        cardIds: [],
      };
      target.active += item.active;
      target.blocked += item.blocked;
      target.completed += item.completed;
      target.cardIds.push(...item.cardIds);
      grouped.set(key, target);
    });
    return [...grouped.values()];
  }

  function displayAssignee(assignee, includeAssignees) {
    if (!includeAssignees) return "People";
    return getPerson(assignee).name;
  }

  function renderTimeInStatus(analytics) {
    const rows = analytics.timeInStatus.filter((item) => item.count > 0);
    if (!rows.length) {
      elements.timeInStatus.replaceChildren(createAnalyticsEmpty("No time in a column yet."));
      return;
    }
    renderAnalyticsTable(elements.timeInStatus, ["Column", "Usually", "Nearly always under"],
      rows.map((item) => [statusLabel(item.status), formatDuration(item.medianDays), formatDuration(item.p85Days, true)]),
      "No time in a column yet.");
  }

  function renderWorthALook(analytics) {
    elements.qualityChecks.replaceChildren();
    elements.insights.replaceChildren();
    const items = [];
    const insights = new Map(analytics.insights.map((insight) => [insight.id, insight]));
    const add = (key, text, cards, target = elements.insights) => {
      if (!text) return;
      items.push({ key, text, ids: analyticsCardIds(cards || []), target });
    };
    const limit = insights.get("wip-limit");
    if (limit) add("wip-limit", `${limit.cardIds.length} ${limit.cardIds.length === 1 ? "ticket is" : "tickets are"} in ${statusLabel("doing")} at the same time.`, limit.cardIds);
    const unassigned = analytics.quality.unassigned;
    if (unassigned.length) add("unassigned", `${unassigned.length} open ${unassigned.length === 1 ? "ticket belongs" : "tickets belong"} to no one yet.`, unassigned, elements.qualityChecks);
    const issues = analytics.quality.historyIssues;
    if (issues.length) add("history", `${issues.length} ${issues.length === 1 ? "move does" : "moves do"} not agree with the move before it.`, issues.map((item) => item.card), elements.qualityChecks);
    const duplicates = analytics.quality.duplicates.flat();
    if (duplicates.length) add("duplicates", `${duplicates.length} open tickets share a title.`, duplicates, elements.qualityChecks);
    const missing = analytics.quality.missingDescriptions;
    if (missing.length) add("missing", `${missing.length} open ${missing.length === 1 ? "ticket has" : "tickets have"} no description.`, missing, elements.qualityChecks);
    const noRecent = analytics.quality.stale.filter((card) => !analytics.aging.stale.some((item) => item.id === card.id));
    if (noRecent.length) add("no-recent", `${noRecent.length} open ${noRecent.length === 1 ? "ticket has" : "tickets have"} no recent move.`, noRecent, elements.qualityChecks);
    const queue = insights.get("growing-queue");
    if (queue) add("queue", `${statusLabel("next")} grew from ${analytics.cumulativeFlow[0].next} to ${analytics.cumulativeFlow.at(-1).next} tickets.`, queue.cardIds);
    const throughput = insights.get("throughput-change");
    if (throughput && analyticsHistorySince() && boardDateKey(analyticsHistorySince()) <= analytics.metadata.range.previousStart) add("throughput", `${Math.abs(analytics.comparison.completionChange)} fewer tickets were finished than in ${analyticsPeriod(analytics, { previous: true })}.`, analytics.previousCompletedCardIds);
    elements.analyticsWorth.hidden = !items.length;
    for (const item of items) {
      const row = document.createElement("div");
      row.className = "reports-insight";
      row.dataset.insight = item.key;
      const copy = document.createElement("span");
      copy.id = `reports-insight-${item.key}`;
      copy.textContent = item.text;
      row.append(copy);
      if (item.ids.length) {
        const action = analyticsButton("Show them", item.ids, { title: item.text.replace(/[.]$/, ""), key: `insight-${item.key}` });
        action.className = "reports-insight-action";
        action.setAttribute("aria-describedby", copy.id);
        row.append(action);
      }
      row.style.order = String(items.indexOf(item));
      item.target.append(row);
    }
  }

  function renderForecast(analytics) {
    elements.forecast.replaceChildren();
    if (!analytics.forecast.available) {
      elements.forecast.append(createAnalyticsEmpty(forecastMissing(analytics) + "."));
      return;
    }
    const summary = document.createElement("p");
    const weeks = Math.max(1, Math.floor(analytics.rangeDays / 7));
    const pace = `if work goes on as in the last ${weeks} ${weeks === 1 ? "week" : "weeks"}`;
    summary.textContent = analytics.forecast.whatCanFinish <= analytics.active
      ? `About ${analytics.forecast.whatCanFinish} of the ${analytics.active} open tickets, ${pace}.`
      : `About ${analytics.forecast.whatCanFinish} tickets at this pace; ${analytics.active} are open now, ${pace}.`;
    elements.forecast.append(summary);
  }

  function renderRecentActivity(analytics) {
    elements.recentActivity.replaceChildren();
    if (analytics.recent.length === 0) {
      elements.recentActivity.append(createAnalyticsEmpty(
        "No changes were recorded in this period.",
      ));
      return;
    }

    analytics.recent.slice(0, 6).forEach((event) => {
      const row = createAnalyticsAction(`${event.card}: ${event.title}`, "activity-event recent-event", [event.card]);
      row.className = "activity-event recent-event";
      const id = document.createElement("span");
      id.className = "reports-ticket-id";
      id.textContent = event.card;
      const title = document.createElement("strong");
      title.textContent = event.title;
      const detail = document.createElement("span");
      detail.className = "reports-record-detail";
      const description = eventDescription(event);
      if (description) detail.append(`${description}, `);
      const time = document.createElement("time");
      time.dateTime = event.at;
      time.textContent = formatEventTime(event.at);
      detail.append(time);
      row.append(id, title, detail);
      elements.recentActivity.append(row);
    });
  }

  function showAnalyticsDrilldown(title, cardIds, opener = document.activeElement) {
    state.analyticsDrilldown = {
      title, cardIds, context: analyticsDrilldownContext(),
      boardSource: state.boardSource, configSource: state.configSource, historySource: state.historySource,
    };
    if (opener instanceof HTMLElement) state.analyticsOpener = { node: opener, id: opener.id, key: opener.dataset.reportKey };
    elements.analyticsDrilldownPanel.hidden = false;
    renderAnalyticsDrilldown(title, cardIds);
    elements.analyticsDrilldownTitle.focus({ preventScroll: true });
  }

  function analyticsDrilldownContext() {
    return JSON.stringify([
      state.rootName, state.storageMode, state.boardRevision, state.configRevision,
      analyticsOptions(), elements.analyticsShowAssignees.checked,
    ]);
  }

  function clearAnalyticsDrilldown({ close = false } = {}) {
    const focused = elements.analyticsDrilldownPanel.contains(document.activeElement);
    state.analyticsDrilldown = null;
    if (close || state.currentView !== "analytics" || !state.analyticsDetails) {
      elements.analyticsDrilldownPanel.hidden = true;
    }
    elements.analyticsDrilldownTitle.textContent = "Tickets";
    elements.analyticsDrilldown.replaceChildren(createAnalyticsEmpty(
      "Choose a number or a bar to see its tickets.",
    ));
    if (focused && !elements.analyticsDrilldownPanel.hidden) elements.analyticsDrilldownTitle.focus({ preventScroll: true });
  }

  function closeAnalyticsDrilldown() {
    const opener = state.analyticsOpener;
    clearAnalyticsDrilldown({ close: true });
    const target = opener?.node?.isConnected ? opener.node
      : opener?.id ? document.getElementById(opener.id)
        : opener?.key ? [...elements.analyticsDetails.querySelectorAll("[data-report-key]")].find((node) => node.dataset.reportKey === opener.key) : null;
    if (target?.isConnected && (target.getClientRects().length || [...target.children].some((child) => child.getClientRects().length))) target.focus({ preventScroll: true });
    else if (state.analyticsDetails) elements.analyticsTitle.focus({ preventScroll: true });
    state.analyticsOpener = null;
  }

  function syncAnalyticsDrilldown() {
    const selection = state.analyticsDrilldown;
    if (!selection) return;
    if (selection.context !== analyticsDrilldownContext() || selection.boardSource !== state.boardSource
        || selection.configSource !== state.configSource || selection.historySource !== state.historySource) {
      clearAnalyticsDrilldown();
      return;
    }
    renderAnalyticsDrilldown(selection.title, selection.cardIds);
  }

  function renderAnalyticsDrilldown(title, cardIds) {
    elements.analyticsDrilldown.replaceChildren();
    const ids = new Set(cardIds || []);
    const current = new Map(state.board.columns.flatMap((column) => column.cards.map((card) => [card.id, card])));
    const cards = [...ids].map((id) => current.get(id)).filter(Boolean);
    const completion = /^(\d+) finished(?: on (.+))?$/.exec(title);
    const panelTitle = completion && cards.length !== Number(completion[1])
      ? `${cards.length} ${cards.length === 1 ? "ticket" : "tickets"}, finished ${completion[1]} times${completion[2] ? ` on ${completion[2]}` : ""}`
      : title.replace(/[.]$/, "");
    elements.analyticsDrilldownTitle.textContent = panelTitle;
    if (cards.length === 0) {
      elements.analyticsDrilldown.append(createAnalyticsEmpty(
        "There are no current tickets to open here. A ticket may have been deleted.",
      ));
      return;
    }
    cards.forEach((card) => {
      const row = createCardElement(card, true);
      row.classList.add("reports-ticket");
      row.dataset.analyticsCardId = card.id;
      if (card.detailValues.assignee && !elements.analyticsShowAssignees.checked) {
        row.querySelector(".card-assignee").textContent = "Person";
        row.querySelector(".card-assignee").removeAttribute("title");
        row.setAttribute("aria-label", [getEntity(card.area).name, card.id, card.title, card.detailValues.description, card.priority, "Person"].filter(Boolean).join(", "));
      }
      const colon = document.createElement("span");
      colon.className = "visually-hidden";
      colon.textContent = ":";
      row.querySelector(".card-id").append(colon);
      elements.analyticsDrilldown.append(refreshCardDiagram(card, row));
    });
  }

  function renderAnalyticsTable(target, headers, rows, emptyCopy, cardIdsByRow, actionsByCell) {
    target.replaceChildren();
    if (rows.length === 0) {
      target.append(createAnalyticsEmpty(emptyCopy));
      return;
    }
    const table = document.createElement("table");
    const head = document.createElement("thead");
    const headRow = document.createElement("tr");
    headers.forEach((header) => {
      const cell = document.createElement("th");
      cell.scope = "col";
      cell.textContent = header;
      headRow.append(cell);
    });
    head.append(headRow);
    const body = document.createElement("tbody");
    rows.forEach((cells, index) => {
      const row = document.createElement("tr");
      cells.forEach((value, cellIndex) => {
        const cell = document.createElement("td");
        const actionData = actionsByCell?.[index]?.[cellIndex];
        if (actionData && Number(value) > 0) {
          const action = createAnalyticsAction(actionData.label, "analytics-table-action", actionData.ids, true);
          action.textContent = value;
          cell.append(action);
        } else if (cardIdsByRow?.[index]?.length && cellIndex === 0) {
          const action = createAnalyticsAction(value, "analytics-table-action", cardIdsByRow[index]);
          action.textContent = value;
          cell.append(action);
        } else {
          cell.textContent = value;
        }
        row.append(cell);
      });
      body.append(row);
    });
    table.append(head, body);
    target.append(table);
  }

  function formatSignedNumber(value) {
    return value > 0 ? `+${value}` : String(value);
  }

  function formatForecastRange(forecast) {
    if (!forecast.available) return "–";
    const { earliest, latest } = forecast.finishRangeWeeks;
    if (earliest === null) return "–";
    const now = boardDateKey(new Date());
    const date = (weeks) => {
      const date = new Date(`${now}T00:00:00Z`);
      date.setUTCDate(date.getUTCDate() + weeks * 7);
      return date;
    };
    const month = (value) => new Intl.DateTimeFormat("en-GB", { month: "short", timeZone: "Etc/UTC" }).format(value);
    const year = (value) => value.getUTCFullYear();
    const current = Number(now.slice(0, 4));
    const first = date(earliest);
    if (latest === null) return `${month(first)}${year(first) === current ? "" : ` ${year(first)}`} or later`;
    const last = date(latest);
    if (month(first) === month(last) && year(first) === year(last)) return `${month(first)}${year(first) === current ? "" : ` ${year(first)}`}`;
    if (year(first) === year(last)) return `${month(first)} to ${month(last)}${year(first) === current ? "" : ` ${year(first)}`}`;
    return `${month(first)} ${year(first)} to ${month(last)} ${year(last)}`;
  }

  function forecastPace(forecast) {
    const { earliest, latest } = forecast.finishRangeWeeks;
    if (latest === null) return `${earliest} ${earliest === 1 ? "week" : "weeks"} or longer at the present pace`;
    return `${earliest === latest ? earliest : `${earliest} to ${latest}`} ${latest === 1 ? "week" : "weeks"} at the present pace`;
  }

  function formatDuration(value, upper = false) {
    if (value === null) return "–";
    const whole = upper ? Math.ceil(value) : Math.round(value);
    return whole < 1 ? "less than a day" : `${whole} ${whole === 1 ? "day" : "days"}`;
  }

  function eventDescription(event) {
    const parts = [];
    const changeNames = { assignee: "person", area: "label", status: "column", column: "column", priority: "priority", title: "title", description: "description" };
    const person = (id) => id ? elements.analyticsShowAssignees.checked ? getPerson(id).name : "Person" : "No one yet";
    if (event.event === "created") parts.push("Added");
    if (event.event === "moved") {
      parts.push(event.from === event.to ? `Reordered in ${statusLabel(event.to)}` : `${statusLabel(event.from)} to ${statusLabel(event.to)}`);
    }
    if (event.event === "updated" && event.changes?.includes("assignee")) {
      const previous = person(event.previousAssignee);
      const current = person(event.assignee);
      const otherChanges = event.changes.filter((change) => change !== "assignee");
      parts.push(`Person: ${previous} → ${current}`);
      if (otherChanges.length) parts.push(`Updated ${otherChanges.map((change) => changeNames[change] || change).join(", ")}`);
    } else if (event.event === "updated") {
      parts.push(`Updated ${(event.changes || []).map((change) => changeNames[change] || change).join(", ")}`);
    }
    if (event.event === "deleted") parts.push(`Deleted from ${statusLabel(event.from)}`);
    return parts.join(" · ");
  }

  function statusLabel(status) {
    return currentColumns().find((column) => column.id === status)?.label || status;
  }

  function createAnalyticsEmpty(message) {
    const empty = document.createElement("div");
    empty.className = "analytics-empty";
    empty.textContent = message;
    return empty;
  }

  function formatShortDate(timestamp) {
    const timeZone = model.resolveAnalyticsTimeZone(state.config.workspace.timezone);
    return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone })
      .format(new Date(timestamp));
  }

  function formatChartDate(dateKey, full = false) {
    if (/^\d{4}-\d{2}$/.test(dateKey)) {
      return new Intl.DateTimeFormat("en-GB", { month: "short", year: "numeric", timeZone: "Etc/UTC" })
        .format(new Date(`${dateKey}-01T00:00:00Z`));
    }
    return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: full ? "long" : "short", timeZone: "Etc/UTC" })
      .format(new Date(`${dateKey}T00:00:00Z`));
  }

  function formatShortDateKey(dateKey) {
    return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Etc/UTC" })
      .format(new Date(`${dateKey}T00:00:00Z`));
  }

  function formatForecastDate(dateKey) {
    const year = dateKey.slice(0, 4) === boardDateKey(new Date()).slice(0, 4) ? undefined : "numeric";
    return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year, timeZone: "Etc/UTC" })
      .format(new Date(`${dateKey}T00:00:00Z`));
  }

  function defaultForecastDate() {
    const [year, month] = boardDateKey(new Date()).split("-").map(Number);
    return new Date(Date.UTC(year, month + 1, 0)).toISOString().slice(0, 10);
  }

  function formatEventTime(timestamp) {
    const date = new Date(timestamp);
    const key = boardDateKey(date);
    const today = boardDateKey(new Date());
    const yesterday = new Date(`${today}T00:00:00Z`);
    yesterday.setUTCDate(yesterday.getUTCDate() - 1);
    const timeZone = model.resolveAnalyticsTimeZone(state.config.workspace.timezone);
    if (key === today || key === yesterday.toISOString().slice(0, 10)) {
      const time = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone }).format(date);
      return `${key === today ? "today" : "yesterday"} ${time}`;
    }
    const year = key.slice(0, 4) === today.slice(0, 4) ? undefined : "numeric";
    return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year, timeZone }).format(date);
  }

  function boardDateKey(timestamp) {
    const date = new Date(timestamp);
    const timeZone = model.resolveAnalyticsTimeZone(state.config.workspace.timezone);
    const formatter = new Intl.DateTimeFormat("en-US", { year: "numeric", month: "2-digit", day: "2-digit", timeZone });
    const parts = Object.fromEntries(formatter.formatToParts(date).filter((part) => part.type !== "literal").map((part) => [part.type, part.value]));
    return `${parts.year}-${parts.month}-${parts.day}`;
  }

  function markDirty(target, { autosave = true, ticketMove = false } = {}) {
    state.autoSaveEligible = autosave;
    state.mergeAutoBlocked = false;
    if (state.project) projectSaveIdentity();
    if (target === "board") {
      if (!state.dirtyBoard && !state.dirtyConfig) {
        state.autoSaveMove = ticketMove;
      } else if (!ticketMove) {
        state.autoSaveMove = false;
      }
      state.dirtyBoard = true;
      state.boardRevision += 1;
    } else {
      state.autoSaveMove = false;
      state.dirtyConfig = true;
      state.configRevision += 1;
    }
    refreshMergeConflictDrafts();
    updateDirtyState();
    if (state.project) snapshotProject();
    if (sampleActive()) {
      updateSaveState("sample", "Interactive preview", "Changes stay in this tab until you reload.");
      return;
    }
    if (!autosave) {
      updateSaveState("pending", "Unsaved changes", "Review the changes before saving");
      return;
    }
    if (state.saveInFlight) {
      state.saveQueued = true;
      return;
    }
    scheduleAutosave();
  }

  function refreshMergeConflictDrafts() {
    if (!state.mergeConflicts.length) return;
    const conflicts = state.mergeConflicts.map((conflict) => conflict.kind === "id-collision" && conflict.scope === "ticket"
      ? { ...conflict, local: model.findCard(state.board, conflict.ticketId)?.card ?? null } : conflict);
    state.mergeConflicts = conflicts;
    if (!state.project) persistFileQuestions();
    renderMergeConflicts();
  }

  function updateDirtyState() {
    scheduleUpdateSafetyCheck();
    const dirty = state.dirtyBoard || state.dirtyConfig || ticketPanel.pending();
    const retryBlocked = state.storageRecovery?.canRetry === false;
    elements.saveButton.disabled = !dirty || state.saveInFlight || retryBlocked;
    elements.projectSaveButton.hidden = !state.board || sampleActive() || isDraft() || elements.saveButton.disabled;
    elements.saveButton.hidden = sampleActive() || !state.board || elements.saveButton.disabled || state.currentView === "diagrams";
    if (state.mergeConflicts.some(model.fieldQuestion)) elements.saveButton.hidden = true;
    elements.exportBundleButton.hidden = ![
      "draft", "onedrive", "google-drive", "provider",
    ].includes(state.storageMode);
    elements.exportBundleButton.disabled = ![
      "draft", "onedrive", "google-drive", "provider",
    ].includes(state.storageMode)
      || (dirty && !hasProviderStorage() && !isDraft() && !state.project)
      || (state.saveInFlight && !isDraft() && !state.project);
    elements.unsavedIndicator.hidden = sampleActive() || !dirty;
    if (state.board) {
      const providerFailure = state.providerFailure?.code;
      const reconnect = ["consent-denied", "reconnect-required"].includes(providerFailure);
      const offline = ["offline-pending", "provider-rate-limited", "provider-unavailable"].includes(providerFailure);
      if (!hasProviderStorage() || (!reconnect && !offline)) {
        elements.connectionState.dataset.state = "online";
      } else {
        elements.connectionState.dataset.state = offline ? "offline" : "warning";
      }
      elements.connectionLabel.textContent = isDraft()
        ? state.project ? "" : "Draft in this tab"
        : hasProviderStorage()
          ? reconnect
            ? `${providerName()} reconnect required`
            : offline
              ? `${providerName()} needs network or retry`
              : state.storage?.adapterId === "google-drive-appdata"
                ? "Google Drive app data connected"
                : `${providerName()} app folder connected`
          : `${BOARD_FILE} connected`;
    }
    if (state.project) {
      elements.connectionLabel.textContent = "";
      elements.saveButton.hidden = true;
      elements.projectSaveButton.hidden = !projectGithubCanSave();
      elements.exportBundleButton.hidden = !state.board && state.currentView !== "diagrams";
      elements.exportBundleButton.disabled = false;
      updateProjectBar();
    }
  }

  function clearAutosaveTimer() {
    if (state.autosaveTimer !== null) {
      window.clearTimeout(state.autosaveTimer);
      state.autosaveTimer = null;
    }
  }

  function clearSaveOperationTimers() {
    if (state.saveTimeoutTimer !== null) {
      window.clearTimeout(state.saveTimeoutTimer);
      state.saveTimeoutTimer = null;
    }
    if (state.saveRetryTimer !== null) {
      window.clearTimeout(state.saveRetryTimer);
      state.saveRetryTimer = null;
    }
  }

  function abandonSaveOperation({ notifyHost = false } = {}) {
    const operation = state.activeSaveOperation;
    clearSaveOperationTimers();
    state.activeSaveOperation = null;
    if (notifyHost && operation) {
      notifySaveCancellation(operation.id);
    }
  }

  function notifySaveCancellation(requestId) {
    try {
      vscode.postMessage({ type: "cancelSave", requestId });
    } catch (error) {
      console.warn("Could not notify the save host that an operation was cancelled.", error);
    }
  }

  function acceptsSaveResponse(message, target = state) {
    return !message.requestId || target.activeSaveOperation?.id === message.requestId;
  }

  function startSaveOperation(phase, message) {
    clearSaveOperationTimers();
    state.saveOperationSequence += 1;
    const operation = {
      id: `ledgerboard-save-${state.saveOperationSequence}`,
      phase,
    };
    state.activeSaveOperation = operation;
    state.pendingSave.phase = phase;
    state.saveTimeoutTimer = window.setTimeout(() => {
      expireSaveOperation(operation);
    }, phase === "stage" ? SAVE_CHECK_TIMEOUT_MS : SAVE_WRITE_TIMEOUT_MS);
    try {
      vscode.postMessage({ ...message, requestId: operation.id });
    } catch (error) {
      failSave({
        message: error?.message || String(error),
        code: "storage-error",
        canRetry: false,
      });
    }
  }

  function finishSaveOperation(requestId) {
    if (requestId && state.activeSaveOperation?.id !== requestId) return false;
    clearSaveOperationTimers();
    state.activeSaveOperation = null;
    return true;
  }

  function expireSaveOperation(operation) {
    if (state.activeSaveOperation?.id !== operation.id) return;
    clearSaveOperationTimers();
    state.activeSaveOperation = null;
    notifySaveCancellation(operation.id);
    if (operation.phase === "stage") {
      failSave({
        code: "save-timeout",
        message: "Markdown file checks did not finish within 15 seconds. Your edits remain in this session. Select Save to retry.",
        canRetry: true,
      });
      return;
    }
    state.saveOutcomeUnknown = true;
    failSave({
      code: "write-ambiguous",
      message: "The save did not finish within 30 seconds. Its outcome is unknown. Your local edits are retained. Review or export the pending save before reloading.",
      canRetry: false,
    });
  }

  function canAutosaveMove() {
    return state.autoSaveEligible
      && ["vscode-workspace", "browser-folder", "browser-draft", "browser-project"].includes(state.storage?.adapterId)
      && !state.externalReloadPending && !state.externalChange;
  }

  function usesSemanticMerge() {
    return ["vscode-workspace", "browser-folder", "browser-draft", "browser-project"].includes(state.storage?.adapterId);
  }

  function projectKeepsNewTickets() {
    return usesSemanticMerge();
  }

  function scheduleAutosave() {
    if (sampleActive()) return;
    if (!state.board || (!state.dirtyBoard && !state.dirtyConfig)) {
      return;
    }
    clearAutosaveTimer();
    if (["conflict", "invalid"].includes(state.externalChange?.kind)) return;
    if (state.mergeAutoBlocked && state.mergeConflicts.length) return;
    if (state.autoSaveEligible && (state.externalReloadPending || state.externalChange)) {
      if (!state.externalChange) {
        updateSaveState("pending", "Unsaved changes", "Waiting for external refresh");
      }
      return;
    }
    if (!state.storage?.capabilities?.conditionalWrite && !canAutosaveMove()) {
      updateSaveState("pending", "Review required", "Changes remain in this session until reviewed");
      return;
    }
    if (!state.storageRecovery) updateSaveState("pending", "Unsaved changes", "Saving shortly");
    state.autosaveTimer = window.setTimeout(() => {
      state.autosaveTimer = null;
      persistChanges();
    }, state.autoSaveMove ? AUTOSAVE_DELAY_MS : ORDINARY_AUTOSAVE_DELAY_MS);
  }

  function persistChanges({ manual = false, resolved = false, retry = false, quiet = false, replaceInvalid = false } = {}) {
    if (sampleActive()) return;
    if (manual && !ticketPanel.flush({ focus: true })) {
      const field = ticketPanel.invalidField();
      if (field && state.editingCardId) {
        reportTicketIssue({ ticketId: state.editingCardId, field });
      }
      return;
    }
    if (!state.board || (!state.dirtyBoard && !state.dirtyConfig && !replaceInvalid)) {
      if (state.board) finishPendingExport();
      return;
    }
    if (state.saveOutcomeUnknown) {
      updateSaveState(
        "error",
        "Save outcome unknown",
        "Review or export the pending save before reloading.",
      );
      if (state.saveReview) showSaveReview(state.saveReview, state.recoveryFailure);
      return;
    }
    if (state.storageRecovery?.canRetry === false) {
      updateSaveState(
        "error",
        state.storageRecovery.ambiguous ? "Save outcome unknown" : "Save blocked",
        "Reload or compare the files before continuing.",
      );
      return;
    }
    if (state.saveInFlight) {
      state.saveQueued = true;
      return;
    }
    if (!manual && !retry && !state.storage?.capabilities?.conditionalWrite && !canAutosaveMove()) return;
    if (state.storageRecovery) {
      if ((manual || retry) && state.saveReview) showSaveReview(state.saveReview, state.recoveryFailure);
      return;
    }

    clearAutosaveTimer();
    const saveBoard = state.dirtyBoard || replaceInvalid;
    const saveConfig = state.dirtyConfig || replaceInvalid;
    if (saveConfig && state.requiresMigration) {
      const message = standalone
        ? "The settings file is from an older version and must be updated before settings can be saved. Open it in VS Code to see the repair. No board file changed."
        : "The settings file is from an older version and must be updated before settings can be saved. No board file changed.";
      updateSaveState(
        "error",
        "Migration required",
        standalone ? "Open in VS Code to review the repair" : "See the repair first",
      );
      elements.repairButton.hidden = standalone;
      showError(new Error(message));
      return;
    }
    state.saveReview = null;
    state.recoveryFailure = null;
    state.saveInFlight = true;
    state.saveQueued = false;
    const boardRevision = state.boardRevision;
    const configRevision = state.configRevision;
    updateDirtyState();
    updateSaveState("saving", "Saving…", "Checking Markdown files");

    try {
      model.validateBoard(state.board);
      model.validateConfig(state.config);
      const draft = draftForSave();
      const nextBoardSource = saveBoard ? draft.boardSource : state.boardSource;
      const nextConfigSource = saveConfig ? draft.configSource : state.configSource;
      const duplicateSources = saveBoard && Object.keys(state.duplicateSources).length > 0
        ? { ...state.duplicateSources }
        : undefined;
      const reorderedCardIds = saveBoard && state.reorderedCardIds.size > 0
        ? [...state.reorderedCardIds]
        : undefined;
      state.pendingSave = {
        saveBoard,
        saveConfig,
        boardRevision,
        configRevision,
        manual,
        quiet,
        automatic: !manual,
        automaticMove: state.autoSaveMove && canAutosaveMove(),
        resolved,
        project: Boolean(state.project),
        duplicateSources,
        reorderedCardIds,
        retryCount: 0,
        mergeConflicts: [...state.mergeConflicts],
        mergeExternal: state.mergeExternal,
        phase: "stage",
        request: {
          base: state.storageRecovery?.base || {
            boardSource: state.boardSource,
            configSource: state.configSource,
            historySource: state.historySource,
            revision: state.baseRevision || undefined,
          },
          nextBoardSource,
          nextConfigSource,
          saveBoard,
          saveConfig,
          duplicateSources,
          reorderedCardIds,
          ...(state.mergeConflicts.some(model.fieldQuestion) ? { questions: model.boardQuestions(Object.fromEntries(state.mergeConflicts.map((item) => [item.id, item]))) } : {}),
          ...(usesSemanticMerge() ? { merge: true, resolutions: { ...state.mergeResolutions }, keepNewTickets: projectKeepsNewTickets() } : {}),
          ...(replaceInvalid ? { replaceInvalid: true } : {}),
          ...(state.project ? { resolved, version: state.projectVersion, renames: state.projectRenames, saveId: projectSaveIdentity() } : {}),
          recovery: state.storageRecovery || undefined,
        },
      };
      if (duplicateSources) {
        state.duplicateSources = {};
      }
      if (reorderedCardIds) state.reorderedCardIds.clear();
      if (state.project) startSaveOperation("write", { type: "projectSave", request: state.pendingSave.request });
      else stagePendingSave();
    } catch (error) {
      failSave(error);
    }
  }

  function stagePendingSave() {
    if (!state.pendingSave) return;
    updateSaveState(
      "saving",
      state.pendingSave.retryCount > 0 ? "Retrying…" : "Saving…",
      state.pendingSave.retryCount > 0
        ? `Checking Markdown files (attempt ${state.pendingSave.retryCount + 1})`
        : "Checking Markdown files",
    );
    startSaveOperation("stage", {
      type: "stageSave",
      request: state.pendingSave.request,
    });
  }

  function acceptSaveReview(review) {
    if (!state.pendingSave) return;
    finishSaveOperation(state.activeSaveOperation?.id);
    const pending = state.pendingSave;
    const known = [...(pending.mergeConflicts || []), ...state.mergeConflicts, ...(review.conflicts || [])];
    const conflicts = [...new Map(known.filter((conflict) => !projectKeepsNewTickets() || conflict.kind !== "id-collision")
      .map((conflict) => [conflict.id, conflict])).values()];
    pending.mergeConflicts = conflicts;
    pending.mergeExternal = review.current;
    pending.semantic = review.semantic === true;
    if (review.semantic && review.changes?.length) state.externalSummary = review.changes;
    if (conflicts.length) {
      state.mergeExternal = bundleSnapshot(review.current);
      setMergeConflicts(conflicts);
    }
    if (review.semantic && conflicts.length && conflicts.every(model.fieldQuestion) && !review.safeChanges && !pending.resolved) {
      state.pendingSave = null;
      state.saveInFlight = false;
      state.mergeAutoBlocked = false;
      state.boardSource = review.current.boardSource;
      state.configSource = review.current.configSource;
      state.historySource = review.current.historySource;
      state.projectMergeBase = bundleSnapshot(review.current);
      state.dirtyBoard = false;
      state.dirtyConfig = false;
      persistFileQuestions();
      updateDirtyState();
      updateSaveState("pending", mergeConflictLabel(), "Your choice is kept. Unrelated work can still save.");
      settleProjectWaiters(true);
      return;
    }
    if (review.semantic && conflicts.length && !review.safeChanges && !pending.resolved) {
      restoreReorderedCardIds(pending);
      state.pendingSave = null;
      state.saveInFlight = false;
      state.mergeAutoBlocked = true;
      state.saveReview = review;
      updateDirtyState();
      updateSaveState("pending", mergeConflictLabel(), "Your edits are kept. Resolve only the affected fields.");
      settleProjectWaiters(false);
      return;
    }
    if (review.semantic && pending.resolved) {
      pending.autoCommit = true;
      state.saveReview = review;
      writeReviewedSave(review);
      return;
    }
    if (review.semantic && (pending.automatic || (isDraft() && !conflicts.length) || (state.project && !conflicts.length)
      || (!reviewedBundleMatchesBase(review) && review.changes?.length && !conflicts.length))) {
      if (conflicts.length && !review.safeChanges) {
        restoreReorderedCardIds(pending);
        state.pendingSave = null;
        state.saveInFlight = false;
        state.mergeAutoBlocked = true;
        updateDirtyState();
        settleProjectWaiters(false);
        return;
      }
      pending.autoCommit = true;
      state.saveReview = review;
      writeReviewedSave(review);
      return;
    }
    if ((pending.automaticMove || pending.quiet && !conflicts.length) && reviewedBundleMatchesBase(review)) {
      pending.autoCommit = true;
      state.saveReview = review;
      writeReviewedSave(review);
      return;
    }
    if (pending.automaticMove) state.autoSaveMove = false;
    pending.phase = "review";
    state.saveInFlight = false;
    updateDirtyState();
    updateSaveState("pending", "Review required", "Confirm the file changes");
    showSaveReview(review);
    settleProjectWaiters(false);
  }

  function completeSave(result) {
    const pending = state.pendingSave;
    if (!pending) return;
    finishSaveOperation(state.activeSaveOperation?.id);
    if (pending.semantic && !pending.project) rebaseAfterSave(result, pending);
    const newerProjectEdits = pending.project && (state.boardRevision !== pending.boardRevision || state.configRevision !== pending.configRevision);
    if (pending.project) {
      state.projectVersion = result.version ?? state.projectVersion;
      if (!newerProjectEdits) {
        applyProjectBoard(result, { force: true, renames: result.renames });
        state.projectRenames = null;
        state.projectSaveId = null;
      } else {
        state.projectRenames = result.renames ?? null;
        state.boardSource = pending.request.nextBoardSource;
        if (pending.saveConfig) state.configSource = pending.request.nextConfigSource;
        state.historySource = result.historySource;
        state.historyEvents = model.parseHistory(result.historySource).events;
        state.projectSaveId = null;
        projectSaveIdentity();
      }
    }

    if (!newerProjectEdits) {
      state.boardSource = result.boardSource;
      state.configSource = result.configSource;
      state.historySource = result.historySource;
      state.historyEvents = model.parseHistory(result.historySource).events;
    }
    state.storageMode = result.storageMode || state.storageMode;
    state.needsExport = Boolean(result.needsExport);
    state.storage = result.storage || state.storage;
    state.providerFailure = null;
    state.projectFailure = null;
    if (state.project && !state.project.place && projectStatus() === "error") state.projectStatus = "local";
    state.saveTicketIssue = null;
    state.saveOutcomeUnknown = false;
    state.storageRecovery = null;
    state.saveReview = null;
    state.recoveryFailure = null;
    state.retryPending = null;
    state.baseRevision = result.revision || null;
    if (pending.saveBoard && state.boardRevision === pending.boardRevision) state.dirtyBoard = false;
    if (!state.dirtyBoard) state.ticketEditDirty = false;
    if (pending.saveConfig && state.configRevision === pending.configRevision) {
      state.dirtyConfig = false;
    }
    if (!state.dirtyBoard && !state.dirtyConfig) state.autoSaveMove = false;
    if (pending.project && result.conflicts?.length) {
      setMergeConflicts(result.conflicts);
      state.mergeExternal = bundleSnapshot(result);
      state.dirtyBoard ||= hardMergeConflicts().some((conflict) => conflict.scope === "ticket");
      state.dirtyConfig ||= hardMergeConflicts().some((conflict) => conflict.scope === "config");
      state.mergeAutoBlocked = hardMergeConflicts().length > 0;
    } else if (pending.semantic && pending.mergeConflicts?.length) {
      setMergeConflicts(pending.mergeConflicts);
      state.mergeExternal = bundleSnapshot(result);
      state.dirtyBoard ||= hardMergeConflicts().some((conflict) => conflict.scope === "ticket");
      state.dirtyConfig ||= hardMergeConflicts().some((conflict) => conflict.scope === "config");
      state.mergeAutoBlocked = hardMergeConflicts().length > 0;
    }
    if (!pending.project && state.mergeConflicts.some(model.fieldQuestion)) state.projectMergeBase = bundleSnapshot(result);
    if (!pending.project) persistFileQuestions();
    if (pending.semantic && !state.mergeConflicts.length) {
      state.mergeResolutions = {};
      state.mergeExternal = null;
    }
    state.mergeRetries = 0;
    state.pendingSave = null;
    state.saveInFlight = false;
    settleProjectWaiters(true);
    if (pending.project && state.projectExternalPending && !newerProjectEdits) {
      const external = state.projectExternalPending;
      state.projectExternalPending = null;
      void projectRequest("projectCurrent").then((reply) => {
        if (reply.ok && reply.bundle) handleProjectExternal({ ...external, bundle: reply.bundle, version: reply.version });
      });
    }
    if (state.externalChange?.kind === "conflict" && !state.mergeConflicts.length) {
      state.externalChange = null;
      renderExternalNotice();
    }
    updateDirtyState();
    renderMergeConflicts();
    renderExternalSummary();
    renderAnalytics();
    const savedAt = new Date();
    elements.lastLoadedLabel.textContent = `Saved ${formatTime(savedAt)}`;
    setStatus(
      isDraft()
        ? "Changes saved in this tab. Save or export before reloading or closing to keep them."
        : hasProviderStorage()
          ? `Saved in ${providerName()}, ${formatTime(savedAt)}.`
          : standalone
            ? folderSavedCopy()
            : `Saved in the folder ${state.rootName || "this project"}, ${formatTime(savedAt)}.`,
      "online",
    );
    if (state.mergeConflicts.length) {
      updateSaveState("pending", mergeConflictLabel(), "Unrelated edits were saved; these fields still need a decision.");
    } else if (!state.dirtyBoard && !state.dirtyConfig) {
      updateSaveState(
        "saved",
        state.storageMode === "draft" ? "Saved in this tab" : "Saved",
        isDraft()
          ? "Save to a folder or export a ZIP to keep it"
          : folderSavedCopy(),
      );
    }
    if (pending.manual && !pending.quiet) {
      showToast(
        isDraft()
          ? "Changes saved in this tab. Save to a folder or export the ZIP before closing."
          : hasProviderStorage()
            ? `The ${providerName()} board files were saved and checked.`
            : "Markdown changes saved.",
        "success",
      );
    }
    if (!state.dirtyBoard && !state.dirtyConfig) state.saveQueued = false;
    if (finishPendingExport()) return;
    if (state.pendingBoardLoad && !state.dirtyBoard && !state.dirtyConfig && !state.mergeConflicts.length && !state.saveQueued) {
      const next = state.pendingBoardLoad;
      state.pendingBoardLoad = null;
      loadRepository(next);
      return;
    }
    if (state.reloadAfterPanelSave && !state.dirtyBoard && !state.dirtyConfig && !state.mergeConflicts.length && !state.saveQueued) {
      state.reloadAfterPanelSave = false;
      vscode.postMessage({ type: "reload", discardRecovery: false });
      return;
    }
    if (state.saveQueued || ((state.dirtyBoard || state.dirtyConfig) && !state.mergeAutoBlocked)) scheduleAutosave();
  }

  function rebaseAfterSave(result, pending) {
    const view = captureViewState();
    const local = localBundle();
    const resolutions = {};
    const staged = model.parseBoard(pending.request.nextBoardSource);
    const base = model.parseBoard(pending.request.base.boardSource);
    for (const card of staged.columns.flatMap((column) => column.cards)) {
      if (!projectKeepsNewTickets() && !model.findCard(base, card.id) && model.findCard(model.parseBoard(result.boardSource), card.id)) {
        resolutions[`ticket:${card.id}:id`] = "mine";
      }
    }
    for (const conflict of pending.mergeConflicts || []) {
      if (conflict.kind === "field") resolutions[conflict.id] = "mine";
      if (conflict.kind === "delete-edit") resolutions[conflict.id] = conflict.local === null ? "delete" : "keep-edited";
      if (conflict.kind === "id-collision") delete resolutions[conflict.id];
    }
    try {
      const options = {
        base: pending.request.base,
        local,
        external: bundleSnapshot(result),
        resolutions,
        keepNewTickets: projectKeepsNewTickets(),
      };
      let merged = model.mergeBoardBundles(options);
      if (state.boardRevision !== pending.boardRevision || state.configRevision !== pending.configRevision) {
        for (const conflict of merged.conflicts) {
          const card = conflict.ticketId ? model.findCard(staged, conflict.ticketId)?.card : null;
          const own = conflict.field === "column" ? card?.columnId
            : ["description", "assignee", "diagramPicture"].includes(conflict.field) ? card?.detailValues[conflict.field]
              : conflict.field === "id" ? card : card?.[conflict.field];
          if (card && (conflict.field !== "id" || !projectKeepsNewTickets()) && JSON.stringify(own) === JSON.stringify(conflict.external)) resolutions[conflict.id] = "mine";
        }
        merged = model.mergeBoardBundles(options);
      }
      if (merged.conflicts.length) {
        pending.mergeConflicts = [...new Map([...(pending.mergeConflicts || []), ...merged.conflicts]
          .map((conflict) => [conflict.id, conflict])).values()];
      }
      state.board = model.parseBoard(merged.bundle.boardSource);
      state.config = model.parseConfig(merged.bundle.configSource);
      for (const conflict of pending.mergeConflicts || []) {
        if (conflict.kind === "id-collision" && !projectKeepsNewTickets()) {
          const proposal = model.findCard(model.parseBoard(local.boardSource), conflict.ticketId)?.card || conflict.local;
          if (proposal) applyConflictToDraft(state.board, state.config, { ...conflict, local: proposal }, "mine");
        }
      }
      state.mobileColumn = state.board.columns.some((column) => column.id === state.mobileColumn)
        ? state.mobileColumn : state.board.columns[0].id;
      if (state.mobileColumnIntent?.columnId !== state.mobileColumn) clearMobileColumnIntent();
      if (hasEditInProgress()) {
        state.mergeRenderPending = true;
      } else {
        renderAll();
        restoreViewState(view);
      }
    } catch (error) {
      showError(error);
    }
  }

  function flushMergeRender() {
    if (!state.mergeRenderPending || hasEditInProgress()) return;
    state.mergeRenderPending = false;
    const view = captureViewState();
    renderAll();
    restoreViewState(view);
  }

  function failSave(failure) {
    const message = typeof failure === "string" ? failure : failure?.message;
    const issue = model.ticketTextIssue(failure);
    const pending = state.pendingSave;
    if (state.reloadAfterPanelSave) {
      state.reloadAfterPanelSave = false;
      showToast("Reload is paused because the current board could not be saved.", "warning");
    }
    if (state.pendingBoardLoad) {
      state.pendingBoardLoad = null;
      showToast("The board switch is paused because the current board could not be saved.", "warning");
    }
    finishSaveOperation(state.activeSaveOperation?.id);
    if (pending?.autoCommit && failure?.code === "stale-conflict" && !failure.recovery
      && !failure.documentDiskDivergence && state.mergeRetries < MERGE_RETRY_LIMIT) {
      state.mergeRetries += 1;
      if (failure.current) {
        state.mergeExternal = bundleSnapshot(failure.current);
        const result = inspectSemanticExternal(failure.current);
        if (result?.conflicts.length) setMergeConflicts(result.conflicts);
      }
      restoreReorderedCardIds(pending);
      state.pendingSave = null;
      state.saveInFlight = false;
      state.saveQueued = false;
      updateDirtyState();
      persistChanges({ retry: true });
      return;
    }
    const retryableStageFailure = pending?.phase === "stage"
      && failure?.canRetry === true
      && failure?.code !== "save-timeout"
      && pending.retryCount < SAVE_STAGE_RETRY_LIMIT;
    if (retryableStageFailure) {
      pending.retryCount += 1;
      state.pendingSave = pending;
      state.saveInFlight = true;
      updateDirtyState();
      updateSaveState(
        "saving",
        "Retrying…",
        `Temporary failure; checking Markdown files again in ${SAVE_STAGE_RETRY_DELAY_MS * (2 ** (pending.retryCount - 1))} ms`,
      );
      state.saveRetryTimer = window.setTimeout(
        stagePendingSave,
        SAVE_STAGE_RETRY_DELAY_MS * (2 ** (pending.retryCount - 1)),
      );
      return;
    }
    const previousFailure = state.recoveryFailure;
    const previousRecovery = previousFailure?.recovery || null;
    state.saveFailureCount += 1;
    if (failure?.recovery && pending) state.retryPending = pending;
    if (pending?.duplicateSources && !failure?.recovery) {
      state.duplicateSources = { ...pending.duplicateSources, ...state.duplicateSources };
    }
    if (!failure?.recovery) restoreReorderedCardIds(pending);
    state.pendingSave = null;
    state.saveInFlight = false;
    state.autoSaveMove = false;
    if (state.exportPending && elements.projectPlaceDialog.open) projectPlaceMessage(message || "Could not save", "error");
    state.exportPending = false;
    if (failure?.code === "stale-conflict" && state.mergeRetries >= MERGE_RETRY_LIMIT) {
      state.mergeAutoBlocked = true;
      failure.message = "The files kept changing while saving. Your edits are retained; compare the latest files or retry when it settles.";
    }
    state.saveTicketIssue = issue;
    if (state.project) state.projectFailure = issue ? ticketIssueMessage(issue) : message || "Could not save to this browser.";
    state.providerFailure = failure?.code ? failure : null;
    state.storageRecovery = failure?.recovery || previousRecovery
      || (["stale-conflict", "missing-bundle-file", "missing-provider-item", "revision-mismatch", "provider-conflict"]
        .includes(failure?.code) ? { conflict: true } : null);
    state.recoveryFailure = state.storageRecovery || state.saveOutcomeUnknown
      ? { ...(typeof failure === "object" ? failure : { message }), recovery: failure?.recovery || previousRecovery, previousFailure }
      : null;
    if (!state.saveReview && failure?.base && failure?.current && failure?.next) {
      state.saveReview = {
        base: failure.base,
        current: failure.current,
        next: failure.next,
        changedFiles: failure.changedFiles || [],
        events: [],
        operationId: null,
      };
    }
    updateDirtyState();
    updateSaveState(
      "error",
      failure?.code === "save-timeout"
        ? "Save timed out"
        : failure?.code === "write-ambiguous"
        ? "Save outcome unknown"
        : ["partial-save", "partial-write"].includes(failure?.code)
          ? "Save incomplete"
          : "Save blocked",
      issue ? ticketIssueMessage(issue) : message || "Could not save",
    );
    elements.repairButton.hidden = standalone;
    showError(new Error(issue ? ticketIssueMessage(issue) : message || "Could not save"));
    if (hasProviderStorage()) {
      const reconnect = ["consent-denied", "reconnect-required"].includes(failure?.code);
      const offline = ["offline-pending", "provider-rate-limited", "provider-unavailable"].includes(failure?.code);
      elements.connectionState.dataset.state = reconnect ? "warning" : offline ? "offline" : "warning";
      elements.connectionLabel.textContent = reconnect
        ? `${providerName()} reconnect required`
        : offline
          ? `${providerName()} needs network or retry`
          : `${providerName()} needs review`;
      elements.connectButtonLabel.textContent = `Reconnect ${providerName()}`;
    }
    if ((state.storageRecovery || state.saveOutcomeUnknown) && state.saveReview) {
      showSaveReview(state.saveReview, state.recoveryFailure);
    }
    settleProjectWaiters(false);
  }

  function showSaveReview(review, failure = null) {
    state.saveReview = review;
    const names = window.LedgerBoardStorage.BUNDLE_FILES;
    const source = window.LedgerBoardStorage.bundleSource;
    const current = failure?.current || review.current;
    const currentLabel = failure?.currentLabel
      || (failure && !failure.current ? "Last checked (current files unavailable)" : "Current");
    const expected = failure?.expected || review.current;
    const expectedLabel = failure?.expectedLabel || "Checked";
    const changed = names.filter((name) => source(review.base, name) !== source(expected, name)
      || source(current, name) !== source(expected, name)
      || review.base.revision?.files?.[name] !== current.revision?.files?.[name]);
    if (review.base.revision?.aggregate !== current.revision?.aggregate) {
      const completeFileRevisions = names.every((name) =>
        typeof review.base.revision?.files?.[name] === "string"
        && typeof current.revision?.files?.[name] === "string");
      if (!completeFileRevisions || changed.length === 0) changed.splice(0, changed.length, ...names);
    }
    const historyChanged = source(review.base, names[2]) !== source(expected, names[2])
      || source(current, names[2]) !== source(expected, names[2]);
    elements.saveReviewDetails.textContent = `Files to replace: ${review.changedFiles.join(", ") || "none"}. `
      + `Changes since the original base: ${changed.join(", ") || "none"}. `
      + "Provider revisions: " + (current.revision ? JSON.stringify(current.revision) : "unavailable") + ".";
    elements.saveReviewComparison.textContent = names.map((name) => [
      name,
      `--- Original ---\n${source(review.base, name)}`,
      `--- ${currentLabel} ---\n${source(current, name)}`,
      expected !== current
        ? `--- ${expectedLabel} ---\n${source(expected, name)}`
        : null,
      `--- Intended ---\n${source(review.next, name)}`,
    ].filter(Boolean).join("\n")).join("\n\n");
    const atomicityNotice = state.storage?.capabilities?.conditionalWrite
      ? state.storage?.capabilities?.multiFileTransactions
        ? "Every replacement is bound to one provider transaction."
        : "Each file replacement is tied to the provider version you checked. The three files are written one at a time so a failed save can be retried."
      : state.storage?.adapterId === "google-drive-appdata"
        ? "This adapter cannot atomically check and replace files. Google Drive replacement is blocked before upload; export the reviewed local bundle instead."
        : "This adapter cannot atomically check and replace files. Another application can change them during the write.";
    elements.saveReviewNotice.textContent = failure
      ? `${failure.message} ${failure.current ? "" : "The current board files could not be read. "}No automatic retry or replacement will be attempted.`
      : historyChanged
        ? "History changed since the original base. It cannot be replaced; compare or export before reloading."
        : atomicityNotice;
    elements.replaceReviewedButton.disabled = Boolean(failure) || historyChanged
      || (state.mergeConflicts.length > 0 && !review.operationId);
    elements.reviewReloadButton.disabled = failure?.documentDiskDivergence === true;
    elements.retryReviewedButton.hidden = !failure?.canRetry || !failure?.recovery || Boolean(failure.recovery.ambiguous);
    elements.reviewLatestButton.hidden = failure?.code !== "stale-conflict" || Boolean(failure.recovery);
    if (!elements.saveReviewDialog.open) elements.saveReviewDialog.showModal();
    elements.keepLocalButton.focus();
  }

  function cancelSaveReview() {
    if (elements.saveReviewDialog.open) elements.saveReviewDialog.close();
    const pending = state.pendingSave;
    if (pending) state.saveFailureCount += 1;
    if (pending?.duplicateSources) {
      state.duplicateSources = { ...pending.duplicateSources, ...state.duplicateSources };
    }
    restoreReorderedCardIds(pending);
    state.pendingSave = null;
    state.saveInFlight = false;
    state.autoSaveMove = false;
    updateDirtyState();
    if (!state.storageRecovery && !state.saveOutcomeUnknown) {
      updateSaveState("pending", "Review required", "Changes remain in this session until reviewed");
    }
    elements.saveButton.focus();
  }

  function reviewedBundleMatchesBase(review) {
    const names = window.LedgerBoardStorage.BUNDLE_FILES;
    const source = window.LedgerBoardStorage.bundleSource;
    return names.every((name) => source(review.base, name) === source(review.current, name)
      && review.base.revision?.files?.[name] === review.current.revision?.files?.[name])
      && review.base.revision?.aggregate === review.current.revision?.aggregate;
  }

  async function confirmReviewedSave() {
    const review = state.saveReview;
    if (!review || elements.replaceReviewedButton.disabled) return;
    if (!reviewedBundleMatchesBase(review)
        && !await askBoardQuestion("Replace the changed files?", "The files changed after you began editing. The changes you checked would replace what is in the files now.", "Replace files")) return;
    if (state.saveReview !== review) {
      showToast("The review changed. Check it again before replacing the files.", "warning");
      return;
    }
    writeReviewedSave(review);
  }

  function writeReviewedSave(review) {
    if (state.saveReview !== review) return;
    elements.saveReviewDialog.close();
    if (!state.pendingSave) return;
    state.saveInFlight = true;
    updateDirtyState();
    updateSaveState("saving", "Saving…", "Writing the Markdown files you checked");
    startSaveOperation("write", { type: "confirmSave", operationId: review.operationId });
  }

  function sanitizeRecoveryExport(value, seen = new WeakSet()) {
    if (Array.isArray(value)) {
      if (seen.has(value)) return undefined;
      seen.add(value);
      const result = value.map((entry) => sanitizeRecoveryExport(entry, seen));
      seen.delete(value);
      return result;
    }
    if (!value || typeof value !== "object") return value;
    if (seen.has(value)) return undefined;
    seen.add(value);
    if (typeof value.boardSource === "string"
        && typeof value.configSource === "string"
        && typeof value.historySource === "string") {
      const bundle = {
        boardSource: value.boardSource,
        configSource: value.configSource,
        historySource: value.historySource,
      };
      seen.delete(value);
      return bundle;
    }
    const sensitiveKeys = new Set([
      "accessToken",
      "account",
      "accountId",
      "authorizationUrl",
      "brokerUrl",
      "clientSecret",
      "email",
      "etag",
      "eTag",
      "fileId",
      "driveId",
      "headRevisionId",
      "itemId",
      "itemIds",
      "modifiedTime",
      "provider",
      "refreshToken",
      "revision",
      "sessionId",
      "uploadUrl",
    ]);
    const sanitized = {};
    for (const [key, entry] of Object.entries(value)) {
      if (sensitiveKeys.has(key)) continue;
      const next = sanitizeRecoveryExport(entry, seen);
      if (next !== undefined) sanitized[key] = next;
    }
    seen.delete(value);
    return sanitized;
  }

  function exportRecovery() {
    if (!state.saveReview) return;
    if (!ticketPanel.flush({ focus: true })) return;
    const content = sanitizeRecoveryExport({
      review: state.saveReview,
      failure: state.recoveryFailure,
      pendingLocal: {
        boardSource: model.serializeBoard(state.board),
        configSource: model.serializeConfig(state.configSource, state.config),
      },
    });
    downloadRecovery(content);
  }

  function downloadRecovery(content) {
    const url = URL.createObjectURL(new Blob([JSON.stringify(content, null, 2)], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "ledgerboard-recovery.json";
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
  }

  function retryReviewedSave() {
    if (!state.saveReview || !state.retryPending || !state.recoveryFailure?.canRetry) return;
    state.pendingSave = state.retryPending;
    state.saveInFlight = true;
    updateDirtyState();
    updateSaveState("saving", "Retrying…", "Checking all three board files");
    elements.saveReviewDialog.close();
    startSaveOperation("retry", {
      type: "retrySave",
      operationId: state.saveReview.operationId,
    });
  }

  function reviewLatestBundle() {
    if (elements.reviewLatestButton.hidden) return;
    elements.saveReviewDialog.close();
    state.storageRecovery = null;
    state.recoveryFailure = null;
    persistChanges({ manual: true });
  }

  function renderAbout() {
    updateStorageDiagnostics();
    const contract = window.LedgerBoardBuildInfo;
    const build = contract?.current ?? null;
    const version = build?.version ?? null;
    let channel;
    if (build?.channel === "release") {
      channel = standalone
        ? `This is the published LedgerBoard ${version} release of the web app.`
        : `This is version ${version} of the installed LedgerBoard VS Code extension.`;
    } else if (build?.channel === "preview") {
      channel = "This preview build is not a published LedgerBoard release, so it has no release notes.";
    } else if (version) {
      channel = `This development build of version ${version} is not a published release, so it has no release notes.`;
    } else {
      channel = "This copy does not identify a published release, so LedgerBoard cannot show release notes for it.";
    }
    elements.aboutVersion.textContent = contract && build
      ? contract.describeBuild(build)
      : "LedgerBoard development build";
    elements.aboutChannel.textContent = channel;
    const revision = contract?.shortRevision(build?.revision) ?? null;
    elements.aboutRevision.hidden = !revision;
    elements.aboutRevision.textContent = revision ? `Build ${revision}` : "";
    const releaseUrl = build?.channel === "release" ? build.releaseUrl : null;
    elements.aboutWhatsNewLink.hidden = !releaseUrl;
    if (releaseUrl) {
      elements.aboutWhatsNewLink.href = releaseUrl;
    } else {
      elements.aboutWhatsNewLink.removeAttribute("href");
    }
  }

  function openAbout(event) {
    const opener = event?.currentTarget instanceof HTMLElement ? event.currentTarget : document.activeElement;
    state.aboutOpener = opener instanceof HTMLElement && opener.closest("#boardActionsMenu") ? elements.boardActionsToggle : opener instanceof HTMLElement ? opener : null;
    closeBoardActions();
    renderAbout();
    if (!elements.aboutDialog.open) elements.aboutDialog.showModal();
    document.getElementById("aboutTitle").focus({ preventScroll: true });
  }

  function restoreAboutFocus() {
    const opener = state.aboutOpener;
    state.aboutOpener = null;
    const target = opener?.isConnected && opener.getClientRects().length > 0
      ? opener
      : standalone
        ? document.getElementById(state.currentView === "home" ? "tourBuildButton" : "boardActionsToggle")
        : elements.boardActionsToggle;
    target?.focus();
  }

  // Lets the hosted app shell ask whether reloading this tab would lose work,
  // and save or export first. Each tab answers only for its own board.
  function exposeUpdateSafety() {
    window.LedgerBoardSession = Object.freeze({
      updateSafety,
      saveBeforeUpdate: () => waitForUpdateSafety("save"),
      exportBeforeUpdate: () => waitForUpdateSafety("export"),
    });
  }

  function memoryDiagram(project, suspended = false) {
    return Boolean(project?.persistent === false && project.kind === "diagram" && !diagramEditor?.hasConfirmedDownload?.(suspended)
      && (suspended ? diagramEditor?.suspendedDiagram() : diagramEditor?.store.getState().file?.fileId));
  }

  function hasOpenEdit() {
    return ticketPanel.pending() || suspendedCardDirty(state.sampleCard) || Boolean(state.editingColumnId) || Boolean(state.draggedCardId)
      || [
        elements.deleteConfirmationDialog,
        elements.columnRemovalDialog,
        elements.labelRemovalDialog,
        elements.googleDriveConnectDialog,
        elements.freshBoardDialog,
      ].some((dialog) => dialog?.open);
  }

  function updateSafety() {
    if (sampleActive()) {
      if (realState && (realState.storageRecovery || realState.saveOutcomeUnknown || hardMergeConflicts(realState.mergeConflicts).length)) {
        return { status: "blocked", message: "Your original board has a save or merge that needs review. Return to it before reloading." };
      }
      if (suspendedCardDirty(realState?.sampleCard) || realState?.editingColumnId || realState?.sampleNotices?.dialogs.length) {
        return { status: "editing", message: "Your original board has an unfinished edit. Return to it before reloading." };
      }
      const diagram = diagramEditor?.suspendedUpdateSafety();
      if (diagram && diagram.status !== "clean") return diagram;
      if (memoryDiagram(realState?.project, true)) {
        return { status: "diagram", message: "This diagram exists only in this tab. Choose where to save before reloading." };
      }
      if (realState?.sampleNotices?.review || realState?.pendingSave) {
        return { status: "blocked", message: "Your original board has a save awaiting review. Return to it before reloading." };
      }
      if (realState?.board && realState.storageMode === "draft" && realState.needsExport) {
        return { status: "unexported", message: "Your original board exists only in this tab. Return to it to save or export before reloading." };
      }
      if (realState?.board && (realState.dirtyBoard || realState.dirtyConfig || realState.saveInFlight)) {
        return { status: "unsaved", message: "Your original board has changes that are not saved yet. Return to it before reloading." };
      }
      return { status: "clean", message: "" };
    }
    if (state.board && (state.storageRecovery || state.saveOutcomeUnknown)) {
      return {
        status: "blocked",
        message: "A save needs review before this tab can update. Compare or export the pending save, then try again.",
      };
    }
    if (hardMergeConflicts().length) {
      return { status: "blocked", message: "A change needs a decision. Your edits are retained; export recovery before closing or resolve the affected fields." };
    }
    if (hasOpenEdit()) {
      return { status: "editing", message: "Finish the open edit, then try the update again." };
    }
    const diagram = diagramEditor?.updateSafety();
    if (diagram && diagram.status !== "clean") return diagram;
    if (memoryDiagram(state.project)) {
      return { status: "diagram", message: "This diagram exists only in this tab. Choose where to save before reloading." };
    }
    const changesInTab = state.dirtyBoard || state.dirtyConfig || state.saveInFlight
      || Boolean(state.pendingSave);
    if (state.board && state.storageMode === "draft" && (changesInTab || state.needsExport)) {
      if (state.project) return state.project.persistent === false
        ? { status: "unexported", message: "This project exists only in this tab. Choose where to save or export the complete ZIP before reloading." }
        : { status: "unsaved", message: "This board has changes that are not saved yet." };
      return {
        status: "unexported",
        message: "This draft exists only in this tab. Save it to a folder or export the complete ZIP before reloading.",
      };
    }
    if (state.board && changesInTab) {
      return { status: "unsaved", message: "This board has changes that are not saved yet." };
    }
    return { status: "clean", message: "" };
  }

  function waitForUpdateSafety(mode) {
    return new Promise((resolve) => {
      const waiter = {
        mode,
        resolve,
        failures: state.saveFailureCount,
        exportRequested: false,
        exportTimer: null,
      };
      updateSafetyWaiters.add(waiter);
      evaluateUpdateWaiter(waiter, { initial: true });
    });
  }

  function settleUpdateWaiter(waiter, result) {
    if (!updateSafetyWaiters.delete(waiter)) return;
    if (waiter.exportTimer !== null) window.clearTimeout(waiter.exportTimer);
    waiter.resolve(result);
  }

  function updateSaveFailureMessage() {
    const detail = elements.saveStateDetail.textContent.trim().replace(/\.$/, "");
    return `Your changes were not saved, so this tab did not reload.${detail ? ` ${detail}.` : ""}`;
  }

  function evaluateUpdateWaiter(waiter, { initial = false } = {}) {
    const safety = updateSafety();
    if (safety.status === "clean") {
      settleUpdateWaiter(waiter, { ok: true, status: "clean" });
      return;
    }
    if (sampleActive()) {
      settleUpdateWaiter(waiter, { ok: false, status: safety.status, message: safety.message });
      return;
    }
    if (state.saveFailureCount !== waiter.failures) {
      const followUp = safety.status === "blocked" ? ` ${safety.message}` : "";
      settleUpdateWaiter(waiter, {
        ok: false,
        status: "failed",
        message: `${updateSaveFailureMessage()}${followUp}`,
      });
      return;
    }
    // An edit opened while the save runs is waited for; it is re-checked when
    // the edit's dialog closes or its changes are recorded.
    if (safety.status === "editing" && !initial) return;
    if (["blocked", "editing", "diagram"].includes(safety.status)) {
      settleUpdateWaiter(waiter, { ok: false, status: safety.status, message: safety.message });
      return;
    }
    if (safety.status === "unexported" && waiter.mode !== "export") {
      settleUpdateWaiter(waiter, { ok: false, status: safety.status, message: safety.message });
      return;
    }
    if (state.saveInFlight || state.pendingSave || state.exportPending) return;
    if (safety.status === "unexported") {
      if (waiter.exportRequested) return;
      waiter.exportRequested = true;
      waiter.exportTimer = window.setTimeout(() => {
        settleUpdateWaiter(waiter, {
          ok: false,
          status: "failed",
          message: "The copy could not be downloaded, so this tab did not reload. Choose Download a copy from the project menu, then try again.",
        });
      }, UPDATE_EXPORT_TIMEOUT_MS);
      exportBundle();
      return;
    }
    clearAutosaveTimer();
    persistChanges({ manual: true });
    if (!state.saveInFlight && !state.pendingSave) {
      settleUpdateWaiter(waiter, { ok: false, status: "failed", message: updateSaveFailureMessage() });
    }
  }

  function scheduleUpdateSafetyCheck() {
    if (updateSafetyCheckQueued) return;
    updateSafetyCheckQueued = true;
    queueMicrotask(() => {
      updateSafetyCheckQueued = false;
      [...updateSafetyWaiters].forEach((waiter) => evaluateUpdateWaiter(waiter));
      window.dispatchEvent(new CustomEvent("ledgerboard:update-safety", { detail: updateSafety() }));
    });
  }

  function updateSaveState(status, label, detail) {
    const icons = { idle: "•", pending: "•", saving: "", saved: "✓", error: "!" };
    elements.saveState.dataset.state = status;
    if (!elements.saveStateIcon.childElementCount) setText(elements.saveStateIcon, icons[status] ?? "•");
    setText(elements.saveStateLabel, state.mergeConflicts.length && ["pending", "saving", "saved"].includes(status)
      ? mergeConflictLabel() : label);
    setText(elements.saveStateDetail, detail);
    elements.saveStateDetail.parentElement.hidden = Boolean(state.project);
    const conflict = state.mergeConflicts.length > 0 && ["pending", "saving"].includes(status);
    const special = status === "error" || conflict || label === "Review required" || label === "External change";
    let phrase = status === "saving" ? "Saving" : status === "saved" ? "Saved" : status === "pending" ? "Not saved yet" : status === "sample" ? "Sample, nothing is saved" : status === "error" ? "Could not save" : "Not connected";
    if (status === "saved" && isDraft() && label === "Draft in this tab") phrase = "Not saved yet";
    else if (status === "saved" && state.storageMode === "draft" && label !== "Draft in this tab") phrase = "Saved in this tab";
    if (status === "saved" && phrase === "Not saved yet") elements.saveStateIcon.textContent = "";
    if (status === "idle" && !state.board) phrase = "";
    if (conflict) phrase = mergeConflictLabel();
    else if (label === "Review required") phrase = "Review changes";
    else if (label === "External change") phrase = "Review external changes";
    else if (label === "Migration required" || label === "Recovery required") phrase = label === "Migration required" ? "See the repair" : "Recovery required";
    setText(elements.saveStatePhrase, phrase);
    setText(elements.saveStateAction, phrase);
    const field = state.mergeConflicts.some(model.fieldQuestion);
    if (field && ["pending", "saving", "saved"].includes(status)) {
      phrase = "Changed in both places";
      setText(elements.saveStatePhrase, phrase);
      setText(elements.saveStateAction, "Choose");
      if (elements.saveStateAction.getAttribute("aria-label") !== "Choose which change to keep") elements.saveStateAction.setAttribute("aria-label", "Choose which change to keep");
      elements.saveStateAction.dataset.short = "Choose";
    } else if (elements.saveStateAction.hasAttribute("aria-label")) elements.saveStateAction.removeAttribute("aria-label");
    elements.saveStatePhrase.hidden = field ? false : special;
    elements.saveStateAction.hidden = field ? false : !special;
    elements.saveState.title = detail;
    elements.saveState.hidden = !state.board && status !== "error" && !(state.directoryFolderOpen && state.directoryFolderKind === "diagram" && status === "saved");
    if (state.project) updateProjectBar();
    else updateFileConflictBar();
    scheduleUpdateSafetyCheck();
  }

  function updateFileConflictBar() {
    const field = state.mergeConflicts.some(model.fieldQuestion);
    if (field) {
      elements.saveState.dataset.boardConflict = "true";
      elements.saveStateAction.dataset.short = "Choose";
      if (!elements.saveStateIcon.querySelector('[href="#board-folder"]')) elements.saveStateIcon.replaceChildren(createBoardIcon("board-folder"));
    } else {
      delete elements.saveState.dataset.boardConflict;
      if (elements.saveStateIcon.querySelector('[href="#board-folder"]')) {
        elements.saveStateIcon.replaceChildren();
        elements.saveStateIcon.textContent = ({ saved: "✓", pending: "•", error: "!" })[elements.saveState.dataset.state] || "";
      }
    }
  }

  function formatTime(date) {
    return new Intl.DateTimeFormat(undefined, {
      hour: "numeric",
      minute: "2-digit",
    }).format(date);
  }

  function setStatus(message, stateName) {
    elements.statusMessage.textContent = state.project && /saved|connected|kept in this browser/i.test(message) ? "" : message;
    if (stateName) {
      elements.connectionState.dataset.state = stateName;
    }
  }

  function showError(error) {
    console.warn(error);
    showToast(error.message || String(error), "error");
    setStatus(error.message || String(error), "warning");
  }

  function showToast(message, tone = "info", { undo, persistent = false, close } = {}) {
    placeToastRegion();
    if (tone === "error" && !undo && !persistent && !close) {
      const existing = [...elements.toastRegion.querySelectorAll('.toast[data-tone="error"]')].find((item) => item.querySelector("span")?.textContent === message);
      if (existing) return existing;
    }
    const toast = document.createElement("div");
    toast.className = "toast";
    toast.dataset.tone = tone;
    const copy = document.createElement("span");
    copy.textContent = message;
    toast.append(copy);
    const act = (action) => {
      const result = action();
      if (result instanceof Promise) void result.then((value) => { if (value !== false) toast.remove(); });
      else if (result !== false) toast.remove();
    };
    if (undo) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = "Undo";
      button.addEventListener("click", () => act(undo));
      toast.append(button);
    }
    if (persistent || close) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = "×";
      button.setAttribute("aria-label", "Close message");
      button.addEventListener("click", () => { if (close) act(close); else toast.remove(); });
      toast.append(button);
    }
    elements.toastRegion.append(toast);
    if (!persistent) window.setTimeout(() => { if (!toast.contains(document.activeElement)) toast.remove(); }, undo ? 9000 : 4600);
    return toast;
  }

  function placeToastRegion() {
    const modal = [...document.querySelectorAll("dialog:modal")].at(-1);
    const target = modal === elements.projectPlaceDialog ? document.body : modal || (elements.cardDialog.open && elements.cardDialog.contains(document.activeElement) ? elements.cardDialog : document.body);
    if (elements.toastRegion.parentElement !== target) target.append(elements.toastRegion);
  }

})();