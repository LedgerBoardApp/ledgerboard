/**
 * LedgerBoard Diagrams editor.
 *
 * Renders one diagram page as SVG and keeps every pointer action reachable
 * from the keyboard, the outline and the selection panel. All edits go through
 * the shared transaction model, so each committed gesture is one undo step.
 * The host is reached only through `postMessage` requests answered by a
 * `diagramResult` message; the editor itself makes no network requests.
 */
(function defineDiagramEditor(root) {
  "use strict";

  const SVG_NS = "http://www.w3.org/2000/svg";
  const NODE_TOOLS = new Set(["rect", "roundedRect", "ellipse", "diamond", "text"]);
  const TOOL_KEYS = { v: "select", r: "rect", u: "roundedRect", o: "ellipse", d: "diamond", t: "text", l: "line", a: "arrow", p: "ink" };
  const FREE_END = "__free";
  const AUTOSAVE_IDLE_MS = 850;
  const FILE_POLL_MS = 3000;

  function create({ postMessage, standalone = false, showToast = () => undefined, confirm = (text) => root.confirm(text), onStateChange = () => undefined }) {
    const model = root.LedgerBoardDiagram;
    const elements = collectElements();
    const canonicalCache = new WeakMap();
    const pending = new Map();
    const formFields = new Map();
    let requestSequence = 0;
    let transfer = null;
    let autosaveTimer = null;
    let checking = false;
    let checkAgain = false;
    let changeSequence = 0;
    const state = {
      document: null,
      pageId: null,
      layerId: model.baseLayer,
      history: model.createHistory(),
      savedSource: null,
      file: null,
      selection: [],
      tool: "select",
      view: { x: -40, y: -40, zoom: 1 },
      gesture: null,
      busy: false,
      needsFit: false,
      frame: 0,
      external: null,
      downloadOffered: null,
      backup: null,
      pendingInput: null,
      newInGallery: false,
    };

    bind();
    render();

    function collectElements() {
      const ids = [
        "diagramsView", "diagramsTitle", "diagramFileState", "diagramNewButton", "diagramOpenButton",
        "diagramSaveButton", "diagramSaveAsButton", "diagramDownloadButton", "diagramSvgButton",
        "diagramOpenInput", "diagramEmpty", "diagramEmptyNewButton", "diagramEmptyOpenButton",
        "diagramWorkspace", "diagramToolbar", "diagramUndoButton", "diagramRedoButton", "diagramDeleteButton",
        "diagramZoomOutButton", "diagramZoomLabel", "diagramZoomInButton", "diagramFitButton",
        "diagramCanvas", "diagramScene", "diagramOverlay", "diagramOutline", "diagramOutlineEmpty",
        "diagramSelectionSummary", "diagramObjectForm", "diagramLabelInput", "diagramGeometryFields",
        "diagramXInput", "diagramYInput", "diagramWidthInput", "diagramHeightInput", "diagramEndFields",
        "diagramFromSelect", "diagramToSelect", "diagramRemoveButton", "diagramConnectForm",
        "diagramConnectTarget", "diagramConnectKind", "diagramConnectLabel", "diagramAddForm",
        "diagramAddKind", "diagramAddLabel", "diagramAddConnect", "diagramTitleInput", "diagramAnnouncer",
        "diagramPasteMermaid", "diagramPasteProposal", "diagramModelProposal", "diagramExportMermaid", "diagramExportPng",
        "diagramTransfer", "diagramTransferTitle", "diagramTransferInput", "diagramTransferLabel", "diagramTransferSource",
        "diagramTransferMapping", "diagramMappingSource", "diagramMappingTargets", "diagramTransferStatus",
        "diagramTransferPreview", "diagramTransferImage", "diagramTransferChanges",
        "diagramPngOptions", "diagramPngBackground", "diagramPngScale",
        "diagramTransferCancel", "diagramTransferCheck", "diagramTransferApply",
        "diagramRecovery", "diagramRecoveryMessage", "diagramCompareButton", "diagramReloadButton",
        "diagramCopyButton", "diagramComparison", "diagramDownloadReceipt", "diagramConfirmDownload",
        "diagramModelDisclosure", "diagramModelPayload", "diagramModelSend",
        "diagramPageForm", "diagramPageSelect", "diagramPageName", "diagramPageBack", "diagramPageForward",
        "diagramAddPage", "diagramRemovePage", "diagramTemplateSelect", "diagramAddTemplate",
        "diagramLayerForm", "diagramLayerSelect", "diagramLayerName", "diagramAddLayer", "diagramLayerBack",
        "diagramLayerForward", "diagramLayerVisibility", "diagramLayerLock", "diagramAssignLayer",
        "diagramRouteForm", "diagramAvoidObstacles", "diagramWaypoints", "diagramRouteFallback", "diagramApplyRoute",
        "diagramSvgScopeField", "diagramSvgScope", "diagramAddButton", "diagramSelectionLayer",
      ];
      return Object.fromEntries(ids.map((id) => [id, document.getElementById(id)]));
    }

    function bind() {
      elements.diagramNewButton.addEventListener("click", newDiagram);
      elements.diagramEmptyNewButton.addEventListener("click", newDiagram);
      elements.diagramOpenButton.addEventListener("click", openDiagram);
      elements.diagramEmptyOpenButton.addEventListener("click", openDiagram);
      elements.diagramOpenInput.addEventListener("change", openChosenFile);
      elements.diagramSaveButton.addEventListener("click", () => save());
      elements.diagramSaveAsButton.addEventListener("click", () => saveAs());
      elements.diagramDownloadButton.addEventListener("click", downloadCopy);
      elements.diagramSvgButton.addEventListener("click", exportSvg);
      elements.diagramCompareButton.addEventListener("click", compareWithDisk);
      elements.diagramReloadButton.addEventListener("click", reloadWithDiscard);
      elements.diagramCopyButton.addEventListener("click", () => void saveAs());
      elements.diagramConfirmDownload.addEventListener("click", confirmDownload);
      bindPageControls();
      elements.diagramPasteMermaid.addEventListener("click", () => openTransfer("import"));
      elements.diagramPasteProposal.addEventListener("click", () => openTransfer("proposal"));
      elements.diagramModelProposal.addEventListener("click", () => openTransfer("model"));
      elements.diagramExportMermaid.addEventListener("click", () => openTransfer("mermaid"));
      elements.diagramExportPng.addEventListener("click", () => openTransfer("png"));
      elements.diagramTransferCheck.addEventListener("click", () => {
        if (transfer.mode === "model") prepareModelPayload();
        else void previewTransfer();
      });
      elements.diagramModelSend.addEventListener("click", sendModelPayload);
      elements.diagramTransferApply.addEventListener("click", () => void applyTransfer());
      elements.diagramTransferCancel.addEventListener("click", () => elements.diagramTransfer.close());
      elements.diagramTransfer.addEventListener("close", closeTransfer);
      for (const field of [elements.diagramTransferSource, elements.diagramMappingSource]) {
        field.addEventListener("input", invalidateTransfer);
      }
      elements.diagramUndoButton.addEventListener("click", undo);
      elements.diagramRedoButton.addEventListener("click", redo);
      elements.diagramDeleteButton.addEventListener("click", removeSelection);
      elements.diagramRemoveButton.addEventListener("click", removeSelection);
      elements.diagramZoomInButton.addEventListener("click", () => zoomBy(1.25));
      elements.diagramZoomOutButton.addEventListener("click", () => zoomBy(0.8));
      elements.diagramFitButton.addEventListener("click", fit);
      elements.diagramToolbar.querySelectorAll("[data-tool]").forEach((button) => {
        button.addEventListener("click", () => setTool(button.dataset.tool));
      });
      elements.diagramToolbar.addEventListener("keydown", rovingKeys(() => [...elements.diagramToolbar.querySelectorAll("button:not(:disabled)")], "ArrowLeft", "ArrowRight"));
      elements.diagramOutline.addEventListener("keydown", outlineKeys);
      elements.diagramObjectForm.addEventListener("submit", (event) => {
        event.preventDefault();
        applyObjectForm();
      });
      for (const input of [elements.diagramXInput, elements.diagramYInput, elements.diagramWidthInput,
        elements.diagramHeightInput, elements.diagramFromSelect, elements.diagramToSelect, elements.diagramLabelInput,
        elements.diagramTitleInput]) {
        input.addEventListener("input", () => {
          state.pendingInput = input;
          changeSequence += 1;
          onStateChange();
        });
        input.addEventListener("change", () => {
          state.pendingInput = null;
          if (input !== elements.diagramTitleInput) applyObjectForm();
          scheduleAutosave();
          onStateChange();
        });
      }
      for (const input of [elements.diagramPageName, elements.diagramLayerName,
        elements.diagramWaypoints, elements.diagramAvoidObstacles]) {
        input.addEventListener("input", () => {
          changeSequence += 1;
          scheduleAutosave();
          onStateChange();
        });
      }
      elements.diagramLabelInput.addEventListener("keydown", (event) => {
        if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
          event.preventDefault();
          state.pendingInput = null;
          applyObjectForm();
          scheduleAutosave();
          onStateChange();
        }
      });
      elements.diagramConnectForm.addEventListener("submit", (event) => {
        event.preventDefault();
        connectFromForm();
      });
      elements.diagramAddForm.addEventListener("submit", (event) => {
        event.preventDefault();
        addFromForm();
      });
      elements.diagramRouteForm.addEventListener("submit", (event) => {
        event.preventDefault();
        applyRouting();
      });
      elements.diagramTitleInput.addEventListener("change", () => {
        if (state.document) commit(model.setTitleEdit(state.document, elements.diagramTitleInput.value), "Renamed the diagram");
      });
      elements.diagramsView.addEventListener("keydown", historyKeys);
      const canvas = elements.diagramCanvas;
      canvas.addEventListener("pointerdown", pointerDown);
      canvas.addEventListener("pointermove", pointerMove);
      canvas.addEventListener("pointerup", pointerUp);
      canvas.addEventListener("pointercancel", cancelGesture);
      canvas.addEventListener("lostpointercapture", () => {
        if (state.gesture) cancelGesture();
      });
      canvas.addEventListener("wheel", wheel, { passive: false });
      canvas.addEventListener("keydown", canvasKeys);
      if (typeof root.ResizeObserver === "function") {
        new root.ResizeObserver(() => renderViewport()).observe(canvas);
      } else {
        root.addEventListener("resize", () => renderViewport());
      }
      if (standalone) {
        const poll = () => {
          if (document.visibilityState === "visible") void checkExternal();
        };
        root.setInterval(poll, FILE_POLL_MS);
        root.addEventListener("focus", poll);
        document.addEventListener("visibilitychange", poll);
      }
    }

    function bindPageControls() {
      elements.diagramPageSelect.addEventListener("change", () => {
        if (state.gesture) cancelGesture();
        switchPage(elements.diagramPageSelect.value);
        render();
        announce(`Viewing ${page().name}.`);
      });
      elements.diagramPageForm.addEventListener("submit", (event) => {
        event.preventDefault();
        performEdit(
          () => ({ ...model.renamePageEdit(state.document, state.pageId, elements.diagramPageName.value), select: state.selection }),
          "Page renamed.", event.currentTarget,
        );
      });
      elements.diagramPageBack.addEventListener("click", () => reorderPage(-1));
      elements.diagramPageForward.addEventListener("click", () => reorderPage(1));
      elements.diagramAddPage.addEventListener("click", () => addPage());
      elements.diagramRemovePage.addEventListener("click", removePage);
      for (const [id, name] of Object.entries(model.diagramTemplates)) {
        elements.diagramTemplateSelect.add(new Option(name, id));
      }
      elements.diagramAddTemplate.addEventListener("click", () => addPage(elements.diagramTemplateSelect.value));

      const packs = new Map();
      for (const [id, symbol] of Object.entries(model.diagramSymbols)) {
        if (!packs.has(symbol.pack)) {
          const group = document.createElement("optgroup");
          group.label = symbol.pack;
          packs.set(symbol.pack, group);
          elements.diagramAddKind.append(group);
        }
        packs.get(symbol.pack).append(new Option(symbol.name, id));
      }
      elements.diagramLayerSelect.addEventListener("change", () => {
        state.layerId = elements.diagramLayerSelect.value;
        if (state.gesture) cancelGesture();
        render();
        announce(`Active layer: ${activeLayer().name}.`);
      });
      elements.diagramLayerForm.addEventListener("submit", (event) => {
        event.preventDefault();
        updateLayer("rename", elements.diagramLayerName.value, "Layer renamed.", event.currentTarget);
      });
      elements.diagramAddLayer.addEventListener("click", () => {
        if (updateLayer("add", undefined, "Layer added.")) {
          elements.diagramLayerName.focus();
          elements.diagramLayerName.select();
        }
      });
      elements.diagramLayerBack.addEventListener("click", () => moveLayer(-1));
      elements.diagramLayerForward.addEventListener("click", () => moveLayer(1));
      elements.diagramLayerVisibility.addEventListener("click", () => updateLayer("hide", undefined, activeLayer().hidden ? "Layer shown." : "Layer hidden."));
      elements.diagramLayerLock.addEventListener("click", () => updateLayer("lock", undefined, activeLayer().locked ? "Layer unlocked." : "Layer locked."));
      elements.diagramAssignLayer.addEventListener("click", () => performEdit(
        () => model.assignLayerEdit(state.document, state.pageId, state.selection, state.layerId), "Selection moved to the active layer.",
      ));
    }

    // ---- Document state -------------------------------------------------

    function canonical(documentValue) {
      if (!canonicalCache.has(documentValue)) canonicalCache.set(documentValue, model.writeDiagram(documentValue));
      return canonicalCache.get(documentValue);
    }

    function page() {
      return state.document.pages[state.pageId];
    }

    function activeLayer() {
      const layers = model.pageLayers(page());
      return layers.find(({ id }) => id === state.layerId) ?? layers.find(({ id }) => id === model.baseLayer);
    }

    function selectionLocked() {
      return state.selection.length > 0 && model.lockedInSelection(page(), state.selection);
    }

    function switchPage(id) {
      state.pageId = id;
      state.layerId = model.baseLayer;
      state.selection = [];
      state.needsFit = true;
    }

    function isDirty() {
      if (!state.document) return false;
      if (state.savedSource === null) return state.newInGallery || state.file?.versionCopy === true || state.history.undo.length > 0;
      return canonical(state.document) !== state.savedSource;
    }

    function hasUnsavedWork() {
      return state.busy || Boolean(state.gesture) || hasPendingInput()
        || ((isDirty() || Boolean(state.external)) && !hasBackup());
    }

    function hasPendingInput() {
      return (elements.diagramTransfer.open && ["import", "proposal", "model"].includes(transfer?.mode))
        || Boolean(state.pendingInput) || [...formFields].some(([input, field]) => input[field.property] !== field.value);
    }

    function renderFormField(input, value, context, property = "value") {
      const previous = formFields.get(input);
      // A redraw of the same form must not erase text that has not been submitted.
      if (previous?.context === context && previous.value === value) return;
      formFields.set(input, { context, value, property });
      input[property] = value;
    }

    function clearFormFields(form) {
      for (const input of formFields.keys()) {
        if (input.form === form) formFields.delete(input);
      }
    }

    function hasBackup() {
      return state.backup !== null && state.backup === canonical(state.document);
    }

    function hasOpenGesture() {
      return Boolean(state.gesture);
    }

    function announce(message) {
      elements.diagramAnnouncer.textContent = "";
      elements.diagramAnnouncer.textContent = message;
    }

    function friendlyError(error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/connections: cycle/.test(message)) return "That arrow would close a loop. Diagram arrows cannot form a cycle; use a line instead.";
      if (/two different shapes/.test(message)) return "A connector needs two different shapes.";
      return message;
    }

    function fail(error) {
      const message = friendlyError(error);
      announce(message);
      showToast(message, "error");
    }

    function commit(edit, message, form, { reviewed = false } = {}) {
      if (!edit.operations.length) {
        if (form) {
          clearFormFields(form);
          render();
          scheduleAutosave();
        }
        return false;
      }
      try {
        const current = page();
        const operations = reviewed ? edit.operations : edit.operations.map((operation) => {
          if (operation.op !== "putObject" || operation.page !== state.pageId || Object.hasOwn(current.objects, operation.id)) return operation;
          const layer = activeLayer();
          if (layer.hidden || layer.locked) throw new Error("Choose a visible, unlocked layer to draw on.");
          return { ...operation, object: model.withObjectLayer(operation.object, layer.id) };
        });
        state.document = model.commitEdit(state.history, state.document, operations);
      } catch (error) {
        fail(error);
        return false;
      }
      if (edit.pageId && edit.pageId !== state.pageId) switchPage(edit.pageId);
      if (edit.layerId) state.layerId = edit.layerId;
      retainVisibleSelection(edit.select);
      changeSequence += 1;
      elements.diagramComparison.hidden = true;
      if (form) clearFormFields(form);
      render();
      scheduleAutosave();
      if (message) announce(message);
      return true;
    }

    function performEdit(build, message, form) {
      if (!state.document || state.gesture) return false;
      try {
        return commit(build(), message, form);
      } catch (error) {
        fail(error);
        return false;
      }
    }

    function addPage(template) {
      if (performEdit(() => model.addPageEdit(state.document, template), "Page added.")) {
        elements.diagramPageName.focus();
        elements.diagramPageName.select();
      }
    }

    function removePage() {
      if (page().order.length && !confirm(`Remove "${page().name}" and its objects? You can undo this.`)) return;
      if (performEdit(() => model.removePageEdit(state.document, state.pageId), "Page removed.")) elements.diagramPageSelect.focus();
    }

    function reorderPage(step) {
      if (performEdit(() => ({ ...model.reorderPageEdit(state.document, state.pageId, step), select: state.selection }), "Page order updated.")) {
        if (document.activeElement?.disabled || document.activeElement === document.body) elements.diagramPageSelect.focus();
      }
    }

    function updateLayer(action, value, message, form) {
      return performEdit(() => ({ ...model.layerEdit(state.document, state.pageId, action, state.layerId, value), select: state.selection }), message, form);
    }

    function moveLayer(step) {
      if (updateLayer("move", step, "Layer order updated.")) {
        if (document.activeElement?.disabled || document.activeElement === document.body) elements.diagramLayerSelect.focus();
      }
    }

    function combine(builders) {
      let working = state.document;
      const operations = [];
      let select = [];
      for (const build of builders) {
        const edit = build(working);
        if (!edit.operations.length) continue;
        working = model.applyTransaction(working, edit.operations).document;
        operations.push(...edit.operations);
        select = edit.select;
      }
      return { operations, select };
    }

    function undo() {
      replay(model.undoEdit, "Undone");
    }

    function redo() {
      replay(model.redoEdit, "Redone");
    }

    function replay(step, message) {
      if (!state.document || state.gesture) return;
      const next = step(state.history, state.document);
      if (!next) return;
      state.document = next;
      if (!Object.hasOwn(next.pages, state.pageId)) switchPage(next.pageOrder[0]);
      retainVisibleSelection(state.selection);
      changeSequence += 1;
      elements.diagramComparison.hidden = true;
      render();
      scheduleAutosave();
      announce(message);
    }

    function retainVisibleSelection(selection) {
      const { objects } = model.visibleDiagramPage(page());
      state.selection = selection.filter((id) => Object.hasOwn(objects, id));
    }

    function loadDocument(documentValue, file, savedSource, { keepSelection = false, newInGallery = false } = {}) {
      changeSequence += 1;
      root.clearTimeout(autosaveTimer);
      discardStaleModelReview();
      state.document = documentValue;
      const samePage = keepSelection && Object.hasOwn(documentValue.pages, state.pageId);
      if (samePage) {
        retainVisibleSelection(state.selection);
      } else {
        switchPage(documentValue.pageOrder[0]);
      }
      state.history = model.createHistory();
      state.savedSource = savedSource;
      state.file = file;
      state.gesture = null;
      state.external = null;
      state.pendingInput = null;
      formFields.clear();
      state.backup = null;
      state.downloadOffered = null;
      state.newInGallery = newInGallery;
      elements.diagramComparison.hidden = true;
      if (!keepSelection) {
        elements.diagramSvgScope.value = "current";
        setTool("select");
      }
      render();
      watchFile();
    }

    function confirmDiscard() {
      return !state.busy && !state.gesture && (!hasUnsavedWork() || confirm("Discard unsaved diagram changes?"));
    }

    function newDiagram() {
      createNew();
    }

    function createNew(ticket = null) {
      if (!confirmDiscard()) return false;
      const id = `d${root.crypto.randomUUID()}`;
      const next = model.createDiagram({ id, title: "Untitled diagram" });
      loadDocument(ticket ? { ...next, tickets: [ticket] } : next, null, null, { newInGallery: Boolean(ticket) });
      announce("New diagram. Add a shape from the panel or draw on the canvas.");
      elements.diagramAddLabel.focus();
      return true;
    }

    /** Opens host-supplied text; opening never rewrites the file. */
    function readEditable(file) {
      const result = model.readDiagram(file.source);
      if (result.kind !== "editable") {
        throw new Error(`${file.name} uses unsupported diagram format version ${result.version}.`);
      }
      return result.document;
    }

    function openFile(file, { keepSelection = false } = {}) {
      let result;
      try {
        result = readEditable(file);
      } catch (error) {
        fail(new Error(`${file.name} is not a valid LedgerBoard diagram: ${friendlyError(error)}`));
        return false;
      }
      loadDocument(result, file, canonical(result), { keepSelection });
      announce(`Opened ${file.name}.`);
      return true;
    }

    function versionSnapshot() {
      if (!state.document || state.busy || state.gesture || hasPendingInput()) return null;
      return canonical(state.document);
    }

    function openVersion(file, sequence) {
      if (sequence !== changeSequence || !confirmDiscard()) return false;
      try {
        loadDocument(readEditable(file), { fileId: null, name: file.name, versionCopy: true }, null);
      } catch (error) {
        fail(error);
        return false;
      }
      announce(`Opened ${file.name} as a local copy.`);
      elements.diagramCanvas.focus();
      return true;
    }

    // ---- Host requests --------------------------------------------------

    function request(type, payload = {}) {
      const requestId = `diagram-${++requestSequence}`;
      return new Promise((resolve) => {
        const interactive = ["diagramOpen", "diagramSaveAs", "diagramExport", "diagramChooseFolder", "diagramDriveConnect"].includes(type);
        const timeout = interactive ? null : root.setTimeout(() => {
          pending.delete(requestId);
          resolve({ ok: false, code: "error", message: "The diagram file operation did not respond." });
        }, 15_000);
        pending.set(requestId, (message) => {
          root.clearTimeout(timeout);
          resolve(message);
        });
        postMessage({ type, requestId, ...payload });
      });
    }

    function handleHostMessage(message) {
      if (message?.type === "diagramChanged") {
        if (message.fileId === state.file?.fileId) void checkExternal();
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
      if (state.busy) return undefined;
      state.busy = true;
      renderControls();
      onStateChange();
      try {
        return await task();
      } finally {
        state.busy = false;
        renderControls();
        onStateChange();
        scheduleAutosave();
        if (checkAgain) root.setTimeout(() => void checkExternal(), 0);
      }
    }

    async function openDiagram() {
      if (state.busy || !confirmDiscard()) return;
      const sequence = changeSequence;
      const result = await withBusy(() => request("diagramOpen"));
      if (!result || result.cancelled) return;
      if (result.ok) {
        if (sequence === changeSequence && !state.gesture && !state.pendingInput) openFile(result.file);
        else fail(new Error("The current draft changed while the file was opening. Open the file again when ready."));
      } else if (result.code === "unsupported") {
        elements.diagramOpenInput.value = "";
        elements.diagramOpenInput.click();
      } else {
        fail(new Error(result.message || "The diagram could not be opened."));
      }
    }

    async function openChosenFile() {
      const [file] = elements.diagramOpenInput.files ?? [];
      if (!file) return;
      try {
        const sequence = changeSequence;
        if (file.size > model.limits.bytes) throw new Error(`${file.name} exceeds the 4 MiB limit.`);
        const source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer());
        if (sequence === changeSequence && !state.gesture && !state.pendingInput) openFile({ fileId: null, name: file.name, source });
        else fail(new Error("The current draft changed while the file was opening."));
      } catch (error) {
        fail(error);
      }
    }

    function suggestedName(extension) {
      if (extension === ".ledger.json" && state.file?.name) return state.file.name;
      return model.diagramFileName(state.document.title, extension);
    }

    function markSaved(source, file) {
      state.savedSource = source;
      if (file) state.file = file;
      state.newInGallery = false;
      state.external = null;
      elements.diagramComparison.hidden = true;
      render();
      watchFile();
      scheduleAutosave();
    }

    async function save() {
      if (!state.document || state.busy || state.gesture) return false;
      if (state.external) return false;
      if (state.newInGallery) return saveToGallery();
      if (!state.file?.fileId) return saveAs();
      if (!isDirty()) return true;
      const source = canonical(state.document);
      const result = await withBusy(() => request("diagramSave", {
        fileId: state.file.fileId,
        expectedSource: state.file.source,
        source,
      }));
      if (!result) return false;
      if (result.ok) {
        markSaved(source, { ...result.file, gallery: state.file.gallery });
        announce(`Saved ${result.file.name}.`);
        return true;
      }
      pauseForChange(result.message || "The diagram was not saved.");
      fail(new Error(result.message || "The diagram was not saved."));
      return false;
    }

    async function saveToGallery() {
      const source = canonical(state.document);
      const result = await withBusy(() => request("diagramCreate", { source, boardOnly: true }));
      if (!result?.ok) {
        if (result) fail(new Error(`${result.message} Use Save as to keep the draft elsewhere.`));
        return false;
      }
      markSaved(source, { ...result.file, gallery: true });
      announce(`Saved ${result.file.name} in the diagram gallery.`);
      return true;
    }

    async function saveAs() {
      if (!state.document || state.busy || state.gesture) return false;
      const source = canonical(state.document);
      const result = await withBusy(() => request("diagramSaveAs", {
        suggestedName: suggestedName(".ledger.json"), source, fileId: state.file?.fileId,
      }));
      if (!result || result.cancelled) return false;
      if (result.ok) {
        markSaved(source, { fileId: result.file.fileId, name: result.file.name, source });
        announce(`Saved ${result.file.name}.`);
        return true;
      }
      if (result.code === "unsupported") {
        const name = suggestedName(".ledger.json");
        download(name, source, "application/json");
        offerDownloadReceipt(source);
        announce(`Requested download of ${name}. Confirm after keeping the file.`);
        return true;
      }
      fail(new Error(result.message || "The diagram was not saved."));
      return false;
    }

    async function exportCopy(name, source, mimeType, format) {
      if (standalone) {
        download(name, source, mimeType);
        if (format === "json") offerDownloadReceipt(source);
        announce(`Downloaded ${name}.`);
        return;
      }
      const result = await withBusy(() => request("diagramExport", {
        suggestedName: name, source, format, fileId: state.file?.fileId,
      }));
      if (!result || result.cancelled) return;
      if (result.ok) announce(`Wrote ${result.file?.name ?? name}.`);
      else fail(new Error(result.message || "The copy was not written."));
    }

    function offerDownloadReceipt(source) {
      state.downloadOffered = source;
      renderControls();
      onStateChange();
    }

    function confirmDownload() {
      if (!state.downloadOffered) return;
      state.backup = state.downloadOffered;
      state.downloadOffered = null;
      renderControls();
      onStateChange();
      elements.diagramDownloadButton.focus();
      announce("Diagram copy confirmed.");
    }

    function scheduleAutosave() {
      root.clearTimeout(autosaveTimer);
      if (!state.file?.fileId || state.external || !isDirty() || state.busy || state.gesture || hasPendingInput()) return;
      autosaveTimer = root.setTimeout(() => {
        if (!hasPendingInput()) void save();
      }, AUTOSAVE_IDLE_MS);
    }

    function watchFile() {
      if (!standalone) {
        const fileId = state.file?.fileId;
        void request("diagramWatch", { fileId }).then((result) => {
          if (fileId !== state.file?.fileId) return;
          if (!result.ok && fileId) fail(new Error(result.message || "The file could not be watched."));
          else if (fileId) void checkExternal();
        });
      }
    }

    function pauseForChange(message) {
      state.external = message;
      discardStaleModelReview();
      root.clearTimeout(autosaveTimer);
      elements.diagramComparison.hidden = true;
      renderControls();
      onStateChange();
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
      const file = state.file;
      if (!file?.fileId || state.external) {
        checkAgain = false;
        return;
      }
      if (checking || state.busy) {
        checkAgain = true;
        return;
      }
      checking = true;
      checkAgain = false;
      const sequence = changeSequence;
      const editing = isDirty() || state.gesture || hasPendingInput();
      try {
        const result = await stableRead(file.fileId, file.source);
        if (!result || file !== state.file || state.external) return;
        if (state.busy) {
          checkAgain = true;
          return;
        }
        if (!result.ok) {
          pauseForChange(result.message || "The diagram file is unavailable.");
          return;
        }
        try {
          const next = readEditable(result.file);
          if (editing || isDirty() || state.gesture || hasPendingInput() || sequence !== changeSequence) {
            pauseForChange(`${file.name} changed outside LedgerBoard. Your draft was kept.`);
          } else {
            loadDocument(next, { ...result.file, gallery: file.gallery }, canonical(next), { keepSelection: true });
            announce(`Reloaded ${file.name} after an external change.`);
          }
        } catch (error) {
          pauseForChange(friendlyError(error));
        }
      } finally {
        checking = false;
        if (checkAgain && !state.busy) void checkExternal();
      }
    }

    async function compareWithDisk() {
      if (!state.file?.fileId || state.gesture) return;
      const file = state.file;
      const sequence = changeSequence;
      const result = await withBusy(() => stableRead(file.fileId));
      if (!result || file !== state.file || sequence !== changeSequence || state.gesture || state.pendingInput) return;
      let text;
      try {
        if (!result.ok) throw new Error(result.message);
        const diff = model.diffDiagrams(state.document, readEditable(result.file));
        const lines = ["Your diagram → file on disk"];
        for (const [section, entries] of Object.entries(diff)) {
          if (!entries.length) continue;
          lines.push(`${section}: ${entries.length}`);
          for (const entry of entries.slice(0, 10)) {
            const label = [entry.page, entry.id, entry.field].filter(Boolean).join(" / ");
            const value = (part) => JSON.stringify(part).slice(0, 140);
            lines.push(`${label}: ${entry.action || `${value(entry.before)} → ${value(entry.after)}`}`);
          }
        }
        text = lines.length > 1 ? lines.join("\n") : "The validated diagram on disk has the same content.";
      } catch (error) {
        text = `Cannot compare with disk: ${friendlyError(error)}. Your local diagram is unchanged.`;
      }
      elements.diagramComparison.textContent = text;
      elements.diagramComparison.hidden = false;
      elements.diagramComparison.focus();
    }

    async function reloadWithDiscard() {
      if (!state.file?.fileId || state.busy || state.gesture || !confirm("Reload from disk and discard changes to this diagram?")) return;
      const file = state.file;
      const sequence = changeSequence;
      const result = await withBusy(() => stableRead(file.fileId));
      if (!result || file !== state.file || sequence !== changeSequence || state.gesture || state.pendingInput) return;
      if (!result.ok) pauseForChange(result.message);
      else if (openFile({ ...result.file, gallery: file.gallery }, { keepSelection: true })) elements.diagramCanvas.focus();
    }

    function downloadCopy() {
      if (!state.document) return;
      void exportCopy(suggestedName(".ledger.json"), canonical(state.document), "application/json", "json");
    }

    function exportSvg() {
      if (!state.document) return;
      const multiPage = state.document.pageOrder.length > 1;
      const all = multiPage && elements.diagramSvgScope.value === "all";
      const name = all ? `${state.document.title} - all pages` : multiPage ? `${state.document.title} - ${page().name}` : state.document.title;
      const source = all ? model.allPagesSvg(state.document) : model.sceneSvg(state.document, state.pageId);
      void exportCopy(model.diagramFileName(name, ".svg"), source, "image/svg+xml", "svg");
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
      document.body.append(link);
      link.click();
      link.remove();
    }

    // ---- Interchange and proposal review --------------------------------

    function openTransfer(mode) {
      if (state.busy || state.gesture || elements.diagramTransfer.open || (mode !== "import" && !state.document)
        || (mode === "model" && standalone)) return false;
      closeTransfer();
      const importing = mode === "import";
      const requesting = mode === "model";
      const editing = importing || requesting || mode === "proposal";
      transfer = { mode, invoker: document.activeElement, revision: 0, review: null,
        base: state.document, pageId: state.pageId, layerId: state.layerId, external: state.external,
        selection: [...state.selection] };
      invalidateTransfer();
      elements.diagramTransferTitle.textContent = { import: "Paste Mermaid", proposal: "Paste proposal",
        model: "Propose with VS Code", mermaid: "Export Mermaid", png: "Export PNG" }[mode];
      elements.diagramTransferLabel.textContent = importing ? "Mermaid flowchart" : requesting ? "Describe the edit" : "Proposal JSON";
      elements.diagramTransferInput.hidden = !editing;
      elements.diagramTransferSource.value = "";
      elements.diagramTransferSource.disabled = false;
      if (requesting) elements.diagramTransferSource.maxLength = 1000;
      else elements.diagramTransferSource.removeAttribute("maxlength");
      elements.diagramTransferSource.placeholder = importing ? 'flowchart LR\nA["Start"] --> B["Finish"]' : "";
      elements.diagramTransferMapping.hidden = !importing || !state.document;
      elements.diagramTransferMapping.open = false;
      elements.diagramMappingSource.value = "";
      elements.diagramMappingTargets.replaceChildren();
      if (!elements.diagramTransferMapping.hidden) {
        const visible = model.visibleDiagramPage(page());
        const nodes = model.readingOrder(visible).filter(id => visible.objects[id].kind !== "text"
          && !model.objectLayer(page(), visible.objects[id]).locked);
        elements.diagramMappingTargets.replaceChildren(...nodes.map(id => {
          const item = document.createElement("li");
          item.textContent = `${id}: ${model.objectLabel(page().objects[id], id).slice(0, 100)}`;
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
        scheduleAutosave();
        onStateChange();
        if (requesting) {
          elements.diagramTransferStatus.textContent = transfer.selection.length
            ? "Scope: selected editable shapes and the connectors between them."
            : "Scope: editable shapes and their connectors on the current page.";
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
          elements.diagramTransferChanges.replaceChildren(...review.losses.map(loss => {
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
      if (transfer.mode === "model") {
        if (transfer.modelRequestId) {
          const requestId = transfer.modelRequestId;
          transfer.modelRequestId = null;
          postMessage({ type: "diagramModelCancel", requestId });
        }
        clearModelPayload(transfer);
        elements.diagramTransferApply.hidden = true;
      }
    }

    function clearModelPayload(current) {
      current.payload = null;
      elements.diagramModelDisclosure.hidden = true;
      elements.diagramModelPayload.value = "";
      elements.diagramModelSend.hidden = true;
      elements.diagramModelSend.disabled = true;
    }

    function discardStaleModelReview() {
      if (transfer?.mode !== "model" || !elements.diagramTransfer.open) return;
      invalidateTransfer();
      elements.diagramTransferSource.value = "";
      elements.diagramTransferCheck.disabled = true;
      elements.diagramTransferStatus.textContent = "The open diagram changed. Close this review and open it again.";
      elements.diagramTransferCancel.focus();
    }

    function closeTransfer() {
      if (elements.diagramTransfer.open || !transfer) return;
      const { invoker } = transfer;
      invalidateTransfer();
      elements.diagramTransferSource.value = "";
      elements.diagramMappingSource.value = "";
      elements.diagramMappingTargets.replaceChildren();
      transfer = null;
      scheduleAutosave();
      onStateChange();
      if (invoker instanceof HTMLElement && !invoker.closest("[hidden]")) invoker.focus();
    }

    function stillCurrent(pendingReview, revision) {
      return transfer === pendingReview && transfer.revision === revision && elements.diagramTransfer.open;
    }

    function checkTransferBase(review) {
      if (review.base !== state.document || review.pageId !== state.pageId || review.layerId !== state.layerId
        || review.external !== state.external || state.gesture || state.busy) {
        throw new Error("The open diagram changed. Close this review and open it again.");
      }
    }

    function prepareModelPayload() {
      const current = transfer;
      invalidateTransfer();
      try {
        checkTransferBase(current);
        current.payload = model.buildModelPayload(current.base, current.pageId,
          current.selection, elements.diagramTransferSource.value);
        elements.diagramModelPayload.value = current.payload.text;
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
      const current = transfer;
      if (current?.mode !== "model" || !current.payload || current.modelRequestId || !elements.diagramTransfer.open) return;
      try {
        checkTransferBase(current);
      } catch (error) {
        invalidateTransfer();
        elements.diagramTransferStatus.textContent = friendlyError(error);
        return;
      }
      const requestId = `diagram-${++requestSequence}`;
      current.modelRequestId = requestId;
      elements.diagramTransferSource.disabled = true;
      elements.diagramTransferCheck.disabled = true;
      elements.diagramModelSend.disabled = true;
      elements.diagramTransferStatus.textContent = "Waiting for the VS Code model. You can cancel this request.";
      elements.diagramTransferCancel.focus();
      postMessage({ type: "diagramModelPropose", requestId, payload: current.payload.text });
    }

    async function receiveModelProposal(current, message) {
      current.modelRequestId = null;
      const revision = current.revision;
      const { ids } = current.payload;
      clearModelPayload(current);
      try {
        checkTransferBase(current);
        if (!message.ok) throw new Error(message.message || "The VS Code model request failed.");
        const review = await model.reviewModelProposal(current.base, current.pageId, ids, message.source);
        if (!stillCurrent(current, revision)) return;
        checkTransferBase(current);
        checkProposalLayers(current.base, review);
        renderTransferReview(current, current.base, review);
        elements.diagramTransferSource.value = "";
        elements.diagramTransferInput.hidden = true;
        elements.diagramTransferCheck.hidden = true;
        elements.diagramTransferApply.hidden = false;
        elements.diagramTransferPreview.focus();
      } catch (error) {
        if (!stillCurrent(current, revision)) return;
        elements.diagramTransferSource.disabled = false;
        elements.diagramTransferCheck.disabled = false;
        elements.diagramTransferStatus.textContent = friendlyError(error);
        elements.diagramTransferCheck.focus();
      }
    }

    function readMapping(source) {
      if (source.length > model.mermaidLimits.objects * 140) throw new Error("The ID mapping is too large.");
      const mapping = new Map();
      for (const [index, raw] of source.split("\n").entries()) {
        const line = raw.trim();
        if (!line) continue;
        const [from, to, extra] = line.split(/\s+/);
        if (!model.idPattern.test(from) || !to || !model.idPattern.test(to) || extra || mapping.has(from)) {
          throw new Error(`Mapping line ${index + 1}: enter one unique source ID followed by an existing node ID.`);
        }
        mapping.set(from, to);
      }
      return Object.fromEntries(mapping);
    }

    function describeRecord(record, id) {
      if (!record) return "Not present";
      const { kind, box, from, to, ...fields } = record;
      const end = endpoint => endpoint.join(", ");
      const geometry = box ? `; box ${box.join(", ")}` : from ? `; from ${end(from)} to ${end(to)}` : "";
      const details = Object.entries(fields).map(([field, value]) => `${field}: ${model.compact(value)}`).join("; ");
      return `${model.objectKinds[kind]} ${id}${geometry}${details ? `; ${details}` : ""}`;
    }

    function svgDataUrl(svg) {
      return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    }

    function checkProposalLayers(base, review) {
      const { pageId, changes, orderChange } = review;
      if (pageId !== state.pageId) throw new Error("Open the proposal’s page before reviewing its changes.");
      const affected = new Set(changes.map(({ id }) => id));
      orderChange?.before.forEach((id, index) => {
        if (id !== orderChange.after[index]) affected.add(id);
      });
      for (const diagram of [base, review.document]) {
        const page = diagram.pages[pageId];
        const visible = model.visibleDiagramPage(page);
        const existing = [...affected].filter(id => Object.hasOwn(page.objects, id));
        if (existing.some(id => !Object.hasOwn(visible.objects, id)) || model.lockedInSelection(page, existing)) {
          throw new Error("The proposal would change a hidden or locked object. Show or unlock its layer before reviewing.");
        }
      }
    }

    function renderTransferReview(current, base, review) {
      current.review = { ...review, documentBefore: base };
      const { changes, document: after, pageId, nodeIds, orderChange } = review;
      function changeItem(label, before, after) {
        const item = document.createElement("li");
        const action = document.createElement("strong");
        action.textContent = label;
        const beforeText = document.createElement("p");
        beforeText.textContent = `Before: ${before}`;
        const afterText = document.createElement("p");
        afterText.textContent = `After: ${after}`;
        item.append(action, beforeText, afterText);
        return item;
      }
      const items = changes.map(({ id, before, after: object }) => changeItem(
        `${!before ? "Add" : !object ? "Remove" : "Change"} ${id}`, describeRecord(before, id), describeRecord(object, id)));
      if (orderChange) items.push(changeItem("Change paint order", orderChange.before.join(", "), orderChange.after.join(", ")));
      const canApply = items.length > 0;
      const saveHint = state.file?.fileId && !state.external
        ? " Linked diagrams save after a brief pause."
        : " Apply does not save a file.";
      elements.diagramTransferStatus.textContent = canApply
        ? `${items.length} changes on ${after.pages[pageId].name}.${saveHint}`
        : "No changes to apply.";
      if (nodeIds && Object.entries(nodeIds).some(([source, id]) => source !== id)) {
        const mapping = document.createElement("li");
        mapping.textContent = `Node IDs: ${Object.entries(nodeIds).map(([source, id]) => `${source} → ${id}`).join(", ")}`;
        items.unshift(mapping);
      }
      elements.diagramTransferChanges.replaceChildren(...items);
      elements.diagramTransferImage.src = svgDataUrl(model.sceneSvg(after, pageId));
      elements.diagramTransferImage.hidden = false;
      elements.diagramTransferPreview.hidden = false;
      elements.diagramTransferApply.disabled = !canApply;
    }

    async function previewTransfer(proposal) {
      const current = transfer;
      invalidateTransfer();
      const revision = current.revision;
      try {
        checkTransferBase(current);
        const source = elements.diagramTransferSource.value;
        const base = current.base ?? model.createDiagram({ id: `d${Date.now().toString(36)}`, title: "Imported flowchart" });
        let review;
        if (current.mode === "import") {
          const parsed = model.parseMermaid(source);
          if (!parsed.graph) {
            elements.diagramTransferStatus.textContent = parsed.diagnostics.map(({ line, message }) => `Line ${line}: ${message}`).join("\n");
            return false;
          }
          const pageId = current.pageId ?? base.pageOrder[0];
          const mapping = readMapping(elements.diagramMappingSource.value);
          review = { ...model.previewMermaidImport(base, pageId, parsed.graph, mapping, { layerId: current.layerId }), pageId };
        } else {
          review = await model.reviewProposal(base, proposal ?? model.readDiagramJson(source), current.proposalOptions);
        }
        if (!stillCurrent(current, revision)) return false;
        checkTransferBase(current);
        if (current.mode === "proposal") checkProposalLayers(base, review);
        if (proposal !== undefined) elements.diagramTransferSource.value = JSON.stringify(proposal, null, 2);
        renderTransferReview(current, base, review);
        return true;
      } catch (error) {
        if (stillCurrent(current, revision)) elements.diagramTransferStatus.textContent = friendlyError(error);
        return false;
      }
    }

    function openProposalReview(proposal, options) {
      if (!openTransfer("proposal")) return Promise.resolve(false);
      transfer.proposalOptions = structuredClone(options);
      return previewTransfer(proposal);
    }

    async function rasterizePng({ width, height, svg }) {
      const image = new Image();
      image.src = svgDataUrl(svg);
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
      const current = transfer;
      try {
        checkTransferBase(current);
        if (current.mode === "png") {
          const plan = model.scenePngPlan(state.document, state.pageId, {
            scale: Number(elements.diagramPngScale.value), background: elements.diagramPngBackground.value,
          });
          const name = suggestedName(".png");
          elements.diagramTransferApply.disabled = true;
          const url = await withBusy(() => rasterizePng(plan));
          if (transfer !== current || !elements.diagramTransfer.open) return;
          elements.diagramTransfer.close();
          if (standalone) {
            downloadUrl(name, url);
            announce(`Downloaded ${name}.`);
          } else {
            await exportCopy(name, url.slice("data:image/png;base64,".length), "image/png", "png");
          }
        } else if (current.mode === "mermaid" && current.review) {
          elements.diagramTransfer.close();
          await exportCopy(suggestedName(".mmd"), current.review.source, "text/plain", "mermaid");
        } else if (current.review?.changes.length || current.review?.orderChange) {
          if (!state.document) loadDocument(current.review.documentBefore, null, null);
          const edit = { operations: current.review.operations, select: [] };
          if (!commit(edit, current.mode === "import" ? "Imported Mermaid flowchart." : "Applied the reviewed proposal.", undefined, { reviewed: true })) return;
          elements.diagramTransfer.close();
          if (current.mode === "import") fit();
        }
      } catch (error) {
        if (transfer === current && elements.diagramTransfer.open) {
          elements.diagramTransferStatus.textContent = friendlyError(error);
          elements.diagramTransferApply.disabled = current.mode !== "png";
        } else {
          fail(error);
        }
      }
    }

    // ---- Viewport -------------------------------------------------------

    function canvasSize() {
      const canvas = elements.diagramCanvas;
      const rect = canvas.getBoundingClientRect();
      return { width: canvas.clientWidth, height: canvas.clientHeight, left: rect.left + canvas.clientLeft, top: rect.top + canvas.clientTop };
    }

    function renderViewport() {
      const { width, height } = canvasSize();
      if (state.needsFit && width > 0) {
        state.needsFit = false;
        fit();
        return;
      }
      const { x, y, zoom } = state.view;
      elements.diagramCanvas.setAttribute("viewBox", `${x} ${y} ${Math.max(1, width) / zoom} ${Math.max(1, height) / zoom}`);
      elements.diagramZoomLabel.textContent = `${Math.round(zoom * 100)}%`;
    }

    function fit() {
      if (!state.document) return;
      const { width, height } = canvasSize();
      if (width <= 0) {
        state.needsFit = true;
        return;
      }
      state.view = model.fitView(model.pageBounds(page()), width, height);
      renderViewport();
    }

    function zoomBy(factor, anchor) {
      const { width, height, left, top } = canvasSize();
      const zoom = model.clampZoom(state.view.zoom * factor);
      const point = anchor ?? { x: left + width / 2, y: top + height / 2 };
      const world = toWorld(point.x, point.y);
      state.view = {
        x: world[0] - (point.x - left) / zoom,
        y: world[1] - (point.y - top) / zoom,
        zoom,
      };
      renderViewport();
    }

    function panBy(dx, dy) {
      state.view = { ...state.view, x: state.view.x + dx / state.view.zoom, y: state.view.y + dy / state.view.zoom };
      renderViewport();
    }

    function toWorld(clientX, clientY) {
      const { left, top } = canvasSize();
      return [state.view.x + (clientX - left) / state.view.zoom, state.view.y + (clientY - top) / state.view.zoom];
    }

    function wheel(event) {
      if (!state.document) return;
      event.preventDefault();
      if (event.ctrlKey || event.metaKey) {
        zoomBy(event.deltaY < 0 ? 1.1 : 1 / 1.1, { x: event.clientX, y: event.clientY });
      } else {
        panBy(event.deltaX, event.deltaY);
      }
    }

    // ---- Rendering ------------------------------------------------------

    function theme() {
      const style = getComputedStyle(elements.diagramCanvas);
      const read = (name, fallback) => style.getPropertyValue(name).trim() || fallback;
      return {
        background: read("--surface", "#ffffff"),
        fill: read("--surface", "#ffffff"),
        stroke: read("--ink", "#17202a"),
        text: read("--ink", "#17202a"),
        fontFamily: style.fontFamily || model.lightTheme.fontFamily,
      };
    }

    function toNode(record) {
      const node = document.createElementNS(SVG_NS, record.tag);
      for (const [key, value] of Object.entries(record.attrs ?? {})) node.setAttribute(key, value);
      if (record.text !== undefined) node.textContent = record.text;
      for (const child of record.children ?? []) node.append(toNode(child));
      return node;
    }

    function renderScene(previewPage) {
      const records = state.document ? model.sceneElements(previewPage ?? page(), theme(), { interactive: true }) : [];
      const selected = new Set(state.selection);
      elements.diagramScene.replaceChildren(...records.map((record) => {
        const node = toNode(record);
        node.classList.add("diagram-object");
        if (selected.has(record.attrs["data-object-id"])) node.classList.add("is-selected");
        return node;
      }));
    }

    function overlayRect(bounds, className) {
      const pad = 4 / state.view.zoom;
      return toNode({ tag: "rect", attrs: {
        x: String(bounds[0] - pad), y: String(bounds[1] - pad),
        width: String(bounds[2] - bounds[0] + pad * 2), height: String(bounds[3] - bounds[1] + pad * 2),
        class: className,
      } });
    }

    function handle(x, y, name) {
      const size = 10 / state.view.zoom;
      return toNode({ tag: "rect", attrs: {
        x: String(x - size / 2), y: String(y - size / 2), width: String(size), height: String(size),
        class: "diagram-handle", "data-handle": name,
      } });
    }

    function renderOverlay(previewPage) {
      const nodes = [];
      if (state.document) {
        const current = previewPage ?? page();
        const visible = model.visibleDiagramPage(current);
        const routes = model.connectorRoutes(current);
        for (const id of state.selection) {
          const bounds = model.objectBounds(visible.objects, id, new Set(), routes);
          if (bounds) nodes.push(overlayRect(bounds, "diagram-selection"));
        }
        if (state.selection.length === 1 && !state.gesture) {
          const object = current.objects[state.selection[0]];
          if (model.isNode(object) && !selectionLocked()) {
            const [x, y, width, height] = object.box;
            nodes.push(handle(x + width, y + height, "resize"));
          } else if (model.isConnector(object)) {
            if (!selectionLocked()) {
              const from = model.endPoint(current.objects, object.from);
              const to = model.endPoint(current.objects, object.to);
              nodes.push(handle(from[0], from[1], "from"), handle(to[0], to[1], "to"));
            }
            for (const [x, y] of object.bends ?? []) {
              nodes.push(toNode({ tag: "circle", attrs: { cx: String(x), cy: String(y), r: String(4 / state.view.zoom), class: "diagram-pin" } }));
            }
          }
        }
        const gesture = state.gesture;
        if (gesture?.kind === "create" && gesture.current) {
          const box = model.normalizeBox([...gesture.start, gesture.current[0] - gesture.start[0], gesture.current[1] - gesture.start[1]]);
          nodes.push(toNode({ tag: "rect", attrs: { x: String(box[0]), y: String(box[1]), width: String(box[2]), height: String(box[3]), class: "diagram-preview" } }));
        } else if ((gesture?.kind === "connect" || gesture?.kind === "end") && gesture.current) {
          nodes.push(toNode({ tag: "line", attrs: {
            x1: String(gesture.anchor[0]), y1: String(gesture.anchor[1]),
            x2: String(gesture.current[0]), y2: String(gesture.current[1]), class: "diagram-preview",
          } }));
        } else if (gesture?.kind === "ink") {
          nodes.push(toNode({ tag: "polyline", attrs: { points: gesture.points.map((point) => point.join(",")).join(" "), class: "diagram-preview diagram-preview-ink" } }));
        }
      }
      elements.diagramOverlay.replaceChildren(...nodes);
    }

    function render() {
      const hadPendingInput = hasPendingInput();
      const open = Boolean(state.document);
      elements.diagramEmpty.hidden = open;
      elements.diagramWorkspace.hidden = !open;
      renderScene();
      renderOverlay();
      renderOutline();
      renderInspector();
      if (open) renderManagement();
      renderControls();
      renderViewport();
      if (hadPendingInput && !hasPendingInput()) scheduleAutosave();
      onStateChange();
    }

    function setFileState(message, tone = "info") {
      elements.diagramFileState.textContent = message;
      elements.diagramFileState.dataset.tone = tone;
    }

    function renderControls() {
      const open = Boolean(state.document);
      const dirty = isDirty();
      elements.diagramsTitle.textContent = open ? state.document.title : "Diagram";
      if (open && document.activeElement !== elements.diagramTitleInput) elements.diagramTitleInput.value = state.document.title;
      for (const button of [elements.diagramSaveButton, elements.diagramSaveAsButton, elements.diagramDownloadButton, elements.diagramSvgButton,
        elements.diagramPasteProposal, elements.diagramModelProposal, elements.diagramExportMermaid, elements.diagramExportPng]) {
        button.disabled = !open || state.busy;
      }
      elements.diagramModelProposal.hidden = standalone;
      elements.diagramPasteMermaid.disabled = state.busy;
      elements.diagramSaveButton.disabled ||= Boolean(state.external);
      elements.diagramRecovery.hidden = !state.external;
      elements.diagramRecoveryMessage.textContent = state.external || "";
      for (const button of [elements.diagramCompareButton, elements.diagramReloadButton, elements.diagramCopyButton]) {
        button.disabled = state.busy || Boolean(state.gesture);
      }
      elements.diagramDownloadReceipt.hidden = !state.downloadOffered;
      elements.diagramNewButton.disabled = state.busy;
      elements.diagramOpenButton.disabled = state.busy;
      elements.diagramUndoButton.disabled = !open || !state.history.undo.length;
      elements.diagramRedoButton.disabled = !open || !state.history.redo.length;
      elements.diagramDeleteButton.disabled = !state.selection.length || selectionLocked();
      elements.diagramSvgScopeField.hidden = !open || state.document.pageOrder.length < 2;
      if (!open) {
        setFileState("No diagram is open. Nothing is saved until you choose Save.");
      } else if (state.busy) {
        setFileState("Working with the file…");
      } else if (state.external) {
        setFileState(`${state.file?.name} · Saving paused`, "error");
      } else {
        const name = state.file?.name ?? "Not saved yet";
        const status = dirty ? (hasBackup() ? "Copy kept; original not saved" : "Unsaved changes") : "All changes saved";
        setFileState(`${name} · ${status}`, dirty ? "dirty" : "info");
      }
      elements.diagramsView.dataset.dirty = String(dirty);
    }

    function setOptions(select, options, value) {
      if (select.options.length !== options.length || options.some(([id, name], index) => {
        const option = select.options[index];
        return option.value !== id || option.textContent !== name;
      })) {
        select.replaceChildren(...options.map(([id, name]) => new Option(name, id)));
      }
      select.value = value;
    }

    function renderManagement() {
      const order = state.document.pageOrder;
      const index = order.indexOf(state.pageId);
      const full = order.length >= model.limits.pages;
      setOptions(elements.diagramPageSelect, order.map((id) => [id, state.document.pages[id].name]), state.pageId);
      renderFormField(elements.diagramPageName, page().name, state.pageId);
      elements.diagramPageBack.disabled = index === 0;
      elements.diagramPageForward.disabled = index === order.length - 1;
      elements.diagramRemovePage.disabled = order.length === 1;
      elements.diagramAddPage.disabled = full;
      elements.diagramAddTemplate.disabled = full;

      const layer = activeLayer();
      state.layerId = layer.id;
      const layers = model.pageLayers(page());
      const layerIndex = layers.findIndex(({ id }) => id === layer.id);
      setOptions(elements.diagramLayerSelect, layers.map(({ id, name, hidden, locked }) => [
        id, `${name}${hidden ? " (hidden)" : ""}${locked ? " (locked)" : ""}`,
      ]), layer.id);
      renderFormField(elements.diagramLayerName, layer.name, `${state.pageId}/${layer.id}`);
      elements.diagramAddLayer.disabled = layers.length >= model.layerLimit;
      elements.diagramLayerBack.disabled = layerIndex === 0;
      elements.diagramLayerForward.disabled = layerIndex === layers.length - 1;
      elements.diagramLayerVisibility.setAttribute("aria-pressed", String(layer.hidden));
      elements.diagramLayerLock.setAttribute("aria-pressed", String(layer.locked));
      const writable = !layer.hidden && !layer.locked;
      elements.diagramAssignLayer.disabled = !writable || !state.selection.length || selectionLocked()
        || state.selection.every((id) => model.objectLayer(page(), page().objects[id]).id === layer.id);
      elements.diagramAddButton.disabled = !writable;
    }

    function entries() {
      return state.document ? model.outlineEntries(page()) : [];
    }

    function renderOutline() {
      const list = entries();
      const selected = new Set(state.selection);
      const active = document.activeElement?.closest?.("#diagramOutline [data-object-id]")?.dataset.objectId;
      const focusId = list.some(({ id }) => id === active) ? active : state.selection[0] ?? list[0]?.id;
      elements.diagramOutlineEmpty.hidden = list.length > 0;
      elements.diagramOutline.replaceChildren(...list.map((entry) => {
        const item = document.createElement("li");
        const button = document.createElement("button");
        button.type = "button";
        button.className = "diagram-outline-item";
        button.dataset.objectId = entry.id;
        button.dataset.kind = entry.kind;
        button.textContent = model.describeEntry(entry);
        button.setAttribute("aria-pressed", String(selected.has(entry.id)));
        button.tabIndex = entry.id === focusId ? 0 : -1;
        button.addEventListener("click", (event) => selectObject(entry.id, event.shiftKey));
        item.append(button);
        return item;
      }));
      if (active) (elements.diagramOutline.querySelector("button[tabindex='0']") ?? elements.diagramCanvas).focus();
    }

    function nodeOptions(select, exclude, current) {
      const options = model.readingOrder(model.visibleDiagramPage(page())).filter((id) => id !== exclude).map((id) => {
        const option = document.createElement("option");
        option.value = id;
        option.textContent = model.objectLabel(page().objects[id], id);
        return option;
      });
      select.replaceChildren(...options);
      if (current !== undefined) select.value = current;
    }

    function renderInspector() {
      const single = state.selection.length === 1 ? page().objects[state.selection[0]] : null;
      const id = state.selection[0];
      elements.diagramObjectForm.hidden = !single;
      const connector = model.isConnector(single);
      elements.diagramRouteForm.hidden = !connector;
      if (!connector) clearFormFields(elements.diagramRouteForm);
      elements.diagramConnectForm.hidden = !model.isNode(single) || model.readingOrder(model.visibleDiagramPage(page())).length < 2;
      const locked = selectionLocked();
      elements.diagramSelectionLayer.hidden = !single || model.pageLayers(page()).length < 2;
      if (!elements.diagramSelectionLayer.hidden) {
        elements.diagramSelectionLayer.textContent = `Layer: ${model.objectLayer(page(), single).name}`;
      }
      if (!state.document || !state.selection.length) {
        elements.diagramSelectionSummary.textContent = "Nothing selected.";
        return;
      }
      if (!single) {
        elements.diagramSelectionSummary.textContent = `${state.selection.length} objects selected.${locked ? " Selection includes locked objects." : ""}`;
        return;
      }
      const entry = entries().find((candidate) => candidate.id === id);
      elements.diagramSelectionSummary.textContent = `${model.describeEntry(entry)}${locked ? " (locked)" : ""}`;
      for (const control of elements.diagramObjectForm.querySelectorAll("input, textarea, select, button")) control.disabled = locked;
      if (document.activeElement !== elements.diagramLabelInput) elements.diagramLabelInput.value = single.text ?? "";
      elements.diagramGeometryFields.hidden = !model.isNode(single);
      elements.diagramEndFields.hidden = !model.isConnector(single);
      if (model.isNode(single)) {
        const [x, y, width, height] = single.box;
        [[elements.diagramXInput, x], [elements.diagramYInput, y], [elements.diagramWidthInput, width], [elements.diagramHeightInput, height]]
          .forEach(([input, value]) => {
            if (document.activeElement !== input) input.value = String(value);
          });
        nodeOptions(elements.diagramConnectTarget, id);
      } else if (connector) {
        const context = `${state.pageId}/${id}`;
        renderFormField(elements.diagramAvoidObstacles, model.routesAroundObstacles(single), context, "checked");
        renderFormField(elements.diagramWaypoints, (single.bends ?? []).map((point) => point.join(", ")).join("\n"), context);
        elements.diagramAvoidObstacles.disabled = locked;
        elements.diagramWaypoints.disabled = locked;
        elements.diagramApplyRoute.disabled = locked;
        elements.diagramRouteFallback.hidden = model.connectorRoutes(page()).get(id)?.fallback !== true;
        for (const [select, key] of [[elements.diagramFromSelect, "from"], [elements.diagramToSelect, "to"]]) {
          const end = single[key];
          nodeOptions(select, null);
          const free = document.createElement("option");
          free.value = FREE_END;
          const point = model.endPoint(page().objects, end);
          free.textContent = `Free point (${point[0]}, ${point[1]})`;
          select.prepend(free);
          select.value = typeof end[0] === "string" ? end[0] : FREE_END;
        }
      }
    }

    // ---- Selection and editing -------------------------------------------

    function selectObject(id, additive = false) {
      if (!state.document || !Object.hasOwn(model.visibleDiagramPage(page()).objects, id)) return;
      state.selection = additive
        ? (state.selection.includes(id) ? state.selection.filter((value) => value !== id) : [...state.selection, id])
        : [id];
      render();
      const entry = entries().find((candidate) => candidate.id === id);
      if (entry) announce(`Selected ${model.describeEntry(entry)}.`);
    }

    function selectRelative(step) {
      const list = entries().map((entry) => entry.id);
      if (!list.length) return;
      const index = list.indexOf(state.selection.at(-1));
      const next = index < 0 ? (step > 0 ? 0 : list.length - 1) : (index + step + list.length) % list.length;
      selectObject(list[next]);
    }

    function removeSelection() {
      if (!state.document || !state.selection.length) return;
      const count = state.selection.length;
      if (performEdit(() => model.removeEdit(state.document, state.pageId, state.selection), count === 1 ? "Deleted one object" : `Deleted ${count} objects`)) {
        elements.diagramCanvas.focus();
      }
    }

    function nudge(dx, dy) {
      if (performEdit(() => model.moveEdit(state.document, state.pageId, state.selection, dx, dy))) {
        announce(`Moved to ${describePosition()}`);
      }
    }

    function describePosition() {
      const object = page().objects[state.selection[0]];
      return model.isNode(object) ? `${object.box[0]}, ${object.box[1]}` : "the new position";
    }

    function numberValue(input) {
      const value = Number(input.value);
      return Number.isFinite(value) ? value : null;
    }

    function applyObjectForm() {
      if (state.selection.length !== 1 || selectionLocked()) return;
      const id = state.selection[0];
      const object = page().objects[id];
      const builders = [(doc) => model.setLabelEdit(doc, state.pageId, id, elements.diagramLabelInput.value)];
      if (model.isNode(object)) {
        const box = [elements.diagramXInput, elements.diagramYInput, elements.diagramWidthInput, elements.diagramHeightInput].map(numberValue);
        if (box.every((value) => value !== null) && box.some((value, index) => value !== object.box[index])) {
          builders.push((doc) => model.resizeEdit(doc, state.pageId, id, box));
        }
      } else if (model.isConnector(object)) {
        for (const [select, key] of [[elements.diagramFromSelect, "from"], [elements.diagramToSelect, "to"]]) {
          const current = typeof object[key][0] === "string" ? object[key][0] : FREE_END;
          if (select.value === current) continue;
          builders.push((doc) => {
            const target = select.value === FREE_END
              ? model.endPoint(doc.pages[state.pageId].objects, doc.pages[state.pageId].objects[id][key])
              : select.value;
            return model.reconnectEdit(doc, state.pageId, id, key, target);
          });
        }
      }
      let edit;
      try {
        edit = combine(builders);
      } catch (error) {
        fail(error);
        renderInspector();
        return;
      }
      if (!edit.operations.length) return;
      // One field change is one undo step, recorded as the object's final record.
      const final = model.applyTransaction(state.document, edit.operations).document.pages[state.pageId].objects[id];
      commit({ operations: [{ op: "putObject", page: state.pageId, id, object: final }], select: [id] }, "Updated the selection");
    }

    function applyRouting() {
      if (state.selection.length !== 1 || selectionLocked()) return;
      const bends = elements.diagramWaypoints.value.split("\n").filter((line) => line.trim())
        .map((line) => line.split(",").map((value) => value.trim() ? Number(value) : NaN));
      if (performEdit(() => model.connectorRouteEdit(
        state.document, state.pageId, state.selection[0], elements.diagramAvoidObstacles.checked, bends,
      ), undefined, elements.diagramRouteForm)) {
        announce(elements.diagramRouteFallback.hidden ? "Connector routing updated." : elements.diagramRouteFallback.textContent);
      }
    }

    function addFromForm() {
      if (!state.document) newDiagram();
      if (!state.document) return;
      const from = state.selection.length === 1 && model.isNode(page().objects[state.selection[0]]) ? state.selection[0] : null;
      const value = elements.diagramAddKind.value;
      const symbol = model.symbolOptions(value);
      const kind = symbol?.kind ?? value;
      const text = elements.diagramAddLabel.value || symbol?.text;
      let createdId = null;
      const builders = [(doc) => {
        const edit = model.addNodeEdit(doc, state.pageId, { kind, text, nearId: from, extensions: symbol?.extensions });
        createdId = edit.select[0];
        return edit;
      }];
      if (from && elements.diagramAddConnect.checked) {
        builders.push((doc) => ({ ...model.connectEdit(doc, state.pageId, { kind: "arrow", from, to: createdId }), select: [createdId] }));
      }
      let edit;
      try {
        edit = combine(builders);
      } catch (error) {
        fail(error);
        return;
      }
      if (commit(edit, `Added ${model.describeEntry(entries().find((entry) => entry.id === createdId) ?? { kind, label: text || kind, connections: [] })}`)) {
        elements.diagramAddLabel.value = "";
        elements.diagramAddLabel.focus();
      }
    }

    function connectFromForm() {
      const from = state.selection[0];
      const to = elements.diagramConnectTarget.value;
      if (!from || !to) return;
      let edit;
      try {
        edit = model.connectEdit(state.document, state.pageId, {
          kind: elements.diagramConnectKind.value, from, to, text: elements.diagramConnectLabel.value,
        });
      } catch (error) {
        fail(error);
        return;
      }
      if (commit({ ...edit, select: [from] }, `Connected ${model.objectLabel(page().objects[from], from)} to ${model.objectLabel(page().objects[to], to)}`)) {
        elements.diagramConnectLabel.value = "";
      }
    }

    function setTool(tool) {
      state.tool = tool;
      elements.diagramToolbar.querySelectorAll("[data-tool]").forEach((button) => {
        button.setAttribute("aria-pressed", String(button.dataset.tool === tool));
      });
      elements.diagramCanvas.dataset.tool = tool;
    }

    // ---- Keyboard --------------------------------------------------------

    function rovingKeys(items, previous, next) {
      return (event) => {
        if (![previous, next, "Home", "End"].includes(event.key)) return;
        const list = items();
        const index = list.indexOf(document.activeElement);
        if (index < 0) return;
        event.preventDefault();
        const target = event.key === "Home" ? 0 : event.key === "End" ? list.length - 1
          : (index + (event.key === next ? 1 : -1) + list.length) % list.length;
        list.forEach((item, position) => {
          item.tabIndex = position === target ? 0 : -1;
        });
        list[target].focus();
      };
    }

    function outlineKeys(event) {
      if (event.key === "Delete" || event.key === "Backspace") {
        const id = event.target.dataset?.objectId;
        if (!id) return;
        event.preventDefault();
        if (!state.selection.includes(id)) state.selection = [id];
        removeSelection();
        return;
      }
      rovingKeys(() => [...elements.diagramOutline.querySelectorAll("button")], "ArrowUp", "ArrowDown")(event);
    }

    function editableTarget(target) {
      return target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
    }

    function historyKeys(event) {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || editableTarget(event.target)) return;
      const key = event.key.toLowerCase();
      if (key === "z" && !event.shiftKey) {
        event.preventDefault();
        undo();
      } else if ((key === "z" && event.shiftKey) || key === "y") {
        event.preventDefault();
        redo();
      }
    }

    function canvasKeys(event) {
      if (!state.document || event.altKey || event.ctrlKey || event.metaKey) return;
      const step = event.shiftKey ? 10 : 1;
      const arrows = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
      if (arrows[event.key]) {
        event.preventDefault();
        const [dx, dy] = arrows[event.key];
        if (state.selection.length) nudge(dx, dy);
        else panBy(dx * 20, dy * 20);
        return;
      }
      const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
      const actions = {
        Delete: removeSelection,
        Backspace: removeSelection,
        Escape: () => {
          if (state.gesture) cancelGesture();
          setTool("select");
          state.selection = [];
          render();
          announce("Selection cleared.");
        },
        Enter: () => {
          if (state.selection.length === 1 && !selectionLocked()) elements.diagramLabelInput.focus();
        },
        "]": () => selectRelative(1),
        "[": () => selectRelative(-1),
        "+": () => zoomBy(1.25),
        "=": () => zoomBy(1.25),
        "-": () => zoomBy(0.8),
        "0": fit,
      };
      if (actions[key]) {
        event.preventDefault();
        actions[key]();
      } else if (TOOL_KEYS[key] && !event.shiftKey) {
        event.preventDefault();
        setTool(TOOL_KEYS[key]);
        announce(`${elements.diagramToolbar.querySelector(`[data-tool="${TOOL_KEYS[key]}"]`).textContent.trim()} tool.`);
      }
    }

    // ---- Pointer gestures ------------------------------------------------

    function objectAt(clientX, clientY, predicate = () => true) {
      for (const element of document.elementsFromPoint(clientX, clientY)) {
        const id = element.closest?.("#diagramScene [data-object-id]")?.dataset.objectId;
        if (id && predicate(page().objects[id])) return id;
      }
      return null;
    }

    function roundPoint(point) {
      return point.map((value) => model.roundUnits(Math.round(value)));
    }

    function pointerDown(event) {
      if (!state.document || state.gesture || (event.pointerType === "mouse" && event.button !== 0 && event.button !== 1)) return;
      elements.diagramCanvas.focus({ preventScroll: true });
      const start = toWorld(event.clientX, event.clientY);
      const handleName = event.target.closest?.("[data-handle]")?.dataset.handle;
      const hit = event.target.closest?.("#diagramScene [data-object-id]")?.dataset.objectId ?? null;
      const base = { pointerId: event.pointerId, start, client: [event.clientX, event.clientY], moved: false };
      if (event.button !== 1 && state.tool !== "select" && (activeLayer().hidden || activeLayer().locked)) {
        announce("Choose a visible, unlocked layer to draw on.");
        return;
      }
      if (event.button === 1) {
        state.gesture = { ...base, kind: "pan", view: state.view };
      } else if (handleName === "resize") {
        state.gesture = { ...base, kind: "resize", id: state.selection[0], box: page().objects[state.selection[0]].box };
      } else if (handleName === "from" || handleName === "to") {
        const object = page().objects[state.selection[0]];
        const other = handleName === "from" ? "to" : "from";
        state.gesture = { ...base, kind: "end", id: state.selection[0], key: handleName, anchor: model.endPoint(page().objects, object[other]) };
      } else if (state.tool === "select") {
        if (hit) {
          if (event.shiftKey) {
            selectObject(hit, true);
          } else if (!state.selection.includes(hit)) {
            state.selection = [hit];
            render();
          }
          if (!selectionLocked()) state.gesture = { ...base, kind: "move", ids: [...state.selection] };
        } else {
          state.gesture = { ...base, kind: "pan", view: state.view, clearSelection: true };
        }
      } else if (NODE_TOOLS.has(state.tool)) {
        state.gesture = { ...base, kind: "create", start: roundPoint(start) };
      } else if (state.tool === "line" || state.tool === "arrow") {
        const from = hit && model.isNode(page().objects[hit]) ? hit : roundPoint(start);
        const anchor = typeof from === "string" ? model.endPoint(page().objects, [from, "center"]) : from;
        state.gesture = { ...base, kind: "connect", from, anchor };
      } else if (state.tool === "ink") {
        state.gesture = { ...base, kind: "ink", points: [start] };
      }
      if (state.gesture) {
        changeSequence += 1;
        onStateChange();
        elements.diagramCanvas.setPointerCapture?.(event.pointerId);
        event.preventDefault();
      }
    }

    function pointerMove(event) {
      const gesture = state.gesture;
      if (!gesture || event.pointerId !== gesture.pointerId) return;
      const current = toWorld(event.clientX, event.clientY);
      const distance = Math.hypot(event.clientX - gesture.client[0], event.clientY - gesture.client[1]);
      if (distance > 3) gesture.moved = true;
      gesture.current = current;
      if (gesture.kind === "pan") {
        state.view = {
          ...gesture.view,
          x: gesture.view.x - (event.clientX - gesture.client[0]) / gesture.view.zoom,
          y: gesture.view.y - (event.clientY - gesture.client[1]) / gesture.view.zoom,
        };
        renderViewport();
        return;
      }
      if (gesture.kind === "ink") {
        const last = gesture.points.at(-1);
        if (Math.hypot(current[0] - last[0], current[1] - last[1]) * state.view.zoom >= 2) gesture.points.push(current);
      }
      schedulePreview();
    }

    function schedulePreview() {
      if (state.frame) return;
      state.frame = root.requestAnimationFrame(() => {
        state.frame = 0;
        const gesture = state.gesture;
        if (!gesture) return;
        const edit = gestureEdit(gesture, false);
        const preview = edit ? previewPage(edit.operations) : null;
        if (preview) renderScene(preview);
        renderOverlay(preview ?? undefined);
      });
    }

    function previewPage(operations) {
      const objects = { ...page().objects };
      for (const operation of operations) {
        if (operation.op === "putObject" && operation.page === state.pageId) objects[operation.id] = operation.object;
      }
      return { ...page(), objects };
    }

    function delta(gesture) {
      return [Math.round(gesture.current[0] - gesture.start[0]), Math.round(gesture.current[1] - gesture.start[1])];
    }

    // The model refuses to join a shape to itself, so the start shape needs no special case here.
    function endTarget(gesture, event) {
      return objectAt(event.clientX, event.clientY, (object) => model.isNode(object)) ?? roundPoint(gesture.current);
    }

    function gestureEdit(gesture, final, event) {
      if (!gesture.current || !gesture.moved) return null;
      if (gesture.kind === "move") {
        const [dx, dy] = delta(gesture);
        return model.moveEdit(state.document, state.pageId, gesture.ids, dx, dy);
      }
      if (gesture.kind === "resize") {
        const [x, y] = gesture.box;
        return model.resizeEdit(state.document, state.pageId, gesture.id,
          [x, y, Math.round(gesture.current[0] - x), Math.round(gesture.current[1] - y)]);
      }
      if (!final) return null;
      if (gesture.kind === "create") {
        const end = roundPoint(gesture.current);
        return model.addNodeEdit(state.document, state.pageId, {
          kind: state.tool, box: [...gesture.start, end[0] - gesture.start[0], end[1] - gesture.start[1]],
        });
      }
      if (gesture.kind === "connect") {
        return model.connectEdit(state.document, state.pageId, { kind: state.tool, from: gesture.from, to: endTarget(gesture, event) });
      }
      if (gesture.kind === "end") {
        return model.reconnectEdit(state.document, state.pageId, gesture.id, gesture.key, endTarget(gesture, event));
      }
      if (gesture.kind === "ink") {
        return model.inkEdit(state.document, state.pageId, gesture.points);
      }
      return null;
    }

    function pointerUp(event) {
      const gesture = state.gesture;
      if (!gesture || event.pointerId !== gesture.pointerId) return;
      gesture.current = toWorld(event.clientX, event.clientY);
      state.gesture = null;
      scheduleAutosave();
      elements.diagramCanvas.releasePointerCapture?.(event.pointerId);
      if (gesture.kind === "pan") {
        if (!gesture.moved && gesture.clearSelection && state.selection.length) {
          state.selection = [];
        }
        render();
        return;
      }
      if (gesture.kind === "create" && !gesture.moved) {
        // A click places a default-sized shape at the pointer.
        const size = state.tool === "text" ? [120, 30] : [model.defaultNodeSize.width, model.defaultNodeSize.height];
        gesture.current = [gesture.start[0] + size[0], gesture.start[1] + size[1]];
        gesture.moved = true;
      }
      if (gesture.kind === "ink" && !gesture.moved) gesture.moved = true;
      let edit;
      try {
        edit = gestureEdit(gesture, true, event);
      } catch (error) {
        fail(error);
        render();
        return;
      }
      if (!edit) {
        render();
        return;
      }
      const labels = { move: "Moved", resize: "Resized", create: "Added a shape", connect: "Connected", end: "Reconnected", ink: "Added a pen stroke" };
      if (!commit(edit, labels[gesture.kind])) render();
      if (gesture.kind === "create" || gesture.kind === "connect") setTool("select");
      if (gesture.kind === "create" && state.tool === "select" && page().objects[state.selection[0]]?.kind === "text") {
        elements.diagramLabelInput.focus();
      }
    }

    function cancelGesture() {
      if (!state.gesture) return;
      state.gesture = null;
      scheduleAutosave();
      render();
    }

    function show() {
      renderViewport();
    }

    function updateSafety() {
      if (state.gesture || hasPendingInput()) return { status: "editing", message: "Finish the diagram edit, then try again." };
      if (hasUnsavedWork()) {
        return {
          status: "diagram",
          message: state.external
            ? "The open diagram needs recovery. Reload from disk or keep a copy before updating."
            : "The open diagram has unsaved changes. Save it, or download a copy, before reloading.",
        };
      }
      return { status: "clean", message: "" };
    }

    return Object.freeze({
      show,
      save,
      openFile,
      versionSnapshot,
      openVersion,
      openProposalReview,
      request,
      confirmDiscard,
      createNew,
      current: () => ({ id: state.document?.id, tickets: state.document?.tickets ?? [], gallery: state.file?.gallery, sequence: changeSequence }),
      handleHostMessage,
      hasUnsavedWork,
      hasOpenGesture,
      updateSafety,
      isOpen: () => Boolean(state.document),
    });
  }

  root.LedgerBoardDiagramEditor = Object.freeze({ create });
})(window);
