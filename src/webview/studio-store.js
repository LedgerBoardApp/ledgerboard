/**
 * LedgerBoard Diagram Studio: the store, the single source of truth shared by
 * the canvas, the chrome and the file controller (`diagram-editor.js`).
 *
 * `LedgerBoardStudio.createStore(options)` returns a store whose state is an
 * immutable snapshot (see the Studio contract, section 3). Every editing
 * command wraps a `diagram-edits.mjs` builder, records exactly one undo step
 * and returns `{ok, reason?}`; a refused edit announces why. Pure logic lives
 * in `diagram-studio-store.mjs` so it is unit tested. The store makes no DOM
 * changes and no host requests: the controller owns files through `store.host`.
 *
 * Additive surface beyond the contract: `state.activeLayer`, `store.setView`,
 * `store.hasOpenGesture()`, `store.host`, `store.pending` (inputs with an
 * uncommitted value), `store.limits`, `store.fitText`, and the events
 * `document-change`, `gesture`, `loaded` and `pending`. Text longer than
 * `store.limits.text` is refused with reason `too-long`, never shortened, and the
 * warning says how far over the limit it is. An identical toast, or the same
 * refusal reached twice at once, is shown and announced once within 1.5 seconds.
 */
(function defineStudioStore(root) {
  "use strict";

  const studio = root.LedgerBoardStudio ?? (root.LedgerBoardStudio = {});
  const RECENT_KEY = "ledgerboard.studio.recentShapes";
  const DEFAULTS_KEY = "ledgerboard.studio.defaults";
  const SETTINGS_KEY = "ledgerboard.studio.settings";
  const DEFAULT_VIEW = Object.freeze({ x: -40, y: -40, zoom: 1 });
  const ZOOM_MIN = 0.1;
  const ZOOM_MAX = 4;
  const ZOOM_STEP = 1.25;
  const PASTE_STEP = 16;
  const SILENT = new Set(["gesture", "unchanged"]);
  const HOST_KEYS = new Set(["save", "busy", "externalChange", "loading"]);

  function storageGet(kind, key) {
    try {
      return root[kind]?.getItem(key) ?? null;
    } catch {
      return null;
    }
  }

  function storageSet(kind, key, value) {
    try {
      root[kind]?.setItem(key, value);
    } catch {
      // Storage can be unavailable (private mode, quota); preferences then last for the page only.
    }
  }

  function readJson(text) {
    try {
      return text ? JSON.parse(text) : null;
    } catch {
      return null;
    }
  }

  function createStore({ model = root.LedgerBoardDiagram } = {}) {
    const m = model;
    const listeners = new Set();
    const events = new Map();
    const views = new Map();
    const activeLayers = new Map();
    let history = m.createStudioHistory();
    let gesture = null;
    let gestureSequence = 0;
    let clipboard = null;
    let lastPaste = null;
    let delegating = false;
    let switching = false;

    const storedDefaults = readJson(storageGet("sessionStorage", DEFAULTS_KEY));
    let state = Object.freeze({
      open: false,
      loading: false,
      document: null,
      revision: 0,
      pageId: null,
      page: null,
      preview: null,
      selection: Object.freeze([]),
      tool: "select",
      toolShape: null,
      toolLocked: false,
      view: DEFAULT_VIEW,
      settings: m.normalizeStudioSettings(readJson(storageGet("localStorage", SETTINGS_KEY))),
      defaults: m.studioRememberStyle({}, storedDefaults && typeof storedDefaults === "object" ? storedDefaults : {}),
      recentShapes: m.studioReadRecent(storageGet("sessionStorage", RECENT_KEY)),
      file: null,
      save: Object.freeze({ status: "saved", label: m.studioSaveLabel("saved"), message: m.studioSaveMessage("saved"), at: null }),
      history: m.studioHistoryState(history),
      busy: false,
      externalChange: null,
      activeLayer: m.baseLayer,
    });

    // ---- State and events ---------------------------------------------

    function report(error) {
      root.console?.error(error);
    }

    function set(patch) {
      const next = { ...state, ...patch };
      if (Object.hasOwn(patch, "document") && patch.document !== state.document && !Object.hasOwn(patch, "revision")) {
        next.revision = state.revision + 1;
      }
      next.page = next.document && next.pageId ? next.document.pages[next.pageId] ?? null : null;
      const changed = new Set();
      for (const key of Object.keys(next)) {
        if (next[key] !== state[key]) changed.add(key);
      }
      if (!changed.size) return;
      state = Object.freeze(next);
      for (const entry of [...listeners]) {
        if (!listeners.has(entry) || (entry.keys && !entry.keys.some((key) => changed.has(key)))) continue;
        try {
          entry.listener(state, changed);
        } catch (error) {
          report(error);
        }
      }
    }

    function subscribe(listener, keys) {
      const entry = { listener, keys: Array.isArray(keys) && keys.length ? [...keys] : null };
      listeners.add(entry);
      return () => listeners.delete(entry);
    }

    function on(name, handler) {
      if (!events.has(name)) events.set(name, new Set());
      events.get(name).add(handler);
      return () => events.get(name)?.delete(handler);
    }

    // Identical toasts, and refusals reached twice at once, are told once (see createStudioNoticeGate).
    const notices = m.createStudioNoticeGate();

    function dispatch(name, payload) {
      for (const handler of [...(events.get(name) ?? [])]) {
        try {
          handler(payload);
        } catch (error) {
          report(error);
        }
      }
    }

    function emit(name, payload) {
      if (name === "toast" && !notices.admit(typeof payload === "string" ? payload : payload?.message, payload?.tone)) return;
      dispatch(name, payload);
    }

    function announce(message) {
      if (message) emit("announce", message);
    }

    /** Announces `message` and shows it as a toast, unless the same notice was just given. */
    function warn(message, tone) {
      if (!notices.admit(message, tone)) return;
      announce(message);
      dispatch("toast", { message, tone });
    }

    function result(ok, extra) {
      return extra ? { ok, ...extra } : { ok };
    }

    /** Refuses an edit for `reason`; `detail.length` is the length of over-long text, when known. */
    function blocked(reason, detail) {
      if (!SILENT.has(reason)) {
        const message = m.studioBlockedMessage(reason, detail);
        if (reason === "too-long") warn(message, "warning");
        else announce(message);
      }
      return { ok: false, reason };
    }

    function failed(error) {
      const message = m.studioErrorMessage(error);
      warn(message, "error");
      return { ok: false, reason: "error", message };
    }

    // ---- Pending inputs --------------------------------------------------

    // Inputs (inspector fields) holding a typed value that is not committed yet. The controller flushes
    // them before saving, switching or closing, and counts them as unsaved work.
    const createPending = () => m.createStudioPending({
      onChange: (value) => emit("pending", { pending: value }),
      onError: report,
    });
    let pending = createPending();

    // ---- Editing core ---------------------------------------------------

    function editable({ write = true } = {}) {
      if (!state.document) return "closed";
      if (write && state.file?.readOnly) return "read-only";
      if (gesture) return "gesture";
      return undefined;
    }

    function styleFor(kind, style, ref) {
      if (!state.document || state.document.version < 2) return style;
      return m.studioStyleFor(kind, state.defaults, style, state.page, ref);
    }

    function selectionFor(ids) {
      return Array.isArray(ids) ? ids : state.selection;
    }

    function layerFor(pageId, document = state.document) {
      const page = document?.pages[pageId];
      const wanted = activeLayers.get(pageId) ?? m.baseLayer;
      return page && m.pageLayers(page).some((layer) => layer.id === wanted) ? wanted : m.baseLayer;
    }

    /**
     * Applies `edit` ({operations, select, pageId?, layerId?, reason?}) as one undo step. `reviewed`
     * operations were previewed exactly as they are, so they are not moved to the active layer.
     */
    function apply(edit, message, { select, reviewed = false, membershipNotice = true } = {}) {
      if (!edit) return blocked("unchanged");
      if (!edit.operations?.length) {
        if (edit.reason) return blocked(edit.reason);
        return result(true, { unchanged: true });
      }
      const document = state.document;
      let operations = edit.operations;
      if (!reviewed && m.studioCreatesObjects(document, state.pageId, operations)) {
        const layerBlock = m.studioLayerBlocker(state.page, state.activeLayer);
        if (layerBlock) return blocked(layerBlock);
        operations = m.studioPlaceOnLayer(document, state.pageId, operations, state.activeLayer);
      }
      const meta = { before: { pageId: state.pageId, selection: state.selection }, after: null };
      let next;
      try {
        next = m.studioCommit(history, document, operations, meta);
      } catch (error) {
        return failed(error);
      }
      const pageId = edit.pageId && Object.hasOwn(next.pages, edit.pageId)
        ? edit.pageId
        : Object.hasOwn(next.pages, state.pageId) ? state.pageId : next.pageOrder[0];
      if (edit.layerId) activeLayers.set(pageId, edit.layerId);
      const selection = m.studioPruneSelection(next.pages[pageId], select ?? edit.select ?? state.selection);
      meta.after = { pageId, selection };
      lastPaste = edit.paste ? lastPaste : null;
      const membership = selection.length ? m.containerMembershipNotice?.(document.pages[state.pageId], next.pages[pageId], selection) : undefined;
      set({ document: next, pageId, selection, preview: null, history: m.studioHistoryState(history), activeLayer: layerFor(pageId, next) });
      emit("document-change", { kind: "commit" });
      if (membership) emit("container-membership", membership);
      announce(message && membership && membershipNotice ? `${message} ${membership}` : message ?? membership);
      return result(true, { select: selection });
    }

    /** Builds an edit from the current document and applies it, turning thrown builder errors into announcements. */
    function edit(build, message, options) {
      const reason = editable();
      if (reason) return blocked(reason);
      let built;
      try {
        built = build(state.document, state.pageId);
      } catch (error) {
        return failed(error);
      }
      return apply(built, typeof message === "function" ? message(built) : message, options);
    }

    /** Names (title, page, layer) are stored trimmed, so their length is checked after trimming. */
    function trimmed(value) {
      return typeof value === "string" ? value.trim() : value;
    }

    /** Like `edit`, but refuses (never shortens) when any of `texts` is longer than a diagram stores. */
    function textEdit(texts, build, message, options) {
      const reason = editable();
      if (reason) return blocked(reason);
      if (m.studioTooLong(...texts)) return blocked("too-long", { length: m.studioLongestText(...texts) });
      return edit(build, message, options);
    }

    function selected(build, message, ids, options) {
      const chosen = selectionFor(ids);
      const reason = editable();
      if (reason) return blocked(reason);
      if (!chosen.length) return blocked("empty");
      return edit((document, pageId) => build(document, pageId, [...chosen]), message, options);
    }

    function combine(document, builders) {
      let working = document;
      const operations = [];
      let select;
      let reason;
      for (const build of builders) {
        const built = build(working);
        if (!built.operations.length) {
          reason ??= built.reason;
          continue;
        }
        working = m.applyTransaction(working, built.operations).document;
        operations.push(...built.operations);
        select = built.select;
      }
      return operations.length ? { operations, select } : { operations, select, reason };
    }

    function plural(count, one, many = `${one}s`) {
      return `${count} ${count === 1 ? one : many}`;
    }

    // ---- Selection, tool, view and preferences -------------------------

    function normalizeIds(ids) {
      const page = state.page;
      if (!page) return [];
      return [...new Set((ids ?? []).filter((id) => typeof id === "string" && Object.hasOwn(page.objects, id))
        .map((id) => m.selectionRoot(page, id)))];
    }

    function setSelection(ids, { additive = false, toggle = false } = {}) {
      if (!state.document) return blocked("closed");
      const chosen = normalizeIds(ids);
      let next = chosen;
      if (toggle) {
        const current = new Set(state.selection);
        next = [...state.selection.filter((id) => !chosen.includes(id)), ...chosen.filter((id) => !current.has(id))];
      } else if (additive) {
        next = [...state.selection, ...chosen.filter((id) => !state.selection.includes(id))];
      }
      const pruned = m.studioPruneSelection(state.page, next);
      if (!m.studioSameSelection(pruned, state.selection)) set({ selection: pruned });
      return result(true);
    }

    function selectAll() {
      if (!state.document) return blocked("closed");
      set({ selection: m.studioPruneSelection(state.page, m.studioSelectableIds(state.page)) });
      return result(true);
    }

    function clearSelection() {
      if (state.selection.length) set({ selection: Object.freeze([]) });
      return result(true);
    }

    function selectNext(step = 1) {
      if (!state.document) return blocked("closed");
      const selection = m.studioStepSelection(state.page, state.selection, step);
      set({ selection });
      return result(true, { select: selection });
    }

    function setTool(tool, { shape, lock } = {}) {
      if (!m.studioTools.includes(tool)) return { ok: false, reason: "unknown-tool" };
      if (tool === "shape" && (typeof shape !== "string" || !shape)) return { ok: false, reason: "unknown-tool" };
      set({ tool, toolShape: tool === "shape" ? shape : null, toolLocked: typeof lock === "boolean" ? lock : state.toolLocked });
      return result(true);
    }

    function setToolLocked(locked) {
      set({ toolLocked: Boolean(locked) });
      return result(true);
    }

    function returnToSelect() {
      if (!state.toolLocked) set({ tool: "select", toolShape: null });
      return result(true);
    }

    function viewKey() {
      if (state.file?.sample) return `sample:${state.document?.id}`;
      return state.file?.fileId ?? state.file?.path ?? state.document?.id ?? null;
    }

    function clampZoom(zoom) {
      return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom));
    }

    function setView(value) {
      const view = Object.freeze({
        x: Number.isFinite(value?.x) ? value.x : state.view.x,
        y: Number.isFinite(value?.y) ? value.y : state.view.y,
        zoom: Number.isFinite(value?.zoom) ? clampZoom(value.zoom) : state.view.zoom,
      });
      const key = viewKey();
      if (key) views.set(key, view);
      if (view.x !== state.view.x || view.y !== state.view.y || view.zoom !== state.view.zoom) set({ view });
      return result(true);
    }

    function delegate(name, args, fallback) {
      const target = state.document && !delegating ? studioStore.canvas?.view?.[name] : null;
      if (typeof target !== "function") return fallback();
      delegating = true;
      try {
        const outcome = target(...args);
        return outcome && typeof outcome === "object" && "ok" in outcome ? outcome : result(true);
      } catch (error) {
        report(error);
        return fallback();
      } finally {
        delegating = false;
      }
    }

    function zoomAround(zoom) {
      const size = studioStore.canvas?.size?.();
      const next = clampZoom(zoom);
      if (!size?.width || !size?.height) return setView({ zoom: next });
      const cx = state.view.x + size.width / 2 / state.view.zoom;
      const cy = state.view.y + size.height / 2 / state.view.zoom;
      return setView({ x: cx - size.width / 2 / next, y: cy - size.height / 2 / next, zoom: next });
    }

    const view = Object.freeze({
      zoomIn: () => delegate("zoomIn", [], () => zoomAround(state.view.zoom * ZOOM_STEP)),
      zoomOut: () => delegate("zoomOut", [], () => zoomAround(state.view.zoom / ZOOM_STEP)),
      zoomTo: (zoom = 1) => delegate("zoomTo", [zoom], () => zoomAround(zoom)),
      fit: () => delegate("fit", [], () => ({ ok: false, reason: "no-canvas" })),
      fitSelection: () => delegate("fitSelection", [], () => ({ ok: false, reason: "no-canvas" })),
      set: (value) => delegate("set", [value], () => setView(value)),
      get: () => state.view,
    });

    function setSettings(patch) {
      const settings = m.normalizeStudioSettings(patch, state.settings);
      storageSet("localStorage", SETTINGS_KEY, JSON.stringify(settings));
      set({ settings });
      return result(true);
    }

    function setDefaults(patch) {
      const defaults = m.studioRememberStyle(state.defaults, patch);
      storageSet("sessionStorage", DEFAULTS_KEY, JSON.stringify(defaults));
      set({ defaults });
      return result(true);
    }

    function rememberShape(ref) {
      const recentShapes = m.studioPushRecent(state.recentShapes, ref);
      if (recentShapes === state.recentShapes) return;
      storageSet("sessionStorage", RECENT_KEY, JSON.stringify(recentShapes));
      set({ recentShapes });
    }

    // ---- Editing commands ----------------------------------------------

    function commit(editValue, message, options) {
      const reason = editable();
      if (reason) return blocked(reason);
      return apply(editValue, message, options);
    }

    function applyStyle(patch, ids, { remember = true } = {}) {
      const chosen = selectionFor(ids);
      if (!chosen.length) {
        if (!state.document || remember) return setDefaults(patch);
        return blocked("empty");
      }
      const outcome = selected((document, pageId, list) => m.styleEdit(document, pageId, list, patch), "Style updated.", chosen);
      if (outcome.ok && remember) setDefaults(patch);
      return outcome;
    }

    function connectorOptions(connector) {
      const kind = connector?.kind === "line" ? "line" : "arrow";
      return { ...connector, style: styleFor(kind, connector?.style) };
    }

    function insertShape(ref, { at, near, box, connectFrom, connector, text, style, remember } = {}) {
      const kind = ref === "text" ? "text" : "shape";
      const outcome = textEdit([text, connector?.text], (document, pageId) => m.insertShapeEdit(document, pageId, {
        ref, at, near, box, connectFrom, text, style: styleFor(kind, style, ref),
        connector: connectFrom === undefined ? connector : connectorOptions(connector),
      }), (built) => (built.operations.length ? "Shape added." : undefined));
      if (outcome.ok && !outcome.unchanged) rememberShape(remember ?? ref);
      return outcome;
    }

    function addNode({ kind = "rect", shape, box, text, style } = {}) {
      return textEdit([text], (document, pageId) => m.addNodeEdit(document, pageId, {
        kind, shape, box, text, style: styleFor(kind, style, shape),
      }), kind === "text" ? "Text added." : "Shape added.");
    }

    function quickConnect(fromId, direction, { ref, text } = {}) {
      return textEdit([text], (document, pageId) => {
        const source = document.pages[pageId].objects[fromId];
        const style = ref === undefined ? m.studioCloneStyle(source?.kind, source?.style, state.defaults)
          : styleFor(ref === "text" ? "text" : "shape", undefined, ref);
        return m.quickConnectEdit(document, pageId, fromId, direction, { ref, text, style, connector: connectorOptions({}) });
      }, "Shape added and connected.");
    }

    function connect(from, to, { kind = "arrow", text, style } = {}) {
      return textEdit([text], (document, pageId) => m.connectEdit(document, pageId, { kind, from, to, text, style: styleFor(kind, style) }),
        kind === "line" ? "Line added." : "Arrow added.");
    }

    function reconnect(id, key, target) {
      return edit((document, pageId) => m.reconnectEdit(document, pageId, id, key, target), "Connector updated.");
    }

    function setRouting(ids, routing) {
      return selected((document, pageId, list) => {
        const connectors = list.filter((id) => ["arrow", "line"].includes(document.pages[pageId].objects[id]?.kind));
        if (!connectors.length) return { operations: [], select: list };
        return combine(document, connectors.map((id) => (working) => m.connectorRouteEdit(working, pageId, id, routing)));
      }, "Connector routing updated.", ids);
    }

    /**
     * Sets an object's text; a shape too small for it grows taller in the same undo step. Text is
     * measured with the renderer's installed measurer (`setTextMeasurer`), as the canvas draws it.
     */
    function setText(id, text) {
      return textEdit([text], (document, pageId) => m.setTextEdit(document, pageId, id, text, { fit: true }), undefined);
    }

    /** Sizes the chosen shapes (default: the selection) to fit their text, as one undo step. */
    function fitText(ids) {
      return selected((document, pageId, list) => m.fitTextEdit(document, pageId, list), "Fitted to text.", ids);
    }

    function move(dx, dy, ids) {
      return selected((document, pageId, list) => m.moveEdit(document, pageId, list, dx, dy), undefined, ids);
    }

    function resize(ids, box, options) {
      return selected((document, pageId, list) => m.resizeEdit(document, pageId, list, box, options), undefined, ids);
    }

    function rotate(degrees, ids, { relative = false } = {}) {
      return selected((document, pageId, list) => m.rotateEdit(document, pageId, list, degrees, { relative }), undefined, ids);
    }

    function remove(ids) {
      const chosen = selectionFor(ids);
      return selected((document, pageId, list) => m.removeEdit(document, pageId, list),
        (built) => `Deleted ${plural(built.operations.filter((op) => op.op === "removeObject").length, "object")}.`, chosen,
        { select: [] });
    }

    function duplicate(ids, offset) {
      return selected((document, pageId, list) => m.duplicateEdit(document, pageId, list, offset), "Duplicated.", ids);
    }

    function group() {
      return selected((document, pageId, list) => m.groupEdit(document, pageId, list), "Grouped.");
    }

    function ungroup() {
      return selected((document, pageId, list) => m.ungroupEdit(document, pageId, list), "Ungrouped.");
    }

    function wrapContainer() {
      return selected((document, pageId, list) => m.wrapContainerEdit(document, pageId, list), "Wrapped in container.",
        undefined, { membershipNotice: false });
    }

    function moveIntoContainer(target) {
      return selected((document, pageId, list) => m.moveIntoContainerEdit(document, pageId, list, target),
        () => `Moved into container ${m.containerName(state.page, target)}.`, undefined, { membershipNotice: false });
    }

    function removeFromContainer() {
      return selected((document, pageId, list) => m.removeFromContainerEdit(document, pageId, list), "Removed from container.",
        undefined, { membershipNotice: false });
    }

    function setContainerFit(id, fit) {
      return selected((document, pageId, list) => m.setContainerFitEdit(document, pageId, id ?? list[0], fit),
        fit ? "Fitted to contents." : "Fixed size enabled.", id ? [id] : undefined);
    }

    function lock(locked = true) {
      return selected((document, pageId, list) => m.lockEdit(document, pageId, list, locked), locked ? "Locked." : "Unlocked.");
    }

    function arrange(action) {
      const messages = { front: "Brought to front.", forward: "Brought forward.", backward: "Sent backward.", back: "Sent to back." };
      return selected((document, pageId, list) => m.arrangeEdit(document, pageId, list, action), messages[action]);
    }

    function align(mode) {
      return selected((document, pageId, list) => m.alignEdit(document, pageId, list, mode), "Aligned.");
    }

    function distribute(axis) {
      return selected((document, pageId, list) => m.distributeEdit(document, pageId, list, axis), "Distributed.");
    }

    function tidyCommand(build, message, ids) {
      const chosen = selectionFor(ids);
      let status;
      const outcome = edit((document, pageId) => {
        const built = build(document, pageId, chosen);
        status = built.operations.length ? message(built) : "Nothing to tidy";
        return built;
      }, () => status, { select: chosen });
      if (outcome.ok) {
        if (outcome.unchanged) announce(status);
        emit("tidy-status", status);
      }
      return outcome;
    }

    function tidy(ids) {
      const settings = state.settings;
      return tidyCommand((document, pageId, list) => m.tidyEdit(document, pageId, list, {
        snap: settings.snap !== false, gridSize: settings.gridSize ?? 20,
      }), (built) => `Tidied up ${plural(built.moved, "object")}.`, ids);
    }

    function cleanConnectors(ids) {
      return tidyCommand((document, pageId, list) => m.cleanConnectorsEdit(document, pageId, list, {
        facingPorts: state.settings.facingPorts === true,
      }), (built) => `Cleaned up ${plural(built.cleaned, "connector")}.`, ids);
    }

    function writeClipboard(text) {
      clipboard = text;
      lastPaste = null;
      try {
        const writing = root.navigator?.clipboard?.writeText?.(text);
        writing?.catch?.(() => undefined);
      } catch {
        // The in-memory copy still serves paste inside the Studio.
      }
    }

    function copy() {
      if (!state.document) return blocked("closed");
      if (!state.selection.length) return blocked("empty");
      const payload = m.copyPayload(state.document, state.pageId, state.selection);
      if (!payload) return blocked("empty");
      writeClipboard(payload);
      announce(`Copied ${plural(state.selection.length, "object")}.`);
      return result(true, { text: payload });
    }

    function cut() {
      const reason = editable();
      if (reason) return blocked(reason);
      const copied = copy();
      if (!copied.ok) return copied;
      const removed = remove();
      return removed.ok ? { ...removed, text: copied.text } : removed;
    }

    function paste(text, { at } = {}) {
      const payload = typeof text === "string" ? text : clipboard;
      const reason = editable();
      if (reason) return blocked(reason);
      if (typeof payload !== "string" || !payload) return blocked("unchanged");
      if (m.studioPasteTooLong(payload)) return blocked("too-long", { length: payload.length });
      const repeat = !at && lastPaste?.payload === payload ? lastPaste.count + 1 : 1;
      const offset = at ? [0, 0] : [PASTE_STEP * repeat, PASTE_STEP * repeat];
      const outcome = edit((document, pageId) => ({ ...m.pasteEdit(document, pageId, payload, { offset, at }), paste: true }),
        "Pasted.");
      if (outcome.ok && !outcome.unchanged) lastPaste = { payload, count: at ? 0 : repeat };
      return outcome;
    }

    function ink(points, { style } = {}) {
      return edit((document, pageId) => m.inkEdit(document, pageId, points, { style: styleFor("ink", style) }), undefined);
    }

    function setTitle(name) {
      const title = trimmed(name);
      return textEdit([title], (document) => m.setTitleEdit(document, title), "Title updated.");
    }

    // ---- Pages and layers ------------------------------------------------

    function switchPage(id) {
      if (!state.document) return blocked("closed");
      if (!Object.hasOwn(state.document.pages, id)) return { ok: false, reason: "unknown-page" };
      if (gesture) return blocked("gesture");
      set({ pageId: id, selection: id === state.pageId ? state.selection : Object.freeze([]), preview: null, activeLayer: layerFor(id) });
      return result(true);
    }

    function addPage(template) {
      return edit((document) => m.addPageEdit(document, template), "Page added.");
    }

    function renamePage(id, name) {
      const value = trimmed(name);
      return textEdit([value], (document) => ({ ...m.renamePageEdit(document, id ?? state.pageId, value), select: state.selection }), "Page renamed.");
    }

    function reorderPage(id, step) {
      return edit((document) => ({ ...m.reorderPageEdit(document, id ?? state.pageId, step), select: state.selection }), "Page order updated.");
    }

    function removePage(id) {
      const reason = editable();
      if (reason) return blocked(reason);
      if (state.document.pageOrder.length < 2) return blocked("last-page");
      return edit((document) => m.removePageEdit(document, id ?? state.pageId), "Page removed.");
    }

    function duplicatePage(id) {
      return edit((document) => m.studioDuplicatePageEdit(document, id ?? state.pageId), "Page duplicated.");
    }

    function layerCommand(action, id, value, message) {
      const name = trimmed(value);
      return textEdit([name], (document, pageId) => ({ ...m.studioLayerEdit(document, pageId, action, id, name), select: state.selection }), message);
    }

    const layer = Object.freeze({
      add: (name) => layerCommand("add", null, name, "Layer added."),
      rename: (id, name) => layerCommand("rename", id, name, "Layer renamed."),
      setActive(id) {
        if (!state.document) return blocked("closed");
        if (!m.pageLayers(state.page).some((item) => item.id === id)) return { ok: false, reason: "unknown-layer" };
        activeLayers.set(state.pageId, id);
        set({ activeLayer: id });
        return result(true);
      },
      toggleVisible: (id) => layerCommand("toggleVisible", id, undefined, "Layer visibility changed."),
      toggleLocked: (id) => layerCommand("toggleLocked", id, undefined, "Layer lock changed."),
      move: (id, step) => layerCommand("move", id, step, "Layer order updated."),
      remove: (id) => layerCommand("remove", id, undefined, "Layer deleted. Its objects moved to Base."),
      assign: (ids, layerId) => selected((document, pageId, list) => m.assignLayerEdit(document, pageId, list, layerId),
        "Moved to layer.", ids),
    });

    // ---- History ---------------------------------------------------------

    function replay(step, message) {
      const reason = editable();
      if (reason) return blocked(reason);
      let outcome;
      try {
        outcome = step(history, state.document);
      } catch (error) {
        return failed(error);
      }
      if (!outcome) return { ok: false, reason: "unchanged" };
      const { document, meta } = outcome;
      const target = (step === m.studioUndo ? meta?.before : meta?.after) ?? {};
      const pageId = target.pageId && Object.hasOwn(document.pages, target.pageId)
        ? target.pageId
        : Object.hasOwn(document.pages, state.pageId) ? state.pageId : document.pageOrder[0];
      const selection = m.studioPruneSelection(document.pages[pageId], target.selection ?? state.selection);
      set({ document, pageId, selection, preview: null, history: m.studioHistoryState(history), activeLayer: layerFor(pageId, document) });
      emit("document-change", { kind: step === m.studioUndo ? "undo" : "redo" });
      announce(message);
      return result(true);
    }

    function undo() {
      return replay(m.studioUndo, "Undone.");
    }

    function redo() {
      return replay(m.studioRedo, "Redone.");
    }

    // ---- Gestures --------------------------------------------------------

    function endGesture(token) {
      if (gesture !== token) return false;
      gesture = null;
      if (state.preview) set({ preview: null });
      emit("gesture", { open: false });
      return true;
    }

    function beginGesture() {
      if (gesture) endGesture(gesture);
      const reason = editable();
      if (reason) {
        return Object.freeze({
          preview: () => undefined,
          commit: () => blocked(reason),
          cancel: () => undefined,
          get open() { return false; },
        });
      }
      const token = { id: ++gestureSequence };
      gesture = token;
      emit("gesture", { open: true });
      return Object.freeze({
        preview(page) {
          if (gesture === token) set({ preview: page ?? null });
        },
        commit(editValue, message, options) {
          if (!endGesture(token)) return { ok: false, reason: "gesture" };
          return commit(editValue, message, options);
        },
        cancel() {
          endGesture(token);
        },
        get open() {
          return gesture === token;
        },
      });
    }

    // ---- Controller-only surface ------------------------------------------

    function cancelGesture() {
      if (gesture) endGesture(gesture);
    }

    const host = Object.freeze({
      /**
       * Shows `document` (an editable v1/v2 diagram) for `file` with a fresh history. `pageId` and
       * `selection` keep the reader's place on a reload; `keepTool` keeps the current tool.
       */
      load(document, { file = null, pageId, selection, keepTool = false, preservePending = false, fitView } = {}) {
        cancelGesture();
        if (preservePending) pending = createPending();
        else pending.discard();
        history = m.createStudioHistory();
        const previousLayers = new Map(activeLayers);
        activeLayers.clear();
        lastPaste = null;
        const nextPage = pageId && Object.hasOwn(document.pages, pageId) ? pageId : document.pageOrder[0];
        if (keepTool && previousLayers.has(nextPage)) activeLayers.set(nextPage, previousLayers.get(nextPage));
        const fileState = m.studioFileState(file, document);
        const key = fileState?.fileId ?? fileState?.path ?? document.id;
        const remembered = views.get(key);
        set({
          open: true,
          loading: false,
          file: fileState,
          document,
          pageId: nextPage,
          selection: m.studioPruneSelection(document.pages[nextPage], selection ?? []),
          preview: null,
          history: m.studioHistoryState(history),
          view: remembered ?? DEFAULT_VIEW,
          ...(keepTool ? {} : { tool: "select", toolShape: null }),
          externalChange: null,
          activeLayer: layerFor(nextPage, document),
        });
        emit("loaded", { fitView: fitView ?? !remembered, preserveDrafts: preservePending });
        return result(true);
      },
      snapshot() {
        return {
          state, history, pending, activeLayers: new Map(activeLayers), lastPaste,
          text: studioStore.canvas?.suspendText?.(),
        };
      },
      restore(snapshot) {
        if (!snapshot) return result(false);
        switching = true;
        cancelGesture();
        history = snapshot.history;
        pending = snapshot.pending;
        activeLayers.clear();
        snapshot.activeLayers.forEach((value, key) => activeLayers.set(key, value));
        lastPaste = snapshot.lastPaste;
        set(snapshot.state);
        switching = false;
        emit("loaded", { fitView: false, preserveDrafts: true });
        if (snapshot.text) studioStore.canvas?.restoreText?.(snapshot.text);
        return result(true);
      },
      switching: () => switching,
      /** Back to Home: no document, no file, no history. */
      close() {
        cancelGesture();
        pending.discard();
        history = m.createStudioHistory();
        activeLayers.clear();
        lastPaste = null;
        set({
          open: false, loading: false, document: null, pageId: null, preview: null, selection: Object.freeze([]),
          file: null, history: m.studioHistoryState(history), externalChange: null, busy: false,
          tool: "select", toolShape: null, view: DEFAULT_VIEW, activeLayer: m.baseLayer,
          save: Object.freeze({ status: "saved", label: m.studioSaveLabel("saved"), message: m.studioSaveMessage("saved"), at: null }),
        });
        return result(true);
      },
      /** Sets controller-owned keys: `save`, `busy`, `externalChange`, `loading`. */
      patch(partial) {
        const accepted = {};
        for (const [key, value] of Object.entries(partial ?? {})) {
          if (!HOST_KEYS.has(key)) continue;
          accepted[key] = key === "save" && value ? Object.freeze({ ...value }) : value;
        }
        set(accepted);
      },
      /** Describes the open file again (after save, rename or move) without touching history. */
      setFile(file) {
        const previous = viewKey();
        set({ file: m.studioFileState(file, state.document) });
        const key = viewKey();
        if (previous && key && previous !== key && views.has(previous)) views.set(key, views.get(previous));
      },
      /** Applies operations without an undo step (title following a rename); previous steps stay valid. */
      applySilently(operations) {
        if (!state.document || !operations?.length) return result(true, { unchanged: true });
        try {
          const next = m.applyTransaction(state.document, operations).document;
          set({ document: next, file: state.file && m.studioFileState(state.file, next) });
          emit("document-change", { kind: "silent" });
          return result(true);
        } catch (error) {
          return failed(error);
        }
      },
      cancelGesture,
    });

    const studioStore = {
      getState: () => state,
      subscribe,
      on,
      emit,
      canvas: null,
      get pending() { return pending; },
      limits: m.studioLimits,
      hasOpenGesture: () => gesture !== null,
      // selection / tool / view
      setSelection, selectAll, clearSelection, selectNext,
      setTool, setToolLocked, returnToSelect,
      view, setView, setSettings, setDefaults, rememberShape,
      // editing
      commit, applyStyle, insertShape, addNode, quickConnect, connect, reconnect, setRouting, setText, fitText,
      move, resize, rotate, remove, duplicate, group, ungroup, wrapContainer, moveIntoContainer, removeFromContainer, setContainerFit,
      lock, arrange, align, distribute, tidy, cleanConnectors,
      copy, cut, paste, ink, setTitle,
      // pages and layers
      switchPage, addPage, renamePage, reorderPage, removePage, duplicatePage, layer,
      // history
      undo, redo,
      beginGesture,
      host,
    };
    return Object.seal(studioStore);
  }

  studio.createStore = createStore;
})(window);
