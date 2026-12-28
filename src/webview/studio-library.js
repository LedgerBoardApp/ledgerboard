/**
 * LedgerBoard Diagram Studio: the shape library (`#studioLibraryPanel`).
 *
 * `LedgerBoardStudio.library.mount(ctx)` builds a search box, the recently used shapes and one
 * accordion per registered shape pack with a sub-accordion per category. Each shape is a live-rendered
 * preview that inserts at the centre of the view on click, Enter or Space; with Alt (or "Insert and
 * connect" in its context menu) it is placed beside the single selected shape and connected to it.
 * Shapes drag onto the canvas as `application/x-ledgerboard-shape` data holding the shape ref.
 *
 * Packs are read live: a pack registered at runtime appears when the store emits `packs`, and the
 * panel also re-checks the registry whenever it is shown, focused or hovered. A pack that cannot be
 * read shows an inline error row instead of breaking the panel. Collapsed sections are remembered
 * for the session; shape grids are built only when expanded and previews render when scrolled into
 * view, so large packs stay light.
 *
 * Keyboard: the panel body is one tab stop. Arrow keys move through headers and the shape grid, Home
 * and End jump to the ends, Left and Right collapse and expand headers, Enter or Space inserts,
 * Alt+Enter inserts and connects, Shift+F10 opens the shape's menu, and typing a letter, `/` or
 * Ctrl+K (⌘K on macOS) searches. In the search box, Arrow Down moves to the results and Escape clears it.
 *
 * DOM: `#studioLibrarySearch`; `[data-section]` (`recent`, `results`, `pack:<id>`); toggles
 * `.studio-lib-toggle[aria-expanded]`; shapes `.studio-lib-item[data-ref]`.
 */
(function defineStudioLibrary(root) {
  "use strict";

  const studio = root.LedgerBoardStudio ?? (root.LedgerBoardStudio = {});
  const MIME = "application/x-ledgerboard-shape";
  const MIME_NAME = "application/x-ledgerboard-shape-name";
  const MIME_KEY = "application/x-ledgerboard-shape-key";
  const STATE_KEY = "ledgerboard.studio.library.sections";
  const LARGE_PACK = 120;
  const CELL = 40;
  const SHAPES_PACKS = ["basic", "flowchart", "symbols", "annotation", "services"];
  const mounts = new WeakMap();
  const previews = new Map();
  let counter = 0;

  const dom = () => studio.dom;
  const model = () => root.LedgerBoardDiagram;

  function readExpanded() {
    try {
      const value = JSON.parse(root.sessionStorage?.getItem(STATE_KEY) ?? "null");
      return new Map(value && typeof value === "object" ? Object.entries(value).filter(([, open]) => typeof open === "boolean") : []);
    } catch {
      return new Map();
    }
  }

  function writeExpanded(map) {
    try {
      root.sessionStorage?.setItem(STATE_KEY, JSON.stringify(Object.fromEntries(map)));
    } catch {
      // Storage can be unavailable; the panel then remembers sections until the page reloads.
    }
  }

  function recordToSvg(record) {
    const node = document.createElementNS(dom().SVG_NS, record.tag);
    for (const [name, value] of Object.entries(record.attrs ?? {})) {
      if (name === "style" || name === "id" || name.startsWith("data-") || /^on/i.test(name)) continue;
      node.setAttribute(name, String(value));
    }
    if (record.text !== undefined) node.textContent = record.text;
    for (const child of record.children ?? []) node.append(recordToSvg(child));
    return node;
  }

  function buildPreview(ref, cell, { padding = 3, strokeWidth = 1.5, fill } = {}) {
    const m = model();
    const svg = dom().svgEl("svg", {
      class: "studio-lib-svg", viewBox: `0 0 ${cell} ${cell}`, width: cell, height: cell, "aria-hidden": "true", focusable: "false",
    });
    try {
      if (ref === "text") {
        svg.append(dom().svgEl("text", { x: cell / 2, y: cell / 2 + 7, "text-anchor": "middle", fill: "currentColor",
          "font-size": "23", "font-family": "var(--font)", "font-weight": "600" }, "Aa"));
        return svg;
      }
      const plan = m.libraryPreview(ref, { cell, padding, strokeWidth, fill });
      const dark = root.LedgerBoardDiagramLinks?.prefersDark?.() === true;
      const theme = dark && m.darkTheme ? { ...m.libraryPreviewTheme, background: m.darkTheme.background } : m.libraryPreviewTheme;
      const record = plan && m.renderObject(plan.page, "preview", { theme });
      if (!record) throw new Error(`No preview for ${ref}`);
      svg.append(recordToSvg(record));
    } catch {
      svg.classList.add("is-broken");
      svg.append(...dom().icon("lib-error", { size: cell }).childNodes);
      svg.setAttribute("viewBox", "-10 -10 40 40");
    }
    return svg;
  }

  /** A cached, cloned preview of `ref` drawn in a `cell`-unit square. */
  function preview(ref, version, cell = CELL, options) {
    const key = `${ref}@${version}|${cell}|${options?.padding ?? 3}|${options?.strokeWidth ?? 1.5}|${options?.fill ?? ""}|${root.LedgerBoardDiagramLinks?.prefersDark?.() === true}`;
    if (!previews.has(key)) previews.set(key, buildPreview(ref, cell, options));
    return previews.get(key).cloneNode(true);
  }

  function packVersion(entry) {
    return model().listPacks().find((pack) => pack.id === entry.pack)?.version ?? "0";
  }

  function browserIconFiles(folder = false) {
    const { el } = dom();
    const input = el("input", { type: "file", accept: folder ? undefined : ".zip", multiple: !folder, hidden: true,
      "aria-hidden": "true", tabindex: "-1", ...(folder ? { webkitdirectory: true } : {}) });
    document.body.append(input);
    return new Promise(resolve => {
      input.addEventListener("change", () => {
        const files = [...(input.files ?? [])];
        input.remove();
        resolve(files);
      }, { once: true });
      input.addEventListener("cancel", () => { input.remove(); resolve([]); }, { once: true });
      input.click();
    });
  }

  async function addIcons(provider, { manager, standalone = false, announce = () => undefined, showToast = () => undefined, folder = false } = {}) {
    const assets = root.LedgerBoardDiagramAssets;
    const files = assets.loadProjectFiles();
    const model = assets.loadIconSets();
    let inputs;
    if (!standalone && manager?.pickIcons) {
      const reply = await manager.pickIcons(provider, folder);
      if (reply?.cancelled) return;
      if (reply?.ok) inputs = reply.inputs;
      else if (reply?.code !== "unsupported") throw new Error(reply?.message || "The icons could not be opened.");
    }
    if (!inputs) {
      const picked = await browserIconFiles(folder);
      if (!picked.length) return;
      if (folder) inputs = [{ provider, files: picked.map(file => ({ path: file.webkitRelativePath || file.name, file })) }];
      else inputs = picked.map(file => ({ file, provider }));
    }
    const device = model.createIconDeviceStore({ request: (type, data) => manager?.request?.(type, data), standalone });
    const progress = ({ current, total, added }) => {
      if (added) return;
      if (current % 16 === 0 || current === 0) announce(`Reading icons: ${current} of ${total}…`);
    };
    const result = await model.addIconSets({ provider, inputs, device, progress });
    if (manager) manager.signal?.();
    void root.LedgerBoardStudio?.editor?.shareIcons?.();
    for (const item of result) {
      const message = model.iconMessage(item);
      announce(message);
      showToast(message, item.stored === false ? "warning" : "success");
    }
    root.LedgerBoardDiagramLinksInvalidate?.();
    return result;
  }

  function mount(ctx = {}) {
    const container = ctx.root?.querySelector?.("#studioLibraryPanel") ?? document.getElementById("studioLibraryPanel");
    if (!container) return { focusSearch() {}, destroy() {} };
    if (mounts.has(container)) return mounts.get(container).api;
    try {
      const instance = createLibrary(container, ctx);
      mounts.set(container, instance);
      return instance.api;
    } catch (error) {
      root.console?.error(error);
      return { focusSearch() {}, destroy() {} };
    }
  }

  function createLibrary(container, ctx) {
    const { el, icon, clear } = dom();
    const m = model();
    const store = ctx.store;
    const manager = ctx.editor?.packs ?? studio.packs;
    const announce = (text) => (ctx.announce ?? studio.ui?.announce)?.(text);
    const id = `studioLib${++counter}`;
    // Shortcut names follow the platform: ⌘ and ⌥ on macOS, Ctrl and Alt elsewhere.
    const mac = m.inspectorIsMac(root.navigator);
    const expanded = readExpanded();
    const entries = new Map();
    const cleanups = [];
    const phoneMedia = root.matchMedia?.("(max-width: 560px)");
    let phone = Boolean(phoneMedia?.matches);
    let signature = "";
    let query = "";
    let provider = "shapes";
    let announceTimer = 0;
    let drawerTimer = 0;
    let drawerClosedForDrag = false;
    let paletteOpen = false;
    let draggedShape = null;

    const listen = (target, type, handler, options) => {
      target?.addEventListener(type, handler, options);
      cleanups.push(() => target?.removeEventListener(type, handler, options));
    };

    // ---- Skeleton -------------------------------------------------------------------------------

    const search = el("input", {
      class: "studio-input studio-lib-search-input", id: "studioLibrarySearch", type: "search", autocomplete: "off",
      spellcheck: "false", placeholder: "Find a shape", "aria-label": "Search shapes", "aria-controls": `${id}Body`,
      "aria-keyshortcuts": m.inspectorAriaShortcuts(["/", "mod+k"], { mac }),
    });
    const clearButton = el("button", {
      type: "button", class: "studio-btn studio-btn--ghost studio-btn--icon studio-btn--small studio-lib-clear", hidden: true,
      "aria-label": "Clear search", title: "Clear search", onClick: () => setQuery("", { focus: true }),
    }, icon("close", { size: 14 }));
    const tabs = el("div", { class: "studio-lib-tabs", role: "tablist", "aria-label": "Shape libraries" },
      ...[["shapes", "Shapes"], ["azure", "Azure"], ["aws", "AWS"], ["google", "Google"]].map(([key, name]) => el("button", {
        type: "button", role: "tab", class: "studio-lib-tab", "aria-selected": String(key === provider), tabindex: key === provider ? "0" : "-1",
        ...(key === "google" ? { "aria-label": "Google Cloud" } : {}),
        dataset: { provider: key }, onClick: () => setProvider(key),
      }, name)));
    const packsButton = el("button", { type: "button", class: "studio-btn studio-btn--ghost studio-btn--small studio-lib-packs-button",
      "data-testid": "studio-packs-open", onClick: () => studio.packsUi?.open({ manager, announce, standalone: ctx.standalone }) }, "Shapes and icons");
    const cloudNote = el("p", { class: "studio-lib-cloud-note", hidden: true });
    const cloudActions = el("div", { class: "studio-lib-cloud-actions", hidden: true });
    const cloudHeading = el("strong", {}, "Use the vendor’s own icons");
    const cloudLink = el("a", { target: "_blank", rel: "noopener noreferrer" }, "Download them");
    const cloudTerms = el("details", { class: "studio-lib-cloud-terms" }, el("summary", {}, "Terms"), el("p", {}));
    const cloudFooterTerms = el("details", { class: "studio-lib-cloud-terms", hidden: true }, el("summary", {}, "Terms"), el("p", {}));
    const cloudAdd = el("button", { type: "button", class: "studio-btn studio-btn--small studio-btn--primary" }, "Add icons");
    const cloudFolder = el("button", { type: "button", class: "studio-btn studio-btn--small studio-btn--ghost" }, "or a folder");
    const cloudProgress = el("p", { class: "studio-lib-cloud-progress", role: "status", "aria-live": "polite" });
    cloudActions.append(cloudHeading, el("p", {}, "1. ", cloudLink), el("p", { class: "studio-lib-cloud-step" }, "2. Add the ZIP"),
      el("div", { class: "studio-lib-cloud-buttons" }, cloudAdd, cloudFolder), cloudTerms);
    const searchField = el("div", { class: "studio-lib-search-field" },
      icon("search", { size: 16, className: "studio-lib-search-icon" }), search,
      el("kbd", { class: "studio-kbd studio-lib-search-hint", "aria-hidden": "true" }, "/"), clearButton);
    const searchRow = el("div", { class: "studio-lib-search" }, searchField);
    const head = el("div", { class: "studio-lib-head" }, searchRow, tabs);
    const recentSection = el("section", { class: "studio-lib-section", dataset: { section: "recent" }, hidden: true });
    const resultsSection = el("section", { class: "studio-lib-section studio-lib-results", dataset: { section: "results" }, hidden: true, "aria-live": "off" });
    const packsHost = el("div", { class: "studio-lib-packs" });
    const body = el("div", { class: "studio-lib-body studio-scroll", id: `${id}Body` }, cloudActions, cloudProgress, recentSection, resultsSection, packsHost);
    const footer = el("div", { class: "studio-lib-footer" }, cloudNote, cloudFooterTerms, packsButton);
    const wrapper = el("div", { class: "studio-lib" }, head, body, footer);
    clear(container).append(wrapper);
    container.classList.add("studio-lib-panel");

    const observer = typeof root.IntersectionObserver === "function"
      ? new root.IntersectionObserver((records) => {
        for (const record of records) {
          if (!record.isIntersecting) continue;
          observer.unobserve(record.target);
          paint(record.target);
        }
      }, { root: body, rootMargin: "160px" })
      : null;

    // ---- Sections and items ---------------------------------------------------------------------

    function isExpanded(key, fallback = true) {
      return expanded.has(key) ? expanded.get(key) : fallback;
    }

    function paint(button) {
      const holder = button.querySelector(".studio-lib-preview");
      if (!holder || holder.childElementCount) return;
      const entry = entries.get(button.dataset.key ?? button.dataset.ref);
      if (entry) {
        const service = entry.ref?.startsWith("services.");
        const official = /^(?:azure|aws|google)-icons\./.test(entry.ref);
        holder.append(preview(entry.ref, packVersion(entry), official || service ? 64 : CELL, {
          ...(official ? { padding: 0.5 } : service ? { padding: 1 } : {}),
          ...(entry.fill ? { fill: entry.fill } : {}),
        }));
      }
    }

    function item(entry) {
      const key = entry.key ?? entry.ref;
      entries.set(key, entry);
      const label = m.libraryEntryLabel(entry);
      const button = el("button", {
        type: "button", class: "studio-lib-item", draggable: "true", tabindex: "-1", title: `${entry.fullName ?? entry.name} — ${entry.packName}`,
        "aria-label": label, dataset: { ref: entry.ref, key, nav: "item", ...(entry.text !== undefined ? { text: entry.text } : {}) },
      }, el("span", { class: "studio-lib-preview", "aria-hidden": "true" }), el("span", { class: "studio-lib-name", "aria-hidden": "true" }, entry.name));
      if (observer) observer.observe(button);
      else paint(button);
      return button;
    }

    function grid(list, label) {
      return el("div", { class: "studio-lib-grid", role: "group", "aria-label": label }, list.map(item));
    }

    function quickShapes() {
      const quick = [
        ["rect", "Box"], ["flowchart.terminator", "Start or end"], ["diamond", "Decision", "#ddd5ff"],
        ["annotation.note", "Note", "#ffe298"], ["text", "Text"],
      ].map(([ref, name, fill]) => {
        const shape = m.resolveShape(ref);
        if (ref !== "text" && !shape) return null;
        return { ref: shape?.ref ?? ref, name, id: ref, pack: shape?.pack ?? "basic", packName: "Shapes", quick: true,
          key: `quick:${ref}`, remember: shape?.ref ?? ref, ...(fill ? { fill } : {}) };
      }).filter(Boolean);
      const frame = m.resolveShape("basic.frame");
      const group = frame ? [{ ref: frame.ref, name: "Group", id: "group", pack: frame.pack, packName: "Shapes", quick: true,
        boundary: true, text: "Group", key: "quick:group", remember: frame.ref }] : [];
      return [
        el("section", { class: "studio-lib-section studio-lib-quick" }, el("h2", { class: "studio-lib-quick-heading" }, "Shapes"), grid(quick, "Shapes")),
        ...(group.length ? [el("section", { class: "studio-lib-section studio-lib-quick" },
          el("h2", { class: "studio-lib-quick-heading" }, "Boundaries"), grid(group, "Boundaries"))] : []),
      ];
    }

    function toggle({ key, label, count, level, region, thumb, onOpen, fallback = true, accessible }) {
      const open = phone || isExpanded(key, fallback);
      const button = el("button", {
        type: "button", class: `studio-lib-toggle studio-lib-toggle--${level}`, "aria-expanded": String(open), tabindex: "-1",
        "aria-controls": region.id, ...(accessible ? { "aria-label": accessible } : {}), dataset: { nav: "header", key },
      },
      icon("chevron-right", { size: 14, className: "studio-lib-chevron" }),
      thumb ?? null,
      el("span", { class: "studio-lib-toggle-label" }, label),
      count === undefined ? null : el("span", { class: "studio-lib-count", "aria-label": `${count} shapes` }, String(count)));
      region.hidden = !open;
      if (open) onOpen?.();
      button.addEventListener("click", () => {
        if (phone) return;
        const next = button.getAttribute("aria-expanded") !== "true";
        button.setAttribute("aria-expanded", String(next));
        region.hidden = !next;
        expanded.set(key, next);
        writeExpanded(expanded);
        if (next) onOpen?.();
      });
      return el(level === "pack" ? "h2" : "h3", { class: "studio-lib-heading" }, button);
    }

    function syncPhoneLayout() {
      const parent = phone ? searchRow : footer;
      if (packsButton.parentElement !== parent) parent.append(packsButton);
      const actionsParent = phone ? footer : body;
      if (cloudActions.parentElement !== actionsParent) actionsParent.prepend(cloudActions);
      footer.hidden = phone && (provider === "shapes" || Boolean(query) && !installed());
      cloudNote.hidden = provider === "shapes" || !installed();
      cloudActions.hidden = provider === "shapes" || Boolean(query) || installed();
      recentSection.hidden = phone || Boolean(query) || !recentSection.querySelector("[data-nav='item']");
    }

    function installed() {
      return provider !== "shapes" && m.listDeviceIconPacks().some(pack => pack.id === `${provider}-icons`);
    }

    function cloudInfo() {
      if (provider === "shapes") return;
      const model = m.iconProviders?.[provider];
      if (!model) return;
      cloudLink.href = model.url;
      cloudLink.setAttribute("aria-label", `Download them: official ${model.name} icons`);
      cloudHeading.textContent = provider === "azure" ? "Use Microsoft’s own icons" : provider === "aws" ? "Use Amazon’s own icons" : "Use Google Cloud’s own icons";
      cloudTerms.querySelector("p").textContent = model.terms;
      cloudFooterTerms.querySelector("p").textContent = model.terms;
    }

    function iconLoadError(error) {
      const message = error?.message || "The icon sets on this device could not be read. Add the ZIP again.";
      cloudProgress.textContent = message;
      announce(message);
    }

    async function pickIcons(folder = false) {
      cloudAdd.disabled = true;
      cloudFolder.disabled = true;
      cloudProgress.textContent = "Reading icons…";
      try {
        const result = await addIcons(provider, { manager, standalone: ctx.standalone, folder, showToast: ctx.showToast, announce: (text) => {
          cloudProgress.textContent = text;
          announce(text);
        } });
        const temporary = result?.find(item => item.stored === false);
        if (temporary) cloudProgress.textContent = root.LedgerBoardDiagram.iconMessage(temporary);
        else if (!result || result.length) cloudProgress.textContent = "";
        refreshIfChanged();
      } catch (error) {
        cloudProgress.textContent = error.message ?? String(error);
        announce(cloudProgress.textContent);
      } finally {
        cloudAdd.disabled = false;
        cloudFolder.disabled = false;
      }
    }
    cloudAdd.addEventListener("click", () => void pickIcons());
    cloudFolder.addEventListener("click", () => void pickIcons(true));

    function packThumb(section) {
      const first = section.groups[0]?.shapes[0];
      if (!first) return el("span", { class: "studio-lib-thumb" }, icon("lib-pack", { size: 16 }));
      const svg = preview(first.ref, model().listPacks().find((pack) => pack.id === section.id)?.version ?? "0", 20, { padding: 2, strokeWidth: 1.4 });
      return el("span", { class: "studio-lib-thumb", "aria-hidden": "true" }, svg);
    }

    function packSection(section) {
      const key = `pack:${section.id}`;
      const regionId = `${id}-${section.id.replace(/[^A-Za-z0-9_-]/g, "_")}`;
      const node = el("section", { class: "studio-lib-section studio-lib-pack", dataset: { section: key } });
      if (section.error) {
        node.append(el("div", { class: "studio-lib-error", role: "note" },
          icon("lib-error", { size: 16 }), el("span", {}, el("strong", {}, section.name), " ", section.error)));
        return node;
      }
      const region = el("div", { class: "studio-lib-pack-body", id: regionId, role: "region", "aria-label": `${section.name} shapes` });
      const single = section.groups.length === 1;
      const fill = () => {
        if (region.dataset.built) return;
        region.dataset.built = "true";
        if (single) {
          region.append(grid(section.groups[0].shapes, `${section.name} shapes`));
          return;
        }
        for (const group of section.groups) {
          const groupKey = `group:${section.id}/${group.id}`;
          const groupRegion = el("div", { class: "studio-lib-group-body", id: `${regionId}-${group.id.replace(/[^A-Za-z0-9_-]/g, "_")}` });
          const groupFill = () => {
            if (groupRegion.dataset.built) return;
            groupRegion.dataset.built = "true";
            groupRegion.append(grid(group.shapes, `${section.name}: ${group.name}`));
          };
          region.append(el("div", { class: "studio-lib-group", dataset: { group: group.id } },
            toggle({ key: groupKey, label: group.name, count: group.shapes.length, level: "group", region: groupRegion, onOpen: groupFill }),
            groupRegion));
        }
      };
      node.append(toggle({
        key, label: section.name, count: section.count, level: "pack", region, thumb: packThumb(section), onOpen: fill,
        fallback: section.count <= LARGE_PACK,
      }), region);
      if (section.description) node.title = section.description;
      return node;
    }

    function readSections() {
      try {
        const sections = m.librarySections(manager?.palette?.() ?? m.listPacks());
        return sections.sort((a, b) => {
          const left = SHAPES_PACKS.indexOf(a.id);
          const right = SHAPES_PACKS.indexOf(b.id);
          return left < 0 ? right < 0 ? 0 : 1 : right < 0 ? -1 : left - right;
        });
      } catch (error) {
        return [{ id: "packs", name: "Shapes and icons", count: 0, groups: [], error: `Packs could not be read: ${error.message}` }];
      }
    }

    function cloudSection(group) {
      const key = `cloud:${provider}:${group.name}`;
      const region = el("div", { class: "studio-lib-group-body", id: `${id}-${key.replace(/[^A-Za-z0-9_-]/g, "_")}` });
      const fill = () => {
        if (region.dataset.built) return;
        region.dataset.built = "true";
        region.append(grid(group.shapes, group.name));
      };
      const node = el("section", { class: "studio-lib-section studio-lib-cloud-group", dataset: { section: key } },
        toggle({ key, label: group.name, count: group.closed || group.shapes.length > 40 ? group.shapes.length : undefined,
          level: "pack", region, onOpen: fill, fallback: !group.closed && group.shapes.length <= 40,
          accessible: group.closed || group.shapes.length > 40 ? `${group.name} ${group.shapes.length} shapes` : undefined }), region);
      return node;
    }

    function cloudAll(section) {
      return el("section", { class: "studio-lib-section studio-lib-cloud-all" },
        el("h2", { class: "studio-lib-heading" }, section.name), ...section.groups.map(cloudSection));
    }

    function setProvider(next) {
      if (!["shapes", "azure", "aws", "google"].includes(next) || provider === next) return;
      provider = next;
      for (const tab of tabs.querySelectorAll("[role=tab]")) {
        const selected = tab.dataset.provider === provider;
        tab.setAttribute("aria-selected", String(selected));
        tab.tabIndex = selected ? 0 : -1;
      }
      body.scrollLeft = 0;
      cloudInfo();
      if (provider !== "shapes") void ctx.editor?.loadIcons?.([provider]).then(refreshIfChanged).catch(iconLoadError);
      buildPacks();
    }

    function buildPacks() {
      previews.clear();
      let packs = [];
      try {
        packs = m.listPacks();
      } catch {
        packs = [];
      }
      signature = paletteSignature(packs);
      const sections = provider === "shapes" ? readSections() : m.cloudLibrarySections(provider, manager?.palette?.() ?? packs);
      const installedPack = m.listDeviceIconPacks().find(pack => pack.id === `${provider}-icons`);
      if (provider !== "shapes") cloudNote.textContent = installedPack
        ? `${installedPack.shapes.length} official ${m.iconProviders[provider].name} ${installedPack.shapes.length === 1 ? 'icon' : 'icons'}`
        : "";
      cloudFooterTerms.hidden = provider === "shapes" || !installedPack;
      const nodes = provider === "shapes" ? [...quickShapes(), ...sections
        .filter(section => !["azure-groups", "aws-groups", "cloud-boundaries"].includes(section.id)).map(packSection)]
        : sections.map(section => section.all ? cloudAll(section) : cloudSection(section));
      packsHost.classList.toggle("studio-lib-cloud", provider !== "shapes");
      syncPhoneLayout();
      clear(packsHost).append(...nodes);
      if (!sections.length) {
        packsHost.append(el("p", { class: "studio-lib-empty" }, "No shape packs are installed."));
      }
      renderRecents();
      if (query) renderResults();
      syncRoving();
    }

    function refreshIfChanged() {
      let current = "";
      try {
        current = paletteSignature(m.listPacks());
      } catch {
        current = "";
      }
      if (current !== signature) buildPacks();
    }

    function paletteSignature(packs) {
      return `${m.librarySignature(packs, manager?.hiddenIds?.() ?? [])}|${m.listDeviceIconPacks().map(pack => `${pack.id}:${pack.shapes.length}`).join(',')}`;
    }

    function renderRecents() {
      const state = store?.getState?.();
      let list = [];
      try {
        list = m.libraryRecents(state?.recentShapes ?? [], { limit: 8, packs: manager?.palette?.() ?? m.listPacks() });
      } catch {
        list = [];
      }
      const regionId = `${id}-recent`;
      const region = el("div", { class: "studio-lib-pack-body", id: regionId });
      if (list.length) region.append(grid(list, "Recently used shapes"));
      clear(recentSection).append(
        toggle({ key: "recent", label: "Recently used", level: "pack", region, thumb: el("span", { class: "studio-lib-thumb" }, icon("lib-recent", { size: 16 })) }),
        region);
      recentSection.hidden = phone || !list.length || Boolean(query);
    }

    function renderResults() {
      let list = [];
      try {
        list = m.libraryResults(query, { limit: 200, packs: manager?.palette?.() ?? m.listPacks() });
      } catch {
        list = [];
      }
      const title = list.length ? `${list.length === 200 ? "200+" : list.length} ${list.length === 1 ? "shape" : "shapes"}` : "No matches";
      clear(resultsSection).append(el("h2", { class: "studio-section-title studio-lib-results-title" }, title));
      if (list.length) resultsSection.append(grid(list, `Search results for ${query}`));
      else {
        resultsSection.append(el("div", { class: "studio-lib-empty" }, icon("lib-empty", { size: 28 }),
          el("p", {}, "No shapes match ", el("strong", {}, `“${query}”`), "."),
          el("p", { class: "studio-lib-empty-hint" }, "Try a shorter word such as “data”, “cloud” or “arrow”.")));
      }
      root.clearTimeout(announceTimer);
      announceTimer = root.setTimeout(() => announce(list.length ? `${title} found.` : `No shapes match ${query}.`), 350);
    }

    function setQuery(value, { focus = false } = {}) {
      query = String(value ?? "").trim();
      if (query) void ctx.editor?.loadIcons?.().then(refreshIfChanged).catch(iconLoadError);
      cloudActions.hidden = provider === "shapes" || Boolean(query) || installed();
      if (search.value !== value) search.value = value;
      clearButton.hidden = !search.value;
      resultsSection.hidden = !query;
      packsHost.hidden = Boolean(query);
      if (query) renderResults();
      else clear(resultsSection);
      recentSection.hidden = phone || Boolean(query) || !recentSection.querySelector("[data-nav='item']");
      syncRoving();
      if (focus) search.focus();
    }

    // ---- Roving focus ---------------------------------------------------------------------------

    function navigable() {
      return [...body.querySelectorAll("[data-nav]")].filter((node) => {
        if (phone && node.dataset.nav === "header") return false;
        const hidden = node.closest("[hidden]");
        return !hidden || !body.contains(hidden);
      });
    }

    function setCurrent(node, focus = false) {
      if (!node) return;
      for (const other of body.querySelectorAll("[data-nav][tabindex='0']")) if (other !== node) other.tabIndex = -1;
      node.tabIndex = 0;
      if (focus) {
        node.focus();
        node.scrollIntoView?.({ block: "nearest" });
      }
    }

    function syncRoving() {
      const list = navigable();
      for (const node of body.querySelectorAll("[data-nav]")) if (!list.includes(node)) node.tabIndex = -1;
      const current = list.find((node) => node.getAttribute("tabindex") === "0");
      if (!current && list.length) setCurrent(list.find((node) => node.dataset.nav === "item") ?? list[0]);
    }

    function columnsOf(gridNode) {
      const template = root.getComputedStyle(gridNode).gridTemplateColumns;
      return Math.max(1, template && template !== "none" ? template.trim().split(/\s+/).length : 1);
    }

    function step(node, delta) {
      const list = navigable();
      const index = list.indexOf(node);
      return list[index + delta] ?? null;
    }

    function moveInGrid(node, key) {
      if (phone) {
        const items = navigable().filter((item) => item.dataset.nav === "item");
        const index = items.indexOf(node);
        const next = m.libraryRovingIndex(index, key, { count: items.length });
        if (next !== index && items[next]) setCurrent(items[next], true);
        else if (index === 0 && key === "ArrowLeft") search.focus();
        return;
      }
      const gridNode = node.closest(".studio-lib-grid");
      const items = [...gridNode.querySelectorAll("[data-nav='item']")];
      const index = items.indexOf(node);
      const next = m.libraryRovingIndex(index, key, { count: items.length, columns: columnsOf(gridNode) });
      if (next !== index) return setCurrent(items[next], true);
      const forward = key === "ArrowDown" || key === "ArrowRight";
      const target = forward ? step(items[items.length - 1], 1) : step(items[0], -1);
      if (target) setCurrent(target, true);
      else if (!forward) search.focus();
    }

    function onHeaderKey(node, event) {
      const open = node.getAttribute("aria-expanded") === "true";
      if (event.key === "ArrowRight") {
        if (!open) node.click();
        else setCurrent(step(node, 1), true);
      } else if (event.key === "ArrowLeft") {
        if (open) node.click();
        else {
          const parent = node.closest(".studio-lib-pack")?.querySelector(".studio-lib-toggle--pack");
          if (parent && parent !== node) setCurrent(parent, true);
        }
      } else if (event.key === "ArrowDown") {
        setCurrent(step(node, 1), true);
      } else if (event.key === "ArrowUp") {
        const previous = step(node, -1);
        if (previous) setCurrent(previous, true);
        else search.focus();
      } else {
        return false;
      }
      return true;
    }

    // ---- Placing shapes -------------------------------------------------------------------------

    function hostSize() {
      const host = document.getElementById("studioCanvasHost");
      const rect = host?.getBoundingClientRect();
      return rect && rect.width && rect.height ? { width: rect.width, height: rect.height } : { width: 960, height: 640 };
    }

    function canvasSize() {
      try {
        const size = store?.canvas?.size?.();
        if (size?.width && size?.height) return size;
      } catch {
        // A canvas that cannot report its size falls back to the host element.
      }
      return hostSize();
    }

    function viewCentre(state) {
      const view = state.view ?? { x: 0, y: 0, zoom: 1 };
      const zoom = view.zoom || 1;
      const size = canvasSize();
      return [view.x + size.width / 2 / zoom, view.y + size.height / 2 / zoom];
    }

    // Pans the canvas, without zooming, when the inserted shape landed partly off screen.
    function revealSelection() {
      const canvas = store?.canvas;
      const state = store?.getState?.();
      if (!canvas?.view?.get || !canvas.view.set || !canvas.size || !state?.page || !state.selection?.length) return;
      const next = m.inspectorRevealView(canvas.view.get(), canvas.size(), m.boundsOf(state.page, state.selection));
      if (next) canvas.view.set(next);
    }

    function connectSource(state) {
      if (state.selection?.length !== 1) return null;
      const object = state.page?.objects[state.selection[0]];
      return m.isNode(object) ? state.selection[0] : null;
    }

    // At a narrow width the library is a drawer over the canvas; it gets out of the way of a new shape.
    const layout = ctx.layout ?? null;
    const drawerOpen = () => Boolean(layout?.isNarrow?.() && layout.overlay?.() === "sidebar");

    function closeDrawer() {
      if (!drawerOpen()) return false;
      layout.setSidebar(false, { quiet: true });
      return true;
    }

    function afterInsert(outcome, edit = false) {
      if (outcome?.ok === false) return;
      revealSelection();
      if (closeDrawer()) store?.canvas?.focus?.();
      if (edit && outcome?.select?.[0]) store?.canvas?.editText?.(outcome.select[0]);
    }

    function place(entry, { connect = false, edit = false } = {}) {
      const state = store?.getState?.();
      if (!state) return;
      if (!state.document) {
        // With no diagram open, the shell can start a new one that contains the shape.
        if (typeof ctx.startWithShape === "function") {
          void Promise.resolve(ctx.startWithShape(entry.ref, entry.text, entry.remember ?? entry.key)).then((started) => {
            if (started) afterInsert({ ok: true });
          }, (error) => root.console?.error(error));
          return;
        }
        announce("Open a diagram first.");
        return;
      }
      if (connect) {
        const from = connectSource(state);
        if (!from) {
          announce("Select one shape to connect the new shape to.");
          return;
        }
        afterInsert(store.insertShape(entry.ref, { connectFrom: from, text: entry.text, remember: entry.remember ?? entry.key }), edit && entry.quick);
        return;
      }
      // The store places the whole shape in the free spot nearest the view centre (`findFreeSpot`).
      afterInsert(store.insertShape(entry.ref, { near: viewCentre(state), text: entry.text, remember: entry.remember ?? entry.key }), edit && entry.quick);
    }

    function itemMenu(node, point) {
      const entry = entries.get(node.dataset.key ?? node.dataset.ref);
      if (!entry || !studio.ui?.menu) return;
      const state = store?.getState?.();
      const canConnect = Boolean(state && connectSource(state));
      studio.ui.menu([
        { heading: entry.name },
        { id: "insert", label: "Insert at centre", icon: "lib-insert", shortcut: "Enter", onSelect: () => place(entry) },
        {
          id: "connect", label: "Insert and connect", icon: "fmt-connect", shortcut: m.canvasComboLabel?.("alt+Enter", { mac }) ?? "Alt+Enter", disabled: !canConnect,
          hint: canConnect ? undefined : "Select one shape first", onSelect: () => place(entry, { connect: true }),
        },
      ], { ...(point ? { point } : { anchor: node }), label: `${entry.name} actions`, returnFocus: node });
    }

    // ---- Drag and drop --------------------------------------------------------------------------

    function dragGhost(entry) {
      const ghost = el("div", { class: "studio-lib-ghost", "aria-hidden": "true" }, preview(entry.ref, packVersion(entry), 64, { padding: 4, strokeWidth: 2 }));
      document.body.append(ghost);
      root.requestAnimationFrame(() => ghost.remove());
      return ghost;
    }

    function onDragStart(event) {
      const node = event.target.closest?.(".studio-lib-item");
      const entry = node && entries.get(node.dataset.key ?? node.dataset.ref);
      if (!entry || !event.dataTransfer) return;
      draggedShape = { ref: entry.ref, text: entry.text, remember: entry.remember ?? entry.key };
      event.dataTransfer.setData(MIME, entry.ref);
      if (entry.text) event.dataTransfer.setData(MIME_NAME, entry.text);
      if (entry.remember ?? entry.key) event.dataTransfer.setData(MIME_KEY, entry.remember ?? entry.key);
      event.dataTransfer.effectAllowed = "copy";
      try {
        event.dataTransfer.setDragImage(dragGhost(entry), 32, 32);
      } catch {
        // Some environments refuse custom drag images; the default image still works.
      }
      node.classList.add("is-dragging");
      try {
        store?.canvas?.setDragGhost?.(entry.ref, draggedShape);
      } catch (error) {
        root.console?.error(error);
      }
      // The drawer and its scrim would swallow the drop. Hiding the drag source while the drag starts can
      // cancel it, so the drawer closes on the next task, once the drag is under way.
      root.clearTimeout(drawerTimer);
      drawerClosedForDrag = false;
      if (drawerOpen()) {
        drawerTimer = root.setTimeout(() => {
          drawerTimer = 0;
          drawerClosedForDrag = closeDrawer();
        }, 0);
      }
    }

    function onDragEnd(event) {
      draggedShape = null;
      root.clearTimeout(drawerTimer);
      drawerTimer = 0;
      if (drawerClosedForDrag) {
        drawerClosedForDrag = false;
        // Released somewhere that takes no shapes: the drawer comes back for another try.
        if (event.dataTransfer?.dropEffect === "none" && layout?.isNarrow?.()) {
          layout.setSidebar(true, { quiet: true });
          event.target.closest?.(".studio-lib-item")?.focus?.({ preventScroll: true });
        }
      }
      event.target.closest?.(".studio-lib-item")?.classList.remove("is-dragging");
      try {
        store?.canvas?.setDragGhost?.(null);
      } catch (error) {
        root.console?.error(error);
      }
    }

    // Without a canvas (it has not mounted, or failed to), drops still insert at the pointer.
    function hasShape(event) {
      return Boolean(draggedShape) || [...(event.dataTransfer?.types ?? [])].includes(MIME);
    }

    function onHostDragOver(event) {
      if (store?.canvas || !hasShape(event)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
    }

    function onHostDrop(event) {
      if (store?.canvas || !hasShape(event)) return;
      event.preventDefault();
      const ref = event.dataTransfer.getData(MIME) || draggedShape?.ref;
      const state = store?.getState?.();
      if (!ref || !state?.document) return;
      const text = event.dataTransfer.getData(MIME_NAME) || draggedShape?.text;
      const remember = event.dataTransfer.getData(MIME_KEY) || draggedShape?.remember;
      const rect = event.currentTarget.getBoundingClientRect();
      const view = state.view ?? { x: 0, y: 0, zoom: 1 };
      const zoom = view.zoom || 1;
      store.insertShape(ref, { at: [Math.round(view.x + (event.clientX - rect.left) / zoom), Math.round(view.y + (event.clientY - rect.top) / zoom)],
        text: text || undefined, remember: remember || undefined });
    }

    // ---- Events ---------------------------------------------------------------------------------

    function focusSearch() {
      if (container.hidden) return;
      search.focus();
      search.select();
    }

    function isTypeAhead(event) {
      return event.key.length === 1 && /\S/.test(event.key) && !event.ctrlKey && !event.metaKey && !event.altKey;
    }

    function onBodyKey(event) {
      const node = event.target.closest?.("[data-nav]");
      if (!node) return;
      const { key } = event;
      if (key === "/" || ((event.ctrlKey || event.metaKey) && key.toLowerCase() === "k")) {
        event.preventDefault();
        focusSearch();
        return;
      }
      if (key === "Home" || key === "End") {
        event.preventDefault();
        const list = navigable();
        setCurrent(key === "Home" ? list[0] : list[list.length - 1], true);
        return;
      }
      if (node.dataset.nav === "header") {
        if (onHeaderKey(node, event)) event.preventDefault();
        else if (isTypeAhead(event)) {
          event.preventDefault();
          setQuery(event.key, { focus: true });
        }
        return;
      }
      const entry = entries.get(node.dataset.key ?? node.dataset.ref);
      if (key === "Enter" || key === " ") {
        event.preventDefault();
        if (entry) place(entry, { connect: event.altKey });
      } else if (key === "ContextMenu" || (key === "F10" && event.shiftKey)) {
        event.preventDefault();
        itemMenu(node);
      } else if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "PageUp", "PageDown"].includes(key)) {
        event.preventDefault();
        moveInGrid(node, key);
      } else if (isTypeAhead(event)) {
        event.preventDefault();
        setQuery(event.key, { focus: true });
      }
    }

    function onSearchKey(event) {
      if (event.key === "Escape" && search.value) {
        event.preventDefault();
        event.stopPropagation();
        setQuery("");
      } else if (event.key === "ArrowDown" || (event.key === "Enter" && query)) {
        const first = navigable().find((node) => node.dataset.nav === "item") ?? navigable()[0];
        if (!first) return;
        event.preventDefault();
        if (event.key === "Enter") {
          const entry = entries.get(first.dataset.key ?? first.dataset.ref);
          if (entry) place(entry, { connect: event.altKey });
          return;
        }
        setCurrent(first, true);
      }
    }

    listen(search, "input", () => setQuery(search.value));
    listen(search, "keydown", onSearchKey);
    listen(tabs, "keydown", (event) => {
      const keys = ["ArrowRight", "ArrowLeft", "Home", "End"];
      if (!keys.includes(event.key)) return;
      const list = [...tabs.querySelectorAll("[role=tab]")];
      const index = list.indexOf(event.target);
      if (index < 0) return;
      event.preventDefault();
      const next = event.key === "Home" ? 0 : event.key === "End" ? list.length - 1
        : (index + (event.key === "ArrowRight" ? 1 : -1) + list.length) % list.length;
      setProvider(list[next].dataset.provider);
      list[next].focus();
    });
    listen(body, "keydown", onBodyKey);
    listen(body, "click", (event) => {
      const node = event.target.closest?.(".studio-lib-item");
      if (!node) return;
      setCurrent(node);
      const entry = entries.get(node.dataset.key ?? node.dataset.ref);
      if (entry) place(entry, { connect: event.altKey, edit: event.detail > 0 });
    });
    listen(body, "contextmenu", (event) => {
      const node = event.target.closest?.(".studio-lib-item");
      if (!node) return;
      event.preventDefault();
      setCurrent(node);
      itemMenu(node, event.clientX || event.clientY ? { x: event.clientX, y: event.clientY } : null);
    });
    listen(body, "focusin", (event) => {
      const node = event.target.closest?.("[data-nav]");
      if (node) setCurrent(node);
    });
    listen(body, "dragstart", onDragStart);
    listen(body, "dragend", onDragEnd);
    listen(container, "keydown", (event) => {
      if (event.target === search) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        focusSearch();
      }
    });
    listen(container, "focusin", refreshIfChanged);
    listen(container, "pointerenter", refreshIfChanged);
    if (phoneMedia) listen(phoneMedia, "change", (event) => {
      phone = event.matches;
      syncPhoneLayout();
      buildPacks();
    });
    const host = document.getElementById("studioCanvasHost");
    listen(host, "dragenter", onHostDragOver);
    listen(host, "dragover", onHostDragOver);
    listen(host, "drop", onHostDrop);

    const visibility = typeof root.MutationObserver === "function"
      ? new root.MutationObserver(() => {
        if (!container.hidden) {
          refreshIfChanged();
          refreshPalette();
        } else paletteOpen = false;
      })
      : null;
    visibility?.observe(container, { attributes: true, attributeFilter: ["hidden"] });

    function refreshPalette() {
      const next = !container.hidden && layout?.sidebarOpen?.() !== false;
      if (next && !paletteOpen) {
        renderRecents();
        syncRoving();
      }
      paletteOpen = next;
    }

    if (store?.on) cleanups.push(store.on("packs", refreshIfChanged));
    if (layout?.subscribe) cleanups.push(layout.subscribe(refreshPalette));

    paletteOpen = !container.hidden && layout?.sidebarOpen?.() !== false;
    buildPacks();

    const api = Object.freeze({
      focusSearch,
      setProvider,
      destroy() {
        for (const cleanup of cleanups.splice(0)) cleanup();
        draggedShape = null;
        observer?.disconnect();
        visibility?.disconnect();
        root.clearTimeout(announceTimer);
        root.clearTimeout(drawerTimer);
        mounts.delete(container);
        clear(container);
        container.classList.remove("studio-lib-panel");
      },
    });
    return { api };
  }

  studio.library = Object.freeze({ mount, addIcons, MIME, MIME_NAME, MIME_KEY });
})(window);
