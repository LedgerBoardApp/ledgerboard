// Studio canvas: the Diagram Studio's drawing surface. It renders the store's page into
// `svg#studioCanvas`, owns the viewport, the tool dock and every pointer and keyboard gesture, and
// changes the document only through store commands and gestures; it holds no document logic.
//
// `LedgerBoardStudio.canvas.mount(ctx)` returns the canvasApi of the studio contract. Elements it adds:
//   - in `#studioDock`: tool buttons `[data-tool]`, the shape picker `#studioDockShapes` and the tool
//     lock `#studioDockLock`;
//   - `g#studioGhost` after `#studioScene`: drawing previews and library drop ghosts;
//   - handles in `#studioOverlay` with test ids `studio-handle-<nw|n|ne|e|se|s|sw|w|rotate|from|to>`,
//     `studio-bend-<i>`, `studio-bend-insert-<i>` and `studio-connect-<north|east|south|west>`;
//   - `#studioEmptyHint`, the quick-create popover `#studioQuickCreate` (input `#studioQuickCreateInput`)
//     and the shortcut sheet `.studio-shortcuts`.
(function defineStudioCanvas(root) {
  "use strict";

  const studio = root.LedgerBoardStudio ?? (root.LedgerBoardStudio = {});
  const MIME = "application/x-ledgerboard-shape";
  const MIME_NAME = "application/x-ledgerboard-shape-name";
  const MIME_KEY = "application/x-ledgerboard-shape-key";
  const SVG_NS = "http://www.w3.org/2000/svg";
  const mounts = new WeakMap();
  const model = () => root.LedgerBoardDiagram;

  // Screen sizes of the selection chrome, in CSS pixels.
  const KNOB = 8;
  const HIT = 24;
  const CONNECT_GAP = 22;
  const HOVER_REACH = 44;
  const VIEW_ANIMATION_MS = 220;
  const MAX_OUTLINES = 200;
  const MEASURE_CACHE_LIMIT = 5000;
  // The dock's distance from the stage's left and right edges (studio.css centres it).
  const DOCK_MARGIN = 12;
  // Used only when the store does not report its text limit.
  const TEXT_LIMIT = 4096;
  // The page width at which the renderer wraps a connector label.
  const LABEL_WRAP_WIDTH = 240;
  // Pages with at least this many objects stop painting the objects far outside the view, so panning
  // and zooming repaint only what can be seen.
  const CULL_MIN_OBJECTS = 300;
  // Page pixels around an object's bounds that its stroke, arrowheads or overflowing text may reach.
  const CULL_PAD = 48;
  // How long a wheel or pinch zoom on a large page rests before the drawing is laid out at the new zoom.
  const ZOOM_SETTLE_MS = 150;
  // The cull window while a zoom runs: the view and a band about one zoom step wide around it.
  const BURST_CULL = { margin: 0.15 };
  const MINIMAP_WIDTH = 168;
  const MINIMAP_HEIGHT = 112;

  function svgNode(tag, attrs = {}, children = []) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [name, value] of Object.entries(attrs)) {
      if (value === undefined || value === null || value === false) continue;
      node.setAttribute(name, String(value));
    }
    for (const child of children) if (child) node.append(child);
    return node;
  }

  // Element records from the renderer become SVG nodes; inline styles and handlers are never copied.
  function recordNode(record) {
    const node = document.createElementNS(SVG_NS, record.tag);
    const attrs = record.attrs;
    if (attrs) {
      for (const name of Object.keys(attrs)) {
        if (name === "style" || /^on/i.test(name)) continue;
        node.setAttribute(name, String(attrs[name]));
      }
    }
    if (record.text !== undefined) node.textContent = record.text;
    if (record.children) for (const child of record.children) node.append(recordNode(child));
    return node;
  }

  const round = (value) => Math.round(value * 100) / 100;
  // Writing a data attribute restyles whatever selectors depend on it, so unchanged values are skipped.
  const setData = (node, key, value) => {
    if (node.dataset[key] !== value) node.dataset[key] = value;
  };
  const points = (list) => list.map(([x, y]) => `${round(x)},${round(y)}`).join(" ");
  const isMac = () => /Mac|iPhone|iPad/i.test(root.navigator?.platform ?? root.navigator?.userAgent ?? "");
  const reducedMotion = () => root.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches === true;

  function mount(ctx = {}) {
    const store = ctx.store;
    const host = ctx.root ?? document.getElementById("studioCanvasHost");
    const svg = host?.querySelector?.("#studioCanvas") ?? null;
    if (!store?.getState || !svg || !model()?.renderObject || !studio.dom) return null;
    if (mounts.has(svg)) return mounts.get(svg);
    try {
      const api = create(ctx, store, host, svg);
      mounts.set(svg, api);
      return api;
    } catch (error) {
      root.console?.warn?.("The diagram canvas could not start.", error);
      return null;
    }
  }

  function create(ctx, store, host, svg) {
    const m = model();
    const dom = studio.dom;
    const ui = () => studio.ui;
    const doc = host.ownerDocument;
    const scene = svg.querySelector("#studioScene") ?? svg.appendChild(svgNode("g", { id: "studioScene" }));
    const guideLayer = svg.querySelector("#studioGuides") ?? svg.appendChild(svgNode("g", { id: "studioGuides" }));
    const overlay = svg.querySelector("#studioOverlay") ?? svg.appendChild(svgNode("g", { id: "studioOverlay" }));
    const ghost = svgNode("g", { id: "studioGhost", class: "studio-ghost", "aria-hidden": "true" });
    scene.after(ghost);
    const stage = host.closest("#studioStage") ?? host.parentElement ?? host;
    const dock = ctx.dock ?? doc.getElementById("studioDock");
    const floating = ctx.floating ?? host.querySelector("#studioFloating");
    const editorBox = ctx.textEditor ?? host.querySelector("#studioTextEditor");
    const starters = [["launch-flow", "Flowchart"], ["hosting-on-azure", "Azure"], ["hosting-on-aws", "AWS"], ["hosting-on-gcp", "Google Cloud"]]
      .map(([id, name]) => dom.el("button", { type: "button", class: "studio-empty-start", "aria-label": name, dataset: { start: id }, onClick: () => startFrom(id) },
        dom.el("span", { class: "studio-empty-start-art", "aria-hidden": "true" }), dom.el("span", {}, name)));
    const emptyStarts = dom.el("div", { class: "studio-empty-starts", role: "group", "aria-label": "Starting points" }, starters);
    const emptyHint = dom.el("div", { id: "studioEmptyHint", class: "studio-empty-hint", hidden: true },
      dom.el("p", { class: "studio-empty-hint-title" }, "Drag a shape in, or start from one of these."),
      emptyStarts);
    host.append(emptyHint);
    const textCounter = dom.el("div", { id: "studioTextCounter", class: "studio-text-counter", hidden: true });
    host.append(textCounter);
    const tidyStatus = dom.el("p", { id: "studioCanvasStatus", class: "studio-tidy-status", "aria-hidden": "true", dataset: { testid: "studio-canvas-status" }, hidden: true });
    host.append(tidyStatus);
    host.classList.add("studio-canvas-ready");
    svg.classList.add("studio-canvas");
    const added = [ghost, emptyHint, textCounter, tidyStatus];
    const cleanups = [];

    function startFrom(id) {
      const example = m.exampleObjects?.(id);
      const current = store.getState();
      if (!example || !current.page || current.page.order.length) return;
      const operations = Object.entries(example.objects).map(([key, object]) => ({ op: "putObject", page: current.pageId, id: key, object }));
      operations.push({ op: "setOrder", page: current.pageId, order: example.order ?? Object.keys(example.objects) });
      if (store.commit({ operations, select: [] }, "Starting point added.")?.ok) {
        focusCanvas();
        store.view.fit?.();
      }
    }

    let starterTheme = null;
    function paintStarters() {
      const links = root.LedgerBoardDiagramLinks;
      if (starterTheme === theme || !links?.describeThumbnail || !links.svg || !m.exampleDiagram || !m.encodeDiagram) return;
      starterTheme = theme;
      for (const button of starters) {
        const drawing = m.exampleDiagram(button.dataset.start);
        if (!drawing) continue;
        const picture = links.describeThumbnail(m.encodeDiagram(drawing), theme === "dark");
        button.querySelector(".studio-empty-start-art")?.replaceChildren(links.svg(picture, "", { hidden: true }));
      }
    }
    function listen(target, type, handler, options) {
      if (!target) return;
      target.addEventListener(type, handler, options);
      cleanups.push(() => target.removeEventListener(type, handler, options));
    }

    function announce(message) {
      if (!message) return;
      if (typeof ctx.announce === "function") ctx.announce(message);
      else store.emit?.("announce", message);
    }
    function blocked(reason) {
      announce(m.studioBlockedMessage(reason));
    }

    let state = store.getState();
    let view = m.canvasNormalView(state.view);
    let size = { width: host.clientWidth, height: host.clientHeight };
    let destroyed = false;

    // ---- Find and mini-map chrome ---------------------------------------------

    const findInput = dom.el("input", {
      id: "studioFindInput", type: "search", class: "studio-input studio-find-input", placeholder: "Find in this diagram",
      "aria-label": "Find in this diagram", "aria-controls": "studioFindCount", autocomplete: "off", spellcheck: "false",
      "data-testid": "canvas-find-input",
    });
    const findCase = dom.el("input", { type: "checkbox", class: "studio-find-case", "aria-label": "Match case" });
    const findScope = dom.el("select", { class: "studio-input studio-find-scope", "aria-label": "Find scope" },
      dom.el("option", { value: "all" }, "All pages"), dom.el("option", { value: "page" }, "This page"));
    const findCountNode = dom.el("span", {
      id: "studioFindCount", class: "studio-find-count", role: "status", "aria-live": "polite", "aria-atomic": "true",
      "data-testid": "canvas-find-count",
    }, "0 of 0");
    const findPrevious = dom.el("button", {
      type: "button", class: "studio-btn studio-btn--icon studio-btn--ghost studio-find-step", "aria-label": "Previous match",
      title: "Previous match (Shift+Enter)", "data-testid": "canvas-find-previous",
    }, dom.icon("chevron-up", { size: 16 }));
    const findNext = dom.el("button", {
      type: "button", class: "studio-btn studio-btn--icon studio-btn--ghost studio-find-step", "aria-label": "Next match",
      title: "Next match (Enter)", "data-testid": "canvas-find-next",
    }, dom.icon("chevron-down", { size: 16 }));
    const findClose = dom.el("button", {
      type: "button", class: "studio-btn studio-btn--icon studio-btn--ghost studio-find-close", "aria-label": "Close find",
      title: "Close find (Esc)", "data-testid": "canvas-find-close",
    }, dom.icon("close", { size: 16 }));
    const findPanel = dom.el("section", {
      id: "studioFind", class: "studio-find", role: "search", "aria-label": "Find in this diagram", hidden: true,
    },
    dom.el("div", { class: "studio-find-row" }, dom.icon("search", { size: 16, className: "studio-find-icon" }), findInput, findCountNode, findPrevious, findNext, findClose),
    dom.el("div", { class: "studio-find-options" }, dom.el("label", {}, findCase, "Match case"), findScope));
    const miniCanvas = dom.el("canvas", {
      id: "studioMinimapCanvas", class: "studio-minimap-canvas", width: String(MINIMAP_WIDTH), height: String(MINIMAP_HEIGHT),
      tabindex: "0", role: "application", "aria-roledescription": "mini-map", "aria-label": "Mini-map",
      "aria-describedby": "studioMinimapHelp",
    }, "Mini-map");
    const miniClose = dom.el("button", {
      type: "button", class: "studio-btn studio-btn--icon studio-btn--ghost studio-minimap-close", "aria-label": "Hide mini-map",
      title: "Hide mini-map", "data-testid": "canvas-minimap-close",
    }, dom.icon("close", { size: 14 }));
    const miniUnavailable = dom.el("p", { class: "studio-minimap-unavailable", role: "status", hidden: true }, "Mini-map is unavailable in this browser.");
    const miniPanel = dom.el("section", { id: "studioMinimap", class: "studio-minimap", "aria-label": "Mini-map", hidden: true },
      dom.el("div", { class: "studio-minimap-heading" }, dom.el("span", {}, "Mini-map"), miniClose), miniCanvas, miniUnavailable,
      dom.el("p", { id: "studioMinimapHelp", class: "visually-hidden" }, "Click or drag to pan. Arrow keys pan; hold Shift for larger steps. Escape returns to the canvas."));
    (floating ?? host).append(findPanel, miniPanel);
    added.push(findPanel, miniPanel);
    const find = { panel: findPanel, input: findInput, case: findCase, scope: findScope, count: findCountNode, open: false,
      query: "", matches: [], index: -1, capped: false, timer: 0, revision: 0, navigating: false, mark: null };
    const mini = { panel: miniPanel, canvas: miniCanvas, context: miniCanvas.getContext?.("2d") ?? null, geometry: null, projection: null,
      bitmap: null, palette: null, paletteKey: null, colors: null, drag: null, page: null, unavailable: miniUnavailable };

    // ---- Text measurement ---------------------------------------------------

    const measureContext = doc.createElement("canvas").getContext?.("2d") ?? null;
    const measureCache = new Map();
    function measureText(text, { fontSize = 14, fontStack, fontFamily, fontWeight, fontStyle } = {}) {
      if (!measureContext) return NaN;
      const stack = fontStack ?? m.fontStack(fontFamily ?? "sans");
      const font = `${fontStyle === "italic" ? "italic " : ""}${fontWeight === "bold" ? "700 " : ""}${fontSize}px ${stack}`;
      const key = `${font}\u0000${text}`;
      let width = measureCache.get(key);
      if (width === undefined) {
        if (measureCache.size >= MEASURE_CACHE_LIMIT) measureCache.clear();
        measureContext.font = font;
        width = measureContext.measureText(text).width;
        measureCache.set(key, width);
      }
      return width;
    }
    if (measureContext) m.setTextMeasurer(measureText);

    // ---- Theme ----------------------------------------------------------------

    function themeName() {
      const choice = state.settings?.theme;
      if (choice === "light" || choice === "dark") return choice;
      const classes = doc.body?.classList;
      if (!classes) return "light";
      if (classes.contains("vscode-high-contrast-light")) return "light";
      return classes.contains("vscode-dark") || classes.contains("vscode-high-contrast") ? "dark" : "light";
    }
    let theme = themeName();
    const forcedColors = () => root.matchMedia?.("(forced-colors: active)")?.matches === true;
    let forced = forcedColors();
    const boundaryThemes = new WeakMap();
    function renderTheme() {
      if (forced && m.forcedTheme) return m.forcedTheme;
      const base = theme === "dark" ? m.darkTheme : m.lightTheme;
      if (!boundaryThemes.has(base)) boundaryThemes.set(base, { ...base, boundaryFill: "var(--card)", labelBackground: "var(--studio-canvas-paper)" });
      return boundaryThemes.get(base);
    }
    function applyTheme() {
      const next = themeName();
      const nextForced = forcedColors();
      host.dataset.theme = next;
      host.toggleAttribute("data-forced-colors", nextForced);
      if (next !== theme || nextForced !== forced) {
        theme = next;
        forced = nextForced;
        schedule("scene");
        schedule("overlay");
        schedule("minimap");
      }
    }

    // ---- Frame loop -----------------------------------------------------------

    let frameId = 0;
    let inFrame = false;
    const dirty = { scene: true, overlay: true, view: true, ghost: false, minimap: false };
    function requestFrame() {
      if (!frameId && !inFrame && !destroyed) frameId = root.requestAnimationFrame(frame);
    }
    function schedule(part) {
      dirty[part] = true;
      requestFrame();
    }
    function frame() {
      frameId = 0;
      inFrame = true;
      try {
        if (pendingMove) flushMove();
        if (dirty.view) { dirty.view = false; applyView(); }
        if (dirty.scene) { dirty.scene = false; renderScene(); }
        if (dirty.ghost) { dirty.ghost = false; renderGhost(); }
        if (dirty.overlay) { dirty.overlay = false; renderOverlay(); }
        if (dirty.minimap) { dirty.minimap = false; renderMinimap(); }
      } finally {
        inFrame = false;
      }
      if ((dirty.view || dirty.scene || dirty.ghost || dirty.overlay || dirty.minimap || pendingMove) && !destroyed) frameId = root.requestAnimationFrame(frame);
    }
    function flushFrame() {
      if (frameId) root.cancelAnimationFrame(frameId);
      frame();
    }

    // ---- Scene ----------------------------------------------------------------

    const cache = new Map();
    let sceneTheme = null;
    let sceneVersion = null;
    let scenePage = null;
    let packsVersion = m.packRegistryVersion?.();
    const marks = { editing: null, erasing: new Set() };
    const fallbacks = { scope: null, ids: new Set() };
    let membershipAnnouncement = false;

    function endObject(scope, end) {
      return typeof end?.[0] === "string" ? scope.objects[end[0]] : null;
    }
    function connectorKey(page, id) {
      try {
        const geometry = m.connectorGeometry(page, id);
        if (!geometry) return "";
        const label = geometry.label ? `${round(geometry.label.x)},${round(geometry.label.y)}` : "";
        // A label also moves when another connector's label changes, so its drawn box is part of the key.
        const box = page.objects[id]?.text ? labelBox(page, id) : null;
        const drawn = box ? `${box.x},${box.y},${box.width},${box.height}` : "";
        return `${geometry.path}|${label}|${drawn}|${geometry.fallback || geometry.routeUnavailable ? 1 : 0}`;
      } catch {
        return "";
      }
    }
    // Drawn connector label rectangles per page value. The render module wraps long labels and moves
    // crowded ones off the path, so hit tests, the label editor and fitting use these boxes.
    let labelBoxes = new WeakMap();
    // A snapshot for successive frames, retained through commit but never written to the drawing.
    let labelHints = new Map();
    function labelBox(page, id) {
      if (!page || typeof m.connectorLabelBox !== "function") return null;
      let boxes = labelBoxes.get(page);
      if (!boxes) {
        boxes = new Map();
        labelBoxes.set(page, boxes);
      }
      if (!boxes.has(id)) {
        let box = null;
        try {
          box = m.connectorLabelBox(page, id, { version: state.document?.version ?? 2, previous: labelHints });
        } catch {
          box = null;
        }
        boxes.set(id, box);
      }
      return boxes.get(id);
    }
    function contentOf(object) {
      try {
        return JSON.stringify(object);
      } catch {
        return null;
      }
    }
    // A committed edit clones the whole document, so an unchanged object can arrive as a new value.
    // Comparing content keeps its node instead of rebuilding every node after each edit.
    function sameContent(entry, object) {
      if (entry.content === undefined) entry.content = contentOf(entry.object);
      const content = contentOf(object);
      if (content === null || content !== entry.content) return false;
      entry.object = object;
      return true;
    }
    function markNode(id, node) {
      if (!node) return;
      node.toggleAttribute("data-editing", marks.editing === id);
      node.toggleAttribute("data-erasing", marks.erasing.has(id));
    }
    function remark(id) {
      markNode(id, cache.get(id)?.el);
    }

    // Large pages keep a node for every object, but only those whose padded bounds meet the cull
    // window are in the scene, so the browser lays out a few hundred nodes instead of thousands. A
    // node is detached rather than hidden: Chromium still visits hidden SVG children whenever the
    // drawing's transform changes. A detached node is kept and put back as it was.
    const cull = { on: false, window: null };
    // The ids of the cached nodes in paint order, as the last render placed them.
    let sceneOrder = [];
    function setCulling(on) {
      cull.on = on;
      if (!on) cull.window = null;
      // A large page keeps the canvas on its own compositor layer, so a zoom can scale it as a picture.
      host.toggleAttribute("data-culling", on);
    }
    function extentOf(page, scope, id, object) {
      try {
        let bounds;
        if (m.isConnector(object)) {
          const points = m.connectorGeometry(page, id)?.points ?? [];
          const xs = points.map((point) => point.x);
          const ys = points.map((point) => point.y);
          bounds = points.length ? [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] : null;
          const label = bounds && object.text ? labelBox(page, id) : null;
          if (label) bounds = m.unionBounds([bounds, [label.x, label.y, label.x + label.width, label.y + label.height]]);
        } else {
          bounds = m.objectBounds(scope.objects, id);
        }
        return bounds ? [bounds[0] - CULL_PAD, bounds[1] - CULL_PAD, bounds[2] + CULL_PAD, bounds[3] + CULL_PAD] : null;
      } catch {
        return null;
      }
    }
    function layoutExtent(scope, id, object) {
      if (m.isNode(object)) {
        const bounds = m.nodeBounds(object);
        return [bounds[0] - CULL_PAD, bounds[1] - CULL_PAD, bounds[2] + CULL_PAD, bounds[3] + CULL_PAD];
      }
      if (m.isConnector(object)) {
        const points = [...(object.bends ?? []), ...[object.from, object.to].flatMap((end) => {
          if (typeof end[0] !== "string") return [end];
          const target = scope.objects[end[0]];
          if (!m.isNode(target)) return [];
          const [left, top, right, bottom] = m.nodeBounds(target);
          return [[left, top], [right, bottom]];
        })];
        const bounds = points.length ? m.pointsBounds(points) : null;
        return bounds && [bounds[0] - CULL_PAD, bounds[1] - CULL_PAD, bounds[2] + CULL_PAD, bounds[3] + CULL_PAD];
      }
      return extentOf(scope, scope, id, object);
    }
    function paintEntry(entry) {
      entry.culled = Boolean(cull.window && entry.extent) && !m.canvasOverlaps(entry.extent, cull.window.bounds);
    }
    // Puts the cached node of `entry` in the scene at `cursor`, or takes it out when it is culled, and
    // returns the scene child the next node belongs before.
    function placeEntry(entry, cursor) {
      if (entry.culled) {
        if (entry.el.parentNode !== scene) return cursor;
        const next = cursor === entry.el ? cursor.nextSibling : cursor;
        entry.el.remove();
        return next;
      }
      if (cursor === entry.el) return cursor.nextSibling;
      scene.insertBefore(entry.el, cursor);
      return cursor;
    }
    // A zoom burst paints little beyond the view, so each layout it forces stays proportional to what
    // is on screen; the wider window that keeps pans cheap returns when the zoom rests.
    function updateCull(tight = false) {
      let next = null;
      if (cull.on && size.width > 0 && size.height > 0) {
        const previous = cull.window?.tight && !tight ? null : cull.window;
        next = m.canvasCullWindow(view, size.width, size.height, previous, tight ? BURST_CULL : undefined);
        if (tight && next !== previous) next.tight = true;
      }
      if (next === cull.window) return;
      cull.window = next;
      let changed = false;
      for (const entry of cache.values()) {
        const was = entry.culled;
        paintEntry(entry);
        changed ||= was !== entry.culled;
        if (entry.deferred && !entry.culled) {
          scenePage = null;
          schedule("scene");
        }
      }
      if (!changed) return;
      let cursor = scene.firstChild;
      for (const id of sceneOrder) {
        const entry = cache.get(id);
        if (entry) cursor = placeEntry(entry, cursor);
      }
    }

    function renderScene() {
      const page = state.preview ?? state.page;
      const paint = renderTheme();
      const version = state.document?.version ?? 2;
      if (paint !== sceneTheme || version !== sceneVersion) {
        cache.clear();
        scene.replaceChildren();
        sceneTheme = paint;
        sceneVersion = version;
        scenePage = null;
      }
      updateEmptyHint();
      if (!page) {
        cache.clear();
        scene.replaceChildren();
        scenePage = null;
        setCulling(false);
        return;
      }
      if (page === scenePage) return;
      scenePage = page;
      const preview = Boolean(state.preview);
      const scope = m.visibleDiagramPage(page);
      if ((scope.order.length >= CULL_MIN_OBJECTS) !== cull.on) {
        setCulling(!cull.on);
        updateCull();
      }
      if (cull.on) updateCull();
      const renderContext = { theme: paint, interactive: true, version, previous: labelHints };
      const seen = new Set();
      const order = [];
      const nextHints = new Map();
      const fallen = preview ? null : new Set();
      let cursor = scene.firstChild;
      for (const id of m.containerPaintOrder(scope)) {
        const object = scope.objects[id];
        if (!object || object.kind === "group") continue;
        let entry = cache.get(id);
        const locked = m.lockedObject(page, id);
        let fresh = !entry || entry.deferred || entry.locked !== locked || (entry.object !== object && (preview || !sameContent(entry, object)));
        let deps = null;
        let key = null;
        const lightweight = cull.on && cull.window && (layoutSession || !entry || entry.deferred);
        const extent = lightweight ? layoutExtent(scope, id, object) : null;
        const outside = lightweight && extent && !m.canvasOverlaps(extent, cull.window.bounds);
        if (outside && fresh) {
          if (!entry) {
            entry = { el: svgNode("g"), culled: true };
            cache.set(id, entry);
          }
          Object.assign(entry, { object, locked, extent, culled: true, deferred: true, key: null, deps: null });
          if (cursor === entry.el) cursor = cursor.nextSibling;
          if (entry.el.parentNode === scene) entry.el.remove();
          seen.add(id);
          order.push(id);
          continue;
        }
        if (m.isConnector(object)) {
          deps = [endObject(scope, object.from), endObject(scope, object.to)];
          if (preview) {
            fresh ||= deps[0] !== entry.deps[0] || deps[1] !== entry.deps[1];
            if (object.text) key = connectorKey(page, id);
          } else {
            key = connectorKey(page, id);
            if (key.endsWith("|1")) fallen.add(id);
          }
          if (key !== null) fresh ||= key !== entry.key;
          if (object.text) {
            const box = labelBox(page, id);
            if (box) nextHints.set(id, box);
          }
        }
        if (fresh) {
          let record = null;
          try {
            record = m.renderObject(page, id, renderContext);
          } catch {
            record = null;
          }
          if (!record) {
            if (entry) {
              if (cursor === entry.el) cursor = cursor.nextSibling;
              entry.el.remove();
              cache.delete(id);
            }
            continue;
          }
          const node = recordNode(record);
          markNode(id, node);
          if (entry) {
            if (cursor === entry.el) cursor = cursor.nextSibling;
            entry.el.remove();
          }
          entry = { object, locked, deps, key, el: node, extent: extent ?? extentOf(page, scope, id, object), culled: false, deferred: false };
          cache.set(id, entry);
          paintEntry(entry);
        } else if (deps) {
          entry.deps = deps;
          if (key !== null) entry.key = key;
          entry.deferred = false;
        }
        seen.add(id);
        order.push(id);
        cursor = placeEntry(entry, cursor);
      }
      sceneOrder = order;
      while (cursor) {
        const next = cursor.nextSibling;
        cursor.remove();
        cursor = next;
      }
      if (cache.size !== seen.size) {
        for (const id of cache.keys()) if (!seen.has(id)) cache.delete(id);
      }
      labelHints = nextHints;
      if (fallen) noteFallbacks(fallen);
    }

    // Says so when an edit leaves a connector unable to route around the shapes in its way, so the
    // drawn path through its pinned points is not mistaken for an obstacle route. Opening a diagram
    // or switching page only records the current state.
    function noteFallbacks(fallen) {
      const scope = `${state.document?.id ?? ""}\u0000${state.pageId ?? ""}`;
      const fresh = fallbacks.scope === scope && [...fallen].some((id) => !fallbacks.ids.has(id));
      fallbacks.scope = scope;
      fallbacks.ids = fallen;
      if (fresh && !membershipAnnouncement) announce("This line may cross a shape.");
    }

    function hasContent(page) {
      return Boolean(page) && m.visibleDiagramPage(page).order.length > 0;
    }
    function fitEmptyHint() {
      if (emptyHint.hidden || !starters.length) return;
      const hostBox = host.getBoundingClientRect();
      if (!hostBox.width || !hostBox.height) return;
      emptyStarts.hidden = false;
      const dockBox = dock?.getBoundingClientRect();
      const pagesBox = doc.getElementById("studioPages")?.getBoundingClientRect();
      const top = dockBox?.height ? dockBox.bottom - hostBox.top + 8 : 8;
      const bottom = pagesBox?.height ? pagesBox.top - hostBox.top - 8 : hostBox.height - 8;
      const available = bottom - top;
      const title = emptyHint.querySelector(".studio-empty-hint-title").getBoundingClientRect().height;
      const grid = root.getComputedStyle(emptyStarts);
      const columns = grid.gridTemplateColumns.split(" ").filter(Boolean).length || 1;
      const rowHeight = Math.max(...starters.slice(0, columns).map((button) => button.getBoundingClientRect().height));
      const rowGap = Number.parseFloat(grid.rowGap) || 0;
      const hintGap = Number.parseFloat(root.getComputedStyle(emptyHint).rowGap) || 0;
      if (!rowHeight) return;
      const rows = Math.max(0, Math.min(Math.ceil(starters.length / columns),
        Math.floor((available - title - hintGap + rowGap) / (rowHeight + rowGap))));
      const visible = rows * columns;
      for (const [index, button] of starters.entries()) {
        button.hidden = index >= columns && index >= visible;
      }
      emptyStarts.hidden = visible === 0;
      emptyHint.style.visibility = available < title ? "hidden" : "";
      const active = starters.indexOf(doc.activeElement);
      if (active >= 0 && active >= visible) (visible ? starters[0] : svg).focus({ preventScroll: true });
    }
    function updateEmptyHint() {
      const show = Boolean(state.document) && !hasContent(state.preview ?? state.page) && !drawing() && !ghostRef;
      if (show) paintStarters();
      if (emptyHint.hidden !== !show) emptyHint.hidden = !show;
      if (show) fitEmptyHint();
    }

    // ---- Viewport -------------------------------------------------------------

    // Changing the scale of the drawing's SVG transform lays out every painted label again, which
    // takes tens of milliseconds on a page of thousands of objects. While a wheel or pinch zoom runs
    // on a large page, the drawing keeps the transform it was laid out at (`sceneView`) and the canvas
    // element is scaled as a picture on the compositor instead, with the overlay scaled back so
    // handles stay sharp. The drawing is laid out at the new zoom when the zoom rests, when the view
    // reaches past what is painted, or when the picture would look soft.
    let sceneView = null;
    const zoomBurst = { active: false, timer: 0, lens: null };
    // Read-only counters exposed as `canvasApi.stats`: how often a view change laid the drawing out
    // again and how many nodes those layouts covered, how many frames scaled it as a picture instead,
    // and how many zoom gestures came to rest.
    const stats = { layouts: 0, layoutNodes: 0, scaledFrames: 0, zoomSettles: 0 };
    function endZoomBurst() {
      if (zoomBurst.timer) root.clearTimeout(zoomBurst.timer);
      zoomBurst.timer = 0;
      zoomBurst.active = false;
    }
    function burstView(next) {
      if (!cull.on) {
        commitView(next);
        return;
      }
      if (zoomBurst.timer) root.clearTimeout(zoomBurst.timer);
      zoomBurst.timer = root.setTimeout(() => {
        zoomBurst.timer = 0;
        zoomBurst.active = false;
        stats.zoomSettles += 1;
        schedule("view");
      }, ZOOM_SETTLE_MS);
      commitView(next, { burst: true });
      zoomBurst.active = true;
    }
    // The nodes a layout at the current view would put in the scene while a zoom runs: what a sharp
    // layout of the zoom would cost now.
    function burstNodes() {
      const bounds = m.canvasCullWindow(view, size.width, size.height, null, BURST_CULL).bounds;
      let nodes = 0;
      for (const entry of cache.values()) if (!entry.extent || m.canvasOverlaps(entry.extent, bounds)) nodes += 1;
      return nodes;
    }
    function setLens(lens) {
      if (!lens) {
        if (!zoomBurst.lens) return;
        zoomBurst.lens = null;
        svg.style.removeProperty("transform");
        overlay.removeAttribute("transform");
        guideLayer.removeAttribute("transform");
        host.removeAttribute("data-zooming");
        return;
      }
      zoomBurst.lens = lens;
      const { scale, x, y } = lens;
      svg.style.transform = `matrix(${scale}, 0, 0, ${scale}, ${round(x)}, ${round(y)})`;
      const back = `matrix(${1 / scale} 0 0 ${1 / scale} ${round(-x) / scale} ${round(-y) / scale})`;
      overlay.setAttribute("transform", back);
      guideLayer.setAttribute("transform", back);
      host.setAttribute("data-zooming", "");
    }

    function applyView() {
      const z = view.zoom;
      let lens = null;
      if (zoomBurst.active && sceneView && cull.window) {
        const range = { max: m.canvasLensMax(burstNodes()) };
        lens = m.canvasLens(sceneView, view, size.width, size.height, cull.window.bounds, range);
        // Zooming out shows world the drawing has no nodes for yet: put them in at the drawing's
        // current scale, which lays out only the new nodes, and keep scaling the picture.
        if (!lens && m.canvasLens(sceneView, view, size.width, size.height, null, range)) {
          updateCull(true);
          if (cull.window) lens = m.canvasLens(sceneView, view, size.width, size.height, cull.window.bounds, range);
        }
      }
      setLens(lens);
      if (lens) {
        stats.scaledFrames += 1;
      } else {
        const transform = `translate(${round(-view.x * z)} ${round(-view.y * z)}) scale(${z})`;
        scene.setAttribute("transform", transform);
        ghost.setAttribute("transform", transform);
        sceneView = view;
        updateCull(zoomBurst.active);
        stats.layouts += 1;
        stats.layoutNodes += scene.childElementCount;
      }
      const settings = state.settings ?? {};
      const grid = m.canvasGrid(view, settings.gridSize ?? 20);
      // Plain background properties rather than inherited custom properties: changing a custom
      // property on the host restyles every node of the drawing on each pan and zoom frame.
      setData(host, "grid", settings.grid === false ? "off" : "on");
      host.style.backgroundSize = `${round(grid.spacing)}px ${round(grid.spacing)}px`;
      host.style.backgroundPosition = `${round(grid.offset[0] - grid.spacing / 2)}px ${round(grid.offset[1] - grid.spacing / 2)}px`;
      if (host.style.getPropertyValue("--studio-grid-dot") !== `${grid.radius}px`) host.style.setProperty("--studio-grid-dot", `${grid.radius}px`);
      setData(host, "zoom", String(Math.round(z * 100)));
      dirty.overlay = true;
      if (editing) positionEditor();
    }

    function measureHost() {
      size = { width: host.clientWidth, height: host.clientHeight };
      return size;
    }
    // The canvas fills its host, whose box stays put while a zoom scales the canvas as a picture.
    function clientRect() {
      return (zoomBurst.lens ? host : svg).getBoundingClientRect();
    }
    function localPoint(clientX, clientY) {
      const box = clientRect();
      return [clientX - box.left, clientY - box.top];
    }
    function toWorld(local) {
      return m.canvasToWorld(view, local);
    }
    function toScreen(world) {
      return m.canvasToScreen(view, world);
    }
    function clientToWorld(clientX, clientY) {
      return toWorld(localPoint(clientX, clientY));
    }
    function worldToClient(x, y) {
      const box = clientRect();
      const [sx, sy] = toScreen([x, y]);
      return [sx + box.left, sy + box.top];
    }

    let animation = null;
    function stopAnimation() {
      if (animation) {
        root.cancelAnimationFrame(animation.id);
        animation = null;
        delete host.dataset.viewAnimating;
      }
    }
    // A diagram opening before the canvas has a size is fitted once it has one.
    let pendingFit = false;
    // The view fitted on opening; while it is untouched, layout changes (panels appearing) fit again.
    let settledFit = null;
    let panelWidthChange = false;
    // The reader has zoomed, panned or started working, so the opening fit stops following the layout.
    function releaseOpeningFit() {
      pendingFit = false;
      settledFit = null;
    }
    // Where the view is heading: the end of a running animation, so a zoom key pressed mid-way
    // steps from the view the reader is about to see rather than a passing frame.
    function viewBase() {
      return animation?.target ?? view;
    }
    // Every view change goes through the store so the view is remembered per file. Only the opening
    // fit passes `opening`; any other change means the reader has taken the view.
    function setView(next, { animate = false, opening = false } = {}) {
      const target = m.canvasNormalView(next);
      if (!opening) releaseOpeningFit();
      stopAnimation();
      if (animate && !reducedMotion() && size.width > 0 && !m.canvasSameView(target, view)) {
        const from = view;
        const started = root.performance?.now?.() ?? Date.now();
        const step = (now) => {
          const t = Math.min(1, (now - started) / VIEW_ANIMATION_MS);
          const current = t >= 1 ? target : m.canvasLerpView(from, target, m.canvasEase(t), size.width, size.height);
          commitView(current);
          if (t < 1 && animation) animation.id = root.requestAnimationFrame(step);
          else {
            animation = null;
            delete host.dataset.viewAnimating;
          }
        };
        animation = { id: root.requestAnimationFrame(step), target };
        host.dataset.viewAnimating = "true";
        return target;
      }
      commitView(target);
      return target;
    }
    function commitView(next, { burst = false } = {}) {
      if (!burst) endZoomBurst();
      view = m.canvasNormalView(next);
      if (typeof store.setView === "function") store.setView(view);
      schedule("view");
      schedule("minimap");
    }

    function fitBounds(bounds, options) {
      measureHost();
      return m.canvasFitView(bounds, size.width, size.height, { padding: size.width <= 560 ? 20 : 64, maxZoom: 1.35, ...options });
    }
    // Page bounds widened to every drawn connector label, which can wrap or sit off its path.
    function pageBounds() {
      const page = state.page;
      if (!page) return null;
      try {
        let bounds = m.pageBounds(page);
        if (!bounds) return null;
        for (const id of m.visibleDiagramPage(page).order) {
          const box = page.objects[id]?.text && m.isConnector(page.objects[id]) ? labelBox(page, id) : null;
          if (box) bounds = m.unionBounds([bounds, [box.x, box.y, box.x + box.width, box.y + box.height]]);
        }
        return bounds;
      } catch {
        return null;
      }
    }
    function fit({ animate = true } = {}) {
      return setView(fitBounds(pageBounds()), { animate });
    }
    function fitSelection({ animate = true } = {}) {
      const ids = state.selection ?? [];
      let bounds = ids.length && state.page ? m.boundsOf(state.page, ids) : null;
      if (!bounds) return fit({ animate });
      for (const id of ids) {
        const box = m.isConnector(state.page.objects[id]) && state.page.objects[id].text ? labelBox(state.page, id) : null;
        if (box) bounds = m.unionBounds([bounds, [box.x, box.y, box.x + box.width, box.y + box.height]]);
      }
      return setView(fitBounds(bounds, { padding: 96, maxZoom: 2 }), { animate });
    }
    function zoomTo(zoom, anchor) {
      measureHost();
      const point = anchor ?? [size.width / 2, size.height / 2];
      return setView(m.canvasZoomAt(viewBase(), zoom, point));
    }
    function zoomStep(direction, anchor) {
      const next = zoomTo(m.canvasStepZoom(viewBase().zoom, direction), anchor);
      announce(`Zoom ${m.canvasZoomPercent(next.zoom)}.`);
      return next;
    }

    // ---- Find ----------------------------------------------------------------

    function findCount() {
      const next = m.diagramFindCount(find.index, find.matches.length, find.capped);
      if (find.open || find.count.textContent !== next) find.count.textContent = next;
      findPrevious.disabled = !find.matches.length;
      findNext.disabled = !find.matches.length;
    }

    function findMarkData() {
      const page = state.page;
      if (!find.open || !page || !find.matches.length) return null;
      if (find.mark?.page === page && find.mark.matches === find.matches) return find.mark;
      const paths = [];
      let count = 0;
      for (const match of find.matches) {
        if (match.pageId !== state.pageId) continue;
        const object = page.objects[match.id];
        if (!object) continue;
        if (m.isConnector(object)) {
          const geometry = geometryOf(page, match.id);
          if (!geometry) continue;
          paths.push(geometry.path);
        } else {
          const bounds = m.boundsOf(page, [match.id]);
          if (!bounds) continue;
          const [left, top, right, bottom] = [bounds[0] - 4, bounds[1] - 4, bounds[2] + 4, bounds[3] + 4];
          const radius = Math.min(5, (right - left) / 2, (bottom - top) / 2);
          paths.push(`M${round(left + radius)} ${round(top)}H${round(right - radius)}Q${round(right)} ${round(top)} ${round(right)} ${round(top + radius)}V${round(bottom - radius)}Q${round(right)} ${round(bottom)} ${round(right - radius)} ${round(bottom)}H${round(left + radius)}Q${round(left)} ${round(bottom)} ${round(left)} ${round(bottom - radius)}V${round(top + radius)}Q${round(left)} ${round(top)} ${round(left + radius)} ${round(top)}Z`);
        }
        count += 1;
      }
      find.mark = { page, matches: find.matches, d: paths.join(" "), count };
      return find.mark;
    }

    function findBounds(id) {
      const page = state.page;
      let bounds = page && m.boundsOf(page, [id]);
      const object = page?.objects[id];
      if (bounds && object?.text && m.isConnector(object)) {
        const box = labelBox(page, id);
        if (box) bounds = m.unionBounds([bounds, [box.x, box.y, box.x + box.width, box.y + box.height]]);
      }
      return bounds;
    }

    function revealFind(id) {
      const bounds = findBounds(id);
      if (!bounds) return;
      measureHost();
      if (!(size.width > 0 && size.height > 0)) return;
      const [left, top, right, bottom] = m.canvasVisibleBounds(view, size.width, size.height, -32);
      if (bounds[0] >= left && bounds[1] >= top && bounds[2] <= right && bounds[3] <= bottom) return;
      if ((bounds[2] - bounds[0]) * view.zoom > size.width - 64 || (bounds[3] - bounds[1]) * view.zoom > size.height - 64) {
        setView(fitBounds(bounds, { padding: 64, maxZoom: view.zoom }), { animate: true });
        return;
      }
      const cx = (bounds[0] + bounds[2]) / 2;
      const cy = (bounds[1] + bounds[3]) / 2;
      const dx = (view.x + size.width / 2 / view.zoom - cx) * view.zoom;
      const dy = (view.y + size.height / 2 / view.zoom - cy) * view.zoom;
      setView(m.canvasPan(view, dx, dy), { animate: true });
    }

    function selectFind({ reveal = true } = {}) {
      const match = find.matches[find.index];
      if (!match) return;
      find.navigating = true;
      try {
        if (state.pageId !== match.pageId && store.switchPage(match.pageId)?.ok === false) return;
        const selected = state.selection?.[0];
        const root = m.selectionRoot(state.page, match.id);
        if (selected !== root || state.selection.length !== 1) store.setSelection([match.id]);
      } finally {
        find.navigating = false;
      }
      if (reveal) revealFind(match.id);
    }

    function refreshFind({ keep = true, select = true, currentOnly = false } = {}) {
      find.timer = 0;
      const previous = find.matches[find.index];
      const result = m.diagramFindMatches(state.document, find.query, {
        pageId: state.pageId, scope: find.scope.value, matchCase: find.case.checked,
      });
      find.matches = result.matches;
      find.capped = result.capped;
      find.mark = null;
      let index = -1;
      if (keep && previous) index = m.diagramFindIndex(find.matches, previous.pageId, previous.id);
      if (index < 0 && state.selection?.length === 1) {
        index = find.matches.findIndex(match => match.pageId === state.pageId && m.selectionRoot(state.page, match.id) === state.selection[0]);
      }
      if (index < 0 && find.matches.length) index = currentOnly ? find.matches.findIndex(match => match.pageId === state.pageId) : 0;
      find.index = index;
      findCount();
      schedule("ghost");
      if (select) selectFind();
      return true;
    }

    function scheduleFind() {
      if (find.timer) root.clearTimeout(find.timer);
      const revision = ++find.revision;
      find.timer = root.setTimeout(() => {
        if (revision !== find.revision || !find.open || destroyed) return;
        refreshFind();
      }, m.diagramFindDebounce);
    }

    function flushFind() {
      if (!find.timer) return false;
      root.clearTimeout(find.timer);
      find.timer = 0;
      refreshFind();
      return true;
    }

    function openFind() {
      if (destroyed || !state.document) return false;
      if (find.open) {
        find.input.focus({ preventScroll: true });
        find.input.select();
        return true;
      }
      if (editing) commitEditor({ focus: false });
      if (layoutSession) closeLayout(layoutSession, { restore: false });
      quick?.pop.close({ restore: false });
      contextMenu?.close({ restore: false });
      find.open = true;
      find.panel.hidden = false;
      find.input.focus({ preventScroll: true });
      find.input.select();
      refreshFind();
      return true;
    }

    function closeFind({ restore = true } = {}) {
      if (!find.open) return false;
      find.open = false;
      if (find.timer) root.clearTimeout(find.timer);
      find.timer = 0;
      find.revision += 1;
      find.panel.hidden = true;
      find.mark = null;
      schedule("ghost");
      if (restore) focusCanvas();
      return true;
    }

    function resetFind() {
      closeFind({ restore: false });
      find.input.value = "";
      find.query = "";
      find.scope.value = "all";
      find.case.checked = false;
      find.matches = [];
      find.index = -1;
      find.capped = false;
      findCount();
    }

    function moveFind(direction) {
      const pending = flushFind();
      if (pending && direction > 0) return;
      find.index = m.diagramFindStep(find.matches.length, find.index, direction);
      findCount();
      selectFind();
    }

    function onFindKey(event) {
      if (event.isComposing) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeFind();
      } else if (event.key === "Enter" && event.target.tagName !== "BUTTON" && event.target.tagName !== "SELECT") {
        event.preventDefault();
        event.stopPropagation();
        moveFind(event.shiftKey ? -1 : 1);
      }
    }

    // ---- Mini-map -------------------------------------------------------------

    function minimapPalette() {
      const style = root.getComputedStyle(host);
      const value = (key, fallback) => style.getPropertyValue(`--studio-minimap-${key}`).trim() || fallback;
      return {
        paper: value("paper", "#f7f8f6"), page: value("page", "#87939b"), object: value("object", "#637887"),
        line: value("line", "#536a7b"), view: value("view", "#1f6feb"),
      };
    }

    function minimapBitmap(geometry, projection, palette) {
      const canvas = doc.createElement("canvas");
      canvas.width = MINIMAP_WIDTH;
      canvas.height = MINIMAP_HEIGHT;
      const context = canvas.getContext?.("2d");
      if (!context) return null;
      context.fillStyle = palette.paper;
      context.fillRect(0, 0, canvas.width, canvas.height);
      if (!geometry.empty) {
        context.strokeStyle = palette.page;
        context.lineWidth = 1;
        context.strokeRect(projection.x, projection.y, (geometry.bounds[2] - geometry.bounds[0]) * projection.scale, (geometry.bounds[3] - geometry.bounds[1]) * projection.scale);
      }
      context.fillStyle = palette.object;
      for (const rectangle of geometry.rectangles) {
        const [x, y, width, height] = m.diagramMinimapRect(projection, rectangle.bounds);
        context.fillRect(x, y, Math.max(1, width), Math.max(1, height));
      }
      context.strokeStyle = palette.line;
      context.lineWidth = 1;
      context.beginPath();
      for (const line of geometry.lines) {
        line.points.forEach(([x, y], index) => {
          const px = projection.x + (x - geometry.bounds[0]) * projection.scale;
          const py = projection.y + (y - geometry.bounds[1]) * projection.scale;
          if (index) context.lineTo(px, py);
          else context.moveTo(px, py);
        });
      }
      context.stroke();
      return canvas;
    }

    function renderMinimap() {
      const show = Boolean(state.document && state.settings?.minimap);
      mini.panel.hidden = !show;
      if (!show || !state.page) return;
      if (!mini.context) {
        mini.unavailable.hidden = false;
        return;
      }
      mini.unavailable.hidden = true;
      const geometry = m.diagramMinimapGeometry(state.page);
      const projection = m.diagramMinimapProjection(geometry.bounds, MINIMAP_WIDTH, MINIMAP_HEIGHT);
      const themeKey = `${theme}:${forced}`;
      if (mini.paletteKey !== themeKey || !mini.colors) {
        mini.colors = minimapPalette();
        mini.paletteKey = themeKey;
      }
      const palette = mini.colors;
      const paletteKey = Object.values(palette).join("|");
      if (mini.geometry !== geometry || mini.palette !== paletteKey || !mini.bitmap) {
        mini.bitmap = minimapBitmap(geometry, projection, palette);
        mini.geometry = geometry;
        mini.palette = paletteKey;
      }
      mini.page = state.page;
      mini.projection = projection;
      setData(mini.canvas, "pageBounds", JSON.stringify(geometry.bounds));
      setData(mini.canvas, "objectCount", String(geometry.rectangles.length + geometry.lines.length));
      if (!mini.bitmap) return;
      const context = mini.context;
      context.clearRect(0, 0, MINIMAP_WIDTH, MINIMAP_HEIGHT);
      context.drawImage(mini.bitmap, 0, 0);
      if (size.width > 0 && size.height > 0) {
        const bounds = m.canvasVisibleBounds(view, size.width, size.height);
        const [x, y, width, height] = m.diagramMinimapRect(projection, bounds);
        setData(mini.canvas, "visibleBounds", JSON.stringify([x, y, width, height]));
        context.strokeStyle = palette.view;
        context.lineWidth = 2;
        const left = Math.max(1, x);
        const top = Math.max(1, y);
        const right = Math.min(MINIMAP_WIDTH - 1, x + width);
        const bottom = Math.min(MINIMAP_HEIGHT - 1, y + height);
        if (right > left && bottom > top) context.strokeRect(left, top, right - left, bottom - top);
      }
    }

    function minimapPoint(event) {
      if (!state.page) return null;
      if (mini.page !== state.page || !mini.projection) {
        const geometry = m.diagramMinimapGeometry(state.page);
        mini.projection = m.diagramMinimapProjection(geometry.bounds, MINIMAP_WIDTH, MINIMAP_HEIGHT);
        mini.page = state.page;
      }
      const box = mini.canvas.getBoundingClientRect();
      const width = mini.canvas.clientWidth;
      const height = mini.canvas.clientHeight;
      if (!(width > 0 && height > 0)) return null;
      return [(event.clientX - box.left - mini.canvas.clientLeft) * MINIMAP_WIDTH / width,
        (event.clientY - box.top - mini.canvas.clientTop) * MINIMAP_HEIGHT / height];
    }

    function toggleMinimap() {
      if (!state.document) return false;
      const hadFocus = mini.panel.contains(doc.activeElement);
      const enabled = state.settings?.minimap !== true;
      store.setSettings({ minimap: enabled });
      if (hadFocus && !enabled) focusCanvas();
      return true;
    }

    function onMinimapDown(event) {
      if (event.button !== 0 || !state.document) return;
      const point = minimapPoint(event);
      if (!point) return;
      event.preventDefault();
      event.stopPropagation();
      mini.canvas.focus({ preventScroll: true });
      measureHost();
      const target = m.diagramMinimapCenter(view, mini.projection, point, size.width, size.height);
      setView(target);
      mini.drag = { id: event.pointerId, point, view: target };
      mini.canvas.setPointerCapture?.(event.pointerId);
    }

    function onMinimapMove(event) {
      if (!mini.drag || mini.drag.id !== event.pointerId) return;
      const point = minimapPoint(event);
      if (!point) return;
      const delta = Math.hypot(point[0] - mini.drag.point[0], point[1] - mini.drag.point[1]);
      if (delta < 2) return;
      event.preventDefault();
      setView(m.diagramMinimapDrag(mini.drag.view, mini.projection, mini.drag.point, point));
    }

    function onMinimapEnd(event) {
      if (!mini.drag || mini.drag.id !== event.pointerId) return;
      if (mini.canvas.hasPointerCapture?.(event.pointerId)) mini.canvas.releasePointerCapture(event.pointerId);
      mini.drag = null;
    }

    function onMinimapKey(event) {
      if (event.isComposing) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        focusCanvas();
        return;
      }
      if (event.key.toLowerCase() === "m" && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
        event.preventDefault();
        event.stopPropagation();
        toggleMinimap();
        return;
      }
      const next = m.diagramMinimapNudge(view, event.key, event.shiftKey);
      if (next === view) return;
      event.preventDefault();
      event.stopPropagation();
      setView(next);
    }

    // ---- Overlay: hover, selection chrome, handles, guides -------------------

    let hover = null;
    const live = { marquee: null, guides: [], target: null, badge: null, chrome: true, trail: null, affordances: true, selection: null, quick: null };
    const toolbarColours = [
      ["white", "White", "#ffffff"], ["butter", "Butter", "#ffe298"], ["mint", "Mint", "#b6efd9"],
      ["sky", "Sky", "#cfe2ff"], ["peach", "Peach", "#ffd3c1"], ["lilac", "Lilac", "#ddd5ff"],
    ];
    const toolbar = dom.el("div", { id: "studioSelectionToolbar", class: "studio-selection-toolbar", role: "toolbar", "aria-label": "Selection actions", hidden: true });
    const toolbarSwatches = dom.el("div", { class: "studio-selection-colours", role: "group", "aria-label": "Quick fill" });
    const toolbarRename = dom.el("button", { type: "button", class: "studio-selection-action", "aria-label": "Rename", title: "Rename" }, dom.icon("tool-pen", { size: 16 }));
    const toolbarFormat = dom.el("button", { type: "button", class: "studio-selection-action", "aria-label": "Format", title: "Format" }, dom.icon("fmt-sliders", { size: 16 }));
    const toolbarDelete = dom.el("button", { type: "button", class: "studio-selection-action", "aria-label": "Delete", title: "Delete" }, dom.icon("canvas-delete", { size: 16 }));
    toolbar.append(toolbarSwatches, toolbarRename, toolbarFormat, toolbarDelete);
    (floating ?? host).append(toolbar);
    added.push(toolbar);
    toolbar.addEventListener("pointerdown", (event) => event.stopPropagation());
    toolbarRename.addEventListener("click", () => {
      const id = state.selection?.[0];
      if (id) beginTextEdit(id);
    });
    toolbarFormat.addEventListener("click", () => store.emit?.("toggle-inspector", { tab: "format" }));
    toolbarDelete.addEventListener("click", () => { if (state.selection?.length) store.remove(); focusCanvas(); });
    for (const [key, name, hex] of toolbarColours) {
      const button = dom.el("button", { type: "button", class: "studio-selection-colour", "aria-label": `Colour: ${name}`, title: name, dataset: { colour: key },
        onClick: () => {
          if (state.selection?.length) store.applyStyle({ fill: hex }, state.selection, { remember: false });
          focusCanvas();
        },
      });
      button.style.setProperty("--swatch", hex);
      toolbarSwatches.append(button);
    }

    function selectionToolbar(page) {
      const ids = state.selection ?? [];
      const object = ids.length === 1 ? page?.objects[ids[0]] : null;
      const frame = ids.length ? selectionFrame(page, ids) : null;
      if (!frame || gesture || editing || !live.chrome) { toolbar.hidden = true; return; }
      const objects = ids.map((id) => page.objects[id]).filter(Boolean);
      const service = Boolean(object?.shape?.startsWith("services."));
      const editable = canEdit() && !ids.some((id) => m.lockedObject(page, id));
      toolbar.hidden = false;
      toolbarSwatches.hidden = Boolean(object && (!m.isNode(object) || service || object.kind === "text"));
      toolbarRename.hidden = ids.length !== 1;
      toolbarRename.disabled = !editable;
      toolbarDelete.disabled = !editable;
      const fillable = objects.some((item) => m.isNode(item) && item.kind !== "text" && !item.shape?.startsWith("services."));
      for (const [key, , hex] of toolbarColours) {
        const button = toolbarSwatches.querySelector(`[data-colour="${key}"]`);
        const fills = objects.filter((item) => m.isNode(item) && item.kind !== "text" && !item.shape?.startsWith("services."))
          .map((item) => (item.style?.fill ?? "#ffffff").toLowerCase());
        button.setAttribute("aria-pressed", String(Boolean(fills.length) && fills.every((fill) => fill === hex)));
        button.disabled = !editable || !fillable;
      }
      const box = m.canvasSelectionHandles(m.canvasScreenFrame(view, frame.box, frame.rotation), { resize: false, rotate: false });
      const width = toolbar.offsetWidth || 150;
      const height = toolbar.offsetHeight || 32;
      const x = (Math.min(...box.corners.map(point => point[0])) + Math.max(...box.corners.map(point => point[0]))) / 2;
      const y = Math.min(...box.corners.map(point => point[1]));
      const bottom = Math.max(...box.corners.map(point => point[1]));
      toolbar.style.left = `${Math.max(width / 2 + 8, Math.min(size.width - width / 2 - 8, x))}px`;
      const above = y - (service ? 74 : 84);
      toolbar.style.top = `${above >= height + 8 ? above : Math.min(size.height - 8, bottom + height + 12)}px`;
    }

    function canEdit() {
      return Boolean(state.document) && !state.file?.readOnly;
    }
    function selectionSet() {
      return new Set(state.selection ?? []);
    }
    const toPoint = (point) => (Array.isArray(point) ? point : [point.x, point.y]);
    function screenPoints(list) {
      return points(list.map((point) => toScreen(toPoint(point))));
    }
    function sceneTransform() {
      return `translate(${round(-view.x * view.zoom)} ${round(-view.y * view.zoom)}) scale(${view.zoom})`;
    }
    function geometryOf(page, id) {
      try {
        return m.connectorGeometry(page, id);
      } catch {
        return null;
      }
    }
    function screenBoundsRect([left, top, right, bottom], className) {
      const [l, t] = toScreen([left, top]);
      const [r, b] = toScreen([right, bottom]);
      return svgNode("rect", { class: className, x: round(l), y: round(t), width: round(r - l), height: round(b - t), rx: 3 });
    }
    function objectShape(page, id, className) {
      const object = page.objects[id];
      if (!object) return null;
      if (m.containerOf(object)) return objectShape(page, m.containerFrame(page, id), className);
      if (m.isNode(object)) return svgNode("polygon", { class: className, points: screenPoints(m.nodeOutline(object)) });
      if (m.isConnector(object)) {
        const geometry = geometryOf(page, id);
        return geometry
          ? svgNode("path", { class: className, d: geometry.path, transform: sceneTransform(), "vector-effect": "non-scaling-stroke" })
          : null;
      }
      const bounds = m.boundsOf(page, [id]);
      return bounds ? screenBoundsRect(bounds, `${className} is-bounds`) : null;
    }

    function hitArea(shape, attrs) {
      return svgNode(shape, { class: "studio-hit", ...attrs });
    }
    function handleGroup(attrs, children) {
      return svgNode("g", { class: "studio-handle", ...attrs }, children);
    }

    function badgeNode({ text, x, y }) {
      const width = Math.max(30, (measureText(text, { fontSize: 11, fontFamily: "sans", fontWeight: "bold" }) || text.length * 6.5) + 16);
      const label = svgNode("text", { class: "studio-badge-text", x: 0, y: 0.5, "text-anchor": "middle", "dominant-baseline": "central" });
      label.textContent = text;
      return svgNode("g", { class: "studio-badge", transform: `translate(${round(x)} ${round(y)})` }, [
        svgNode("rect", { class: "studio-badge-bg", x: round(-width / 2), y: -10, width: round(width), height: 20, rx: 10 }),
        label,
      ]);
    }

    function lockBadge(x, y) {
      const icon = dom.icon("tool-lock", { size: 12, className: "studio-lock-icon" });
      icon.setAttribute("x", "-6");
      icon.setAttribute("y", "-6");
      return svgNode("g", { class: "studio-lock-badge", transform: `translate(${round(x)} ${round(y)})` }, [
        svgNode("circle", { class: "studio-lock-bg", r: 11 }), icon,
      ]);
    }

    function selectionFrame(page, ids) {
      try {
        return m.canvasSelectionFrame(page, ids);
      } catch {
        return null;
      }
    }

    function selectionChrome(page) {
      const ids = (live.selection ?? state.selection ?? []).filter((id) => page.objects[id]);
      if (!ids.length) return [];
      const frame = selectionFrame(page, ids);
      if (!frame) return [];
      const out = [];
      const locked = ids.some((id) => m.lockedObject(page, id));
      const editable = canEdit() && !locked;
      const handlesOn = live.chrome && !editing;
      if (frame.connector) {
        out.push(objectShape(page, ids[0], "studio-sel-connector"));
        if (handlesOn) out.push(...connectorHandles(page, ids[0], editable));
        if (locked) {
          const [l, t] = toScreen(frame.box);
          out.push(lockBadge(l + frame.box[2] * view.zoom + 4, t - 4));
        }
        return out;
      }
      const single = ids.length === 1 ? page.objects[ids[0]] : null;
      const group = single?.kind === "group";
      if (ids.length > 1) {
        ids.slice(0, MAX_OUTLINES).forEach((id) => out.push(objectShape(page, id, "studio-sel-item")));
      }
      const screen = m.canvasScreenFrame(view, frame.box, frame.rotation);
      const resizable = editable && (Boolean(single && m.isNode(single)) || ids.length > 1 || group);
      const rotatable = resizable && (state.document?.version ?? 2) >= 2;
      const chrome = m.canvasSelectionHandles(screen, {
        resize: resizable && handlesOn, rotate: rotatable && handlesOn, sides: single?.kind === "text" ? "horizontal" : "auto",
      });
      const box = svgNode("polygon", { class: `studio-sel-box${group ? " is-group" : ""}${ids.length > 1 ? " is-multi" : ""}`, points: points(chrome.corners) });
      out.push(box);
      if (chrome.rotate) {
        out.push(svgNode("line", { class: "studio-rotate-stem", x1: round(chrome.rotate.stem[0]), y1: round(chrome.rotate.stem[1]), x2: round(chrome.rotate.x), y2: round(chrome.rotate.y) }));
        out.push(handleGroup({ "data-handle": "rotate", "data-testid": "studio-handle-rotate", cursor: "grab", transform: `translate(${round(chrome.rotate.x)} ${round(chrome.rotate.y)})` }, [
          hitArea("circle", { r: HIT / 2 }),
          svgNode("circle", { class: "studio-knob studio-knob--round", r: 5 }),
        ]));
      }
      for (const handle of chrome.handles) {
        out.push(handleGroup({
          "data-handle": "resize", "data-id": handle.id, "data-testid": `studio-handle-${handle.id}`, cursor: handle.cursor,
          transform: `translate(${round(handle.x)} ${round(handle.y)}) rotate(${round(screen.rotation)})`,
        }, [
          hitArea("rect", { x: -HIT / 2, y: -HIT / 2, width: HIT, height: HIT }),
          svgNode("rect", { class: "studio-knob", x: -KNOB / 2, y: -KNOB / 2, width: KNOB, height: KNOB, rx: 2 }),
        ]));
      }
      if (locked) {
        const [x, y] = chrome.corners[1];
        out.push(lockBadge(x + 2, y - 2));
      }
      return out;
    }

    function connectorPins(page, id, geometry) {
      const object = page.objects[id];
      return [[geometry.start.x, geometry.start.y], ...(object.bends ?? []).map((bend) => [bend[0], bend[1]]), [geometry.end.x, geometry.end.y]];
    }

    function connectorHandles(page, id, editable) {
      const object = page.objects[id];
      const geometry = geometryOf(page, id);
      if (!geometry || !editable) return [];
      const out = [];
      const pins = connectorPins(page, id, geometry);
      const project = (point) => {
        const position = m.nearestPathPosition(geometry, point);
        return [position.x, position.y];
      };
      const { bends, inserts } = m.canvasBendHandles(pins, project);
      for (const insert of inserts) {
        const a = toScreen(pins[insert.index]);
        const b = toScreen(pins[insert.index + 1]);
        if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 48) continue;
        const [x, y] = toScreen([insert.x, insert.y]);
        out.push(handleGroup({ "data-handle": "insert", "data-index": insert.index, "data-testid": `studio-bend-insert-${insert.index}`, cursor: "copy", transform: `translate(${round(x)} ${round(y)})` }, [
          hitArea("circle", { r: 9 }),
          svgNode("circle", { class: "studio-bend-insert", r: 3.5 }),
        ]));
      }
      for (const bend of bends) {
        const [x, y] = toScreen([bend.x, bend.y]);
        out.push(handleGroup({ "data-handle": "bend", "data-index": bend.index, "data-testid": `studio-bend-${bend.index}`, cursor: "move", transform: `translate(${round(x)} ${round(y)})` }, [
          hitArea("circle", { r: HIT / 2 }),
          svgNode("circle", { class: "studio-knob studio-knob--round studio-bend", r: 4.5 }),
        ]));
      }
      for (const key of ["from", "to"]) {
        const end = key === "from" ? geometry.start : geometry.end;
        const bound = typeof object[key]?.[0] === "string";
        const [x, y] = toScreen([end.x, end.y]);
        out.push(handleGroup({ "data-handle": "end", "data-end": key, "data-testid": `studio-handle-${key}`, cursor: "crosshair", transform: `translate(${round(x)} ${round(y)})` }, [
          hitArea("circle", { r: HIT / 2 }),
          svgNode("circle", { class: `studio-knob studio-knob--round studio-end${bound ? " is-bound" : ""}`, r: 5.5 }),
        ]));
      }
      return out;
    }

    function affordanceTarget(page) {
      if (!live.affordances || gesture || !canEdit() || editing) return null;
      const tool = state.tool ?? "select";
      if (tool !== "select") return null;
      const selection = state.selection ?? [];
      const candidates = [hover, selection.length === 1 ? selection[0] : null];
      for (const id of candidates) {
        const object = id ? page.objects[id] : null;
        if (object && m.isNode(object) && !m.lockedObject(page, id)) return id;
      }
      return null;
    }

    function affordanceChrome(page) {
      const id = affordanceTarget(page);
      if (!id) return [];
      const object = page.objects[id];
      const selected = (state.selection ?? []).length === 1 && state.selection[0] === id;
      const out = [];
      for (const side of m.canvasSides(object)) {
        const [sx, sy] = toScreen(side.point);
        const x = sx + side.normal[0] * CONNECT_GAP;
        const y = sy + side.normal[1] * (selected && side.side === "north" ? CONNECT_GAP + 30 : CONNECT_GAP);
        out.push(handleGroup({
          class: "studio-handle studio-connect", "data-handle": "connect", "data-side": side.side, "data-direction": side.direction,
          "data-node": id, "data-testid": `studio-connect-${side.side}`, cursor: "crosshair", transform: `translate(${round(x)} ${round(y)})`,
        }, [
          hitArea("circle", { r: HIT / 2 }),
          svgNode("circle", { class: "studio-connect-dot", r: 5 }),
          svgNode("path", { class: "studio-connect-plus", d: "M-3 0H3M0 -3V3" }),
        ]));
      }
      return out;
    }

    function portDots(page, id, activePort) {
      const object = page.objects[id];
      if (!object || !m.isNode(object)) return [];
      return m.nodePorts(object).map((port) => {
        const [x, y] = toScreen([port.x, port.y]);
        return svgNode("circle", { class: `studio-port${port.id === activePort ? " is-active" : ""}`, cx: round(x), cy: round(y), r: port.id === activePort ? 5 : 3.5 });
      });
    }

    function guideNodes(list) {
      const out = [];
      for (const guide of list) {
        if (guide.kind === "spacing") {
          const a = guide.axis === "x" ? toScreen([guide.from, guide.at]) : toScreen([guide.at, guide.from]);
          const b = guide.axis === "x" ? toScreen([guide.to, guide.at]) : toScreen([guide.at, guide.to]);
          const tick = guide.axis === "x" ? [0, 5] : [5, 0];
          out.push(svgNode("line", { class: "studio-guide is-spacing", x1: round(a[0]), y1: round(a[1]), x2: round(b[0]), y2: round(b[1]) }));
          for (const [x, y] of [a, b]) {
            out.push(svgNode("line", { class: "studio-guide is-spacing", x1: round(x - tick[0]), y1: round(y - tick[1]), x2: round(x + tick[0]), y2: round(y + tick[1]) }));
          }
          const distance = Math.round(Math.abs(guide.to - guide.from));
          out.push(badgeNode({ text: String(distance), x: (a[0] + b[0]) / 2 + (guide.axis === "y" ? 18 : 0), y: (a[1] + b[1]) / 2 + (guide.axis === "x" ? 14 : 0) }));
          continue;
        }
        const a = guide.axis === "x" ? toScreen([guide.at, guide.from]) : toScreen([guide.from, guide.at]);
        const b = guide.axis === "x" ? toScreen([guide.at, guide.to]) : toScreen([guide.to, guide.at]);
        out.push(svgNode("line", { class: `studio-guide is-${guide.kind}`, x1: round(a[0]), y1: round(a[1]), x2: round(b[0]), y2: round(b[1]) }));
      }
      return out;
    }

    function renderOverlay() {
      overlay.replaceChildren();
      guideLayer.replaceChildren();
      const page = state.preview ?? state.page;
      if (!page || !state.document) { toolbar.hidden = true; return; }
      const out = [];
      const selected = selectionSet();
      if (hover && live.chrome && !selected.has(hover) && page.objects[hover] && !live.target) {
        out.push(objectShape(page, hover, "studio-hover-outline"));
        if (canvasConnectorTool(state.tool) && m.isNode(page.objects[hover])) out.push(...portDots(page, hover));
      }
      out.push(...selectionChrome(page));
      out.push(...affordanceChrome(page));
      if (live.target && page.objects[live.target.id]) {
        out.push(objectShape(page, live.target.id, "studio-target-outline"));
        out.push(...portDots(page, live.target.id, live.target.port));
      }
      if (live.marquee) {
        const [x, y, width, height] = live.marquee;
        const [sx, sy] = toScreen([x, y]);
        out.push(svgNode("rect", { class: "studio-marquee", x: round(sx), y: round(sy), width: round(width * view.zoom), height: round(height * view.zoom) }));
      }
      if (live.trail?.length > 1) {
        out.push(svgNode("polyline", { class: "studio-eraser-trail", points: screenPoints(live.trail) }));
      }
      if (live.badge) out.push(badgeNode(live.badge));
      if (live.quick) out.push(...quickMarker(page, live.quick));
      overlay.append(...out.filter(Boolean));
      selectionToolbar(page);
      if (live.guides?.length) guideLayer.append(...guideNodes(live.guides));
    }

    // Where quick-create will place the shape, with a dashed lead from the shape it will connect to.
    function quickMarker(page, { point, source, port }) {
      const out = [];
      const [qx, qy] = toScreen(point);
      const object = source ? page.objects[source] : null;
      if (object && m.isNode(object)) {
        let best = null;
        for (const side of m.canvasSides(object)) {
          const distance = side.side === port ? -1 : Math.hypot(side.point[0] - point[0], side.point[1] - point[1]);
          if (!best || distance < best.distance) best = { distance, point: side.point };
        }
        const [sx, sy] = toScreen(best.point);
        out.push(svgNode("line", { class: "studio-quick-link", x1: round(sx), y1: round(sy), x2: round(qx), y2: round(qy) }));
      }
      out.push(svgNode("circle", { class: "studio-quick-anchor", cx: round(qx), cy: round(qy), r: 5 }));
      return out;
    }

    function canvasConnectorTool(tool) {
      return m.canvasConnectorTool(tool);
    }

    function setHover(id) {
      if (hover === id) return;
      hover = id;
      schedule("overlay");
    }

    // The object under a screen point, keeping a hovered shape while the pointer is on its way to one of
    // its connection handles just outside the outline.
    function updateHover(local, target) {
      const page = state.preview ?? state.page;
      if (!page || gesture || editing) return;
      if (target?.closest?.("[data-handle]")) return;
      const world = toWorld(local);
      const id = hitAt(page, world, { groups: false });
      if (!id && hover && page.objects[hover] && m.isNode(page.objects[hover])) {
        const bounds = m.nodeBounds(page.objects[hover]);
        if (m.canvasInBounds(world, bounds, HOVER_REACH / view.zoom)) return;
      }
      setHover(id);
    }

    // ---- Ghosts (library drag previews and pen strokes) ----------------------

    let ghostRef = null;
    let ghostPoint = null;
    let ghostDetails = null;
    function renderGhost() {
      ghost.replaceChildren();
      const match = findMarkData();
      if (match?.count) ghost.append(svgNode("path", {
        class: "studio-find-marks", d: match.d, fill: "none", "vector-effect": "non-scaling-stroke",
        "data-testid": "canvas-find-marks", "data-count": String(match.count),
      }));
      if (pen) {
        const style = m.studioStyleFor("ink", state.defaults ?? {}, undefined) ?? {};
        const stroke = style.stroke && style.stroke !== "currentColor" ? style.stroke : renderTheme().stroke;
        ghost.append(svgNode("polyline", {
          class: "studio-pen-stroke", points: points(m.canvasSmooth(pen.points)), fill: "none", stroke,
          "stroke-width": style.strokeWidth ?? 2, "stroke-linecap": "round", "stroke-linejoin": "round",
        }));
        return;
      }
      if (!ghostRef || !ghostPoint || !state.document || !state.page) return;
      try {
        const box = m.canvasDropBox(ghostRef, ghostPoint, { grid: snapGrid() });
        const kind = ghostRef === "text" ? "text" : "shape";
        const built = m.insertShapeEdit(state.document, state.pageId, { ref: ghostRef, box, text: ghostRef === "text" ? "Text" : undefined, style: defaultStyle(kind, ghostRef) });
        const page = m.canvasApplyOps(state.page, state.pageId, built.operations);
        const selected = built.select?.[0];
        const id = m.containerFrame(page, selected) ?? selected;
        const record = id && m.renderObject(page, id, { theme: renderTheme(), version: state.document.version });
        if (record) ghost.append(svgNode("g", { class: "studio-drop-ghost" }, [recordNode(record)]));
      } catch {
        // A shape that cannot be previewed simply shows no ghost.
      }
    }

    function snapGrid() {
      const settings = state.settings ?? {};
      return settings.snap === false ? 0 : (settings.gridSize ?? 20);
    }

    // ---- Pointer gestures -----------------------------------------------------
    //
    // A gesture is a spec `{kind, cursor, immediate, begin, drag, end, click, cancel}` driven by one
    // pointer. Non-immediate gestures only begin once the pointer passes the drag threshold; a press
    // that never gets there is a click. Document gestures preview through a store gesture, so one
    // drag is one undo step and Esc (or a lost pointer) leaves the document untouched.

    const mac = isMac();
    let gesture = null;
    let pendingMove = null;
    let pen = null;
    let editing = null;
    let layoutSession = null;
    let spaceHeld = false;
    let lastPointer = null;
    const touches = new Map();
    let pinch = null;

    function modsOf(event) {
      return { shift: Boolean(event?.shiftKey), alt: Boolean(event?.altKey), mod: Boolean(mac ? event?.metaKey : event?.ctrlKey) };
    }
    function drawing() {
      return Boolean(gesture?.started && ["draw", "text", "pen", "connect"].includes(gesture.kind));
    }
    function editBlock() {
      if (!state.document) return "closed";
      if (state.file?.readOnly) return "read-only";
      return null;
    }
    function layerBlock() {
      return editBlock() ?? (state.page ? m.studioLayerBlocker(state.page, state.activeLayer) : "closed") ?? null;
    }
    function storeGesture() {
      const reason = editBlock();
      if (reason) {
        blocked(reason);
        return null;
      }
      const sg = store.beginGesture();
      if (!sg?.open) {
        blocked("gesture");
        return null;
      }
      return sg;
    }
    function defaultStyle(kind, ref) {
      if ((state.document?.version ?? 2) < 2) return undefined;
      return m.studioStyleFor(kind, state.defaults ?? {}, undefined, state.page, ref);
    }
    function guidesOn() {
      return state.settings?.guides !== false;
    }
    function snapOptions(mods) {
      measureHost();
      const free = mods.mod;
      return {
        grid: free ? 0 : snapGrid(),
        threshold: free || !guidesOn() ? 0.0001 : 6 / view.zoom,
        guides: guidesOn() && !free,
        within: m.canvasVisibleBounds(view, size.width, size.height, 200),
      };
    }
    function snapPoint(world, mods) {
      return m.snapPoint(world, { grid: mods?.mod ? 0 : snapGrid() });
    }
    // Operations of `second` replace same-object writes of `first` in place; the rest are appended.
    function mergeOps(first, second) {
      if (!first.length) return second;
      const out = [...first];
      const index = new Map();
      out.forEach((operation, at) => {
        if (operation.op === "putObject") index.set(`${operation.page}\u0000${operation.id}`, at);
      });
      for (const operation of second) {
        const key = operation.op === "putObject" ? `${operation.page}\u0000${operation.id}` : null;
        if (key && index.has(key)) out[index.get(key)] = operation;
        else out.push(operation);
      }
      return out;
    }
    function previewOps(sg, operations) {
      sg.preview(operations?.length ? m.canvasApplyOps(state.page, state.pageId, operations) : null);
    }
    function selectedIds(page = state.page) {
      return (state.selection ?? []).filter((id) => page?.objects[id]);
    }
    function objectName(object) {
      if (!object) return "Shape";
      let type = "Shape";
      if (object.kind === "text") type = "Text";
      else if (m.isNode(object)) type = m.resolveShape?.(m.shapeRef(object))?.name ?? "Shape";
      else if (m.isConnector(object)) type = object.kind === "line" ? "Line" : "Arrow";
      else if (object.kind === "group") type = m.containerOf(object) ? "Boundary" : "Group";
      else if (object.kind === "ink") type = "Drawing";
      const text = typeof object.text === "string" ? object.text.trim().split("\n")[0].slice(0, 40) : "";
      return text ? `${type} “${text}”` : type;
    }
    function describeSelection() {
      const ids = selectedIds();
      if (!ids.length) return "Nothing selected.";
      if (ids.length > 1) return `${ids.length} shapes selected.`;
      return `${objectName(state.page.objects[ids[0]])} selected.`;
    }

    function hitAt(page, world, { groups = true, includeLocked = true } = {}) {
      if (!page) return null;
      const options = { tolerance: 6 / view.zoom, includeLocked, groups };
      try {
        if ((state.document?.version ?? 2) === 1) return m.hitTest(page, world, options) ?? null;
        return m.canvasHitTest(page, world, { ...options, labelBox }) ?? null;
      } catch {
        return null;
      }
    }
    function insideFrame(frame, world) {
      const [x, y, width, height] = frame.box;
      const center = [x + width / 2, y + height / 2];
      const [px, py] = frame.rotation ? m.rotatePoint(world, center, -frame.rotation) : world;
      return px >= x && px <= x + width && py >= y && py <= y + height;
    }

    function releaseCapture(g) {
      try {
        if (svg.hasPointerCapture?.(g.pointerId)) svg.releasePointerCapture(g.pointerId);
      } catch {
        // The pointer is already gone.
      }
      delete host.dataset.gesture;
      svg.style.removeProperty("cursor");
    }
    function resetLive() {
      Object.assign(live, { marquee: null, guides: [], target: null, badge: null, chrome: true, trail: null, affordances: true, selection: null });
      if (marks.erasing.size) {
        const ids = [...marks.erasing];
        marks.erasing.clear();
        ids.forEach(remark);
      }
      if (pen) {
        pen = null;
        schedule("ghost");
      }
      updateEmptyHint();
      schedule("overlay");
    }

    function startGesture(event, spec) {
      if (gesture) cancelGesture();
      // Drawing or dragging between two presses of a tool key ends the double-press sequence.
      lastToolKey = null;
      const local = localPoint(event.clientX, event.clientY);
      const g = {
        pointerId: event.pointerId, kind: spec.kind, spec, startLocal: local, startWorld: toWorld(local),
        startClient: [event.clientX, event.clientY], last: { local, mods: modsOf(event) },
        started: false, dead: false, sg: null, data: {},
      };
      gesture = g;
      try {
        svg.setPointerCapture(event.pointerId);
      } catch {
        // Synthetic events have no active pointer to capture.
      }
      host.dataset.gesture = spec.kind;
      if (spec.cursor) svg.style.setProperty("cursor", spec.cursor);
      if (spec.immediate) beginDrag(g);
      return g;
    }
    function beginDrag(g) {
      g.started = true;
      let ok = true;
      try {
        ok = g.spec.begin ? g.spec.begin(g) !== false : true;
      } catch (error) {
        root.console?.warn?.(error);
        ok = false;
      }
      if (!ok) {
        g.dead = true;
        g.sg?.cancel();
      }
      updateEmptyHint();
      schedule("overlay");
    }
    function driveGesture(local, mods) {
      const g = gesture;
      if (!g) return;
      g.last = { local, mods: mods ?? g.last.mods };
      if (g.dead) return;
      if (!g.started) {
        if (!m.canvasPastThreshold(g.startLocal, local)) return;
        beginDrag(g);
        if (g.dead || gesture !== g) return;
      }
      try {
        g.spec.drag?.(g, toWorld(local), g.last.mods, local);
      } catch (error) {
        root.console?.warn?.(error);
      }
    }
    function finishGesture(event) {
      const g = gesture;
      if (!g) return;
      if (pendingMove) flushMove();
      if (event) driveGesture(localPoint(event.clientX, event.clientY), modsOf(event));
      gesture = null;
      pendingMove = null;
      releaseCapture(g);
      try {
        if (g.dead) g.spec.cancel?.(g);
        else if (g.started) g.spec.end?.(g, toWorld(g.last.local), g.last.mods, g.last.local);
        else g.spec.click?.(g, g.startWorld, g.last.mods, g.startLocal);
      } catch (error) {
        root.console?.warn?.(error);
        g.sg?.cancel();
      } finally {
        if (g.sg?.open) g.sg.cancel();
        resetLive();
      }
    }
    function cancelGesture() {
      const g = gesture;
      if (!g) return false;
      gesture = null;
      pendingMove = null;
      releaseCapture(g);
      try {
        g.spec.cancel?.(g);
      } finally {
        g.sg?.cancel();
        resetLive();
      }
      return true;
    }

    function queueMove(local, target, mods) {
      pendingMove = { local, target, mods };
      requestFrame();
    }
    function flushMove() {
      const move = pendingMove;
      pendingMove = null;
      if (!move) return;
      if (gesture) driveGesture(move.local, move.mods);
      else updateHover(move.local, move.target);
    }

    // ---- Selecting, moving, resizing, rotating --------------------------------

    function pressSelect(event, world, mods) {
      const page = state.page;
      const hit = hitAt(page, world);
      const selected = selectionSet();
      if (hit) {
        const wasSelected = selected.has(hit);
        if (!wasSelected) {
          store.setSelection([hit], { additive: mods.shift });
          announce(describeSelection());
        }
        return startGesture(event, moveSpec({
          hit, toggle: mods.shift && wasSelected, narrow: !mods.shift && wasSelected && selected.size > 1,
        }));
      }
      const ids = selectedIds(page);
      const frame = ids.length && !mods.shift ? selectionFrame(page, ids) : null;
      if (frame && !frame.connector && insideFrame(frame, world)) return startGesture(event, moveSpec({ hit: null }));
      if (event.pointerType === "touch") return startPan(event);
      return startGesture(event, marqueeSpec(mods));
    }

    function marqueeSpec(mods) {
      const base = mods.shift ? selectedIds() : [];
      if (!mods.shift && state.selection?.length) store.clearSelection();
      let last = "";
      return {
        kind: "marquee", cursor: "crosshair",
        begin() {
          setHover(null);
          live.affordances = false;
        },
        drag(g, world, dragMods) {
          const rect = m.canvasRectFrom(g.startWorld, world).map(round);
          live.marquee = rect;
          let ids = [];
          try {
            ids = m.marqueeSelect(state.page, rect, dragMods.alt ? "intersect" : "contain", { includeLocked: false });
          } catch {
            ids = [];
          }
          const next = [...base, ...ids.filter((id) => !base.includes(id))];
          const key = next.join("\u0000");
          if (key !== last) {
            last = key;
            store.setSelection(next);
          }
          schedule("overlay");
        },
        end() {
          announce(describeSelection());
        },
      };
    }

    function moveSpec({ hit = null, toggle = false, narrow = false }) {
      return {
        kind: "move", cursor: "move",
        begin(g) {
          const page = state.page;
          const ids = selectedIds(page);
          if (!ids.length) return false;
          if (ids.some((id) => m.lockedObject(page, id))) {
            blocked("locked");
            return false;
          }
          const sg = storeGesture();
          if (!sg) return false;
          g.sg = sg;
          let base = state.document;
          let moving = ids;
          let duplicate = [];
          if (g.last.mods.alt) {
            try {
              const built = m.duplicateEdit(base, state.pageId, ids, [0, 0]);
              if (built.operations.length) {
                duplicate = built.operations;
                base = m.applyTransaction(base, duplicate).document;
                moving = built.select;
                live.selection = moving;
              }
            } catch {
              duplicate = [];
            }
          }
          g.data = { base, ids: moving, duplicate, page: base.pages[state.pageId], operations: [], delta: [0, 0] };
          live.chrome = false;
          live.affordances = false;
          setHover(null);
          return true;
        },
        drag(g, world, mods) {
          const { base, ids, duplicate, page } = g.data;
          let delta = [world[0] - g.startWorld[0], world[1] - g.startWorld[1]];
          const axis = mods.shift ? (Math.abs(delta[0]) >= Math.abs(delta[1]) ? "x" : "y") : null;
          if (axis) delta = m.canvasAxisLock(delta);
          let [dx, dy] = delta;
          let guides = [];
          try {
            const snapped = m.snapMove(page, ids, delta, snapOptions(mods));
            dx = snapped.dx;
            dy = snapped.dy;
            guides = snapped.guides ?? [];
          } catch {
            guides = [];
          }
          if (axis === "x") {
            dy = 0;
            guides = guides.filter((guide) => guide.axis === "x");
          } else if (axis === "y") {
            dx = 0;
            guides = guides.filter((guide) => guide.axis === "y");
          }
          dx = round(dx);
          dy = round(dy);
          let moved = [];
          if (dx || dy) {
            try {
              moved = m.moveEdit(base, state.pageId, ids, dx, dy).operations;
            } catch {
              return;
            }
          }
          g.data.delta = [dx, dy];
          g.data.operations = mergeOps(duplicate, moved);
          live.guides = guides;
          previewOps(g.sg, g.data.operations);
          schedule("overlay");
        },
        end(g) {
          const { ids, operations, delta, duplicate } = g.data;
          if (!(delta[0] || delta[1]) || !operations.length) {
            g.sg.cancel();
            return;
          }
          g.sg.commit({ operations, select: ids }, duplicate.length ? "Duplicated." : undefined, { reviewed: true });
        },
        click() {
          if (toggle && hit) {
            store.setSelection([hit], { toggle: true });
            announce(describeSelection());
          } else if (narrow && hit) {
            store.setSelection([hit]);
            announce(describeSelection());
          }
        },
      };
    }

    function textReflow(object, box) {
      const frame = m.canvasTextFrame({ ...object, box });
      if (!frame || typeof object.text !== "string" || !object.text) return box;
      const inset = (box[2] - frame.box[2]) / 2;
      try {
        const layout = m.layoutText(object.text, {
          width: frame.box[2], fontSize: frame.fontSize, fontFamily: frame.fontFamily, fontWeight: frame.fontWeight,
          fontStyle: frame.fontStyle, textAlign: frame.textAlign, verticalAlign: frame.verticalAlign, lineHeight: frame.lineHeight,
        });
        return m.canvasFitTextBox(box, layout, { inset });
      } catch {
        return box;
      }
    }

    function editableSelection(page) {
      const ids = selectedIds(page);
      if (!ids.length) return null;
      if (ids.some((id) => m.lockedObject(page, id))) {
        blocked("locked");
        return null;
      }
      return ids;
    }

    function resizeSpec(handle, cursor) {
      return {
        kind: "resize", cursor,
        begin(g) {
          const page = state.page;
          const ids = editableSelection(page);
          const frame = ids && selectionFrame(page, ids);
          if (!frame || frame.connector) return false;
          const sg = storeGesture();
          if (!sg) return false;
          g.sg = sg;
          const single = ids.length === 1 && m.isNode(page.objects[ids[0]]) ? page.objects[ids[0]] : null;
          g.data = { ids, frame, single, page, operations: [] };
          live.chrome = false;
          live.affordances = false;
          setHover(null);
          return true;
        },
        drag(g, world, mods, local) {
          const { ids, frame, single, page } = g.data;
          const delta = [world[0] - g.startWorld[0], world[1] - g.startWorld[1]];
          let box = m.resizeBox(frame.box, handle, delta, { rotation: frame.rotation, keepAspect: mods.shift, fromCenter: mods.alt, minSize: 8 });
          let guides = [];
          if (!frame.rotation && !mods.alt && !mods.mod) {
            try {
              const snapped = m.snapResize(page, ids, box, handle, { ...snapOptions(mods), keepAspect: mods.shift, minSize: 8 });
              box = snapped.box;
              guides = snapped.guides ?? [];
            } catch {
              guides = [];
            }
          }
          box = box.map(round);
          if (single?.kind === "text" && (handle === "e" || handle === "w")) box = textReflow(single, box);
          let built;
          try {
            built = single
              ? m.resizeEdit(state.document, state.pageId, ids[0], box)
              : m.resizeEdit(state.document, state.pageId, ids, box, { from: frame.box });
          } catch {
            return;
          }
          g.data.operations = built.operations;
          live.guides = guides;
          live.badge = { text: `${Math.round(box[2])} × ${Math.round(box[3])}`, x: local[0] + 36, y: local[1] + 28 };
          previewOps(g.sg, built.operations);
          schedule("overlay");
        },
        end(g) {
          if (!g.data.operations.length) {
            g.sg.cancel();
            return;
          }
          g.sg.commit({ operations: g.data.operations, select: g.data.ids }, undefined, { reviewed: true });
        },
      };
    }

    function rotateSpec() {
      return {
        kind: "rotate", cursor: "grabbing",
        begin(g) {
          if ((state.document?.version ?? 2) < 2) return false;
          const page = state.page;
          const ids = editableSelection(page);
          const frame = ids && selectionFrame(page, ids);
          if (!frame || frame.connector) return false;
          const sg = storeGesture();
          if (!sg) return false;
          g.sg = sg;
          const single = ids.length === 1 && m.isNode(page.objects[ids[0]]);
          const center = [frame.box[0] + frame.box[2] / 2, frame.box[1] + frame.box[3] / 2];
          g.data = { ids, center, single, base: single ? frame.rotation : 0, operations: [] };
          live.affordances = false;
          setHover(null);
          return true;
        },
        drag(g, world, mods, local) {
          const { ids, center, single, base } = g.data;
          const degrees = m.rotateAngle(center, g.startWorld, world, { snap: mods.shift, step: 15, base });
          let built;
          try {
            built = single
              ? m.rotateEdit(state.document, state.pageId, ids, degrees)
              : m.rotateEdit(state.document, state.pageId, ids, degrees, { relative: true });
          } catch {
            return;
          }
          g.data.operations = built.operations;
          const shown = single ? degrees : degrees > 180 ? degrees - 360 : degrees;
          live.badge = { text: `${Math.round(shown)}°`, x: local[0] + 30, y: local[1] + 26 };
          previewOps(g.sg, built.operations);
          schedule("overlay");
        },
        end(g) {
          if (!g.data.operations.length) {
            g.sg.cancel();
            return;
          }
          g.sg.commit({ operations: g.data.operations, select: g.data.ids }, "Rotated.", { reviewed: true });
        },
      };
    }

    // ---- Drawing: shapes, text, pen, eraser ----------------------------------

    function startDraw(event, ref, world, mods) {
      const reason = layerBlock();
      if (reason) {
        blocked(reason);
        return null;
      }
      const start = snapPoint(world, mods);
      const kind = ref === "text" ? "text" : "shape";
      return startGesture(event, {
        kind: "draw", cursor: "crosshair",
        begin(g) {
          const sg = storeGesture();
          if (!sg) return false;
          g.sg = sg;
          g.data = { box: null };
          live.affordances = false;
          setHover(null);
          return true;
        },
        drag(g, point, dragMods, local) {
          const box = m.canvasDrawBox(start, snapPoint(point, dragMods), { square: dragMods.shift, fromCenter: dragMods.alt, minSize: 8 });
          let built;
          try {
            built = m.insertShapeEdit(state.document, state.pageId, { ref, box, style: defaultStyle(kind, ref) });
          } catch {
            return;
          }
          g.data.box = box;
          live.badge = { text: `${Math.round(box[2])} × ${Math.round(box[3])}`, x: local[0] + 36, y: local[1] + 28 };
          previewOps(g.sg, built.operations);
          schedule("overlay");
        },
        end(g) {
          g.sg.cancel();
          const box = g.data.box;
          const tiny = !box || (box[2] * view.zoom < 8 && box[3] * view.zoom < 8);
          placeDrawn(ref, tiny ? null : box, g.startWorld);
        },
        click(g) {
          placeDrawn(ref, null, g.startWorld);
        },
      });
    }

    function placeDrawn(ref, box, world) {
      const outcome = store.insertShape(ref, { box: box ?? m.canvasDropBox(ref, world, { grid: snapGrid() }) });
      if (!outcome?.ok) return;
      const id = outcome.select?.[0];
      const keep = state.toolLocked;
      store.returnToSelect();
      if (id && !keep) beginTextEdit(id);
    }

    function pressText(event, world, mods) {
      const page = state.page;
      const hit = hitAt(page, world, { groups: false });
      const object = hit ? page.objects[hit] : null;
      if (object && m.isNode(object) && !m.lockedObject(page, hit)) {
        store.returnToSelect();
        beginTextEdit(hit);
        return null;
      }
      const reason = layerBlock();
      if (reason) {
        blocked(reason);
        return null;
      }
      const start = snapPoint(world, mods);
      return startGesture(event, {
        kind: "text", cursor: "text",
        begin() {
          setHover(null);
          live.affordances = false;
        },
        drag(g, point, dragMods) {
          g.data.rect = m.canvasRectFrom(start, snapPoint(point, dragMods)).map(round);
          live.marquee = g.data.rect;
          schedule("overlay");
        },
        end(g) {
          const rect = g.data.rect;
          beginNewText(rect && rect[2] >= 24 ? rect : null, start);
        },
        click() {
          beginNewText(null, start);
        },
      });
    }

    function startPen(event) {
      const reason = layerBlock();
      if (reason) {
        blocked(reason);
        return null;
      }
      return startGesture(event, {
        kind: "pen", cursor: "crosshair", immediate: true,
        begin(g) {
          pen = { points: [g.startWorld.map(round)] };
          setHover(null);
          live.affordances = false;
          schedule("ghost");
        },
        drag(g, world) {
          if (!pen) return;
          const last = pen.points.at(-1);
          if (Math.hypot(world[0] - last[0], world[1] - last[1]) * view.zoom < 1) return;
          pen.points.push(world.map(round));
          schedule("ghost");
        },
        end() {
          const raw = pen?.points ?? [];
          if (!raw.length) return;
          let line = m.canvasSimplify(m.canvasSmooth(raw), 0.5 / view.zoom).map((point) => point.map(round));
          if (line.length < 2) line = [line[0], [round(line[0][0] + 0.5), round(line[0][1] + 0.5)]];
          store.ink(line);
        },
      });
    }

    function startEraser(event) {
      const reason = editBlock();
      if (reason) {
        blocked(reason);
        return null;
      }
      const roots = new Set();
      function eraseAt(world) {
        const page = state.page;
        const id = hitAt(page, world, { includeLocked: false });
        if (!id || roots.has(id) || m.lockedObject(page, id)) return;
        roots.add(id);
        let leaves;
        try {
          leaves = m.expandGroups(page, [id]);
        } catch {
          leaves = new Set([id]);
        }
        for (const leaf of leaves) {
          marks.erasing.add(leaf);
          remark(leaf);
        }
      }
      return startGesture(event, {
        kind: "eraser", cursor: "crosshair", immediate: true,
        begin(g) {
          live.trail = [g.startWorld];
          live.affordances = false;
          setHover(null);
          eraseAt(g.startWorld);
        },
        drag(g, world) {
          const last = live.trail?.at(-1) ?? world;
          const steps = Math.max(1, Math.ceil(Math.hypot(world[0] - last[0], world[1] - last[1]) * view.zoom / 4));
          for (let step = 1; step <= steps; step++) {
            eraseAt([last[0] + (world[0] - last[0]) * step / steps, last[1] + (world[1] - last[1]) * step / steps]);
          }
          live.trail = [...(live.trail ?? []), world].slice(-12);
          schedule("overlay");
        },
        end() {
          if (roots.size) store.remove([...roots]);
        },
      });
    }

    // ---- Connectors -----------------------------------------------------------

    function connectorTargetAt(world, exclude = []) {
      try {
        return m.canvasConnectorTarget(state.page, world, { exclude, tolerance: 8 / view.zoom, portRadius: 14 / view.zoom });
      } catch {
        return null;
      }
    }
    function endNode(end) {
      if (typeof end === "string") return end;
      return Array.isArray(end) && typeof end[0] === "string" ? end[0] : null;
    }
    function hasPort(object, port) {
      try {
        return m.nodePorts(object).some((item) => item.id === port);
      } catch {
        return false;
      }
    }
    function tryEdit(build) {
      try {
        const built = build();
        return built?.operations?.length ? built : null;
      } catch {
        return null;
      }
    }

    function connectSpec({ fromId = null, side = null, direction = null, tool = null }) {
      const kind = tool === "line" ? "line" : "arrow";
      // A connector dragged from a side handle leaves from that side; one drawn from the body is automatic.
      const pinned = fromId && side && hasPort(state.page?.objects[fromId], side) ? [fromId, side] : null;
      const dotStyle = () => {
        const defaults = defaultStyle(kind);
        return pinned && !defaults?.routing ? { ...defaults, routing: "elbow" } : defaults;
      };
      return {
        kind: "connect", cursor: "crosshair",
        begin(g) {
          const sg = storeGesture();
          if (!sg) return false;
          g.sg = sg;
          let from = pinned ?? fromId;
          if (!from) {
            const target = g.last.mods.mod ? null : connectorTargetAt(g.startWorld);
            from = target ? target.end : snapPoint(g.startWorld, g.last.mods);
          }
          g.data = { from, source: fromId ?? endNode(from), to: null, target: null, operations: [] };
          live.affordances = false;
          live.chrome = false;
          setHover(null);
          return true;
        },
        drag(g, world, mods) {
          const style = dotStyle();
          const free = snapPoint(world, mods);
          let from = g.data.from;
          let target = mods.mod ? null : connectorTargetAt(world);
          let to = target ? target.end : free;
          // A shape joins itself only from its pinned side to a different port.
          if (target && target.id === g.data.source && !(pinned && target.port !== "auto" && target.port !== side)) {
            target = null;
            to = free;
          }
          const build = (end) => () => m.connectEdit(state.document, state.pageId, { kind, from, to: end, style });
          let built = tryEdit(build(to));
          if (!built && target) {
            target = null;
            from = g.data.from;
            to = free;
            built = tryEdit(build(to));
          }
          Object.assign(g.data, { to, target, fromEnd: from, operations: built?.operations ?? [] });
          live.target = target ? { id: target.id, port: target.port } : null;
          previewOps(g.sg, g.data.operations);
          schedule("overlay");
        },
        end(g, world, mods, local) {
          g.sg.cancel();
          const { target, to, fromEnd } = g.data;
          if (target) {
            store.connect(fromEnd, to, { kind, style: dotStyle() });
          } else if (fromId) {
            const client = [local[0] + clientRect().left, local[1] + clientRect().top];
            openQuickCreate({ clientX: client[0], clientY: client[1], connectFrom: fromId, port: pinned?.[1], at: world });
            return;
          } else if (m.canvasPastThreshold(g.startLocal, local, 8)) {
            store.connect(fromEnd, to, { kind });
          }
          if (tool) store.returnToSelect();
        },
        click() {
          if (fromId && direction) {
            const outcome = quickConnectFrom(fromId, direction, pinned?.[1]);
            const id = outcome?.ok ? outcome.select?.[0] : null;
            if (id) beginTextEdit(id);
          }
        },
      };
    }

    // The store's insert and quick-connect commands join a new shape to a bare node id (an automatic
    // side). A side the user picked is pinned on the new connector within the same undo step.
    function pinSource(built, source, port) {
      const page = state.page;
      const created = built.operations.find((operation) => operation.op === "putObject" && !page.objects[operation.id]
        && m.isConnector(operation.object) && endNode(operation.object.from) === source);
      if (!created) return built;
      const after = m.applyTransaction(state.document, built.operations).document;
      const pin = m.reconnectEdit(after, state.pageId, created.id, "from", [source, port]);
      return { ...built, operations: mergeOps(built.operations, pin.operations) };
    }

    function commitPinned(build, source, port, message) {
      let built;
      try {
        built = pinSource(build(), source, port);
      } catch (error) {
        root.console?.warn?.(error);
        return null;
      }
      return store.commit(built, message);
    }

    function quickConnectFrom(fromId, direction, port) {
      const source = state.page?.objects[fromId];
      const service = source?.shape?.startsWith("services.");
      const text = service ? source.text || m.resolveShape(source.shape)?.name : undefined;
      if (!port) return store.quickConnect(fromId, direction, { text });
      const defaults = defaultStyle("arrow");
      return commitPinned(() => m.quickConnectEdit(state.document, state.pageId, fromId, direction, {
        text, style: m.studioCloneStyle(source?.kind, source?.style, state.defaults),
        connector: { style: defaults?.routing ? defaults : { ...defaults, routing: "elbow" } },
      }), fromId, port, "Shape added and connected.");
    }

    function insertConnected(ref, placement, source, port) {
      if (!port) return store.insertShape(ref, { ...placement, connectFrom: source });
      const end = [source, port];
      const defaults = defaultStyle("arrow");
      const connector = { style: defaults?.routing ? defaults : { ...defaults, routing: "elbow" } };
      // The store command also records the shape as recently used, so prefer it once the edit builder accepts a pinned end.
      if (tryEdit(() => m.insertShapeEdit(state.document, state.pageId, { ref, ...placement, connectFrom: end, connector }))) {
        return store.insertShape(ref, { ...placement, connectFrom: end, connector });
      }
      return commitPinned(() => m.insertShapeEdit(state.document, state.pageId, {
        ref, ...placement, connectFrom: source,
        style: defaultStyle(ref === "text" ? "text" : "shape", ref), connector,
      }), source, port, "Shape added.");
    }

    function selectedConnector() {
      const ids = selectedIds();
      const object = ids.length === 1 ? state.page.objects[ids[0]] : null;
      if (!object || !m.isConnector(object)) return null;
      if (m.lockedObject(state.page, ids[0])) {
        blocked("locked");
        return null;
      }
      return ids[0];
    }

    function reconnectSpec(key) {
      return {
        kind: "reconnect", cursor: "crosshair",
        begin(g) {
          const id = selectedConnector();
          if (!id) return false;
          const sg = storeGesture();
          if (!sg) return false;
          g.sg = sg;
          g.data = { id, operations: [] };
          live.affordances = false;
          live.chrome = false;
          return true;
        },
        drag(g, world, mods) {
          const { id } = g.data;
          let target = mods.mod ? null : connectorTargetAt(world);
          const free = snapPoint(world, mods);
          let built = tryEdit(() => m.reconnectEdit(state.document, state.pageId, id, key, target ? target.end : free));
          if (!built && target) {
            target = null;
            built = tryEdit(() => m.reconnectEdit(state.document, state.pageId, id, key, free));
          }
          g.data.operations = built?.operations ?? [];
          live.target = target ? { id: target.id, port: target.port } : null;
          previewOps(g.sg, g.data.operations);
          schedule("overlay");
        },
        end(g) {
          if (!g.data.operations.length) {
            g.sg.cancel();
            return;
          }
          g.sg.commit({ operations: g.data.operations, select: [g.data.id] }, "Line updated.", { reviewed: true });
        },
      };
    }

    function bendSpec(index, insert) {
      return {
        kind: "bend", cursor: "move",
        begin(g) {
          const id = selectedConnector();
          if (!id) return false;
          const object = state.page.objects[id];
          const geometry = geometryOf(state.page, id);
          if (!geometry) return false;
          const sg = storeGesture();
          if (!sg) return false;
          g.sg = sg;
          const bends = (object.bends ?? []).map((bend) => [bend[0], bend[1]]);
          const pins = connectorPins(state.page, id, geometry);
          const neighbours = insert ? [pins[index], pins[index + 1]] : [pins[index], pins[index + 2]];
          g.data = { id, bends, routing: m.connectorRouting(object), neighbours, next: bends, operations: [] };
          live.affordances = false;
          return true;
        },
        drag(g, world, mods) {
          const { id, bends, routing, neighbours } = g.data;
          const point = snapPoint(world, mods);
          if (!mods.mod) {
            const reach = 6 / view.zoom;
            for (const pin of neighbours.filter(Boolean)) {
              if (Math.abs(point[0] - pin[0]) < reach) point[0] = round(pin[0]);
              if (Math.abs(point[1] - pin[1]) < reach) point[1] = round(pin[1]);
            }
          }
          const next = insert ? m.canvasInsertBend(bends, index, point) : m.canvasMoveBend(bends, index, point);
          const built = tryEdit(() => m.connectorRouteEdit(state.document, state.pageId, id, routing, next));
          if (!built) return;
          g.data.next = next;
          g.data.operations = built.operations;
          previewOps(g.sg, built.operations);
          schedule("overlay");
        },
        end(g) {
          const { id, routing, next } = g.data;
          const page = state.preview ?? state.page;
          const geometry = geometryOf(page, id);
          let bends = next;
          if (geometry) bends = m.canvasPruneBends([geometry.start.x, geometry.start.y], next, [geometry.end.x, geometry.end.y], 3 / view.zoom);
          const built = tryEdit(() => m.connectorRouteEdit(state.document, state.pageId, id, routing, bends));
          if (!built) {
            g.sg.cancel();
            return;
          }
          g.sg.commit({ operations: built.operations, select: [id] }, "Line updated.", { reviewed: true });
        },
      };
    }

    function removeBend(index) {
      const id = selectedConnector();
      if (!id) return;
      const object = state.page.objects[id];
      const bends = m.canvasRemoveBend((object.bends ?? []).map((bend) => [bend[0], bend[1]]), index);
      const built = tryEdit(() => m.connectorRouteEdit(state.document, state.pageId, id, m.connectorRouting(object), bends));
      if (built) store.commit({ ...built, select: [id] }, "Bend removed.");
    }

    // ---- Panning and pinching -------------------------------------------------

    function startPan(event) {
      return startGesture(event, {
        kind: "pan", cursor: "grabbing", immediate: true,
        begin(g) {
          stopAnimation();
          g.data.view = view;
          setHover(null);
        },
        drag(g, world, mods, local) {
          commitView(m.canvasPan(g.data.view, local[0] - g.startLocal[0], local[1] - g.startLocal[1]));
        },
      });
    }

    function touchPoints() {
      return [...touches.values()].slice(0, 2).map(([x, y]) => localPoint(x, y));
    }
    function startPinch() {
      cancelGesture();
      stopAnimation();
      const [a, b] = touchPoints();
      pinch = { view, a, b };
      setHover(null);
    }
    function updatePinch() {
      const [a, b] = touchPoints();
      if (!pinch || !a || !b) return;
      burstView(m.canvasPinchView(pinch.view, [pinch.a, pinch.b], [a, b]));
    }

    // ---- Pointer events -------------------------------------------------------

    function pressHandle(event, handle) {
      const kind = handle.dataset.handle;
      if (kind === "resize") return startGesture(event, resizeSpec(handle.dataset.id, handle.getAttribute("cursor")));
      if (kind === "rotate") return startGesture(event, rotateSpec());
      if (kind === "end") return startGesture(event, reconnectSpec(handle.dataset.end));
      if (kind === "bend") return startGesture(event, bendSpec(Number(handle.dataset.index), false));
      if (kind === "insert") return startGesture(event, bendSpec(Number(handle.dataset.index), true));
      if (kind === "connect") {
        return startGesture(event, connectSpec({ fromId: handle.dataset.node, side: handle.dataset.side, direction: handle.dataset.direction }));
      }
      return null;
    }

    function routePress(event) {
      const local = localPoint(event.clientX, event.clientY);
      const world = toWorld(local);
      const mods = modsOf(event);
      const tool = state.tool ?? "select";
      if (!state.page) return;
      const handle = event.target?.closest?.("[data-handle]");
      if (handle && overlay.contains(handle) && pressHandle(event, handle)) return;
      if (tool === "select") pressSelect(event, world, mods);
      else if (tool === "pen") startPen(event);
      else if (tool === "eraser") startEraser(event);
      else if (canvasConnectorTool(tool)) startGesture(event, connectSpec({ tool }));
      else if (tool === "text") pressText(event, world, mods);
      else {
        const ref = m.canvasToolRef(tool, state.toolShape);
        if (ref) startDraw(event, ref, world, mods);
        else pressSelect(event, world, mods);
      }
    }

    function onPointerDown(event) {
      if (destroyed || !state.document) return;
      releaseOpeningFit();
      lastPointer = { client: [event.clientX, event.clientY], local: localPoint(event.clientX, event.clientY) };
      if (event.button === 0 || event.button === 2) middlePan = false;
      if (event.button === 1) {
        middlePan = true;
        cancelPendingPaste();
      }
      if (event.pointerType === "touch") {
        touches.set(event.pointerId, [event.clientX, event.clientY]);
        if (touches.size === 2) {
          event.preventDefault();
          startPinch();
          return;
        }
        if (touches.size > 2) return;
      }
      if (gesture) {
        if (event.pointerId !== gesture.pointerId) return;
        cancelGesture();
      }
      if (editing) commitEditor();
      focusCanvas();
      if (event.button === 2) return;
      const panning = event.button === 1 || (event.button === 0 && (spaceHeld || state.tool === "hand"));
      if (panning) {
        event.preventDefault();
        startPan(event);
        return;
      }
      if (event.button !== 0) return;
      event.preventDefault();
      routePress(event);
    }

    function onPointerMove(event) {
      if (destroyed) return;
      if (touches.has(event.pointerId)) {
        touches.set(event.pointerId, [event.clientX, event.clientY]);
        if (pinch) {
          updatePinch();
          return;
        }
      }
      const local = localPoint(event.clientX, event.clientY);
      if (middlePan && !gesture && event.buttons === 0 && lastPointer
          && (lastPointer.client[0] !== event.clientX || lastPointer.client[1] !== event.clientY)) middlePan = false;
      lastPointer = { client: [event.clientX, event.clientY], local };
      pointerOver = event.pointerType !== "touch";
      pasteMoved = true;
      if (gesture) {
        if (event.pointerId !== gesture.pointerId) return;
        if (gesture.kind === "pen" && gesture.started && typeof event.getCoalescedEvents === "function") {
          for (const sample of event.getCoalescedEvents().slice(0, -1)) driveGesture(localPoint(sample.clientX, sample.clientY), modsOf(event));
        }
        queueMove(local, null, modsOf(event));
        return;
      }
      if (event.pointerType === "touch") return;
      queueMove(local, event.target, modsOf(event));
    }

    function onPointerUp(event) {
      if (touches.has(event.pointerId)) {
        touches.delete(event.pointerId);
        if (pinch) {
          if (touches.size < 2) pinch = null;
          return;
        }
      }
      if (!gesture || event.pointerId !== gesture.pointerId) return;
      finishGesture(event);
    }

    function onPointerCancel(event) {
      touches.delete(event.pointerId);
      if (touches.size < 2) pinch = null;
      if (gesture && event.pointerId === gesture.pointerId) cancelGesture();
    }

    function onLostCapture(event) {
      if (gesture && event.pointerId === gesture.pointerId) cancelGesture();
    }

    function onPointerLeave(event) {
      pointerOver = false;
      if (event.pointerType !== "touch" && !gesture) {
        middlePan = false;
        pendingMove = null;
        setHover(null);
      }
    }

    function onSurfaceMouse(event) {
      if (event.button === 1) {
        event.preventDefault();
        middlePan = true;
      } else if (event.button === 0 && event.type === "mousedown") middlePan = false;
    }

    function onDoubleClick(event) {
      if (destroyed || !state.document || gesture) return;
      const tool = state.tool ?? "select";
      if (tool !== "select" && tool !== "text") return;
      // The overlay may be redrawn between the two clicks, which retargets dblclick to an ancestor.
      const under = event.target?.closest?.("[data-handle]") ?? doc.elementFromPoint?.(event.clientX, event.clientY)?.closest?.("[data-handle]");
      const handle = under && overlay.contains(under) ? under : null;
      if (handle?.dataset.handle === "bend") {
        removeBend(Number(handle.dataset.index));
        return;
      }
      if (handle) return;
      const world = clientToWorld(event.clientX, event.clientY);
      const page = state.page;
      const id = hitAt(page, world, { groups: false });
      if (id) {
        const object = page.objects[id];
        if (!object || object.kind === "ink") return;
        if (m.lockedObject(page, id)) {
          blocked("locked");
          return;
        }
        event.preventDefault();
        beginTextEdit(id);
        return;
      }
      if (tool !== "select") return;
      event.preventDefault();
      openQuickCreate({ clientX: event.clientX, clientY: event.clientY, at: world });
    }

    function onWheel(event) {
      if (destroyed || !state.document) return;
      event.preventDefault();
      releaseOpeningFit();
      stopAnimation();
      measureHost();
      const local = localPoint(event.clientX, event.clientY);
      const [dx, dy] = m.canvasWheelPixels(event, size.height || 800);
      if (event.ctrlKey || event.metaKey) {
        burstView(m.canvasZoomAt(view, m.canvasWheelZoom(view.zoom, dy), local));
      } else {
        const [panX, panY] = event.shiftKey && !dx ? [dy, 0] : [dx, dy];
        commitView({ x: view.x + panX / view.zoom, y: view.y + panY / view.zoom, zoom: view.zoom });
      }
      lastPointer = { client: [event.clientX, event.clientY], local };
      if (gesture) queueMove(local, null, gesture.last.mods);
      else if (hover) queueMove(local, event.target, modsOf(event));
    }

    // ---- Inline text editing ----------------------------------------------------
    //
    // A textarea laid over the object in page units and scaled with the view, so the text keeps its
    // font, size, alignment, colour and rotation while it is typed. Enter or leaving commits as one
    // undo step, Escape also keeps it and Shift+Enter adds a line.

    let editorInput = null;
    let committing = false;

    function focusCanvas() {
      if (doc.activeElement !== svg) svg.focus({ preventScroll: true });
    }

    function editorField() {
      if (editorInput) return editorInput;
      editorInput = dom.el("textarea", {
        id: "studioTextInput", class: "studio-text-input", rows: 1, spellcheck: "true", wrap: "soft",
        "aria-label": "Text", autocomplete: "off",
      });
      editorBox.append(editorInput);
      added.push(editorInput);
      listen(editorInput, "keydown", onEditorKey);
      listen(editorInput, "beforeinput", onEditorBeforeInput);
      listen(editorInput, "input", (event) => {
        if (!event.isComposing) holdTextLimit();
        positionEditor();
      });
      listen(editorInput, "compositionend", () => {
        holdTextLimit();
        positionEditor();
      });
      listen(editorInput, "blur", () => {
        if (editing && !committing) commitEditor({ focus: false });
      });
      listen(editorInput, "pointerdown", (event) => event.stopPropagation());
      listen(editorInput, "wheel", (event) => event.stopPropagation(), { passive: true });
      return editorInput;
    }

    function findRecord(record, test) {
      if (!record) return null;
      if (test(record)) return record;
      for (const child of record.children ?? []) {
        const found = findRecord(child, test);
        if (found) return found;
      }
      return null;
    }

    // The colour the renderer gives the object's text, found by rendering it with a stand-in label.
    function textColour(id, object) {
      try {
        const page = state.page;
        const probe = { ...page, objects: { ...page.objects, [id]: { ...object, text: "x" } } };
        const record = m.renderObject(probe, id, { theme: renderTheme(), version: state.document.version });
        const fill = findRecord(record, (item) => item.tag === "text")?.attrs?.fill;
        if (fill && fill !== "none") return fill;
      } catch {
        // Fall back to the theme's text colour.
      }
      return object.style?.textColor ?? renderTheme().text;
    }

    function layoutFor(text, frame, width) {
      return m.layoutText(text, {
        width, fontSize: frame.fontSize, fontFamily: frame.fontFamily, fontWeight: frame.fontWeight,
        fontStyle: frame.fontStyle, textAlign: frame.textAlign, verticalAlign: frame.verticalAlign, lineHeight: frame.lineHeight,
      });
    }

    // A text object whose width was fitted to its text keeps fitting it while it is edited.
    function hugsText(object) {
      if (object.kind !== "text") return false;
      const frame = m.canvasTextFrame(object);
      if (!frame) return false;
      if (!object.text) return true;
      try {
        const inset = (object.box[2] - frame.box[2]) / 2;
        const natural = layoutFor(object.text, frame, undefined).width;
        return Math.abs(Math.ceil(natural + inset * 2 + 2) - object.box[2]) <= 2;
      } catch {
        return false;
      }
    }

    function connectorTextFrame(page, id) {
      const object = page.objects[id];
      const geometry = geometryOf(page, id);
      if (!object || !geometry?.label) return null;
      const style = object.style ?? {};
      // The editor sits on the label as drawn, which may be wrapped or moved off the path.
      const drawn = labelBox(page, id);
      const anchor = drawn ? [drawn.x + drawn.width / 2, drawn.y + drawn.height / 2] : [geometry.label.x, geometry.label.y];
      return {
        box: null, anchor, maxWidth: LABEL_WRAP_WIDTH, rotation: 0,
        textAlign: ["left", "center", "right"].includes(style.textAlign) ? style.textAlign : "center", verticalAlign: "middle",
        fontSize: Number.isFinite(style.fontSize) && style.fontSize > 0 ? style.fontSize : 14,
        fontFamily: ["sans", "serif", "mono", "hand"].includes(style.fontFamily) ? style.fontFamily : "sans",
        fontWeight: style.fontWeight === "bold" ? "bold" : "normal",
        fontStyle: style.fontStyle === "italic" ? "italic" : "normal", lineHeight: 1.2,
      };
    }

    function editorFrame() {
      if (!editing) return null;
      if (editing.kind === "new-text") return editing.frame;
      const page = state.preview ?? state.page;
      const object = page?.objects[editing.id];
      if (!object) return null;
      if (editing.kind === "connector") return connectorTextFrame(page, editing.id);
      return m.canvasTextFrame(object);
    }

    function positionEditor() {
      if (!editing || !editorInput) return;
      const frame = editorFrame();
      if (!frame) {
        cancelEditor();
        return;
      }
      const input = editorInput;
      const set = (node, name, value) => node.style.setProperty(name, value);
      const lineHeight = frame.lineHeight ?? 1.2;
      set(input, "font-family", frame.fontFamily === "sans" ? renderTheme().fontFamily : m.fontStack(frame.fontFamily));
      set(input, "font-size", `${frame.fontSize}px`);
      set(input, "font-weight", frame.fontWeight === "bold" ? "700" : "400");
      set(input, "font-style", frame.fontStyle === "italic" ? "italic" : "normal");
      set(input, "line-height", String(lineHeight));
      set(input, "text-align", frame.textAlign);
      set(input, "color", editing.color);
      const auto = editing.autoWidth || !frame.box;
      let width = frame.box ? frame.box[2] : 0;
      let wraps = !auto;
      if (auto) {
        let natural = 0;
        try {
          natural = layoutFor(input.value || " ", frame, undefined).width;
        } catch {
          natural = input.value.length * frame.fontSize * 0.6;
        }
        width = Math.max(editing.minWidth ?? 8, Math.ceil(natural + frame.fontSize * 0.75));
        // A connector label wraps at the width the renderer wraps it.
        if (frame.maxWidth && width > frame.maxWidth) {
          width = frame.maxWidth;
          wraps = true;
        }
      }
      set(input, "width", `${round(width)}px`);
      set(input, "white-space", wraps ? "pre-wrap" : "pre");
      set(input, "height", "0px");
      const content = Math.max(frame.fontSize * lineHeight, input.scrollHeight);
      set(input, "height", `${Math.ceil(content)}px`);
      let rect;
      let center;
      if (frame.box) {
        const grown = m.canvasEditorRect(frame.box, content, frame.verticalAlign);
        rect = [frame.box[0], grown[1], width, grown[3]];
        center = frame.center ?? [frame.box[0] + frame.box[2] / 2, frame.box[1] + frame.box[3] / 2];
      } else {
        rect = [frame.anchor[0] - width / 2, frame.anchor[1] - content / 2, width, content];
        center = frame.anchor;
      }
      // Text that no longer fits its shape gets a backdrop, so it stays legible over the outline
      // until the commit grows the shape around it.
      if (editing.shape && content > frame.box[3] + 1) editorBox.dataset.overflow = "true";
      else delete editorBox.dataset.overflow;
      const [sx, sy] = toScreen(center);
      editorBox.dataset.valign = frame.verticalAlign ?? "top";
      set(editorBox, "width", `${round(rect[2])}px`);
      set(editorBox, "height", `${round(rect[3])}px`);
      set(editorBox, "transform", `translate(${round(sx)}px, ${round(sy)}px) rotate(${round(frame.rotation ?? 0)}deg) scale(${view.zoom}) translate(${round(rect[0] - center[0])}px, ${round(rect[1] - center[1])}px)`);
      placeTextCounter(rect, center, frame.rotation ?? 0);
    }

    function textLimit() {
      const limit = store.limits?.text;
      return Number.isInteger(limit) && limit > 0 ? limit : TEXT_LIMIT;
    }

    function refuseLongText() {
      announce(`Text can be up to ${textLimit().toLocaleString("en-US")} characters.`);
    }

    // Refuses an insertion that would take the text past the limit, rather than cutting it short.
    function onEditorBeforeInput(event) {
      if (!editing || event.isComposing || !event.inputType?.startsWith("insert")) return;
      let inserted = event.data ?? event.dataTransfer?.getData?.("text/plain") ?? "";
      if (event.inputType === "insertLineBreak" || event.inputType === "insertParagraph") inserted = "\n";
      const input = editorInput;
      if (m.canvasTextFits(input.value, input.selectionStart, input.selectionEnd, inserted.replace(/\r\n?/g, "\n"), textLimit())) return;
      event.preventDefault();
      refuseLongText();
    }

    // Catches input that arrives without a cancellable `beforeinput`, such as a finished composition.
    function holdTextLimit() {
      if (!editing || !editorInput) return;
      const input = editorInput;
      const accepted = editing.accepted ?? "";
      if (input.value.length > textLimit() && input.value.length > accepted.length) {
        const caret = Math.max(0, input.selectionEnd - (input.value.length - accepted.length));
        input.value = accepted;
        input.setSelectionRange(caret, caret);
        refuseLongText();
      }
      editing.accepted = input.value;
    }

    function placeTextCounter(rect, center, rotation) {
      const input = editorInput;
      const counter = m.canvasTextCounter(input.value.length, textLimit());
      textCounter.hidden = !counter.visible;
      if (!counter.visible) {
        input.removeAttribute("aria-describedby");
        return;
      }
      textCounter.textContent = counter.text;
      if (counter.full) textCounter.dataset.full = "true";
      else delete textCounter.dataset.full;
      input.setAttribute("aria-describedby", textCounter.id);
      const below = [rect[0] + rect[2] / 2, rect[1] + rect[3]];
      const [x, y] = toScreen(rotation ? m.rotatePoint(below, center, rotation) : below);
      textCounter.style.setProperty("transform", `translate(${round(x)}px, ${round(y)}px) translate(-50%, 8px)`);
    }

    function openEditor(text) {
      lastToolKey = null;
      const input = editorField();
      input.value = text;
      editing.accepted = text;
      editorBox.hidden = false;
      editorBox.dataset.kind = editing.kind;
      host.dataset.editing = "true";
      if (editing.id) {
        marks.editing = editing.id;
        remark(editing.id);
      }
      setHover(null);
      positionEditor();
      schedule("overlay");
      input.focus({ preventScroll: true });
      input.select();
    }

    function beginTextEdit(id) {
      if (!id || destroyed || !state.document) return false;
      if (m.containerOf(state.page?.objects[id])) id = m.containerFrame(state.page, id);
      if (editing?.id === id) {
        editorInput?.focus({ preventScroll: true });
        return true;
      }
      if (editing) commitEditor({ focus: false });
      const page = state.page;
      const object = page?.objects[id];
      if (!object || !(m.isNode(object) || m.isConnector(object))) return false;
      const reason = editBlock();
      if (reason) {
        blocked(reason);
        return false;
      }
      if (m.lockedObject(page, id)) {
        blocked("locked");
        return false;
      }
      if (gesture) cancelGesture();
      quick?.pop.close({ restore: false });
      const selection = state.selection ?? [];
      if (selection.length !== 1 || selection[0] !== id) store.setSelection([id]);
      reveal([id]);
      const kind = m.isConnector(object) ? "connector" : "node";
      editing = {
        id, kind, original: typeof object.text === "string" ? object.text : "", color: textColour(id, object),
        autoWidth: kind === "node" && hugsText(object), minWidth: 8, shape: kind === "node" && object.kind !== "text",
      };
      openEditor(editing.original);
      return true;
    }

    function beginNewText(rect, start) {
      const reason = layerBlock();
      if (reason) {
        blocked(reason);
        return false;
      }
      if (editing) commitEditor({ focus: false });
      const style = defaultStyle("text") ?? {};
      const fontSize = Number.isFinite(style.fontSize) && style.fontSize > 0 ? style.fontSize : 14;
      const frame = {
        rotation: 0, textAlign: ["left", "center", "right"].includes(style.textAlign) ? style.textAlign : "left",
        verticalAlign: "top", fontSize, fontFamily: ["sans", "serif", "mono", "hand"].includes(style.fontFamily) ? style.fontFamily : "sans",
        fontWeight: style.fontWeight === "bold" ? "bold" : "normal", fontStyle: style.fontStyle === "italic" ? "italic" : "normal",
        lineHeight: 1.2,
      };
      const lineHeight = fontSize * 1.2;
      frame.box = rect ? rect.map(round) : [round(start[0]), round(start[1] - lineHeight / 2), 8, round(lineHeight)];
      editing = {
        id: null, kind: "new-text", frame, original: "", color: style.textColor ?? renderTheme().text,
        autoWidth: !rect, minWidth: rect ? rect[2] : 8,
      };
      if (state.selection?.length) store.clearSelection();
      openEditor("");
      return true;
    }

    function closeEditor() {
      const current = editing;
      editing = null;
      editorBox.hidden = true;
      delete editorBox.dataset.kind;
      delete editorBox.dataset.overflow;
      textCounter.hidden = true;
      editorInput?.removeAttribute("aria-describedby");
      delete host.dataset.editing;
      if (marks.editing) {
        const id = marks.editing;
        marks.editing = null;
        remark(id);
      }
      schedule("overlay");
      return current;
    }

    function cancelEditor() {
      if (!editing) return false;
      const hadFocus = doc.activeElement === editorInput;
      closeEditor();
      if (hadFocus) focusCanvas();
      return true;
    }

    function commitEditor({ focus = true } = {}) {
      if (!editing || committing) return false;
      committing = true;
      const hadFocus = doc.activeElement === editorInput;
      const text = (editorInput?.value ?? "").replace(/\r\n?/g, "\n");
      const current = closeEditor();
      try {
        applyEditedText(current, text);
      } catch (error) {
        root.console?.warn?.(error);
      } finally {
        committing = false;
      }
      if (focus || hadFocus) focusCanvas();
      return true;
    }

    function suspendText() {
      if (!editing) return null;
      const snapshot = {
        editing, value: editorInput?.value ?? "", start: editorInput?.selectionStart,
        end: editorInput?.selectionEnd, focused: doc.activeElement === editorInput,
      };
      closeEditor();
      return snapshot;
    }

    function restoreText(snapshot) {
      if (!snapshot || !state.document || (snapshot.editing.id && !state.page?.objects[snapshot.editing.id])) return;
      editing = snapshot.editing;
      openEditor(snapshot.value);
      if (Number.isInteger(snapshot.start) && Number.isInteger(snapshot.end)) editorInput?.setSelectionRange(snapshot.start, snapshot.end);
      if (!snapshot.focused) focusCanvas();
    }

    function applyEditedText(current, text) {
      const blank = !text.trim();
      if (current.kind === "new-text") {
        if (blank) return;
        const frame = current.frame;
        const layout = layoutFor(text, frame, current.autoWidth ? undefined : frame.box[2]);
        const box = m.canvasFitTextBox(frame.box, layout, { autoWidth: current.autoWidth });
        const outcome = store.insertShape("text", { box, text });
        if (outcome?.ok && !state.toolLocked) store.returnToSelect();
        return;
      }
      const object = state.page?.objects[current.id];
      if (!object) return;
      if (object.kind === "text") {
        if (blank) {
          store.remove([current.id]);
          return;
        }
        if (text === current.original) return;
        const frame = m.canvasTextFrame(object);
        const inset = (object.box[2] - frame.box[2]) / 2;
        const layout = layoutFor(text, frame, current.autoWidth ? undefined : frame.box[2]);
        const box = m.canvasFitTextBox(object.box, layout, { autoWidth: current.autoWidth, inset });
        let operations;
        try {
          const first = m.setTextEdit(state.document, state.pageId, current.id, text);
          const after = first.operations.length ? m.applyTransaction(state.document, first.operations).document : state.document;
          const same = box.every((value, index) => value === object.box[index]);
          const second = same ? { operations: [] } : m.resizeEdit(after, state.pageId, current.id, box);
          operations = mergeOps(first.operations, second.operations);
        } catch {
          store.setText(current.id, text);
          return;
        }
        if (operations.length) store.commit({ operations, select: keptSelection(current.id) }, undefined);
        return;
      }
      if (text === current.original) return;
      // The store's text edit also grows the shape to fit the text and reroutes its connectors.
      const kept = keptSelection(current.id);
      const outcome = store.setText(current.id, blank ? "" : text);
      if (outcome?.ok === false) return;
      const now = store.getState().selection ?? [];
      if (now.length !== kept.length || now.some((id, index) => id !== kept[index])) store.setSelection(kept);
    }

    // Editing text inside a group keeps the group selected (edit builders select the member itself).
    function keptSelection(id) {
      const selection = state.selection ?? [];
      return selection.length ? [...selection] : [id];
    }

    function onEditorKey(event) {
      if (event.isComposing || event.keyCode === 229) {
        event.stopPropagation();
        return;
      }
      // Save commits the text first and then lets the shell's save shortcut run.
      if (m.canvasGlobalAction(event, { mac })?.type === "save") {
        commitEditor();
        return;
      }
      event.stopPropagation();
      if ((event.key === "Enter" && !event.shiftKey) || event.key === "Tab" || event.key === "Escape") {
        event.preventDefault();
        commitEditor();
      }
    }

    // ---- Quick create -------------------------------------------------------------
    //
    // A searchable shape picker at a point: `/`, Ctrl+K, a double-click on empty canvas, or a
    // connector dragged from a shape's handle into empty space. Enter places the shape (connected to
    // the source shape when there is one) and starts editing its text.

    const previews = new Map();
    function shapePreview(ref, cell = 28) {
      const key = `${ref}@${state.document?.version ?? 2}|${cell}`;
      if (!previews.has(key)) {
        const node = dom.svgEl("svg", { class: "studio-lib-svg", viewBox: `0 0 ${cell} ${cell}`, width: cell, height: cell, "aria-hidden": "true", focusable: "false" });
        try {
          if (ref === "text") throw new Error("text");
          const plan = m.libraryPreview(ref, { cell, padding: 3, strokeWidth: 1.5 });
          const record = plan && m.renderObject(plan.page, "preview", { theme: m.libraryPreviewTheme });
          if (!record) throw new Error(ref);
          const clean = (item) => ({
            ...item,
            attrs: Object.fromEntries(Object.entries(item.attrs ?? {}).filter(([name]) => name !== "id" && !name.startsWith("data-"))),
            children: item.children?.map(clean),
          });
          node.append(recordNode(clean(record)));
        } catch {
          node.replaceChildren(...dom.icon(ref === "text" ? "tool-text" : "tool-shapes", { size: cell }).childNodes);
          node.setAttribute("viewBox", "-2 -2 24 24");
          node.classList.add("is-icon");
        }
        previews.set(key, node);
      }
      return previews.get(key).cloneNode(true);
    }

    let quick = null;
    let quickCounter = 0;

    function quickClientPoint(clientX, clientY) {
      if (Number.isFinite(clientX) && Number.isFinite(clientY)) return [clientX, clientY];
      const box = clientRect();
      const last = lastPointer?.client;
      if (last && last[0] >= box.left && last[0] <= box.right && last[1] >= box.top && last[1] <= box.bottom) return last;
      return [box.left + box.width / 2, box.top + box.height / 2];
    }

    function openQuickCreate({ clientX, clientY, connectFrom, port, at, auto = false } = {}) {
      if (destroyed || !state.document || !state.page) return false;
      const reason = layerBlock();
      if (reason) {
        blocked(reason);
        return false;
      }
      if (editing) commitEditor({ focus: false });
      if (gesture) cancelGesture();
      quick?.pop.close({ restore: false });
      const client = quickClientPoint(clientX, clientY);
      const world = at ? [at[0], at[1]] : clientToWorld(client[0], client[1]);
      const source = connectFrom && state.page.objects[connectFrom] ? connectFrom : undefined;
      const prefix = `studioQuick${++quickCounter}`;
      const input = dom.el("input", {
        id: "studioQuickCreateInput", class: "studio-quick-input", type: "text", role: "combobox", autocomplete: "off",
        spellcheck: "false", "aria-expanded": "true", "aria-controls": `${prefix}List`, "aria-autocomplete": "list",
        placeholder: source ? "Add a connected shape…" : "Search shapes…", "aria-label": source ? "Add a connected shape" : "Search shapes",
      });
      const list = dom.el("ul", { id: `${prefix}List`, class: "studio-quick-list", role: "listbox", "aria-label": "Shapes" });
      const empty = dom.el("p", { class: "studio-quick-empty", hidden: true }, "No shapes match.");
      const content = dom.el("div", { id: "studioQuickCreate", class: "studio-quick" },
        dom.el("div", { class: "studio-quick-field" }, dom.icon("canvas-search", { size: 16, className: "studio-quick-search" }), input),
        list, empty,
        dom.el("p", { class: "studio-quick-hint", "aria-hidden": "true" },
          dom.el("kbd", {}, "↑"), dom.el("kbd", {}, "↓"), " choose ", dom.el("kbd", {}, "Enter"), source ? " add and connect " : " add ", dom.el("kbd", {}, "Esc"), " close"));
      const session = { items: [], active: 0, world, source, port: source ? port : undefined, input, list, pop: null, auto: Boolean(auto && source), refresh: null };

      function setActive(index) {
        if (!session.items.length) return;
        session.active = (index + session.items.length) % session.items.length;
        [...list.children].forEach((row, at) => {
          const on = at === session.active;
          row.setAttribute("aria-selected", String(on));
          row.classList.toggle("is-active", on);
          if (on) {
            input.setAttribute("aria-activedescendant", row.id);
            row.scrollIntoView?.({ block: "nearest" });
          }
        });
      }
      function refresh() {
        let items = [];
        try {
          items = m.canvasQuickCreateItems(input.value, { recents: state.recentShapes ?? [], version: state.document?.version ?? 2,
            limit: 8, hidden: studio.packs?.hiddenIds?.() ?? [] });
        } catch {
          items = [];
        }
        session.items = items;
        const recents = new Set(input.value.trim() ? [] : state.recentShapes ?? []);
        list.replaceChildren(...items.map((item, index) => {
          const row = dom.el("li", { id: `${prefix}Option${index}`, class: "studio-quick-option", role: "option", "aria-selected": "false", dataset: { ref: item.ref } },
            dom.el("span", { class: "studio-quick-preview" }, shapePreview(item.ref)),
            dom.el("span", { class: "studio-quick-name" }, item.name),
            dom.el("span", { class: "studio-quick-meta" }, recents.has(item.ref) ? "Recent" : item.category ?? ""));
          row.addEventListener("pointerdown", (event) => event.preventDefault());
          row.addEventListener("click", () => placeQuick(session, item));
          row.addEventListener("pointermove", () => {
            if (session.active !== index) setActive(index);
          });
          return row;
        }));
        empty.hidden = items.length > 0;
        input.removeAttribute("aria-activedescendant");
        setActive(0);
      }
      input.addEventListener("input", refresh);
      input.addEventListener("keydown", (event) => {
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          setActive(session.active + (event.key === "ArrowDown" ? 1 : -1));
        } else if (event.key === "Home" && !input.value) {
          event.preventDefault();
          setActive(0);
        } else if (event.key === "Enter") {
          event.preventDefault();
          const item = session.items[session.active];
          if (item) placeQuick(session, item);
        } else if (event.key === "Tab") {
          event.preventDefault();
          setActive(session.active + (event.shiftKey ? -1 : 1));
        }
      });
      session.refresh = refresh;
      refresh();
      quick = session;
      live.quick = session.auto ? null : { point: world, source, port: session.port };
      session.pop = ui().popover(content, {
        point: { x: client[0] + 6, y: client[1] + 6 }, label: source ? "Add a connected shape" : "Add a shape",
        className: "studio-quick-pop", returnFocus: svg,
        onClose: () => {
          if (quick === session) quick = null;
          live.quick = null;
          schedule("overlay");
        },
      });
      input.focus({ preventScroll: true });
      schedule("overlay");
      return true;
    }

    function placeQuick(session, item) {
      session.pop.close({ restore: false });
      focusCanvas();
      const source = session.source && state.page?.objects[session.source] ? session.source : undefined;
      // Without a chosen point the store places a connected shape beside its source.
      const placement = session.auto && source ? {} : { box: m.canvasDropBox(item.ref, session.world, { grid: snapGrid() }) };
      const outcome = source ? insertConnected(item.ref, placement, source, session.port) : store.insertShape(item.ref, placement);
      const id = outcome?.ok ? outcome.select?.[0] : null;
      if (id) beginTextEdit(id);
    }

    // ---- Library drag and drop -----------------------------------------------------
    //
    // The library puts the shape ref under `MIME` and names it through `setDragGhost`, because drag
    // data cannot be read before the drop. While the drag is over the canvas the shape is rendered
    // under the pointer exactly where it will land; the drop places it centred and snapped. Dropped
    // plain text becomes a text object; files are left to the browser.

    function dropPoint(event) {
      if (!event || !Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return null;
      const box = clientRect();
      if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) return null;
      return clientToWorld(event.clientX, event.clientY);
    }

    function setDragGhost(ref, details = null) {
      const next = typeof ref === "string" && ref ? ref : null;
      ghostDetails = next ? details : null;
      if (next === ghostRef && (next || !ghostPoint)) return;
      ghostRef = next;
      if (!next) {
        ghostPoint = null;
        delete host.dataset.dropping;
      }
      schedule("ghost");
      updateEmptyHint();
    }

    function dragKind(event) {
      const types = Array.from(event.dataTransfer?.types ?? []);
      if (types.includes(MIME)) return "shape";
      if (types.includes("Files")) return null;
      if (ghostRef) return "shape";
      return types.includes("text/plain") ? "text" : null;
    }
    function intoEditor(event) {
      return Boolean(editing && editorBox?.contains(event.target));
    }
    // Drops land anywhere over the canvas: the host, the floating dock, and the stage itself, which
    // is the hit target of the narrow layout's drawer scrim.
    const dropZone = host.parentElement?.contains(dock) ? host.parentElement : host;
    function overCanvas(event) {
      const target = event.target;
      return target === dropZone || host.contains(target) || Boolean(dock?.contains(target));
    }
    function clearDrop() {
      delete host.dataset.dropping;
      if (ghostPoint) {
        ghostPoint = null;
        schedule("ghost");
      }
    }

    function onDragOver(event) {
      if (destroyed || !state.document || !overCanvas(event) || intoEditor(event)) return;
      const kind = dragKind(event);
      if (!kind) return;
      event.preventDefault();
      const reason = layerBlock();
      if (event.dataTransfer) event.dataTransfer.dropEffect = reason ? "none" : "copy";
      if (reason) {
        clearDrop();
        return;
      }
      host.dataset.dropping = kind;
      if (kind !== "shape" || !ghostRef) return;
      const point = dropPoint(event);
      if (point && ghostPoint && point[0] === ghostPoint[0] && point[1] === ghostPoint[1]) return;
      ghostPoint = point;
      schedule("ghost");
    }

    function onDragLeave(event) {
      if (event.relatedTarget && dropZone.contains(event.relatedTarget)) return;
      clearDrop();
    }

    function onDrop(event) {
      if (destroyed || !state.document || !overCanvas(event) || intoEditor(event)) return;
      const kind = dragKind(event);
      if (!kind) return;
      event.preventDefault();
      const point = dropPoint(event) ?? viewCentre();
      const ref = event.dataTransfer?.getData(MIME) || ghostRef;
      const text = kind === "text" ? event.dataTransfer?.getData("text/plain") ?? "" : "";
      const name = event.dataTransfer?.getData(MIME_NAME) || ghostDetails?.text;
      const key = event.dataTransfer?.getData(MIME_KEY) || ghostDetails?.remember;
      clearDrop();
      setDragGhost(null);
      const reason = layerBlock();
      if (reason) {
        blocked(reason);
        return;
      }
      if (kind === "shape" && ref) placeRef(ref, point, { text: name || undefined, remember: key || undefined });
      else if (text.trim()) {
        store.paste(text, { at: point });
        focusCanvas();
      }
    }

    function viewCentre() {
      measureHost();
      return toWorld([size.width / 2, size.height / 2]);
    }

    function placeRef(ref, point, extra = {}) {
      const box = m.canvasDropBox(ref, point, { grid: snapGrid() });
      const outcome = store.insertShape(ref, { box, ...(ref === "text" ? { text: "Text" } : {}), ...extra }) ?? { ok: false };
      focusCanvas();
      if (outcome.ok && outcome.select?.[0] && ["rect", "flowchart.terminator", "diamond", "annotation.note", "text", "basic.frame"].includes(m.resolveShape(ref)?.ref ?? ref)) {
        beginTextEdit(outcome.select[0]);
      }
      return outcome;
    }

    function placeFromLibrary(ref, { clientX, clientY, connectFromSelection = false } = {}) {
      if (destroyed || !state.document || typeof ref !== "string" || !ref) return Promise.resolve({ ok: false, reason: "closed" });
      const reason = layerBlock();
      if (reason) {
        blocked(reason);
        return Promise.resolve({ ok: false, reason });
      }
      if (connectFromSelection) {
        const ids = selectedIds();
        const source = ids.length === 1 ? state.page.objects[ids[0]] : null;
        if (!source || !m.isNode(source)) {
          announce("Select one shape to connect the new shape to.");
          return Promise.resolve({ ok: false, reason: "empty" });
        }
        const outcome = store.insertShape(ref, { connectFrom: ids[0] }) ?? { ok: false };
        focusCanvas();
        return Promise.resolve(outcome);
      }
      const point = Number.isFinite(clientX) && Number.isFinite(clientY)
        ? clientToWorld(clientX, clientY)
        : viewCentre();
      return Promise.resolve(placeRef(ref, point));
    }

    // ---- Keyboard --------------------------------------------------------------------
    //
    // Keys act while the canvas has focus: tool letters (pressed twice quickly, or with Shift, the
    // tool stays on), arrows nudge the selection or pan an empty selection's view, and the command
    // shortcuts run store commands. Undo and redo also work anywhere in the Studio outside text
    // fields; Ctrl/⌘+S stays with the shell.

    const clock = () => root.performance?.now?.() ?? Date.now();
    let lastToolKey = null;
    let pointerOver = false;
    let sheetOpen = false;
    let contextMenu = null;

    function toolName(tool = state.tool, shape = state.toolShape) {
      if (tool === "shape") return m.resolveShape?.(shape)?.name ?? "Shape";
      return m.canvasTool(tool)?.label ?? "Select";
    }

    function chooseTool(tool, { lock = false, shape } = {}) {
      if (destroyed) return;
      const tap = m.canvasToolTap(lastToolKey, { tool, at: clock(), shape: shape ?? null });
      lastToolKey = tap.candidate;
      if (gesture) cancelGesture();
      if (editing) commitEditor({ focus: false });
      const options = {};
      if (shape) options.shape = shape;
      if (lock || tap.lock) options.lock = true;
      if (tool === "select" || tool === "hand") options.lock = false;
      const outcome = store.setTool(tool, options);
      if (outcome?.ok === false) return;
      const kept = state.toolLocked && tool !== "select" && tool !== "hand";
      announce(`${toolName(tool, shape)} tool${kept ? ", stays on after use" : ""}.`);
    }

    function toggleToolLock() {
      store.setToolLocked(!state.toolLocked);
      announce(state.toolLocked ? "The tool stays on after use." : "The tool returns to Select after use.");
    }

    function parentGroup(id) {
      try {
        return m.parentGroups(state.page).get(id) ?? null;
      } catch {
        return null;
      }
    }

    function escapeKey() {
      if (find.open) return closeFind();
      if (layoutSession) {
        cancelLayout();
        return true;
      }
      if (gesture) {
        cancelGesture();
        announce("Cancelled.");
        return true;
      }
      if (quick) {
        quick.pop.close();
        return true;
      }
      if ((state.tool ?? "select") !== "select") {
        store.setTool("select", { lock: false });
        announce("Select tool.");
        return true;
      }
      const ids = selectedIds();
      if (!ids.length) return false;
      const parent = parentGroup(ids[0]);
      if (parent && ids.every((id) => parentGroup(id) === parent)) store.setSelection([parent]);
      else store.clearSelection();
      announce(describeSelection());
      return true;
    }

    function editSelected() {
      const ids = selectedIds();
      if (!ids.length) return false;
      if (ids.length > 1) {
        announce("Select one shape to edit its text.");
        return true;
      }
      const object = state.page.objects[ids[0]];
      if (object?.kind === "group") {
        if (m.containerOf(object)) return beginTextEdit(ids[0]);
        store.setSelection(object.members ?? []);
        announce(describeSelection());
        return true;
      }
      if (!object || object.kind === "ink") return false;
      beginTextEdit(ids[0]);
      return true;
    }

    function reveal(ids) {
      const bounds = ids.length && state.page ? m.boundsOf(state.page, ids) : null;
      if (!bounds) return;
      measureHost();
      const [left, top, right, bottom] = m.canvasVisibleBounds(view, size.width, size.height, -32);
      if (bounds[0] >= left && bounds[1] >= top && bounds[2] <= right && bounds[3] <= bottom) return;
      const cx = (bounds[0] + bounds[2]) / 2;
      const cy = (bounds[1] + bounds[3]) / 2;
      setView({ x: cx - size.width / 2 / view.zoom, y: cy - size.height / 2 / view.zoom, zoom: view.zoom }, { animate: true });
    }

    function nudge({ dx, dy, large }) {
      const ids = selectedIds();
      if (!ids.length) {
        const step = large ? 240 : 48;
        setView(m.canvasPan(viewBase(), -dx * step, -dy * step));
        return;
      }
      const step = large ? 10 : 1;
      store.move(dx * step, dy * step, ids);
    }

    function stepSelection(step) {
      store.selectNext(step);
      announce(describeSelection());
      reveal(selectedIds());
    }

    // The keyboard twin of a connection handle's "+": adds the next shape on that side, connected.
    function connectNext(direction) {
      const ids = selectedIds();
      const object = ids.length === 1 ? state.page.objects[ids[0]] : null;
      if (!object || !m.isNode(object) || object.kind === "text") {
        announce("Select one shape to add a connected shape next to it.");
        return true;
      }
      const outcome = store.quickConnect(ids[0], direction);
      const id = outcome?.ok ? outcome.select?.[0] : null;
      if (id) {
        reveal([id]);
        beginTextEdit(id);
      }
      return true;
    }

    function fitAll() {
      const next = fit();
      announce(`Zoom ${m.canvasZoomPercent(next.zoom)}, showing everything.`);
    }
    function zoomReset() {
      zoomTo(1);
      announce("Zoom 100%.");
    }
    function zoomSelection() {
      const next = fitSelection();
      announce(`Zoom ${m.canvasZoomPercent(next.zoom)}.`);
    }

    function undo() {
      if (layoutSession) {
        cancelLayout();
        return;
      }
      if (gesture) {
        cancelGesture();
        return;
      }
      if (editing) commitEditor({ focus: false });
      store.undo();
    }
    function redo() {
      if (gesture) return;
      if (editing) commitEditor({ focus: false });
      store.redo();
    }

    function deleteSelection() {
      const ids = selectedIds();
      if (ids.length) store.remove(ids);
      return true;
    }

    function toggleLock() {
      const ids = selectedIds();
      if (!ids.length) {
        blocked("empty");
        return;
      }
      const locked = ids.every((id) => m.lockedObject(state.page, id));
      store.lock(!locked);
    }

    // ---- Style clipboard ------------------------------------------------------------

    let styleClip = null;
    function styleFamily(object) {
      if (m.isConnector(object)) return "connector";
      if (object?.kind === "text") return "text";
      return m.isNode(object) ? "node" : object?.kind ?? "";
    }
    function copyStyle() {
      const ids = selectedIds();
      const object = ids.length ? state.page.objects[ids[0]] : null;
      if (!object || object.kind === "group") {
        announce(object ? "Select a shape, text or line to copy its style." : m.studioBlockedMessage("empty"));
        return;
      }
      styleClip = { style: structuredClone(object.style ?? {}), family: styleFamily(object) };
      announce("Style copied.");
    }
    function pasteStyle() {
      if (!styleClip) {
        announce("Copy a style first.");
        return;
      }
      const ids = selectedIds();
      if (!ids.length) {
        blocked("empty");
        return;
      }
      const reason = editBlock();
      if (reason) {
        blocked(reason);
        return;
      }
      const page = state.page;
      if (ids.some((id) => m.lockedObject(page, id))) {
        blocked("locked");
        return;
      }
      let working = state.document;
      let operations = [];
      try {
        for (const id of ids) {
          const object = page.objects[id];
          const patch = { ...styleClip.style };
          // The same kind of object takes the copied style exactly, defaults included.
          if (styleFamily(object) === styleClip.family) {
            for (const key of Object.keys(object.style ?? {})) if (!Object.hasOwn(patch, key)) patch[key] = null;
          }
          if (!Object.keys(patch).length) continue;
          const built = m.styleEdit(working, state.pageId, [id], patch);
          if (!built.operations.length) continue;
          operations = mergeOps(operations, built.operations);
          working = m.applyTransaction(working, built.operations).document;
        }
      } catch (error) {
        announce(m.studioErrorMessage?.(error) ?? "The style could not be pasted.");
        return;
      }
      if (!operations.length) {
        announce("The selection already has that style.");
        return;
      }
      store.commit({ operations, select: ids }, "Style pasted.");
    }

    // ---- Clipboard --------------------------------------------------------------------
    //
    // Copy and cut fill the Studio clipboard through the store and, while the browser's copy event
    // is in flight, the system clipboard too. Paste prefers the system clipboard (so text from other
    // apps becomes a text object) and falls back to the Studio clipboard when no paste event comes.

    const PASTE_FALLBACK_MS = 150;
    const CLIP_WINDOW_MS = 1000;
    const clip = { copied: null, pending: null, timer: 0, fallbackAt: -Infinity };
    let pasteMoved = true;
    let pasteAnchor = null;
    // Linux can send a primary-selection paste after the middle-button pan's mouse events.
    let middlePan = false;

    function isTextField(target) {
      return Boolean(target?.closest?.("input, textarea, select, [contenteditable='true'], [contenteditable='']") || target?.isContentEditable);
    }

    function copyCommand({ native = false, cut = false } = {}) {
      const outcome = cut ? store.cut() : store.copy();
      if (outcome?.ok && typeof outcome.text === "string") {
        clip.copied = { text: outcome.text, at: clock() };
        if (!native) {
          try {
            doc.execCommand?.("copy");
          } catch {
            // The Studio clipboard still holds the copy.
          }
        }
      }
      return outcome;
    }

    function onClipboardWrite(event) {
      const copied = clip.copied;
      if (!copied || clock() - copied.at > CLIP_WINDOW_MS || !event.clipboardData || isTextField(event.target)) return;
      clip.copied = null;
      event.clipboardData.setData("text/plain", copied.text);
      event.preventDefault();
    }

    function pastePoint() {
      const local = lastPointer?.local;
      if (pointerOver && local && pasteMoved) {
        pasteMoved = false;
        pasteAnchor = { point: toWorld(local), count: 0 };
        return pasteAnchor.point;
      }
      if (pasteAnchor && !pasteMoved) {
        pasteAnchor.count += 1;
        const step = (snapGrid() || 16) * pasteAnchor.count;
        return [pasteAnchor.point[0] + step, pasteAnchor.point[1] + step];
      }
      pasteAnchor = null;
      return undefined;
    }

    function runPaste(text, at) {
      if (editing) commitEditor({ focus: false });
      const outcome = store.paste(text, at ? { at } : {});
      focusCanvas();
      return outcome;
    }

    function cancelPendingPaste() {
      if (clip.timer) root.clearTimeout(clip.timer);
      clip.timer = 0;
      const pending = clip.pending;
      clip.pending = null;
      return pending;
    }

    function pasteKey() {
      middlePan = false;
      cancelPendingPaste();
      clip.pending = { at: pastePoint() };
      clip.timer = root.setTimeout(() => {
        const pending = cancelPendingPaste();
        if (!pending || destroyed) return;
        clip.fallbackAt = clock();
        runPaste(undefined, pending.at);
      }, PASTE_FALLBACK_MS);
    }

    function onPasteEvent(event) {
      if (destroyed || !state.document || isTextField(event.target)) return;
      const pending = clip.pending;
      if (!pending && doc.activeElement !== svg) return;
      event.preventDefault();
      if (middlePan && !pending) return;
      if (!pending && clock() - clip.fallbackAt < CLIP_WINDOW_MS) return;
      cancelPendingPaste();
      const data = event.clipboardData;
      const text = data?.getData("text/plain") ?? "";
      if (!text && Array.from(data?.types ?? []).includes("Files")) {
        announce("Only shapes and text can be pasted onto the canvas.");
        return;
      }
      runPaste(text || undefined, pending ? pending.at : pastePoint());
    }

    function pasteFromMenu(at) {
      middlePan = false;
      cancelPendingPaste();
      pasteMoved = true;
      pasteAnchor = { point: at, count: 0 };
      runPaste(undefined, at);
    }

    // ---- Context menu -----------------------------------------------------------------

    function combo(value) {
      return m.canvasComboLabel(value, { mac });
    }

    function tidyMenu(items) {
      const out = [];
      for (const item of items) {
        if (!item) continue;
        if (item.separator && (!out.length || out[out.length - 1].separator)) continue;
        out.push(item);
      }
      while (out.length && out[out.length - 1].separator) out.pop();
      return out;
    }

    function textMenuItem(id, object, disabled) {
      if (!object || !(m.isNode(object) || m.isConnector(object))) return null;
      const has = typeof object.text === "string" && object.text.trim().length > 0;
      let label = has ? "Edit text" : "Add text";
      if (m.isConnector(object)) label = has ? "Edit label" : "Add label";
      return {
        label, icon: m.isConnector(object) ? "canvas-label" : "canvas-text", shortcut: "Enter", disabled,
        onSelect: () => beginTextEdit(id),
      };
    }

    // Offered when a selected shape has text, so a shape whose text overflows can be resized to it.
    function fitTextItem(ids, disabled) {
      if (typeof store.fitText !== "function") return null;
      const page = state.page;
      const fits = ids.some((id) => {
        const object = page.objects[id];
        return m.isNode(object) && typeof object.text === "string" && object.text.trim().length > 0;
      });
      if (!fits) return null;
      return {
        label: "Fit to text", icon: "canvas-fit-text", disabled,
        onSelect: () => {
          const outcome = store.fitText(ids);
          if (outcome?.reason === "unsupported") announce("Fit to text is not available.");
        },
      };
    }

    function routingMenu(ids, disabled) {
      const page = state.page;
      const connectors = ids.filter((id) => m.isConnector(page.objects[id]));
      if (!connectors.length) return null;
      const routes = new Set(connectors.map((id) => {
        try {
          return m.connectorRouting(page.objects[id]);
        } catch {
          return "straight";
        }
      }));
      const option = (routing, label) => ({
        label, icon: `canvas-route-${routing}`, checked: routes.size === 1 && routes.has(routing),
        onSelect: () => store.setRouting(connectors, routing),
      });
      return {
        label: "Line shape", icon: "canvas-route-elbow", disabled,
        items: [option("straight", "Straight"), option("elbow", "Right angles"), option("curve", "Curved")],
      };
    }

    // "Start from" and "End at" list the page's shapes in reading order, so a connector can be
    // reconnected from the keyboard as well as by dragging its ends.
    function reconnectMenus(id, object, disabled) {
      if (!m.isConnector(object)) return [];
      let shapes = [];
      try {
        shapes = m.outlineEntries(state.page).filter((entry) => m.isNode(state.page.objects[entry.id]));
      } catch {
        shapes = [];
      }
      if (!shapes.length) return [];
      const menu = (key, label) => {
        const current = typeof object[key]?.[0] === "string" ? object[key][0] : null;
        return {
          label, icon: "canvas-connect", disabled,
          items: shapes.map((entry) => ({
            label: entry.label.split("\n")[0], checked: entry.id === current,
            onSelect: () => {
              if (entry.id === current) return;
              const outcome = store.reconnect(id, key, entry.id);
              if (outcome?.ok !== false) announce(`${key === "from" ? "Starts at" : "Ends at"} ${entry.label.split("\n")[0]}.`);
            },
          })),
        };
      };
      return [menu("from", "Start from"), menu("to", "End at")];
    }

    function containerItems(ids) {
      return m.containerTargets(state.page, ids).map((target) => ({
        label: target.label, onSelect: () => store.moveIntoContainer(target.id),
      }));
    }

    // ---- Auto layout preview ----------------------------------------------------------

    const layoutReasons = Object.freeze({
      empty: "No shapes can be laid out. Add shapes or select them first.",
      single: "Select at least two shapes to lay out, or select a boundary with multiple shapes.",
      locked: "No shapes can move: unlock them or their layer first.",
      hidden: "No shapes can move: show their hidden layer first.",
      unconnected: "No shapes can move: turn off Leave unconnected shapes where they are.",
      bounds: "No layout fits inside the drawing limits without moving a fixed shape.",
      unchanged: "No shapes move. The layout is already up to date.",
    });

    function layoutStatus(edit) {
      if (!edit.operations.length && edit.reason) return layoutReasons[edit.reason] ?? "No shapes can be laid out.";
      const count = edit.moved;
      const moved = `${count} ${count === 1 ? "shape moves" : "shapes move"}.`;
      return edit.rerouted ? `${moved} ${edit.rerouted} ${edit.rerouted === 1 ? "line is redrawn" : "lines are redrawn"}.` : moved;
    }

    function layoutOptions(session) {
      return {
        layout: session.type.value, direction: session.direction.value, spacing: session.spacing.value,
        rerouteConnectors: session.reroute.checked, leaveUnconnected: session.leave.checked,
      };
    }

    function layoutTimer(session, revision) {
      if (session !== layoutSession || session.revision !== revision) return;
      session.timer = 0;
      try {
        const edit = m.layoutEdit(state.document, state.pageId, session.ids, layoutOptions(session));
        if (session !== layoutSession || session.revision !== revision) return;
        session.edit = edit;
        session.sg.preview(edit.operations.length ? m.canvasApplyOps(state.page, state.pageId, edit.operations) : null);
        session.status.textContent = layoutStatus(edit);
        session.apply.disabled = !edit.operations.length;
      } catch (error) {
        if (session !== layoutSession || session.revision !== revision) return;
        session.status.textContent = m.studioErrorMessage?.(error) ?? "The layout could not be calculated.";
        session.apply.disabled = true;
        announce(session.status.textContent);
      }
    }

    function scheduleLayout(session) {
      if (session !== layoutSession) return;
      if (session.timer) root.clearTimeout(session.timer);
      if (session.frame) root.cancelAnimationFrame(session.frame);
      session.timer = 0;
      session.frame = 0;
      const revision = ++session.revision;
      session.edit = null;
      session.apply.disabled = true;
      session.status.textContent = "Laying out…";
      session.direction.disabled = session.type.value === "grid";
      session.sg.preview(null);
      const work = () => { session.timer = root.setTimeout(() => layoutTimer(session, revision), 0); };
      if (session.large) {
        session.frame = root.requestAnimationFrame(() => {
          session.frame = root.requestAnimationFrame(() => { session.frame = 0; work(); });
        });
      } else work();
    }

    function closeLayout(session, { restore = true } = {}) {
      if (session !== layoutSession) return;
      if (session.timer) root.clearTimeout(session.timer);
      if (session.frame) root.cancelAnimationFrame(session.frame);
      layoutSession = null;
      session.sg.cancel();
      session.panel.remove();
      if (restore) {
        const original = session.returnFocus;
        const control = original?.dataset?.control;
        const target = original?.isConnected ? original : control
          ? [...doc.querySelectorAll("[data-control]")].find((node) => node.dataset.control === control && node.getClientRects().length)
          : original?.id ? doc.getElementById(original.id) : null;
        (target ?? svg).focus({ preventScroll: true });
      }
    }

    function cancelLayout() {
      if (!layoutSession) return false;
      closeLayout(layoutSession);
      announce("Layout cancelled. The diagram is unchanged.");
      return true;
    }

    function applyLayout() {
      const session = layoutSession;
      if (!session?.edit?.operations.length) return false;
      const edit = session.edit;
      const message = `Layout applied. ${layoutStatus(edit)}`;
      if (session.timer) root.clearTimeout(session.timer);
      if (session.frame) root.cancelAnimationFrame(session.frame);
      layoutSession = null;
      session.panel.remove();
      const outcome = session.sg.commit(edit, message, { reviewed: true });
      focusCanvas();
      if (outcome?.ok === false) announce(outcome.message ?? m.studioBlockedMessage(outcome.reason));
      return true;
    }

    function openLayout() {
      if (destroyed || !state.document || !state.page) return false;
      if (layoutSession) {
        layoutSession.type.focus();
        return true;
      }
      const reason = editBlock();
      if (reason) { blocked(reason); return false; }
      if (gesture) cancelGesture();
      if (editing) commitEditor({ focus: false });
      quick?.pop.close({ restore: false });
      contextMenu?.close({ restore: false });
      const sg = store.beginGesture();
      if (!sg?.open) { blocked("gesture"); return false; }
      const returnFocus = doc.activeElement;
      const type = dom.el("select", { "aria-label": "Layout", class: "studio-input", dataset: { testid: "studio-layout-type" } },
        ["layered", "tree", "grid"].map((value) => dom.el("option", { value }, value[0].toUpperCase() + value.slice(1))));
      const direction = dom.el("select", { "aria-label": "Direction", class: "studio-input", dataset: { testid: "studio-layout-direction" } },
        [["down", "Top to bottom"], ["right", "Left to right"], ["up", "Bottom to top"], ["left", "Right to left"]]
          .map(([value, label]) => dom.el("option", { value }, label)));
      const spacing = dom.el("select", { "aria-label": "Spacing", class: "studio-input", dataset: { testid: "studio-layout-spacing" } },
        [["compact", "Compact"], ["normal", "Normal"], ["spacious", "Spacious"]].map(([value, label]) => dom.el("option", { value, selected: value === "normal" ? true : undefined }, label)));
      const reroute = dom.el("input", { type: "checkbox", checked: true, "aria-label": "Redraw the lines", dataset: { testid: "studio-layout-reroute" } });
      const leave = dom.el("input", { type: "checkbox", "aria-label": "Leave unconnected shapes where they are", dataset: { testid: "studio-layout-leave" } });
      const status = dom.el("p", { class: "studio-layout-status", role: "status", "aria-live": "polite", dataset: { testid: "studio-layout-status" } });
      const apply = dom.el("button", { type: "button", class: "studio-btn studio-btn--primary studio-btn--small", disabled: true, dataset: { testid: "studio-layout-apply" } }, "Apply");
      const cancel = dom.el("button", { type: "button", class: "studio-btn studio-btn--small", dataset: { testid: "studio-layout-cancel" } }, "Cancel");
      const panel = dom.el("section", { id: "studioLayoutPanel", class: "studio-layout", role: "region", "aria-label": "Auto layout", dataset: { testid: "studio-layout" } },
        dom.el("h2", { class: "studio-layout-title" }, "Auto layout"),
        dom.el("div", { class: "studio-layout-options" },
          dom.el("label", {}, "Layout", type), dom.el("label", {}, "Direction", direction), dom.el("label", {}, "Spacing", spacing)),
        dom.el("label", { class: "studio-layout-check" }, reroute, "Redraw the lines"),
        dom.el("label", { class: "studio-layout-check" }, leave, "Leave unconnected shapes where they are"),
        status, dom.el("div", { class: "studio-layout-actions" }, cancel, apply));
      const session = { panel, type, direction, spacing, reroute, leave, status, apply, sg, returnFocus,
        ids: [...state.selection], large: state.page.order.length >= 300, revision: 0, timer: 0, frame: 0, edit: null };
      layoutSession = session;
      for (const control of [type, direction, spacing, reroute, leave]) control.addEventListener("change", () => scheduleLayout(session));
      apply.addEventListener("click", applyLayout);
      cancel.addEventListener("click", cancelLayout);
      (floating ?? host).append(panel);
      type.focus({ preventScroll: true });
      scheduleLayout(session);
      return true;
    }

    function openContainerTargets() {
      const ids = selectedIds();
      if (!ids.length) return blocked("empty");
      const items = containerItems(ids);
      if (!items.length) {
        announce("No available boundaries.");
        return true;
      }
      const box = clientRect();
      const bounds = m.boundsOf(state.page, ids);
      const [x, y] = bounds ? worldToClient((bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2)
        : [box.left + box.width / 2, box.top + box.height / 2];
      contextMenu?.close({ restore: false });
      const menu = ui().menu(items, {
        point: { x, y }, label: "Move into a boundary", returnFocus: svg,
        onClose: () => { if (contextMenu === menu) contextMenu = null; },
      });
      contextMenu = menu;
      return true;
    }

    function selectionMenu(at) {
      const page = state.page;
      const ids = selectedIds();
      const readOnly = Boolean(editBlock());
      const anyLocked = ids.some((id) => m.lockedObject(page, id));
      const allLocked = ids.length > 0 && ids.every((id) => m.lockedObject(page, id));
      const single = ids.length === 1 ? page.objects[ids[0]] : null;
      const hasGroup = ids.some((id) => page.objects[id]?.kind === "group");
      const container = ids.length === 1 && m.containerOf(single) ? ids[0] : null;
      const inContainer = ids.some((id) => m.containerOf(page.objects[m.parentGroups(page).get(id)]));
      const targets = containerItems(ids);
      const fixed = readOnly || anyLocked;
      const align = ids.length >= 2 ? {
        label: "Align and distribute", icon: "canvas-align", disabled: fixed,
        items: tidyMenu([
          { label: "Align left", onSelect: () => store.align("left") },
          { label: "Align centres", onSelect: () => store.align("center") },
          { label: "Align right", onSelect: () => store.align("right") },
          { separator: true },
          { label: "Align top", onSelect: () => store.align("top") },
          { label: "Align middles", onSelect: () => store.align("middle") },
          { label: "Align bottom", onSelect: () => store.align("bottom") },
          ids.length >= 3 ? { separator: true } : null,
          ids.length >= 3 ? { label: "Distribute horizontally", onSelect: () => store.distribute("horizontal") } : null,
          ids.length >= 3 ? { label: "Distribute vertically", onSelect: () => store.distribute("vertical") } : null,
        ]),
      } : null;
      const connectable = single && m.isNode(single) && single.kind !== "text";
      return tidyMenu([
        { label: "Cut", icon: "canvas-cut", shortcut: combo("mod+x"), disabled: fixed, onSelect: () => copyCommand({ cut: true }) },
        { label: "Copy", icon: "canvas-copy", shortcut: combo("mod+c"), onSelect: () => copyCommand() },
        { label: "Paste", icon: "canvas-paste", shortcut: combo("mod+v"), disabled: readOnly, onSelect: () => pasteFromMenu(at) },
        { label: "Duplicate", icon: "canvas-duplicate", shortcut: combo("mod+d"), disabled: readOnly, onSelect: () => store.duplicate() },
        { separator: true },
        single ? textMenuItem(ids[0], single, fixed) : null,
        fitTextItem(ids, fixed),
        connectable ? {
          label: "Add connected shape…", icon: "canvas-connect", disabled: fixed,
          onSelect: () => openConnectedQuickCreate(ids[0]),
        } : null,
        routingMenu(ids, fixed),
        ...(single ? reconnectMenus(ids[0], single, fixed) : []),
        { separator: true },
        {
          label: "Order", icon: "canvas-front", disabled: fixed,
          items: [
            { label: "Bring to front", shortcut: combo("mod+shift+]"), onSelect: () => store.arrange("front") },
            { label: "Bring forward", shortcut: combo("mod+]"), onSelect: () => store.arrange("forward") },
            { label: "Send backward", shortcut: combo("mod+["), onSelect: () => store.arrange("backward") },
            { label: "Send to back", shortcut: combo("mod+shift+["), onSelect: () => store.arrange("back") },
          ],
        },
        align,
        { label: "Auto layout…", icon: "canvas-layout", shortcut: combo("mod+alt+l"), disabled: readOnly, onSelect: openLayout },
        { label: "Tidy up", icon: "canvas-tidy", shortcut: combo("mod+alt+t"), disabled: readOnly, onSelect: () => store.tidy() },
        { label: "Tidy up lines", icon: "canvas-clean", shortcut: combo("mod+alt+e"), disabled: readOnly, onSelect: () => store.cleanConnectors() },
        { label: "Attach lines to the nearest side", icon: "canvas-connect", checked: state.settings?.facingPorts === true, disabled: readOnly,
          onSelect: () => store.setSettings({ facingPorts: state.settings?.facingPorts !== true }) },
        ids.length >= 2 ? { label: "Group", icon: "canvas-group", shortcut: combo("mod+g"), disabled: fixed, onSelect: () => store.group() } : null,
        hasGroup ? { label: "Ungroup", icon: "canvas-ungroup", shortcut: combo("mod+shift+g"), disabled: fixed, onSelect: () => store.ungroup() } : null,
        { label: "Put a boundary around it", icon: "canvas-group", shortcut: combo("mod+alt+g"), disabled: fixed, onSelect: () => store.wrapContainer() },
        { label: "Move into a boundary…", icon: "canvas-group", shortcut: combo("mod+alt+m"), disabled: fixed || !targets.length, items: targets },
        inContainer ? { label: "Remove from boundary", icon: "canvas-ungroup", shortcut: combo("mod+alt+u"), disabled: fixed, onSelect: () => store.removeFromContainer() } : null,
        container ? { label: "Fit to contents", icon: "canvas-fit-text", checked: m.containerFits(single), disabled: fixed,
          onSelect: () => store.setContainerFit(container, !m.containerFits(single)) } : null,
        {
          label: allLocked ? "Unlock" : "Lock", icon: allLocked ? "canvas-unlock" : "canvas-lock", shortcut: combo("mod+shift+l"),
          disabled: readOnly, onSelect: () => store.lock(!allLocked),
        },
        { separator: true },
        { label: "Copy style", icon: "canvas-style-copy", shortcut: combo("mod+alt+c"), disabled: !single || single.kind === "group", onSelect: copyStyle },
        { label: "Paste style", icon: "canvas-style-paste", shortcut: combo("mod+alt+v"), disabled: fixed || !styleClip, onSelect: pasteStyle },
        { separator: true },
        { label: "Zoom to selection", icon: "canvas-fit", shortcut: "2", onSelect: zoomSelection },
        { label: "Delete", icon: "canvas-delete", shortcut: mac ? "⌫" : "Delete", danger: true, disabled: fixed, onSelect: () => store.remove(ids) },
      ]);
    }

    function canvasMenu(at, client) {
      const readOnly = Boolean(layerBlock());
      return tidyMenu([
        { label: "Paste", icon: "canvas-paste", shortcut: combo("mod+v"), disabled: Boolean(editBlock()), onSelect: () => pasteFromMenu(at) },
        {
          label: "Add shape here…", icon: "canvas-add", shortcut: "/", disabled: readOnly,
          onSelect: () => openQuickCreate({ clientX: client.x, clientY: client.y, at }),
        },
        { separator: true },
        {
          label: "Select all", icon: "canvas-select-all", shortcut: combo("mod+a"), disabled: !hasContent(state.page),
          onSelect: () => {
            store.selectAll();
            announce(describeSelection());
          },
        },
        { label: "Zoom to fit", icon: "canvas-fit", shortcut: "0", onSelect: fitAll },
        { label: "Zoom to 100%", icon: "canvas-zoom-in", shortcut: "1", onSelect: zoomReset },
        { label: "Auto layout…", icon: "canvas-layout", shortcut: combo("mod+alt+l"), disabled: readOnly, onSelect: openLayout },
        { label: "Tidy up", icon: "canvas-tidy", shortcut: combo("mod+alt+t"), disabled: readOnly, onSelect: () => store.tidy() },
        { label: "Tidy up lines", icon: "canvas-clean", shortcut: combo("mod+alt+e"), disabled: readOnly, onSelect: () => store.cleanConnectors() },
        { label: "Attach lines to the nearest side", icon: "canvas-connect", checked: state.settings?.facingPorts === true, disabled: readOnly,
          onSelect: () => store.setSettings({ facingPorts: state.settings?.facingPorts !== true }) },
        { separator: true },
        { label: "Keyboard shortcuts", icon: "canvas-keyboard", shortcut: "?", onSelect: showShortcuts },
      ]);
    }

    function openContextMenu(client, world) {
      if (destroyed || !state.document || !state.page) return null;
      contextMenu?.close({ restore: false });
      const items = selectedIds().length ? selectionMenu(world) : canvasMenu(world, client);
      const label = selectedIds().length ? "Selection actions" : "Canvas actions";
      const menu = ui().menu(items, {
        point: client, label, returnFocus: svg,
        onClose: () => {
          if (contextMenu === menu) contextMenu = null;
        },
      });
      contextMenu = menu;
      return menu;
    }

    function onContextMenu(event) {
      if (destroyed || !state.document) return;
      event.preventDefault();
      if (gesture) cancelGesture();
      if (editing) commitEditor({ focus: false });
      quick?.pop.close({ restore: false });
      focusCanvas();
      const world = clientToWorld(event.clientX, event.clientY);
      const page = state.page;
      const hit = hitAt(page, world);
      if (hit) {
        if (!selectionSet().has(hit)) store.setSelection([hit]);
      } else {
        const ids = selectedIds(page);
        const frame = ids.length ? selectionFrame(page, ids) : null;
        if (!frame || frame.connector || !insideFrame(frame, world)) store.clearSelection();
      }
      openContextMenu({ x: event.clientX, y: event.clientY }, world);
    }

    function openContextMenuFromKeyboard() {
      const box = clientRect();
      const ids = selectedIds();
      const bounds = ids.length ? m.boundsOf(state.page, ids) : null;
      let [x, y] = bounds ? worldToClient((bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2) : [box.left + box.width / 2, box.top + box.height / 2];
      x = Math.min(Math.max(x, box.left + 8), box.right - 8);
      y = Math.min(Math.max(y, box.top + 8), box.bottom - 8);
      openContextMenu({ x, y }, clientToWorld(x, y));
    }

    function openConnectedQuickCreate(id) {
      const page = state.page;
      const bounds = page?.objects[id] ? m.boundsOf(page, [id]) : null;
      if (!bounds) return false;
      const [x, y] = worldToClient(bounds[2], (bounds[1] + bounds[3]) / 2);
      return openQuickCreate({ clientX: x + 12, clientY: y, connectFrom: id, auto: true });
    }

    // ---- Shortcut sheet ---------------------------------------------------------------

    function showShortcuts() {
      if (sheetOpen || destroyed) return;
      if (editing) commitEditor({ focus: false });
      quick?.pop.close({ restore: false });
      contextMenu?.close({ restore: false });
      const groups = m.canvasShortcutSheet();
      const body = dom.el("div", { class: "studio-shortcuts-body", tabindex: "0", role: "group", "aria-label": "Shortcut list" }, dom.el("div", { class: "studio-shortcuts-columns" }, groups.map((group, index) => {
        const id = `studioShortcutGroup${index}`;
        return dom.el("section", { class: "studio-shortcuts-group", "aria-labelledby": id },
          dom.el("h3", { id, class: "studio-shortcuts-title" }, group.title),
          dom.el("dl", { class: "studio-shortcuts-list" }, group.items.map((item) => dom.el("div", { class: "studio-shortcuts-row" },
            dom.el("dt", { class: "studio-shortcuts-label" }, item.label),
            dom.el("dd", { class: "studio-shortcuts-keys" }, item.combos.map((value, at) => [
              at ? dom.el("span", { class: "studio-shortcuts-sep", "aria-hidden": "true" }, "/") : null,
              dom.el("span", { class: "studio-shortcuts-combo" }, m.canvasComboKeys(value, { mac }).map((key) => dom.el("kbd", {}, key))),
            ]))))));
      })));
      sheetOpen = true;
      Promise.resolve(ui().dialog.modal({
        title: "Keyboard shortcuts",
        description: "These work while you are on the drawing. Everything the mouse does also works from the Outline and Format panels.",
        body,
        className: "studio-shortcuts",
        actions: [{ label: "Close", value: "close", primary: true, submit: true, autofocus: true }],
      })).finally(() => {
        sheetOpen = false;
      });
    }

    // ---- Key handlers -------------------------------------------------------------

    const PASSIVE_ACTIONS = new Set(["copy", "cut", "paste", "save"]);
    const REPEAT_SAFE = new Set(["nudge", "zoom-in", "zoom-out", "select-step", "undo", "redo", "delete"]);

    function runAction(action) {
      switch (action.type) {
        case "tool": chooseTool(action.tool, { lock: action.lock }); break;
        case "tool-lock": toggleToolLock(); break;
        case "find": return openFind();
        case "minimap": return toggleMinimap();
        case "escape": return escapeKey();
        case "delete": return deleteSelection();
        case "edit-text": return editSelected();
        case "nudge": nudge(action); break;
        case "select-step": stepSelection(action.step); break;
        case "shortcuts": showShortcuts(); break;
        case "quick-create": openQuickCreate({}); break;
        case "connect-next": return connectNext(action.direction);
        case "zoom-in": zoomStep(1); break;
        case "zoom-out": zoomStep(-1); break;
        case "zoom-fit": fitAll(); break;
        case "zoom-reset": zoomReset(); break;
        case "zoom-selection": zoomSelection(); break;
        case "undo": undo(); break;
        case "redo": redo(); break;
        case "copy": copyCommand({ native: true }); return false;
        case "cut": copyCommand({ native: true, cut: true }); return false;
        case "paste": pasteKey(); return false;
        case "duplicate": store.duplicate(); break;
        case "select-all":
          store.selectAll();
          announce(describeSelection());
          break;
        case "group": store.group(); break;
        case "ungroup": store.ungroup(); break;
        case "wrap-container": store.wrapContainer(); break;
        case "move-into-container": return openContainerTargets();
        case "remove-from-container": store.removeFromContainer(); break;
        case "lock": toggleLock(); break;
        case "arrange": store.arrange(action.action); break;
        case "auto-layout": openLayout(); break;
        case "tidy": store.tidy(); break;
        case "clean-connectors": store.cleanConnectors(); break;
        case "copy-style": copyStyle(); break;
        case "paste-style": pasteStyle(); break;
        default: return false;
      }
      return true;
    }

    function modifierKey(event) {
      return event.key === "Shift" || event.key === "Alt" || event.key === "Control" || event.key === "Meta";
    }

    function onKeyDown(event) {
      if (destroyed || !state.document || event.isComposing || event.target !== svg) return;
      if (gesture && modifierKey(event)) {
        queueMove(gesture.last.local, null, modsOf(event));
        return;
      }
      if (event.key === " " && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault();
        releaseOpeningFit();
        if (!spaceHeld) {
          spaceHeld = true;
          host.dataset.space = "true";
        }
        return;
      }
      if ((event.key === "F10" && event.shiftKey) || event.key === "ContextMenu") {
        event.preventDefault();
        if (!gesture) openContextMenuFromKeyboard();
        return;
      }
      const action = m.canvasKeyAction(event, { mac });
      if (!action) return;
      releaseOpeningFit();
      if (action.type === "save") {
        if (gesture) cancelGesture();
        return;
      }
      if (gesture && action.type !== "escape" && action.type !== "undo") {
        if (!PASSIVE_ACTIONS.has(action.type)) event.preventDefault();
        return;
      }
      if (event.repeat && !REPEAT_SAFE.has(action.type)) {
        if (!PASSIVE_ACTIONS.has(action.type)) event.preventDefault();
        return;
      }
      // Any other command between two presses of a tool key ends the double-press sequence.
      if (action.type !== "tool") lastToolKey = null;
      if (runAction(action) !== false) event.preventDefault();
    }

    function onKeyUp(event) {
      if (event.key === " ") {
        spaceHeld = false;
        delete host.dataset.space;
        return;
      }
      if (gesture && modifierKey(event)) queueMove(gesture.last.local, null, modsOf(event));
    }

    function canvasShown() {
      if (!state.document || !host.isConnected || host.getClientRects().length === 0) return false;
      const home = doc.getElementById("studioHome");
      return !home || home.hidden;
    }

    function onDocumentKey(event) {
      if (destroyed || event.defaultPrevented || event.isComposing || event.target === svg) return;
      if (find.open && event.key === "Escape" && !isTextField(event.target) && !event.target?.closest?.("dialog, [role='dialog'], [role='menu'], [role='alertdialog']")) {
        event.preventDefault();
        closeFind();
        return;
      }
      if (layoutSession && event.key === "Escape") {
        event.preventDefault();
        cancelLayout();
        return;
      }
      const action = m.canvasGlobalAction(event, { mac });
      if (!action || action.type === "save") return;
      const target = event.target;
      if (layoutSession && action.type === "undo" && layoutSession.panel.contains(target)) {
        event.preventDefault();
        cancelLayout();
        return;
      }
      if (isTextField(target) || target?.closest?.("dialog, [role='dialog'], [role='menu'], [role='alertdialog']")) return;
      if (!canvasShown()) return;
      event.preventDefault();
      if (action.type === "undo") undo();
      else if (action.type === "redo") redo();
      else if (action.type === "find") openFind();
      else if (action.type === "minimap") toggleMinimap();
    }

    function onWindowBlur() {
      middlePan = false;
      spaceHeld = false;
      delete host.dataset.space;
      if (gesture) cancelGesture();
    }

    // ---- Dock -----------------------------------------------------------------------
    //
    // A floating pill of tool buttons, top centre. One button is in the tab order (roving
    // tabindex); arrows, Home and End move between them. The shape button opens recent and common
    // shapes, and "More shapes…" asks the shell to show the library. When the stage is too narrow
    // for every button, the lowest-priority ones move to a "More tools" menu at the end.

    const dockButtons = new Map();
    let dockShapes = null;
    let dockShapesIcon = null;
    let dockLock = null;
    let dockMore = null;
    let dockMoreIcon = null;
    let dockMoreTool = undefined;
    let dockHidden = new Set();
    let dockWidth = -1;
    let dockPhone = false;
    let dockPop = null;
    let dockFocus = null;

    function dockTip(label, keys) {
      return dom.el("span", { class: "studio-dock-tip", "aria-hidden": "true" },
        dom.el("span", { class: "studio-dock-tip-label" }, label),
        keys ? dom.el("kbd", {}, keys) : null);
    }

    function dockItems() {
      return [...dock.querySelectorAll(".studio-dock-button")].filter((button) => !button.disabled && !button.hidden);
    }

    function setDockFocus(button, { focus = false } = {}) {
      if (!button) return;
      dockFocus = button;
      for (const item of dock.querySelectorAll(".studio-dock-button")) item.tabIndex = item === button ? 0 : -1;
      if (focus) button.focus({ preventScroll: true });
    }

    function onDockKey(event) {
      const items = dockItems();
      const index = items.indexOf(doc.activeElement);
      if (index < 0) return;
      let next = null;
      if (event.key === "ArrowRight" || event.key === "ArrowDown") next = items[(index + 1) % items.length];
      else if (event.key === "ArrowLeft" || event.key === "ArrowUp") next = items[(index - 1 + items.length) % items.length];
      else if (event.key === "Home") next = items[0];
      else if (event.key === "End") next = items[items.length - 1];
      else if (event.key === "Escape" && !dockPop) {
        event.preventDefault();
        focusCanvas();
        return;
      }
      if (!next) return;
      event.preventDefault();
      setDockFocus(next, { focus: true });
    }

    function closeDockPop() {
      dockPop?.close({ restore: false });
      dockPop = null;
    }

    // The Studio shell answers by showing the sidebar's Shapes tab with the library search focused.
    function showLibrary() {
      store.emit("show-library");
      if (doc.activeElement?.id !== "studioLibrarySearch") focusCanvas();
    }

    function openDockShapes(anchor = dockShapes) {
      if (dockPop) {
        closeDockPop();
        return;
      }
      const version = state.document?.version ?? 2;
      const recents = new Set(state.recentShapes ?? []);
      let items = [];
      try {
        items = m.canvasQuickCreateItems("", { recents: state.recentShapes ?? [], version, limit: 12,
          hidden: studio.packs?.hiddenIds?.() ?? [] }).filter((item) => item.ref !== "text");
      } catch {
        items = [];
      }
      const choose = (ref) => {
        closeDockPop();
        chooseTool("shape", { shape: ref });
        focusCanvas();
      };
      const grid = dom.el("div", { class: "studio-dock-shape-grid", role: "group", "aria-label": "Shapes" }, items.map((item) => dom.el("button", {
        type: "button", class: "studio-dock-shape", dataset: { ref: item.ref }, "aria-label": item.name,
        "aria-pressed": String(state.tool === "shape" && state.toolShape === item.ref),
        onClick: () => choose(item.ref),
      }, shapePreview(item.ref, 32), dom.el("span", { class: "studio-dock-shape-name" }, item.name),
      recents.has(item.ref) ? dom.el("span", { class: "studio-dock-shape-recent", "aria-hidden": "true" }) : null)));
      const more = dom.el("button", {
        type: "button", class: "studio-dock-more", id: "studioDockMoreShapes",
        onClick: () => {
          closeDockPop();
          showLibrary();
        },
      }, dom.icon("canvas-library", { size: 16 }), dom.el("span", {}, "More shapes…"));
      const heading = recents.size ? "Recent and common shapes" : "Common shapes";
      const content = dom.el("div", { class: "studio-dock-shapes" },
        dom.el("p", { class: "studio-dock-shapes-title" }, heading), grid, more);
      const buttons = () => [...content.querySelectorAll("button")];
      content.addEventListener("keydown", (event) => {
        const list = buttons();
        const at = list.indexOf(doc.activeElement);
        if (at < 0) return;
        const columns = 4;
        let next = -1;
        if (event.key === "ArrowRight") next = at + 1;
        else if (event.key === "ArrowLeft") next = at - 1;
        else if (event.key === "ArrowDown") next = at + columns >= list.length ? list.length - 1 : at + columns;
        else if (event.key === "ArrowUp") next = at - columns < 0 ? 0 : at - columns;
        else if (event.key === "Home") next = 0;
        else if (event.key === "End") next = list.length - 1;
        if (next < 0 && event.key !== "ArrowLeft") return;
        event.preventDefault();
        list[(next + list.length) % list.length]?.focus();
      });
      const box = anchor.getBoundingClientRect();
      const pop = ui().popover(content, {
        anchor, label: "Shapes", className: "studio-dock-pop", returnFocus: anchor,
        point: { x: box.left + box.width / 2 - 148, y: box.bottom + 10 },
        onClose: () => {
          if (dockPop === pop) dockPop = null;
        },
      });
      dockPop = pop;
      const current = content.querySelector("[aria-pressed='true']") ?? content.querySelector(".studio-dock-shape") ?? more;
      current.focus({ preventScroll: true });
    }

    function buildDock() {
      if (!dock) return;
      const parts = [];
      let group = null;
      for (const tool of m.canvasTools) {
        if (group && tool.group !== group) parts.push(dom.el("span", { class: "studio-dock-sep", "aria-hidden": "true" }));
        group = tool.group;
        const button = dom.el("button", {
          type: "button", class: "studio-dock-button", id: `studioTool-${tool.id}`, dataset: { tool: tool.id },
          "aria-label": `${tool.label} (${tool.key})`, "aria-keyshortcuts": tool.key, "aria-pressed": "false", tabindex: "-1",
          onClick: (event) => {
            setDockFocus(button);
            chooseTool(tool.id, { lock: event.shiftKey });
            if (event.detail > 0) focusCanvas();
          },
        }, dom.icon(tool.icon, { size: 18 }), dom.el("span", { class: "studio-dock-key", "aria-hidden": "true" }, tool.key), dockTip(tool.label, tool.key));
        dockButtons.set(tool.id, button);
        parts.push(button);
        if (tool.id === "diamond") {
          dockShapesIcon = dom.el("span", { class: "studio-dock-shapes-icon" }, dom.icon("tool-shapes", { size: 18 }));
          dockShapes = dom.el("button", {
            type: "button", class: "studio-dock-button studio-dock-shapes-button", id: "studioDockShapes", dataset: { tool: "shape" },
            "aria-label": "More shapes", "aria-haspopup": "dialog", "aria-expanded": "false", "aria-pressed": "false", tabindex: "-1",
            onClick: () => {
              setDockFocus(dockShapes);
              openDockShapes();
            },
          }, dockShapesIcon, dom.el("span", { class: "studio-dock-caret", "aria-hidden": "true" }), dockTip("More shapes", ""));
          parts.push(dockShapes);
        }
      }
      parts.push(dom.el("span", { class: "studio-dock-sep", "aria-hidden": "true" }));
      dockLock = dom.el("button", {
        type: "button", class: "studio-dock-button studio-dock-lock", id: "studioDockLock", "aria-label": "Keep the tool after use (Q)",
        "aria-keyshortcuts": "Q", "aria-pressed": "false", tabindex: "-1",
        onClick: (event) => {
          setDockFocus(dockLock);
          toggleToolLock();
          if (event.detail > 0) focusCanvas();
        },
      }, dom.icon("tool-unlock", { size: 18 }), dockTip("Keep the tool after use", "Q"));
      parts.push(dockLock);
      dockMoreIcon = dom.el("span", { class: "studio-dock-shapes-icon" }, dom.icon("tool-more", { size: 18 }));
      dockMore = dom.el("button", {
        type: "button", class: "studio-dock-button studio-dock-shapes-button studio-dock-more-tools", id: "studioDockMore",
        "aria-label": "More tools", "aria-haspopup": "menu", "aria-expanded": "false", tabindex: "-1", hidden: true,
        onClick: () => {
          setDockFocus(dockMore);
          openDockMore();
        },
      }, dockMoreIcon, dom.el("span", { class: "studio-dock-caret", "aria-hidden": "true" }), dockTip("More tools", ""));
      parts.push(dom.el("span", { class: "studio-dock-sep", "aria-hidden": "true", hidden: true }), dockMore);
      dock.replaceChildren(...parts);
      dock.classList.add("studio-dock-ready");
      listen(dock, "keydown", onDockKey);
      listen(dock, "focusin", (event) => {
        const button = event.target.closest?.(".studio-dock-button");
        if (button) setDockFocus(button);
      });
      // Keep the canvas focused when the pointer picks a tool.
      listen(dock, "pointerdown", (event) => {
        if (event.target.closest?.(".studio-dock-button")) event.preventDefault();
      });
      // The menu closes on any outside press, so remember whether this press on its button found it open.
      listen(root, "pointerdown", (event) => {
        dockMenuWasOpen = Boolean(dockMenu) && dockMore.contains(event.target);
      }, { capture: true });
    }

    let dockMenu = null;
    let dockMenuWasOpen = false;

    function openDockMore() {
      if (dockMenuWasOpen) {
        dockMenuWasOpen = false;
        return;
      }
      dockMenu?.close();
      const tool = state.tool ?? "select";
      const readOnly = dock.dataset.readonly === "true";
      const tools = [];
      const extras = [];
      for (const { id } of m.canvasDockEntries) {
        if (!dockHidden.has(id)) continue;
        const entry = m.canvasTool(id);
        if (entry) {
          tools.push({
            label: entry.label, icon: entry.icon, shortcut: entry.key, checked: tool === id,
            disabled: readOnly && id !== "select" && id !== "hand",
            onSelect: () => chooseTool(id),
          });
        } else if (id === "shape") {
          tools.push({ label: "More shapes…", icon: "tool-shapes", checked: tool === "shape", disabled: readOnly, onSelect: () => openDockShapes(dockMore) });
        } else if (id === "lock") {
          const locked = Boolean(state.toolLocked);
          extras.push({
            label: "Keep the tool after use", icon: locked ? "tool-lock" : "tool-unlock", shortcut: "Q", checked: locked,
            disabled: readOnly, onSelect: () => toggleToolLock(),
          });
        }
      }
      const items = tools.length && extras.length ? [...tools, { separator: true }, ...extras] : [...tools, ...extras];
      const menu = ui().menu(items, {
        anchor: dockMore, label: "More tools", returnFocus: dockMore, align: "end",
        onClose: () => {
          if (dockMenu === menu) dockMenu = null;
        },
      });
      dockMenu = menu;
    }

    /** Fits the dock to the stage: what does not fit moves to the "More tools" menu. */
    function layoutDock(force = false) {
      if (!dock || !dockMore) return;
      const width = size.width;
      const phone = host.closest("#diagramsView")?.dataset.phone === "true";
      if (!force && width === dockWidth && phone === dockPhone) return;
      dockWidth = width;
      dockPhone = phone;
      const { hidden, more } = m.canvasDockLayout(width - DOCK_MARGIN * 2);
      const next = new Set(hidden);
      if (phone) {
        for (const id of ["rect", "rounded", "ellipse", "diamond", "shape", "text", "lock"]) next.add(id);
        const core = ["select", "hand", "arrow", "line", "pen", "eraser"];
        for (const [index, id] of core.entries()) {
          if (m.canvasDockWidth(core.slice(0, index + 1), { more: true }) <= width - DOCK_MARGIN * 2) next.delete(id);
        }
      }
      const same = next.size === dockHidden.size && [...next].every((id) => dockHidden.has(id));
      if (same && !force) return;
      dockHidden = next;
      const buttonId = (button) => (button === dockShapes ? "shape" : button === dockLock ? "lock" : button.dataset.tool);
      const children = [...dock.children];
      for (const child of children) {
        if (child === dockMore) child.hidden = !more && !phone;
        else if (child.classList.contains("studio-dock-button")) child.hidden = dockHidden.has(buttonId(child));
      }
      // A divider shows only between two groups that both still have a button.
      children.forEach((child, index) => {
        if (!child.classList.contains("studio-dock-sep")) return;
        const shown = (node) => node.classList.contains("studio-dock-button") && !node.hidden;
        const before = children.slice(0, index).reverse();
        const lastBefore = before.find((node) => node.classList.contains("studio-dock-sep") ? !node.hidden : shown(node));
        child.hidden = !lastBefore || !shown(lastBefore) || !children.slice(index + 1).some(shown);
      });
      if (dockMenu) dockMenu.close({ restore: false });
      if (dockPop && dockShapes.hidden && !dockMore.contains(doc.activeElement)) closeDockPop();
      dockMoreTool = undefined;
      updateDock();
    }

    let dockShapeRef = null;
    function updateDock() {
      if (!dock || !dockLock) return;
      const tool = state.tool ?? "select";
      const readOnly = Boolean(editBlock()) && Boolean(state.document);
      dock.hidden = !state.document;
      dock.dataset.readonly = String(readOnly);
      for (const [id, button] of dockButtons) {
        const on = id === tool;
        button.setAttribute("aria-pressed", String(on));
        button.classList.toggle("is-active", on);
        button.disabled = readOnly && id !== "select" && id !== "hand";
      }
      const shapeOn = tool === "shape";
      dockShapes.setAttribute("aria-pressed", String(shapeOn));
      dockShapes.classList.toggle("is-active", shapeOn);
      dockShapes.disabled = readOnly;
      const ref = shapeOn ? state.toolShape : null;
      if (ref !== dockShapeRef) {
        dockShapeRef = ref;
        dockShapesIcon.replaceChildren(ref ? shapePreview(ref, 20) : dom.icon("tool-shapes", { size: 18 }));
        const name = ref ? m.resolveShape?.(ref)?.name ?? "Shape" : null;
        dockShapes.setAttribute("aria-label", name ? `Shapes: ${name}` : "More shapes");
        dockShapes.querySelector(".studio-dock-tip-label").textContent = name ?? "More shapes";
      }
      const locked = Boolean(state.toolLocked);
      dockLock.setAttribute("aria-pressed", String(locked));
      dockLock.classList.toggle("is-active", locked);
      dockLock.disabled = readOnly;
      const lockIcon = locked ? "tool-lock" : "tool-unlock";
      if (dockLock.dataset.icon !== lockIcon) {
        dockLock.dataset.icon = lockIcon;
        dockLock.querySelector("svg")?.replaceWith(dom.icon(lockIcon, { size: 18 }));
      }
      host.dataset.tool = tool;
      const hiddenTool = shapeOn ? (dockHidden.has("shape") ? "shape" : null) : dockHidden.has(tool) ? tool : null;
      if (dockMore && hiddenTool !== dockMoreTool) {
        dockMoreTool = hiddenTool;
        const entry = hiddenTool === "shape" ? { label: "Shapes", icon: "tool-shapes" } : m.canvasTool(hiddenTool ?? "");
        dockMore.classList.toggle("is-active", Boolean(entry));
        dockMore.setAttribute("aria-label", entry ? `More tools: ${entry.label}` : "More tools");
        dockMoreIcon.replaceChildren(dom.icon(entry?.icon ?? "tool-more", { size: 18 }));
      }
      const active = hiddenTool ? dockMore : shapeOn ? dockShapes : dockButtons.get(tool);
      if (!dock.contains(doc.activeElement)) setDockFocus(active ?? (dockFocus?.hidden ? null : dockFocus) ?? dockButtons.get("select"));
    }

    // ---- Store sync and wiring --------------------------------------------------------

    let lastPageId = state.pageId;

    function onState() {
      const previous = state;
      state = store.getState();
      const next = state;
      if (destroyed) return;
      const changedPage = next.pageId !== lastPageId;
      if (!next.document || !next.open) {
        if (find.open) resetFind();
        if (layoutSession) closeLayout(layoutSession, { restore: false });
        labelHints = new Map();
        if (gesture) cancelGesture();
        if (editing) cancelEditor();
        quick?.pop.close({ restore: false });
        contextMenu?.close({ restore: false });
        closeDockPop();
        hover = null;
      } else if (changedPage) {
        if (layoutSession) closeLayout(layoutSession, { restore: false });
        labelHints = new Map();
        if (gesture) cancelGesture();
        if (editing) cancelEditor();
        quick?.pop.close({ restore: false });
        hover = null;
      } else if (editing?.id && !next.page?.objects[editing.id]) {
        cancelEditor();
      }
      if (next.document?.id !== previous.document?.id) labelHints = new Map();
      if (layoutSession && next.document?.id !== previous.document?.id) closeLayout(layoutSession, { restore: false });
      lastPageId = next.pageId;
      if (hover && !next.page?.objects[hover]) hover = null;
      // A view set elsewhere (another panel, a remembered view) wins over any running animation.
      if (next.view !== previous.view && !m.canvasSameView(next.view, view)) {
        releaseOpeningFit();
        stopAnimation();
        endZoomBurst();
        view = m.canvasNormalView(next.view);
        schedule("view");
      }
      if (next.settings !== previous.settings) {
        applyTheme();
        schedule("view");
        schedule("scene");
        schedule("minimap");
      }
      if (next.document !== previous.document || next.page !== previous.page || next.preview !== previous.preview) schedule("scene");
      if (next.document !== previous.document || next.page !== previous.page) {
        schedule("minimap");
        if (find.open) {
          find.mark = null;
          schedule("ghost");
          if (changedPage && !find.navigating) {
            if (find.timer) root.clearTimeout(find.timer);
            find.timer = 0;
            refreshFind({ keep: false, currentOnly: find.scope.value === "all" });
          } else if (!changedPage) scheduleFind();
        }
      }
      if (next.tool !== previous.tool || next.toolShape !== previous.toolShape || next.toolLocked !== previous.toolLocked
        || next.recentShapes !== previous.recentShapes || next.file !== previous.file || next.document !== previous.document) {
        if (next.tool !== previous.tool) hover = hover && next.tool === "select" ? hover : null;
        updateDock();
      }
      schedule("overlay");
      updateEmptyHint();
    }

    function fitWhenSized() {
      measureHost();
      if (size.width > 0 && size.height > 0) {
        pendingFit = false;
        const target = fitBounds(pageBounds());
        settledFit = { view: target, width: size.width, height: size.height };
        if (reducedMotion()) {
          setView(target, { opening: true });
          return;
        }
        // Opening settles into place from slightly further out.
        commitView(m.canvasZoomAt(target, target.zoom * 0.94, [size.width / 2, size.height / 2]));
        setView(target, { animate: true, opening: true });
      } else {
        pendingFit = true;
      }
    }

    function onLoaded(payload) {
      resetFind();
      if (layoutSession) closeLayout(layoutSession, { restore: false });
      state = store.getState();
      labelHints = new Map();
      if (gesture) cancelGesture();
      if (editing) cancelEditor();
      hover = null;
      lastPageId = state.pageId;
      stopAnimation();
      view = m.canvasNormalView(state.view);
      schedule("view");
      if (payload?.preserveDrafts && payload.fitView === false) {
        // Restored sample contexts must show their objects in the same turn as the return action.
        dirty.scene = false;
        renderScene();
      } else schedule("scene");
      schedule("minimap");
      releaseOpeningFit();
      if (payload?.fitView !== false) fitWhenSized();
    }

    function revealPanelSelection() {
      const ids = state.selection ?? [];
      const frame = ids.length && selectionFrame(state.page, ids);
      if (!frame || !size.width || !size.height) return;
      const screen = m.canvasScreenFrame(view, frame.box, frame.rotation);
      const corners = m.canvasSelectionHandles(screen, { resize: false, rotate: false }).corners;
      const left = Math.min(...corners.map(point => point[0]));
      const top = Math.min(...corners.map(point => point[1]));
      const right = Math.max(...corners.map(point => point[0]));
      const bottom = Math.max(...corners.map(point => point[1]));
      const margin = Math.min(24, size.width / 4, size.height / 4);
      const shift = (start, end, extent) => end - start > extent - 2 * margin ? (start + end - extent) / 2
        : start < margin ? start - margin : end > extent - margin ? end - extent + margin : 0;
      const dx = shift(left, right, size.width);
      const dy = shift(top, bottom, size.height);
      if (dx || dy) setView({ x: view.x + dx / view.zoom, y: view.y + dy / view.zoom, zoom: view.zoom });
    }

    function onResize() {
      const before = size;
      measureHost();
      layoutDock();
      fitEmptyHint();
      if (panelWidthChange) {
        panelWidthChange = false;
        releaseOpeningFit();
        revealPanelSelection();
        schedule("view");
        schedule("overlay");
        schedule("minimap");
        return;
      }
      if (pendingFit && state.document) {
        fitWhenSized();
        return;
      }
      // Other paths measure the host too, so compare with the size the view was fitted to. Any view
      // change by the reader clears `settledFit`, so a running animation here is the opening one.
      const fitted = settledFit;
      if (fitted && state.document && (fitted.width !== size.width || fitted.height !== size.height)
        && (animation || m.canvasSameView(view, fitted.view))) {
        settledFit = { view: setView(fitBounds(pageBounds()), { opening: true }), width: size.width, height: size.height };
        return;
      }
      if (before.width !== size.width || before.height !== size.height) {
        schedule("view");
        schedule("overlay");
        schedule("minimap");
      }
    }

    const api = Object.freeze({
      clientToWorld: (clientX, clientY) => clientToWorld(clientX, clientY),
      worldToClient: (x, y) => worldToClient(x, y),
      size: () => {
        const { width, height } = measureHost();
        return { width, height };
      },
      focus: () => focusCanvas(),
      snapshot: () => {
        if (dirty.view) { dirty.view = false; applyView(); }
        if (dirty.scene) { dirty.scene = false; renderScene(); }
        return scene.cloneNode(true);
      },
      beginTextEdit: (id) => beginTextEdit(id),
      editText: (id) => beginTextEdit(id),
      suspendText,
      restoreText,
      openQuickCreate: ({ point, fromId } = {}) => {
        if (fromId && !point) return openConnectedQuickCreate(fromId);
        return openQuickCreate({ clientX: point?.x, clientY: point?.y, connectFrom: fromId });
      },
      placeFromLibrary: (ref, options) => placeFromLibrary(ref, options),
      dropPoint: (event) => dropPoint(event),
      setDragGhost: (ref) => setDragGhost(ref),
      showShortcuts: () => showShortcuts(),
      openLayout: () => openLayout(),
      stats: Object.freeze({
        get layouts() { return stats.layouts; },
        get layoutNodes() { return stats.layoutNodes; },
        get scaledFrames() { return stats.scaledFrames; },
        get zoomSettles() { return stats.zoomSettles; },
      }),
      view: Object.freeze({
        set: (value) => ({ ok: true, view: setView({ ...view, ...value }) }),
        fit: () => ({ ok: true, view: fit() }),
        fitSelection: () => ({ ok: true, view: fitSelection() }),
        zoomTo: (zoom = 1) => ({ ok: true, view: zoomTo(zoom) }),
        zoomIn: () => ({ ok: true, view: zoomStep(1) }),
        zoomOut: () => ({ ok: true, view: zoomStep(-1) }),
        get: () => view,
      }),
      destroy,
    });

    function destroy() {
      if (destroyed) return;
      if (find.timer) root.clearTimeout(find.timer);
      if (mini.drag && mini.canvas.hasPointerCapture?.(mini.drag.id)) mini.canvas.releasePointerCapture(mini.drag.id);
      mini.drag = null;
      if (layoutSession) closeLayout(layoutSession, { restore: false });
      if (gesture) cancelGesture();
      if (editing) cancelEditor();
      cancelPendingPaste();
      quick?.pop.close({ restore: false });
      contextMenu?.close({ restore: false });
      closeDockPop();
      dockMenu?.close({ restore: false });
      destroyed = true;
      stopAnimation();
      endZoomBurst();
      setLens(null);
      host.removeAttribute("data-culling");
      if (frameId) root.cancelAnimationFrame(frameId);
      frameId = 0;
      for (const cleanup of cleanups.splice(0)) {
        try {
          cleanup();
        } catch {
          // Keep tearing down.
        }
      }
      for (const node of added) node.remove();
      overlay.replaceChildren();
      guideLayer.replaceChildren();
      scene.replaceChildren();
      scene.removeAttribute("transform");
      if (dock) {
        dock.replaceChildren();
        dock.classList.remove("studio-dock-ready");
        dock.hidden = false;
        delete dock.dataset.readonly;
      }
      if (measureContext && m.setTextMeasurer) m.setTextMeasurer(null);
      for (const key of ["theme", "grid", "zoom", "tool", "gesture", "editing", "dropping", "space"]) delete host.dataset[key];
      for (const name of ["--studio-grid-dot", "background-size", "background-position"]) host.style.removeProperty(name);
      host.classList.remove("studio-canvas-ready");
      if (store.canvas === api) store.canvas = null;
      mounts.delete(svg);
    }

    // ---- Start ----------------------------------------------------------------------

    buildDock();
    cleanups.push(store.subscribe(onState));
    cleanups.push(store.on("loaded", onLoaded));
    cleanups.push(store.on("packs", () => {
      const next = m.packRegistryVersion?.();
      if (next === undefined || next !== packsVersion) {
        packsVersion = next;
        previews.clear();
        cache.clear();
        scene.replaceChildren();
        scenePage = null;
        labelBoxes = new WeakMap();
        labelHints = new Map();
        schedule("scene");
      }
      schedule("overlay");
      schedule("minimap");
      if (find.open) refreshFind({ select: false });
      quick?.refresh?.();
      updateDock();
    }));
    cleanups.push(store.on("focus-canvas", () => focusCanvas()));
    cleanups.push(store.on("edit-text", (payload) => beginTextEdit(typeof payload === "string" ? payload : payload?.id)));
    cleanups.push(store.on("quick-create", (payload) => api.openQuickCreate(payload ?? {})));
    cleanups.push(store.on("show-shortcuts", () => showShortcuts()));
    cleanups.push(store.on("find", () => openFind()));
    cleanups.push(store.on("minimap", () => toggleMinimap()));
    cleanups.push(store.on("auto-layout", () => openLayout()));
    cleanups.push(store.on("tidy-status", (message) => {
      tidyStatus.textContent = message;
      tidyStatus.hidden = !message;
    }));
    cleanups.push(store.on("gesture", (payload) => {
      if (payload?.open === false && gesture?.sg && !gesture.sg.open) cancelGesture();
    }));
    cleanups.push(store.on("container-membership", () => {
      membershipAnnouncement = true;
      root.requestAnimationFrame(() => { membershipAnnouncement = false; });
    }));
    listen(svg, "pointerdown", onPointerDown);
    listen(svg, "pointermove", onPointerMove);
    listen(svg, "pointerup", onPointerUp);
    listen(svg, "pointercancel", onPointerCancel);
    listen(svg, "lostpointercapture", onLostCapture);
    listen(svg, "pointerleave", onPointerLeave);
    listen(svg, "blur", () => { middlePan = false; });
    for (const type of ["mousedown", "mouseup", "auxclick"]) listen(svg, type, onSurfaceMouse);
    listen(svg, "dblclick", onDoubleClick);
    listen(svg, "wheel", onWheel, { passive: false });
    // A zoom out scales the canvas below the size of its host for a moment. The host's uncovered edge
    // is still canvas: presses, moves, the wheel, double-clicks and the context menu there take the
    // same path as on the drawing. (A gesture captures the pointer on the canvas itself, so the
    // host's own lost capture of a touch is not a cancelled gesture.)
    const onSurface = (handler) => (event) => {
      if (event.target === host) handler(event);
    };
    listen(host, "pointerdown", onSurface(onPointerDown));
    listen(host, "pointermove", onSurface(onPointerMove));
    listen(host, "pointerup", onSurface(onPointerUp));
    listen(host, "pointercancel", onSurface(onPointerCancel));
    listen(host, "pointerleave", onPointerLeave);
    for (const type of ["mousedown", "mouseup", "auxclick"]) listen(host, type, onSurface(onSurfaceMouse));
    listen(host, "dblclick", onSurface(onDoubleClick));
    listen(host, "wheel", onSurface(onWheel), { passive: false });
    listen(host, "contextmenu", onSurface(onContextMenu));
    listen(svg, "contextmenu", onContextMenu);
    listen(svg, "keydown", onKeyDown);
    listen(svg, "keyup", onKeyUp);
    listen(find.panel, "keydown", onFindKey);
    listen(find.input, "input", () => { find.query = find.input.value; scheduleFind(); });
    listen(find.case, "change", () => { if (!flushFind()) refreshFind(); find.input.focus({ preventScroll: true }); });
    listen(find.scope, "change", () => { if (!flushFind()) refreshFind({ keep: false }); find.input.focus({ preventScroll: true }); });
    listen(findPrevious, "click", () => moveFind(-1));
    listen(findNext, "click", () => moveFind(1));
    listen(findClose, "click", () => closeFind());
    listen(mini.canvas, "pointerdown", onMinimapDown);
    listen(mini.canvas, "pointermove", onMinimapMove);
    listen(mini.canvas, "pointerup", onMinimapEnd);
    listen(mini.canvas, "pointercancel", onMinimapEnd);
    listen(mini.canvas, "lostpointercapture", onMinimapEnd);
    listen(mini.canvas, "keydown", onMinimapKey);
    listen(miniClose, "click", () => toggleMinimap());
    listen(dropZone, "dragenter", onDragOver);
    listen(dropZone, "dragover", onDragOver);
    listen(dropZone, "dragleave", onDragLeave);
    listen(dropZone, "drop", onDrop);
    listen(doc, "keydown", onDocumentKey);
    listen(doc, "paste", onPasteEvent);
    listen(doc, "copy", onClipboardWrite);
    listen(doc, "cut", onClipboardWrite);
    listen(root, "blur", onWindowBlur);
    if (store?.on) cleanups.push(store.on("inspector-layout", (payload) => {
      if (host.closest("#diagramsView")?.dataset.narrow !== "true") {
        panelWidthChange = payload?.open === true;
        if (panelWidthChange) {
          measureHost();
          revealPanelSelection();
        }
      }
    }));
    if (typeof root.ResizeObserver === "function") {
      const observer = new root.ResizeObserver(onResize);
      observer.observe(host);
      if (dock) observer.observe(dock);
      const pages = doc.getElementById("studioPages");
      if (pages) observer.observe(pages);
      cleanups.push(() => observer.disconnect());
    } else {
      listen(root, "resize", onResize);
    }
    if (doc.fonts?.ready) void doc.fonts.ready.then(fitEmptyHint);
    if (typeof root.MutationObserver === "function" && doc.body) {
      const observer = new root.MutationObserver(applyTheme);
      observer.observe(doc.body, { attributes: true, attributeFilter: ["class"] });
      cleanups.push(() => observer.disconnect());
    }
    for (const id of ["forced-colors: active", "prefers-reduced-motion: reduce"]) {
      const query = root.matchMedia?.(`(${id})`);
      if (query?.addEventListener) {
        listen(query, "change", () => {
          applyTheme();
          schedule("overlay");
          schedule("minimap");
        });
      }
    }

    applyTheme();
    measureHost();
    layoutDock(true);
    updateDock();
    updateEmptyHint();
    findCount();
    if (state.document && m.canvasSameView(m.canvasNormalView(state.view), m.canvasNormalView(undefined))) fitWhenSized();
    schedule("view");
    schedule("scene");
    schedule("overlay");
    schedule("minimap");
    return api;
  }

  studio.canvas = Object.freeze({ mount, MIME, MIME_NAME, MIME_KEY });
})(window);
