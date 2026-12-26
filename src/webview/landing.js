(function defineLanding(root) {
  "use strict";

  const SVG = "http://www.w3.org/2000/svg";
  const places = {
    computer: { path: ["Documents", "Website launch"], note: "Keep the board and its diagrams together in a folder on your computer." },
    onedrive: { path: ["OneDrive", "Apps", "LedgerBoard", "Website launch"], note: "Keep the whole project in one OneDrive folder. Open it on any computer you sign in to; changes save by themselves." },
    github: { path: ["GitHub", "your-name", "website", "Website launch"], note: "Keep separate copies of the board and each diagram in GitHub. They do not sync as one folder." },
  };

  function element(tag, className, text) {
    const node = root.document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function plain(event) {
    return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
  }
  function copy(value) { return structuredClone(value); }

  function create({ setView, getView, gallery, getBoard, getDiagram, getProject, newBoard, openFolder, openSavedFolder, openProject, importFiles, importFolder, newDiagram, openDiagram, openCloud, about, sample, measurePictures, dropFeedback, clearDrop }) {
    const doc = root.document;
    const byId = (id) => doc.getElementById(id);
    const body = doc.body;
    const entry = root.LedgerBoardEntry;
    const header = byId("startHeader");
    const home = byId("startHome");
    const nav = byId("startNav");
    const dialog = byId("startGuideDialog");
    const resume = byId("startResume");
    const continueLink = byId("startContinue");
    const themeButton = byId("startThemeButton");
    const folderButton = byId("startChooseFolderButton");
    const savedButton = byId("startSavedBoardButton");
    const stage = byId("landingStage");
    const cloudDialog = byId("landingCloudDialog");
    const cloudTitle = byId("landingCloudTitle");
    const model = root.LedgerBoardModel;
    const sampleApi = root.LedgerBoardSample;
    const demo = root.LedgerBoardLandingDemo;
    const links = root.LedgerBoardDiagramLinks.create({ post() {}, getSample: () => sampleApi, landing: true });
    links.start("landing", { sample: true });
    let lastWorkspace = null;
    let continueView = null;
    let directory = { canChoose: true, hasSavedBoard: false, permission: "" };
    let guideOpener = null;
    let cloudOpener = null;
    let provider = "";
    let selectedDiagram = null;
    let selectedCard = null;
    let dragging = null;
    let autoplay = null;
    let played = false;
    let touched = false;
    let initialized = false;
    let diagramReady = false;
    const pictures = [];
    let cloud = "azure";
    let cloudModel = null;
    let selectedShape = null;
    let pointer = null;
    let cloudGeneration = 0;
    let fileTab = "board";
    let changedCard = "";
    const cloudDocuments = new Map();
    const boards = new Map();
    const linksByTicket = demo.initialLinks();

    function setTheme(dark, persist = false) {
      entry.theme(dark, persist);
      if (initialized) for (const node of home.querySelectorAll("[data-diagram-file]")) {
        node.querySelector("svg[data-landing-art]")?.removeAttribute("data-landing-art");
        paintPicture(node, file(node.dataset.diagramFile), { dark });
      }
    }

    function navigate(event, view) {
      if (!plain(event)) return;
      event.preventDefault();
      setView(view, view === "home" ? { anchor: "home" } : { tab: view === "board" || view === "diagrams" });
    }

    function updateLinks() {
      for (const link of [byId("startBrand"), byId("startHomeLink"), ...nav.querySelectorAll("[data-start-view]"), continueLink]) {
        const view = link === byId("startBrand") ? "home" : link === continueLink ? continueView : link.dataset.startView;
        const url = view && gallery.locationFor?.(view);
        if (url) link.href = url.href;
      }
      const open = byId("landingOpenApp");
      const board = gallery.locationFor?.("board");
      if (board) open.href = board.href;
      for (const link of home.querySelectorAll("[data-landing-anchor]")) {
        const url = gallery.locationFor?.(link.dataset.landingAnchor);
        if (url) link.href = url.href;
      }
      for (const link of [byId("landingSample"), ...home.querySelectorAll("[data-landing-sample]")]) {
        const url = gallery.locationFor?.("example");
        if (url) link.href = url.href;
      }
    }

    function show(view, { fromLocation = false, anchor } = {}) {
      const active = doc.activeElement;
      if (entry) entry.view(view);
      else body.dataset.startView = view;
      home.hidden = view !== "home";
      nav.hidden = view === "home";
      byId("site-links").hidden = view !== "home";
      if (view === "home") byId("startBrand").setAttribute("aria-current", "page");
      else byId("startBrand").removeAttribute("aria-current");
      if (view === "board" || view === "diagrams") lastWorkspace = view;
      for (const link of [byId("startHomeLink"), ...nav.querySelectorAll("[data-start-view]")]) {
        const selected = link.dataset.startView === (["settings", "analytics"].includes(view) ? "board" : view);
        if (selected) link.setAttribute("aria-current", "page");
        else link.removeAttribute("aria-current");
      }
      updateLinks();
      updateContinue();
      if (view === "home") {
        if (!initialized) initialize();
        else if (!byId("landingBoard").children.length) { renderBoard("hero"); renderBoard("files"); }
        if (fromLocation || anchor) focusAnchor(anchor || gallery.aboutAnchor?.() || "");
        else if (active === byId("startHomeLink")) focusAnchor("");
        scheduleAutoplay();
      } else {
        byId("landingBoard").replaceChildren();
        byId("landingFilesBoard").replaceChildren();
        clearSelection();
        if (autoplay !== null) { root.clearTimeout(autoplay); autoplay = null; }
      }
      if (view !== "home" && active instanceof HTMLElement && active !== body && active !== doc.documentElement && !active.getClientRects().length) {
        nav.querySelector('[aria-current="page"]')?.focus({ preventScroll: true });
      }
    }

    function focusAnchor(anchor) {
      root.requestAnimationFrame(() => {
        if (getView() !== "home") return;
        const id = ({ about: "startWelcome", home: "startWelcome", tour: "tour", files: "files", faq: "faq", together: "together" })[anchor] || "startWelcome";
        const target = byId(id);
        if (!target) return;
        const top = anchor && anchor !== "about" && anchor !== "home" ? target.getBoundingClientRect().top + root.scrollY - 74 : 0;
        root.scrollTo({ top: Math.max(0, top), behavior: "instant" });
        target.focus({ preventScroll: true });
      });
    }

    function anchor(event) {
      const target = event.target.closest("[data-landing-anchor]");
      if (!target || !plain(event)) return;
      event.preventDefault();
      setView("home", { anchor: target.dataset.landingAnchor });
    }

    function updateContinue() {
      const board = getBoard();
      const diagram = getDiagram();
      const project = getProject?.();
      let view = lastWorkspace;
      if (view === "diagrams" && !diagram) view = board ? "board" : null;
      if (view === "board" && !board) view = diagram ? "diagrams" : null;
      if (!view && board) view = "board";
      if (!view && diagram) view = "diagrams";
      if (project && !view) view = project.kind === "board" ? "board" : "diagrams";
      let title = entry?.projectName(project, board?.title, diagram?.title) || board?.title || diagram?.title;
      if (!title && directory.hasSavedBoard && (!entry?.recentKnown() || entry.recent())) {
        title = entry?.recent() || directory.folderName;
        if (title) view = "saved";
      }
      if (!title && entry?.recent()) { title = entry.recent(); view = entry.recentKind(); }
      if (title && project) entry?.project(title, project.kind);
      else if (title && directory.hasSavedBoard && board) entry?.project(title, "board");
      resume.hidden = !title;
      continueView = title ? view : null;
      if (!title) return;
      const use = continueLink.querySelector("use");
      if (use) use.setAttribute("href", view === "diagrams" ? "#start-diagram-icon" : "#start-board-icon");
      body.dataset.startProjectKind = view === "diagrams" ? "diagrams" : "board";
      continueLink.querySelector("span").textContent = `Continue ${title}`;
      continueLink.setAttribute("aria-label", `Continue ${title}`);
      updateLinks();
    }

    function updateDirectory(next) {
      directory = { ...directory, ...next };
      folderButton.hidden = !directory.canChoose;
      byId("startFolderUnavailable").hidden = directory.canChoose;
      byId("startImportFilesButton").hidden = directory.canChoose;
      byId("startImportFolderButton").hidden = directory.canChoose;
      savedButton.hidden = !directory.canChoose || !directory.hasSavedBoard;
      savedButton.textContent = directory.permission === "granted" ? "Open previous board" : "Reauthorize previous board";
      updateContinue();
    }

    function openGuide(pane = "guide", opener = doc.activeElement) {
      if (dialog.open) return;
      guideOpener = opener instanceof HTMLElement ? opener : null;
      const section = byId(`start${pane[0].toUpperCase()}${pane.slice(1)}Pane`);
      if (!section) return;
      for (const item of dialog.querySelectorAll(":scope > section")) item.hidden = item !== section;
      dialog.setAttribute("aria-labelledby", section.querySelector("h2").id);
      dialog.showModal();
      dialog.scrollTop = 0;
      byId("startGuideClose").focus();
    }

    function closeGuide() { if (dialog.open) dialog.close(); }
    function enterBoard() { closeGuide(); setView("board"); }

    function openCloudDialog(next, opener) {
      provider = next;
      cloudOpener = opener;
      cloudTitle.textContent = `Open from ${next === "github" ? "GitHub" : "OneDrive"}`;
      cloudDialog.showModal();
      byId("landingCloudBoard").focus();
    }

    function closeOpenMenu(restore = false) {
      const trigger = byId("landingOpenMenuButton");
      const menu = byId("landingOpenMenu");
      if (menu.hidden) return;
      menu.hidden = true;
      trigger.setAttribute("aria-expanded", "false");
      if (restore) trigger.focus();
    }

    function openMenu() {
      const trigger = byId("landingOpenMenuButton");
      const menu = byId("landingOpenMenu");
      if (!menu.hidden) { closeOpenMenu(true); return; }
      menu.hidden = false;
      trigger.setAttribute("aria-expanded", "true");
      menu.querySelector("button").focus();
    }

    function chooseCloud(kind) {
      cloudDialog.close();
      openCloud(provider, kind, cloudOpener);
    }

    function makeBoard(key) { const state = demo.board(model, sampleApi, key); boards.set(key, state); return state.board; }

    function file(id) { return demo.file(sampleApi, id); }

    function replace(host, records) {
      const art = new Map([...host.querySelectorAll("[data-diagram-file]")].filter((node) => node.querySelector("svg"))
        .map((node) => [node.dataset.diagramFile, node.querySelector("svg")]));
      host.replaceChildren(...records.map((value) => demo.mount(doc, value)));
      for (const node of host.querySelectorAll("[data-diagram-file]")) {
        const previous = art.get(node.dataset.diagramFile);
        if (previous) { node.append(previous); node.dataset.thumb = "drawing"; }
      }
    }

    function paintPicture(node, value, options) {
      const settings = { ...options, immediate: true };
      if (!diagramReady) { pictures.push([node, value, settings]); return; }
      links.paint(node, value, settings);
    }

    function linked(ticket) {
      return (linksByTicket.get(ticket) ?? []).map(file);
    }

    function announce(message) { byId("landingAnnouncement").textContent = message; }

    function renderBoard(key) {
      const state = boards.get(key);
      const host = byId(key === "hero" ? "landingBoard" : "landingFilesBoard");
      const active = doc.activeElement?.closest(".landing-card")?.dataset.demoCardId;
      replace(host, demo.boardRecords(key, state, sampleApi, key === "hero" ? linksByTicket : new Map()));
      for (const button of host.querySelectorAll(".landing-card")) {
        const id = button.dataset.demoCardId;
        button.classList.toggle("is-selected", selectedCard === id && key === "hero");
        if (selectedDiagram && key === "hero") button.dataset.awaiting = "true";
        button.addEventListener("click", () => selectCard(key, id));
        button.addEventListener("keydown", (event) => {
          if (event.altKey && ["ArrowLeft", "ArrowRight"].includes(event.key)) {
            event.preventDefault(); moveCard(key, id, event.key === "ArrowRight" ? 1 : -1);
          }
        });
        button.addEventListener("dragstart", (event) => startDrag(key, id, event));
        button.addEventListener("dragend", () => button.classList.remove("is-dragging"));
      }
      for (const action of host.querySelectorAll(".card-linked-action")) {
        const id = action.closest(".kanban-card-shell").querySelector(".landing-card").dataset.demoCardId;
        action.addEventListener("click", (event) => {
          if (!plain(event)) return;
          event.preventDefault(); sample("diagram", linked(id)[0].id);
        });
      }
      for (const art of host.querySelectorAll(".card-demo-picture")) paintPicture(art, file(art.dataset.diagramFile));
      if (key === "hero") {
        measurePictures(host);
        root.requestAnimationFrame(() => { if (host.isConnected) measurePictures(host); });
      }
      if (active) host.querySelector(`[data-demo-card-id="${active}"]`)?.focus({ preventScroll: true });
      if (key === "files") renderFile();
    }

    function selectCard(key, id) {
      if (key === "files") { announce(`${id}: use Alt + Left or Right to move this ticket.`); return; }
      if (selectedDiagram) {
        linkDiagram(id, selectedDiagram);
        return;
      }
      selectedCard = selectedCard === id ? null : id;
      renderBoard(key);
      announce(selectedCard ? `${id}: use Alt + Left or Right to move it, or select a diagram to link.` : "Ticket selection cleared.");
    }

    function linkDiagram(id, diagram) {
      const old = linksByTicket.get(id) ?? [];
      if (old.includes(diagram)) { announce(`${id} is already linked to ${file(diagram).title}.`); clearSelection(); return; }
      linksByTicket.set(id, [diagram, ...old]);
      clearSelection();
      renderBoard("hero");
      updateTray();
      announce(`${file(diagram).title} is linked to ${id}.`);
    }

    function clearSelection() {
      selectedCard = null;
      selectedDiagram = null;
      for (const button of byId("landingTray").querySelectorAll("button")) button.setAttribute("aria-pressed", "false");
      for (const button of byId("landingBoard").querySelectorAll(".landing-card")) {
        button.removeAttribute("data-awaiting");
        button.classList.remove("is-selected");
      }
    }

    function moveCard(key, id, direction) {
      const state = boards.get(key);
      const found = model.findCard(state.board, id);
      if (!found) return;
      const index = state.columns.findIndex(([column]) => column === found.column.id);
      const target = state.columns[index + direction]?.[0];
      if (!target) return;
      model.moveCard(state.board, id, target);
      if (key === "files") changedCard = id;
      renderBoard(key);
      announce(`${id} moved to ${state.columns.find(([column]) => column === target)[1]}.`);
    }

    function startDrag(key, id, event) {
      dragging = { key, id, kind: "card" };
      event.currentTarget.classList.add("is-dragging");
      if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", id);
      }
    }

    function dropCard(key, id, column, index) {
      const state = boards.get(key);
      if (!model.findCard(state.board, id) || !state.columns.some(([item]) => item === column)) return;
      model.moveCard(state.board, id, column, index);
      if (key === "files") changedCard = id;
      renderBoard(key);
      announce(`${id} moved to ${state.columns.find(([item]) => item === column)[1]}.`);
    }

    function dropIndex(key, column, clientY) {
      const modelColumn = boards.get(key).board.columns.find((item) => item.id === column.dataset.column);
      return dropFeedback(column.querySelector(".card-list"), modelColumn, clientY, { stable: true });
    }

    function wireBoard(key) {
      const host = byId(key === "hero" ? "landingBoard" : "landingFilesBoard");
      function over(event) {
        if (!dragging) return;
        const column = event.target.closest(".landing-column");
        const button = event.target.closest(".landing-card");
        if (key === "hero" && dragging.kind === "diagram" && button) {
          event.preventDefault();
          button.classList.add("is-selected");
        } else if (dragging.kind === "card" && dragging.key === key && column) {
          event.preventDefault();
          if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
          dropIndex(key, column, event.clientY);
        }
      }
      host.addEventListener("dragenter", over);
      host.addEventListener("dragover", over);
      host.addEventListener("dragleave", (event) => {
        const related = event.relatedTarget instanceof Node ? event.relatedTarget : null;
        const button = event.target.closest(".landing-card");
        if (button && !button.contains(related) && button.dataset.demoCardId !== selectedCard) button.classList.remove("is-selected");
        const list = event.target.closest(".card-list");
        if (list && !list.contains(related)) clearDrop(host);
      });
      host.addEventListener("drop", (event) => {
        if (!dragging) return;
        const button = event.target.closest(".landing-card");
        const column = event.target.closest(".landing-column");
        if (key === "hero" && dragging.kind === "diagram" && button) {
          event.preventDefault();
          linkDiagram(button.dataset.demoCardId, dragging.id);
        } else if (dragging.kind === "card" && dragging.key === key && column) {
          event.preventDefault();
          const index = dropIndex(key, column, event.clientY);
          clearDrop(host);
          dropCard(key, dragging.id, column.dataset.column, index);
        }
        dragging = null;
      });
      host.addEventListener("dragend", () => {
        if (dragging?.key !== key) return;
        dragging = null;
        clearDrop(host);
        host.querySelectorAll(".is-dragging").forEach((node) => node.classList.remove("is-dragging"));
      });
    }

    function paintTray() {
      const host = byId("landingTray");
      replace(host, demo.trayRecords(sampleApi));
      for (const button of host.querySelectorAll("button")) {
        const id = button.dataset.landingDiagram;
        const value = file(id);
        button.addEventListener("click", () => {
          selectedDiagram = selectedDiagram === id ? null : id;
          for (const other of host.querySelectorAll("button")) other.setAttribute("aria-pressed", String(other === button && Boolean(selectedDiagram)));
          for (const target of byId("landingBoard").querySelectorAll(".landing-card")) {
            if (selectedDiagram) target.dataset.awaiting = "true";
            else target.removeAttribute("data-awaiting");
          }
          if (selectedCard && selectedDiagram) { linkDiagram(selectedCard, selectedDiagram); return; }
          announce(selectedDiagram ? `Select a ticket to link ${value.title}.` : "Diagram selection cleared.");
        });
        button.addEventListener("dragstart", (event) => {
          dragging = { kind: "diagram", id };
          if (event.dataTransfer) {
            event.dataTransfer.effectAllowed = "link";
            event.dataTransfer.setData("text/plain", id);
          }
        });
        button.addEventListener("dragend", () => { dragging = null; });
      }
      for (const art of host.querySelectorAll("[data-diagram-file]")) paintPicture(art, file(art.dataset.diagramFile));
      updateTray();
    }

    function updateTray() {
      for (const node of byId("landingTray").querySelectorAll("[data-landing-tray-link]")) {
        const tickets = [...linksByTicket].filter(([, ids]) => ids.includes(node.dataset.landingTrayLink)).map(([id]) => id);
        node.textContent = tickets.length ? `On ${tickets.join(", ")}` : "";
        node.hidden = !tickets.length;
      }
    }

    function paintFigures() {
      const host = byId("landingFigures");
      replace(host, demo.figureRecords(sampleApi));
      for (const art of host.querySelectorAll("[data-diagram-file]")) paintPicture(art, file(art.dataset.diagramFile));
    }

    function startDiagram(id, title) {
      setView("diagrams");
      const D = root.LedgerBoardDiagram;
      const document = copy(sampleApi.diagram(D, id));
      void newDiagram({ name: title, document: { ...document, id: `d${root.crypto.randomUUID()}`, tickets: [] } });
    }

    function paintTemplates() {
      const host = byId("landingTemplates");
      replace(host, demo.templateRecords(sampleApi));
      for (const button of host.querySelectorAll("button")) {
        const id = button.dataset.landingTemplate;
        const title = button.querySelector("strong").textContent;
        button.addEventListener("click", () => startDiagram(id, title));
      }
      for (const art of host.querySelectorAll("[data-diagram-file]")) paintPicture(art, file(art.dataset.diagramFile));
    }

    function renderFile() {
      const host = byId("landingFileText");
      if (fileTab === "board") {
        host.replaceChildren(...demo.fileRecords(model, boards.get("files").board).map((value) => demo.mount(doc, value)));
        if (changedCard) for (const line of host.children) if (line.textContent.includes(changedCard)) line.classList.add("is-new");
        return;
      }
      host.replaceChildren();
      const source = root.LedgerBoardDiagram?.writeDiagram?.(sampleApi.diagram(root.LedgerBoardDiagram, "launch-flow"));
      if (!source) return;
      for (const line of source.split("\n")) {
        const span = element("span", "", line || " ");
        if (line.startsWith("#")) span.classList.add("is-h");
        host.append(span);
      }
    }

    function setPlace(key) {
      for (const button of home.querySelectorAll("[data-landing-place]")) button.setAttribute("aria-pressed", String(button.dataset.landingPlace === key));
      const host = byId("landingPath");
      host.replaceChildren();
      places[key].path.forEach((part, index) => {
        if (index) host.append(element("i", "", "/"));
        host.append(index === places[key].path.length - 1 ? element("b", "", part) : doc.createTextNode(part));
      });
      byId("landingPlaceNote").textContent = places[key].note;
    }

    async function setCloud(key) {
      if (cloud !== key) selectedShape = null;
      cloud = key;
      const host = byId("landingCanvas");
      host.dataset.cloud = key;
      for (const button of home.querySelectorAll("[data-landing-cloud]")) button.setAttribute("aria-pressed", String(button.dataset.landingCloud === key));
      const generation = ++cloudGeneration;
      const D = await root.LedgerBoardDiagramAssets.loadThumbnailsAsync();
      if (generation !== cloudGeneration) return;
      let document = cloudDocuments.get(key);
      if (!document) {
        document = copy(sampleApi.diagram(D, key === "flow" ? "signup-flow" : `hosting-on-${key}`));
        cloudDocuments.set(key, document);
      }
      await root.LedgerBoardDiagramAssets.registerThumbnailPacks(document);
      if (generation !== cloudGeneration) return;
      cloudModel = document;
      renderCloud();
    }

    function renderCloud(focus = false) {
      const D = root.LedgerBoardDiagram;
      if (!cloudModel || !D?.renderPage) return;
      const host = byId("landingCanvas");
      const drawing = demo.cloud(D, sampleApi, root.LedgerBoardDiagramLinks, cloud, cloudModel, selectedShape ? [selectedShape] : []);
      if (!drawing) return;
      const { page, viewBox, records } = drawing;
      const svg = root.LedgerBoardDiagramLinks.svg({ kind: "drawing", viewBox, records }, demo.cloudNames[cloud], { hidden: true });
      svg.removeAttribute("aria-hidden");
      svg.setAttribute("role", "group");
      svg.setAttribute("aria-label", demo.cloudNames[cloud]);
      for (const text of svg.querySelectorAll("text")) {
        for (const span of [...text.querySelectorAll("tspan")].slice(1)) span.before(doc.createTextNode(" "));
      }
      for (const node of svg.querySelectorAll("[data-object-id]")) {
        const id = node.getAttribute("data-object-id");
        const object = page.objects[id];
        if (!object?.box || object.kind === "group" || D.containerId(page, id)) continue;
        if (object.kind === "shape" && D.resolveShape(object.shape)?.geometry?.some((path) => path.icon)) {
          const hit = doc.createElementNS(SVG, "rect");
          for (const [key, value] of Object.entries({ x: object.box[0], y: object.box[1], width: object.box[2], height: object.box[3], fill: "transparent", "pointer-events": "all" })) hit.setAttribute(key, String(value));
          node.prepend(hit);
        }
        node.setAttribute("tabindex", "0");
        node.setAttribute("role", "button");
        node.setAttribute("aria-label", `${object.text || id}. Use arrow keys to move.`);
        if (selectedShape === id) node.setAttribute("data-selected", "true");
      }
      host.replaceChildren(svg);
      if (focus && selectedShape) host.querySelector(`[data-object-id="${selectedShape}"]`)?.focus({ preventScroll: true });
    }

    function shapeAt(event) {
      const node = event.target.closest?.("[data-object-id][tabindex]");
      return node?.getAttribute("data-object-id");
    }

    function moveShape(id, dx, dy) {
      const D = root.LedgerBoardDiagram;
      const page = cloudModel?.pages.p1;
      const object = page?.objects[id];
      if (!object?.box) return;
      const box = [Math.round((object.box[0] + dx) * 100) / 100, Math.round((object.box[1] + dy) * 100) / 100, object.box[2], object.box[3]];
      cloudModel = D.applyTransaction(cloudModel, [{ op: "putObject", page: "p1", id, object: { ...object, box } }]).document;
      cloudDocuments.set(cloud, cloudModel);
      selectedShape = id;
      renderCloud(true);
      announce(`${object.text || id} moved.`);
    }

    function wireCloud() {
      const host = byId("landingCanvas");
      host.addEventListener("keydown", (event) => {
        const id = shapeAt(event);
        if (!id || !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
        event.preventDefault();
        const amount = event.shiftKey ? 24 : 8;
        moveShape(id, event.key === "ArrowLeft" ? -amount : event.key === "ArrowRight" ? amount : 0,
          event.key === "ArrowUp" ? -amount : event.key === "ArrowDown" ? amount : 0);
      });
      host.addEventListener("pointerdown", (event) => {
        const id = shapeAt(event);
        if (!id) return;
        const svg = host.querySelector("svg");
        const point = svg.createSVGPoint();
        point.x = event.clientX; point.y = event.clientY;
        const location = point.matrixTransform(svg.getScreenCTM().inverse());
        pointer = { id, x: location.x, y: location.y, moved: false };
        host.setPointerCapture?.(event.pointerId);
      });
      host.addEventListener("pointermove", (event) => {
        if (!pointer) return;
        const svg = host.querySelector("svg");
        const point = svg.createSVGPoint();
        point.x = event.clientX; point.y = event.clientY;
        const location = point.matrixTransform(svg.getScreenCTM().inverse());
        if (Math.abs(location.x - pointer.x) + Math.abs(location.y - pointer.y) < 3) return;
        pointer.moved = true;
        const dx = location.x - pointer.x;
        const dy = location.y - pointer.y;
        pointer.x = location.x; pointer.y = location.y;
        moveShape(pointer.id, dx, dy);
      });
      for (const name of ["pointerup", "pointercancel"]) host.addEventListener(name, () => {
        if (pointer && !pointer.moved) {
          selectedShape = pointer.id;
          renderCloud(true);
        }
        pointer = null;
      });
    }

    function scheduleAutoplay() {
      if (played || touched || root.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
      if (autoplay !== null) return;
      autoplay = root.setTimeout(() => {
        autoplay = null;
        if (touched || root.matchMedia?.("(prefers-reduced-motion: reduce)").matches || getView() !== "home" || doc.hidden) return;
        played = true;
        stage.dataset.played = "true";
        linkDiagram("AO-006", "signup-flow");
      }, 1600);
    }

    function stopAutoplay() {
      if (touched) return;
      touched = true;
      played = true;
      stage.dataset.played = "true";
      if (autoplay !== null) { root.clearTimeout(autoplay); autoplay = null; }
    }

    async function initialize() {
      initialized = true;
      makeBoard("hero");
      makeBoard("files");
      renderBoard("hero");
      renderBoard("files");
      paintTray();
      paintFigures();
      paintTemplates();
      wireBoard("hero");
      wireBoard("files");
      wireCloud();
      for (const button of home.querySelectorAll("[data-landing-cloud]")) button.addEventListener("click", () => void setCloud(button.dataset.landingCloud));
      for (const button of home.querySelectorAll("[data-landing-place]")) button.addEventListener("click", () => setPlace(button.dataset.landingPlace));
      for (const button of home.querySelectorAll("[data-landing-file]")) button.addEventListener("click", () => {
        fileTab = button.dataset.landingFile;
        for (const item of home.querySelectorAll("[data-landing-file]")) item.setAttribute("aria-pressed", String(item === button));
        renderFile();
      });
      for (const button of home.querySelectorAll("[data-landing-provider]")) button.addEventListener("click", () => {
        closeOpenMenu();
        if (button.dataset.landingProvider === "onedrive") openProject({ currentTarget: byId("landingOpenMenuButton") });
        else openCloudDialog(button.dataset.landingProvider, byId("landingOpenMenuButton"));
      });
      for (const link of home.querySelectorAll("[data-landing-sample]")) link.addEventListener("click", (event) => {
        if (!plain(event)) return;
        event.preventDefault();
        sample();
      });
      for (const link of [...byId("site-links").querySelectorAll("[data-landing-anchor]"), ...home.querySelectorAll("[data-landing-anchor]")]) link.addEventListener("click", anchor);
      const deferred = () => {
        if (getView() !== "home") return;
        root.performance.mark("ledgerboard:landing-diagrams", { detail: Boolean(root.LedgerBoardDiagram) });
        diagramReady = true;
        for (const [node, value, options] of pictures) if (node.isConnected) links.paint(node, value, options);
        pictures.length = 0;
        void setCloud(cloud).then(renderFile);
      };
      root.requestAnimationFrame(() => root.requestAnimationFrame(() => root.setTimeout(deferred, 0)));
    }

    header.hidden = false;
    setTheme(doc.documentElement.classList.contains("dark"));
    themeButton.addEventListener("click", () => { setTheme(!doc.documentElement.classList.contains("dark"), true); renderCloud(); });
    byId("startBrand").addEventListener("click", (event) => navigate(event, "home"));
    byId("landingOpenApp").addEventListener("click", (event) => navigate(event, "board"));
    for (const link of [byId("startHomeLink"), ...nav.querySelectorAll("[data-start-view]")]) link.addEventListener("click", (event) => navigate(event, link.dataset.startView));
    continueLink.addEventListener("click", (event) => {
      if (plain(event) && entry?.requestContinue()) { event.preventDefault(); return; }
      if (continueView === "saved") { if (plain(event)) { event.preventDefault(); enterBoard(); openSavedFolder(); } }
      else if (continueView) navigate(event, continueView);
    });
    byId("startNewBoardButton").addEventListener("click", () => {
      if (!getBoard()) setView("board");
      newBoard();
    });
    byId("landingOpenMenuButton").addEventListener("click", (event) => openProject(event));
    const openMenuElement = byId("landingOpenMenu");
    openMenuElement.addEventListener("keydown", (event) => {
      if (event.key === "Escape") { event.preventDefault(); closeOpenMenu(true); return; }
      if (event.key === "Tab") { closeOpenMenu(true); return; }
      const buttons = [...openMenuElement.querySelectorAll("button")];
      const index = buttons.indexOf(doc.activeElement);
      if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
        : (index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
      buttons[next].focus();
    });
    doc.addEventListener("pointerdown", (event) => {
      if (!openMenuElement.contains(event.target) && !byId("landingOpenMenuButton").contains(event.target)) closeOpenMenu();
    });
    byId("startOpenFolderButton").addEventListener("click", () => {
      closeOpenMenu();
      openProject({ currentTarget: byId("landingOpenMenuButton") });
    });
    byId("startNewDiagramButton").addEventListener("click", () => { setView("diagrams"); void newDiagram(); });
    byId("startOpenFileButton").addEventListener("click", () => { closeOpenMenu(); setView("diagrams"); void openDiagram(); });
    byId("startChooseFileButton").addEventListener("click", () => { closeGuide(); setView("diagrams"); void openDiagram(); });
    byId("startGuideButton").addEventListener("click", (event) => openGuide("guide", event.currentTarget));
    byId("landingGuideButton").addEventListener("click", (event) => openGuide("guide", event.currentTarget));
    byId("startGuideSampleButton").addEventListener("click", () => { closeGuide(); sample(); });
    byId("startGuideClose").addEventListener("click", closeGuide);
    dialog.addEventListener("close", () => {
      if (dialog.open) return;
      const opener = guideOpener;
      guideOpener = null;
      const active = doc.activeElement;
      if (opener?.isConnected && opener.getClientRects().length
          && (active === opener || active === doc.body || active === doc.documentElement || dialog.contains(active))) opener.focus();
    });
    byId("startBuildButton").addEventListener("click", () => { closeGuide(); about({ currentTarget: byId("landingGuideButton") }); });
    byId("tourBuildButton").addEventListener("click", (event) => about(event));
    folderButton.addEventListener("click", () => { enterBoard(); openFolder(); });
    savedButton.addEventListener("click", () => { enterBoard(); openSavedFolder(); });
    byId("startImportFilesButton").addEventListener("click", () => { enterBoard(); importFiles(); });
    byId("startImportFolderButton").addEventListener("click", () => { enterBoard(); importFolder(); });
    byId("landingCloudClose").addEventListener("click", () => cloudDialog.close());
    cloudDialog.addEventListener("close", () => { if (cloudOpener?.isConnected) cloudOpener.focus(); });
    byId("landingCloudBoard").addEventListener("click", () => chooseCloud("board"));
    byId("landingCloudDiagram").addEventListener("click", () => chooseCloud("diagram"));
    home.addEventListener("dragover", (event) => {
      if (Array.from(event.dataTransfer?.types ?? []).includes("Files")) event.preventDefault();
    });
    home.addEventListener("drop", (event) => {
      const files = Array.from(event.dataTransfer?.files ?? []);
      if (!files.length) return;
      event.preventDefault();
      enterBoard();
      importFiles(files);
    });
    doc.addEventListener("pointerdown", () => { if (getView() === "home") stopAutoplay(); }, { capture: true });
    doc.addEventListener("keydown", () => { if (getView() === "home") stopAutoplay(); }, { capture: true });
    root.addEventListener("wheel", () => { if (getView() === "home") stopAutoplay(); }, { passive: true });
    doc.addEventListener("visibilitychange", () => { if (!doc.hidden && getView() === "home") scheduleAutoplay(); });
    root.matchMedia?.("(prefers-reduced-motion: reduce)").addEventListener?.("change", (event) => { if (event.matches) stopAutoplay(); });
    updateDirectory({ canChoose: Boolean(root.isSecureContext) && typeof root.showDirectoryPicker === "function" });
    show(getView());
    return Object.freeze({ show, updateContinue, updateDirectory, openGuide, closeGuide, openCloudDialog, workspace: () => lastWorkspace });
  }

  root.LedgerBoardStart = Object.freeze({ create });
})(window);
