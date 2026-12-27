(function defineLedgerBoardEntry(root) {
  "use strict";

  const doc = root.document;
  const body = doc.body;
  const host = body.dataset.ledgerboardHost === "vscode" ? "vscode" : "site";
  const THEME = "ledgerboard.start.theme";
  const PROJECT = "ledgerboard.start.project";
  const KIND = "ledgerboard.start.project-kind";
  const byId = (id) => doc.getElementById(id);
  const actions = new Map();
  let ready = false;
  let announced = false;
  let queued = null;
  let actionReady = false;
  let recent = read(PROJECT);
  let recentKind = read(KIND) === "diagrams" ? "diagrams" : "board";
  let recentKnown = false;

  function read(key) {
    try { return root.localStorage?.getItem(key); } catch { return null; }
  }

  function remember(key, value) {
    try {
      if (value === null) root.localStorage?.removeItem(key);
      else root.localStorage?.setItem(key, value);
    } catch { /* The choice still applies in this tab. */ }
  }

  function cssText(value) {
    return `"${value.replace(/["\\\u0000-\u001f]/g, (character) => character === '"' || character === '\\'
      ? `\\${character}` : `\\${character.charCodeAt(0).toString(16)} `)}"`;
  }

  function recentState() {
    body.dataset.startRecent = recent ? "true" : "false";
    body.dataset.startProjectKind = recentKind;
    if (recent) body.style.setProperty("--entry-project", cssText(recent));
    else body.style.removeProperty("--entry-project");
  }

  function projectName(project, board, diagram) {
    const name = [project?.name === "Untitled diagram" ? "" : project?.name, board === "Untitled board" ? "" : board, diagram === "Untitled diagram" ? "" : diagram,
      project?.diagramTitle === "Untitled diagram" ? "" : project?.diagramTitle]
      .find((value) => typeof value === "string" && value.trim());
    if (name) return name.trim();
    return project || board || diagram ? "Untitled project" : "";
  }

  function route() {
    const hash = root.location.hash;
    const path = root.location.pathname;
    const value = hash.replace(/^#\/?/, "");
    if (host === "vscode") return { view: "board", sample: null };
    if (/(?:^|\/)draw(?:\/(?:index\.html)?|$)/.test(path)) return { view: "board", sample: null };
    if (/\/diagram(?:\/(?:index\.html)?|$)/.test(path) || /^d=/.test(value) || /^(?:diagrams|diagram)$/.test(value)) return { view: "diagrams", sample: null };
    if (value === "example/analytics" || value === "sample/analytics") return { view: "board", sample: "analytics" };
    if (value === "example/diagrams" || value === "sample/diagrams") return { view: "diagrams", sample: "diagrams" };
    if (value === "flow" || value === "sample/diagram" || /^sample\/diagram\/[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(value)) {
      return { view: "diagrams", sample: "diagram" };
    }
    if (value === "example" || value === "sample") return { view: "board", sample: "board" };
    if (/^board(?:$|\/)/.test(value)) return { view: "board", sample: null };
    if (value === "settings" || value === "analytics") return { view: value, sample: null };
    if (["about", "home", "tour", "files", "faq", "together"].includes(value)) return { view: "home", sample: null, anchor: value };
    if (/\/about(?:\/(?:index\.html)?|$)/.test(path)) return { view: "home", sample: null, anchor: "" };
    return { view: "home", sample: null };
  }

  function view(next) {
    if (next) body.dataset.startView = next;
    return body.dataset.startView;
  }

  function paintTheme(dark, persist = false) {
    const rootElement = doc.documentElement;
    rootElement.classList.toggle("dark", dark);
    rootElement.dataset.theme = dark ? "dark" : "light";
    body.classList.toggle("vscode-dark", dark);
    body.classList.toggle("vscode-light", !dark);
    for (const meta of doc.querySelectorAll('meta[name="theme-color"]')) meta.content = dark ? "#121118" : "#fff";
    syncThemeButton();
    if (persist) remember(THEME, dark ? "dark" : "light");
  }

  function syncThemeButton() {
    const button = byId("startThemeButton");
    if (button) {
      const dark = doc.documentElement.classList.contains("dark");
      button.setAttribute("aria-pressed", String(dark));
      button.setAttribute("aria-label", dark ? "Light mode" : "Dark mode");
      button.title = dark ? "Light mode" : "Dark mode";
    }
  }

  function project(name, kind, global = true) {
    if (host !== "site") return;
    recentKnown = true;
    const next = typeof name === "string" && name.trim() ? name.trim() : null;
    let nextKind = "board";
    if (next) {
      if (kind === "diagram" || kind === "diagrams") nextKind = "diagrams";
      else if (kind !== "board" && recent === next) nextKind = recentKind;
    }
    if (recent !== next) {
      recent = next;
      if (global) remember(PROJECT, next);
    }
    if (recentKind !== nextKind || !next) {
      recentKind = nextKind;
      if (global) remember(KIND, next ? nextKind : null);
    }
    recentState();
    paintRecent();
  }

  function safari() {
    return /safari/i.test(root.navigator?.userAgent || "") && !/chrome|chromium|android|edg|opr/i.test(root.navigator?.userAgent || "")
      && !root.navigator?.standalone && !root.matchMedia?.("(display-mode: standalone)").matches;
  }

  function paintRecent() {
    syncThemeButton();
    const link = byId("startContinue");
    const wrap = byId("startResume");
    if (!link || !wrap) return false;
    wrap.hidden = !recent;
    if (recent) {
      const label = `Continue ${recent}`;
      link.querySelector("span").textContent = label;
      link.setAttribute("aria-label", label);
      link.querySelector("use").setAttribute("href", recentKind === "diagrams" ? "#start-diagram-icon" : "#start-board-icon");
      const manifest = doc.querySelector('link[rel="manifest"]');
      if (manifest) {
        const base = new URL("./", manifest.href);
        link.href = recentKind === "diagrams" ? new URL("diagram/", base).href : new URL("#board", base).href;
      } else link.href = recentKind === "diagrams" ? "#diagrams" : "#board";
    }
    body.dataset.startPainted = "true";
    return true;
  }

  function fonts() {
    if (!doc.fonts?.load) return;
    void doc.fonts.load("400 16px Schibsted").catch(() => {});
    void doc.fonts.load("400 16px 'Atkinson Mono'").catch(() => {});
  }

  function announce(text) {
    const status = byId("entryActionStatus");
    if (status) status.textContent = text;
  }

  function acknowledge(id, text) {
    doc.querySelectorAll("[data-entry-pending]").forEach((node) => {
      delete node.dataset.entryPending;
      node.removeAttribute("aria-busy");
    });
    if (!id) { announce(""); return; }
    const node = byId(id);
    if (node) { node.dataset.entryPending = "true"; node.setAttribute("aria-busy", "true"); }
    if (text) announce(text);
  }

  function menu(open) {
    const button = byId("landingOpenMenuButton");
    const list = byId("landingOpenMenu");
    if (!button || !list) return;
    list.hidden = !open;
    button.setAttribute("aria-expanded", String(open));
    if (open) list.querySelector("button")?.focus();
  }

  function guideKeys() {
    const pane = byId("startGuidePane");
    if (!pane) return;
    const mac = root.LedgerBoardKeyboard.keyboardIsMac(root.navigator);
    for (const key of pane.querySelectorAll("[data-guide-key]")) {
      const name = key.dataset.guideKey;
      key.textContent = name === "alt" ? (mac ? "⌥" : "Alt") : (mac ? "⌘" : "Ctrl");
      if (mac) key.title = name === "alt" ? "Option" : "Command";
      else key.removeAttribute("title");
    }
  }

  function guide(kind) {
    const dialog = byId("startGuideDialog");
    const pane = byId(kind === "file" ? "startFilePane" : kind === "folder" ? "startFolderPane" : "startGuidePane");
    if (!dialog || !pane) return;
    if (kind !== "file" && kind !== "folder") guideKeys();
    for (const item of dialog.querySelectorAll(":scope > section")) item.hidden = item !== pane;
    dialog.setAttribute("aria-labelledby", pane.querySelector("h2").id);
    if (!dialog.open) dialog.showModal();
    (kind === "file" || kind === "folder" ? byId("startGuideClose") : pane.querySelector("h2"))?.focus();
  }

  function capture(event) {
    if (ready || host !== "site" || !(event.target instanceof Element) || event.button !== 0
        || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const node = event.target.closest("#landingSample, #startNewBoardButton, #startNewDiagramButton, #landingOpenMenuButton, #startContinue, #startThemeButton, #startOpenFolderButton, #startOpenFileButton, #startChooseFolderButton, #startChooseFileButton, #startGuideClose, #projectPlaceClose, #projectPlaceComputer");
    if (!node) return;
    if (node.id === "startThemeButton") {
      event.preventDefault(); event.stopPropagation();
      if (queued) { queued = null; acknowledge(null); menu(false); byId("startGuideDialog")?.close(); }
      paintTheme(!doc.documentElement.classList.contains("dark"), true);
      return;
    }
    if (node.id === "startGuideClose") {
      if (queued) { queued = null; acknowledge(null); }
      byId("startGuideDialog")?.close();
      return;
    }
    if (node.id === "projectPlaceClose") {
      if (queued?.kind === "menu") { queued = null; acknowledge(null); }
      byId("projectPlaceDialog")?.close();
      return;
    }
    let kind;
    if (node.id === "landingSample") kind = "sample";
    else if (node.id === "startNewBoardButton") kind = "board";
    else if (node.id === "startNewDiagramButton") kind = "diagram";
    else if (node.id === "startContinue") kind = "continue";
    else if (node.id === "landingOpenMenuButton") kind = "menu";
    else if (node.id === "startOpenFolderButton") kind = "folder-guide";
    else if (node.id === "startOpenFileButton" || node.id === "startChooseFileButton") kind = "file";
    else if (node.id === "startChooseFolderButton" || node.id === "projectPlaceComputer" && byId("projectPlaceDialog")?.open) kind = "folder";
    if (!kind) return;
    event.preventDefault(); event.stopPropagation();
    queued = { kind, id: node.id };
    if (kind === "menu") {
      const dialog = byId("projectPlaceDialog");
      if (dialog && !dialog.open) {
        byId("projectPlaceTitle").textContent = "Open a project";
        byId("projectPlaceCopy").textContent = "The board, its diagrams and their links all open together.";
        byId("projectPlaceComputer").querySelector("span").textContent = root.isSecureContext && typeof root.showDirectoryPicker === "function" ? "Pick the folder it is in." : "Works in Chrome and Edge.";
        byId("projectPlaceComputer").querySelector("small").textContent = root.isSecureContext && typeof root.showDirectoryPicker === "function" ? "Any folder" : "Works in Chrome and Edge";
        byId("projectPlaceOneDrive").querySelector("span").textContent = "Sign in to see your projects.";
        byId("projectPlaceOneDrive").querySelector("small").textContent = "Apps / LedgerBoard";
        byId("projectPlaceGithub").querySelector("span").textContent = "Sign in and pick a repository.";
        byId("projectPlaceNameField").hidden = true;
        byId("projectPlaceSummary").hidden = true;
        dialog.dataset.mode = "open";
        dialog.showModal();
      }
      acknowledge(node.id, "Opening projects.");
    } else if (kind === "folder-guide") {
      menu(false); guide("folder"); acknowledge(node.id, "Choose a board folder.");
    } else {
      if (kind === "folder" || kind === "file") menu(false);
      if (kind === "folder" && node.id === "projectPlaceComputer") byId("projectPlaceDialog")?.close();
      if (kind === "folder" && byId("startGuideDialog")?.open) acknowledge(node.id, "Opening a board folder.");
      else acknowledge(node.id, kind === "sample" ? "Opening the sample board." : kind === "board" ? "Opening a new board."
        : kind === "diagram" ? "Opening a new diagram." : kind === "continue" ? "Opening your project." : "Opening a diagram file.");
    }
  }

  function connect(handlers) {
    for (const [name, handler] of Object.entries(handlers)) actions.set(name, handler);
    actionReady = true;
  }

  function replay() {
    if (!actionReady || !queued) return;
    const next = queued;
    queued = null;
    acknowledge(null);
    if (next.kind === "menu" && actions.has("menu")) { perform(next); return; }
    if (next.kind === "folder-guide") { guide("folder"); return; }
    perform(next);
  }

  function perform(next, immediate = false) {
    const handler = actions.get(next.kind);
    if (!handler) return false;
    const failure = (error) => {
      announce(error?.message || "The action could not be opened.");
      if (next.kind === "folder" || next.kind === "file") recover(next.kind, error);
    };
    if (immediate) {
      try { Promise.resolve(handler()).catch(failure); } catch (error) { failure(error); }
    } else Promise.resolve().then(() => handler()).catch(failure);
    return true;
  }

  function requestContinue() {
    const next = { kind: "continue", id: "startContinue" };
    if (!actionReady || !ready) {
      queued = next;
      acknowledge(next.id, "Opening your project.");
      return true;
    }
    if (queued) { queued = null; acknowledge(null); }
    return perform(next, true);
  }

  function complete(message) {
    if (message && !announced) { announce(message); announced = true; }
    if (ready) return;
    ready = true;
    body.dataset.entryReady = "true";
    replay();
  }

  function recover(kind, error) {
    if (kind !== "file" && kind !== "folder") return;
    if (error && !["NotAllowedError", "SecurityError", "permission"].includes(error.name || error.code)) return;
    acknowledge(null);
    guide(kind);
    announce(kind === "file" ? "The browser needs a fresh press to open a file." : "The browser needs a fresh press to open a folder.");
    const saved = byId("startSavedBoardButton");
    const button = byId(kind === "file" ? "startChooseFileButton" : "startChooseFolderButton");
    if (kind === "folder" && error?.name === "permission" && saved && !saved.hidden) { saved.focus(); return; }
    if (button) button.focus();
  }

  function pending() { return queued?.kind ?? null; }

  if (host === "site") {
    body.dataset.startHost = "true";
    recentState();
    paintTheme(read(THEME) === "dark");
    view(route().view);
    root.addEventListener("hashchange", () => {
      if (!ready && !queued) view(route().view);
    });
  } else {
    body.dataset.startView = "board";
  }
  if (host === "site") {
    doc.addEventListener("click", capture, true);
  }
  const waiting = byId("entryWaiting");
  if (waiting && (host === "vscode" || route().view !== "home")) {
    root.setTimeout(() => { if (!ready) waiting.dataset.delayed = "true"; }, 500);
    root.setTimeout(() => {
      if (ready) return;
      const label = byId("entryWaitingLabel");
      if (!label) return;
      const target = route();
      label.textContent = target.sample === "board" || target.sample === "analytics" || target.sample === "diagram" || target.sample === "diagrams"
        ? "Opening the sample…" : recent && target.view === "board" ? `Opening ${recent}…` : target.view === "diagrams" ? "Opening your diagrams…" : "Opening…";
      waiting.dataset.message = "true";
    }, 1500);
  }
  fonts();
  root.LedgerBoardEntry = Object.freeze({
    host, route, view, theme: paintTheme, project, projectName, safari, recent: () => recent, recentKind: () => recentKind, recentKnown: () => recentKnown,
    connect, ready: complete, pending, recover, guide, guideKeys, menu, announce, paint: paintRecent, fonts, requestContinue,
  });
})(window);
