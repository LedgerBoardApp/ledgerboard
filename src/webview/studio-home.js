/**
 * LedgerBoard Diagram Studio: Home (`#studioHome`).
 *
 * Shown while no diagram is open. A hero with "New diagram", then a gallery of every
 * diagram in the folder, grouped by folder, each card with a live thumbnail of its
 * first page. Thumbnails render lazily as cards scroll into view and are cached per
 * file version and theme. Cards open on click and have a menu to rename, duplicate,
 * move and delete. Without a folder the web app invites choosing one or trying a
 * draft; VS Code asks for a folder to be opened.
 *
 * Test hooks: `[data-testid="home-*"]`, `#studioHomeSearch`.
 */
(function defineStudioHome(root) {
  "use strict";

  const studio = root.LedgerBoardStudio ?? (root.LedgerBoardStudio = {});
  const { el, svgEl, svgFromRecord, icon, registerIcons } = studio.dom ?? {};
  const THUMB_PADDING = 24;
  const THUMB_CACHE_LIMIT = 200;
  const RECENT_MIN = 5;

  registerIcons?.({
    "home-folder-plus": {
      paths: ["M10 16H4.2A1.7 1.7 0 0 1 2.5 14.3V6.2A1.7 1.7 0 0 1 4.2 4.5H7.6L9.3 6.3H15.8A1.7 1.7 0 0 1 17.5 8V9.6", "M14.6 11.4V17.6", "M11.5 14.5H17.7"],
    },
    "home-open-folder": {
      paths: ["M2.5 14.5V6.2A1.7 1.7 0 0 1 4.2 4.5H7.6L9.3 6.3H14.6A1.7 1.7 0 0 1 16.3 8V9", "M2.5 14.5L4.6 9.9A1.5 1.5 0 0 1 6 9H17.2A0.9 0.9 0 0 1 18 10.3L15.9 15A1.5 1.5 0 0 1 14.5 16H3.9A1.4 1.4 0 0 1 2.5 14.5Z"],
    },
    "home-sparkle": { paths: ["M10 3L11.6 8.4L17 10L11.6 11.6L10 17L8.4 11.6L3 10L8.4 8.4Z"] },
    "home-clock": { paths: ["M10 3.5A6.5 6.5 0 1 1 10 16.5A6.5 6.5 0 1 1 10 3.5Z", "M10 6.5V10L12.5 11.5"] },
    "home-broken": { paths: ["M5 2.8H11.5L15 6.3V17.2H5Z", "M11.5 2.8V6.3H15", "M7.5 10L12.5 15", "M12.5 10L7.5 15"] },
    "home-open-file": { paths: ["M5 2.8H11.5L15 6.3V17.2H5Z", "M11.5 2.8V6.3H15", "M10 15V9.4", "M7.7 11.6L10 9.3L12.3 11.6"] },
    "home-mermaid": { paths: ["M4.5 4.5H8.5V8.5H4.5Z", "M11.5 11.5H15.5V15.5H11.5Z", "M8.5 6.5H13.5V11.5", "M11.8 9.8L13.5 11.5L15.2 9.8"] },
  });

  function helpers() {
    return root.LedgerBoardDiagram ?? {};
  }

  function stemOf(name) {
    const D = helpers();
    return D.diagramStem ? D.diagramStem(String(name ?? "")) : String(name ?? "").replace(/\.(ledgerdraw|ledger\.json)$/i, "");
  }

  function isLegacyName(name) {
    return /\.ledger\.json$/i.test(String(name ?? ""));
  }

  function fold(value) {
    return String(value ?? "").normalize("NFC").toLocaleLowerCase();
  }

  function isMac() {
    return /Mac|iPhone|iPad/.test(root.navigator?.platform ?? "");
  }

  /** Whether thumbnails use the dark canvas theme: the canvas setting, else the editor theme. */
  function prefersDark(settings) {
    if (settings?.theme === "dark") return true;
    if (settings?.theme === "light") return false;
    const body = root.document?.body;
    if (!body) return false;
    if (body.classList.contains("vscode-high-contrast-light") || body.classList.contains("vscode-light")) return false;
    return body.classList.contains("vscode-dark") || body.classList.contains("vscode-high-contrast");
  }

  /**
   * A thumbnail description for a diagram source: `{kind: "drawing", viewBox, background, records}`,
   * `{kind: "blank"}` for an empty first page, or `{kind: "unreadable"}` / `{kind: "unsupported"}`.
   */
  function describeThumbnail(source, dark) {
    const D = helpers();
    if (typeof source !== "string" || !D.readDiagram || !D.renderPage) return { kind: "unreadable" };
    let parsed;
    try {
      parsed = D.readDiagram(source);
    } catch {
      return { kind: "unreadable" };
    }
    if (parsed?.kind !== "editable") return { kind: "unsupported" };
    const document = parsed.document;
    const page = document.pages?.[document.pageOrder?.[0]];
    if (!page) return { kind: "blank", pages: 0, tickets: document.tickets ?? [] };
    const theme = dark ? D.darkTheme : D.lightTheme;
    let records;
    let bounds;
    try {
      records = D.renderPage(page, { theme, version: document.version });
      bounds = D.pageBounds?.(page) ?? null;
    } catch {
      return { kind: "unreadable" };
    }
    const meta = { pages: document.pageOrder.length, tickets: Array.isArray(document.tickets) ? document.tickets : [] };
    if (!records.length || !bounds) return { kind: "blank", ...meta };
    const width = Math.max(1, bounds[2] - bounds[0]);
    const height = Math.max(1, bounds[3] - bounds[1]);
    const pad = Math.max(THUMB_PADDING, Math.max(width, height) * 0.06);
    const viewBox = [bounds[0] - pad, bounds[1] - pad, width + pad * 2, height + pad * 2].map((value) => Number(value.toFixed(2)));
    return { kind: "drawing", viewBox: viewBox.join(" "), background: theme?.background ?? "transparent", records, ...meta };
  }

  /**
   * A small inline drawing for the hero and empty states: three shapes joined by arrows,
   * a sticky note and a pointer. Colours come from CSS classes so both themes work.
   */
  function illustration({ compact = false } = {}) {
    const art = svgEl("svg", {
      class: `studio-art${compact ? " studio-art--compact" : ""}`,
      viewBox: "0 0 320 200",
      "aria-hidden": "true",
      focusable: "false",
    });
    const dots = svgEl("g", { class: "studio-art__dots" });
    for (let y = 14; y < 200; y += 22) {
      for (let x = 14; x < 320; x += 22) dots.append(svgEl("circle", { cx: x, cy: y, r: 1.1 }));
    }
    art.append(
      dots,
      svgEl("path", { class: "studio-art__wire", d: "M112 64C146 64 150 104 178 104" }),
      svgEl("path", { class: "studio-art__wire", d: "M224 124C224 150 204 160 176 160" }),
      svgEl("path", { class: "studio-art__wire studio-art__wire--dashed", d: "M70 88V136C70 150 82 158 96 158" }),
      svgEl("path", { class: "studio-art__head", d: "M171 98L180 104L171 110" }),
      svgEl("path", { class: "studio-art__head", d: "M183 154L174 160L183 166" }),
      svgEl("path", { class: "studio-art__head", d: "M90 152L98 158L90 164" }),
      svgEl("rect", { class: "studio-art__shape studio-art__shape--a", x: 28, y: 40, width: 84, height: 48, rx: 12 }),
      svgEl("rect", { class: "studio-art__ink", x: 44, y: 56, width: 44, height: 6, rx: 3 }),
      svgEl("rect", { class: "studio-art__ink studio-art__ink--soft", x: 44, y: 68, width: 30, height: 5, rx: 2.5 }),
      svgEl("path", { class: "studio-art__shape studio-art__shape--b", d: "M224 72L262 104L224 136L186 104Z" }),
      svgEl("rect", { class: "studio-art__ink", x: 210, y: 101, width: 28, height: 6, rx: 3 }),
      svgEl("ellipse", { class: "studio-art__shape studio-art__shape--c", cx: 136, cy: 160, rx: 38, ry: 22 }),
      svgEl("rect", { class: "studio-art__ink", x: 120, y: 157, width: 32, height: 6, rx: 3 }),
      svgEl("g", { class: "studio-art__note", transform: "rotate(6 268 40)" },
        svgEl("rect", { x: 244, y: 18, width: 50, height: 46, rx: 4 }),
        svgEl("path", { class: "studio-art__note-line", d: "M252 32H284M252 41H280M252 50H272" })),
      svgEl("path", { class: "studio-art__cursor", d: "M270 150L270 176L277 169L283 182L288 180L282 167L292 167Z" }),
    );
    return art;
  }

  /** A neutral stand-in for a thumbnail that cannot be drawn. */
  function placeholder(kind) {
    const label = kind === "blank" ? "Empty canvas" : kind === "unsupported" ? "Newer format" : kind === "loading" ? "" : "Preview unavailable";
    const glyph = kind === "blank" ? "home-sparkle" : kind === "loading" ? null : "home-broken";
    return el("span", { class: "studio-home__thumb-placeholder", "data-kind": kind },
      glyph ? icon(glyph, { size: 22 }) : null,
      label ? el("span", { class: "studio-home__thumb-label", text: label }) : null);
  }

  function mountHome(ctx = {}) {
    const container = ctx.root;
    if (!container || !el) return { destroy() {} };
    if (container.__studioHome) return container.__studioHome;
    const store = ctx.store ?? ctx.editor?.store ?? null;
    const editor = ctx.editor ?? {};
    const directory = ctx.directory ?? null;
    const ui = studio.ui;
    const tickets = ctx.tickets ?? {};
    const standalone = Boolean(ctx.standalone ?? directory?.standalone);
    const D = helpers();
    const cleanups = [];
    const thumbs = new Map();
    const loading = new Map();
    // Hosts do not always report a new modified time after an autosave, so each save bumps a revision.
    const revisions = new Map();
    let lastSave = null;
    const queue = [];
    let active = 0;
    let search = "";
    let dark = prefersDark(store?.getState?.().settings);
    let observer = null;
    let announceTimer = 0;
    let destroyed = false;

    function state() {
      return directory?.state ?? { status: "ready", entries: [], tree: { children: [] }, rootAvailable: false, filter: {} };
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

    function newDiagram(options = {}) {
      if (ctx.newDiagram) return ctx.newDiagram(options);
      return directory?.newDiagram?.(options);
    }

    // ---- Static structure ----
    const newButton = el("button", {
      type: "button",
      class: "studio-btn studio-btn--primary studio-home__new",
      "data-testid": "home-new",
    }, icon("plus", { size: 16 }), el("span", { text: "New diagram" }));
    const newMenu = el("button", {
      type: "button", class: "studio-btn studio-btn--ghost studio-new-menu", "aria-label": "New diagram menu",
      "aria-haspopup": "menu", "aria-expanded": "false", title: "New diagram menu", "data-testid": "home-new-menu",
    }, icon("chevron-down", { size: 14 }), el("span", { class: "studio-new-menu-label", text: "New from template" }));
    const newGroup = el("div", { class: "studio-new-split studio-new-split--home" }, newButton, newMenu);
    const folderButton = el("button", {
      type: "button",
      class: "studio-btn studio-home__secondary",
      "data-testid": "home-new-folder",
    }, icon("home-folder-plus", { size: 16 }), el("span", { class: "studio-home__secondary-label", text: "New folder" }));
    const draftButton = el("button", {
      type: "button",
      class: "studio-btn studio-btn--ghost studio-home__draft",
      "data-testid": "home-try-draft",
    }, icon("tree-draft", { size: 16 }), el("span", { text: "Try without saving" }));
    const openFileButton = el("button", {
      type: "button",
      class: "studio-btn studio-btn--ghost studio-home__open-file",
      title: "Open a .ledgerdraw file from this device",
      "data-testid": "home-open-file",
    }, icon("home-open-file", { size: 16 }), el("span", { text: "Open a file…" }));
    const oneDriveButton = el("button", {
      type: "button",
      class: "studio-btn studio-btn--ghost studio-home__open-file",
      title: "Connect to Microsoft and choose a diagram in your own OneDrive",
      "data-testid": "home-open-onedrive",
    }, icon("bar-cloud", { size: 16 }), el("span", { text: "Open from OneDrive…" }));
    const githubButton = el("button", {
      type: "button",
      class: "studio-btn studio-btn--ghost studio-home__open-file",
      title: "Connect to GitHub and choose a diagram in an installed repository",
      "data-testid": "home-open-github",
    }, icon("bar-code", { size: 16 }), el("span", { text: "Open from GitHub…" }));
    const mermaidButton = el("button", {
      type: "button",
      class: "studio-btn studio-btn--ghost studio-home__import-mermaid",
      title: "Turn a Mermaid flowchart into a new diagram",
      "data-testid": "home-import-mermaid",
    }, icon("home-mermaid", { size: 16 }), el("span", { text: "Import Mermaid…" }));
    const eyebrow = el("p", { class: "studio-home__eyebrow", "data-testid": "home-root" });
    const title = el("h1", { class: "studio-home__title", id: "studioHomeTitle" });
    const lede = el("p", { class: "studio-home__lede" });
    const quietActions = el("div", { class: "studio-home__actions-quiet" }, openFileButton, oneDriveButton, githubButton, mermaidButton);
    const actions = el("div", { class: "studio-home__actions" }, newGroup, folderButton, draftButton, quietActions);
    const art = el("div", { class: "studio-home__art" }, illustration());
    const hero = el("header", { class: "studio-home__hero", "data-testid": "home-hero" },
      el("div", { class: "studio-home__hero-text" }, eyebrow, title, lede, actions), art);
    const searchInput = el("input", {
      type: "search",
      id: "studioHomeSearch",
      class: "studio-input studio-home__search-input",
      placeholder: "Search diagrams",
      autocomplete: "off",
      spellcheck: "false",
      "aria-label": "Search diagrams",
      "aria-controls": "studioHomeContent",
      "data-testid": "home-search",
    });
    const searchBox = el("label", { class: "studio-home__search" }, icon("search", { size: 15 }), searchInput);
    const countNode = el("span", { class: "studio-home__count", "data-testid": "home-count" });
    const headingText = el("span", { text: "All diagrams" });
    const toolbar = el("div", { class: "studio-home__toolbar" },
      el("h2", { class: "studio-home__heading" }, headingText, countNode), searchBox);
    const ticketStrip = el("div", { class: "studio-home__ticket", "data-testid": "home-ticket", hidden: true });
    const content = el("div", { class: "studio-home__content", id: "studioHomeContent", "aria-live": "off" });
    const inner = el("div", { class: "studio-home__inner" }, hero, ticketStrip, toolbar, content);
    container.replaceChildren(inner);
    container.classList.add("studio-home--ready");
    container.setAttribute("aria-labelledby", "studioHomeTitle");
    container.setAttribute("role", "region");

    newButton.addEventListener("click", () => {
      const ticketId = state().filter?.ticketId;
      void newDiagram(ticketId ? { ticket: ticketId, name: `${ticketId} diagram` } : {});
    });
    studio.templates?.bindMenu?.(newButton, newMenu, {
      blank: () => newButton.click(),
      template: () => void studio.templates.newFromTemplate({ store, directory, newDiagram, announce }),
    });
    folderButton.addEventListener("click", () => {
      if (!state().rootAvailable) void directory?.chooseFolder?.();
      else void createFolder();
    });
    draftButton.addEventListener("click", () => void newDiagram({ draft: true }));
    openFileButton.addEventListener("click", () => {
      Promise.resolve(editor.openFromDevice?.()).catch((error) => toast(error?.message || "That file could not be opened.", "error"));
    });
    oneDriveButton.addEventListener("click", () => void ctx.openOneDrive?.("open", oneDriveButton));
    githubButton.addEventListener("click", () => void ctx.openGithub?.("open", githubButton));
    mermaidButton.addEventListener("click", () => {
      Promise.resolve(editor.importMermaid?.()).catch((error) => toast(error?.message || "Mermaid import is not available.", "error"));
    });

    function canOpenFile() {
      return typeof editor.openFromDevice === "function" && editor.transfers?.available?.openFile !== false;
    }

    function canImportMermaid() {
      return typeof editor.importMermaid === "function" && editor.transfers?.available?.mermaidImport === true;
    }

    async function createFolder() {
      const created = await directory?.newFolder?.({ parent: "" });
      if (created) {
        ctx.revealInSidebar?.(created);
        announce(`Created folder ${created}. Rename it in the sidebar.`);
      }
    }

    // ---- Thumbnails ----
    function thumbKey(file) {
      return `${file.fileId}:${file.modified ?? ""}:${revisions.get(file.fileId) ?? 0}:${dark ? "dark" : "light"}`;
    }

    function remember(key, description) {
      thumbs.delete(key);
      thumbs.set(key, description);
      while (thumbs.size > THUMB_CACHE_LIMIT) thumbs.delete(thumbs.keys().next().value);
    }

    function pump() {
      while (active < 4 && queue.length) {
        const job = queue.shift();
        active += 1;
        job().finally(() => {
          active -= 1;
          pump();
        });
      }
    }

    function describe(file) {
      const key = thumbKey(file);
      if (thumbs.has(key)) return Promise.resolve(thumbs.get(key));
      if (loading.has(key)) return loading.get(key);
      const darkNow = dark;
      const pending = new Promise((resolve) => {
        queue.push(async () => {
          let description;
          try {
            const source = directory?.readSource ? await directory.readSource(file) : null;
            description = source === null ? { kind: "unreadable" } : describeThumbnail(source, darkNow);
          } catch {
            description = { kind: "unreadable" };
          }
          // An unreadable file is tried again next time rather than cached.
          if (description.kind !== "unreadable") remember(key, description);
          loading.delete(key);
          resolve(description);
        });
        pump();
      });
      loading.set(key, pending);
      return pending;
    }

    function applyThumbnail(card, description) {
      const thumb = card.querySelector(".studio-home__thumb");
      if (!thumb) return;
      thumb.dataset.state = description.kind;
      if (description.kind === "drawing") {
        const svg = root.document.createElementNS("http://www.w3.org/2000/svg", "svg");
        svg.setAttribute("viewBox", description.viewBox);
        svg.setAttribute("preserveAspectRatio", "xMidYMid meet");
        svg.setAttribute("class", "studio-home__thumb-svg");
        svg.setAttribute("aria-hidden", "true");
        svg.setAttribute("focusable", "false");
        for (const record of description.records) svg.append(svgFromRecord(record));
        thumb.replaceChildren(svg);
      } else {
        thumb.replaceChildren(placeholder(description.kind));
      }
      const extra = card.querySelector(".studio-home__card-extra");
      if (extra) {
        const linked = (description.tickets ?? []).slice(0, 2).map((id) => el("span", {
          class: "studio-home__card-ticket",
          title: tickets.find?.(id) ? `Linked to ${id}` : `Linked to ${id} (not on this board)`,
        }, icon("tree-ticket", { size: 11 }), id));
        const more = (description.tickets?.length ?? 0) > 2 ? el("span", { class: "studio-home__card-ticket", text: `+${description.tickets.length - 2}` }) : null;
        const pages = description.pages > 1 ? el("span", { class: "studio-home__card-pages", text: `${description.pages} pages` }) : null;
        extra.replaceChildren(...[...linked, more, pages].filter(Boolean));
      }
    }

    function loadThumbnail(card, file) {
      if (!card.isConnected) return;
      card.dataset.thumb = "loading";
      void describe(file).then((description) => {
        if (destroyed || !card.isConnected) return;
        applyThumbnail(card, description);
        card.dataset.thumb = description.kind;
      });
    }

    function watch(card, file) {
      const cached = thumbs.get(thumbKey(file));
      if (cached) {
        applyThumbnail(card, cached);
        card.dataset.thumb = cached.kind;
        return;
      }
      if (!observer && root.IntersectionObserver) {
        observer = new root.IntersectionObserver((records) => {
          for (const record of records) {
            if (!record.isIntersecting) continue;
            observer.unobserve(record.target);
            const target = record.target;
            if (target.__studioFile) loadThumbnail(target, target.__studioFile);
          }
        }, { root: container, rootMargin: "240px 0px" });
      }
      card.__studioFile = file;
      if (observer) observer.observe(card);
      else loadThumbnail(card, file);
    }

    // ---- Card actions ----
    async function renameCard(node) {
      if (!directory) return;
      const stem = stemOf(node.name);
      const value = await ui?.dialog?.prompt?.({
        title: "Rename diagram",
        label: "Name",
        value: stem,
        confirmLabel: "Rename",
        validate: (next) => (next.trim() === stem ? null : directory.validateRename(directory.find(node.path) ?? node, next)),
      });
      if (value === null || value === undefined || value.trim() === stem) return;
      const result = await directory.rename(node.path, value);
      if (!result?.ok) toast(result?.message || "The diagram could not be renamed.", "error");
      else announce(`Renamed to ${stemOf(result.path.split("/").pop())}.`);
    }

    async function deleteCard(node) {
      if (!directory) return;
      const stem = stemOf(node.name);
      const ok = await ui?.dialog?.confirm?.({
        title: `Delete “${stem}”?`,
        message: standalone
          ? `This permanently deletes “${stem}” from your folder. This cannot be undone.`
          : `This moves “${stem}” to the trash. You can restore it from there.`,
        confirmLabel: standalone ? "Delete permanently" : "Move to trash",
        danger: true,
      });
      if (ok) await directory.delete(node.path);
    }

    function moveItems(node) {
      if (!directory || !D.studioTreeMoveTargets) return [];
      const targets = D.studioTreeMoveTargets(state().tree, node.path, "file");
      if (targets.length <= 1) return [{ label: "No other folders", disabled: true }];
      return targets.map((target) => ({
        label: target.path ? `${"\u2003".repeat(Math.max(0, target.depth - 1))}${target.name}` : "Top level",
        icon: "tree-folder",
        checked: target.current,
        disabled: target.current,
        onSelect: () => void directory.move(node.path, target.path),
      }));
    }

    function cardMenu(node, options) {
      const mod = isMac() ? "⌘" : "Ctrl+";
      ui?.menu?.([
        { label: "Open", icon: "tree-open", onSelect: () => openNode(node) },
        { label: "Rename…", icon: "tree-rename", shortcut: "F2", onSelect: () => void renameCard(node) },
        { label: "Duplicate", icon: "tree-duplicate", shortcut: `${mod}D`, onSelect: () => void directory?.duplicate?.(node.path) },
        { label: "Move to", icon: "tree-move", items: moveItems(node) },
        { label: "Show in sidebar", icon: "bar-reveal", onSelect: () => ctx.revealInSidebar?.(node.path) },
        { separator: true },
        {
          label: standalone ? "Delete…" : "Move to trash…",
          icon: "tree-trash",
          shortcut: isMac() ? "⌘⌫" : "Del",
          danger: true,
          onSelect: () => void deleteCard(node),
        },
      ], { label: `Actions for ${stemOf(node.name)}`, ...options });
    }

    function openNode(node) {
      if (directory?.open) directory.open(node.path);
      else if (node.file) void editor.openEntry?.(node.file);
    }

    function card(node, { showFolder = false } = {}) {
      const file = node.file ?? {};
      const stem = stemOf(node.name);
      const legacy = isLegacyName(node.name);
      const folder = node.path.split("/").slice(0, -1).join(" / ");
      const age = D.studioTreeAge ? D.studioTreeAge(Number(file.modified), Date.now()) : "";
      const metaParts = [showFolder ? (folder || "Top level") : "", age].filter(Boolean);
      const open = el("button", {
        type: "button",
        class: "studio-home__card-open",
        "aria-label": `Open ${stem}${showFolder && folder ? ` in ${folder}` : ""}${legacy ? ", older format" : ""}`,
        "data-testid": "home-card-open",
      },
      el("span", { class: "studio-home__thumb", "data-state": "loading" }, placeholder("loading")),
      el("span", { class: "studio-home__card-body" },
        el("span", { class: "studio-home__card-name", title: stem, text: stem }),
        el("span", { class: "studio-home__card-meta" },
          legacy ? el("span", { class: "studio-home__card-badge", text: "Older format" }) : null,
          metaParts.length ? el("span", { class: "studio-home__card-where", text: metaParts.join(" · ") }) : null,
          el("span", { class: "studio-home__card-extra" }))));
      const more = el("button", {
        type: "button",
        class: "studio-btn studio-btn--ghost studio-btn--icon studio-btn--small studio-home__card-more",
        "aria-label": `Actions for ${stem}`,
        "aria-haspopup": "menu",
        "aria-expanded": "false",
        title: "More actions",
        "data-testid": "home-card-more",
      }, icon("more", { size: 16 }));
      const article = el("article", {
        class: "studio-home__card",
        "data-path": node.path,
        "data-testid": "home-card",
        "data-legacy": legacy ? "true" : undefined,
      }, open, more);
      open.addEventListener("click", () => openNode(node));
      open.addEventListener("keydown", (event) => {
        if (event.key === "F2") {
          event.preventDefault();
          void renameCard(node);
        } else if (event.key === "Delete" || (event.key === "Backspace" && (event.metaKey || event.ctrlKey))) {
          event.preventDefault();
          void deleteCard(node);
        } else if ((event.key === "d" || event.key === "D") && (event.ctrlKey || event.metaKey)) {
          event.preventDefault();
          void directory?.duplicate?.(node.path);
        } else if (event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey)) {
          event.preventDefault();
          cardMenu(node, { anchor: more, returnFocus: open });
        }
      });
      more.addEventListener("click", () => cardMenu(node, { anchor: more, align: "end", returnFocus: more }));
      article.addEventListener("contextmenu", (event) => {
        event.preventDefault();
        cardMenu(node, { point: { x: event.clientX, y: event.clientY }, returnFocus: open });
      });
      watch(article, file);
      return article;
    }

    function newTile(folder = "") {
      return el("button", {
        type: "button",
        class: "studio-home__new-tile",
        "data-testid": "home-new-tile",
        "aria-label": folder ? `New diagram in ${folder}` : "New diagram",
        onClick: () => void newDiagram({ folder }),
      }, el("span", { class: "studio-home__new-tile-icon" }, icon("plus", { size: 22 })),
      el("span", { class: "studio-home__new-tile-label", text: "New diagram" }));
    }

    function section({ id, heading, headingIcon, path = null, cards, action, bare = false }) {
      const headingId = `studioHomeSection-${id}`;
      const grid = el("div", { class: "studio-home__grid" }, cards);
      if (bare) {
        return el("section", { class: "studio-home__section is-bare", "aria-label": heading, "data-section": id, "data-testid": "home-section" }, grid);
      }
      return el("section", { class: "studio-home__section", "aria-labelledby": headingId, "data-section": id, "data-testid": "home-section" },
        el("div", { class: "studio-home__section-head" },
          el("h3", { class: "studio-home__section-title", id: headingId },
            headingIcon ? icon(headingIcon, { size: 15 }) : null,
            path === null ? el("span", { text: heading }) : crumbs(path)),
          el("span", { class: "studio-home__section-count", text: String(cards.filter((node) => node.classList.contains("studio-home__card")).length) }),
          action ?? null),
        grid);
    }

    function crumbs(path) {
      const parts = path.split("/");
      return el("span", { class: "studio-home__crumbs" }, parts.map((part, index) => [
        index ? el("span", { class: "studio-home__crumb-sep", "aria-hidden": "true", text: "/" }) : null,
        el("span", { class: index === parts.length - 1 ? "studio-home__crumb is-last" : "studio-home__crumb", text: part }),
      ]));
    }

    // ---- Rendering ----
    function filtered(current) {
      const only = current.filter?.ticketId ? (current.linked ?? new Set()) : null;
      if (D.studioTreeFilter) return D.studioTreeFilter(current.tree, { text: search, only });
      return { tree: current.tree, matches: 0, total: 0 };
    }

    function countFiles(tree) {
      return D.studioTreeFiles ? D.studioTreeFiles(tree).length : 0;
    }

    function setButton(button, { label, iconName, testid, primary }) {
      button.replaceChildren(icon(iconName, { size: 16 }), el("span", { text: label }));
      if (testid) button.dataset.testid = testid;
      button.classList.toggle("studio-btn--primary", Boolean(primary));
      button.classList.toggle("studio-btn--ghost", !primary && button === draftButton);
    }

    function renderHero(current, total) {
      const rooted = current.rootAvailable !== false;
      const ticketId = current.filter?.ticketId ?? "";
      const compact = rooted && total > 0;
      hero.dataset.size = compact ? "compact" : "full";
      art.hidden = compact;
      eyebrow.replaceChildren(...(rooted && current.rootLabel
        ? [icon("tree-folder", { size: 14 }), el("span", { class: "studio-home__root", title: current.rootLabel, text: current.rootLabel })]
        : [icon("home-sparkle", { size: 14 }), el("span", { text: "Diagram Studio" })]));
      if (!rooted) {
        title.textContent = standalone ? "Draw it out, right beside your board" : "Open a folder to keep your diagrams";
        lede.textContent = standalone
          ? "Choose your board’s folder and every drawing is kept there as a plain .ledgerdraw file."
          : "Open your board’s folder in VS Code and every drawing is kept in its diagrams folder.";
      } else if (!total) {
        title.textContent = "Draw your first diagram";
        lede.textContent = "Sketch flows, architectures and plans, right beside your board.";
      } else {
        title.textContent = "Diagrams";
        lede.textContent = "";
      }
      lede.hidden = !lede.textContent;
      // One primary action per state: New diagram, Choose folder… (web without a folder) or the draft
      // (VS Code without a folder). With a ticket filter the ticket strip's "New linked diagram" leads.
      newButton.hidden = !rooted || Boolean(ticketId);
      newGroup.dataset.only = newButton.hidden ? "true" : "false";
      newMenu.setAttribute("aria-label", newButton.hidden ? "New from template" : "New diagram menu");
      newMenu.title = newButton.hidden ? "New from template" : "New diagram menu";
      folderButton.hidden = !rooted && !standalone;
      if (rooted) setButton(folderButton, { label: "New folder", iconName: "home-folder-plus", testid: "home-new-folder", primary: false });
      else setButton(folderButton, { label: "Choose folder…", iconName: "home-open-folder", testid: "home-choose-folder", primary: true });
      draftButton.hidden = rooted;
      setButton(draftButton, { label: "Try without saving", iconName: "tree-draft", testid: "home-try-draft", primary: !rooted && !standalone });
      openFileButton.hidden = !canOpenFile();
      oneDriveButton.hidden = !standalone || typeof ctx.openOneDrive !== "function";
      githubButton.hidden = typeof ctx.openGithub !== "function" || ctx.githubAvailable?.() === false;
      mermaidButton.hidden = !rooted || !canImportMermaid();
      quietActions.hidden = openFileButton.hidden && oneDriveButton.hidden && githubButton.hidden && mermaidButton.hidden;
    }

    function renderTicket(current) {
      const ticketId = current.filter?.ticketId ?? "";
      ticketStrip.hidden = !ticketId;
      if (!ticketId) {
        ticketStrip.replaceChildren();
        return;
      }
      const ticket = tickets.find?.(ticketId);
      const back = current.returnTicket && tickets.open ? el("button", {
        type: "button",
        class: "studio-btn studio-btn--small",
        "data-testid": "home-back-to-ticket",
        onClick: () => tickets.open(current.returnTicket),
      }, icon("tree-back", { size: 14 }), "Back to ticket") : null;
      ticketStrip.replaceChildren(
        el("span", { class: "studio-home__ticket-icon" }, icon("tree-ticket", { size: 16 })),
        el("span", { class: "studio-home__ticket-text" },
          el("span", { class: "studio-home__ticket-kicker", text: "Linked to" }),
          el("strong", { class: "studio-home__ticket-id", text: ticketId }),
          ticket?.title ? el("span", { class: "studio-home__ticket-title", text: ticket.title }) : null),
        el("span", { class: "studio-home__ticket-actions" },
          ticket ? el("button", {
            type: "button",
            class: "studio-btn studio-btn--primary studio-btn--small",
            "data-testid": "home-new-linked",
            onClick: () => void newDiagram({ ticket: ticketId, name: `${ticketId} diagram` }),
          }, icon("plus", { size: 14 }), "New linked diagram") : null,
          back,
          el("button", {
            type: "button",
            class: "studio-btn studio-btn--ghost studio-btn--small",
            "data-testid": "home-show-all",
            onClick: () => directory?.clearFilter?.(),
          }, "Show all diagrams")));
    }

    function panel(kind, { iconName, heading, message, buttons = [], tone = "" }) {
      return el("div", { class: "studio-home__state", "data-state": kind, "data-tone": tone || undefined, "data-testid": `home-state-${kind}` },
        iconName ? el("span", { class: "studio-home__state-icon" }, icon(iconName, { size: 22 })) : null,
        el("h3", { class: "studio-home__state-title", text: heading }),
        message ? el("p", { class: "studio-home__state-message", text: message }) : null,
        buttons.length ? el("div", { class: "studio-home__state-actions" }, buttons) : null);
    }

    function skeleton() {
      return el("div", { class: "studio-home__grid studio-home__grid--skeleton", "aria-hidden": "true" },
        Array.from({ length: 6 }, () => el("span", { class: "studio-home__skeleton" },
          el("span", { class: "studio-home__skeleton-thumb" }), el("span", { class: "studio-home__skeleton-line" }))));
    }

    function features(rooted) {
      const item = (iconName, heading, text) => el("li", { class: "studio-home__feature" },
        el("span", { class: "studio-home__feature-icon" }, icon(iconName, { size: 18 })),
        el("span", { class: "studio-home__feature-text" }, el("strong", { text: heading }), el("span", { text })));
      return el("ul", { class: "studio-home__features", "aria-label": "How diagrams are kept" },
        item("tree-draft", "Saves automatically as you work", rooted
          ? "No save button to forget. Every change is written to your folder."
          : "Once your folder is chosen, every change is written to it. No save button to forget."),
        item("tree-folder", "Plain files you own", "Each drawing is a readable .ledgerdraw file in your board’s folder."),
        item("tree-ticket", "Linked to your work", "Attach diagrams to tickets and open them from the board."));
    }

    let lastSignature = "";
    let lastHeroMode = "";

    function signature(current) {
      const entries = (current.entries ?? []).map((entry) => `${entry.path}|${entry.fileId ?? ""}|${entry.modified ?? ""}|${revisions.get(entry.fileId) ?? 0}`).join("\n");
      const linked = current.linked ? [...current.linked].sort().join("\n") : "-";
      return [current.status, current.rootAvailable, current.rootLabel, current.error, search, current.filter?.ticketId,
        current.returnTicket, current.linkedStatus, linked, dark, entries].join("\u0001");
    }

    function render({ force = false } = {}) {
      if (destroyed) return;
      const current = state();
      const next = signature(current);
      if (!force && next === lastSignature) return;
      lastSignature = next;
      const total = countFiles(current.tree);
      renderHero(current, total);
      renderTicket(current);
      const rooted = current.rootAvailable !== false;
      // A different folder or hero starts at its heading, not at the scroll position of the old one.
      const heroMode = `${rooted}|${hero.dataset.size}|${current.rootLabel ?? ""}`;
      if (lastHeroMode && heroMode !== lastHeroMode) container.scrollTop = 0;
      lastHeroMode = heroMode;
      const ticketId = current.filter?.ticketId ?? "";
      toolbar.hidden = !rooted || (!total && current.status === "ready");
      headingText.textContent = ticketId ? "Linked diagrams" : "All diagrams";
      const linkedCount = current.linkedStatus === "ready" ? current.linked?.size ?? 0 : null;
      countNode.textContent = ticketId ? (linkedCount ? String(linkedCount) : "") : total ? String(total) : "";
      container.dataset.status = current.status ?? "";
      observer?.disconnect();

      if (current.status === "idle" || (current.status === "loading" && !current.entries?.length)) {
        content.setAttribute("aria-busy", "true");
        content.replaceChildren(skeleton());
        return;
      }
      content.removeAttribute("aria-busy");
      if (current.status === "error") {
        content.replaceChildren(panel("error", {
          iconName: "tree-alert",
          tone: "danger",
          heading: "Couldn’t read your diagrams",
          message: current.error,
          buttons: [el("button", { type: "button", class: "studio-btn studio-btn--primary", "data-testid": "home-retry", onClick: () => void directory?.refresh?.() }, "Try again")],
        }));
        return;
      }
      if (!rooted) {
        content.replaceChildren(features(false));
        return;
      }
      if (!total) {
        // The hero's New diagram is the only call to action until there is a drawing.
        content.replaceChildren(el("div", { class: "studio-home__empty" }, features(true)));
        return;
      }
      const view = filtered(current);
      const files = D.studioTreeFiles ? D.studioTreeFiles(view.tree) : [];
      if (ticketId) {
        if (current.linkedStatus !== "ready") {
          content.setAttribute("aria-busy", "true");
          content.replaceChildren(skeleton());
          return;
        }
        if (!files.length && !search) {
          const ticket = tickets.find?.(ticketId);
          content.replaceChildren(panel("no-linked", {
            iconName: "tree-ticket",
            heading: `Nothing linked to ${ticketId} yet`,
            message: ticket ? "Use New linked diagram above and the drawing stays linked to this ticket." : "This ticket is not on the current board.",
          }));
          return;
        }
      }
      if (search && !files.length) {
        content.replaceChildren(panel("no-match", {
          iconName: "search",
          heading: "No matches",
          message: `No diagram is named like “${search.trim()}”.`,
          buttons: [el("button", { type: "button", class: "studio-btn", "data-testid": "home-clear-search", onClick: () => clearSearch(true) }, "Clear search")],
        }));
        return;
      }
      const sections = [];
      if (search || ticketId) {
        sections.push(section({
          id: ticketId && !search ? "linked" : "results",
          heading: ticketId && !search ? "Linked diagrams" : `Results for “${search.trim()}”`,
          headingIcon: ticketId && !search ? "tree-ticket" : "search",
          cards: files.map((node) => card(node, { showFolder: true })),
          // The toolbar already names the linked list.
          bare: Boolean(ticketId && !search),
        }));
      } else {
        const recent = total >= RECENT_MIN && D.studioTreeRecent ? D.studioTreeRecent(view.tree, 4) : [];
        if (recent.length) {
          sections.push(section({ id: "recent", heading: "Recent", headingIcon: "home-clock", cards: recent.map((node) => card(node, { showFolder: true })) }));
        }
        const groups = D.studioTreeSections ? D.studioTreeSections(view.tree) : [{ path: "", name: "", files }];
        const topLevel = groups.find((group) => !group.path);
        if (!topLevel) groups.unshift({ path: "", name: "", files: [] });
        const onlyTop = groups.length === 1 && !recent.length;
        groups.forEach((group, index) => {
          const cards = group.files.map((node) => card(node));
          if (!group.path) cards.unshift(newTile(""));
          sections.push(section({
            id: group.path ? `folder-${index}` : "top",
            heading: onlyTop ? "All diagrams" : "Top level",
            headingIcon: group.path ? "tree-folder" : null,
            path: group.path || null,
            cards,
            bare: onlyTop,
            action: group.path ? el("button", {
              type: "button",
              class: "studio-btn studio-btn--ghost studio-btn--small studio-home__section-new",
              "aria-label": `New diagram in ${group.path}`,
              title: `New diagram in ${group.path}`,
              "data-testid": "home-section-new",
              onClick: () => void newDiagram({ folder: group.path }),
              onContextmenu: (event) => {
                event.preventDefault();
                ui?.menu?.([{ label: "New from template", icon: "home-sparkle",
                  onSelect: () => void studio.templates?.newFromTemplate?.({ store, directory, newDiagram, folder: group.path, announce }) }],
                { anchor: event.currentTarget, label: `New diagram in ${group.path}`, returnFocus: event.currentTarget });
              },
            }, icon("plus", { size: 14 }), el("span", { text: "New here" })) : null,
          }));
        });
      }
      content.replaceChildren(...sections);
    }

    function clearSearch(focus) {
      search = "";
      searchInput.value = "";
      render();
      if (focus) searchInput.focus();
    }

    searchInput.addEventListener("input", () => {
      search = searchInput.value;
      render();
      root.clearTimeout(announceTimer);
      announceTimer = root.setTimeout(() => {
        if (!search.trim()) return;
        const count = content.querySelectorAll(".studio-home__card").length;
        announce(count === 1 ? "1 diagram matches." : `${count} diagrams match.`);
      }, 400);
    });
    searchInput.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && searchInput.value) {
        event.preventDefault();
        event.stopPropagation();
        clearSearch(true);
      } else if (event.key === "ArrowDown") {
        const first = content.querySelector(".studio-home__card-open, .studio-home__new-tile");
        if (first) {
          event.preventDefault();
          first.focus();
        }
      }
    });

    // Arrow keys move between cards spatially, like a grid.
    content.addEventListener("keydown", (event) => {
      if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
      const items = [...content.querySelectorAll(".studio-home__card-open, .studio-home__new-tile")];
      const index = items.indexOf(event.target);
      if (index < 0) return;
      event.preventDefault();
      let target = null;
      if (event.key === "Home") target = items[0];
      else if (event.key === "End") target = items[items.length - 1];
      else if (event.key === "ArrowLeft") target = items[index - 1];
      else if (event.key === "ArrowRight") target = items[index + 1];
      else {
        const from = event.target.getBoundingClientRect();
        const down = event.key === "ArrowDown";
        let best = null;
        let bestScore = Infinity;
        for (const item of items) {
          const box = item.getBoundingClientRect();
          const dy = down ? box.top - from.bottom : from.top - box.bottom;
          if (dy < -1) continue;
          const score = dy * 4 + Math.abs(box.left + box.width / 2 - (from.left + from.width / 2));
          if (item !== event.target && score < bestScore) {
            best = item;
            bestScore = score;
          }
        }
        target = best;
        if (!target && event.key === "ArrowUp") target = searchInput;
      }
      target?.focus();
      target?.scrollIntoView?.({ block: "nearest" });
    });

    function updateTheme() {
      const next = prefersDark(store?.getState?.().settings);
      if (next === dark) return;
      dark = next;
      render({ force: true });
    }

    if (directory?.subscribe) {
      cleanups.push(directory.subscribe((_, reason) => {
        if (["tree", "filter", "linked", "linked-loading", "loading", "error"].includes(reason)) render();
      }));
    }
    if (store?.subscribe) cleanups.push(store.subscribe(() => updateTheme(), ["settings"]));
    if (store?.subscribe) {
      cleanups.push(store.subscribe(() => {
        const { save, file } = store.getState();
        if (save?.status !== "saved" || !save.at || save === lastSave || !file?.fileId) return;
        lastSave = save;
        revisions.set(file.fileId, (revisions.get(file.fileId) ?? 0) + 1);
        render();
      }, ["save"]));
    }
    if (root.MutationObserver && root.document?.body) {
      const themeObserver = new root.MutationObserver(() => updateTheme());
      themeObserver.observe(root.document.body, { attributes: true, attributeFilter: ["class"] });
      cleanups.push(() => themeObserver.disconnect());
    }

    render({ force: true });

    const api = {
      render: () => render({ force: true }),
      focus() {
        const target = content.querySelector(".studio-home__card-open") ?? (newButton.hidden ? null : newButton)
          ?? container.querySelector(".studio-home__actions button:not([hidden])");
        target?.focus({ preventScroll: false });
      },
      focusSearch() {
        if (toolbar.hidden) return false;
        searchInput.focus();
        searchInput.select();
        return true;
      },
      destroy() {
        destroyed = true;
        observer?.disconnect();
        root.clearTimeout(announceTimer);
        for (const cleanup of cleanups.splice(0)) cleanup?.();
        container.replaceChildren();
        container.classList.remove("studio-home--ready");
        delete container.__studioHome;
      },
    };
    container.__studioHome = api;
    return api;
  }

  studio.home = { mount: mountHome, describeThumbnail, prefersDark };
})(window);
