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

  function createStore(indexedDB = globalThis.indexedDB, { now = () => Date.now(), channel = typeof window !== "undefined" ? globalThis.BroadcastChannel : null, keyRange = globalThis.IDBKeyRange, timeout = 2000 } = {}) {
    const memory = new Map(STORES.map((name) => [name, new Map()]));
    const listeners = new Set();
    let database = null;
    let opened = null;
    let persistent = Boolean(indexedDB);
    let hadDatabase = false;
    let openError = null;
    let broadcast = null;
    let sequence = 0;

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
              if (settled) { try { request.result.close(); } catch { /* The browser already closed it. */ } return; }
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

    function transactionOn(connection, names, mode, work) {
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
        } catch (error) { finish(reject, error); }
      });
    }

    function transaction(names, mode, work) {
      return withConnection((connection) => transactionOn(connection, names, mode, work));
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

    async function put(table, id, value) {
      await open();
      if (database) {
        try {
          await transaction([table], "readwrite", (transaction) => {
            const store = transaction.objectStore(table);
            if (value === undefined) store.delete(id);
            else store.put(clone(value), table === "projects" ? undefined : id);
          });
          if (!database) { remember(table, id, value); return; }
          persistent = true;
          forget(table, id);
          await flushMemory();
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

    async function create({ name = "", kind = "board" } = {}) {
      await open(true);
      const id = globalThis.crypto?.randomUUID?.() ?? `project-${now()}-${++sequence}`;
      const value = { id, name, kind, place: null, created: now(), changed: now() };
      await put("projects", id, value);
      await put("settings", "active", id);
      return value;
    }

    async function update(id, changes) {
      await open(true);
      const current = await get("projects", id);
      if (!current) throw failure("NotFoundError", "This project is no longer on this device.");
      const next = { ...current, ...changes, id };
      await put("projects", id, next);
      return next;
    }

    async function active() {
      const id = await get("settings", "active");
      return typeof id === "string" ? get("projects", id) : null;
    }

    async function activate(id) { await open(true); await put("settings", "active", id); }

    async function pending(id, value) {
      if (value !== undefined) { await open(true); await put("settings", `pending:${id}`, value === null ? undefined : value); }
      return get("settings", `pending:${id}`);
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

    async function commit(id, path, source, nextRevision) {
      await open(true);
      const old = await revision(id, path);
      const local = await read(id, path);
      const value = source !== null && old?.deleted
        ? { project: id, path, deleted: true, ...(nextRevision ? { revision: nextRevision } : {}) }
        : source === null && local !== null
          ? { project: id, path, ...(old?.source ? { source: old.source } : {}), ...(nextRevision ? { revision: nextRevision } : {}) }
          : { project: id, path, ...(source === null ? { deleted: true } : { source }), ...(nextRevision ? { revision: nextRevision } : {}) };
      await put("revisions", [id, path], value);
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
      if (database) {
        try {
          await transaction(["files", "revisions", "projects", "settings"], "readwrite", (transaction) => {
            for (const path of new Set([...paths, ...known])) {
              transaction.objectStore("files").delete([id, path]);
              transaction.objectStore("revisions").delete([id, path]);
            }
            transaction.objectStore("projects").delete(id);
            transaction.objectStore("settings").delete(`pending:${id}`);
            if (active === id) transaction.objectStore("settings").delete("active");
          });
          persistent = true;
          for (const path of new Set([...paths, ...known])) {
            forget("files", [id, path]); forget("revisions", [id, path]);
          }
          forget("projects", id); forget("settings", `pending:${id}`);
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
      await put("settings", `pending:${id}`, undefined);
    }

    return Object.freeze({
      open, create, update, active, activate, pending, list, entries, tree, folders, directory, mkdir, rmdir, read, stat, revision, revisions, write, remove, batch, commit, copy, erase,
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

  function createSync({ store, provider, delay = 2000, onState = () => {}, onRemote = () => {}, locks = globalThis.navigator?.locks, authorized = () => true } = {}) {
    const states = new Map();
    const timers = new Map();
    const pending = new Map();
    const conflict = new Map();
    const dirty = new Set();
    const retries = new Map();

    function state(id, value) {
      const next = { ...(states.get(id) ?? {}), ...value };
      states.set(id, next);
      onState({ id, ...next });
      return next;
    }

    function schedule(id, wait = delay) {
      if (timers.has(id)) clearTimeout(timers.get(id));
      timers.set(id, setTimeout(() => { timers.delete(id); void flush(id); }, wait));
      if (states.get(id)?.place) {
        if (states.get(id).state === "auth") state(id, { state: "auth", pending: true, conflicts: [...(conflict.get(id) ?? [])] });
        else state(id, { state: conflict.get(id)?.size ? "conflict" : "saving", conflicts: [...(conflict.get(id) ?? [])] });
      }
    }

    store.subscribe((id, path, remote, kind) => {
      if (kind === "directory" || kind === "storage-error" || !states.get(id)?.place) return;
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

    async function flush(id) {
      if (pending.has(id)) return pending.get(id);
      if (timers.has(id)) { clearTimeout(timers.get(id)); timers.delete(id); }
      const run = async () => {
        const record = await store.list(id).then((items) => items[0]);
        if (!record?.place || record.place !== "onedrive") return;
        const revisions = new Map((await store.revisions(id)).map((value) => [value.path, value]));
        const files = await store.entries(id);
        const unsent = () => files.some((file) => revisions.get(file.path)?.source !== file.source || !revisions.get(file.path)?.revision)
          || [...revisions.values()].some((file) => file.deleted && file.revision);
        if (!authorized(record)) {
          state(id, { place: record.place, state: "auth", pending: unsent(), conflicts: [...(conflict.get(id) ?? [])] });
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
          if (old && (file ? !old.deleted && old.source === file.source && old.revision : old.deleted && !old.revision)) return null;
          if (!file && !old?.revision) return null;
          const revision = old?.revision;
          try {
            const next = file ? await provider.write(record, path, file.source, revision, old?.source) : await provider.remove(record, path, revision, old?.source);
            if (file && !next) throw Object.assign(new Error("No revision was returned."), { code: "verification" });
            await store.commit(id, path, file?.source ?? null, next);
            if (conflict.get(id)?.delete(path)) state(id, { conflicts: [...conflict.get(id)] });
            retries.delete(id);
          } catch (error) {
            if (error?.code === "conflict" || error?.code === "deleted") {
              if (!conflict.has(id)) conflict.set(id, new Set());
              conflict.get(id).add(path);
              state(id, { state: "conflict", conflicts: [...conflict.get(id)] });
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
        for (const level of [0, 2, 3, 4, 5]) {
          const paths = ordered.filter((path) => {
            const rank = order(path, !byPath.has(path));
            return level === 0 ? rank < 2 : rank === level;
          });
          const error = await group(paths, level === 0 ? 4 : 1);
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
          const unsent = current.some((file) => latest.get(file.path)?.source !== file.source || !latest.get(file.path)?.revision)
            || [...latest.values()].some((file) => file.deleted && file.revision);
          if (unsent) dirty.add(id);
          else state(id, { state: "saved", message: "", conflicts: [] });
        }
      };
      const operation = locks?.request ? locks.request(`ledgerboard-project-sync:${id}`, run) : run();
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

    return Object.freeze({
      flush, schedule,
      place(id, place, initial) { state(id, { place, state: initial ?? (place ? "saving" : "local"), conflicts: [] }); },
      clearConflict(id, path) { if (path) conflict.get(id)?.delete(path); else conflict.delete(id); },
      state(id) { return states.get(id) ?? { state: "local", conflicts: [] }; },
      external(id, path, source, revision) { onRemote({ id, path, source, revision }); },
    });
  }

  return Object.freeze({ BOARD, managed, folder, createStore, createSync, revisionOf, projectName });
});
