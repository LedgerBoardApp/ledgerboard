/**
 * LedgerBoard Diagram Studio: the inspector (`#studioInspector`).
 *
 * `LedgerBoardStudio.inspector.mount(ctx)` builds three tabs:
 * - **Format** edits the selection: a summary with Delete, the label, Style (fill, stroke, width, dash,
 *   sketch, corners, opacity, shadow), Text (family, size, bold, italic, alignment, colour), Connector
 *   (routing, arrowheads, label position), Arrange (order, align, distribute, group, lock), Geometry
 *   (X, Y, W, H, rotation) and "Connect to…". Several selected objects are edited together and values
 *   that differ show as mixed. With nothing selected it shows the page settings and the default style
 *   for new shapes.
 * - **Outline** lists the page's objects in reading order with their connections; Arrow keys move and
 *   select, Space toggles, Enter shows the object on the canvas, F2 edits its text and Delete removes it.
 * - **Layers** manages the page's layers: the active layer, rename, add, order, hide, lock, delete and
 *   "move selection to".
 *
 * Every edit goes through a store command and is one undo step. Sliders, the colour picker and arrow-key
 * scrubbing of number fields preview through a store gesture and commit once when the interaction ends.
 *
 * DOM: `.studio-insp-tab[data-tab=format|outline|layers]`, controls carry `data-control` (for example
 * `fill:light-blue`, `strokeWidth:number`, `geometry:x`, `outline:<id>`, `layer:<id>:name`).
 */
(function defineStudioInspector(root) {
  "use strict";

  const studio = root.LedgerBoardStudio ?? (root.LedgerBoardStudio = {});
  const TAB_KEY = "ledgerboard.studio.inspector.tab";
  const TABS = Object.freeze([
    { id: "format", label: "Format" },
    { id: "outline", label: "Outline" },
    { id: "layers", label: "Layers" },
  ]);
  const STATE_KEYS = Object.freeze(["open", "document", "page", "pageId", "selection", "defaults", "settings", "file", "activeLayer"]);
  // Fields that hold a document value as text, where Ctrl+Z means the document once nothing is left to apply.
  const HISTORY_FIELDS = "textarea[data-control], input[data-control]:is(:not([type]), [type='text'], [type='number'], [type='search'])";
  const mounts = new WeakMap();
  let counter = 0;

  const dom = () => studio.dom;
  const model = () => root.LedgerBoardDiagram;

  function readTab() {
    try {
      const value = root.sessionStorage?.getItem(TAB_KEY);
      return TABS.some((tab) => tab.id === value) ? value : "format";
    } catch {
      return "format";
    }
  }

  function writeTab(value) {
    try {
      root.sessionStorage?.setItem(TAB_KEY, value);
    } catch {
      // The tab is then remembered until the page reloads.
    }
  }

  function mount(ctx = {}) {
    const container = ctx.root?.querySelector?.("#studioInspector") ?? document.getElementById("studioInspector");
    if (!container || !ctx.store) return { destroy() {} };
    if (mounts.has(container)) return mounts.get(container);
    try {
      const api = createInspector(container, ctx);
      mounts.set(container, api);
      return api;
    } catch (error) {
      root.console?.error(error);
      return { destroy() {} };
    }
  }

  function createInspector(container, ctx) {
    const { el, icon, clear } = dom();
    const m = model();
    const { store } = ctx;
    const id = `studioInsp${++counter}`;
    // Shortcut names follow the platform: ⌘ and ⌫ on macOS, Ctrl and Del elsewhere.
    const mac = m.inspectorIsMac(root.navigator);
    const keys = (combo) => m.canvasComboLabel?.(combo, { mac }) ?? combo;
    const ariaKeys = (...combos) => m.inspectorAriaShortcuts(combos, { mac });
    const deleteKey = mac ? "⌫" : "Del";
    const cleanups = [];
    let tab = readTab();
    let frame = 0;
    let pending = false;
    let gesture = null;
    let renaming = null;
    let pressing = false;
    // The `data-control` that had focus when the current render started.
    let renderFocus;

    const announce = (text) => (ctx.announce ?? studio.ui?.announce)?.(text);
    const isMixed = (value) => value === m.inspectorMixed;
    const plural = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

    // ---- Skeleton -------------------------------------------------------------------------------

    const tabButtons = TABS.map((entry) => el("button", {
      type: "button", role: "tab", class: "studio-insp-tab", id: `${id}-tab-${entry.id}`, "aria-controls": `${id}-${entry.id}`,
      dataset: { tab: entry.id, control: `tab:${entry.id}` },
    }, entry.label));
    const tablist = el("div", { class: "studio-insp-tabs", role: "tablist", "aria-label": "Inspector" }, tabButtons);
    const close = el("button", {
      type: "button", class: "studio-btn studio-btn--ghost studio-btn--icon studio-insp-close", "aria-label": "Close Format",
      title: "Close Format", dataset: { testid: "inspector-close" },
      onClick: () => ctx.layout?.setInspector?.(false),
    }, icon("close", { size: 16 }));
    const panels = Object.fromEntries(TABS.map((entry) => [entry.id, el("div", {
      class: `studio-insp-panel studio-insp-panel--${entry.id} studio-scroll`, role: "tabpanel", id: `${id}-${entry.id}`,
      "aria-labelledby": `${id}-tab-${entry.id}`, dataset: { panel: entry.id },
    })]));
    const wrapper = el("div", { class: "studio-insp" }, el("div", { class: "studio-insp-header" }, tablist, close), ...Object.values(panels),
      el("span", { id: `${id}-draft-hint`, hidden: true }, "Not applied yet. Press Enter to apply it or Escape to cancel."));
    clear(container).append(wrapper);
    container.classList.add("studio-insp-host");

    function selectTab(next, { focus = false } = {}) {
      tab = next;
      writeTab(next);
      for (const button of tabButtons) {
        const active = button.dataset.tab === next;
        button.setAttribute("aria-selected", String(active));
        button.tabIndex = active ? 0 : -1;
        panels[button.dataset.tab].hidden = !active;
      }

      for (const [key, panel] of Object.entries(panels)) if (key !== next) clear(panel);
      render();
      if (focus) tabButtons.find((button) => button.dataset.tab === next)?.focus();
    }

    tablist.addEventListener("click", (event) => {
      const button = event.target.closest?.("[role='tab']");
      if (button) selectTab(button.dataset.tab);
    });
    tablist.addEventListener("keydown", (event) => {
      const index = TABS.findIndex((entry) => entry.id === tab);
      const moves = { ArrowRight: 1, ArrowLeft: -1, Home: -index, End: TABS.length - 1 - index };
      if (!(event.key in moves)) return;
      event.preventDefault();
      selectTab(TABS[(index + moves[event.key] + TABS.length) % TABS.length].id, { focus: true });
    });

    // ---- Rendering ------------------------------------------------------------------------------

    function blockedByInput() {
      const active = document.activeElement;
      return Boolean(active && container.contains(active) && active.dataset?.dirty === "true");
    }

    function schedule() {
      if (frame) return;
      frame = root.requestAnimationFrame(() => {
        frame = 0;
        render();
      });
    }

    function render() {
      if (gesture?.open || blockedByInput() || renaming || pressing) {
        pending = true;
        return;
      }
      pending = false;
      const panel = panels[tab];
      const active = document.activeElement;
      const focused = active && container.contains(active) ? active.dataset?.control : undefined;
      const caret = focused && typeof active.selectionStart === "number" ? [active.selectionStart, active.selectionEnd] : null;
      const scroll = panel.scrollTop;
      const state = store.getState();
      renderFocus = focused;
      try {
        clear(panel);
        if (tab === "format") renderFormat(panel, state);
        else if (tab === "outline") renderOutline(panel, state);
        else renderLayers(panel, state);
      } catch (error) {
        root.console?.error(error);
        clear(panel).append(emptyState("lib-error", "The inspector could not show this selection.", "Select something else to continue."));
      }
      panel.scrollTop = scroll;
      for (const group of panel.querySelectorAll("[data-roving]")) initRoving(group);
      if (focused) {
        const target = [...container.querySelectorAll("[data-control]")].find((node) => node.dataset.control === focused);
        if (target && !target.disabled) {
          target.dataset.selectOnFocus = "false";
          target.focus({ preventScroll: true });
          delete target.dataset.selectOnFocus;
          if (caret && typeof target.setSelectionRange === "function" && target.value?.length >= caret[1]) {
            try {
              target.setSelectionRange(caret[0], caret[1]);
            } catch {
              // Some input types do not support a selection range.
            }
          }
        }
      }
    }

    function flushPending() {
      if (pending) schedule();
    }

    function emptyState(glyph, title, detail) {
      return el("div", { class: "studio-insp-empty" }, icon(glyph, { size: 28 }), el("p", { class: "studio-insp-empty-title" }, title),
        detail ? el("p", { class: "studio-insp-empty-detail" }, detail) : null);
    }

    // ---- Roving focus groups ----------------------------------------------------------------------

    function rovingItems(group) {
      return [...group.querySelectorAll("[data-item]")].filter((node) => !node.disabled && !node.closest("[hidden]"));
    }

    function initRoving(group) {
      const items = rovingItems(group);
      const all = group.querySelectorAll("[data-item]");
      for (const node of all) node.tabIndex = -1;
      const current = items.find((node) => node.getAttribute("aria-pressed") === "true" || node.getAttribute("aria-checked") === "true") ?? items[0];
      if (current) current.tabIndex = 0;
    }

    function rovingKey(event) {
      const group = event.currentTarget;
      const items = rovingItems(group);
      const index = items.indexOf(event.target.closest?.("[data-item]"));
      if (index < 0) return;
      const columns = Number(group.dataset.columns) || items.length;
      const keys = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"];
      if (!keys.includes(event.key)) return;
      event.preventDefault();
      let next = m.libraryRovingIndex(index, event.key, { count: items.length, columns });
      if (columns === items.length && (event.key === "ArrowUp" || event.key === "ArrowDown")) next = index;
      for (const node of items) node.tabIndex = -1;
      items[next].tabIndex = 0;
      items[next].focus();
    }

    function roving(node, { columns, label } = {}) {
      node.dataset.roving = "true";
      if (columns) node.dataset.columns = String(columns);
      if (label) node.setAttribute("aria-label", label);
      node.addEventListener("keydown", rovingKey);
      return node;
    }

    // ---- Live edits through a store gesture -------------------------------------------------------

    function previewEdit(build) {
      const state = store.getState();
      if (!state.document) return;
      if (!gesture?.open) gesture = store.beginGesture();
      if (!gesture.open) return;
      try {
        const built = build(state.document, state.pageId);
        if (!built?.operations?.length) {
          gesture.preview(null);
          return;
        }
        gesture.preview(m.applyTransaction(state.document, built.operations).document.pages[state.pageId]);
      } catch (error) {
        root.console?.error(error);
      }
    }

    function commitEdit(build, message, direct) {
      const state = store.getState();
      if (gesture?.open) {
        const open = gesture;
        gesture = null;
        let built;
        try {
          built = build(state.document, state.pageId);
        } catch (error) {
          open.cancel();
          root.console?.error(error);
          flushPending();
          return { ok: false };
        }
        const outcome = open.commit(built, message);
        flushPending();
        return outcome;
      }
      gesture = null;
      return direct();
    }

    function cancelEdit() {
      if (gesture?.open) gesture.cancel();
      gesture = null;
      flushPending();
    }

    // ---- Drafts: typed values that are not applied yet ----------------------------------------------

    // A field's draft is registered with `store.pending`, so saving, switching diagrams, leaving the page
    // or a change on disk applies it first. It is keyed by the control and what it edits (`scope`: the
    // selected objects, the page or the default style) and outlives a redraw: the field shows it again
    // while the same thing is selected. A draft the store refuses (too long) stays until it is fixed or
    // cancelled, and keeps the diagram's unsaved state.
    const drafts = new Map();
    const NO_HANDLE = Object.freeze({ set() {}, clear() {} });
    let scope = "";

    function settleDraft(record) {
      record.handle.clear();
      if (drafts.get(record.key) === record) drafts.delete(record.key);
      record.field?.settled(record);
      flushPending();
    }

    function commitDraft(record) {
      if (drafts.get(record.key) !== record) return { ok: true, reason: "unchanged" };
      let outcome;
      try {
        outcome = record.commit(record.value);
      } catch (error) {
        root.console?.error(error);
        return { ok: false, reason: "error" };
      }
      // Only a value the user can fix in place is kept; any other refusal is explained by the store and
      // the field goes back to the applied value.
      if (outcome?.ok === false && outcome.reason === "too-long") return outcome;
      settleDraft(record);
      if (outcome?.ok === false && outcome.reason !== "unchanged") schedule();
      return outcome ?? { ok: true };
    }

    /**
     * Tracks typed input in `input` that differs from `applied`: marks the field (and `host`) as a draft,
     * describes it with `hint` while it is one, registers it as pending input named `label` and restores
     * a draft kept for the same control and scope. `commit(value)` applies a value and returns the store's
     * outcome. Returns `{commit(), revert(), discard(), dirty}`.
     */
    function trackDraft(input, { control, label, applied, commit, host = input, hint = `${id}-draft-hint`, onChange }) {
      const key = `${control}|${scope}`;
      const base = (input.getAttribute("aria-describedby") ?? "").split(/\s+/).filter((token) => token && token !== hint);
      let record = drafts.get(key) ?? null;
      const mark = (dirty) => {
        if (dirty) input.dataset.dirty = "true";
        else delete input.dataset.dirty;
        host.classList.toggle("is-draft", dirty);
        const described = dirty ? [...base, hint] : base;
        if (described.length) input.setAttribute("aria-describedby", described.join(" "));
        else input.removeAttribute("aria-describedby");
        onChange?.(dirty);
      };
      const field = {
        settled(done) {
          if (record !== done) return;
          record = null;
          if (input.isConnected) mark(false);
        },
      };
      if (record) {
        record.commit = commit;
        record.field = field;
        input.value = record.value;
        mark(true);
      }
      input.addEventListener("input", () => {
        if (input.value === applied) {
          if (record) settleDraft(record);
          else mark(false);
          return;
        }
        if (!record || drafts.get(key) !== record) {
          const created = { key, value: input.value, commit, field };
          created.handle = store.pending?.register?.({ id: `inspector:${key}`, label, flush: () => commitDraft(created) }) ?? NO_HANDLE;
          drafts.set(key, created);
          record = created;
        }
        record.value = input.value;
        record.handle.set(true);
        mark(true);
      });
      return {
        commit: () => (record ? commitDraft(record) : { ok: true, reason: "unchanged" }),
        revert() {
          input.value = applied;
          if (record) settleDraft(record);
          else mark(false);
        },
        discard() {
          if (record) settleDraft(record);
        },
        get dirty() {
          return Boolean(record);
        },
      };
    }

    /** Drops every draft without applying it: the store has discarded pending input (a load or close). */
    function forgetDrafts() {
      if (!drafts.size) return;
      const records = [...drafts.values()];
      drafts.clear();
      for (const record of records) {
        record.handle.clear();
        record.field?.settled(record);
      }
      schedule();
    }

    /**
     * Holds a name field to `limit` characters: an insertion that would pass it is refused whole (never
     * cut short), announced and explained by `note` (from `limitNote`) until the next accepted input, and
     * a counter shows near the limit.
     */
    function limitName(input, counterNode, note = null, limit = m.inspectorNameLimit) {
      input.maxLength = limit;
      if (note) input.setAttribute("aria-describedby", [input.getAttribute("aria-describedby"), note.id].filter(Boolean).join(" "));
      const measure = () => {
        if (!counterNode) return;
        const length = m.inspectorLengthState(input.value.length, limit, { warnAt: limit - 20 });
        counterNode.hidden = !length.visible;
        counterNode.textContent = length.text;
      };
      input.addEventListener("beforeinput", (event) => {
        if (!event.inputType?.startsWith("insert")) return;
        const inserted = event.data ?? event.dataTransfer?.getData("text/plain") ?? "";
        const start = input.selectionStart ?? input.value.length;
        const end = input.selectionEnd ?? start;
        if (m.inspectorInsertFits(input.value, start, end, inserted, limit)) return;
        event.preventDefault();
        if (note) note.hidden = false;
        announce(`Names can be up to ${limit} characters.`);
      });
      input.addEventListener("input", () => {
        if (note) note.hidden = true;
        measure();
      });
      measure();
      return measure;
    }

    /** The inline explanation `limitName` shows when it refuses an insertion. */
    function limitNote(noteId, limit = m.inspectorNameLimit) {
      return el("p", { id: noteId, class: "studio-limit-note", hidden: true },
        icon("lib-error", { size: 12, className: "studio-limit-note-icon" }), `Names can be up to ${limit} characters.`);
    }

    // ---- Bindings: what the style controls edit -------------------------------------------------

    function selectionBinding(state, ids) {
      const style = m.inspectorSelectionStyle(state.page, ids, state.document.version);
      const build = (patch) => (document, pageId) => m.styleEdit(document, pageId, ids, patch);
      return {
        ...style,
        version: state.document.version,
        apply(key, value) {
          const patch = m.inspectorStylePatch(key, value);
          if (!patch) return { ok: false, reason: "invalid" };
          if (key === "routing") {
            const outcome = store.setRouting(ids, value);
            if (outcome?.ok) store.setDefaults(patch);
            return outcome;
          }
          return store.applyStyle(patch, ids);
        },
        preview(key, value) {
          const patch = m.inspectorStylePatch(key, value);
          if (patch) previewEdit(build(patch));
        },
        commit(key, value) {
          const patch = m.inspectorStylePatch(key, value);
          if (!patch) {
            cancelEdit();
            return;
          }
          const outcome = commitEdit(build(patch), "Style updated.", () => store.applyStyle(patch, ids));
          if (outcome?.ok && !gesture) store.setDefaults(patch);
        },
      };
    }

    function defaultsBinding(state) {
      const version = state.document?.version ?? 2;
      const style = m.inspectorDefaultsStyle(state.defaults, version);
      const apply = (key, value) => {
        const patch = m.inspectorStylePatch(key, value);
        return patch ? store.setDefaults(patch) : { ok: false, reason: "invalid" };
      };
      return { ...style, version, apply, preview() {}, commit: apply, defaults: true };
    }

    // ---- Controls -------------------------------------------------------------------------------

    // Sections fold away from their heading; which ones are folded is remembered for the session.
    const COLLAPSED_KEY = "ledgerboard.studio.inspector.collapsed";
    const collapsed = new Set(readCollapsed());

    function readCollapsed() {
      try {
        const value = JSON.parse(root.sessionStorage?.getItem(COLLAPSED_KEY) ?? "[]");
        return Array.isArray(value) ? value.filter((entry) => typeof entry === "string") : [];
      } catch {
        return [];
      }
    }

    function section(title, ...children) {
      return foldingSection(title, null, children);
    }

    function foldingSection(title, actions, children) {
      const headingId = `${id}-s${++counter}`;
      const bodyId = `${headingId}-body`;
      const key = title.toLowerCase();
      const fixture = root.document.getElementById("diagramsView")?.dataset.fixtureInspector === "true";
      const defaultClosed = key === "arrange" && !fixture;
      const open = !collapsed.has(key) && (!defaultClosed || collapsed.has(`open:${key}`));
      const body = el("div", { class: "studio-insp-section-body", id: bodyId, hidden: open ? undefined : true }, ...children);
      const node = el("section", { class: `studio-insp-section${open ? "" : " is-collapsed"}`, "aria-labelledby": headingId });
      const toggle = el("button", {
        type: "button", class: "studio-insp-section-toggle", id: headingId, "aria-expanded": String(open), "aria-controls": bodyId,
        title: open ? `Hide ${key}` : `Show ${key}`, dataset: { control: `section:${key}` },
        onClick: () => {
          const next = toggle.getAttribute("aria-expanded") !== "true";
          if (next) {
            collapsed.delete(key);
            if (defaultClosed) collapsed.add(`open:${key}`);
          } else {
            collapsed.delete(`open:${key}`);
            collapsed.add(key);
          }
          try {
            root.sessionStorage?.setItem(COLLAPSED_KEY, JSON.stringify([...collapsed]));
          } catch {
            // Storage can be unavailable; the panel still folds for this view.
          }
          toggle.setAttribute("aria-expanded", String(next));
          toggle.title = next ? `Hide ${key}` : `Show ${key}`;
          body.hidden = !next;
          node.classList.toggle("is-collapsed", !next);
        },
      }, icon("chevron-down", { size: 14, className: "studio-insp-section-chevron" }), el("span", {}, title));
      node.append(el("div", { class: "studio-insp-section-head" },
        el("h3", { class: "studio-insp-section-title" }, toggle),
        actions ? el("div", { class: "studio-insp-section-actions" }, actions) : null), body);
      return node;
    }

    function row(label, control, { stacked = false, extra } = {}) {
      const labelId = `${id}-l${++counter}`;
      if (control.getAttribute && !control.getAttribute("aria-label") && !control.getAttribute("aria-labelledby")) {
        control.setAttribute("aria-labelledby", labelId);
      }
      return el("div", { class: `studio-insp-row${stacked ? " studio-insp-row--stacked" : ""}` },
        el("div", { class: "studio-insp-row-head" }, el("span", { class: "studio-insp-label", id: labelId }, label), extra ?? null),
        el("div", { class: "studio-insp-row-control" }, control));
    }

    function mixedChip(value) {
      return isMixed(value) ? el("span", { class: "studio-chip studio-insp-mixed", title: "The selected objects differ" }, "Mixed") : null;
    }

    function toggleButton({ control, label, glyph, text, pressed, disabled, onClick, className = "", title }) {
      return el("button", {
        type: "button", class: `studio-insp-toggle ${className}`.trim(), "aria-pressed": String(Boolean(pressed)),
        "aria-label": label, title: title ?? label, disabled: disabled ? true : undefined, dataset: { control, item: "true" },
        onClick,
      }, glyph ? icon(glyph, { size: 18 }) : null, text ? el("span", { class: "studio-insp-toggle-text" }, text) : null);
    }

    function segmented({ key, label, options, value, disabled, onPick, className = "" }) {
      const group = el("div", { class: `studio-segmented studio-insp-segmented ${className}`.trim(), role: "group" },
        options.map((option) => {
          const pressed = !isMixed(value) && option.value === value;
          const button = el("button", {
            type: "button", "aria-pressed": String(pressed), "aria-label": option.name, title: option.title ?? option.name,
            disabled: disabled ? true : undefined, dataset: { control: `${key}:${option.value}`, item: "true" },
            onClick: () => onPick(option.value),
          }, option.glyph ? icon(option.glyph, { size: 18 }) : null, option.text ? el("span", { class: "studio-insp-seg-text" }, option.text) : null);
          if (option.font) button.style.setProperty("font-family", m.fontStack(option.font));
          return button;
        }));
      return roving(group, { label });
    }

    function switchControl({ control, label, checked, disabled, onToggle }) {
      return el("button", {
        type: "button", role: "switch", class: "studio-insp-switch", "aria-checked": String(isMixed(checked) ? "mixed" : Boolean(checked)),
        "aria-label": label, disabled: disabled ? true : undefined, dataset: { control },
        onClick: () => onToggle(!(checked === true)),
      }, el("span", { class: "studio-insp-switch-thumb", "aria-hidden": "true" }));
    }

    function format(value, decimals) {
      if (typeof value !== "number" || !Number.isFinite(value)) return "";
      const scale = 10 ** decimals;
      return String(Math.round(value * scale) / scale);
    }

    /**
     * A numeric field: Enter, Tab or blur applies, Escape restores, Arrow Up/Down scrub (Shift ×10,
     * Alt ×0.1) with `preview` and commit once on key release. A typed value is a draft until applied.
     */
    function numberField({ control, label, value, unit = "", min, max, decimals = 0, step = 1, disabled, prefix, commit, preview, cancel, title }) {
      const shown = format(value, decimals);
      const input = el("input", {
        class: "studio-insp-number-input", type: "text", inputmode: "decimal", autocomplete: "off", spellcheck: "false",
        value: shown, placeholder: isMixed(value) ? "Mixed" : "", "aria-label": label, title: title ?? label,
        disabled: disabled ? true : undefined, dataset: { control },
      });
      const host = el("label", { class: `studio-insp-number${disabled ? " is-disabled" : ""}` });
      let scrubbing = null;
      let pointerFocus = false;
      const parse = () => m.inspectorParseNumber(input.value, { min, max, decimals });
      const draft = trackDraft(input, {
        control, label, applied: shown, host,
        commit: (text) => {
          const next = m.inspectorParseNumber(text, { min, max, decimals });
          if (next === null) {
            input.value = shown;
            input.setAttribute("aria-invalid", "true");
            announce(`${label}: enter a number.`);
            return { ok: true, reason: "invalid" };
          }
          input.removeAttribute("aria-invalid");
          if (next === value) {
            input.value = format(next, decimals);
            return { ok: false, reason: "unchanged" };
          }
          return commit(next) ?? { ok: true };
        },
      });
      const endScrub = () => {
        const next = scrubbing;
        scrubbing = null;
        delete input.dataset.dirty;
        if (next === value) cancel?.();
        else commit(next);
        flushPending();
      };
      input.addEventListener("input", () => input.removeAttribute("aria-invalid"));
      input.addEventListener("pointerdown", (event) => {
        pointerFocus = document.activeElement !== input;
        if (pointerFocus) {
          event.preventDefault();
          input.focus({ preventScroll: true });
          input.select();
        }
      });
      input.addEventListener("pointerup", () => {
        if (pointerFocus) input.select();
        pointerFocus = false;
      });
      input.addEventListener("focus", () => {
        if (input.dataset.selectOnFocus !== "false") input.select();
      });
      input.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          draft.commit();
          input.select();
        } else if (event.key === "Escape") {
          if (!draft.dirty && scrubbing === null) return;
          event.preventDefault();
          event.stopPropagation();
          if (scrubbing !== null) cancel?.();
          scrubbing = null;
          input.removeAttribute("aria-invalid");
          draft.revert();
          flushPending();
        } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
          const current = parse() ?? (typeof value === "number" ? value : null);
          const next = m.inspectorScrub(current ?? (isMixed(value) ? Math.max(0, min ?? 0) : null), event, { min, max, step });
          if (next === null) return;
          event.preventDefault();
          // Scrubbing previews through a gesture and commits on release; a typed draft gives way to it.
          draft.discard();
          input.value = format(next, decimals);
          input.dataset.dirty = "true";
          scrubbing = next;
          preview?.(next);
        }
      });
      input.addEventListener("keyup", (event) => {
        if ((event.key === "ArrowUp" || event.key === "ArrowDown") && scrubbing !== null) endScrub();
      });
      input.addEventListener("blur", () => {
        if (scrubbing !== null) endScrub();
        else draft.commit();
      });
      host.append(...[prefix ? el("span", { class: "studio-insp-number-prefix", "aria-hidden": "true" }, prefix) : null, input,
        unit ? el("span", { class: "studio-insp-number-unit", "aria-hidden": "true" }, unit) : null].filter(Boolean));
      return host;
    }
    /** A range slider with a number field; dragging previews and releasing commits one step. */
    function sliderField({ key, label, value, min, max, scale = 1, unit = "", disabled, binding }) {
      const shown = isMixed(value) ? null : Math.round(value * scale);
      const slider = el("input", {
        type: "range", class: "studio-insp-slider", min: String(min * scale), max: String(max * scale), step: "1",
        value: String(shown ?? Math.round(((min + max) / 2) * scale)), "aria-label": label, disabled: disabled ? true : undefined,
        "aria-valuetext": shown === null ? "Mixed" : `${shown}${unit}`, dataset: { control: `${key}:slider` },
      });
      if (shown === null) slider.classList.add("is-mixed");
      const fill = () => slider.style.setProperty("--fill", `${((Number(slider.value) - min * scale) / ((max - min) * scale)) * 100}%`);
      fill();
      slider.addEventListener("input", () => {
        fill();
        slider.setAttribute("aria-valuetext", `${slider.value}${unit}`);
        const number = slider.closest(".studio-insp-slider-row")?.querySelector(".studio-insp-number-input");
        if (number) number.value = slider.value;
        binding.preview(key, Number(slider.value) / scale);
      });
      slider.addEventListener("change", () => binding.commit(key, Number(slider.value) / scale));
      const number = numberField({
        control: `${key}:number`, label, value: shown === null ? m.inspectorMixed : shown, unit, min: min * scale, max: max * scale,
        disabled, commit: (next) => binding.apply(key, next / scale),
        preview: (next) => binding.preview(key, next / scale),
        cancel: cancelEdit,
      });
      return el("div", { class: "studio-insp-slider-row" }, slider, number);
    }

    // ---- Colours ------------------------------------------------------------------------------------

    function swatch({ key, entry, value, disabled, binding }) {
      const pressed = !isMixed(value) && value === entry.value;
      const button = el("button", {
        type: "button", class: `studio-insp-swatch studio-insp-swatch--${entry.kind}`, "aria-pressed": String(pressed),
        "aria-label": entry.name, title: entry.name, disabled: disabled ? true : undefined,
        dataset: { control: `${key}:${entry.id}`, item: "true" },
        onClick: () => binding.apply(key, entry.value),
      }, el("span", { class: "studio-insp-swatch-chip", "aria-hidden": "true" }),
      pressed ? icon("check", { size: 14, className: "studio-insp-swatch-check" }) : null);
      if (entry.hex) {
        button.style.setProperty("--swatch", entry.hex);
        button.style.setProperty("--swatch-ink", m.inspectorInkOn(entry.hex));
      }
      return button;
    }

    function swatchRows(key) {
      const { strong, soft } = m.inspectorPalette;
      const colour = (item) => ({ id: item.id, name: item.name, value: item.hex, hex: item.hex, kind: "colour" });
      const fallback = { id: "default", name: "Default colour", value: null, kind: "default" };
      const none = { id: "none", name: "No colour", value: "none", kind: "none" };
      if (key === "fill") return [[fallback, ...soft.map(colour)], [none, ...strong.map(colour)]];
      if (key === "stroke") return [[fallback, ...strong.map(colour)], [none, ...soft.map(colour)]];
      return [[fallback, ...strong.map(colour)]];
    }

    function colourField(binding, key, label) {
      const value = binding.values[key];
      const disabled = binding.disabled;
      const rows = swatchRows(key);
      const known = new Set(rows.flat().map((entry) => entry.value));
      const custom = typeof value === "string" && value.startsWith("#") && !known.has(value);
      const grid = roving(el("div", { class: "studio-insp-swatches", role: "group" },
        rows.flat().map((entry) => swatch({ key, entry, value, disabled, binding }))), { columns: 10, label });
      const hex = typeof value === "string" && value.startsWith("#") ? value : "";
      const picker = el("input", {
        type: "color", class: `studio-insp-picker${custom ? " is-custom" : ""}`, value: hex || "#1c7ed6",
        "aria-label": `${label}: custom colour`, title: "Custom colour", disabled: disabled ? true : undefined,
        dataset: { control: `${key}:picker` },
      });
      picker.addEventListener("input", () => binding.preview(key, picker.value));
      picker.addEventListener("change", () => binding.commit(key, picker.value));
      const hexInput = el("input", {
        type: "text", class: "studio-insp-hex", value: hex.replace(/^#/, ""), maxlength: "7", spellcheck: "false", autocomplete: "off",
        placeholder: isMixed(value) ? "Mixed" : value === "none" ? "None" : value === null ? "Default" : "", "aria-label": `${label}: hex colour`,
        disabled: disabled ? true : undefined, dataset: { control: `${key}:hex` },
      });
      const hexWrap = el("label", { class: "studio-insp-hex-wrap" }, el("span", { class: "studio-insp-hex-hash", "aria-hidden": "true" }, "#"), hexInput);
      const shownHex = hex.replace(/^#/, "");
      const draft = trackDraft(hexInput, {
        control: `${key}:hex`, label: `${label}: hex colour`, applied: shownHex, host: hexWrap,
        commit: (text) => {
          const colour = m.inspectorParseColour(text);
          if (!colour) {
            hexInput.value = shownHex;
            if (hexInput.value || hexInput.placeholder) hexInput.setAttribute("aria-invalid", "true");
            announce(`${label}: enter a hex colour such as 1c7ed6.`);
            return { ok: true, reason: "invalid" };
          }
          hexInput.removeAttribute("aria-invalid");
          if (colour === value) return { ok: false, reason: "unchanged" };
          return binding.apply(key, colour) ?? { ok: true };
        },
      });
      hexInput.addEventListener("input", () => hexInput.removeAttribute("aria-invalid"));
      hexInput.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          draft.commit();
        } else if (event.key === "Escape" && draft.dirty) {
          event.preventDefault();
          event.stopPropagation();
          hexInput.removeAttribute("aria-invalid");
          draft.revert();
        }
      });
      hexInput.addEventListener("blur", () => draft.commit());
      const customRow = el("div", { class: "studio-insp-custom" },
        el("span", { class: `studio-insp-picker-wrap${custom ? " is-custom" : ""}` }, picker), hexWrap);
      // The custom colour sits beside the label, so each colour is a heading and its swatches.
      return row(label, el("div", { class: "studio-insp-colour" }, grid), { stacked: true, extra: [mixedChip(value), customRow] });
    }

    // ---- Format: style, text, connector ----------------------------------------------------------

    function styleSection(binding) {
      const { keys, values } = binding;
      const disabled = binding.disabled;
      const parts = [];
      if (keys.has("fill")) parts.push(colourField(binding, "fill", "Fill"));
      if (keys.has("stroke")) parts.push(colourField(binding, "stroke", "Stroke"));
      if (keys.has("strokeWidth")) {
        const widths = m.inspectorStrokeWidths.map((entry) => ({ value: entry.value, name: `${entry.name} (${entry.value} px)`, glyph: `fmt-width-${entry.value}` }));
        parts.push(row("Width", el("div", { class: "studio-insp-inline" },
          segmented({ key: "strokeWidth", label: "Stroke width", options: widths, value: values.strokeWidth, disabled, onPick: (next) => binding.apply("strokeWidth", next) }),
          numberField({
            control: "strokeWidth:number", label: "Stroke width in pixels", value: values.strokeWidth, unit: "px", min: 0, max: 100, decimals: 1,
            disabled, commit: (next) => binding.apply("strokeWidth", next), preview: (next) => binding.preview("strokeWidth", next), cancel: cancelEdit,
          })), { extra: mixedChip(values.strokeWidth) }));
      }
      const lines = [];
      if (keys.has("dash")) {
        const dashes = m.inspectorDashes.map((entry) => ({ value: entry.id, name: entry.name, glyph: `fmt-dash-${entry.id}` }));
        lines.push(segmented({ key: "dash", label: "Line style", options: dashes, value: values.dash, disabled, onPick: (next) => binding.apply("dash", next) }));
      }
      if (keys.has("roughness")) {
        const levels = m.inspectorSketchLevels.map((entry) => ({ value: entry.value, name: entry.name, glyph: `fmt-sketch-${entry.value}` }));
        lines.push(segmented({ key: "roughness", label: "Sketch level", options: levels, value: values.roughness, disabled, onPick: (next) => binding.apply("roughness", next) }));
      }
      if (lines.length) {
        parts.push(row("Line", el("div", { class: "studio-insp-inline studio-insp-inline--wrap" }, lines),
          { extra: mixedChip(isMixed(values.dash) ? values.dash : values.roughness) }));
      }
      if (keys.has("cornerRadius")) {
        const radius = values.cornerRadius;
        const corners = [
          { value: "sharp", name: "Sharp corners", glyph: "fmt-corner-sharp" },
          { value: "round", name: "Rounded corners", glyph: "fmt-corner-round" },
        ];
        const current = isMixed(radius) ? radius : radius > 0 ? "round" : "sharp";
        parts.push(row("Corners", el("div", { class: "studio-insp-inline" },
          segmented({ key: "corners", label: "Corners", options: corners, value: current, disabled, onPick: (next) => binding.apply("cornerRadius", next === "sharp" ? 0 : 12) }),
          numberField({
            control: "cornerRadius:number", label: "Corner radius", value: radius, unit: "px", min: 0, max: 500, decimals: 1, disabled,
            commit: (next) => binding.apply("cornerRadius", next), preview: (next) => binding.preview("cornerRadius", next), cancel: cancelEdit,
          })), { extra: mixedChip(radius) }));
      }
      if (keys.has("opacity")) {
        parts.push(row("Opacity", sliderField({ key: "opacity", label: "Opacity", value: values.opacity, min: 0, max: 1, scale: 100, unit: "%", disabled, binding }),
          { extra: mixedChip(values.opacity) }));
      }
      if (keys.has("shadow")) {
        parts.push(row("Shadow", switchControl({
          control: "shadow:switch", label: "Shadow", checked: values.shadow, disabled, onToggle: (next) => binding.apply("shadow", next),
        })));
      }
      return parts.length ? section("Style", ...parts) : null;
    }

    function textSection(binding) {
      const { keys, values } = binding;
      if (!keys.has("fontSize")) return null;
      const disabled = binding.disabled;
      const parts = [];
      const emphasis = [];
      if (keys.has("fontWeight")) {
        emphasis.push(toggleButton({
          control: "fontWeight:toggle", label: "Bold", glyph: "fmt-bold", pressed: values.fontWeight === "bold", disabled,
          onClick: () => binding.apply("fontWeight", values.fontWeight === "bold" ? "normal" : "bold"), title: "Bold",
        }));
      }
      if (keys.has("fontStyle")) {
        emphasis.push(toggleButton({
          control: "fontStyle:toggle", label: "Italic", glyph: "fmt-italic", pressed: values.fontStyle === "italic", disabled,
          onClick: () => binding.apply("fontStyle", values.fontStyle === "italic" ? "normal" : "italic"), title: "Italic",
        }));
      }
      const emphasisGroup = emphasis.length ? roving(el("div", { class: "studio-segmented studio-insp-segmented", role: "group" }, emphasis), { label: "Emphasis" }) : null;
      if (keys.has("fontFamily")) {
        parts.push(row("Font", el("div", { class: "studio-insp-inline" }, fontButton(binding), emphasisGroup), { extra: mixedChip(values.fontFamily) }));
      } else if (emphasisGroup) {
        parts.push(row("Style", emphasisGroup));
      }
      const sizes = m.inspectorFontSizes.map((entry) => ({ value: entry.value, name: `${entry.name} (${entry.value} px)`, text: entry.label }));
      parts.push(row("Size", el("div", { class: "studio-insp-inline" },
        segmented({ key: "fontSize", label: "Text size", options: sizes, value: values.fontSize, disabled, onPick: (next) => binding.apply("fontSize", next) }),
        numberField({
          control: "fontSize:number", label: "Text size in pixels", value: values.fontSize, unit: "px", min: 1, max: 200, decimals: 1, disabled,
          commit: (next) => binding.apply("fontSize", next), preview: (next) => binding.preview("fontSize", next), cancel: cancelEdit,
        })), { extra: mixedChip(values.fontSize) }));
      const aligns = [];
      if (keys.has("textAlign")) {
        const options = m.inspectorTextAligns.map((entry) => ({ value: entry.id, name: `Align ${entry.name.toLowerCase()}`, glyph: `fmt-text-${entry.id}` }));
        aligns.push(segmented({ key: "textAlign", label: "Horizontal alignment", options, value: values.textAlign, disabled, onPick: (next) => binding.apply("textAlign", next) }));
      }
      if (keys.has("verticalAlign")) {
        const options = m.inspectorVerticalAligns.map((entry) => ({ value: entry.id, name: `Align ${entry.name.toLowerCase()}`, glyph: `fmt-valign-${entry.id}` }));
        aligns.push(segmented({ key: "verticalAlign", label: "Vertical alignment", options, value: values.verticalAlign, disabled, onPick: (next) => binding.apply("verticalAlign", next) }));
      }
      if (aligns.length) {
        parts.push(row("Align", el("div", { class: "studio-insp-inline studio-insp-inline--wrap" }, aligns),
          { extra: mixedChip(isMixed(values.textAlign) ? values.textAlign : values.verticalAlign) }));
      }
      if (keys.has("textColor")) parts.push(colourField(binding, "textColor", "Text colour"));
      return foldingSection("Text", fitButton(binding), parts);
    }

    /** The font family as a compact menu: each family is shown by name, in its own typeface, and previews on the canvas. */
    function fontButton(binding) {
      const value = binding.values.fontFamily;
      const entry = isMixed(value) ? null : m.inspectorFontFamilies.find((font) => font.id === value) ?? m.inspectorFontFamilies[0];
      const name = entry?.name ?? "Mixed";
      const button = el("button", {
        type: "button", class: "studio-insp-font-button", "aria-haspopup": "dialog", "aria-expanded": "false",
        "aria-label": `Font: ${name}`, title: `Font: ${name}`, disabled: binding.disabled ? true : undefined, dataset: { control: "fontFamily:button" },
      }, el("span", { class: "studio-insp-font-name" }, name), icon("chevron-down", { size: 12, className: "studio-insp-caret" }));
      if (entry) button.querySelector(".studio-insp-font-name").style.setProperty("font-family", m.fontStack(entry.id));
      button.addEventListener("click", () => fontPicker(button, binding));
      return button;
    }

    function fontPicker(anchor, binding) {
      const value = binding.values.fontFamily;
      let chosen = null;
      let previewing = null;
      let ready = false;
      let handle;
      const preview = (font) => {
        if (!ready || font === previewing) return;
        previewing = font;
        binding.preview("fontFamily", font);
      };
      const buttons = m.inspectorFontFamilies.map((entry) => {
        const option = el("button", {
          type: "button", class: "studio-insp-font-option", "aria-pressed": String(value === entry.id), "aria-label": `${entry.name} font`,
          dataset: { item: "true", value: entry.id },
          onClick: () => {
            chosen = entry.id;
            handle?.close();
            // A previewed choice is committed through its gesture, so it is still one undo step.
            if (previewing !== null) binding.commit("fontFamily", entry.id);
            else binding.apply("fontFamily", entry.id);
          },
        }, el("span", { class: "studio-insp-font-option-name" }, entry.name), el("span", { class: "studio-insp-font-option-sample", "aria-hidden": "true" }, "Aa"),
        value === entry.id ? icon("check", { size: 14, className: "studio-insp-font-check" }) : null);
        option.style.setProperty("font-family", m.fontStack(entry.id));
        option.addEventListener("focus", () => preview(entry.id));
        option.addEventListener("pointerenter", () => preview(entry.id));
        return option;
      });
      const list = roving(el("div", { class: "studio-insp-font-list", role: "group" }, buttons), { columns: 1, label: "Font" });
      initRoving(list);
      handle = studio.ui.popover(el("div", { class: "studio-insp-font-pop" }, list), {
        anchor, label: "Font", className: "studio-insp-popover", returnFocus: anchor,
        // Closing without a choice puts the previewed text back as it was.
        onClose: () => {
          if (previewing !== null && chosen === null) cancelEdit();
        },
      });
      anchor.setAttribute("aria-expanded", "true");
      (buttons.find((option) => option.getAttribute("aria-pressed") === "true") ?? buttons[0]).focus();
      ready = true;
    }

    /** "Fit to text" for a selection with labelled shapes: sizes them to their text as one undo step. */
    function fitButton(binding) {
      if (!binding.ids || typeof store.fitText !== "function") return null;
      const page = store.getState().page;
      const fits = [...m.expandGroups(page, binding.ids)].some((objectId) => {
        const object = page.objects[objectId];
        return m.isNode(object) && object.kind !== "text" && typeof object.text === "string" && object.text.length > 0;
      });
      if (!fits) return null;
      return el("button", {
        type: "button", class: "studio-btn studio-btn--ghost studio-btn--small studio-insp-fit", "aria-label": "Fit to text",
        title: "Size the shape to fit its text", disabled: binding.disabled ? true : undefined, dataset: { control: "text:fit" },
        onClick: () => {
          const outcome = store.fitText(binding.ids);
          if (outcome?.ok && outcome.unchanged) announce("The text already fits.");
        },
      }, icon("fmt-fit-text", { size: 14 }), "Fit");
    }

    function arrowPicker(anchor, binding, key) {
      const side = key === "arrowStart" ? "start" : "end";
      const value = binding.values[key];
      let handle;
      const buttons = m.inspectorArrowheads.map((entry) => el("button", {
        type: "button", class: "studio-insp-arrow-option", "aria-pressed": String(value === entry.id), "aria-label": entry.name, title: entry.name,
        dataset: { item: "true", value: entry.id },
        onClick: () => {
          handle?.close();
          binding.apply(key, entry.id);
        },
      }, icon(`fmt-arrow-${side}-${entry.id}`, { size: 24 })));
      const grid = roving(el("div", { class: "studio-insp-arrow-grid", role: "group" }, buttons), { columns: 5, label: `${side === "start" ? "Start" : "End"} arrowhead` });
      initRoving(grid);
      handle = studio.ui.popover(el("div", { class: "studio-insp-arrow-pop" },
        el("p", { class: "studio-section-title" }, side === "start" ? "Start arrowhead" : "End arrowhead"), grid),
      { anchor, label: side === "start" ? "Start arrowhead" : "End arrowhead", className: "studio-insp-popover", returnFocus: anchor });
      (buttons.find((button) => button.getAttribute("aria-pressed") === "true") ?? buttons[0]).focus();
    }

    function arrowButton(binding, key) {
      const side = key === "arrowStart" ? "start" : "end";
      const value = binding.values[key];
      const name = isMixed(value) ? "Mixed" : m.inspectorArrowheads.find((entry) => entry.id === value)?.name ?? "None";
      const button = el("button", {
        type: "button", class: "studio-insp-arrow-button", "aria-haspopup": "dialog", "aria-expanded": "false",
        "aria-label": `${side === "start" ? "Start" : "End"} arrowhead: ${name}`, title: `${side === "start" ? "Start" : "End"} arrowhead: ${name}`,
        disabled: binding.disabled ? true : undefined, dataset: { control: `${key}:button` },
      }, isMixed(value) ? el("span", { class: "studio-insp-arrow-mixed" }, "Mixed") : icon(`fmt-arrow-${side}-${value}`, { size: 24 }),
      icon("chevron-down", { size: 12, className: "studio-insp-caret" }));
      button.addEventListener("click", () => arrowPicker(button, binding, key));
      return button;
    }

    function connectorSection(binding) {
      const { keys, values } = binding;
      if (!keys.has("arrowEnd") && !keys.has("routing")) return null;
      const disabled = binding.disabled;
      const parts = [];
      if (keys.has("routing")) {
        const routes = m.inspectorRoutings.map((entry) => ({ value: entry.id, name: entry.name, glyph: `fmt-route-${entry.id}` }));
        parts.push(row("Routing", segmented({ key: "routing", label: "Routing", options: routes, value: values.routing, disabled, onPick: (next) => binding.apply("routing", next) }),
          { extra: mixedChip(values.routing) }));
      }
      if (keys.has("arrowStart") && keys.has("arrowEnd")) {
        const swap = el("button", {
          type: "button", class: "studio-btn studio-btn--ghost studio-btn--icon studio-btn--small studio-insp-swap", "aria-label": "Swap arrowheads",
          title: "Swap arrowheads", disabled: disabled || isMixed(values.arrowStart) || isMixed(values.arrowEnd) ? true : undefined,
          dataset: { control: "arrows:swap" },
          onClick: () => {
            if (binding.defaults) {
              store.setDefaults({ arrowStart: values.arrowEnd, arrowEnd: values.arrowStart });
              return;
            }
            store.applyStyle({ arrowStart: values.arrowEnd, arrowEnd: values.arrowStart }, binding.ids);
          },
        }, icon("fmt-swap", { size: 16 }));
        parts.push(row("Arrows", el("div", { class: "studio-insp-arrows" }, arrowButton(binding, "arrowStart"), swap, arrowButton(binding, "arrowEnd"))));
      }
      if (keys.has("labelPosition") && !binding.defaults) {
        parts.push(row("Label at", sliderField({ key: "labelPosition", label: "Label position along the connector", value: values.labelPosition, min: 0, max: 1, scale: 100, unit: "%", disabled, binding }),
          { extra: mixedChip(values.labelPosition) }));
      }
      return section("Connector", ...parts);
    }

    // ---- Format: selection, arrange, geometry ----------------------------------------------------

    const KIND_GLYPHS = Object.freeze({
      group: "fmt-kind-group", text: "fmt-kind-text", ink: "fmt-kind-ink", ellipse: "fmt-kind-ellipse",
      diamond: "fmt-kind-diamond", line: "fmt-kind-line", image: "fmt-kind-image",
    });

    function kindGlyph(object) {
      if (!object) return "fmt-kind-shape";
      if (KIND_GLYPHS[object.kind]) return KIND_GLYPHS[object.kind];
      if (m.isConnector(object)) return "fmt-kind-connector";
      return "fmt-kind-shape";
    }

    function summarySection(state, ids, readOnly, arrange) {
      const summary = m.inspectorSummary(state.page, ids);
      const single = ids.length === 1 ? state.page.objects[ids[0]] : null;
      const glyph = single ? kindGlyph(single) : "fmt-layers";
      const frozen = arrange.locked === true || arrange.layerLocked;
      const head = el("div", { class: "studio-insp-summary" },
        el("span", { class: "studio-insp-summary-icon", "aria-hidden": "true" }, icon(glyph, { size: 18 })),
        el("div", { class: "studio-insp-summary-text" },
          el("p", { class: "studio-insp-summary-title" }, summary.title),
          summary.detail ? el("p", { class: "studio-insp-summary-detail", title: summary.detail }, summary.detail) : null),
        arrange.locked === true ? el("span", { class: "studio-chip studio-insp-locked" }, icon("fmt-lock", { size: 12 }), "Locked")
          : arrange.layerLocked ? el("span", { class: "studio-chip studio-insp-locked", title: "Unlock its layer in the Layers tab to edit it" },
            icon("fmt-lock", { size: 12 }), "Layer locked") : null,
        el("div", { class: "studio-insp-summary-actions" },
          el("button", {
            type: "button", class: "studio-btn studio-btn--ghost studio-btn--icon studio-btn--small", "aria-label": "Duplicate", title: `Duplicate (${keys("mod+d")})`,
            disabled: readOnly ? true : undefined, dataset: { control: "selection:duplicate" }, onClick: () => store.duplicate(),
          }, icon("fmt-duplicate", { size: 16 })),
          el("button", {
            type: "button", class: "studio-btn studio-btn--ghost studio-btn--icon studio-btn--small studio-insp-delete",
            "aria-label": `Delete ${summary.count === 1 ? summary.title.toLowerCase() : summary.title}`, title: `Delete (${deleteKey})`,
            disabled: readOnly || frozen ? true : undefined, dataset: { control: "selection:delete" },
            onClick: () => {
              store.remove();
              store.emit?.("focus-canvas");
            },
          }, icon("fmt-trash", { size: 16 }))));
      const parts = [head];
      const frame = single && m.containerFrame(state.page, ids[0]);
      if (frame) parts.push(labelField(ids[0], state.page.objects[frame], readOnly || frozen, frame));
      else if (single && (m.isNode(single) || m.isConnector(single))) parts.push(labelField(ids[0], single, readOnly || frozen));
      return el("section", { class: "studio-insp-section studio-insp-section--summary", "aria-label": "Selection" }, ...parts);
    }

    /**
     * The selected object's text. Typing makes a draft; Enter (or Tab, or leaving the field) applies it as
     * one undo step, Shift+Enter starts a new line and Escape cancels it. Text over the store's limit is
     * never cut short: the counter shows how far over it is and the draft stays until it is shortened.
     */
    function labelField(objectId, object, disabled, frame) {
      const original = object.text ?? "";
      const pageId = store.getState().pageId;
      const limit = store.limits?.text ?? m.studioLimits?.text ?? 4096;
      const counterText = el("span", {});
      const counterNode = el("p", { id: `${id}-label-count`, class: "studio-insp-counter studio-insp-label-counter" },
        icon("lib-error", { size: 12, className: "studio-insp-counter-icon" }), counterText);
      const area = el("textarea", {
        class: "studio-input studio-insp-label-input", rows: "2", spellcheck: "true", placeholder: m.isConnector(object) ? "Add a label" : "Add text",
        "aria-label": m.isConnector(object) ? "Connector label" : "Text", disabled: disabled ? true : undefined,
        "aria-describedby": counterNode.id, "aria-keyshortcuts": "Enter Shift+Enter Escape", dataset: { control: `label:${objectId}` },
      });
      area.value = original;
      // The foot keeps one fixed line whether or not the field has focus, so leaving the field never moves
      // the controls below it; the counter takes its own line only once the text nears the limit.
      const box = el("div", { class: "studio-insp-label-field" }, area, counterNode,
        el("div", { class: "studio-insp-label-foot" },
          el("span", { class: "studio-insp-draft-status" }, el("span", { class: "studio-insp-draft-dot", "aria-hidden": "true" }), "Not applied"),
          el("span", { class: "studio-insp-label-hint", "aria-hidden": "true" }, `Enter applies · ${keys("shift+Enter")} new line · Esc cancels`)));
      let over = false;
      const measure = (quiet) => {
        const length = m.inspectorLengthState(area.value.length, limit, { warnAt: Math.min(3900, limit - 1) });
        counterNode.hidden = !length.visible;
        counterText.textContent = length.visible ? length.text : "";
        counterNode.classList.toggle("is-over", length.over);
        if (length.over) area.setAttribute("aria-invalid", "true");
        else area.removeAttribute("aria-invalid");
        if (length.over && !over && !quiet) {
          announce(`The text is ${length.excess.toLocaleString("en-US")} ${length.excess === 1 ? "character" : "characters"} over the ${limit.toLocaleString("en-US")} limit. Shorten it to apply it.`);
        }
        over = length.over;
      };
      const draft = trackDraft(area, {
        control: `label:${objectId}`, label: m.isConnector(object) ? "Connector label" : "Text", applied: original, host: box,
        commit: (value) => {
          const current = store.getState();
          const live = current.document?.pages?.[pageId]?.objects?.[frame ?? objectId];
          if (!live) {
            announce("The text was not applied because its object no longer exists.");
            return { ok: true, reason: "gone" };
          }
          if ((live.text ?? "") === value) return { ok: false, reason: "unchanged" };
          if (current.pageId === pageId) return store.setText(objectId, value);
          if (value.length > limit) return { ok: false, reason: "too-long" };
          return store.commit(m.setTextEdit(current.document, pageId, objectId, value, { fit: true }));
        },
      });
      area.addEventListener("input", () => measure(false));
      measure(true);
      area.addEventListener("keydown", (event) => {
        if (event.key === "Enter" && !event.shiftKey && !event.altKey && !event.isComposing) {
          event.preventDefault();
          draft.commit();
        } else if (event.key === "Escape" && draft.dirty) {
          event.preventDefault();
          event.stopPropagation();
          draft.revert();
          measure(true);
        }
      });
      area.addEventListener("blur", () => draft.commit());
      return box;
    }
    function iconRow(label, buttons) {
      return roving(el("div", { class: "studio-insp-icons", role: "group" }, buttons), { label });
    }

    function actionButton({ control, label, glyph, disabled, onClick, pressed, title }) {
      return el("button", {
        type: "button", class: "studio-insp-icon-button", "aria-label": label, title: title ?? label, disabled: disabled ? true : undefined,
        "aria-pressed": pressed === undefined ? undefined : String(pressed),
        dataset: { control, item: "true" }, onClick,
      }, icon(glyph, { size: 18 }));
    }

    function tidyControls(readOnly) {
      const settings = store.getState().settings ?? {};
      const tidy = actionButton({ control: "arrange:tidy", label: "Tidy up", title: `Tidy up (${keys("mod+alt+t")})`,
        glyph: "canvas-tidy", disabled: readOnly, onClick: () => store.tidy() });
      const clean = actionButton({ control: "arrange:clean-connectors", label: "Clean up connectors", title: `Clean up connectors (${keys("mod+alt+e")})`,
        glyph: "canvas-clean", disabled: readOnly, onClick: () => store.cleanConnectors() });
      const facing = el("label", { class: "studio-insp-check" },
        el("input", { type: "checkbox", "aria-label": "Use facing ports", checked: settings.facingPorts === true,
          disabled: readOnly ? true : undefined, dataset: { control: "arrange:facing-ports" },
          onChange: (event) => store.setSettings({ facingPorts: event.target.checked }) }),
        "Use facing ports");
      return [row("Tidy", iconRow("Tidy and clean", [tidy, clean])), row("Connectors", facing)];
    }

    function arrangeSection(arrange, readOnly) {
      const locked = arrange.locked === true;
      const frozen = locked || arrange.layerLocked;
      const orderButtons = [
        ["front", `Bring to front (${keys("mod+shift+]")})`, "fmt-order-front"],
        ["forward", `Bring forward (${keys("mod+]")})`, "fmt-order-forward"],
        ["backward", `Send backward (${keys("mod+[")})`, "fmt-order-backward"],
        ["back", `Send to back (${keys("mod+shift+[")})`, "fmt-order-back"],
      ].map(([action, label, glyph]) => actionButton({ control: `arrange:${action}`, label, glyph, disabled: readOnly || frozen, onClick: () => store.arrange(action) }));
      const layout = actionButton({ control: "arrange:layout", label: `Auto layout… (${keys("mod+alt+l")})`, glyph: "canvas-layout",
        disabled: readOnly, onClick: () => store.emit?.("auto-layout") });
      const parts = [row("Order", iconRow("Order", orderButtons)), row("Layout", layout)];
      parts.push(...tidyControls(readOnly));
      if (arrange.canAlign) {
        const aligns = [
          ["left", "Align left", "fmt-align-left"], ["center", "Align centre", "fmt-align-center"], ["right", "Align right", "fmt-align-right"],
          ["top", "Align top", "fmt-align-top"], ["middle", "Align middle", "fmt-align-middle"], ["bottom", "Align bottom", "fmt-align-bottom"],
        ].map(([mode, label, glyph]) => actionButton({ control: `align:${mode}`, label, glyph, disabled: readOnly || frozen, onClick: () => store.align(mode) }));
        const distribute = [
          ["x", "Distribute horizontally", "fmt-distribute-x"], ["y", "Distribute vertically", "fmt-distribute-y"],
        ].map(([axis, label, glyph]) => actionButton({
          control: `distribute:${axis}`, label: arrange.canDistribute ? label : `${label} (select three or more)`, glyph,
          disabled: readOnly || frozen || !arrange.canDistribute, onClick: () => store.distribute(axis),
        }));
        parts.push(row("Align", iconRow("Align", [...aligns, el("span", { class: "studio-insp-divider", "aria-hidden": "true" }), ...distribute]), { stacked: true }));
      }
      const groupButtons = [
        actionButton({ control: "arrange:group", label: `Group (${keys("mod+g")})`, glyph: "fmt-group", disabled: readOnly || arrange.layerLocked || !arrange.canGroup, onClick: () => store.group() }),
        actionButton({ control: "arrange:ungroup", label: `Ungroup (${keys("mod+shift+g")})`, glyph: "fmt-ungroup", disabled: readOnly || arrange.layerLocked || !arrange.canUngroup, onClick: () => store.ungroup() }),
        actionButton({
          control: "arrange:lock", label: `${locked ? "Unlock" : "Lock"} (${keys("mod+shift+l")})`, glyph: locked ? "fmt-lock" : "fmt-unlock",
          disabled: readOnly, pressed: locked, onClick: () => store.lock(!locked),
        }),
      ];
      parts.push(row("Group", iconRow("Group and lock", groupButtons)));
      const state = store.getState();
      const ids = state.selection ?? [];
      const single = ids.length === 1 ? state.page.objects[ids[0]] : null;
      const inContainer = ids.some((id) => m.containerOf(state.page.objects[m.parentGroups(state.page).get(id)]));
      const targets = m.containerTargets(state.page, ids);
      const wrap = actionButton({ control: "arrange:wrap", label: `Wrap in container (${keys("mod+alt+g")})`, glyph: "fmt-group",
        disabled: readOnly || frozen, onClick: () => store.wrapContainer() });
      const move = actionButton({ control: "arrange:move-container", label: `Move into container (${keys("mod+alt+m")})`, glyph: "fmt-group",
        disabled: readOnly || frozen || !targets.length, onClick: () => studio.ui.menu(targets.map((target) => ({
          label: target.label, onSelect: () => store.moveIntoContainer(target.id),
        })), { anchor: move, label: "Move into container", returnFocus: move }) });
      move.setAttribute("aria-haspopup", "menu");
      const remove = actionButton({ control: "arrange:remove-container", label: `Remove from container (${keys("mod+alt+u")})`, glyph: "fmt-ungroup",
        disabled: readOnly || frozen || !inContainer, onClick: () => store.removeFromContainer() });
      const fit = m.containerOf(single) ? actionButton({ control: "arrange:fit-container", label: "Fit to contents", glyph: "fmt-fit-text",
        disabled: readOnly || frozen, pressed: m.containerFits(single), onClick: () => store.setContainerFit(ids[0], !m.containerFits(single)) }) : null;
      parts.push(row("Containers", iconRow("Containers", [wrap, move, remove, fit].filter(Boolean))));
      return section("Arrange", ...parts);
    }

    function geometryEdit(ids, change) {
      return (document, pageId) => {
        if (change.command === "move") return m.moveEdit(document, pageId, ids, change.dx, change.dy);
        if (change.command === "resize") return m.resizeEdit(document, pageId, ids, change.box, change.from ? { from: change.from } : undefined);
        return m.rotateEdit(document, pageId, ids, change.degrees, { relative: false });
      };
    }

    function applyGeometry(ids, change) {
      if (change.command === "move") return store.move(change.dx, change.dy, ids);
      if (change.command === "resize") return store.resize(ids, change.box, change.from ? { from: change.from } : undefined);
      return store.rotate(change.degrees, ids);
    }

    function geometrySection(state, ids, disabled) {
      const geometry = m.inspectorGeometry(state.page, ids);
      if (!geometry) return null;
      const field = (key, prefix, label, { min = -100000, max = 100000, unit = "" } = {}) => numberField({
        control: `geometry:${key}`, label, prefix, value: geometry[key], unit, min, max, decimals: 2, disabled,
        commit: (next) => {
          const change = m.inspectorGeometryChange(geometry, key, next);
          if (!change) {
            cancelEdit();
            schedule();
            return { ok: true, reason: "unchanged" };
          }
          return commitEdit(geometryEdit(ids, change), undefined, () => applyGeometry(ids, change));
        },
        preview: (next) => {
          const change = m.inspectorGeometryChange(geometry, key, next);
          if (change) previewEdit(geometryEdit(ids, change));
        },
        cancel: cancelEdit,
      });
      const fields = [
        field("x", "X", "X position"), field("y", "Y", "Y position"),
        field("width", "W", "Width", { min: 1 }), field("height", "H", "Height", { min: 1 }),
      ];
      if (state.document.version >= 2) fields.push(field("rotation", icon("fmt-rotate", { size: 12 }), "Rotation in degrees", { min: -3600, max: 3600, unit: "°" }));
      return section(geometry.single ? "Position and size" : "Selection bounds", el("div", { class: "studio-insp-geometry" }, fields));
    }

    function connectSection(state, ids, readOnly) {
      if (ids.length !== 1 || !m.isNode(state.page.objects[ids[0]])) return null;
      const targets = m.inspectorConnectTargets(state.page, ids[0]);
      const button = el("button", {
        type: "button", class: "studio-btn studio-btn--small studio-insp-connect", "aria-haspopup": "menu",
        disabled: readOnly || !targets.length ? true : undefined, dataset: { control: "connect:menu" },
      }, icon("fmt-connect", { size: 16 }), targets.length ? "Connect to…" : "No shapes to connect to");
      button.addEventListener("click", () => {
        studio.ui.menu([
          { heading: "Draw an arrow to" },
          ...targets.map((target) => ({
            id: target.id, label: target.label, hint: target.kind,
            onSelect: () => {
              const outcome = store.connect(ids[0], target.id);
              if (outcome?.ok) announce(`Connected to ${target.label}.`);
            },
          })),
        ], { anchor: button, label: "Connect to", returnFocus: button });
      });
      return el("div", { class: "studio-insp-connect-row" }, button);
    }

    // ---- Format: nothing selected ----------------------------------------------------------------

    function pageSection(state, readOnly) {
      const page = state.page;
      const pageId = state.pageId;
      const name = el("input", {
        type: "text", class: "studio-input studio-insp-page-name", value: page.name, autocomplete: "off",
        "aria-label": "Page name", disabled: readOnly ? true : undefined, dataset: { control: "page:name" },
      });
      const counterNode = el("span", { class: "studio-insp-counter studio-insp-name-counter", "aria-hidden": "true" });
      const note = limitNote(`${id}-page-name-limit`);
      const measureName = limitName(name, counterNode, note);
      const nameBox = el("div", { class: "studio-insp-name-field" }, name, counterNode, note);
      const draft = trackDraft(name, {
        control: "page:name", label: "Page name", applied: page.name, host: nameBox,
        commit: (value) => {
          const next = value.trim();
          const current = store.getState().document?.pages?.[pageId];
          if (!current) return { ok: true, reason: "gone" };
          if (!next) {
            name.value = current.name;
            announce("A page needs a name.");
            return { ok: true, reason: "empty" };
          }
          if (next === current.name) return { ok: false, reason: "unchanged" };
          return store.renamePage(pageId, next);
        },
      });
      name.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          draft.commit();
        } else if (event.key === "Escape" && draft.dirty) {
          event.preventDefault();
          event.stopPropagation();
          draft.revert();
          measureName();
        }
      });
      name.addEventListener("blur", () => draft.commit());
      const settings = state.settings ?? {};
      const themes = [
        { value: "auto", name: "Auto: match the editor", text: "Auto" },
        { value: "light", name: "Light background", text: "Light" },
        { value: "dark", name: "Dark background", text: "Dark" },
      ];
      return section("Page",
        row("Name", nameBox),
        row("Background", segmented({ key: "theme", label: "Background", options: themes, value: settings.theme ?? "auto", onPick: (next) => store.setSettings({ theme: next }) })),
        row("Grid", switchControl({ control: "settings:grid", label: "Show grid", checked: settings.grid !== false, onToggle: (next) => store.setSettings({ grid: next }) })),
        row("Snap", switchControl({ control: "settings:snap", label: "Snap to grid", checked: settings.snap !== false, onToggle: (next) => store.setSettings({ snap: next }) })),
        row("Guides", switchControl({ control: "settings:guides", label: "Smart guides", checked: settings.guides !== false, onToggle: (next) => store.setSettings({ guides: next }) })));
    }

    function defaultsSections(state) {
      const binding = defaultsBinding(state);
      const touched = Object.keys(state.defaults ?? {}).length > 0;
      const reset = el("button", {
        type: "button", class: "studio-btn studio-btn--ghost studio-btn--small studio-insp-reset", disabled: touched ? undefined : true,
        title: "Reset the default style", dataset: { control: "defaults:reset" },
        onClick: () => {
          store.setDefaults(Object.fromEntries(Object.keys(state.defaults ?? {}).map((key) => [key, null])));
          announce("Default style reset.");
        },
      }, icon("fmt-reset", { size: 14 }), "Reset");
      const intro = el("div", { class: "studio-insp-section studio-insp-defaults-head" },
        el("div", {},
          el("h3", { class: "studio-insp-section-title" }, "Default style"),
          el("p", { class: "studio-insp-hint" }, "New shapes, text and arrows start with this style.")),
        reset);
      return [intro, styleSection(binding), textSection(binding), connectorSection(binding)].filter(Boolean);
    }

    function renderFormat(panel, state) {
      if (!state.document || !state.page) {
        panel.append(emptyState("fmt-kind-shape", "No diagram open", "Open or create a diagram to format it."));
        return;
      }
      const readOnly = Boolean(state.file?.readOnly);
      const ids = (state.selection ?? []).filter((objectId) => Object.hasOwn(state.page.objects, objectId));
      if (readOnly) panel.append(el("p", { class: "studio-insp-note", role: "note" }, icon("fmt-lock", { size: 14 }), "This diagram is read-only."));
      if (!ids.length) {
        scope = `page:${state.pageId}`;
        panel.append(pageSection(state, readOnly));
        panel.append(section("Arrange", row("Layout", actionButton({
          control: "arrange:layout", label: `Auto layout… (${keys("mod+alt+l")})`, glyph: "canvas-layout",
          disabled: readOnly, onClick: () => store.emit?.("auto-layout"),
        })), ...tidyControls(readOnly)));
        scope = "defaults";
        if (!readOnly) panel.append(...defaultsSections(state));
        return;
      }
      scope = `${state.pageId}:${ids.join(",")}`;
      const arrange = m.inspectorArrange(state.page, ids);
      const binding = selectionBinding(state, ids);
      binding.ids = ids;
      binding.disabled = readOnly || arrange.locked === true || arrange.layerLocked;
      panel.append(summarySection(state, ids, readOnly, arrange));
      // Text controls follow the label field they shape; an arrow's routing and arrowheads come first.
      for (const part of [connectorSection(binding), textSection(binding), styleSection(binding), arrangeSection(arrange, readOnly),
        geometrySection(state, ids, binding.disabled), connectSection(state, ids, readOnly)]) {
        if (part) panel.append(part);
      }
    }

    // ---- Outline ------------------------------------------------------------------------------------

    function connectionText(entry) {
      if (entry.ends) return `${entry.ends[0]} → ${entry.ends[1]}`;
      if (!entry.connections.length) return "";
      const arrow = { to: "→", from: "←", with: "—" };
      return entry.connections.map((connection) => `${arrow[connection.direction]} ${connection.other}`).join(" · ");
    }

    // The outline is a virtual list: only the rows in view (and a few either side) are in the DOM, so a page
    // with thousands of objects opens and scrolls as fast as a small one. Focus stays on the listbox and
    // `aria-activedescendant` points at the active row.
    const OUTLINE_ROW = 38;
    const outline = { pageId: null, filter: "", active: null, scroll: 0, selection: null, typed: "", typedAt: 0 };
    let outlineCache = { page: null, entries: [] };
    let outlineObserver = null;
    cleanups.push(() => outlineObserver?.disconnect());

    function outlineEntries(page) {
      if (outlineCache.page !== page) outlineCache = { page, entries: m.outlineEntries(page) };
      return outlineCache.entries;
    }

    function isSelectedNow(entryId) {
      const state = store.getState();
      const selection = state.selection ?? [];
      return selection.includes(entryId) || (state.page ? m.expandGroups(state.page, selection).has(entryId) : false);
    }

    function renderOutline(panel, state) {
      outlineObserver?.disconnect();
      outlineObserver = null;
      if (!state.document || !state.page) {
        panel.append(emptyState("fmt-layers", "No diagram open", "The outline lists a diagram’s shapes in reading order."));
        return;
      }
      const page = state.page;
      if (outline.pageId !== state.pageId) Object.assign(outline, { pageId: state.pageId, filter: "", active: null, scroll: 0, selection: null });
      const all = outlineEntries(page);
      const selection = state.selection ?? [];
      const expanded = m.expandGroups(page, selection);
      const selected = (entryId) => selection.includes(entryId) || expanded.has(entryId);
      const hint = el("p", { class: "studio-insp-hint" });
      const filter = el("input", {
        type: "search", class: "studio-input studio-insp-outline-filter", placeholder: "Filter objects", "aria-label": "Filter objects",
        "aria-keyshortcuts": ariaKeys("mod+f"), autocomplete: "off", spellcheck: "false", value: outline.filter, dataset: { control: "outline-filter" },
      });
      panel.append(el("div", { class: "studio-insp-outline-head" }, hint,
        el("p", { class: "studio-insp-keys", "aria-hidden": "true" },
          el("kbd", {}, "↑↓"), " move ", el("kbd", {}, "Enter"), " show ", el("kbd", {}, "F2"), " edit ", el("kbd", {}, deleteKey), " remove"),
        all.length ? el("label", { class: "studio-insp-outline-search" }, icon("search", { size: 14, className: "studio-insp-outline-search-icon" }), filter) : null));
      if (!all.length) {
        hint.textContent = `${plural(0, "object")} in reading order.`;
        panel.append(emptyState("fmt-kind-shape", "This page is empty", "Shapes you add appear here in reading order."));
        return;
      }
      const list = el("div", {
        class: "studio-insp-outline studio-scroll", role: "listbox", tabindex: "0", "aria-multiselectable": "true",
        "aria-label": `Objects on ${page.name}, in reading order`, dataset: { control: "outline-list" },
        "aria-keyshortcuts": ariaKeys("ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown", "Space", "Enter", "F2", "Delete", "mod+f"),
      });
      const sizer = el("div", { class: "studio-insp-outline-sizer", role: "none" });
      const none = el("p", { class: "studio-insp-hint studio-insp-outline-none", hidden: true }, "No objects match the filter.");
      list.append(sizer);
      panel.append(list, none);
      let entries = [];
      const indexOf = (entryId) => (entryId ? entries.findIndex((entry) => entry.id === entryId) : -1);
      const optionId = (entryId) => `${id}-opt-${entryId}`;

      function optionFor(entry, index) {
        const object = page.objects[entry.id];
        const option = el("div", {
          class: `studio-insp-outline-item${object?.locked ? " is-locked" : ""}${entry.id === outline.active ? " is-active" : ""}`,
          role: "option", id: optionId(entry.id), "aria-selected": String(selected(entry.id)), "aria-label": m.describeEntry(entry),
          "aria-description": entry.parent ? `Inside ${m.containerName(page, entry.parent)}` : undefined,
          "aria-setsize": String(entries.length), "aria-posinset": String(index + 1), dataset: { id: entry.id, control: `outline:${entry.id}` },
          style: { top: `${index * OUTLINE_ROW}px`, "padding-left": `${8 + (entry.depth ?? 0) * 16}px` },
        },
        el("span", { class: "studio-insp-outline-icon", "aria-hidden": "true" }, icon(kindGlyph(object), { size: 16 })),
        el("span", { class: "studio-insp-outline-text", "aria-hidden": "true" },
          el("span", { class: "studio-insp-outline-label" }, entry.label.split("\n")[0]),
          el("span", { class: "studio-insp-outline-meta" }, connectionText(entry) || entry.kindName)),
        object?.locked ? icon("fmt-lock", { size: 12, className: "studio-insp-outline-lock" }) : null);
        return option;
      }

      function paint() {
        const range = m.inspectorListWindow({ count: entries.length, rowHeight: OUTLINE_ROW, scrollTop: list.scrollTop, viewport: list.clientHeight });
        const rows = [];
        for (let index = range.start; index < range.end; index += 1) rows.push(optionFor(entries[index], index));
        const active = indexOf(outline.active);
        // The active row stays in the DOM, even when scrolled away, so `aria-activedescendant` always resolves.
        if (active >= 0 && (active < range.start || active >= range.end)) rows.push(optionFor(entries[active], active));
        sizer.style.setProperty("height", `${range.height}px`);
        sizer.replaceChildren(...rows);
        if (active >= 0) list.setAttribute("aria-activedescendant", optionId(outline.active));
        else list.removeAttribute("aria-activedescendant");
      }

      function reveal(index) {
        if (index < 0) return;
        list.scrollTop = m.inspectorScrollTo(index, { rowHeight: OUTLINE_ROW, scrollTop: list.scrollTop, viewport: list.clientHeight });
        outline.scroll = list.scrollTop;
      }

      function refresh({ follow = false } = {}) {
        entries = m.inspectorFilterEntries(all, outline.filter);
        hint.textContent = outline.filter.trim()
          ? `${entries.length} of ${plural(all.length, "object")} match.`
          : `${plural(all.length, "object")} in reading order.`;
        list.hidden = !entries.length;
        none.hidden = Boolean(entries.length);
        sizer.style.setProperty("height", `${entries.length * OUTLINE_ROW}px`);
        const firstSelected = entries.find((entry) => selected(entry.id))?.id ?? null;
        if (follow && firstSelected) outline.active = firstSelected;
        if (indexOf(outline.active) < 0) outline.active = firstSelected ?? entries[0]?.id ?? null;
        list.scrollTop = outline.scroll;
        if (follow) reveal(indexOf(outline.active));
        outline.scroll = list.scrollTop;
        paint();
      }

      function moveTo(index, additive) {
        const entry = entries[Math.max(0, Math.min(entries.length - 1, index))];
        if (!entry) return;
        outline.active = entry.id;
        reveal(indexOf(entry.id));
        paint();
        store.setSelection([entry.id], { additive });
      }

      function typeAhead(event) {
        const typing = event.timeStamp - outline.typedAt < 800 && outline.typed;
        if (event.key === " " && !typing) return false;
        outline.typed = typing ? outline.typed + event.key : event.key;
        const next = m.inspectorTypeAhead(entries.map((entry) => entry.label.split("\n")[0]), outline.typed, indexOf(outline.active));
        if (next >= 0) moveTo(next, false);
        // The pause is measured from when this key was handled, so time the app spends selecting the match
        // on a large page never ends the word being typed.
        outline.typedAt = Math.max(event.timeStamp, root.performance.now());
        return true;
      }

      list.addEventListener("scroll", () => {
        outline.scroll = list.scrollTop;
        paint();
      }, { passive: true });
      list.addEventListener("focus", () => {
        if (indexOf(outline.active) < 0 && entries.length) {
          outline.active = entries[0].id;
          paint();
        }
      });
      list.addEventListener("click", (event) => {
        const option = event.target.closest?.("[role='option']");
        if (!option) return;
        const entryId = option.dataset.id;
        const modified = event.ctrlKey || event.metaKey || event.shiftKey;
        outline.active = entryId;
        list.focus({ preventScroll: true });
        paint();
        store.setSelection([entryId], { toggle: modified });
        // The first click selects and redraws the rows, so the browser never pairs the two clicks into a
        // `dblclick`; the second click's count starts the text edit instead.
        if (event.detail === 2 && !modified && !event.altKey) {
          revealOnCanvas([entryId]);
          store.emit?.("edit-text", { id: entryId });
        }
      });
      list.addEventListener("keydown", (event) => {
        if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "f") {
          event.preventDefault();
          filter.focus();
          filter.select();
          return;
        }
        const index = indexOf(outline.active);
        const step = Math.max(1, Math.floor(list.clientHeight / OUTLINE_ROW) - 1);
        const moves = { ArrowDown: index + 1, ArrowUp: Math.max(0, index - 1), Home: 0, End: entries.length - 1, PageDown: index + step, PageUp: Math.max(0, index - step) };
        if (event.key in moves && !event.altKey && !event.ctrlKey && !event.metaKey) {
          event.preventDefault();
          moveTo(moves[event.key], event.shiftKey);
          return;
        }
        if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey && typeAhead(event)) {
          event.preventDefault();
          return;
        }
        if (index < 0) return;
        const entryId = outline.active;
        if (event.key === " ") {
          event.preventDefault();
          store.setSelection([entryId], { toggle: true });
        } else if (event.key === "Enter") {
          event.preventDefault();
          if (!isSelectedNow(entryId)) store.setSelection([entryId]);
          revealOnCanvas(store.getState().selection);
          store.emit?.("focus-canvas");
        } else if (event.key === "F2") {
          event.preventDefault();
          store.setSelection([entryId]);
          revealOnCanvas([entryId]);
          store.emit?.("edit-text", { id: entryId });
        } else if (event.key === "Delete" || event.key === "Backspace") {
          event.preventDefault();
          const ids = isSelectedNow(entryId) && store.getState().selection.length ? undefined : [entryId];
          const neighbour = entries[index + 1] ?? entries[index - 1];
          const outcome = store.remove(ids);
          if (outcome?.ok) outline.active = neighbour?.id ?? null;
        }
      });
      filter.addEventListener("input", () => {
        outline.filter = filter.value;
        outline.scroll = 0;
        refresh();
      });
      filter.addEventListener("keydown", (event) => {
        if (event.key === "Escape" && filter.value) {
          event.preventDefault();
          event.stopPropagation();
          filter.value = "";
          outline.filter = "";
          refresh({ follow: true });
        } else if ((event.key === "ArrowDown" || event.key === "Enter") && entries.length) {
          event.preventDefault();
          list.focus();
        }
      });
      if (typeof root.ResizeObserver === "function") {
        outlineObserver = new root.ResizeObserver(() => paint());
        outlineObserver.observe(list);
      }

      // The active row follows the selection made elsewhere (the canvas), not one made in this list.
      const key = selection.join("\n");
      const follow = outline.selection !== key && renderFocus !== "outline-list";
      outline.selection = key;
      refresh({ follow });
    }

    // Pans the canvas, without zooming, so the objects are on screen.
    function revealOnCanvas(ids) {
      const canvas = store.canvas;
      const state = store.getState();
      if (!canvas?.view?.get || !canvas.size || !state.page || !ids?.length) return;
      const next = m.inspectorRevealView(canvas.view.get(), canvas.size(), m.boundsOf(state.page, ids));
      if (next) canvas.view.set(next);
    }
    // ---- Layers -------------------------------------------------------------------------------------

    function startRename(rowNode, layerRow) {
      const nameNode = rowNode.querySelector(".studio-insp-layer-name");
      if (!nameNode) return;
      renaming = layerRow.id;
      const input = el("input", {
        type: "text", class: "studio-input studio-insp-layer-input", value: layerRow.name,
        "aria-label": `Rename layer ${layerRow.name}`, dataset: { control: `layer:${layerRow.id}:input` },
      });
      const note = limitNote(`${id}-layer-name-limit`);
      limitName(input, null, note);
      // The name being typed is pending input: saving or leaving the diagram applies it first.
      const typed = store.pending?.register?.({
        id: `inspector:layer:${store.getState().pageId}:${layerRow.id}`, label: "Layer name", flush: () => finish(true, { refocus: false }),
      }) ?? NO_HANDLE;
      input.addEventListener("input", () => {
        const draft = input.value !== layerRow.name;
        typed.set(draft);
        input.classList.toggle("is-draft", draft);
      });
      let done = false;
      const finish = (save, { refocus = true } = {}) => {
        if (done) return { ok: true, reason: "unchanged" };
        done = true;
        renaming = null;
        typed.clear();
        const next = input.value.trim();
        const outcome = save && next && next !== layerRow.name ? store.layer.rename(layerRow.id, next) : { ok: false, reason: "unchanged" };
        const hadFocus = input === document.activeElement;
        render();
        if (refocus || hadFocus) {
          const target = [...container.querySelectorAll("[data-control]")].find((node) => node.dataset.control === `layer:${layerRow.id}:name`);
          target?.focus();
        }
        return outcome;
      };
      input.addEventListener("keydown", (event) => {
        const history = m.inspectorHistoryKey(event);
        if (event.key === "Enter") {
          event.preventDefault();
          finish(true);
        } else if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          finish(false);
        } else if (history && input.value === layerRow.name) {
          // Nothing typed yet: the rename ends and Ctrl+Z or Ctrl+Y steps the document instead.
          event.preventDefault();
          event.stopPropagation();
          finish(false);
          store[history]?.();
        }
      });
      input.addEventListener("blur", () => finish(true));
      nameNode.replaceWith(el("span", { class: "studio-insp-layer-edit" }, input, note));
      input.focus();
      input.select();
    }

    async function deleteLayer(layerRow) {
      if (layerRow.count > 0) {
        const ok = await studio.ui.dialog.confirm({
          title: `Delete layer “${layerRow.name}”?`,
          message: `Its ${plural(layerRow.count, "object")} will move to the Base layer.`,
          confirmLabel: "Delete layer", danger: true,
        });
        if (!ok) return;
      }
      store.layer.remove(layerRow.id);
    }

    function layerMenu(anchor, layerRow, state, readOnly) {
      const ids = state.selection ?? [];
      const canAssign = !readOnly && m.inspectorCanAssignLayer(state.page, ids, layerRow.id);
      studio.ui.menu([
        { id: "rename", label: "Rename", icon: "page-rename", shortcut: "F2", disabled: readOnly, onSelect: () => {
          const rowNode = [...container.querySelectorAll(".studio-insp-layer")].find((node) => node.dataset.layer === layerRow.id);
          if (rowNode) startRename(rowNode, layerRow);
        } },
        { id: "up", label: "Move up", icon: "chevron-up", disabled: readOnly || !layerRow.canRaise, onSelect: () => store.layer.move(layerRow.id, 1) },
        { id: "down", label: "Move down", icon: "chevron-down", disabled: readOnly || !layerRow.canLower, onSelect: () => store.layer.move(layerRow.id, -1) },
        { id: "assign", label: "Move selection here", icon: "fmt-layers", disabled: !canAssign, onSelect: () => store.layer.assign(undefined, layerRow.id) },
        { separator: true },
        { id: "delete", label: "Delete layer", icon: "fmt-trash", danger: true, disabled: readOnly || layerRow.id === m.baseLayer, onSelect: () => deleteLayer(layerRow) },
      ], { anchor, align: "end", label: `${layerRow.name} layer actions`, returnFocus: anchor });
    }

    function renderLayers(panel, state) {
      if (!state.document || !state.page) {
        panel.append(emptyState("fmt-layers", "No diagram open", "Layers keep parts of a diagram apart."));
        return;
      }
      const readOnly = Boolean(state.file?.readOnly);
      const rows = m.inspectorLayerRows(state.page, state.activeLayer, state.selection ?? []);
      const add = el("button", {
        type: "button", class: "studio-btn studio-btn--small studio-insp-layer-add", disabled: readOnly ? true : undefined,
        dataset: { control: "layers:add" }, onClick: () => {
          const outcome = store.layer.add();
          if (outcome?.ok) {
            root.requestAnimationFrame(() => {
              const active = container.querySelector(".studio-insp-layer.is-active");
              const layerId = active?.dataset.layer;
              const layerRow = layerId && m.inspectorLayerRows(store.getState().page, layerId).find((entry) => entry.id === layerId);
              if (active && layerRow) startRename(active, layerRow);
            });
          }
        },
      }, icon("plus", { size: 14 }), "Add layer");
      panel.append(el("div", { class: "studio-insp-layers-head" },
        el("p", { class: "studio-insp-hint" }, "New shapes go on the active layer."), add));
      const list = el("ul", { class: "studio-insp-layers", "aria-label": `Layers on ${state.page.name}, top first` });
      for (const layerRow of rows) {
        const name = layerRow.id === m.baseLayer && layerRow.name === "Base" ? "Base" : layerRow.name;
        const rowNode = el("li", {
          class: `studio-insp-layer${layerRow.active ? " is-active" : ""}${layerRow.hidden ? " is-hidden" : ""}${layerRow.locked ? " is-locked" : ""}${layerRow.selected ? " has-selection" : ""}`,
          dataset: { layer: layerRow.id },
        },
        el("button", {
          type: "button", class: "studio-insp-layer-active", "aria-pressed": String(layerRow.active), "aria-label": `Draw on ${name}`,
          title: layerRow.active ? `${name} is the active layer` : `Make ${name} the active layer`, dataset: { control: `layer:${layerRow.id}:active` },
          onClick: () => store.layer.setActive(layerRow.id),
        }, el("span", { class: "studio-insp-layer-dot", "aria-hidden": "true" })),
        el("button", {
          type: "button", class: "studio-insp-layer-name", title: readOnly ? name : `${name} — double-click or F2 to rename`,
          "aria-label": `${name}, ${plural(layerRow.count, "object")}${layerRow.active ? ", active" : ""}${layerRow.hidden ? ", hidden" : ""}${layerRow.locked ? ", locked" : ""}`,
          dataset: { control: `layer:${layerRow.id}:name` },
          onClick: () => store.layer.setActive(layerRow.id),
          onDblclick: () => {
            if (!readOnly) startRename(rowNode, layerRow);
          },
          onKeydown: (event) => {
            if (event.key === "F2" && !readOnly) {
              event.preventDefault();
              startRename(rowNode, layerRow);
            } else if ((event.key === "Delete" || event.key === "Backspace") && !readOnly && layerRow.id !== m.baseLayer) {
              event.preventDefault();
              deleteLayer(layerRow);
            } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              const names = [...list.querySelectorAll(".studio-insp-layer-name")];
              const index = names.indexOf(event.currentTarget);
              names[Math.max(0, Math.min(names.length - 1, index + (event.key === "ArrowDown" ? 1 : -1)))]?.focus();
            } else if (event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey)) {
              event.preventDefault();
              layerMenu(event.currentTarget, layerRow, store.getState(), readOnly);
            }
          },
        }, el("span", { class: "studio-insp-layer-label" }, name), el("span", { class: "studio-insp-layer-count", "aria-hidden": "true" }, String(layerRow.count))),
        el("button", {
          type: "button", class: "studio-insp-layer-toggle", "aria-pressed": String(layerRow.hidden), "aria-label": `Hide ${name}`,
          title: layerRow.hidden ? `Show ${name}` : `Hide ${name}`, disabled: readOnly ? true : undefined,
          dataset: { control: `layer:${layerRow.id}:visible` }, onClick: () => store.layer.toggleVisible(layerRow.id),
        }, icon(layerRow.hidden ? "fmt-eye-off" : "fmt-eye", { size: 16 })),
        el("button", {
          type: "button", class: "studio-insp-layer-toggle", "aria-pressed": String(layerRow.locked), "aria-label": `Lock ${name}`,
          title: layerRow.locked ? `Unlock ${name}` : `Lock ${name}`, disabled: readOnly ? true : undefined,
          dataset: { control: `layer:${layerRow.id}:lock` }, onClick: () => store.layer.toggleLocked(layerRow.id),
        }, icon(layerRow.locked ? "fmt-lock" : "fmt-unlock", { size: 16 })),
        el("button", {
          type: "button", class: "studio-insp-layer-toggle studio-insp-layer-more", "aria-haspopup": "menu", "aria-label": `More actions for ${name}`,
          title: "More actions", dataset: { control: `layer:${layerRow.id}:more` },
          onClick: (event) => layerMenu(event.currentTarget, layerRow, store.getState(), readOnly),
        }, icon("more", { size: 16 })));
        rowNode.addEventListener("contextmenu", (event) => {
          event.preventDefault();
          layerMenu(rowNode.querySelector(".studio-insp-layer-more"), layerRow, store.getState(), readOnly);
        });
        list.append(rowNode);
      }
      panel.append(list);
      const ids = state.selection ?? [];
      const targets = rows.filter((layerRow) => m.inspectorCanAssignLayer(state.page, ids, layerRow.id));
      const move = el("button", {
        type: "button", class: "studio-btn studio-btn--small studio-insp-layer-assign", "aria-haspopup": "menu",
        disabled: readOnly || !targets.length ? true : undefined, dataset: { control: "layers:assign" },
      }, icon("fmt-layers", { size: 14 }), ids.length ? `Move ${plural(ids.length, "object")} to…` : "Move selection to…");
      move.addEventListener("click", () => studio.ui.menu(targets.map((layerRow) => ({
        id: layerRow.id, label: layerRow.name, onSelect: () => store.layer.assign(undefined, layerRow.id),
      })), { anchor: move, label: "Move selection to layer", returnFocus: move }));
      panel.append(el("div", { class: "studio-insp-layers-foot" }, move,
        ids.length
          ? (rows.length > 1 || readOnly ? null : el("p", { class: "studio-insp-hint" }, "Add a layer to move objects between layers."))
          : el("p", { class: "studio-insp-hint" }, "Select objects on the canvas to move them between layers.")));
    }

    // ---- Wiring -------------------------------------------------------------------------------------

    cleanups.push(store.subscribe(() => schedule(), STATE_KEYS));
    cleanups.push(store.on?.("packs", () => {
      outlineCache = { page: null, entries: [] };
      schedule();
    }) ?? (() => {}));
    cleanups.push(store.on?.("loaded", (event) => {
      if (!event?.preserveDrafts) forgetDrafts();
    }) ?? (() => {}));
    cleanups.push(store.subscribe(() => {
      if (!store.getState().open && !store.host?.switching?.()) forgetDrafts();
    }, ["open"]));
    cleanups.push(store.on?.("gesture", ({ open } = {}) => {
      if (!open) flushPending();
    }) ?? (() => {}));
    const onFocusOut = () => root.setTimeout(() => {
      if (!blockedByInput()) flushPending();
    }, 0);
    container.addEventListener("focusout", onFocusOut);
    cleanups.push(() => container.removeEventListener("focusout", onFocusOut));
    // Undo and redo in a field with nothing left to apply step the document, so Ctrl+Z straight after
    // applying a value takes it back; while a draft is being typed they stay the browser's text undo.
    const onHistoryKey = (event) => {
      const action = m.inspectorHistoryKey(event);
      const target = event.target;
      if (!action || event.defaultPrevented || renaming || !target?.matches?.(HISTORY_FIELDS)) return;
      if (target.dataset.control === "outline-filter" || target.readOnly || target.disabled) return;
      if (target.dataset.dirty === "true" || target.closest(".is-draft")) return;
      event.preventDefault();
      event.stopPropagation();
      store[action]?.();
    };
    container.addEventListener("keydown", onHistoryKey, true);
    cleanups.push(() => container.removeEventListener("keydown", onHistoryKey, true));
    // A press keeps the controls it started on: leaving a field applies it and would otherwise redraw the
    // panel between pointerdown and click, so the click lands on a replaced node and is lost. The redraw
    // waits for the release; it is scheduled for the next frame, after the click has been dispatched.
    const onPress = (event) => {
      if (event.isPrimary !== false) pressing = true;
    };
    const onRelease = (event) => {
      // Element blurs reach a capturing window listener too; only the window losing focus ends a press.
      if (!pressing || (event.type === "blur" && event.target !== root)) return;
      pressing = false;
      flushPending();
    };
    container.addEventListener("pointerdown", onPress, true);
    for (const type of ["pointerup", "pointercancel", "blur"]) root.addEventListener(type, onRelease, true);
    cleanups.push(() => {
      container.removeEventListener("pointerdown", onPress, true);
      for (const type of ["pointerup", "pointercancel", "blur"]) root.removeEventListener(type, onRelease, true);
    });

    selectTab(tab);

    return Object.freeze({
      destroy() {
        for (const cleanup of cleanups.splice(0)) cleanup?.();
        if (frame) root.cancelAnimationFrame(frame);
        cancelEdit();
        mounts.delete(container);
        clear(container);
        container.classList.remove("studio-insp-host");
      },
      /** Shows a tab: `format`, `outline` or `layers`. */
      show(next) {
        if (TABS.some((entry) => entry.id === next)) selectTab(next, { focus: true });
      },
    });
  }

  studio.inspector = Object.freeze({ mount });
})(window);
