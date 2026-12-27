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

  function startingPreview(id, dark) {
    const host = el("span", { class: "studio-start-preview", "aria-hidden": "true" });
    if (id === "blank") {
      host.append(icon("plus", { size: 28 }));
      return host;
    }
    const D = model();
    const links = root.LedgerBoardDiagramLinks;
    const document = D.exampleDiagram?.(id);
    if (!document || !links?.describeThumbnail) return host;
    const description = links.describeThumbnail(D.writeDiagram(document), dark);
    if (description.kind === "drawing") host.append(links.svg(description, "", { className: "studio-start-thumb", hidden: true }));
    return host;
  }

  function startingGrid({ store, newDiagram, folder = "", ticket, announce, onSelect } = {}) {
    const dark = theme(store);
    const choices = [{ id: "blank", name: "Empty page" }, ...(model().diagramStartingPoints ?? [])];
    const grid = el("div", { class: "studio-start-grid", "aria-label": "Starting points" });
    for (const choice of choices) {
      const card = el("button", {
        type: "button", class: "studio-start-card", "data-start": choice.id, "aria-label": choice.name, title: choice.name,
      }, startingPreview(choice.id, dark), el("span", { class: "studio-start-name", text: choice.name }));
      card.addEventListener("click", () => {
        if (onSelect) onSelect(choice.id);
        else void createStarting(choice.id, { store, newDiagram, folder, ticket, announce });
      });
      grid.append(card);
    }
    if (store?.subscribe) {
      const off = store.subscribe(() => {
        if (!grid.isConnected) { off?.(); return; }
        const next = theme(store);
        if (next === grid.__dark) return;
        grid.__dark = next;
        grid.__refresh(next);
      }, ["settings"]);
      grid.__dark = dark;
    }
    grid.__refresh = (next) => {
      grid.__dark = next;
      for (const card of grid.children) card.querySelector(".studio-start-preview")?.replaceWith(startingPreview(card.dataset.start, next));
    };
    return grid;
  }

  async function createStarting(id, { store, directory, newDiagram, folder = "", ticket, announce } = {}) {
    const D = model();
    const name = id === "blank" ? "Untitled diagram" : D.diagramStartingPoints?.find(item => item.id === id)?.name;
    if (!name) return null;
    const options = { folder, ticket: ticket || directory?.state?.filter?.ticketId || undefined, name };
    if (id !== "blank") {
      const example = D.exampleDiagram?.(id);
      if (example) options.document = { ...example, id: `d${root.crypto.randomUUID()}` };
    }
    if (id !== "blank" && !options.document) return null;
    const result = await (newDiagram ?? directory?.newDiagram)?.(options);
    // A folder-backed creation asks for its name; a slow tree refresh must not move focus to the canvas.
    if (result?.ok && !result.file?.path) store?.emit?.("focus-canvas");
    if (result?.ok && result.file?.id && !result.file.path) announce?.(`Created ${name}.`);
    return result ?? null;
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
   * `mode` is "start", "new" or "page"; choosing a card closes immediately and the caller commits once.
   */
  function open({ store, mode = "new", announce = studio.ui?.announce } = {}) {
    if (openGallery) return openGallery;
    const D = model();
    if (!D.diagramTemplateCatalog || !studio.ui?.dialog?.modal) return Promise.resolve(null);
    const version = mode === "page" ? store?.getState?.().document?.version ?? 2 : 2;
    const title = mode === "page" ? "Add template page" : mode === "start" ? "New diagram" : "New from template";
    const description = mode === "page"
      ? "Choose a template to add as a new page in this diagram."
      : mode === "start" ? "" : "Start with a reference drawing, then make it your own.";
    const search = el("input", {
      type: "search", class: "studio-input studio-template-search", placeholder: "Search templates",
      "aria-label": "Search templates", "aria-controls": "studioTemplateResults", autocomplete: "off", spellcheck: "false",
    });
    const count = el("p", { class: "studio-template-count", "aria-hidden": "true" });
    const results = el("div", { id: "studioTemplateResults", class: "studio-template-results" });
    const body = el("div", { class: "studio-template-body" });
    let starting = null;
    if (mode === "start") {
      starting = startingGrid({ store, onSelect: (id) => {
        selected = { starting: id };
        body.closest("dialog")?.close();
      } });
      body.append(starting, el("details", { class: "studio-start-templates" },
        el("summary", {}, "More templates"), search, count, results));
    } else body.append(search, count, results);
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
      starting?.__refresh?.(dark);
      render();
    };
    const unsubscribe = store?.subscribe?.(updateTheme, ["settings"]);
    const observer = root.MutationObserver && root.document?.body ? new root.MutationObserver(updateTheme) : null;
    observer?.observe(root.document.body, { attributes: true, attributeFilter: ["class"] });
    render({ reset: true });
    const modal = studio.ui.dialog.modal({
      title, description, body, initialFocus: mode === "start" ? starting.querySelector("button") : search,
      className: mode === "start" ? "studio-templates-dialog studio-start-dialog" : "studio-templates-dialog",
      actions: mode === "start" ? [] : [{ label: "Cancel", value: "cancel" }], dismiss: mode === "start",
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

  async function newFromStart(options = {}) {
    const selected = await open({ store: options.store, mode: "start", announce: options.announce });
    if (!selected) return null;
    if (typeof selected === "object") return createStarting(selected.starting, options);
    return newFromTemplate({ ...options, selected });
  }

  async function newFromTemplate({ store, directory, newDiagram, folder, ticket, announce, selected } = {}) {
    const id = selected ?? await open({ store, announce });
    if (!id) return null;
    const options = { folder: folder ?? currentFolder(directory, store), ticket: ticket ?? (directory?.state?.filter?.ticketId || undefined),
      name: model().diagramTemplates[id], template: id };
    const result = await (newDiagram ?? directory?.newDiagram)?.(options);
    if (result?.ok) store?.emit?.("focus-canvas");
    return result ?? null;
  }

  studio.templates = Object.freeze({ bindMenu, currentFolder, newFromTemplate, newFromStart, startingGrid, open });
})(window);
