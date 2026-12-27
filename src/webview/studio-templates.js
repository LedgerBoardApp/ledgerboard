/**
 * LedgerBoard Diagram Studio: the one local starting-point grid used by Home and the page tabs.
 */
(function defineStudioTemplates(root) {
  "use strict";

  const studio = root.LedgerBoardStudio ?? (root.LedgerBoardStudio = {});
  const { el, icon } = studio.dom ?? {};
  let openGallery = null;

  const model = () => root.LedgerBoardDiagram ?? {};
  const theme = (store) => studio.home?.prefersDark?.(store?.getState?.().settings) ?? false;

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
        tabindex: choice.id === "blank" ? "0" : "-1",
      }, startingPreview(choice.id, dark), el("span", { class: "studio-start-name", text: choice.name }));
      card.addEventListener("click", () => {
        if (onSelect) onSelect(choice.id);
        else void createStarting(choice.id, { store, newDiagram, folder, ticket, announce });
      });
      grid.append(card);
    }
    grid.addEventListener("focusin", (event) => {
      const card = event.target.closest?.(".studio-start-card");
      if (!card) return;
      for (const item of grid.children) item.tabIndex = item === card ? 0 : -1;
    });
    grid.addEventListener("keydown", (event) => {
      const card = event.target.closest?.(".studio-start-card");
      if (!card) return;
      const cards = [...grid.children];
      const index = cards.indexOf(card);
      const columns = root.getComputedStyle(grid).gridTemplateColumns.split(" ").filter(Boolean).length || 1;
      const movement = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: columns, ArrowUp: -columns, Home: -index, End: cards.length - index - 1 };
      if (!Object.hasOwn(movement, event.key)) return;
      event.preventDefault();
      cards[Math.max(0, Math.min(cards.length - 1, index + movement[event.key]))]?.focus();
    });
    grid.__dark = dark;
    grid.__refresh = (next) => {
      if (grid.__dark === next) return;
      grid.__dark = next;
      for (const card of grid.children) card.querySelector(".studio-start-preview")?.replaceWith(startingPreview(card.dataset.start, next));
    };
    const update = () => grid.__refresh(theme(store));
    const off = store?.subscribe?.(() => {
      if (!grid.isConnected) off?.();
      else update();
    }, ["settings"]);
    const observer = root.MutationObserver && root.document?.body ? new root.MutationObserver(() => {
      if (!grid.isConnected) observer.disconnect();
      else update();
    }) : null;
    observer?.observe(root.document.body, { attributes: true, attributeFilter: ["class"] });
    return grid;
  }

  async function createStarting(id, { store, directory, newDiagram, folder = "", ticket, name: blankName, announce } = {}) {
    const D = model();
    const name = id === "blank" ? blankName || "Untitled diagram" : D.diagramStartingPoints?.find(item => item.id === id)?.name;
    if (!name) return null;
    const options = { folder, ticket: ticket || directory?.state?.filter?.ticketId || undefined, name };
    if (id !== "blank") {
      const example = D.exampleDiagram?.(id);
      if (example) options.document = { ...example, id: `d${root.crypto.randomUUID()}` };
      options.template = id;
    }
    if (id !== "blank" && !options.document) return null;
    const result = await (newDiagram ?? directory?.newDiagram)?.(options);
    if (result?.ok && (id !== "blank" || !result.file?.path)) store?.emit?.("focus-canvas");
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
      { label: "Empty page", icon: "plus", onSelect: blank },
      { label: "Starting points", icon: "home-sparkle", onSelect: () => template?.(anchor) },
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

  /** Opens the native dialog and resolves to an ID, or null when dismissed. */
  function open({ store, mode = "new" } = {}) {
    if (openGallery) return openGallery;
    if (!studio.ui?.dialog?.modal) return Promise.resolve(null);
    let selected = null;
    const grid = startingGrid({ store, onSelect: (id) => {
      selected = id;
      body.closest("dialog")?.close();
    } });
    const body = el("div", { class: "studio-template-body" }, grid);
    const modal = studio.ui.dialog.modal({
      title: mode === "page" ? "New page" : "New diagram", body, initialFocus: grid.querySelector("button"),
      className: "studio-start-dialog", actions: [], dismiss: true,
    });
    openGallery = modal.then(() => {
      openGallery = null;
      return selected;
    });
    return openGallery;
  }

  async function newFromStart(options = {}) {
    const selected = await open({ store: options.store, mode: "start" });
    if (!selected) return null;
    return createStarting(selected, options);
  }

  studio.templates = Object.freeze({ bindMenu, currentFolder, newFromStart, startingGrid, open });
})(window);
