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

  function create({ postMessage, standalone = false, showToast = () => undefined, confirm = (text) => root.confirm(text), onStateChange = () => undefined }) {
    const model = root.LedgerBoardDiagram;
    const elements = collectElements();
    const canonicalCache = new WeakMap();
    const pending = new Map();
    let requestSequence = 0;
    let transfer = null;
    const state = {
      document: null,
      pageId: null,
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
        "diagramPasteMermaid", "diagramPasteProposal", "diagramExportMermaid", "diagramExportPng",
        "diagramTransfer", "diagramTransferTitle", "diagramTransferInput", "diagramTransferLabel", "diagramTransferSource",
        "diagramTransferMapping", "diagramMappingSource", "diagramMappingTargets", "diagramTransferStatus",
        "diagramTransferPreview", "diagramTransferImage", "diagramTransferChanges",
        "diagramPngOptions", "diagramPngBackground", "diagramPngScale",
        "diagramTransferCancel", "diagramTransferCheck", "diagramTransferApply",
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
      elements.diagramPasteMermaid.addEventListener("click", () => openTransfer("import"));
      elements.diagramPasteProposal.addEventListener("click", () => openTransfer("proposal"));
      elements.diagramExportMermaid.addEventListener("click", () => openTransfer("mermaid"));
      elements.diagramExportPng.addEventListener("click", () => openTransfer("png"));
      elements.diagramTransferCheck.addEventListener("click", () => void previewTransfer());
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
        elements.diagramHeightInput, elements.diagramFromSelect, elements.diagramToSelect, elements.diagramLabelInput]) {
        input.addEventListener("change", applyObjectForm);
      }
      elements.diagramLabelInput.addEventListener("keydown", (event) => {
        if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
          event.preventDefault();
          applyObjectForm();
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
    }

    // ---- Document state -------------------------------------------------

    function canonical(documentValue) {
      if (!canonicalCache.has(documentValue)) canonicalCache.set(documentValue, model.writeDiagram(documentValue));
      return canonicalCache.get(documentValue);
    }

    function page() {
      return state.document.pages[state.pageId];
    }

    function isDirty() {
      if (!state.document) return false;
      if (state.savedSource === null) return state.history.undo.length > 0;
      return canonical(state.document) !== state.savedSource;
    }

    function hasUnsavedWork() {
      return isDirty() || state.busy;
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

    function commit(edit, message) {
      if (!edit.operations.length) return false;
      try {
        state.document = model.commitEdit(state.history, state.document, edit.operations);
      } catch (error) {
        fail(error);
        return false;
      }
      state.selection = edit.select.filter((id) => Object.hasOwn(page().objects, id));
      render();
      if (message) announce(message);
      return true;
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
      if (!Object.hasOwn(next.pages, state.pageId)) state.pageId = next.pageOrder[0];
      state.selection = state.selection.filter((id) => Object.hasOwn(page().objects, id));
      render();
      announce(message);
    }

    function loadDocument(documentValue, file, savedSource) {
      state.document = documentValue;
      state.pageId = documentValue.pageOrder[0];
      state.history = model.createHistory();
      state.savedSource = savedSource;
      state.file = file;
      state.selection = [];
      state.gesture = null;
      state.needsFit = true;
      setTool("select");
      render();
      fit();
    }

    function confirmDiscard() {
      return !isDirty() || confirm("Discard unsaved diagram changes?");
    }

    function newDiagram() {
      if (state.busy || !confirmDiscard()) return;
      const id = `d${Date.now().toString(36)}`;
      loadDocument(model.createDiagram({ id, title: "Untitled diagram" }), null, null);
      announce("New diagram. Add a shape from the panel or draw on the canvas.");
      elements.diagramAddLabel.focus();
    }

    /** Opens host-supplied text; opening never rewrites the file. */
    function openFile(file) {
      let result;
      try {
        result = model.readDiagram(file.source);
      } catch (error) {
        fail(new Error(`${file.name} is not a valid LedgerBoard diagram: ${friendlyError(error)}`));
        return false;
      }
      if (result.kind !== "editable") {
        fail(new Error(`${file.name} uses diagram format version ${result.version}, which this LedgerBoard cannot edit. The file was not changed.`));
        return false;
      }
      loadDocument(result.document, { fileId: file.fileId ?? null, name: file.name, source: file.source }, canonical(result.document));
      announce(`Opened ${file.name}.`);
      return true;
    }

    // ---- Host requests --------------------------------------------------

    function request(type, payload = {}) {
      const requestId = `diagram-${++requestSequence}`;
      return new Promise((resolve) => {
        pending.set(requestId, resolve);
        postMessage({ type, requestId, ...payload });
      });
    }

    function handleHostMessage(message) {
      if (message?.type !== "diagramResult" || !pending.has(message.requestId)) return false;
      const resolve = pending.get(message.requestId);
      pending.delete(message.requestId);
      resolve(message);
      return true;
    }

    async function withBusy(task) {
      if (state.busy) return undefined;
      state.busy = true;
      renderControls();
      try {
        return await task();
      } finally {
        state.busy = false;
        renderControls();
      }
    }

    async function openDiagram() {
      if (state.busy || !confirmDiscard()) return;
      const result = await withBusy(() => request("diagramOpen"));
      if (!result || result.cancelled) return;
      if (result.ok) {
        openFile(result.file);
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
        const source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer());
        openFile({ fileId: null, name: file.name, source });
      } catch {
        fail(new Error(`${file.name} is not UTF-8 text.`));
      }
    }

    function suggestedName(extension) {
      if (extension === ".ledger.json" && state.file?.name) return state.file.name;
      return model.diagramFileName(state.document.title, extension);
    }

    function markSaved(source, file) {
      state.savedSource = source;
      if (file) state.file = file;
      render();
      onStateChange();
    }

    async function save() {
      if (!state.document || state.busy || state.gesture) return false;
      if (!state.file?.fileId) return saveAs();
      const source = canonical(state.document);
      const result = await withBusy(() => request("diagramSave", {
        fileId: state.file.fileId,
        expectedSource: state.file.source,
        source,
      }));
      if (!result) return false;
      if (result.ok) {
        markSaved(source, { fileId: result.file.fileId, name: result.file.name, source });
        announce(`Saved ${result.file.name}.`);
        return true;
      }
      setFileState(result.code === "stale"
        ? `${result.message || "The file changed on disk."} Your diagram is still open and unsaved.`
        : result.message || "The diagram was not saved.", "error");
      fail(new Error(result.message || "The diagram was not saved."));
      return false;
    }

    async function saveAs() {
      if (!state.document || state.busy || state.gesture) return false;
      const source = canonical(state.document);
      const result = await withBusy(() => request("diagramSaveAs", { suggestedName: suggestedName(".ledger.json"), source }));
      if (!result || result.cancelled) return false;
      if (result.ok) {
        markSaved(source, { fileId: result.file.fileId, name: result.file.name, source });
        announce(`Saved ${result.file.name}.`);
        return true;
      }
      if (result.code === "unsupported") {
        const name = suggestedName(".ledger.json");
        download(name, source, "application/json");
        // This browser cannot write files in place, so the download is the saved copy.
        markSaved(source, { fileId: null, name, source });
        announce(`Downloaded ${name}. This browser cannot save in place; keep the downloaded file.`);
        return true;
      }
      fail(new Error(result.message || "The diagram was not saved."));
      return false;
    }

    async function exportCopy(name, source, mimeType, format) {
      if (standalone) {
        download(name, source, mimeType);
        announce(`Downloaded ${name}.`);
        return;
      }
      const result = await withBusy(() => request("diagramExport", { suggestedName: name, source, format }));
      if (!result || result.cancelled) return;
      if (result.ok) announce(`Wrote ${result.file?.name ?? name}.`);
      else fail(new Error(result.message || "The copy was not written."));
    }

    function downloadCopy() {
      if (!state.document) return;
      void exportCopy(suggestedName(".ledger.json"), canonical(state.document), "application/json", "json");
    }

    function exportSvg() {
      if (!state.document) return;
      void exportCopy(suggestedName(".svg"), model.sceneSvg(state.document, state.pageId), "image/svg+xml", "svg");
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
      if (state.busy || state.gesture || elements.diagramTransfer.open || (mode !== "import" && !state.document)) return false;
      const importing = mode === "import";
      const editing = importing || mode === "proposal";
      transfer = { mode, invoker: document.activeElement, revision: 0, review: null,
        base: state.document, pageId: state.pageId };
      invalidateTransfer();
      elements.diagramTransferTitle.textContent = { import: "Paste Mermaid", proposal: "Paste proposal",
        mermaid: "Export Mermaid", png: "Export PNG" }[mode];
      elements.diagramTransferLabel.textContent = importing ? "Mermaid flowchart" : "Proposal JSON";
      elements.diagramTransferInput.hidden = !editing;
      elements.diagramTransferSource.value = "";
      elements.diagramTransferSource.placeholder = importing ? 'flowchart LR\nA["Start"] --> B["Finish"]' : "";
      elements.diagramTransferMapping.hidden = !importing || !state.document;
      elements.diagramTransferMapping.open = false;
      elements.diagramMappingSource.value = "";
      elements.diagramMappingTargets.replaceChildren();
      if (!elements.diagramTransferMapping.hidden) {
        const nodes = model.readingOrder(page()).filter(id => page().objects[id].kind !== "text");
        elements.diagramMappingTargets.replaceChildren(...nodes.map(id => {
          const item = document.createElement("li");
          item.textContent = `${id}: ${model.objectLabel(page().objects[id], id).slice(0, 100)}`;
          return item;
        }));
      }
      elements.diagramPngOptions.hidden = mode !== "png";
      elements.diagramTransferCheck.hidden = !editing;
      elements.diagramTransferApply.textContent = mode === "mermaid" ? "Export with losses" : mode === "png" ? "Export PNG" : "Apply";
      elements.diagramTransfer.showModal();
      if (editing) {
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
    }

    function closeTransfer() {
      if (elements.diagramTransfer.open || !transfer) return;
      const { invoker } = transfer;
      invalidateTransfer();
      elements.diagramTransferSource.value = "";
      elements.diagramMappingSource.value = "";
      elements.diagramMappingTargets.replaceChildren();
      transfer = null;
      if (invoker instanceof HTMLElement && !invoker.closest("[hidden]")) invoker.focus();
    }

    function stillCurrent(pendingReview, revision) {
      return transfer === pendingReview && transfer.revision === revision && elements.diagramTransfer.open;
    }

    function checkTransferBase(review) {
      if (review.base !== state.document || review.pageId !== state.pageId || state.gesture || state.busy) {
        throw new Error("The open diagram changed. Close this review and open it again.");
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
      elements.diagramTransferStatus.textContent = canApply
        ? `${items.length} changes on ${after.pages[pageId].name}. Apply changes the open diagram only; it does not save a file.`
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
          review = { ...model.previewMermaidImport(base, pageId, parsed.graph, readMapping(elements.diagramMappingSource.value)), pageId };
        } else {
          review = await model.reviewProposal(base, proposal ?? model.readDiagramJson(source), current.proposalOptions);
        }
        if (!stillCurrent(current, revision)) return false;
        checkTransferBase(current);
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
          const previousPage = state.pageId;
          state.pageId = current.review.pageId;
          const edit = { operations: current.review.operations, select: [] };
          if (!commit(edit, current.mode === "import" ? "Imported Mermaid flowchart." : "Applied the reviewed proposal.")) {
            state.pageId = previousPage;
            return;
          }
          elements.diagramTransfer.close();
          if (current.mode === "import" || previousPage !== state.pageId) fit();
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
        for (const id of state.selection) {
          const bounds = model.objectBounds(current.objects, id);
          if (bounds) nodes.push(overlayRect(bounds, "diagram-selection"));
        }
        if (state.selection.length === 1 && !state.gesture) {
          const object = current.objects[state.selection[0]];
          if (model.isNode(object)) {
            const [x, y, width, height] = object.box;
            nodes.push(handle(x + width, y + height, "resize"));
          } else if (model.isConnector(object)) {
            const from = model.endPoint(current.objects, object.from);
            const to = model.endPoint(current.objects, object.to);
            nodes.push(handle(from[0], from[1], "from"), handle(to[0], to[1], "to"));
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
      const open = Boolean(state.document);
      elements.diagramEmpty.hidden = open;
      elements.diagramWorkspace.hidden = !open;
      renderScene();
      renderOverlay();
      renderOutline();
      renderInspector();
      renderControls();
      renderViewport();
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
        elements.diagramPasteProposal, elements.diagramExportMermaid, elements.diagramExportPng]) {
        button.disabled = !open || state.busy;
      }
      elements.diagramPasteMermaid.disabled = state.busy;
      elements.diagramNewButton.disabled = state.busy;
      elements.diagramOpenButton.disabled = state.busy;
      elements.diagramUndoButton.disabled = !open || !state.history.undo.length;
      elements.diagramRedoButton.disabled = !open || !state.history.redo.length;
      elements.diagramDeleteButton.disabled = !state.selection.length;
      if (!open) {
        setFileState("No diagram is open. Nothing is saved until you choose Save.");
      } else if (state.busy) {
        setFileState("Working with the file…");
      } else if (elements.diagramFileState.dataset.tone !== "error" || !dirty) {
        const name = state.file?.name ?? "Not saved yet";
        setFileState(dirty ? `${name} · Unsaved changes` : `${name} · All changes saved`, dirty ? "dirty" : "info");
      }
      elements.diagramsView.dataset.dirty = String(dirty);
    }

    function entries() {
      return state.document ? model.outlineEntries(page()) : [];
    }

    function renderOutline() {
      const list = entries();
      const selected = new Set(state.selection);
      const active = document.activeElement?.closest?.("#diagramOutline [data-object-id]")?.dataset.objectId;
      const focusId = selected.size ? state.selection[0] : list[0]?.id;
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
        button.tabIndex = entry.id === (active ?? focusId) ? 0 : -1;
        button.addEventListener("click", (event) => selectObject(entry.id, event.shiftKey));
        item.append(button);
        return item;
      }));
      if (active) elements.diagramOutline.querySelector(`[data-object-id="${CSS.escape(active)}"]`)?.focus();
    }

    function nodeOptions(select, exclude, current) {
      const options = model.readingOrder(page()).filter((id) => id !== exclude).map((id) => {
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
      elements.diagramConnectForm.hidden = !model.isNode(single) || model.readingOrder(page()).length < 2;
      if (!state.document || !state.selection.length) {
        elements.diagramSelectionSummary.textContent = "Nothing selected.";
        return;
      }
      if (!single) {
        elements.diagramSelectionSummary.textContent = `${state.selection.length} objects selected.`;
        return;
      }
      const entry = entries().find((candidate) => candidate.id === id);
      elements.diagramSelectionSummary.textContent = model.describeEntry(entry);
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
      } else if (model.isConnector(single)) {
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
      if (!state.document || !Object.hasOwn(page().objects, id)) return;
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
      if (commit(model.removeEdit(state.document, state.pageId, state.selection), count === 1 ? "Deleted one object" : `Deleted ${count} objects`)) {
        elements.diagramCanvas.focus();
      }
    }

    function nudge(dx, dy) {
      commit(model.moveEdit(state.document, state.pageId, state.selection, dx, dy), `Moved to ${describePosition()}`);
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
      if (state.selection.length !== 1) return;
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

    function addFromForm() {
      if (!state.document) newDiagram();
      if (!state.document) return;
      const from = state.selection.length === 1 && model.isNode(page().objects[state.selection[0]]) ? state.selection[0] : null;
      const kind = elements.diagramAddKind.value;
      const text = elements.diagramAddLabel.value;
      let createdId = null;
      const builders = [(doc) => {
        const edit = model.addNodeEdit(doc, state.pageId, { kind, text, nearId: from });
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
          if (state.selection.length === 1) elements.diagramLabelInput.focus();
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
          state.gesture = { ...base, kind: "move", ids: [...state.selection] };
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
      render();
    }

    function show() {
      renderViewport();
    }

    function updateSafety() {
      if (state.gesture) return { status: "editing", message: "Finish the drawing gesture, then try again." };
      if (hasUnsavedWork()) {
        return {
          status: "diagram",
          message: "The open diagram has unsaved changes. Save it, or download a copy, before reloading.",
        };
      }
      return { status: "clean", message: "" };
    }

    return Object.freeze({
      show,
      save,
      openFile,
      openProposalReview,
      handleHostMessage,
      hasUnsavedWork,
      hasOpenGesture,
      updateSafety,
      isOpen: () => Boolean(state.document),
    });
  }

  root.LedgerBoardDiagramEditor = Object.freeze({ create });
})(window);
