/**
 * Browser-side VS Code API stub for the webview harness.
 *
 * Loads before `board-model.js` and `app.js`, so the app sees a working
 * `acquireVsCodeApi()`. All bundle state lives in this page, which keeps every
 * spec isolated. `window.ledgerboardHarness` lets specs drive host-side events
 * such as external file changes and load failures.
 */
(function initializeWebviewHarness() {
  "use strict";

  const element = document.getElementById("harnessBundle");
  const initial = JSON.parse(element ? element.textContent : "{}");
  const state = { ...initial };
  const posted = [];
  let reviewedSave = null;
  let operationNumber = 0;
  let holdStageResponses = false;
  let holdSaveResponses = false;
  let holdExternalReloads = false;
  let snapshotExternalReloads = false;
  let holdInitialLoad = window.ledgerboardHoldInitialLoad === true;
  let initialLoadHeld = false;
  const heldExternalReloads = [];
  const queuedStageFailures = [];
  const heldStageResponses = [];
  const heldSaveResponses = [];
  const storage = {
    adapterId: "vscode-workspace",
    capabilities: {
      directoryPersistence: true,
      externalChangeDetection: true,
      revisions: false,
      offlineQueueing: false,
      deletion: false,
      multiFileTransactions: false,
      conditionalWrite: false,
    },
  };

  function dispatch(data) {
    window.dispatchEvent(new MessageEvent("message", { data }));
  }

  function validateState() {
    return window.LedgerBoardModel.validateBundleSources(
      state.boardSource,
      state.configSource,
      state.historySource,
    );
  }

  function externalFailure(error, fileNames) {
    return {
      type: "externalChange",
      status: "invalid",
      fileName: fileNames[0],
      fileNames,
      message: error.message,
      line: typeof error.line === "number" ? error.line : null,
      reference: error.reference,
      field: error.field,
      canNormalize: Boolean(error.canNormalize),
      bundle: { boardSource: state.boardSource, configSource: state.configSource, historySource: state.historySource },
    };
  }

  // Mirrors the extension host's external-change monitor: the host reports a
  // settled write once, after validating it, and never posts a half-written
  // bundle to the webview.
  function externalWrite(sources, fileNames = Object.keys(sources).map((key) => ({
    boardSource: "BOARD.md",
    configSource: "KANBAN-CONFIG.md",
    historySource: "KANBAN-HISTORY.md",
  })[key])) {
    Object.assign(state, sources);
    try {
      validateState();
      dispatch({ type: "externalChange", status: "valid", fileName: fileNames[0], fileNames,
        bundle: { boardSource: state.boardSource, configSource: state.configSource, historySource: state.historySource } });
    } catch (error) {
      dispatch(externalFailure(error, fileNames));
    }
  }

  function load({ external = false, fileNames = [], sources = state } = {}) {
    // The extension host validates before posting, and reports a load error
    // with a normalization hint when the bundle is unusable. An external
    // refresh reports the failure as an invalid external change instead, so
    // the last valid board stays on screen. Mirror that here so specs
    // exercise the same webview code paths.
    try {
      if (window.ledgerboardStartupProfile) performance.mark("ledgerboard:host-data-start");
      const validation = window.LedgerBoardModel.validateBundleSources(
        sources.boardSource,
        sources.configSource,
        sources.historySource,
      );
      if (window.ledgerboardStartupProfile) performance.mark("ledgerboard:host-data-ready");
      dispatch({
        type: "load",
        bundle: {
          ...sources,
          storage,
          bundleVersion: validation.bundleVersion,
          declaredBundleVersion: validation.declaredBundleVersion,
          requiresMigration: validation.requiresMigration,
          warnings: validation.warnings,
        },
      });
    } catch (error) {
      if (external) {
        dispatch(externalFailure(error, fileNames));
        return;
      }
      dispatch({
        type: "loadError",
        message: error.message,
        code: error.code,
        fileName: error.fileName,
        line: error.line,
        ticketId: error.ticketId,
        reference: error.reference,
        field: error.field,
        boardSource: sources.boardSource,
        configSource: sources.configSource,
        historySource: sources.historySource,
        canNormalize: Boolean(error.canNormalize),
      });
    }
  }

  function stageSave(request) {
    const model = window.LedgerBoardModel;
    if (!request || !request.base) {
      throw new Error("The harness received an empty save request.");
    }
    const current = {
        boardSource: state.boardSource,
        configSource: state.configSource,
        historySource: state.historySource,
    };
    const plan = request.merge
      ? model.planBundleMergeSave({ request, current, at: "2026-04-03T12:00:00.000Z" })
      : model.planBundleSave({ ...request, current: request.base, at: "2026-04-03T12:00:00.000Z" });
    reviewedSave = {
      operationId: `harness-save-${++operationNumber}`,
      base: request.base,
      current,
      next: plan.bundle,
      events: plan.events,
      changedFiles: window.LedgerBoardStorage.BUNDLE_FILES.filter((name) =>
        window.LedgerBoardStorage.bundleSource(current, name)
        !== window.LedgerBoardStorage.bundleSource(plan.bundle, name)),
      eventTimestamp: "2026-04-03T12:00:00.000Z",
      ...(plan.semantic ? { conflicts: plan.conflicts, changes: plan.changes, safeChanges: plan.safeChanges, semantic: true,
        ...(plan.renames ? { renames: plan.renames } : {}) } : {}),
    };
    return reviewedSave;
  }

  async function saveReviewed(operationId) {
    const stage = reviewedSave;
    if (!stage || stage.operationId !== operationId) throw new Error("Review is no longer available.");
    if (!stage.semantic && stage.base.historySource !== stage.current.historySource) throw new Error("History changed.");
    const contract = window.LedgerBoardStorage;
    await contract.commitReviewedBundle({
      adapterId: storage.adapterId,
      capabilities: storage.capabilities,
      operationId,
      eventTimestamp: stage.eventTimestamp,
      base: stage.base,
      reviewed: stage.current,
      next: stage.next,
      events: stage.events,
      changedFiles: stage.changedFiles,
      validate: (bundle) => window.LedgerBoardModel.validateBundleSources(
        bundle.boardSource, bundle.configSource, bundle.historySource,
      ),
      read: async () => ({ ...state }),
      writeFile: async (name, value) => {
        if (name === "BOARD.md") state.boardSource = value;
        if (name === "KANBAN-CONFIG.md") state.configSource = value;
        if (name === "KANBAN-HISTORY.md") state.historySource = value;
      },
    });
    reviewedSave = null;
    return { ...state, events: stage.events, ...(stage.renames ? { renames: stage.renames } : {}) };
  }

  // Diagram files mirror the extension host's DiagramFileStore: a save re-reads
  // the file and refuses to overwrite text that changed since it was opened.
  // Files with a `path` also live in the diagrams folder tree, which follows
  // the same rules and failure codes as both real hosts. Other items stand for
  // anything else a file manager can put there; the tree never lists them and
  // a folder that holds one is never deleted.
  const diagramFiles = new Map();
  const diagramFolders = new Map();
  const diagramOtherItems = new Map();
  const retiredDiagramFiles = new Map();
  const queuedDiagramTreeFailures = new Map();
  const diagramOpenQueue = [];
  const diagramPacks = new Map();
  const diagramIconSets = new Map();
  const diagramIconOpenQueue = [];
  const diagramPackOpenQueue = [];
  let diagramPackListOnlyBoard = false;
  const diagramExports = [];
  let diagramFileNumber = 0;
  let holdDiagramSaves = false;
  const heldDiagramReads = [];
  const heldDiagramSaves = [];
  let diagramOneDriveSession;
  const diagramTreeState = { available: true, entryLimit: null, events: true, modified: 0 };
  const diagramTreeMutations = new Set(["diagramCreate", "diagramNewFolder", "diagramRename", "diagramMove", "diagramDelete"]);

  // client.js runs before the webview scripts, so the shared rules are read when first used.
  function treeRules() {
    if (!window.LedgerBoardDiagramTreeRules) window.LedgerBoardDiagramAssets?.loadTreeRules();
    const rules = window.LedgerBoardDiagramTreeRules;
    if (!rules) throw new Error("The harness needs the diagram tree rules script.");
    return rules;
  }

  class DiagramTreeFailure extends Error {
    constructor(message, code) {
      super(message);
      this.code = code;
    }
  }

  function diagramFileId(name) {
    for (const [fileId, file] of diagramFiles) {
      if (file.name === name) return fileId;
    }
    const fileId = `harness-diagram-${++diagramFileNumber}`;
    diagramFiles.set(fileId, { name, source: "" });
    return fileId;
  }

  function treeFile(path) {
    const key = treeRules().nameKey(path);
    for (const [fileId, file] of diagramFiles) {
      if (file.path !== undefined && treeRules().nameKey(file.path) === key) return [fileId, file];
    }
    return null;
  }

  function treeEntry(path) {
    const key = treeRules().nameKey(path);
    const folder = diagramFolders.get(key);
    if (folder !== undefined) return { type: "folder", path: folder, name: treeRules().treeLeafName(folder) };
    const found = treeFile(path);
    if (found) return { type: "file", path: found[1].path, name: found[1].name, fileId: found[0] };
    const other = diagramOtherItems.get(key);
    return other ? { type: "other", path: other.path, name: treeRules().treeLeafName(other.path) } : null;
  }

  function treeChildren(folderPath) {
    const rules = treeRules();
    const key = rules.nameKey(folderPath);
    const paths = [...diagramFolders.values(), ...[...diagramFiles.values()].filter((file) => file.path !== undefined)
      .map((file) => file.path), ...[...diagramOtherItems.values()].map((item) => item.path)];
    return paths.filter((path) => rules.nameKey(rules.parentTreePath(path)) === key);
  }

  function treeSegments(path, allowRoot = false) {
    const parsed = treeRules().parseTreePath(path, { allowRoot });
    if (parsed.problem) throw new DiagramTreeFailure(parsed.problem, "invalid");
    return parsed.segments;
  }

  function ensureTreeFolder(segments) {
    const rules = treeRules();
    let path = "";
    for (const segment of segments) {
      const existing = treeEntry(rules.joinTreePath(path, segment));
      path = existing?.path ?? rules.joinTreePath(path, segment);
      if (existing && existing.type !== "folder") throw new DiagramTreeFailure(`${path} already exists and is not a folder.`, "exists");
      if (!existing) diagramFolders.set(rules.nameKey(path), path);
    }
    return path;
  }

  function locateTreeEntry(segments) {
    const rules = treeRules();
    let path = "";
    for (const [index, segment] of segments.entries()) {
      const entry = treeEntry(rules.joinTreePath(path, segment));
      if (!entry) throw new DiagramTreeFailure(`${rules.joinTreePath(path, segment)} was moved or deleted. Refresh the list.`, "stale");
      if (index < segments.length - 1 && entry.type !== "folder") {
        throw new DiagramTreeFailure(`${entry.path} is not a folder.`, "invalid");
      }
      path = entry.path;
      if (index === segments.length - 1) {
        if (entry.type === "other") throw new DiagramTreeFailure(`${path} is not a diagram or a folder LedgerBoard manages.`, "invalid");
        return { ...entry, parentPath: rules.parentTreePath(entry.path) };
      }
    }
    throw new DiagramTreeFailure("Choose a diagram or folder.", "invalid");
  }

  function requireFreeTreeName(folderPath, name, currentName) {
    const conflict = treeEntry(treeRules().joinTreePath(folderPath, name));
    if (conflict && conflict.name !== currentName) {
      throw new DiagramTreeFailure(`${conflict.path} already exists. Nothing was overwritten.`, "exists");
    }
  }

  function relocateTreeEntry(entry, path) {
    const rules = treeRules();
    const depth = entry.path.split("/").length;
    const moved = (current) => [path, ...current.split("/").slice(depth)].join("/");
    if (entry.type === "folder") {
      for (const [key, folder] of [...diagramFolders]) {
        if (!rules.isWithinTreePath(folder, entry.path)) continue;
        diagramFolders.delete(key);
        diagramFolders.set(rules.nameKey(moved(folder)), moved(folder));
      }
    }
    for (const file of diagramFiles.values()) {
      if (file.path === undefined || !rules.isWithinTreePath(file.path, entry.path)) continue;
      file.path = moved(file.path);
      file.name = rules.treeLeafName(file.path);
    }
    for (const [key, item] of [...diagramOtherItems]) {
      if (!rules.isWithinTreePath(item.path, entry.path)) continue;
      diagramOtherItems.delete(key);
      item.path = moved(item.path);
      diagramOtherItems.set(rules.nameKey(item.path), item);
    }
    return relocatedTreeEntry(entry.type, path);
  }

  function relocatedTreeEntry(type, path) {
    return type === "folder" ? { path } : { path, fileId: treeFile(path)[0] };
  }

  function treeHeight(folderPath) {
    const heights = treeChildren(folderPath).map((path) => {
      const { type } = treeEntry(path);
      return type === "folder" ? 1 + treeHeight(path) : type === "file" ? 1 : 0;
    });
    return Math.max(0, ...heights);
  }

  function addTreeFile(path, source, modified) {
    const fileId = `harness-diagram-${++diagramFileNumber}`;
    diagramTreeState.modified += 1;
    diagramFiles.set(fileId, {
      name: treeRules().treeLeafName(path),
      source,
      path,
      modified: Number.isFinite(modified) ? modified : diagramTreeState.modified,
    });
    return fileId;
  }

  function listDiagramTree() {
    const rules = treeRules();
    if (!diagramTreeState.available) return { entries: [], truncated: false, rootAvailable: false, rootLabel: "" };
    const entries = [
      ...[...diagramFolders.values()].filter((path) => {
        if (path.includes("/") || !rules.isPackFolderName(path)) return true;
        const children = treeChildren(path).map((child) => ({ name: rules.treeLeafName(child) }));
        return rules.packFolderVisible(path, [...children, ...[...diagramPacks.keys()].map((name) => ({ name }))]);
      }).map((path) => ({ path, type: "folder", name: rules.treeLeafName(path) })),
      ...[...diagramFiles].filter(([, file]) => file.path !== undefined).map(([fileId, file]) => ({
        path: file.path,
        type: "file",
        name: file.name,
        fileId,
        size: new TextEncoder().encode(file.source).length,
        modified: file.modified ?? 0,
      })),
    ].sort((left, right) => left.path.split("/").length - right.path.split("/").length || rules.compareNames(left.path, right.path));
    const limit = diagramTreeState.entryLimit ?? rules.TREE_ENTRY_LIMIT;
    return {
      entries: rules.sortTreeEntries(entries.slice(0, limit)),
      truncated: entries.length > limit,
      rootAvailable: true,
      rootLabel: "workspace/diagrams",
    };
  }

  function retireTreeFiles(prefix) {
    const rules = treeRules();
    for (const [fileId, file] of [...diagramFiles]) {
      if (file.path === undefined || !rules.isWithinTreePath(file.path, prefix)) continue;
      diagramFiles.delete(fileId);
      retiredDiagramFiles.set(fileId, file.name);
    }
    for (const [key, folder] of [...diagramFolders]) {
      if (rules.isWithinTreePath(folder, prefix)) diagramFolders.delete(key);
    }
    for (const [key, item] of [...diagramOtherItems]) {
      if (rules.isWithinTreePath(item.path, prefix)) diagramOtherItems.delete(key);
    }
  }

  /**
   * Refuses to delete a folder unless everything inside it is a diagram or a
   * folder, as the real hosts do after walking it. Like them, it never looks
   * inside an unmanaged folder: that folder alone is one unmanaged item.
   */
  function requireDeletableTreeFolder(path) {
    const rules = treeRules();
    const inside = (itemPath) => itemPath !== path && rules.isWithinTreePath(itemPath, path);
    const others = [...diagramOtherItems.values()].filter((item) => inside(item.path));
    const hidden = (itemPath) => others.some((outer) => outer.source === null && outer.path !== itemPath
      && rules.isWithinTreePath(itemPath, outer.path));
    const unmanaged = others.filter((item) => !hidden(item.path));
    const managed = [...diagramFolders.values(), ...[...diagramFiles.values()].map((file) => file.path)]
      .filter((itemPath) => itemPath !== undefined && inside(itemPath));
    const problem = rules.folderDeleteProblem(path, {
      unmanaged: unmanaged.length,
      unmanagedFiles: unmanaged.filter((item) => item.source !== null).length,
      incomplete: managed.length + unmanaged.length > rules.TREE_ENTRY_LIMIT,
    });
    if (problem) throw new DiagramTreeFailure(problem, "unmanaged");
  }

  function diagramTreeRequest(message) {
    const rules = treeRules();
    if (!diagramTreeState.available) {
      throw new DiagramTreeFailure("Choose a local folder to browse its diagrams.", "permission");
    }
    if (message.type === "diagramCreate") {
      const segments = treeSegments(message.path);
      const requested = segments[segments.length - 1];
      const problem = rules.diagramNameProblem(requested);
      if (problem) throw new DiagramTreeFailure(problem, "invalid");
      if (typeof message.source !== "string") throw new DiagramTreeFailure("The diagram is not text.", "invalid");
      const parent = ensureTreeFolder(segments.slice(0, -1));
      const taken = new Set(treeChildren(parent).map((path) => rules.nameKey(rules.treeLeafName(path))));
      const name = message.unique === true
        ? rules.uniqueTreeName(requested, taken)
        : taken.has(rules.nameKey(requested)) ? null : requested;
      if (!name) {
        throw new DiagramTreeFailure(message.unique === true
          ? `No free name is left for ${requested}. Nothing was created.`
          : `${rules.joinTreePath(parent, requested)} already exists. Nothing was overwritten.`, "exists");
      }
      const path = rules.joinTreePath(parent, name);
      return { file: { fileId: addTreeFile(path, message.source), name, path, source: message.source } };
    }
    if (message.type === "diagramNewFolder") return { path: ensureTreeFolder(treeSegments(message.path)) };
    const entry = locateTreeEntry(treeSegments(message.path));
    if (message.type === "diagramRename") {
      const { name, problem } = rules.renamedEntryName(entry.name, message.name, entry.type);
      if (problem) throw new DiagramTreeFailure(problem, "invalid");
      requireFreeTreeName(entry.parentPath, name, entry.name);
      return relocateTreeEntry(entry, rules.joinTreePath(entry.parentPath, name));
    }
    if (message.type === "diagramMove") {
      const folderSegments = treeSegments(message.folder, true);
      const target = folderSegments.length > 0 ? locateTreeEntry(folderSegments) : { type: "folder", path: "" };
      if (target.type !== "folder") throw new DiagramTreeFailure(`${target.path} is not a folder.`, "invalid");
      if (entry.type === "folder" && rules.isWithinTreePath(target.path, entry.path)) {
        throw new DiagramTreeFailure(`${entry.name} cannot move into itself.`, "invalid");
      }
      if (rules.nameKey(target.path) === rules.nameKey(entry.parentPath)) return relocatedTreeEntry(entry.type, entry.path);
      const height = entry.type === "folder" ? treeHeight(entry.path) : 0;
      if (folderSegments.length + 1 + height > rules.TREE_DEPTH_LIMIT) {
        throw new DiagramTreeFailure(`Moving ${entry.name} there would nest diagrams more than ${rules.TREE_DEPTH_LIMIT} levels deep.`, "invalid");
      }
      requireFreeTreeName(target.path, entry.name);
      return relocateTreeEntry(entry, rules.joinTreePath(target.path, entry.name));
    }
    if (entry.type === "folder") requireDeletableTreeFolder(entry.path);
    retireTreeFiles(entry.path);
    return {};
  }

  function signalDiagramTreeChange() {
    dispatch({ type: "diagramTreeChanged" });
  }

  function packAdapter() {
    return {
      async *entries() {
        for (const [name, entry] of diagramPacks) yield { name, kind: entry.linked ? "link" : "file", ref: name };
      },
      async stat(name) {
        const entry = diagramPacks.get(name);
        if (!entry) throw new DiagramTreeFailure(`${name} was moved or deleted.`, "stale");
        return { kind: entry.linked ? "link" : "file", size: entry.size ?? new TextEncoder().encode(entry.source).length };
      },
      async read(name) {
        const entry = diagramPacks.get(name);
        if (!entry) throw new DiagramTreeFailure(`${name} was moved or deleted.`, "stale");
        return entry.source;
      },
      async write(_folder, name, source) { diagramPacks.set(name, { source }); },
      async remove(_folder, entry) { diagramPacks.delete(entry.name); },
    };
  }

  function packParser() {
    const parse = window.LedgerBoardDiagramAssets.load().parsePackSource;
    if (!parse) throw new Error("The harness needs the shape pack validator.");
    return parse;
  }

  function publicPackListing(listing) {
    return { ...listing, entries: listing.entries.map(({ ref: _ref, ...entry }) => entry) };
  }

  async function diagramPackRequest(message) {
    const rules = treeRules();
    if (message.type === "diagramPackOpen") {
      const next = diagramPackOpenQueue.shift();
      if (!next) return { ok: false, cancelled: true };
      if (next.linked) return { ok: false, code: "invalid", message: `${next.name} is a link. LedgerBoard does not follow links.` };
      return { ok: true, file: { name: next.name, source: next.source } };
    }
    if (!diagramTreeState.available) {
      return message.type === "diagramPackList"
        ? { ok: true, entries: [], count: 0, total: 0, truncated: false, rootAvailable: false }
        : { ok: false, code: "permission", message: "Choose a local folder before using shape packs." };
    }
    const folder = {};
    if (message.type === "diagramPackList") {
      if (diagramPackListOnlyBoard && !message.boardOnly) return { ok: true, entries: [], count: 0, total: 0, truncated: false, rootAvailable: false };
      return { ok: true, ...publicPackListing(await rules.listPackFiles(folder, packAdapter())), rootAvailable: true };
    }
    if (message.type === "diagramPackRead") return { ok: true, file: await rules.readPackFile(folder, message.name, packAdapter()) };
    if (message.type === "diagramPackWrite") {
      const file = await rules.writePackFile(folder, message.name, message.source, packAdapter(), packParser());
      if (diagramTreeState.events) signalDiagramTreeChange();
      return { ok: true, file };
    }
    if (message.type === "diagramPackDelete") {
      const result = await rules.deletePackFile(folder, message.name, packAdapter());
      if (diagramTreeState.events) signalDiagramTreeChange();
      return { ok: true, ...result };
    }
    return { ok: false, code: "error", message: "Unknown shape pack request." };
  }

  function handleDiagramMessage(message) {
    const reply = (result) => dispatch({ type: "diagramResult", requestId: message.requestId, ...result });
    const failure = queuedDiagramTreeFailures.get(message.type)?.shift();
    if (failure) {
      reply({ ok: false, code: "error", ...failure });
      return;
    }
    if (message.type === "diagramIconList") reply({ ok: true, providers: [...diagramIconSets.keys()] });
    else if (message.type === "diagramIconRead") reply({ ok: true, pack: diagramIconSets.get(message.provider) ?? null });
    else if (message.type === "diagramIconWrite") { diagramIconSets.set(message.provider, message.pack); reply({ ok: true }); }
    else if (message.type === "diagramIconDelete") { diagramIconSets.delete(message.provider); reply({ ok: true }); }
    else if (message.type === "diagramIconOpen") {
      const inputs = diagramIconOpenQueue.shift();
      reply(inputs ? { ok: true, inputs } : { ok: false, code: "unsupported" });
    }
    else if (message.type.startsWith("diagramPack")) {
      void diagramPackRequest(message).then(reply, (error) => reply({ ok: false, code: error.code || "error", message: error.message }));
    } else if (message.type.startsWith("diagramOneDrive") && window.__ledgerboardDiagramOneDriveConnect) {
      if (!diagramOneDriveSession) {
        window.LedgerBoardDiagramAssets.load();
        diagramOneDriveSession = window.LedgerBoardDiagramOneDrive.createOneDriveDiagramSession({
          readDiagram: window.LedgerBoardDiagram.readDiagram, connect: window.__ledgerboardDiagramOneDriveConnect,
        });
      }
      void diagramOneDriveSession.request(message).then(reply);
    } else if (message.type.startsWith("diagramOneDrive")) {
      reply({ ok: message.type === "diagramOneDriveStatus", available: false });
    } else if (message.type === "diagramTree" || message.type === "diagramLinks") {
      reply({ ok: true, ...listDiagramTree() });
    } else if (diagramTreeMutations.has(message.type) && (message.type !== "diagramCreate" || message.path !== undefined)) {
      let result;
      try {
        result = diagramTreeRequest(message);
      } catch (error) {
        reply({ ok: false, code: error instanceof DiagramTreeFailure ? error.code : "error", message: error.message });
        return;
      }
      reply({ ok: true, ...result });
      if (diagramTreeState.events) signalDiagramTreeChange();
    } else if (message.type === "diagramList") {
      const entries = [...diagramFiles].filter(([, file]) => file.gallery)
        .map(([fileId, file]) => ({ fileId, name: file.name }));
      reply({ ok: true, entries, truncated: false });
    } else if (message.type === "diagramRead") {
      if (heldDiagramReads.holding) {
        heldDiagramReads.push(message);
        return;
      }
      const file = diagramFiles.get(message.fileId);
      reply(file ? { ok: true, file: { fileId: message.fileId, name: file.name, source: file.source } }
        : { ok: false, code: "stale", message: "The diagram was deleted." });
    } else if (message.type === "diagramWatch") {
      reply({ ok: true });
    } else if (message.type === "diagramOpen") {
      const next = diagramOpenQueue.shift();
      if (!next) {
        reply({ ok: false, cancelled: true });
        return;
      }
      const fileId = diagramFileId(next.name);
      diagramFiles.get(fileId).source = next.source;
      reply({ ok: true, file: { fileId, name: next.name, source: next.source } });
    } else if (message.type === "diagramSave") {
      if (holdDiagramSaves) {
        heldDiagramSaves.push(message);
        return;
      }
      const file = diagramFiles.get(message.fileId);
      const retired = retiredDiagramFiles.get(message.fileId);
      if (!file && retired) {
        reply({ ok: false, code: "stale", message: `${retired} was moved or deleted. Use Save as to keep your diagram.` });
      } else if (!file) {
        reply({ ok: false, code: "error", message: "This diagram is no longer linked to a file. Use Save as." });
      } else if (file.source !== message.expectedSource) {
        reply({ ok: false, code: "stale", message: `${file.name} changed outside LedgerBoard. Nothing was overwritten. Use Save as, or reopen the file.` });
      } else {
        file.source = message.source;
        reply({ ok: true, file: { fileId: message.fileId, name: file.name, source: file.source } });
      }
    } else if (message.type === "diagramSaveAs" || message.type === "diagramCreate") {
      const name = message.suggestedName ?? "new-linked.ledger.json";
      const fileId = diagramFileId(name);
      diagramFiles.get(fileId).source = message.source;
      diagramFiles.get(fileId).gallery = message.type === "diagramCreate";
      reply({ ok: true, file: { fileId, name, source: message.source } });
    } else if (message.type === "diagramExport") {
      diagramExports.push({ name: message.suggestedName, source: message.source, format: message.format });
      reply({ ok: true, file: { name: message.suggestedName } });
    }
  }

  /**
   * Builds tree content for a spec. It throws on a path either real host would refuse. A file entry may
   * carry `modified` (epoch milliseconds) so a spec controls ordering by time; otherwise a counter is used.
   * An entry with `unmanaged: true` is anything else a file manager could put in the folder: a file
   * when it has a `source`, otherwise a folder. It may sit inside another unmanaged folder.
   */
  function seedDiagramTree(entries) {
    const rules = treeRules();
    const seeded = entries.map(({ path, source, modified, unmanaged }) => {
      if (unmanaged === true) return seedOtherTreeItem(path, source);
      const segments = treeSegments(path);
      if (source === undefined) return { path: ensureTreeFolder(segments) };
      const problem = rules.diagramNameProblem(segments[segments.length - 1]);
      if (problem || typeof source !== "string") throw new Error(`Cannot seed ${path}: ${problem ?? "source must be text"}`);
      if (modified !== undefined && !Number.isFinite(modified)) throw new Error(`Cannot seed ${path}: modified must be a number`);
      const parent = ensureTreeFolder(segments.slice(0, -1));
      if (treeEntry(path)) throw new Error(`Cannot seed ${path}: it already exists.`);
      const seeded = rules.joinTreePath(parent, rules.treeLeafName(path));
      return { path: seeded, fileId: addTreeFile(seeded, source, modified) };
    });
    if (diagramTreeState.events) signalDiagramTreeChange();
    return seeded;
  }

  function seedOtherTreeItem(path, source) {
    const rules = treeRules();
    if (typeof path !== "string") throw new Error("Cannot seed an unmanaged item without a path.");
    const leaf = rules.treeLeafName(path);
    if (!leaf || leaf === "." || leaf === ".." || leaf.includes("\\")) throw new Error(`Cannot seed ${path}: the name is not valid.`);
    if (source !== undefined && typeof source !== "string") throw new Error(`Cannot seed ${path}: source must be text`);
    const enclosing = diagramOtherItems.get(rules.nameKey(rules.parentTreePath(path)));
    let parent;
    if (enclosing) {
      if (enclosing.source !== null) throw new Error(`Cannot seed ${path}: ${enclosing.path} is a file.`);
      parent = enclosing.path;
    } else {
      parent = ensureTreeFolder(treeSegments(rules.parentTreePath(path), true));
      if (source === undefined ? rules.isValidFolderName(leaf) : rules.isValidDiagramName(leaf)) {
        throw new Error(`Cannot seed ${path} as unmanaged: LedgerBoard manages it.`);
      }
    }
    const seeded = rules.joinTreePath(parent, leaf);
    if (treeEntry(seeded)) throw new Error(`Cannot seed ${path}: it already exists.`);
    diagramOtherItems.set(rules.nameKey(seeded), { path: seeded, source: source ?? null });
    return { path: seeded };
  }

  function diagramTreeSnapshot() {
    return treeRules().sortTreeEntries([
      ...[...diagramFolders.values()].map((path) => ({ path, type: "folder", name: treeRules().treeLeafName(path) })),
      ...[...diagramFiles].filter(([, file]) => file.path !== undefined)
        .map(([fileId, file]) => ({ path: file.path, type: "file", name: file.name, fileId, source: file.source })),
      ...[...diagramOtherItems.values()]
        .map((item) => ({ path: item.path, type: "other", name: treeRules().treeLeafName(item.path), source: item.source })),
    ]).map((entry) => {
      const snapshot = { ...entry };
      delete snapshot.name;
      return snapshot;
    });
  }

  // A changed file is reported like a watched file; a new file is reported as a tree change.
  function writeDiagramTreeExternally(path, source) {
    const found = treeFile(path);
    if (found) {
      found[1].source = source;
      found[1].modified = ++diagramTreeState.modified;
      dispatch({ type: "diagramChanged", fileId: found[0] });
      return;
    }
    seedDiagramTree([{ path, source }]);
    if (diagramTreeState.events) signalDiagramTreeChange();
  }

  function removeDiagramTreeExternally(path) {
    const entry = treeEntry(path);
    if (!entry) throw new Error(`Cannot remove ${path}: it does not exist.`);
    retireTreeFiles(entry.path);
    if (diagramTreeState.events) signalDiagramTreeChange();
  }

  function seedDiagramPacks(entries) {
    for (const { name, source, linked, size } of entries) {
      if (typeof name !== "string" || typeof source !== "string") throw new Error(`Cannot seed shape pack ${name}: source must be text.`);
      if (diagramPacks.has(name)) throw new Error(`Cannot seed ${name}: it already exists.`);
      diagramPacks.set(name, { source, linked: Boolean(linked), size });
    }
  }

  const vscode = {
    getState: () => null,
    setState: () => undefined,
    postMessage: (message) => {
      posted.push(message);
      if (message.type.startsWith("diagramDrive") && window.ledgerboardDriveHarness) {
        window.LedgerBoardDiagramAssets.load();
      }
      if (message.type.startsWith("diagramDrive") && window.LedgerBoardDiagramDriveHost) {
        const { type, source, id, otherId, requestId } = message;
        void window.LedgerBoardDiagramDriveHost.handle({ type, source, id, otherId })
          .then((result) => dispatch({ ...result, type: "diagramResult", requestId }));
        return;
      }
      if (message.type.startsWith("diagramDrive")) {
        dispatch({ type: "diagramResult", requestId: message.requestId, ok: false, available: false });
        return;
      }
      if (message.type.startsWith("diagram")) {
        handleDiagramMessage(message);
        return;
      }
      if (message.type === "ready" || message.type === "reload" || message.type === "selectBoard") {
        if (message.type === "ready" && holdInitialLoad) {
          initialLoadHeld = true;
          return;
        }
        if (message.external && holdExternalReloads) {
          heldExternalReloads.push({
            ...message,
            sources: snapshotExternalReloads ? { ...state } : undefined,
          });
          return;
        }
        load({ external: Boolean(message.external), fileNames: message.fileNames || [] });
        return;
      }
      if (message.type === "normalize") {
        const model = window.LedgerBoardModel;
        try {
          state.boardSource = model.normalizeBoardSource(state.boardSource).source;
          load();
        } catch (error) {
          dispatch({ type: "loadError", message: error.message, canNormalize: false });
        }
        return;
      }
      if (message.type === "repair") {
        const repair = window.LedgerBoardModel.planBundleRepair(
          state.boardSource,
          state.configSource,
          state.historySource,
        );
        if (!repair.canApply) {
          const issue = repair.remainingIssues[0];
          dispatch({
            type: "loadError",
            message: issue?.diagnosis || "LedgerBoard cannot safely repair this bundle.",
            canNormalize: false,
          });
          return;
        }
        state.boardSource = repair.boardSource;
        state.configSource = repair.configSource;
        state.historySource = repair.historySource;
        load();
        return;
      }
      if (message.type === "stageSave") {
        const failure = queuedStageFailures.shift();
        if (failure) {
          dispatch({ type: "saveError", requestId: message.requestId, ...failure });
          return;
        }
        try {
          const review = stageSave(message.request);
          const response = { type: "saveReview", requestId: message.requestId, review };
          if (holdStageResponses) {
            heldStageResponses.push(response);
            return;
          }
          dispatch(response);
        } catch (error) {
          dispatch({ type: "saveError", requestId: message.requestId, message: error.message });
        }
      }
      if (message.type === "confirmSave") {
        if (holdSaveResponses) {
          heldSaveResponses.push(message);
          return;
        }
        void saveReviewed(message.operationId)
          .then((result) => dispatch({ type: "saveResult", requestId: message.requestId, result }))
          .catch((error) => dispatch({
            type: "saveError",
            requestId: message.requestId,
            ...window.LedgerBoardStorage.serializeError(error),
          }));
      }
    },
  };

  window.acquireVsCodeApi = () => vscode;

  window.ledgerboardHarness = {
    posted,
    lastPosted: (type) => posted.filter((message) => message.type === type).at(-1) ?? null,
    boardSource: () => state.boardSource,
    configSource: () => state.configSource,
    historySource: () => state.historySource,
    load,
    externalChange: (fileName) => dispatch({ type: "externalChange", fileName, status: "valid",
      bundle: { boardSource: state.boardSource, configSource: state.configSource, historySource: state.historySource } }),
    externalWrite,
    releaseInitialLoad: () => {
      if (!initialLoadHeld) throw new Error("No initial board load is held.");
      holdInitialLoad = false;
      initialLoadHeld = false;
      load();
    },
    holdExternalReloads: ({ snapshot = false } = {}) => {
      holdExternalReloads = true;
      snapshotExternalReloads = snapshot;
    },
    releaseExternalReloads: () => {
      holdExternalReloads = false;
      heldExternalReloads.splice(0).forEach((message) => load({
        external: true,
        fileNames: message.fileNames || [],
        sources: message.sources,
      }));
    },
    openNewCard: () => dispatch({ type: "openNewCard" }),
    loadError: (message, canNormalize) => dispatch({ type: "loadError", message, canNormalize }),
    saveError: (failure) => dispatch(typeof failure === "string"
      ? { type: "saveError", message: failure }
      : { type: "saveError", ...failure }),
    holdStageSave: () => { holdStageResponses = true; },
    resumeStageSave: () => { holdStageResponses = false; },
    releaseStageSave: () => {
      holdStageResponses = false;
      heldStageResponses.splice(0).forEach(dispatch);
    },
    queueStageFailures: (failures) => { queuedStageFailures.push(...failures); },
    holdConfirmedSave: () => { holdSaveResponses = true; },
    releaseConfirmedSave: () => {
      holdSaveResponses = false;
      const messages = heldSaveResponses.splice(0);
      messages.forEach((message) => {
        void saveReviewed(message.operationId)
          .then((result) => dispatch({ type: "saveResult", requestId: message.requestId, result }))
          .catch((error) => dispatch({
            type: "saveError",
            requestId: message.requestId,
            ...window.LedgerBoardStorage.serializeError(error),
          }));
      });
    },
    corruptDisk: (boardSource) => { state.boardSource = boardSource; },
    replaceSources: (sources) => { Object.assign(state, sources); },
    queueDiagramOpen: (name, source) => { diagramOpenQueue.push({ name, source }); },
    queueDiagramPackOpen: (name, source, linked = false) => { diagramPackOpenQueue.push({ name, source, linked }); },
    seedDiagramIcons: (provider, pack) => { diagramIconSets.set(provider, pack); },
    queueDiagramIconOpen: (inputs) => { diagramIconOpenQueue.push(inputs); },
    diagramIcons: () => [...diagramIconSets.entries()],
    seedDiagramPacks,
    setDiagramPackListOnlyBoard: (value) => { diagramPackListOnlyBoard = value; },
    diagramPacks: () => [...diagramPacks].map(([name, entry]) => ({ name, source: entry.source, linked: entry.linked })),
    writeDiagramPackExternally: (name, source) => {
      diagramPacks.set(name, { source });
      if (diagramTreeState.events) signalDiagramTreeChange();
    },
    removeDiagramPackExternally: (name) => {
      if (!diagramPacks.delete(name)) throw new Error(`Cannot remove ${name}: it does not exist.`);
      if (diagramTreeState.events) signalDiagramTreeChange();
    },
    addGalleryDiagram: (name, source) => diagramFiles.set(diagramFileId(name), { name, source, gallery: true }),
    diagramSource: (name) => [...diagramFiles.values()].find((file) => file.name === name)?.source ?? null,
    writeDiagramExternally: (name, source) => { diagramFiles.get(diagramFileId(name)).source = source; },
    signalDiagramChange: (name) => dispatch({ type: "diagramChanged", fileId: diagramFileId(name) }),
    holdDiagramSaves: () => { holdDiagramSaves = true; },
    holdDiagramReads: () => { heldDiagramReads.holding = true; },
    releaseDiagramReads: () => {
      heldDiagramReads.holding = false;
      for (const message of heldDiagramReads.splice(0)) handleDiagramMessage(message);
    },
    heldDiagramSaveCount: () => heldDiagramSaves.length,
    releaseDiagramSaves: () => {
      holdDiagramSaves = false;
      for (const message of heldDiagramSaves.splice(0)) handleDiagramMessage(message);
    },
    diagramExports,
    replyToDiagramModel: (requestId, result) => dispatch({ type: "diagramResult", requestId, ...result }),
    showDiagrams: (file) => dispatch({ type: "showDiagrams", ...(file ? { file } : {}) }),
    seedDiagramTree,
    diagramTree: diagramTreeSnapshot,
    diagramTreeSource: (path) => treeFile(path)?.[1].source ?? null,
    writeDiagramTreeExternally,
    removeDiagramTreeExternally,
    signalDiagramTreeChange,
    setDiagramTreeAvailable: (available) => { diagramTreeState.available = available; },
    setDiagramTreeEntryLimit: (limit) => { diagramTreeState.entryLimit = limit; },
    setDiagramTreeEvents: (enabled) => { diagramTreeState.events = enabled; },
    queueDiagramFailure: (type, failure) => {
      if (!queuedDiagramTreeFailures.has(type)) queuedDiagramTreeFailures.set(type, []);
      queuedDiagramTreeFailures.get(type).push(failure);
    },
  };
})();
