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

    function isDiagramPath() {
      if (diagramUrl) return [diagramUrl.pathname, `${diagramUrl.pathname}index.html`,
        diagramUrl.pathname.slice(0, -1)].includes(root.location.pathname);
      return Boolean(base) && entryHashes.has(root.location.hash)
        || Boolean(base) && root.location.hash.startsWith("#d=");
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
      if (view === "example" || view === "flow" || view === "example/analytics") {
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
    }

    function write(view) {
      const url = locationFor(view);
      if (!url || url.href === root.location.href) return;
      const index = (root.history.state?.diagramIndex ?? 0) + 1;
      root.history.pushState({ diagramIndex: index }, "", url);
    }

    const api = Object.freeze({ base, diagramUrl, entryHashes, isDiagramPath, locationFor, initialView, sampleRoute, start, write });
    navigations.set(standalone, api);
    return api;
  }

  function mark(name) {
    if (root.ledgerboardStartupProfile === true || document.body.dataset.ledgerboardProfile === "true") {
      performance.mark(`ledgerboard:${name}`);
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
      styles.before(style);
    }
    for (const source of sources) {
      const script = document.createElement("script");
      script.nonce = nonce;
      script.textContent = source.textContent;
      document.body.append(script);
      script.remove();
    }
    if (!root.LedgerBoardDiagram || !root.LedgerBoardDiagramEditor || !root.LedgerBoardDiagramGallery) {
      throw new Error("Diagram Studio did not initialize. Reload LedgerBoard and try again.");
    }
    loaded = true;
    mark("diagram-assets-ready");
    return root.LedgerBoardDiagram;
  }

  root.LedgerBoardDiagramAssets = Object.freeze({ load, navigation });
})(window);
