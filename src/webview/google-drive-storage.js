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
  const UPLOAD_FRAGMENT_BYTES = 5 * 1024 * 1024;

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
    const config = model.createDefaultConfig();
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
    uploadFragmentBytes = UPLOAD_FRAGMENT_BYTES,
  }) {
    if (!auth || typeof auth.accessToken !== "function" || typeof fetchImpl !== "function" || !storage?.BundleStorageError) {
      throw new TypeError("Google Drive transport requires auth, fetch, and the storage contract.");
    }
    if (!Number.isInteger(retryAttempts) || retryAttempts < 1
        || !Number.isInteger(uploadFragmentBytes) || uploadFragmentBytes < 256 * 1024
        || uploadFragmentBytes % (256 * 1024) !== 0
        || typeof sleep !== "function") {
      throw new TypeError("Google Drive retry and fragment settings are invalid.");
    }
    const itemIds = new Map();

    function storageError(message, code, options = {}) {
      return errorWithCode(storage, message, code, options);
    }

    function retryAfter(response, attempt) {
      const header = typeof response.headers?.get === "function"
        ? response.headers.get("Retry-After")
        : undefined;
      if (header) {
        const seconds = Number(header);
        if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
        const date = Date.parse(header);
        if (Number.isFinite(date)) return Math.max(0, date - Date.now());
      }
      return retryDelayMs * (2 ** attempt);
    }

    function normalizeStatus(response, { upload = false } = {}) {
      const status = response.status;
      if (status === 401) {
        return storageError("Google Drive authorization expired. Reconnect before continuing.", "reconnect-required", { status });
      }
      if (status === 403) {
        return storageError("Google denied app-data access or Drive permissions.", "consent-denied", { status });
      }
      if (status === 404) {
        return storageError(
          upload
            ? "The Drive upload session expired. Compare the complete bundle before reviewing a new save."
            : "A required Google Drive app-data file is missing.",
          upload ? "upload-session-expired" : "missing-provider-item",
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
      upload = false,
      retries = retryAttempts - 1,
    } = {}) {
      let token = "";
      if (!upload) token = await auth.accessToken();
      const actualHeaders = { ...headers };
      if (token) actualHeaders.Authorization = `Bearer ${token}`;
      for (let attempt = 0; ; attempt += 1) {
        let response;
        try {
          response = await fetchImpl(url, { method, headers: actualHeaders, body });
        } catch {
          const error = storageError(
            upload
              ? "The Google Drive upload was interrupted. Its result must be observed before continuing."
              : "Google Drive could not be reached. Pending changes remain local.",
            "offline-pending",
            { canRetry: true, notCommitted: !upload },
          );
          if (attempt < retries) {
            await sleep(retryDelayMs * (2 ** attempt));
            continue;
          }
          throw error;
        }
        if (response.ok || (upload && response.status === 308)) return response;
        const error = normalizeStatus(response, { upload });
        if ((response.status === 429 || response.status >= 500) && attempt < retries) {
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
          itemIds.set(item.name, item.id);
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
          unknownCommit: true,
          retries: 0,
        },
      );
      return assertDriveItem(await response.json());
    }

    async function uploadStatus(uploadUrl, totalBytes) {
      const response = await request(uploadUrl, {
        method: "PUT",
        upload: true,
        retries: retryAttempts - 1,
        headers: {
          "Content-Length": "0",
          "Content-Range": `bytes */${totalBytes}`,
        },
      });
      if (response.status === 308) {
        return response.headers?.get?.("Range") || response.headers?.get?.("range") || "";
      }
      return response.json();
    }

    function uploadResumeOffset(range, currentOffset, totalBytes) {
      const value = typeof range === "string" ? range.trim() : "";
      if (!value) {
        if (currentOffset === 0) return 0;
        throw storageError(
          "Google Drive returned an invalid resumable upload range.",
          "provider-error",
        );
      }
      const match = /^bytes=0-(\d+)$/i.exec(value);
      const last = match ? Number(match[1]) : Number.NaN;
      const nextOffset = last + 1;
      if (!Number.isSafeInteger(last)
          || nextOffset < currentOffset
          || nextOffset > totalBytes) {
        throw storageError(
          "Google Drive returned an invalid resumable upload range.",
          "provider-error",
        );
      }
      return nextOffset;
    }

    async function uploadBytes(uploadUrl, bytes) {
      let offset = 0;
      let stalledResponses = 0;
      const resume = (range) => {
        const nextOffset = uploadResumeOffset(range, offset, bytes.length);
        if (nextOffset === offset) {
          stalledResponses += 1;
          if (stalledResponses >= retryAttempts) {
            throw storageError(
              "Google Drive did not acknowledge resumable upload progress.",
              "provider-unavailable",
              { canRetry: true, notCommitted: true },
            );
          }
          return;
        }
        offset = nextOffset;
        stalledResponses = 0;
      };
      while (offset < bytes.length) {
        const end = Math.min(offset + uploadFragmentBytes, bytes.length);
        const chunk = bytes.subarray(offset, end);
        try {
          const response = await request(uploadUrl, {
            method: "PUT",
            upload: true,
            retries: 0,
            headers: {
              "Content-Length": String(chunk.length),
              "Content-Range": `bytes ${offset}-${end - 1}/${bytes.length}`,
            },
            body: chunk,
          });
          if (response.status === 200 || response.status === 201) return response.json();
          const range = response.headers?.get?.("Range") || response.headers?.get?.("range") || "";
          resume(range);
        } catch (error) {
          if (!["offline-pending", "provider-rate-limited", "provider-unavailable"].includes(error?.code)) {
            throw error;
          }
          const status = await uploadStatus(uploadUrl, bytes.length);
          if (typeof status === "string") {
            resume(status);
            continue;
          }
          return status;
        }
      }
      throw storageError("Google Drive did not acknowledge the final upload fragment.", "write-ambiguous", {
        canRetry: false,
      });
    }

    async function replaceFile(fileName, source, revision) {
      const itemId = itemIds.get(fileName);
      if (!itemId || !revision?.files?.[fileName]) {
        throw new storage.MissingBundleFileError(fileName);
      }
      const sessionResponse = await request(
        `${uploadRoot}/files/${encodeURIComponent(itemId)}?uploadType=resumable&fields=id,name,version,headRevisionId,modifiedTime`,
        {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json; charset=UTF-8",
            "X-Upload-Content-Type": "text/markdown; charset=UTF-8",
          },
          body: "{}",
          retries: retryAttempts - 1,
        },
      );
      const uploadUrl = sessionResponse.headers?.get?.("Location") || sessionResponse.headers?.get?.("location");
      if (!uploadUrl) {
        throw storageError("Google Drive did not return a resumable upload location.", "provider-error", {
          canRetry: true,
          notCommitted: true,
        });
      }
      let parsed;
      try {
        parsed = new URL(uploadUrl);
      } catch {
        parsed = null;
      }
      if (!parsed || parsed.protocol !== "https:" || parsed.origin !== "https://www.googleapis.com") {
        throw storageError("Google Drive returned an unsafe upload location.", "provider-error", {
          notCommitted: true,
        });
      }
      const bytes = new TextEncoder().encode(source);
      if (bytes.length === 0) {
        throw storageError("LedgerBoard will not upload an empty bundle file.", "validation-failure", {
          notCommitted: true,
        });
      }
      await uploadBytes(uploadUrl, bytes);
      const snapshot = await read();
      if (sourceFor(snapshot, fileName) !== source) {
        throw storageError(
          `Google Drive did not persist the reviewed ${fileName} content.`,
          "write-ambiguous",
          { canRetry: false },
        );
      }
      return snapshot.revision;
    }

    return Object.freeze({
      read,
      readFile,
      list,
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
    let stagedRecovery = null;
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

    async function stageSave(request) {
      if (!request?.base) throw new TypeError("Google Drive save requires the complete base bundle.");
      if (stagedRecovery) {
        throw errorWithCode(storage, "Resolve the incomplete Google Drive save first.", "recovery-required");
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
      stagedSave = review;
      return review;
    }

    async function saveReviewed(operationId, retry = false) {
      const stage = stagedSave;
      if (!stage || stage.operationId !== operationId) {
        throw errorWithCode(storage, "The Google Drive review is no longer available. Review the save again.", "review-expired");
      }
      if (retry && (!stagedRecovery || stagedRecovery.ambiguous)) {
        throw errorWithCode(storage, "This Google Drive save cannot be retried safely. Compare or export first.", "retry-ineligible");
      }
      if (!retry && stagedRecovery) {
        throw errorWithCode(storage, "Resolve the incomplete Google Drive save before replacing the bundle.", "recovery-required");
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
        stagedRecovery = null;
        creationRecovery = null;
      },
      reload: read,
      async disconnect() {
        stagedSave = null;
        stagedRecovery = null;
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
