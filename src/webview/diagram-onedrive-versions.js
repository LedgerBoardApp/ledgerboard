(function defineOneDriveDiagramVersions(root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.LedgerBoardDiagramOneDrive = api;
})(globalThis, function createModule() {
  "use strict";

  const byteLimit = 4 * 1024 * 1024;
  const namePattern = /^lb-diagram-v1-([0-9a-f]{64})-([0-9a-f]{32})-(0|[0-9a-f]{32})-([0-9a-f]{64})\.ledger\.json$/;
  const encoder = new TextEncoder();

  function parseVersionName(name) {
    const match = typeof name === "string" && namePattern.exec(name);
    return match && match[0] === name ? { name, key: match[1], id: match[2], parent: match[3], digest: match[4] } : null;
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

    async function verifiedSource(version) {
      const first = await activeTransport().find(version.name);
      if (!first) return null;
      if (first.name !== version.name || !first.id || typeof first.eTag !== "string" || !first.eTag) {
        throw new VersionError("The OneDrive version has no verifiable revision.", "verification");
      }
      const bytes = await activeTransport().read(first);
      const last = await activeTransport().find(version.name);
      if (!last || first.name !== last.name || first.eTag !== last.eTag || first.id !== last.id
        || !(bytes instanceof Uint8Array) || bytes.byteLength > byteLimit || await hash(bytes) !== version.digest) {
        throw new VersionError("The OneDrive version changed or failed verification.", "verification");
      }
      let source;
      try {
        source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
      } catch {
        throw new VersionError("The OneDrive version is not valid UTF-8.", "verification");
      }
      if (await hash(encoder.encode(documentFor(source).id)) !== version.key) {
        throw new VersionError("The OneDrive version does not match its diagram.", "verification");
      }
      return source;
    }

    async function list() {
      const versions = (await activeTransport().list()).flatMap((item) => {
        const version = parseVersionName(item.name);
        return version ? [{ ...version, created: item.createdDateTime ?? null }] : [];
      });
      const parents = new Set(versions.map(({ key, parent }) => `${key}/${parent}`));
      const heads = new Map();
      for (const version of versions) {
        version.head = !parents.has(`${version.key}/${version.id}`);
        if (version.head) heads.set(version.key, (heads.get(version.key) ?? 0) + 1);
      }
      return {
        versions: versions.sort((a, b) => String(b.created).localeCompare(String(a.created)) || a.name.localeCompare(b.name))
          .map(({ name, key, id, created, head }) => ({ name, key, id, created, head, sibling: head && heads.get(key) > 1 })),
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
      const key = await hash(encoder.encode(documentFor(source).id));
      const parent = parseVersionName(parentName);
      if (parentName != null && (!parent || parent.key !== key || (await activeTransport().find(parent.name))?.name !== parent.name)) {
        throw new VersionError("The chosen OneDrive parent is not a version of this diagram.", "invalid-parent");
      }
      const id = crypto.randomUUID().replaceAll("-", "");
      const digest = await hash(bytes);
      const name = `lb-diagram-v1-${key}-${id}-${parent?.id ?? "0"}-${digest}.ledger.json`;
      pending = parseVersionName(name);
      try {
        await activeTransport().upload(name, bytes);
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
      await provider?.disconnect();
    }

    function state() {
      return { available, connected: Boolean(transport), pending: Boolean(pending) };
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
            const provider = await connect({ signal: controller.signal });
            if (disposed) {
              await provider.disconnect();
              throw new VersionError("The diagram session closed before connecting.");
            }
            transport = provider;
            break;
          }
          case "diagramOneDriveDisconnect": await disconnect(); break;
          case "diagramOneDriveList": result = await list(); break;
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
          default: throw new VersionError("Unknown OneDrive diagram request.");
        }
        return { ok: true, ...state(), ...result };
      } catch (error) {
        const message = error instanceof VersionError ? error.message
          : "The OneDrive diagram operation failed. Your local diagram is unchanged.";
        return { ok: false, ...state(), message };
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

  return Object.freeze({ createOneDriveDiagramSession, parseVersionName, VersionError, byteLimit });
});
