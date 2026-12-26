(function defineProjectOneDrive(root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.LedgerBoardProjectOneDrive = api;
})(globalThis, function createProjectOneDrive() {
  "use strict";

  const GRAPH = "https://graph.microsoft.com/v1.0/me/drive";
  const FIELDS = "id,name,eTag,folder,file,parentReference,lastModifiedDateTime,@microsoft.graph.downloadUrl";
  const failure = (code, message, retryAfter) => Object.assign(new Error(message), { code, ...(retryAfter ? { retryAfter } : {}) });
  const encode = (path) => path.map(encodeURIComponent).join("/");
  const pathOf = (item) => {
    const parent = item?.parentReference?.path;
    const value = typeof parent === "string" && parent.includes(":/") ? parent.split(":/")[1] : "";
    return [...(value ? value.split("/").filter(Boolean).map(decodeURIComponent) : []), item.name];
  };

  function createProvider({ auth, fetchImpl = globalThis.fetch, graph = GRAPH } = {}) {
    if (!auth || typeof fetchImpl !== "function") throw new TypeError("OneDrive project storage requires authentication and fetch.");
    const folders = new Map();
    const nested = new Map();
    const key = (place) => place.id ? `id:${place.id}` : `${place.root}:${place.path.join("/")}`;

    function parts(path) {
      const value = typeof path === "string" ? path.split("/") : [];
      if (!value.length || value.some((part) => !part || part === "." || part === ".." || /[\\\u0000]/.test(part))) {
        throw failure("provider", "This file is not part of the project.");
      }
      return value;
    }

    function remember(cache, id, load) {
      if (cache.has(id)) return cache.get(id);
      const pending = load();
      cache.set(id, pending);
      void pending.catch(() => { if (cache.get(id) === pending) cache.delete(id); });
      return pending;
    }

    function safe(url, direct = false) {
      const parsed = new URL(url);
      if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.hash
        || (direct ? parsed.hostname !== "my.microsoftpersonalcontent.com" && !/(?:^|\.)1drv\.com$|(?:^|\.)sharepoint\.com$/.test(parsed.hostname) : parsed.origin !== new URL(graph).origin)) {
        throw failure("provider", "OneDrive returned an unexpected address.");
      }
      return parsed.href;
    }

    async function send(url, options = {}, direct = false, renewed = false) {
      if (options.signal?.aborted) throw new DOMException("The request was cancelled.", "AbortError");
      const headers = { ...options.headers };
      if (!direct) {
        const token = await auth.accessToken();
        if (!token) throw failure("auth", "Sign in to OneDrive to continue.");
        headers.Authorization = `Bearer ${token}`;
      }
      let response;
      try {
        response = await fetchImpl(safe(url, direct), {
          ...options, headers, credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer", redirect: options.redirect || (direct ? "follow" : "error"),
        });
      } catch (error) {
        if (options.signal?.aborted || error?.name === "AbortError") throw new DOMException("The request was cancelled.", "AbortError");
        throw failure("offline", "Your changes will save when the connection is back.");
      }
      if (direct && response.url) safe(response.url, true);
      if (response.status === 401) {
        if (!direct && !renewed) {
          const token = await auth.accessToken({ force: true });
          if (token) return send(url, options, false, true);
        }
        throw failure("auth", "Sign in to OneDrive to continue.");
      }
      if (response.status === 403) throw failure("auth", "Microsoft did not grant access to this folder.");
      if (response.status === 423) throw failure("locked", "OneDrive is busy. Your changes will save shortly.");
      if (response.status === 507) throw failure("full", "OneDrive is full. Your copy is safe here.");
      if (response.status === 429) {
        const value = response.headers?.get("Retry-After");
        const seconds = value === null || value === undefined ? NaN : Number(value);
        const retry = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - Date.now();
        throw failure("rate", "OneDrive is busy. Your changes will save shortly.", retry > 0 ? retry : 5000);
      }
      if (response.status >= 500) throw failure("offline", "OneDrive is unavailable. Your changes will save when it is back.");
      return response;
    }

    function item(value) {
      if (typeof value?.id !== "string" || !value.id || typeof value.name !== "string") throw failure("provider", "OneDrive returned an invalid folder or file.");
      return value;
    }

    async function root(place = "app", signal) {
      const target = place === "drive" ? `${graph}/root` : `${graph}/special/approot`;
      const response = await send(target, { signal });
      if (!response.ok) throw failure("provider", "The OneDrive folder could not be opened.");
      const value = item(await response.json());
      if (!value.folder) throw failure("provider", "OneDrive did not return a folder.");
      return value;
    }

    async function metaAt(parent, name, signal) {
      const response = await send(`${graph}/items/${encodeURIComponent(parent.id)}:/${encodeURIComponent(name)}?$select=${FIELDS}`, { signal });
      if (response.status === 404) return null;
      if (!response.ok) throw failure("provider", "This OneDrive item could not be checked.");
      return item(await response.json());
    }

    async function folder(place, signal) {
      const id = key(place);
      return remember(folders, id, async () => {
        if (place.id) {
          const response = await send(`${graph}/items/${encodeURIComponent(place.id)}?$select=${FIELDS}`, { signal });
          if (response.status === 404) throw failure("deleted", "This project folder is no longer in OneDrive.");
          if (!response.ok) throw failure("provider", "This OneDrive folder could not be opened.");
          const found = item(await response.json());
          if (!found.folder) throw failure("deleted", "This project folder is no longer in OneDrive.");
          return found;
        }
        if (!place.path.length) return root(place.root, signal);
        const parent = await folder({ ...place, path: place.path.slice(0, -1) }, signal);
        const next = await metaAt(parent, place.path.at(-1), signal);
        if (!next?.folder) throw failure("deleted", "This project folder is no longer in OneDrive.");
        return next;
      });
    }

    async function list(parent, signal) {
      const items = [];
      const seen = new Set();
      let url = `${graph}/items/${encodeURIComponent(parent.id)}/children?$select=${FIELDS}`;
      while (url) {
        if (seen.has(url) || items.length > 2000) throw failure("provider", "This OneDrive folder is too large to list.");
        seen.add(url);
        const response = await send(url, { signal });
        if (response.status === 404) throw failure("deleted", "This project folder is no longer in OneDrive.");
        if (!response.ok) throw failure("provider", "The OneDrive folder could not be listed.");
        const data = await response.json();
        if (!Array.isArray(data.value)) throw failure("provider", "OneDrive returned an invalid folder listing.");
        items.push(...data.value);
        const next = data["@odata.nextLink"];
        if (next && new URL(next).pathname !== new URL(url).pathname) throw failure("provider", "OneDrive returned an unexpected next page.");
        url = next ?? null;
      }
      return items;
    }

    async function tree(record, known, signal) {
      if (record.remote?.id && !known) folders.delete(key(record.remote));
      const root = known || await folder(record.remote, signal);
      const entries = [];
      async function walk(parent, prefix) {
        let children;
        try { children = await list(parent, signal); }
        catch (error) { if (error?.code === "deleted" && prefix) return; throw error; }
        for (const child of children) {
          const path = prefix ? `${prefix}/${child.name}` : child.name;
          if (child.folder) {
            if (path !== "diagrams" && !prefix) continue;
            if (path.startsWith("diagrams/")) entries.push({ path, directory: true });
            await walk(child, path);
          } else if (path === "BOARD.md" || path === "KANBAN-CONFIG.md" || path === "KANBAN-HISTORY.md"
            || /^diagrams\/.*\.(?:ledgerdraw|ledger\.json|ledgerpack\.json)$/i.test(path)) {
            entries.push({ path, revision: revision(child.eTag), modified: child.lastModifiedDateTime, item: child });
          }
        }
      }
      await walk(root, "");
      Object.defineProperty(entries, "folder", { value: { id: root.id, name: root.name } });
      return entries;
    }

    async function createFolder(parent, name) {
      const response = await send(`${graph}/items/${encodeURIComponent(parent.id)}/children`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, folder: {}, "@microsoft.graph.conflictBehavior": "fail" }),
      });
      if (response.status === 409) return null;
      if (!response.ok) throw failure("provider", "The OneDrive folder could not be created.");
      const created = item(await response.json());
      if (!created.folder) throw failure("provider", "OneDrive did not return the new folder.");
      return created;
    }

    async function projectFolder(name, parent = [], custom = false) {
      const place = { root: custom || parent.length ? "drive" : "app", path: [...parent] };
      const at = await folder(place);
      let chosen = name;
      let created;
      for (let index = 1; index <= 1000; index++) {
        chosen = index === 1 ? name : `${name} ${index}`;
        created = await createFolder(at, chosen);
        if (created) break;
      }
      if (!created) throw failure("exists", "No free project name was found in this OneDrive folder.");
      const next = { ...place, path: [...place.path, chosen], id: created.id };
      folders.set(key(next), Promise.resolve(created));
      folders.set(`${place.root}:${next.path.join("/")}`, Promise.resolve(created));
      const rootItem = await folder({ root: place.root, path: [] });
      const base = place.root === "app" ? pathOf(rootItem) : [];
      return { place: next, name: chosen, path: [...base, ...next.path], renamed: chosen !== name };
    }

    async function directory(path = []) {
      const place = { root: "drive", path };
      const current = await folder(place);
      return (await list(current)).filter((entry) => entry.folder).map((entry) => ({
        name: entry.name, path: [...path, entry.name], id: entry.id, modified: entry.lastModifiedDateTime,
      }));
    }

    async function project(record, known) {
      const parent = known || await folder(record.remote);
      const entries = await list(parent);
      return entries.some((entry) => entry.name === "BOARD.md" && !entry.folder || entry.name === "diagrams" && entry.folder);
    }

    async function ensureFolders(record, path) {
      const segments = parts(path).slice(0, -1);
      let parent = await folder(record.remote);
      for (const [index, part] of segments.entries()) {
        const id = `${key(record.remote)}:${segments.slice(0, index + 1).join("/")}`;
        const at = parent;
        parent = await remember(nested, id, async () => {
          let child = await createFolder(at, part);
          if (!child) child = await metaAt(at, part);
          if (!child?.folder) throw failure("provider", "A project folder could not be created.");
          return child;
        });
      }
      return parent;
    }

    function revision(value) {
      if (!value || typeof value !== "string") return null;
      const match = value.match(/^"?(?:\{[^}]+\}|[^,"]+),([^"]+)"?$/);
      return match ? match[1] : value;
    }

    function etag(value) {
      if (typeof value?.eTag !== "string" || !value.eTag) throw failure("verification", "OneDrive did not return a file revision.");
      return value.eTag;
    }

    async function endpoint(record, path, content = false, signal) {
      const parent = await folder(record.remote, signal);
      return `${graph}/items/${encodeURIComponent(parent.id)}:/${encode(parts(path))}${content ? ":/content" : ""}`;
    }

    async function meta(record, path, signal) {
      const response = await send(`${await endpoint(record, path, false, signal)}?$select=${FIELDS}`, { signal });
      if (response.status === 404) return null;
      if (!response.ok) throw failure("provider", "This OneDrive item could not be checked.");
      const result = item(await response.json());
      if (result.folder) throw failure("conflict", "This file changed in OneDrive.");
      return result ? { revision: revision(etag(result)), modified: result.lastModifiedDateTime, item: result } : null;
    }

    async function read(record, path, found, signal) {
      if (found === undefined) found = await meta(record, path, signal);
      if (!found) return null;
      let response;
      if (found.item["@microsoft.graph.downloadUrl"]) {
        response = await send(found.item["@microsoft.graph.downloadUrl"], { signal }, true);
      } else {
        response = await send(`${graph}/items/${encodeURIComponent(found.item.id)}/content`, { redirect: "manual", signal });
        if ([301, 302, 303, 307, 308].includes(response.status) && response.headers?.get("Location")) {
          response = await send(response.headers.get("Location"), { signal }, true);
        }
      }
      if (response.status === 404) return null;
      if (!response.ok) throw failure("provider", "This OneDrive file could not be read.");
      return { source: await response.text(), revision: found.revision };
    }

    async function comparison(record, path, found, source, baseline) {
      if (!found) return "deleted";
      const remote = await read(record, path, found);
      if (!remote) return "deleted";
      if (remote.source === source) return "same";
      if (baseline !== undefined && remote.source === baseline) return "baseline";
      return "conflict";
    }

    async function write(record, path, source, expected, baseline) {
      if (new TextEncoder().encode(source).length > 250 * 1024 * 1024) throw failure("size", "This file is too large to save to OneDrive.");
      let existing = expected ? await meta(record, path) : null;
      if (expected && !existing) throw failure("deleted", "This file was removed in OneDrive.");
      if (existing && existing.revision !== expected) {
        const match = await comparison(record, path, existing, source, baseline);
        if (match === "same") return existing.revision;
        if (match === "deleted") throw failure("deleted", "This file was removed in OneDrive.");
        if (match !== "baseline") throw failure("conflict", "This file changed in OneDrive.");
      }
      if (!expected) await ensureFolders(record, path);
      for (let attempt = 0; attempt < 2; attempt++) {
        const url = `${await endpoint(record, path, true)}${existing ? "" : "?@microsoft.graph.conflictBehavior=fail"}`;
        const headers = { "Content-Type": "application/octet-stream", ...(existing ? { "If-Match": etag(existing.item) } : {}) };
        const response = await send(url, { method: "PUT", headers, body: source });
        if (response.ok) return revision(etag(item(await response.json())));
        if (response.status === 404 && expected) throw failure("deleted", "This file was removed in OneDrive.");
        if (response.status === 409 || response.status === 412) {
          const latest = await meta(record, path);
          const match = await comparison(record, path, latest, source, baseline);
          if (match === "same") return latest.revision;
          if (match === "baseline") { existing = latest; continue; }
          if (match === "deleted" && !expected && attempt === 0) continue;
          throw failure("conflict", "This file changed in OneDrive.");
        }
        throw failure("provider", "The OneDrive file could not be saved.");
      }
      throw failure("conflict", "This file changed in OneDrive.");
    }

    async function remove(record, path, expected, baseline) {
      const existing = await meta(record, path);
      if (!existing || !expected) return null;
      if (existing.revision !== expected && (await comparison(record, path, existing, undefined, baseline)) !== "baseline") {
        throw failure("conflict", "This file changed in OneDrive.");
      }
      const response = await send(await endpoint(record, path), {
        method: "DELETE", headers: { "If-Match": etag(existing.item) },
      });
      if (response.status === 409 || response.status === 412) throw failure("conflict", "This file changed in OneDrive.");
      if (response.status !== 204 && response.status !== 404) {
        if (!response.ok) throw failure("provider", "The OneDrive file could not be removed.");
      }
      return null;
    }

    async function removeFolder(record, known) {
      const parent = await folder(record.remote);
      async function own(folder, prefix = "") {
        for (const child of await list(folder)) {
          const path = prefix ? `${prefix}/${child.name}` : child.name;
          if (child.folder) {
            if (![...known.keys()].some((name) => name.startsWith(`${path}/`)) || !await own(child, path)) return false;
          } else {
            const value = known.get(path);
            if (!value) return false;
            if (value.revision && revision(child.eTag) !== value.revision) return false;
            if (!value.revision) {
              const current = await read(record, path, { item: child, revision: revision(child.eTag) });
              if (current?.source !== value.source) return false;
            }
          }
        }
        return true;
      }
      if (!await own(parent)) return false;
      const response = await send(`${graph}/items/${encodeURIComponent(parent.id)}`, { method: "DELETE" });
      if (response.status === 404) return true;
      if (response.status === 409 || response.status === 412) return false;
      if (!response.ok) throw failure("provider", "The cancelled OneDrive copy could not be removed.");
      folders.delete(key(record.remote));
      return true;
    }

    return Object.freeze({ projectFolder, directory, project, list, tree, meta, read, write, remove, removeFolder, root, location: pathOf, revision });
  }

  return Object.freeze({ createProvider, revision: (value) => {
    const match = typeof value === "string" && value.match(/^"?(?:\{[^}]+\}|[^,"]+),([^"]+)"?$/);
    return match ? match[1] : value;
  } });
});
