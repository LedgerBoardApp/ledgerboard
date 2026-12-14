(function initDrawHost(root) {
  "use strict";

  // Connects the shared Draw editor to a board host (VS Code or the browser).
  // All file access goes through host messages; this module only renders,
  // tracks unsaved work, and never writes on its own.
  const link = root.LedgerBoardDrawLink;
  const comparison = root.LedgerBoardDrawComparison;
  const editorApi = root.LedgerBoardDrawEditor;

  const NOTICES = {
    sample: "Example note in memory only. Nothing is written to this device. Download note keeps a separate copy.",
    memory: "This note is in memory only. Download note keeps a separate copy; it never changes a file in place.",
    folder: "Save note writes {path} in the board folder you chose, and only when you select it.",
    vscode: "Save note writes {path} in this workspace, and only when you select it.",
    file: "Save note writes back to {path}, the file you opened, and only when you select it.",
  };

  function isDrawRoute(pathname) {
    return /\/draw\/?(?:index\.html)?$/.test(String(pathname || ""));
  }

  function attach({
    vscode,
    standalone = false,
    focusTicket = () => false,
    showToast = () => undefined,
    openSample = () => { vscode.postMessage({ type: "openSample" }); return true; },
    pathname = root.location?.pathname,
  }) {
    const ids = [
      "appShell", "drawView", "drawBackButton", "drawHostContext", "drawHostTitle", "drawHostPath",
      "drawSaveButton", "drawDownloadButton", "drawRevealButton", "drawSaveState", "drawHostNotice",
      "drawHostAlert", "drawAlertMessage", "drawCompareButton", "drawReloadButton", "drawSaveNewButton",
      "drawRetryButton", "drawAlertDownloadButton", "drawConflictComparison", "drawLanding",
      "drawTryExampleButton", "drawNewNoteButton", "drawOpenFileButton", "drawOpenFileInput",
      "drawEditorContainer", "drawResumeNotice", "drawResumeText", "drawResumeButton",
    ];
    const el = Object.fromEntries(ids.map((id) => [id, document.getElementById(id)]));
    const missing = ids.filter((id) => !el[id]);
    if (missing.length > 0) {
      throw new Error(`The Draw host is missing elements: ${missing.join(", ")}`);
    }

    const state = {
      session: null,
      editor: null,
      visible: false,
      sequence: 0,
      pending: new Map(),
      route: standalone && isDrawRoute(pathname),
    };

    el.drawBackButton.addEventListener("click", leave);
    el.drawSaveButton.addEventListener("click", save);
    el.drawRetryButton.addEventListener("click", save);
    el.drawDownloadButton.addEventListener("click", download);
    el.drawAlertDownloadButton.addEventListener("click", download);
    el.drawRevealButton.addEventListener("click", () => {
      if (state.session) vscode.postMessage({ type: "drawReveal", token: state.session.token });
    });
    el.drawCompareButton.addEventListener("click", () => readCurrent(showComparison));
    el.drawReloadButton.addEventListener("click", () => readCurrent(reloadFromDisk));
    el.drawSaveNewButton.addEventListener("click", saveAsNewFile);
    el.drawResumeButton.addEventListener("click", () => show());
    el.drawTryExampleButton.addEventListener("click", () => {
      if (openSample()) hide();
    });
    el.drawNewNoteButton.addEventListener("click", () => {
      if (!confirmDiscard()) return;
      openSession({
        token: null,
        origin: "standalone",
        persistence: "memory",
        source: null,
        title: "New decision note",
        path: null,
      });
    });
    el.drawOpenFileButton.addEventListener("click", openNoteFile);
    el.drawOpenFileInput.addEventListener("change", importNoteFile);
    el.drawDownloadButton.textContent = standalone ? "Download note" : "Export copy";
    el.drawAlertDownloadButton.textContent = standalone ? "Download my version" : "Export my version";
    root.addEventListener("message", handleMessage);
    root.addEventListener("beforeunload", (event) => {
      if (hasUnsavedWork()) {
        event.preventDefault();
        event.returnValue = "";
      }
    });

    if (state.route) {
      show();
    }
    render();

    function nextRequest(type, payload, handler) {
      const requestId = `draw-${++state.sequence}`;
      state.pending.set(requestId, handler);
      vscode.postMessage({ type, requestId, ...payload });
      return requestId;
    }

    function handleMessage(event) {
      const message = event.data;
      if (!message || typeof message.type !== "string" || !message.type.startsWith("draw")) return;
      if (message.type === "drawExternalChange") {
        if (state.session && message.token === state.session.token) {
          state.session.external = true;
          showAlert({
            code: "external",
            message: `${state.session.path} changed on disk after you opened it. Saving checks the file first and will not replace that change.`,
          });
          render();
        }
        return;
      }
      if (typeof message.requestId !== "string") return;
      const handler = state.pending.get(message.requestId);
      if (typeof handler !== "function") return;
      state.pending.delete(message.requestId);
      handler(message);
    }

    function unsaved(session = state.session) {
      if (!session || !state.editor) return false;
      if (state.editor.hasDraft) return true;
      const source = state.editor.getSource();
      return source !== session.baseline && source !== session.downloaded;
    }

    function hasUnsavedWork() {
      return unsaved();
    }

    function confirmDiscard() {
      if (!unsaved()) return true;
      const label = state.session.ticketId ? `the decision note for ${state.session.ticketId}` : "this note";
      return root.confirm(`Discard unsaved changes to ${label}? Download or save it first to keep them.`);
    }

    /** Open (or resume) the decision note for a board ticket. */
    function openTicket(ticket) {
      if (!ticket || !link.TICKET_ID_PATTERN.test(ticket.id)) return false;
      if (state.session?.ticketId === ticket.id) {
        show();
        return true;
      }
      if (!confirmDiscard()) {
        showToast(`Kept the unsaved decision note for ${state.session.ticketId}.`, "warning");
        return false;
      }
      closeSession();
      el.drawSaveState.textContent = `Opening the decision note for ${ticket.id}…`;
      nextRequest("drawOpenTicket", { ticket: { id: ticket.id, title: ticket.title || "" } }, (message) => {
        if (message.type === "drawError") {
          showToast(message.message || `The decision note for ${ticket.id} could not be opened.`, "error");
          el.drawSaveState.textContent = "";
          return;
        }
        openSession({ ...message.session, origin: "ticket", ticketId: ticket.id, ticketTitle: ticket.title });
      });
      return true;
    }

    function openNoteFile() {
      if (!confirmDiscard()) return;
      if (standalone && typeof root.showOpenFilePicker === "function") {
        nextRequest("drawOpenFile", {}, (message) => {
          if (message.type === "drawError") {
            if (message.code !== "cancelled") showToast(message.message, "error");
            return;
          }
          openSession({ ...message.session, origin: "standalone" });
        });
        return;
      }
      el.drawOpenFileInput.click();
    }

    async function importNoteFile(event) {
      const file = event.target.files?.[0];
      event.target.value = "";
      if (!file) return;
      try {
        const source = await file.text();
        openSession({
          token: null,
          origin: "standalone",
          persistence: "memory",
          source,
          base: source,
          title: file.name,
          path: file.name,
        });
      } catch {
        showToast(`${file.name} could not be read.`, "error");
      }
    }

    function openSession(data) {
      closeSession({ notifyHost: false });
      const ticketTemplate = data.origin === "ticket"
        ? link.createTicketNote({ id: data.ticketId, title: data.ticketTitle })
        : link.createStandaloneNote();
      const exists = typeof data.source === "string";
      const initial = exists ? data.source : ticketTemplate;
      const session = {
        token: data.token ?? null,
        origin: data.origin,
        ticketId: data.ticketId ?? null,
        title: data.title || "",
        path: data.path ?? null,
        persistence: data.persistence || "memory",
        association: data.association || null,
        base: exists ? data.source : null,
        baseline: initial,
        downloaded: null,
        saving: false,
        pendingMarkSaved: null,
        alert: null,
        external: false,
        isNew: !exists,
      };
      state.session = session;
      el.drawEditorContainer.replaceChildren();
      state.editor = editorApi.createEditor(el.drawEditorContainer, { onChange: handleEditorChange });
      state.editor.load(initial);
      clearAlert();
      show();
      render();
      el.drawHostTitle.focus();
    }

    function closeSession({ notifyHost = true } = {}) {
      const session = state.session;
      if (!session) return;
      if (notifyHost && session.token) vscode.postMessage({ type: "drawClose", token: session.token });
      state.editor?.destroy();
      state.editor = null;
      state.session = null;
      el.drawEditorContainer.replaceChildren();
      clearAlert();
      render();
    }

    function handleEditorChange(change) {
      const session = state.session;
      if (!session) return;
      if (session.pendingMarkSaved !== null && !change.hasDraft && change.source === session.pendingMarkSaved) {
        session.pendingMarkSaved = null;
        state.editor.markSaved();
        return;
      }
      render();
    }

    function canPersist(session = state.session) {
      return Boolean(session) && ["folder", "vscode", "file"].includes(session.persistence);
    }

    function save() {
      const session = state.session;
      if (!session || session.saving || !canPersist(session)) return;
      if (state.editor.hasDraft) {
        el.drawSaveState.textContent = "Apply or cancel the open edit before saving. Pending fields are never saved.";
        state.editor.focus();
        return;
      }
      const source = state.editor.getSource();
      session.saving = true;
      render();
      const token = session.token;
      nextRequest("drawSave", { token, base: session.base, source }, (message) => {
        if (state.session !== session) return;
        session.saving = false;
        if (message.type === "drawSaved") {
          session.base = message.source;
          session.baseline = message.source;
          session.isNew = false;
          session.external = false;
          if (message.path) session.path = message.path;
          clearAlert();
          if (!state.editor.hasDraft && state.editor.getSource() === message.source) {
            state.editor.markSaved();
          } else {
            session.pendingMarkSaved = message.source;
          }
          el.drawSaveState.textContent = `Saved ${session.path}.`;
          render({ keepStatus: true });
          showToast(`Decision note saved to ${session.path}.`, "success");
          return;
        }
        showAlert(message);
        render();
      });
    }

    function saveAsNewFile() {
      const session = state.session;
      if (!session || session.alert?.reason !== "removed") return;
      session.base = null;
      clearAlert();
      save();
    }

    function readCurrent(callback) {
      const session = state.session;
      if (!session?.token) return;
      nextRequest("drawRead", { token: session.token }, (message) => {
        if (state.session !== session) return;
        if (message.type === "drawError") {
          showAlert(message);
          render();
          return;
        }
        callback(message.current ?? null);
      });
    }

    function showComparison(current) {
      if (current === null) {
        el.drawConflictComparison.hidden = false;
        el.drawConflictComparison.replaceChildren();
        const missing = document.createElement("p");
        missing.textContent = "There is no file on disk to compare with. Your version is still here.";
        el.drawConflictComparison.append(missing);
        return;
      }
      const notePath = state.session.path || "";
      const reference = {
        kind: "unknown",
        path: /^[^/\\][^:\\]*$/.test(notePath) && !notePath.split("/").includes("..") ? notePath : "disk-version.md",
        reason: "Read from disk for this comparison only; the file can change again before any save.",
      };
      const result = comparison.compareNotes({
        baseSource: current,
        proposedSource: state.editor.getSource(),
        expectedBase: reference,
        observedBase: reference,
        loadedSnapshot: true,
      });
      el.drawConflictComparison.hidden = false;
      el.drawConflictComparison.replaceChildren();
      const heading = document.createElement("h3");
      heading.textContent = "File on disk compared with your version";
      const view = document.createElement("div");
      el.drawConflictComparison.append(heading, view);
      comparison.renderComparison(view, result);
      view.querySelector("pre")?.setAttribute("aria-label", "Disk and local version comparison");
      el.drawConflictComparison.querySelector("pre")?.focus();
    }

    function reloadFromDisk(current) {
      const session = state.session;
      if (current === null) {
        showAlert({ code: "conflict", reason: "removed" });
        render();
        return;
      }
      if (unsaved() && !root.confirm("Replace your version with the file on disk? Download or export your version first to keep it.")) {
        return;
      }
      state.editor.load(current, { discard: true });
      session.base = current;
      session.baseline = current;
      session.downloaded = null;
      session.pendingMarkSaved = null;
      session.external = false;
      session.isNew = false;
      clearAlert();
      el.drawSaveState.textContent = `Reloaded ${session.path} from disk.`;
      render({ keepStatus: true });
      el.drawHostTitle.focus();
    }

    function download() {
      const session = state.session;
      if (!session || !state.editor) return;
      const source = state.editor.getSource();
      const fileName = link.downloadFileName(source, session.path);
      if (!standalone) {
        nextRequest("drawExport", { source, fileName }, (message) => {
          if (message.type === "drawError") {
            if (message.code !== "cancelled") showToast(message.message, "error");
            return;
          }
          showToast(`Exported a separate copy to ${message.path}. The note itself was not changed.`, "success");
        });
        return;
      }
      const url = URL.createObjectURL(new Blob([source], { type: "text/markdown" }));
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = fileName;
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      root.setTimeout(() => URL.revokeObjectURL(url), 0);
      session.downloaded = source;
      el.drawSaveState.textContent = state.editor.hasDraft
        ? `Downloaded ${fileName} with applied edits only; the open edit form was not included.`
        : `Downloaded ${fileName}. A download is a separate copy, not a save in place.`;
      render({ keepStatus: true });
    }

    function showAlert(failure) {
      const session = state.session;
      if (!session) return;
      const reason = failure.reason || null;
      session.alert = { code: failure.code || "failed", reason };
      el.drawAlertMessage.textContent = failure.code === "conflict"
        ? link.describeConflict(reason, session.path)
        : failure.message || "The note could not be saved. Your version is kept here.";
      el.drawHostAlert.hidden = false;
      el.drawHostAlert.dataset.code = session.alert.code;
      const diskComparable = ["conflict", "external"].includes(session.alert.code) && reason !== "removed";
      el.drawCompareButton.hidden = !diskComparable;
      el.drawReloadButton.hidden = !diskComparable;
      el.drawSaveNewButton.hidden = reason !== "removed";
      el.drawRetryButton.hidden = ["conflict", "external"].includes(session.alert.code);
      el.drawConflictComparison.hidden = true;
      el.drawConflictComparison.replaceChildren();
    }

    function clearAlert() {
      if (state.session) state.session.alert = null;
      el.drawHostAlert.hidden = true;
      delete el.drawHostAlert.dataset.code;
      el.drawAlertMessage.textContent = "";
      el.drawConflictComparison.hidden = true;
      el.drawConflictComparison.replaceChildren();
    }

    function show() {
      state.visible = true;
      el.appShell.hidden = true;
      el.drawView.hidden = false;
      render();
      if (!state.session) el.drawNewNoteButton.focus();
      else el.drawHostTitle.focus();
    }

    function hide() {
      state.visible = false;
      el.drawView.hidden = true;
      el.appShell.hidden = false;
      render();
    }

    function leave() {
      const session = state.session;
      if (session?.origin === "ticket") {
        const ticketId = session.ticketId;
        hide();
        if (!focusTicket(ticketId)) {
          showToast(`${ticketId} is not on the open board. The note stays available from Return to note.`, "warning");
          el.drawResumeButton.focus();
        }
        return;
      }
      if (!confirmDiscard()) return;
      closeSession();
      if (state.route) {
        show();
      } else {
        hide();
      }
    }

    function render({ keepStatus = false } = {}) {
      const session = state.session;
      const pendingUnsaved = unsaved();
      el.drawLanding.hidden = Boolean(session) || !state.route;
      el.drawEditorContainer.hidden = !session;
      el.drawSaveButton.hidden = !canPersist(session);
      el.drawSaveButton.disabled = !session || session.saving
        || !(pendingUnsaved || session.isNew || session.alert);
      el.drawSaveButton.textContent = session?.saving ? "Saving…" : "Save note";
      el.drawDownloadButton.hidden = !session;
      el.drawRevealButton.hidden = !session || session.persistence !== "vscode" || session.isNew;
      el.drawBackButton.hidden = !session && !state.route;
      el.drawBackButton.textContent = session?.origin === "ticket" ? "Back to board" : "Close note";
      if (!session) {
        el.drawBackButton.hidden = true;
        el.drawHostContext.textContent = "LedgerBoard Draw";
        el.drawHostTitle.textContent = "Draw a design decision";
        el.drawHostPath.textContent = "";
        el.drawHostNotice.textContent = "Nothing is uploaded. Notes stay in this tab until you download or save them.";
        if (!keepStatus) el.drawSaveState.textContent = "";
      } else {
        el.drawHostContext.textContent = session.ticketId
          ? `${session.ticketId} · decision note`
          : "Standalone decision note";
        el.drawHostTitle.textContent = session.title || (session.ticketId ? `Decision note for ${session.ticketId}` : "Decision note");
        el.drawHostPath.textContent = session.path
          ? (session.persistence === "memory" || session.persistence === "sample" ? `${session.path} (in memory)` : session.path)
          : "Not saved to any file";
        const notices = [(NOTICES[session.persistence] || NOTICES.memory).replace("{path}", session.path || "the note")];
        if (session.isNew && canPersist(session)) {
          notices.push(`No note exists yet. Save note creates ${session.path}; it never replaces an existing file.`);
        }
        if (session.association?.message) notices.push(session.association.message);
        el.drawHostNotice.textContent = notices.join(" ");
        el.drawView.dataset.persistence = session.persistence;
        if (!keepStatus && !session.saving) {
          el.drawSaveState.textContent = statusText(session, pendingUnsaved);
        } else if (session.saving) {
          el.drawSaveState.textContent = `Saving ${session.path}… Keep editing; pending fields stay here.`;
        }
      }
      const resume = Boolean(session) && !state.visible;
      el.drawResumeNotice.hidden = !resume;
      if (resume) {
        const label = session.ticketId ? `The decision note for ${session.ticketId}` : "Your open decision note";
        el.drawResumeText.textContent = pendingUnsaved ? `${label} has unsaved changes.` : `${label} is open.`;
      }
      el.drawView.dataset.unsaved = String(pendingUnsaved);
    }

    function statusText(session, pendingUnsaved) {
      if (state.editor?.hasDraft) return "An edit is open. Apply or cancel it; pending fields are not part of the note yet.";
      if (!pendingUnsaved) {
        if (session.isNew) return canPersist(session) ? "New note, not saved yet." : "New note in memory.";
        if (session.downloaded !== null && state.editor.getSource() === session.downloaded) {
          return "Matches your last download. Nothing was saved in place.";
        }
        return canPersist(session) ? "No unsaved changes." : "No changes since opening.";
      }
      return canPersist(session) ? "Unsaved changes." : "Changes are in memory only. Download note to keep them.";
    }

    const api = {
      openTicket,
      hasUnsavedWork,
      isOpen: () => state.visible,
      session: () => (state.session ? { ...state.session } : null),
    };
    root.LedgerBoardDrawHost.current = api;
    return api;
  }

  root.LedgerBoardDrawHost = { attach, isDrawRoute, current: null };
})(globalThis);
