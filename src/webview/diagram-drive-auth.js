(function defineDiagramDriveAuth(root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.LedgerBoardDiagramDriveAuth = api;
})(globalThis, function createDiagramDriveAuth() {
  "use strict";

  const scope = "https://www.googleapis.com/auth/drive.file";
  const brokerOrigin = "https://api.ledgerboard.app";
  const defaultBroker = `${brokerOrigin}/google-drive`;
  const driveOrigin = "https://www.googleapis.com";
  const messages = {
    offline: "Google Drive is unavailable. Your local diagram is unchanged. Try again when online.",
    origin: "Open the hosted LedgerBoard web app over HTTPS to connect Google Drive.",
    reconnect: "Reconnect Google Drive for diagrams to continue. Your local diagram is unchanged.",
    scope: "Google Drive did not grant separate per-file diagram access. Your local diagram is unchanged.",
    cancelled: "The Google Drive selection was cancelled. Your local diagram is unchanged.",
    "wrong-account": "Reconnect the original Google Drive account to recover this version.",
    unavailable: "Google Drive diagram versions are unavailable in this build.",
    unverified: "The Google Drive file could not be verified. Your local diagram is unchanged.",
    missing: "The reserved version was not found or is inaccessible. You can retry the same file ID, not create a new version.",
    conflict: "That Google Drive version already exists. No version was replaced.",
    revoke: "Disconnected locally. Retry broker revocation when online.",
    error: "The Google Drive diagram operation failed. Your local diagram is unchanged.",
  };

  class DiagramDriveAuthError extends Error {
    constructor(code) {
      super(messages[code] ?? messages.error);
      this.code = Object.hasOwn(messages, code) ? code : "error";
    }
  }

  function assertBrokerUrl(value, allowCustom) {
    const url = URL.parse(value ?? defaultBroker);
    if (!url || url.protocol !== "https:" || url.username || url.password || url.port || url.search || url.hash
      || (!allowCustom && url.origin !== brokerOrigin) || url.pathname.replace(/\/+$/, "") !== "/google-drive") {
      throw new DiagramDriveAuthError("unavailable");
    }
    return `${url.origin}/google-drive`;
  }

  function secret() {
    const bytes = new Uint8Array(32);
    globalThis.crypto.getRandomValues(bytes);
    return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
  }

  function browserPopup() {
    const popup = window.open("about:blank", "ledgerboard-diagram-drive", "popup,width=620,height=760");
    if (!popup) throw new DiagramDriveAuthError("reconnect");
    return {
      navigate: (url) => { popup.location.href = url; },
      closed: () => popup.closed,
      close: () => popup.close(),
    };
  }

  function createDiagramDriveBroker({
    fetchImpl = globalThis.fetch, open = typeof window !== "undefined" ? browserPopup : undefined,
    brokerUrl = defaultBroker, origin = typeof window !== "undefined" ? window.location.origin : "vscode",
    now = () => Date.now(), sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    random = secret, allowCustom = false,
  } = {}) {
    if (typeof fetchImpl !== "function" || typeof open !== "function") throw new DiagramDriveAuthError("unavailable");
    brokerUrl = assertBrokerUrl(brokerUrl, allowCustom);
    const sessions = new Map();
    const deadline = 180_000;

    async function send(path, key, body) {
      let response;
      try {
        response = await fetchImpl(`${brokerUrl}${path}`, {
          method: "POST", headers: { "Content-Type": "application/json", "X-Requested-With": "LedgerBoard",
            "X-LedgerBoard-Session-Key": key }, credentials: "omit", body: JSON.stringify(body),
        });
      } catch {
        throw new DiagramDriveAuthError("offline");
      }
      if (response.status === 401) throw new DiagramDriveAuthError("reconnect");
      if (response.status === 403) throw new DiagramDriveAuthError("scope");
      if (response.status === 429 || response.status >= 500) throw new DiagramDriveAuthError("offline");
      if (response.status !== 200 && response.status !== 202) throw new DiagramDriveAuthError("error");
      try { return { status: response.status, body: await response.json() }; }
      catch { throw new DiagramDriveAuthError("unverified"); }
    }

    async function authorize(picker) {
      if (origin !== "vscode" && origin !== "https://ledgerboard.app") throw new DiagramDriveAuthError("origin");
      const popup = open();
      const key = random();
      if (typeof key !== "string" || key.length < 32 || key.length > 128) throw new DiagramDriveAuthError("unavailable");
      let id;
      try {
        const start = await send("/sessions", key, { scope, redirectOrigin: origin, ...(picker ? { picker } : {}) });
        const { authorizationUrl, sessionId, state } = start.body;
        if (typeof sessionId !== "string" || !sessionId || typeof state !== "string" || !state) throw new DiagramDriveAuthError("unverified");
        id = sessionId;
        const url = URL.parse(authorizationUrl);
        if (!url || url.protocol !== "https:" || url.origin !== "https://accounts.google.com"
          || url.searchParams.get("scope") !== scope || url.searchParams.get("state") !== state) {
          throw new DiagramDriveAuthError("scope");
        }
        await popup.navigate?.(url.href);
        const end = now() + deadline;
        while (now() < end) {
          if (popup.closed?.()) throw new DiagramDriveAuthError("cancelled");
          const token = await send(`/sessions/${encodeURIComponent(id)}/token`, key, {});
          if (token.status === 200) {
            const data = token.body;
            if (data?.cancelled) return { cancelled: true, id, key };
            if (data?.scope !== scope || typeof data.accessToken !== "string" || !data.accessToken
              || !Number.isFinite(data.expiresIn) || data.expiresIn <= 0 || typeof data.account !== "string" || !data.account) {
              throw new DiagramDriveAuthError("scope");
            }
            return { ...data, id, key };
          }
          await sleep(500);
        }
        throw new DiagramDriveAuthError("reconnect");
      } catch (error) {
        if (id) {
          try { await send(`/sessions/${encodeURIComponent(id)}/revoke`, key, {}); }
          catch { /* The caller may retry revocation when it has a grant. */ }
        }
        throw error;
      } finally {
        popup.close?.();
      }
    }

    function filesFor(grant) {
      return {
        request: async (request) => {
          if (grant.expiresAt <= now() + 30_000) throw new DiagramDriveAuthError("reconnect");
          return driveRequest(request, () => grant.token, fetchImpl);
        },
      };
    }

    function grantFrom(data) {
      const grant = { access: "per-file", account: data.account, revokeId: data.id, token: data.accessToken,
        expiresAt: now() + data.expiresIn * 1000 };
      const entries = new Map([[data.id, data.key]]);
      sessions.set(data.id, entries);
      grant.files = filesFor(grant);
      return grant;
    }

    async function connect() {
      const data = await authorize();
      if (data.cancelled) throw new DiagramDriveAuthError("cancelled");
      return grantFrom(data);
    }

    async function pick(grant, kind) {
      if (!["folder", "file"].includes(kind)) throw new DiagramDriveAuthError("error");
      const entries = sessions.get(grant.revokeId);
      if (!entries) throw new DiagramDriveAuthError("reconnect");
      const data = await authorize(kind);
      if (data.cancelled) {
        entries.set(data.id, data.key);
        return { cancelled: true };
      }
      if (data.account !== grant.account) {
        try { await send(`/sessions/${encodeURIComponent(data.id)}/revoke`, data.key, {}); }
        catch { entries.set(data.id, data.key); }
        throw new DiagramDriveAuthError("wrong-account");
      }
      const picked = data.pickedIds;
      if (!Array.isArray(picked) || picked.length !== 1 || typeof picked[0] !== "string") {
        entries.set(data.id, data.key);
        return { cancelled: true };
      }
      entries.set(data.id, data.key);
      grant.token = data.accessToken;
      grant.expiresAt = now() + data.expiresIn * 1000;
      return { id: picked[0], account: data.account };
    }

    async function revoke(id) {
      const entries = sessions.get(id);
      if (!entries) return;
      for (const [sessionId, key] of entries) {
        try {
          await send(`/sessions/${encodeURIComponent(sessionId)}/revoke`, key, {});
          entries.delete(sessionId);
        } catch {
          throw new DiagramDriveAuthError("revoke");
        }
      }
      sessions.delete(id);
    }

    return Object.freeze({ connect, pick, revoke });
  }

  async function bytesOf(response, maximum) {
    const declared = response.headers?.get?.("Content-Length");
    if (declared && /^\d+$/.test(declared) && Number(declared) > maximum) throw new DiagramDriveAuthError("unverified");
    if (!response.body?.getReader) throw new DiagramDriveAuthError("unverified");
    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maximum) {
          await reader.cancel();
          throw new DiagramDriveAuthError("unverified");
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return bytes;
  }

  async function driveRequest(request, token, fetchImpl = globalThis.fetch) {
    if (typeof request?.path !== "string" || !/^\/(?:upload\/)?drive\/v3\/files(?:\/[A-Za-z0-9_-]+|\/generateIds)?$/.test(request.path)) {
      throw new DiagramDriveAuthError("error");
    }
    const url = new URL(`${driveOrigin}${request.path}`);
    for (const [key, value] of Object.entries(request.query ?? {})) url.searchParams.set(key, value);
    const headers = { Authorization: `Bearer ${await token()}` };
    const options = { method: request.method, headers, credentials: "omit", redirect: "error", cache: "no-store",
      referrerPolicy: "no-referrer" };
    if (request.multipart) {
      const boundary = `ledgerboard-${secret()}`;
      headers["Content-Type"] = `multipart/related; boundary=${boundary}`;
      options.body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(request.multipart.metadata)}\r\n`
        + `--${boundary}\r\nContent-Type: application/json\r\n\r\n${request.multipart.source}\r\n--${boundary}--\r\n`;
    }
    let response;
    try { response = await fetchImpl(url.href, options); }
    catch { throw new DiagramDriveAuthError("offline"); }
    if (response.status === 404) throw new DiagramDriveAuthError("missing");
    if (response.status === 401) throw new DiagramDriveAuthError("reconnect");
    if (response.status === 403) throw new DiagramDriveAuthError("scope");
    if (response.status === 409 || response.status === 412) throw new DiagramDriveAuthError("conflict");
    if (response.status === 429 || response.status >= 500) throw new DiagramDriveAuthError("offline");
    if (!response.ok) throw new DiagramDriveAuthError("unverified");
    if (request.maxBytes) {
      try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(await bytesOf(response, request.maxBytes)); }
      catch { throw new DiagramDriveAuthError("unverified"); }
    }
    try { return await response.json(); }
    catch { throw new DiagramDriveAuthError("unverified"); }
  }

  return Object.freeze({ scope, defaultBroker, createDiagramDriveBroker, driveRequest, DiagramDriveAuthError });
});
