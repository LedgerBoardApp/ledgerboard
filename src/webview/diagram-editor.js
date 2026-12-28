/**
 * LedgerBoard Diagram Studio controller.
 *
 * Owns the open diagram's file: it builds the Studio store (`studio-store.js`), mounts the canvas,
 * opens, creates, renames and closes diagrams, autosaves every committed edit, detects changes made
 * outside LedgerBoard and runs the interchange flows (Mermaid, proposals, model proposals, PNG/SVG
 * export, printing, downloads and Save as). The host is reached only through `postMessage` requests
 * answered by a `diagramResult` message; the controller itself makes no network requests.
 *
 * DOM it uses:
 * - `#studioCanvasHost`, `#studioDock`, `#studioFloating`, `#studioTextEditor` (passed to the canvas);
 * - `#studioPrint` (the unculled, light-theme print surface outside the app shell);
 * - `#studioBanners` and `#studioAnnouncer` through `LedgerBoardStudio.ui`, with the banner ids
 *   `recovery`, `legacy`, `unsupported` and `download`;
 * - the `#diagramTransfer` dialog: `diagramTransfer`, `diagramTransferTitle`, `diagramTransferInput`,
 *   `diagramTransferLabel`, `diagramTransferSource`, `diagramTransferMapping`, `diagramMappingSource`,
 *   `diagramMappingTargets`, `diagramTransferStatus`, `diagramTransferPreview`, `diagramTransferImage`,
 *   `diagramTransferChanges`, `diagramPngOptions`, `diagramPngBackground`, `diagramPngScale`,
 *   `diagramTransferCancel`, `diagramTransferCheck`, `diagramTransferApply`, `diagramModelDisclosure`,
 *   `diagramModelPayload`, `diagramModelSend`.
 *
 * Store events it emits: `rename-focus` ({path, fileId}) after creating a diagram, and `tree-changed`
 * ({path}) after it created, renamed or upgraded a file in the diagrams folder.
 */
(function defineDiagramEditor(root) {
  "use strict";

  const FILE_POLL_MS = 3000;
  const REQUEST_TIMEOUT_MS = 15_000;
  const INTERACTIVE = new Set(["diagramOpen", "diagramSaveAs", "diagramExport", "diagramChooseFolder", "diagramDriveConnect", "diagramOneDriveConnect", "diagramPackOpen", "projectOpen"]);
  const TRANSFER_MODES = new Set(["import", "proposal", "model", "tidy", "mermaid", "png"]);
  const PENDING_INPUT_MODES = new Set(["import", "proposal", "model", "tidy"]);
  const MODEL_MODES = new Set(["model", "tidy"]);
  const OWN_BANNERS = ["recovery", "legacy", "unsupported", "download", "missing-packs"];
  const TRANSFER_IDS = [
    "diagramTransfer", "diagramTransferTitle", "diagramTransferInput", "diagramTransferLabel", "diagramTransferSource",
    "diagramTransferMapping", "diagramMappingSource", "diagramMappingTargets", "diagramTransferStatus", "diagramTransferHelp",
    "diagramTransferPreview", "diagramTransferImage", "diagramTransferChanges", "diagramPngOptions",
    "diagramPngBackground", "diagramPngScale", "diagramTransferCancel", "diagramTransferCheck", "diagramTransferApply",
    "diagramModelDisclosure", "diagramModelPayload", "diagramModelSend",
  ];

  function create({
    postMessage,
    standalone = false,
    showToast = () => undefined,
    confirm = (text) => root.LedgerBoardConfirm?.({ title: "Discard diagram changes?", copy: text, confirmLabel: "Discard changes", cancelLabel: "Keep editing" }) ?? false,
    onStateChange = () => undefined,
  }) {
    const model = root.LedgerBoardDiagram;
    const studio = root.LedgerBoardStudio ?? (root.LedgerBoardStudio = {});
    const store = studio.createStore({ model });
    studio.store = store;
    const packs = model.createDiagramPackManager({
      registry: model, builtIns: model.builtInShapePacks,
      request, project: () => root.LedgerBoardDiagramLinksProject,
      storage: {
        getItem: (key) => root.localStorage?.getItem(key),
        setItem: (key, value) => {
          if (!root.localStorage) throw new Error("Local storage is unavailable.");
          root.localStorage.setItem(key, value);
        },
      },
      notify: () => store.emit("packs"),
    });
    studio.packs = packs;
    const elements = collectTransferElements();
    const canonicalCache = new WeakMap();
    const pending = new Map();
    let requestSequence = 0;
    let file = null;
    let savedSource = null;
    let savedDocument = null;
    let savedAt = null;
    let external = null;
    let backup = null;
    let downloadOffered = null;
    let busy = false;
    let busyDone = null;
    let saving = null;
    let savingSource = null;
    let autosaveTimer = null;
    let checking = false;
    let checkAgain = false;
    let loadToken = 0;
    let changeSequence = 0;
    let transfer = null;
    let canvasApi = null;
    let measurerInstalled = false;
    let fileInput = null;
    let missingPackSignature = "";
    let printScope = "current";
    let printed = null;
    let sampleMode = false;
    let sampleOpening = null;
    let realContext = null;
    let sampleContext = null;
    const sampleContexts = new Map();
    let realChanged = false;
    let iconSharing = null;
    const sharedIcons = new Set();
    let iconFailure = "";
    const printHost = document.getElementById("studioPrint");
    const printMedia = root.matchMedia?.("print");

    const transfers = Object.freeze({
      get available() {
        const state = store.getState();
        const dialog = Boolean(elements);
        const writable = state.open && !state.file?.readOnly;
        const proposal = dialog && writable;
        const mermaid = dialog && state.open;
        const importing = dialog && (!state.open || writable);
        return Object.freeze({
          import: importing && !sampleMode,
          mermaidImport: importing && !sampleMode,
          proposal,
          pasteProposal: proposal,
          model: proposal && !standalone && !sampleMode,
          tidy: proposal && !standalone && !sampleMode,
          mermaid,
          mermaidExport: mermaid,
          png: mermaid,
          svg: state.open,
          print: state.open,
          download: state.open,
          saveAs: state.open && !sampleMode,
          openFile: !sampleMode,
        });
      },
    });

    const editor = Object.freeze({
      store,
      packs,
      transfers,
      show,
      save,
      openFile,
      openExternal,
      leaveCurrent,
      versionSnapshot,
      openVersion,
      openProposalReview,
      request,
      loadIcons: loadDeviceIcons,
      shareIcons: afterIconShare,
      confirmDiscard,
      createNew,
      current,
      setTicketLink,
      handleHostMessage,
      hasUnsavedWork,
      hasConfirmedDownload,
      hasOpenGesture: () => store.hasOpenGesture(),
      updateSafety,
      isOpen: () => store.getState().open,
      openEntry,
      closeDiagram,
      forceClose: resetAfterClose,
      renameOpen,
      notePathChange,
      noteDeleted,
      upgradeLegacy,
      flush,
      snapshot,
      saveAs,
      downloadCopy,
      exportSvg,
      print,
      exportPng: () => openTransfer("png"),
      exportMermaid: () => openTransfer("mermaid"),
      importMermaid: () => openTransfer("import"),
      pasteProposal: () => openTransfer("proposal"),
      proposeWithModel: () => openTransfer("model"),
      tidyWithCopilot: () => openTransfer("tidy"),
      openTransfer,
      openFromDevice,
      openSample,
      pauseForSample,
      leaveSample,
      sampleActive: () => sampleMode,
      suspendedDiagram,
      suspendedUpdateSafety,
    });

    bind();
    mountCanvas();
    studio.editor = editor;
    return editor;

    // ---- Wiring ---------------------------------------------------------

    function collectTransferElements() {
      const found = Object.fromEntries(TRANSFER_IDS.map((id) => [id, document.getElementById(id)]));
      return Object.values(found).every(Boolean) ? found : null;
    }

    function bind() {
      store.on("toast", (payload) => {
        const message = typeof payload === "string" ? payload : payload?.message;
        if (message) showToast(message, payload?.tone ?? "info");
      });
      store.on("announce", announce);
      store.on("packs", updateMissingPacks);
      store.subscribe(updateMissingPacks, ["document", "open"]);
      store.on("folder-changed", () => void packs.refresh());
      store.on("document-change", () => {
        changeSequence++;
        discardStaleModelReview();
        if (downloadOffered) clearDownloadOffer();
        scheduleAutosave();
        refreshStatus();
        onStateChange();
      });
      store.subscribe((state, changed) => {
        if (changed.has("pageId") && transfer?.pageId !== state.pageId) discardStaleModelReview("page");
      }, ["pageId"]);
      store.on("gesture", () => {
        scheduleAutosave();
        refreshStatus();
        onStateChange();
      });
      store.on("pending", () => {
        refreshStatus();
        onStateChange();
      });
      if (elements) bindTransfer();
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "hidden" && !sampleMode && !samplePaused()) void flush();
      });
      root.addEventListener("pagehide", () => { if (!sampleMode && !samplePaused()) void flush(); });
      root.addEventListener("blur", () => { if (!sampleMode && !samplePaused()) void flush(); });
      root.addEventListener("beforeunload", () => { if (!sampleMode && !samplePaused()) void flush(); });
      root.addEventListener("beforeprint", () => preparePrint(printScope));
      root.addEventListener("afterprint", clearPrint);
      if (printMedia?.addEventListener) {
        printMedia.addEventListener("change", (event) => event.matches ? preparePrint(printScope) : clearPrint());
      } else {
        printMedia?.addListener?.((event) => event.matches ? preparePrint(printScope) : clearPrint());
      }
      store.on("loaded", () => {
        if (printMedia?.matches) preparePrint(printScope);
      });
      if (standalone) {
        const poll = () => {
          if (document.visibilityState === "visible" && !samplePaused()) {
            void checkExternal();
            if (!sampleMode && !document.getElementById("diagramsView")?.hidden) void packs.refresh();
          }
        };
        root.setInterval(poll, FILE_POLL_MS);
        root.addEventListener("focus", poll);
        document.addEventListener("visibilitychange", poll);
      }
    }

    function bindTransfer() {
      elements.diagramTransferCheck.addEventListener("click", () => {
        if (MODEL_MODES.has(transfer?.mode)) prepareModelPayload();
        else void previewTransfer();
      });
      elements.diagramModelSend.addEventListener("click", sendModelPayload);
      elements.diagramTransferApply.addEventListener("click", () => void applyTransfer());
      elements.diagramTransferCancel.addEventListener("click", () => elements.diagramTransfer.close());
      elements.diagramTransfer.addEventListener("close", closeTransfer);
      for (const field of [elements.diagramTransferSource, elements.diagramMappingSource]) {
        field.addEventListener("input", invalidateTransfer);
      }
    }

    function mountCanvas() {
      if (canvasApi || typeof studio.canvas?.mount !== "function") return canvasApi;
      const host = document.getElementById("studioCanvasHost");
      if (!host) return null;
      try {
        canvasApi = studio.canvas.mount({
          store,
          editor,
          root: host,
          dock: document.getElementById("studioDock"),
          floating: document.getElementById("studioFloating"),
          textEditor: document.getElementById("studioTextEditor"),
          announce,
          showToast,
          standalone,
        }) ?? null;
      } catch (error) {
        canvasApi = null;
        root.console?.warn?.("The diagram canvas could not start.", error);
      }
      if (canvasApi && !store.canvas) store.canvas = canvasApi;
      return canvasApi;
    }

    function show() {
      mountCanvas();
      if (!sampleMode && document.body.dataset.sample !== "true") {
        void packs.refresh();
      }
    }

    function loadDeviceIcons(providers) {
      const assets = root.LedgerBoardDiagramAssets;
      if (!assets?.loadIconStore) return Promise.resolve();
      const api = assets.loadIconStore();
      return api.loadDeviceIconPacks(api.createIconDeviceStore({ request, standalone }), providers).then(() => store.emit("packs"));
    }

    function shareIcons() {
      if (sampleMode || !file?.gallery || !doc() || !model.ensureIconFragments) return Promise.resolve();
      const refs = Object.values(doc().pages ?? {}).flatMap(page => Object.values(page.objects ?? {}))
        .filter(object => object.kind === "shape" && /^(?:azure|aws|google)-icons\./.test(object.shape) && model.resolveShape(object.shape))
        .map(object => object.shape).filter(ref => !sharedIcons.has(ref));
      if (!refs.length) return iconSharing ?? Promise.resolve();
      if (iconSharing) return iconSharing.then(shareIcons);
      iconSharing = model.ensureIconFragments(refs, { request, manager: packs }).then(() => {
        for (const ref of refs) sharedIcons.add(ref);
        iconFailure = "";
        model.invalidateProjectIconFragments?.({ clearRegistry: false });
      }).finally(() => { iconSharing = null; });
      return iconSharing;
    }

    function afterIconShare() {
      return shareIcons().catch(error => {
        if (iconFailure !== error.message) {
          iconFailure = error.message;
          showToast("The drawing is saved, but an icon could not be shared. LedgerBoard will try again.", "warning");
        }
      });
    }

    // ---- Messages -------------------------------------------------------

    function ui() {
      return studio.ui ?? null;
    }

    function announce(message) {
      if (message) ui()?.announce(message);
    }

    function friendlyError(error) {
      return model.studioErrorMessage(error);
    }

    function fail(error) {
      const message = friendlyError(error);
      announce(message);
      showToast(message, "error");
    }

    function focusCanvas() {
      store.emit("focus-canvas");
    }

    function updateMissingPacks() {
      const banner = ui()?.banner;
      if (!banner) return;
      const document = store.getState().document;
      const missing = packs.state().ready ? model.missingShapePacks(document, model) : [];
      const refs = new Map();
      for (const page of Object.values(document?.pages ?? {})) for (const object of Object.values(page.objects ?? {})) {
        if (object.kind !== "shape" || typeof object.shape !== "string" || model.resolveShape(object.shape)) continue;
        const id = object.shape.split(".")[0];
        if (!refs.has(id)) refs.set(id, new Set());
        refs.get(id).add(object.shape);
      }
      const signature = missing.map(id => `${id}:${refs.get(id)?.size ?? 0}`).join("\n");
      if (signature === missingPackSignature && (!signature || banner.has("missing-packs"))) return;
      missingPackSignature = signature;
      if (!missing.length) { banner.hide("missing-packs"); return; }
      const official = missing.filter(id => /^(?:azure|aws|google)-icons$/.test(id));
      const names = { 'azure-icons': 'Azure', 'aws-icons': 'AWS', 'google-icons': 'Google Cloud' };
      const vendors = { 'azure-icons': 'Microsoft’s', 'aws-icons': 'Amazon’s', 'google-icons': 'Google Cloud’s' };
      const counts = official.map(id => `${refs.get(id)?.size ?? 1} ${names[id]} ${(refs.get(id)?.size ?? 1) === 1 ? 'icon' : 'icons'}`);
      const total = official.reduce((count, id) => count + (refs.get(id)?.size ?? 1), 0);
      const message = official.length
        ? `${counts.join(' and ')} ${total === 1 ? 'is' : 'are'} missing on this computer. Add ${official.length === 1 ? vendors[official[0]] : 'the official'} icons to see ${total === 1 ? 'it' : 'them'}.`
        : `Some shape packs are missing: ${missing.join(", ")}. Drawings keep their placeholders.`;
      banner.show("missing-packs", {
        tone: "warning", message,
        actions: official.length ? official.map((id, index) => ({ label: index ? `Add ${names[id]} icons` : "Add icons", primary: index === 0,
          onSelect: () => { void studio.library?.addIcons?.(id.split("-")[0], { manager: packs, announce, showToast, standalone }).catch(fail); } }))
          : [{ label: "Manage packs…", primary: true, onSelect: () => studio.packsUi?.open({ manager: packs, announce, standalone, missing }) }],
      });
    }

    // ---- Document state -------------------------------------------------

    function doc() {
      return store.getState().document;
    }

    function canonical(value) {
      if (!canonicalCache.has(value)) canonicalCache.set(value, model.writeDiagram(value));
      return canonicalCache.get(value);
    }

    function isDirty() {
      const current = doc();
      if (!current) return false;
      if (file?.versionCopy && !file.fileId) return true;
      if (current === savedDocument) return false;
      return canonical(current) !== savedSource;
    }

    function hasBackup() {
      const current = doc();
      return Boolean(current) && backup !== null && backup === canonical(current);
    }

    function hasConfirmedDownload(suspended = false) {
      if (!suspended) return hasBackup();
      const document = realContext?.store.state.document;
      return Boolean(document && realContext.backup !== null && realContext.backup === canonical(document));
    }

    function hasPendingInput() {
      if (elements?.diagramTransfer.open && PENDING_INPUT_MODES.has(transfer?.mode)) return true;
      if (store.pending.hasPending()) return true;
      const textEditor = document.getElementById("studioTextEditor");
      return Boolean(textEditor && !textEditor.hidden && store.getState().open);
    }

    function hasUnsavedWork() {
      if (sampleMode) return false;
      return busy || store.hasOpenGesture() || hasPendingInput() || ((isDirty() || Boolean(external)) && !hasBackup());
    }

    function snapshot() {
      if (sampleMode || samplePaused() || !file?.fileId || !file.gallery || typeof file.path !== "string") return null;
      store.pending.flushAll();
      if (busy || store.hasOpenGesture() || hasPendingInput() || !isDirty()) return null;
      const source = canonical(doc());
      const base = file.source ?? savedSource;
      if (typeof base !== "string" || source === base) return null;
      const saving = savingSource?.fileId === file.fileId ? root.LedgerBoardProjectStorage?.sourceHash?.(savingSource.source) : null;
      return { path: file.path.startsWith("diagrams/") ? file.path : `diagrams/${file.path}`, source, base, ...(saving ? { saving } : {}) };
    }

    function captureContext() {
      return {
        store: store.host.snapshot(), file, savedSource, savedDocument, savedAt, external, backup, downloadOffered,
      };
    }

    function restoreContext(context) {
      file = context.file;
      savedSource = context.savedSource;
      savedDocument = context.savedDocument;
      savedAt = context.savedAt;
      external = context.external;
      backup = context.backup;
      downloadOffered = context.downloadOffered;
      store.host.restore(context.store);
      if (external) showRecoveryBanner();
      else for (const id of OWN_BANNERS) ui()?.banner.hide(id);
      updateLegacyBanner();
      refreshStatus();
    }

    function suspendedDiagram() {
      const document = (sampleMode ? realContext?.store.state : store.getState())?.document;
      return document ? { title: document.title || "Untitled diagram" } : null;
    }

    function suspendedUpdateSafety() {
      if (!sampleMode) return updateSafety();
      if (!realContext) return { status: "clean", message: "" };
      const context = realContext;
      if (context.store.text || context.store.pending.hasPending()) return { status: "editing", message: "Your original diagram has an unfinished edit." };
      const document = context.store.state.document;
      if (document && (context.external || (document !== context.savedDocument && canonical(document) !== context.savedSource))
          && !hasConfirmedDownload(true)) {
        return { status: "diagram", message: "Your original diagram has unsaved changes." };
      }
      return { status: "clean", message: "" };
    }

    function samplePaused() { return !sampleMode && document.body?.dataset.sample === "true"; }

    function pauseForSample() {
      root.clearTimeout(autosaveTimer);
      autosaveTimer = null;
    }

    function markSamplePending() {
      root.document.body.dataset.samplePending = "true";
      const section = root.document.getElementById("diagramsView");
      const loading = root.document.getElementById("studioSampleLoading");
      section?.setAttribute("aria-busy", "true");
      if (loading) loading.hidden = false;
    }

    function clearSamplePending() {
      delete root.document.body.dataset.samplePending;
      const section = root.document.getElementById("diagramsView");
      const loading = root.document.getElementById("studioSampleLoading");
      section?.removeAttribute("aria-busy");
      if (loading) loading.hidden = true;
    }

    function openSample(document) {
      if (sampleMode && store.getState().open && doc()?.id === document.id) return true;
      if (sampleMode && store.getState().open) sampleContexts.set(doc().id, captureContext());
      if (sampleOpening) {
        markSamplePending();
        return sampleOpening;
      }
      const wait = saving || (busy ? busyDone : null);
      if (wait) {
        markSamplePending();
        sampleOpening = wait.then(() => {
          sampleOpening = null;
          if (root.document.body?.dataset.sample !== "true") { clearSamplePending(); return false; }
          return openSample(document);
        }, (error) => {
          sampleOpening = null;
          clearSamplePending();
          fail(error);
          return false;
        });
        return sampleOpening;
      }
      if (busy) {
        announce("The current diagram operation must finish before opening the preview.");
        return false;
      }
      clearSamplePending();
      if (!sampleMode) realContext = captureContext();
      sampleMode = true;
      loadToken++;
      changeSequence++;
      root.clearTimeout(autosaveTimer);
      autosaveTimer = null;
      const saved = sampleContexts.get(document.id) ?? sampleContext;
      if (saved && saved.store.state.document?.id === document.id) {
        restoreContext(saved);
        if (JSON.stringify(doc().tickets) !== JSON.stringify(document.tickets)) {
          const metadata = Object.fromEntries(["description", "extensions"].filter((key) => Object.hasOwn(doc(), key)).map((key) => [key, doc()[key]]));
          store.host.applySilently([{ op: "setMetadata", metadata: { ...metadata, title: doc().title, tickets: [...document.tickets] } }]);
        }
      }
      else {
        file = { fileId: document.id, path: null, name: `${document.title}.ledgerdraw`, sample: true };
        savedSource = canonical(document);
        savedDocument = document;
        savedAt = null;
        external = null;
        backup = null;
        downloadOffered = null;
        store.host.load(document, { file: fileForStore(), preservePending: true, fitView: true });
        for (const id of OWN_BANNERS) ui()?.banner.hide(id);
        refreshStatus();
      }
      sampleContext = null;
      onStateChange();
      return true;
    }

    function leaveSample() {
      clearSamplePending();
      if (!sampleMode) {
        if (realChanged) {
          realChanged = false;
          void checkExternal();
        }
        scheduleAutosave();
        return;
      }
      if (store.getState().open) sampleContexts.set(doc().id, captureContext());
      sampleContext = null;
      sampleMode = false;
      loadToken++;
      changeSequence++;
      root.clearTimeout(autosaveTimer);
      autosaveTimer = null;
      if (realContext) restoreContext(realContext);
      if (realChanged) {
        realChanged = false;
        void checkExternal();
      }
      scheduleAutosave();
      onStateChange();
    }

    function sampleUnavailable() {
      announce("This is an interactive preview. No files are read or saved.");
      return false;
    }

    function confirmDiscard() {
      return !busy && !store.hasOpenGesture() && (!hasUnsavedWork() || confirm("Discard unsaved diagram changes?"));
    }

    function current() {
      const state = store.getState();
      return { id: state.document?.id, tickets: state.document?.tickets ?? [], gallery: state.file?.gallery, sequence: changeSequence };
    }

    function ticketMetadata(document, tickets) {
      const metadata = Object.fromEntries(["description", "extensions"].filter((key) => Object.hasOwn(document, key)).map((key) => [key, document[key]]));
      return { ...metadata, title: document.title, tickets };
    }

    function ticketOperation(document, id, linked) {
      const tickets = new Set(document.tickets);
      if (linked) tickets.add(id); else tickets.delete(id);
      return { op: "setMetadata", metadata: ticketMetadata(document, [...tickets]) };
    }

    function renamedTickets(document, names) {
      return [...new Set(document?.tickets?.map((ticket) => Object.hasOwn(names, ticket) ? names[ticket] : ticket) ?? [])];
    }

    function renamedDocument(document, names) {
      if (!document?.tickets?.some((ticket) => Object.hasOwn(names, ticket) && names[ticket] !== ticket)) return document;
      return model.applyTransaction(document, [{ op: "setMetadata", metadata: ticketMetadata(document, renamedTickets(document, names)) }]).document;
    }

    function applyTicketRenames(names) {
      if (!names || !file?.fileId || sampleMode) return;
      const replace = (source) => typeof source === "string" ? root.LedgerBoardProjectStorage?.renameDiagramTickets?.(source, names) ?? source : source;
      if (typeof file.source === "string") file = { ...file, source: replace(file.source) };
      savedSource = replace(savedSource);
      savedDocument = renamedDocument(savedDocument, names);
      const document = doc();
      if (document?.tickets?.some((ticket) => Object.hasOwn(names, ticket) && names[ticket] !== ticket)) {
        store.host.applySilently([{ op: "setMetadata", metadata: ticketMetadata(document, renamedTickets(document, names)) }]);
      }
    }

    async function setTicketLink(id, linked) {
      const document = doc();
      if (!document) return { ok: false, code: "closed" };
      const has = document.tickets.includes(id);
      if (has === linked) return { ok: true, unchanged: true };
      if (sampleMode) {
        const result = store.host.applySilently([ticketOperation(document, id, linked)]);
        if (result.ok) root.LedgerBoardSample?.setTickets?.(document.id, doc().tickets);
        return result;
      }
      if (!file?.fileId || file.readOnly) return { ok: false, code: "permission" };
      if (external) return { ok: false, code: "changed", message: external };
      if (saving) await saving;
      if (busy || store.hasOpenGesture()) return { ok: false, code: "busy", message: "Finish the current diagram operation and try again." };
      store.pending.flushAll();
      const target = file;
      const token = loadToken;
      const disk = await request("diagramRead", { fileId: target.fileId });
      if (token !== loadToken) return { ok: false, code: "changed", message: "The open diagram changed. Try again." };
      if (!disk.ok || disk.file?.source !== target.source) {
        const message = disk.ok ? `${target.name} changed outside LedgerBoard. Your draft was kept.` : disk.message || "The diagram could not be read.";
        pauseForChange(message, disk.ok ? "changed" : disk.code);
        return { ok: false, code: disk.ok ? "changed" : disk.code || "error", message };
      }
      const before = doc().tickets;
      const operation = ticketOperation(doc(), id, linked);
      const changed = store.host.applySilently([operation]);
      if (!changed.ok) return changed;
      const saved = await saveNow();
      if (saved) return { ok: true, file: { ...file }, source: canonical(doc()) };
      const after = doc();
      if (after && file?.fileId === target.fileId) {
        store.host.applySilently([{ op: "setMetadata", metadata: ticketMetadata(after, before) }]);
      }
      return { ok: false, code: "changed", message: external || "The link could not be saved. The drawing was kept." };
    }

    function fileForStore() {
      if (!file) return null;
      return {
        fileId: file.fileId ?? null,
        path: typeof file.path === "string" ? file.path : null,
        name: file.name,
        gallery: file.gallery === true,
        readOnly: file.readOnly === true,
        sample: file.sample === true,
      };
    }

    function refreshStatus() {
      const state = store.getState();
      if (!state.open) return;
      if (sampleMode) {
        const next = Object.freeze({ status: "sample", label: "Preview · in this tab", message: "Interactive preview · No files are read or saved. Changes last until you reload.", at: null });
        if (state.save?.status !== next.status) store.host.patch({ save: next });
        return;
      }
      const next = model.studioSaveStatus({
        external,
        saving: Boolean(saving),
        fileId: file?.fileId ?? null,
        versionCopy: file?.versionCopy === true,
        backup: hasBackup(),
        dirty: isDirty() || store.pending.hasPending(),
        readOnly: state.file?.readOnly === true,
        at: savedAt,
        name: file?.name,
      });
      const previous = state.save;
      if (previous?.status !== next.status || previous.label !== next.label || previous.message !== next.message
        || previous.at !== next.at) {
        store.host.patch({ save: next });
      }
    }

    // ---- Host requests --------------------------------------------------

    function request(type, payload = {}) {
      if (sampleMode && type.startsWith("diagram")) return Promise.resolve({ ok: false, code: "sample", message: "This preview does not access files." });
      const requestId = `diagram-${++requestSequence}`;
      return new Promise((resolve) => {
        const timeout = INTERACTIVE.has(type) ? null : root.setTimeout(() => {
          pending.delete(requestId);
          resolve({ ok: false, code: "error", message: "The diagram file operation did not respond." });
        }, REQUEST_TIMEOUT_MS);
        pending.set(requestId, (message) => {
          root.clearTimeout(timeout);
          resolve(message);
        });
        postMessage({ type, requestId, ...payload });
      });
    }

    function handleHostMessage(message) {
      if (message?.type === "projectRemote" && message.kind === "ticket-renamed" && message.diagrams && file?.path) {
        const path = file.path.startsWith("diagrams/") ? file.path : `diagrams/${file.path}`;
        if (message.diagrams[path]) applyTicketRenames(message.diagrams[path]);
        return true;
      }
      if (message?.type === "diagramTreeChanged") {
        if (!sampleMode && !samplePaused()) void packs.refresh();
        return true;
      }
      if (message?.type === "diagramChanged") {
        if ((sampleMode || samplePaused()) && message.fileId && message.fileId === (sampleMode ? realContext?.file?.fileId : file?.fileId)) realChanged = true;
        if (!sampleMode && !samplePaused() && message.fileId && message.fileId === file?.fileId) void checkExternal();
        return true;
      }
      if (message?.type !== "diagramResult") return false;
      if (transfer?.modelRequestId && transfer.modelRequestId === message.requestId && elements.diagramTransfer.open) {
        void receiveModelProposal(transfer, message);
        return true;
      }
      if (!pending.has(message.requestId)) return false;
      const resolve = pending.get(message.requestId);
      pending.delete(message.requestId);
      resolve(message);
      return true;
    }

    async function withBusy(task) {
      if (busy) return undefined;
      busy = true;
      let resolveBusy;
      busyDone = new Promise((resolve) => { resolveBusy = resolve; });
      store.host.patch({ busy: true });
      onStateChange();
      try {
        return await task();
      } finally {
        busy = false;
        busyDone = null;
        resolveBusy();
        store.host.patch({ busy: false });
        onStateChange();
        scheduleAutosave();
        if (checkAgain) root.setTimeout(() => void checkExternal(), 0);
      }
    }

    // ---- Autosave -------------------------------------------------------

    function canAutosave() {
      const state = store.getState();
      return Boolean(!sampleMode && !samplePaused() && state.document && file?.fileId && !state.file?.readOnly && !external && !busy
        && !store.hasOpenGesture() && isDirty());
    }

    function scheduleAutosave() {
      root.clearTimeout(autosaveTimer);
      autosaveTimer = null;
      if (saving || !canAutosave()) return;
      autosaveTimer = root.setTimeout(() => {
        autosaveTimer = null;
        void saveNow();
      }, model.studioAutosaveDelay);
    }

    /** Writes the open diagram until the file matches it; concurrent callers share one run. */
    function saveNow() {
      if (saving) return saving;
      if (!canAutosave()) return Promise.resolve(!isDirty());
      root.clearTimeout(autosaveTimer);
      autosaveTimer = null;
      saving = (async () => {
        let outcome = true;
        try {
          while (outcome && canAutosave()) outcome = await writeOnce();
        } finally {
          saving = null;
          refreshStatus();
          onStateChange();
          scheduleAutosave();
          if (checkAgain) root.setTimeout(() => void checkExternal(), 0);
        }
        return outcome;
      })();
      refreshStatus();
      return saving;
    }

    async function writeOnce() {
      const token = loadToken;
      const written = doc();
      const source = canonical(written);
      const active = { fileId: file.fileId, source };
      savingSource = active;
      try {
        const result = await request("diagramSave", { fileId: file.fileId, expectedSource: file.source, source });
        if (token !== loadToken) return false;
        if (result.ok) {
          if (result.renames) applyTicketRenames(result.renames);
          const accepted = typeof result.file?.source === "string" ? result.file.source : source;
          file = { ...file, source: accepted };
          savedSource = accepted;
          savedDocument = result.renames ? renamedDocument(written, result.renames) : written;
          savedAt = Date.now();
          void afterIconShare();
          return true;
        }
        const message = result.message || "The diagram was not saved.";
        pauseForChange(message, result.code);
        showToast(message, "error");
        return false;
      } finally {
        if (savingSource === active) savingSource = null;
      }
    }

    /**
     * Commits pending inputs, then waits for autosave to write everything it can; `ok` is false when
     * the open diagram still has unsaved work.
     */
    async function flush() {
      if (samplePaused()) return { ok: false, reason: "sample" };
      store.pending.flushAll();
      const result = await settle();
      if (result.ok && iconSharing) await afterIconShare();
      return result;
    }

    /** Waits for autosave to write everything it can after pending inputs were committed. */
    async function settle() {
      if (saving) await saving;
      if (canAutosave()) await saveNow();
      const state = store.getState();
      if (!state.open) return { ok: true };
      if (external) return { ok: false, reason: "attention" };
      if (store.hasOpenGesture()) return { ok: false, reason: "gesture" };
      if (store.pending.hasPending()) return { ok: false, reason: "pending" };
      if (!isDirty() || hasBackup()) return { ok: true };
      return { ok: false, reason: file?.fileId ? "dirty" : "draft" };
    }

    // ---- External changes and recovery ---------------------------------

    function pauseForChange(message, code = null) {
      // A typed value that is not committed yet becomes an ordinary local edit first, so the conflict
      // flow (compare, reload or save a copy) keeps it beside the newer file instead of losing it.
      store.pending.flushAll();
      external = message;
      root.clearTimeout(autosaveTimer);
      autosaveTimer = null;
      discardStaleModelReview();
      store.host.patch({ externalChange: Object.freeze({ message, code: code ?? null }) });
      showRecoveryBanner();
      refreshStatus();
      onStateChange();
    }

    function clearExternal() {
      external = null;
      store.host.patch({ externalChange: null });
      ui()?.banner.hide("recovery");
    }

    function showRecoveryBanner() {
      if (!external) return;
      const linked = Boolean(file?.fileId);
      ui()?.banner.show("recovery", {
        tone: "warning",
        message: external,
        actions: [
          ...(linked ? [{ label: "Compare", onSelect: () => void compareWithDisk() }] : []),
          ...(linked ? [{ label: "Reload from disk", onSelect: () => void reloadWithDiscard() }] : []),
          { label: "Save a copy", primary: true, onSelect: () => void saveAs() },
          ...(linked ? [{ label: "Try again", onSelect: () => void retrySave() }] : []),
        ],
      });
    }

    /** Opens host-supplied text; opening never rewrites the file. */
    function readEditable(hostFile) {
      const read = model.readDiagram(hostFile.source);
      if (read.kind !== "editable") {
        throw new Error(`${hostFile.name} uses diagram format version ${read.version}, which this version of LedgerBoard cannot open.`);
      }
      return read.document;
    }

    async function stableRead(fileId, base = null) {
      const first = await request("diagramRead", { fileId });
      if (first.ok && first.file.source === base) return null;
      const second = await request("diagramRead", { fileId });
      if (first.ok !== second.ok
        || (first.ok ? first.file.source !== second.file.source : first.message !== second.message)) {
        return { ok: false, unstable: true, message: "The file is still changing. Try again when it settles." };
      }
      return second;
    }

    async function checkExternal() {
      const target = file;
      if (sampleMode || samplePaused()) return;
      if (!target?.fileId || external) {
        checkAgain = false;
        return;
      }
      if (checking || busy || saving) {
        checkAgain = true;
        return;
      }
      checking = true;
      checkAgain = false;
      const sequence = changeSequence;
      const token = loadToken;
      const editing = isDirty() || store.hasOpenGesture() || hasPendingInput();
      try {
        const result = await stableRead(target.fileId, target.source);
        if (!result || token !== loadToken || external) return;
        if (busy || saving || file.source !== target.source) {
          checkAgain = true;
          return;
        }
        if (!result.ok) {
          pauseForChange(result.message || "The diagram file is unavailable.", result.code);
          return;
        }
        try {
          readEditable(result.file);
        } catch (error) {
          pauseForChange(friendlyError(error), "invalid");
          return;
        }
        if (editing || isDirty() || store.hasOpenGesture() || hasPendingInput() || sequence !== changeSequence) {
          pauseForChange(`${target.name} changed outside LedgerBoard. Your draft was kept.`, "changed");
        } else if (openFile({ ...file, source: result.file.source }, { keepSelection: true, quiet: true })) {
          announce(`Reloaded ${target.name} after an external change.`);
        }
      } finally {
        checking = false;
        if (checkAgain && !busy && !saving) void checkExternal();
      }
    }

    async function retrySave() {
      if (!file?.fileId || busy || store.hasOpenGesture()) return false;
      const target = file;
      const token = loadToken;
      const result = await withBusy(() => stableRead(target.fileId));
      if (!result || token !== loadToken) return false;
      if (!result.ok) {
        pauseForChange(result.message || "The diagram file is unavailable.", result.code);
        return false;
      }
      if (result.file.source !== file.source) {
        announce(`${file.name} changed on disk. Compare it, reload it or save a copy.`);
        return false;
      }
      clearExternal();
      refreshStatus();
      onStateChange();
      await saveNow();
      if (external) return false;
      announce(`Saved ${file.name}.`);
      return true;
    }

    async function compareWithDisk() {
      if (!file?.fileId || store.hasOpenGesture() || busy) return;
      const target = file;
      const token = loadToken;
      const sequence = changeSequence;
      const result = await withBusy(() => stableRead(target.fileId));
      if (!result || token !== loadToken || sequence !== changeSequence) return;
      let text;
      try {
        if (!result.ok) throw new Error(result.message);
        text = model.studioCompareText(model.diffDiagrams(doc(), readEditable(result.file)));
      } catch (error) {
        text = `Cannot compare with the file: ${friendlyError(error)} Your diagram is unchanged.`;
      }
      const dialog = ui()?.dialog;
      const el = studio.dom?.el;
      if (!dialog || !el) {
        announce(text);
        return;
      }
      const body = el("pre", {
        class: "studio-dialog-text",
        tabindex: "0",
        "data-testid": "diagram-compare",
        style: { "white-space": "pre-wrap", "max-height": "50vh", overflow: "auto" },
      }, text);
      const choice = await dialog.modal({
        title: `Compare ${target.name} with the file on disk`,
        description: "Each line shows a value in your diagram, then the value in the file.",
        body,
        actions: [
          { label: "Close", value: "close" },
          { label: "Reload from disk", value: "reload", danger: true },
          { label: "Save a copy", value: "copy", primary: true, autofocus: true },
        ],
      });
      if (choice === "reload") void reloadWithDiscard({ confirmed: false });
      else if (choice === "copy") void saveAs();
    }

    async function reloadWithDiscard({ confirmed = false } = {}) {
      if (!file?.fileId || busy || store.hasOpenGesture()) return false;
      const name = file.name;
      if (!confirmed) {
        const dialog = ui()?.dialog;
        const agreed = dialog
          ? await dialog.confirm({
            title: "Reload from disk?",
            message: `Your changes to ${name} will be discarded and the version on disk opened instead.`,
            confirmLabel: "Discard and reload",
            cancelLabel: "Keep my changes",
            danger: true,
          })
          : await confirm("Reload from disk and discard changes to this diagram?");
        if (!agreed) return false;
      }
      const target = file;
      const token = loadToken;
      const sequence = changeSequence;
      const result = await withBusy(() => stableRead(target.fileId));
      if (!result || token !== loadToken || sequence !== changeSequence || store.hasOpenGesture()) return false;
      if (!result.ok) {
        pauseForChange(result.message || "The diagram file is unavailable.", result.code);
        return false;
      }
      const opened = openFile({ ...file, source: result.file.source }, { keepSelection: true, quiet: true });
      if (opened) {
        announce(`Reloaded ${name} from disk.`);
        focusCanvas();
      }
      return opened;
    }

    function watchFile() {
      if (standalone || sampleMode) return;
      const fileId = file?.fileId ?? undefined;
      void request("diagramWatch", { fileId }).then((result) => {
        if (fileId !== (file?.fileId ?? undefined)) return;
        if (!result.ok && fileId) fail(new Error(result.message || "The file could not be watched."));
        else if (fileId) void checkExternal();
      });
    }

    // ---- Opening and closing --------------------------------------------

    function showUnsupported(name, version) {
      const message = `${name} uses diagram format version ${version}, which this version of LedgerBoard cannot open. Update LedgerBoard to open it. The file was not changed.`;
      ui()?.banner.show("unsupported", {
        tone: "danger",
        message,
        actions: [{ label: "Dismiss", onSelect: () => ui()?.banner.hide("unsupported") }],
      });
      announce(message);
    }

    function updateLegacyBanner() {
      const banner = ui()?.banner;
      if (!banner) return;
      const state = store.getState();
      if (state.open && state.file?.legacy) {
        banner.show("legacy", {
          tone: "info",
          message: `${state.file.name} uses the earlier diagram format, so it opens read-only. Upgrade it to edit; the original file is kept unchanged.`,
          actions: [{
            label: "Upgrade to the new format",
            title: "Writes an editable .ledgerdraw copy beside the original",
            primary: true,
            onSelect: () => void upgradeLegacy(),
          }],
        });
      } else {
        banner.hide("legacy");
      }
    }

    function loadDocument(next, hostFile, saved, { keepSelection = false } = {}) {
      sharedIcons.clear();
      loadToken++;
      changeSequence++;
      root.clearTimeout(autosaveTimer);
      autosaveTimer = null;
      discardStaleModelReview();
      const before = store.getState();
      file = hostFile;
      savedSource = saved;
      savedDocument = saved !== null && saved === canonical(next) ? next : null;
      savedAt = null;
      external = null;
      backup = null;
      downloadOffered = null;
      store.host.load(next, {
        file: fileForStore(),
        ...(keepSelection && before.open ? { pageId: before.pageId, selection: before.selection, keepTool: true } : {}),
      });
      const banner = ui()?.banner;
      for (const id of ["recovery", "download", "unsupported"]) banner?.hide(id);
      updateLegacyBanner();
      refreshStatus();
      scheduleAutosave();
      watchFile();
      onStateChange();
      if (Object.values(next.pages ?? {}).some(page => Object.values(page.objects ?? {}).some(object => /^(?:azure|aws|google)-icons\./.test(object.shape)))) {
        const providers = [...new Set(Object.values(next.pages ?? {}).flatMap(page => Object.values(page.objects ?? {}))
          .map(object => object.shape?.split('-')[0]).filter(provider => ['azure', 'aws', 'google'].includes(provider)))];
        void packs.refresh().then(() => loadDeviceIcons(providers)).then(afterIconShare).catch(fail);
      }
    }

    /**
     * Shows `hostFile` ({fileId, name, source, path?, gallery?}). A `.ledgerdraw` file whose stored
     * title differs from its name adopts the name in memory; with `writeAdoption` the new title is
     * also saved. Returns false, leaving the open diagram as it was, when the file cannot be opened.
     */
    function openFile(hostFile, { keepSelection = false, quiet = false, writeAdoption = false } = {}) {
      if (sampleMode) return sampleUnavailable();
      let read;
      try {
        read = model.readDiagram(hostFile.source);
      } catch (error) {
        fail(new Error(`${hostFile.name} is not a valid LedgerBoard diagram: ${friendlyError(error)}`));
        return false;
      }
      if (read.kind !== "editable") {
        showUnsupported(hostFile.name, read.version);
        return false;
      }
      const original = read.document;
      const adopt = Boolean(hostFile.fileId) && model.studioFileFormat(hostFile.name) === "ledgerdraw";
      const next = adopt ? model.studioAdoptStem(original, hostFile.name) : original;
      loadDocument(next, { ...hostFile }, canonical(writeAdoption ? original : next), { keepSelection });
      if (!quiet) announce(`Opened ${model.diagramStem(hostFile.name) || hostFile.name}.`);
      return true;
    }

    async function openExternal(hostFile) {
      if (sampleMode) return false;
      if (busy || store.hasOpenGesture()) return false;
      if (!(await leaveCurrent())) return false;
      return openFile({ fileId: null, path: null, ...hostFile, gallery: false });
    }

    /** Flushes autosave, then asks before discarding work that could not be saved. */
    async function leaveCurrent() {
      if (!store.getState().open) return true;
      await flush();
      if (!hasUnsavedWork()) return true;
      if (busy || store.hasOpenGesture()) return false;
      const name = model.diagramStem(file?.name ?? "") || "This diagram";
      const unapplied = store.pending.labels();
      const message = unapplied.length
        ? `${name} has a change that could not be applied (${unapplied.join(", ")}). Discard it, or keep editing to correct it.`
        : !file?.fileId
          ? `${name} has not been saved to a file. Discard it, or keep editing and download or save a copy.`
          : `Changes to ${name} could not be saved. Discard them, or keep editing to compare, reload or save a copy.`;
      const dialog = ui()?.dialog;
      if (!dialog) return confirm("Discard unsaved diagram changes?");
      return dialog.confirm({ title: "Discard unsaved changes?", message, confirmLabel: "Discard changes", cancelLabel: "Keep editing", danger: true });
    }

    function blockedResult() {
      return { ok: false, reason: busy ? "busy" : "gesture" };
    }

    /** Opens a diagram from the tree; never rewrites it. */
    async function openEntry(entry) {
      if (sampleMode) return { ok: false, reason: "sample" };
      if (!entry?.fileId) return { ok: false, reason: "invalid" };
      const state = store.getState();
      if (state.open && file?.fileId === entry.fileId) {
        if (typeof entry.path === "string" && entry.path !== file.path) {
          file = { ...file, path: entry.path, name: entry.name ?? file.name, gallery: true };
          store.host.setFile(fileForStore());
        }
        return { ok: true };
      }
      if (busy || store.hasOpenGesture()) return blockedResult();
      if (!(await leaveCurrent())) return { ok: false, reason: "cancelled" };
      const sequence = changeSequence;
      store.host.patch({ loading: true });
      const result = await withBusy(() => request("diagramRead", { fileId: entry.fileId }));
      if (sampleMode) return { ok: false, reason: "sample" };
      store.host.patch({ loading: false });
      if (!result) return blockedResult();
      if (!result.ok) {
        fail(new Error(result.message || `${entry.name ?? "The diagram"} could not be opened.`));
        return { ok: false, reason: result.code || "error", code: result.code, notified: true };
      }
      if (sequence !== changeSequence && !(await leaveCurrent())) return { ok: false, reason: "cancelled" };
      const opened = openFile({ ...result.file, path: typeof entry.path === "string" ? entry.path : null, gallery: true });
      return opened ? { ok: true } : { ok: false, reason: "invalid", notified: true };
    }

    function resetAfterClose() {
      loadToken++;
      changeSequence++;
      root.clearTimeout(autosaveTimer);
      autosaveTimer = null;
      if (elements?.diagramTransfer.open) elements.diagramTransfer.close();
      const watched = file?.fileId;
      file = null;
      savedSource = null;
      savedDocument = null;
      savedAt = null;
      external = null;
      backup = null;
      downloadOffered = null;
      if (!standalone && watched) void request("diagramWatch", { fileId: undefined });
      store.host.close();
      for (const id of OWN_BANNERS) ui()?.banner.hide(id);
      onStateChange();
    }

    async function closeDiagram() {
      if (sampleMode) {
        if (store.getState().open) sampleContexts.set(doc().id, captureContext());
        resetAfterClose();
        return true;
      }
      if (!store.getState().open) return true;
      if (busy || store.hasOpenGesture()) return false;
      if (!(await leaveCurrent())) return false;
      resetAfterClose();
      return true;
    }

    /** The open diagram, or the folder holding it, was deleted: close it without writing. */
    function noteDeleted(path) {
      if (!file?.path || !model.studioPathWithin(file.path, path)) return false;
      const name = model.diagramStem(file.name);
      resetAfterClose();
      announce(`${name} was deleted and closed.`);
      return true;
    }

    /** Keeps the stored title equal to the file name for writable version 2 diagrams. */
    function adoptTitle() {
      const state = store.getState();
      if (!state.document || state.document.version !== 2 || state.file?.readOnly || !file?.name) return;
      const stem = model.diagramStem(file.name).trim();
      if (!stem || stem === state.document.title) return;
      store.host.applySilently(model.setTitleEdit(state.document, stem).operations);
    }

    /** The tree renamed or moved the open diagram or one of its folders; its `fileId` is unchanged. */
    function notePathChange(oldPath, newPath) {
      const moved = file?.path ? model.studioMovedPath(file.path, oldPath, newPath) : null;
      if (!moved) return false;
      file = { ...file, path: moved, name: model.studioPathParts(moved).name, gallery: true };
      store.host.setFile(fileForStore());
      adoptTitle();
      refreshStatus();
      onStateChange();
      return true;
    }

    async function renameOpen(value) {
      if (!store.getState().open || !file) return { ok: false, reason: "closed" };
      const checked = model.studioDiagramName(value);
      if (!checked.ok) {
        announce(checked.reason);
        return { ok: false, reason: "invalid", message: checked.reason };
      }
      if (busy || store.hasOpenGesture()) return blockedResult();
      store.pending.flushAll();
      const extension = model.studioFileFormat(file.name) === "ledger.json" ? ".ledger.json" : ".ledgerdraw";
      const name = `${checked.stem}${extension}`;
      if (typeof file.path !== "string") {
        if (file.fileId) {
          const message = "Only diagrams in the diagrams folder can be renamed here.";
          announce(message);
          return { ok: false, reason: "unsupported", message };
        }
        file = { ...file, name };
        store.host.setFile(fileForStore());
        adoptTitle();
        refreshStatus();
        onStateChange();
        announce(`Renamed to ${checked.stem}.`);
        return { ok: true };
      }
      if (name === file.name) return { ok: true, unchanged: true, path: file.path };
      await flush();
      const target = file;
      const token = loadToken;
      const result = await withBusy(() => request("diagramRename", { path: target.path, name }));
      if (!result) return blockedResult();
      if (token !== loadToken) return { ok: false, reason: "closed" };
      if (!result.ok) {
        const message = result.message || "The diagram could not be renamed.";
        announce(message);
        return { ok: false, reason: result.code || "error", code: result.code, message };
      }
      const path = typeof result.path === "string"
        ? result.path
        : model.studioJoinPath(model.studioPathParts(target.path).folder, name);
      file = { ...file, path, name: model.studioPathParts(path).name, fileId: result.fileId ?? file.fileId };
      store.host.setFile(fileForStore());
      adoptTitle();
      refreshStatus();
      onStateChange();
      store.emit("tree-changed", { path });
      announce(`Renamed to ${model.diagramStem(file.name)}.`);
      return { ok: true, path };
    }

    function draftFile(stem) {
      return { fileId: null, path: null, name: `${stem}.ledgerdraw`, draft: true };
    }

    /**
     * Creates a diagram and opens it. `options` is `{folder, name, ticket, template, source, document,
     * draft}` (a string is a ticket id). A `draft` stays in memory without a host request.
     */
    async function createNew(options = {}) {
      const opts = typeof options === "string" ? { ticket: options } : options ?? {};
      if (busy || store.hasOpenGesture()) return blockedResult();
      const checked = model.studioDiagramName(opts.name ?? "Untitled diagram");
      if (!checked.ok) {
        announce(checked.reason);
        return { ok: false, reason: "invalid", message: checked.reason };
      }
      if (sampleMode) {
        const document = root.LedgerBoardSample.newDiagram(checked.stem, opts.ticket, opts);
        openSample(root.LedgerBoardSample.diagram(model, document.id));
        return { ok: true, file: { ...document, fileId: document.id, name: `${checked.stem}.ledgerdraw`, sample: true } };
      }
      let created;
      try {
        created = model.studioNewDocument({
          id: `d${root.crypto.randomUUID()}`,
          stem: checked.stem,
          ticket: opts.ticket ?? null,
          template: opts.template,
          source: opts.source,
          document: opts.document,
        });
      } catch (error) {
        fail(error);
        return { ok: false, reason: "invalid", notified: true };
      }
      if (!(await leaveCurrent())) return { ok: false, reason: "cancelled" };
      if (opts.draft) {
        const draft = draftFile(checked.stem);
        loadDocument(created, draft, canonical(created));
        announce(`New diagram ${checked.stem}. It is a draft until you download or save a copy.`);
        return { ok: true, file: { path: null, fileId: null, name: draft.name } };
      }
      const path = model.studioJoinPath(opts.folder ?? "", `${checked.stem}.ledgerdraw`);
      const sequence = changeSequence;
      store.host.patch({ loading: true });
      const result = await withBusy(() => request("diagramCreate", { path, source: canonical(created), unique: true }));
      store.host.patch({ loading: false });
      if (!result) return blockedResult();
      if (!result.ok && ["permission", "unsupported"].includes(result.code)) {
        if (opts.noDraft) return { ok: false, code: result.code, message: result.message || "Choose a diagrams folder before drawing a linked diagram." };
        // No writable diagrams folder: keep the work as a draft the person can download or save as.
        const draft = draftFile(checked.stem);
        loadDocument(created, draft, canonical(created));
        announce(`New diagram ${checked.stem}. No diagrams folder is available, so it is a draft until you download or save a copy.`);
        return { ok: true, draft: true, file: { path: null, fileId: null, name: draft.name } };
      }
      if (!result.ok) {
        const message = result.message || "The diagram could not be created.";
        fail(new Error(message));
        return { ok: false, reason: result.code || "error", code: result.code, message, notified: true };
      }
      const hostFile = { ...result.file, path: typeof result.file.path === "string" ? result.file.path : path, gallery: true };
      const summary = { path: hostFile.path, fileId: hostFile.fileId, name: hostFile.name };
      store.emit("tree-changed", { path: hostFile.path });
      if (sequence !== changeSequence && !(await leaveCurrent())) return { ok: true, file: summary, opened: false };
      openFile(hostFile, { writeAdoption: true, quiet: true });
      announce(`Created ${model.diagramStem(hostFile.name)}.`);
      if (!opts.template) store.emit("rename-focus", { path: hostFile.path, fileId: hostFile.fileId });
      return { ok: true, file: summary };
    }

    /** Writes a version 2 copy of the open legacy diagram beside it and opens the copy; the original is kept. */
    async function upgradeLegacy() {
      const state = store.getState();
      if (!state.open || !state.file?.legacy) return { ok: false, reason: "unchanged" };
      if (busy || store.hasOpenGesture()) return blockedResult();
      const original = file;
      const stem = model.diagramStem(original?.name ?? "").trim() || state.document.title;
      const checked = model.studioDiagramName(stem);
      const name = checked.ok ? checked.stem : "Upgraded diagram";
      let upgraded;
      try {
        upgraded = model.studioNewDocument({ id: state.document.id, stem: name, document: state.document });
      } catch (error) {
        fail(error);
        return { ok: false, reason: "error", notified: true };
      }
      const folder = model.studioPathParts(typeof original?.path === "string" ? original.path : "").folder;
      const path = model.studioJoinPath(folder, `${name}.ledgerdraw`);
      const result = await withBusy(() => request("diagramCreate", { path, source: canonical(upgraded), unique: true }));
      if (!result) return blockedResult();
      if (!result.ok) {
        if (["permission", "unsupported"].includes(result.code)) {
          loadDocument(upgraded, draftFile(name), null);
          announce(`Upgraded a copy of ${original?.name ?? name}. Download it or save a copy to keep it; the original was kept unchanged.`);
          return { ok: true, draft: true };
        }
        fail(new Error(result.message || "The upgraded diagram could not be created."));
        return { ok: false, reason: result.code || "error", code: result.code, notified: true };
      }
      const hostFile = { ...result.file, path: typeof result.file.path === "string" ? result.file.path : path, gallery: true };
      openFile(hostFile, { writeAdoption: true, quiet: true });
      announce(`Upgraded to ${hostFile.name}. The original ${original?.name ?? "file"} was kept unchanged.`);
      store.emit("tree-changed", { path: hostFile.path });
      return { ok: true, file: { path: hostFile.path, fileId: hostFile.fileId, name: hostFile.name } };
    }

    async function openFromDevice(options = {}) {
      if (sampleMode) return sampleUnavailable();
      if (busy || store.hasOpenGesture()) return false;
      if (!(await leaveCurrent())) return false;
      const sequence = changeSequence;
      const result = await withBusy(() => request("diagramOpen"));
      if (!result || result.cancelled) return false;
      if (result.ok) {
        if (sequence !== changeSequence || store.hasOpenGesture()) {
          fail(new Error("The current diagram changed while the file was opening. Open the file again when ready."));
          return false;
        }
        return openFile({ ...result.file, gallery: false });
      }
      if (result.code === "unsupported") {
        chooseLocalFile();
        return true;
      }
      if (result.code === "permission" && options.onPermission) {
        options.onPermission(result);
        return false;
      }
      fail(new Error(result.message || "The diagram could not be opened."));
      return false;
    }

    function chooseLocalFile() {
      if (!fileInput) {
        fileInput = document.createElement("input");
        fileInput.type = "file";
        fileInput.accept = ".ledgerdraw,.json";
        fileInput.hidden = true;
        fileInput.tabIndex = -1;
        fileInput.setAttribute("aria-hidden", "true");
        fileInput.dataset.testid = "diagram-open-input";
        fileInput.addEventListener("change", () => void openChosenFile());
        document.body.append(fileInput);
      }
      fileInput.value = "";
      fileInput.click();
    }

    async function openChosenFile() {
      const [chosen] = fileInput.files ?? [];
      if (!chosen) return;
      const sequence = changeSequence;
      try {
        const limit = (model.limitsV2 ?? model.limits).bytes;
        if (chosen.size > limit) throw new Error(`${chosen.name} exceeds the ${Math.round(limit / 1048576)} MiB limit.`);
        const source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(await chosen.arrayBuffer());
        if (sequence !== changeSequence || store.hasOpenGesture()) throw new Error("The current diagram changed while the file was opening.");
        openFile({ fileId: null, path: null, name: chosen.name, source });
      } catch (error) {
        fail(error);
      }
    }

    // ---- Versions -------------------------------------------------------

    function versionSnapshot() {
      const open = doc();
      if (!open || busy || store.hasOpenGesture() || hasPendingInput()) return null;
      return canonical(open);
    }

    async function openVersion(hostFile, sequence) {
      if (sequence !== changeSequence || !await confirmDiscard()) return false;
      let read;
      try {
        read = readEditable(hostFile);
      } catch (error) {
        fail(error);
        return false;
      }
      loadDocument(read, { fileId: null, path: null, name: hostFile.name, versionCopy: true }, null);
      announce(`Opened ${hostFile.name} as a local copy.`);
      focusCanvas();
      return true;
    }

    // ---- Saving copies and exports ----------------------------------------

    function stemName() {
      const stem = file?.name ? model.diagramStem(file.name).trim() : "";
      const checked = model.studioDiagramName(stem || doc()?.title || "");
      return checked.ok ? checked.stem : "diagram";
    }

    function fileSafe(name) {
      const cleaned = String(name).replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "-").replace(/^[\s.]+|[\s.]+$/g, "").slice(0, 100);
      return cleaned || "diagram";
    }

    function diagramName() {
      const extension = doc().version === 1 ? ".ledger.json" : ".ledgerdraw";
      if (file?.name && model.studioFileFormat(file.name) === model.studioFileFormat(`x${extension}`)) return file.name;
      return `${stemName()}${extension}`;
    }

    /** The media type of a diagram file: `.ledgerdraw` text for version 2, JSON for version 1. */
    function mediaType(value) {
      return value.version === 1 ? "application/json" : "application/vnd.ledgerboard.drawing";
    }

    async function save() {
      if (sampleMode) return sampleUnavailable();
      const state = store.getState();
      if (!state.open || busy || store.hasOpenGesture()) return false;
      store.pending.flushAll();
      if (external) {
        showRecoveryBanner();
        announce(external);
        return false;
      }
      if (state.file?.readOnly) {
        announce(state.file.legacy
          ? "This diagram uses the earlier format and is read-only. Upgrade it to edit and save."
          : "This diagram is read-only.");
        return false;
      }
      if (!file?.fileId) return saveAs();
      // Pending inputs were committed above; committing a refused one again would repeat its warning.
      const result = await settle();
      if (!result.ok) return false;
      announce(`Saved ${model.diagramStem(file.name)}.`);
      return true;
    }

    /** Writes a copy to a place the person chooses and continues editing the copy. */
    async function saveAs() {
      if (sampleMode) return sampleUnavailable();
      if (!store.getState().open || busy || store.hasOpenGesture()) return false;
      store.pending.flushAll();
      if (saving) await saving;
      const written = doc();
      if (!written) return false;
      const source = canonical(written);
      const name = diagramName();
      const result = await withBusy(() => request("diagramSaveAs", { suggestedName: name, source, fileId: file?.fileId ?? undefined }));
      if (!result || result.cancelled) return false;
      if (result.ok) {
        loadToken++;
        file = {
          fileId: result.file.fileId,
          path: null,
          name: result.file.name,
          source: typeof result.file.source === "string" ? result.file.source : source,
          gallery: false,
        };
        savedSource = source;
        savedDocument = written;
        savedAt = Date.now();
        backup = null;
        clearDownloadOffer();
        clearExternal();
        store.host.setFile(fileForStore());
        updateLegacyBanner();
        refreshStatus();
        watchFile();
        scheduleAutosave();
        onStateChange();
        announce(`Saved a copy as ${result.file.name}. Changes now save to the copy.`);
        store.emit("tree-changed", {});
        return true;
      }
      if (result.code === "unsupported") {
        download(name, source, mediaType(written));
        offerDownloadReceipt(name, source);
        return true;
      }
      fail(new Error(result.message || "The diagram was not saved."));
      return false;
    }

    /**
     * Downloads (or, in VS Code, writes) a `.ledgerdraw` copy. A version 1 diagram is upgraded for the copy so
     * the file matches its name; the open diagram is unchanged.
     */
    function downloadCopy() {
      if (!doc()) return Promise.resolve(false);
      store.pending.flushAll();
      const open = doc();
      const copy = open.version === 1 ? model.upgradeDocument(open) : open;
      const name = open.version === 1 ? `${stemName()}.ledgerdraw` : diagramName();
      return exportCopy(name, canonical(copy), mediaType(copy), "json", canonical(open));
    }

    function ensureMeasurer() {
      if (store.canvas || measurerInstalled) return;
      const context = document.createElement("canvas").getContext?.("2d");
      if (!context) return;
      measurerInstalled = true;
      model.setTextMeasurer((text, { fontSize, fontStack, fontWeight, fontStyle }) => {
        context.font = `${fontStyle === "italic" ? "italic " : ""}${fontWeight === "bold" ? "700 " : ""}${fontSize}px ${fontStack}`;
        return context.measureText(text).width;
      });
    }

    function exportSvg({ scope = "current" } = {}) {
      const state = store.getState();
      if (!state.document) return Promise.resolve(false);
      ensureMeasurer();
      const multiPage = state.document.pageOrder.length > 1;
      const all = multiPage && scope === "all";
      const base = stemName();
      const name = all ? `${base} - all pages` : multiPage ? `${base} - ${state.page.name}` : base;
      const source = all ? model.allPagesSvg(state.document) : model.sceneSvg(state.document, state.pageId);
      return exportCopy(`${fileSafe(name)}.svg`, source, "image/svg+xml", "svg");
    }

    function printActive() {
      const view = document.getElementById("diagramsView");
      return Boolean(view && !view.hidden && store.getState().open);
    }

    function preparePrint(scope = "current") {
      const state = store.getState();
      if (!printHost || !printActive() || !state.document) return false;
      if (printed?.document === state.document && printed.pageId === state.pageId && printed.scope === scope) return true;
      try {
        ensureMeasurer();
        const scenes = model.printScenes(state.document, state.pageId, { scope });
        const fragment = document.createDocumentFragment();
        for (const scene of scenes) {
          const wrapper = document.createElement("section");
          wrapper.className = "studio-print-page";
          wrapper.dataset.pageId = scene.id;
          if (scenes.length > 1) {
            const title = document.createElement("h2");
            title.className = "studio-print-page-title";
            title.textContent = scene.name;
            wrapper.append(title);
          }
          const parsed = new DOMParser().parseFromString(scene.svg, "image/svg+xml");
          if (parsed.documentElement.localName !== "svg" || parsed.querySelector("parsererror")) {
            throw new Error("The diagram print view could not be rendered.");
          }
          const svg = document.importNode(parsed.documentElement, true);
          svg.setAttribute("preserveAspectRatio", "xMidYMid meet");
          wrapper.append(svg);
          fragment.append(wrapper);
        }
        printHost.replaceChildren(fragment);
        printHost.hidden = false;
        document.body.setAttribute("data-studio-print", "true");
        printed = { document: state.document, pageId: state.pageId, scope };
        return true;
      } catch (error) {
        fail(error);
        return false;
      }
    }

    function clearPrint() {
      if (!printHost) return;
      printHost.replaceChildren();
      printHost.hidden = true;
      document.body.removeAttribute("data-studio-print");
      printed = null;
      printScope = "current";
    }

    function print({ scope = "current" } = {}) {
      if (!store.getState().open) return false;
      if (!printHost) {
        fail(new Error("The diagram print view is unavailable."));
        return false;
      }
      if (typeof root.print !== "function") {
        fail(new Error("Printing is unavailable in this host. Export SVG instead."));
        return false;
      }
      printScope = scope === "all" ? "all" : "current";
      if (!preparePrint(printScope)) return false;
      try {
        root.print();
        return true;
      } catch (error) {
        fail(error);
        return false;
      }
    }

    async function exportCopy(name, source, mimeType, format, receipt = source) {
      if (standalone || sampleMode) {
        if (format === "png") downloadUrl(name, `data:image/png;base64,${source}`);
        else download(name, source, mimeType);
        if (format === "json") offerDownloadReceipt(name, receipt);
        else announce(`Downloaded ${name}.`);
        return true;
      }
      const result = await withBusy(() => request("diagramExport", {
        suggestedName: name, source, format, fileId: file?.fileId ?? undefined,
      }));
      if (!result || result.cancelled) return false;
      if (result.ok) {
        announce(`Wrote ${result.file?.name ?? name}.`);
        return true;
      }
      fail(new Error(result.message || "The copy was not written."));
      return false;
    }

    function offerDownloadReceipt(name, source) {
      downloadOffered = source;
      ui()?.banner.show("download", {
        tone: "info",
        message: `Requested a download of ${name}. Confirm when you have kept the file.`,
        actions: [{ label: "I kept the file", primary: true, onSelect: confirmDownload }],
      });
      announce(`Requested download of ${name}. Confirm after keeping the file.`);
      onStateChange();
    }

    function clearDownloadOffer() {
      downloadOffered = null;
      ui()?.banner.hide("download");
    }

    function confirmDownload() {
      if (!downloadOffered) return;
      backup = downloadOffered;
      clearDownloadOffer();
      refreshStatus();
      onStateChange();
      announce("Diagram copy confirmed.");
    }

    function download(name, source, mimeType) {
      const url = URL.createObjectURL(new Blob([source], { type: mimeType }));
      downloadUrl(name, url);
      root.setTimeout(() => URL.revokeObjectURL(url), 0);
    }

    function downloadUrl(name, url) {
      const link = document.createElement("a");
      link.href = url;
      link.download = name;
      link.hidden = true;
      document.body.append(link);
      link.click();
      link.remove();
    }

    function updateSafety() {
      if (sampleMode) return suspendedUpdateSafety();
      if (store.hasOpenGesture() || hasPendingInput()) return { status: "editing", message: "Finish the diagram edit, then try again." };
      if (hasUnsavedWork()) {
        return {
          status: "diagram",
          message: external
            ? "The open diagram needs recovery. Reload from disk or keep a copy before updating."
            : "The open diagram has unsaved changes. Save it, or download a copy, before reloading.",
        };
      }
      return { status: "clean", message: "" };
    }

    // ---- Interchange and proposal review --------------------------------

    function openTransfer(mode) {
      const state = store.getState();
      if (!elements || !TRANSFER_MODES.has(mode) || busy || store.hasOpenGesture() || elements.diagramTransfer.open
        || (mode !== "import" && !state.document) || (MODEL_MODES.has(mode) && standalone)) return false;
      if (PENDING_INPUT_MODES.has(mode) && state.file?.readOnly) {
        announce(state.file.legacy
          ? "This diagram uses the earlier format and is read-only. Upgrade it to edit."
          : "This diagram is read-only.");
        return false;
      }
      closeTransfer();
      const importing = mode === "import";
      const requesting = MODEL_MODES.has(mode);
      const editing = PENDING_INPUT_MODES.has(mode);
      transfer = {
        mode, invoker: document.activeElement, revision: 0, review: null,
        base: state.document, pageId: state.pageId, layerId: state.activeLayer, external,
        selection: [...state.selection],
      };
      invalidateTransfer();
      elements.diagramTransferTitle.textContent = { import: "Import Mermaid", proposal: "Paste changes (JSON)",
        model: "Propose with VS Code", tidy: "Tidy with Copilot", mermaid: "Export Mermaid", png: "Export PNG" }[mode];
      elements.diagramTransferLabel.textContent = importing ? "Mermaid flowchart" : mode === "tidy"
        ? "Describe the layout instruction (optional)" : requesting ? "Describe the edit" : "Changes (JSON)";
      elements.diagramTransferHelp.hidden = mode !== "proposal";
      if (mode === "proposal") elements.diagramTransferSource.setAttribute("aria-describedby", "diagramTransferHelp");
      else elements.diagramTransferSource.removeAttribute("aria-describedby");
      elements.diagramTransferInput.hidden = !editing;
      elements.diagramTransferSource.value = "";
      elements.diagramTransferSource.disabled = false;
      if (requesting) elements.diagramTransferSource.maxLength = 1000;
      else elements.diagramTransferSource.removeAttribute("maxlength");
      elements.diagramTransferSource.placeholder = importing ? 'flowchart LR\nA["Start"] --> B["Finish"]'
        : mode === "tidy" ? "For example: group by tier or put databases at the bottom" : "";
      elements.diagramTransferMapping.hidden = !importing || !state.document;
      elements.diagramTransferMapping.open = false;
      elements.diagramMappingSource.value = "";
      elements.diagramMappingTargets.replaceChildren();
      if (!elements.diagramTransferMapping.hidden) {
        const visible = model.visibleDiagramPage(state.page);
        const nodes = model.readingOrder(visible).filter((id) => visible.objects[id].kind !== "text"
          && !model.objectLayer(state.page, visible.objects[id]).locked);
        elements.diagramMappingTargets.replaceChildren(...nodes.map((id) => {
          const item = document.createElement("li");
          item.textContent = `${id}: ${model.objectLabel(state.page.objects[id], id).slice(0, 100)}`;
          return item;
        }));
      }
      elements.diagramPngOptions.hidden = mode !== "png";
      elements.diagramTransferCheck.hidden = !editing;
      elements.diagramTransferCheck.disabled = false;
      elements.diagramTransferCheck.textContent = requesting ? "Review payload" : "Preview";
      elements.diagramTransferApply.hidden = requesting;
      elements.diagramTransferApply.textContent = mode === "mermaid" ? "Export with losses" : mode === "png" ? "Export PNG" : "Apply";
      elements.diagramTransfer.showModal();
      if (editing) {
        onStateChange();
        if (requesting) {
          elements.diagramTransferStatus.textContent = transfer.selection.length
            ? "Scope: selected editable shapes and the lines between them."
            : "Scope: editable shapes and their lines on the current page.";
        }
        elements.diagramTransferSource.focus();
      } else if (mode === "png") {
        elements.diagramPngBackground.focus();
        elements.diagramTransferApply.disabled = false;
      } else {
        elements.diagramTransferCancel.focus();
        try {
          const review = model.exportMermaid(transfer.base, transfer.pageId);
          transfer.review = review;
          elements.diagramTransferStatus.textContent = "Only this page’s supported topology and labels are exported. Review the losses before exporting.";
          elements.diagramTransferChanges.replaceChildren(...review.losses.map((loss) => {
            const item = document.createElement("li");
            item.textContent = loss;
            return item;
          }));
          elements.diagramTransferPreview.hidden = false;
          elements.diagramTransferApply.disabled = false;
        } catch (error) {
          elements.diagramTransferStatus.textContent = friendlyError(error);
        }
      }
      return true;
    }

    function invalidateTransfer() {
      if (!transfer) return;
      transfer.revision++;
      transfer.review = null;
      elements.diagramTransferStatus.textContent = "";
      elements.diagramTransferPreview.hidden = true;
      elements.diagramTransferImage.hidden = true;
      elements.diagramTransferImage.removeAttribute("src");
      elements.diagramTransferChanges.replaceChildren();
      elements.diagramTransferApply.disabled = true;
      if (MODEL_MODES.has(transfer.mode)) {
        if (transfer.modelRequestId) {
          const requestId = transfer.modelRequestId;
          transfer.modelRequestId = null;
          postMessage({ type: "diagramModelCancel", requestId });
        }
        clearModelPayload(transfer);
        elements.diagramTransferApply.hidden = true;
      }
    }

    function clearModelPayload(pendingReview) {
      pendingReview.payload = null;
      elements.diagramModelDisclosure.hidden = true;
      elements.diagramModelPayload.value = "";
      elements.diagramModelSend.hidden = true;
      elements.diagramModelSend.disabled = true;
    }

    function discardStaleModelReview(kind = "diagram") {
      if (!MODEL_MODES.has(transfer?.mode) || !elements?.diagramTransfer.open) return;
      invalidateTransfer();
      elements.diagramTransferSource.value = "";
      elements.diagramTransferCheck.disabled = true;
      elements.diagramTransferStatus.textContent = `The open ${kind} changed. Close this review and open it again.`;
      elements.diagramTransferCancel.focus();
    }

    function closeTransfer() {
      if (!elements || elements.diagramTransfer.open || !transfer) return;
      const { invoker } = transfer;
      invalidateTransfer();
      elements.diagramTransferSource.value = "";
      elements.diagramMappingSource.value = "";
      elements.diagramMappingTargets.replaceChildren();
      transfer = null;
      scheduleAutosave();
      onStateChange();
      if (invoker instanceof HTMLElement && invoker.isConnected && !invoker.closest("[hidden]")) invoker.focus();
    }

    function stillCurrent(pendingReview, revision) {
      return transfer === pendingReview && transfer.revision === revision && elements.diagramTransfer.open;
    }

    function checkTransferBase(review) {
      const state = store.getState();
      if (review.base !== state.document || review.pageId !== state.pageId || review.layerId !== state.activeLayer
        || review.external !== external || store.hasOpenGesture() || busy) {
        throw new Error("The open diagram changed. Close this review and open it again.");
      }
    }

    function prepareModelPayload() {
      const pendingReview = transfer;
      invalidateTransfer();
      try {
        checkTransferBase(pendingReview);
        const builder = pendingReview.mode === "tidy" ? model.buildModelLayoutPayload : model.buildModelPayload;
        pendingReview.payload = builder(pendingReview.base, pendingReview.pageId, pendingReview.selection, elements.diagramTransferSource.value);
        elements.diagramModelPayload.value = pendingReview.payload.text;
        elements.diagramModelDisclosure.hidden = false;
        elements.diagramModelSend.hidden = false;
        elements.diagramModelSend.disabled = false;
        elements.diagramTransferStatus.textContent = "Review the exact text. Nothing is sent unless you approve it.";
        elements.diagramModelPayload.focus();
      } catch (error) {
        elements.diagramTransferStatus.textContent = friendlyError(error);
      }
    }

    function sendModelPayload() {
      const pendingReview = transfer;
      if (!MODEL_MODES.has(pendingReview?.mode) || !pendingReview.payload || pendingReview.modelRequestId
        || !elements.diagramTransfer.open) return;
      try {
        checkTransferBase(pendingReview);
      } catch (error) {
        invalidateTransfer();
        elements.diagramTransferStatus.textContent = friendlyError(error);
        return;
      }
      const requestId = `diagram-${++requestSequence}`;
      pendingReview.modelRequestId = requestId;
      elements.diagramTransferSource.disabled = true;
      elements.diagramTransferCheck.disabled = true;
      elements.diagramModelSend.disabled = true;
      elements.diagramTransferStatus.textContent = "Waiting for the VS Code model. You can cancel this request.";
      elements.diagramTransferCancel.focus();
      postMessage({ type: "diagramModelPropose", requestId, payload: pendingReview.payload.text });
    }

    async function receiveModelProposal(pendingReview, message) {
      pendingReview.modelRequestId = null;
      const revision = pendingReview.revision;
      const scope = pendingReview.payload;
      clearModelPayload(pendingReview);
      try {
        checkTransferBase(pendingReview);
        if (!message.ok) throw new Error(message.message || "The VS Code model request failed.");
        const review = pendingReview.mode === "tidy"
          ? await model.reviewModelLayoutPlan(pendingReview.base, pendingReview.pageId, scope, message.source, { layerId: pendingReview.layerId })
          : await model.reviewModelProposal(pendingReview.base, pendingReview.pageId, scope.ids, message.source);
        if (!stillCurrent(pendingReview, revision)) return;
        checkTransferBase(pendingReview);
        checkProposalLayers(pendingReview.base, review);
        renderTransferReview(pendingReview, pendingReview.base, review);
        elements.diagramTransferSource.value = "";
        elements.diagramTransferInput.hidden = true;
        elements.diagramTransferCheck.hidden = true;
        elements.diagramTransferApply.hidden = false;
        elements.diagramTransferPreview.focus();
      } catch (error) {
        if (!stillCurrent(pendingReview, revision)) return;
        elements.diagramTransferSource.disabled = false;
        elements.diagramTransferCheck.disabled = false;
        elements.diagramTransferStatus.textContent = friendlyError(error);
        elements.diagramTransferCheck.focus();
      }
    }

    function svgDataUrl(svg) {
      return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    }

    function checkProposalLayers(base, review) {
      const { pageId, changes, orderChange } = review;
      if (pageId !== store.getState().pageId) throw new Error("Open the proposal’s page before reviewing its changes.");
      const affected = new Set(changes.map(({ id }) => id));
      orderChange?.before.forEach((id, index) => {
        if (id !== orderChange.after[index]) affected.add(id);
      });
      for (const diagram of [base, review.document]) {
        const page = diagram.pages[pageId];
        const visible = model.visibleDiagramPage(page);
        const existing = [...affected].filter((id) => Object.hasOwn(page.objects, id));
        if (existing.some((id) => !Object.hasOwn(visible.objects, id)) || model.lockedInSelection(page, existing)) {
          throw new Error("The proposal would change a hidden or locked shape. Show or unlock its layer before reviewing.");
        }
      }
    }

    function renderTransferReview(pendingReview, base, review) {
      pendingReview.review = { ...review, documentBefore: base };
      const { changes, document: after, pageId, nodeIds, orderChange } = review;
      function changeItem(label, before, afterText) {
        const item = document.createElement("li");
        const action = document.createElement("strong");
        action.textContent = label;
        const beforeLine = document.createElement("p");
        beforeLine.textContent = `Before: ${before}`;
        const afterLine = document.createElement("p");
        afterLine.textContent = `After: ${afterText}`;
        item.append(action, beforeLine, afterLine);
        return item;
      }
      const items = changes.map(({ id, before, after: object }) => changeItem(
        `${!before ? "Add" : !object ? "Remove" : "Change"} ${id}`,
        model.studioDescribeRecord(before, id), model.studioDescribeRecord(object, id)));
      if (orderChange) items.push(changeItem("Change paint order", orderChange.before.join(", "), orderChange.after.join(", ")));
      const canApply = items.length > 0;
      const saveHint = file?.fileId && !external ? " Once applied, changes save automatically as you work." : " Apply does not save a file.";
      elements.diagramTransferStatus.textContent = canApply
        ? `${items.length} changes on ${after.pages[pageId].name}.${saveHint}`
        : "No changes to apply.";
      if (nodeIds && Object.entries(nodeIds).some(([source, id]) => source !== id)) {
        const mapping = document.createElement("li");
        mapping.textContent = `Node IDs: ${Object.entries(nodeIds).map(([source, id]) => `${source} → ${id}`).join(", ")}`;
        items.unshift(mapping);
      }
      ensureMeasurer();
      elements.diagramTransferChanges.replaceChildren(...items);
      elements.diagramTransferImage.src = svgDataUrl(model.sceneSvg(after, pageId));
      elements.diagramTransferImage.hidden = false;
      elements.diagramTransferPreview.hidden = false;
      elements.diagramTransferApply.disabled = !canApply;
    }

    async function previewTransfer(proposal) {
      const pendingReview = transfer;
      if (!pendingReview) return false;
      invalidateTransfer();
      const revision = pendingReview.revision;
      try {
        checkTransferBase(pendingReview);
        const source = elements.diagramTransferSource.value;
        const base = pendingReview.base ?? model.createDiagram({ id: `d${root.crypto.randomUUID()}`, title: "Imported flowchart" });
        let review;
        if (pendingReview.mode === "import") {
          const parsed = model.parseMermaid(source);
          if (!parsed.graph) {
            elements.diagramTransferStatus.textContent = parsed.diagnostics.map(({ line, message }) => `Line ${line}: ${message}`).join("\n");
            return false;
          }
          const pageId = pendingReview.pageId ?? base.pageOrder[0];
          const mapping = model.studioReadMapping(elements.diagramMappingSource.value);
          review = { ...model.previewMermaidImport(base, pageId, parsed.graph, mapping, { layerId: pendingReview.layerId }), pageId };
        } else {
          review = await model.reviewProposal(base, proposal ?? model.readDiagramJson(source), pendingReview.proposalOptions);
        }
        if (!stillCurrent(pendingReview, revision)) return false;
        checkTransferBase(pendingReview);
        if (pendingReview.mode === "proposal") checkProposalLayers(base, review);
        if (proposal !== undefined) elements.diagramTransferSource.value = JSON.stringify(proposal, null, 2);
        renderTransferReview(pendingReview, base, review);
        return true;
      } catch (error) {
        if (stillCurrent(pendingReview, revision)) elements.diagramTransferStatus.textContent = friendlyError(error);
        return false;
      }
    }

    function openProposalReview(proposal, options) {
      if (!openTransfer("proposal")) return Promise.resolve(false);
      transfer.proposalOptions = structuredClone(options);
      return previewTransfer(proposal);
    }

    async function rasterizePng({ width, height, svg }) {
      const parsed = new DOMParser().parseFromString(svg, "image/svg+xml");
      const outer = parsed.documentElement;
      const images = [...outer.querySelectorAll("image")];
      const ratio = Math.max(1, width / (Number(outer.getAttribute("width")) || width));
      const rasterized = new Map();
      for (const node of images) {
        const href = node.getAttribute("href") || node.getAttributeNS("http://www.w3.org/1999/xlink", "href");
        if (!href?.startsWith("data:image/svg+xml;base64,")) continue;
        const w = Math.max(1, Math.ceil((Number(node.getAttribute("width")) || 1) * ratio));
        const h = Math.max(1, Math.ceil((Number(node.getAttribute("height")) || 1) * ratio));
        const key = `${href}:${w}:${h}`;
        if (!rasterized.has(key)) {
          const picture = new Image();
          picture.src = href;
          await picture.decode();
          const art = document.createElement("canvas");
          art.width = w;
          art.height = h;
          const ink = art.getContext("2d");
          if (!ink) throw new Error("PNG rendering is unavailable in this editor.");
          ink.drawImage(picture, 0, 0, w, h);
          rasterized.set(key, art.toDataURL("image/png"));
        }
        const url = rasterized.get(key);
        node.setAttribute("href", url);
        if (node.hasAttributeNS("http://www.w3.org/1999/xlink", "href")) node.setAttributeNS("http://www.w3.org/1999/xlink", "xlink:href", url);
      }
      const image = new Image();
      image.src = svgDataUrl(images.length ? new XMLSerializer().serializeToString(outer) : svg);
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("PNG rendering is unavailable in this editor.");
      context.drawImage(image, 0, 0, width, height);
      const url = canvas.toDataURL("image/png");
      if (!url.startsWith("data:image/png;base64,")) throw new Error("The page could not be encoded as PNG.");
      return url;
    }

    async function applyTransfer() {
      const pendingReview = transfer;
      if (!pendingReview) return;
      try {
        checkTransferBase(pendingReview);
        if (pendingReview.mode === "png") {
          const state = store.getState();
          ensureMeasurer();
          const plan = model.scenePngPlan(state.document, state.pageId, {
            scale: Number(elements.diagramPngScale.value), background: elements.diagramPngBackground.value,
          });
          const multiPage = state.document.pageOrder.length > 1;
          const name = `${fileSafe(multiPage ? `${stemName()} - ${state.page.name}` : stemName())}.png`;
          elements.diagramTransferApply.disabled = true;
          const url = await withBusy(() => rasterizePng(plan));
          if (transfer !== pendingReview || !elements.diagramTransfer.open || !url) return;
          elements.diagramTransfer.close();
          await exportCopy(name, url.slice("data:image/png;base64,".length), "image/png", "png");
        } else if (pendingReview.mode === "mermaid" && pendingReview.review) {
          elements.diagramTransfer.close();
          await exportCopy(`${fileSafe(stemName())}.mmd`, pendingReview.review.source, "text/plain", "mermaid");
        } else if (pendingReview.review?.changes.length || pendingReview.review?.orderChange) {
          if (!pendingReview.base) {
            elements.diagramTransfer.close();
            await importAsNewDiagram(pendingReview.review.document);
            return;
          }
          const edit = { operations: pendingReview.review.operations, select: [] };
          const message = pendingReview.mode === "import" ? "Imported Mermaid flowchart."
            : pendingReview.mode === "tidy" ? "Applied the reviewed layout plan." : "Applied the reviewed proposal.";
          const outcome = store.commit(edit, message, { reviewed: true });
          if (!outcome.ok) return;
          elements.diagramTransfer.close();
          if (pendingReview.mode === "import") store.view.fit();
        }
      } catch (error) {
        if (transfer === pendingReview && elements.diagramTransfer.open) {
          elements.diagramTransferStatus.textContent = friendlyError(error);
          elements.diagramTransferApply.disabled = pendingReview.mode !== "png";
        } else {
          fail(error);
        }
      }
    }

    function importAsNewDiagram(imported) {
      return createNew({ name: "Imported flowchart", document: imported });
    }
  }

  root.LedgerBoardDiagramEditor = Object.freeze({ create });
})(window);
