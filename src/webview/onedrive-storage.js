(function initOneDriveStorage(root, factory) {
  "use strict";

  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.LedgerBoardOneDrive = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createOneDriveStorage() {
  "use strict";

  const ADAPTER_ID = "onedrive-app-folder";
  const GRAPH_ROOT = "https://graph.microsoft.com/v1.0";
  const AUTHORITY = "https://login.microsoftonline.com";
  const DEFAULT_TENANT = "common";
  const REQUIRED_SCOPE = "Files.ReadWrite.AppFolder";
  const REQUEST_SCOPES = REQUIRED_SCOPE;
  const FILE_NAMES = Object.freeze(["BOARD.md", "KANBAN-CONFIG.md", "KANBAN-HISTORY.md"]);
  const OAUTH_MESSAGE_TYPE = "ledgerboard-onedrive-oauth";
  const DEFAULT_RETRY_ATTEMPTS = 3;
  const DEFAULT_RETRY_DELAY_MS = 250;
  const UPLOAD_FRAGMENT_BYTES = 16 * 320 * 1024;
  const SNAPSHOT_READ_ATTEMPTS = 2;

  function base64Url(bytes) {
    let binary = "";
    for (const value of bytes) binary += String.fromCharCode(value);
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  }

  function randomBytes(byteLength) {
    const bytes = new Uint8Array(byteLength);
    crypto.getRandomValues(bytes);
    return bytes;
  }

  async function pkceChallenge(verifier) {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
    return base64Url(new Uint8Array(digest));
  }

  function errorWithCode(storage, message, code, options = {}) {
    if (storage?.BundleStorageError) {
      const error = new storage.BundleStorageError(message, code, options);
      if (options.notCommitted === true) error.notCommitted = true;
      if (options.status !== undefined) error.status = options.status;
      return error;
    }

    const error = new Error(message);
    error.code = code;
    error.canRetry = options.canRetry === true;
    error.recovery = options.recovery ?? null;
    if (options.notCommitted === true) error.notCommitted = true;
    if (options.status !== undefined) error.status = options.status;
    return error;
  }

  function throwIfSaveAborted(signal) {
    if (signal?.aborted) signal.throwIfAborted();
  }

  function assertPublicConfig(config, storage) {
    if (!config || typeof config !== "object") {
      throw new TypeError("OneDrive configuration must be an object.");
    }
    const clientId = typeof config.clientId === "string" ? config.clientId.trim() : "";
    const tenant = typeof config.tenant === "string" ? config.tenant.trim() : DEFAULT_TENANT;
    const authority = typeof config.authority === "string" ? config.authority.trim() : AUTHORITY;
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(clientId)) {
      throw errorWithCode(
        storage,
        "Enter a public Microsoft app client ID before connecting.",
        "configuration-error",
      );
    }
    if (!tenant || !/^[A-Za-z0-9.-]+$/.test(tenant)) {
      throw errorWithCode(
        storage,
        "The Microsoft tenant or account mode is invalid.",
        "configuration-error",
      );
    }
    if (authority !== AUTHORITY) {
      throw errorWithCode(
        storage,
        "This build supports the Microsoft identity authority only.",
        "configuration-error",
      );
    }
    return { clientId, tenant, authority };
  }

  function snapshotsMatch(storage, left, right) {
    storage.assertBundle(left, "The current OneDrive board files");
    storage.assertBundle(right, "The requested OneDrive base");
    if (FILE_NAMES.some((name) => (
      sourceFor(left, name) !== sourceFor(right, name)
      || left.revision?.files?.[name] !== right.revision?.files?.[name]
    ))) {
      return false;
    }
    return left.revision?.aggregate === right.revision?.aggregate;
  }

  function sourceFor(bundle, fileName) {
    if (fileName === FILE_NAMES[0]) return bundle.boardSource;
    if (fileName === FILE_NAMES[1]) return bundle.configSource;
    if (fileName === FILE_NAMES[2]) return bundle.historySource;
    throw new Error(`Unknown OneDrive board file: ${fileName}`);
  }

  function bundleFromSources(sources, revision) {
    return {
      boardSource: sources["BOARD.md"],
      configSource: sources["KANBAN-CONFIG.md"],
      historySource: sources["KANBAN-HISTORY.md"],
      revision,
    };
  }

  function createInitialBundle(model) {
    const config = model.createDefaultConfig(model.computerTimeZone());
    config.workspace.name = "OneDrive board";
    config.workspace.boardTitle = "OneDrive board";
    const columns = config.columns.map((column) => [
      `## ${column.name} <!-- ledgerboard-column:${column.id} -->`,
      "",
      "<!-- empty -->",
    ].join("\n")).join("\n\n---\n\n");
    return {
      boardSource: `# Kanban Board\n\n---\n\n${columns}\n`,
      configSource: model.serializeConfig("", config).replace(
        "Managed by the local Kanban page.",
        "Created in the LedgerBoard OneDrive app folder.",
      ),
      historySource: "# Kanban History\n\nAppend-only semantic event ledger for LedgerBoard.\n\n## Events\n",
    };
  }

  function redactedError(storage, message, code, options = {}) {
    return errorWithCode(storage, message, code, options);
  }

  function createPublicClientAuth({
    windowObject = typeof window !== "undefined" ? window : null,
    fetchImpl = typeof fetch === "function" ? fetch : null,
    storage = null,
    now = () => Date.now(),
    scope = REQUEST_SCOPES,
    offline = true,
    onWaiting = () => {},
    timeout = 180_000,
  } = {}) {
    if (!windowObject || typeof fetchImpl !== "function") {
      throw new TypeError("OneDrive browser authentication requires window and fetch.");
    }
    if (!["Files.ReadWrite.AppFolder", "Files.ReadWrite"].includes(scope)) {
      throw new TypeError("OneDrive authentication accepts only an explicitly reviewed diagram scope.");
    }
    let publicConfig = null;
    let accessToken = "";
    let expiresAt = 0;
    let refreshToken = "";
    let signedAt = 0;
    let refreshOperation = null;
    let interactiveOperation = null;
    let cancelAttempt = null;
    let refreshTimer = null;
    const requestScope = offline ? `${scope} offline_access` : scope;

    function redirectUri() {
      return `${windowObject.location.origin}/`;
    }

    function reset() {
      accessToken = "";
      expiresAt = 0;
      refreshToken = "";
      signedAt = 0;
      if (refreshTimer !== null) windowObject.clearTimeout?.(refreshTimer);
      refreshTimer = null;
    }

    async function exchangeCode(publicState, code, codeVerifier) {
      const body = new URLSearchParams({
        client_id: publicState.clientId,
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri(),
        code_verifier: codeVerifier,
        scope: requestScope,
      });
      return exchangeToken(publicState, body);
    }

    async function refresh() {
      if (!publicConfig || !refreshToken || signedAt + 24 * 60 * 60 * 1000 <= now()) return false;
      if (refreshOperation) return refreshOperation;
      refreshOperation = exchangeToken(publicConfig, new URLSearchParams({
        client_id: publicConfig.clientId,
        grant_type: "refresh_token",
        refresh_token: refreshToken,
        scope: requestScope,
      })).catch((error) => {
        if (["reconnect-required", "consent-denied"].includes(error.code)) refreshToken = "";
        if (error.code === "reconnect-required" || error.code === "consent-denied") return false;
        throw error;
      }).finally(() => { refreshOperation = null; });
      return refreshOperation;
    }

    async function exchangeToken(publicState, body) {
      let response;
      try {
        response = await fetchImpl(
          `${publicState.authority}/${encodeURIComponent(publicState.tenant)}/oauth2/v2.0/token`,
          {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: body.toString(),
          },
        );
      } catch {
        throw redactedError(
          storage,
          "Microsoft sign-in could not be reached. The local board remains unchanged.",
          "offline-pending",
          { canRetry: true, notCommitted: true },
        );
      }
      if (!response.ok) {
        let providerError = "";
        try {
          const result = await response.json();
          providerError = typeof result?.error === "string" ? result.error : "";
        } catch {
          providerError = "";
        }
        if (response.status === 429) {
          throw redactedError(
            storage,
            "Microsoft sign-in is temporarily rate limited. Try again after the displayed provider delay.",
            "provider-rate-limited",
            { canRetry: true },
          );
        }
        if (response.status >= 500) {
          throw redactedError(
            storage,
            "Microsoft sign-in is temporarily unavailable. No board files changed.",
            "provider-unavailable",
            { canRetry: true, notCommitted: true },
          );
        }
        if (providerError === "access_denied" || providerError === "consent_required") {
          throw redactedError(
            storage,
            "Microsoft consent was denied. OneDrive remains disconnected.",
            "consent-denied",
          );
        }
        throw redactedError(
          storage,
          "Microsoft sign-in or consent did not complete. Reconnect to continue.",
          "reconnect-required",
        );
      }
      const result = await response.json();
      if (typeof result.access_token !== "string" || !result.access_token) {
        throw redactedError(
          storage,
          "Microsoft sign-in returned no usable access token. Reconnect to continue.",
          "reconnect-required",
        );
      }
      accessToken = result.access_token;
      expiresAt = now() + ((Number(result.expires_in) || 300) * 1000);
      if (typeof result.refresh_token === "string" && result.refresh_token) {
        refreshToken = result.refresh_token;
        if (!signedAt) signedAt = now();
      }
      if (refreshTimer !== null) windowObject.clearTimeout?.(refreshTimer);
      refreshTimer = null;
      if (refreshToken && typeof windowObject.setTimeout === "function" && windowObject.document) {
        const wait = Math.max(1000, expiresAt - now() - 60_000);
        refreshTimer = windowObject.setTimeout(() => { refreshTimer = null; void refresh().catch(() => {}); }, wait);
      }
      return true;
    }

    async function interactive() {
      if (interactiveOperation) return interactiveOperation;
      if (!publicConfig) {
        throw redactedError(storage, "Configure OneDrive before connecting.", "configuration-error");
      }
      const operation = attempt().finally(() => { if (interactiveOperation === operation) interactiveOperation = null; });
      interactiveOperation = operation;
      return interactiveOperation;
    }

    async function attempt() {
      const verifier = base64Url(randomBytes(48));
      const state = base64Url(randomBytes(24));
      const popup = windowObject.document ? windowObject.open("about:blank", "ledgerboard-onedrive-auth", "popup,width=520,height=680") : null;
      if (windowObject.document && !popup) {
        throw redactedError(storage, "The OneDrive sign-in window was blocked. Allow the popup and try again.", "reconnect-required");
      }
      const challenge = await pkceChallenge(verifier);
      const authorize = new URL(
        `${publicConfig.authority}/${encodeURIComponent(publicConfig.tenant)}/oauth2/v2.0/authorize`,
      );
      authorize.search = new URLSearchParams({
        client_id: publicConfig.clientId,
        response_type: "code",
        redirect_uri: redirectUri(),
        response_mode: "query",
        scope: requestScope,
        state,
        code_challenge: challenge,
        code_challenge_method: "S256",
        prompt: "select_account",
      }).toString();

      if (windowObject.document) popup.location.href = authorize.toString();
      const opened = popup || windowObject.open(authorize.toString(), "ledgerboard-onedrive-auth", "popup,width=520,height=680");
      if (!opened) throw redactedError(storage, "The OneDrive sign-in window was blocked. Allow the popup and try again.", "reconnect-required");

      const response = await new Promise((resolve, reject) => {
        let settled = false;
        let channel = null;
        let waiting = false;
        const finish = (callback) => {
          if (settled) return;
          settled = true;
          if (timer !== null) windowObject.clearTimeout?.(timer);
          if (interval !== null) windowObject.clearInterval?.(interval);
          windowObject.removeEventListener("message", receive);
          channel?.close?.();
          cancelAttempt = null;
          callback();
        };
        const accept = (data) => {
          if (data?.type !== OAUTH_MESSAGE_TYPE || data.state !== state || (!data.code && !data.error)) return;
          finish(() => resolve(data));
        };
        const timer = timeout > 0 ? windowObject.setTimeout(() => {
          finish(() => reject(redactedError(
            storage,
            "Microsoft sign-in did not complete. No board files changed.",
            "reconnect-required",
          )));
        }, timeout) : null;
        const receive = (event) => {
          if (event.origin !== windowObject.location.origin) return;
          accept(event.data);
        };
        windowObject.addEventListener("message", receive);
        if (typeof windowObject.BroadcastChannel === "function") {
          try {
            channel = new windowObject.BroadcastChannel(OAUTH_MESSAGE_TYPE);
            channel.onmessage = (event) => accept(event.data);
          } catch { channel = null; }
        }
        cancelAttempt = () => {
          opened.close?.();
          finish(() => reject(redactedError(storage, "Microsoft sign-in was cancelled. Nothing was lost.", "consent-denied")));
        };
        const wait = () => {
          if (waiting) return;
          waiting = true;
          onWaiting({ state: "waiting", message: "Waiting for Microsoft" });
        };
        onWaiting({ state: "waiting", message: "Waiting for Microsoft" });
        const interval = typeof windowObject.setInterval === "function"
          ? windowObject.setInterval(() => {
            if (opened.closed) { wait(); return; }
            try {
              const redirected = new URL(opened.location.href);
              if (redirected.origin !== windowObject.location.origin || redirected.pathname !== "/") return;
              const params = redirected.searchParams;
              if (!params.has("code") && !params.has("error")) return;
              const data = {
                type: OAUTH_MESSAGE_TYPE,
                code: params.get("code"),
                state: params.get("state"),
                error: params.get("error"),
              };
              if (data.state === state) {
                opened.close?.();
                accept(data);
              }
            } catch {
              // The authorization origin remains cross-origin until redirect completion.
            }
          }, 200)
          : null;
      });
      if (response.error || typeof response.code !== "string" || !response.code) {
        throw redactedError(
          storage,
          "Microsoft consent was not granted. OneDrive remains disconnected.",
          "consent-denied",
        );
      }
      return exchangeCode(publicConfig, response.code, verifier);
    }

    return Object.freeze({
      configure(config) {
        publicConfig = assertPublicConfig(config, storage);
      },
      async connect(config) {
        publicConfig = assertPublicConfig(config, storage);
        accessToken = "";
        expiresAt = 0;
        await interactive();
        return true;
      },
      async accessToken({ interactive: allowInteractive = false, force = false } = {}) {
        if (!force && accessToken && expiresAt - now() > 30_000) return accessToken;
        if (allowInteractive) {
          await interactive();
          return accessToken;
        }
        if (await refresh()) return accessToken;
        throw redactedError(
          storage,
          "The OneDrive sign-in expired. Reconnect before saving.",
          "reconnect-required",
        );
      },
      async disconnect() {
        cancelAttempt?.();
        reset();
        publicConfig = null;
      },
      cancel() { cancelAttempt?.(); },
      retry() {
        cancelAttempt?.();
        interactiveOperation = null;
        return interactive();
      },
      get configured() {
        return Boolean(publicConfig);
      },
    });
  }

  function captureOAuthCallback(windowObject = typeof window !== "undefined" ? window : null) {
    if (!windowObject?.location) return false;
    const params = new URLSearchParams(windowObject.location.search);
    const code = params.get("code");
    const state = params.get("state");
    const error = params.get("error");
    if ((!code && !error) || !state) return false;
    const data = { type: OAUTH_MESSAGE_TYPE, code, state, error };
    if (windowObject.opener && typeof windowObject.BroadcastChannel !== "function") {
      try { if (windowObject.opener.location.origin !== windowObject.location.origin) return false; } catch { /* The opener may be severed. */ }
    }
    if (typeof windowObject.BroadcastChannel === "function") {
      try {
        const channel = new windowObject.BroadcastChannel(OAUTH_MESSAGE_TYPE);
        channel.postMessage(data);
        channel.close();
      } catch { /* The opener bridge remains available when channels are unavailable. */ }
    }
    try {
      if (windowObject.opener && windowObject.opener.location.origin === windowObject.location.origin) {
        windowObject.opener.postMessage(data, windowObject.location.origin);
      }
    } catch { /* COOP can sever the opener without stopping the same-origin channel. */ }
    if (windowObject.document?.body) {
      windowObject.document.body.textContent = "You can return to LedgerBoard.";
    }
    if (typeof windowObject.close === "function") windowObject.close();
    return true;
  }

  function createGraphTransport({
    auth,
    fetchImpl = typeof fetch === "function" ? fetch : null,
    graphRoot = GRAPH_ROOT,
    storage,
    sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
    retryAttempts = DEFAULT_RETRY_ATTEMPTS,
    retryDelayMs = DEFAULT_RETRY_DELAY_MS,
    uploadFragmentBytes = UPLOAD_FRAGMENT_BYTES,
  }) {
    if (!auth || typeof auth.accessToken !== "function" || typeof fetchImpl !== "function") {
      throw new TypeError("OneDrive Graph transport requires auth and fetch.");
    }
    if (!storage?.BundleStorageError || typeof sleep !== "function"
      || !Number.isInteger(retryAttempts) || retryAttempts < 1
      || !Number.isInteger(uploadFragmentBytes) || uploadFragmentBytes < 320 * 1024
      || uploadFragmentBytes % (320 * 1024) !== 0) {
      throw new TypeError("OneDrive Graph transport requires a complete storage contract and retry configuration.");
    }
    const itemIds = new Map();

    function storageError(message, code, options = {}) {
      return redactedError(storage, message, code, options);
    }

    function responseHeader(response, name) {
      if (typeof response.headers?.get === "function") {
        return response.headers.get(name);
      }
      const entry = Object.entries(response.headers ?? {})
        .find(([candidate]) => candidate.toLowerCase() === name.toLowerCase());
      return entry?.[1];
    }

    function retryAfter(response, attempt) {
      const raw = responseHeader(response, "Retry-After");
      if (raw) {
        const seconds = Number(raw);
        if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
        const date = Date.parse(raw);
        if (Number.isFinite(date)) return Math.max(0, date - Date.now());
      }
      return retryDelayMs * (2 ** attempt);
    }

    function normalizeProviderStatus(response, { upload }) {
      const status = response.status;
      if (status === 401) {
        return storageError(
          "The OneDrive sign-in expired. Reconnect before continuing; no success was recorded.",
          "reconnect-required",
          { notCommitted: true, status },
        );
      }
      if (status === 403) {
        return storageError(
          "Microsoft did not grant app-folder access. Review consent and reconnect.",
          "consent-denied",
          { notCommitted: true, status },
        );
      }
      if (status === 404) {
        return storageError(
          upload
            ? "The OneDrive upload session expired. Retry after checking the board files again."
            : "A required OneDrive item no longer exists. Reload the app folder.",
          upload ? "upload-session-expired" : "missing-provider-item",
          { canRetry: upload, notCommitted: upload, status },
        );
      }
      if (status === 409) {
        const error = new storage.ProviderEventError("provider-conflict", true);
        error.status = status;
        return error;
      }
      if (status === 412) {
        const error = new storage.ProviderEventError("revision-mismatch", true);
        error.status = status;
        return error;
      }
      if (status === 429) {
        const delay = retryAfter(response, 0);
        return storageError(
          `OneDrive is temporarily rate limited; retry after about ${Math.ceil(delay / 1000)} seconds.`,
          "provider-rate-limited",
          { canRetry: true, status },
        );
      }
      if (status >= 500) {
        return storageError(
          "OneDrive returned a temporary service error. Retry after checking all three board files.",
          "provider-unavailable",
          { canRetry: true, status },
        );
      }
      return storageError(
        "OneDrive rejected the operation. Check the OneDrive permission and the board files.",
        "provider-error",
        { status },
      );
    }

    async function graphRequest(
      path,
      {
        method = "GET",
        headers = {},
        body,
        upload = false,
        direct = false,
        redirect = "manual",
        unknownCommit = false,
        retries = upload ? 0 : retryAttempts - 1,
      } = {},
    ) {
      const url = upload || direct ? String(path) : `${graphRoot}${path}`;
      if (!url.startsWith("https://")) {
        throw new TypeError("OneDrive transport URLs must use HTTPS.");
      }
      let token = "";
      if (!upload && !direct) token = await auth.accessToken();
      const actualHeaders = { ...headers };
      if (token) actualHeaders.Authorization = `Bearer ${token}`;
      for (let attempt = 0; ; attempt += 1) {
        let response;
        try {
          response = await fetchImpl(url, {
            method,
            headers: actualHeaders,
            body,
            ...(direct ? { redirect } : {}),
          });
        } catch {
          const error = storageError(
            upload
              ? "The OneDrive upload was interrupted. Its result is being checked before any status is claimed."
              : "OneDrive could not be reached. Pending changes remain local and no success was recorded.",
            "offline-pending",
            { canRetry: true, notCommitted: !upload && !unknownCommit },
          );
          if (attempt < retries) {
            await sleep(retryDelayMs * (2 ** attempt));
            continue;
          }
          throw error;
        }
        if (response.ok || direct && (response.type === "opaqueredirect" || [301, 302, 303, 307, 308].includes(response.status))) return response;
        const error = normalizeProviderStatus(response, { upload });
        if ((response.status === 429 || response.status >= 500) && attempt < retries) {
          await sleep(retryAfter(response, attempt));
          continue;
        }
        throw error;
      }
    }

    async function listMetadata() {
      const entries = new Map();
      let path = "/me/drive/special/approot/children?$select=id,name,eTag,size,file,folder,@microsoft.graph.downloadUrl";
      while (path) {
        const response = await graphRequest(path);
        const page = await response.json();
        for (const item of Array.isArray(page.value) ? page.value : []) {
          if (!FILE_NAMES.includes(item.name)) {
            throw storageError(
              "The OneDrive app folder contains an unexpected item.",
              "provider-conflict",
              { notCommitted: true },
            );
          }
          if (typeof item.id !== "string" || !item.id || typeof item.eTag !== "string"
              || !item.eTag || item.folder) {
            throw storageError(
              `The OneDrive app folder contains an invalid ${item.name} item.`,
              "provider-conflict",
              { notCommitted: true },
            );
          }
          if (entries.has(item.name)) {
            throw storageError(
              "The OneDrive app folder contains duplicate board filenames.",
              "provider-conflict",
              { notCommitted: true },
            );
          }
          entries.set(item.name, item);
          itemIds.set(item.name, item.id);
        }
        const nextLink = page["@odata.nextLink"];
        if (typeof nextLink === "string" && nextLink) {
          if (!nextLink.startsWith(`${graphRoot}/`)) {
            throw storageError(
              "Microsoft Graph returned an unsafe continuation URL.",
              "provider-error",
              { notCommitted: true },
            );
          }
          path = nextLink.slice(graphRoot.length);
        } else {
          path = "";
        }
      }
      return entries;
    }

    function sameMetadata(left, right) {
      return FILE_NAMES.every((fileName) => {
        const leftItem = left.get(fileName);
        const rightItem = right.get(fileName);
        return leftItem?.id === rightItem?.id && leftItem?.eTag === rightItem?.eTag;
      });
    }

    function downloadUrl(raw) {
      let parsed;
      try { parsed = new URL(raw); } catch { /* The URL is checked below. */ }
      const host = parsed?.hostname.toLowerCase();
      const microsoftHost = host === "my.microsoftpersonalcontent.com" || host?.endsWith(".1drv.com") || host?.endsWith(".sharepoint.com");
      if (!parsed || parsed.protocol !== "https:" || !microsoftHost || parsed.username || parsed.password
          || (parsed.port && parsed.port !== "443")) {
        throw storageError(
          "Microsoft Graph returned an unsafe download URL.",
          "provider-error",
          { notCommitted: true },
        );
      }
      return parsed;
    }

    async function readFile(fileName, item) {
      const currentItem = item ?? (await listMetadata()).get(fileName);
      if (!currentItem || typeof currentItem.eTag !== "string" || !currentItem.eTag) {
        throw new storage.MissingBundleFileError(fileName);
      }
      const rawDownloadUrl = currentItem["@microsoft.graph.downloadUrl"];
      if (typeof rawDownloadUrl !== "string" || !rawDownloadUrl) {
        throw storageError(
          `Microsoft Graph did not return a downloadable ${fileName} URL.`,
          "provider-error",
          { notCommitted: true },
        );
      }
      let target = downloadUrl(rawDownloadUrl);
      for (let redirects = 0; ; redirects++) {
        let response = await graphRequest(target.href, { direct: true });
        if (response.type === "opaqueredirect") {
          // Fetch hides redirect headers in manual mode; let the browser follow and check the final host.
          response = await graphRequest(target.href, { direct: true, redirect: "follow" });
        }
        if (response.url) downloadUrl(response.url);
        if (response.ok) return response.text();
        const location = responseHeader(response, "Location");
        if (!location || redirects === 5) {
          throw storageError("Microsoft Graph returned an unsafe download URL.", "provider-error", { notCommitted: true });
        }
        try { target = downloadUrl(new URL(location, target).href); } catch (error) {
          if (error instanceof storage.BundleStorageError) throw error;
          throw storageError("Microsoft Graph returned an unsafe download URL.", "provider-error", { notCommitted: true });
        }
      }
    }

    async function readBundleOnce() {
      const entries = await listMetadata();
      const sources = {};
      const revisions = {};
      for (const fileName of FILE_NAMES) {
        const item = entries.get(fileName);
        if (!item) throw new storage.MissingBundleFileError(fileName);
        sources[fileName] = await readFile(fileName, item);
        revisions[fileName] = item.eTag;
      }
      const snapshot = {
        ...bundleFromSources(sources, {
          aggregate: FILE_NAMES.map((name) => revisions[name]).join("|"),
          files: revisions,
        }),
      };
      const verified = await listMetadata();
      if (!sameMetadata(entries, verified)) {
        throw new storage.ProviderEventError("revision-mismatch", true);
      }
      return snapshot;
    }

    async function readBundle() {
      let lastError;
      for (let attempt = 0; attempt < SNAPSHOT_READ_ATTEMPTS; attempt += 1) {
        itemIds.clear();
        try {
          return await readBundleOnce();
        } catch (error) {
          lastError = error;
          if (error?.code !== "revision-mismatch") throw error;
        }
      }
      throw lastError;
    }

    async function createFile(fileName, source) {
      const response = await graphRequest(
        `/me/drive/special/approot:/${encodeURIComponent(fileName)}:/content`,
        {
          method: "PUT",
          headers: {
            "Content-Type": "text/markdown; charset=utf-8",
            "If-None-Match": "*",
          },
          body: source,
          unknownCommit: true,
          retries: 0,
        },
      );
      return response.json();
    }

    function nextExpectedOffset(session) {
      const range = Array.isArray(session?.nextExpectedRanges)
        ? session.nextExpectedRanges[0]
        : "";
      const offset = Number(String(range).split("-")[0]);
      if (!Number.isInteger(offset) || offset < 0) {
        throw storageError(
          "OneDrive returned an invalid upload continuation range.",
          "provider-error",
        );
      }
      return offset;
    }

    async function uploadStatus(uploadUrl) {
      const response = await graphRequest(uploadUrl, {
        method: "GET",
        upload: true,
        retries: retryAttempts - 1,
      });
      return response.json();
    }

    async function uploadedFileCommitted(fileName, source, expectedEtag) {
      try {
        const snapshot = await readBundle();
        if (sourceFor(snapshot, fileName) === source
            && snapshot.revision.files[fileName] !== expectedEtag) {
          return snapshot;
        }
      } catch {
        return null;
      }
      return null;
    }

    async function reconcileExpiredUpload(fileName, source, expectedEtag) {
      const committed = await uploadedFileCommitted(fileName, source, expectedEtag);
      if (committed) return committed;
      throw storageError(
        "The OneDrive upload session ended before the final result could be reconciled. Compare or export before continuing.",
        "write-ambiguous",
        { canRetry: false },
      );
    }

    async function uploadBytes(uploadUrl, bytes, { fileName, source, expectedEtag }) {
      let offset = 0;
      let interrupted = 0;
      while (offset < bytes.length) {
        const end = Math.min(offset + uploadFragmentBytes, bytes.length);
        const chunk = bytes.subarray(offset, end);
        try {
          const response = await graphRequest(uploadUrl, {
            method: "PUT",
            upload: true,
            retries: 0,
            headers: {
              "Content-Length": String(chunk.length),
              "Content-Range": `bytes ${offset}-${end - 1}/${bytes.length}`,
            },
            body: chunk,
          });
          if (response.status === 200 || response.status === 201) {
            return response.json();
          }
          const status = await response.json();
          offset = nextExpectedOffset(status);
        } catch (error) {
          if (error?.code === "upload-session-expired") {
            return reconcileExpiredUpload(fileName, source, expectedEtag);
          }
          if (!["offline-pending", "provider-rate-limited", "provider-unavailable"].includes(error?.code)
              || interrupted >= retryAttempts) {
            throw error;
          }
          interrupted += 1;
          await sleep(retryDelayMs * (2 ** (interrupted - 1)));
          try {
            const status = await uploadStatus(uploadUrl);
            offset = nextExpectedOffset(status);
          } catch (statusError) {
            if (statusError?.code === "upload-session-expired") {
              return reconcileExpiredUpload(fileName, source, expectedEtag);
            }
            if (interrupted >= retryAttempts) throw statusError;
          }
        }
      }
      throw storageError(
        "OneDrive did not acknowledge the final upload fragment.",
        "write-ambiguous",
        { canRetry: false },
      );
    }

    async function replaceFile(fileName, source, revision) {
      const expectedEtag = revision?.files?.[fileName];
      if (typeof expectedEtag !== "string" || !expectedEtag) {
        throw storageError("The OneDrive save is missing a complete file revision.", "revision-mismatch");
      }
      const itemId = itemIds.get(fileName);
      if (!itemId) {
        throw new storage.MissingBundleFileError(fileName);
      }
      const sessionResponse = await graphRequest(
        `/me/drive/items/${encodeURIComponent(itemId)}/createUploadSession`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "If-Match": expectedEtag,
          },
          body: JSON.stringify({
            item: { "@microsoft.graph.conflictBehavior": "fail" },
          }),
        },
      );
      const session = await sessionResponse.json();
      if (typeof session.uploadUrl !== "string" || !session.uploadUrl) {
        throw storageError(
          "OneDrive did not return a resumable upload session.",
          "provider-error",
          { canRetry: true, notCommitted: true },
        );
      }
      try {
        const uploadUrl = new URL(session.uploadUrl);
        if (uploadUrl.protocol !== "https:") throw new Error("unsafe upload URL");
      } catch {
        throw storageError(
          "OneDrive returned an unsafe upload session URL.",
          "provider-error",
          { notCommitted: true },
        );
      }
      const bytes = new TextEncoder().encode(source);
      if (bytes.length === 0) {
        throw storageError(
          "LedgerBoard will not upload an empty board file.",
          "validation-failure",
          { notCommitted: true },
        );
      }
      await uploadBytes(session.uploadUrl, bytes, {
        fileName,
        source,
        expectedEtag,
      });
      return (await readBundle()).revision;
    }

    return Object.freeze({
      read: readBundle,
      readFile,
      list: listMetadata,
      createFile,
      replaceFile,
      reset() {
        itemIds.clear();
      },
    });
  }

  function createAdapter({
    storage,
    model,
    auth,
    graph,
    initialBundle,
    archiveBundle,
    operationPrefix = "onedrive",
  }) {
    if (!storage || !model
      || typeof auth?.connect !== "function"
      || typeof auth?.accessToken !== "function"
      || typeof auth?.disconnect !== "function"
      || typeof graph?.read !== "function"
      || typeof graph?.readFile !== "function"
      || typeof graph?.list !== "function"
      || typeof graph?.createFile !== "function"
      || typeof graph?.replaceFile !== "function") {
      throw new TypeError("OneDrive adapter requires complete storage, model, auth, and Graph dependencies.");
    }
    let operationNumber = 0;
    let stagedSave = null;
    let stagedRecovery = null;
    let creationNumber = 0;
    let creationRecovery = null;
    const descriptor = storage.createDescriptor(ADAPTER_ID, {
      directoryPersistence: false,
      externalChangeDetection: false,
      revisions: true,
      offlineQueueing: false,
      deletion: false,
      multiFileTransactions: false,
      conditionalWrite: false,
    });

    function validate(bundle) {
      return model.validateBundleSources(
        bundle.boardSource,
        bundle.configSource,
        bundle.historySource,
      );
    }

    async function read() {
      const snapshot = await graph.read();
      validate(snapshot);
      return snapshot;
    }

    function namesFormPrefix(names) {
      return names.every((fileName, index) => fileName === FILE_NAMES[index])
        && new Set(names).size === names.length;
    }

    function bundleMatches(left, right) {
      return FILE_NAMES.every((fileName) =>
        sourceFor(left, fileName) === sourceFor(right, fileName));
    }

    async function create() {
      if (!initialBundle) {
        throw redactedError(storage, "No board files are available for OneDrive creation.", "validation-failure");
      }
      validate(initialBundle);
      if (creationRecovery?.ambiguous) {
        throw redactedError(
          storage,
          "The previous app-folder creation result is ambiguous. Compare or remove the partial provider folder before reconnecting.",
          "retry-ineligible",
          { recovery: creationRecovery },
        );
      }
      if (creationRecovery && !bundleMatches(creationRecovery.expected, initialBundle)) {
        throw redactedError(
          storage,
          "The OneDrive creation retry does not match the fixed initial board files.",
          "retry-ineligible",
          { recovery: creationRecovery },
        );
      }

      const operationId = creationRecovery?.operationId
        ?? `${operationPrefix}-create-${++creationNumber}`;
      const existing = await graph.list();
      const existingNames = FILE_NAMES.filter((fileName) => existing.has(fileName));
      if (!namesFormPrefix(existingNames)) {
        throw redactedError(
          storage,
          "The OneDrive app folder contains an incomplete set of board files. No files were changed.",
          "provider-conflict",
          { notCommitted: true },
        );
      }
      if (creationRecovery
          && JSON.stringify(existingNames) !== JSON.stringify(creationRecovery.createdFiles)) {
        throw redactedError(
          storage,
          "The partial app-folder creation changed since its recovery record. Compare or clean up before retrying.",
          "retry-ineligible",
          { recovery: creationRecovery },
        );
      }
      for (const fileName of existingNames) {
        const item = existing.get(fileName);
        const source = await graph.readFile(fileName, item);
        if (source !== sourceFor(initialBundle, fileName)) {
          throw redactedError(
            storage,
            `${fileName} differs from the expected board files. Nothing was overwritten.`,
            "provider-conflict",
            { notCommitted: true },
          );
        }
      }

      const createdFiles = [...existingNames];
      const createdNow = [];
      const missing = FILE_NAMES.slice(existingNames.length);
      for (const fileName of missing) {
        try {
          await graph.createFile(fileName, sourceFor(initialBundle, fileName));
          createdFiles.push(fileName);
          createdNow.push(fileName);
        } catch {
          let ambiguous = true;
          try {
            const observed = await graph.list();
            const observedNames = FILE_NAMES.filter((name) => observed.has(name));
            ambiguous = !namesFormPrefix(observedNames)
              || JSON.stringify(observedNames) !== JSON.stringify(createdFiles);
          } catch {
            ambiguous = true;
          }
          creationRecovery = {
            kind: "incomplete-create",
            adapterId: descriptor.adapterId,
            operationId,
            expected: { ...initialBundle },
            createdFiles: [...createdFiles],
            failedFile: fileName,
            ambiguous,
          };
          const completed = createdFiles.length ? createdFiles.join(", ") : "none";
          throw redactedError(
            storage,
            ambiguous
              ? `The app-folder creation result at ${fileName} is unknown. Completed files: ${completed}. Compare before reconnecting.`
              : `The app-folder creation stopped at ${fileName}. Completed files: ${completed}. Retry the missing suffix when the connection is available.`,
            ambiguous ? "create-ambiguous" : "partial-create",
            {
              recovery: creationRecovery,
              canRetry: !ambiguous,
            },
          );
        }
      }

      const snapshot = await read();
      if (!bundleMatches(snapshot, initialBundle)) {
        throw redactedError(
          storage,
          "The created OneDrive app folder does not match the checked board files.",
          "provider-conflict",
        );
      }
      creationRecovery = null;
      return {
        created: createdNow,
        preserved: existingNames,
      };
    }

    async function stageSave(request, options = {}) {
      throwIfSaveAborted(options.signal);
      if (!request?.base) throw new TypeError("OneDrive save requires all three board files as a starting point.");
      if (stagedRecovery) {
        throw redactedError(storage, "Resolve the incomplete OneDrive save first.", "recovery-required");
      }
      const eventTimestamp = new Date().toISOString();
      const plan = model.planBundleSave({
        ...request,
        recovery: null,
        current: request.base,
        at: eventTimestamp,
      });
      validate(plan.bundle);
      const current = await read();
      throwIfSaveAborted(options.signal);
      if (!snapshotsMatch(storage, current, request.base)) {
        throw new storage.SaveConflictError(current, request.base, request.base, plan.bundle);
      }
      const stage = {
        operationId: `${operationPrefix}-${++operationNumber}`,
        base: request.base,
        current,
        next: plan.bundle,
        events: plan.events,
        changedFiles: FILE_NAMES.filter((name) =>
          sourceFor(current, name) !== sourceFor(plan.bundle, name)),
        eventTimestamp,
      };
      throwIfSaveAborted(options.signal);
      stagedSave = stage;
      return stage;
    }

    async function saveReviewed(operationId, retry = false, options = {}) {
      throwIfSaveAborted(options.signal);
      const stage = stagedSave;
      if (!stage || stage.operationId !== operationId) {
        throw redactedError(storage, "The OneDrive review is no longer available. Review the save again.", "review-expired");
      }
      if (retry && (
        !stagedRecovery
        || stagedRecovery.ambiguous
        || stagedRecovery.canRetry === false
      )) {
        throw redactedError(storage, "This OneDrive save cannot be retried safely. Compare or export first.", "retry-ineligible");
      }
      if (!retry && stagedRecovery) {
        throw redactedError(storage, "Resolve the incomplete OneDrive save before replacing the board files.", "recovery-required");
      }
      try {
        const committed = await storage.commitReviewedBundle({
          adapterId: descriptor.adapterId,
          capabilities: descriptor.capabilities,
          operationId,
          eventTimestamp: stage.eventTimestamp,
          base: stage.base,
          reviewed: stage.current,
          next: stage.next,
          events: stage.events,
          changedFiles: stage.changedFiles,
          validate,
          recovery: retry ? stagedRecovery : undefined,
          signal: options.signal,
          read,
          writeFile: (fileName, source, revision) => graph.replaceFile(fileName, source, revision),
        });
        stagedSave = null;
        stagedRecovery = null;
        return { ...committed.snapshot, events: stage.events, storage: descriptor };
      } catch (error) {
        const serialized = storage.serializeError(error);
        if (serialized.recovery?.operationId) stagedRecovery = serialized.recovery;
        throw error;
      }
    }

    return Object.freeze({
      descriptor,
      async connect(config) {
        await auth.connect(config);
        return true;
      },
      create,
      async discover() {
        await auth.accessToken();
        return [{ id: "approot", name: "OneDrive app folder" }];
      },
      async open(target) {
        if (target && target.id !== "approot") {
          throw new storage.UnsupportedStorageOperationError(descriptor.adapterId, "open target");
        }
        return read();
      },
      read,
      validate,
      async save(request) {
        const stage = await stageSave(request);
        return saveReviewed(stage.operationId);
      },
      stageSave,
      saveReviewed,
      get stagedRecovery() {
        return stagedRecovery
          ? { ...stagedRecovery }
          : undefined;
      },
      discardStagedSave() {
        stagedSave = null;
        stagedRecovery = null;
      },
      async reload() {
        return read();
      },
      async disconnect() {
        stagedSave = null;
        stagedRecovery = null;
        creationRecovery = null;
        graph.reset?.();
        await auth.disconnect();
      },
      async export() {
        const bundle = await read();
        if (typeof archiveBundle !== "function") {
          throw new storage.UnsupportedStorageOperationError(descriptor.adapterId, "export");
        }
        return {
          fileName: "ledgerboard-onedrive.zip",
          mimeType: "application/zip",
          bytes: archiveBundle(bundle),
        };
      },
    });
  }

  return Object.freeze({
    ADAPTER_ID,
    DEFAULT_TENANT,
    FILE_NAMES,
    REQUIRED_SCOPE,
    bundleSource: sourceFor,
    captureOAuthCallback,
    createAdapter,
    createGraphTransport,
    createInitialBundle,
    createPublicClientAuth,
    pkceChallenge,
    assertPublicConfig,
  });
});
