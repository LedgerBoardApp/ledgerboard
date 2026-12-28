(function defineProjectFiles(root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.LedgerBoardProjectFiles = api;
})(globalThis, function createProjectFiles() {
  "use strict";

  const BOARD = ["BOARD.md", "KANBAN-CONFIG.md", "KANBAN-HISTORY.md"];
  const MAX_TOTAL = 64 * 1024 * 1024;
  const MAX_DIAGRAM = 4 * 1024 * 1024;
  const MAX_ENTRIES = 65535;
  const MAX_DIRECTORY = 64 * 1024 * 1024;
  const ICON_ENTRIES = 12000;
  const ICON_DIRECTORY = 2 * 1024 * 1024;
  const ICON_ARCHIVE = 32 * 1024 * 1024;
  const ICON_TOTAL = 16 * 1024 * 1024;
  const ICON_FILE = 256 * 1024;
  const ICON_FILES = 4096;
  const ZIP_ERROR = "This ZIP copy could not be opened.";
  const OTHER = "Drop a LedgerBoard diagram, a ZIP copy, the files of a project, or an Azure, AWS or Google Cloud icon set.";
  const canonical = new Map(BOARD.map((name) => [name.toLowerCase(), name]));
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const diagramDecoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const cp437 = [
    0x00c7, 0x00fc, 0x00e9, 0x00e2, 0x00e4, 0x00e0, 0x00e5, 0x00e7, 0x00ea, 0x00eb, 0x00e8, 0x00ef, 0x00ee, 0x00ec, 0x00c4, 0x00c5,
    0x00c9, 0x00e6, 0x00c6, 0x00f4, 0x00f6, 0x00f2, 0x00fb, 0x00f9, 0x00ff, 0x00d6, 0x00dc, 0x00a2, 0x00a3, 0x00a5, 0x20a7, 0x0192,
    0x00e1, 0x00ed, 0x00f3, 0x00fa, 0x00f1, 0x00d1, 0x00aa, 0x00ba, 0x00bf, 0x2310, 0x00ac, 0x00bd, 0x00bc, 0x00a1, 0x00ab, 0x00bb,
    0x2591, 0x2592, 0x2593, 0x2502, 0x2524, 0x2561, 0x2562, 0x2556, 0x2555, 0x2563, 0x2551, 0x2557, 0x255d, 0x255c, 0x255b, 0x2510,
    0x2514, 0x2534, 0x252c, 0x251c, 0x2500, 0x253c, 0x255e, 0x255f, 0x255a, 0x2554, 0x2569, 0x2566, 0x2560, 0x2550, 0x256c, 0x2567,
    0x2568, 0x2564, 0x2565, 0x2559, 0x2558, 0x2552, 0x2553, 0x256b, 0x256a, 0x2518, 0x250c, 0x2588, 0x2584, 0x258c, 0x2590, 0x2580,
    0x03b1, 0x00df, 0x0393, 0x03c0, 0x03a3, 0x03c3, 0x00b5, 0x03c4, 0x03a6, 0x0398, 0x03a9, 0x03b4, 0x221e, 0x03c6, 0x03b5, 0x2229,
    0x2261, 0x00b1, 0x2265, 0x2264, 0x2320, 0x2321, 0x00f7, 0x2248, 0x00b0, 0x2219, 0x00b7, 0x221a, 0x207f, 0x00b2, 0x25a0, 0x00a0,
  ];
  const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
    for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ value >>> 1 : value >>> 1;
    return value >>> 0;
  });

  function invalid(message = ZIP_ERROR, code = "invalid-zip") {
    return Object.assign(new Error(message), { code });
  }

  function pathOf(value) {
    if (typeof value !== "string" || !value || value.includes("\0")) throw invalid();
    const path = value.normalize("NFC").replaceAll("\\", "/");
    if (path.startsWith("/") || path.split("/").some((part) => part.includes(":") || part !== "." && /^[. ]+$/.test(part))) throw invalid();
    return path.split("/").filter((part) => part && part !== ".").join("/");
  }

  function boardName(path) {
    return canonical.get(path.split("/").at(-1).toLowerCase());
  }

  function diagramPath(path) {
    return /^diagrams(?:\/[^/]+)+\.(?:ledgerdraw|ledger\.json)$/i.test(path);
  }

  function packPath(path) {
    return /^diagrams\/packs\/[^/]+\.ledgerpack\.json$/i.test(path);
  }

  function iconProvider(path) {
    const value = String(path || "").toLowerCase();
    if (/azure|microsoft|icon-service-/.test(value)) return "azure";
    if (/aws|amazon|architecture-service-icons|architecture-group-icons|resource-icons|category-icons_|(?:^|\/)(?:arch_|res_)/.test(value)) return "aws";
    if (/google|gcp|unique icons|category icons|pubsub|secret_manager|cloud_(?:run|storage|sql|functions|load_balancing)|bigquery|vertexai|memorystore|gke/.test(value)) return "google";
    return null;
  }

  function iconPath(path) {
    return /\.svg$/i.test(path) && !metadata(path);
  }

  function folderPath(path, root) {
    if (root === null || root && !path.startsWith(`${root}/`)) return null;
    const relative = root ? path.slice(root.length + 1) : path;
    return /^diagrams(?:\/[^/]+)*$/.test(relative) ? relative : null;
  }

  function metadata(path) {
    return path.split("/").some((part) => part.toUpperCase() === "__MACOSX" || part.toUpperCase() === ".DS_STORE" || part.startsWith("._"));
  }

  function nameOf(file) {
    return typeof file?.webkitRelativePath === "string" && file.webkitRelativePath ? file.webkitRelativePath : file?.name || "";
  }

  function diagramName(file) {
    const source = file.source || "";
    const name = String(file.name || "Untitled diagram").replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-");
    if (/\.(?:ledgerdraw|ledger\.json)$/i.test(name)) return name;
    const stem = name.replace(/\.[^.]+$/, "") || "Untitled diagram";
    return `${stem.slice(0, 100)}.${source.trimStart().startsWith("[") ? "ledgerdraw" : "ledger.json"}`;
  }

  function dropTarget(event, sample, dialog, editing) {
    const target = event.target?.closest ? event.target : event.target?.parentElement;
    if (sample) return {};
    const card = target?.closest(".kanban-card-shell, .kanban-card");
    if (card) {
      const ticket = card.matches(".kanban-card") ? card.dataset.cardId : card.querySelector(".kanban-card")?.dataset.cardId;
      return ticket ? { ticket, node: card } : {};
    }
    const report = target?.closest("[data-analytics-card-id], [data-overview-card-id]");
    if (report) {
      const ticket = report.dataset.analyticsCardId || report.dataset.overviewCardId;
      return ticket ? { ticket, node: report } : {};
    }
    const panel = dialog && target?.closest("#cardDialog");
    return panel && editing ? { ticket: editing, node: panel } : {};
  }

  async function dropped({ direct = [], items = [] }) {
    if (!items.length) return direct;
    const result = [];
    const folders = [];
    let count = 0;
    async function visit(entry, prefix = "") {
      if (++count > MAX_ENTRIES) throw new Error("This folder has too many files. Choose a ZIP copy or just the project files.");
      if (entry.isDirectory) {
        const path = prefix ? `${prefix}/${entry.name}` : entry.name;
        folders.push(path);
        const reader = entry.createReader();
        for (;;) {
          const children = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
          if (!children.length) break;
          for (const child of children) await visit(child, path);
        }
      } else if (entry.isFile) {
        const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
        if (prefix) Object.defineProperty(file, "webkitRelativePath", { value: `${prefix}/${file.name}`, configurable: true });
        result.push(file);
      }
    }
    for (const item of items) {
      if (item.entry?.isDirectory) await visit(item.entry);
      else if (item.file) result.push(item.file);
      else if (item.entry?.isFile) await visit(item.entry);
    }
    if (folders.length) result.folders = folders;
    return result.length ? result : direct;
  }

  function rootOf(paths) {
    const roots = new Set(paths.filter((path) => boardName(path) === BOARD[0]).map((path) => path.split("/").slice(0, -1).join("/")));
    if (roots.size > 1) throw invalid("This copy has more than one BOARD.md.", "duplicate-import-file");
    return roots.size ? [...roots][0] : null;
  }

  function rawRoot(paths) {
    const board = rootOf(paths);
    if (board !== null) return board;
    const roots = new Set(paths.filter(boardName).map((path) => path.split("/").slice(0, -1).join("/")));
    if (roots.size > 1) return null;
    return roots.size ? [...roots][0] : null;
  }

  function projectPath(path, root) {
    if (root === null || root === "" && path.includes("/") && !path.startsWith("diagrams/")) return null;
    if (root && !path.startsWith(`${root}/`)) return null;
    const relative = root ? path.slice(root.length + 1) : path;
    const board = boardName(relative);
    if (board && relative.split("/").length === 1) return board;
    if (diagramPath(relative) || packPath(relative)) return relative;
    return null;
  }

  function add(target, path, value) {
    if (target.has(path)) throw invalid(`${path} appears more than once in this project.`, "duplicate-import-file");
    target.set(path, value);
  }

  function text(bytes, diagram = false) {
    return (diagram ? diagramDecoder : decoder).decode(bytes);
  }

  function filename(bytes) {
    try { return decoder.decode(bytes); }
    catch (error) {
      if (!(error instanceof TypeError)) throw error;
      return Array.from(bytes, (byte) => byte < 128 ? String.fromCharCode(byte) : String.fromCodePoint(cp437[byte - 128])).join("");
    }
  }

  function diagram(source) {
    if (typeof source !== "string") return false;
    if (/^\s*\[\s*"ledgerdraw"\s*,/.test(source)) {
      try {
        const header = JSON.parse(source.split("\n", 1)[0].trim());
        return Array.isArray(header) && Number.isSafeInteger(header[1]) && header[1] > 0
          && (header.length === 2 || header.length === 3 && header[2] && typeof header[2] === "object" && !Array.isArray(header[2]));
      } catch { return false; }
    }
    if (!/^\s*\{/.test(source)) return false;
    try {
      const value = JSON.parse(source);
      return Boolean(value && Number.isSafeInteger(value.version) && value.version > 0 && typeof value.id === "string"
        && /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(value.id) && typeof value.title === "string"
        && value.pages && typeof value.pages === "object" && !Array.isArray(value.pages) && Object.keys(value.pages).length
        && Array.isArray(value.pageOrder) && value.pageOrder.length);
    } catch { return false; }
  }

  async function bytes(file, start = 0, end = file.size) {
    if (file.data instanceof Uint8Array) return file.data.subarray(start, end);
    return new Uint8Array(await file.slice(start, end).arrayBuffer());
  }

  async function memory(file) {
    if (file.data instanceof Uint8Array || file.size > MAX_TOTAL) return file;
    return { name: file.name, size: file.size, data: await bytes(file), ...(typeof file.slice === 'function' ? { slice: file.slice.bind(file) } : {}) };
  }

  async function magic(file) {
    if (!file || file.size < 4) return false;
    const value = await bytes(file, 0, 4);
    return value[0] === 0x50 && value[1] === 0x4b && [0x03, 0x05, 0x07].includes(value[2]) && [0x04, 0x06, 0x08].includes(value[3]);
  }

  function u16(data, offset) { return data[offset] | data[offset + 1] << 8; }
  function u32(data, offset) { return (data[offset] | data[offset + 1] << 8 | data[offset + 2] << 16 | data[offset + 3] << 24) >>> 0; }

  function crc(data) {
    let value = 0xffffffff;
    for (const byte of data) value = crcTable[(value ^ byte) & 255] ^ value >>> 8;
    return (value ^ 0xffffffff) >>> 0;
  }

  async function inflate(data, size) {
    if (typeof DecompressionStream !== "function") throw invalid("This browser cannot open a deflated ZIP copy.");
    const stream = new ReadableStream({ start(controller) { controller.enqueue(data); controller.close(); } });
    const reader = stream.pipeThrough(new DecompressionStream("deflate-raw")).getReader();
    const chunks = [];
    let length = 0;
    try {
      for (;;) {
        const next = await reader.read();
        if (next.done) break;
        length += next.value.length;
        if (length > size) { await reader.cancel(); throw invalid(); }
        chunks.push(next.value);
      }
    } catch (error) {
      if (error?.code === "invalid-zip") throw error;
      throw invalid();
    } finally { reader.releaseLock(); }
    if (length !== size) throw invalid();
    const output = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) { output.set(chunk, offset); offset += chunk.length; }
    return output;
  }

  function flag(value) {
    if (value & 0x41) throw invalid("This ZIP copy is encrypted.");
    return value;
  }

  async function directory(file, icons = false) {
    if (file.size < 22) throw invalid();
    if (icons && file.size > ICON_ARCHIVE) throw invalid("This icon ZIP is too large.", "icon-too-large");
    const tail = await bytes(file, Math.max(0, file.size - 65557), file.size);
    let end = -1;
    for (let index = tail.length - 22; index >= 0; index--) {
      if (u32(tail, index) === 0x06054b50 && index + 22 + u16(tail, index + 20) === tail.length) { end = index; break; }
    }
    if (end < 0 || u16(tail, end + 4) || u16(tail, end + 6) || u16(tail, end + 8) !== u16(tail, end + 10)) throw invalid();
    const count = u16(tail, end + 10);
    const length = u32(tail, end + 12);
    const offset = u32(tail, end + 16);
    if (count === 0xffff || length === 0xffffffff || offset === 0xffffffff) throw invalid("This ZIP copy is too large.");
    if (count > (icons ? ICON_ENTRIES : MAX_ENTRIES) || length > (icons ? ICON_DIRECTORY : MAX_DIRECTORY) || offset + length > Math.max(0, file.size - 65557) + end) {
      throw invalid(icons ? "This icon ZIP has too many entries or is too large." : "This ZIP copy is too large.", icons ? "icon-too-large" : "invalid-zip");
    }
    const directory = await bytes(file, offset, offset + length);
    const entries = [];
    const folderPaths = new Set();
    let position = 0;
    for (let index = 0; index < count; index++) {
      if (position + 46 > directory.length || u32(directory, position) !== 0x02014b50) throw invalid();
      const flags = u16(directory, position + 8);
      const method = u16(directory, position + 10);
      const checksum = u32(directory, position + 16);
      const compressed = u32(directory, position + 20);
      const size = u32(directory, position + 24);
      const nameLength = u16(directory, position + 28);
      const extra = u16(directory, position + 30);
      const comment = u16(directory, position + 32);
      const disk = u16(directory, position + 34);
      const local = u32(directory, position + 42);
      if (disk || local >= offset || position + 46 + nameLength + extra + comment > directory.length) throw invalid();
      const name = directory.subarray(position + 46, position + 46 + nameLength);
      const value = filename(name);
      const path = pathOf(value);
      const folder = value.endsWith("/") || value.endsWith("\\");
      if (!metadata(path)) {
        if (folder) folderPaths.add(path);
        else entries.push({ path, flags, method, checksum, compressed, size, local });
      }
      position += 46 + nameLength + extra + comment;
    }
    if (position !== directory.length) throw invalid();
    return { entries, folderPaths, offset };
  }

  async function readEntry(file, entry, offset, icon = false) {
    flag(entry.flags);
    if (entry.method !== 0 && entry.method !== 8) throw invalid(icon ? "This icon ZIP uses an unsupported method." : "This ZIP copy uses an unsupported method.");
    if (entry.local + 30 > offset) throw invalid();
    const header = await bytes(file, entry.local, entry.local + 30);
    if (u32(header, 0) !== 0x04034b50 || u16(header, 8) !== entry.method) throw invalid();
    flag(u16(header, 6));
    const nameLength = u16(header, 26);
    const start = entry.local + 30 + nameLength + u16(header, 28);
    if (nameLength && entry.local + 30 + nameLength <= offset) {
      const name = await bytes(file, entry.local + 30, entry.local + 30 + nameLength);
      if (pathOf(filename(name)) !== entry.path) throw invalid();
    } else if (!nameLength) throw invalid();
    if (start + entry.compressed > offset || entry.method === 0 && entry.compressed !== entry.size
      || entry.compressed > (icon ? ICON_FILE * 2 : MAX_TOTAL * 2)) throw invalid();
    const data = await bytes(file, start, start + entry.compressed);
    const unpacked = entry.method === 8 ? await inflate(data, entry.size) : data;
    if (unpacked.length !== entry.size || crc(unpacked) !== entry.checksum) throw invalid();
    return unpacked;
  }

  async function iconArchive(file) {
    if (file.size > ICON_ARCHIVE) throw invalid("This icon ZIP is too large.", "icon-too-large");
    const input = await memory(file);
    const { entries, offset } = await directory(input, true);
    const pictures = entries.filter(entry => iconPath(entry.path));
    const seen = new Set();
    const usable = [];
    let total = 0;
    let skipped = 0;
    for (const entry of pictures) {
      const key = entry.path.normalize("NFC").toLowerCase();
      if (seen.has(key)) throw invalid("This icon ZIP has duplicate filenames.", "duplicate-icon");
      seen.add(key);
      flag(entry.flags);
      if (entry.size > ICON_FILE) { skipped++; continue; }
      total += entry.size;
      if (total > ICON_TOTAL) throw invalid("This icon ZIP is too large.", "icon-too-large");
      usable.push(entry);
    }
    if (pictures.length > ICON_FILES) throw invalid("This icon ZIP has too many pictures.", "icon-too-large");
    return {
      entries: usable, skipped, provider: iconProvider(file.name) || pictures.map(entry => iconProvider(entry.path)).find(Boolean) || null,
      read: async entry => {
        if (!usable.includes(entry)) throw invalid();
        try { return text(await readEntry(input, entry, offset, true), true); }
        catch (error) { if (error instanceof TypeError) throw invalid(`${entry.path} is not UTF-8 text.`, "file-encoding"); throw error; }
      },
    };
  }

  async function zip(file, parsed) {
    const input = await memory(file);
    const { entries, folderPaths, offset } = parsed ?? await directory(input);
    const root = rootOf(entries.map((entry) => entry.path));
    if (root === null) throw invalid("This ZIP copy has no BOARD.md.", "missing-bundle-file");
    const selected = new Map();
    for (const entry of entries) {
      const path = projectPath(entry.path, root);
      if (path) add(selected, path, entry);
    }
    let total = 0;
    for (const entry of selected.values()) {
      total += entry.size;
      if (total > MAX_TOTAL) throw invalid("This ZIP copy is too large.");
    }
    const files = new Map();
    for (const [path, entry] of selected) {
      const unpacked = await readEntry(input, entry, offset);
      if (path.startsWith("diagrams/") && diagramPath(path) && entry.size > MAX_DIAGRAM) throw invalid("A diagram in this ZIP copy is too large.");
      try { files.set(path, text(unpacked, diagramPath(path))); }
      catch (error) { if (error instanceof TypeError) throw invalid(`${path} is not UTF-8 text.`, "file-encoding"); throw error; }
    }
    const folders = new Set();
    for (const path of folderPaths) {
      const relative = folderPath(path, root);
      if (!relative) continue;
      const parts = relative.split("/");
      for (let index = 1; index <= parts.length; index++) folders.add(parts.slice(0, index).join("/"));
    }
    for (const path of files.keys()) {
      if (!path.startsWith("diagrams/")) continue;
      const parts = path.split("/");
      for (let index = 1; index < parts.length; index++) folders.add(parts.slice(0, index).join("/"));
    }
    return { kind: "project", name: root ? root.split("/").at(-1) : file.name.replace(/\.zip$/i, ""), files, folders: [...folders] };
  }

  async function classify(files) {
    const input = Array.from(files || []).filter((file) => file && typeof file.size === "number" && typeof file.slice === "function");
    const folderInput = Array.isArray(files?.folders) ? files.folders : [];
    if (!input.length) return { kind: "other", message: OTHER };
    const archives = [];
    for (const file of input) {
      if (await magic(file)) {
        const memoryFile = await memory(file);
        const raw = await directory(memoryFile);
        const pictures = raw.entries.filter(entry => iconPath(entry.path));
        if (raw.entries.some(entry => boardName(entry.path) === BOARD[0]) && input.length === 1) return zip(memoryFile, raw);
        if (pictures.length || iconProvider(file.name)) {
          if (file.size > ICON_ARCHIVE) throw invalid("This icon ZIP is too large.", "icon-too-large");
          archives.push({ file: memoryFile, provider: iconProvider(file.name) || pictures.map(entry => iconProvider(entry.path)).find(Boolean) || null });
        } else if (input.length === 1) return zip(memoryFile, raw);
        else return { kind: "other", message: "Drop one ZIP copy at a time." };
      }
    }
    if (archives.length) return { kind: "icons", files: archives };
    const paths = new Map();
    for (const file of input) {
      const path = pathOf(nameOf(file));
      if (!metadata(path)) paths.set(file, path);
    }
    const pictures = [...paths].filter(([, path]) => iconPath(path));
    if (pictures.length) {
      const provider = pictures.map(([, path]) => iconProvider(path)).find(Boolean);
      if (provider && ![...paths.values()].some(path => boardName(path) || diagramPath(path))) {
        return { kind: "icons", files: [{ files: pictures.map(([file, path]) => ({ file, path })), provider }] };
      }
    }
    const root = rawRoot([...paths.values()]);
    if (root !== null) {
      const files = new Map();
      const folders = new Set();
      for (const value of folderInput) {
        const path = folderPath(pathOf(value), root);
        if (!path) continue;
        const parts = path.split("/");
        for (let index = 1; index <= parts.length; index++) folders.add(parts.slice(0, index).join("/"));
      }
      let total = 0;
      for (const [file, path] of paths) {
        const relative = projectPath(path, root);
        if (!relative) continue;
        if (file.size > MAX_TOTAL) throw invalid("A file in this project is too large.", "file-too-large");
        total += file.size;
        if (total > MAX_TOTAL) throw invalid("This project is too large.", "file-too-large");
        add(files, relative, file);
      }
      if (root === "") {
        for (const [file, path] of paths) {
          if (path.includes("/") || boardName(path) || file.size > MAX_DIAGRAM) continue;
          let source;
          try { source = text(await bytes(file), true); }
          catch (error) { if (error instanceof TypeError) continue; throw error; }
          if (!diagram(source)) continue;
          const name = file.name.replace(/\.[^.]+$/, "") || "Untitled diagram";
          const suffix = /\.(ledgerdraw|ledger\.json)$/i.test(file.name) ? file.name : `${name}.${source.trimStart().startsWith("[") ? "ledgerdraw" : "ledger.json"}`;
          total += file.size;
          if (total > MAX_TOTAL) throw invalid("This project is too large.", "file-too-large");
          add(files, `diagrams/${suffix}`, file);
        }
      }
      for (const [path, file] of files) {
        if (diagramPath(path) && file.size > MAX_DIAGRAM) throw invalid("A diagram in this project is too large.", "file-too-large");
        try { files.set(path, text(await bytes(file), diagramPath(path))); }
        catch (error) { if (error instanceof TypeError) throw invalid(`${path} is not UTF-8 text.`, "file-encoding"); throw error; }
        if (path.startsWith("diagrams/")) {
          const parts = path.split("/");
          for (let index = 1; index < parts.length; index++) folders.add(parts.slice(0, index).join("/"));
        }
      }
      return { kind: "project", name: root ? root.split("/").at(-1) : "", files, folders: [...folders] };
    }
    const diagrams = [];
    for (const file of paths.keys()) {
      if (file.size > MAX_DIAGRAM) continue;
      let source;
      try { source = text(await bytes(file), true); }
      catch (error) { if (error instanceof TypeError) continue; throw error; }
      if (diagram(source)) diagrams.push({ name: file.name, source });
    }
    if (diagrams.length) return { kind: "diagrams", files: diagrams, ...(diagrams.length !== input.length ? { message: OTHER } : {}) };
    if (input.some((file) => /\.zip$/i.test(file.name))) return { kind: "other", message: ZIP_ERROR };
    return { kind: "other", message: OTHER };
  }

  async function importIcons(inputs, links, standalone = false, editor, toast = () => undefined) {
    try {
      const model = globalThis.LedgerBoardDiagramAssets.loadIconSets();
      const device = model.createIconDeviceStore({ request: links?.request, standalone });
      const result = await model.addIconSets({ inputs, device, progress: ({ current, total, added }) => {
        if (!added && current % 64 === 0) toast(`Reading icons: ${current} of ${total}…`);
      } });
      for (const item of result) toast(model.iconMessage(item), item.stored === false ? "warning" : "success");
      links?.invalidatePictures?.();
      editor?.store.emit("packs");
      void editor?.shareIcons?.();
    } catch (error) { toast(error.message || "The icon set could not be added.", "error"); }
  }

  return Object.freeze({ BOARD, MAX_TOTAL, MAX_DIAGRAM, MAX_ENTRIES, ICON_ENTRIES, ICON_ARCHIVE, ICON_TOTAL, ICON_FILE, ICON_FILES,
    OTHER, classify, diagram, diagramName, dropped, dropTarget, iconArchive, iconProvider, iconPath, importIcons });
});
