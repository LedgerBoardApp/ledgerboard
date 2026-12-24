/**
 * LedgerBoard Diagram Studio shell (`LedgerBoardDiagramGallery`).
 *
 * `create()` builds the diagram directory model and mounts every Studio surface
 * around the canvas: the tree sidebar, the top bar and Home, plus the library,
 * inspector and pages panels. It owns the sidebar tabs, the sidebar and inspector
 * collapse state and width, the Home ⇄ canvas switch, ticket integration and the
 * web app's `/diagram/#d=<document id>` addresses, and keeps the public API that
 * `app.js` uses (`start`, `showForTicket`, `refreshContext`, `updateView`,
 * `onDocumentChange`).
 *
 * Ids added inside the shell: `#studioTabDiagrams` and `#studioTabShapes` (sidebar
 * tabs) and `#studioSidebarResize` (the sidebar width separator).
 */
(function defineDiagramGallery(root) {
  "use strict";

  const LAYOUT_KEY = "ledgerboard.studio.layout";
  const NARROW_QUERY = "(max-width: 720px)";
  const MIN_SIDEBAR = 220;
  const MAX_SIDEBAR = 440;
  const RESIZE_STEP = 16;
  const TABS = ["diagrams", "shapes"];

  function storage() {
    try {
      return root.localStorage ?? null;
    } catch {
      return null;
    }
  }

  function readLayout() {
    try {
      const saved = JSON.parse(storage()?.getItem(LAYOUT_KEY) ?? "null");
      if (!saved || typeof saved !== "object") return {};
      return {
        sidebar: typeof saved.sidebar === "boolean" ? saved.sidebar : undefined,
        inspector: typeof saved.inspector === "boolean" ? saved.inspector : undefined,
        tab: TABS.includes(saved.tab) ? saved.tab : undefined,
        width: Number.isFinite(saved.width) ? saved.width : undefined,
      };
    } catch {
      return {};
    }
  }

  function writeLayout(value) {
    try {
      storage()?.setItem(LAYOUT_KEY, JSON.stringify(value));
    } catch {
      // Storage can be full or disabled; the layout then lasts for this session only.
    }
  }

  function isEditable(target) {
    return Boolean(target?.isContentEditable || target?.matches?.("input, textarea, select"));
  }

  function maxSidebar() {
    const viewport = root.innerWidth || 1280;
    return Math.max(MIN_SIDEBAR, Math.min(MAX_SIDEBAR, Math.round(viewport * 0.4)));
  }

  function clampWidth(width) {
    return Math.max(MIN_SIDEBAR, Math.min(maxSidebar(), Math.round(width)));
  }

  function safely(label, task) {
    try {
      return task();
    } catch (error) {
      root.console?.error?.(`Diagram Studio: ${label} failed`, error);
      return null;
    }
  }

  /**
   * Sidebar/inspector visibility, the active sidebar tab and the sidebar width.
   * Wide layouts remember the choice; at narrow widths both panels are overlays
   * that open one at a time and start closed.
   */
  function createLayout({ section, store, announce }) {
    const byId = (id) => root.document.getElementById(id);
    const listeners = new Set();
    const saved = readLayout();
    const prefs = {
      sidebar: saved.sidebar ?? true,
      inspector: saved.inspector ?? (root.innerWidth || 1280) >= 1100,
      tab: saved.tab ?? "diagrams",
      width: saved.width ?? null,
    };
    const media = root.matchMedia?.(NARROW_QUERY) ?? null;
    let narrow = Boolean(media?.matches);
    let overlay = null;
    let homeSidebar = false;

    const isOpen = () => Boolean(store?.getState?.().open);
    const sidebarOpen = () => (!isOpen() ? homeSidebar : narrow ? overlay === "sidebar" : prefs.sidebar);
    const inspectorOpen = () => (narrow ? overlay === "inspector" : prefs.inspector);
    const persist = () => writeLayout(prefs);

    function width() {
      if (prefs.width) return clampWidth(prefs.width);
      const measured = byId("studioSidebar")?.getBoundingClientRect?.().width;
      return clampWidth(measured || 288);
    }

    function apply() {
      if (!section) return;
      const home = !isOpen();
      section.dataset.sidebar = sidebarOpen() ? "expanded" : "collapsed";
      section.dataset.inspector = !home && inspectorOpen() ? "expanded" : "collapsed";
      section.dataset.home = String(home);
      section.dataset.narrow = String(narrow);
      if (prefs.width && !narrow) section.style.setProperty("--studio-sidebar-width", `${clampWidth(prefs.width)}px`);
      else section.style.removeProperty("--studio-sidebar-width");
    }

    function notify() {
      apply();
      for (const listener of [...listeners]) {
        try {
          listener();
        } catch (error) {
          root.console?.error?.(error);
        }
      }
    }

    /** Moves focus out of a panel that is about to hide so it never lands on the body. */
    function rescueFocus(panelId, toggleId) {
      const panel = byId(panelId);
      if (!panel?.contains(root.document.activeElement)) return null;
      return () => {
        const toggle = !isOpen() && panelId === "studioSidebar"
          ? root.document.querySelector('[data-testid="home-folders"]') : byId(toggleId);
        if (toggle && toggle.offsetParent !== null) toggle.focus({ preventScroll: true });
        else byId("studioCanvas")?.focus({ preventScroll: true });
      };
    }

    function setSidebar(open, { quiet = false } = {}) {
      if (open === sidebarOpen()) return;
      const restore = open ? null : rescueFocus("studioSidebar", "studioSidebarToggle");
      if (!isOpen()) {
        homeSidebar = open;
        if (narrow) overlay = open ? "sidebar" : null;
      } else if (narrow) overlay = open ? "sidebar" : null;
      else {
        prefs.sidebar = open;
        persist();
      }
      notify();
      restore?.();
      if (!quiet) announce?.(open ? "Sidebar shown." : "Sidebar hidden.");
    }

    function setInspector(open, { quiet = false } = {}) {
      if (open === inspectorOpen()) return;
      const restore = open ? null : rescueFocus("studioInspector", "studioInspectorToggle");
      if (narrow) overlay = open ? "inspector" : null;
      else {
        prefs.inspector = open;
        persist();
      }
      notify();
      restore?.();
      if (!quiet) announce?.(open ? "Inspector shown." : "Inspector hidden.");
    }

    function showTab(tab) {
      if (!TABS.includes(tab) || prefs.tab === tab) return;
      prefs.tab = tab;
      persist();
      notify();
    }

    function setWidth(value, { persist: keep = true } = {}) {
      const next = clampWidth(value);
      if (next === prefs.width && !keep) return;
      prefs.width = next;
      if (keep) persist();
      notify();
    }

    function resetWidth() {
      prefs.width = null;
      persist();
      notify();
      announce?.("Sidebar width reset.");
    }

    function closeOverlays() {
      if (!narrow || !overlay) return false;
      const which = overlay;
      if (which === "sidebar") setSidebar(false, { quiet: true });
      else setInspector(false, { quiet: true });
      return true;
    }

    function onMedia(event) {
      narrow = Boolean(event.matches);
      overlay = null;
      notify();
    }
    media?.addEventListener?.("change", onMedia);

    apply();
    return {
      sidebarOpen,
      inspectorOpen,
      toggleSidebar: () => setSidebar(!sidebarOpen()),
      toggleInspector: () => setInspector(!inspectorOpen()),
      setSidebar,
      setInspector,
      showTab,
      tab: () => prefs.tab,
      isNarrow: () => narrow,
      overlay: () => (narrow ? overlay : null),
      closeOverlays,
      width,
      setWidth,
      resetWidth,
      apply,
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      destroy() {
        listeners.clear();
        media?.removeEventListener?.("change", onMedia);
      },
    };
  }

  root.LedgerBoardStudio?.dom?.registerIcons?.({
    "shell-diagrams": { paths: ["M3.5 3.8H9V8.8H3.5Z", "M11 11.2H16.5V16.2H11Z", "M6.2 8.8V13.7H11"] },
    "shell-shapes": {
      paths: [
        "M3.5 3.5H9V9H3.5Z",
        { d: "M14.2 3.3A2.95 2.95 0 1 0 14.2 9.2A2.95 2.95 0 1 0 14.2 3.3Z" },
        "M6.3 11.2L9.4 16.5H3.2Z",
        "M11.5 13.8H17",
        "M14.25 11V16.6",
      ],
    },
    "shell-link": { viewBox: "0 0 30 24", paths: ["M13 16a6 6 0 0 1 0-8l4-4a6 6 0 0 1 8.5 8.5l-3 3", "M17 8a6 6 0 0 1 0 8l-4 4a6 6 0 0 1-8.5-8.5l3-3"] },
  });

  function create({ editor, standalone = false, openOneDrive, openGithub, githubAvailable, findTicket, openTicket, allTickets, ticketStatus, ticketLinks, linkTicket, showView, showToast, sample, onLinkedTickets, backToTicket, backLabel } = {}) {
    const studio = root.LedgerBoardStudio ?? {};
    const model = root.LedgerBoardDiagram ?? {};
    const { el, icon, svgEl } = studio.dom ?? {};
    const byId = (id) => root.document.getElementById(id);
    const section = byId("diagramsView");
    const store = editor?.store ?? null;
    const announce = (message) => {
      if (message) studio.ui?.announce?.(message);
    };
    const toast = (message, tone = "info") => {
      if (message) showToast?.(message, tone);
    };
    const tickets = {
      find(id) {
        try {
          return id ? findTicket?.(id) ?? null : null;
        } catch {
          return null;
        }
      },
      open: (id) => openTicket?.(id),
      all: () => allTickets?.() ?? [],
      status: (id) => ticketStatus?.(id) ?? { icon: "board-custom", color: "var(--ink-3)" },
      linked: (file) => ticketLinks?.(file) ?? [],
      link: (file, id, linked) => linkTicket?.(file, id, linked),
    };
    const directory = safely("directory", () => studio.directory?.create?.({
      editor,
      request: (type, payload) => editor.request(type, payload),
      standalone,
      showToast: toast,
    })) ?? null;
    const layout = createLayout({ section, store, announce });
    const mounted = {};
    const cleanups = [];
    let started = false;
    let starting = null;
    let tabs = [];
    let resizeHandle = null;
    let wasOpen = null;
    let sampleTreeChanged = false;

    // ---- Directory start (lazy: the folder is read the first time Diagrams shows) ----

    function ensureStarted() {
      if (sample?.active()) return Promise.resolve();
      if (started) return starting ?? Promise.resolve();
      if (!directory) return Promise.resolve();
      started = true;
      starting = directory.refresh().finally(() => { starting = null; });
      return starting;
    }

    async function refreshNow() {
      if (sample?.active()) return Promise.resolve();
      if (!directory) return;
      if (starting) return starting;
      started = true;
      await directory.refresh();
    }

    // ---- Mounting ----

    function mountPart(name, id, ctx) {
      const container = byId(id);
      const part = studio[name];
      if (!container || typeof part?.mount !== "function") return null;
      return safely(`${name} mount`, () => part.mount({ ...ctx, root: container })) ?? null;
    }

    function focusTree() {
      layout.showTab("diagrams");
      layout.setSidebar(true, { quiet: true });
      if (sample?.active()) byId("studioTreePanel")?.querySelector(".studio-sample-diagrams button")?.focus();
      else mounted.tree?.focus?.();
    }

    function revealInSidebar(path) {
      layout.showTab("diagrams");
      layout.setSidebar(true, { quiet: true });
      if (path) directory?.reveal?.(path);
      mounted.tree?.focus?.();
    }

    /** The canvas dock's "More shapes…": the sidebar on its Shapes tab, ready to search. */
    function showLibrary() {
      layout.showTab("shapes");
      layout.setSidebar(true, { quiet: true });
      mounted.library?.focusSearch?.();
    }

    async function newDiagram(options = {}) {
      if (sample?.active()) {
        return sample.new?.(options) ?? Promise.resolve({ ok: false, reason: "sample" });
      }
      await ensureStarted();
      if (standalone && directory?.state.rootAvailable === false) options = { ...options, draft: true };
      if (directory?.newDiagram) return directory.newDiagram(options);
      return editor?.createNew?.(options);
    }

    async function newFromStart() {
      await ensureStarted();
      return newDiagram({ draft: !directory?.state.rootAvailable });
    }

    // ---- Shapes on Home ----
    // With no diagram open a shape cannot be placed anywhere, so picking one starts a new diagram with
    // it instead of doing nothing. The note says so before anyone tries.

    let shapesNote = null;
    let startingWithShape = false;

    function nextFrame() {
      return new Promise((resolve) => {
        if (typeof root.requestAnimationFrame === "function") root.requestAnimationFrame(() => resolve());
        else root.setTimeout(resolve, 0);
      });
    }

    function canvasCentre(state) {
      const view = state.view ?? { x: 0, y: 0, zoom: 1 };
      const zoom = view.zoom || 1;
      let size = null;
      try {
        size = store?.canvas?.size?.();
      } catch {
        size = null;
      }
      if (!size?.width || !size?.height) {
        const rect = byId("studioCanvasHost")?.getBoundingClientRect?.();
        size = rect?.width && rect?.height ? rect : { width: 960, height: 640 };
      }
      return [Math.round(view.x + size.width / 2 / zoom), Math.round(view.y + size.height / 2 / zoom)];
    }

    async function startWithShape(ref) {
      if (!ref || !store || startingWithShape || store.getState().document) return false;
      startingWithShape = true;
      try {
        const result = await newDiagram();
        if (!result?.ok) return false;
        await nextFrame();
        const state = store.getState();
        if (!state.document) return false;
        return Boolean(store.insertShape?.(ref, { at: canvasCentre(state) })?.ok);
      } finally {
        startingWithShape = false;
      }
    }

    function homeShape(event) {
      if (store?.getState?.().document) return null;
      const item = event.target.closest?.(".studio-lib-item[data-ref]");
      if (item) return item.dataset.ref;
      if (event.type === "keydown" && event.target.id === "studioLibrarySearch" && event.target.value.trim()) {
        const first = [...byId("studioLibraryPanel").querySelectorAll(".studio-lib-item[data-ref]")]
          .find((node) => !node.hidden && node.getClientRects().length);
        return first?.dataset.ref ?? null;
      }
      return null;
    }

    function onHomeShapeClick(event) {
      const ref = homeShape(event);
      if (!ref) return;
      event.preventDefault();
      event.stopPropagation();
      void startWithShape(ref);
    }

    function onHomeShapeKey(event) {
      const onItem = event.key === "Enter" || (event.key === " " && event.target.id !== "studioLibrarySearch");
      if (!onItem || event.altKey || event.ctrlKey || event.metaKey) return;
      const ref = homeShape(event);
      if (!ref) return;
      event.preventDefault();
      event.stopPropagation();
      void startWithShape(ref);
    }

    function buildShapesNote() {
      const library = byId("studioLibraryPanel");
      if (!library || !el) return;
      shapesNote = el("p", { id: "studioShapesNote", class: "studio-shapes-note", hidden: true },
        icon?.("home-sparkle", { size: 16 }), el("span", { text: "Pick a shape to start a new diagram with it." }));
      library.before(shapesNote);
      library.addEventListener("click", onHomeShapeClick, true);
      library.addEventListener("keydown", onHomeShapeKey, true);
      cleanups.push(() => {
        library.removeEventListener("click", onHomeShapeClick, true);
        library.removeEventListener("keydown", onHomeShapeKey, true);
        library.removeAttribute("aria-describedby");
        shapesNote?.remove();
      });
    }

    function renderShapesNote() {
      const library = byId("studioLibraryPanel");
      if (!shapesNote || !library) return;
      const show = layout.tab() === "shapes" && !store?.getState?.().document;
      shapesNote.hidden = !show;
      if (show) library.setAttribute("aria-describedby", "studioShapesNote");
      else library.removeAttribute("aria-describedby");
    }

    function mountAll() {
      if (!section || !store) return;
      const base = { store, editor, announce, showToast: toast, standalone, directory, tickets, layout, sample, ticketLinksButton, backToTicket, backLabel,
        openOneDrive: standalone ? openOneDrive : undefined, openGithub, githubAvailable };
      mounted.tree = directory ? mountPart("tree", "studioTreePanel", base) : null;
      mounted.topbar = mountPart("topbar", "studioTopbar", {
        ...base,
        versionHost: byId("studioVersionPanels"),
        focusTree,
        newDiagram,
      });
      mounted.home = mountPart("home", "studioHome", { ...base, newDiagram, revealInSidebar, focusTree,
        hasVersionHistory: () => ["diagramOneDriveVersions", "diagramDriveVersions", "diagramGithubVersions"]
          .some(id => byId(id) && !byId(id).hidden),
        openVersionHistory: (anchor) => mounted.topbar?.openVersionHistory?.(anchor) });
      mounted.library = mountPart("library", "studioLibraryPanel", { ...base, startWithShape });
      mounted.inspector = mountPart("inspector", "studioInspector", base);
      mounted.pages = mountPart("pages", "studioPages", base);
    }

    // ---- Sidebar tabs ----

    function buildTabs() {
      const host = byId("studioSidebarTabs");
      if (!host || !el) return;
      const make = (tab, label, glyph, panelId, id) => {
        const button = el("button", {
          type: "button",
          role: "tab",
          id,
          class: "studio-tab",
          "aria-controls": panelId,
          "data-tab": tab,
          "data-testid": `sidebar-tab-${tab}`,
        }, icon?.(glyph, { size: 16 }), el("span", { class: "studio-tab__label", text: label }));
        button.addEventListener("click", () => selectTab(tab));
        return button;
      };
      tabs = [
        make("diagrams", "Diagrams", "shell-diagrams", "studioTreePanel", "studioTabDiagrams"),
        make("shapes", "Shapes", "shell-shapes", "studioLibraryPanel", "studioTabShapes"),
      ];
      host.replaceChildren(...tabs);
      host.addEventListener("keydown", (event) => {
        const index = tabs.indexOf(event.target);
        if (index < 0) return;
        let next = null;
        if (event.key === "ArrowRight" || event.key === "ArrowDown") next = (index + 1) % tabs.length;
        else if (event.key === "ArrowLeft" || event.key === "ArrowUp") next = (index - 1 + tabs.length) % tabs.length;
        else if (event.key === "Home") next = 0;
        else if (event.key === "End") next = tabs.length - 1;
        if (next === null) return;
        event.preventDefault();
        selectTab(tabs[next].dataset.tab);
        tabs[next].focus();
      });
      byId("studioTreePanel")?.setAttribute("aria-labelledby", "studioTabDiagrams");
      byId("studioLibraryPanel")?.setAttribute("aria-labelledby", "studioTabShapes");
    }

    function selectTab(tab) {
      layout.showTab(tab);
      if (tab === "diagrams") void ensureStarted();
    }

    function renderTabs() {
      const current = layout.tab();
      for (const button of tabs) {
        const selected = button.dataset.tab === current;
        button.setAttribute("aria-selected", String(selected));
        button.tabIndex = selected ? 0 : -1;
      }
      const tree = byId("studioTreePanel");
      const library = byId("studioLibraryPanel");
      const note = byId("studioSampleTreeNote");
      if (tree) tree.hidden = current !== "diagrams";
      if (library) library.hidden = current !== "shapes";
      if (note) note.hidden = !sample?.active() || current !== "diagrams";
      renderSampleTree();
    }

    function renderSampleTree() {
      const panel = byId("studioTreePanel");
      if (!panel) return;
      const real = panel.querySelector(".studio-tree");
      let list = panel.querySelector(".studio-sample-diagrams");
      if (!sample?.active()) {
        if (real) real.hidden = false;
        list?.remove();
        return;
      }
      if (real) real.hidden = true;
      if (!list) {
        list = el("div", { class: "studio-sample-diagrams", "aria-label": "Sample diagrams" });
        panel.append(list);
      }
      const files = sample.files?.() ?? [];
      const signature = files.map((file) => `${file.fileId}:${file.title}`).join("|");
      if (list.dataset.signature === signature) return;
      list.dataset.signature = signature;
      list.replaceChildren(...files.map((file) => el("button", {
        type: "button", class: "studio-btn studio-btn--ghost",
        "aria-label": `Open ${file.title}`,
        onClick: () => sample.open?.(file.id),
      }, icon("shell-diagrams", { size: 16 }), file.title)));
    }

    function ticketLinksButton(anchor, file) {
      const list = tickets.all();
      const linked = new Set(tickets.linked(file));
      const content = el("div", { class: "studio-ticket-links" },
        el("p", { text: "Which tickets should show it?" }),
        ...(list.length ? list.map((ticket) => {
          const checkbox = el("input", { type: "checkbox", checked: linked.has(ticket.id) });
          let revision = 0;
          checkbox.setAttribute("aria-label", `${ticket.id}: ${ticket.title}`);
          checkbox.addEventListener("change", () => {
            const checked = checkbox.checked;
            const turn = ++revision;
            void Promise.resolve(tickets.link?.(file, ticket.id, checked)).then((ok) => {
              if (!ok && turn === revision) checkbox.checked = !checked;
            });
          });
          const status = tickets.status(ticket.column);
          const glyph = el("span", { class: "studio-ticket-status", "aria-hidden": "true" });
          glyph.style.color = status.color;
          glyph.append(svgEl("svg", { viewBox: "0 0 24 24", width: 16, height: 16, "aria-hidden": "true" },
            svgEl("use", { href: `#${status.icon}` })));
          glyph.dataset.status = ticket.column || "inbox";
          return el("label", {}, glyph, el("span", { class: "studio-ticket-number", text: ticket.id }),
            el("span", { class: "studio-ticket-title", text: ticket.title }), checkbox);
        }) : [el("p", { text: "No open tickets on this board." })]));
      studio.ui?.popover?.(content, { anchor, align: "end", label: "Which tickets should show it?", returnFocus: anchor });
    }

    // ---- Sidebar width ----

    function buildResizer() {
      const sidebar = byId("studioSidebar");
      if (!sidebar || !el) return;
      resizeHandle = el("div", {
        class: "studio-resize",
        id: "studioSidebarResize",
        role: "separator",
        tabindex: "0",
        "aria-orientation": "vertical",
        "aria-label": "Resize sidebar",
        "aria-controls": "studioSidebar",
        "aria-valuemin": String(MIN_SIDEBAR),
        title: "Drag to resize the sidebar. Double-click to reset.",
        "data-testid": "sidebar-resize",
      });
      sidebar.append(resizeHandle);
      let drag = null;
      resizeHandle.addEventListener("pointerdown", (event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        drag = { id: event.pointerId, left: sidebar.getBoundingClientRect().left };
        resizeHandle.setPointerCapture?.(event.pointerId);
        section.classList.add("is-resizing");
      });
      resizeHandle.addEventListener("pointermove", (event) => {
        if (drag?.id !== event.pointerId) return;
        layout.setWidth(event.clientX - drag.left, { persist: false });
      });
      const finish = (event) => {
        if (drag?.id !== event.pointerId) return;
        drag = null;
        section.classList.remove("is-resizing");
        layout.setWidth(layout.width());
      };
      resizeHandle.addEventListener("pointerup", finish);
      resizeHandle.addEventListener("pointercancel", finish);
      resizeHandle.addEventListener("dblclick", () => layout.resetWidth());
      resizeHandle.addEventListener("keydown", (event) => {
        const step = event.shiftKey ? RESIZE_STEP * 4 : RESIZE_STEP;
        let next = null;
        if (event.key === "ArrowLeft") next = layout.width() - step;
        else if (event.key === "ArrowRight") next = layout.width() + step;
        else if (event.key === "Home") next = MIN_SIDEBAR;
        else if (event.key === "End") next = maxSidebar();
        else if (event.key === "Enter") {
          event.preventDefault();
          layout.resetWidth();
          return;
        }
        if (next === null) return;
        event.preventDefault();
        layout.setWidth(next);
      });
    }

    function renderResizer() {
      if (!resizeHandle) return;
      resizeHandle.setAttribute("aria-valuemax", String(maxSidebar()));
      resizeHandle.setAttribute("aria-valuenow", String(layout.width()));
      resizeHandle.hidden = layout.isNarrow() || !layout.sidebarOpen();
    }

    // ---- Home ⇄ canvas ----

    function syncHome() {
      const open = Boolean(store?.getState?.().open);
      const home = byId("studioHome");
      const stage = byId("studioStage");
      const active = root.document.activeElement;
      if (home) home.hidden = open;
      for (const id of ["studioCanvasHost", "studioDock", "studioPages"]) {
        const node = byId(id);
        if (node) node.inert = !open;
      }
      layout.apply();
      renderShapesNote();
      const changed = wasOpen !== null && wasOpen !== open;
      wasOpen = open;
      if (!changed || !section || section.hidden) return;
      const lost = !active || active === root.document.body || !active.isConnected;
      if (open) {
        layout.closeOverlays();
        const keep = isEditable(active) || active?.closest?.("dialog");
        if (!keep) byId("studioCanvas")?.focus({ preventScroll: true });
      } else if (lost || (stage?.contains(active) && !home?.contains(active))) {
        mounted.home?.focus?.();
      }
    }

    // ---- Keyboard ----

    function onKeydown(event) {
      if (!section || section.hidden || event.defaultPrevented) return;
      if (event.key === "Escape" && layout.overlay()) {
        if (root.document.querySelector(".studio-menu, .studio-popover, dialog:modal")) return;
        if (layout.closeOverlays()) event.preventDefault();
        return;
      }
      if (isEditable(event.target) || event.altKey) return;
      if ((event.ctrlKey || event.metaKey) && (event.code === "Backslash" || event.key === "\\" || event.key === "|")) {
        event.preventDefault();
        if (event.shiftKey) {
          if (store?.getState?.().open) layout.toggleInspector();
        } else layout.toggleSidebar();
      }
    }

    function onStagePointer(event) {
      if (!layout.overlay()) return;
      const sidebar = byId("studioSidebar");
      const inspector = byId("studioInspector");
      if (sidebar?.contains(event.target) || inspector?.contains(event.target)) return;
      layout.closeOverlays();
    }

    // ---- Tickets ----

    async function showForTicket(ticketId) {
      if (sample?.active()) { sample.back?.(); return; }
      showView?.("diagrams");
      await ensureStarted();
      layout.showTab("diagrams");
      directory?.setFilter?.({ ticketId, returnTicket: ticketId, text: "" });
      const ticket = tickets.find(ticketId);
      announce(`Showing diagrams linked to ${ticketId}${ticket?.title ? `, ${ticket.title}` : ""}.`);
      if (store?.getState?.().open) {
        const closed = await editor.closeDiagram?.();
        if (!closed) {
          mounted.tree?.focus?.();
          return;
        }
      }
      mounted.home?.focus?.();
    }

    function refreshContext() {
      if (sample?.active()) return;
      directory?.setFilter?.({});
      mounted.topbar?.render?.();
      mounted.home?.render?.();
      if (started) {
        void directory?.refresh?.();
        void editor?.packs?.refresh?.();
      }
    }

    // ---- Host-driven reveal (VS Code "Show in Diagrams", file links) ----

    async function reveal(file) {
      showView?.("diagrams");
      if (directory && (!started || directory.state.status !== "ready")) await refreshNow();
      if (!file) return false;
      const node = file.fileId ? directory?.findByFileId?.(file.fileId) : null;
      if (node) {
        layout.showTab("diagrams");
        directory.reveal(node.path);
        const result = await editor.openEntry?.(node.file);
        return Boolean(result?.ok);
      }
      if (file.source !== undefined && await editor.closeDiagram?.()) {
        return Boolean(editor.openFile?.({ ...file, gallery: false }));
      }
      return false;
    }

    function handleHostMessage(message) {
      if (sample?.active()) {
        if (message?.type === "diagramTreeChanged") sampleTreeChanged = true;
        return false;
      }
      return Boolean(directory?.handleHostMessage?.(message));
    }

    // ---- Web app addresses: /diagram/#d=<document id> ----

    const routes = root.LedgerBoardDiagramAssets.navigation(standalone);
    const { base, entryHashes: ENTRY_HASHES, isDiagramPath, locationFor, initialView } = routes;
    let accepted = null;
    let navigation = 0;
    let resolving = false;
    let documentRoute = null;
    let followedUrl = null;

    function routeOf(id) {
      return id && model.diagramRouteId ? model.diagramRouteId(`#d=${id}`) : null;
    }

    function writeLocation(view, { replace = false, anchor } = {}) {
      if (!base) return;
      const url = locationFor(view === "home" && (anchor !== undefined || routes.aboutAnchor() !== null)
        ? (anchor === undefined ? routes.aboutAnchor() || "home" : anchor || "home") : view);
      if (view === "diagrams" && documentRoute) url.hash = `d=${documentRoute}`;
      if (url.href === root.location.href) return;
      const index = (accepted?.index ?? 0) + Number(!replace);
      if (replace) root.history.replaceState({ diagramIndex: index }, "", url);
      else root.history.pushState({ diagramIndex: index }, "", url);
      accepted = { index, url: url.href };
      followedUrl = url.href;
      routes.syncCanonical();
    }

    function restoreLocation(index) {
      const delta = Number.isInteger(index) ? accepted.index - index : 0;
      if (delta) root.history.go(delta);
      else root.history.replaceState({ diagramIndex: accepted.index }, "", accepted.url);
      toast("The open diagram draft was kept. Save or open a copy before switching diagrams.", "warning");
    }

    function updateView(view, { anchor } = {}) {
      if (sample?.active()) return;
      navigation += 1;
      resolving = false;
      if (view !== "diagrams") documentRoute = null;
      if (standalone) writeLocation(view, { anchor });
    }

    function onDocumentChange(visible) {
      if (sample?.active()) return;
      const { id, gallery } = editor?.current?.() ?? {};
      const next = gallery ? routeOf(id) : null;
      if (next === documentRoute) return;
      documentRoute = next;
      if (visible && !resolving) writeLocation("diagrams");
    }

    /**
     * Opens the one diagram whose document id the address names. Resolves to "opened", "missing" (no unique
     * match), "failed" (the folder or file could not be read; already reported), "kept" (the open draft was
     * kept and the address restored) or "stale" (a newer navigation took over).
     */
    async function openRoute(target, turn, index) {
      if (!directory) return "missing";
      await refreshNow();
      if (turn !== navigation) return "stale";
      const state = directory.state;
      if (state.status !== "ready") {
        toast(state.error || "The diagram folder could not be read. Open a file from the gallery.", "warning");
        return "failed";
      }
      const files = (model.studioTreeFiles?.(state.tree) ?? []).map((node) => node.file);
      const metadata = state.truncated ? new Map() : await directory.readMetadata(files);
      if (turn !== navigation) return "stale";
      if (editor.hasUnsavedWork?.()) {
        restoreLocation(index);
        return "kept";
      }
      const entries = files.map((file) => {
        const found = metadata.get(file.fileId);
        return { ...file, metadata: found?.readable ? { id: found.id } : undefined };
      });
      const found = model.resolveDiagramRoute?.(entries, target, state.truncated) ?? null;
      if (!found) return "missing";
      const result = await editor.openEntry?.(found);
      if (turn !== navigation) return "stale";
      if (result?.reason === "cancelled") {
        restoreLocation(index);
        return "kept";
      }
      if (!result?.ok) return "failed";
      if (routeOf(editor.current?.().id) !== target) {
        toast("The requested diagram changed while opening. Open a file from the gallery.", "warning");
        return "failed";
      }
      directory.reveal?.(found.path);
      return "opened";
    }

    async function followLocation() {
      if (routes.sampleRoute()) return;
      const turn = ++navigation;
      const index = root.history.state?.diagramIndex;
      const url = root.location.href;
      const hash = root.location.hash;
      followedUrl = url;
      const diagramPath = isDiagramPath();
      const target = diagramPath ? model.diagramRouteId?.(hash) ?? null : null;
      resolving = true;
      try {
        if (diagramPath && !target && (!hash || ENTRY_HASHES.has(hash)) && store?.getState?.().open) {
          const path = store.getState().file?.path;
          if (!await editor.closeDiagram?.()) {
            restoreLocation(index);
            return;
          }
          documentRoute = null;
          showView?.("diagrams", { fromLocation: true });
          mounted.home?.focus?.(path);
          accepted = { index: index ?? accepted.index, url };
          return;
        }
        if (target && target !== documentRoute) {
          if (editor.hasUnsavedWork?.()) {
            restoreLocation(index);
            return;
          }
          showView?.("diagrams", { fromLocation: true });
          const outcome = await openRoute(target, turn, index);
          if (outcome === "stale" || outcome === "kept") return;
          if (outcome === "missing") {
            toast("The diagram address could not be resolved uniquely. Open a file from the gallery.", "warning");
          }
          accepted = { index: index ?? accepted.index, url };
          return;
        }
        showView?.(initialView(), { fromLocation: true });
        if (!diagramPath) documentRoute = null;
        if (diagramPath && hash && !ENTRY_HASHES.has(hash) && !target) {
          toast("This diagram address is not valid. Open a file from the gallery.", "warning");
        }
        accepted = { index: index ?? accepted.index, url };
      } finally {
        if (turn === navigation) resolving = false;
      }
    }

    function start({ followInitial = true } = {}) {
      if (!base) return;
      routes.start();
      accepted = { index: root.history.state?.diagramIndex ?? 0, url: root.location.href };
      const onPop = () => {
        if (followedUrl !== root.location.href) void followLocation();
      };
      root.addEventListener("popstate", onPop);
      root.addEventListener("hashchange", onPop);
      cleanups.push(() => root.removeEventListener("popstate", onPop));
      cleanups.push(() => root.removeEventListener("hashchange", onPop));
      if (followInitial && (isDiagramPath() || root.location.hash)) void followLocation();
    }

    let linkedSignature = null;
    async function refreshLinkedTickets(current, reason) {
      if (sample?.active() || !["tree", "linked", "filter"].includes(reason) || current.status !== "ready") return;
      if (!current.rootAvailable) {
        if (linkedSignature !== "") {
          linkedSignature = "";
          onLinkedTickets?.([]);
        }
        return;
      }
      const files = (model.studioTreeFiles?.(current.tree) ?? []).map((node) => node.file).filter(Boolean);
      const signature = files.map((file) => `${file.fileId}:${file.modified ?? ""}`).join("|");
      if (signature === linkedSignature) return;
      linkedSignature = signature;
      const metadata = await directory.readMetadata(files);
      if (sample?.active() || signature !== linkedSignature) return;
      const ids = new Set();
      for (const value of metadata.values()) for (const id of value.tickets || []) ids.add(id);
      onLinkedTickets?.(ids);
    }

    function onSampleChange() {
      mounted.topbar?.render?.();
      mounted.home?.render?.();
      renderTabs();
      if (!sample?.active() && sampleTreeChanged) {
        sampleTreeChanged = false;
        void refreshNow();
      } else if (!sample?.active() && directory?.state.status === "ready") {
        linkedSignature = null;
        void refreshLinkedTickets(directory.state, "tree");
      }
    }

    // ---- Wiring ----

    buildTabs();
    buildShapesNote();
    buildResizer();
    mountAll();
    if (section && !store) {
      root.console?.error?.("Diagram Studio: the editor store is unavailable.");
    }
    cleanups.push(layout.subscribe(() => {
      renderTabs();
      renderShapesNote();
      renderResizer();
      mounted.topbar?.render?.();
    }));
    renderTabs();
    renderShapesNote();
    renderResizer();
    const offOpen = store?.subscribe?.(() => syncHome(), ["open"]);
    if (offOpen) cleanups.push(offOpen);
    const offLinked = directory?.subscribe?.(refreshLinkedTickets);
    if (offLinked) cleanups.push(offLinked);
    const offLibrary = store?.on?.("show-library", showLibrary);
    if (offLibrary) cleanups.push(offLibrary);
    syncHome();
    root.document.addEventListener("keydown", onKeydown);
    cleanups.push(() => root.document.removeEventListener("keydown", onKeydown));
    const stage = byId("studioStage");
    stage?.addEventListener("pointerdown", onStagePointer);
    cleanups.push(() => stage?.removeEventListener("pointerdown", onStagePointer));
    const onResize = () => renderResizer();
    root.addEventListener("resize", onResize);
    cleanups.push(() => root.removeEventListener("resize", onResize));

    return {
      start,
      ensureStarted,
      showForTicket,
      refreshContext,
      updateView,
      onDocumentChange,
      onSampleChange,
      refreshCloud() { mounted.home?.render?.(); mounted.topbar?.render?.(); },
      handleHostMessage,
      reveal,
      newDiagram,
      newFromStart,
      initialView,
      locationFor,
      directory,
      layout,
      destroy() {
        for (const cleanup of cleanups.splice(0)) cleanup();
        for (const part of Object.values(mounted)) part?.destroy?.();
        directory?.destroy?.();
        layout.destroy();
      },
    };
  }

  root.LedgerBoardDiagramGallery = Object.freeze({ create });
})(window);
