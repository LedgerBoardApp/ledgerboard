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

    async function pending(id, value) {
      if (value !== undefined) { await open(true); await put("settings", `pending:${id}`, value === null ? undefined : value); }
      return get("settings", `pending:${id}`);
    }

    async function conflicts(id, value) {
      if (value !== undefined) await put("settings", `conflicts:${id}`, value);
      return (await get("settings", `conflicts:${id}`)) ?? {};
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
        if (source === null && previous?.source === undefined && !old?.revision && !old?.source) continue;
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
      if (database) {
        try {
          await transaction(["files", "revisions", "projects", "settings"], "readwrite", (transaction) => {
            for (const path of new Set([...paths, ...known])) {
              transaction.objectStore("files").delete([id, path]);
              transaction.objectStore("revisions").delete([id, path]);
            }
            transaction.objectStore("projects").delete(id);
            transaction.objectStore("settings").delete(`pending:${id}`);
            transaction.objectStore("settings").delete(`conflicts:${id}`);
            transaction.objectStore("settings").delete(`deletions:${id}`);
            if (active === id) transaction.objectStore("settings").delete("active");
          });
          persistent = true;
          for (const path of new Set([...paths, ...known])) {
            forget("files", [id, path]); forget("revisions", [id, path]);
          }
          forget("projects", id); forget("settings", `pending:${id}`); forget("settings", `conflicts:${id}`); forget("settings", `deletions:${id}`);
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
      await put("settings", `conflicts:${id}`, undefined);
      await put("settings", `deletions:${id}`, undefined);
      notify(id, "__removed__", "removed");
    }

    return Object.freeze({
      open, create, update, active, activate, pending, conflicts, conflict, deletions, list, entries, tree, folders, directory, mkdir, rmdir, read, stat, revision, revisions, write, remove, batch, commit, accept, copy, erase,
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
    return [...groups.values()].flatMap((group) => {
      const parents = new Set(group.map((item) => item.parent).filter((value) => value !== "0"));
      const leaves = group.filter((item) => !parents.has(item.token));
      return (leaves.length ? leaves : group).sort(latest).slice(0, 1);
    }).sort((left, right) => left.name.localeCompare(right.name));
  }

  function diagramPath(title, extension, existing) {
    const name = String(title || "Untitled diagram").replace(/[\\/:*?"<>|\u0000-\u001f]/g, "-").replace(/^[\s.]+|[\s.]+$/g, "").slice(0, 100) || "Untitled diagram";
    let index = 1;
    let next;
    do { next = `diagrams/${name}${index === 1 ? "" : ` ${index}`}${extension}`; index++; } while (existing.has(next));
    return next;
  }

  function relativeDate(value, now = Date.now()) {
    const date = typeof value === "number" ? value : Date.parse(value);
    if (!Number.isFinite(date)) return "";
    const day = (value) => Math.floor(value / 86_400_000);
    const difference = day(now) - day(date);
    if (difference <= 0) return "Changed today";
    if (difference === 1) return "Changed yesterday";
    if (difference < 7) return `Changed ${difference} days ago`;
    return `Changed ${new Intl.DateTimeFormat("en", { month: "short", day: "numeric", timeZone: "UTC" }).format(date)}`;
  }

  function diagramTickets(source) {
    try {
      const compact = /^\s*\[/.test(source);
      const end = source.indexOf("\n");
      const data = JSON.parse(compact ? end < 0 ? source : source.slice(0, end) : source);
      const header = compact ? data[2] : data;
      return Array.isArray(header?.tickets) ? header.tickets : [];
    } catch { return []; }
  }

  function diagramTitle(source, fallback = "") {
    if (typeof source !== "string") return fallback;
    try {
      const compact = /^\s*\[/.test(source);
      const end = source.indexOf("\n");
      const data = JSON.parse(compact ? end < 0 ? source : source.slice(0, end) : source);
      const header = compact ? data[2] : data;
      return typeof header?.title === "string" && header.title.trim() ? header.title : fallback;
    } catch { return fallback; }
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

  function createSync({ store, provider, delay = 2000, onState = () => {}, onRemote = () => {}, locks = globalThis.navigator?.locks,
    authorized = () => true, merge = (value) => globalThis.LedgerBoardModel?.mergeBoardBundles(value), cloneDiagram = (source) => source,
    validate = (value) => globalThis.LedgerBoardModel?.validateBundleSources(value.boardSource, value.configSource, value.historySource),
    now = () => Date.now() } = {}) {
    const states = new Map();
    const timers = new Map();
    const pending = new Map();
    const checking = new Map();
    const checked = new Map();
    const conflict = new Map();
    const dirty = new Set();
    const retries = new Map();
    let closed = false;

    function state(id, value) {
      const next = { ...(states.get(id) ?? {}), ...value };
      states.set(id, next);
      onState({ id, ...next });
      return next;
    }

    function schedule(id, wait = delay) {
      if (closed) return;
      if (timers.has(id)) clearTimeout(timers.get(id));
      timers.set(id, setTimeout(() => { timers.delete(id); void flush(id); }, wait));
      if (states.get(id)?.place) {
        if (states.get(id).state === "auth") state(id, { state: "auth", pending: true, conflicts: [...(conflict.get(id) ?? [])] });
        else if (states.get(id).state !== "gone") state(id, { state: conflict.get(id)?.size ? "conflict" : "saving", conflicts: [...(conflict.get(id) ?? [])] });
      }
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

    async function flush(id) {
      if (closed) return;
      if (pending.has(id)) return pending.get(id);
      if (timers.has(id)) { clearTimeout(timers.get(id)); timers.delete(id); }
      const run = async () => {
        const record = await store.list(id).then((items) => items[0]);
        if (!record?.place || record.place !== "onedrive") return;
        if (states.get(id)?.state === "gone") return;
        await knownConflicts(id);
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
              if (provider.tree) {
                if (timers.has(id)) clearTimeout(timers.get(id));
                timers.set(id, setTimeout(() => { timers.delete(id); void check(id, { force: true }); }, 0));
              }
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
            if (provider.tree && !timers.has(id)) timers.set(id, setTimeout(() => { timers.delete(id); void check(id, { force: true }); }, 0));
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

    function unsent(files, revisions) {
      return files.some((file) => revisions.get(file.path)?.source !== file.source || !revisions.get(file.path)?.revision)
        || [...revisions.values()].some((file) => file.deleted && file.revision);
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
      if (conflict.get(id)?.size) return state(id, { place: record.place, state: "conflict", conflicts: [...conflict.get(id)], pending: unsent(files, revisions), conflictDetails: known });
      if (!authorized(record)) return state(id, { place: record.place, state: "auth", pending: unsent(files, revisions), conflicts: [] });
      return state(id, { place: record.place, state: unsent(files, revisions) ? "saving" : "saved", pending: unsent(files, revisions), conflicts: [] });
    }

    function boardBundle(files, revisions, field) {
      return Object.fromEntries(BOARD.map((path, index) => [
        ["boardSource", "configSource", "historySource"][index],
        field === "base" ? revisions.get(path)?.source ?? files.get(path)?.source ?? null : files.get(path)?.source ?? null,
      ]));
    }

    function remoteEvent(id, value) { onRemote({ id, ...value }); }

    async function renameTickets(id, renames, bundle) {
      if (!renames || !Object.keys(renames).length) return;
      for (const file of await store.entries(id)) {
        if (!diagram(file.path)) continue;
        for (let attempt = 0; attempt < 3; attempt++) {
          const current = await store.read(id, file.path);
          if (current === null) break;
          const revision = await store.revision(id, file.path);
          const baseline = diagramTickets(revision?.received);
          const links = diagramTickets(current).filter((ticket) => Object.hasOwn(renames, ticket) && !baseline.includes(ticket));
          if (!links.length) break;
          const names = Object.fromEntries(links.map((ticket) => [ticket, renames[ticket]]));
          const source = renameDiagramTickets(current, names);
          if (source === current || (await store.accept(id, [{ path: file.path, source, base: revision?.source, revision: revision?.revision, expected: current, local: true }])).length) break;
          if (attempt === 2) throw failure("ConflictError", "A linked diagram changed while tickets were being saved. Try again.");
        }
      }
      remoteEvent(id, { kind: "ticket-renamed", renames, bundle });
    }

    async function check(id, { force = false } = {}) {
      if (closed) return;
      if (checking.has(id)) return checking.get(id);
      if (!force && states.get(id)?.state !== "gone" && checked.has(id) && now() - checked.get(id) < 10_000) return states.get(id);
      checked.set(id, now());
      const run = async () => {
        for (let pass = 0; pass < 3; pass++) {
        let retry = false;
        let record = (await store.list(id))[0];
        if (!record?.place || record.place !== "onedrive") return;
        const files = await store.entries(id);
        const revisions = new Map((await store.revisions(id)).map((value) => [value.path, value]));
        const known = await knownConflicts(id);
        if (!authorized(record)) return state(id, { place: record.place, state: "auth", pending: unsent(files, revisions), conflicts: [...(conflict.get(id) ?? [])] });
        let remote;
        try {
          remote = await provider.tree(record);
        } catch (error) {
          if (error?.code === "deleted") {
            remoteEvent(id, { kind: "gone" });
            return state(id, { place: record.place, state: "gone", conflicts: [...(conflict.get(id) ?? [])], message: "This project is no longer in OneDrive. Your copy is still here." });
          }
          const kind = ["auth", "reconnect-required", "consent-denied"].includes(error?.code) ? "auth" : error?.code === "offline" ? "offline" : "error";
          return state(id, { place: record.place, state: kind, conflicts: [...(conflict.get(id) ?? [])], pending: unsent(files, revisions),
            message: kind === "offline" ? "Your changes will save when the connection is back." : kind === "auth" ? "Sign in to OneDrive to continue." : "OneDrive could not be checked. Your copy is still here." });
        }
        if (remote.folder && record.remote) {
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
        if (!outside.size && knownRemote && !remote.folder && local.has(BOARD[0]) && !removed.every((file) => !local.has(file.path))) {
          remoteEvent(id, { kind: "gone" });
          return state(id, { place: record.place, state: "gone", conflicts: [...(conflict.get(id) ?? [])], message: "This project is no longer in OneDrive. Your copy is still here." });
        }
        const changed = new Map();
        for (const [path, item] of outside) {
          if (!item.revision) continue;
          const old = revisions.get(path);
          if (old?.revision === item.revision) continue;
          if (known[path]?.kind === "diagram" && known[path].revision === item.revision) continue;
          if (known[path]?.kind === "board" && known[path].revisions?.[path] === item.revision) continue;
          if (known[path]?.kind === "board-invalid" && known[path].revision === item.revision) continue;
          let read;
          try { read = await provider.read(record, path, item); }
          catch (error) {
            const kind = ["auth", "reconnect-required", "consent-denied"].includes(error?.code) ? "auth" : error?.code === "offline" ? "offline" : "error";
            return state(id, { place: record.place, state: kind, conflicts: [...(conflict.get(id) ?? [])], pending: unsent(files, revisions),
              message: kind === "offline" ? "Your changes will save when the connection is back." : kind === "auth" ? "Sign in to OneDrive to continue." : "OneDrive could not be checked. Your copy is still here." });
          }
          if (!read) {
            outside.delete(path);
            if (revisions.get(path)?.revision && !revisions.get(path)?.deleted) removed.push(revisions.get(path));
            continue;
          }
          changed.set(path, { ...item, source: read.source, revision: read.revision || item.revision });
        }
        const boardChanged = BOARD.some((path) => changed.has(path) || removed.some((item) => item.path === path));
        const boardRemote = boardBundle(local, revisions, "base");
        for (const path of BOARD) if (changed.has(path)) boardRemote[["boardSource", "configSource", "historySource"][BOARD.indexOf(path)]] = changed.get(path).source;
        const base = boardBundle(local, revisions, "base");
        const mine = boardBundle(local, revisions);
        const boardLocal = BOARD.some((path) => local.has(path) && revisions.get(path)?.source !== undefined && local.get(path).source !== revisions.get(path).source);
        const boardMissing = removed.filter((item) => item.path === BOARD[0]);
        const companions = removed.filter((item) => BOARD.slice(1).includes(item.path));
        if (boardChanged && (await Promise.all(BOARD.map((path) => store.read(id, path)))).some((source, index) => source !== (local.get(BOARD[index])?.source ?? null))) {
          retry = true;
          continue;
        }
        for (const item of companions) {
          const file = local.get(item.path);
          if (file) {
            if ((await store.accept(id, [{ path: item.path, source: file.source, base: item.source, expected: file.source, local: true }])).length) continue;
            retry = true;
          }
        }
        if (boardMissing.length) {
          for (const item of boardMissing) {
            const value = { kind: "board-deleted", local: local.get(item.path)?.source ?? item.source, base: item.source, revision: item.revision,
              ...(known[item.path]?.held ? { held: true } : {}) };
            if (local.has(item.path) && (await store.read(id, item.path)) !== local.get(item.path).source) { retry = true; continue; }
            await rememberConflict(id, item.path, value);
            if (!value.held) remoteEvent(id, { kind: "board-deleted", path: item.path, conflict: value });
          }
        } else if (boardChanged) {
          let result = null;
          let invalid = false;
          const invalidPath = BOARD.find((path) => changed.has(path)) || BOARD[0];
          if (BOARD.every((path) => typeof boardRemote[["boardSource", "configSource", "historySource"][BOARD.indexOf(path)]] === "string")) {
            try { validate(boardRemote); } catch { invalid = true; }
          }
          if (invalid) {
            const value = { kind: "board-invalid", path: invalidPath, local: local.get(invalidPath)?.source, remote: boardRemote, base, revision: changed.get(invalidPath)?.revision };
            await rememberConflict(id, invalidPath, value);
            remoteEvent(id, { kind: "board-invalid", path: invalidPath, conflict: value });
          } else {
          const identical = [...changed].filter(([path]) => BOARD.includes(path) && local.get(path)?.source === changed.get(path).source);
          for (const [path, item] of identical) {
            const applied = await store.accept(id, [{ path, source: item.source, revision: item.revision, expected: local.get(path)?.source ?? null }]);
            if (!applied.length) retry = true;
            if (conflict.get(id)?.delete(path)) await rememberConflict(id, path);
            changed.delete(path);
          }
          if (boardLocal && BOARD.every((path) => typeof base[["boardSource", "configSource", "historySource"][BOARD.indexOf(path)]] === "string")
              && BOARD.every((path) => typeof mine[["boardSource", "configSource", "historySource"][BOARD.indexOf(path)]] === "string")
              && BOARD.every((path) => typeof boardRemote[["boardSource", "configSource", "historySource"][BOARD.indexOf(path)]] === "string")
              && BOARD.some((path) => changed.has(path) && local.get(path)?.source !== changed.get(path).source)) {
            result = merge({ base, local: mine, external: boardRemote });
            const collisions = result?.conflicts?.filter((item) => item.kind === "id-collision") ?? [];
            if (collisions.length) {
              result = merge({ base, local: mine, external: boardRemote,
                resolutions: Object.fromEntries(collisions.map((item) => [item.id, "keep-both"])) });
            }
          }
          if (result?.conflicts?.length) {
            const paths = BOARD.filter((path) => changed.has(path));
            for (const path of paths) {
              const value = { kind: "board", base, local: mine, remote: boardRemote,
                revisions: Object.fromEntries(paths.map((name) => [name, changed.get(name).revision])), renames: result.renames };
              await rememberConflict(id, path, value);
            }
            remoteEvent(id, { kind: "board-conflict", paths, base, bundle: boardRemote, conflicts: result.conflicts });
          } else {
            const accepted = [];
            for (const [index, path] of BOARD.entries()) {
              const field = ["boardSource", "configSource", "historySource"][index];
              const item = changed.get(path);
              const old = revisions.get(path);
              const source = result?.bundle?.[field] ?? boardRemote[field];
              if (!item && source === local.get(path)?.source) continue;
              if (typeof source !== "string") continue;
              if (item && source === old?.source && local.get(path)?.source === source) {
                accepted.push({ path, source, revision: item.revision, base: source, expected: local.get(path)?.source ?? null });
              } else if (item || source !== local.get(path)?.source) {
                accepted.push({ path, source, revision: item?.revision || old?.revision, base: item?.source ?? old?.source ?? source, expected: local.get(path)?.source ?? null });
              }
            }
            if (accepted.length) {
              const applied = await store.accept(id, accepted);
              if (applied.length !== accepted.length) retry = true;
              for (const item of accepted.filter((item) => applied.includes(item.path))) {
                if (conflict.get(id)?.delete(item.path) && known[item.path]) await rememberConflict(id, item.path);
              }
              if (!retry && result?.renames) await renameTickets(id, result.renames, result.bundle);
            }
            if (accepted.length && !retry && accepted.some((item) => item.source !== local.get(item.path)?.source)) remoteEvent(id, { kind: "board", paths: accepted.map((item) => item.path), base, bundle: boardRemote });
          }
          }
        }
        const deletions = [];
        for (const item of removed.filter((item) => !BOARD.includes(item.path))) {
          const file = local.get(item.path);
          if (file && file.source !== item.source) {
            if (!(await store.accept(id, [{ path: item.path, source: file.source, base: item.source, expected: file.source }])).length) retry = true;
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
          if (file?.source === item.source || old?.source === item.source) {
            const applied = await store.accept(id, [{ path, source: file?.source === item.source ? item.source : file.source, base: file?.source === item.source ? undefined : item.source, revision: item.revision, expected: file?.source ?? null }]);
            if (!applied.length) retry = true;
            if (conflict.get(id)?.delete(path)) await rememberConflict(id, path);
            continue;
          }
          if (file && old?.source !== undefined && file.source !== old.source && diagram(path)) {
            if ((await store.read(id, path)) !== file.source) { retry = true; continue; }
            const value = { kind: "diagram", local: file.source, remote: item.source, base: old.source, revision: item.revision,
              ...(file.changed !== undefined ? { localChanged: file.changed } : {}), ...(item.modified ? { remoteChanged: item.modified } : {}) };
            await rememberConflict(id, path, value);
            remoteEvent(id, { kind: "diagram-conflict", path, conflict: value });
            continue;
          }
          if (file && old?.source !== undefined && file.source !== old.source) {
            if ((await store.read(id, path)) !== file.source) { retry = true; continue; }
            const value = { kind: "file", local: file.source, remote: item.source, base: old.source, revision: item.revision };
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
        for (const item of remote.filter((entry) => entry.directory && entry.path.startsWith("diagrams/"))) await store.mkdir(id, item.path);
        if (retry) continue;
        const next = await currentStatus(id, record, await store.entries(id), new Map((await store.revisions(id)).map((value) => [value.path, value])));
        return next;
        }
        return states.get(id);
      };
      const operation = locks?.request ? locks.request(`ledgerboard-project-sync:${id}`, run) : run();
      const result = operation.then(async (value) => {
        if (states.get(id)?.state === "saving") await flush(id);
        return states.get(id) ?? value;
      });
      checking.set(id, result);
      void result.finally(() => { if (checking.get(id) === result) checking.delete(id); }).catch(() => {});
      return result;
    }

    async function resolve(id, path, choice, data = {}) {
      const operation = locks?.request ? locks.request(`ledgerboard-project-sync:${id}`, () => decision(id, path, choice, data)) : decision(id, path, choice, data);
      if (await operation) await flush(id);
    }

    async function decision(id, path, choice, data) {
      const known = await knownConflicts(id);
      const item = known[path];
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
      } else if (item.kind === "board") {
        if (choice !== "merged" || !data.bundle) return null;
        const accepted = [];
        for (const [index, name] of BOARD.entries()) {
          const source = data.bundle[["boardSource", "configSource", "historySource"][index]];
          if (typeof source !== "string") continue;
          const revision = item.revisions?.[name] || (await store.revision(id, name))?.revision;
          const baseline = item.remote?.[["boardSource", "configSource", "historySource"][index]] ?? (await store.revision(id, name))?.source;
          accepted.push({ path: name, source, revision, base: baseline });
        }
        await store.accept(id, accepted);
        if (item.renames) await renameTickets(id, item.renames, data.bundle);
      } else return null;
      await rememberConflict(id, path);
      for (const name of Object.keys(await store.conflicts(id))) if (name !== path && known[name]?.kind === "board" && item.kind === "board") await rememberConflict(id, name);
      if (item.kind === "diagram" || item.kind === "file" || item.kind === "deleted-conflict") remoteEvent(id, { kind: "resolved", path, choice });
      if (item.kind === "board") remoteEvent(id, { kind: "board-resolved", paths: BOARD });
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
      flush, schedule, check, resolve, restore, dismiss,
      place(id, place, initial) { state(id, { place, state: initial ?? (place ? "saving" : "local"), conflicts: [...(conflict.get(id) ?? [])] }); },
      clearConflict(id, path) { if (path) conflict.get(id)?.delete(path); else conflict.delete(id); },
      state(id) { return states.get(id) ?? { state: "local", conflicts: [] }; },
      conflicts: knownConflicts,
      external(id, path, source, revision) { onRemote({ id, path, source, revision }); },
      close() { closed = true; for (const timer of timers.values()) clearTimeout(timer); timers.clear(); },
    });
  }

  return Object.freeze({ BOARD, managed, folder, createStore, createSync, revisionOf, projectName, copyPath, sortFolders, sameRemote, legacyFiles, legacyVersions, diagramPath, diagramTitle, relativeDate });
});
