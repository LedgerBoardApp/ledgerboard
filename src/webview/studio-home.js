/**
 * LedgerBoard Diagram Studio: Home (`#studioHome`).
 *
 * Shown while no diagram is open. A gallery of every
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
  const { el, svgEl, icon, registerIcons } = studio.dom ?? {};
  const THUMB_CACHE_LIMIT = 200;
  const FILTERS = [["all", "All"], ["flow", "Flowcharts"], ["azure", "Azure"], ["aws", "AWS"], ["gcp", "Google Cloud"]];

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
    return root.LedgerBoardDiagramLinks?.prefersDark(settings) ?? false;
  }

  /**
   * A thumbnail description for a diagram source: `{kind: "drawing", viewBox, background, records}`,
   * `{kind: "blank"}` for an empty first page, or `{kind: "unreadable"}` / `{kind: "unsupported"}`.
   */
  function describeThumbnail(source, dark) {
    return root.LedgerBoardDiagramLinks?.describeThumbnail(source, dark) ?? { kind: "unreadable" };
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
    let iconGeneration = 0;
    // Hosts do not always report a new modified time after an autosave, so each save bumps a revision.
    const revisions = new Map();
    let lastSave = null;
    const queue = [];
    let active = 0;
    let search = "";
    let kind = "all";
    let metadata = new Map();
    let metadataSignature = "";
    let metadataPending = "";
    let lastFocus = "";
    let lastSection = "";
    let pendingFocus = null;
    let dark = prefersDark(store?.getState?.().settings);
    let observer = null;
    let announceTimer = 0;
    let destroyed = false;
    let renderPending = null;
    let dragged = null;
    let startingDiagram = false;

    function treeFor(entries, fallback = { children: [] }) {
      const tree = D.buildDiagramTree?.(entries) ?? fallback;
      if (ctx.sample?.active()) {
        const order = ctx.sample.order?.() ?? [];
        const positions = new Map(order.map((id, index) => [id, index]));
        if (positions.size) tree.children.sort((left, right) =>
          (positions.get(left.file?.fileId) ?? order.length) - (positions.get(right.file?.fileId) ?? order.length));
      }
      return tree;
    }

    function state() {
      if (ctx.sample?.active()) {
        const entries = ctx.sample.files?.() ?? [];
        return { status: "ready", entries, tree: treeFor(entries), rootAvailable: true, rootLabel: "Website launch",
          filter: {}, linked: new Set(), linkedStatus: "ready" };
      }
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
      const work = ctx.newDiagram ? ctx.newDiagram(options) : directory?.newDiagram?.(options);
      return Promise.resolve(work).then((result) => {
        if (result?.ok) {
          const file = result.file;
          const path = file?.path ?? state().entries?.find((entry) => entry.fileId === (file?.fileId ?? file?.id))?.path;
          if (path) lastFocus = path;
        }
        return result;
      });
    }

    // ---- Static structure ----
    const newButton = el("button", {
      type: "button",
      class: "studio-btn studio-btn--primary studio-home__new",
      "data-testid": "home-new",
    }, icon("plus", { size: 16 }), el("span", { text: "New diagram" }));
    const foldersButton = el("button", {
      type: "button", class: "studio-btn studio-btn--ghost studio-home__folders", "aria-controls": "studioSidebar",
      "aria-expanded": "false", "data-testid": "home-folders",
    }, icon("tree-folder", { size: 16 }), el("span", { text: "Folders" }));
    const openButton = el("button", {
      type: "button", class: "studio-btn studio-btn--ghost studio-home__open", "aria-haspopup": "menu", "aria-expanded": "false",
      "data-testid": "home-open",
    }, icon("home-open-file", { size: 16 }), el("span", { text: "Open" }), icon("chevron-down", { size: 13 }));
    const title = el("h1", { class: "studio-home__title", id: "studioHomeTitle" });
    const lede = el("p", { class: "studio-home__lede" });
    const quietActions = el("div", { class: "studio-home__actions-quiet" }, foldersButton, openButton);
    const hero = el("header", { class: "studio-home__hero", "data-testid": "home-hero" },
      el("div", { class: "studio-home__hero-text" }, title, lede));
    const searchInput = el("input", {
      type: "search",
      id: "studioHomeSearch",
      class: "studio-input studio-home__search-input",
      placeholder: "Find a diagram",
      autocomplete: "off",
      spellcheck: "false",
      "aria-label": "Search diagrams",
      "aria-controls": "studioHomeContent",
      "data-testid": "home-search",
    });
    const searchBox = el("label", { class: "studio-home__search" }, icon("search", { size: 15 }), searchInput);
    const searchActions = el("div", { class: "studio-home__search-actions" }, searchBox, newButton);
    const filters = el("div", { class: "studio-home__filters", role: "group", "aria-label": "Diagram kinds" });
    const toolbar = el("div", { class: "studio-home__toolbar" }, filters, quietActions, searchActions);
    const ticketStrip = el("div", { class: "studio-home__ticket", "data-testid": "home-ticket", hidden: true });
    const content = el("div", { class: "studio-home__content", id: "studioHomeContent", "aria-live": "off" });
    const press = root.LedgerBoardPress.guard(content, () => {
      if (renderPending === null) return;
      const force = renderPending;
      renderPending = null;
      render({ force });
    });
    cleanups.push(() => press.destroy());
    const inner = el("div", { class: "studio-home__inner" }, toolbar, hero, ticketStrip, content);
    container.replaceChildren(inner);
    container.classList.add("studio-home--ready");
    container.setAttribute("aria-labelledby", "studioHomeTitle");
    container.setAttribute("role", "region");

    newButton.addEventListener("click", () => {
      const ticketId = state().filter?.ticketId;
      void studio.templates?.newFromStart?.({ store, directory, newDiagram, ticket: ticketId, announce });
    });
    foldersButton.addEventListener("click", () => {
      ctx.layout?.showTab?.("diagrams");
      ctx.layout?.toggleSidebar?.();
      if (ctx.layout?.sidebarOpen?.()) ctx.focusTree?.();
    });
    ctx.layout?.subscribe?.(() => {
      foldersButton.setAttribute("aria-expanded", String(ctx.layout.sidebarOpen()));
    });
    openButton.addEventListener("click", () => {
      const actions = [];
      if (standalone && ctx.openProject) actions.push({ label: "Open a project", icon: "home-open-folder", onSelect: () => ctx.openProject(openButton) });
      if (canOpenFile()) actions.push({ label: "Open a file…", icon: "home-open-file", onSelect: openFile });
      if (canImportMermaid()) actions.push({ label: "Import Mermaid…", icon: "home-mermaid", onSelect: importMermaid });
      if (ctx.hasVersionHistory?.()) actions.push({ label: "Version history…", icon: "bar-history", onSelect: () => ctx.openVersionHistory?.(openButton) });
      if (actions.length) ui?.menu?.(actions, { anchor: openButton, align: "end", label: "Open", returnFocus: openButton });
    });
    function openFile() {
      Promise.resolve(editor.openFromDevice?.()).catch((error) => toast(error?.message || "That file could not be opened.", "error"));
    }
    function importMermaid() {
      Promise.resolve(editor.importMermaid?.()).catch((error) => toast(error?.message || "Mermaid import is not available.", "error"));
    }

    function canOpenFile() {
      return typeof editor.openFromDevice === "function" && editor.transfers?.available?.openFile !== false;
    }

    function canImportMermaid() {
      return typeof editor.importMermaid === "function" && editor.transfers?.available?.mermaidImport === true;
    }

    function metadataOf(file) {
      return metadata.get(file?.fileId) ?? (file?.tickets ? { tickets: file.tickets, kinds: D.diagramKinds?.(ctx.sample?.source?.(file.fileId)) ?? [] } : null);
    }

    function loadMetadata(current) {
      const entries = current.entries ?? [];
      if (!current.rootAvailable || current.status !== "ready" || !entries.length) {
        if (metadataSignature) { metadata = new Map(); metadataSignature = ""; }
        return;
      }
      const key = entries.map(file => `${file.fileId}:${file.modified ?? ""}:${revisions.get(file.fileId) ?? 0}`).join("|");
      if (metadataSignature === key || metadataPending === key) return;
      metadataPending = key;
      if (ctx.sample?.active()) {
        metadata = new Map(entries.map(file => [file.fileId, {
          tickets: file.tickets ?? [], kinds: D.diagramKinds?.(ctx.sample.source?.(file.fileId)) ?? [],
        }]));
        metadataSignature = key;
        metadataPending = "";
        return;
      }
      void directory?.readMetadata?.(entries).then((values) => {
        if (destroyed || metadataPending !== key) return;
        metadata = values ?? new Map();
        metadataSignature = key;
        metadataPending = "";
        render({ force: true });
      });
    }

    // ---- Thumbnails ----
    function thumbKey(file) {
      return `${file.fileId}:${file.modified ?? ""}:${revisions.get(file.fileId) ?? 0}:${dark ? "dark" : "light"}:${iconGeneration}`;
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
            const source = ctx.sample?.active() ? ctx.sample.source?.(file.fileId) : directory?.readSource ? await directory.readSource(file) : null;
            if (source === null) description = { kind: "unreadable" };
            else {
              const assets = root.LedgerBoardDiagramAssets;
              const read = assets.loadModel().readDiagram(source);
              if (read.kind !== "editable") description = { kind: "unsupported" };
              else {
                await assets.loadThumbnailsAsync();
                await assets.registerThumbnailPacks(read.document);
                description = describeThumbnail(source, darkNow);
              }
            }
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
        const svg = root.LedgerBoardDiagramLinks.svg(description, "", { className: "studio-home__thumb-svg", hidden: true });
        thumb.replaceChildren(svg);
      } else {
        thumb.replaceChildren(placeholder(description.kind));
      }
      const extra = card.querySelector(".studio-home__card-extra");
      if (extra) {
        const linked = ticketLabels(description.tickets ?? []);
        const pages = description.pages > 1 ? el("span", { class: "studio-home__card-pages", text: `${description.pages} pages` }) : null;
        extra.replaceChildren(...[...linked, pages].filter(Boolean));
      }
    }

    function ticketLabels(ids) {
      if (!ids.length) return [el("span", { class: "studio-home__card-unlinked", text: "Not on a ticket" })];
      const linked = ids.slice(0, 2).map((id) => {
        const ticket = tickets.find?.(id);
        const status = ticket ? tickets.status?.(ticket.column ?? ticket.columnId) : null;
        const glyph = el("span", { class: "studio-home__card-ticket-status", "aria-hidden": "true" });
        if (status) {
          glyph.style.color = status.color;
          glyph.append(svgEl("svg", { viewBox: "0 0 24 24", width: 13, height: 13, "aria-hidden": "true" },
            svgEl("use", { href: `#${status.icon}` })));
        } else glyph.append(icon("tree-ticket", { size: 13 }));
        return el("span", {
          class: "studio-home__card-ticket", title: ticket ? `${id}: ${ticket.title}` : `${id} (not on this board)`,
        }, glyph, el("span", { class: "studio-home__card-ticket-id", text: id }),
        ticket?.title ? el("span", { class: "studio-home__card-ticket-title", text: ticket.title }) : null);
      });
      if (ids.length > 2) linked.push(el("span", { class: "studio-home__card-ticket", text: `+${ids.length - 2}` }));
      return linked;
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
        }, { root: container, rootMargin: "0px" });
      }
      card.__studioFile = file;
      if (observer) observer.observe(card);
      else loadThumbnail(card, file);
    }

    // ---- Card actions ----
    async function renameCard(node) {
      if (!directory) return;
      lastFocus = node.path;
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
      else {
        lastFocus = result.path;
        announce(`Renamed to ${stemOf(result.path.split("/").pop())}.`);
        focusCard(lastFocus);
      }
    }

    async function deleteCard(node) {
      if (!directory) return;
      const cards = [...content.querySelectorAll(".studio-home__card")];
      const section = lastSection;
      const index = cards.findIndex(card => card.dataset.path === node.path && (!section || card.closest("[data-section]")?.dataset.section === section));
      const start = index < 0 ? cards.findIndex(card => card.dataset.path === node.path) : index;
      const next = start < 0 ? null : cards.slice(start + 1).find(card => card.dataset.path !== node.path)
        ?? cards.slice(0, start).reverse().find(card => card.dataset.path !== node.path);
      const path = next?.dataset.path ?? "";
      const nextSection = next?.closest("[data-section]")?.dataset.section ?? "";
      const stem = stemOf(node.name);
      const ok = await ui?.dialog?.confirm?.({
        title: `Delete “${stem}”?`,
        message: standalone
          ? `This permanently deletes “${stem}” from your folder. This cannot be undone.`
          : `This moves “${stem}” to the trash. You can restore it from there.`,
        confirmLabel: standalone ? "Delete permanently" : "Move to trash",
        danger: true,
      });
      if (ok) {
        lastFocus = path;
        lastSection = nextSection;
        pendingFocus = { path, section: nextSection };
        const result = await directory.delete(node.path);
        if (result?.ok) {
          if (focusCard(path, "open", nextSection)) pendingFocus = null;
        } else pendingFocus = null;
      }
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

    function openNode(node, source) {
      lastFocus = node.path;
      const change = () => {
        if (ctx.sample?.active()) return ctx.sample.open?.(node.file?.id);
        if (directory?.open) return directory.open(node.path, { wait: true });
        if (node.file) return editor.openEntry?.(node.file);
      };
      const outcome = ctx.transition ? ctx.transition({ source, target: "#studioCanvasHost", change }) : change();
      if (outcome?.catch) void outcome.catch((error) => root.console?.error?.(error));
    }

    function card(node, { showFolder = false } = {}) {
      const file = node.file ?? {};
      const stem = stemOf(node.name);
      const legacy = isLegacyName(node.name);
      const folder = node.path.split("/").slice(0, -1).join(" / ");
      const metaParts = [showFolder ? (folder || "Top level") : ""].filter(Boolean);
      const age = D.studioTreeAge?.(Number(file.modified), Date.now()) ?? "";
      const changed = age === "Just now" || age === "Yesterday" ? age.toLowerCase() : age;
      const tooltip = changed ? `${stem}\nChanged ${changed}` : stem;
      const open = el("button", {
        type: "button",
        class: "studio-home__card-open",
        "data-testid": "home-card-open",
        title: tooltip,
        draggable: !ctx.sample?.active() ? "true" : undefined,
      },
      el("span", { class: "studio-home__thumb", "data-state": "loading", "aria-hidden": "true" }, placeholder("loading")),
      el("span", { class: "studio-home__card-body" },
        el("span", { class: "studio-home__card-name", title: tooltip, text: stem }),
        el("span", { class: "studio-home__card-meta" },
          legacy ? el("span", { class: "studio-home__card-badge", text: "Older format" }) : null,
          metaParts.length ? el("span", { class: "studio-home__card-where", text: metaParts.join(" · ") }) : null,
          el("span", { class: "studio-home__card-extra" }, ticketLabels(metadataOf(file)?.tickets ?? [])))));
      const more = el("button", {
        type: "button",
        class: "studio-btn studio-btn--ghost studio-btn--icon studio-btn--small studio-home__card-more",
        "aria-label": `Actions for ${stem}`,
        "aria-haspopup": "menu",
        "aria-expanded": "false",
        title: "More actions",
        "data-testid": "home-card-more",
      }, icon("more", { size: 16 }));
      const link = el("button", {
        type: "button", class: "studio-btn studio-btn--ghost studio-btn--icon studio-btn--small studio-home__card-link",
        "aria-label": `Link ${stem} to tickets`, "aria-haspopup": "dialog", "aria-expanded": "false",
        title: "Link to tickets", "data-testid": "home-card-link",
      }, icon("shell-link", { size: 16 }));
      link.hidden = !tickets.all?.().length && !tickets.create;
      const article = el("article", {
        class: "studio-home__card",
        "data-path": node.path,
        "data-testid": "home-card",
        "data-legacy": legacy ? "true" : undefined,
        draggable: !ctx.sample?.active() ? "true" : undefined,
      }, open, link, more);
      article.addEventListener("focusin", () => {
        lastFocus = node.path;
        lastSection = article.closest("[data-section]")?.dataset.section ?? "";
      });
      article.addEventListener("dragstart", (event) => {
        if (ctx.sample?.active() || event.target.closest?.('[data-testid="home-card-more"], [data-testid="home-card-link"]')) { event.preventDefault(); return; }
        dragged = { path: node.path, type: "file" };
        event.dataTransfer?.setData("application/x-ledgerboard-diagram-path", node.path);
        event.dataTransfer?.setData("text/plain", stem);
        if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
        root.document.dispatchEvent(new root.CustomEvent("studio-diagram-drag", { detail: { path: node.path, type: "file" } }));
      });
      article.addEventListener("dragend", () => { dragged = null; root.document.dispatchEvent(new root.CustomEvent("studio-diagram-drag")); });
      link.addEventListener("click", () => ctx.ticketLinksButton?.(link, file));
      open.addEventListener("click", () => openNode(node, open.querySelector(".studio-home__thumb")));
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

    function section({ id, heading, headingIcon, path = null, cards, action, bare = false }) {
      const headingId = `studioHomeSection-${id}`;
      const grid = el("div", { class: "studio-home__grid" }, cards);
      if (bare) {
        return el("section", { class: "studio-home__section is-bare", "aria-label": heading, "data-section": id, "data-testid": "home-section" }, grid);
      }
      const group = el("section", { class: "studio-home__section", "aria-labelledby": headingId, "data-section": id, "data-testid": "home-section" },
        el("div", { class: "studio-home__section-head" },
          el("h3", { class: "studio-home__section-title", id: headingId },
            headingIcon ? icon(headingIcon, { size: 15 }) : null,
            path === null ? el("span", { text: heading }) : crumbs(path)),
          el("span", { class: "studio-home__section-count", text: String(cards.filter((node) => node.classList.contains("studio-home__card")).length) }),
          action ?? null),
        grid);
      if (path) {
        const over = (event) => {
          if (!dragged?.path && !Array.from(event.dataTransfer?.types ?? []).includes("application/x-ledgerboard-diagram-path")) return;
          event.preventDefault();
          if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
          group.classList.add("is-drop-target");
        };
        group.addEventListener("dragenter", over);
        group.addEventListener("dragover", over);
        group.addEventListener("dragleave", (event) => { if (!group.contains(event.relatedTarget)) group.classList.remove("is-drop-target"); });
        group.addEventListener("drop", (event) => {
          const source = event.dataTransfer?.getData("application/x-ledgerboard-diagram-path") || dragged?.path;
          if (!source) return;
          event.preventDefault();
          group.classList.remove("is-drop-target");
          const problem = D.studioTreeMoveProblem?.(source, dragged?.type || "file", path);
          if (!problem) void directory?.move?.(source, path);
          root.document.dispatchEvent(new root.CustomEvent("studio-diagram-drag"));
        });
      }
      return group;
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
      const all = D.studioTreeFiles?.(current.tree) ?? [];
      const query = fold(search.trim());
      const files = all.filter(node => {
        if (only && !only.has(node.path)) return false;
        const data = metadataOf(node.file);
        if (kind !== "all" && !data?.kinds?.includes(kind)) return false;
        if (!query) return true;
        const linked = data?.tickets ?? [];
        return [node.path, data?.title, ...linked, ...linked.map(id => tickets.find?.(id)?.title)]
          .filter(Boolean).some(value => fold(value).includes(query));
      });
      const entries = files.map(node => ({ ...node.file, path: node.path, name: node.name, type: "file" }));
      return { tree: treeFor(entries, current.tree), files, matches: files.length, total: all.length };
    }

    function countFiles(tree) {
      return D.studioTreeFiles ? D.studioTreeFiles(tree).length : 0;
    }

    function renderHero(current, total) {
      const rooted = current.rootAvailable !== false;
      const ticketId = current.filter?.ticketId ?? "";
      const compact = rooted && total > 0;
      hero.dataset.size = compact ? "compact" : "full";
      hero.hidden = compact;
      if (!total) {
        title.textContent = "Draw your first diagram";
        lede.textContent = "Start with an empty page, or change one of these.";
      } else {
        title.textContent = "Diagrams";
        lede.textContent = "";
      }
      lede.hidden = !lede.textContent;
      newButton.hidden = Boolean(ticketId);
      foldersButton.hidden = !rooted;
      foldersButton.setAttribute("aria-expanded", String(ctx.layout?.sidebarOpen?.() ?? false));
      const project = standalone && typeof ctx.openProject === "function" && !ctx.sample?.active();
      openButton.hidden = !canOpenFile() && !project && !canImportMermaid() && !ctx.hasVersionHistory?.();
      quietActions.hidden = foldersButton.hidden && openButton.hidden;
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

    let lastSignature = "";
    let lastHeroMode = "";

    function signature(current) {
      const entries = (current.entries ?? []).map((entry) => `${entry.path}|${entry.fileId ?? ""}|${entry.modified ?? ""}|${revisions.get(entry.fileId) ?? 0}`).join("\n");
      const linked = current.linked ? [...current.linked].sort().join("\n") : "-";
      return [current.status, current.rootAvailable, current.rootLabel, current.error, search, kind, metadataSignature, current.filter?.ticketId,
        current.returnTicket, current.linkedStatus, linked, dark, visible(), entries].join("\u0001");
    }

    function visible() {
      return !startingDiagram && !container.closest("[hidden]");
    }

    function startingGrid(rooted) {
      if (!visible()) {
        if (startingDiagram && !container.closest("[hidden]")) replaceContent(skeleton());
        else replaceContent();
        return;
      }
      const grid = content.querySelector(".studio-start-wrapper") ?? studio.templates?.startingGrid?.({ store, newDiagram, announce });
      if (!grid) return;
      if (!rooted) { replaceContent(grid); return; }
      const empty = content.querySelector(".studio-home__empty") ?? el("div", { class: "studio-home__empty" });
      if (empty.firstElementChild !== grid) empty.replaceChildren(grid);
      replaceContent(empty);
    }

    function focusCard(path, control = "open", section = lastSection) {
      const cards = [...content.querySelectorAll(".studio-home__card")];
      const matches = cards.filter(item => item.dataset.path === path);
      const card = matches.find(item => item.closest("[data-section]")?.dataset.section === section) ?? matches[0];
      const target = card?.querySelector(`[data-testid="home-card-${control}"]`) ?? card?.querySelector('[data-testid="home-card-open"]');
      if (target) target.focus({ preventScroll: false });
      else if (path === "") {
        const fallback = newButton.hidden ? searchBox.hidden ? ticketStrip.querySelector("button") : searchInput : newButton;
        if (fallback && !fallback.hidden) { fallback.focus(); return true; }
      }
      return Boolean(target);
    }

    function replaceContent(...nodes) {
      if (nodes.length === content.childNodes.length && nodes.every((node, index) => node === content.childNodes[index])) return;
      const active = root.document.activeElement;
      const card = content.contains(active) ? active.closest(".studio-home__card") : null;
      const path = card?.dataset.path;
      const section = card?.closest("[data-section]")?.dataset.section ?? "";
      const control = active?.dataset?.testid?.replace("home-card-", "") || "open";
      content.replaceChildren(...nodes);
      if (pendingFocus !== null && focusCard(pendingFocus.path, "open", pendingFocus.section)) pendingFocus = null;
      if (path) focusCard(path === lastFocus ? path : lastFocus || path, control, section);
    }

    function render({ force = false } = {}) {
      if (destroyed) return;
      if (press.held()) {
        renderPending = Boolean(renderPending) || force;
        return;
      }
      const current = state();
      loadMetadata(current);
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
      toolbar.hidden = false;
      searchBox.hidden = !rooted || !total;
      searchActions.hidden = searchBox.hidden && newButton.hidden;
      const available = new Set((current.entries ?? []).flatMap(file => metadata.get(file.fileId)?.kinds ?? []));
      filters.hidden = !rooted || !total || available.size < 2;
      const choices = FILTERS.filter(([id]) => id === "all" || available.has(id));
      if (kind !== "all" && (available.size < 2 || !available.has(kind))) kind = "all";
      if (filters.dataset.choices !== choices.map(([id]) => id).join("|")) {
        filters.dataset.choices = choices.map(([id]) => id).join("|");
        filters.replaceChildren(...choices.map(([id, label]) => el("button", {
          type: "button", class: "studio-home__filter", "aria-pressed": String(kind === id), "data-kind": id,
          onClick: () => { kind = id; render(); },
        }, label)));
      } else for (const button of filters.children) button.setAttribute("aria-pressed", String(button.dataset.kind === kind));
      container.dataset.status = current.status ?? "";
      observer?.disconnect();

      if (current.status === "idle" || (current.status === "loading" && !current.entries?.length)) {
        content.setAttribute("aria-busy", "true");
        replaceContent(skeleton());
        return;
      }
      content.removeAttribute("aria-busy");
      if (current.status === "error") {
        replaceContent(panel("error", {
          iconName: "tree-alert",
          tone: "danger",
          heading: "Couldn’t read your diagrams",
          message: current.error,
          buttons: [el("button", { type: "button", class: "studio-btn studio-btn--primary", "data-testid": "home-retry", onClick: () => void directory?.refresh?.() }, "Try again")],
        }));
        return;
      }
      if (!rooted) {
        startingGrid(false);
        return;
      }
      if (!total) {
        startingGrid(true);
        return;
      }
      const view = filtered(current);
      const files = D.studioTreeFiles ? D.studioTreeFiles(view.tree) : [];
      if (ticketId) {
        if (current.linkedStatus !== "ready") {
          content.setAttribute("aria-busy", "true");
          replaceContent(skeleton());
          return;
        }
        if (!files.length && !search) {
          const ticket = tickets.find?.(ticketId);
          replaceContent(panel("no-linked", {
            iconName: "tree-ticket",
            heading: `Nothing linked to ${ticketId} yet`,
            message: ticket ? "Use New linked diagram above and the drawing stays linked to this ticket." : "This ticket is not on the current board.",
          }));
          return;
        }
      }
      if ((search || kind !== "all") && !files.length) {
        replaceContent(panel("no-match", {
          iconName: "search",
          heading: "No matches",
          message: search ? `No diagram matches “${search.trim()}”.` : "No diagrams match this kind.",
          buttons: [el("button", { type: "button", class: "studio-btn", "data-testid": "home-clear-search", onClick: () => clearSearch(true) }, "Clear search")],
        }));
        return;
      }
      const sections = [];
      if (search || ticketId || kind !== "all") {
        sections.push(section({
          id: ticketId && !search && kind === "all" ? "linked" : "results",
          heading: ticketId && !search && kind === "all" ? "Linked diagrams" : search ? `Results for “${search.trim()}”` : FILTERS.find(([id]) => id === kind)[1],
          headingIcon: ticketId && !search ? "tree-ticket" : "search",
          cards: files.map((node) => card(node, { showFolder: true })),
          bare: Boolean(ticketId && !search && kind === "all"),
        }));
      } else {
        const groups = D.studioTreeSections ? D.studioTreeSections(view.tree) : [{ path: "", name: "", files }];
        const topLevel = groups.find((group) => !group.path);
        if (!topLevel && groups.some(group => group.path)) groups.unshift({ path: "", name: "", files: [] });
        const hasFolders = D.studioTreeFolders ? D.studioTreeFolders(current.tree).length > 0 : groups.some(group => group.path);
        const recent = total >= 12 && D.studioTreeRecent ? D.studioTreeRecent(view.tree, 4) : [];
        if (recent.length) sections.push(section({
          id: "recent", heading: "Recent", headingIcon: "home-clock",
          cards: recent.map((node) => card(node, { showFolder: hasFolders })),
        }));
        groups.forEach((group, index) => {
          const cards = group.files.map((node) => card(node));
          if (!group.path && !cards.length) return;
          sections.push(section({
            id: group.path ? `folder-${index}` : "top",
            heading: group.path ? group.name || group.path : hasFolders ? "Top level" : "All diagrams",
            headingIcon: group.path ? "tree-folder" : null,
            path: group.path || null,
            cards,
            bare: false,
            action: group.path ? el("button", {
              type: "button",
              class: "studio-btn studio-btn--ghost studio-btn--small studio-home__section-new",
              "aria-label": `New diagram in ${group.path}`,
              title: `New diagram in ${group.path}`,
              "data-testid": "home-section-new",
              onClick: () => void studio.templates?.newFromStart?.({ store, directory, newDiagram, folder: group.path, announce }),
            }, icon("plus", { size: 14 }), el("span", { text: "New here" })) : null,
          }));
        });
      }
      replaceContent(...sections);
    }

    function clearSearch(focus) {
      search = "";
      kind = "all";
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
        const first = content.querySelector(".studio-home__card-open, .studio-start-card");
        if (first) {
          event.preventDefault();
          first.focus();
        }
      }
    });

    // Horizontal arrows and Tab follow reading order; vertical arrows select the nearest picture above or below.
    content.addEventListener("keydown", (event) => {
      if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
      const items = [...content.querySelectorAll(".studio-home__card-open, .studio-start-card")];
      const index = items.indexOf(event.target);
      if (index < 0) return;
      event.preventDefault();
      event.stopPropagation();
      let target = null;
      if (event.key === "Home") target = items[0];
      else if (event.key === "End") target = items[items.length - 1];
      else if (event.key === "ArrowLeft") target = items[index - 1];
      else if (event.key === "ArrowRight") target = items[index + 1];
      else {
        const down = event.key === "ArrowDown";
        const from = items[index].getBoundingClientRect();
        const center = from.left + from.width / 2;
        let nearest = Infinity;
        for (const candidate of items) {
          if (candidate === items[index]) continue;
          const box = candidate.getBoundingClientRect();
          const dy = down ? box.top - from.bottom : from.top - box.bottom;
          if (dy < -1) continue;
          const score = dy * 4 + Math.abs(box.left + box.width / 2 - center);
          if (score < nearest) { nearest = score; target = candidate; }
        }
        if (!target && !down && !searchBox.hidden) target = searchInput;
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
    const onDrag = (event) => { dragged = event.detail?.path ? { path: event.detail.path, type: event.detail.type || "file" } : null; };
    root.document?.addEventListener("studio-diagram-drag", onDrag);
    cleanups.push(() => root.document?.removeEventListener("studio-diagram-drag", onDrag));
    const onIcons = () => {
      iconGeneration++;
      thumbs.clear();
      loading.clear();
      render({ force: true });
    };
    root.document?.addEventListener("diagram-icons-changed", onIcons);
    cleanups.push(() => root.document?.removeEventListener("diagram-icons-changed", onIcons));

    render({ force: true });

    const api = {
      render: () => render({ force: true }),
      show: () => render(),
      opening(value) {
        if (startingDiagram === value) return;
        startingDiagram = value;
        render();
      },
      clearFilters: () => clearSearch(false),
      reset() {
        clearSearch(false);
        lastFocus = null;
        pendingFocus = null;
        metadata.clear();
        revisions.clear();
        lastSignature = "";
        render({ force: true });
      },
      focus(path) {
        if (path && focusCard(path)) { lastFocus = path; return; }
        if (lastFocus && focusCard(lastFocus)) return;
        const target = content.querySelector(".studio-home__card-open") ?? (newButton.hidden ? null : newButton)
          ?? ticketStrip.querySelector("button");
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
