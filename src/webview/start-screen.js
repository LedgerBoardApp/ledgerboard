(function defineStartScreen(root) {
  "use strict";

  const THEME_KEY = "ledgerboard.start.theme";

  function readTheme() {
    try {
      return root.localStorage?.getItem(THEME_KEY);
    } catch {
      return null;
    }
  }

  function rememberTheme(dark) {
    try {
      root.localStorage?.setItem(THEME_KEY, dark ? "dark" : "light");
    } catch {
      // The in-tab choice still works when storage is disabled.
    }
  }

  function create({ setView, getView, gallery, getBoard, getDiagram, newBoard, openFolder, openSavedFolder, importFiles, importFolder, newDiagram, openDiagram, about, sample }) {
    const byId = (id) => root.document.getElementById(id);
    const body = root.document.body;
    const header = byId("startHeader");
    const home = byId("startHome");
    const nav = byId("startNav");
    const dialog = byId("startGuideDialog");
    const resume = byId("startResume");
    const continueLink = byId("startContinue");
    const themeButton = byId("startThemeButton");
    const folderButton = byId("startChooseFolderButton");
    const savedButton = byId("startSavedBoardButton");
    let lastWorkspace = null;
    let continueView = null;
    let directory = { canChoose: true, hasSavedBoard: false, permission: "" };
    let guideOpener = null;

    function setTheme(dark, persist = false) {
      root.document.documentElement.classList.toggle("dark", dark);
      body.classList.toggle("vscode-dark", dark);
      body.classList.toggle("vscode-light", !dark);
      themeButton.setAttribute("aria-pressed", String(dark));
      themeButton.setAttribute("aria-label", dark ? "Light mode" : "Dark mode");
      themeButton.title = dark ? "Light mode" : "Dark mode";
      if (persist) rememberTheme(dark);
    }

    function navigate(event, view) {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      setView(view);
    }

    function updateLinks() {
      for (const link of [byId("startBrand"), ...nav.querySelectorAll("[data-start-view]"), continueLink]) {
        const view = link === byId("startBrand") ? "home" : link === continueLink ? continueView : link.dataset.startView;
        const url = view && gallery.locationFor?.(view);
        if (url) link.href = url.href;
      }
    }

    function show(view, { fromLocation = false } = {}) {
      const active = root.document.activeElement;
      body.dataset.startView = view;
      home.hidden = view !== "home";
      nav.hidden = view === "home";
      if (view === "home") byId("startBrand").setAttribute("aria-current", "page");
      else byId("startBrand").removeAttribute("aria-current");
      if (view === "board" || view === "diagrams") lastWorkspace = view;
      for (const link of nav.querySelectorAll("[data-start-view]")) {
        const selected = link.dataset.startView === (["settings", "analytics"].includes(view) ? "board" : view);
        if (selected) link.setAttribute("aria-current", "page");
        else link.removeAttribute("aria-current");
      }
      updateLinks();
      updateContinue();
      if (active instanceof HTMLElement && active !== body && active !== root.document.documentElement && !active.getClientRects().length) {
        const target = view === "home" ? byId("startWelcome") : nav.querySelector('[aria-current="page"]');
        target?.focus({ preventScroll: true });
      }
      if (fromLocation && view === "home") {
        if (root.location.hash === "#together") openGuide("together", byId("startTogetherLink"));
        if (root.location.hash === "#about") {
          closeGuide();
          about({ currentTarget: byId("startWhyButton") });
        }
      }
    }

    function updateContinue() {
      const board = getBoard();
      const diagram = getDiagram();
      let view = lastWorkspace;
      if (view === "diagrams" && !diagram) view = board ? "board" : null;
      if (view === "board" && !board) view = diagram ? "diagrams" : null;
      if (!view && board) view = "board";
      if (!view && diagram) view = "diagrams";
      const title = view === "board" ? board?.title : diagram?.title;
      resume.hidden = !title;
      continueView = title ? view : null;
      if (!title) return;
      const icon = continueLink.querySelector("use");
      icon.setAttribute("href", view === "board" ? "#start-board-icon" : "#start-diagram-icon");
      icon.parentElement.classList.toggle("coral", view === "board");
      icon.parentElement.classList.toggle("purple", view === "diagrams");
      continueLink.querySelector("span").textContent = title;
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
    }

    function openGuide(pane = "guide", opener = root.document.activeElement) {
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

    function closeGuide() {
      if (dialog.open) dialog.close();
    }

    function enterBoard() {
      closeGuide();
      setView("board");
    }

    body.dataset.startHost = "true";
    header.hidden = false;
    setTheme(readTheme() === "dark");
    themeButton.addEventListener("click", () => setTheme(!root.document.documentElement.classList.contains("dark"), true));
    byId("startBrand").addEventListener("click", (event) => navigate(event, "home"));
    for (const link of nav.querySelectorAll("[data-start-view]")) {
      link.addEventListener("click", (event) => navigate(event, link.dataset.startView));
    }
    continueLink.addEventListener("click", (event) => {
      if (continueView) navigate(event, continueView);
    });
    byId("startNewBoardButton").addEventListener("click", () => {
      if (!getBoard()) setView("board");
      newBoard();
    });
    byId("startOpenFolderButton").addEventListener("click", (event) => openGuide("folder", event.currentTarget));
    byId("startNewDiagramButton").addEventListener("click", () => {
      setView("diagrams");
      void newDiagram();
    });
    byId("startOpenFileButton").addEventListener("click", () => {
      setView("diagrams");
      void openDiagram();
    });
    byId("startGuideButton").addEventListener("click", (event) => openGuide("guide", event.currentTarget));
    byId("startTogetherLink").addEventListener("click", (event) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      sample();
    });
    byId("startGuideSampleButton").addEventListener("click", () => {
      closeGuide();
      sample();
    });
    byId("startTogetherSampleButton").addEventListener("click", () => {
      closeGuide();
      sample();
    });
    byId("startWhyButton").addEventListener("click", (event) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      about(event);
    });
    byId("startGuideClose").addEventListener("click", closeGuide);
    dialog.addEventListener("close", () => {
      if (dialog.open) return;
      const opener = guideOpener;
      guideOpener = null;
      const active = root.document.activeElement;
      if (opener?.isConnected && opener.getClientRects().length
          && (active === opener || active === root.document.body || active === root.document.documentElement || dialog.contains(active))) opener.focus();
    });
    byId("startBuildButton").addEventListener("click", () => {
      closeGuide();
      about({ currentTarget: byId("startGuideButton") });
    });
    folderButton.addEventListener("click", () => {
      enterBoard();
      openFolder();
    });
    savedButton.addEventListener("click", () => {
      enterBoard();
      openSavedFolder();
    });
    byId("startImportFilesButton").addEventListener("click", () => {
      enterBoard();
      importFiles();
    });
    byId("startImportFolderButton").addEventListener("click", () => {
      enterBoard();
      importFolder();
    });
    byId("startTogetherDiagramsButton").addEventListener("click", () => {
      closeGuide();
      setView("diagrams");
    });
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

    updateDirectory({ canChoose: Boolean(root.isSecureContext) && typeof root.showDirectoryPicker === "function" });
    show(getView());
    return Object.freeze({ show, updateContinue, updateDirectory, openGuide, closeGuide });
  }

  root.LedgerBoardStart = Object.freeze({ create });
})(window);
