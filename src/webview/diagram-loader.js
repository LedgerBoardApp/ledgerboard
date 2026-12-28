(function defineDiagramAssets(root) {
  "use strict";

  const nonce = document.currentScript?.nonce;
  let loaded = false;
  let thumbnailLoading = null;
  const activated = new Set();
  const navigations = new Map();

  function navigation(standalone = false) {
    if (navigations.has(standalone)) return navigations.get(standalone);
    const entryHashes = new Set(["#diagrams", "#diagram"]);
    const manifest = document.querySelector('link[rel="manifest"]');
    const workerUrl = standalone && root.navigator?.serviceWorker?.controller?.scriptURL;
    const base = standalone ? (manifest ? new URL("./", workerUrl || manifest.href) : new URL(root.location.href)) : null;
    if (base && !manifest) base.hash = "";
    const diagramUrl = base && manifest ? new URL("diagram/", base) : null;
    const aboutUrl = base && manifest ? new URL("about/", base) : null;
    const canonical = document.querySelector('link[rel="canonical"]');

    function syncManifest() {
      if (!manifest || !base) return;
      const current = new URL(".", root.location.href).pathname.split("/").filter(Boolean);
      const install = base.pathname.split("/").filter(Boolean);
      let shared = 0;
      while (shared < current.length && shared < install.length && current[shared] === install[shared]) shared += 1;
      const path = [...current.slice(shared).map(() => ".."), ...install.slice(shared)].join("/");
      const prefix = path ? `${path}/` : "./";
      const href = `${prefix}manifest.webmanifest`;
      if (manifest.getAttribute("href") !== href) manifest.setAttribute("href", href);
    }

    function syncCanonical() {
      syncManifest();
      if (!manifest || !canonical) return;
      const route = isDiagramPath() ? "diagram/" : "";
      canonical.href = new URL(route, new URL("/", canonical.href)).href;
    }

    function isDiagramPath() {
      if (diagramUrl) return [diagramUrl.pathname, `${diagramUrl.pathname}index.html`,
        diagramUrl.pathname.slice(0, -1)].includes(root.location.pathname);
      return Boolean(base) && entryHashes.has(root.location.hash)
        || Boolean(base) && root.location.hash.startsWith("#d=");
    }

    function isAboutPath() {
      return Boolean(aboutUrl) && [aboutUrl.pathname, aboutUrl.pathname.slice(0, -1),
        new URL("index.html", aboutUrl).pathname].includes(root.location.pathname);
    }

    function aboutAnchor() {
      if (!standalone) return null;
      const hash = root.location.hash.slice(1);
      if (hash === "about" || hash === "home") return hash;
      if (["tour", "files", "faq", "together"].includes(hash)) return hash;
      return isAboutPath() ? "" : null;
    }

    function sampleRoute() {
      const hash = root.location.hash;
      if (hash === "#example/analytics" || hash === "#sample/analytics") return "analytics";
      if (hash === "#example/diagrams" || hash === "#sample/diagrams") return "diagrams";
      if (/^#sample\/diagram\/[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(hash)) return "diagram";
      if (hash === "#flow" || hash === "#sample/diagram") return "diagram";
      if (hash === "#example" || hash === "#sample") return "board";
      return null;
    }

    function sampleDiagramId() {
      return root.location.hash.startsWith("#sample/diagram/") ? root.location.hash.slice("#sample/diagram/".length) : null;
    }

    function locationFor(view) {
      if (!base) {
        if (["example", "flow", "example/analytics", "example/diagrams"].includes(view) || /^sample\/diagram\/[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(view)) {
          const url = new URL(root.location.href);
          url.hash = view;
          return url;
        }
        if (sampleRoute() && ["home", "board", "diagrams", "analytics", "settings"].includes(view)) {
          const url = new URL(root.location.href);
          url.hash = "";
          return url;
        }
        return null;
      }
      const url = new URL(base);
      if (["about", "tour", "files", "faq", "together", "home"].includes(view)) {
        if (view !== "home") url.hash = view;
        else if (root.location.hash === "#home") url.hash = "home";
      } else if (["example", "flow", "example/analytics", "example/diagrams"].includes(view) || /^sample\/diagram\/[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(view)) {
        url.hash = view;
      } else if (view === "diagrams") {
        if (diagramUrl) return new URL(diagramUrl);
        url.hash = "diagrams";
      } else if (["board", "settings", "analytics"].includes(view)) {
        url.hash = view;
      }
      return url;
    }

    function initialView() {
      if (!standalone) return "board";
      const early = root.LedgerBoardEntry?.route();
      if (early) return early.view === "board" && early.sample === "analytics" ? "board" : early.view;
      if (sampleRoute()) return ["diagram", "diagrams"].includes(sampleRoute()) ? "diagrams" : "board";
      if (isDiagramPath() || entryHashes.has(root.location.hash)) return "diagrams";
      if (aboutAnchor() !== null) return "home";
      if (["#board", "#settings", "#analytics"].includes(root.location.hash)) return root.location.hash.slice(1);
      if (base && manifest) {
        const relative = root.location.pathname.slice(base.pathname.length);
        if (relative === "draw" || relative.startsWith("draw/")) return "board";
      }
      return "home";
    }

    function start() {
      if (base && !Number.isInteger(root.history.state?.diagramIndex)) {
        root.history.replaceState({ ...root.history.state, diagramIndex: 0 }, "", root.location.href);
      }
      if (aboutUrl && isAboutPath()) {
        const target = new URL(root.location.href);
        if (target.pathname === aboutUrl.pathname.slice(0, -1) || target.pathname === new URL("index.html", aboutUrl).pathname) {
          target.pathname = aboutUrl.pathname;
          root.history.replaceState(root.history.state, "", target);
        }
      }
      if (manifest) {
        syncCanonical();
        root.addEventListener("popstate", syncCanonical);
        root.addEventListener("hashchange", syncCanonical);
      }
    }

    function writeHistory(state, url, { replace = false } = {}) {
      if (!url || url.href === root.location.href) return false;
      const write = () => {
        if (url.href === root.location.href) return;
        const takeover = root.LedgerBoardOverlayHistory?.takeover();
        const next = { ...(takeover || {}), ...state };
        if (takeover) delete next.ledgerboardOverlay;
        if (replace || takeover) root.history.replaceState(next, "", url);
        else root.history.pushState(next, "", url);
        syncCanonical();
      };
      if (root.LedgerBoardOverlayHistory?.route) root.LedgerBoardOverlayHistory.route(write);
      else write();
      return true;
    }

    function write(view) {
      const url = locationFor(view);
      const index = (root.history.state?.diagramIndex ?? 0) + 1;
      writeHistory({ diagramIndex: index }, url);
    }

    const api = Object.freeze({ base, diagramUrl, aboutUrl, entryHashes, isDiagramPath, isAboutPath, aboutAnchor, locationFor, initialView, sampleRoute, sampleDiagramId, start, write, writeHistory, syncCanonical });
    navigations.set(standalone, api);
    return api;
  }

  function mark(name) {
    if (root.ledgerboardStartupProfile === true || document.body.dataset.ledgerboardProfile === "true") {
      performance.mark(`ledgerboard:${name}`);
    }
  }

  function activate(source) {
    const name = source.dataset.ledgerboardModule;
    if (name && activated.has(name)) return;
    const script = document.createElement("script");
    script.nonce = nonce;
    script.textContent = source.textContent;
    if (name?.startsWith("diagram-thumbnails-")) mark(`diagram-picture-script-start:${name}`);
    document.body.append(script);
    script.remove();
    if (name) activated.add(name);
    if (name?.startsWith("diagram-thumbnails-")) mark(name);
    if (name?.startsWith("diagram-thumbnails-")) mark(`diagram-picture-script-end:${name}`);
  }

  function loadLanding() {
    if (root.LedgerBoardStart) return root.LedgerBoardStart;
    const source = document.getElementById("ledgerboardLandingScript")?.content.querySelector('script[data-ledgerboard-module="landing"]');
    const demo = document.getElementById("ledgerboardLandingScript")?.content.querySelector('script[data-ledgerboard-module="landing-demo"]');
    if (!source || !demo || !nonce) throw new Error("The LedgerBoard landing page could not be loaded. Reload LedgerBoard and try again.");
    activate(demo);
    activate(source);
    return root.LedgerBoardStart;
  }

  function loadGoogleDrive() {
    if (root.LedgerBoardGoogleDrive) return root.LedgerBoardGoogleDrive;
    const source = document.getElementById("ledgerboardGoogleDriveScript")?.content.querySelector("script");
    if (!source || !nonce) throw new Error("The Google Drive connector could not be loaded. Reload LedgerBoard and try again.");
    activate(source);
    return root.LedgerBoardGoogleDrive;
  }

  function loadProjectFiles() {
    if (root.LedgerBoardProjectFiles) return root.LedgerBoardProjectFiles;
    const source = document.getElementById("ledgerboardProjectFilesScript")?.content.querySelector("script");
    if (!source || !nonce) throw new Error("Project files could not be opened. Reload LedgerBoard and try again.");
    activate(source);
    return root.LedgerBoardProjectFiles;
  }

  function loadIconStore() {
    if (root.LedgerBoardDiagram?.createIconDeviceStore) return root.LedgerBoardDiagram;
    loadThumbnails();
    activate(thumbnailScript("diagram-thumbnails-iconstore"));
    return root.LedgerBoardDiagram;
  }

  function loadIconSets() {
    if (root.LedgerBoardDiagram?.readIconSet) return root.LedgerBoardDiagram;
    loadIconStore();
    activate(thumbnailScript("diagram-thumbnails-iconsets"));
    return root.LedgerBoardDiagram;
  }

  function loadTreeRules() {
    if (root.LedgerBoardDiagramTreeRules) return root.LedgerBoardDiagramTreeRules;
    const source = document.getElementById("ledgerboardDiagramScripts")?.content.querySelector('script[data-ledgerboard-module="diagram-tree-rules"]');
    if (!source || !nonce) throw new Error("The diagram folder rules could not be loaded. Reload LedgerBoard and try again.");
    activate(source);
    return root.LedgerBoardDiagramTreeRules;
  }

  function thumbnailScript(name) {
    const source = document.getElementById("ledgerboardDiagramScripts")?.content.querySelector(`script[data-ledgerboard-module="${name}"]`);
    if (!source || !nonce) throw new Error("The diagram pictures could not be loaded. Reload LedgerBoard and try again.");
    return source;
  }

  function loadModel() {
    activate(thumbnailScript("diagram-thumbnails-model"));
    return root.LedgerBoardDiagram;
  }

  function loadThumbnails() {
    if (root.LedgerBoardDiagram?.renderPage) return root.LedgerBoardDiagram;
    for (const name of ["model", "packs", "builtins", "geometry", "catalog", "routing", "render"]) activate(thumbnailScript(`diagram-thumbnails-${name}`));
    return root.LedgerBoardDiagram;
  }

  function breathe() {
    return new Promise((resolve) => root.setTimeout(resolve, 0));
  }

  async function loadThumbnailsAsync() {
    if (root.LedgerBoardDiagram?.renderPage) return root.LedgerBoardDiagram;
    if (!thumbnailLoading) {
      thumbnailLoading = (async () => {
        for (const name of ["model", "packs", "builtins", "geometry", "catalog", "routing", "render"]) {
          if (name !== "model") await breathe();
          activate(thumbnailScript(`diagram-thumbnails-${name}`));
        }
        return root.LedgerBoardDiagram;
      })().finally(() => { thumbnailLoading = null; });
    }
    return thumbnailLoading;
  }

  function neededPacks(document) {
    const packs = new Set();
    const objects = Object.values(document?.pages?.[document.pageOrder?.[0]]?.objects ?? {});
    for (const object of objects) {
      if (object.kind === "shape" && typeof object.shape === "string") {
        const [pack] = object.shape.split(".");
        if (pack) packs.add(pack);
      } else if (["rect", "roundedRect", "ellipse", "diamond"].includes(object.kind)) packs.add("basic");
      if (object.extensions?.["app.ledgerboard.symbol"]) packs.add("symbols");
    }
    return [...packs];
  }

  async function registerThumbnailPacks(document) {
    const D = root.LedgerBoardDiagram;
    for (const id of neededPacks(document)) {
      if (!D.builtInShapePacks?.some((pack) => pack.id === id)) continue;
      if (D.listPacks?.().some((pack) => pack.id === id)) continue;
      await breathe();
      D.registerBuiltInShapePacks([id]);
    }
    const refs = Object.values(document?.pages?.[document.pageOrder?.[0]]?.objects ?? {}).filter(object => object.kind === "shape").map(object => object.shape);
    if (refs.some(ref => /^(?:azure|aws|google)-icons\./.test(ref))) {
      const model = loadIconStore();
      await model.loadProjectIconFragments((type, payload) => root.LedgerBoardDiagramLinksRequest?.(type, payload) ?? Promise.resolve({ ok: false }), refs, root.LedgerBoardDiagramLinksProject);
    }
  }

  function load() {
    if (loaded) return root.LedgerBoardDiagram;
    const styles = document.getElementById("ledgerboardDiagramStyles");
    const scripts = document.getElementById("ledgerboardDiagramScripts");
    const sources = scripts?.content.querySelectorAll("script") ?? [];
    if (!styles || !sources.length || !nonce) {
      throw new Error("The optional Diagram Studio assets could not be loaded. Reload LedgerBoard and try again.");
    }
    mark("diagram-assets-start");
    for (const source of styles.content.querySelectorAll("style")) {
      const style = source.cloneNode(true);
      style.nonce = nonce;
      style.dataset.ledgerboardStudioStyle = "true";
      styles.before(style);
    }
    for (const source of sources) {
      if (source.dataset.ledgerboardModule === "diagram-tree-rules" && root.LedgerBoardDiagramTreeRules) continue;
      if (source.dataset.ledgerboardModule?.startsWith("diagram-thumbnails-") && activated.has(source.dataset.ledgerboardModule)) continue;
      activate(source);
    }
    root.LedgerBoardDiagram?.registerBuiltInShapePacks?.();
    if (!root.LedgerBoardDiagram || !root.LedgerBoardDiagramEditor || !root.LedgerBoardDiagramGallery) {
      throw new Error("Diagram Studio did not initialize. Reload LedgerBoard and try again.");
    }
    loaded = true;
    mark("diagram-assets-ready");
    return root.LedgerBoardDiagram;
  }

  root.LedgerBoardDiagramAssets = Object.freeze({ load, loadModel, loadThumbnails, loadThumbnailsAsync, loadLanding, loadGoogleDrive, loadProjectFiles, loadIconStore, loadIconSets, loadTreeRules, registerThumbnailPacks, neededPacks, breathe, navigation });
})(window);
