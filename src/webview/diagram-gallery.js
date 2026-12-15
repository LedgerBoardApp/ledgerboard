(function defineDiagramGallery(root) {
  "use strict";

  function create({ editor, standalone, findTicket, openTicket, showView, showToast }) {
    const model = root.LedgerBoardDiagram;
    const byId = (id) => document.getElementById(id);
    const gallery = byId("diagramGallery");
    const list = byId("diagramGalleryList");
    const status = byId("diagramGalleryStatus");
    const more = byId("diagramMoreFiles");
    const choose = byId("diagramChooseFolder");
    const refresh = byId("diagramRefreshGallery");
    const linked = byId("diagramNewLinked");
    const all = byId("diagramAllFiles");
    const manifest = document.querySelector('link[rel="manifest"]');
    const workerUrl = standalone && root.navigator.serviceWorker?.controller?.scriptURL;
    const base = standalone && manifest ? new URL("./", workerUrl || manifest.href) : null;
    const diagramUrl = base && new URL("diagram/", base);
    let accepted;
    let navigation = 0;
    let resolving = false;
    let documentRoute = null;
    let entries = [];
    let listing = 0;
    let inspected = 0;
    let truncated = false;
    let browsing = false;
    let needsListing = true;
    let ticket = null;
    let returnTicket = null;

    choose.hidden = !standalone;
    choose.addEventListener("click", async () => {
      choose.disabled = true;
      const result = await editor.request("diagramChooseFolder");
      choose.disabled = false;
      if (result.cancelled) return;
      if (!result.ok || result.message) showToast(result.message, result.ok ? "warning" : "error");
      if (!result.ok) return;
      ticket = null;
      if (base && isDiagramPath() && model.diagramRouteId(root.location.hash)) await followLocation();
      else await loadGallery();
      refresh.focus();
    });
    refresh.addEventListener("click", () => void loadGallery());
    gallery.addEventListener("toggle", () => {
      if (gallery.open && needsListing && !resolving) void loadGallery();
    });
    more.addEventListener("click", () => void inspectMore(listing));
    linked.addEventListener("click", () => {
      if (ticket && findTicket(ticket) && editor.createNew(ticket)) gallery.open = false;
    });
    all.addEventListener("click", () => {
      ticket = null;
      void loadGallery();
      refresh.focus();
    });
    byId("diagramBackToTicket").addEventListener("click", () => {
      if (returnTicket) openTicket(returnTicket);
    });

    function renderBacklinks() {
      const { tickets } = editor.current();
      const back = byId("diagramBackToTicket");
      const previous = returnTicket && findTicket(returnTicket);
      back.hidden = !previous;
      if (previous) back.textContent = `Back to ticket ${returnTicket}`;
      byId("diagramBacklinks").hidden = !previous && tickets.length === 0;
      const listElement = byId("diagramTicketLinks");
      const focused = document.activeElement?.dataset?.diagramTicket;
      // Do not replace the focused button when an unrelated drawing changes.
      const links = tickets.map((id) => ({ id, title: findTicket(id)?.title ?? null }));
      const fingerprint = JSON.stringify(links);
      if (listElement.dataset.links === fingerprint) return;
      listElement.dataset.links = fingerprint;
      listElement.replaceChildren(...links.map(({ id, title }) => {
        const row = document.createElement("li");
        if (title === null) {
          row.textContent = `${id} (ticket not found on this board)`;
        } else {
          const button = document.createElement("button");
          button.className = "secondary-button";
          button.type = "button";
          button.dataset.diagramTicket = id;
          button.textContent = `${id}: ${title}`;
          button.addEventListener("click", () => openTicket(id));
          row.append(button);
        }
        return row;
      }));
      if (focused) [...listElement.querySelectorAll("button")].find((button) => button.dataset.diagramTicket === focused)?.focus();
    }

    function renderEntries({ message } = {}) {
      linked.hidden = !ticket || !findTicket(ticket);
      all.hidden = !ticket;
      const visible = ticket ? entries.filter((entry) => entry.metadata?.tickets.includes(ticket)) : entries;
      const focused = list.contains(document.activeElement) ? document.activeElement.dataset.fileId : null;
      list.replaceChildren(...visible.map((entry) => {
        const row = document.createElement("li");
        const button = document.createElement("button");
        button.type = "button";
        button.className = "diagram-outline-item";
        button.dataset.fileId = entry.fileId;
        button.textContent = entry.metadata ? `${entry.metadata.title} — ${entry.name}` : entry.name;
        button.disabled = Boolean(entry.issue);
        button.addEventListener("click", () => void openEntry(entry, listing));
        row.append(button);
        if (entry.issue) {
          const issue = document.createElement("small");
          issue.textContent = entry.issue;
          row.append(issue);
        }
        return row;
      }));
      if (focused) [...list.querySelectorAll("button")].find((button) => button.dataset.fileId === focused)?.focus();
      more.hidden = inspected === entries.length;
      more.disabled = browsing;
      const range = `Inspected ${inspected} of ${entries.length} files.`;
      status.textContent = message ?? (ticket
        ? `${visible.length} linked to ${ticket}. ${range}`
        : entries.length ? range : "No .ledger.json files in the selected folder’s diagrams directory.");
      if (truncated) status.textContent += " Only the first set of directory entries is shown.";
    }

    async function readEntries(boardOnly) {
      const result = await editor.request("diagramList", { boardOnly });
      if (!result.ok) throw new Error(result.message || "The diagram folder could not be listed.");
      return result;
    }

    async function readMetadata(entry) {
      const result = await editor.request("diagramRead", { fileId: entry.fileId });
      try {
        if (!result.ok) throw new Error(result.message || "The file could not be read.");
        entry.metadata = model.diagramMetadata(result.file.source);
        if (!entry.metadata) throw new Error("Unsupported diagram format.");
      } catch (error) {
        entry.issue = error.message;
      }
    }

    async function inspectMore(generation) {
      if (browsing || generation !== listing) return;
      browsing = true;
      more.disabled = true;
      const stop = Math.min(inspected + model.diagramMetadataBatch, entries.length);
      while (inspected < stop && generation === listing) {
        await readMetadata(entries[inspected]);
        if (generation === listing) inspected += 1;
      }
      if (generation !== listing) return;
      browsing = false;
      if (more === document.activeElement && inspected === entries.length) refresh.focus();
      renderEntries();
    }

    async function loadGallery() {
      const generation = ++listing;
      needsListing = false;
      browsing = false;
      entries = [];
      inspected = 0;
      truncated = false;
      renderEntries({ message: "Reading the selected folder…" });
      try {
        const result = await readEntries(Boolean(ticket));
        if (generation !== listing) return;
        entries = result.entries.sort((a, b) => a.name.localeCompare(b.name));
        truncated = result.truncated;
        renderEntries();
        await inspectMore(generation);
      } catch (error) {
        if (generation === listing) renderEntries({ message: error.message });
      }
    }

    async function openEntry(entry, generation, id) {
      if (!editor.confirmDiscard()) return false;
      const { sequence } = editor.current();
      const turn = navigation;
      const result = await editor.request("diagramRead", { fileId: entry.fileId });
      if (turn !== navigation || generation !== listing || sequence !== editor.current().sequence || editor.hasOpenGesture()) {
        showToast("The folder or diagram draft changed while opening. Try again.", "warning");
        return false;
      }
      if (!result.ok) {
        showToast(result.message || "The diagram could not be opened.", "error");
        return false;
      }
      if (id) {
        try {
          if (model.diagramMetadata(result.file.source)?.id !== id) {
            throw new Error("The requested diagram changed while opening.");
          }
        } catch (error) {
          showToast(error.message, "error");
          return false;
        }
      }
      if (!editor.openFile({ ...result.file, gallery: true })) return false;
      gallery.open = false;
      byId("diagramCanvas").focus();
      return true;
    }

    function showForTicket(id) {
      ticket = id;
      returnTicket = id;
      gallery.open = true;
      showView("diagrams");
      renderBacklinks();
      void loadGallery();
      gallery.querySelector("summary").focus();
    }

    function refreshContext() {
      renderBacklinks();
      needsListing = true;
      if (gallery.open && !resolving) void loadGallery();
    }

    function isDiagramPath() {
      return diagramUrl && [diagramUrl.pathname, `${diagramUrl.pathname}index.html`,
        diagramUrl.pathname.slice(0, -1)].includes(root.location.pathname);
    }

    function writeLocation(view, { replace = false } = {}) {
      if (!base) return;
      const url = new URL(view === "diagrams" ? diagramUrl : base);
      if (view === "diagrams" && documentRoute) url.hash = `d=${documentRoute}`;
      if (url.pathname === root.location.pathname && url.hash === root.location.hash) return;
      const index = (accepted?.index ?? 0) + Number(!replace);
      if (replace) root.history.replaceState({ diagramIndex: index }, "", url);
      else root.history.pushState({ diagramIndex: index }, "", url);
      accepted = { index, url: url.href };
    }

    function updateView(view) {
      navigation += 1;
      resolving = false;
      if (view === "diagrams" || isDiagramPath()) writeLocation(view);
    }

    function onDocumentChange(visible) {
      renderBacklinks();
      const { id, gallery: inGallery } = editor.current();
      const next = inGallery ? model.diagramRouteId(`#d=${id}`) : null;
      if (next === documentRoute) return;
      documentRoute = next;
      needsListing = true;
      if (visible && !resolving) writeLocation("diagrams");
    }

    async function followLocation() {
      const turn = ++navigation;
      const index = root.history.state?.diagramIndex;
      const url = root.location.href;
      const target = isDiagramPath() ? model.diagramRouteId(root.location.hash) : null;
      resolving = true;
      try {
        if (target && target !== documentRoute) {
          if (editor.hasUnsavedWork()) {
            restoreLocation(index);
            return;
          }
          showView("diagrams");
          status.textContent = "Looking for the requested diagram in the authorized folder…";
          gallery.open = true;
          const generation = ++listing;
          let found = null;
          try {
            const result = await readEntries(false);
            if (turn !== navigation || generation !== listing) return;
            if (!result.truncated) {
              for (const entry of result.entries) {
                if (turn !== navigation || generation !== listing) return;
                await readMetadata(entry);
              }
            }
            if (turn !== navigation || generation !== listing) return;
            if (editor.hasUnsavedWork()) {
              restoreLocation(index);
              return;
            }
            found = model.resolveDiagramRoute(result.entries, target, result.truncated);
            if (found && await openEntry(found, generation, target)) {
              accepted = { index: index ?? accepted.index, url };
              return;
            }
            if (turn !== navigation || generation !== listing) return;
            if (editor.hasUnsavedWork()) {
              restoreLocation(index);
              return;
            }
            entries = result.entries.sort((a, b) => a.name.localeCompare(b.name));
            inspected = result.truncated ? 0 : entries.length;
            truncated = result.truncated;
            renderEntries({ message: "The diagram address could not be resolved uniquely. Open a file from the gallery." });
          } catch (error) {
            if (turn !== navigation) return;
            status.textContent = error.message;
          }
          showToast(status.textContent, "warning");
          needsListing = true;
        } else {
          showView(isDiagramPath() ? "diagrams" : "board");
          if (isDiagramPath() && root.location.hash && !target) {
            gallery.open = true;
            showToast("This diagram address is not valid. Open a file from the gallery.", "warning");
          }
        }
        accepted = { index: index ?? accepted.index, url };
      } finally {
        if (turn === navigation) resolving = false;
      }
    }

    function restoreLocation(index) {
      const delta = Number.isInteger(index) ? accepted.index - index : 0;
      if (delta) root.history.go(delta);
      else root.history.replaceState({ diagramIndex: accepted.index }, "", accepted.url);
      showToast("The open diagram draft was kept. Save or open a copy before switching diagrams.", "warning");
    }

    function start() {
      if (!base) return;
      accepted = { index: 0, url: root.location.href };
      root.history.replaceState({ diagramIndex: 0 }, "", accepted.url);
      root.addEventListener("popstate", () => void followLocation());
      if (isDiagramPath()) void followLocation();
    }

    return { start, showForTicket, refreshContext, updateView, onDocumentChange };
  }

  root.LedgerBoardDiagramGallery = Object.freeze({ create });
})(window);
