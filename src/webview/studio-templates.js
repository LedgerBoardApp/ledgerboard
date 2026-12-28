/**
 * LedgerBoard Diagram Studio: the one local starting-point grid used by Home and the page tabs.
 */
(function defineStudioTemplates(root) {
  "use strict";

  const studio = root.LedgerBoardStudio ?? (root.LedgerBoardStudio = {});
  const { el, icon } = studio.dom ?? {};
  let openGallery = null;
  let officialChoice;
  const OFFICIAL_KEY = "ledgerboard.studio.official-icons";

  const model = () => root.LedgerBoardDiagram ?? {};
  const theme = (store) => studio.home?.prefersDark?.(store?.getState?.().settings) ?? false;
  function officialPreference() {
    if (officialChoice !== undefined) return officialChoice;
    try { officialChoice = root.localStorage?.getItem(OFFICIAL_KEY) !== "false"; }
    catch { officialChoice = true; }
    return officialChoice;
  }

  function rememberOfficial(value) {
    officialChoice = value;
    try { root.localStorage?.setItem(OFFICIAL_KEY, String(value)); }
    catch (error) { root.console?.warn?.("The official icon choice could not be saved on this device.", error); }
  }

  function deviceStore() {
    const assets = root.LedgerBoardDiagramAssets;
    if (!assets?.loadIconStore) return null;
    const D = assets.loadIconStore();
    return D.createIconDeviceStore({ request: root.LedgerBoardDiagramLinksRequest, standalone: studio.standalone });
  }

  async function availableProviders() {
    const D = model();
    const registered = D.listDeviceIconPacks?.().map(pack => pack.iconSet?.provider).filter(Boolean) ?? [];
    const available = new Set(registered);
    const device = deviceStore();
    if (!device) return available;
    try { for (const id of await device.list()) available.add(id); }
    catch (error) { root.console?.warn?.('The icon sets on this device could not be read.', error); }
    return available;
  }

  function startingPreview(id, dark, official) {
    const host = el("span", { class: "studio-start-preview", "aria-hidden": "true" });
    if (id === "blank") {
      host.append(icon("plus", { size: 28 }));
      return host;
    }
    const D = model();
    const links = root.LedgerBoardDiagramLinks;
    let document = D.exampleDiagram?.(id);
    if (!document || !links?.describeThumbnail) return host;
    if (official && D.cloudTemplateProvider?.(id)) document = D.officialExampleIcons?.(document, id, D.listDeviceIconPacks?.() ?? []) ?? document;
    const description = links.describeThumbnail(D.writeDiagram(document), dark);
    if (description.kind === "drawing") host.append(links.svg(description, "", { className: "studio-start-thumb", hidden: true }));
    return host;
  }

  function startingGrid({ store, newDiagram, folder = "", ticket, announce, onSelect, offer = true, previews = false } = {}) {
    const dark = theme(store);
    const choices = [{ id: "blank", name: "Empty page" }, ...(model().diagramStartingPoints ?? [])];
    const grid = el("div", { class: "studio-start-grid", "aria-label": "Starting points" });
    const wrapper = el("div", { class: "studio-start-wrapper" }, grid);
    const input = el("input", { type: "checkbox", checked: officialPreference() });
    const option = el("label", { class: "studio-start-official" }, input, "Use official icons");
    let official = offer && officialPreference();
    let available = new Set();
    let resolved = false;
    let signature = "";
    const useOfficial = (id) => official && Boolean(model().cloudTemplateProvider?.(id))
      && (!resolved || available.has(model().cloudTemplateProvider(id)));
    const refreshPreviews = (next = theme(store), force = false) => grid.__refresh(next, force);
    const loadPreviews = async (explicit = false) => {
      if (!available.size || !official || !previews && !explicit) return;
      const device = deviceStore();
      if (!device) return;
      try { await model().loadDeviceIconPacks?.(device, [...available]); }
      catch (error) { root.console?.warn?.("The official icons could not be loaded.", error); announce?.(error.message ?? "The official icons could not be loaded."); }
      if (wrapper.isConnected) refreshPreviews(theme(store), true);
    };
    const updateProviders = async () => {
      if (!offer) return;
      available = await availableProviders();
      if (!wrapper.isConnected) return;
      resolved = true;
      const next = [...available].sort().join(',');
      if (next === signature) { refreshPreviews(theme(store), true); return; }
      signature = next;
      if (available.size) {
        if (!option.parentElement) grid.insertBefore(option, grid.querySelector('[data-start="hosting-on-azure"]') ?? null);
      } else option.remove();
      refreshPreviews(theme(store), true);
      await loadPreviews();
    };
    input.addEventListener("change", () => {
      official = input.checked;
      rememberOfficial(official);
      refreshPreviews(theme(store), true);
      void loadPreviews(true);
    });
    for (const choice of choices) {
      const card = el("button", {
        type: "button", class: "studio-start-card", "data-start": choice.id, "aria-label": choice.name, title: choice.name,
        tabindex: choice.id === "blank" ? "0" : "-1",
      }, startingPreview(choice.id, dark, official), el("span", { class: "studio-start-name", text: choice.name }));
      card.addEventListener("click", () => {
        if (onSelect) onSelect(choice.id, useOfficial(choice.id));
        else void createStarting(choice.id, { store, newDiagram, folder, ticket, announce, official: useOfficial(choice.id) });
      });
      grid.append(card);
    }
    grid.addEventListener("focusin", (event) => {
      const card = event.target.closest?.(".studio-start-card");
      if (!card) return;
      for (const item of grid.querySelectorAll(".studio-start-card")) item.tabIndex = item === card ? 0 : -1;
    });
    grid.addEventListener("keydown", (event) => {
      const card = event.target.closest?.(".studio-start-card");
      if (!card) return;
      const cards = [...grid.querySelectorAll(".studio-start-card")];
      const index = cards.indexOf(card);
      const columns = root.getComputedStyle(grid).gridTemplateColumns.split(" ").filter(Boolean).length || 1;
      const movement = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: columns, ArrowUp: -columns, Home: -index, End: cards.length - index - 1 };
      if (!Object.hasOwn(movement, event.key)) return;
      event.preventDefault();
      cards[Math.max(0, Math.min(cards.length - 1, index + movement[event.key]))]?.focus();
    });
    grid.__dark = dark;
    grid.__official = official;
    grid.__refresh = (next, force = false) => {
      if (grid.__dark === next && grid.__official === official && !force) return;
      grid.__dark = next;
      grid.__official = official;
      for (const card of grid.querySelectorAll(".studio-start-card")) card.querySelector(".studio-start-preview")?.replaceWith(startingPreview(card.dataset.start, next, official));
    };
    const update = () => grid.__refresh(theme(store));
    const off = store?.subscribe?.(() => {
      if (!grid.isConnected) off?.();
      else { update(); void updateProviders(); }
    }, ["settings", "packs"]);
    const observer = root.MutationObserver && root.document?.body ? new root.MutationObserver(() => {
      if (!grid.isConnected) observer.disconnect();
      else update();
    }) : null;
    observer?.observe(root.document.body, { attributes: true, attributeFilter: ["class"] });
    void updateProviders();
    return wrapper;
  }

  async function createStarting(id, { store, directory, newDiagram, folder = "", ticket, name: blankName, announce, official = false } = {}) {
    const D = model();
    const name = id === "blank" ? blankName || "Untitled diagram" : D.diagramStartingPoints?.find(item => item.id === id)?.name;
    if (!name) return null;
    const options = { folder, ticket: ticket || directory?.state?.filter?.ticketId || undefined, name };
    if (id !== "blank") {
      let example = D.exampleDiagram?.(id);
      const provider = D.cloudTemplateProvider?.(id);
      if (example && official && provider) {
        const device = deviceStore();
        if (device) {
          await D.loadDeviceIconPacks(device, [provider]);
          example = D.officialExampleIcons(example, id, D.listDeviceIconPacks());
        }
      }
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
    let official = false;
    const grid = startingGrid({ store, offer: mode !== "page", previews: mode !== "page", onSelect: (id, value) => {
      selected = id;
      official = value;
      body.closest("dialog")?.close();
    } });
    const body = el("div", { class: "studio-template-body" }, grid);
    const modal = studio.ui.dialog.modal({
      title: mode === "page" ? "New page" : "New diagram", body, initialFocus: grid.querySelector("button"),
      className: "studio-start-dialog", actions: [], dismiss: true,
    });
    openGallery = modal.then(() => {
      openGallery = null;
      selectedOfficial = official;
      return selected;
    });
    return openGallery;
  }

  let selectedOfficial = false;
  async function newFromStart(options = {}) {
    const selected = await open({ store: options.store, mode: "start" });
    if (!selected) return null;
    return createStarting(selected, { ...options, official: selectedOfficial });
  }

  studio.templates = Object.freeze({ bindMenu, currentFolder, newFromStart, startingGrid, open });
})(window);
