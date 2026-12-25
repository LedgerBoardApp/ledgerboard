/**
 * LedgerBoard Diagram Studio: top bar (`#studioTopbar`).
 *
 * Sidebar toggle, back to all diagrams, folder breadcrumb, the diagram name as an
 * inline-editable title (the file name stem), the save status chip, linked ticket
 * chips, undo/redo, zoom, and the View, Share and More menus. Version history
 * panels (OneDrive, Google Drive) live in a hidden host (`#studioVersionPanels`)
 * and are shown in a popover from the More menu, keeping their element ids.
 *
 * Ids and test hooks added here: `#studioTitle`, `#studioTitleInput`, `#studioSaveChip`,
 * `#studioSidebarToggle`, `#studioInspectorToggle`, `[data-testid="topbar-*"]`.
 */
(function defineStudioTopbar(root) {
  "use strict";

  const studio = root.LedgerBoardStudio ?? (root.LedgerBoardStudio = {});
  const { el, icon, svgEl, registerIcons } = studio.dom ?? {};

  registerIcons?.({
    "bar-back": { paths: ["M15.5 10H4.5", "M8.5 6L4.5 10L8.5 14"] },
    "bar-sidebar": { paths: ["M3.5 4.5H16.5A1 1 0 0 1 17.5 5.5V14.5A1 1 0 0 1 16.5 15.5H3.5A1 1 0 0 1 2.5 14.5V5.5A1 1 0 0 1 3.5 4.5Z", "M7.5 4.5V15.5", "M4.5 7.5H5.5", "M4.5 10H5.5"] },
    "bar-inspector": { paths: ["M3.5 4.5H16.5A1 1 0 0 1 17.5 5.5V14.5A1 1 0 0 1 16.5 15.5H3.5A1 1 0 0 1 2.5 14.5V5.5A1 1 0 0 1 3.5 4.5Z", "M12.5 4.5V15.5", "M14.5 7.5H15.5", "M14.5 10H15.5"] },
    "bar-home": { paths: ["M3.5 4H8.5V9H3.5Z", "M11.5 4H16.5V9H11.5Z", "M3.5 11H8.5V16H3.5Z", "M11.5 11H16.5V16H11.5Z"] },
    "bar-undo": { paths: ["M7.5 4.5L4 8L7.5 11.5", "M4 8H12A4 4 0 0 1 12 16H8"] },
    "bar-redo": { paths: ["M12.5 4.5L16 8L12.5 11.5", "M16 8H8A4 4 0 0 0 8 16H12"] },
    "bar-view": { paths: ["M2.5 10C4.3 6.6 7 4.9 10 4.9S15.7 6.6 17.5 10C15.7 13.4 13 15.1 10 15.1S4.3 13.4 2.5 10Z", "M10 7.6A2.4 2.4 0 1 1 10 12.4A2.4 2.4 0 1 1 10 7.6Z"] },
    "bar-share": { paths: ["M10 12.5V3", "M6.5 6.5L10 3L13.5 6.5", "M5.5 9H4.5V16.5H15.5V9H14.5"] },
    "bar-keyboard": { paths: ["M3 5.5H17A1 1 0 0 1 18 6.5V13.5A1 1 0 0 1 17 14.5H3A1 1 0 0 1 2 13.5V6.5A1 1 0 0 1 3 5.5Z", "M5 8.5H5.5", "M8 8.5H8.5", "M11.5 8.5H12", "M14.5 8.5H15", "M6.5 11.5H13.5"] },
    "bar-history": { paths: ["M3.5 10A6.5 6.5 0 1 0 5.4 5.4", "M3.5 3.5V6.2H6.2", "M10 6.5V10L12.5 11.5"] },
    "bar-upgrade": { paths: ["M10 16V5", "M5.5 9.5L10 5L14.5 9.5", "M4.5 3H15.5"] },
    "bar-download": { paths: ["M10 3V12.5", "M6.5 9L10 12.5L13.5 9", "M4.5 16H15.5"] },
    "bar-image": { paths: ["M3.5 4.5H16.5V15.5H3.5Z", "M3.5 13L7.5 9L11 12.5L13 10.5L16.5 14", "M12.5 7.3A0.9 0.9 0 1 1 12.5 7.31Z"] },
    "bar-svg": { paths: ["M4 16L10 4L16 16", "M6.6 11H13.4", "M3 16H5", "M15 16H17"] },
    "bar-print": { paths: ["M5.5 7V3.5H14.5V7", "M5.5 13.5H3.5V7H16.5V13.5H14.5", "M5.5 11H14.5V16.5H5.5Z", "M13 9H14"] },
    "bar-code": { paths: ["M7 6L3 10L7 14", "M13 6L17 10L13 14", "M11.2 4.5L8.8 15.5"] },
    "bar-import": { paths: ["M10 12.5V3", "M6.5 9L10 12.5L13.5 9", "M5.5 9H4.5V16.5H15.5V9H14.5"] },
    "bar-proposal": { paths: ["M5 3.5H12L15 6.5V16.5H5Z", "M12 3.5V6.5H15", "M7.5 10.5L9.3 12.3L12.8 8.8"] },
    "bar-sparkle": { paths: ["M10 3L11.6 8.4L17 10L11.6 11.6L10 17L8.4 11.6L3 10L8.4 8.4Z"] },
    "bar-saveas": { paths: ["M4 3.5H13.5L16.5 6.5V16.5H4Z", "M7 3.5V7.5H12.5V3.5", "M7 16.5V11.5H13V16.5"] },
    "bar-close": { paths: ["M5 5L15 15", "M15 5L5 15"] },
    "bar-zoom-in": { paths: ["M10 4.5V15.5", "M4.5 10H15.5"] },
    "bar-zoom-out": { paths: ["M4.5 10H15.5"] },
    "bar-fit": { paths: ["M3.5 7.5V3.5H7.5", "M12.5 3.5H16.5V7.5", "M16.5 12.5V16.5H12.5", "M7.5 16.5H3.5V12.5"] },
    "bar-fit-selection": { paths: ["M3.5 7.5V3.5H7.5", "M12.5 3.5H16.5V7.5", "M16.5 12.5V16.5H12.5", "M7.5 16.5H3.5V12.5", "M7.5 8.5L12.5 10L10 11L9 13.5Z"] },
    "bar-actual": { paths: ["M5 6.5L6.5 5.5V14.5", "M9.6 9H9.7", "M9.6 12H9.7", "M12.5 6.5L14 5.5V14.5"] },
    "bar-grid": { paths: ["M3.5 3.5H16.5V16.5H3.5Z", "M7.8 3.5V16.5", "M12.2 3.5V16.5", "M3.5 7.8H16.5", "M3.5 12.2H16.5"] },
    "bar-snap": { paths: ["M6 3.5V9A4 4 0 0 0 14 9V3.5", "M6 6.5H9", "M11 6.5H14", "M4 16.5H6", "M9 16.5H11", "M14 16.5H16"] },
    "bar-guides": { paths: ["M10 2.5V17.5", "M3 7H8V13H3", "M17 7H12V13H17"] },
    "bar-theme-auto": { paths: ["M10 3.5A6.5 6.5 0 1 1 10 16.5A6.5 6.5 0 1 1 10 3.5Z", { d: "M10 3.5A6.5 6.5 0 0 1 10 16.5Z", fill: "currentColor" }] },
    "bar-theme-light": { paths: ["M10 6.8A3.2 3.2 0 1 1 10 13.2A3.2 3.2 0 1 1 10 6.8Z", "M10 2.5V4", "M10 16V17.5", "M2.5 10H4", "M16 10H17.5", "M4.7 4.7L5.8 5.8", "M14.2 14.2L15.3 15.3", "M4.7 15.3L5.8 14.2", "M14.2 5.8L15.3 4.7"] },
    "bar-theme-dark": { paths: ["M15.5 12.4A6 6 0 0 1 7.6 4.5A6 6 0 1 0 15.5 12.4Z"] },
    "bar-reveal": { paths: ["M2.5 14.3V6.2A1.7 1.7 0 0 1 4.2 4.5H7.6L9.3 6.3H15.8A1.7 1.7 0 0 1 17.5 8V14.3A1.7 1.7 0 0 1 15.8 16H4.2A1.7 1.7 0 0 1 2.5 14.3", "M10 9V13", "M8 11H12"] },
    "bar-cloud": { paths: ["M6 15.5H14.5A3.5 3.5 0 0 0 14.9 8.5A5 5 0 0 0 5.3 9.6A3 3 0 0 0 6 15.5Z"] },
    "bar-open-file": { paths: ["M5 2.8H11.5L15 6.3V17.2H5Z", "M11.5 2.8V6.3H15", "M10 15V9.4", "M7.7 11.6L10 9.3L12.3 11.6"] },
  });

  function isMac() {
    return /Mac|iPhone|iPad/.test(root.navigator?.platform ?? "");
  }

  function modKey() {
    return isMac() ? "⌘" : "Ctrl+";
  }

  // A key combo such as `mod+shift+0`, written the way the canvas's shortcut sheet writes it.
  function combo(value) {
    const label = root.LedgerBoardDiagram?.canvasComboLabel;
    if (typeof label === "function") return label(value, { mac: isMac() });
    const mac = isMac();
    const names = { mod: mac ? "⌘" : "Ctrl", shift: mac ? "⇧" : "Shift", alt: mac ? "⌥" : "Alt" };
    return value.split(/\+(?!$)/).map((part) => names[part] ?? part.toUpperCase()).join(mac ? "" : "+");
  }

  function helpers() {
    return root.LedgerBoardDiagram ?? {};
  }

  function validateStem(value) {
    const D = helpers();
    if (D.studioDiagramName) {
      const result = D.studioDiagramName(value);
      return result.ok ? { ok: true, stem: result.stem } : { ok: false, reason: result.reason };
    }
    const stem = String(value ?? "").trim();
    return stem ? { ok: true, stem } : { ok: false, reason: "Enter a name." };
  }

  function stemOf(name) {
    const D = helpers();
    return D.diagramStem ? D.diagramStem(String(name ?? "")) : String(name ?? "").replace(/\.(ledgerdraw|ledger\.json)$/i, "");
  }

  function clock(at) {
    if (!Number.isFinite(at)) return "";
    const date = new Date(at);
    return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  }

  /** Visible label, tone and tooltip of the save chip for a store state. */
  function saveChip(state) {
    const save = state.save ?? { status: "saved" };
    const file = state.file ?? {};
    if (file.sample) return { status: "sample", label: "Preview · in this tab", tip: "Interactive preview · No files are read or saved. Changes last until you reload." };
    if (file.readOnly || file.legacy) {
      return {
        status: "readonly",
        label: "Read-only",
        tip: file.legacy
          ? "Older format (.ledger.json) opens read-only. Upgrade to the new format to edit it as a .ledgerdraw copy."
          : "This diagram is read-only.",
      };
    }
    switch (save.status) {
      case "saving": return { status: "saving", label: "Saving…", tip: "Saving your latest changes." };
      case "dirty": return { status: "dirty", label: "Unsaved changes", tip: "Saves automatically as you work. Your latest change is saved in a moment." };
      case "attention": return { status: "attention", label: "Needs attention", tip: save.message || "Not saving automatically right now." };
      case "draft": return { status: "draft", label: save.label || "Draft — not saved yet", tip: save.message || "This drawing is not in a folder yet. Save a copy to keep it." };
      default: {
        const time = clock(save.at);
        return { status: "saved", label: "Saved", tip: time ? `All changes saved at ${time}` : "All changes saved" };
      }
    }
  }

  function mountTopbar(ctx = {}) {
    const container = ctx.root;
    if (!container || !el) return { destroy() {} };
    if (container.__studioTopbar) return container.__studioTopbar;
    const store = ctx.store ?? ctx.editor?.store ?? null;
    const editor = ctx.editor ?? {};
    const directory = ctx.directory ?? null;
    const ui = studio.ui;
    const tickets = ctx.tickets ?? {};
    const layout = ctx.layout ?? null;
    const cleanups = [];
    let editing = false;
    let titleError = "";
    let lastSaveStatus = "";

    const iconButton = (name, label, { testid, id, shortcut, className = "" } = {}) => el("button", {
      type: "button",
      id,
      class: `studio-btn studio-btn--ghost studio-btn--icon studio-topbar__icon ${className}`.trim(),
      "aria-label": label,
      title: shortcut ? `${label} (${shortcut})` : label,
      "data-testid": testid,
    }, icon(name, { size: 18 }));

    const sidebarToggle = iconButton("bar-sidebar", "Toggle sidebar", { id: "studioSidebarToggle", testid: "topbar-sidebar", shortcut: `${modKey()}\\` });
    sidebarToggle.setAttribute("aria-controls", "studioSidebar");
    const homeButton = el("button", {
      type: "button",
      class: "studio-btn studio-btn--ghost studio-topbar__home",
      title: "All diagrams",
      "data-testid": "topbar-home",
    }, icon("bar-back", { size: 18 }), el("span", { class: "studio-topbar__home-label", text: "Diagrams" }));
    const sampleReturn = el("button", {
      type: "button", class: "studio-btn studio-btn--ghost studio-topbar__sample-return",
      "aria-label": "Back to ticket AO-007", hidden: true,
    }, icon("bar-back", { size: 18 }), el("span", { text: "Back to ticket" }));
    const crumbs = el("span", { class: "studio-topbar__crumbs", "data-testid": "topbar-crumbs" });
    const titleButton = el("button", {
      type: "button",
      id: "studioTitle",
      class: "studio-topbar__title",
      "data-testid": "topbar-title",
    });
    const titleInput = el("input", {
      type: "text",
      id: "studioTitleInput",
      class: "studio-topbar__title-input",
      hidden: true,
      maxlength: "120",
      spellcheck: "false",
      autocomplete: "off",
      "aria-label": "Diagram name",
      "data-testid": "topbar-title-input",
    });
    const titleSizer = el("span", { class: "studio-topbar__title-sizer", "aria-hidden": "true" });
    const titleErrorNode = el("span", { class: "studio-topbar__title-error", id: "studioTitleError", role: "alert", hidden: true });
    const titleWrap = el("h1", { class: "studio-topbar__title-wrap" }, titleButton, titleInput, titleSizer, titleErrorNode);
    const saveButton = el("button", {
      type: "button",
      id: "studioSaveChip",
      class: "studio-topbar__save",
      "data-testid": "topbar-save",
    }, el("span", { class: "studio-topbar__save-dot", "aria-hidden": "true" }), el("span", { class: "studio-topbar__save-label" }));
    const homeTitle = el("span", { class: "studio-topbar__home-title", text: "Home", "data-testid": "topbar-home-title" });
    const ticketChips = el("div", { class: "studio-topbar__tickets", "data-testid": "topbar-tickets" });
    const ticketLink = el("button", {
      type: "button", class: "studio-btn studio-btn--ghost studio-topbar__link",
      "aria-label": "Link to a ticket", title: "Link to a ticket", "data-testid": "topbar-link-tickets",
    }, icon("shell-link", { size: 18 }), el("span", { class: "studio-topbar__link-label", text: "Link to a ticket" }));
    ticketLink.setAttribute("aria-haspopup", "dialog");
    ticketLink.setAttribute("aria-expanded", "false");
    const undoButton = iconButton("bar-undo", "Undo", { testid: "topbar-undo", shortcut: `${modKey()}Z` });
    const redoButton = iconButton("bar-redo", "Redo", { testid: "topbar-redo", shortcut: isMac() ? "⇧⌘Z" : "Ctrl+Y" });
    const zoomButton = el("button", {
      type: "button",
      class: "studio-btn studio-btn--ghost studio-topbar__zoom",
      "aria-haspopup": "menu",
      "aria-expanded": "false",
      "aria-label": "Zoom",
      title: "Zoom",
      "data-testid": "topbar-zoom",
    }, el("span", { class: "studio-topbar__zoom-value", text: "100%" }), icon("chevron-down", { size: 12 }));
    const zoomOut = iconButton("bar-zoom-out", "Zoom out", { testid: "topbar-zoom-out", className: "studio-topbar__zoom-step" });
    const zoomFit = iconButton("bar-fit", "Fit to view", { testid: "topbar-fit", className: "studio-topbar__zoom-step" });
    const zoomIn = iconButton("bar-zoom-in", "Zoom in", { testid: "topbar-zoom-in", className: "studio-topbar__zoom-step" });
    const viewButton = iconButton("bar-view", "View options", { testid: "topbar-view" });
    viewButton.setAttribute("aria-haspopup", "menu");
    viewButton.setAttribute("aria-expanded", "false");
    const shareButton = el("button", {
      type: "button",
      class: "studio-btn studio-topbar__share",
      "aria-haspopup": "menu",
      "aria-expanded": "false",
      title: "Share",
      "data-testid": "topbar-share",
    }, el("span", { class: "studio-topbar__share-label", text: "Share" }));
    const moreButton = el("button", {
      type: "button", class: "studio-btn studio-btn--ghost studio-topbar__more",
      "aria-label": "More", title: "More actions", "data-testid": "topbar-more",
    }, el("span", { text: "More" }), icon("chevron-down", { size: 12 }));
    moreButton.setAttribute("aria-haspopup", "menu");
    moreButton.setAttribute("aria-expanded", "false");
    const shortcutsButton = iconButton("bar-keyboard", "Keyboard shortcuts", { testid: "topbar-shortcuts", shortcut: "?" });
    const inspectorToggle = iconButton("bar-inspector", "Toggle inspector", { id: "studioInspectorToggle", testid: "topbar-inspector", shortcut: `${modKey()}⇧\\` });
    inspectorToggle.setAttribute("aria-controls", "studioInspector");
    const newButton = iconButton("plus", "New diagram", { testid: "topbar-new", className: "studio-topbar__new" });
    const newMenu = iconButton("chevron-down", "New diagram menu", { testid: "topbar-new-menu", className: "studio-topbar__new-menu studio-new-menu" });
    newMenu.setAttribute("aria-haspopup", "menu");
    newMenu.setAttribute("aria-expanded", "false");
    const newGroup = el("div", { class: "studio-new-split studio-new-split--topbar" }, newButton, newMenu);

    const start = el("div", { class: "studio-topbar__start" }, sidebarToggle, homeButton, sampleReturn,
      el("span", { class: "studio-topbar__divider", "aria-hidden": "true" }), homeTitle, crumbs, titleWrap, ticketChips, ticketLink, saveButton);
    const history = el("div", { class: "studio-topbar__group", role: "group", "aria-label": "History" }, undoButton, redoButton);
    const zoomGroup = el("div", { class: "studio-topbar__group studio-topbar__zoom-group", role: "group", "aria-label": "Zoom controls" }, zoomOut, zoomFit, zoomButton, zoomIn);
    const end = el("div", { class: "studio-topbar__end" }, history, zoomGroup, viewButton,
      el("span", { class: "studio-topbar__divider", "aria-hidden": "true" }), newGroup, shareButton, moreButton, shortcutsButton, inspectorToggle);
    container.replaceChildren(start, end);
    container.classList.add("studio-topbar--ready");
    if (!container.getAttribute("aria-label")) container.setAttribute("aria-label", "Diagram");

    function state() {
      return store?.getState?.() ?? {};
    }

    function announce(message) {
      if (ctx.announce) ctx.announce(message);
      else ui?.announce?.(message);
    }

    function toast(message, tone) {
      if (!message) return;
      if (ctx.showToast) ctx.showToast(message, tone);
      else announce(message);
    }

    function available(key, method) {
      if (typeof editor[method] !== "function") return false;
      const map = editor.transfers?.available;
      if (!map || !(key in map)) return true;
      return Boolean(map[key]);
    }

    function currentStem(current = state()) {
      const file = current.file ?? null;
      if (file?.stem) return file.stem;
      if (file?.name) return stemOf(file.name);
      return current.document?.title || "Untitled diagram";
    }

    // An older-format file in the diagrams folder keeps its extension when renamed, like in the tree and on
    // Home; other read-only files cannot be renamed here.
    function canRename(current = state()) {
      const file = current.file ?? null;
      if (!current.open || typeof editor.renameOpen !== "function") return false;
      if (file?.legacy) return typeof file.path === "string";
      return !file?.readOnly;
    }

    function sizeTitleInput() {
      titleSizer.textContent = titleInput.value || " ";
      const width = Math.ceil(titleSizer.getBoundingClientRect().width) + 24;
      titleInput.style.setProperty("--title-width", `${Math.max(96, Math.min(width, 520))}px`);
    }

    function showTitleError(message) {
      titleError = message || "";
      titleErrorNode.hidden = !titleError;
      titleErrorNode.textContent = titleError;
      titleInput.setAttribute("aria-invalid", titleError ? "true" : "false");
      if (titleError) titleInput.setAttribute("aria-describedby", "studioTitleError");
      else titleInput.removeAttribute("aria-describedby");
    }

    function beginRename() {
      const current = state();
      if (!canRename(current)) {
        if (current.open && current.file?.legacy) toast("Only diagrams in your diagrams folder can be renamed.", "info");
        else if (current.open && current.file?.readOnly) toast("This diagram is read-only, so it cannot be renamed.", "info");
        return false;
      }
      editing = true;
      titleInput.value = currentStem(current);
      showTitleError("");
      titleButton.hidden = true;
      titleInput.hidden = false;
      container.dataset.renaming = "true";
      sizeTitleInput();
      titleInput.focus({ preventScroll: true });
      titleInput.select();
      return true;
    }

    function endRename() {
      editing = false;
      showTitleError("");
      titleInput.hidden = true;
      titleButton.hidden = false;
      delete container.dataset.renaming;
      render();
    }

    // Once the name is settled the drawing is the next thing to work on, so shortcuts such as R and /
    // must reach the canvas straight away. The title stays the fallback when no canvas can take focus.
    function returnToDrawing() {
      store.emit("focus-canvas");
      const active = document.activeElement;
      if (!active || active === document.body || active === titleInput) titleButton.focus({ preventScroll: true });
    }

    let committing = false;
    async function commitRename({ fromBlur = false } = {}) {
      if (!editing || committing) return;
      const value = titleInput.value;
      if (value.trim() === currentStem()) {
        endRename();
        if (!fromBlur) returnToDrawing();
        return;
      }
      const checked = validateStem(value);
      if (!checked.ok) {
        if (fromBlur) {
          endRename();
          return;
        }
        showTitleError(checked.reason);
        titleInput.focus({ preventScroll: true });
        return;
      }
      committing = true;
      try {
        const result = await editor.renameOpen(checked.stem);
        if (!result?.ok) {
          const message = result?.message || (result?.code === "exists" || result?.reason === "exists"
            ? "A diagram with this name already exists in this folder."
            : "The diagram could not be renamed.");
          if (fromBlur) {
            endRename();
            toast(message, "error");
            return;
          }
          showTitleError(message);
          titleInput.focus({ preventScroll: true });
          return;
        }
        endRename();
        announce(`Renamed to ${checked.stem}.`);
        if (!fromBlur) returnToDrawing();
        void directory?.refresh?.();
      } finally {
        committing = false;
      }
    }

    titleButton.addEventListener("click", () => void beginRename());
    titleButton.addEventListener("keydown", (event) => {
      if (event.key === "F2") {
        event.preventDefault();
        beginRename();
      }
    });
    titleInput.addEventListener("keydown", (event) => {
      event.stopPropagation();
      if (event.key === "Enter") {
        event.preventDefault();
        void commitRename();
      } else if (event.key === "Escape") {
        event.preventDefault();
        endRename();
        returnToDrawing();
      }
    });
    titleInput.addEventListener("input", () => {
      sizeTitleInput();
      const checked = validateStem(titleInput.value);
      if (!checked.ok && titleInput.value.trim()) showTitleError(checked.reason);
      else if (titleError) showTitleError("");
    });
    titleInput.addEventListener("blur", () => {
      if (editing && !committing) void commitRename({ fromBlur: true });
    });

    function ticketLabel(id) {
      const ticket = tickets.find?.(id);
      return ticket ? { found: true, label: ticket.title ? `${id} ${ticket.title}` : id, ticket } : { found: false, label: `${id} (ticket not found on this board)` };
    }

    function renderTickets(current) {
      const ids = Array.isArray(current.document?.tickets) ? current.document.tickets
        : Array.isArray(current.file?.tickets) ? current.file.tickets : [];
      const signature = `${current.file?.sample ? "sample:" : ""}${ids.map((id) => {
        const info = ticketLabel(id);
        return `${id}:${info.label}:${info.ticket?.column ?? info.ticket?.columnId ?? ""}`;
      }).join("|")}`;
      if (ticketChips.dataset.signature === signature && ticketChips.dataset.open === String(Boolean(current.open))) return;
      ticketChips.dataset.signature = signature;
      ticketChips.dataset.open = String(Boolean(current.open));
      const shown = ids.slice(0, 2);
      const chips = shown.map((id) => {
        const info = ticketLabel(id);
        const status = info.ticket ? tickets.status?.(info.ticket.column ?? info.ticket.columnId) : null;
        const glyph = el("span", { class: "studio-topbar__ticket-status", "aria-hidden": "true" });
        if (status) {
          glyph.style.color = status.color;
          glyph.append(svgEl("svg", { viewBox: "0 0 24 24", width: 14, height: 14, "aria-hidden": "true" },
            svgEl("use", { href: `#${status.icon}` })));
        } else glyph.append(icon("tree-ticket", { size: 13 }));
        return el("button", {
          type: "button",
          class: "studio-chip studio-topbar__ticket",
          "data-found": info.found ? "true" : "false",
          "data-ticket": id,
          title: info.found ? `Open ticket ${info.label}` : info.label,
          "aria-label": info.found ? `Open ticket ${info.label}` : info.label,
          disabled: !info.found || !tickets.open,
          onClick: () => tickets.open?.(id),
        }, glyph, el("span", { class: "studio-topbar__ticket-label" },
          el("span", { class: "studio-topbar__ticket-id", text: id }),
          info.ticket?.title ? " " : null,
          info.ticket?.title ? el("span", { class: "studio-topbar__ticket-title", text: info.ticket.title }) : null,
          !info.found ? el("span", { text: " (not on this board)" }) : null));
      });
      if (ids.length > shown.length) {
        const rest = ids.slice(shown.length);
        const overflow = el("button", {
          type: "button",
          class: "studio-chip studio-topbar__ticket studio-topbar__ticket--more",
          "aria-haspopup": "menu",
          "aria-expanded": "false",
          title: `${rest.length} more linked tickets`,
          text: `+${rest.length}`,
        });
        overflow.addEventListener("click", () => ui?.menu?.(rest.map((id) => {
          const info = ticketLabel(id);
          return { label: info.label, icon: "tree-ticket", disabled: !info.found || !tickets.open, onSelect: () => tickets.open?.(id) };
        }), { anchor: overflow, align: "end", label: "Linked tickets" }));
        chips.push(overflow);
      }
      ticketChips.replaceChildren(...chips);
      ticketChips.hidden = !current.open || !chips.length;
      ticketLink.querySelector("span").hidden = Boolean(chips.length);
      ticketLink.setAttribute("aria-label", chips.length ? "Link to tickets" : "Link to a ticket");
      ticketLink.title = chips.length ? "Link to tickets" : "Link to a ticket";
    }

    function renderCrumbs(current) {
      const path = current.file?.path ?? "";
      const parts = path ? path.split("/").slice(0, -1) : [];
      crumbs.replaceChildren(...parts.flatMap((part, index) => [
        el("button", {
          type: "button",
          class: "studio-topbar__crumb",
          title: `Show ${parts.slice(0, index + 1).join("/")} in the sidebar`,
          onClick: () => revealInSidebar(parts.slice(0, index + 1).join("/")),
        }, part),
        el("span", { class: "studio-topbar__crumb-sep", "aria-hidden": "true" }, icon("chevron-right", { size: 12 })),
      ]));
      crumbs.hidden = true;
    }

    function render() {
      const current = state();
      const open = Boolean(current.open);
      container.dataset.mode = open ? "diagram" : "home";
      sampleReturn.hidden = !current.file?.sample;
      const backLabel = ctx.sample?.backLabel?.() || `Back to ticket ${ctx.sample?.ticket?.() || "AO-007"}`;
      sampleReturn.querySelector("span").textContent = backLabel.startsWith("Back to diagrams") ? "Diagrams" : backLabel.replace(/^Back to ticket\s+/i, "") || "Ticket";
      sampleReturn.setAttribute("aria-label", backLabel);
      ticketLink.hidden = !open;
      homeButton.hidden = !open || Boolean(current.file?.sample);
      const ticketBack = !current.file?.sample && ctx.backLabel?.();
      homeButton.querySelector("span").textContent = ticketBack ? ticketBack.replace(/^Back to ticket\s+/i, "") || "Ticket" : "Diagrams";
      homeButton.title = ticketBack || "All diagrams";
      homeButton.setAttribute("aria-label", ticketBack || "All diagrams");
      homeTitle.hidden = open;
      titleWrap.hidden = !open;
      saveButton.hidden = !open;
      history.hidden = !open;
      zoomGroup.hidden = !open;
      shareButton.hidden = !open;
      moreButton.hidden = !open && !homeItems().length;
      inspectorToggle.hidden = !open;
      newButton.hidden = !open;
      newGroup.hidden = !open;
      sidebarToggle.hidden = !open;
      viewButton.hidden = !open;
      shortcutsButton.hidden = !open;
      zoomButton.hidden = !open;
      titleWrap.setAttribute("aria-label", currentStem(current));
      if (!editing) {
        const stem = currentStem(current);
        titleButton.textContent = stem;
        titleButton.title = canRename(current) ? `${stem} — click or press F2 to rename` : stem;
        titleButton.setAttribute("aria-label", canRename(current) ? `Diagram name: ${stem}. Rename` : `Diagram name: ${stem}`);
        titleButton.dataset.editable = canRename(current) ? "true" : "false";
      }
      renderCrumbs(current);
      const chip = saveChip(current);
      saveButton.hidden = !open || chip.status === "saved" || chip.status === "sample";
      saveButton.dataset.status = chip.status;
      saveButton.querySelector(".studio-topbar__save-label").textContent = chip.label;
      saveButton.title = chip.tip;
      saveButton.setAttribute("aria-label", `${chip.label}. ${chip.tip}`);
      if (open && chip.status !== lastSaveStatus) {
        if (chip.status === "attention") announce(`Needs attention: ${chip.tip}`);
        else if (chip.status === "saved" && lastSaveStatus === "attention") announce("All changes saved.");
        else if (chip.status === "draft" && lastSaveStatus) announce("Draft. This drawing is not saved to a folder yet.");
      }
      lastSaveStatus = open ? chip.status : "";
      undoButton.disabled = !open || !current.history?.canUndo;
      redoButton.disabled = !open || !current.history?.canRedo;
      const zoom = Number(current.view?.zoom) || 1;
      zoomButton.querySelector(".studio-topbar__zoom-value").textContent = `${Math.round(zoom * 100)}%`;
      zoomButton.setAttribute("aria-label", `Zoom ${Math.round(zoom * 100)}%`);
      renderTickets(current);
      const sidebarOpen = layout?.sidebarOpen?.() ?? true;
      const inspectorOpen = layout?.inspectorOpen?.() ?? true;
      sidebarToggle.setAttribute("aria-expanded", sidebarOpen ? "true" : "false");
      sidebarToggle.setAttribute("aria-label", sidebarOpen ? "Hide sidebar" : "Show sidebar");
      sidebarToggle.title = `${sidebarOpen ? "Hide" : "Show"} sidebar (${modKey()}\\)`;
      inspectorToggle.setAttribute("aria-expanded", inspectorOpen ? "true" : "false");
      inspectorToggle.setAttribute("aria-label", inspectorOpen ? "Hide inspector" : "Show inspector");
      inspectorToggle.title = `${inspectorOpen ? "Hide" : "Show"} inspector (${modKey()}⇧\\)`;
    }

    function zoomItems() {
      const current = state();
      const hasSelection = Array.isArray(current.selection) && current.selection.length > 0;
      const view = store?.view ?? {};
      // The canvas's own keys (its shortcut sheet lists the plain key first); the other keys it answers go in the tooltip.
      return [
        { label: "Zoom in", icon: "bar-zoom-in", shortcut: combo("+"), hint: `Also ${combo("mod++")}`, onSelect: () => view.zoomIn?.() },
        { label: "Zoom out", icon: "bar-zoom-out", shortcut: combo("-"), hint: `Also ${combo("mod+-")}`, onSelect: () => view.zoomOut?.() },
        { separator: true },
        { label: "Zoom to 100%", icon: "bar-actual", shortcut: combo("1"), hint: `Also ${combo("shift+0")} or ${combo("mod+0")}`, onSelect: () => view.zoomTo?.(1) },
        { label: "Zoom to fit", icon: "bar-fit", shortcut: combo("0"), hint: `Also ${combo("shift+1")}`, onSelect: () => view.fit?.() },
        { label: "Zoom to selection", icon: "bar-fit-selection", shortcut: combo("2"), hint: `Also ${combo("shift+2")}`, disabled: !hasSelection, onSelect: () => view.fitSelection?.() },
      ];
    }

    function viewItems() {
      const settings = state().settings ?? {};
      const set = (patch) => store?.setSettings?.(patch);
      const theme = settings.theme ?? "auto";
      const items = [];
      if (state().open) {
        items.push(
          { label: "Find…", icon: "canvas-search", shortcut: combo("mod+f"), onSelect: () => store?.emit?.("find") },
          { label: "Mini-map", icon: "bar-grid", shortcut: combo("m"), checked: settings.minimap === true, onSelect: () => set({ minimap: settings.minimap !== true }) },
          { label: "Show grid", icon: "bar-grid", checked: settings.grid !== false, onSelect: () => set({ grid: settings.grid === false }) },
          { label: "Snap to grid", icon: "bar-snap", checked: settings.snap !== false, onSelect: () => set({ snap: settings.snap === false }) },
          { label: "Smart guides", icon: "bar-guides", checked: settings.guides !== false, onSelect: () => set({ guides: settings.guides === false }) },
          { separator: true },
        );
      }
      items.push(
        { heading: "Canvas theme" },
        { label: "Match editor", icon: "bar-theme-auto", checked: theme === "auto", onSelect: () => set({ theme: "auto" }) },
        { label: "Light", icon: "bar-theme-light", checked: theme === "light", onSelect: () => set({ theme: "light" }) },
        { label: "Dark", icon: "bar-theme-dark", checked: theme === "dark", onSelect: () => set({ theme: "dark" }) },
        { separator: true },
        { label: "Show sidebar", icon: "bar-sidebar", shortcut: `${modKey()}\\`, checked: layout?.sidebarOpen?.() ?? true, onSelect: () => layout?.toggleSidebar?.() },
      );
      if (state().open) {
        items.push({ label: "Show inspector", icon: "bar-inspector", shortcut: `${modKey()}⇧\\`, checked: layout?.inspectorOpen?.() ?? true, onSelect: () => layout?.toggleInspector?.() });
      }
      return items;
    }

    function panelItems() {
      const items = [
        { label: "Shapes", icon: "tool-shapes", onSelect: () => ctx.showLibrary?.() },
        { label: "Folders", icon: "tree-folder", onSelect: () => ctx.focusTree?.() },
        { label: "Format", icon: "fmt-sliders", shortcut: `${modKey()}⇧\\`, onSelect: () => ctx.showInspector?.("format") },
        { label: "Outline", icon: "bar-view", onSelect: () => ctx.showInspector?.("outline") },
        { label: "Layers", icon: "fmt-layers", onSelect: () => ctx.showInspector?.("layers") },
      ];
      if (layout?.inspectorOpen?.()) items.push({ label: "Hide panel", icon: "bar-close", onSelect: () => layout.setInspector(false) });
      return items;
    }

    function run(method, ...args) {
      return () => {
        Promise.resolve(editor[method]?.(...args)).catch((error) => toast(error?.message || "That action failed.", "error"));
      };
    }

    function shareItems() {
      const many = (state().document?.pageOrder.length ?? 0) > 1;
      const items = [
        { label: many ? "PNG image — this page" : "PNG image", icon: "bar-image", disabled: !available("png", "exportPng"), onSelect: run("exportPng") },
        { label: many ? "SVG — this page" : "SVG", icon: "bar-svg", disabled: !available("svg", "exportSvg"), onSelect: run("exportSvg", { scope: "current" }) },
        ...(many ? [{ label: "SVG — all pages", icon: "bar-svg", disabled: !available("svg", "exportSvg"), onSelect: run("exportSvg", { scope: "all" }) }] : []),
        { label: many ? "Print — this page" : "Print", icon: "bar-print", shortcut: combo("mod+p"), disabled: !available("print", "print"), onSelect: run("print", { scope: "current" }) },
        ...(many ? [{ label: "Print — all pages", icon: "bar-print", disabled: !available("print", "print"), onSelect: run("print", { scope: "all" }) }] : []),
        { label: "Mermaid text", icon: "bar-code", disabled: !available("mermaidExport", "exportMermaid"), onSelect: run("exportMermaid") },
        { label: "LedgerBoard file", icon: "bar-download", hint: "Download a .ledgerdraw copy", disabled: !available("download", "downloadCopy"), onSelect: run("downloadCopy") },
      ];
      return items;
    }

    function proposalItems() {
      const items = [
        { label: "Import Mermaid…", icon: "bar-import", disabled: !available("mermaidImport", "importMermaid"), onSelect: run("importMermaid") },
        { label: "Paste a proposal…", icon: "bar-proposal", disabled: !available("pasteProposal", "pasteProposal"), onSelect: run("pasteProposal") },
      ];
      if (!ctx.standalone && available("model", "proposeWithModel")) {
        items.push({ label: "Propose with VS Code…", icon: "bar-sparkle", onSelect: run("proposeWithModel") });
      }
      if (!ctx.standalone && available("tidy", "tidyWithCopilot")) {
        items.push({ label: "Tidy with Copilot…", icon: "bar-sparkle", onSelect: run("tidyWithCopilot") });
      }
      return items;
    }

    function versionPanels() {
      const host = ctx.versionHost ?? document.getElementById("studioVersionPanels");
      const panels = ["diagramOneDriveVersions", "diagramDriveVersions", "diagramGithubVersions"]
        .map((id) => document.getElementById(id))
        .filter((panel) => panel && !panel.hidden);
      return { host, panels };
    }

    /**
     * Shows the OneDrive/Google Drive version panels in a dialog. The panels keep their ids and listeners:
     * they are moved into the dialog while it is open and back to their hidden host afterwards. A dialog
     * (rather than a popover) lets the panels ask for confirmation without dismissing themselves.
     */
    function openVersionHistory(returnTo = moreButton) {
      const { host, panels } = versionPanels();
      if (!panels.length || !ui?.dialog?.modal) return false;
      const body = el("div", { class: "studio-versions", "data-testid": "topbar-versions" });
      for (const panel of panels) {
        if (panel.tagName === "DETAILS") panel.open = true;
        body.append(panel);
      }
      void ui.dialog.modal({
        title: "Version history",
        description: state().open
          ? "Keep extra copies of the open diagram in your own cloud storage. Board files are never sent."
          : "Browse the diagram versions kept in your own cloud storage and open one as a local copy. Board files are never sent.",
        body,
        actions: [{ label: "Done", value: "done", primary: true, submit: true }],
        className: "studio-versions-dialog",
      }).then(() => {
        for (const panel of panels) host?.append(panel);
        const active = document.activeElement;
        if ((!active || active === document.body) && returnTo?.isConnected) returnTo.focus({ preventScroll: true });
      });
      return true;
    }

    function revealInSidebar(path) {
      if (layout && !(layout.sidebarOpen?.() ?? true)) layout.toggleSidebar?.();
      layout?.showTab?.("diagrams");
      if (path) directory?.reveal?.(path);
      ctx.focusTree?.();
    }

    async function deleteOpen() {
      const current = state();
      const path = current.file?.path;
      if (!path || !directory) return;
      const stem = currentStem(current);
      const standalone = Boolean(ctx.standalone);
      const ok = await ui?.dialog?.confirm?.({
        title: `Delete “${stem}”?`,
        message: standalone
          ? `This permanently deletes “${stem}” from your folder. This cannot be undone.`
          : `This moves “${stem}” to the trash. You can restore it from there.`,
        confirmLabel: standalone ? "Delete permanently" : "Move to trash",
        danger: true,
      });
      if (ok) await directory.delete(path);
    }

    function moveItems(current) {
      const path = current.file?.path;
      const D = helpers();
      if (!path || !directory || !D.studioTreeMoveTargets) return [];
      const targets = D.studioTreeMoveTargets(directory.state.tree, path, "file");
      if (targets.length <= 1) return [{ label: "No other folders", disabled: true }];
      return targets.map((target) => ({
        label: target.path ? `${"\u2003".repeat(Math.max(0, target.depth - 1))}${target.name}` : "Top level",
        icon: "tree-folder",
        checked: target.current,
        disabled: target.current,
        onSelect: () => void directory.move(path, target.path),
      }));
    }

    /** Opening a file from the device and browsing cloud versions work with or without an open diagram. */
    function fileItems() {
      const items = [];
      if (available("openFile", "openFromDevice")) {
        items.push({ label: "Open a file…", icon: "bar-open-file", onSelect: run("openFromDevice") });
      }
      if (ctx.openOneDrive) {
        items.push({ label: "Open from OneDrive…", icon: "bar-cloud", onSelect: () => ctx.openOneDrive("open", moreButton) });
      }
      if (ctx.openGithub && ctx.githubAvailable?.() !== false) {
        items.push({ label: "Open from GitHub…", icon: "bar-code", onSelect: () => ctx.openGithub("open", moreButton) });
      }
      return items;
    }

    function sampleBack() {
      if (ctx.sample?.backLabel?.().startsWith("Back to diagrams")) {
        if (ctx.closeWithTransition) return ctx.closeWithTransition();
      } else if (ctx.backToTicket?.()) return;
      return ctx.sample?.back?.();
    }

    function homeItems() {
      const items = fileItems();
      if (versionPanels().panels.length) {
        items.push({ label: "Version history…", icon: "bar-history", onSelect: () => openVersionHistory() });
      }
      return items;
    }

    function moreItems() {
      const current = state();
      if (!current.open) return homeItems();
      const file = current.file ?? {};
      const common = [
        { label: "Zoom levels", icon: "bar-zoom-in", items: zoomItems() },
        { label: "View options", icon: "bar-view", items: viewItems() },
        { label: "Find…", icon: "canvas-search", shortcut: combo("mod+f"), onSelect: () => store?.emit?.("find") },
        { label: "Keyboard shortcuts", icon: "bar-keyboard", shortcut: "?", onSelect: () => store?.emit?.("show-shortcuts") },
        ...proposalItems(),
        { separator: true },
        ...panelItems(),
        { separator: true },
        { label: "New diagram", icon: "plus", onSelect: () => newButton.click() },
        { label: "New from template…", icon: "bar-proposal", onSelect: () => void studio.templates?.newFromTemplate({
          store, directory, newDiagram: ctx.newDiagram, folder: studio.templates.currentFolder(directory, store, { open: true }), announce,
        }) },
      ];
      if (file.sample) return [
        ...common,
        { label: "Rename", icon: "tree-rename", shortcut: "F2", onSelect: () => beginRename() },
        { label: "Auto layout…", icon: "canvas-layout", shortcut: combo("mod+alt+l"), onSelect: () => store?.emit?.("auto-layout") },
        { label: "Tidy up", icon: "canvas-tidy", shortcut: combo("mod+alt+t"), onSelect: () => store?.tidy?.() },
        { label: "Clean up connectors", icon: "canvas-clean", shortcut: combo("mod+alt+e"), onSelect: () => store?.cleanConnectors?.() },
        { separator: true },
        { label: ctx.sample?.backLabel?.().startsWith("Back to diagrams") ? "Back to diagrams" : "Back to ticket", icon: "tree-ticket", onSelect: sampleBack },
      ];
      const inFolder = Boolean(file.path && directory);
      const items = [
        ...common,
        { label: "Rename", icon: "tree-rename", shortcut: "F2", disabled: !canRename(current), onSelect: () => beginRename() },
        { label: "Auto layout…", icon: "canvas-layout", shortcut: combo("mod+alt+l"), disabled: Boolean(file.readOnly),
          onSelect: () => store?.emit?.("auto-layout") },
        { label: "Tidy up", icon: "canvas-tidy", shortcut: combo("mod+alt+t"), disabled: Boolean(file.readOnly), onSelect: () => store?.tidy?.() },
        { label: "Clean up connectors", icon: "canvas-clean", shortcut: combo("mod+alt+e"), disabled: Boolean(file.readOnly), onSelect: () => store?.cleanConnectors?.() },
        { label: "Use facing ports", icon: "canvas-connect", checked: current.settings?.facingPorts === true, disabled: Boolean(file.readOnly),
          onSelect: () => store?.setSettings?.({ facingPorts: current.settings?.facingPorts !== true }) },
      ];
      if (inFolder) {
        items.push(
          { label: "Duplicate", icon: "tree-duplicate", onSelect: () => void directory.duplicate(file.path) },
          { label: "Move to", icon: "tree-move", items: moveItems(current) },
          { label: "Show in sidebar", icon: "bar-reveal", onSelect: () => revealInSidebar(file.path) },
        );
      }
      items.push({ separator: true }, ...fileItems());
      if (file.legacy && typeof editor.upgradeLegacy === "function") {
        items.push({
          label: "Upgrade to the new format",
          hint: "Writes an editable .ledgerdraw copy beside the original",
          icon: "bar-upgrade",
          onSelect: run("upgradeLegacy"),
        });
      }
      items.push({ label: "Save a copy as…", icon: "bar-saveas", disabled: !available("saveAs", "saveAs"), onSelect: run("saveAs") });
      if (ctx.openOneDrive) {
        items.push({ label: "Save to OneDrive…", icon: "bar-cloud", onSelect: () => ctx.openOneDrive("save", moreButton) });
      }
      if (ctx.openGithub && ctx.githubAvailable?.() !== false) {
        items.push({ label: "Save to GitHub…", icon: "bar-code", onSelect: () => ctx.openGithub("save", moreButton) });
      }
      if (versionPanels().panels.length) {
        items.push({ label: "Version history…", icon: "bar-history", onSelect: () => openVersionHistory() });
      }
      items.push({ separator: true });
      items.push({ label: "Close diagram", icon: "bar-close", onSelect: () => void (ctx.closeWithTransition?.() ?? editor.closeDiagram?.()) });
      if (inFolder) {
        items.push({ label: ctx.standalone ? "Delete…" : "Move to trash…", icon: "tree-trash", danger: true, onSelect: () => void deleteOpen() });
      }
      return items;
    }

    function openMenu(button, items, label) {
      ui?.menu?.(items, { anchor: button, align: "end", label, returnFocus: button });
    }

    sidebarToggle.addEventListener("click", () => layout?.toggleSidebar?.());
    inspectorToggle.addEventListener("click", () => layout?.toggleInspector?.());
    homeButton.addEventListener("click", () => {
      if (!ctx.backToTicket?.()) void (ctx.closeWithTransition?.() ?? editor.closeDiagram?.());
    });
    sampleReturn.addEventListener("click", sampleBack);
    ticketLink.addEventListener("click", () => {
      const current = state();
      const file = { ...current.file, title: current.document?.title, tickets: current.document?.tickets ?? [] };
      ctx.ticketLinksButton?.(ticketLink, file);
    });
    undoButton.addEventListener("click", () => store?.undo?.());
    redoButton.addEventListener("click", () => store?.redo?.());
    zoomOut.addEventListener("click", () => store?.view?.zoomOut?.());
    zoomFit.addEventListener("click", () => store?.view?.fit?.());
    zoomIn.addEventListener("click", () => store?.view?.zoomIn?.());
    zoomButton.addEventListener("click", () => ui?.menu?.(zoomItems(), { anchor: zoomButton, align: "start", label: "Zoom", returnFocus: zoomButton }));
    viewButton.addEventListener("click", () => openMenu(viewButton, viewItems(), "View options"));
    shareButton.addEventListener("click", () => openMenu(shareButton, shareItems(), "Export and share"));
    moreButton.addEventListener("click", () => openMenu(moreButton, moreItems(), "More actions"));
    shortcutsButton.addEventListener("click", () => store?.emit?.("show-shortcuts"));
    newButton.addEventListener("click", () => void (ctx.newDiagram ? ctx.newDiagram() : directory?.newDiagram?.()));
    studio.templates?.bindMenu?.(newButton, newMenu, {
      align: "end",
      blank: () => newButton.click(),
      template: () => void studio.templates.newFromTemplate({
        store, directory, newDiagram: ctx.newDiagram, folder: studio.templates.currentFolder(directory, store, { open: true }), announce,
      }),
    });
    saveButton.addEventListener("click", () => {
      const chip = saveChip(state());
      if (chip.status === "draft") {
        openMenu(saveButton, [
          ...(ctx.openProjectPlace ? [{ label: "Choose where to save", icon: "bar-cloud", onSelect: () => ctx.openProjectPlace() }] : []),
          { label: "Save a copy as…", icon: "bar-saveas", disabled: !available("saveAs", "saveAs"), onSelect: run("saveAs") },
          { label: "Download .ledgerdraw copy", icon: "bar-download", disabled: !available("download", "downloadCopy"), onSelect: run("downloadCopy") },
          ...(ctx.openOneDrive ? [{ label: "Save to OneDrive…", icon: "bar-cloud", onSelect: () => ctx.openOneDrive("save", saveButton) }] : []),
          ...(ctx.openGithub && ctx.githubAvailable?.() !== false ? [{ label: "Save to GitHub…", icon: "bar-code", onSelect: () => ctx.openGithub("save", saveButton) }] : []),
        ], "Keep this draft");
      } else if (chip.status === "dirty" || chip.status === "attention") {
        void Promise.resolve(editor.flush?.() ?? editor.save?.()).then(() => announce(saveChip(state()).tip));
        if (chip.status === "attention") {
          const banner = document.querySelector('#studioBanners .studio-banner button, #studioBanners .studio-banner');
          banner?.focus?.();
        }
      } else {
        announce(chip.tip);
      }
    });

    // Left and Right move between the bar's controls, as in a toolbar; Tab still works.
    container.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      const target = event.target;
      if (!(target instanceof HTMLElement) || target.matches("input, textarea, [contenteditable]")) return;
      const controls = [...container.querySelectorAll("button")].filter((node) => !node.disabled && node.offsetParent !== null);
      const index = controls.indexOf(target);
      if (index < 0) return;
      event.preventDefault();
      const next = controls[(index + (event.key === "ArrowRight" ? 1 : -1) + controls.length) % controls.length];
      next?.focus();
    });

    if (store?.subscribe) {
      cleanups.push(store.subscribe(() => render(), ["open", "file", "save", "history", "view", "document", "selection", "settings"]));
    }
    if (store?.on) {
      cleanups.push(store.on("rename-focus", () => {
        // Wait for the open state to render before swapping in the input.
        root.requestAnimationFrame?.(() => beginRename()) ?? beginRename();
      }));
    }
    if (layout?.subscribe) cleanups.push(layout.subscribe(() => render()));
    if (directory?.subscribe) cleanups.push(directory.subscribe(() => renderTickets(state())));
    const versionHost = ctx.versionHost ?? document.getElementById("studioVersionPanels");
    if (versionHost && typeof MutationObserver === "function") {
      const watcher = new MutationObserver(() => render());
      watcher.observe(versionHost, { subtree: true, attributes: true, attributeFilter: ["hidden"] });
      cleanups.push(() => watcher.disconnect());
    }

    const api = {
      render,
      rename: beginRename,
      openVersionHistory,
      destroy() {
        for (const cleanup of cleanups.splice(0)) cleanup?.();
        container.replaceChildren();
        container.classList.remove("studio-topbar--ready");
        delete container.__studioTopbar;
      },
    };
    container.__studioTopbar = api;

    render();
    return api;
  }

  studio.topbar = { mount: mountTopbar, saveChip };
})(typeof window !== "undefined" ? window : globalThis);
