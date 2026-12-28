/**
 * LedgerBoard Diagram Studio: diagram directory model and tree sidebar.
 *
 * `LedgerBoardStudio.directory.create` owns the folder tree the host reports
 * (`diagramTree`), the search/ticket filter, expansion, selection and every
 * file operation (create, rename, move, delete, duplicate). It keeps the open
 * document consistent through the editor controller. `LedgerBoardStudio.tree`
 * renders that model as an accessible `role="tree"` sidebar with keyboard
 * navigation, inline rename, drag-and-drop moves and context menus.
 */
(function defineStudioTree(root) {
  "use strict";

  const studio = root.LedgerBoardStudio ?? (root.LedgerBoardStudio = {});
  const EXPANDED_KEY = "ledgerboard.studio.tree.expanded";
  const METADATA_BATCH = 8;

  function helpers() {
    return root.LedgerBoardDiagram ?? {};
  }

  function storage() {
    try {
      return root.localStorage ?? null;
    } catch {
      return null;
    }
  }

  function readExpanded(rootLabel) {
    try {
      const saved = JSON.parse(storage()?.getItem(EXPANDED_KEY) ?? "{}");
      const list = saved?.[rootLabel || "default"];
      return Array.isArray(list) ? new Set(list.filter((item) => typeof item === "string")) : null;
    } catch {
      return null;
    }
  }

  function writeExpanded(rootLabel, expanded) {
    try {
      const store = storage();
      if (!store) return;
      const saved = JSON.parse(store.getItem(EXPANDED_KEY) ?? "{}");
      const next = saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {};
      next[rootLabel || "default"] = [...expanded].slice(0, 400);
      store.setItem(EXPANDED_KEY, JSON.stringify(next));
    } catch {
      // Storage can be unavailable (private mode, quota); expansion is only a convenience.
    }
  }

  function newDocumentId() {
    const uuid = root.crypto?.randomUUID?.();
    if (uuid) return `d${uuid}`;
    return `d${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;
  }

  function extensionOf(name) {
    const lower = String(name ?? "").toLowerCase();
    if (lower.endsWith(".ledger.json")) return ".ledger.json";
    if (lower.endsWith(".ledgerdraw")) return ".ledgerdraw";
    return "";
  }

  function stemOf(name) {
    const D = helpers();
    if (D.diagramStem) return D.diagramStem(name);
    const ext = extensionOf(name);
    return ext ? String(name).slice(0, -ext.length) : String(name ?? "");
  }

  function validateStem(value) {
    const D = helpers();
    if (D.studioDiagramName) {
      const result = D.studioDiagramName(value);
      return result.ok ? { ok: true, stem: result.stem } : { ok: false, reason: result.reason };
    }
    const stem = String(value ?? "").trim();
    return stem ? { ok: true, stem } : { ok: false, reason: "Enter a name." };
  }

  function validateFolderName(value) {
    const name = String(value ?? "").trim().normalize("NFC");
    const D = helpers();
    if (!name) return "Enter a folder name.";
    if (D.isValidFolderName && !D.isValidFolderName(name)) {
      return "Use a name without / \\ : * ? \" < > | and without a leading or trailing dot or space.";
    }
    if (/\.(ledgerdraw|ledger\.json)$/i.test(name)) return "Folder names cannot end with a diagram extension.";
    return null;
  }

  function sameName(a, b) {
    return String(a).normalize("NFC").toLowerCase() === String(b).normalize("NFC").toLowerCase();
  }

  function join(folder, name) {
    return folder ? `${folder}/${name}` : name;
  }

  /**
   * Directory model per contract §6. `request` defaults to the editor's host
   * bridge and always resolves to a reply object.
   */
  function createDirectory({ editor, request, standalone = false, showToast } = {}) {
    const ask = request ?? ((type, payload) => editor.request(type, payload));
    const store = editor?.store ?? null;
    const listeners = new Set();
    const metadataCache = new Map();
    const sourceReads = new Map();
    let refreshing = null;
    let refreshAgain = false;
    let generation = 0;
    let destroyed = false;
    let lastOpenPath = null;
    let away = standalone && root.document?.visibilityState === "hidden";

    const state = {
      status: "idle",
      error: "",
      entries: [],
      tree: { name: "", path: "", type: "folder", children: [] },
      truncated: false,
      rootLabel: "",
      rootAvailable: true,
      filter: { text: "", ticketId: "" },
      returnTicket: "",
      expanded: new Set(),
      expansionLoaded: false,
      selectedPath: "",
      renaming: "",
      busy: "",
      view: { name: "", path: "", type: "folder", children: [] },
      matches: 0,
      total: 0,
      linked: null,
      linkedStatus: "idle",
      standalone,
    };

    function emit(reason) {
      if (destroyed) return;
      for (const listener of [...listeners]) {
        try {
          listener(state, reason);
        } catch (error) {
          root.console?.error?.(error);
        }
      }
    }

    function recompute() {
      const D = helpers();
      const only = state.filter.ticketId ? (state.linked ?? new Set()) : null;
      if (D.studioTreeFilter) {
        const result = D.studioTreeFilter(state.tree, { text: state.filter.text, only });
        state.view = result.tree;
        state.matches = result.matches;
        state.total = result.total;
      } else {
        state.view = state.tree;
        state.total = state.entries.filter((entry) => entry.type === "file").length;
        state.matches = state.total;
      }
    }

    function openFile() {
      return store?.getState?.().file ?? null;
    }

    function openPath() {
      return openFile()?.path ?? null;
    }

    function find(path) {
      if (!path) return null;
      const walk = (nodes) => {
        for (const node of nodes) {
          if (sameName(node.path, path)) return node;
          if (node.children) {
            const found = walk(node.children);
            if (found) return found;
          }
        }
        return null;
      };
      return walk(state.tree.children ?? []);
    }

    function findByFileId(fileId) {
      if (!fileId) return null;
      return (helpers().studioTreeFiles?.(state.tree) ?? []).find((node) => node.file?.fileId === fileId) ?? null;
    }

    function folderOf(path) {
      const D = helpers();
      return D.studioTreeParent ? D.studioTreeParent(path) : String(path).split("/").slice(0, -1).join("/");
    }

    function expandAncestors(path) {
      const parts = String(path ?? "").split("/").slice(0, -1);
      let current = "";
      let changed = false;
      for (const part of parts) {
        current = join(current, part);
        if (!state.expanded.has(current)) {
          state.expanded.add(current);
          changed = true;
        }
      }
      if (changed) writeExpanded(state.rootLabel, state.expanded);
      return changed;
    }

    function applyTree(reply) {
      const D = helpers();
      state.entries = Array.isArray(reply.entries) ? reply.entries : [];
      state.truncated = Boolean(reply.truncated);
      state.rootLabel = String(reply.rootLabel ?? "");
      state.rootAvailable = reply.rootAvailable !== false;
      state.tree = D.buildDiagramTree ? D.buildDiagramTree(state.entries) : { name: "", path: "", type: "folder", children: [] };
      state.truncated = state.truncated || Boolean(state.tree.truncated);
      if (!state.expansionLoaded && state.rootAvailable) {
        state.expansionLoaded = true;
        const saved = readExpanded(state.rootLabel);
        state.expanded = saved ?? new Set(state.tree.children.filter((node) => node.type === "folder").map((node) => node.path));
      }
      const current = openPath();
      if (current) expandAncestors(current);
      if (state.selectedPath && !find(state.selectedPath)) state.selectedPath = current && find(current) ? current : "";
      if (state.renaming && !find(state.renaming)) state.renaming = "";
      recompute();
    }

    async function load() {
      const turn = generation;
      if (state.status !== "ready") {
        state.status = "loading";
        emit("loading");
      }
      const reply = await ask("diagramTree", {});
      if (destroyed || turn !== generation) return;
      if (!reply?.ok) {
        const message = reply?.message || "The diagram folder could not be read.";
        if (state.status === "ready") {
          state.error = message;
          emit("refresh-error");
          return;
        }
        state.status = "error";
        state.error = message;
        emit("error");
        return;
      }
      state.error = "";
      state.status = "ready";
      applyTree(reply);
      emit("tree");
      if (state.filter.ticketId) void loadLinked();
    }

    function refresh() {
      if (refreshing) {
        refreshAgain = true;
        return refreshing;
      }
      refreshing = (async () => {
        do {
          refreshAgain = false;
          await load();
        } while (refreshAgain && !destroyed);
      })().finally(() => {
        refreshing = null;
      });
      return refreshing;
    }

    function reset() {
      generation++;
      state.entries = [];
      state.tree = { name: "", path: "", type: "folder", children: [] };
      state.view = state.tree;
      state.status = "idle";
      state.error = "";
      state.rootLabel = "";
      state.total = 0;
      state.matches = 0;
      state.filter = { text: "", ticketId: "" };
      state.returnTicket = "";
      state.selectedPath = "";
      state.renaming = "";
      state.linked = null;
      state.linkedStatus = "idle";
      state.expanded = new Set();
      state.expansionLoaded = false;
      metadataCache.clear();
      sourceReads.clear();
      lastOpenPath = null;
      emit("reset");
    }

    /** The source text of a listed file, or null; concurrent reads of one version share a request. */
    function readSource(file) {
      if (!file?.fileId) return Promise.resolve(null);
      const key = `${file.fileId}:${file.modified ?? ""}`;
      if (sourceReads.has(key)) return sourceReads.get(key);
      const pending = Promise.resolve()
        .then(() => ask("diagramRead", { fileId: file.fileId }))
        .then((reply) => (reply?.ok && typeof reply.file?.source === "string" ? reply.file.source : null))
        .catch(() => null)
        .finally(() => sourceReads.delete(key));
      sourceReads.set(key, pending);
      return pending;
    }

    async function readMetadata(files) {
      const D = helpers();
      const result = new Map();
      const pending = files.filter((file) => {
        const key = `${file.fileId}:${file.modified ?? ""}`;
        if (metadataCache.has(key)) {
          result.set(file.fileId, metadataCache.get(key));
          return false;
        }
        return true;
      });
      for (let index = 0; index < pending.length; index += METADATA_BATCH) {
        const batch = pending.slice(index, index + METADATA_BATCH);
        const sources = await Promise.all(batch.map(async (file) => ({ file, source: await readSource(file) })));
        for (const item of sources) {
          let found = null;
          try {
            found = item.source === null ? null : D.diagramMetadata?.(item.source) ?? null;
          } catch {
            found = null;
          }
          const value = {
            fileId: item.file.fileId,
            path: item.file.path ?? "",
            id: found?.id ?? "",
            title: found?.title ?? "",
            tickets: Array.isArray(found?.tickets) ? found.tickets : [],
            kinds: found ? D.diagramKinds?.(item.source) ?? [] : [],
            readable: Boolean(found),
          };
          // Unreadable files are retried on the next listing instead of being cached.
          if (item.source !== null) metadataCache.set(`${item.file.fileId}:${item.file.modified ?? ""}`, value);
          result.set(item.file.fileId, value);
        }
        if (destroyed) break;
      }
      return result;
    }

    async function loadLinked() {
      const ticketId = state.filter.ticketId;
      if (!ticketId) return;
      state.linkedStatus = "loading";
      emit("linked-loading");
      const files = (helpers().studioTreeFiles?.(state.tree) ?? []).map((node) => node.file).filter(Boolean);
      const metadata = await readMetadata(files);
      if (destroyed || state.filter.ticketId !== ticketId) return;
      const D = helpers();
      const fileIds = D.studioTreeLinked ? D.studioTreeLinked(metadata, ticketId) : new Set();
      const paths = new Set();
      for (const file of files) if (fileIds.has(file.fileId)) paths.add(file.path);
      state.linked = paths;
      state.linkedStatus = "ready";
      for (const path of paths) expandAncestors(path);
      recompute();
      emit("linked");
    }

    function setFilter(patch = {}) {
      const before = state.filter.ticketId;
      state.filter = {
        text: "text" in patch ? String(patch.text ?? "") : state.filter.text,
        ticketId: "ticketId" in patch ? String(patch.ticketId ?? "") : state.filter.ticketId,
      };
      if ("returnTicket" in patch) state.returnTicket = String(patch.returnTicket ?? "");
      if (!state.filter.ticketId) {
        state.linked = null;
        state.linkedStatus = "idle";
        state.returnTicket = "returnTicket" in patch ? state.returnTicket : "";
      }
      recompute();
      emit("filter");
      if (state.filter.ticketId && state.filter.ticketId !== before) {
        state.linked = null;
        void loadLinked();
      }
    }

    function setExpanded(path, value) {
      if (!path) return;
      const has = state.expanded.has(path);
      if (value === has) return;
      if (value) state.expanded.add(path);
      else state.expanded.delete(path);
      writeExpanded(state.rootLabel, state.expanded);
      emit("expanded");
    }

    function select(path) {
      if (state.selectedPath === path) return;
      state.selectedPath = path ?? "";
      emit("selection");
    }

    function setRenaming(path) {
      state.renaming = path ?? "";
      emit("renaming");
    }

    function remapAll(from, to) {
      const D = helpers();
      if (!D.studioTreeRemapPaths) return;
      state.expanded = D.studioTreeRemapPaths(state.expanded, from, to);
      writeExpanded(state.rootLabel, state.expanded);
      if (state.selectedPath) state.selectedPath = D.studioTreeRemap(state.selectedPath, from, to) ?? "";
      if (state.linked) state.linked = D.studioTreeRemapPaths(state.linked, from, to);
    }

    function toast(message, tone = "info") {
      if (!message) return;
      if (showToast) showToast(message, tone);
      else if (store?.emit) store.emit("toast", { message, tone });
      else studio.ui?.announce?.(message);
    }

    async function runBusy(label, task) {
      state.busy = label;
      emit("busy");
      try {
        return await task();
      } finally {
        state.busy = "";
        emit("busy");
      }
    }

    function siblingNames(folder) {
      const node = folder ? find(folder) : null;
      const list = folder ? (node?.children ?? []) : state.tree.children;
      return list.map((child) => child.name);
    }

    function uniqueName(folder, base, extension = "") {
      const names = siblingNames(folder);
      const taken = (candidate) => names.some((name) => sameName(name, candidate));
      if (!taken(`${base}${extension}`)) return `${base}${extension}`;
      for (let index = 2; index < 1000; index += 1) {
        const candidate = `${base} ${index}${extension}`;
        if (!taken(candidate)) return candidate;
      }
      return `${base} ${Date.now()}${extension}`;
    }

    async function chooseFolder() {
      const reply = await ask("diagramChooseFolder", {});
      if (reply?.ok) {
        state.expansionLoaded = false;
        await refresh();
        store?.emit?.("folder-changed");
        if (reply.message) toast(reply.message, "success");
        return true;
      }
      if (reply?.message && reply.code !== "cancelled") toast(reply.message, "error");
      return false;
    }

    async function newDiagram({ folder = "", name, ticket, template, document, source, draft = false } = {}) {
      if (!editor?.createNew) return null;
      if (draft || (!state.rootAvailable && !standalone)) {
        return editor.createNew({ draft: true, name, ticket, template, document, source });
      }
      if (!state.rootAvailable) {
        const chosen = await chooseFolder();
        if (!chosen) return null;
      }
      return runBusy("create", async () => {
        const result = await editor.createNew({ folder, name, ticket, template, document, source });
        if (result?.ok && result.file?.path) {
          state.selectedPath = result.file.path;
          expandAncestors(result.file.path);
        }
        await refresh();
        if (result?.ok && result.file?.path && state.filter.ticketId && ticket === state.filter.ticketId) {
          state.linked = new Set([...(state.linked ?? []), result.file.path]);
          recompute();
          emit("linked");
        }
        return result;
      });
    }

    async function newFolder({ parent = "" } = {}) {
      if (!state.rootAvailable) {
        if (!standalone) return null;
        const chosen = await chooseFolder();
        if (!chosen) return null;
      }
      return runBusy("folder", async () => {
        const name = uniqueName(parent, helpers().studioTreeNewFolder ?? "New folder");
        const path = join(parent, name);
        const reply = await ask("diagramNewFolder", { path });
        if (!reply?.ok) {
          toast(reply?.message || "The folder could not be created.", "error");
          return null;
        }
        if (parent) state.expanded.add(parent);
        const created = reply.path ?? path;
        state.selectedPath = created;
        state.renaming = created;
        writeExpanded(state.rootLabel, state.expanded);
        await refresh();
        return created;
      });
    }

    function validateRename(node, value) {
      if (!node) return "This item no longer exists.";
      if (node.type === "file") {
        const result = validateStem(value);
        if (!result.ok) return result.reason;
        const next = `${result.stem}${extensionOf(node.name) || ".ledgerdraw"}`;
        const clash = siblingNames(folderOf(node.path)).some((name) => sameName(name, next) && !sameName(name, node.name));
        return clash ? "A diagram with this name already exists in this folder." : null;
      }
      const problem = validateFolderName(value);
      if (problem) return problem;
      const next = String(value).trim().normalize("NFC");
      const clash = siblingNames(folderOf(node.path)).some((name) => sameName(name, next) && !sameName(name, node.name));
      return clash ? "A folder or diagram with this name already exists here." : null;
    }

    async function rename(path, value) {
      const node = find(path);
      const problem = validateRename(node, value);
      if (problem) return { ok: false, message: problem };
      let nextName;
      if (node.type === "file") {
        const { stem } = validateStem(value);
        nextName = `${stem}${extensionOf(node.name) || ".ledgerdraw"}`;
      } else {
        nextName = String(value).trim().normalize("NFC");
      }
      if (nextName === node.name) {
        state.renaming = "";
        emit("renaming");
        return { ok: true, path: node.path, unchanged: true };
      }
      const current = openPath();
      if (node.type === "file" && current && sameName(current, node.path) && editor?.renameOpen) {
        const result = await runBusy("rename", () => editor.renameOpen(stemOf(nextName)));
        if (!result?.ok) return { ok: false, message: result?.message || "The diagram could not be renamed." };
        const nextPath = result.path ?? join(folderOf(node.path), nextName);
        remapAll(node.path, nextPath);
        state.selectedPath = nextPath;
        state.renaming = "";
        await refresh();
        return { ok: true, path: nextPath };
      }
      return runBusy("rename", async () => {
        const target = join(folderOf(node.path), nextName);
        const reply = await ask("diagramRename", { path: node.path, name: nextName });
        if (!reply?.ok) return { ok: false, message: reply?.message || "The item could not be renamed." };
        const nextPath = reply.path ?? target;
        if (current && helpers().studioTreeWithin?.(current, node.path)) {
          editor?.notePathChange?.(current, helpers().studioTreeRemap(current, node.path, nextPath));
        }
        remapAll(node.path, nextPath);
        state.selectedPath = nextPath;
        state.renaming = "";
        await refresh();
        return { ok: true, path: nextPath };
      });
    }

    async function move(path, folder) {
      const node = find(path);
      if (!node) return { ok: false, message: "This item no longer exists." };
      const D = helpers();
      const problem = D.studioTreeMoveProblem?.(node.path, node.type, folder ?? "");
      if (problem) {
        toast(problem, "error");
        return { ok: false, message: problem };
      }
      return runBusy("move", async () => {
        const reply = await ask("diagramMove", { path: node.path, folder: folder ?? "" });
        if (!reply?.ok) {
          const message = reply?.message || "The item could not be moved.";
          toast(message, "error");
          return { ok: false, message };
        }
        const nextPath = reply.path ?? join(folder ?? "", node.name);
        const current = openPath();
        if (current && D.studioTreeWithin?.(current, node.path)) {
          editor?.notePathChange?.(current, D.studioTreeRemap(current, node.path, nextPath));
        }
        remapAll(node.path, nextPath);
        if (folder) state.expanded.add(folder);
        state.selectedPath = nextPath;
        expandAncestors(nextPath);
        writeExpanded(state.rootLabel, state.expanded);
        await refresh();
        studio.ui?.announce?.(`Moved ${stemOf(node.name)} to ${folder || "the top level"}.`);
        return { ok: true, path: nextPath };
      });
    }

    async function remove(path) {
      const node = find(path);
      if (!node) return { ok: false, message: "This item no longer exists." };
      const D = helpers();
      const current = openPath();
      const affectsOpen = Boolean(current && D.studioTreeWithin?.(current, node.path));
      return runBusy("delete", async () => {
        if (affectsOpen) await editor?.flush?.();
        const reply = await ask("diagramDelete", { path: node.path });
        if (!reply?.ok) {
          const message = reply?.message || "The item could not be deleted.";
          toast(message, "error");
          return { ok: false, message };
        }
        const closed = affectsOpen && editor?.noteDeleted?.(current);
        remapAll(node.path, null);
        await refresh();
        const label = node.type === "file" ? stemOf(node.name) : node.name;
        if (!closed) studio.ui?.announce?.(reply.trashed || !standalone ? `${label} moved to the trash.` : `${label} deleted.`);
        return { ok: true, trashed: Boolean(reply.trashed) };
      });
    }

    function copySource(source, stem) {
      const D = helpers();
      try {
        const parsed = D.readDiagram?.(source);
        if (parsed?.kind === "editable" && D.writeDiagram) {
          return D.writeDiagram({ ...parsed.document, id: newDocumentId(), title: stem });
        }
      } catch {
        // Fall back to a byte copy; the host keeps the original id unique per file.
      }
      return source;
    }

    async function duplicate(path) {
      const node = find(path);
      if (!node || node.type !== "file") return { ok: false, message: "Only diagrams can be duplicated." };
      const D = helpers();
      return runBusy("duplicate", async () => {
        const current = openPath();
        if (current && sameName(current, node.path)) await editor?.flush?.();
        const read = await ask("diagramRead", { fileId: node.file.fileId });
        if (!read?.ok || typeof read.file?.source !== "string") {
          const message = read?.message || "The diagram could not be read.";
          toast(message, "error");
          return { ok: false, message };
        }
        const extension = extensionOf(node.name) || ".ledgerdraw";
        const copyName = D.studioTreeCopyName ? D.studioTreeCopyName(node.name) : `${stemOf(node.name)} copy${extension}`;
        const folder = folderOf(node.path);
        const finalName = uniqueName(folder, stemOf(copyName), extension);
        const reply = await ask("diagramCreate", {
          path: join(folder, finalName),
          source: copySource(read.file.source, stemOf(finalName)),
          unique: true,
        });
        if (!reply?.ok) {
          const message = reply?.message || "The copy could not be created.";
          toast(message, "error");
          return { ok: false, message };
        }
        const created = reply.file?.path ?? reply.path ?? join(folder, finalName);
        state.selectedPath = created;
        await refresh();
        studio.ui?.announce?.(`Created ${stemOf(created.split("/").pop())}.`);
        return { ok: true, path: created };
      });
    }

    function open(path, { wait = false } = {}) {
      const node = find(path);
      if (!node || node.type !== "file" || !editor?.openEntry) return false;
      state.selectedPath = node.path;
      emit("selection");
      const outcome = editor.openEntry(node.file);
      if (wait) return outcome;
      return true;
    }

    function reveal(path) {
      if (!path) return;
      expandAncestors(path);
      state.selectedPath = path;
      emit("reveal");
    }

    const unsubscribeStore = store?.subscribe?.((next) => {
      const path = next.file?.path ?? null;
      if (path && path !== lastOpenPath) {
        lastOpenPath = path;
        state.selectedPath = path;
        expandAncestors(path);
        emit("open-file");
        if (state.status === "ready" && !find(path)) void refresh();
        return;
      }
      if (!next.open && lastOpenPath) {
        lastOpenPath = null;
        emit("open-file");
        void refresh();
      }
      if (!path) lastOpenPath = null;
    }, ["file", "open"]);

    // The controller reports files it created, renamed or upgraded itself.
    const offTreeChanged = store?.on?.("tree-changed", () => {
      if (state.status !== "idle") void refresh();
    });

    function onFocus() {
      if (!away) return;
      away = false;
      if (state.status === "ready" || state.status === "error") void refresh();
    }

    function onVisibility() {
      if (root.document?.visibilityState === "hidden") away = true;
      else if (root.document?.visibilityState === "visible") onFocus();
    }

    function onBlur() { away = true; }

    if (standalone) {
      root.addEventListener?.("focus", onFocus);
      root.addEventListener?.("blur", onBlur);
      root.document?.addEventListener?.("visibilitychange", onVisibility);
    }

    function handleHostMessage(message) {
      if (message?.type === "diagramTreeChanged") {
        void refresh();
        return true;
      }
      return false;
    }

    return {
      state,
      standalone,
      refresh,
      reset,
      start: refresh,
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      find,
      findByFileId,
      folderOf,
      openPath,
      setFilter,
      clearFilter: () => setFilter({ text: "", ticketId: "", returnTicket: "" }),
      expand: (path) => setExpanded(path, true),
      collapse: (path) => setExpanded(path, false),
      toggle: (path) => setExpanded(path, !state.expanded.has(path)),
      select,
      setRenaming,
      validateRename,
      newDiagram,
      newFolder,
      rename,
      move,
      delete: remove,
      duplicate,
      chooseFolder,
      open,
      reveal,
      readMetadata,
      readSource,
      handleHostMessage,
      destroy() {
        destroyed = true;
        listeners.clear();
        unsubscribeStore?.();
        offTreeChanged?.();
        if (standalone) {
          root.removeEventListener?.("focus", onFocus);
          root.removeEventListener?.("blur", onBlur);
          root.document?.removeEventListener?.("visibilitychange", onVisibility);
        }
      },
    };
  }

  studio.directory = { create: createDirectory };

  const { el, icon, registerIcons } = studio.dom ?? {};

  registerIcons?.({
    "tree-folder": { paths: ["M2.5 6.2A1.7 1.7 0 0 1 4.2 4.5H7.6L9.3 6.3H15.8A1.7 1.7 0 0 1 17.5 8V14.3A1.7 1.7 0 0 1 15.8 16H4.2A1.7 1.7 0 0 1 2.5 14.3Z"] },
    "tree-folder-open": {
      paths: [
        "M2.5 14.5V6.2A1.7 1.7 0 0 1 4.2 4.5H7.6L9.3 6.3H14.6A1.7 1.7 0 0 1 16.3 8V9",
        "M2.5 14.5L4.6 9.9A1.5 1.5 0 0 1 6 9H17.2A0.9 0.9 0 0 1 18 10.3L15.9 15A1.5 1.5 0 0 1 14.5 16H3.9A1.4 1.4 0 0 1 2.5 14.5Z",
      ],
    },
    "tree-diagram": { paths: ["M3.5 3.8H9V8.8H3.5Z", "M11 11.2H16.5V16.2H11Z", "M6.2 8.8V13.7H11", "M12.2 6.3H16.5", "M14.5 4.3L16.5 6.3L14.5 8.3"] },
    "tree-legacy": { paths: ["M5 2.8H11.5L15 6.3V17.2H5Z", "M11.5 2.8V6.3H15", "M7.6 10.5H12.4", "M7.6 13.4H11"] },
    "tree-new-diagram": { paths: ["M3.5 3.8H9V8.8H3.5Z", "M6.2 8.8V13.7H9.5", "M14.5 10.2V17", "M11.1 13.6H17.9", "M12 6.3H16.5"] },
    "tree-new-folder": {
      paths: ["M10 16H4.2A1.7 1.7 0 0 1 2.5 14.3V6.2A1.7 1.7 0 0 1 4.2 4.5H7.6L9.3 6.3H15.8A1.7 1.7 0 0 1 17.5 8V9.6", "M14.6 11.4V17.6", "M11.5 14.5H17.7"],
    },
    "tree-refresh": { paths: ["M15.8 10.2A5.8 5.8 0 1 1 13.9 5.6", "M14.6 2.8V6.2H11.2"] },
    "tree-rename": { paths: ["M12.8 3.9L16.1 7.2L7.2 16.1H3.9V12.8Z", "M11 5.7L14.3 9"] },
    "tree-duplicate": {
      paths: ["M7 7H15.5A1 1 0 0 1 16.5 8V15.5A1 1 0 0 1 15.5 16.5H8A1 1 0 0 1 7 15.5Z", "M13 7V4.5A1 1 0 0 0 12 3.5H4.5A1 1 0 0 0 3.5 4.5V12A1 1 0 0 0 4.5 13H7"],
    },
    "tree-move": {
      paths: ["M2.5 14.3V6.2A1.7 1.7 0 0 1 4.2 4.5H7.6L9.3 6.3H15.8A1.7 1.7 0 0 1 17.5 8V14.3A1.7 1.7 0 0 1 15.8 16H4.2A1.7 1.7 0 0 1 2.5 14.3", "M7 11.2H13", "M10.8 9L13 11.2L10.8 13.4"],
    },
    "tree-trash": { paths: ["M3.5 5.5H16.5", "M8 5.5V3.8H12V5.5", "M5 5.5L5.8 16.2H14.2L15 5.5", "M8.3 8.5V13.3", "M11.7 8.5V13.3"] },
    "tree-open": { paths: ["M11 3.5H16.5V9", "M16.5 3.5L9.5 10.5", "M14.5 12V16.5H3.5V5.5H8"] },
    "tree-ticket": {
      paths: ["M3.5 6.5A1 1 0 0 1 4.5 5.5H15.5A1 1 0 0 1 16.5 6.5V8.3A1.8 1.8 0 0 0 16.5 11.7V13.5A1 1 0 0 1 15.5 14.5H4.5A1 1 0 0 1 3.5 13.5V11.7A1.8 1.8 0 0 0 3.5 8.3Z", "M12 7.5V8.5", "M12 11.5V12.5"],
    },
    "tree-back": { paths: ["M8 5L3 10L8 15", "M3 10H17"] },
    "tree-alert": { paths: ["M10 3L17.5 16H2.5Z", "M10 8V11.3", { d: "M10 12.9A0.95 0.95 0 1 0 10 14.8A0.95 0.95 0 1 0 10 12.9Z", fill: "currentColor" }] },
    "tree-draft": { paths: ["M4.5 15.5L5.3 12.4L13.4 4.3A1.6 1.6 0 0 1 15.7 6.6L7.6 14.7Z", "M3 17.5H17"] },
  });

  const TYPEAHEAD_MS = 700;
  const AUTO_EXPAND_MS = 650;
  const DRAG_TYPE = "application/x-ledgerboard-diagram-path";

  function isMac() {
    return /Mac|iPhone|iPad/.test(root.navigator?.platform ?? "");
  }

  /**
   * Renders the tree sidebar into `ctx.root` (#studioTreePanel). `ctx.directory` is
   * the shared directory model; `ctx.tickets` optionally provides `{find(id), open(id)}`.
   */
  function mountTree(ctx = {}) {
    const container = ctx.root;
    if (!container || !el) return { focus() {}, destroy() {} };
    if (container.__studioTree) return container.__studioTree;
    const directory = ctx.directory;
    const store = ctx.store ?? ctx.editor?.store ?? null;
    const ui = studio.ui;
    const D = helpers();
    const tickets = ctx.tickets ?? {};
    const standalone = Boolean(ctx.standalone ?? directory?.standalone);
    const cleanups = [];
    let rows = [];
    let focusPath = "";
    let typeAhead = { text: "", at: 0 };
    let drag = null;
    let renameError = "";
    let renameDraft = "";

    const titleCount = el("span", { class: "studio-tree__count", "aria-hidden": "true" });
    const rootLabel = el("span", { class: "studio-tree__root" });
    const newDiagramButton = el("button", {
      type: "button",
      class: "studio-btn studio-btn--ghost studio-btn--icon studio-btn--small",
      "aria-label": "New diagram",
      title: "New diagram",
      "data-testid": "tree-new-diagram",
    }, icon("tree-new-diagram"));
    const newDiagramMenu = el("button", {
      type: "button", class: "studio-btn studio-btn--ghost studio-btn--icon studio-btn--small studio-new-menu",
      "aria-label": "New diagram menu", "aria-haspopup": "menu", "aria-expanded": "false", title: "New diagram menu",
      "data-testid": "tree-new-menu",
    }, icon("chevron-down", { size: 12 }));
    const newDiagramGroup = el("div", { class: "studio-new-split studio-new-split--small" }, newDiagramButton, newDiagramMenu);
    const newFolderButton = el("button", {
      type: "button",
      class: "studio-btn studio-btn--ghost studio-btn--icon studio-btn--small",
      "aria-label": "New folder",
      title: "New folder",
      "data-testid": "tree-new-folder",
    }, icon("tree-new-folder"));
    const refreshButton = el("button", {
      type: "button",
      class: "studio-btn studio-btn--ghost studio-btn--icon studio-btn--small studio-tree__refresh",
      "aria-label": "Refresh diagrams",
      title: "Refresh",
      "data-testid": "tree-refresh",
    }, icon("tree-refresh"));
    const searchInput = el("input", {
      type: "search",
      id: "studioTreeSearch",
      class: "studio-tree__search-input",
      placeholder: "Search diagrams",
      "aria-label": "Search diagrams",
      autocomplete: "off",
      spellcheck: "false",
    });
    const searchClear = el("button", {
      type: "button",
      class: "studio-tree__search-clear",
      "aria-label": "Clear search",
      title: "Clear search",
      hidden: true,
    }, icon("close", { size: 14 }));
    const ticketBar = el("div", { class: "studio-tree__ticket", hidden: true, "data-testid": "tree-ticket-filter" });
    const list = el("div", {
      class: "studio-tree__list",
      role: "tree",
      id: "studioTreeList",
      "aria-label": "Diagrams",
      "aria-multiselectable": "false",
    });
    const stateBox = el("div", { class: "studio-tree__state", hidden: true });
    const rootDrop = el("div", {
      class: "studio-tree__rootdrop",
      "data-testid": "tree-root-drop",
      "aria-hidden": "true",
    }, icon("tree-move"), el("span", { text: "Move to the top level" }));
    const notice = el("p", { class: "studio-tree__notice", hidden: true, role: "note" });
    const body = el("div", { class: "studio-tree__body studio-scroll" }, stateBox, list, rootDrop, notice);
    const progress = el("div", { class: "studio-tree__progress", "aria-hidden": "true", hidden: true });
    const shell = el("div", { class: "studio-tree", "data-testid": "studio-tree" },
      el("div", { class: "studio-tree__header" },
        el("div", { class: "studio-tree__titlebar" },
          el("div", { class: "studio-tree__heading" },
            el("h2", { class: "studio-tree__title", id: "studioTreeTitle" }, "Diagrams", titleCount),
            rootLabel),
          el("div", { class: "studio-tree__actions", role: "group", "aria-label": "Diagram actions" },
            newDiagramGroup, newFolderButton, refreshButton)),
        el("div", { class: "studio-tree__search" }, icon("search", { size: 14, className: "studio-tree__search-icon" }), searchInput, searchClear),
        ticketBar,
        progress),
      body);
    list.setAttribute("aria-labelledby", "studioTreeTitle");
    container.replaceChildren(shell);

    function toast(message, tone) {
      if (!message) return;
      if (ctx.showToast) ctx.showToast(message, tone);
      else ui?.announce?.(message);
    }

    function announce(message) {
      if (ctx.announce) ctx.announce(message);
      else ui?.announce?.(message);
    }

    function openPath() {
      return store?.getState?.().file?.path ?? directory?.openPath?.() ?? "";
    }

    function saveStatus() {
      return store?.getState?.().save?.status ?? "saved";
    }

    function createFolder() {
      const selected = directory.find(directory.state.selectedPath);
      if (!selected) return "";
      return selected.type === "folder" ? selected.path : directory.folderOf(selected.path);
    }

    function stateButton(label, onClick, { primary = false, testid, iconName } = {}) {
      return el("button", {
        type: "button",
        class: `studio-btn ${primary ? "studio-btn--primary" : "studio-btn--ghost"} studio-btn--small`,
        "data-testid": testid,
        onClick,
      }, iconName ? icon(iconName, { size: 14 }) : null, label);
    }

    function showState(kind, { title, message, actions = [], iconName = "tree-folder", tone = "" } = {}) {
      stateBox.hidden = false;
      stateBox.dataset.state = kind;
      stateBox.dataset.tone = tone;
      stateBox.replaceChildren(...[
        el("div", { class: "studio-tree__state-icon" }, icon(iconName, { size: 22 })),
        title ? el("p", { class: "studio-tree__state-title", text: title }) : null,
        message ? el("p", { class: "studio-tree__state-message", text: message }) : null,
        actions.length ? el("div", { class: "studio-tree__state-actions" }, actions) : null,
      ].filter(Boolean));
    }

    function skeleton() {
      stateBox.hidden = false;
      stateBox.dataset.state = "loading";
      stateBox.dataset.tone = "";
      stateBox.setAttribute("aria-busy", "true");
      stateBox.replaceChildren(
        el("span", { class: "visually-hidden", text: "Loading diagrams…" }),
        ...[72, 56, 64, 48, 60].map((width, index) => el("div", {
          class: "studio-tree__skeleton",
          style: { "--width": `${width}%`, "--level": String(index === 1 || index === 2 ? 2 : 1) },
          "aria-hidden": "true",
        })),
      );
    }

    function renderTicketBar(state) {
      const ticketId = state.filter.ticketId;
      ticketBar.hidden = !ticketId;
      if (!ticketId) {
        ticketBar.replaceChildren();
        return;
      }
      const ticket = tickets.find?.(ticketId) ?? null;
      const count = state.linkedStatus === "ready" ? state.matches : null;
      const label = ticket?.title ? `${ticketId}: ${ticket.title}` : ticketId;
      const chip = el("div", { class: "studio-tree__ticket-chip", title: label },
        icon("tree-ticket", { size: 14 }),
        el("span", { class: "studio-tree__ticket-label" },
          el("span", { class: "studio-tree__ticket-kicker", text: "Linked to" }),
          el("span", { class: "studio-tree__ticket-id", text: ticket ? label : `${ticketId} (not on this board)` })),
        count === null ? el("span", { class: "studio-tree__spinner", "aria-label": "Finding linked diagrams" })
          : el("span", { class: "studio-tree__ticket-count", text: String(count), "aria-label": `${count} linked` }),
        el("button", {
          type: "button",
          class: "studio-tree__ticket-clear",
          "aria-label": "Show all diagrams",
          title: "Show all diagrams",
          "data-testid": "tree-ticket-clear",
          onClick: () => directory.setFilter({ ticketId: "", returnTicket: "" }),
        }, icon("close", { size: 12 })));
      const actions = el("div", { class: "studio-tree__ticket-actions" },
        ticket ? el("button", {
          type: "button",
          class: "studio-btn studio-btn--small studio-btn--ghost",
          "data-testid": "tree-new-linked",
          onClick: () => void directory.newDiagram({ folder: createFolder(), ticket: ticketId, name: `${ticketId} diagram` }),
        }, icon("plus", { size: 14 }), "New linked diagram") : null,
        state.returnTicket && tickets.open && tickets.find?.(state.returnTicket) ? el("button", {
          type: "button",
          class: "studio-btn studio-btn--small studio-btn--ghost",
          "data-testid": "tree-back-to-ticket",
          onClick: () => tickets.open(state.returnTicket),
        }, icon("tree-back", { size: 14 }), "Back to ticket") : null);
      ticketBar.replaceChildren(...(actions.childElementCount ? [chip, actions] : [chip]));
    }

    function renderState(state) {
      stateBox.removeAttribute("aria-busy");
      list.hidden = false;
      // While Home is showing it owns the calls to action; the tree only explains.
      const homeShown = !store?.getState?.().open;
      if (state.status === "idle" || (state.status === "loading" && !state.entries.length)) {
        list.hidden = true;
        skeleton();
        return;
      }
      if (state.status === "error") {
        list.hidden = true;
        showState("error", {
          title: "Couldn’t read your diagrams",
          message: state.error,
          iconName: "tree-alert",
          tone: "danger",
          actions: [stateButton("Try again", () => void directory.refresh(), { primary: !homeShown, testid: "tree-retry" })],
        });
        return;
      }
      if (!state.rootAvailable) {
        list.hidden = true;
        showState("no-root", standalone ? {
          title: "Choose a folder to keep your diagrams",
          message: "Each drawing is kept as a .ledgerdraw file in a diagrams folder beside your board.",
          actions: homeShown ? [] : [
            stateButton("Choose folder…", () => void directory.chooseFolder(), { testid: "tree-choose-folder", iconName: "tree-folder" }),
          ],
        } : {
          title: "Open a folder to keep diagrams",
          message: "Open your board’s folder in VS Code and your drawings are kept in its diagrams folder.",
        });
        return;
      }
      if (state.total === 0 && !state.entries.length) {
        list.hidden = true;
        showState("empty", {
          title: "No diagrams yet",
          message: "Diagrams you create appear here.",
          iconName: "tree-diagram",
          actions: homeShown ? [] : [
            stateButton("New diagram", () => void directory.newDiagram({ ticket: state.filter.ticketId || undefined }), { testid: "tree-empty-new", iconName: "plus" }),
          ],
        });
        return;
      }
      if (state.filter.ticketId && state.linkedStatus === "ready" && state.matches === 0 && !state.filter.text) {
        list.hidden = true;
        const ticket = tickets.find?.(state.filter.ticketId);
        showState("no-linked", {
          title: `Nothing linked to ${state.filter.ticketId} yet`,
          message: ticket ? "New linked diagrams stay linked to this ticket." : "This ticket is not on the current board.",
          iconName: "tree-ticket",
        });
        return;
      }
      if (state.filter.text && state.matches === 0 && !state.view.children.length) {
        list.hidden = true;
        showState("no-match", {
          title: "No matches",
          message: `Nothing is named like “${state.filter.text.trim()}”.`,
          iconName: "search",
          actions: [stateButton("Clear search", () => clearSearch(true), { testid: "tree-clear-search" })],
        });
        return;
      }
      stateBox.hidden = true;
      stateBox.replaceChildren();
    }

    function rowMeta(row) {
      if (row.type === "folder") {
        const count = D.studioTreeFiles ? D.studioTreeFiles(row.node).length : 0;
        return { short: count ? String(count) : "", long: count === 1 ? "1 diagram" : `${count} diagrams` };
      }
      const file = row.node.file ?? {};
      const age = D.studioTreeAge ? D.studioTreeAge(Number(file.modified), Date.now()) : "";
      const size = D.studioTreeBytes && Number.isFinite(file.size) ? D.studioTreeBytes(file.size) : "";
      return { short: age, long: [age && `Modified ${age.toLowerCase() === "just now" ? "just now" : age}`, size].filter(Boolean).join(" · ") };
    }

    function rowSignature(row, flags) {
      return [row.name, row.type, row.level, row.position, row.size, row.expanded, row.empty, flags.selected, flags.active,
        flags.save, flags.focus, flags.meta.short, flags.meta.long, flags.renaming].join("\u0001");
    }

    function buildRowContent(row, flags) {
      const legacy = row.type === "file" && /\.ledger\.json$/i.test(row.name);
      const folderIcon = row.expanded ? "tree-folder-open" : "tree-folder";
      const twisty = row.type === "folder"
        ? el("span", { class: "studio-tree__twisty", "data-role": "twisty", "aria-hidden": "true" }, icon("chevron-right", { size: 14 }))
        : el("span", { class: "studio-tree__twisty studio-tree__twisty--leaf", "aria-hidden": "true" });
      const glyph = el("span", { class: "studio-tree__icon", "aria-hidden": "true" },
        icon(row.type === "folder" ? folderIcon : legacy ? "tree-legacy" : "tree-diagram", { size: 16 }));
      const labelNode = flags.renaming ? renameField(row) : el("span", { class: "studio-tree__label", text: row.label });
      const trailing = [];
      if (legacy && !flags.renaming) {
        trailing.push(el("span", {
          class: "studio-tree__badge",
          text: "Older format",
          title: "Older .ledger.json format. Open it to upgrade to the new format.",
        }));
      }
      if (flags.active && ["dirty", "saving", "attention"].includes(flags.save)) {
        trailing.push(el("span", {
          class: "studio-tree__dot",
          "data-save": flags.save,
          title: flags.save === "saving" ? "Saving…" : flags.save === "attention" ? "Needs attention" : "Unsaved changes",
          "aria-hidden": "true",
        }));
      }
      if (!flags.renaming) {
        if (flags.meta.short) trailing.push(el("span", { class: "studio-tree__meta", text: flags.meta.short, "aria-hidden": "true" }));
        trailing.push(el("button", {
          type: "button",
          class: "studio-tree__more",
          tabindex: "-1",
          "aria-label": `More actions for ${row.label}`,
          title: "More actions",
          "data-testid": "tree-row-more",
          "data-role": "more",
        }, icon("more", { size: 14 })));
      }
      return [twisty, glyph, labelNode, ...trailing];
    }

    function renameField(row) {
      const input = el("input", {
        class: "studio-tree__rename",
        type: "text",
        value: renameDraft || row.label,
        "aria-label": row.type === "folder" ? `Rename folder ${row.label}` : `Rename diagram ${row.label}`,
        "aria-invalid": renameError ? "true" : "false",
        "aria-describedby": renameError ? "studioTreeRenameError" : undefined,
        maxlength: "120",
        spellcheck: "false",
        "data-testid": "tree-rename-input",
      });
      input.value = renameDraft || row.label;
      const wrap = el("span", { class: "studio-tree__rename-wrap" }, input,
        renameError ? el("span", { class: "studio-tree__rename-error", id: "studioTreeRenameError", role: "alert", text: renameError }) : null);
      let settled = false;
      const finish = async (commit) => {
        if (settled) return;
        settled = true;
        if (!commit || input.value.trim() === row.label) {
          renameError = "";
          renameDraft = "";
          directory.setRenaming("");
          focusRow(row.path);
          return;
        }
        const problem = directory.validateRename(row.node, input.value);
        if (problem) {
          settled = false;
          renameError = problem;
          renameDraft = input.value;
          render();
          return;
        }
        const result = await directory.rename(row.path, input.value);
        if (!result?.ok) {
          settled = false;
          renameError = result?.message || "The item could not be renamed.";
          renameDraft = input.value;
          if (directory.state.renaming !== row.path) directory.setRenaming(row.path);
          else render();
          return;
        }
        renameError = "";
        renameDraft = "";
        focusPath = result.path ?? row.path;
        render();
        focusRow(focusPath);
      };
      input.addEventListener("keydown", (event) => {
        event.stopPropagation();
        if (event.key === "Enter") {
          event.preventDefault();
          void finish(true);
        } else if (event.key === "Escape") {
          event.preventDefault();
          void finish(false);
        }
      });
      input.addEventListener("input", () => {
        renameDraft = input.value;
        if (renameError) {
          const problem = directory.validateRename(row.node, input.value);
          if (!problem) {
            renameError = "";
            input.setAttribute("aria-invalid", "false");
            input.removeAttribute("aria-describedby");
            wrap.querySelector(".studio-tree__rename-error")?.remove();
            const owner = wrap.closest('[role="treeitem"]');
            if (owner) owner.__renameError = "";
          }
        }
      });
      input.addEventListener("blur", () => {
        // Blur commits a valid name and quietly cancels an invalid one, like a file explorer.
        // Rows are rebuilt or reordered during render; losing focus that way is not the user leaving the field.
        if (settled || renderingRows || !input.isConnected) return;
        const problem = input.value.trim() === row.label ? null : directory.validateRename(row.node, input.value);
        void finish(!problem);
      });
      input.addEventListener("click", (event) => event.stopPropagation());
      input.addEventListener("dblclick", (event) => event.stopPropagation());
      input.addEventListener("pointerdown", (event) => event.stopPropagation());
      return wrap;
    }

    const rowNodes = new Map();
    let renderingRows = false;

    function rowKey(row) {
      return `${row.type}:${row.path}`;
    }

    function renderRows(state) {
      renderingRows = true;
      try {
        renderRowsNow(state);
      } finally {
        renderingRows = false;
      }
    }

    function renderRowsNow(state) {
      const textFilter = Boolean(state.filter.text.trim());
      rows = D.studioTreeRows ? D.studioTreeRows(state.view, state.expanded, { expandAll: textFilter || Boolean(state.filter.ticketId) }) : [];
      const active = openPath();
      const save = saveStatus();
      if (!rows.some((row) => row.path === focusPath)) {
        focusPath = rows.find((row) => row.path === state.selectedPath)?.path
          ?? rows.find((row) => row.path === active)?.path ?? rows[0]?.path ?? "";
      }
      const seen = new Set();
      let cursor = list.firstElementChild;
      for (const row of rows) {
        const key = rowKey(row);
        seen.add(key);
        const flags = {
          selected: row.path === state.selectedPath,
          active: row.type === "file" && Boolean(active) && row.path === active,
          save,
          focus: row.path === focusPath,
          renaming: state.renaming === row.path,
          meta: rowMeta(row),
        };
        let node = rowNodes.get(key);
        const signature = rowSignature(row, flags);
        if (!node) {
          node = el("div", { role: "treeitem", class: "studio-tree__item" });
          rowNodes.set(key, node);
        }
        node.__row = row;
        if (node.__signature !== signature || (flags.renaming && renameError !== node.__renameError)) {
          const keepRename = flags.renaming && node.__signature && node.__signatureRenaming && node.__renameError === renameError
            && node.querySelector(".studio-tree__rename");
          node.__signature = signature;
          node.__signatureRenaming = flags.renaming;
          node.__renameError = renameError;
          node.dataset.path = row.path;
          node.dataset.type = row.type;
          node.setAttribute("aria-level", String(row.level));
          node.setAttribute("aria-setsize", String(row.size));
          node.setAttribute("aria-posinset", String(row.position));
          node.setAttribute("aria-selected", flags.selected ? "true" : "false");
          node.setAttribute("aria-label", row.type === "folder" ? `${row.label}, folder` : row.label);
          if (row.type === "folder") node.setAttribute("aria-expanded", row.expanded ? "true" : "false");
          else node.removeAttribute("aria-expanded");
          if (flags.active) node.setAttribute("aria-current", "page");
          else node.removeAttribute("aria-current");
          if (flags.meta.long || row.type === "file") {
            node.title = row.type === "file" ? [row.path, flags.meta.long].filter(Boolean).join("\n") : `${row.path}\n${flags.meta.long}`;
          }
          node.tabIndex = flags.focus ? 0 : -1;
          node.draggable = !flags.renaming;
          node.classList.toggle("is-active", flags.active);
          node.classList.toggle("is-selected", flags.selected);
          node.classList.toggle("is-renaming", flags.renaming);
          node.classList.toggle("is-empty", Boolean(row.empty));
          node.style.setProperty("--level", String(row.level - 1));
          if (!keepRename) node.replaceChildren(...buildRowContent(row, flags));
        }
        if (node !== cursor) list.insertBefore(node, cursor);
        else cursor = cursor.nextElementSibling;
      }
      for (const [key, node] of rowNodes) {
        if (!seen.has(key)) {
          node.remove();
          rowNodes.delete(key);
        }
      }
    }

    function render() {
      const state = directory?.state;
      if (!state) return;
      const hadFocus = list.contains(document.activeElement) && !document.activeElement?.classList?.contains("studio-tree__rename");
      shell.dataset.status = state.status;
      shell.dataset.busy = state.busy || "";
      progress.hidden = !state.busy && state.status !== "loading";
      rootLabel.textContent = state.rootAvailable ? state.rootLabel : "";
      rootLabel.hidden = !rootLabel.textContent;
      titleCount.textContent = state.status === "ready" && state.rootAvailable && state.total ? String(state.total) : "";
      const canWrite = state.rootAvailable || standalone;
      newFolderButton.disabled = !canWrite || state.status === "error";
      refreshButton.disabled = state.status === "loading";
      if (searchInput.value !== state.filter.text && document.activeElement !== searchInput) searchInput.value = state.filter.text;
      searchClear.hidden = !searchInput.value;
      renderTicketBar(state);
      renderState(state);
      if (list.hidden) {
        list.replaceChildren();
        rowNodes.clear();
        rows = [];
      } else {
        renderRows(state);
      }
      notice.hidden = !state.truncated || list.hidden;
      notice.textContent = state.truncated ? "Some diagrams are not listed because the folder holds too many items. Move or delete some to see them all." : "";
      if (state.renaming) {
        const input = list.querySelector(".studio-tree__rename");
        if (input && document.activeElement !== input) {
          input.focus({ preventScroll: true });
          if (!renameDraft) {
            input.select();
          }
          input.scrollIntoView?.({ block: "nearest" });
        }
      } else if (hadFocus) {
        focusRow(focusPath, { preventScroll: false });
      }
    }

    function rowFor(path) {
      return path ? list.querySelector(`[role="treeitem"][data-path="${cssEscape(path)}"]`) : null;
    }

    function cssEscape(value) {
      return root.CSS?.escape ? root.CSS.escape(value) : String(value).replace(/["\\]/g, "\\$&");
    }

    function focusRow(path, { preventScroll = false } = {}) {
      const node = rowFor(path) ?? list.querySelector('[role="treeitem"][tabindex="0"]') ?? list.querySelector('[role="treeitem"]');
      if (!node) return false;
      setFocusPath(node.dataset.path);
      node.focus({ preventScroll });
      node.scrollIntoView?.({ block: "nearest" });
      return true;
    }

    function setFocusPath(path) {
      if (focusPath === path) return;
      focusPath = path;
      for (const node of list.children) node.tabIndex = node.dataset.path === path ? 0 : -1;
    }

    function moveFocus(index) {
      const row = rows[Math.max(0, Math.min(rows.length - 1, index))];
      if (!row) return;
      directory.select(row.path);
      focusRow(row.path);
    }

    function currentIndex() {
      return rows.findIndex((row) => row.path === focusPath);
    }

    function activate(row) {
      if (!row) return;
      if (row.type === "folder") {
        directory.toggle(row.path);
        return;
      }
      if (row.path === openPath() && store?.getState?.().open) {
        directory.select(row.path);
        return;
      }
      directory.open(row.path);
    }

    async function confirmDelete(row) {
      const label = row.label;
      const node = row.type === "folder" ? directory.find?.(row.path) ?? row.node : null;
      const counts = node && D.studioTreeCounts ? D.studioTreeCounts(node) : { diagrams: 0, folders: 0 };
      const message = D.studioTreeDeleteMessage
        ? D.studioTreeDeleteMessage({ type: row.type, label, ...counts, standalone })
        : `Delete “${label}”?`;
      const ok = ui?.dialog?.confirm ? await ui.dialog.confirm({
        title: row.type === "folder" ? `Delete folder “${label}”?` : `Delete “${label}”?`,
        message,
        confirmLabel: standalone ? "Delete permanently" : "Move to trash",
        cancelLabel: "Cancel",
        danger: true,
      }) : await root.LedgerBoardConfirm?.({ title: row.type === "folder" ? `Delete folder ${label}?` : `Delete ${label}?`,
        copy: message, confirmLabel: standalone ? "Delete permanently" : "Move to trash", cancelLabel: "Keep it" }) ?? false;
      if (!ok) {
        if (!document.activeElement || document.activeElement === document.body) focusRow(row.path);
        return;
      }
      const index = currentIndex();
      const result = await directory.delete(row.path);
      if (result?.ok) {
        const next = rows[Math.min(index, rows.length - 1)];
        if (next) focusPath = next.path;
        render();
        if (list.contains(document.activeElement) || document.activeElement === document.body) focusRow(focusPath);
        return;
      }
      // The host kept the item (and said why in a toast); keep the person where they were.
      focusRow(row.path);
    }

    async function duplicateRow(row) {
      const result = await directory.duplicate(row.path);
      if (result?.ok) {
        focusPath = result.path;
        render();
        focusRow(result.path);
      }
    }

    function startRename(row) {
      if (!row) return;
      renameError = "";
      renameDraft = "";
      directory.select(row.path);
      directory.setRenaming(row.path);
    }

    function moveTargetsMenu(row) {
      const targets = D.studioTreeMoveTargets ? D.studioTreeMoveTargets(directory.state.tree, row.path, row.type) : [];
      if (targets.length <= 1 && targets[0]?.current) return [{ label: "No other folders", disabled: true }];
      return targets.map((target) => ({
        label: target.path ? `${"\u2003".repeat(Math.max(0, target.depth - 1))}${target.name}` : "Top level",
        icon: target.path ? "tree-folder" : "tree-back",
        checked: target.current,
        disabled: target.current,
        onSelect: () => void directory.move(row.path, target.path).then((result) => {
          if (result?.ok) {
            focusPath = result.path;
            render();
            focusRow(result.path);
          }
        }),
      }));
    }

    function rowMenu(row, options) {
      if (!ui?.menu) return;
      directory.select(row.path);
      if (options?.anchor && !options.anchor.isConnected) {
        options = { ...options, anchor: rowFor(row.path)?.querySelector('[data-role="more"]') ?? options.anchor };
      }
      const mod = isMac() ? "⌘" : "Ctrl+";
      const items = row.type === "file" ? [
        { label: "Open", icon: "tree-open", shortcut: "Enter", onSelect: () => directory.open(row.path) },
        { separator: true },
        { label: "Rename", icon: "tree-rename", shortcut: "F2", onSelect: () => startRename(row) },
        { label: "Duplicate", icon: "tree-duplicate", shortcut: `${mod}D`, onSelect: () => void duplicateRow(row) },
        { label: "Move to", icon: "tree-move", items: moveTargetsMenu(row) },
        { separator: true },
        { label: standalone ? "Delete…" : "Move to trash…", icon: "tree-trash", danger: true, shortcut: isMac() ? "⌘⌫" : "Del", onSelect: () => void confirmDelete(row) },
      ] : [
        { label: "New diagram here", icon: "tree-new-diagram", onSelect: () => void studio.templates?.newFromStart?.({
          store, directory, folder: row.path, ticket: directory.state.filter.ticketId || undefined, announce,
        }) },
        { label: "New folder here", icon: "tree-new-folder", onSelect: () => void directory.newFolder({ parent: row.path }) },
        { separator: true },
        { label: "Rename", icon: "tree-rename", shortcut: "F2", onSelect: () => startRename(row) },
        { label: "Move to", icon: "tree-move", items: moveTargetsMenu(row) },
        { separator: true },
        { label: standalone ? "Delete…" : "Move to trash…", icon: "tree-trash", danger: true, shortcut: isMac() ? "⌘⌫" : "Del", onSelect: () => void confirmDelete(row) },
      ];
      ui.menu(items, { label: `${row.label} actions`, ...options, returnFocus: rowFor(row.path) ?? undefined });
    }

    function emptyAreaMenu(point) {
      if (!ui?.menu || !directory.state.rootAvailable) return;
      ui.menu([
        { label: "New diagram", icon: "tree-new-diagram", onSelect: () => void studio.templates?.newFromStart?.({ store, directory, folder: "", announce }) },
        { label: "New folder", icon: "tree-new-folder", onSelect: () => void directory.newFolder({ parent: "" }) },
        { separator: true },
        { label: "Refresh", icon: "tree-refresh", onSelect: () => void directory.refresh() },
      ], { point, label: "Diagram list actions" });
    }

    function clearSearch(focusSearch) {
      searchInput.value = "";
      searchClear.hidden = true;
      directory.setFilter({ text: "" });
      if (focusSearch) searchInput.focus();
    }

    function rowFromEvent(event) {
      const node = event.target?.closest?.('[role="treeitem"]');
      return node && list.contains(node) ? node.__row ?? null : null;
    }

    function onListKeydown(event) {
      const row = rowFromEvent(event);
      if (!row || event.target.classList?.contains("studio-tree__rename")) return;
      const index = rows.indexOf(row) >= 0 ? rows.indexOf(row) : currentIndex();
      const mod = event.ctrlKey || event.metaKey;
      let handled = true;
      switch (event.key) {
        case "ArrowDown": moveFocus(index + 1); break;
        case "ArrowUp": moveFocus(index - 1); break;
        case "Home": moveFocus(0); break;
        case "End": moveFocus(rows.length - 1); break;
        case "ArrowRight":
          if (row.type === "folder" && !row.expanded) directory.expand(row.path);
          else if (row.type === "folder" && rows[index + 1]?.parent === row.path) moveFocus(index + 1);
          break;
        case "ArrowLeft":
          if (row.type === "folder" && row.expanded) directory.collapse(row.path);
          else if (row.parent) moveFocus(rows.findIndex((item) => item.path === row.parent));
          break;
        case "Enter":
        case " ":
          if (mod || event.altKey) {
            handled = false;
            break;
          }
          activate(row);
          break;
        case "F2": startRename(row); break;
        case "Delete": void confirmDelete(row); break;
        case "Backspace":
          if (mod) void confirmDelete(row);
          else handled = false;
          break;
        case "ContextMenu":
          rowMenu(row, { anchor: rowFor(row.path) });
          break;
        default:
          handled = false;
      }
      if (!handled && event.key === "F10" && event.shiftKey) {
        rowMenu(row, { anchor: rowFor(row.path) });
        handled = true;
      }
      if (!handled && mod && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "d") {
        if (row.type === "file") void duplicateRow(row);
        handled = true;
      }
      if (!handled && !mod && !event.altKey && event.key.length === 1 && event.key !== " " && D.studioTreeTypeAhead) {
        const now = Date.now();
        typeAhead = { text: now - typeAhead.at < TYPEAHEAD_MS ? typeAhead.text + event.key : event.key, at: now };
        const found = D.studioTreeTypeAhead(rows, typeAhead.text, index);
        if (found >= 0) moveFocus(found);
        handled = true;
      }
      if (handled) {
        event.preventDefault();
        event.stopPropagation();
      }
    }

    function onListClick(event) {
      if (event.target.closest?.(".studio-tree__rename-wrap")) return;
      const row = rowFromEvent(event);
      if (!row) return;
      setFocusPath(row.path);
      const more = event.target.closest?.('[data-role="more"]');
      if (more) {
        event.stopPropagation();
        rowMenu(row, { anchor: more, align: "end", returnFocus: rowFor(row.path) });
        return;
      }
      if (event.target.closest?.('[data-role="twisty"]')) {
        directory.select(row.path);
        directory.toggle(row.path);
        return;
      }
      directory.select(row.path);
      activate(row);
    }

    function onListContextMenu(event) {
      event.preventDefault();
      const row = rowFromEvent(event);
      if (row) {
        setFocusPath(row.path);
        rowMenu(row, { point: { x: event.clientX, y: event.clientY } });
      } else {
        emptyAreaMenu({ x: event.clientX, y: event.clientY });
      }
    }

    function dropTargetFor(event) {
      if (!drag) return null;
      const overRoot = event.target?.closest?.(".studio-tree__rootdrop");
      const row = overRoot ? null : rowFromEvent(event);
      const folder = row ? (row.type === "folder" ? row.path : row.parent) : "";
      const problem = D.studioTreeMoveProblem ? D.studioTreeMoveProblem(drag.path, drag.type, folder) : null;
      return { folder, row, allowed: !problem };
    }

    function markDrop(folder) {
      for (const node of list.querySelectorAll(".is-drop-target")) node.classList.remove("is-drop-target");
      rootDrop.classList.toggle("is-drop-target", folder === "");
      if (folder) rowFor(folder)?.classList.add("is-drop-target");
      shell.dataset.dropFolder = folder ?? "";
    }

    function endDrag() {
      drag = null;
      delete shell.dataset.dragging;
      markDrop(null);
      for (const node of list.querySelectorAll(".is-dragging")) node.classList.remove("is-dragging");
    }

    function onDragStart(event) {
      const row = rowFromEvent(event);
      if (!row || directory.state.renaming) {
        event.preventDefault();
        return;
      }
      drag = { path: row.path, type: row.type, hover: "", since: 0 };
      event.dataTransfer?.setData(DRAG_TYPE, row.path);
      event.dataTransfer?.setData("text/plain", row.label);
      if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
      root.document.dispatchEvent(new root.CustomEvent("studio-diagram-drag", { detail: { path: row.path, type: row.type } }));
      shell.dataset.dragging = row.type;
      rowFor(row.path)?.classList.add("is-dragging");
    }

    function onDragOver(event) {
      const target = dropTargetFor(event);
      if (!target) return;
      if (!target.allowed) {
        markDrop(null);
        if (event.dataTransfer) event.dataTransfer.dropEffect = "none";
        return;
      }
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
      markDrop(target.folder);
      const hovered = target.row?.type === "folder" && !target.row.expanded ? target.row.path : "";
      const now = Date.now();
      if (hovered !== drag.hover) {
        drag.hover = hovered;
        drag.since = now;
      } else if (hovered && now - drag.since >= AUTO_EXPAND_MS) {
        drag.hover = "";
        directory.expand(hovered);
      }
    }

    function onDrop(event) {
      const target = dropTargetFor(event);
      const source = drag;
      endDrag();
      if (!target || !source || !target.allowed) return;
      event.preventDefault();
      void directory.move(source.path, target.folder).then((result) => {
        if (result?.ok) {
          focusPath = result.path;
          render();
        }
      });
    }

    function onDragLeave(event) {
      if (!shell.contains(event.relatedTarget)) markDrop(null);
    }

    function onDragEnd() {
      endDrag();
      root.document.dispatchEvent(new root.CustomEvent("studio-diagram-drag"));
    }

    const onGalleryDrag = (event) => {
      if (event.detail?.path) {
        drag = { ...event.detail, hover: "", since: 0 };
        shell.dataset.dragging = "file";
      } else endDrag();
    };
    root.document.addEventListener("studio-diagram-drag", onGalleryDrag);
    cleanups.push(() => root.document.removeEventListener("studio-diagram-drag", onGalleryDrag));
    list.addEventListener("keydown", onListKeydown);
    list.addEventListener("click", onListClick);
    list.addEventListener("contextmenu", onListContextMenu);
    list.addEventListener("focusin", (event) => {
      const row = rowFromEvent(event);
      if (row) setFocusPath(row.path);
    });
    body.addEventListener("contextmenu", (event) => {
      if (event.target === body || event.target === notice || event.target === rootDrop) {
        event.preventDefault();
        emptyAreaMenu({ x: event.clientX, y: event.clientY });
      }
    });
    for (const target of [list, rootDrop]) {
      target.addEventListener("dragstart", onDragStart);
      target.addEventListener("dragenter", onDragOver);
      target.addEventListener("dragover", onDragOver);
      target.addEventListener("drop", onDrop);
      target.addEventListener("dragleave", onDragLeave);
      target.addEventListener("dragend", onDragEnd);
    }
    const bodyOver = (event) => {
      if (drag && (event.target === body)) {
        const problem = D.studioTreeMoveProblem?.(drag.path, drag.type, "");
        if (!problem) {
          event.preventDefault();
          if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
          markDrop("");
        }
      }
    };
    body.addEventListener("dragenter", bodyOver);
    body.addEventListener("dragover", bodyOver);
    body.addEventListener("drop", (event) => {
      if (event.target !== body || !drag) return;
      const source = drag;
      endDrag();
      if (D.studioTreeMoveProblem?.(source.path, source.type, "")) return;
      event.preventDefault();
      void directory.move(source.path, "");
    });

    const newOptions = () => ({
      folder: createFolder(),
      ticket: directory.state.filter.ticketId || undefined,
      name: directory.state.filter.ticketId && tickets.find?.(directory.state.filter.ticketId) ? `${directory.state.filter.ticketId} diagram` : undefined,
    });
    newDiagramButton.addEventListener("click", () => void studio.templates?.newFromStart?.({ store, directory, ...newOptions(), announce }));
    studio.templates?.bindMenu?.(newDiagramButton, newDiagramMenu, {
      blank: () => void directory.newDiagram(newOptions()),
      template: () => void studio.templates.newFromStart({ store, directory, ...newOptions(), announce }),
    });
    newFolderButton.addEventListener("click", () => void directory.newFolder({ parent: createFolder() }));
    refreshButton.addEventListener("click", () => {
      void directory.refresh().then(() => announce("Diagram list refreshed."));
    });
    searchInput.addEventListener("input", () => {
      searchClear.hidden = !searchInput.value;
      directory.setFilter({ text: searchInput.value });
    });
    searchInput.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && searchInput.value) {
        event.preventDefault();
        event.stopPropagation();
        clearSearch(true);
      } else if (event.key === "ArrowDown") {
        event.preventDefault();
        if (rows.length) moveFocus(0);
      } else if (event.key === "Enter") {
        event.preventDefault();
        const first = rows.find((row) => row.type === "file");
        if (first) {
          directory.open(first.path);
          focusRow(first.path);
        }
      }
    });
    searchClear.addEventListener("click", () => clearSearch(true));

    const unsubscribe = directory?.subscribe?.((_state, reason) => {
      if (reason === "renaming" && !directory.state.renaming) {
        renameError = "";
        renameDraft = "";
      }
      if (reason === "selection" || reason === "reveal" || reason === "open-file") {
        const target = directory.state.selectedPath;
        if (target) focusPath = target;
      }
      render();
      if (reason === "reveal") rowFor(directory.state.selectedPath)?.scrollIntoView?.({ block: "nearest" });
    });
    if (unsubscribe) cleanups.push(unsubscribe);
    const unsubscribeStore = store?.subscribe?.(() => render(), ["save", "open"]);
    if (unsubscribeStore) cleanups.push(unsubscribeStore);

    const api = {
      focus() {
        const renameInput = list.querySelector(".studio-tree__rename");
        if (renameInput) {
          renameInput.focus();
          return;
        }
        if (!focusRow(focusPath || directory.state.selectedPath)) searchInput.focus();
      },
      focusSearch() {
        searchInput.focus();
        searchInput.select();
      },
      render,
      destroy() {
        for (const cleanup of cleanups.splice(0)) cleanup();
        container.replaceChildren();
        delete container.__studioTree;
      },
    };
    container.__studioTree = api;

    render();
    return api;
  }

  studio.tree = { mount: mountTree };

})(typeof window !== "undefined" ? window : globalThis);
