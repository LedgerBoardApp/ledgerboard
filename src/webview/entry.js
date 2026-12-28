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
  let fileHandler = null;
  const queuedFiles = [];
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
      const text = link.querySelector("span");
      if (text.textContent !== label) text.textContent = label;
      if (link.getAttribute("aria-label") !== label) link.setAttribute("aria-label", label);
      const icon = link.querySelector("use");
      const symbol = recentKind === "diagrams" ? "#start-diagram-icon" : "#start-board-icon";
      if (icon.getAttribute("href") !== symbol) icon.setAttribute("href", symbol);
      const manifest = doc.querySelector('link[rel="manifest"]');
      const base = manifest ? new URL("./", manifest.href) : null;
      const href = base ? (recentKind === "diagrams" ? new URL("diagram/", base) : new URL("#board", base)).href
        : recentKind === "diagrams" ? "#diagrams" : "#board";
      if (link.getAttribute("href") !== href) link.href = href;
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
    if (kind === "folder") {
      const project = byId("projectPlaceDialog");
      if (project && !project.open) project.showModal();
      paintProjectPicker();
      byId("projectPlaceComputer")?.focus();
      return;
    }
    const dialog = byId("startGuideDialog");
    const pane = byId("startGuidePane");
    if (!dialog || !pane) return;
    guideKeys();
    for (const item of dialog.querySelectorAll(":scope > section")) item.hidden = item !== pane;
    dialog.setAttribute("aria-labelledby", pane.querySelector("h2").id);
    if (!dialog.open) dialog.showModal();
    pane.querySelector("h2")?.focus();
  }

  function folderPicker() {
    return Boolean(root.isSecureContext) && typeof root.showDirectoryPicker === "function";
  }

  function paintProjectPicker() {
    const computer = byId("projectPlaceComputer");
    const zip = byId("projectPlaceZipRow");
    if (computer) {
      computer.querySelector("span").textContent = folderPicker() ? "Pick the folder it is in." : "Pick a ZIP copy or the files of a project. It becomes a copy in this browser.";
      computer.querySelector("small").textContent = folderPicker() ? "Any folder" : "No account needed";
    }
    if (zip) zip.hidden = !folderPicker();
  }

  function capture(event) {
    if (ready || host !== "site" || !(event.target instanceof Element) || event.button !== 0
        || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const node = event.target.closest("#landingSample, #startNewBoardButton, #startNewDiagramButton, #landingOpenMenuButton, #startContinue, #startThemeButton, #startGuideClose, #projectPlaceClose, #projectPlaceComputer, #projectPlaceZip");
    if (!node) return;
    if (node.id === "startThemeButton") {
      event.preventDefault(); event.stopPropagation();
      if (queued) { queued = null; acknowledge(null); byId("startGuideDialog")?.close(); }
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
    else if (node.id === "projectPlaceComputer" && byId("projectPlaceDialog")?.open) kind = "folder";
    else if (node.id === "projectPlaceZip" && byId("projectPlaceDialog")?.open) kind = "zip";
    if (!kind) return;
    event.preventDefault(); event.stopPropagation();
    queued = { kind, id: node.id };
    if (kind === "menu") {
      const dialog = byId("projectPlaceDialog");
      if (dialog && !dialog.open) {
        byId("projectPlaceTitle").textContent = "Open a project";
        byId("projectPlaceCopy").textContent = "The board, its diagrams and their links all open together.";
        paintProjectPicker();
        byId("projectPlaceOneDrive").querySelector("span").textContent = "Sign in to see your projects.";
        byId("projectPlaceOneDrive").querySelector("small").textContent = "Apps / LedgerBoard";
        byId("projectPlaceGithub").querySelector("span").textContent = "Sign in and pick a repository.";
        byId("projectPlaceNameField").hidden = true;
        byId("projectPlaceSummary").hidden = true;
        dialog.dataset.mode = "open";
        dialog.showModal();
      }
      acknowledge(node.id, "Opening projects.");
    } else {
      if (kind === "folder" || kind === "zip") byId("projectPlaceDialog")?.close();
      acknowledge(node.id, kind === "sample" ? "Opening the sample board." : kind === "board" ? "Opening a new board."
        : kind === "diagram" ? "Opening a new diagram." : kind === "continue" ? "Opening your project."
          : kind === "zip" ? "Opening a ZIP copy." : kind === "folder" ? "Opening a project." : "Opening a diagram file.");
    }
  }

  function externalFiles(transfer) {
    return Array.from(transfer?.types ?? []).some((type) => type.toLowerCase() === "files") || Boolean(transfer?.files?.length);
  }

  function outside(event) {
    const target = event.target;
    return !(event.relatedTarget instanceof Node) && (target === doc.documentElement || !target || event.clientX <= 0
      || event.clientX >= root.innerWidth || event.clientY <= 0 || event.clientY >= root.innerHeight);
  }

  function captureFiles(transfer) {
    const items = Array.from(transfer?.items ?? []).filter((item) => item.kind === "file").map((item) => ({
      entry: typeof item.webkitGetAsEntry === "function" ? item.webkitGetAsEntry()
        : typeof item.getAsEntry === "function" ? item.getAsEntry() : null,
      file: typeof item.getAsFile === "function" ? item.getAsFile() : null,
    }));
    return { direct: Array.from(transfer?.files ?? []), items };
  }

  function captureFileEvent(event) {
    if (event.type === "dragend" || event.type === "blur") {
      if (fileHandler) fileHandler({ type: event.type });
      else delete body.dataset.fileDrop;
      return;
    }
    const transfer = event.dataTransfer;
    if (event.type === "dragleave") {
      if (!externalFiles(transfer) && !body.dataset.fileDrop) return;
      if (!outside(event)) return;
      if (fileHandler) fileHandler({ type: event.type });
      else delete body.dataset.fileDrop;
      return;
    }
    if (!externalFiles(transfer)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (transfer) transfer.dropEffect = "copy";
    const next = { type: event.type, target: event.target };
    if (event.type === "drop") {
      next.payload = captureFiles(transfer);
      if (queued) { queued = null; acknowledge(null); }
    }
    if (fileHandler) {
      fileHandler(next);
      return;
    }
    if (event.type === "drop") {
      queuedFiles.push(next);
      delete body.dataset.fileDrop;
    } else body.dataset.fileDrop = "page";
  }

  function files(handler) {
    if (fileHandler) return;
    fileHandler = handler;
    if (queuedFiles.length) {
      const pending = queuedFiles.splice(0);
      void (async () => { for (const event of pending) await handler(event); })();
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
    announce(kind === "file" ? "The browser needs a fresh press to open a file." : "The browser needs a fresh press to open a folder.");
    if (kind === "folder") {
      if (actions.has("menu")) actions.get("menu")();
      else guide("folder");
      byId("projectPlaceComputer")?.focus();
    } else {
      root.requestAnimationFrame(() => doc.querySelector('[data-testid="home-open"]')?.focus());
    }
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
    for (const name of ["dragenter", "dragover", "dragleave", "drop"]) doc.addEventListener(name, captureFileEvent, true);
    root.addEventListener("dragend", captureFileEvent);
    root.addEventListener("blur", captureFileEvent);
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
    connect, files, ready: complete, pending, recover, guide, guideKeys, announce, paint: paintRecent, fonts, requestContinue,
  });
})(window);
