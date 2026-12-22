(function defineDiagramAssets(root) {
  "use strict";

  const nonce = document.currentScript?.nonce;
  let loaded = false;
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
      const route = isDiagramPath() ? "diagram/" : aboutAnchor() !== null ? "about/" : "";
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
      if (hash === "about") return "";
      if (["tour", "files", "faq"].includes(hash)) return hash;
      return isAboutPath() ? "" : null;
    }

    function sampleRoute() {
      const hash = root.location.hash;
      if (hash === "#example/analytics" || hash === "#sample/analytics") return "analytics";
      if (hash === "#flow" || hash === "#sample/diagram") return "diagram";
      if (hash === "#example" || hash === "#sample") return "board";
      return null;
    }

    function locationFor(view) {
      if (!base) {
        if (["example", "flow", "example/analytics"].includes(view)) {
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
      if (["about", "tour", "files", "faq"].includes(view)) {
        if (aboutUrl) {
          const target = new URL(aboutUrl);
          if (view !== "about") target.hash = view;
          return target;
        }
        url.hash = view;
      } else if (view === "example" || view === "flow" || view === "example/analytics") {
        url.hash = view;
      } else if (view === "diagrams") {
        if (diagramUrl) return new URL(diagramUrl);
        url.hash = "diagrams";
      } else if (["board", "settings", "analytics"].includes(view)) {
        url.hash = view;
      } else if (view === "home" && root.location.hash === "#home") {
        url.hash = "home";
      }
      return url;
    }

    function initialView() {
      if (!standalone) return "board";
      if (sampleRoute()) return sampleRoute() === "diagram" ? "diagrams" : "board";
      if (isDiagramPath() || entryHashes.has(root.location.hash)) return "diagrams";
      if (aboutAnchor() !== null) return "about";
      if (["#board", "#settings", "#analytics"].includes(root.location.hash)) return root.location.hash.slice(1);
      if (base && manifest) {
        const relative = root.location.pathname.slice(base.pathname.length);
        if (relative === "draw" || relative.startsWith("draw/")) return "board";
      }
      return "home";
    }

    function start() {
      if (base && !Number.isInteger(root.history.state?.diagramIndex)) {
        root.history.replaceState({ diagramIndex: 0 }, "", root.location.href);
      }
      if (aboutUrl && aboutAnchor() !== null) {
        const target = locationFor(aboutAnchor() || "about");
        if (target.href !== root.location.href) root.history.replaceState(root.history.state, "", target);
      }
      if (manifest) {
        syncCanonical();
        root.addEventListener("popstate", syncCanonical);
        root.addEventListener("hashchange", syncCanonical);
      }
    }

    function write(view) {
      const url = locationFor(view);
      if (!url || url.href === root.location.href) return;
      const index = (root.history.state?.diagramIndex ?? 0) + 1;
      root.history.pushState({ diagramIndex: index }, "", url);
      syncCanonical();
    }

    const api = Object.freeze({ base, diagramUrl, aboutUrl, entryHashes, isDiagramPath, isAboutPath, aboutAnchor, locationFor, initialView, sampleRoute, start, write, syncCanonical });
    navigations.set(standalone, api);
    return api;
  }

  function mark(name) {
    if (root.ledgerboardStartupProfile === true || document.body.dataset.ledgerboardProfile === "true") {
      performance.mark(`ledgerboard:${name}`);
    }
  }

  function activate(source) {
    const script = document.createElement("script");
    script.nonce = nonce;
    script.textContent = source.textContent;
    document.body.append(script);
    script.remove();
  }

  function loadTreeRules() {
    if (root.LedgerBoardDiagramTreeRules) return root.LedgerBoardDiagramTreeRules;
    const source = document.getElementById("ledgerboardDiagramScripts")?.content.querySelector('script[data-ledgerboard-module="diagram-tree-rules"]');
    if (!source || !nonce) throw new Error("The diagram folder rules could not be loaded. Reload LedgerBoard and try again.");
    activate(source);
    return root.LedgerBoardDiagramTreeRules;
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
      styles.before(style);
    }
    for (const source of sources) {
      if (source.dataset.ledgerboardModule === "diagram-tree-rules" && root.LedgerBoardDiagramTreeRules) continue;
      activate(source);
    }
    if (!root.LedgerBoardDiagram || !root.LedgerBoardDiagramEditor || !root.LedgerBoardDiagramGallery) {
      throw new Error("Diagram Studio did not initialize. Reload LedgerBoard and try again.");
    }
    loaded = true;
    mark("diagram-assets-ready");
    return root.LedgerBoardDiagram;
  }

  root.LedgerBoardDiagramAssets = Object.freeze({ load, loadTreeRules, navigation });
})(window);
