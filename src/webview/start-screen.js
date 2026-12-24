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
    const marketing = byId("marketing");
    const siteLinks = byId("site-links");
    const openApp = byId("startOpenApp");
    const tourAction = byId("tour-action");
    const mdMove = byId("md-move");
    let lastWorkspace = null;
    let continueView = null;
    let directory = { canChoose: true, hasSavedBoard: false, permission: "" };
    let guideOpener = null;
    let tourMode = "card";
    let markdownDone = false;

    function setTheme(dark, persist = false) {
      root.document.documentElement.classList.toggle("dark", dark);
      root.document.documentElement.dataset.theme = dark ? "dark" : "light";
      body.classList.toggle("vscode-dark", dark);
      body.classList.toggle("vscode-light", !dark);
      for (const meta of root.document.querySelectorAll('meta[name="theme-color"]')) {
        meta.content = dark ? "#121118" : "#fff";
      }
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
      for (const link of [byId("startBrand"), byId("startHomeLink"), ...nav.querySelectorAll("[data-start-view]"), continueLink]) {
        const view = link === byId("startBrand") ? "home" : link === continueLink ? continueView : link.dataset.startView;
        const url = view && gallery.locationFor?.(view);
        if (url) link.href = url.href;
      }
      for (const link of root.document.querySelectorAll("[data-tour-anchor], [data-tour-view], [data-tour-sample]")) {
        const view = link.dataset.tourAnchor || link.dataset.tourView
          || (link.dataset.tourSample === "diagram" ? "flow" : "example");
        if (link === tourAction) continue;
        const url = gallery.locationFor?.(view);
        if (url) link.href = url.href;
      }
      const why = byId("startWhyButton");
      const whyUrl = gallery.locationFor?.("about");
      if (whyUrl) why.href = whyUrl.href;
    }

    function show(view, { fromLocation = false, anchor } = {}) {
      const active = root.document.activeElement;
      const leavingTour = body.dataset.startView === "about" && view !== "about";
      body.dataset.startView = view;
      home.hidden = view !== "home";
      marketing.hidden = view !== "about";
      marketing.setAttribute("aria-hidden", String(view !== "about"));
      nav.hidden = view === "home" || view === "about";
      siteLinks.hidden = view !== "about";
      openApp.hidden = view !== "about";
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
      if (leavingTour) {
        root.scrollTo({ top: 0, behavior: "instant" });
        const target = view === "home" ? byId("startWelcome") : nav.querySelector('[aria-current="page"]');
        target?.focus({ preventScroll: true });
      } else if (view !== "about" && active instanceof HTMLElement && active !== body && active !== root.document.documentElement && !active.getClientRects().length) {
        const target = view === "home" ? byId("startWelcome") : nav.querySelector('[aria-current="page"]');
        target?.focus({ preventScroll: true });
      }
      if (view === "about" && !root.document.querySelector("dialog[open]")) focusTour(anchor ?? gallery.aboutAnchor?.() ?? "");
      if (fromLocation && view === "home") {
        if (root.location.hash === "#together") openGuide("together", byId("startTogetherLink"));
      }
    }

    function focusTour(anchor) {
      root.requestAnimationFrame(() => {
        if (getView() !== "about") return;
        const target = anchor ? byId(anchor) : byId("site-title");
        if (!target) return;
        const top = anchor ? target.getBoundingClientRect().top + root.scrollY - (root.innerWidth <= 795 ? 64 : 74) : 0;
        root.scrollTo({ top: Math.max(0, top), behavior: "instant" });
        target.focus({ preventScroll: true });
      });
    }

    function moveTour(target) {
      const anchor = target.dataset.tourAnchor || target.dataset.tourView;
      if (["about", "tour", "files", "faq"].includes(anchor)) {
        setView("about", { anchor: anchor === "about" ? "" : anchor });
        focusTour(anchor === "about" ? "" : anchor);
      } else if (anchor === "home" || anchor === "diagrams") setView(anchor);
    }

    function updateTour(mode) {
      tourMode = mode;
      for (const button of root.document.querySelectorAll("[data-demo]")) button.setAttribute("aria-pressed", String(button.dataset.demo === mode));
      for (const id of ["card", "flow", "stats"]) byId(`demo-${id}`).hidden = id !== mode;
      const stage = root.document.querySelector(".tour-stage");
      stage.classList.toggle("peach", mode === "card");
      stage.classList.toggle("lilac", mode === "flow");
      stage.classList.toggle("stats-bg", mode === "stats");
      tourAction.querySelector("span").textContent = mode === "card" ? "Open the sample board" : mode === "flow" ? "Explore the linked diagram" : "Open board analytics";
      tourAction.dataset.tourSample = mode === "flow" ? "diagram" : "board";
      const url = gallery.locationFor?.(mode === "stats" ? "example/analytics" : mode === "flow" ? "flow" : "example");
      if (url) tourAction.href = url.href;
    }

    function updateMarkdown() {
      const line = byId("md-line");
      const check = byId("md-check");
      const status = byId("md-status");
      const empty = byId("md-empty");
      byId("md-doing").replaceChildren(markdownDone ? empty : line);
      byId("md-done").replaceChildren(markdownDone ? line : empty);
      check.textContent = markdownDone ? "[x]" : "[ ]";
      check.classList.toggle("complete", markdownDone);
      status.textContent = markdownDone ? "Ticket in Done" : "Ticket in Doing";
      mdMove.querySelector("span").textContent = markdownDone ? "Move back to Doing" : "Move to Done";
      mdMove.querySelector("use").setAttribute("href", markdownDone ? "#start-doing" : "#start-tick");
    }

    function setupTour() {
      const bars = byId("demo-bars");
      for (const [name, count, tone] of [["Inbox", 2, "var(--slate)"], ["Next", 3, "var(--blue)"], ["Doing", 2, "var(--warm)"], ["Review / Blocked", 2, "var(--purple)"], ["Done", 3, "var(--green)"]]) {
        const row = root.document.createElement("div");
        row.className = "row";
        const label = root.document.createElement("span");
        label.textContent = name;
        const value = root.document.createElement("b");
        value.textContent = String(count);
        row.append(label, value);
        const bar = root.document.createElement("span");
        bar.className = "bar";
        bar.style.setProperty("--pct", `${count / 12 * 100}%`);
        bar.style.setProperty("--tone", tone);
        bar.append(root.document.createElement("i"));
        bars.append(row, bar);
      }
      for (const button of root.document.querySelectorAll("[data-demo]")) button.addEventListener("click", () => updateTour(button.dataset.demo));
      mdMove.addEventListener("click", () => {
        markdownDone = !markdownDone;
        updateMarkdown();
      });
      marketing.addEventListener("click", (event) => {
        const target = event.target.closest("[data-tour-anchor], [data-tour-view], [data-tour-sample]");
        if (!target || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        if (target.dataset.tourSample) {
          if (target === tourAction && tourMode === "stats") sample("analytics");
          else if (target.dataset.tourSample === "diagram") sample("diagram");
          else sample("board");
          event.preventDefault();
        } else if (target.dataset.tourAnchor || target.dataset.tourView) {
          event.preventDefault();
          moveTour(target);
        }
      });
      for (const container of [siteLinks, openApp]) container.addEventListener("click", (event) => {
        const target = container === openApp ? container : event.target.closest("[data-tour-anchor]");
        if (!target || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        moveTour(target);
      });
      byId("tourBuildButton").addEventListener("click", (event) => about(event));
      updateTour(tourMode);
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
    for (const link of [byId("startHomeLink"), ...nav.querySelectorAll("[data-start-view]")]) {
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
      setView("about");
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
    setupTour();
    show(getView());
    return Object.freeze({ show, updateContinue, updateDirectory, openGuide, closeGuide, workspace: () => lastWorkspace });
  }

  root.LedgerBoardStart = Object.freeze({ create });
})(window);
