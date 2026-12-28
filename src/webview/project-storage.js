(function defineProjectStorage(root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.LedgerBoardProjectStorage = api;
})(globalThis, function createProjectStorage() {
  "use strict";

  const DATABASE = "ledgerboard-projects";
  const STORES = ["projects", "files", "revisions", "settings"];
  const BOARD = ["BOARD.md", "KANBAN-CONFIG.md", "KANBAN-HISTORY.md"];
  const managed = (path) => BOARD.includes(path) || /^diagrams(?:\/[^/]+)*\/[^/]+\.(?:ledgerdraw|ledger\.json|ledgerpack\.json)$/i.test(path);
  const diagram = (path) => path.startsWith("diagrams/") && !path.startsWith("diagrams/packs/") && /\.(?:ledgerdraw|ledger\.json)$/i.test(path);
  const boardFields = ["boardSource", "configSource", "historySource"];
  const settingNames = ["renames", "conflicts", "saves"];
  const settingKey = (name, id, owner) => owner ? `${name}:${id}:${owner}` : `${name}:${id}`;
  const saveSources = (value) => value && { boardSource: value.boardSource, configSource: value.configSource };
  function sourceHash(source) {
    let a = 2166136261; let b = 5381;
    for (let index = 0; index < source.length; index++) { const code = source.charCodeAt(index); a = Math.imul(a ^ code, 16777619); b = Math.imul(b, 33) ^ code; }
    return `${source.length}:${a >>> 0}:${b >>> 0}`;
  }
  const saveHash = (value) => sourceHash(`${value?.boardSource ?? ""}\0${value?.configSource ?? ""}`);
  const sameSources = (left, right) => Boolean(left && right && left.boardSource === right.boardSource && left.configSource === right.configSource);
  const findSave = (saves, id, owner) => id ? saves.find((save) => save.saveId === id && (!owner || !save.owner || save.owner === owner)) : undefined;
  const sameRequest = (step, value) => Boolean(step?.hash && [step.hash, ...(step.previous || [])].includes(saveHash(value)));
  const pendingMatches = (note, expected) => Boolean(note && (!expected || Object.entries(expected).every(([field, value]) =>
    value && typeof value === "object" ? pendingMatches(note[field], value) : note[field] === value)));
  const newer = (left, right) => Boolean(left && (!right || (left.updated ?? 0) >= (right.updated ?? 0)));
  const withoutBoard = ({ boardSource, configSource, historySource, base, version, renames, saveId, baseSaveId, ...note }) => note;
  const withoutDiagram = ({ diagram, ...note }) => note;
  const pendingBase = (base) => base && typeof base === "object" && !Array.isArray(base) ? Object.fromEntries(Object.entries(base).filter(([name]) => name !== "historySource")) : base;
  const usablePending = (note) => Boolean(note && typeof note === "object" && !Array.isArray(note)
    && (typeof note.boardSource === "string" || typeof note.configSource === "string" || typeof note.diagram?.path === "string" && typeof note.diagram?.source === "string"));
  function clearedNote(note, expected) {
    if (!pendingMatches(note, expected)) return note;
    if (expected?.diagram) {
      const next = withoutDiagram(note);
      return typeof next.boardSource === "string" || typeof next.configSource === "string" ? next : null;
    }
    return expected && note.diagram ? withoutBoard(note) : null;
  }
  function ticketIds(numbering, source) {
    return numbering && typeof source === "string" ? numbering.parseBoard(source).columns.flatMap((column) => column.cards.map((card) => card.id)) : [];
  }
  function saveKnown(step, base, numbering) {
    const before = new Set(ticketIds(numbering, base?.boardSource));
    return { ...Object.fromEntries((step.ids || []).filter((id) => !before.has(id)).map((id) => [id, id])), ...step.aliases };
  }
  function savedNote(pending, step, numbering, historySource = "") {
    if (!numbering || typeof pending.boardSource !== "string" || typeof step.bundle?.boardSource !== "string") return { board: pending.boardSource, numbers: {} };
    historySource ||= pending.base?.historySource || "";
    const base = { ...(pending.base || { boardSource: "" }), historySource };
    const current = { ...step.bundle, historySource };
    const known = saveKnown(step, base, numbering);
    const numbers = numbering.savedNumbers({ base, next: pending.boardSource, current, known }).numbers;
    const board = numbering.renumberTickets(pending.boardSource, numbers);
    const local = numbering.parseBoard(board);
    const committed = numbering.parseBoard(step.bundle.boardSource);
    const present = new Set(local.columns.flatMap((column) => column.cards.map((card) => card.id)));
    const before = new Set(ticketIds(numbering, pending.base?.boardSource));
    const requested = new Set((step.ids || []).map((id) => known[id] || id));
    let added = false;
    for (const column of committed.columns) {
      const target = local.columns.find((item) => item.id === column.id);
      if (!target) continue;
      for (const [index, card] of column.cards.entries()) {
        if (present.has(card.id) || before.has(card.id) || requested.has(card.id)) continue;
        target.cards.splice(Math.min(index, target.cards.length), 0, card);
        present.add(card.id);
        added = true;
      }
    }
    return { board: added ? numbering.serializeBoard(local) : board, numbers };
  }
  function pendingAfterSave(pending, step, request, numbering, historySource = "") {
    if (!pending || typeof pending.boardSource !== "string" && typeof pending.configSource !== "string" || !step
      || pending.saveId && pending.saveId !== step.saveId || !pending.saveId && step.saveId && pending.owner && request?.owner && pending.owner !== request.owner) return pending;
    if (sameRequest(step, pending) || sameSources(pending, step.bundle)) return pending.diagram ? withoutBoard(pending) : null;
    if (pending.baseSaveId === step.saveId) return pending;
    if (!step.saveId || pending.saveId !== step.saveId) return pending;
    const next = { ...pending, base: saveSources(step.bundle), version: step.version };
    if (numbering) {
      const { board, numbers } = savedNote(pending, step, numbering, historySource);
      next.boardSource = board;
      if (typeof pending.historySource === "string" && Object.keys(numbers).length) {
        next.historySource = numbering.renumberHistory(pending.historySource, numbers, historySource);
      }
    }
    next.baseSaveId = step.saveId;
    return next;
  }
  function projectName(name) {
    if (typeof name !== "string" || !name.trim() || name.trim().length > 120 || /[<>:"/\\|?*\u0000-\u001f]/.test(name) || /[. ]$/.test(name.trim())) {
      throw new Error("Choose a project name without these characters: < > : \" / \\ | ? *.");
    }
    if (/^(?:con|prn|aux|nul|com[1-9\u00b9\u00b2\u00b3]|lpt[1-9\u00b9\u00b2\u00b3])(?:\.|$)|^(?:~\$|_vti_)/i.test(name.trim())) {
      throw new Error("That project name is reserved. Choose another name.");
    }
    return name.trim();
  }
  const join = (left, right) => left ? `${left}/${right}` : right;
  const failure = (name, message = "") => new DOMException(message || name, name);
  const clone = (value) => value == null ? value : structuredClone(value);

  async function gitHash(source) {
    const bytes = new TextEncoder().encode(source);
    const header = new TextEncoder().encode(`blob ${bytes.length}\0`);
    const data = new Uint8Array(header.length + bytes.length);
    data.set(header); data.set(bytes, header.length);
    const result = await globalThis.crypto.subtle.digest("SHA-1", data);
    return Array.from(new Uint8Array(result), (byte) => byte.toString(16).padStart(2, "0")).join("");
  }

  async function mapFiles(items, work, { limit = 6, signal, progress } = {}) {
    if (!Number.isInteger(limit) || limit < 1) throw new TypeError("File work needs a positive limit.");
    const values = [...items];
    const result = new Array(values.length);
    let next = 0;
    let done = 0;
    let failed = false;
    let rejectAbort;
    const aborted = () => {
      if (signal?.aborted) throw signal.reason?.name === "AbortError" ? signal.reason : failure("AbortError", "The operation was cancelled.");
    };
    const listener = () => {
      try { aborted(); } catch (error) { rejectAbort?.(error); }
    };
    const cancellation = signal ? new Promise((resolve, reject) => { rejectAbort = reject; }) : null;
    if (signal) signal.addEventListener("abort", listener, { once: true });
    try {
      aborted();
      progress?.(0, values.length);
      async function worker() {
        while (!failed && next < values.length) {
          if (signal?.aborted) return;
          const index = next++;
          try {
            result[index] = await work(values[index], index);
            done++;
            if (!signal?.aborted) progress?.(done, values.length);
          } catch (error) { failed = true; throw error; }
        }
      }
      const running = Promise.all(Array.from({ length: Math.min(limit, values.length) }, worker));
      if (cancellation) await Promise.race([running, cancellation]);
      else await running;
      aborted();
      return result;
    } finally { if (signal) signal.removeEventListener("abort", listener); }
  }

  function createStore(indexedDB = globalThis.indexedDB, { now = () => Date.now(), channel = typeof window !== "undefined" ? globalThis.BroadcastChannel : null, keyRange = globalThis.IDBKeyRange, timeout = 2000, numbering = globalThis.LedgerBoardModel, local, cloneDiagram = (source) => source } = {}) {
    const memory = new Map(STORES.map((name) => [name, new Map()]));
    const listeners = new Set();
    let database = null;
    let opened = null;
    let persistent = Boolean(indexedDB);
    let hadDatabase = false;
    let openError = null;
    let broadcast = null;
    let sequence = 0;

    const storageFailure = (error) => ["QuotaExceededError", "SecurityError", "NotAllowedError"].includes(error?.name) || [22, 1014].includes(error?.code);
    function localStorage() {
      try { return local === undefined ? typeof window !== "undefined" ? globalThis.localStorage : null : local; }
      catch (error) { if (storageFailure(error)) return null; throw error; }
    }
    function localGet(key) {
      try {
        const raw = localStorage()?.getItem(key);
        if (raw == null) return null;
        try { return JSON.parse(raw); } catch (error) {
          if (!(error instanceof SyntaxError)) throw error;
          console.warn("LedgerBoard could not read a pending save.", error);
          localSet(key, null);
          return null;
        }
      } catch (error) { if (storageFailure(error)) return null; throw error; }
    }
    function localSet(key, value) {
      try {
        const storage = localStorage();
        if (!storage) return false;
        if (value == null) storage.removeItem(key);
        else storage.setItem(key, JSON.stringify(value));
        return true;
      } catch (error) { if (storageFailure(error)) return false; throw error; }
    }
    function localKeys(id) {
      try {
        const storage = localStorage();
        const prefix = settingKey("pending", id);
        const keys = [];
        for (let index = 0; index < (storage?.length ?? 0); index++) {
          const key = storage.key(index);
          if (key === prefix || key?.startsWith(`${prefix}:`)) keys.push(key);
        }
        return keys;
      } catch (error) { if (storageFailure(error)) return []; throw error; }
    }
    function localMatches(current, expected) {
      return Boolean(current && (!expected || (current.updated !== undefined && expected.updated !== undefined
        ? current.updated < expected.updated || current.updated === expected.updated && pendingMatches(current, expected)
        : pendingMatches(current, expected))));
    }
    function syncLocal(key, before, next) {
      const current = localGet(key);
      if (before && localMatches(current, before)) localSet(key, next);
    }

    function key(value) { return Array.isArray(value) ? JSON.stringify(value) : value; }
    function remember(table, id, value) {
      memory.get(table).set(key(id), clone(value));
    }
    function forget(table, id) { memory.get(table).delete(key(id)); }
    function readMemory(table, id) { return clone(memory.get(table).get(key(id)) ?? null); }
    function allMemory(table, projectId) {
      return [...memory.get(table).values()].filter((value) => value !== undefined
        && (projectId === undefined || (table === "projects" ? value.id === projectId : value.project === projectId))).map(clone);
    }

    function disconnect(connection = database) {
      if (!connection) return;
      if (database === connection) { database = null; opened = null; persistent = false; }
      try { connection.close(); } catch { /* The browser may already have closed it. */ }
    }

    async function open(force = false, retry = false) {
      if (force && openError && !database) opened = null;
      if (opened) return opened;
      opened = (async () => {
        if (!indexedDB) return null;
        openError = null;
        try {
          const connection = await new Promise((resolve, reject) => {
            const request = indexedDB.open(DATABASE, 1);
            let settled = false;
            const timer = globalThis.setTimeout(() => finish(reject, Object.assign(new Error("This browser did not open the working copy."), { code: "timeout" })), timeout);
            function finish(callback, value) {
              if (settled) return;
              settled = true;
              globalThis.clearTimeout(timer);
              callback(value);
            }
            request.onupgradeneeded = () => {
              for (const name of STORES) if (!request.result.objectStoreNames.contains(name)) {
                request.result.createObjectStore(name, name === "projects" ? { keyPath: "id" } : undefined);
              }
            };
            request.onsuccess = () => {
              if (settled) {
                if (database) { try { request.result.close(); } catch { /* The browser already closed it. */ } return; }
                const connection = request.result;
                database = connection;
                opened = Promise.resolve(connection);
                connection.onversionchange = () => disconnect(connection);
                connection.onclose = () => disconnect(connection);
                hadDatabase = true;
                openError = null;
                persistent = true;
                void flushMemory().then(() => notify(null, "__ready__", "ready"));
                return;
              }
              finish(resolve, request.result);
            };
            request.onerror = () => finish(reject, request.error || new Error("This browser could not open the working copy."));
            request.onblocked = () => finish(reject, new Error("Project storage is busy."));
          });
          database = connection;
          connection.onversionchange = () => disconnect(connection);
          connection.onclose = () => disconnect(connection);
          hadDatabase = true;
          openError = null;
          persistent = true;
          return connection;
        } catch (error) {
          openError = error;
          persistent = false;
          if (!hadDatabase && !retry && error?.code === "timeout") {
            opened = null;
            return open(false, true);
          }
          return null;
        }
      })();
      return opened;
    }

    async function withConnection(work) {
      await open(hadDatabase && !database);
      if (!database) {
        if (hadDatabase) throw openError || new Error("This browser could not open the working copy.");
        return undefined;
      }
      const connection = database;
      try { return await work(connection); } catch (error) {
        disconnect(connection);
        await open();
        if (!database) throw openError || error;
        try { return await work(database); } catch (retry) {
          disconnect(database);
          throw retry;
        }
      }
    }

    function transactionOn(connection, names, mode, work, commit = false) {
      return new Promise((resolve, reject) => {
        const transaction = connection.transaction(names, mode);
        let settled = false;
        const timer = globalThis.setTimeout(() => finish(reject, new Error("This browser did not finish saving the working copy.")), timeout);
        function finish(callback, value) {
          if (settled) return;
          settled = true;
          globalThis.clearTimeout(timer);
          callback(value);
        }
        try {
          const result = work(transaction);
          transaction.oncomplete = () => finish(resolve, result);
          transaction.onerror = () => finish(reject, transaction.error || new Error("Project storage was interrupted."));
          transaction.onabort = () => finish(reject, transaction.error || new Error("Project storage was interrupted."));
          if (commit) transaction.commit?.();
        } catch (error) { finish(reject, error); }
      });
    }

    function transaction(names, mode, work, commit = false) {
      return withConnection((connection) => transactionOn(connection, names, mode, work, commit));
    }

    async function flushMemory() {
      if (!database || ![...memory.values()].some((values) => values.size)) return true;
      try {
        await transaction(STORES, "readwrite", (transaction) => {
          for (const [name, values] of memory) for (const [key, value] of values) {
            const id = name === "files" || name === "revisions" ? JSON.parse(key) : key;
            const target = transaction.objectStore(name);
            if (value === undefined) target.delete(id);
            else target.put(clone(value), name === "projects" ? undefined : id);
          }
        });
        for (const values of memory.values()) values.clear();
        persistent = true;
        return true;
      } catch { persistent = false; return false; }
    }

    async function get(table, id) {
      if (memory.get(table).has(key(id))) {
        const value = readMemory(table, id);
        await open();
        if (database) await flushMemory();
        return value;
      }
      try {
        const result = await withConnection((connection) => new Promise((resolve, reject) => {
          const request = connection.transaction(table, "readonly").objectStore(table).get(id);
          request.onsuccess = () => resolve(clone(request.result ?? null));
          request.onerror = () => reject(request.error);
        }));
        return result === undefined ? readMemory(table, id) : result;
      } catch (error) {
        persistent = false;
        if (hadDatabase) {
          if (table === "files" && Array.isArray(id)) notify(id[0], id[1], "storage-error");
          throw error;
        }
        return readMemory(table, id);
      }
    }

    async function all(table, projectId) {
      try {
        const values = await withConnection((connection) => new Promise((resolve, reject) => {
          const target = connection.transaction(table, "readonly").objectStore(table);
          const range = projectId !== undefined && keyRange && (table === "files" || table === "revisions")
            ? keyRange.bound([projectId], [projectId, []]) : null;
          const request = range ? target.getAll(range) : target.getAll();
          request.onsuccess = () => resolve(clone(request.result));
          request.onerror = () => reject(request.error);
        }));
        if (values === undefined) return allMemory(table, projectId);
        if (projectId !== undefined && (table === "files" || table === "revisions")) values.splice(0, values.length, ...values.filter((value) => value.project === projectId));
        if (!memory.get(table).size) return values;
        const id = (value) => table === "projects" ? value.id : table === "files" || table === "revisions" ? [value.project, value.path] : null;
        const merged = new Map(values.map((value) => [key(id(value)), value]));
        for (const [key, value] of memory.get(table)) {
          if (projectId !== undefined && value && (table === "projects" ? value.id !== projectId : value.project !== projectId)) continue;
          if (value === undefined) merged.delete(key);
          else merged.set(key, value);
        }
        return [...merged.values()].filter((value) => value !== undefined);
      } catch (error) {
        persistent = false;
        if (hadDatabase) throw error;
        return allMemory(table, projectId);
      }
    }

    async function put(table, id, value, commit = false) {
      await open();
      if (database) {
        try {
          await transaction([table], "readwrite", (transaction) => {
            const store = transaction.objectStore(table);
            if (value === undefined) store.delete(id);
            else store.put(clone(value), table === "projects" ? undefined : id);
          }, commit);
          if (!database) { remember(table, id, value); return; }
          persistent = true;
          forget(table, id);
          if (!commit) await flushMemory();
          return;
        } catch { persistent = false; }
      }
      remember(table, id, value);
    }

    function notify(id, path, kind) {
      for (const listener of listeners) listener(id, path, false, kind);
      if (broadcast && kind !== "storage-error") broadcast.postMessage({ id, path, kind });
    }

    if (typeof channel === "function") {
      try {
        broadcast = new channel("ledgerboard-projects");
        broadcast.onmessage = (event) => {
          if (event.data?.id) for (const listener of listeners) listener(event.data.id, event.data.path, true, event.data.kind);
        };
      } catch { broadcast = null; }
    }

    async function create({ name = "", kind = "board", active = true, ...data } = {}) {
      await open(true);
      const id = globalThis.crypto?.randomUUID?.() ?? `project-${now()}-${++sequence}`;
      const value = { ...data, id, name, kind, place: null, created: now(), changed: now() };
      await put("projects", id, value);
      if (active) await put("settings", "active", id);
      return value;
    }

    async function update(id, changes) {
      await open(true);
      const current = await get("projects", id);
      if (!current) throw failure("NotFoundError", "This project is no longer on this device.");
      const next = { ...current, ...changes, id };
      await put("projects", id, next);
      if (current.place !== next.place || current.released !== next.released) notify(id, "__place__", "place");
      return next;
    }

    async function active() {
      const id = await get("settings", "active");
      return typeof id === "string" ? get("projects", id) : null;
    }

    async function activate(id) { await open(true); await put("settings", "active", id); }

    async function pendingEntries(id) {
      const prefix = settingKey("pending", id);
      const matches = (key) => key === prefix || String(key).startsWith(`${prefix}:`);
      const entries = new Map();
      const empty = new Set();
      await open();
      if (database) {
        await transaction(["settings"], "readonly", (transaction) => {
          const target = transaction.objectStore("settings");
          const range = keyRange?.bound(prefix, `${prefix}\uffff`);
          const request = target.openCursor(range);
          request.onsuccess = () => {
            const cursor = request.result;
            if (cursor) {
              if (matches(cursor.key)) {
                if (usablePending(cursor.value)) entries.set(cursor.key, clone(cursor.value));
                else empty.add(cursor.key);
              }
              cursor.continue();
            }
          };
        });
      }
      for (const [key, note] of memory.get("settings")) if (matches(key)) {
        if (note) {
          if (!usablePending(note)) { empty.add(key); continue; }
          if (newer(note, entries.get(key))) entries.set(key, clone(note));
        }
        else entries.delete(key);
      }
      for (const key of localKeys(id)) {
        const note = localGet(key);
        if (note && !usablePending(note)) { empty.add(key); continue; }
        if (note && newer(note, entries.get(key))) entries.set(key, note);
      }
      for (const key of empty) if (!entries.has(key)) {
        localSet(key, null);
        forget("settings", key);
        if (database) await put("settings", key, undefined, true);
      }
      else {
        const note = localGet(key);
        if (note && !usablePending(note)) localSet(key, null);
        if (memory.get("settings").has(key) && !usablePending(memory.get("settings").get(key))) forget("settings", key);
      }
      return [...entries];
    }

    async function pendingNotes(id) {
      return (await pendingEntries(id)).map(([, note]) => note).sort((left, right) => (left.updated ?? 0) - (right.updated ?? 0));
    }

    function pendingValue(value, owner) {
      const { historySource, base, ...rest } = value;
      return { ...rest, ...(base !== undefined ? { base: pendingBase(base) } : {}), ...(owner ? { owner } : {}), updated: now() + (++sequence % 1000) / 1000 };
    }

    function writePendingLocal(id, note, owner) {
      const key = settingKey("pending", id, owner);
      if (!localSet(key, note)) return false;
      forget("settings", key);
      return true;
    }

    function pendingNow(id, value, owner = value?.owner) {
      if (!value) return false;
      const note = pendingValue(value, owner);
      if (writePendingLocal(id, note, owner)) return true;
      void put("settings", settingKey("pending", id, owner), note, true)
        .catch((error) => console.warn("LedgerBoard could not keep a pending save.", error));
      return false;
    }

    async function clearPending(id, expected, owner) {
      const legacy = settingKey("pending", id);
      const keys = owner === null ? [legacy] : owner ? [settingKey("pending", id, owner), legacy] : expected
        ? (await pendingEntries(id)).filter(([, note]) => pendingMatches(note, expected)).map(([key]) => key) : [legacy];
      if (!owner && keys.length !== 1) return;
      let cleared = false;
      const local = new Map();
      for (const key of keys) {
        const note = localGet(key);
        if (!note || key === legacy && (owner ? note.owner !== owner : owner === null && note.owner)) continue;
        local.set(key, note);
        const next = clearedNote(note, expected);
        if (next !== note) { if (localSet(key, next)) cleared = true; }
      }
      await open();
      const clear = (key, note) => pendingMatches(note, expected) && (key !== legacy || owner === undefined || (owner ? note?.owner === owner : !note?.owner));
      const older = (key, note) => note && localMatches(note, local.get(key)) && pendingMatches(local.get(key), expected) && note !== local.get(key);
      if (!database) {
        for (const key of keys) {
          const note = readMemory("settings", key);
          if (clear(key, note) || older(key, note)) {
            const next = clearedNote(clear(key, note) ? note : local.get(key), expected);
            remember("settings", key, next ?? undefined); cleared = true;
          }
        }
        return cleared;
      }
      const holder = {};
      await transaction(["settings"], "readwrite", (transaction) => {
        const target = transaction.objectStore("settings");
        for (const key of keys) {
          const request = target.get(key);
          request.onsuccess = () => {
            const note = clone(request.result);
            if (!clear(key, note) && !older(key, note)) return;
            const next = clearedNote(clear(key, note) ? note : local.get(key), expected);
            if (next) target.put(next, key); else target.delete(key);
            holder.cleared = true;
          };
        }
        return holder;
      });
      for (const key of keys) forget("settings", key);
      return holder.cleared || cleared;
    }

    async function pending(id, value, expected, owner = value?.owner || expected?.owner) {
      if (value === undefined) {
        const notes = await pendingNotes(id);
        const note = owner === null ? notes.find((item) => !item.owner) : owner ? notes.find((item) => item.owner === owner) : notes.at(-1);
        if (!note) return null;
        const step = note.saveId && findSave(await saves(id), note.saveId, note.owner);
        if (step?.bundle) {
          const history = await read(id, BOARD[2]);
          const next = pendingAfterSave(note, step, step, numbering, history || "");
          if (!next) {
            if (await clearPending(id, { boardSource: note.boardSource, configSource: note.configSource, saveId: note.saveId }, note.owner)) return pending(id, undefined, undefined, owner);
          } else if (note.diagram && next !== note) return next;
        }
        return note;
      }
      if (value) {
        const note = pendingValue(value, owner);
        const key = settingKey("pending", id, owner);
        if (writePendingLocal(id, note, owner)) return note;
        await put("settings", key, note, true);
        return note;
      }
      await clearPending(id, expected, owner);
      return null;
    }

    async function conflicts(id, value) {
      if (value !== undefined) await put("settings", `conflicts:${id}`, value);
      return (await get("settings", `conflicts:${id}`)) ?? {};
    }

    async function renames(id) {
      return (await get("settings", `renames:${id}`)) ?? {};
    }

    async function saves(id) { return (await get("settings", `saves:${id}`)) ?? []; }

    async function unsure(id, path, sources) {
      const all = (await get("settings", `unsure:${id}`)) ?? {};
      if (!path) return all;
      const next = { ...all };
      if (sources?.length) next[path] = sources;
      else delete next[path];
      if (JSON.stringify(next) !== JSON.stringify(all)) await put("settings", `unsure:${id}`, Object.keys(next).length ? next : undefined);
      return next;
    }

    async function deletions(id, value) {
      if (value !== undefined) {
        await put("settings", `deletions:${id}`, value && Object.keys(value).length ? value : undefined);
        notify(id, "__deletions__", "deletions");
      }
      return (await get("settings", `deletions:${id}`)) ?? {};
    }

    async function conflict(id, path, value) {
      const next = await conflicts(id);
      if (value === undefined) delete next[path];
      else next[path] = clone(value);
      await conflicts(id, next);
      notify(id, "__conflicts__", "conflicts");
      return next;
    }

    async function list(id) {
      return id === undefined ? (await all("projects")).sort((left, right) => (right.changed ?? 0) - (left.changed ?? 0))
        : [await get("projects", id)].filter(Boolean);
    }

    async function entries(id) {
      return (await tree(id)).filter((file) => !file.directory);
    }

    async function tree(id) {
      return all("files", id);
    }

    async function folders(id) {
      return (await tree(id)).filter((file) => file.directory);
    }

    async function directory(id, path) {
      return (await get("files", [id, path]))?.directory === true;
    }

    async function mkdir(id, path) {
      if (!path.startsWith("diagrams/")) throw failure("NotAllowedError", path);
      if (path === "diagrams/packs") return;
      const parts = path.split("/");
      if (parts.some((part) => !part || part === "." || part === "..")) throw failure("NotAllowedError", path);
      await open(true);
      for (let index = 2; index <= parts.length; index++) {
        const name = parts.slice(0, index).join("/");
        const existing = await get("files", [id, name]);
        if (existing && !existing.directory) throw failure("TypeMismatchError", name);
        if (existing) continue;
        await put("files", [id, name], { project: id, path: name, directory: true });
        const record = await get("projects", id);
        if (record) await put("projects", id, { ...record, changed: now() });
        notify(id, name, "directory");
      }
    }

    async function rmdir(id, path) {
      await open(true);
      if (!await directory(id, path)) throw failure("NotFoundError", path);
      if ((await tree(id)).some((item) => item.path.startsWith(`${path}/`))) throw failure("InvalidModificationError", "The folder is not empty.");
      await put("files", [id, path], undefined);
      notify(id, path, "directory");
    }

    async function read(id, path) {
      return (await get("files", [id, path]))?.source ?? null;
    }

    async function stat(id, path) {
      return (await get("files", [id, path]))?.changed ?? 0;
    }

    async function revision(id, path) {
      return get("revisions", [id, path]);
    }

    async function revisions(id) {
      return all("revisions", id);
    }

    async function write(id, path, source) {
      if (!managed(path)) throw failure("NotAllowedError", "This file is not part of a LedgerBoard project.");
      if (typeof source !== "string") throw new TypeError("Project files must be UTF-8 text.");
      await open(true);
      if (await directory(id, path)) throw failure("TypeMismatchError", path);
      const current = await read(id, path);
      if (current === source) return;
      const previous = await get("files", [id, path]);
      const value = { project: id, path, source, changed: Math.max(now(), (previous?.changed ?? 0) + 1) };
      const saved = await revision(id, path);
      const record = await get("projects", id);
      let persisted = false;
      if (database) {
        try {
          await transaction(["files", "revisions", "projects"], "readwrite", (transaction) => {
            transaction.objectStore("files").put(value, [id, path]);
            if (saved?.deleted) {
              if (saved.revision) transaction.objectStore("revisions").put({ ...saved, deleted: false }, [id, path]);
              else transaction.objectStore("revisions").delete([id, path]);
            }
            if (record) transaction.objectStore("projects").put({ ...record, changed: value.changed });
          });
          persistent = true; persisted = true;
          forget("files", [id, path]);
          if (saved?.deleted) forget("revisions", [id, path]);
          if (record) forget("projects", id);
          await flushMemory();
        } catch { persistent = false; }
      }
      if (!persisted) {
        remember("files", [id, path], value);
        if (saved?.deleted) remember("revisions", [id, path], saved.revision ? { ...saved, deleted: false } : undefined);
        if (record) remember("projects", id, { ...record, changed: value.changed });
      }
      if (source !== "" || current) notify(id, path);
    }

    async function saveDiagram(id, path, source, expected) {
      if (typeof path !== "string" || !diagram(path)) throw failure("NotAllowedError", "This file is not a LedgerBoard diagram.");
      if (typeof source !== "string" || typeof expected !== "string") throw new TypeError("A diagram save requires its previous and next text.");
      for (let attempt = 0; attempt < 3; attempt++) {
        const current = await read(id, path);
        if (current === null) return null;
        const saved = await revision(id, path);
        let names = {};
        if (current !== expected) {
          const baseline = diagramTickets(saved?.received);
          const known = (await renames(id)).steps?.reduce((names, step) => {
            for (const [old, next] of Object.entries(step.numbers || {})) {
              if (old === next) continue;
              for (const key of Object.keys(names)) if (names[key] === old) names[key] = next;
              names[old] = next;
            }
            return names;
          }, {}) ?? {};
          const links = diagramTickets(expected).filter((ticket) => Object.hasOwn(known, ticket) && !baseline.includes(ticket));
          names = Object.fromEntries(links.map((ticket) => [ticket, known[ticket]]));
          if (current !== renameDiagramTickets(expected, names)) return null;
        }
        const next = current === expected ? source : renameDiagramTickets(source, names);
        if (current === next) return { source: next, renames: names };
        const applied = await accept(id, [{ path, source: next, base: saved?.source ?? null, revision: saved?.revision, expected: current, local: true }]);
        if (applied.length) return { source: next, renames: names };
      }
      return null;
    }

    async function recoverDiagram(id, value) {
      if (!diagram(value?.path) || typeof value.source !== "string") return false;
      const path = value.path;
      const extension = path.match(/\.(?:ledgerdraw|ledger\.json)$/i)[0];
      const stem = path.slice(0, -extension.length);
      for (let attempt = 0; attempt < 3; attempt++) {
        const current = await read(id, path);
        if (current === value.source) return true;
        if (current === value.base || typeof current === "string" && typeof value.saving === "string" && sourceHash(current) === value.saving) {
          const saved = await revision(id, path);
          if ((await accept(id, [{ path, source: value.source, base: saved?.source ?? value.base, revision: saved?.revision,
            expected: current, local: true }])).length) return true;
          continue;
        }
        const files = await entries(id);
        if (files.some((file) => file.source === value.source || file.path.startsWith(`${stem} `) && file.path.endsWith(extension)
          && typeof diagramHeader(file.source)?.id === "string" && (cloneDiagram(value.source, diagramHeader(file.source).id, current) === file.source
            || diagramCopyMatches(value.source, file.source)))) return true;
        const names = new Set(files.map((file) => file.path));
        for (let index = 2; ; index++) {
          const copy = `${stem} ${index}${extension}`;
          if (names.has(copy)) continue;
          const identifier = `d${globalThis.crypto?.randomUUID?.() ?? `${now()}-${++sequence}`}`;
          const source = cloneDiagram(value.source, identifier, current);
          if ((await accept(id, [{ path: copy, source, base: null, expected: null, local: true }])).length) return true;
          break;
        }
      }
      throw failure("ConflictError", "The drawing changed while it was being recovered. Both copies were kept.");
    }

    async function remove(id, path) {
      await open(true);
      if (await read(id, path) === null) throw failure("NotFoundError", path);
      const old = await revision(id, path);
      const value = { project: id, path, ...(old?.revision ? { revision: old.revision } : {}), ...(old?.source ? { source: old.source } : {}), deleted: true };
      const record = await get("projects", id);
      let persisted = false;
      if (database) {
        try {
          await transaction(["files", "revisions", "projects"], "readwrite", (transaction) => {
            transaction.objectStore("files").delete([id, path]);
            transaction.objectStore("revisions").put(value, [id, path]);
            if (record) transaction.objectStore("projects").put({ ...record, changed: now() });
          });
          persistent = true; persisted = true;
          forget("files", [id, path]); forget("revisions", [id, path]); if (record) forget("projects", id);
          await flushMemory();
        } catch { persistent = false; }
      }
      if (!persisted) {
        remember("files", [id, path], undefined);
        remember("revisions", [id, path], value);
        if (record) remember("projects", id, { ...record, changed: now() });
      }
      notify(id, path);
    }

    async function batch(id, entries) {
      await open(true);
      const values = [];
      const changed = now();
      for (const [path, source] of entries) {
        if (!managed(path) || typeof source !== "string") throw failure("NotAllowedError", "This file is not part of a LedgerBoard project.");
        const previous = await get("files", [id, path]);
        if (previous?.source === source) continue;
        const saved = await revision(id, path);
        values.push({ project: id, path, source, changed: Math.max(changed, (previous?.changed ?? 0) + 1), saved });
      }
      if (!values.length) return;
      const record = await get("projects", id);
      let persisted = false;
      if (database) {
        try {
          await transaction(["files", "revisions", "projects"], "readwrite", (transaction) => {
            for (const value of values) {
              const file = { project: value.project, path: value.path, source: value.source, changed: value.changed };
              transaction.objectStore("files").put(file, [id, value.path]);
              if (value.saved?.deleted) {
                if (value.saved.revision) transaction.objectStore("revisions").put({ ...value.saved, deleted: false }, [id, value.path]);
                else transaction.objectStore("revisions").delete([id, value.path]);
              }
            }
            if (record) transaction.objectStore("projects").put({ ...record, changed });
          });
          persistent = true; persisted = true;
          for (const value of values) {
            forget("files", [id, value.path]); if (value.saved?.deleted) forget("revisions", [id, value.path]);
          }
          if (record) forget("projects", id);
          await flushMemory();
        } catch { persistent = false; }
      }
      if (!persisted) {
        for (const value of values) {
          const file = { project: value.project, path: value.path, source: value.source, changed: value.changed };
          remember("files", [id, value.path], file);
          if (value.saved?.deleted) remember("revisions", [id, value.path], value.saved.revision ? { ...value.saved, deleted: false } : undefined);
        }
        if (record) remember("projects", id, { ...record, changed });
      }
      for (const value of values) if (value.source !== "") notify(id, value.path);
    }

    async function board(id, decide, owner) {
      await open(true);
      if (database && !await flushMemory()) throw openError || new Error("This browser could not open the working copy.");
      const changed = now();
      const fields = boardFields;
      const pendingKeys = owner ? [settingKey("pending", id), settingKey("pending", id, owner)] : [settingKey("pending", id)];
      const local = new Map(pendingKeys.map((key) => [key, localGet(key)]));
      const conflictKey = settingKey("conflicts", id);
      const bundleOf = (files) => Object.fromEntries(BOARD.map((path, index) => [fields[index], files.get(path)?.source ?? null]));
      function saveRecord(decision, bundle, version, prior) {
        const raw = decision.save;
        const hash = saveHash(raw);
        if (prior && sameRequest(prior, raw) && (prior.hash !== hash || !decision.changed?.length)) return prior;
        const aliases = { ...prior?.aliases, ...raw.known };
        const previous = prior ? [...(prior.previous || []), prior.hash].slice(-4) : [];
        return { owner: raw.owner || prior?.owner, saveId: raw.saveId, version, bundle: saveSources(decision.bundle || bundle), hash,
          ids: ticketIds(numbering, raw.boardSource), aliases, previous };
      }
      function prepare(files, revisions, record, settings) {
        const bundle = bundleOf(files);
        const version = record?.version ?? 0;
        const steps = settings.renames?.steps || [];
        const knownConflicts = settings.conflicts || {};
        const knownSaves = settings.saves || [];
        const decision = decide({ bundle, files, revisions, record, version, steps, saves: knownSaves, conflicts: knownConflicts });
        if (!decision) return null;
        const writes = [];
        const changes = {};
        for (const [index, path] of BOARD.entries()) {
          const source = decision.bundle?.[fields[index]];
          const previous = files.get(path);
          if (source === undefined || source === previous?.source || source === null && !previous) continue;
          if (source !== null && typeof source !== "string") throw new TypeError("Project files must be UTF-8 text.");
          writes.push({ path, source, previous, value: source === null ? undefined : {
            project: id, path, source, changed: Math.max(changed, (previous?.changed ?? 0) + 1),
          } });
        }
        const revisionChanges = Object.entries(decision.revisions || {}).map(([path, value]) => [path, value === null ? undefined : { project: id, path, ...value }]);
        if (decision.conflictPatch) {
          changes[conflictKey] = { ...knownConflicts };
          for (const [path, value] of Object.entries(decision.conflictPatch)) {
            if (value === null) delete changes[conflictKey][path];
            else changes[conflictKey][path] = clone(value);
          }
        }
        const written = writes.length ? version + 1 : version;
        decision.version = written;
        const numbers = decision.numbers && Object.keys(decision.numbers).length ? clone(decision.numbers) : {};
        if (Object.keys(numbers).length && (steps.at(-1)?.version !== written || JSON.stringify(steps.at(-1)?.numbers) !== JSON.stringify(numbers))) {
          changes[settingKey("renames", id)] = { steps: [...steps, { version: written, numbers }].slice(-200) };
        }
        const prior = findSave(knownSaves, decision.save?.saveId, decision.save?.owner);
        const save = decision.save?.saveId ? saveRecord({ ...decision, changed: writes }, bundle, written, prior) : null;
        if (save && save !== prior) changes[settingKey("saves", id)] = [save, ...knownSaves.filter((item) => item.saveId !== save.saveId && (item.owner || "") !== (save.owner || ""))].slice(0, 4);
        if (decision.save) for (const [key, note] of Object.entries(settings.pending || {})) {
          if (!note || decision.save.owner && note.owner && note.owner !== decision.save.owner) continue;
          const step = save || prior || { hash: saveHash(decision.save), bundle: saveSources(decision.bundle || bundle) };
          const next = pendingAfterSave(note, step, decision.save, numbering, bundle.historySource || "");
          if (next !== note) changes[key] = next;
        }
        return { decision, writes, revisionChanges, settings: changes, pending: settings.pending, record, bundle: decision.bundle || bundle };
      }
      function finishPending(prepared) {
        for (const key of pendingKeys) if (Object.hasOwn(prepared.settings, key)) syncLocal(key, prepared.pending[key], prepared.settings[key]);
      }
      function applyMemory(prepared) {
        if (!prepared) return null;
        for (const item of prepared.writes) remember("files", [id, item.path], item.value);
        for (const [path, value] of prepared.revisionChanges) remember("revisions", [id, path], value);
        for (const [key, value] of Object.entries(prepared.settings)) remember("settings", key, value);
        if (prepared.writes.length && prepared.record) remember("projects", id, { ...prepared.record, changed, version: prepared.decision.version });
        finishPending(prepared);
        return prepared;
      }
      if (!database) {
        const files = new Map(BOARD.map((path) => [path, readMemory("files", [id, path])]).filter(([, value]) => value));
        const revisions = new Map(BOARD.map((path) => [path, readMemory("revisions", [id, path])]).filter(([, value]) => value));
        const record = readMemory("projects", id);
        const settings = Object.fromEntries(settingNames.map((name) => [name, readMemory("settings", settingKey(name, id))]));
        settings.pending = Object.fromEntries(pendingKeys.map((key) => {
          const memory = readMemory("settings", key);
          return [key, newer(local.get(key), memory) ? local.get(key) : memory];
        }));
        const prepared = applyMemory(prepare(files, revisions, record, settings));
        if (!prepared) return null;
        if (prepared.writes.length) notify(id, "__board__", prepared.decision.remote ? "remote" : undefined);
        if (prepared.settings[conflictKey]) notify(id, "__conflicts__", "conflicts");
        return { ...prepared.decision, bundle: prepared.bundle, changed: prepared.writes.map((item) => item.path) };
      }
      const holder = {};
      await transactionOn(database, ["files", "revisions", "projects", "settings"], "readwrite", (transaction) => {
        const files = new Map();
        const revisions = new Map();
        let record = null;
        const settings = { pending: {} };
        let remaining = BOARD.length * 2 + 1 + settingNames.length + pendingKeys.length;
        const ready = () => {
          if (--remaining) return;
          try {
            const prepared = prepare(files, revisions, record, settings);
            if (!prepared) return;
            holder.value = prepared;
            for (const item of prepared.writes) {
              if (item.value) transaction.objectStore("files").put(clone(item.value), [id, item.path]);
              else transaction.objectStore("files").delete([id, item.path]);
            }
            for (const [path, value] of prepared.revisionChanges) {
              if (value) transaction.objectStore("revisions").put(clone(value), [id, path]);
              else transaction.objectStore("revisions").delete([id, path]);
            }
            for (const [key, value] of Object.entries(prepared.settings)) {
              if (value) transaction.objectStore("settings").put(clone(value), key);
              else transaction.objectStore("settings").delete(key);
            }
            if (prepared.writes.length && record) transaction.objectStore("projects").put({ ...record, changed, version: prepared.decision.version });
          } catch (error) { holder.error = error; }
        };
        for (const path of BOARD) {
          const file = transaction.objectStore("files").get([id, path]);
          file.onsuccess = () => { if (file.result) files.set(path, clone(file.result)); ready(); };
          const revision = transaction.objectStore("revisions").get([id, path]);
          revision.onsuccess = () => { if (revision.result) revisions.set(path, clone(revision.result)); ready(); };
        }
        const project = transaction.objectStore("projects").get(id);
        project.onsuccess = () => { record = clone(project.result ?? null); ready(); };
        for (const name of settingNames) {
          const request = transaction.objectStore("settings").get(settingKey(name, id));
          request.onsuccess = () => { settings[name] = clone(request.result); ready(); };
        }
        for (const key of pendingKeys) {
          const request = transaction.objectStore("settings").get(key);
          request.onsuccess = () => {
            const note = clone(request.result);
            settings.pending[key] = newer(local.get(key), note) ? local.get(key) : note;
            ready();
          };
        }
        return holder;
      });
      if (holder.error) throw holder.error;
      const prepared = holder.value;
      if (!prepared) return null;
      finishPending(prepared);
      for (const item of prepared.writes) forget("files", [id, item.path]);
      for (const [path] of prepared.revisionChanges) forget("revisions", [id, path]);
      for (const key of Object.keys(prepared.settings)) forget("settings", key);
      if (prepared.writes.length && prepared.record) forget("projects", id);
      if (prepared.writes.length) notify(id, "__board__", prepared.decision.remote ? "remote" : undefined);
      if (prepared.settings[conflictKey]) notify(id, "__conflicts__", "conflicts");
      return { ...prepared.decision, bundle: prepared.bundle, changed: prepared.writes.map((item) => item.path) };
    }

    async function commit(id, path, source, nextRevision) {
      await open(true);
      const old = await revision(id, path);
      const local = await read(id, path);
      const value = source !== null && old?.deleted && local === null
        ? { project: id, path, deleted: true, ...(nextRevision ? { revision: nextRevision } : {}) }
        : source === null && local !== null
          ? { project: id, path, ...(old?.source ? { source: old.source } : {}), ...(nextRevision ? { revision: nextRevision } : {}) }
          : { project: id, path, ...(source === null ? { deleted: true } : { source }), ...(nextRevision ? { revision: nextRevision } : {}) };
      if (diagram(path)) value.received = old?.received ?? null;
      await put("revisions", [id, path], value);
    }

    async function accept(id, changes) {
      await open(true);
      const record = await get("projects", id);
      const changed = now();
      const values = [];
      for (const change of changes) {
        if (!managed(change.path)) throw failure("NotAllowedError", "This file is not part of a LedgerBoard project.");
        const previous = await get("files", [id, change.path]);
        const old = await revision(id, change.path);
        const source = change.source;
        const baseline = change.base !== undefined ? change.base : source;
        const file = source === null ? undefined : { project: id, path: change.path, source,
          changed: previous?.source === source ? previous.changed : Math.max(changed, (previous?.changed ?? 0) + 1) };
        const next = source === null
          ? { project: id, path: change.path, deleted: true, ...(baseline ? { source: baseline } : old?.source ? { source: old.source } : {}),
            ...(change.revision ? { revision: change.revision } : {}) }
          : { project: id, path: change.path, ...(baseline !== null ? { source: baseline } : {}),
            ...(change.revision ? { revision: change.revision } : {}) };
        if (diagram(change.path)) next.received = source === null || change.local ? old?.received ?? null
          : typeof baseline === "string" ? baseline : old?.received ?? null;
        if (source === null && previous?.source === undefined && !old?.revision && !old?.source && !change.revision) continue;
        values.push({ path: change.path, file, revision: next, changed: file?.source !== previous?.source,
          expected: change.expected, compare: Object.hasOwn(change, "expected"), local: change.local });
      }
      if (!values.length) return [];
      const applied = [];
      let persisted = false;
      if (database) {
        try {
          await transaction(["files", "revisions", "projects"], "readwrite", (transaction) => {
            const checked = new Map();
            const apply = () => {
              if (checked.size !== values.length) return;
              if (values.some((value) => value.compare && checked.get(value.path) !== value.expected)) return;
              for (const value of values) {
                if (value.file) transaction.objectStore("files").put(clone(value.file), [id, value.path]);
                else transaction.objectStore("files").delete([id, value.path]);
                transaction.objectStore("revisions").put(clone(value.revision), [id, value.path]);
                applied.push(value);
              }
              if (record) transaction.objectStore("projects").put({ ...record, changed });
            };
            for (const value of values) {
              if (!value.compare) { checked.set(value.path, null); continue; }
              const request = transaction.objectStore("files").get([id, value.path]);
              request.onsuccess = () => { checked.set(value.path, request.result?.source ?? null); apply(); };
            }
            apply();
          });
          persistent = true; persisted = true;
          for (const value of applied) { forget("files", [id, value.path]); forget("revisions", [id, value.path]); }
          if (record && applied.length) forget("projects", id);
          await flushMemory();
        } catch (error) {
          applied.length = 0;
          persistent = false;
          if (values.some((value) => value.compare) && hadDatabase) throw error;
        }
      }
      if (!persisted) {
        if (values.some((value) => value.compare && (readMemory("files", [id, value.path])?.source ?? null) !== value.expected)) return [];
        for (const value of values) {
          remember("files", [id, value.path], value.file);
          remember("revisions", [id, value.path], value.revision);
          applied.push(value);
        }
        if (record) remember("projects", id, { ...record, changed });
      }
      for (const value of applied) if (value.changed) notify(id, value.path, value.local ? undefined : "remote");
      return applied.map((value) => value.path);
    }

    async function copy(from, to) {
      for (const item of await folders(from)) await mkdir(to, item.path);
      for (const file of await entries(from)) await write(to, file.path, file.source);
    }

    async function erase(id) {
      await open(true);
      const paths = (await tree(id)).map((file) => file.path);
      const known = (await revisions(id)).map((file) => file.path);
      const active = await get("settings", "active");
      const notes = new Set([settingKey("pending", id), ...(await pendingEntries(id)).map(([key]) => key), ...localKeys(id)]);
      if (database) {
        try {
          await transaction(["files", "revisions", "projects", "settings"], "readwrite", (transaction) => {
            for (const path of new Set([...paths, ...known])) {
              transaction.objectStore("files").delete([id, path]);
              transaction.objectStore("revisions").delete([id, path]);
            }
            transaction.objectStore("projects").delete(id);
            for (const key of notes) transaction.objectStore("settings").delete(key);
            transaction.objectStore("settings").delete(`conflicts:${id}`);
            transaction.objectStore("settings").delete(`deletions:${id}`);
            transaction.objectStore("settings").delete(`renames:${id}`);
            transaction.objectStore("settings").delete(`saves:${id}`);
            transaction.objectStore("settings").delete(`unsure:${id}`);
            if (active === id) transaction.objectStore("settings").delete("active");
          });
          persistent = true;
          for (const path of new Set([...paths, ...known])) {
            forget("files", [id, path]); forget("revisions", [id, path]);
          }
          forget("projects", id); for (const key of notes) forget("settings", key); forget("settings", `conflicts:${id}`); forget("settings", `deletions:${id}`); forget("settings", `renames:${id}`); forget("settings", `saves:${id}`); forget("settings", `unsure:${id}`);
          if (active === id) forget("settings", "active");
        } catch { persistent = false; }
      }
      if (!database || !persistent) {
        for (const path of new Set([...paths, ...known])) {
          remember("files", [id, path], undefined);
          remember("revisions", [id, path], undefined);
        }
        remember("projects", id, undefined);
      }
      if (active === id) await put("settings", "active", undefined);
      for (const key of notes) { localSet(key, null); await put("settings", key, undefined); }
      await put("settings", `conflicts:${id}`, undefined);
      await put("settings", `deletions:${id}`, undefined);
      await put("settings", `renames:${id}`, undefined);
      await put("settings", `saves:${id}`, undefined);
      await put("settings", `unsure:${id}`, undefined);
      notify(id, "__removed__", "removed");
    }

    return Object.freeze({
      open, create, update, active, activate, pending, pendingNow, pendingNotes, conflicts, conflict, renames, saves, unsure, deletions, list, entries, tree, folders, directory, mkdir, rmdir, read, stat, revision, revisions, write, saveDiagram, recoverDiagram, remove, batch, board, commit, accept, copy, erase,
      subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
      get persistent() { return persistent; },
      close() { broadcast?.close(); disconnect(); },
    });
  }

  function folder(store, id, name = "Project", prefix = "") {
    const handles = new Map();
    function child(path, kind) {
      if (handles.has(path)) return handles.get(path);
      const handle = kind === "directory" ? folder(store, id, path.split("/").at(-1), path) : file(path);
      handles.set(path, handle);
      return handle;
    }
    function file(path) {
      const handle = {
        kind: "file", name: path.split("/").at(-1),
        async getFile() {
          const source = await store.read(id, path);
          if (source === null) throw failure("NotFoundError", path);
          return new File([source], handle.name, { type: "text/plain", lastModified: await store.stat(id, path) });
        },
        async createWritable() {
          let value = "";
          let closed = false;
          let changed = false;
          const writable = {
            async write(source) {
              if (closed) throw failure("InvalidStateError");
              if (typeof source === "string") value = source;
              else if (source instanceof ArrayBuffer || ArrayBuffer.isView(source)) value = new TextDecoder("utf-8", { fatal: true }).decode(source);
              else if (source instanceof Blob) value = await source.text();
              else throw new TypeError("Project files must be text.");
              changed = true;
            },
            async close() { if (changed && !closed) await store.write(id, path, value); closed = true; },
            async abort() { if (closed) throw failure("InvalidStateError"); closed = true; changed = false; },
          };
          return writable;
        },
        async isSameEntry(other) { return other === handle; },
      };
      return handle;
    }
    async function children() {
      const result = new Map();
      for (const entry of await store.tree(id)) {
        if (prefix ? !entry.path.startsWith(`${prefix}/`) : false) continue;
        const rest = prefix ? entry.path.slice(prefix.length + 1) : entry.path;
        const [name, ...remaining] = rest.split("/");
        const path = join(prefix, name);
        if (remaining.length) result.set(name, child(path, "directory"));
        else if (entry.directory) result.set(name, child(path, "directory"));
        else if (managed(path)) result.set(name, child(path, "file"));
      }
      return [...result.values()].sort((left, right) => left.name.localeCompare(right.name));
    }
    return {
      kind: "directory", name,
      async getFileHandle(name, options = {}) {
        if (!name || /[/\\]/.test(name)) throw failure("TypeMismatchError", name);
        const path = join(prefix, name);
        if (await store.directory(id, path)) throw failure("TypeMismatchError", path);
        if (await store.read(id, path) === null) {
          if (!options.create) throw failure("NotFoundError", path);
          if (!managed(path)) throw failure("NotAllowedError", path);
          await store.write(id, path, "");
        }
        return child(path, "file");
      },
      async getDirectoryHandle(name, options = {}) {
        if (!name || /[/\\]/.test(name)) throw failure("TypeMismatchError", name);
        const path = join(prefix, name);
        if (prefix === "" && name !== "diagrams") throw failure("NotAllowedError", name);
        if (prefix === "" && name === "diagrams") return child(path, "directory");
        if (await store.read(id, path) !== null) throw failure("TypeMismatchError", path);
        if (options.create) { await store.mkdir(id, path); return child(path, "directory"); }
        if ((await children()).some((item) => item.name === name && item.kind === "directory")) return child(path, "directory");
        throw failure("NotFoundError", path);
      },
      async removeEntry(name) {
        if (!name || /[/\\]/.test(name)) throw failure("TypeMismatchError", name);
        const path = join(prefix, name);
        if (await store.read(id, path) !== null) { await store.remove(id, path); handles.delete(path); return; }
        if (await store.directory(id, path)) { await store.rmdir(id, path); handles.delete(path); return; }
        if ((await store.tree(id)).some((item) => item.path.startsWith(`${path}/`))) throw failure("InvalidModificationError", "The folder is not empty.");
        throw failure("NotFoundError", path);
      },
      async *entries() { for (const item of await children()) yield [item.name, item]; },
      async *values() { for (const item of await children()) yield item; },
      async *keys() { for (const item of await children()) yield item.name; },
      async isSameEntry(other) { return other?.kind === "directory" && other.name === name && other.projectId === id && other.path === prefix; },
      projectId: id, path: prefix,
    };
  }

  function revisionOf(value) {
    if (typeof value !== "string") return null;
    const match = value.match(/^"?(?:\{[^}]+\}|[^,"]+),([^"]+)"?$/);
    return match ? match[1] : value;
  }

  function copyPath(path, existing) {
    const name = path.split("/").at(-1);
    const extension = name.endsWith(".ledgerpack.json") ? ".ledgerpack.json" : name.endsWith(".ledger.json") ? ".ledger.json" : ".ledgerdraw";
    const stem = name.slice(0, -extension.length);
    const prefix = path.slice(0, -name.length);
    let index = 1;
    let next;
    do {
      next = `${prefix}${stem} (other${index === 1 ? "" : ` ${index}`})${extension}`;
      index++;
    } while (existing.has(next));
    return next;
  }

  function sortFolders(items) {
    const compare = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
    return [...items].sort((left, right) => compare.compare(left.name, right.name) || left.name.localeCompare(right.name));
  }

  function sameRemote(left, right) {
    if (!left || !right) return false;
    if (left.repository || right.repository) return typeof left.repository === "string" && typeof right.repository === "string"
      && left.repository.toLowerCase() === right.repository.toLowerCase() && (left.branch || "") === (right.branch || "")
      && (left.folder || "") === (right.folder || "");
    if (left.id && right.id) return left.id === right.id;
    return left.root === right.root && Array.isArray(left.path) && Array.isArray(right.path)
      && left.path.length === right.path.length && left.path.every((part, index) => part === right.path[index]);
  }

  function legacyFiles(items) {
    const names = new Set(items.map((item) => item.name));
    const versions = items.flatMap((item) => {
      const match = typeof item.name === "string" && item.name.match(/^lb-diagram-v1-([a-f0-9]{64})-([a-f0-9]{32})-([a-f0-9]{32}|0)-([a-f0-9]{64})\.(ledgerdraw|ledger\.json)$/);
      return match ? [{ ...item, group: match[1], token: match[2], parent: match[3], hash: match[4], extension: `.${match[5]}` }] : [];
    });
    return { board: BOARD.every((name) => names.has(name)), versions };
  }

  function legacyVersions(items) {
    const groups = new Map();
    for (const item of legacyFiles(items).versions) {
      if (!groups.has(item.group)) groups.set(item.group, []);
      groups.get(item.group).push(item);
    }
    const latest = (left, right) => (Date.parse(right.modified || right.lastModifiedDateTime || "") || 0) - (Date.parse(left.modified || left.lastModifiedDateTime || "") || 0)
      || left.name.localeCompare(right.name);
    return [...groups.entries()].sort(([left], [right]) => left.localeCompare(right)).flatMap(([, group]) => {
      const parents = new Set(group.map((item) => item.parent).filter((value) => value !== "0"));
      const leaves = group.filter((item) => !parents.has(item.token));
      return (leaves.length ? leaves : group).sort(latest);
    });
  }

  function diagramPath(title, extension, existing) {
    const name = String(title || "Untitled diagram").replace(/[\\/:*?"<>|\u0000-\u001f]/g, "-").replace(/^[\s.]+|[\s.]+$/g, "").slice(0, 100) || "Untitled diagram";
    let index = 1;
    let next;
    do { next = `diagrams/${name}${index === 1 ? "" : ` ${index}`}${extension}`; index++; } while (existing.has(next));
    return next;
  }

  function relativeDate(value, now = Date.now(), offset) {
    const date = typeof value === "number" ? value : Date.parse(value);
    if (!Number.isFinite(date)) return "";
    const local = (value) => value - (Number.isFinite(offset) ? offset : new Date(value).getTimezoneOffset()) * 60_000;
    const day = (value) => Math.floor(local(value) / 86_400_000);
    const difference = day(now) - day(date);
    if (difference <= 0) return "Changed today";
    if (difference === 1) return "Changed yesterday";
    if (difference < 7) return `Changed ${difference} days ago`;
    return `Changed ${new Intl.DateTimeFormat("en", { month: "short", day: "numeric", timeZone: "UTC" }).format(local(date))}`;
  }

  function diagramHeader(source) {
    if (typeof source !== "string") return null;
    try {
      const compact = /^\s*\[/.test(source);
      const end = source.indexOf("\n");
      const data = JSON.parse(compact ? end < 0 ? source : source.slice(0, end) : source);
      return compact ? data[2] : data;
    } catch { return null; }
  }

  function diagramCopyMatches(source, copy) {
    const original = diagramHeader(source);
    const candidate = diagramHeader(copy);
    if (typeof original?.id !== "string" || typeof candidate?.id !== "string" || original.id === candidate.id
      || candidate.title !== `${original.title || "Untitled diagram"} (other)`) return false;
    function normalized(value) {
      const compact = /^\s*\[/.test(value);
      const end = value.indexOf("\n");
      const data = JSON.parse(compact ? end < 0 ? value : value.slice(0, end) : value);
      const header = compact ? data[2] : data;
      delete header.id; delete header.title; delete header.tickets;
      const stable = JSON.stringify(data, (_key, item) => item && typeof item === "object" && !Array.isArray(item)
        ? Object.fromEntries(Object.keys(item).sort().map((key) => [key, item[key]])) : item);
      return stable + (compact && end >= 0 ? value.slice(end) : "");
    }
    return normalized(source) === normalized(copy);
  }

  function diagramTickets(source) {
    const header = diagramHeader(source);
    return Array.isArray(header?.tickets) ? header.tickets : [];
  }

  function diagramTitle(source, fallback = "") {
    const header = diagramHeader(source);
    return typeof header?.title === "string" && header.title.trim() ? header.title : fallback;
  }

  function renameDiagramTickets(source, renames) {
    const tickets = diagramTickets(source);
    if (!tickets.some((id) => Object.hasOwn(renames, id))) return source;
    const compact = /^\s*\[/.test(source);
    const end = source.indexOf("\n");
    const data = JSON.parse(compact ? end < 0 ? source : source.slice(0, end) : source);
    const header = compact ? data[2] : data;
    header.tickets = [...new Set(tickets.map((id) => renames[id] ?? id))];
    return compact ? JSON.stringify(data) + (end < 0 ? "" : source.slice(end)) : JSON.stringify(data, null, 2);
  }

  function commitMessage(record, additions, deletions, files, revisions, numbering = globalThis.LedgerBoardModel) {
    const changed = new Set([...additions, ...deletions].map((item) => item.path));
    const board = additions.find((item) => item.path === BOARD[0])?.source ?? files.find((file) => file.path === BOARD[0])?.source;
    const counts = [];
    const first = ![...revisions.values()].some((item) => item.revision);
    if (changed.has(BOARD[0]) && typeof board === "string" && numbering?.parseBoard) {
      const baseline = revisions.get(BOARD[0])?.source;
      const tickets = (source) => new Map(numbering.parseBoard(source).columns.flatMap((column) => column.cards).map((card) => [card.id, JSON.stringify(card)]));
      const current = tickets(board);
      const previous = baseline ? tickets(baseline) : new Map();
      const total = [...current].filter(([id, value]) => previous.get(id) !== value).length;
      const removed = [...previous.keys()].filter((id) => !current.has(id)).length;
      if (total) counts.push(`${total} ticket${total === 1 ? "" : "s"}`);
      if (removed) counts.push(`${removed} ticket${removed === 1 ? "" : "s"} deleted`);
      if (!total && !removed) counts.push("board");
    } else if (changed.has(BOARD[0])) counts.push("board");
    if (changed.has(BOARD[1]) && !first) counts.push("settings");
    const diagrams = additions.filter((item) => diagram(item.path)).length;
    const removed = deletions.filter((item) => diagram(item.path)).length;
    if (diagrams) counts.push(`${diagrams} diagram${diagrams === 1 ? "" : "s"}`);
    if (removed) counts.push(`${removed} diagram${removed === 1 ? "" : "s"} deleted`);
    const packs = [...additions, ...deletions].filter((item) => item.path.startsWith("diagrams/packs/") && item.path.endsWith(".ledgerpack.json")).length;
    if (packs) counts.push(`${packs} shape pack${packs === 1 ? "" : "s"}`);
    const name = String(record.name || "project").replace(/[\u0000-\u001f]/g, " ").slice(0, 65);
    return `${first ? "Add" : "Update"} ${name}${counts.length ? `: ${counts.join(", ")}` : ""}`.slice(0, 120);
  }

  function createSync({ store, provider, numbering = globalThis.LedgerBoardModel, delay = 2000, onState = () => {}, onRemote = () => {}, locks = globalThis.navigator?.locks,
    authorized = () => true, merge = (value) => globalThis.LedgerBoardModel?.mergeBoardBundles(value), cloneDiagram = (source) => source,
    plan = (value) => globalThis.LedgerBoardModel?.planBundleMergeSave(value),
    validate = (value) => globalThis.LedgerBoardModel?.validateBundleSources(value.boardSource, value.configSource, value.historySource),
    now = () => Date.now(), checkInterval = 10_000, visible = () => globalThis.document?.visibilityState !== "hidden",
    schedule: scheduleTimer = globalThis.setTimeout, cancel: cancelTimer = globalThis.clearTimeout } = {}) {
    const states = new Map();
    const timers = new Map();
    const pending = new Map();
    const checking = new Map();
    const again = new Map();
    const checked = new Map();
    const checks = new Map();
    const conflict = new Map();
    const dirty = new Set();
    const retries = new Map();
    const announced = new Map();
    const activity = new Map();
    const moves = new Map();
    let closed = false;

    function state(id, value) {
      const next = { ...(states.get(id) ?? {}), ...value };
      states.set(id, next);
      onState({ id, ...next });
      return next;
    }

    function clearError(id) {
      const current = states.get(id);
      if (!current) return;
      const next = { ...current };
      for (const key of ["code", "message", "detail", "retryAfter"]) delete next[key];
      states.set(id, next);
      onState({ id, ...next });
      return next;
    }

    function schedule(id, wait) {
      if (closed) return;
      const timing = provider.timing?.(states.get(id)?.place);
      if (wait === undefined) {
        wait = timing?.delay ?? delay;
        if (timing?.max) {
          if (!activity.has(id)) activity.set(id, now());
          wait = Math.min(wait, Math.max(0, activity.get(id) + timing.max - now()));
        }
      }
      if (timers.has(id)) cancelTimer(timers.get(id));
      timers.set(id, scheduleTimer(() => { timers.delete(id); void flush(id); }, wait));
      if (states.get(id)?.place) {
        if (states.get(id).state === "auth") state(id, { state: "auth", pending: true, conflicts: [...(conflict.get(id) ?? [])] });
        else if (states.get(id).state !== "gone") state(id, { state: conflict.get(id)?.size ? "conflict" : "saving",
          ...(timing ? { waiting: true } : {}), conflicts: [...(conflict.get(id) ?? [])] });
      }
    }

    function clearCheck(id) {
      if (checks.has(id)) cancelTimer(checks.get(id));
      checks.delete(id);
    }

    function deferCheck(id) {
      if (closed || checks.has(id) || !checked.has(id)) return;
      const remaining = Math.max(0, checkInterval - (now() - checked.get(id)));
      checks.set(id, scheduleTimer(() => {
        checks.delete(id);
        if (closed || !visible()) return;
        if (checking.has(id)) void checking.get(id).finally(() => { if (!closed && visible()) void check(id, { force: true }); }).catch(() => {});
        else void check(id, { force: true });
      }, remaining));
    }

    function requestCheck(id) {
      if (closed || !provider.tree) return;
      void check(id, { force: true }).catch(() => {
        state(id, { state: "error", message: "This browser could not check the working copy. Your changes are still here." });
      });
    }

    store.subscribe((id, path, remote, kind) => {
      if (kind === "directory" || kind === "storage-error" || kind === "remote" || kind === "conflicts" || !states.get(id)?.place) return;
      if (pending.has(id)) dirty.add(id);
      schedule(id);
    });

    function order(path, deleted) {
      if (deleted) return 5;
      if (path.startsWith("diagrams/packs/")) return 0;
      if (path.startsWith("diagrams/")) return 1;
      if (path === "KANBAN-CONFIG.md") return 2;
      if (path === "BOARD.md") return 3;
      return 4;
    }

    function fieldQuestions(values = {}) {
      return numbering?.boardQuestions?.(values) ?? {};
    }

    function fieldPatch(known, questions) {
      const patch = {};
      for (const [path, value] of Object.entries(known)) {
        if (numbering?.fieldQuestion?.(value) && !questions[path]) patch[path] = null;
      }
      for (const [path, value] of Object.entries(questions)) if (JSON.stringify(known[path]) !== JSON.stringify(value)) patch[path] = value;
      return patch;
    }

    function comparisonFailure(error, base, local, external) {
      return { id: "bundle:reference", scope: "bundle", kind: "reference", field: "bundle", base, local, external,
        message: `These versions could not be compared: ${error.message || String(error)}` };
    }

    function invalidBundleFile(bundle, changed) {
      const paths = [...BOARD.filter((path) => changed.has(path)), ...BOARD.filter((path) => !changed.has(path))];
      for (const path of paths) {
        const source = bundle[["boardSource", "configSource", "historySource"][BOARD.indexOf(path)]];
        try {
          if (path === BOARD[0]) {
            const analysis = numbering.analyzeBoardSource(source);
            if (analysis.errors.length) return { path, error: new Error(analysis.errors[0].message) };
          } else if (path === BOARD[1]) numbering.parseConfig(source);
          else numbering.parseHistory(source);
        } catch (error) { return { path, error }; }
      }
      return null;
    }

    function uploadBundle(files, questions, revisions = new Map()) {
      const current = new Map(files.map((file) => [file.path, file]));
      const bundle = boardBundle(current, new Map());
      if (!Object.keys(questions).length || BOARD.some((path) => !files.some((file) => file.path === path))) return bundle;
      return numbering.applyBoardQuestions(bundle, questions, "external", boardBundle(current, revisions, "base"));
    }

    function unsent(files, revisions, questions = {}) {
      const projected = uploadBundle(files, questions, revisions);
      return files.some((file) => {
        const source = BOARD.includes(file.path) ? projected[["boardSource", "configSource", "historySource"][BOARD.indexOf(file.path)]] : file.source;
        return revisions.get(file.path)?.source !== source || !revisions.get(file.path)?.revision;
      }) || [...revisions.values()].some((file) => file.deleted && file.revision);
    }

    async function atomicFlush(id, record, files, revisions, questions, projected) {
      const timing = provider.timing?.(record.place);
      const byPath = new Map(files.map((file) => [file.path, file]));
      const paths = new Set([...files.map((file) => file.path), ...revisions.keys()]);
      const waiting = await store.unsure(id);
      const additions = [];
      const deletions = [];
      const held = BOARD.some((path) => conflict.get(id)?.has(path));
      for (const path of paths) {
        if (conflict.get(id)?.has(path) || held && BOARD.includes(path)) continue;
        const file = byPath.get(path);
        const old = revisions.get(path);
        const source = file && BOARD.includes(path) ? projected[["boardSource", "configSource", "historySource"][BOARD.indexOf(path)]] : file?.source;
        if (file && old && !old.deleted && old.source === source && old.revision) continue;
        if (file && typeof source === "string") additions.push({ path, source });
        else if (!file && old?.revision && old.deleted) deletions.push({ path });
      }
      if (!additions.length && !deletions.length) {
        if (conflict.get(id)?.size) return state(id, { place: record.place, state: "conflict", conflicts: [...conflict.get(id)] });
        activity.delete(id);
        return state(id, { place: record.place, state: files.length || revisions.size ? "saved" : "saving",
          ...(files.length || revisions.size ? {} : { waiting: true }), message: "", conflicts: [] });
      }
      if (!authorized(record)) {
        return state(id, { place: record.place, state: "auth", pending: true, conflicts: [...(conflict.get(id) ?? [])],
          message: "Sign in to GitHub to save." });
      }
      if (numbering && BOARD.some((path) => additions.some((item) => item.path === path))
        && BOARD.every((path) => typeof projected[["boardSource", "configSource", "historySource"][BOARD.indexOf(path)]] === "string")) {
        try { validate(projected); } catch (error) {
          const item = comparisonFailure(error, boardBundle(new Map(files.map((file) => [file.path, file])), revisions, "base"), projected, projected);
          await rememberConflict(id, BOARD[0], { ...item, path: BOARD[0] });
          state(id, { place: record.place, state: "conflict", conflicts: [...conflict.get(id)] });
          return;
        }
      }
      state(id, { place: record.place, state: conflict.get(id)?.size ? "conflict" : "saving", waiting: false, conflicts: [...(conflict.get(id) ?? [])] });
      for (const item of additions) if (!waiting[item.path]?.includes(item.source)) {
        await store.unsure(id, item.path, [...(waiting[item.path] || []), item.source]);
      }
      for (const item of deletions) if (!waiting[item.path]?.includes(null)) {
        await store.unsure(id, item.path, [...(waiting[item.path] || []), null]);
      }
      try {
        const result = await provider.commit(record, { additions, deletions }, commitMessage(record, additions, deletions, files, revisions, numbering));
        if (!result || typeof result.head !== "string" || !result.files) throw Object.assign(new Error("GitHub did not confirm the save."), { code: "unverified" });
        for (const item of additions) {
          const revision = await gitHash(item.source);
          if (result.files[item.path] !== revision) throw Object.assign(new Error("GitHub did not confirm a file."), { code: "unverified" });
        }
        for (const item of deletions) if (result.files[item.path]) throw Object.assign(new Error("GitHub did not confirm a deletion."), { code: "unverified" });
        for (const item of additions) {
          await store.commit(id, item.path, item.source, result.files[item.path]);
          const remaining = (await store.unsure(id))[item.path]?.filter((source) => source !== item.source) || [];
          await store.unsure(id, item.path, remaining);
        }
        for (const item of deletions) {
          await store.commit(id, item.path, null, null);
          const remaining = (await store.unsure(id))[item.path]?.filter((source) => source !== null) || [];
          await store.unsure(id, item.path, remaining);
        }
        if (record.remote?.head !== result.head) await store.update(id, { remote: { ...record.remote, head: result.head } });
        moves.delete(id);
        retries.delete(id);
        activity.delete(id);
        if (conflict.get(id)?.size) state(id, { place: record.place, state: "conflict", conflicts: [...conflict.get(id)] });
        else {
          const latest = new Map((await store.revisions(id)).map((value) => [value.path, value]));
          const current = await store.entries(id);
          const pending = fieldQuestions(await store.conflicts(id));
          if (unsent(current, latest, pending)) { dirty.add(id); state(id, { place: record.place, state: "saving", waiting: true, conflicts: [] }); }
          else state(id, { place: record.place, state: "saved", waiting: false, message: "", conflicts: [] });
        }
        return;
      } catch (error) {
        for (const item of [...additions, ...deletions]) if (error?.code && !["offline", "unverified", "error", "provider-error"].includes(error.code)) {
          await store.unsure(id, item.path, waiting[item.path] ?? []);
        }
        if (error?.code === "moved") {
          const count = (moves.get(id) ?? 0) + 1;
          moves.set(id, count);
          state(id, { place: record.place, state: conflict.get(id)?.size ? "conflict" : "saving", waiting: false, conflicts: [...(conflict.get(id) ?? [])] });
          if (count > 5) { moves.delete(id); schedule(id); }
          else requestCheck(id);
          return;
        }
        if (["forbidden", "protected", "configuration-error", "updating", "too-large", "too-many", "invalid-path", "invalid-branch", "invalid-message", "invalid-changes"].includes(error?.code)) {
          state(id, { place: record.place, state: "error", code: error.code, message: error.message, detail: error.detail, pending: true, conflicts: [...(conflict.get(id) ?? [])] });
          return;
        }
        const kind = ["auth", "reconnect", "invalid-session", "disconnected"].includes(error?.code) ? "auth" : error?.code === "rate" ? "retry" : "offline";
        state(id, { place: record.place, state: kind, message: error?.message || "GitHub could not save. Your copy is still here.",
          pending: kind === "auth", retryAfter: error?.retryAfter, ...(error?.code ? { code: error.code } : {}), conflicts: [...(conflict.get(id) ?? [])] });
        if (kind !== "auth") {
          const count = retries.get(id) ?? 0;
          retries.set(id, count + 1);
          const wait = error?.retryAfter || Math.min(300000, (timing?.delay ?? delay) * 2 ** count);
          if (timers.has(id)) cancelTimer(timers.get(id));
          timers.set(id, scheduleTimer(() => { timers.delete(id); void flush(id); }, wait));
        }
        return;
      }
    }

    async function refreshQuestions(id) {
      const known = await knownConflicts(id);
      const pending = fieldQuestions(known);
      if (!Object.keys(pending).length) return pending;
      const result = await store.board(id, ({ bundle, files, revisions, conflicts }) => {
        const next = numbering.reconcileBoardQuestions({ bundle, pending: fieldQuestions(conflicts),
          received: boardBundle(files, revisions, "base") });
        return { bundle: next.bundle, conflictPatch: fieldPatch(conflicts, next.questions) };
      });
      if (result) for (const [path, value] of Object.entries(result.conflictPatch || {})) {
        if (value === null) conflict.get(id)?.delete(path);
      }
      return fieldQuestions(await store.conflicts(id));
    }

    async function flush(id) {
      if (closed) return;
      if (pending.has(id)) return pending.get(id);
      if (timers.has(id)) { clearTimeout(timers.get(id)); timers.delete(id); }
      const run = async () => {
        const record = await store.list(id).then((items) => items[0]);
        if (!record?.place || !["onedrive", "github"].includes(record.place) || record.released) return;
        if (states.get(id)?.state === "gone") return;
        await knownConflicts(id);
        const questions = await refreshQuestions(id);
        const revisions = new Map((await store.revisions(id)).map((value) => [value.path, value]));
        const files = await store.entries(id);
        const projected = uploadBundle(files, questions, revisions);
        if (Object.keys(questions).length && BOARD.every((path) => typeof projected[["boardSource", "configSource", "historySource"][BOARD.indexOf(path)]] === "string")) {
          try { validate(projected); } catch (error) {
            const current = boardBundle(new Map(files.map((file) => [file.path, file])), revisions, "base");
            const item = comparisonFailure(error, current, projected, projected);
            await rememberConflict(id, BOARD[0], { ...item, path: BOARD[0] });
            remoteEvent(id, { kind: "board-conflict", path: BOARD[0], conflicts: [item] });
            state(id, { place: record.place, state: "conflict", conflicts: [...(conflict.get(id) ?? [])], message: item.message });
            return;
          }
        }
        if (provider.commit && (provider.supportsCommit?.(record) ?? true)) return atomicFlush(id, record, files, revisions, questions, projected);
        if (!authorized(record)) {
          const pending = unsent(files, revisions, questions);
          state(id, { place: record.place, state: conflict.get(id)?.size ? "conflict" : "auth",
            ...(pending && conflict.get(id)?.size ? { message: `Sign in to ${record.place === "github" ? "GitHub" : "OneDrive"} to save.` } : {}), pending, conflicts: [...(conflict.get(id) ?? [])] });
          return;
        }
        state(id, { place: record.place, state: conflict.get(id)?.size ? "conflict" : "saving", conflicts: [...(conflict.get(id) ?? [])] });
        const paths = new Set([...files.map((file) => file.path), ...revisions.keys()]);
        const byPath = new Map(files.map((file) => [file.path, file]));
        const ordered = [...paths].sort((left, right) =>
          order(left, !byPath.has(left)) - order(right, !byPath.has(right))
          || left.localeCompare(right));
        async function send(path) {
          if (conflict.get(id)?.has(path)) return null;
          const file = byPath.get(path);
          const old = revisions.get(path);
          const source = file && BOARD.includes(path) ? projected[["boardSource", "configSource", "historySource"][BOARD.indexOf(path)]] : file?.source;
          if (old && (file ? !old.deleted && old.source === source && old.revision : old.deleted && !old.revision)) return null;
          if (!file && !old?.revision) return null;
          const revision = old?.revision;
          const waiting = file ? (await store.unsure(id))[path] ?? [] : [];
          if (file && !waiting.includes(source)) await store.unsure(id, path, [...waiting, source]);
          try {
            const next = file ? await provider.write(record, path, source, revision, old?.source) : await provider.remove(record, path, revision, old?.source);
            if (file && !next) throw Object.assign(new Error("No revision was returned."), { code: "verification" });
            await store.commit(id, path, file ? source : null, next);
            if (file) await store.unsure(id, path, []);
            if (conflict.get(id)?.delete(path)) state(id, { conflicts: [...conflict.get(id)] });
            retries.delete(id);
          } catch (error) {
            if (file && ["conflict", "deleted", "locked", "rate", "full", "auth"].includes(error?.code)) await store.unsure(id, path, waiting);
            if (error?.code === "conflict" || error?.code === "deleted") {
              if (!conflict.has(id)) conflict.set(id, new Set());
              conflict.get(id).add(path);
              state(id, { state: "conflict", conflicts: [...conflict.get(id)] });
              requestCheck(id);
              return null;
            }
            return error || new Error("The file could not be saved.");
          }
          return null;
        }
        async function group(paths, limit) {
          let index = 0;
          let failure = null;
          async function worker() {
            while (!failure && index < paths.length) {
              const error = await send(paths[index++]);
              if (error && !failure) failure = error;
            }
          }
          await Promise.all(Array.from({ length: Math.min(limit, paths.length) }, worker));
          return failure;
        }
        for (const level of [2, 3, 4, 0, 5]) {
          const paths = ordered.filter((path) => {
            const rank = order(path, !byPath.has(path));
            return level === 0 ? rank < 2 : rank === level;
          });
          if (level === 2 && BOARD.some((path) => conflict.get(id)?.has(path))) {
            const known = await store.conflicts(id);
            if (BOARD.some((path) => conflict.get(id)?.has(path) && !known[path])) requestCheck(id);
            return state(id, { state: "conflict", conflicts: [...conflict.get(id)] });
          }
          const error = await group(paths, level === 0 ? 4 : 1);
          if (level >= 2 && level <= 4 && BOARD.some((path) => conflict.get(id)?.has(path))) return state(id, { state: "conflict", conflicts: [...conflict.get(id)] });
          if (!error) continue;
          const kind = ["auth", "reconnect-required", "consent-denied"].includes(error.code) ? "auth"
            : error.code === "full" ? "full" : error.code === "locked" || error.code === "rate" ? "retry"
              : ["offline", "offline-pending", "provider-unavailable"].includes(error.code) ? "offline" : "error";
          const messages = { auth: "Sign in to OneDrive to save.", full: "OneDrive is full. Your copy is safe here.",
            retry: "OneDrive is busy. Your changes will save shortly.", offline: "Your changes will save when the connection is back.",
            error: "This file could not be saved. Your copy is still here." };
          state(id, { state: conflict.get(id)?.size ? "conflict" : kind, message: messages[kind], retryAfter: error.retryAfter, pending: kind === "auth" });
          if (kind !== "auth") {
            const count = retries.get(id) ?? 0;
            retries.set(id, count + 1);
            const wait = error.retryAfter || Math.min(30_000, delay * 2 ** count);
            if (timers.has(id)) clearTimeout(timers.get(id));
            timers.set(id, setTimeout(() => { timers.delete(id); void flush(id); }, wait));
          }
          return;
        }
        retries.delete(id);
        if (conflict.get(id)?.size) state(id, { state: "conflict", conflicts: [...conflict.get(id)] });
        else if (!dirty.has(id)) {
          const latest = new Map((await store.revisions(id)).map((value) => [value.path, value]));
          const current = await store.entries(id);
          const waiting = fieldQuestions(await store.conflicts(id));
          if (unsent(current, latest, waiting)) dirty.add(id);
          else state(id, { state: "saved", message: "", conflicts: [] });
        }
      };
      const operation = run();
      pending.set(id, operation);
      void operation.finally(() => {
        if (pending.get(id) === operation) pending.delete(id);
        if (dirty.delete(id) && states.get(id)?.place && !timers.has(id)) void flush(id);
      }).catch(() => {
        state(id, { state: "error", message: "This browser could not read the working copy. Your changes are still here." });
        if (states.get(id)?.place && !timers.has(id)) schedule(id);
      });
      return operation;
    }

    async function rememberConflict(id, path, value) {
      if (!conflict.has(id)) conflict.set(id, new Set());
      if (value) conflict.get(id).add(path);
      else conflict.get(id).delete(path);
      await store.conflict(id, path, value);
    }

    async function knownConflicts(id) {
      const saved = await store.conflicts(id);
      for (const path of Object.keys(saved)) {
        if (!conflict.has(id)) conflict.set(id, new Set());
        conflict.get(id).add(path);
      }
      return saved;
    }

    async function currentStatus(id, record, files, revisions) {
      const known = await knownConflicts(id);
      const questions = fieldQuestions(known);
      if (conflict.get(id)?.size) return state(id, { place: record.place, state: "conflict", conflicts: [...conflict.get(id)], pending: unsent(files, revisions, questions), conflictDetails: known });
      if (!authorized(record)) return state(id, { place: record.place, state: "auth", pending: unsent(files, revisions, questions), conflicts: [] });
      return state(id, { place: record.place, state: unsent(files, revisions, questions) ? "saving" : "saved", pending: unsent(files, revisions, questions), conflicts: [] });
    }

    function boardBundle(files, revisions, field) {
      return Object.fromEntries(BOARD.map((path, index) => [
        boardFields[index],
        field === "base" ? revisions.get(path)?.source ?? files.get(path)?.source ?? null : files.get(path)?.source ?? null,
      ]));
    }

    function remoteEvent(id, value) { onRemote({ id, ...value }); }

    async function save(id, request) {
      if (closed) throw failure("InvalidStateError", "This project is no longer open.");
      if (!request?.base || typeof request.nextBoardSource !== "string" && typeof request.nextConfigSource !== "string") {
        throw new TypeError("A project save requires the previous board files and new contents.");
      }
      const record = (await store.list(id))[0];
      if (!record || record.released) throw failure("NotFoundError", "This project is no longer on this device.");
      const result = await store.board(id, ({ bundle, files, revisions, steps, saves, conflicts }) => {
        const at = request.at || new Date(now()).toISOString();
        const next = request.saveBoard ? request.nextBoardSource : request.base.boardSource;
        const raw = { boardSource: request.nextBoardSource, configSource: request.nextConfigSource };
        const matched = findSave(saves, request.saveId, request.owner);
        const base = matched ? { ...matched.bundle, historySource: bundle.historySource } : request.base;
        const corrected = matched && (request.baseSaveId === request.saveId || sameSources(request.base, matched.bundle));
        if (matched && sameRequest(matched, raw) && matched.hash !== saveHash(raw)) {
          return { bundle, conflicts: [], changed: [], save: { saveId: request.saveId, owner: request.owner, ...raw, base: request.base, known: matched.aliases || {} } };
        }
        const since = matched ? steps.filter((step) => step.version > matched.version).map((step) => step.numbers || {})
          : [...(request.renames ? [request.renames] : []), ...steps.filter((step) => step.version > (request.version ?? 0)).map((step) => step.numbers || {})];
        if (matched && !corrected && request.renames) since.unshift(request.renames);
        const known = matched && !corrected ? saveKnown(matched, request.base, numbering) : {};
        const moved = numbering.savedNumbers({ base, next, current: bundle, steps: since, known });
        const follow = (ticket) => moved.numbers[ticket] ?? ticket;
        const nextBoard = matched?.bundle && !corrected ? savedNote({ ...request, boardSource: next }, matched, numbering, bundle.historySource || "").board
          : numbering.renumberTickets(next, moved.numbers);
        const planned = plan({ request: { ...request, project: true,
          base: { ...base, boardSource: numbering.renumberTickets(base.boardSource, moved.base), historySource: bundle.historySource },
          nextBoardSource: nextBoard,
          questions: fieldQuestions(conflicts),
          ...(request.duplicateSources ? { duplicateSources: Object.fromEntries(Object.entries(request.duplicateSources).map(([id, source]) => [follow(id), follow(source)])) } : {}),
          ...(request.reorderedCardIds ? { reorderedCardIds: [...request.reorderedCardIds].map(follow) } : {}) }, current: bundle, at });
        if (Object.keys(moved.numbers).length) planned.renames = { ...planned.renames, ...moved.numbers };
        try { validate(planned.bundle); } catch (error) {
          if (!planned.conflicts?.some((item) => ["bundle-invalid", "reference"].includes(item.kind))) {
            planned.conflicts = [...(planned.conflicts || []), comparisonFailure(error, request.base, bundle, bundle)];
          }
        }
        const pending = fieldQuestions(conflicts);
        const numbers = planned.renames || {};
        if ((planned.conflicts || []).some((item) => item.kind === "bundle-invalid" || item.kind === "reference")) {
          const item = planned.conflicts.find((value) => value.kind === "bundle-invalid" || value.kind === "reference");
          const patch = { [BOARD[0]]: { kind: item.kind === "reference" ? "reference" : "board-invalid", id: item.id, path: BOARD[0],
            base: request.base, local: bundle.boardSource, remote: item.external || bundle, message: item.message } };
          return { bundle, conflicts: [...Object.values(pending), item], conflictPatch: patch, changed: [] };
        }
        const questions = numbering.reconcileBoardQuestions({ bundle: planned.bundle, conflicts: planned.conflicts, pending,
          received: boardBundle(files, revisions, "base"), when: { localChanged: now() } });
        const patch = fieldPatch(conflicts, questions.questions);
        // Provisional numbers belong to this save, not to the shared history of stored tickets.
        return { ...planned, bundle: questions.bundle, conflicts: [...Object.values(questions.questions), ...(planned.conflicts || []).filter((item) => !numbering.fieldQuestion(item))],
          save: { saveId: request.saveId, owner: request.owner, boardSource: request.nextBoardSource, configSource: request.nextConfigSource,
            base: request.base, known: { ...matched?.aliases, ...numbers } },
          ...(Object.keys(patch).length ? { conflictPatch: patch } : {}) };
      }, request.owner);
      if (!result) return null;
      for (const [path, value] of Object.entries(result.conflictPatch || {})) {
        if (value === null) conflict.get(id)?.delete(path);
        else { if (!conflict.has(id)) conflict.set(id, new Set()); conflict.get(id).add(path); }
      }
      if (conflict.get(id)?.size) state(id, { place: record.place, state: "conflict", conflicts: [...conflict.get(id)] });
      if (result.renames) await renameTickets(id, result.renames, result.bundle, { diagrams: false });
      if (record.place && result.changed.length) schedule(id);
      return result;
    }

    async function renameTickets(id, renames, bundle, { diagrams = true } = {}) {
      if (!renames || !Object.keys(renames).length) return;
      const paths = {};
      for (const file of diagrams ? await store.entries(id) : []) {
        if (!diagram(file.path)) continue;
        for (let attempt = 0; attempt < 3; attempt++) {
          const current = await store.read(id, file.path);
          if (current === null) break;
          const revision = await store.revision(id, file.path);
          const baseline = diagramTickets(revision?.received);
          const tickets = diagramTickets(current);
          const links = tickets.filter((ticket) => Object.hasOwn(renames, ticket) && !baseline.includes(ticket));
          if (!links.length) {
            const prior = diagramTickets(revision?.source).filter((ticket) => Object.hasOwn(renames, ticket) && !baseline.includes(ticket) && tickets.includes(renames[ticket]));
            if (prior.length) paths[file.path] = Object.fromEntries(prior.map((ticket) => [ticket, renames[ticket]]));
            break;
          }
          const names = Object.fromEntries(links.map((ticket) => [ticket, renames[ticket]]));
          const source = renameDiagramTickets(current, names);
          if (source === current || (await store.accept(id, [{ path: file.path, source, base: revision?.source, revision: revision?.revision, expected: current, local: true }])).length) {
            paths[file.path] = names;
            break;
          }
          if (attempt === 2) throw failure("ConflictError", "A linked diagram changed while tickets were being saved. Try again.");
        }
      }
      const known = announced.get(id) || new Map();
      const fresh = Object.fromEntries(Object.entries(renames).filter(([old, next]) => known.get(old) !== next));
      for (const [old, next] of Object.entries(fresh)) known.set(old, next);
      announced.set(id, known);
      if (Object.keys(fresh).length || Object.keys(paths).length) remoteEvent(id, { kind: "ticket-renamed", renames: fresh, bundle,
        ...(Object.keys(paths).length ? { diagrams: paths } : {}) });
    }

    function lookFailed(id, record, error, files, revisions, questions) {
      const name = record.place === "github" ? "GitHub" : "OneDrive";
      const kind = ["auth", "reconnect-required", "consent-denied", "reconnect", "invalid-session", "disconnected"].includes(error?.code) ? "auth"
        : error?.code === "offline" ? "offline" : error?.code === "rate" ? "retry" : "error";
      if (kind === "retry") {
        clearCheck(id);
        checks.set(id, scheduleTimer(() => { checks.delete(id); requestCheck(id); }, error.retryAfter || checkInterval));
      }
      const message = { offline: "Your changes will save when the connection is back.", auth: `Sign in to ${name} to continue.`,
        retry: `${name} is busy. Your changes will save shortly.`,
        error: error?.code && ["forbidden", "configuration-error", "updating", "protected", "too-large", "too-many"].includes(error.code) && error.message
          ? error.message : `${name} could not be checked. Your copy is still here.` }[kind];
      return state(id, { place: record.place, state: kind, conflicts: [...(conflict.get(id) ?? [])], pending: unsent(files, revisions, questions), message,
        ...(error?.code && record.place === "github" ? { code: error.code, retryAfter: error.retryAfter } : {}) });
    }

    async function check(id, { force = false } = {}) {
      if (closed) return;
      if (checking.has(id)) {
        if (force) {
          if (!again.has(id)) {
            const following = checking.get(id).catch(() => {}).then(() => {
              if (again.get(id) === following) again.delete(id);
              if (!closed) return check(id, { force: true });
            });
            again.set(id, following);
          }
          return again.get(id);
        }
        deferCheck(id);
        return checking.get(id);
      }
      if (!force && states.get(id)?.state !== "gone" && checked.has(id) && now() - checked.get(id) < checkInterval) {
        deferCheck(id);
        return states.get(id);
      }
      clearCheck(id);
      checked.set(id, now());
      const run = async () => {
        for (let pass = 0; pass < 3; pass++) {
        let retry = false;
        let record = (await store.list(id))[0];
        if (!record?.place || !["onedrive", "github"].includes(record.place) || record.released) return;
        const files = await store.entries(id);
        const revisions = new Map((await store.revisions(id)).map((value) => [value.path, value]));
        const known = await knownConflicts(id);
        const questions = fieldQuestions(known);
        if (!authorized(record)) return state(id, { place: record.place, state: "auth", pending: unsent(files, revisions, questions), conflicts: [...(conflict.get(id) ?? [])] });
        let remote;
        try {
          remote = await provider.tree(record);
        } catch (error) {
          if (error?.code === "deleted") {
            remoteEvent(id, { kind: "gone" });
            return state(id, { place: record.place, state: "gone", conflicts: [...(conflict.get(id) ?? [])], message: `This project is no longer in ${record.place === "github" ? "GitHub" : "OneDrive"}. Your copy is still here.` });
          }
          return lookFailed(id, record, error, files, revisions, questions);
        }
        if (remote.folder && record.remote && Array.isArray(record.remote.path)) {
          const folder = remote.folder;
          const path = [...record.remote.path];
          if (path.length && folder.name) path[path.length - 1] = folder.name;
          if (folder.id && folder.id !== record.remote.id || path.some((name, index) => name !== record.remote.path[index])) {
            const renamed = path.some((name, index) => name !== record.remote.path[index]);
            const locationPath = Array.isArray(record.locationPath) ? [...record.locationPath] : null;
            if (renamed && locationPath?.length) locationPath[locationPath.length - 1] = path.at(-1);
            record = await store.update(id, { remote: { ...record.remote, ...(folder.id ? { id: folder.id } : {}), path },
              ...(locationPath ? { locationPath } : {}) });
            if (renamed) remoteEvent(id, { kind: "renamed", path });
          }
        }
        const outside = new Map(remote.filter((item) => !item.directory && managed(item.path)).map((item) => [item.path, item]));
        const local = new Map(files.map((file) => [file.path, file]));
        const removed = [...revisions.values()].filter((file) => file.revision && !file.deleted && !outside.has(file.path));
        const knownRemote = [...revisions.values()].some((file) => file.revision && !file.deleted);
        if (!outside.size && knownRemote && local.has(BOARD[0]) && !removed.every((file) => !local.has(file.path))) {
          remoteEvent(id, { kind: "gone" });
          return state(id, { place: record.place, state: "gone", conflicts: [...(conflict.get(id) ?? [])], message: `This project is no longer in ${record.place === "github" ? "GitHub" : "OneDrive"}. Your copy is still here.` });
        }
        if (provider.commit && (provider.supportsCommit?.(record) ?? true)) for (const file of revisions.values()) if (file.deleted && file.revision && !outside.has(file.path) && !local.has(file.path)) {
          await store.commit(id, file.path, null, null);
          await store.unsure(id, file.path, []);
        }
        const changed = new Map();
        const candidates = [];
        for (const [path, item] of outside) {
          if (!item.revision) continue;
          const old = revisions.get(path);
          if (old?.revision === item.revision) continue;
          if (known[path]?.kind === "diagram" && known[path].revision === item.revision) continue;
          if (known[path]?.kind === "board-invalid" && known[path].revision === item.revision) continue;
          candidates.push([path, item]);
        }
        let reads;
        try { reads = provider.readMany ? await provider.readMany(record, candidates) : await mapFiles(candidates, async ([path, item]) => provider.read(record, path, item)); }
        catch (error) {
          return lookFailed(id, record, error, files, revisions, questions);
        }
        for (const [index, [path, item]] of candidates.entries()) {
          const read = reads[index];
          if (!read) {
            outside.delete(path);
            if (revisions.get(path)?.revision && !revisions.get(path)?.deleted) removed.push(revisions.get(path));
            continue;
          }
          changed.set(path, { ...item, source: read.source, revision: read.revision || item.revision });
        }
        const unsure = await store.unsure(id);
        const ours = new Set([...changed].filter(([path, item]) => unsure[path]?.includes(item.source)).map(([path]) => path));
        const boardChanged = BOARD.some((path) => changed.has(path) || removed.some((item) => item.path === path));
        const boardMissing = removed.filter((item) => item.path === BOARD[0]);
        const companions = removed.filter((item) => BOARD.slice(1).includes(item.path));
        if (boardChanged) {
          const outcome = await store.board(id, ({ bundle: mine, files: currentFiles, revisions: currentRevisions, conflicts }) => {
            const base = boardBundle(currentFiles, currentRevisions, "base");
            for (const [index, path] of BOARD.entries()) if (ours.has(path)) {
              base[["boardSource", "configSource", "historySource"][index]] = changed.get(path).source;
            }
            if (changed.has(BOARD[0]) && !ours.has(BOARD[0]) && base.boardSource) {
              for (const sent of unsure[BOARD[0]] ?? []) if (typeof sent === "string") {
                base.boardSource = numbering.arrivedBoard({ base: base.boardSource, sent, external: changed.get(BOARD[0]).source });
              }
            }
            let remoteBundle = { ...base };
            for (const [index, path] of BOARD.entries()) if (changed.has(path)) remoteBundle[["boardSource", "configSource", "historySource"][index]] = changed.get(path).source;
            const missing = boardMissing[0];
            if (missing) {
              const value = { kind: "board-deleted", local: currentFiles.get(missing.path)?.source ?? missing.source, base: missing.source, revision: missing.revision,
                ...(conflicts[missing.path]?.held ? { held: true } : {}) };
              return { event: value.held ? null : { kind: "board-deleted", path: missing.path, conflict: value },
                conflictPatch: { [missing.path]: value } };
            }
            try {
              remoteBundle = numbering.completeBundle(remoteBundle, base, mine);
              validate(remoteBundle);
            } catch (error) {
              const invalid = invalidBundleFile(remoteBundle, changed);
              const path = invalid?.path || BOARD.find((path) => changed.has(path)) || BOARD[0];
              const value = invalid
                ? { kind: "board-invalid", path, local: currentFiles.get(path)?.source, remote: remoteBundle, base, revision: changed.get(path)?.revision, message: invalid.error.message }
                : { ...comparisonFailure(error, base, mine, remoteBundle), path, revision: changed.get(path)?.revision };
              return { event: { kind: invalid ? "board-invalid" : "board-conflict", path, conflict: value, conflicts: [value] },
                conflictPatch: { [path]: value } };
            }
            const numbers = numbering.incomingNumbers({ base, local: mine, external: remoteBundle });
            const result = merge({ base, external: remoteBundle, project: true, local: { ...mine,
              boardSource: numbering.renumberTickets(mine.boardSource, numbers),
              historySource: numbering.renumberHistory(mine.historySource, numbers, base.historySource) },
              pending: fieldQuestions(conflicts) });
            try { validate(result.bundle); } catch (error) {
              if (!result.conflicts?.some((item) => ["bundle-invalid", "reference"].includes(item.kind))) {
                result.conflicts = [...(result.conflicts || []), comparisonFailure(error, base, mine, remoteBundle)];
              }
            }
            if (Object.keys(numbers).length) result.renames = numbers;
            const paths = BOARD.filter((path) => changed.has(path));
            const revisionsPatch = {};
            const pending = numbering.renumberBoardQuestions(fieldQuestions(conflicts), numbers);
            const hard = result.conflicts.find((item) => ["bundle-invalid", "reference"].includes(item.kind));
            if (hard) {
              const path = changed.has(BOARD[1]) ? BOARD[1] : BOARD[0];
              return { bundle: mine, conflictPatch: { [path]: { ...hard, path, revision: changed.get(path)?.revision, remote: remoteBundle } },
                conflicts: [...Object.values(pending), hard], event: { kind: "board-conflict", paths, base, bundle: mine, remote: remoteBundle, conflicts: [...Object.values(pending), hard] } };
            }
            const questions = numbering.reconcileBoardQuestions({ bundle: result.bundle, external: remoteBundle,
              conflicts: result.conflicts, pending, incoming: true,
              when: { localChanged: currentFiles.get(BOARD[0])?.changed, remoteChanged: changed.get(BOARD[0])?.modified } });
            const conflictPatch = fieldPatch(conflicts, questions.questions);
            for (const item of companions) {
              const file = currentFiles.get(item.path);
              const source = file?.source ?? item.source;
              if (typeof source === "string") {
                revisionsPatch[item.path] = { source, deleted: true };
                if (file?.source === undefined) remoteBundle[["boardSource", "configSource", "historySource"][BOARD.indexOf(item.path)]] = source;
              }
            }
            for (const [path, item] of changed) if (BOARD.includes(path)) revisionsPatch[path] = { source: item.source, revision: item.revision };
            for (const path of paths) if (conflicts[path]?.kind === "board-invalid") conflictPatch[path] = null;
            for (const path of paths) if (conflict.get(id)?.has(path) && conflicts[path]?.kind !== "board-invalid" && conflicts[path]?.kind !== "board-deleted") conflictPatch[path] = null;
            for (const item of companions) if (conflict.get(id)?.has(item.path)) conflictPatch[item.path] = null;
            const bundle = questions.bundle || remoteBundle;
            const remaining = [...Object.values(questions.questions), ...(result.conflicts || []).filter((item) => !numbering.fieldQuestion(item))];
            return { bundle, revisions: revisionsPatch, ...(Object.keys(conflictPatch).length ? { conflictPatch } : {}),
              numbers, remote: true, renames: result?.renames, conflicts: remaining,
              event: remaining.length ? { kind: "board-conflict", paths, base, bundle, remote: remoteBundle, conflicts: remaining }
                : { kind: "board", paths: [...new Set([...paths, ...companions.map((item) => item.path)])], base, bundle, renames: result?.renames } };
          });
          if (outcome) {
            if (outcome.conflictPatch) for (const [path, value] of Object.entries(outcome.conflictPatch)) if (value) {
              if (!conflict.has(id)) conflict.set(id, new Set());
              conflict.get(id).add(path);
            } else conflict.get(id)?.delete(path);
            for (const path of BOARD) if (changed.has(path) && !outcome.conflictPatch?.[path]) conflict.get(id)?.delete(path);
            if (outcome.renames) await renameTickets(id, outcome.renames, outcome.bundle);
            if (outcome.event && (outcome.event.kind !== "board" || outcome.changed?.length)) remoteEvent(id, { ...outcome.event, version: outcome.version });
          }
        }
        const deletions = [];
        for (const item of removed.filter((item) => !BOARD.includes(item.path))) {
          const file = local.get(item.path);
          if (file && file.source !== item.source) {
            if (!(await store.accept(id, [{ path: item.path, source: file.source, base: item.source, expected: file.source }])).length) retry = true;
            else if (conflict.get(id)?.delete(item.path)) await rememberConflict(id, item.path);
            continue;
          }
          if (!file) continue;
          if ((await store.accept(id, [{ path: item.path, source: null, base: item.source || file.source, expected: file.source }])).length) deletions.push({ path: item.path, source: item.source || file.source });
          else retry = true;
        }
        if (deletions.length) {
          const notices = { ...await store.deletions(id) };
          for (const file of deletions) notices[file.path] = file.source;
          await store.deletions(id, notices);
          remoteEvent(id, { kind: "deleted", ...(deletions.length === 1 ? { path: deletions[0].path } : {}), paths: Object.entries(notices).map(([path, source]) => ({ path, source })) });
        }
        for (const [path, item] of changed) {
          if (BOARD.includes(path)) continue;
          const file = local.get(path);
          const old = revisions.get(path);
          if (!file && (ours.has(path) || old?.deleted && old.revision && old.source === item.source)) {
            if (!(await store.accept(id, [{ path, source: null, base: item.source, revision: item.revision, expected: null }])).length) retry = true;
            if (conflict.get(id)?.delete(path)) await rememberConflict(id, path);
            continue;
          }
          if (file && (file.source === item.source || old?.source === item.source || ours.has(path))) {
            const applied = await store.accept(id, [{ path, source: file.source, base: file.source === item.source ? undefined : item.source, revision: item.revision, expected: file.source }]);
            if (!applied.length) retry = true;
            if (conflict.get(id)?.delete(path)) await rememberConflict(id, path);
            continue;
          }
          if (file && file.source !== old?.source && diagram(path)) {
            if ((await store.read(id, path)) !== file.source) { retry = true; continue; }
            const value = { kind: "diagram", local: file.source, remote: item.source, base: old?.source ?? null, revision: item.revision,
              ...(file.changed !== undefined ? { localChanged: file.changed } : {}), ...(item.modified ? { remoteChanged: item.modified } : {}) };
            await rememberConflict(id, path, value);
            remoteEvent(id, { kind: "diagram-conflict", path, conflict: value });
            continue;
          }
          if (file && file.source !== old?.source) {
            if ((await store.read(id, path)) !== file.source) { retry = true; continue; }
            const value = { kind: "file", local: file.source, remote: item.source, base: old?.source ?? null, revision: item.revision };
            await rememberConflict(id, path, value);
            remoteEvent(id, { kind: "file-conflict", path, conflict: value });
            continue;
          }
          if (old?.deleted && old.revision) {
            if (old.source === item.source) continue;
            const value = { kind: "deleted-conflict", remote: item.source, base: old.source, revision: item.revision };
            await rememberConflict(id, path, value);
            remoteEvent(id, { kind: "file-conflict", path, conflict: value });
            continue;
          }
          if ((await store.accept(id, [{ path, source: item.source, revision: item.revision, expected: file?.source ?? null }])).length) remoteEvent(id, { kind: "changed", path, source: item.source, revision: item.revision });
          else retry = true;
        }
        for (const path of changed.keys()) if (unsure[path]) {
          const remaining = ((await store.unsure(id))[path] ?? []).filter((source) => !unsure[path].includes(source));
          await store.unsure(id, path, remaining);
        }
        for (const item of remote.filter((entry) => entry.directory && entry.path.startsWith("diagrams/"))) await store.mkdir(id, item.path);
        if (retry) continue;
        const stored = await store.conflicts(id);
        for (const path of [...(conflict.get(id) ?? [])]) if (!Object.hasOwn(stored, path)) conflict.get(id).delete(path);
        if (remote.head !== undefined && remote.head !== record.remote?.head) {
          record = await store.update(id, { remote: { ...record.remote, head: remote.head } });
        }
        const next = await currentStatus(id, record, await store.entries(id), new Map((await store.revisions(id)).map((value) => [value.path, value])));
        return next;
        }
        return states.get(id);
      };
      const operation = run();
      const result = operation.then(async (value) => {
        const uploading = pending.get(id);
        if (uploading) await uploading;
        if (states.get(id)?.state === "saving" || states.get(id)?.state === "conflict" && states.get(id)?.pending
          && !BOARD.some((path) => conflict.get(id)?.has(path))) {
          if (uploading) schedule(id, 0);
          else await flush(id);
        }
        return states.get(id) ?? value;
      });
      checking.set(id, result);
      void result.finally(() => { if (checking.get(id) === result) checking.delete(id); }).catch(() => {});
      return result;
    }

    async function resolve(id, path, choice, data = {}) {
      if ((BOARD.includes(path) || path === "__questions__" || numbering?.fieldQuestion?.((await store.conflicts(id))[path])) && checking.has(id)) await checking.get(id).catch(() => {});
      const operation = locks?.request ? locks.request(`ledgerboard-project-sync:${id}`, () => decision(id, path, choice, data)) : decision(id, path, choice, data);
      if (await operation) await flush(id);
    }

    async function decision(id, path, choice, data) {
      const known = await knownConflicts(id);
      const item = known[path];
      if (path === "__questions__" || numbering?.fieldQuestion?.(item)) {
        const result = await store.board(id, ({ bundle, files, revisions, conflicts }) => {
          const pending = fieldQuestions(conflicts);
          if (path !== "__questions__" && !pending[path]) return null;
          const selected = path === "__questions__" ? Object.fromEntries(Object.entries(pending).filter(([id]) => !Array.isArray(data.ids) || data.ids.includes(id))) : { [path]: pending[path] };
          const values = Object.fromEntries(Object.keys(selected).map((id) => [id, choice]));
          const answer = numbering.chooseBoardQuestions(bundle, selected, values, boardBundle(files, revisions, "base"));
          validate(answer.bundle);
          const remaining = { ...pending };
          for (const id of Object.keys(selected)) if (!answer.questions[id]) delete remaining[id];
          if (Object.keys(remaining).length === Object.keys(pending).length) return null;
          return { bundle: answer.bundle, conflictPatch: fieldPatch(conflicts, remaining), event: { kind: "board-resolved", paths: BOARD } };
        });
        if (!result) return null;
        for (const [name, value] of Object.entries(result.conflictPatch || {})) if (value === null) conflict.get(id)?.delete(name);
        remoteEvent(id, { ...result.event, bundle: result.bundle, version: result.version });
        return true;
      }
      if (!item) return null;
      if (item.kind === "diagram" || item.kind === "file" || item.kind === "deleted-conflict") {
        const current = await store.read(id, path);
        if (choice === "keep-both" && item.kind === "diagram") {
          const existing = new Set((await store.entries(id)).map((file) => file.path));
          const copy = copyPath(path, existing);
          const identifier = `d${globalThis.crypto?.randomUUID?.() ?? `${now()}-${copy.length}`}`;
          const source = cloneDiagram(item.remote, identifier, current);
          await store.write(id, copy, source);
          await store.accept(id, [{ path, source: current, base: item.remote, revision: item.revision, expected: current }]);
        } else if (choice === "other") {
          await store.accept(id, [{ path, source: item.remote, revision: item.revision }]);
        } else if (choice === "mine") {
          await store.accept(id, [{ path, source: current, base: item.remote, revision: item.revision, expected: current }]);
        } else return null;
      } else if (item.kind === "board-deleted") {
        if (choice === "save") await store.accept(id, [{ path, source: await store.read(id, path), base: item.base }]);
        else if (choice === "keep") {
          await rememberConflict(id, path, { ...item, held: true });
          return null;
        } else return null;
      } else if (item.kind === "board-invalid") {
        if (choice === "keep") { await rememberConflict(id, path, { ...item, held: true }); return null; }
        if (choice !== "save") return null;
        const current = await store.read(id, path);
        if (current === null) return null;
        await store.accept(id, [{ path, source: current, base: item.remote?.[["boardSource", "configSource", "historySource"][BOARD.indexOf(path)]], revision: item.revision, expected: current }]);
      } else return null;
      await rememberConflict(id, path);
      if (item.kind === "diagram" || item.kind === "file" || item.kind === "deleted-conflict") remoteEvent(id, { kind: "resolved", path, choice });
      return item;
    }

    async function restore(id, paths) {
      const notices = await store.deletions(id);
      for (const path of paths) {
        if (await store.read(id, path) !== null) continue;
        const value = await store.revision(id, path);
        const source = typeof value?.source === "string" ? value.source : notices[path];
        if (typeof source !== "string") throw failure("NotFoundError", "This file could not be restored. Your other files are still here.");
        await store.write(id, path, source);
      }
      await dismiss(id, paths);
      await flush(id);
    }

    async function dismiss(id, paths) {
      const values = await store.deletions(id);
      for (const path of paths) delete values[path];
      await store.deletions(id, values);
    }

    return Object.freeze({
      flush, schedule, check, save, resolve, restore, dismiss, renameTickets, clearError,
      place(id, place, initial) {
        if (!place) {
          clearCheck(id);
          if (timers.has(id)) { cancelTimer(timers.get(id)); timers.delete(id); }
          dirty.delete(id);
          announced.delete(id);
          activity.delete(id);
        }
        state(id, { place, state: initial ?? (place ? "saving" : "local"), conflicts: [...(conflict.get(id) ?? [])] });
      },
      clearConflict(id, path) { if (path) conflict.get(id)?.delete(path); else conflict.delete(id); },
      state(id) { return states.get(id) ?? { state: "local", conflicts: [] }; },
      conflicts: knownConflicts,
      external(id, path, source, revision) { onRemote({ id, path, source, revision }); },
      close() { closed = true; for (const timer of timers.values()) cancelTimer(timer); timers.clear(); for (const id of checks.keys()) clearCheck(id); again.clear(); },
    });
  }

  return Object.freeze({ BOARD, managed, folder, createStore, createSync, revisionOf, projectName, copyPath, sortFolders, sameRemote, legacyFiles, legacyVersions, diagramPath, diagramTitle, renameDiagramTickets, relativeDate, mapFiles, gitHash, commitMessage, sourceHash });
});
