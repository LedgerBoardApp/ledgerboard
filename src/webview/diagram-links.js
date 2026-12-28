(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = Object.assign(factory(null), { forDiagram: (diagram) => factory({ LedgerBoardDiagram: diagram }) });
  else root.LedgerBoardDiagramLinks = factory(root);
})(typeof window !== "undefined" ? window : globalThis, function (root) {
  "use strict";

  const SVG = "http://www.w3.org/2000/svg";
  const BATCH = 8;
  const CACHE = 200;
  const PADDING = 4;

  function mark(name) {
    if (root?.ledgerboardStartupProfile === true || root?.document?.body?.dataset.ledgerboardProfile === "true") {
      root.performance.mark(`ledgerboard:diagram-picture-${name}`);
    }
  }

  function metadata(source) {
    if (typeof source !== "string" || source.length > 4 * 1024 * 1024) return null;
    let data;
    let version;
    try {
      if (/^\s*\[/.test(source)) {
        const end = source.indexOf("\n");
        const header = JSON.parse(end < 0 ? source : source.slice(0, end));
        if (source.startsWith("\uFEFF") || !Array.isArray(header) || header.length !== 3
          || header[0] !== "ledgerdraw" || header[1] !== 2 || !header[2] || typeof header[2] !== "object") return null;
        data = header[2];
        version = 2;
        if (Object.keys(data).some((key) => !["id", "title", "tickets", "d", "x"].includes(key))) return null;
      } else {
        data = JSON.parse(source);
        if (data?.version !== 1) return null;
        version = 1;
      }
    } catch {
      return null;
    }
    if (typeof data.id !== "string" || !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(data.id)
      || typeof data.title !== "string" || data.title.length > 4096
      || (data.tickets !== undefined && (!Array.isArray(data.tickets) || data.tickets.length > 500
        || data.tickets.some((id) => typeof id !== "string" || !/^AO-[0-9]{3,}$/.test(id))))) return null;
    return { id: data.id, title: data.title, tickets: [...new Set(data.tickets ?? [])], version };
  }

  function nameOf(file) {
    return String(file?.name ?? file?.path?.split("/").at(-1) ?? "").replace(/\.(ledgerdraw|ledger\.json)$/i, "");
  }

  function prefersDark(settings) {
    if (settings?.theme === "dark") return true;
    if (settings?.theme === "light") return false;
    const doc = root?.document;
    if (!doc) return false;
    if (["light", "dark"].includes(doc.documentElement?.dataset.theme)) return doc.documentElement.dataset.theme === "dark";
    const body = doc.body;
    if (!body) return false;
    if (body.classList.contains("vscode-high-contrast-light") || body.classList.contains("vscode-light")) return false;
    return body.classList.contains("vscode-dark") || body.classList.contains("vscode-high-contrast");
  }

  function iconInfo(page, id) {
    const D = root?.LedgerBoardDiagram;
    const object = page.objects[id];
    if (object?.kind !== "shape") return null;
    const definition = D?.resolveShape?.(object.shape);
    if (!definition?.geometry?.some((path) => path.icon || path.svg)) return null;
    const geometry = D.shapeGeometry?.(object.shape, object.box[2], object.box[3], D.shapeParams?.(object));
    const paths = new Set();
    let bounds = null;
    for (const [index, path] of definition.geometry.entries()) {
      const image = geometry?.paths[index]?.image;
      if (path.svg && image) {
        const { x, y, width, height } = image;
        bounds = bounds ? [Math.min(bounds[0], x), Math.min(bounds[1], y), Math.max(bounds[2], x + width), Math.max(bounds[3], y + height)]
          : [x, y, x + width, y + height];
        continue;
      }
      const transform = geometry?.paths[index]?.transform;
      if (!path.icon || !transform) continue;
      paths.add(geometry.paths[index].d);
      const [vx, vy, width, height] = path.icon.viewBox;
      const x = transform.x + vx * transform.scale;
      const y = transform.y + vy * transform.scale;
      const right = x + width * transform.scale;
      const bottom = y + height * transform.scale;
      bounds = bounds ? [Math.min(bounds[0], x), Math.min(bounds[1], y), Math.max(bounds[2], right), Math.max(bounds[3], bottom)] : [x, y, right, bottom];
    }
    if (!bounds) return null;
    const cx = (bounds[0] + bounds[2]) / 2;
    const cy = (bounds[1] + bounds[3]) / 2;
    const center = D.localToWorld?.(object, [cx, cy]) ?? [object.box[0] + cx, object.box[1] + cy];
    return { id, paths, bounds, cx, cy, center, extent: Math.max(bounds[2] - bounds[0], bounds[3] - bounds[1]) };
  }

  function textVisible(record, scale, minimum = 4) {
    return record.tag === "text" && Number(record.attrs?.["font-size"] ?? 14) * scale >= minimum;
  }

  function hasText(record) {
    return typeof record.text === "string" && record.text.trim() !== "" || Boolean(record.children?.some(hasText));
  }

  function hasVisibleLabel(record, scale) {
    return textVisible(record, scale, 5) && hasText(record) || Boolean(record.children?.some((child) => hasVisibleLabel(child, scale)));
  }

  function cloudBoundary(object) {
    if (object?.kind !== "shape") return false;
    const ref = object.shape ?? "";
    if (/^(?:cloud-boundaries|azure-groups|aws-groups)\./.test(ref)) return true;
    if (!/^(?:azure|aws|gcp|google|google-cloud|az)\./.test(ref)) return false;
    const D = root?.LedgerBoardDiagram;
    return D?.resolveShape?.(ref)?.container === true;
  }

  function touchesTarget(point, target) {
    const D = root?.LedgerBoardDiagram;
    if (target.icon) {
      const local = D.worldToLocal?.(target.object, point) ?? [point[0] - target.object.box[0], point[1] - target.object.box[1]];
      const [left, top, right, bottom] = target.icon.bounds;
      return local[0] >= left - 2 && local[0] <= right + 2 && local[1] >= top - 2 && local[1] <= bottom + 2;
    }
    if (!D.nodeOutline || !D.distanceToPolyline) return false;
    return D.distanceToPolyline(point, D.nodeOutline(target.object), true) <= 2;
  }

  function iconTree(points, axis = 0) {
    if (!points.length) return null;
    points.sort((a, b) => a.center[axis] - b.center[axis] || a.center[1 - axis] - b.center[1 - axis]);
    const middle = Math.floor(points.length / 2);
    return { point: points[middle], axis, left: iconTree(points.slice(0, middle), 1 - axis), right: iconTree(points.slice(middle + 1), 1 - axis) };
  }

  function nearestIcon(tree, icon) {
    // Beyond this radius even the largest factor fits; the tree need not inspect more distant icons.
    let distance = icon.extent * 1.4 / 0.8;
    function visit(node) {
      if (!node) return;
      if (node.point.id !== icon.id) {
        distance = Math.min(distance, Math.hypot(icon.center[0] - node.point.center[0], icon.center[1] - node.point.center[1]));
      }
      const difference = icon.center[node.axis] - node.point.center[node.axis];
      const near = difference < 0 ? node.left : node.right;
      const far = difference < 0 ? node.right : node.left;
      visit(near);
      if (Math.abs(difference) < distance) visit(far);
    }
    visit(tree);
    return distance;
  }

  function endpointShift(page, object, end, toward, icon, factor) {
    const D = root?.LedgerBoardDiagram;
    if (!icon || factor <= 1 || typeof end?.[0] !== "string" || !D?.endpointPosition) return null;
    const attached = D.endpointPosition(page, end, toward);
    if (!attached) return null;
    const point = D.worldToLocal?.(object, [attached.x, attached.y]) ?? [attached.x - object.box[0], attached.y - object.box[1]];
    let dx = point[0] - icon.cx;
    let dy = point[1] - icon.cy;
    if (!dx && !dy) {
      const next = D.worldToLocal?.(object, [attached.x + attached.dx, attached.y + attached.dy]) ?? [point[0] + attached.dx, point[1] + attached.dy];
      dx = next[0] - point[0];
      dy = next[1] - point[1];
    }
    if (!dx && !dy) return null;
    const halfWidth = (icon.bounds[2] - icon.bounds[0]) * factor / 2;
    const halfHeight = (icon.bounds[3] - icon.bounds[1]) * factor / 2;
    const length = Math.min(dx ? halfWidth / Math.abs(dx) : Infinity, dy ? halfHeight / Math.abs(dy) : Infinity);
    const edge = D.localToWorld?.(object, [icon.cx + dx * length, icon.cy + dy * length])
      ?? [object.box[0] + icon.cx + dx * length, object.box[1] + icon.cy + dy * length];
    const x = Number((edge[0] - attached.x).toFixed(2));
    const y = Number((edge[1] - attached.y).toFixed(2));
    return x || y ? [x, y] : null;
  }

  function pointsAt(value) {
    return value.trim().split(/[\s,]+/).map(Number);
  }

  function moveNumbers(value, move) {
    let index = 0;
    return value.replace(/-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi, (number) => {
      const position = index++;
      const shift = move(Math.floor(position / 2), position % 2);
      return shift ? String(Number((Number(number) + shift).toFixed(2))) : number;
    });
  }

  function movePath(value, start, end, all = false) {
    return value.split(/(?=[Mm])/).map((part) => {
      const count = (part.match(/-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi) ?? []).length / 2;
      return moveNumbers(part, (point, axis) => {
        if (all) return start?.[axis] ?? 0;
        if (point === 0 || (point === 1 && part.includes("C") && start)) return start?.[axis] ?? 0;
        if (point === count - 1 || (point === count - 2 && part.includes("C") && end)) return end?.[axis] ?? 0;
        return 0;
      });
    }).join("");
  }

  function moveHead(record, shift) {
    if (!shift) return record;
    const attrs = { ...record.attrs };
    if (record.tag === "circle") {
      attrs.cx = String(Number((Number(attrs.cx) + shift[0]).toFixed(2)));
      attrs.cy = String(Number((Number(attrs.cy) + shift[1]).toFixed(2)));
    } else if (attrs.points) {
      attrs.points = moveNumbers(attrs.points, (_, axis) => shift[axis]);
    } else if (attrs.d) {
      attrs.d = movePath(attrs.d, shift, null, true);
    }
    return { ...record, attrs };
  }

  function moveConnector(record, page, icons, factors) {
    const object = page.objects[record.attrs?.["data-object-id"]];
    if (!["arrow", "line"].includes(object?.kind)) return record;
    const shifts = [endpointShift(page, page.objects[object.from?.[0]], object.from, object.to, icons.get(object.from?.[0]), factors.get(object.from?.[0]) ?? 1),
      endpointShift(page, page.objects[object.to?.[0]], object.to, object.from, icons.get(object.to?.[0]), factors.get(object.to?.[0]) ?? 1)];
    if (!shifts.some(Boolean)) return record;
    const children = [...record.children];
    const main = children.findIndex((child) => (child.tag === "polyline" && child.attrs?.points) || (child.tag === "path" && child.attrs?.d));
    if (main < 0) return record;
    const attrs = { ...children[main].attrs };
    if (attrs.points) {
      const points = pointsAt(attrs.points);
      const count = points.length / 2;
      attrs.points = moveNumbers(attrs.points, (point, axis) => point === 0 ? shifts[0]?.[axis] ?? 0 : point === count - 1 ? shifts[1]?.[axis] ?? 0 : 0);
    } else if (attrs.d) attrs.d = movePath(attrs.d, ...shifts);
    children[main] = { ...children[main], attrs };
    const heads = children.map((child, index) => ({ child, index })).filter(({ child, index }) =>
      index > main && ["polyline", "polygon", "circle", "path"].includes(child.tag) && (child.attrs?.points || child.attrs?.d || child.attrs?.cx));
    const style = object.style ?? {};
    const start = style.arrowStart && style.arrowStart !== "none";
    const end = style.arrowEnd ? style.arrowEnd !== "none" : (style.arrowhead ?? (object.kind === "arrow" ? "end" : "none")) === "end";
    const order = [start ? shifts[0] : null, end ? shifts[1] : null].filter((_, index) => index === 0 ? start : end);
    heads.forEach(({ child, index }, head) => { if (order[head]) children[index] = moveHead(child, order[head]); });
    return { ...record, children };
  }

  function decorateIcons(records, page, { dark = false, compact = false, scale = 1, iconOf = (id) => iconInfo(page, id) } = {}) {
    const icons = new Map();
    for (const record of records) {
      const id = record.attrs?.["data-object-id"];
      const icon = id && iconOf(id);
      if (icon) icons.set(id, { ...icon, shown: compact && hasVisibleLabel(record, scale) });
    }
    const factors = new Map();
    if (compact) {
      const enlarged = [...icons.values()].filter((icon) => !icon.shown);
      if (enlarged.length) {
        const tree = iconTree([...icons.values()]);
        for (const icon of enlarged) {
          const factor = icon.extent > 0 ? Math.floor(Math.min(1.4, Math.max(1, 0.8 * nearestIcon(tree, icon) / icon.extent)) * 10000) / 10000 : 1;
          factors.set(icon.id, factor);
        }
      }
    }
    const drawing = (record, owner) => {
      const id = record.attrs?.["data-object-id"] ?? owner;
      const icon = icons.get(id);
      const factor = factors.get(id) ?? 1;
      let attrs = record.attrs;
      let children = record.children?.map((child) => drawing(child, id));
      if (icon && record.tag === "path" && attrs?.transform && icon.paths.has(attrs.d) && factor !== 1) {
        attrs = { ...attrs, transform: `translate(${icon.cx} ${icon.cy}) scale(${factor}) translate(${-icon.cx} ${-icon.cy}) ${attrs.transform}` };
      }
      if (icon && dark && record.attrs?.["data-object-id"] === id && icon.paths.size) {
        const [x, y] = page.objects[id].box;
        const width = (icon.bounds[2] - icon.bounds[0]) * factor * 0.9;
        const height = (icon.bounds[3] - icon.bounds[1]) * factor * 0.9;
        children = [{ tag: "rect", attrs: { "data-icon-tile": "true", x: String(x + icon.cx - width / 2), y: String(y + icon.cy - height / 2),
          width: String(width), height: String(height), rx: String(8 * factor), fill: "var(--tile)", stroke: "none" } }, ...children];
      }
      return children ? { ...record, attrs, children } : { ...record, attrs };
    };
    return records.map((record) => compact ? moveConnector(drawing(record), page, icons, factors) : drawing(record));
  }

  function describeThumbnail(source, dark, themeOverride = {}) {
    const D = root?.LedgerBoardDiagram;
    if (typeof source !== "string" || !D?.readDiagram || !D.renderPage) return { kind: "unreadable" };
    let read;
    try { read = D.readDiagram(source); } catch { return { kind: "unreadable" }; }
    if (read?.kind !== "editable") return { kind: "unsupported" };
    const document = read.document;
    const page = document.pages?.[document.pageOrder?.[0]];
    const meta = { pages: document.pageOrder.length, tickets: document.tickets ?? [] };
    if (!page) return { kind: "blank", ...meta };
    const theme = { ...(dark ? D.darkTheme : D.lightTheme), ...(root?.document ? { boundaryFill: "var(--card)" } : {}), ...themeOverride };
    let records;
    let bounds;
    try {
      records = D.renderPage(page, { theme, version: document.version });
      bounds = D.pageBounds?.(page) ?? null;
    } catch {
      return { kind: "unreadable" };
    }
    if (!records.length || !bounds) return { kind: "blank", ...meta };
    const width = Math.max(1, bounds[2] - bounds[0]);
    const height = Math.max(1, bounds[3] - bounds[1]);
    const pad = Math.max(PADDING, Math.max(width, height) * 0.025);
    const viewBox = [bounds[0] - pad, bounds[1] - pad, width + pad * 2, height + pad * 2]
      .map((value) => Number(value.toFixed(2))).join(" ");
    const scale = Math.min(220 / (width + pad * 2), 112 / (height + pad * 2));
    const icons = new Map();
    const iconOf = (id) => {
      if (!icons.has(id)) icons.set(id, iconInfo(page, id));
      return icons.get(id);
    };
    const targets = Object.entries(page.objects).flatMap(([id, object]) => {
      const icon = iconOf(id);
      return icon || cloudBoundary(object) ? [{ id, object, icon }] : [];
    });
    const connected = (object) => {
      if (!["arrow", "line"].includes(object?.kind)) return false;
      return [object.from, object.to].some((end, index) => {
        if (!Array.isArray(end)) return false;
        const target = typeof end[0] === "string" && targets.find(item => item.id === end[0]);
        if (target) return true;
        if (!targets.length) return false;
        const position = D.endpointPosition?.(page, end, index ? object.from : object.to);
        return position && targets.some(candidate => touchesTarget([position.x, position.y], candidate));
      });
    };
    const minimum = (id) => {
      const object = page.objects[id];
      if (cloudBoundary(object) || connected(object)) return 7;
      if (object?.kind === "shape" && object.shape === "basic.frame" && object.text) return 3;
      if (["arrow", "line"].includes(object?.kind) && object.text?.trim().length <= 3) return 3;
      return iconOf(id) ? 5 : 4;
    };
    const minimums = new Map();
    const minimumOf = (id) => {
      if (!minimums.has(id)) minimums.set(id, minimum(id));
      return minimums.get(id);
    };
    const drawing = (record, owner) => {
      const id = record.attrs?.["data-object-id"] ?? owner;
      const hiddenLabel = () => Number(page.objects[id]?.style?.fontSize ?? 14) * scale < minimumOf(id);
      if (record.tag === "text" && !textVisible(record, scale, minimumOf(id))) return null;
      let attrs = record.attrs;
      if (attrs?.["data-label-leader"] === "true" && hiddenLabel()) return null;
      if (record.tag === "rect" && attrs?.["data-label-halo"] === "true") {
        if (hiddenLabel()) return null;
        attrs = { ...attrs, fill: "var(--diagram-picture-paper, var(--lilac-3))" };
      }
      const stroke = attrs?.stroke;
      const painted = ["path", "polyline", "rect", "ellipse", "polygon", "line", "circle"].includes(record.tag)
        && typeof stroke === "string" && !["none", "transparent"].includes(stroke);
      if (painted && !(record.tag === "path" && attrs.transform) && Number(attrs["stroke-width"] ?? 1) > 0) {
        const object = page.objects[id];
        const connector = object?.kind === "arrow" || object?.kind === "line";
        const floor = connector ? 1.4 : 1;
        const width = Math.max(floor, Number(attrs["stroke-width"] ?? 1) * scale);
        attrs = { ...attrs, "stroke-width": String(Number(width.toFixed(2))), "vector-effect": "non-scaling-stroke" };
      }
      return record.children ? { ...record, attrs, children: record.children.map((child) => drawing(child, id)).filter(Boolean) } : { ...record, attrs };
    };
    const decorated = decorateIcons(records, page, { dark, compact: true, scale, iconOf });
    return { kind: "drawing", viewBox, background: theme?.background ?? "transparent", records: decorated.map((record) => drawing(record)).filter(Boolean), ...meta };
  }

  function svgRecord(record) {
    const node = root.document.createElementNS(SVG, record.tag);
    for (const [key, value] of Object.entries(record.attrs ?? {})) {
      if (value === undefined || value === null || /^on/i.test(key) || key === "style") continue;
      node.setAttribute(key, String(value));
    }
    if (record.text !== undefined) node.textContent = String(record.text);
    for (const child of record.children ?? []) node.append(svgRecord(child));
    return node;
  }

  function svg(description, name, { className = "", hidden = false } = {}) {
    const node = root.document.createElementNS(SVG, "svg");
    node.setAttribute("viewBox", description.kind === "drawing" ? description.viewBox : "0 0 20 20");
    node.setAttribute("preserveAspectRatio", "xMidYMid meet");
    if (className) node.setAttribute("class", className);
    if (hidden) { node.setAttribute("aria-hidden", "true"); node.setAttribute("focusable", "false"); }
    else {
      node.setAttribute("role", "img");
      node.setAttribute("aria-label", `${name}: ${description.kind === "drawing" ? "first page" : "diagram preview unavailable"}`);
    }
    if (description.kind === "drawing") for (const record of description.records) node.append(svgRecord(record));
    else {
      const path = root.document.createElementNS(SVG, "path");
      path.setAttribute("d", "M5 2.8h6.5L15 6.3v11H5zM11.5 2.8v3.5H15M8 9h4M8 12h4");
      path.setAttribute("fill", "none");
      path.setAttribute("stroke", "currentColor");
      path.setAttribute("stroke-width", "1.3");
      node.append(path);
    }
    return node;
  }

  function create({ post, getSample, onChange, landing = false }) {
    let sequence = 0;
    let refreshSequence = 0;
    let refreshPending = null;
    let refreshAgain = null;
    let scheduled = null;
    let polling = null;
    let themeObserver = null;
    let lastTheme = prefersDark();
    let sampleMode = false;
    let initialized = false;
    let board = "";
    let rootAvailable = true;
    let folderExists = true;
    let rootLabel = "";
    const pending = new Map();
    const cache = new Map();
    const files = new Map();
    let linkedCache = null;
    const thumbnails = new Map();
    const reads = new Map();
    let observed = new WeakMap();
    const intersections = new Map();
    let observer = null;
    let paintQueue = Promise.resolve();
    let signature = "";

    function request(type, data = {}) {
      const requestId = `board-diagram-${++sequence}`;
      return new Promise((resolve) => {
        const timer = root.setTimeout(() => { pending.delete(requestId); resolve({ ok: false, code: "timeout", message: "The diagrams folder did not respond." }); }, 15_000);
        pending.set(requestId, { resolve, timer });
        post({ type, requestId, ...data });
      });
    }
    if (!landing) root.LedgerBoardDiagramLinksRequest = request;

    function handle(message) {
      if (message?.type === "diagramResult" && pending.has(message.requestId)) {
        const target = pending.get(message.requestId);
        pending.delete(message.requestId);
        root.clearTimeout(target.timer);
        target.resolve(message);
        return true;
      }
      if (message?.type === "diagramChanged" && !sampleMode && initialized) {
        const file = files.get(message.fileId);
        cache.delete(message.fileId);
        if (file) file.modified = `${file.modified ?? ""}:changed:${++sequence}`;
        void refresh({ fileId: message.fileId });
        return false;
      }
      if (message?.type === "diagramTreeChanged" && !sampleMode) {
        root.LedgerBoardDiagram?.invalidateProjectIconFragments?.();
        if (initialized) void refresh();
        return false;
      }
      return false;
    }

    function sampleFiles() {
      const sample = getSample?.();
      return sample?.diagrams?.() ?? [];
    }

    function key(file) {
      return `${file.fileId}:${file.modified ?? ""}`;
    }

    function remember(file, value) {
      const cached = cache.get(file.fileId);
      if (cached?.key === key(file)) return cached;
      const record = { key: key(file), file, value };
      cache.delete(file.fileId);
      cache.set(file.fileId, record);
      while (cache.size > CACHE) cache.delete(cache.keys().next().value);
      return record;
    }

    function normalize(file, value) {
      const title = value?.version === 2 ? nameOf(file) || value.title : value?.title || nameOf(file);
      return { ...file, ...value, title, tickets: value?.tickets ?? file.tickets ?? [], readable: Boolean(value) };
    }

    async function source(file) {
      if (!file?.fileId) return null;
      if (sampleMode) {
        const assets = root.LedgerBoardDiagramAssets;
        if (!assets.loadModel().exampleObjects) await assets.loadThumbnailsAsync();
        return getSample()?.source?.(file.fileId) ?? null;
      }
      const id = key(file);
      if (reads.has(id)) return reads.get(id);
      const promise = request("diagramRead", { fileId: file.fileId }).then((reply) =>
        reply?.ok && typeof reply.file?.source === "string" ? reply.file.source : null).finally(() => reads.delete(id));
      reads.set(id, promise);
      return promise;
    }

    function read(file) {
      if (!file?.fileId) return Promise.resolve({ ok: false, code: "missing" });
      return request("diagramRead", { fileId: file.fileId });
    }

    function notify() {
      const next = `${rootAvailable}:${folderExists}:${list().map((file) => `${file.fileId}:${file.modified ?? ""}:${file.title}:${file.tickets.join(",")}`).join("|")}`;
      if (signature === next) return;
      signature = next;
      mark("notify-start");
      onChange?.();
      mark("notify-end");
    }

    async function refresh({ fileId } = {}) {
      if (fileId) cache.delete(fileId);
      if (refreshPending) {
        if (fileId) refreshAgain = { fileId };
        else refreshAgain ??= {};
        return refreshPending.then(() => refreshPending ?? undefined);
      }
      const turn = ++refreshSequence;
      const work = (async () => {
        if (sampleMode) {
          sampleIndex();
          notify();
          return;
        }
        const reply = await request("diagramLinks", { boardOnly: true });
        if (turn !== refreshSequence) return;
        if (!reply?.ok) {
          if (rootAvailable) rootAvailable = false;
          notify();
          return;
        }
        rootAvailable = reply.rootAvailable !== false;
        folderExists = reply.folderExists !== false;
        rootLabel = reply.rootLabel ?? "";
        const entries = Array.isArray(reply.entries) ? reply.entries.filter((item) => item.type === "file" && item.fileId) : [];
        const ids = new Set(entries.map((item) => item.fileId));
        for (const id of files.keys()) if (!ids.has(id)) { files.delete(id); cache.delete(id); linkedCache = null; }
        for (const entry of entries) {
          const old = files.get(entry.fileId);
          const file = { ...entry, title: old?.title ?? nameOf(entry), tickets: old?.tickets ?? [], readable: old?.readable ?? false };
          if (old && old.modified === entry.modified && old.path === entry.path) continue;
          files.set(entry.fileId, file);
          linkedCache = null;
        }
        const todo = entries.filter((entry) => !cache.has(entry.fileId) || cache.get(entry.fileId).key !== key(entry));
        for (let index = 0; index < todo.length; index += BATCH) {
          const chunk = todo.slice(index, index + BATCH);
          const values = await Promise.all(chunk.map(async (entry) => ({ entry, source: await source(entry) })));
          if (turn !== refreshSequence) return;
          for (const { entry, source } of values) {
            if (source === null) continue;
            const data = metadata(source);
            remember(entry, data);
            files.set(entry.fileId, normalize(entry, data));
            linkedCache = null;
          }
        }
        notify();
      })();
      const done = work.finally(() => {
        if (refreshPending !== done) return;
        refreshPending = null;
        const again = refreshAgain;
        refreshAgain = null;
        if (again) void refresh(again);
      });
      refreshPending = done;
      return refreshPending;
    }

    function list() {
      return [...files.values()].sort((a, b) => String(a.path).localeCompare(String(b.path), undefined, { numeric: true }));
    }

    function linked(id) {
      if (!rootAvailable || !folderExists) return [];
      if (!linkedCache) {
        linkedCache = new Map();
        for (const file of list()) for (const ticket of file.tickets ?? []) {
          if (!linkedCache.has(ticket)) linkedCache.set(ticket, []);
          linkedCache.get(ticket).push(file);
        }
      }
      return linkedCache.get(id) ?? [];
    }
    function find(fileId) { return files.get(fileId) ?? null; }

    function sampleIndex() {
      files.clear();
      linkedCache = null;
      for (const entry of sampleFiles()) {
        const name = entry.name || `${entry.title}.ledgerdraw`;
        const file = { ...entry, fileId: entry.id, name, path: name };
        files.set(file.fileId, normalize(file, { id: entry.id, title: entry.title, tickets: entry.tickets, version: 2 }));
      }
      rootAvailable = true;
      folderExists = true;
    }

    function start(identity, { sample = false, poll = false } = {}) {
      if (!landing) {
        if (root.LedgerBoardDiagramLinksProject !== identity) root.LedgerBoardDiagram?.invalidateProjectIconFragments?.();
        root.LedgerBoardDiagramLinksProject = identity;
      }
      if (!themeObserver && root.MutationObserver) {
        themeObserver = new root.MutationObserver(() => {
          const dark = prefersDark();
          if (dark === lastTheme) return;
          lastTheme = dark;
          for (const art of root.document.querySelectorAll("[data-diagram-file]")) {
            if (!observed.has(art)) continue;
            const file = files.get(art.dataset.diagramFile);
            if (file) paint(art, file, { dark });
          }
        });
        themeObserver.observe(root.document.documentElement, { attributes: true, attributeFilter: ["data-theme", "class"] });
        themeObserver.observe(root.document.body, { attributes: true, attributeFilter: ["class"] });
      }
      if (sample !== sampleMode || board !== identity) {
        if (sample !== sampleMode || identity !== board) {
          files.clear(); cache.clear(); reads.clear(); signature = "";
          linkedCache = null;
          rootAvailable = true; folderExists = true;
          ++refreshSequence;
          refreshPending = null;
          refreshAgain = null;
          initialized = false;
        }
        sampleMode = sample;
        board = identity;
        if (sampleMode) sampleIndex();
      }
      if (initialized && scheduled === null) return;
      initialized = true;
      if (scheduled !== null) return;
      scheduled = root.requestAnimationFrame(() => {
        scheduled = root.setTimeout(() => { scheduled = null; void refresh(); }, 0);
      });
      if (poll && !polling) polling = root.setInterval(() => {
        if (!sampleMode && root.document.visibilityState !== "hidden" && initialized) void refresh();
      }, 3000);
    }

    function reset() {
      if (!landing) {
        root.LedgerBoardDiagram?.invalidateProjectIconFragments?.();
        root.LedgerBoardDiagramLinksProject = null;
      }
      files.clear();
      cache.clear();
      reads.clear();
      linkedCache = null;
      signature = "";
      rootAvailable = true;
      folderExists = false;
      rootLabel = "";
      initialized = false;
      board = null;
      if (polling) root.clearInterval(polling);
      polling = null;
      ++refreshSequence;
      refreshPending = null;
      refreshAgain = null;
      if (scheduled !== null) {
        root.cancelAnimationFrame(scheduled);
        root.clearTimeout(scheduled);
        scheduled = null;
      }
    }

    function set(file, source, { modified } = {}) {
      const data = metadata(source);
      if (!file?.fileId || !data) return;
      const next = normalize({ ...files.get(file.fileId), ...file, modified: modified ?? `local:${++sequence}` }, data);
      files.set(file.fileId, next);
      linkedCache = null;
      remember(next, data);
      notify();
    }

    function apply(file, id, linked) {
      const current = files.get(file.fileId);
      if (!current) return;
      const tickets = new Set(current.tickets);
      if (linked) tickets.add(id); else tickets.delete(id);
      const next = { ...current, tickets: [...tickets] };
      files.set(file.fileId, next);
      linkedCache = null;
      notify();
    }

    function themeKey(file, dark) {
      const current = files.get(file?.fileId) ?? file;
      return `${file?.fileId}:${current?.modified ?? ""}:${dark ? "dark" : "light"}`;
    }

    function queued(task) {
      const next = paintQueue.then(task);
      paintQueue = next.catch(() => {}).then(() => root.LedgerBoardDiagramAssets.breathe());
      return next;
    }

    async function describe(file, dark) {
      if (!file?.fileId) return { kind: "unreadable" };
      const key = themeKey(file, dark);
      if (thumbnails.has(key)) return thumbnails.get(key);
      if (reads.has(`thumbnail:${key}`)) return reads.get(`thumbnail:${key}`);
      const promise = (async () => {
        const value = await source(file);
        if (value === null) return { kind: "unreadable" };
        return queued(async () => {
          const assets = root.LedgerBoardDiagramAssets;
          const D = assets.loadModel();
          let read;
          try { read = D.readDiagram(value); } catch { return { kind: "unreadable" }; }
          if (read.kind !== "editable") return { kind: "unsupported" };
          const document = read.document;
          if (!document.pages?.[document.pageOrder?.[0]] || !Object.keys(document.pages[document.pageOrder[0]].objects).length) {
            return { kind: "blank", pages: document.pageOrder.length, tickets: document.tickets ?? [] };
          }
          await assets.loadThumbnailsAsync();
          await assets.registerThumbnailPacks(document);
          mark(`draw-start:${file.fileId}`);
          const description = describeThumbnail(value, dark, landing ? { stroke: "var(--wire)", text: "var(--ink)" } : {});
          mark(`draw-end:${file.fileId}`);
          if (description.kind !== "unreadable") {
            thumbnails.delete(key);
            thumbnails.set(key, description);
            while (thumbnails.size > CACHE) thumbnails.delete(thumbnails.keys().next().value);
          }
          return description;
        });
      })().finally(() => reads.delete(`thumbnail:${key}`));
      reads.set(`thumbnail:${key}`, promise);
      return promise;
    }

    function paint(node, file, { dark = prefersDark(), label = file?.title || nameOf(file), immediate = false } = {}) {
      if (!node || !file?.fileId) return;
      const current = files.get(file.fileId) ?? file;
      const signature = themeKey(current, dark);
      const previous = observed.get(node);
      if (previous?.key === signature) return;
      observer?.unobserve(node);
      intersections.delete(node);
      const state = { key: signature };
      observed.set(node, state);
      if (!landing || !node.querySelector("svg")) {
        node.dataset.thumb = "loading";
        node.replaceChildren();
      }
      const apply = () => {
        if (observed.get(node) !== state || !node.isConnected) return;
        void describe(current, dark).then((description) => {
          if (observed.get(node) !== state || !node.isConnected) return;
          node.dataset.thumb = description.kind;
          const staticArt = landing && node.querySelector("svg[data-landing-art]") && !Number(current.modified ?? 0);
          if (!staticArt || description.kind !== "drawing") node.replaceChildren(svg(description, label));
        });
      };
      if (thumbnails.has(signature)) { apply(); return; }
      if (immediate || !root.IntersectionObserver) { apply(); return; }
      if (!observer) observer = new root.IntersectionObserver((entries) => {
        for (const entry of entries) {
          if (!entry.target.isConnected) {
            observer.unobserve(entry.target);
            intersections.delete(entry.target);
            continue;
          }
          if (!entry.isIntersecting) continue;
          observer.unobserve(entry.target);
          const callback = intersections.get(entry.target);
          intersections.delete(entry.target);
          callback?.();
        }
      }, { rootMargin: "240px 0px" });
      intersections.set(node, apply);
      observer.observe(node);
    }

    function invalidatePictures() {
      thumbnails.clear();
      observed = new WeakMap();
      for (const art of root.document.querySelectorAll("[data-diagram-file]")) {
        const file = files.get(art.dataset.diagramFile);
        if (file) paint(art, file);
      }
    }
    if (!landing) root.LedgerBoardDiagramLinksInvalidate = invalidatePictures;

    return { start, reset, refresh, handle, list, linked, find, source, read, request, set, apply, paint, describe, prefersDark, invalidatePictures,
      available: () => rootAvailable, folder: () => folderExists, label: () => rootLabel };
  }

  return { metadata, nameOf, prefersDark, describeThumbnail, decorateIcons, svg, create };
});
