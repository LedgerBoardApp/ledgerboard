/**
 * LedgerBoard Diagram Studio: the local reference-template gallery and New diagram split menus.
 * The catalog and renderer are shared with the diagram model; preview records are memoized by
 * template, format and theme, so searching never redraws a template.
 */
(function defineStudioTemplates(root) {
  "use strict";

  const studio = root.LedgerBoardStudio ?? (root.LedgerBoardStudio = {});
  const { el, svgEl, svgFromRecord, icon } = studio.dom ?? {};
  const thumbnails = new Map();
  let openGallery = null;

  function model() {
    return root.LedgerBoardDiagram ?? {};
  }

  function theme(store) {
    return studio.home?.prefersDark?.(store?.getState?.().settings) ?? false;
  }

  function thumbnail(id, version, dark) {
    const key = `${id}:${version}:${dark}`;
    if (thumbnails.has(key)) return thumbnails.get(key);
    const D = model();
    const page = D.diagramTemplatePage?.(id, { version });
    if (!page) return null;
    try {
      const color = dark ? D.darkTheme : D.lightTheme;
      const records = D.renderPage(page, { theme: color, version });
      const bounds = D.pageBounds(page);
      if (!records.length || !bounds) return null;
      const width = Math.max(1, bounds[2] - bounds[0]);
      const height = Math.max(1, bounds[3] - bounds[1]);
      const padding = Math.max(24, Math.max(width, height) * 0.06);
      const value = {
        records, background: color?.background ?? "transparent",
        viewBox: [bounds[0] - padding, bounds[1] - padding, width + padding * 2, height + padding * 2]
          .map(number => Number(number.toFixed(2))).join(" "),
      };
      thumbnails.set(key, value);
      return value;
    } catch (error) {
      root.console?.error?.("Diagram template preview failed", error);
      return null;
    }
  }

  function preview(id, version, dark) {
    const host = el("span", { class: "studio-template-preview", "aria-hidden": "true" });
    const value = thumbnail(id, version, dark);
    if (!value) {
      host.append(el("span", { class: "studio-template-unavailable", text: "Preview unavailable" }));
      return host;
    }
    host.style.setProperty("background-color", value.background);
    const svg = svgEl("svg", { class: "studio-template-thumb", viewBox: value.viewBox, preserveAspectRatio: "xMidYMid meet", focusable: "false" });
    for (const record of value.records) svg.append(svgFromRecord(record));
    host.append(svg);
    return host;
  }

  function currentFolder(directory, store, { open = false } = {}) {
    if (!directory) return "";
    const path = open && store?.getState?.().file?.path;
    if (path) return directory.folderOf?.(path) ?? "";
    const selected = directory.find?.(directory.state?.selectedPath);
    if (!selected) return "";
    return selected.type === "folder" ? selected.path : directory.folderOf?.(selected.path) ?? "";
  }

  function bindMenu(primary, toggle, { blank, template, align = "start" } = {}) {
    if (!primary || !toggle || !studio.ui?.menu) return;
    const show = (anchor) => studio.ui.menu([
      { label: "Blank diagram", icon: "plus", onSelect: blank },
      { label: "New from template", icon: "home-sparkle", onSelect: () => template?.(anchor) },
    ], { anchor, align, label: "New diagram", returnFocus: anchor });
    toggle.addEventListener("click", () => show(toggle));
    primary.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      show(primary);
    });
    primary.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowDown" && event.key !== "ContextMenu" && !(event.key === "F10" && event.shiftKey)) return;
      event.preventDefault();
      show(primary);
    });
  }

  /**
   * Opens the native dialog; resolves to a template ID, or null on Escape/Cancel.
   * `mode` is "new" or "page"; choosing a card closes immediately and the caller commits once.
   */
  function open({ store, mode = "new", announce = studio.ui?.announce } = {}) {
    if (openGallery) return openGallery;
    const D = model();
    if (!D.diagramTemplateCatalog || !studio.ui?.dialog?.modal) return Promise.resolve(null);
    const version = mode === "page" ? store?.getState?.().document?.version ?? 2 : 2;
    const title = mode === "page" ? "Add template page" : "New from template";
    const description = mode === "page"
      ? "Choose a template to add as a new page in this diagram."
      : "Start with a reference drawing, then make it your own.";
    const search = el("input", {
      type: "search", class: "studio-input studio-template-search", placeholder: "Search templates",
      "aria-label": "Search templates", "aria-controls": "studioTemplateResults", autocomplete: "off", spellcheck: "false",
    });
    const count = el("p", { class: "studio-template-count", "aria-hidden": "true" });
    const results = el("div", { id: "studioTemplateResults", class: "studio-template-results" });
    const body = el("div", { class: "studio-template-body" }, search, count, results);
    const cards = new Map();
    let query = "";
    let dark = theme(store);
    let selected = null;
    let timer = 0;
    function say(message) {
      if (message) announce?.(message);
    }

    function card(item) {
      const node = el("button", {
        type: "button", class: "studio-template-card", "data-template": item.id, tabindex: "-1",
        "aria-label": item.name, title: item.description,
      }, preview(item.id, version, dark), el("span", { class: "studio-template-card-text" },
        el("span", { class: "studio-template-name", text: item.name }),
        el("span", { class: "studio-template-description", text: item.description })));
      node.addEventListener("click", () => {
        selected = item.id;
        body.closest("dialog")?.close();
      });
      node.addEventListener("focus", () => {
        for (const other of cards.values()) other.tabIndex = other === node ? 0 : -1;
      });
      node.addEventListener("keydown", (event) => navigate(event, node));
      cards.set(item.id, node);
      return node;
    }

    function render({ reset = false } = {}) {
      const focused = cards.get(document.activeElement?.dataset?.template);
      const items = D.searchDiagramTemplates(query);
      cards.clear();
      const groups = new Map();
      for (const item of items) {
        if (!groups.has(item.group)) groups.set(item.group, []);
        groups.get(item.group).push(item);
      }
      const sections = [...groups].map(([name, list]) => el("section", { class: "studio-template-group", "aria-label": name },
        el("h3", { class: "studio-template-group-title", text: name }),
        el("div", { class: "studio-template-grid" }, list.map(card))));
      if (!sections.length) {
        sections.push(el("p", { class: "studio-template-empty", text: `No templates match “${query.trim()}”.` }));
      }
      results.replaceChildren(...sections);
      count.textContent = items.length === 1 ? "1 template" : `${items.length} templates`;
      const first = cards.values().next().value;
      const target = reset ? first : cards.get(focused?.dataset?.template) ?? first;
      if (target) target.tabIndex = 0;
      if (focused?.isConnected === false && target && document.activeElement === document.body) target.focus();
      if (query.trim()) {
        root.clearTimeout(timer);
        timer = root.setTimeout(() => {
          say(items.length === 0 ? "No templates match." : items.length === 1 ? "1 template matches." : `${items.length} templates match.`);
        }, 200);
      }
    }

    function navigate(event, node) {
      const list = [...cards.values()];
      const index = list.indexOf(node);
      let next = null;
      if (event.key === "ArrowRight") next = list[index + 1] ?? list[0];
      else if (event.key === "ArrowLeft") next = list[index - 1] ?? list.at(-1);
      else if (event.key === "Home") next = list[0];
      else if (event.key === "End") next = list.at(-1);
      else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        const down = event.key === "ArrowDown";
        const origin = node.getBoundingClientRect();
        const candidates = list.filter(item => {
          const box = item.getBoundingClientRect();
          return down ? box.top > origin.top + 1 : box.top < origin.top - 1;
        }).map(item => {
          const box = item.getBoundingClientRect();
          return { item, score: Math.abs(box.top - origin.top) * 4 + Math.abs(box.left + box.width / 2 - origin.left - origin.width / 2) };
        }).sort((a, b) => a.score - b.score);
        next = candidates[0]?.item ?? (down ? list[0] : search);
      }
      if (!next) return;
      event.preventDefault();
      if (next === search) search.focus();
      else {
        next.focus();
        next.scrollIntoView?.({ block: "nearest" });
      }
    }

    search.addEventListener("input", () => {
      query = search.value;
      render({ reset: true });
      if (!query.trim()) {
        root.clearTimeout(timer);
        say(`${cards.size} templates available.`);
      }
    });
    search.addEventListener("keydown", (event) => {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        const target = event.key === "ArrowDown" ? cards.values().next().value : [...cards.values()].at(-1);
        if (target) { event.preventDefault(); target.focus(); target.scrollIntoView?.({ block: "nearest" }); }
      } else if (event.key === "Escape" && query) {
        event.preventDefault();
        event.stopPropagation();
        search.value = "";
        query = "";
        render({ reset: true });
        root.clearTimeout(timer);
        say(`${cards.size} templates available.`);
      }
    });

    const updateTheme = () => {
      const next = theme(store);
      if (dark === next) return;
      dark = next;
      render();
    };
    const unsubscribe = store?.subscribe?.(updateTheme, ["settings"]);
    const observer = root.MutationObserver && root.document?.body ? new root.MutationObserver(updateTheme) : null;
    observer?.observe(root.document.body, { attributes: true, attributeFilter: ["class"] });
    render({ reset: true });
    const modal = studio.ui.dialog.modal({
      title, description, body, initialFocus: search, className: "studio-templates-dialog",
      actions: [{ label: "Cancel", value: "cancel" }],
    });
    openGallery = modal.then(() => {
      root.clearTimeout(timer);
      observer?.disconnect();
      unsubscribe?.();
      openGallery = null;
      return selected;
    });
    say(`${cards.size} templates available.`);
    return openGallery;
  }

  async function newFromTemplate({ store, directory, newDiagram, folder, ticket, announce } = {}) {
    const id = await open({ store, announce });
    if (!id) return null;
    const options = { folder: folder ?? currentFolder(directory, store), ticket: ticket ?? (directory?.state?.filter?.ticketId || undefined),
      name: model().diagramTemplates[id], template: id };
    const result = await (newDiagram ?? directory?.newDiagram)?.(options);
    if (result?.ok) store?.emit?.("focus-canvas");
    return result ?? null;
  }

  studio.templates = Object.freeze({ bindMenu, currentFolder, newFromTemplate, open });
})(window);
