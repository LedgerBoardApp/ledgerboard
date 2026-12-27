(function initGoogleDriveStorage(root, factory) {
  "use strict";

  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.LedgerBoardGoogleDrive = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createGoogleDriveStorage() {
  "use strict";

  const ADAPTER_ID = "google-drive-appdata";
  const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.appdata";
  const DRIVE_ROOT = "https://www.googleapis.com/drive/v3";
  const DRIVE_UPLOAD_ROOT = "https://www.googleapis.com/upload/drive/v3";
  const CANONICAL_APP_ORIGIN = "https://ledgerboard.app";
  const DEFAULT_BROKER_ORIGIN = "https://api.ledgerboard.app";
  const DEFAULT_BROKER_URL = `${DEFAULT_BROKER_ORIGIN}/google-drive`;
  const OAUTH_MESSAGE_TYPE = "ledgerboard-google-drive-oauth";
  const FILE_NAMES = Object.freeze(["BOARD.md", "KANBAN-CONFIG.md", "KANBAN-HISTORY.md"]);
  const DEFAULT_RETRY_ATTEMPTS = 3;
  const DEFAULT_RETRY_DELAY_MS = 250;
  const MAX_RETRY_DELAY_MS = 30_000;

  function sourceFor(bundle, fileName) {
    if (fileName === FILE_NAMES[0]) return bundle.boardSource;
    if (fileName === FILE_NAMES[1]) return bundle.configSource;
    if (fileName === FILE_NAMES[2]) return bundle.historySource;
    throw new Error(`Unknown Google Drive bundle file: ${fileName}`);
  }

  function bundleFromSources(sources, revision) {
    return {
      boardSource: sources[FILE_NAMES[0]],
      configSource: sources[FILE_NAMES[1]],
      historySource: sources[FILE_NAMES[2]],
      revision,
    };
  }

  function createInitialBundle(model) {
    const config = model.createDefaultConfig(model.computerTimeZone());
    config.workspace.name = "Google Drive board";
    config.workspace.boardTitle = "Google Drive board";
    const columns = config.columns.map((column) => [
      `## ${column.name} <!-- ledgerboard-column:${column.id} -->`,
      "",
      "<!-- empty -->",
    ].join("\n")).join("\n\n---\n\n");
    return {
      boardSource: `# Kanban Board\n\n---\n\n${columns}\n`,
      configSource: model.serializeConfig("", config).replace(
        "Managed by the local Kanban page.",
        "Created in the LedgerBoard Google Drive app-data folder.",
      ),
      historySource: "# Kanban History\n\nAppend-only semantic event ledger for LedgerBoard.\n\n## Events\n",
    };
  }

  function errorWithCode(storage, message, code, options = {}) {
    const error = storage?.BundleStorageError
      ? new storage.BundleStorageError(message, code, options)
      : new Error(message);
    if (!storage?.BundleStorageError) {
      error.code = code;
      error.canRetry = options.canRetry === true;
      error.recovery = options.recovery ?? null;
    }
    if (options.notCommitted === true) error.notCommitted = true;
    if (options.status !== undefined) error.status = options.status;
    return error;
  }

  function throwIfSaveAborted(signal) {
    if (signal?.aborted) signal.throwIfAborted();
  }

  function assertBrokerConfig(config, storage) {
    if (!config || typeof config !== "object") {
      throw new TypeError("Google Drive broker configuration must be an object.");
    }
    if (config.brokerUrl !== undefined && typeof config.brokerUrl !== "string") {
      throw errorWithCode(
        storage,
        "Enter a valid HTTPS Google Drive broker URL.",
        "configuration-error",
      );
    }
    const raw = typeof config.brokerUrl === "string" ? config.brokerUrl.trim() : DEFAULT_BROKER_URL;
    let brokerUrl;
    try {
      brokerUrl = new URL(raw);
    } catch {
      throw errorWithCode(storage, "Enter a valid HTTPS Google Drive broker URL.", "configuration-error");
    }
    const normalizedPath = brokerUrl.pathname.replace(/\/+$/, "");
    if (brokerUrl.protocol !== "https:"
        || brokerUrl.origin !== DEFAULT_BROKER_ORIGIN
        || brokerUrl.username
        || brokerUrl.password
        || normalizedPath !== "/google-drive"
        || brokerUrl.search
        || brokerUrl.hash) {
      throw errorWithCode(
        storage,
        "This build accepts only the reviewed LedgerBoard Google Drive token broker.",
        "configuration-error",
      );
    }
    brokerUrl.pathname = normalizedPath;
    return { brokerUrl: brokerUrl.href.replace(/\/$/, "") };
  }

  function createBrokerAuth({
    fetchImpl = typeof fetch === "function" ? fetch : null,
    windowObject = typeof window !== "undefined" ? window : null,
    storage = null,
    now = () => Date.now(),
  } = {}) {
    if (typeof fetchImpl !== "function" || !windowObject) {
      throw new TypeError("Google Drive broker auth requires window and fetch.");
    }
    let broker = null;
    let sessionId = "";
    let accessToken = "";
    let expiresAt = 0;

    function clearSession() {
      sessionId = "";
      accessToken = "";
      expiresAt = 0;
    }

    async function brokerRequest(path, body) {
      let response;
      try {
        response = await fetchImpl(`${broker.brokerUrl}${path}`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Requested-With": "LedgerBoard",
          },
          credentials: "include",
          body: JSON.stringify(body),
        });
      } catch {
        throw errorWithCode(
          storage,
          "The Google Drive token broker could not be reached. Local board changes remain unchanged.",
          "offline-pending",
          { canRetry: true, notCommitted: true },
        );
      }
      if (!response.ok) {
        if (response.status === 401) {
          throw errorWithCode(
            storage,
            "Google Drive authorization expired. Reconnect before continuing.",
            "reconnect-required",
            { status: response.status },
          );
        }
        if (response.status === 403) {
          throw errorWithCode(
            storage,
            "Google consent was not granted to the LedgerBoard Drive connector.",
            "consent-denied",
            { status: response.status },
          );
        }
        if (response.status === 429 || response.status >= 500) {
          throw errorWithCode(
            storage,
            "The Google Drive token broker is temporarily unavailable. Try again after reviewing local changes.",
            "provider-unavailable",
            { canRetry: true, status: response.status },
          );
        }
        throw errorWithCode(
          storage,
          "The Google Drive token broker rejected this connection.",
          "reconnect-required",
          { status: response.status },
        );
      }
      try {
        return await response.json();
      } catch {
        throw errorWithCode(
          storage,
          "The Google Drive token broker returned an invalid response.",
          "provider-error",
        );
      }
    }

    async function beginAuthorization() {
      if (!broker) {
        throw errorWithCode(storage, "Configure the reviewed Google Drive token broker first.", "configuration-error");
      }
      if (windowObject.location.origin !== CANONICAL_APP_ORIGIN) {
        throw errorWithCode(
          storage,
          "The Google Drive connector must run from the reviewed LedgerBoard origin.",
          "configuration-error",
        );
      }
      if (sessionId) await revokeSession();
      const redirectOrigin = windowObject.location.origin;
      const challenge = await brokerRequest("/sessions", {
        scope: DRIVE_SCOPE,
        redirectOrigin,
      });
      if (typeof challenge?.sessionId === "string" && challenge.sessionId) {
        sessionId = challenge.sessionId;
      }
      try {
        if (typeof challenge.authorizationUrl !== "string"
            || typeof challenge.sessionId !== "string"
            || typeof challenge.state !== "string") {
          throw errorWithCode(
            storage,
            "The Google Drive token broker returned an incomplete authorization session.",
            "provider-error",
          );
        }
        let authorizationUrl;
        try {
          authorizationUrl = new URL(challenge.authorizationUrl);
        } catch {
          throw errorWithCode(
            storage,
            "The Google Drive broker returned an unsafe authorization URL.",
            "provider-error",
          );
        }
        if (authorizationUrl.protocol !== "https:"
            || authorizationUrl.origin !== "https://accounts.google.com") {
          throw errorWithCode(
            storage,
            "The Google Drive broker did not return a Google authorization origin.",
            "provider-error",
          );
        }
        const scopes = authorizationUrl.searchParams.getAll("scope");
        if (scopes.length !== 1 || scopes[0].trim() !== DRIVE_SCOPE) {
          throw errorWithCode(
            storage,
            "The Google Drive authorization URL must request only the reviewed app-data scope.",
            "provider-error",
          );
        }
        const popup = windowObject.open(
          authorizationUrl.toString(),
          "ledgerboard-google-drive-auth",
          "popup,width=520,height=680",
        );
        if (!popup) {
          throw errorWithCode(
            storage,
            "The Google sign-in popup was blocked. Allow it and reconnect.",
            "reconnect-required",
          );
        }

        const completion = await new Promise((resolve, reject) => {
          const brokerOrigin = new URL(broker.brokerUrl).origin;
          let settled = false;
          const finish = (callback) => {
            if (settled) return;
            settled = true;
            windowObject.clearTimeout(timeout);
            windowObject.clearInterval?.(interval);
            windowObject.removeEventListener("message", receive);
            callback();
          };
          const timeout = windowObject.setTimeout(() => finish(() => reject(errorWithCode(
            storage,
            "Google authorization did not complete. No board files changed.",
            "reconnect-required",
          ))), 180_000);
          const receive = (event) => {
            if ((event.source && event.source !== popup)
                || event.origin !== brokerOrigin
                || event.data?.type !== OAUTH_MESSAGE_TYPE
                || event.data?.state !== challenge.state
                || event.data?.sessionId !== challenge.sessionId) {
              return;
            }
            finish(() => resolve(event.data));
          };
          windowObject.addEventListener("message", receive);
          const interval = typeof windowObject.setInterval === "function"
            ? windowObject.setInterval(() => {
              if (popup.closed) {
                finish(() => reject(errorWithCode(
                  storage,
                  "The Google sign-in window was closed. Drive remains disconnected.",
                  "consent-denied",
                )));
              }
            }, 200)
            : null;
        });
        if (completion.error) {
          throw errorWithCode(
            storage,
            "Google consent was not granted. Drive remains disconnected.",
            "consent-denied",
          );
        }
        return await claimToken(sessionId);
      } catch (error) {
        try {
          await revokeSession();
        } catch {
          throw errorWithCode(
            storage,
            "Google authorization did not complete, and broker-session cleanup could not be confirmed. Retry or disconnect the connector.",
            "provider-unavailable",
            { canRetry: true },
          );
        }
        throw error;
      }
    }

    async function claimToken(id) {
      const result = await brokerRequest(`/sessions/${encodeURIComponent(id)}/token`, {});
      if (typeof result.accessToken !== "string" || !result.accessToken) {
        throw errorWithCode(
          storage,
          "The Google Drive token broker did not return a usable access token.",
          "reconnect-required",
        );
      }
      accessToken = result.accessToken;
      expiresAt = now() + ((Number(result.expiresIn) || 300) * 1000);
      return accessToken;
    }

    async function revokeSession() {
      if (sessionId) {
        await brokerRequest(`/sessions/${encodeURIComponent(sessionId)}/revoke`, {});
      }
      clearSession();
    }

    return Object.freeze({
      configure(config) {
        broker = assertBrokerConfig(config, storage);
      },
      async connect(config) {
        broker = assertBrokerConfig(config, storage);
        accessToken = "";
        expiresAt = 0;
        await beginAuthorization();
        return true;
      },
      async accessToken({ interactive = false } = {}) {
        if (accessToken && expiresAt - now() > 30_000) return accessToken;
        if (sessionId) {
          try {
            return await claimToken(sessionId);
          } catch (error) {
            if (!interactive) throw error;
          }
        }
        if (interactive) {
          await beginAuthorization();
          return accessToken;
        }
        throw errorWithCode(
          storage,
          "The Google Drive sign-in expired. Reconnect before saving.",
          "reconnect-required",
        );
      },
      revoke: revokeSession,
      async disconnect() {
        clearSession();
        broker = null;
      },
      get configured() {
        return Boolean(broker);
      },
    });
  }

  function captureOAuthCallback(windowObject = typeof window !== "undefined" ? window : null) {
    if (!windowObject?.opener) return false;
    if (windowObject.location.origin !== DEFAULT_BROKER_ORIGIN) return false;
    const params = new URLSearchParams(windowObject.location.search);
    const sessionId = params.get("sessionId");
    const state = params.get("state");
    const error = params.get("error");
    const openerOrigin = params.get("openerOrigin");
    if (!sessionId || !state || !openerOrigin) return false;
    try {
      const parsed = new URL(openerOrigin);
      if (parsed.origin !== openerOrigin || openerOrigin !== CANONICAL_APP_ORIGIN) return false;
    } catch {
      return false;
    }
    windowObject.opener.postMessage(
      { type: OAUTH_MESSAGE_TYPE, sessionId, state, error },
      openerOrigin,
    );
    windowObject.close();
    return true;
  }

  function createDriveTransport({
    auth,
    fetchImpl = typeof fetch === "function" ? fetch : null,
    storage,
    driveRoot = DRIVE_ROOT,
    uploadRoot = DRIVE_UPLOAD_ROOT,
    sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
    retryAttempts = DEFAULT_RETRY_ATTEMPTS,
    retryDelayMs = DEFAULT_RETRY_DELAY_MS,
  }) {
    if (!auth || typeof auth.accessToken !== "function" || typeof fetchImpl !== "function" || !storage?.BundleStorageError) {
      throw new TypeError("Google Drive transport requires auth, fetch, and the storage contract.");
    }
    if (!Number.isInteger(retryAttempts) || retryAttempts < 1
        || !Number.isFinite(retryDelayMs) || retryDelayMs < 0
        || typeof sleep !== "function") {
      throw new TypeError("Google Drive retry settings are invalid.");
    }

    function storageError(message, code, options = {}) {
      return errorWithCode(storage, message, code, options);
    }

    function retryAfter(response, attempt) {
      const header = typeof response.headers?.get === "function"
        ? response.headers.get("Retry-After")
        : undefined;
      if (header) {
        const seconds = Number(header);
        if (Number.isFinite(seconds) && seconds >= 0) {
          return Math.min(seconds * 1000, MAX_RETRY_DELAY_MS);
        }
        const date = Date.parse(header);
        if (Number.isFinite(date)) {
          return Math.min(Math.max(0, date - Date.now()), MAX_RETRY_DELAY_MS);
        }
      }
      return Math.min(retryDelayMs * (2 ** attempt), MAX_RETRY_DELAY_MS);
    }

    async function providerReason(response) {
      try {
        const payload = await response.json();
        const reason = payload?.error?.errors?.find(
          (entry) => typeof entry?.reason === "string",
        )?.reason;
        return typeof reason === "string" ? reason : "";
      } catch {
        return "";
      }
    }

    async function normalizeStatus(response) {
      const status = response.status;
      if (status === 401) {
        return storageError("Google Drive authorization expired. Reconnect before continuing.", "reconnect-required", { status });
      }
      if (status === 403) {
        const reason = await providerReason(response);
        if (reason === "rateLimitExceeded" || reason === "userRateLimitExceeded") {
          return storageError("Google Drive is temporarily rate limited.", "provider-rate-limited", {
            canRetry: true,
            status,
          });
        }
        if (reason === "dailyLimitExceeded" || reason === "storageQuotaExceeded") {
          return storageError(
            "Google Drive rejected the request because a provider quota was exceeded.",
            "provider-quota-exceeded",
            { canRetry: false, status },
          );
        }
        return storageError(
          "Google Drive denied the requested app-data operation. Review consent and provider policy.",
          "provider-access-denied",
          { canRetry: false, status },
        );
      }
      if (status === 404) {
        return storageError(
          "A required Google Drive app-data file is missing.",
          "missing-provider-item",
          { canRetry: false, status },
        );
      }
      if (status === 409 || status === 412) {
        const error = new storage.ProviderEventError("revision-mismatch", true);
        error.status = status;
        return error;
      }
      if (status === 429) {
        return storageError("Google Drive is temporarily rate limited.", "provider-rate-limited", {
          canRetry: true,
          status,
        });
      }
      if (status >= 500) {
        return storageError("Google Drive is temporarily unavailable.", "provider-unavailable", {
          canRetry: true,
          status,
        });
      }
      return storageError("Google Drive rejected the request. Review the connector and selected bundle.", "provider-error", { status });
    }

    async function request(url, {
      method = "GET",
      headers = {},
      body,
      retries = retryAttempts - 1,
    } = {}) {
      const token = await auth.accessToken();
      const actualHeaders = { ...headers };
      if (token) actualHeaders.Authorization = `Bearer ${token}`;
      for (let attempt = 0; ; attempt += 1) {
        let response;
        try {
          response = await fetchImpl(url, { method, headers: actualHeaders, body });
        } catch {
          const error = storageError(
            "Google Drive could not be reached. Pending changes remain local.",
            "offline-pending",
            { canRetry: true, notCommitted: true },
          );
          if (attempt < retries) {
            await sleep(retryDelayMs * (2 ** attempt));
            continue;
          }
          throw error;
        }
        if (response.ok) return response;
        const error = await normalizeStatus(response);
        if ((error.code === "provider-rate-limited" || error.code === "provider-unavailable")
            && attempt < retries) {
          await sleep(retryAfter(response, attempt));
          continue;
        }
        throw error;
      }
    }

    function itemRevision(item) {
      if (!item || typeof item.id !== "string") return "";
      const version = typeof item.version === "string" || typeof item.version === "number"
        ? String(item.version)
        : "";
      if (!version) return "";
      return `${version}:${item.headRevisionId || ""}:${item.modifiedTime || ""}`;
    }

    function assertDriveItem(item) {
      if (!item || typeof item !== "object"
          || typeof item.id !== "string"
          || !item.id
          || !FILE_NAMES.includes(item.name)
          || !itemRevision(item)) {
        throw storageError("Google Drive returned invalid app-data metadata.", "provider-error", { notCommitted: true });
      }
      return item;
    }

    async function list() {
      const entries = new Map();
      let pageToken = "";
      const pageTokens = new Set();
      do {
        const query = new URLSearchParams({
          spaces: "appDataFolder",
          q: "trashed=false",
          fields: "nextPageToken,files(id,name,version,headRevisionId,modifiedTime)",
          pageSize: "100",
        });
        if (pageToken) query.set("pageToken", pageToken);
        const response = await request(`${driveRoot}/files?${query}`);
        const page = await response.json();
        if (!Array.isArray(page?.files)) {
          throw storageError("Google Drive returned invalid app-data file metadata.", "provider-error");
        }
        for (const raw of page.files) {
          if (!FILE_NAMES.includes(raw?.name)) continue;
          const item = assertDriveItem(raw);
          if (entries.has(item.name)) {
            throw storageError("The Drive app-data folder contains duplicate bundle filenames.", "provider-conflict", {
              notCommitted: true,
            });
          }
          entries.set(item.name, item);
        }
        pageToken = typeof page?.nextPageToken === "string" ? page.nextPageToken : "";
        if (pageToken) {
          if (pageTokens.has(pageToken)) {
            throw storageError("Google Drive repeated an app-data pagination token.", "provider-error");
          }
          pageTokens.add(pageToken);
        }
      } while (pageToken);
      return entries;
    }

    async function readFile(fileName, item) {
      const current = item ?? (await list()).get(fileName);
      if (!current) throw new storage.MissingBundleFileError(fileName);
      const response = await request(`${driveRoot}/files/${encodeURIComponent(current.id)}?alt=media`);
      return response.text();
    }

    async function read() {
      const entries = await list();
      const sources = {};
      const revisions = {};
      for (const fileName of FILE_NAMES) {
        const item = entries.get(fileName);
        if (!item) throw new storage.MissingBundleFileError(fileName);
        sources[fileName] = await readFile(fileName, item);
        revisions[fileName] = itemRevision(item);
      }
      const verified = await list();
      for (const fileName of FILE_NAMES) {
        if (!verified.has(fileName)
            || itemRevision(verified.get(fileName)) !== revisions[fileName]) {
          throw new storage.ProviderEventError("revision-mismatch", true);
        }
      }
      return bundleFromSources(sources, {
        aggregate: FILE_NAMES.map((name) => revisions[name]).join("|"),
        files: revisions,
      });
    }

    function multipartBody(fileName, source) {
      const boundary = `ledgerboard-${crypto.randomUUID?.() || Date.now()}`;
      const metadata = JSON.stringify({
        name: fileName,
        parents: ["appDataFolder"],
      });
      return {
        boundary,
        body: [
          `--${boundary}`,
          "Content-Type: application/json; charset=UTF-8",
          "",
          metadata,
          `--${boundary}`,
          "Content-Type: text/markdown; charset=UTF-8",
          "",
          source,
          `--${boundary}--`,
          "",
        ].join("\r\n"),
      };
    }

    async function createFile(fileName, source) {
      const multipart = multipartBody(fileName, source);
      const response = await request(
        `${uploadRoot}/files?uploadType=multipart&fields=id,name,version,headRevisionId,modifiedTime`,
        {
          method: "POST",
          headers: {
            "Content-Type": `multipart/related; boundary=${multipart.boundary}`,
          },
          body: multipart.body,
          retries: 0,
        },
      );
      return assertDriveItem(await response.json());
    }

    async function replaceFile(fileName, source, revision) {
      const expectedRevision = revision?.files?.[fileName];
      if (!FILE_NAMES.includes(fileName) || !expectedRevision) {
        throw new storage.MissingBundleFileError(fileName);
      }
      const bytes = new TextEncoder().encode(source);
      if (bytes.length === 0) {
        throw storageError("LedgerBoard will not replace a bundle file with empty content.", "validation-failure", {
          canRetry: false,
          notCommitted: true,
        });
      }
      const currentItem = (await list()).get(fileName);
      if (!currentItem) {
        throw new storage.MissingBundleFileError(fileName);
      }
      if (itemRevision(currentItem) !== expectedRevision) {
        const error = new storage.ProviderEventError("revision-mismatch", true);
        throw error;
      }
      throw storageError(
        "Google Drive does not provide a documented conditional write for app-data files. No file was replaced.",
        "unsafe-provider-write",
        { canRetry: false, notCommitted: true },
      );
    }

    return Object.freeze({
      read,
      readFile,
      list,
      createFile,
      replaceFile,
      reset() {},
    });
  }

  function createAdapter({
    storage,
    model,
    auth,
    graph,
    initialBundle,
    archiveBundle,
    operationPrefix = "google-drive",
  }) {
    if (!storage || !model
        || typeof auth?.connect !== "function"
        || typeof auth?.accessToken !== "function"
        || typeof auth?.revoke !== "function"
        || typeof auth?.disconnect !== "function"
        || typeof graph?.read !== "function"
        || typeof graph?.list !== "function"
        || typeof graph?.readFile !== "function"
        || typeof graph?.createFile !== "function"
        || typeof graph?.replaceFile !== "function") {
      throw new TypeError("Google Drive adapter requires complete storage, model, auth, and Graph dependencies.");
    }
    let operationNumber = 0;
    let stagedSave = null;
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

    function bundleMatches(left, right) {
      return FILE_NAMES.every((fileName) => sourceFor(left, fileName) === sourceFor(right, fileName));
    }

    function namesFormPrefix(names) {
      return names.every((name, index) => name === FILE_NAMES[index]);
    }

    async function read() {
      const snapshot = await graph.read();
      validate(snapshot);
      return snapshot;
    }

    async function create() {
      if (!initialBundle) {
        throw errorWithCode(storage, "No initial bundle is available for Google Drive creation.", "validation-failure");
      }
      validate(initialBundle);
      if (creationRecovery?.ambiguous) {
        throw errorWithCode(
          storage,
          "The previous Google Drive creation result is ambiguous. Compare the app-data folder before reconnecting.",
          "retry-ineligible",
          { recovery: creationRecovery },
        );
      }
      const existing = await graph.list();
      const existingNames = FILE_NAMES.filter((name) => existing.has(name));
      if (!namesFormPrefix(existingNames)) {
        throw errorWithCode(
          storage,
          "The Google Drive app-data folder contains a non-prefix bundle state. No files were changed.",
          "provider-conflict",
          { notCommitted: true },
        );
      }
      if (creationRecovery
          && JSON.stringify(existingNames) !== JSON.stringify(creationRecovery.createdFiles)) {
        throw errorWithCode(
          storage,
          "The partial Google Drive creation changed since recovery. Compare it before retrying.",
          "retry-ineligible",
          { recovery: creationRecovery },
        );
      }
      for (const fileName of existingNames) {
        const source = await graph.readFile(fileName, existing.get(fileName));
        if (source !== sourceFor(initialBundle, fileName)) {
          throw errorWithCode(
            storage,
            `${fileName} differs from the expected initial bundle. Nothing was overwritten.`,
            "provider-conflict",
            { notCommitted: true },
          );
        }
      }
      const operationId = creationRecovery?.operationId
        ?? `${operationPrefix}-create-${++operationNumber}`;
      const createdFiles = [...existingNames];
      const createdNow = [];
      for (const fileName of FILE_NAMES.slice(existingNames.length)) {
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
          throw errorWithCode(
            storage,
            ambiguous
              ? `The Google Drive app-data creation result at ${fileName} is unknown. Compare before reconnecting.`
              : `The Google Drive creation stopped at ${fileName}. Retry the missing suffix after reviewing the exact prefix.`,
            ambiguous ? "create-ambiguous" : "partial-create",
            { recovery: creationRecovery, canRetry: !ambiguous },
          );
        }
      }
      const snapshot = await read();
      if (!bundleMatches(snapshot, initialBundle)) {
        throw errorWithCode(
          storage,
          "The created Google Drive app-data folder does not match the validated initial bundle.",
          "provider-conflict",
        );
      }
      creationRecovery = null;
      return { created: createdNow, preserved: existingNames };
    }

    async function stageSave(request, options = {}) {
      throwIfSaveAborted(options.signal);
      if (!request?.base) throw new TypeError("Google Drive save requires the complete base bundle.");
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
      if (!storageSnapshotMatches(storage, current, request.base)) {
        throw new storage.SaveConflictError(current, request.base, request.base, plan.bundle);
      }
      const review = {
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
      stagedSave = review;
      return review;
    }

    async function saveReviewed(operationId, retry = false, options = {}) {
      throwIfSaveAborted(options.signal);
      const stage = stagedSave;
      if (!stage || stage.operationId !== operationId) {
        throw errorWithCode(storage, "The Google Drive review is no longer available. Review the save again.", "review-expired");
      }
      if (retry) {
        throw errorWithCode(storage, "This Google Drive save cannot be retried safely. Compare or export first.", "retry-ineligible");
      }
      const current = await read();
      throwIfSaveAborted(options.signal);
      if (!storageSnapshotMatches(storage, current, stage.current)) {
        throw new storage.SaveConflictError(
          current,
          stage.current,
          stage.base,
          stage.next,
        );
      }
      throw errorWithCode(
        storage,
        "Google Drive does not provide a documented conditional app-data write. No Drive file was replaced; export the reviewed bundle or use safe storage.",
        "unsafe-provider-write",
        { canRetry: false, notCommitted: true },
      );
    }

    return Object.freeze({
      descriptor,
      connect(config) {
        return auth.connect(config);
      },
      create,
      async discover() {
        await auth.accessToken();
        return [{ id: "appDataFolder", name: "Google Drive app data" }];
      },
      async open(target) {
        if (target && target.id !== "appDataFolder") {
          throw new storage.UnsupportedStorageOperationError(descriptor.adapterId, "open target");
        }
        return read();
      },
      read,
      validate,
      async save() {
        throw new storage.UnsupportedStorageOperationError(descriptor.adapterId, "unreviewed save");
      },
      stageSave,
      saveReviewed,
      discardStagedSave() {
        stagedSave = null;
        creationRecovery = null;
      },
      reload: read,
      async disconnect() {
        stagedSave = null;
        creationRecovery = null;
        graph.reset?.();
        try {
          await auth.revoke();
        } finally {
          await auth.disconnect();
        }
      },
      async export() {
        const bundle = await read();
        if (typeof archiveBundle !== "function") {
          throw new storage.UnsupportedStorageOperationError(descriptor.adapterId, "export");
        }
        return {
          fileName: "ledgerboard-google-drive-bundle.zip",
          mimeType: "application/zip",
          bytes: archiveBundle(bundle),
        };
      },
    });
  }

  function storageSnapshotMatches(storage, left, right) {
    storage.assertBundle(left, "The current Google Drive bundle");
    storage.assertBundle(right, "The requested Google Drive base");
    if (left.revision?.aggregate !== right.revision?.aggregate) return false;
    return FILE_NAMES.every((fileName) =>
      sourceFor(left, fileName) === sourceFor(right, fileName)
      && left.revision?.files?.[fileName] === right.revision?.files?.[fileName]);
  }

  return Object.freeze({
    ADAPTER_ID,
    DEFAULT_BROKER_ORIGIN,
    DRIVE_SCOPE,
    FILE_NAMES,
    assertBrokerConfig,
    bundleSource: sourceFor,
    captureOAuthCallback,
    createAdapter,
    createBrokerAuth,
    createDriveTransport,
    createInitialBundle,
  });
});
