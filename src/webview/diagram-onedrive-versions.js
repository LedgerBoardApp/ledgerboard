(function defineOneDriveDiagramVersions(root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.LedgerBoardDiagramOneDrive = api;
})(globalThis, function createModule() {
  "use strict";

  const byteLimit = 4 * 1024 * 1024;
  // The name ends with the extension of its content's format: .ledgerdraw (version 2) or .ledger.json (version 1).
  const namePattern = /^lb-diagram-v1-([0-9a-f]{64})-([0-9a-f]{32})-(0|[0-9a-f]{32})-([0-9a-f]{64})\.(ledgerdraw|ledger\.json)$/;
  const formatVersions = Object.freeze({ ledgerdraw: 2, "ledger.json": 1 });
  const encoder = new TextEncoder();
  const safeErrors = {
    "configuration-error": "Enter a valid public Microsoft app client ID before connecting.",
    "consent-denied": "Microsoft consent was not granted. OneDrive remains disconnected.",
    "reconnect-required": "Reconnect OneDrive diagram versions to continue.",
    "offline-pending": "OneDrive is unavailable. Your local diagram is unchanged. Try again when online.",
    "missing-board": "This OneDrive folder does not contain a complete LedgerBoard board.",
    "invalid-board": "Choose a complete, valid LedgerBoard board bundle.",
    partial: "Some board files were saved. Check the folder before retrying; no complete save was reported.",
  };

  function folderPath(value) {
    if (value == null || value === "") return "";
    if (typeof value !== "string" || value.length > 512 || value.startsWith("/") || value.endsWith("/")
      || value.split("/").some((part) => !part.trim() || part !== part.trim() || part === "." || part === ".."
        || part.length > 120 || /[\\<>:"|?*#%\u0000-\u001f]/.test(part)) || value.split("/").length > 16) {
      throw new VersionError("Enter a folder path such as Projects/Design without leading or trailing slashes.", "invalid-folder");
    }
    return value;
  }

  function ordinaryName(name) {
    if (typeof name !== "string" || name.length > 120 || !/^[^/\\\u0000-\u001f]+\.(?:ledgerdraw|ledger\.json)$/i.test(name)
      || /[<>:"|?*#%]/.test(name)) throw new VersionError("Choose a .ledgerdraw or .ledger.json file from the selected folder.", "invalid");
    return name;
  }

  function parseVersionName(name) {
    const match = typeof name === "string" && namePattern.exec(name);
    return match && match[0] === name
      ? { name, key: match[1], id: match[2], parent: match[3], digest: match[4], format: match[5] }
      : null;
  }

  class VersionError extends Error {
    constructor(message, code = "error") {
      super(message);
      this.code = code;
    }
  }

  function createOneDriveDiagramSession({ readDiagram, connect }) {
    const available = typeof connect === "function";
    let transport;
    let controller;
    let busy = false;
    let disposed = false;
    let pending = null;
    let folder = "";
    let mode = "app-folder";

    async function hash(bytes) {
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
      return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
    }

    function documentFor(source) {
      try {
        const result = readDiagram(source);
        if (result.kind === "editable") return result.document;
      } catch {
        // Parser details may contain diagram content.
      }
      throw new VersionError("Choose a valid, editable LedgerBoard diagram.", "invalid");
    }

    function activeTransport() {
      if (!transport || disposed) throw new VersionError("Connect OneDrive diagram versions first.", "disconnected");
      return transport;
    }

    async function verifiedSource(version, ordinary = false) {
      const first = await activeTransport().find(version.name, folder);
      if (!first) return null;
      if (first.name !== version.name || !first.id || typeof first.eTag !== "string" || !first.eTag) {
        throw new VersionError("The OneDrive version has no verifiable revision.", "verification");
      }
      const bytes = await activeTransport().read(first);
      const last = await activeTransport().find(version.name, folder);
      if (!last || first.name !== last.name || first.eTag !== last.eTag || first.id !== last.id
        || !(bytes instanceof Uint8Array) || bytes.byteLength > byteLimit || (!ordinary && await hash(bytes) !== version.digest)) {
        throw new VersionError("The OneDrive version changed or failed verification.", "verification");
      }
      let source;
      try {
        source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
      } catch {
        throw new VersionError("The OneDrive version is not valid UTF-8.", "verification");
      }
      const document = documentFor(source);
      if (!ordinary && (await hash(encoder.encode(document.id)) !== version.key
        || document.version !== formatVersions[version.format])) {
        throw new VersionError("The OneDrive version does not match its diagram.", "verification");
      }
      return source;
    }

    async function list(path = folder) {
      const versions = (await activeTransport().list(path)).flatMap((item) => {
        const version = parseVersionName(item.name);
        if (version) return [{ ...version, created: item.createdDateTime ?? null }];
        if (typeof item.name === "string" && /\.(?:ledgerdraw|ledger\.json)$/i.test(item.name)) {
          return [{ name: ordinaryName(item.name), ordinary: true, created: item.createdDateTime ?? null }];
        }
        return [];
      });
      const parents = new Set(versions.filter(({ ordinary }) => !ordinary).map(({ key, parent }) => `${key}/${parent}`));
      const heads = new Map();
      for (const version of versions) {
        if (version.ordinary) continue;
        version.head = !parents.has(`${version.key}/${version.id}`);
        if (version.head) heads.set(version.key, (heads.get(version.key) ?? 0) + 1);
      }
      return {
        versions: versions.sort((a, b) => String(b.created).localeCompare(String(a.created)) || a.name.localeCompare(b.name))
          .map(({ name, key, id, created, head, ordinary }) => ordinary ? { name, ordinary }
            : { name, key, id, created, head, sibling: head && heads.get(key) > 1 }),
      };
    }

    async function reconcile() {
      if (!pending) throw new VersionError("There is no interrupted OneDrive save to verify.");
      const version = pending;
      try {
        if (await verifiedSource(version) === null) {
          throw new VersionError("The new version is not visible yet.");
        }
      } catch {
        throw new VersionError("OneDrive has not verified this version. Check again; nothing will be uploaded.", "pending");
      }
      pending = null;
      return { version: version.name };
    }

    async function save(source, parentName) {
      if (pending) throw new VersionError("Check the interrupted OneDrive save before saving again.", "pending");
      activeTransport();
      if (typeof source !== "string" || source.length > byteLimit) {
        throw new VersionError("Choose a diagram within the 4 MiB limit.", "invalid");
      }
      const bytes = encoder.encode(source);
      if (bytes.length > byteLimit) throw new VersionError("Choose a diagram within the 4 MiB limit.", "invalid");
      const document = documentFor(source);
      const key = await hash(encoder.encode(document.id));
      const parent = parseVersionName(parentName);
      if (parentName != null && (!parent || parent.key !== key || (await activeTransport().find(parent.name, folder))?.name !== parent.name)) {
        throw new VersionError("The chosen OneDrive parent is not a version of this diagram.", "invalid-parent");
      }
      const id = crypto.randomUUID().replaceAll("-", "");
      const digest = await hash(bytes);
      const extension = document.version === 1 ? "ledger.json" : "ledgerdraw";
      const name = `lb-diagram-v1-${key}-${id}-${parent?.id ?? "0"}-${digest}.${extension}`;
      pending = parseVersionName(name);
      try {
        await activeTransport().upload(name, bytes, folder);
      } catch (error) {
        if (error instanceof VersionError && (error.code === "not-started" || error.code === "conflict")) {
          pending = null;
          throw error;
        }
        // The final PUT may have committed; never replay it.
      }
      return reconcile();
    }

    async function disconnect() {
      controller?.abort();
      controller = undefined;
      const provider = transport;
      transport = undefined;
      pending = null;
      folder = "";
      mode = "app-folder";
      await provider?.disconnect();
    }

    function state() {
      return { available, connected: Boolean(transport), pending: Boolean(pending), folder, mode };
    }

    async function request(message) {
      if (message.type === "diagramOneDriveStatus") return { ok: true, ...state() };
      if (disposed || !available) return { ok: false, ...state(), message: "OneDrive diagram versions are unavailable in this build." };
      if (busy) return { ok: false, ...state(), message: "A OneDrive version operation is in progress." };
      busy = true;
      try {
        let result;
        switch (message.type) {
          case "diagramOneDriveConnect": {
            if (transport) throw new VersionError("OneDrive diagram versions are already connected.");
            controller = new AbortController();
            const requestedMode = message.mode === "my-drive" ? "my-drive" : "app-folder";
            const provider = await connect({ signal: controller.signal, mode: requestedMode,
              config: message.config });
            if (disposed) {
              await provider.disconnect();
              throw new VersionError("The diagram session closed before connecting.");
            }
            transport = provider;
            mode = requestedMode;
            break;
          }
          case "diagramOneDriveDisconnect": await disconnect(); break;
          case "diagramOneDriveFolder": {
            activeTransport();
            const path = folderPath(message.path);
            if (path && (!transport.folder || !(await transport.folder(path, message.create === true)))) {
              throw new VersionError("The OneDrive folder does not exist. Choose Create folder to create it.", "folder");
            }
            if (pending) throw new VersionError("Check the interrupted OneDrive save before switching folders.", "pending");
            folder = path;
            result = message.board ? { versions: [] } : await list();
            break;
          }
          case "diagramOneDriveFolders": {
            activeTransport();
            if (typeof transport.folders !== "function") throw new VersionError("Folder browsing is unavailable. Reconnect and try again.");
            const path = folderPath(message.path ?? folder);
            const folders = await transport.folders(path);
            if (!Array.isArray(folders) || folders.some((item) => typeof item?.name !== "string" || !item.name)) {
              throw new VersionError("OneDrive returned an invalid folder listing.");
            }
            result = { folders };
            break;
          }
          case "diagramOneDriveList": result = await list(message.path === undefined ? folder : folderPath(message.path)); break;
          case "diagramOneDriveSave": result = await save(message.source, message.parent); break;
          case "diagramOneDriveReconcile":
            activeTransport();
            result = await reconcile();
            break;
          case "diagramOneDriveOpen": {
            const version = parseVersionName(message.version);
            if (!version) throw new VersionError("Choose a OneDrive diagram version to open.", "invalid");
            const source = await verifiedSource(version);
            if (source === null) throw new VersionError("That OneDrive version is no longer available.");
            result = { source, title: documentFor(source).title };
            break;
          }
          case "diagramOneDriveOpenFile": {
            const name = ordinaryName(message.name);
            const source = await verifiedSource({ name }, true);
            if (source === null) throw new VersionError("That OneDrive file is no longer available.");
            result = { source, title: documentFor(source).title };
            break;
          }
          case "diagramOneDriveBoardRead": {
            activeTransport();
            if (!transport.boardRead) throw new VersionError("Board storage is unavailable in this OneDrive connector.", "invalid-board");
            result = await transport.boardRead(folderPath(message.path ?? folder));
            break;
          }
          case "diagramOneDriveBoardSave": {
            activeTransport();
            if (!transport.boardSave) throw new VersionError("Board storage is unavailable in this OneDrive connector.", "invalid-board");
            result = await transport.boardSave(folderPath(message.path ?? folder), message.bundle, message.expected);
            break;
          }
          default: throw new VersionError("Unknown OneDrive diagram request.");
        }
        return { ok: true, ...state(), ...result };
      } catch (error) {
        const message = error instanceof VersionError ? error.message
          : Object.hasOwn(safeErrors, error?.code) ? safeErrors[error.code]
            : "The OneDrive diagram operation failed. Your local diagram is unchanged.";
        return { ok: false, ...state(), message, code: error?.code,
          ...(error?.revisions ? { revisions: error.revisions } : {}), ...(error?.missing ? { missing: error.missing } : {}),
          ...(error?.persisted ? { persisted: error.persisted } : {}) };
      } finally {
        busy = false;
      }
    }

    function dispose() {
      disposed = true;
      return disconnect();
    }

    return Object.freeze({ request, dispose });
  }

  return Object.freeze({ createOneDriveDiagramSession, parseVersionName, VersionError, byteLimit, folderPath });
});
