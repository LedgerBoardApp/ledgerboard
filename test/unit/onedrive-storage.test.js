'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const model = require('../../src/webview/board-model.js');
const storage = require('../../src/webview/storage-contract.js');
const oneDrive = require('../../src/webview/onedrive-storage.js');
const {
  CURRENT_CONFIG,
  EMPTY_BOARD,
  HISTORY,
  boardWith,
  card,
} = require('../fixtures/board-fixtures.js');

function responseHeaders(values = {}) {
  return {
    get(name) {
      return values[name] ?? values[name.toLowerCase()] ?? null;
    },
  };
}

function jsonResponse(value, { status = 200, headers = {} } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: responseHeaders(headers),
    json: async () => value,
    text: async () => JSON.stringify(value),
  };
}

function textResponse(value, { status = 200, headers = {} } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: responseHeaders(headers),
    json: async () => JSON.parse(value),
    text: async () => value,
  };
}

function graphItem(name, eTag) {
  return {
    id: `${name}-id`,
    name,
    eTag,
    '@microsoft.graph.downloadUrl':
      `https://tenant.files.1drv.com/LedgerBoard/${encodeURIComponent(name)}`,
  };
}

function oauthWindow({ document = false, onOpen = () => {} } = {}) {
  const origin = 'https://ledgerboard.example';
  const listeners = new Map();
  const timers = new Map();
  let timer = 0;
  let attempts = 0;
  let href = '';
  const popup = {
    closed: false,
    close() { this.closed = true; },
    location: {
      get href() { return href; },
      set href(value) {
        href = value;
        if (URL.canParse(value) && new URL(value).hostname === 'login.microsoftonline.com') {
          const state = new URL(value).searchParams.get('state');
          globalThis.queueMicrotask(() => onOpen(state, popup, attempts));
        }
      },
    },
  };
  const windowObject = {
    location: { origin, pathname: '/about/' },
    ...(document ? { document: {} } : {}),
    setTimeout(callback, delay) {
      const id = ++timer;
      timers.set(id, { callback: () => { timers.delete(id); callback(); }, delay });
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
    addEventListener: (name, listener) => listeners.set(name, listener),
    removeEventListener: (name, listener) => { if (listeners.get(name) === listener) listeners.delete(name); },
    open(url) {
      attempts++;
      if (url !== 'about:blank') popup.location.href = String(url);
      return popup;
    },
  };
  const answer = (state, data = {}) => listeners.get('message')?.({
    origin, data: { type: 'ledgerboard-onedrive-oauth', state, ...data },
  });
  return { windowObject, popup, listeners, timers, answer };
}

function graphDownloadName(value) {
  const encodedName = new URL(String(value)).pathname.split('/').at(-1);
  return oneDrive.FILE_NAMES.find((name) => encodeURIComponent(name) === encodedName);
}

function isOneDriveDownloadUrl(value) {
  try {
    const parsed = new URL(String(value));
    const hostname = parsed.hostname.toLowerCase();
    return parsed.protocol === 'https:' && (
      hostname === 'files.1drv.com'
      || hostname.endsWith('.files.1drv.com')
      || hostname.endsWith('.sharepoint.com')
      || hostname === 'my.microsoftpersonalcontent.com'
    );
  } catch {
    return false;
  }
}

function initialBundle() {
  return {
    boardSource: EMPTY_BOARD,
    configSource: CURRENT_CONFIG,
    historySource: HISTORY,
  };
}

function snapshot(revisions = {
  'BOARD.md': 'board-1',
  'KANBAN-CONFIG.md': 'config-1',
  'KANBAN-HISTORY.md': 'history-1',
}) {
  return {
    ...initialBundle(),
    revision: {
      aggregate: oneDrive.FILE_NAMES.map((name) => revisions[name]).join('|'),
      files: { ...revisions },
    },
  };
}

function fakeAdapter(overrides = {}) {
  let stored = overrides.snapshot ?? snapshot();
  const calls = {
    creates: [],
    replacements: [],
    disconnects: 0,
    resets: 0,
  };
  const graph = {
    read: async () => structuredClone(stored),
    readFile: async (name) => storage.bundleSource(stored, name),
    list: async () => new Map([
      ...oneDrive.FILE_NAMES.map((name) => [name, { id: `${name}-id`, name, eTag: stored.revision.files[name] }]),
    ]),
    createFile: async (name, source) => {
      calls.creates.push({ name, source });
      return { id: `${name}-id`, name };
    },
    replaceFile: async (name, source, revision) => {
      calls.replacements.push({ name, source, revision: structuredClone(revision) });
      const field = storage.bundleSource(stored, name);
      assert.notEqual(field, undefined);
      if (name === 'BOARD.md') stored.boardSource = source;
      if (name === 'KANBAN-CONFIG.md') stored.configSource = source;
      if (name === 'KANBAN-HISTORY.md') stored.historySource = source;
      stored.revision.files[name] += '-next';
      stored.revision.aggregate = oneDrive.FILE_NAMES.map((item) => stored.revision.files[item]).join('|');
      return structuredClone(stored.revision);
    },
    reset: () => { calls.resets += 1; },
    ...overrides.graph,
  };
  const auth = {
    connect: async () => true,
    accessToken: async () => 'in-memory-test-token',
    disconnect: async () => { calls.disconnects += 1; },
    ...overrides.auth,
  };
  const adapter = oneDrive.createAdapter({
    storage,
    model,
    auth,
    graph,
    initialBundle: Object.hasOwn(overrides, 'initialBundle')
      ? overrides.initialBundle
      : initialBundle(),
    archiveBundle: overrides.archiveBundle,
    operationPrefix: 'test-onedrive',
  });
  return {
    adapter,
    calls,
    auth,
    graph,
    stored: () => stored,
    replace: (next) => { stored = next; },
  };
}

function saveRequest(base) {
  return {
    base,
    nextBoardSource: boardWith(card({
      id: 'AO-001',
      title: 'Persist through OneDrive',
    })),
    nextConfigSource: base.configSource,
    saveBoard: true,
    saveConfig: false,
  };
}

test('advertises truthful OneDrive capabilities and scope', () => {
  const { adapter } = fakeAdapter();

  assert.equal(adapter.descriptor.adapterId, oneDrive.ADAPTER_ID);
  assert.deepEqual(adapter.descriptor.capabilities, {
    directoryPersistence: false,
    externalChangeDetection: false,
    revisions: true,
    offlineQueueing: false,
    deletion: false,
    multiFileTransactions: false,
    conditionalWrite: false,
  });
  assert.equal(oneDrive.REQUIRED_SCOPE, 'Files.ReadWrite.AppFolder');
  assert.doesNotThrow(() => JSON.parse(JSON.stringify(adapter.descriptor)));
  assert.doesNotMatch(JSON.stringify(adapter.descriptor), /token|account|clientId/i);
});

test('diagram authentication allows only the separate app-folder or own-drive scope', () => {
  const windowObject = {};
  const fetchImpl = async () => assert.fail('Configuring authentication must not contact Microsoft.');
  assert.doesNotThrow(() => oneDrive.createPublicClientAuth({ windowObject, fetchImpl, scope: 'Files.ReadWrite' }));
  assert.throws(() => oneDrive.createPublicClientAuth({ windowObject, fetchImpl, scope: 'Files.ReadWrite.All' }),
    /explicitly reviewed diagram scope/);
});

test('does not stage a cancelled OneDrive review', async () => {
  let reads = 0;
  const fixture = fakeAdapter({
    graph: {
      read: async () => {
        reads += 1;
        return snapshot();
      },
    },
  });
  const controller = new globalThis.AbortController();
  controller.abort();

  await assert.rejects(
    fixture.adapter.stageSave(saveRequest(fixture.stored()), { signal: controller.signal }),
    (error) => error.name === 'AbortError',
  );
  assert.equal(reads, 0);
});

test('resumes an exact app-folder prefix without rewriting the existing file', async () => {
  const writes = [];
  const graph = {
    list: async () => new Map([
      ['BOARD.md', { id: 'board-id', name: 'BOARD.md', eTag: 'board-1' }],
    ]),
    createFile: async (fileName, source) => {
      writes.push({ fileName, source });
    },
  };
  const fixture = fakeAdapter({ graph });
  const result = await fixture.adapter.create();

  assert.deepEqual(result, {
    created: ['KANBAN-CONFIG.md', 'KANBAN-HISTORY.md'],
    preserved: ['BOARD.md'],
  });
  assert.deepEqual(writes.map((item) => item.fileName), [
    'KANBAN-CONFIG.md',
    'KANBAN-HISTORY.md',
  ]);
});

test('creates the complete bundle only when the app folder is empty', async () => {
  const writes = [];
  const graph = {
    list: async () => new Map(),
    createFile: async (fileName, source) => {
      writes.push({ fileName, source });
    },
  };
  const fixture = fakeAdapter({ graph });
  const result = await fixture.adapter.create();

  assert.deepEqual(result, {
    created: [...oneDrive.FILE_NAMES],
    preserved: [],
  });
  assert.deepEqual(writes.map((item) => item.fileName), oneDrive.FILE_NAMES);
  model.validateBundleSources(
    writes[0].source,
    writes[1].source,
    writes[2].source,
  );
});

test('resumes each unacknowledged creation failure from the exact completed prefix', async () => {
  for (const failedIndex of [0, 1, 2]) {
    const present = new Set();
    const attempts = [];
    let rejectNextFailure = true;
    const failedFile = oneDrive.FILE_NAMES[failedIndex];
    const graph = {
      list: async () => new Map([...present].map((name) => [
        name,
        { id: `${name}-id`, name, eTag: `${name}-etag` },
      ])),
      createFile: async (name) => {
        attempts.push(name);
        if (name === failedFile && rejectNextFailure) {
          rejectNextFailure = false;
          throw new Error('simulated unavailable response');
        }
        present.add(name);
      },
      read: async () => snapshot(),
    };
    const fixture = fakeAdapter({ graph });
    let recovery;
    await assert.rejects(
      fixture.adapter.create(),
      (error) => {
        assert.equal(error.code, 'partial-create');
        assert.equal(error.canRetry, true);
        assert.equal(error.recovery.kind, 'incomplete-create');
        assert.equal(error.recovery.failedFile, failedFile);
        assert.equal(error.recovery.ambiguous, false);
        assert.deepEqual(error.recovery.createdFiles, oneDrive.FILE_NAMES.slice(0, failedIndex));
        recovery = error.recovery;
        return true;
      },
    );
    const result = await fixture.adapter.create();
    assert.equal(
      attempts.filter((name) => name === failedFile).length,
      2,
      `${failedFile} should be retried once`,
    );
    assert.deepEqual(
      attempts.filter((name) => oneDrive.FILE_NAMES.indexOf(name) < failedIndex),
      oneDrive.FILE_NAMES.slice(0, failedIndex),
      'a confirmed prefix must not be created twice',
    );
    assert.deepEqual([...present], oneDrive.FILE_NAMES);
    assert.deepEqual(result.created, oneDrive.FILE_NAMES.slice(failedIndex));
    assert.equal(result.preserved.length, failedIndex);
    assert.equal(recovery.operationId.length > 0, true);
  }
});

test('keeps a lost creation acknowledgement ambiguous and retry-ineligible', async () => {
  const present = new Set();
  let creates = 0;
  const fixture = fakeAdapter({
    graph: {
      list: async () => new Map([...present].map((name) => [
        name,
        { id: `${name}-id`, name, eTag: `${name}-etag` },
      ])),
      createFile: async (name) => {
        creates += 1;
        present.add(name);
        throw new Error('response lost after create');
      },
      read: async () => snapshot(),
    },
  });

  await assert.rejects(
    fixture.adapter.create(),
    (error) => {
      assert.equal(error.code, 'create-ambiguous');
      assert.equal(error.canRetry, false);
      assert.equal(error.recovery.ambiguous, true);
      assert.deepEqual(error.recovery.createdFiles, []);
      return true;
    },
  );
  await assert.rejects(
    fixture.adapter.create(),
    (error) => error.code === 'retry-ineligible'
      && error.recovery.ambiguous === true,
  );
  assert.equal(creates, 1);
});

test('rejects mismatched and non-prefix app-folder content without writes', async () => {
  for (const [existing, readSource, failureCode] of [
    [
      new Map([['BOARD.md', { id: 'board-id', name: 'BOARD.md', eTag: 'board-1' }]]),
      'externally changed board',
      'provider-conflict',
    ],
    [
      new Map([['KANBAN-HISTORY.md', {
        id: 'history-id',
        name: 'KANBAN-HISTORY.md',
        eTag: 'history-1',
      }]]),
      initialBundle().historySource,
      'provider-conflict',
    ],
  ]) {
    let writes = 0;
    const fixture = fakeAdapter({
      graph: {
        list: async () => existing,
        readFile: async () => readSource,
        createFile: async () => { writes += 1; },
      },
    });
    await assert.rejects(
      fixture.adapter.create(),
      (error) => error.code === failureCode,
    );
    assert.equal(writes, 0);
  }
});

test('stages and saves a complete reviewed bundle with stable eTags', async () => {
  const fixture = fakeAdapter();
  await fixture.adapter.connect({ clientId: '11111111-2222-3333-4444-555555555555', tenant: 'common' });
  const stage = await fixture.adapter.stageSave(saveRequest(snapshot()));

  assert.deepEqual(stage.changedFiles, ['BOARD.md', 'KANBAN-HISTORY.md']);
  assert.equal(stage.eventTimestamp.length > 0, true);
  const result = await fixture.adapter.saveReviewed(stage.operationId);

  assert.deepEqual(fixture.calls.replacements.map((write) => write.name), stage.changedFiles);
  assert.equal(fixture.calls.replacements[0].revision.files['BOARD.md'], 'board-1');
  assert.equal(fixture.stored().revision.files['BOARD.md'], 'board-1-next');
  assert.equal(result.events.length, 1);
  assert.equal(result.events[0].event, 'created');
  assert.equal(result.events[0].card, 'AO-001');
  assert.equal(result.events[0].at, stage.eventTimestamp);
});

test('blocks stale OneDrive eTags before any write', async () => {
  const base = snapshot();
  const current = structuredClone(base);
  current.revision.files['BOARD.md'] = 'board-external';
  current.revision.aggregate = oneDrive.FILE_NAMES.map((name) => current.revision.files[name]).join('|');
  const fixture = fakeAdapter({ snapshot: current });
  const request = saveRequest(base);

  await assert.rejects(
    fixture.adapter.save(request),
    (error) => {
      assert.equal(error.code, 'stale-conflict');
      assert.deepEqual(error.changedFiles, ['BOARD.md']);
      assert.equal(fixture.calls.replacements.length, 0);
      return true;
    },
  );
});

test('maps Graph 412 and transport failures into normalized recoverable errors', async () => {
  const storageContext = structuredClone(storage.createCapabilities({
    revisions: true,
    conditionalWrite: true,
  }));
  assert.equal(storageContext.conditionalWrite, true);

  const response = {
    ok: false,
    status: 412,
    headers: responseHeaders(),
  };
  const auth = { accessToken: async () => 'private-test-token' };
  const graph = oneDrive.createGraphTransport({
    auth,
    storage,
    fetchImpl: async () => response,
  });

  await assert.rejects(
    graph.read(),
    (error) => {
      assert.equal(error.code, 'revision-mismatch');
      assert.doesNotMatch(JSON.stringify(storage.serializeError(error)), /private-test-token|account/i);
      return true;
    },
  );
});

test('resumes an interrupted Graph upload and keeps the reviewed eTag and auth boundary', async () => {
  const stored = snapshot();
  let wrote = false;
  let uploadAttempts = 0;
  let statusReads = 0;
  const requests = [];
  const delays = [];
  const fetchImpl = async (url, options = {}) => {
    requests.push({ url: String(url), options });
    if (String(url).includes('/createUploadSession')) {
      return jsonResponse({ uploadUrl: 'https://upload.example.test/session' });
    }
    if (String(url) === 'https://upload.example.test/session') {
      if (options.method === 'GET') {
        statusReads += 1;
        return jsonResponse({ nextExpectedRanges: ['0-'] });
      }
      uploadAttempts += 1;
      if (uploadAttempts === 1) throw new Error('simulated connection interruption');
      wrote = true;
      stored.revision.files['BOARD.md'] = 'board-2';
      stored.revision.aggregate = oneDrive.FILE_NAMES.map((name) => stored.revision.files[name]).join('|');
      return jsonResponse({ id: 'board-id', eTag: 'board-2' });
    }
    if (String(url).includes('/children')) {
      return jsonResponse({
        value: oneDrive.FILE_NAMES.map((name) =>
          graphItem(name, stored.revision.files[name])),
      });
    }
    if (isOneDriveDownloadUrl(url)) {
      const name = graphDownloadName(url);
      return textResponse(storage.bundleSource(stored, name));
    }
    throw new Error(`Unexpected request: ${url}`);
  };
  const graph = oneDrive.createGraphTransport({
    auth: { accessToken: async () => 'private-access-token' },
    storage,
    fetchImpl,
    sleep: async (milliseconds) => { delays.push(milliseconds); },
    retryAttempts: 2,
  });

  const base = await graph.read();
  const revision = await graph.replaceFile(
    'BOARD.md',
    `${base.boardSource}\n`,
    base.revision,
  );
  const sessionRequest = requests.find((request) => request.url.includes('/createUploadSession'));
  const uploadRequest = requests.find((request) => request.url === 'https://upload.example.test/session');

  assert.equal(sessionRequest.options.headers['If-Match'], 'board-1');
  assert.equal(sessionRequest.options.headers.Authorization, 'Bearer private-access-token');
  assert.equal(requests.find((request) => request.url === uploadRequest.url
    && request.options.method === 'GET').options.headers.Authorization, undefined);
  assert.equal(uploadRequest.options.headers.Authorization, undefined);
  assert.equal(uploadAttempts, 2);
  assert.equal(statusReads, 1);
  assert.deepEqual(delays, [250]);
  assert.equal(wrote, true);
  assert.equal(revision.files['BOARD.md'], 'board-2');
});

test('classifies OneDrive downloads by an allowed host boundary', () => {
  assert.equal(
    isOneDriveDownloadUrl('https://tenant.files.1drv.com/LedgerBoard/BOARD.md'),
    true,
  );
  assert.equal(isOneDriveDownloadUrl('https://my.microsoftpersonalcontent.com/BOARD.md'), true);
  assert.equal(
    isOneDriveDownloadUrl('https://evil.example/.files.1drv.com/BOARD.md'),
    false,
  );
});

test('export keeps the complete bundle in a local archive and disconnect clears auth ownership', async () => {
  const bytes = new Uint8Array([1, 2, 3]);
  let archived;
  const fixture = fakeAdapter({
    archiveBundle: (bundle) => {
      archived = structuredClone(bundle);
      return bytes;
    },
  });

  const exported = await fixture.adapter.export();
  assert.equal(exported.mimeType, 'application/zip');
  assert.deepEqual(exported.bytes, bytes);
  assert.equal(exported.fileName, 'ledgerboard-onedrive.zip');
  assert.deepEqual(archived, fixture.stored());

  await fixture.adapter.disconnect();
  assert.equal(fixture.calls.disconnects, 1);
  assert.equal(fixture.calls.resets, 1);
  assert.doesNotMatch(JSON.stringify(exported), /token|refresh|accountId|email/i);
});

test('requires a complete adapter seam without retaining provider state', () => {
  let thrown;
  oneDrive.createPublicClientAuth({
    windowObject: {
      location: { origin: 'https://ledgerboard.app', pathname: '/' },
      setTimeout,
      clearTimeout,
    },
    fetchImpl: async () => assert.fail('No sign-in request expected'),
  });
  assert.doesNotThrow(() => {
    try {
      oneDrive.createAdapter({
        storage,
        model,
        auth: {},
        graph: {},
        initialBundle: initialBundle(),
      });
    } catch (error) {
      thrown = error;
    }
  });
  assert.match(thrown.message, /OneDrive adapter requires/);
});

test('rejects unsafe public OneDrive configuration before retaining it', () => {
  const fixture = fakeAdapter();
  assert.throws(
    () => oneDrive.assertPublicConfig({ clientId: 'not valid!' }),
    /public Microsoft app client ID/,
  );
  assert.doesNotThrow(() => oneDrive.assertPublicConfig({
    clientId: '11111111-2222-3333-4444-555555555555',
    tenant: 'common',
  }));
  assert.equal(fixture.calls.replacements.length, 0);
});

test('uses authorization code plus PKCE, a root redirect, and in-memory refresh for 24 hours', async () => {
  const listeners = new Map();
  let authorizeUrl = '';
  let now = 1_000;
  const tokenRequests = [];
  const windowObject = {
    location: { origin: 'https://ledgerboard.example', pathname: '/about/' },
    setTimeout,
    clearTimeout,
    addEventListener: (name, listener) => listeners.set(name, listener),
    removeEventListener: (name, listener) => {
      if (listeners.get(name) === listener) listeners.delete(name);
    },
    open(url) {
      authorizeUrl = String(url);
      globalThis.queueMicrotask(() => listeners.get('message')?.({
        origin: this.location.origin,
        data: {
          type: 'ledgerboard-onedrive-oauth',
          state: new URL(authorizeUrl).searchParams.get('state'),
          code: 'test-authorization-code',
        },
      }));
      return { closed: false, close() {} };
    },
  };
  const auth = oneDrive.createPublicClientAuth({
    storage,
    windowObject,
    now: () => now,
    fetchImpl: async (url, options) => {
      tokenRequests.push({ url: String(url), options });
      const grant = new URLSearchParams(options.body).get('grant_type');
      return jsonResponse({
        access_token: grant === 'refresh_token' ? 'refreshed-token' : 'private-access-token',
        expires_in: 120,
        refresh_token: 'memory-only-refresh-token',
      });
    },
  });

  await auth.connect({
    clientId: '11111111-2222-3333-4444-555555555555',
    tenant: 'tenant-example.onmicrosoft.com',
  });
  const authorize = new URL(authorizeUrl);
  assert.equal(
    authorize.pathname,
    '/tenant-example.onmicrosoft.com/oauth2/v2.0/authorize',
  );
  assert.equal(authorize.searchParams.get('response_type'), 'code');
  assert.equal(authorize.searchParams.get('code_challenge_method'), 'S256');
  assert.ok(authorize.searchParams.get('code_challenge'));
  assert.equal(authorize.searchParams.get('scope'), `${oneDrive.REQUIRED_SCOPE} offline_access`);
  assert.equal(authorize.searchParams.get('redirect_uri'), 'https://ledgerboard.example/');
  const tokenBody = new URLSearchParams(tokenRequests[0].options.body);
  assert.equal(tokenBody.get('grant_type'), 'authorization_code');
  assert.ok(tokenBody.get('code_verifier'));
  assert.equal(tokenBody.get('client_secret'), null);
  assert.equal(tokenBody.get('scope'), `${oneDrive.REQUIRED_SCOPE} offline_access`);
  assert.equal(tokenBody.get('redirect_uri'), 'https://ledgerboard.example/');
  assert.equal(await auth.accessToken(), 'private-access-token');

  now += 91_000;
  assert.equal(await auth.accessToken(), 'refreshed-token');
  assert.equal(new URLSearchParams(tokenRequests[1].options.body).get('grant_type'), 'refresh_token');
  assert.equal(new URLSearchParams(tokenRequests[1].options.body).get('refresh_token'), 'memory-only-refresh-token');
  assert.equal(await auth.accessToken({ force: true }), 'refreshed-token');
  assert.equal(new URLSearchParams(tokenRequests[2].options.body).get('grant_type'), 'refresh_token');
  now += 24 * 60 * 60 * 1000;
  await assert.rejects(
    auth.accessToken(),
    (error) => error.code === 'reconnect-required',
  );
  await auth.disconnect();
  assert.equal(auth.configured, false);
  assert.doesNotMatch(JSON.stringify(auth), /private-access-token|refreshed-token|refresh_token|555555555555/);
});

test('background renewal keeps temporary failures retryable and shares an active refresh', async () => {
  const fixture = oauthWindow({ document: true, onOpen: (state) => fixture.answer(state, { code: 'initial-code' }) });
  let refreshCalls = 0;
  let finishRefresh;
  const auth = oneDrive.createPublicClientAuth({
    storage, windowObject: fixture.windowObject, now: () => 1_000,
    fetchImpl: async (url, options) => {
      const body = new URLSearchParams(options.body);
      if (body.get('grant_type') === 'authorization_code') {
        return jsonResponse({ access_token: 'initial-token', refresh_token: 'refresh-token', expires_in: 120 });
      }
      refreshCalls++;
      if (refreshCalls === 1) return jsonResponse({}, { status: 503 });
      if (refreshCalls === 2) {
        return new Promise((resolve) => { finishRefresh = resolve; });
      }
      return jsonResponse({ error: 'invalid_grant' }, { status: 400 });
    },
  });
  await auth.connect({ clientId: '11111111-2222-3333-4444-555555555555' });
  const scheduled = [...fixture.timers.values()].find((timer) => timer.delay === 60_000);
  assert.ok(scheduled);
  scheduled.callback();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(refreshCalls, 1);

  const first = auth.accessToken({ force: true });
  const second = auth.accessToken({ force: true });
  assert.equal(refreshCalls, 2);
  finishRefresh(jsonResponse({ access_token: 'renewed-token', expires_in: 120 }));
  assert.deepEqual(await Promise.all([first, second]), ['renewed-token', 'renewed-token']);
  assert.equal(refreshCalls, 2);
  await assert.rejects(auth.accessToken({ force: true }), (error) => error.code === 'reconnect-required');
  await assert.rejects(auth.accessToken({ force: true }), (error) => error.code === 'reconnect-required');
  assert.equal(refreshCalls, 3);
  assert.equal(fixture.timers.size, 1);
  await auth.disconnect();
  assert.equal(fixture.timers.size, 0);
});

test('a browser-blocked sign-in can retry and concurrent connects share one popup', async () => {
  const fixture = oauthWindow({ document: true, onOpen: (state) => fixture.answer(state, { code: 'retry-code' }) });
  const open = fixture.windowObject.open;
  fixture.windowObject.open = () => null;
  let exchanges = 0;
  const auth = oneDrive.createPublicClientAuth({
    storage, windowObject: fixture.windowObject,
    fetchImpl: async () => {
      exchanges++;
      return jsonResponse({ access_token: 'retry-token', expires_in: 120 });
    },
  });
  const config = { clientId: '11111111-2222-3333-4444-555555555555' };
  await assert.rejects(auth.connect(config), (error) => error.code === 'reconnect-required' && /blocked/.test(error.message));
  assert.equal(exchanges, 0);
  assert.equal(fixture.listeners.size, 0);

  let attempts = 0;
  fixture.windowObject.open = (...args) => { attempts++; return open(...args); };
  assert.deepEqual(await Promise.all([auth.connect(config), auth.connect(config)]), [true, true]);
  assert.equal(attempts, 1);
  assert.equal(exchanges, 1);
  assert.equal(await auth.accessToken(), 'retry-token');
  assert.equal(fixture.listeners.size, 0);
});

test('retry cancels only the old attempt and accepts a later answer from a severed popup', async () => {
  let ready;
  const waiting = new Promise((resolve) => { ready = resolve; });
  const notices = [];
  const fixture = oauthWindow({ onOpen: (state, popup, attempt) => {
    popup.closed = true;
    if (attempt === 2) fixture.answer(state, { code: 'retry-code' });
  } });
  let interval;
  fixture.windowObject.setInterval = (callback) => { interval = callback; return 1; };
  fixture.windowObject.clearInterval = () => {};
  const auth = oneDrive.createPublicClientAuth({
    storage, windowObject: fixture.windowObject,
    onWaiting: (value) => { notices.push(value); ready(); },
    fetchImpl: async (url, options) => {
      assert.equal(new URLSearchParams(options.body).get('code'), 'retry-code');
      return jsonResponse({ access_token: 'retry-token', expires_in: 300 });
    },
  });
  const initial = auth.connect({ clientId: '11111111-2222-3333-4444-555555555555' });
  const rejected = assert.rejects(initial, (error) => error.code === 'consent-denied');
  await waiting;
  interval();
  interval();
  assert.equal(notices.length, 2);
  await auth.retry();
  await rejected;
  assert.equal(await auth.accessToken(), 'retry-token');
  assert.equal(notices.length, 3);
});

test('normalizes denied Microsoft consent without retaining provider details', async () => {
  const listeners = new Map();
  const windowObject = {
    location: { origin: 'https://ledgerboard.example', pathname: '/' },
    setTimeout,
    clearTimeout,
    addEventListener: (name, listener) => listeners.set(name, listener),
    removeEventListener: (name) => listeners.delete(name),
    open(url) {
      const state = new URL(url).searchParams.get('state');
      globalThis.queueMicrotask(() => listeners.get('message')?.({
        origin: this.location.origin,
        data: {
          type: 'ledgerboard-onedrive-oauth',
          state,
          error: 'access_denied',
        },
      }));
      return { closed: false, close() {} };
    },
  };
  const auth = oneDrive.createPublicClientAuth({
    storage,
    windowObject,
    fetchImpl: async () => assert.fail('A denied grant must not exchange a code.'),
  });

  await assert.rejects(
    auth.connect({ clientId: '11111111-2222-3333-4444-555555555555' }),
    (error) => {
      assert.equal(error.code, 'consent-denied');
      assert.doesNotMatch(JSON.stringify(storage.serializeError(error)), /email|account|token/i);
      return true;
    },
  );
});

test('normalizes Graph authorization, missing, conflict, throttle, and service failures', async () => {
  const cases = [
    [401, 'reconnect-required'],
    [403, 'consent-denied'],
    [404, 'missing-provider-item'],
    [409, 'provider-conflict'],
    [412, 'revision-mismatch'],
    [429, 'provider-rate-limited'],
    [503, 'provider-unavailable'],
  ];
  for (const [status, code] of cases) {
    const graph = oneDrive.createGraphTransport({
      auth: { accessToken: async () => 'private-test-token' },
      storage,
      fetchImpl: async () => jsonResponse({}, { status }),
      retryAttempts: 1,
      sleep: async () => undefined,
    });
    await assert.rejects(
      graph.list(),
      (error) => {
        assert.equal(error.code, code);
        assert.doesNotMatch(
          JSON.stringify(storage.serializeError(error)),
          /private-test-token|account|email/i,
        );
        return true;
      },
    );
  }
});

test('backs off deterministically for Graph throttling and temporary service failures', async () => {
  let calls = 0;
  const delays = [];
  const graph = oneDrive.createGraphTransport({
    auth: { accessToken: async () => 'test-token' },
    storage,
    retryAttempts: 3,
    retryDelayMs: 250,
    sleep: async (milliseconds) => { delays.push(milliseconds); },
    fetchImpl: async () => {
      calls += 1;
      if (calls === 1) return jsonResponse({}, { status: 429, headers: { 'Retry-After': '2' } });
      if (calls === 2) return jsonResponse({}, { status: 503 });
      return jsonResponse({ value: [] });
    },
  });

  const result = await graph.list();
  assert.equal(result.size, 0);
  assert.equal(calls, 3);
  assert.deepEqual(delays, [2_000, 500]);
});

test('reports a network outage as pending without claiming a committed result', async () => {
  const graph = oneDrive.createGraphTransport({
    auth: { accessToken: async () => 'test-token' },
    storage,
    retryAttempts: 1,
    fetchImpl: async () => { throw new Error('navigator offline detail'); },
  });

  await assert.rejects(
    graph.list(),
    (error) => {
      assert.equal(error.code, 'offline-pending');
      assert.equal(error.canRetry, true);
      assert.equal(error.notCommitted, true);
      assert.doesNotMatch(error.message, /navigator offline detail/);
      return true;
    },
  );
});

test('reads one consistent three-file snapshot with matching drive item revisions', async () => {
  const stored = snapshot();
  let listReads = 0;
  const contentRequests = [];
  const graph = oneDrive.createGraphTransport({
    auth: { accessToken: async () => 'test-token' },
    storage,
    fetchImpl: async (url, options = {}) => {
      const requestUrl = String(url);
      if (requestUrl.includes('/children')) {
        listReads += 1;
        const suffix = listReads >= 2 ? '-stable' : '';
        return jsonResponse({
            value: oneDrive.FILE_NAMES.map((name) =>
              graphItem(name, stored.revision.files[name] + suffix)),
        });
      }
        const name = graphDownloadName(requestUrl);
      contentRequests.push({ name, headers: options.headers });
      return textResponse(storage.bundleSource(stored, name));
    },
  });

  const bundle = await graph.read();
  assert.equal(listReads, 4);
  assert.deepEqual(bundle.revision.files, {
    'BOARD.md': 'board-1-stable',
    'KANBAN-CONFIG.md': 'config-1-stable',
    'KANBAN-HISTORY.md': 'history-1-stable',
  });
  assert.equal(bundle.revision.aggregate,
    'board-1-stable|config-1-stable|history-1-stable');
  assert.equal(contentRequests.length, 6);
  assert.ok(contentRequests.every(({ headers }) =>
    headers.Authorization === undefined && headers['If-Match'] === undefined));
});

test('reads browser bundle files from preauthenticated Graph download URLs', async () => {
  const stored = snapshot();
  const downloads = [];
  const graph = oneDrive.createGraphTransport({
    auth: { accessToken: async () => 'private-test-token' },
    storage,
    retryAttempts: 1,
    fetchImpl: async (url, options = {}) => {
      const requestUrl = String(url);
      if (requestUrl.includes('/children')) {
        return jsonResponse({
          value: oneDrive.FILE_NAMES.map((name) => ({
            id: `${name}-id`,
            name,
            eTag: stored.revision.files[name],
            '@microsoft.graph.downloadUrl':
              `https://tenant.files.1drv.com/LedgerBoard/${encodeURIComponent(name)}`,
          })),
        });
      }
      assert.doesNotMatch(requestUrl, /\/content$/);
      downloads.push({ url: requestUrl, options });
      const name = oneDrive.FILE_NAMES.find((candidate) =>
        requestUrl.endsWith(encodeURIComponent(candidate)));
      assert.ok(name, 'The direct download URL must name a canonical bundle file.');
      return textResponse(storage.bundleSource(stored, name));
    },
  });

  const bundle = await graph.read();

  assert.deepEqual(bundle.boardSource, stored.boardSource);
  assert.equal(downloads.length, oneDrive.FILE_NAMES.length);
  assert.ok(downloads.every(({ options }) =>
    options.headers?.Authorization === undefined
      && options.headers?.['If-Match'] === undefined
      && options.redirect === 'manual'));
});

test('follows only safe OneDrive download redirects without forwarding a token', async () => {
  const requests = [];
  const graph = oneDrive.createGraphTransport({
    auth: { accessToken: async () => 'private-test-token' },
    storage,
    retryAttempts: 2,
    fetchImpl: async (url, options) => {
      requests.push({ url: String(url), options });
      if (requests.length === 1) return jsonResponse({}, { status: 429, headers: { 'Retry-After': '0' } });
      if (requests.length === 2) return jsonResponse({}, { status: 302, headers: { Location: '/second' } });
      if (requests.length === 3) return textResponse('board text');
      assert.fail('A redirect outside OneDrive must not be fetched.');
    },
  });
  const item = {
    id: 'board-id', name: 'BOARD.md', eTag: 'board-1',
    '@microsoft.graph.downloadUrl': 'https://my.microsoftpersonalcontent.com/first',
  };
  assert.equal(await graph.readFile('BOARD.md', item), 'board text');
  assert.deepEqual(requests.map(({ url }) => url), [
    'https://my.microsoftpersonalcontent.com/first',
    'https://my.microsoftpersonalcontent.com/first',
    'https://my.microsoftpersonalcontent.com/second',
  ]);
  assert.ok(requests.every(({ options }) => options.redirect === 'manual' && options.headers.Authorization === undefined));

  const username = new URL('https://tenant.sharepoint.com/BOARD.md');
  username.username = 'user';
  const password = new URL('https://tenant.sharepoint.com/BOARD.md');
  password.password = 'password';
  for (const location of ['https://attacker.example/BOARD.md', username.href, password.href, 'https://tenant.files.1drv.com:8443/BOARD.md', 'http://tenant.sharepoint.com/BOARD.md', 'https://[invalid', '']) {
    const unsafe = oneDrive.createGraphTransport({
      auth: { accessToken: async () => 'private-test-token' }, storage, retryAttempts: 1,
      fetchImpl: async () => jsonResponse({}, { status: 302, headers: { Location: location } }),
    });
    await assert.rejects(unsafe.readFile('BOARD.md', item), (error) => error.code === 'provider-error' && /unsafe download URL/.test(error.message));
  }
  let redirects = 0;
  const looping = oneDrive.createGraphTransport({
    auth: { accessToken: async () => 'private-test-token' }, storage, retryAttempts: 1,
    fetchImpl: async () => {
      redirects++;
      return jsonResponse({}, { status: 307, headers: { Location: '/again' } });
    },
  });
  await assert.rejects(looping.readFile('BOARD.md', item), (error) => error.code === 'provider-error' && /unsafe download URL/.test(error.message));
  assert.equal(redirects, 6);
});

test('browser-opaque download redirects are followed without credentials and checked at their final host', async () => {
  const requests = [];
  let final = 'https://my.microsoftpersonalcontent.com/final';
  const graph = oneDrive.createGraphTransport({
    auth: { accessToken: async () => 'private-test-token' }, storage, retryAttempts: 1,
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      if (options.redirect === 'manual') return { ok: false, status: 0, type: 'opaqueredirect' };
      return { ...textResponse('redirected board'), url: final };
    },
  });
  const item = {
    id: 'board-id', name: 'BOARD.md', eTag: 'board-1',
    '@microsoft.graph.downloadUrl': 'https://tenant.files.1drv.com/first',
  };
  assert.equal(await graph.readFile('BOARD.md', item), 'redirected board');
  assert.deepEqual(requests.map(({ options }) => options.redirect), ['manual', 'follow']);
  assert.ok(requests.every(({ options }) => options.headers.Authorization === undefined));
  final = 'https://attacker.example/final';
  await assert.rejects(graph.readFile('BOARD.md', item), (error) => error.code === 'provider-error' && /unsafe download URL/.test(error.message));
});

test('rejects download URLs outside Microsoft OneDrive and SharePoint hosts', async () => {
  const graph = oneDrive.createGraphTransport({
    auth: { accessToken: async () => 'private-test-token' },
    storage,
    retryAttempts: 1,
    fetchImpl: async () => assert.fail('An unsafe download URL must not be fetched.'),
  });

  await assert.rejects(
    graph.readFile('BOARD.md', {
      id: 'board-id',
      name: 'BOARD.md',
      eTag: 'board-1',
      '@microsoft.graph.downloadUrl': 'https://attacker.example/BOARD.md',
    }),
    (error) => error.code === 'provider-error'
      && /unsafe download URL/.test(error.message),
  );
  for (const raw of [undefined, '', 42]) {
    await assert.rejects(graph.readFile('BOARD.md', {
      id: 'board-id', name: 'BOARD.md', eTag: 'board-1', '@microsoft.graph.downloadUrl': raw,
    }), (error) => error.code === 'provider-error' && /did not return a downloadable BOARD.md URL/.test(error.message));
  }
  await assert.rejects(graph.readFile('BOARD.md', {
    id: 'board-id', name: 'BOARD.md', eTag: 'board-1', '@microsoft.graph.downloadUrl': 'not a URL',
  }), (error) => error.code === 'provider-error' && /unsafe download URL/.test(error.message));
  await assert.rejects(graph.readFile('BOARD.md', {
    id: 'board-id', name: 'BOARD.md', '@microsoft.graph.downloadUrl': 'https://tenant.sharepoint.com/BOARD.md',
  }), (error) => error.code === 'missing-bundle-file' && error.fileName === 'BOARD.md');
});

test('identifies every missing canonical app-folder file explicitly', async () => {
  const stored = snapshot();
  const graph = oneDrive.createGraphTransport({
    auth: { accessToken: async () => 'test-token' },
    storage,
    retryAttempts: 1,
    fetchImpl: async (url) => {
      if (String(url).includes('/children')) {
        return jsonResponse({
          value: oneDrive.FILE_NAMES
            .filter((name) => name !== 'KANBAN-CONFIG.md')
            .map((name) => graphItem(name, stored.revision.files[name])),
        });
      }
      const name = graphDownloadName(url);
      return textResponse(storage.bundleSource(stored, name));
    },
  });

  await assert.rejects(
    graph.read(),
    (error) => error.code === 'missing-bundle-file'
      && error.fileName === 'KANBAN-CONFIG.md',
  );
});

test('retries an acknowledged partial OneDrive prefix without duplicating history', async () => {
  const fixture = fakeAdapter();
  await fixture.adapter.connect({ clientId: '11111111-2222-3333-4444-555555555555' });
  const stage = await fixture.adapter.stageSave(saveRequest(snapshot()));
  const writes = [];
  let rejectHistory = true;
  fixture.graph.replaceFile = async (name, source, _revision) => {
    writes.push(name);
    if (name === 'KANBAN-HISTORY.md' && rejectHistory) {
      rejectHistory = false;
      throw Object.assign(
        new storage.BundleStorageError('history upload did not commit', 'provider-unavailable', {
          canRetry: true,
        }),
        { notCommitted: true },
      );
    }
    const stored = fixture.stored();
    if (name === 'BOARD.md') stored.boardSource = source;
    if (name === 'KANBAN-HISTORY.md') stored.historySource = source;
    stored.revision.files[name] += '-next';
    stored.revision.aggregate = oneDrive.FILE_NAMES
      .map((fileName) => stored.revision.files[fileName]).join('|');
    return structuredClone(stored.revision);
  };

  await assert.rejects(
    fixture.adapter.saveReviewed(stage.operationId),
    (error) => {
      assert.equal(error.code, 'partial-write');
      assert.deepEqual(error.recovery.persistedFiles, ['BOARD.md']);
      assert.equal(error.recovery.failedFile, 'KANBAN-HISTORY.md');
      assert.equal(error.recovery.operationId, stage.operationId);
      return true;
    },
  );
  assert.deepEqual(fixture.adapter.stagedRecovery.persistedFiles, ['BOARD.md']);
  await assert.rejects(
    fixture.adapter.stageSave(saveRequest(stage.base)),
    (error) => error.code === 'recovery-required',
  );
  await assert.rejects(
    fixture.adapter.saveReviewed(stage.operationId),
    (error) => error.code === 'recovery-required',
  );
  const result = await fixture.adapter.saveReviewed(stage.operationId, true);

  assert.deepEqual(writes, ['BOARD.md', 'KANBAN-HISTORY.md', 'KANBAN-HISTORY.md']);
  assert.equal(
    model.parseHistory(result.historySource).events.length,
    model.parseHistory(initialBundle().historySource).events.length + stage.events.length,
  );
  assert.deepEqual(result.revision, fixture.stored().revision);
});

test('retains an ambiguous first-file result as unsafe to retry', async () => {
  const fixture = fakeAdapter();
  const stage = await fixture.adapter.stageSave(saveRequest(snapshot()));
  let writes = 0;
  fixture.graph.replaceFile = async (name, source) => {
    writes += 1;
    const stored = fixture.stored();
    if (name === 'BOARD.md') stored.boardSource = source;
    throw new Error('lost response after provider accepted bytes');
  };

  await assert.rejects(
    fixture.adapter.saveReviewed(stage.operationId),
    (error) => {
      assert.equal(error.code, 'write-ambiguous');
      assert.equal(error.canRetry, false);
      assert.equal(error.recovery.ambiguous, true);
      assert.deepEqual(error.recovery.persistedFiles, []);
      return true;
    },
  );
  await assert.rejects(
    fixture.adapter.saveReviewed(stage.operationId, true),
    (error) => error.code === 'retry-ineligible',
  );
  assert.equal(writes, 1);
});

test('reports an unobservable expired upload as ambiguous before retry or reload', async () => {
  const stored = snapshot();
  const fetchImpl = async (url, options = {}) => {
    const requestUrl = String(url);
    if (requestUrl.includes('/createUploadSession')) {
      return jsonResponse({ uploadUrl: 'https://upload.example.test/expired' });
    }
    if (requestUrl === 'https://upload.example.test/expired') {
      if (options.method === 'GET') return jsonResponse({}, { status: 404 });
      throw new Error('interrupted upload');
    }
    if (requestUrl.includes('/children')) {
      return jsonResponse({
        value: oneDrive.FILE_NAMES.map((name) =>
          graphItem(name, stored.revision.files[name])),
      });
    }
    const name = graphDownloadName(requestUrl);
    return textResponse(storage.bundleSource(stored, name));
  };
  const graph = oneDrive.createGraphTransport({
    auth: { accessToken: async () => 'test-token' },
    storage,
    fetchImpl,
    retryAttempts: 1,
    sleep: async () => undefined,
  });
  const base = await graph.read();

  await assert.rejects(
    graph.replaceFile('BOARD.md', `${base.boardSource}\n`, base.revision),
    (error) => {
      assert.equal(error.code, 'write-ambiguous');
      assert.equal(error.notCommitted, undefined);
      assert.equal(error.canRetry, false);
      return true;
    },
  );
});

test('treats a direct final-fragment 404 as ambiguous until readback proves a commit', async () => {
  const stored = snapshot();
  const uploadUrl = 'https://upload.example.test/direct-404';
  const graph = oneDrive.createGraphTransport({
    auth: { accessToken: async () => 'token' },
    storage,
    retryAttempts: 1,
    fetchImpl: async (url) => {
      const requestUrl = String(url);
      if (requestUrl.includes('/children')) {
        return jsonResponse({
          value: oneDrive.FILE_NAMES.map((name) =>
            graphItem(name, stored.revision.files[name])),
        });
      }
      if (requestUrl.includes('/createUploadSession')) {
        return jsonResponse({ uploadUrl });
      }
      if (requestUrl === uploadUrl) {
        return jsonResponse({}, { status: 404 });
      }
      return textResponse(storage.bundleSource(stored, graphDownloadName(requestUrl)));
    },
  });
  await graph.list();

  await assert.rejects(
    graph.replaceFile('BOARD.md', `${stored.boardSource}\n`, stored.revision),
    (error) => error.code === 'write-ambiguous'
      && error.canRetry === false
      && error.notCommitted !== true,
  );
});

test('creates a valid initial OneDrive bundle and rejects invalid public client seams', () => {
  const created = oneDrive.createInitialBundle(model);
  assert.doesNotThrow(() => model.validateBundleSources(
    created.boardSource,
    created.configSource,
    created.historySource,
  ));
  assert.match(created.boardSource, /ledgerboard-column:inbox/);
  assert.match(created.configSource, /OneDrive board/);
  assert.throws(
    () => oneDrive.bundleSource(created, 'UNKNOWN.md'),
    /Unknown OneDrive board file/,
  );

  assert.throws(
    () => oneDrive.assertPublicConfig(null),
    /must be an object/,
  );
  assert.throws(
    () => oneDrive.assertPublicConfig({
      clientId: '11111111-2222-3333-4444-555555555555',
      tenant: 'invalid tenant',
    }),
    /tenant or account mode/,
  );
  assert.throws(
    () => oneDrive.assertPublicConfig({
      clientId: '11111111-2222-3333-4444-555555555555',
      authority: 'https://example.test',
    }),
    /identity authority only/,
  );
  assert.throws(
    () => oneDrive.createPublicClientAuth({ windowObject: null }),
    /requires window and fetch/,
  );
});

test('handles blocked, closed, timed-out, and interactive OneDrive sign-in windows', async () => {
  const validConfig = { clientId: '11111111-2222-3333-4444-555555555555' };
  const baseWindow = {
    location: { origin: 'https://ledgerboard.example', pathname: '/' },
    clearTimeout,
    addEventListener() {},
    removeEventListener() {},
  };

  const blocked = oneDrive.createPublicClientAuth({
    storage,
    windowObject: {
      ...baseWindow,
      open: () => null,
      setTimeout,
    },
    fetchImpl: async () => assert.fail('A blocked popup must not exchange a token.'),
  });
  await assert.rejects(blocked.connect(validConfig), (error) =>
    error.code === 'reconnect-required' && /blocked/.test(error.message));

  const closed = oneDrive.createPublicClientAuth({
    storage,
    onWaiting: () => globalThis.queueMicrotask(() => closed.cancel()),
    windowObject: {
      ...baseWindow,
      open: () => ({ closed: true, close() {} }),
      setTimeout,
      setInterval(callback) {
        globalThis.queueMicrotask(callback);
        return 1;
      },
      clearInterval() {},
    },
    fetchImpl: async () => assert.fail('A closed popup must not exchange a token.'),
  });
  await assert.rejects(closed.connect(validConfig), (error) =>
    error.code === 'consent-denied' && /cancelled/.test(error.message));

  const timedOut = oneDrive.createPublicClientAuth({
    storage,
    windowObject: {
      ...baseWindow,
      open: () => ({ closed: false, close() {} }),
      setTimeout(callback) {
        globalThis.queueMicrotask(callback);
        return 1;
      },
    },
    fetchImpl: async () => assert.fail('A timed-out popup must not exchange a token.'),
  });
  await assert.rejects(timedOut.connect(validConfig), (error) =>
    error.code === 'reconnect-required' && /did not complete/.test(error.message));

  const unconfigured = oneDrive.createPublicClientAuth({
    storage,
    windowObject: { ...baseWindow, open: () => ({ closed: false }), setTimeout },
    fetchImpl: async () => assert.fail('Unconfigured auth must not call Microsoft.'),
  });
  await assert.rejects(
    unconfigured.accessToken({ interactive: true }),
    (error) => error.code === 'configuration-error',
  );
});

test('uses the same-origin popup location bridge and ignores incomplete callback messages', async () => {
  const listeners = new Map();
  let redirectState = '';
  const popup = {
    closed: false,
    location: { href: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize' },
    close() { this.closed = true; },
  };
  const windowObject = {
    location: { origin: 'https://ledgerboard.example', pathname: '/' },
    setTimeout,
    clearTimeout,
    addEventListener: (name, listener) => listeners.set(name, listener),
    removeEventListener: (name) => listeners.delete(name),
    setInterval(callback) {
      globalThis.queueMicrotask(() => {
        callback();
        redirectState = popup.location.href.includes('code=')
          ? new URL(popup.location.href).searchParams.get('state')
          : '';
      });
      return 1;
    },
    clearInterval() {},
    open(url) {
      const state = new URL(url).searchParams.get('state');
      popup.location.href = `https://ledgerboard.example/?code=redirect-code&state=${state}`;
      globalThis.queueMicrotask(() => {
        listeners.get('message')?.({
          origin: 'https://untrusted.example',
          data: { type: 'ledgerboard-onedrive-oauth', state, code: 'wrong-origin' },
        });
      });
      return popup;
    },
  };
  const auth = oneDrive.createPublicClientAuth({
    storage,
    windowObject,
    fetchImpl: async () => jsonResponse({
      access_token: 'redirect-token',
      expires_in: 300,
    }),
  });
  auth.configure({ clientId: '11111111-2222-3333-4444-555555555555' });

  await auth.connect({ clientId: '11111111-2222-3333-4444-555555555555' });
  assert.equal(await auth.accessToken(), 'redirect-token');
  assert.equal(redirectState.length > 0, true);
});

test('maps Microsoft token endpoint and malformed response failures without leaking details', async () => {
  const cases = [
    [{ status: 401, body: { error: 'invalid_client' } }, 'reconnect-required'],
    [{ status: 400, body: { error: 'access_denied' } }, 'consent-denied'],
    [{ status: 429, body: {} }, 'provider-rate-limited'],
    [{ status: 503, body: {} }, 'provider-unavailable'],
    [{ status: 200, body: {} }, 'reconnect-required'],
  ];
  for (const [responseCase, expectedCode] of cases) {
    const listeners = new Map();
    const windowObject = {
      location: { origin: 'https://ledgerboard.example', pathname: '/' },
      setTimeout,
      clearTimeout,
      addEventListener: (name, listener) => listeners.set(name, listener),
      removeEventListener: (name) => listeners.delete(name),
      open(url) {
        const state = new URL(url).searchParams.get('state');
        globalThis.queueMicrotask(() => listeners.get('message')?.({
          origin: this.location.origin,
          data: { type: 'ledgerboard-onedrive-oauth', state, code: 'code' },
        }));
        return { closed: false, close() {} };
      },
    };
    const auth = oneDrive.createPublicClientAuth({
      storage,
      windowObject,
      fetchImpl: async () => jsonResponse(responseCase.body, {
        status: responseCase.status,
      }),
    });
    await assert.rejects(
      auth.connect({ clientId: '11111111-2222-3333-4444-555555555555' }),
      (error) => {
        assert.equal(error.code, expectedCode);
        assert.doesNotMatch(
          JSON.stringify(storage.serializeError(error)),
          /invalid_client|authorization code|ledgerboard@example\.com/,
        );
        return true;
      },
    );
  }

  const offlineListeners = new Map();
  const offlineWindow = {
    location: { origin: 'https://ledgerboard.example', pathname: '/' },
    setTimeout,
    clearTimeout,
    addEventListener: (name, listener) => offlineListeners.set(name, listener),
    removeEventListener: (name) => offlineListeners.delete(name),
    open(url) {
      const state = new URL(url).searchParams.get('state');
      globalThis.queueMicrotask(() => offlineListeners.get('message')?.({
        origin: this.location.origin,
        data: { type: 'ledgerboard-onedrive-oauth', state, code: 'code' },
      }));
      return { closed: false };
    },
  };
  const offlineAuth = oneDrive.createPublicClientAuth({
    storage,
    windowObject: offlineWindow,
    fetchImpl: async () => { throw new Error('private offline detail'); },
  });
  await assert.rejects(
    offlineAuth.connect({ clientId: '11111111-2222-3333-4444-555555555555' }),
    (error) => error.code === 'offline-pending'
      && !error.message.includes('private offline detail'),
  );

  const malformedListeners = new Map();
  const malformedWindow = {
    location: { origin: 'https://ledgerboard.example', pathname: '/' },
    setTimeout,
    clearTimeout,
    addEventListener: (name, listener) => malformedListeners.set(name, listener),
    removeEventListener: (name) => malformedListeners.delete(name),
    open(url) {
      const state = new URL(url).searchParams.get('state');
      globalThis.queueMicrotask(() => malformedListeners.get('message')?.({
        origin: this.location.origin,
        data: { type: 'ledgerboard-onedrive-oauth', state, code: 'code' },
      }));
      return { closed: false };
    },
  };
  const malformedAuth = oneDrive.createPublicClientAuth({
    storage,
    windowObject: malformedWindow,
    fetchImpl: async () => ({
      ok: false,
      status: 400,
      json: async () => { throw new Error('malformed provider response'); },
    }),
  });
  await assert.rejects(
    malformedAuth.connect({ clientId: '11111111-2222-3333-4444-555555555555' }),
    (error) => error.code === 'reconnect-required',
  );
});

test('validates OAuth callback origin, state data, and same-origin delivery', () => {
  const payloads = [];
  const closed = [];
  const opener = {
    location: { origin: 'https://ledgerboard.example' },
    postMessage: (message, origin) => payloads.push({ message, origin }),
  };
  assert.equal(oneDrive.captureOAuthCallback(null), false);
  assert.equal(oneDrive.captureOAuthCallback({ opener: null }), false);
  assert.equal(oneDrive.captureOAuthCallback({
    opener: {
      get location() { throw new Error('cross-origin access'); },
    },
  }), false);
  assert.equal(oneDrive.captureOAuthCallback({
    opener,
    location: { origin: 'https://other.example', search: '?code=code&state=state' },
  }), false);
  assert.equal(oneDrive.captureOAuthCallback({
    opener,
    location: { origin: opener.location.origin, search: '?state=state' },
  }), false);
  assert.equal(oneDrive.captureOAuthCallback({
    opener,
    location: { origin: opener.location.origin, search: '?code=code&state=state' },
    close: () => closed.push(true),
  }), true);
  assert.deepEqual(payloads, [{
    message: { type: 'ledgerboard-onedrive-oauth', code: 'code', state: 'state', error: null },
    origin: opener.location.origin,
  }]);
  assert.deepEqual(closed, [true]);
});

test('a broken callback channel leaves same-origin delivery available and still closes the return page', () => {
  const messages = [];
  const body = { textContent: '' };
  let closed = false;
  const origin = 'https://ledgerboard.example';
  class BrokenChannel { constructor() { throw new Error('Channels are unavailable'); } }
  assert.equal(oneDrive.captureOAuthCallback({
    opener: { location: { origin }, postMessage: (data, target) => messages.push({ data, target }) },
    location: { origin, search: '?code=code&state=state' },
    document: { body }, BroadcastChannel: BrokenChannel, close: () => { closed = true; },
  }), true);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].target, origin);
  assert.equal(messages[0].data.state, 'state');
  assert.equal(body.textContent, 'You can return to LedgerBoard.');
  assert.equal(closed, true);

  assert.equal(oneDrive.captureOAuthCallback({
    opener: { get location() { throw new Error('COOP severed the opener'); } },
    location: { origin, search: '?code=code&state=state' },
    BroadcastChannel: BrokenChannel,
  }), true);
});

test('a severed opener still delivers its matching state through BroadcastChannel', async () => {
  const channels = new Set();
  class Channel {
    constructor(name) { this.name = name; channels.add(this); }
    postMessage(data) { for (const channel of channels) if (channel !== this && channel.name === this.name) channel.onmessage?.({ data }); }
    close() { channels.delete(this); }
  }
  const waiting = [];
  const origin = 'https://ledgerboard.example';
  const windowObject = {
    location: { origin, pathname: '/about/' }, BroadcastChannel: Channel, setTimeout, clearTimeout,
    addEventListener() {}, removeEventListener() {},
    open(url) {
      const state = new URL(url).searchParams.get('state');
      globalThis.queueMicrotask(() => {
        const returning = { opener: null, location: { origin, search: `?code=channel-code&state=${state}` }, BroadcastChannel: Channel, close() {} };
        assert.equal(oneDrive.captureOAuthCallback(returning), true);
      });
      return { closed: true };
    },
  };
  const auth = oneDrive.createPublicClientAuth({
    storage, windowObject, onWaiting: (value) => waiting.push(value),
    fetchImpl: async () => jsonResponse({ access_token: 'channel-token', expires_in: 300 }),
  });
  await auth.connect({ clientId: '11111111-2222-3333-4444-555555555555' });
  assert.equal(await auth.accessToken(), 'channel-token');
  assert.equal(waiting.some((value) => value.message === 'Waiting for Microsoft'), true);
  assert.equal(channels.size, 0);
});

test('recovers from a cross-origin popup inspection and acquires a token interactively', async () => {
  const listeners = new Map();
  const popup = {
    closed: false,
    get location() { throw new Error('cross-origin location'); },
    close() {},
  };
  let authorizeUrl = '';
  const windowObject = {
    location: { origin: 'https://ledgerboard.example', pathname: '/' },
    setTimeout,
    clearTimeout,
    addEventListener: (name, listener) => listeners.set(name, listener),
    removeEventListener: (name) => listeners.delete(name),
    setInterval(callback) {
      globalThis.queueMicrotask(() => {
        callback();
        const state = new URL(authorizeUrl).searchParams.get('state');
        globalThis.queueMicrotask(() => listeners.get('message')?.({
          origin: this.location.origin,
          data: { type: 'ledgerboard-onedrive-oauth', state, code: 'interactive-code' },
        }));
      });
      return 1;
    },
    clearInterval() {},
    open(url) {
      authorizeUrl = String(url);
      return popup;
    },
  };
  const auth = oneDrive.createPublicClientAuth({
    storage,
    windowObject,
    fetchImpl: async () => jsonResponse({
      access_token: 'interactive-token',
      expires_in: 300,
    }),
  });
  auth.configure({ clientId: '11111111-2222-3333-4444-555555555555' });

  assert.equal(
    await auth.accessToken({ interactive: true }),
    'interactive-token',
  );
});

test('validates Graph transport dependencies, retry policy, fragment size, and HTTPS roots', async () => {
  assert.throws(
    () => oneDrive.createGraphTransport({ auth: null, storage }),
    /requires auth and fetch/,
  );
  for (const override of [
    { storage: null },
    { retryAttempts: 0 },
    { uploadFragmentBytes: 1 },
    { sleep: null },
  ]) {
    assert.throws(
      () => oneDrive.createGraphTransport({
        auth: { accessToken: async () => 'token' },
        fetchImpl: async () => jsonResponse({ value: [] }),
        storage,
        ...override,
      }),
      /complete storage contract and retry configuration/,
    );
  }
  const insecure = oneDrive.createGraphTransport({
    auth: { accessToken: async () => 'token' },
    storage,
    graphRoot: 'http://graph.example.test',
    fetchImpl: async () => assert.fail('An insecure Graph root must not be fetched.'),
    retryAttempts: 1,
  });
  await assert.rejects(insecure.list(), /must use HTTPS/);
});

test('validates paginated Graph metadata and rejects unsafe or malformed app-folder items', async () => {
  const graphRoot = 'https://graph.microsoft.com/v1.0';
  const listItem = (name) => ({
    id: `${name}-id`,
    name,
    eTag: `${name}-etag`,
    file: {},
  });
  const pages = [
    {
      value: [listItem('BOARD.md')],
      '@odata.nextLink': `${graphRoot}/me/drive/special/approot/children?$skiptoken=next`,
    },
    {
      value: [
        listItem('KANBAN-CONFIG.md'),
        listItem('KANBAN-HISTORY.md'),
      ],
    },
  ];
  let page = 0;
  const graph = oneDrive.createGraphTransport({
    auth: { accessToken: async () => 'token' },
    storage,
    retryAttempts: 1,
    fetchImpl: async () => jsonResponse(pages[page++]),
  });
  assert.deepEqual([...(await graph.list()).keys()], oneDrive.FILE_NAMES);

  const invalidPages = [
    [{ value: [{ ...listItem('BOARD.md'), name: 'PRIVATE.txt' }] }, /unexpected item/],
    [{ value: [{ ...listItem('BOARD.md'), folder: {} }] }, /invalid BOARD\.md/],
    [{ value: [{ ...listItem('BOARD.md'), id: '' }] }, /invalid BOARD\.md/],
    [{
      value: [listItem('BOARD.md')],
      '@odata.nextLink': 'https://attacker.example/children',
    }, /unsafe continuation URL/],
  ];
  for (const [body, expected] of invalidPages) {
    const invalid = oneDrive.createGraphTransport({
      auth: { accessToken: async () => 'token' },
      storage,
      retryAttempts: 1,
      fetchImpl: async () => jsonResponse(body),
    });
    await assert.rejects(invalid.list(), expected);
  }

  const duplicates = [pages[0], {
    value: [listItem('BOARD.md'), listItem('KANBAN-CONFIG.md')],
  }];
  let duplicatePage = 0;
  const duplicateGraph = oneDrive.createGraphTransport({
    auth: { accessToken: async () => 'token' },
    storage,
    retryAttempts: 1,
    fetchImpl: async () => jsonResponse(duplicates[duplicatePage++]),
  });
  await assert.rejects(duplicateGraph.list(), /duplicate board filenames/);
});

test('supports plain response headers and bounded Retry-After fallbacks', async () => {
  let calls = 0;
  const sleeps = [];
  const graph = oneDrive.createGraphTransport({
    auth: { accessToken: async () => 'token' },
    storage,
    retryAttempts: 2,
    retryDelayMs: 125,
    sleep: async (milliseconds) => { sleeps.push(milliseconds); },
    fetchImpl: async () => {
      calls += 1;
      if (calls === 1) {
        return {
          ok: false,
          status: 429,
          headers: { 'Retry-After': 'not-a-number' },
          json: async () => ({}),
        };
      }
      return jsonResponse({ value: [] });
    },
  });
  await graph.list();
  assert.equal(calls, 2);
  assert.deepEqual(sleeps, [125]);

  let dateCalls = 0;
  const dateDelays = [];
  const dateGraph = oneDrive.createGraphTransport({
    auth: { accessToken: async () => 'token' },
    storage,
    retryAttempts: 2,
    sleep: async (milliseconds) => { dateDelays.push(milliseconds); },
    fetchImpl: async () => {
      dateCalls += 1;
      return dateCalls === 1
        ? jsonResponse({}, {
          status: 429,
          headers: { 'Retry-After': 'Mon, 01 Jan 2100 00:00:00 GMT' },
        })
        : jsonResponse({ value: [] });
    },
  });
  await dateGraph.list();
  assert.equal(dateDelays.length, 1);
  assert.equal(dateDelays[0] > 0, true);
});

test('retries a Graph read after a transient network interruption', async () => {
  let calls = 0;
  const delays = [];
  const graph = oneDrive.createGraphTransport({
    auth: { accessToken: async () => 'token' },
    storage,
    retryAttempts: 2,
    retryDelayMs: 50,
    sleep: async (milliseconds) => { delays.push(milliseconds); },
    fetchImpl: async () => {
      calls += 1;
      if (calls === 1) throw new Error('temporary disconnection');
      return jsonResponse({ value: [] });
    },
  });

  assert.equal((await graph.list()).size, 0);
  assert.deepEqual(delays, [50]);
});

test('maps generic Graph rejection and app-folder content requests explicitly', async () => {
  const rejected = oneDrive.createGraphTransport({
    auth: { accessToken: async () => 'token' },
    storage,
    retryAttempts: 1,
    fetchImpl: async () => jsonResponse({ error: 'invalidRequest' }, { status: 400 }),
  });
  await assert.rejects(rejected.list(), (error) => error.code === 'provider-error');

  const partial = snapshot();
  const graph = oneDrive.createGraphTransport({
    auth: { accessToken: async () => 'token' },
    storage,
    retryAttempts: 1,
    fetchImpl: async (url) => String(url).includes('/children')
      ? jsonResponse({ value: [{
        id: 'board-id',
        name: 'BOARD.md',
        eTag: partial.revision.files['BOARD.md'],
      }] })
      : textResponse(partial.boardSource),
  });
  await assert.rejects(
    graph.readFile('KANBAN-CONFIG.md'),
    (error) => error.code === 'missing-bundle-file',
  );
  await assert.rejects(
    graph.readFile('BOARD.md', { id: 'board-id', name: 'BOARD.md', eTag: '' }),
    (error) => error.code === 'missing-bundle-file',
  );
});

test('creates a missing app-folder file conditionally and preserves provider ambiguity', async () => {
  const requests = [];
  const graph = oneDrive.createGraphTransport({
    auth: { accessToken: async () => 'private-token' },
    storage,
    retryAttempts: 3,
    sleep: async () => assert.fail('A create content request must not be auto-retried.'),
    fetchImpl: async (url, options = {}) => {
      requests.push({ url: String(url), options });
      return jsonResponse({ id: 'board-id', eTag: 'board-1' });
    },
  });
  const result = await graph.createFile('BOARD.md', initialBundle().boardSource);
  assert.equal(result.id, 'board-id');
  assert.match(requests[0].url, /special\/approot:\/BOARD\.md:\/content$/);
  assert.equal(requests[0].options.headers['If-None-Match'], '*');
  assert.equal(requests[0].options.headers.Authorization, 'Bearer private-token');

  const ambiguousGraph = oneDrive.createGraphTransport({
    auth: { accessToken: async () => 'private-token' },
    storage,
    retryAttempts: 1,
    fetchImpl: async () => { throw new Error('connection lost after request'); },
  });
  await assert.rejects(
    ambiguousGraph.createFile('BOARD.md', initialBundle().boardSource),
    (error) => {
      assert.equal(error.code, 'offline-pending');
      assert.equal(error.notCommitted, undefined);
      return true;
    },
  );
});

test('uploads multiple Graph fragments in order and returns the verified revision', async () => {
  const stored = snapshot();
  const fragment = 320 * 1024;
  const source = 'x'.repeat(fragment + 5);
  const ranges = [];
  const uploadUrl = 'https://upload.example.test/multi-fragment';
  let uploadRequests = 0;
  const graph = oneDrive.createGraphTransport({
    auth: { accessToken: async () => 'private-token' },
    storage,
    retryAttempts: 1,
    uploadFragmentBytes: fragment,
    fetchImpl: async (url, options = {}) => {
      const requestUrl = String(url);
      if (requestUrl.includes('/children')) {
        return jsonResponse({
          value: oneDrive.FILE_NAMES.map((name) =>
            graphItem(name, stored.revision.files[name])),
        });
      }
      if (requestUrl.includes('/createUploadSession')) {
        return jsonResponse({ uploadUrl });
      }
      if (requestUrl === uploadUrl) {
        uploadRequests += 1;
        ranges.push(options.headers['Content-Range']);
        assert.equal(options.headers.Authorization, undefined);
        if (uploadRequests === 1) {
          return jsonResponse(
            { nextExpectedRanges: [`${fragment}-`] },
            { status: 202 },
          );
        }
        stored.boardSource = source;
        stored.revision.files['BOARD.md'] = 'board-2';
        stored.revision.aggregate = oneDrive.FILE_NAMES
          .map((name) => stored.revision.files[name]).join('|');
        return jsonResponse(
          { id: 'BOARD.md-id', name: 'BOARD.md', eTag: 'board-2' },
          { status: 201 },
        );
      }
      const name = graphDownloadName(requestUrl);
      return textResponse(storage.bundleSource(stored, name));
    },
  });
  await graph.list();

  const revision = await graph.replaceFile('BOARD.md', source, stored.revision);
  assert.deepEqual(ranges, [
    `bytes 0-${fragment - 1}/${fragment + 5}`,
    `bytes ${fragment}-${fragment + 4}/${fragment + 5}`,
  ]);
  assert.equal(revision.files['BOARD.md'], 'board-2');
});

test('rejects invalid upload ranges, session URLs, zero bytes, and missing revisions', async () => {
  const base = snapshot();
  const cases = [
    {
      title: 'invalid range',
      session: { uploadUrl: 'https://upload.example.test/invalid' },
      source: '# source\n',
      upload: async () => jsonResponse(
        { nextExpectedRanges: ['not-a-range'] },
        { status: 202 },
      ),
      expected: 'provider-error',
    },
    {
      title: 'missing session URL',
      session: {},
      source: '# source\n',
      expected: 'provider-error',
    },
    {
      title: 'unsafe session URL',
      session: { uploadUrl: 'http://upload.example.test/unsafe' },
      source: '# source\n',
      expected: 'provider-error',
    },
    {
      title: 'zero byte file',
      session: { uploadUrl: 'https://upload.example.test/empty' },
      source: '',
      expected: 'validation-failure',
    },
  ];
  for (const uploadCase of cases) {
    let uploadCalls = 0;
    const graph = oneDrive.createGraphTransport({
      auth: { accessToken: async () => 'token' },
      storage,
      retryAttempts: 1,
      fetchImpl: async (url) => {
        const requestUrl = String(url);
        if (requestUrl.includes('/children')) {
          return jsonResponse({
            value: oneDrive.FILE_NAMES.map((name) => ({
              id: `${name}-id`,
              name,
              eTag: base.revision.files[name],
            })),
          });
        }
        if (requestUrl.includes('/createUploadSession')) {
          return jsonResponse(uploadCase.session);
        }
        if (requestUrl.startsWith('https://upload.example.test/')) {
          uploadCalls += 1;
          return uploadCase.upload?.() ?? assert.fail('Unsafe or empty upload must not send bytes.');
        }
        const id = requestUrl.split('/items/')[1].split('/content')[0];
        const name = oneDrive.FILE_NAMES.find((fileName) => id === `${fileName}-id`);
        return textResponse(storage.bundleSource(base, name));
      },
    });
    await graph.list();
    await assert.rejects(
      graph.replaceFile('BOARD.md', uploadCase.source, base.revision),
      (error) => error.code === uploadCase.expected,
      uploadCase.title,
    );
    if (uploadCase.expected === 'validation-failure'
        || uploadCase.title === 'missing session URL'
        || uploadCase.title === 'unsafe session URL') {
      assert.equal(uploadCalls, 0);
    }
  }

  const noRevision = oneDrive.createGraphTransport({
    auth: { accessToken: async () => 'token' },
    storage,
    fetchImpl: async () => assert.fail('A missing eTag must fail before Graph.'),
  });
  await assert.rejects(
    noRevision.replaceFile('BOARD.md', 'x', { files: {} }),
    (error) => error.code === 'revision-mismatch',
  );
  await assert.rejects(
    noRevision.replaceFile('BOARD.md', 'x', base.revision),
    (error) => error.code === 'missing-bundle-file',
  );
});

test('confirms a committed upload after a lost acknowledgement by reading it back', async () => {
  const stored = snapshot();
  const uploadUrl = 'https://upload.example.test/committed';
  const source = `${stored.boardSource}\n<!-- committed before ack loss -->`;
  const graph = oneDrive.createGraphTransport({
    auth: { accessToken: async () => 'token' },
    storage,
    retryAttempts: 1,
    sleep: async () => undefined,
    fetchImpl: async (url, options = {}) => {
      const requestUrl = String(url);
      if (requestUrl.includes('/children')) {
        return jsonResponse({
          value: oneDrive.FILE_NAMES.map((name) =>
            graphItem(name, stored.revision.files[name])),
        });
      }
      if (requestUrl.includes('/createUploadSession')) {
        return jsonResponse({ uploadUrl });
      }
      if (requestUrl === uploadUrl) {
        if (options.method === 'GET') return jsonResponse({}, { status: 404 });
        stored.boardSource = source;
        stored.revision.files['BOARD.md'] = 'board-committed';
        stored.revision.aggregate = oneDrive.FILE_NAMES
          .map((name) => stored.revision.files[name]).join('|');
        throw new Error('lost final acknowledgement');
      }
      const name = graphDownloadName(requestUrl);
      return textResponse(storage.bundleSource(stored, name));
    },
  });
  await graph.list();

  const revision = await graph.replaceFile('BOARD.md', source, snapshot().revision);
  assert.equal(revision.files['BOARD.md'], 'board-committed');
});

test('stops after bounded upload status retries and reports an unknown upload result', async () => {
  const base = snapshot();
  const uploadUrl = 'https://upload.example.test/interrupted';
  const graph = oneDrive.createGraphTransport({
    auth: { accessToken: async () => 'token' },
    storage,
    retryAttempts: 1,
    sleep: async () => undefined,
    fetchImpl: async (url, options = {}) => {
      const requestUrl = String(url);
      if (requestUrl.includes('/children')) {
        return jsonResponse({
          value: oneDrive.FILE_NAMES.map((name) => ({
            id: `${name}-id`,
            name,
            eTag: base.revision.files[name],
          })),
        });
      }
      if (requestUrl.includes('/createUploadSession')) return jsonResponse({ uploadUrl });
      if (requestUrl === uploadUrl) {
        assert.equal(options.method === 'GET' || options.method === 'PUT', true);
        throw new Error('offline for upload and status');
      }
      const id = requestUrl.split('/items/')[1].split('/content')[0];
      const name = oneDrive.FILE_NAMES.find((fileName) => id === `${fileName}-id`);
      return textResponse(storage.bundleSource(base, name));
    },
  });
  await graph.list();
  await assert.rejects(
    graph.replaceFile('BOARD.md', `${base.boardSource}\n`, base.revision),
    (error) => error.code === 'offline-pending',
  );
});

test('keeps an expired upload uncommitted when its final state cannot be observed', async () => {
  const base = snapshot();
  const uploadUrl = 'https://upload.example.test/unobservable';
  let sessionStarted = false;
  const graph = oneDrive.createGraphTransport({
    auth: { accessToken: async () => 'token' },
    storage,
    retryAttempts: 1,
    sleep: async () => undefined,
    fetchImpl: async (url, options = {}) => {
      const requestUrl = String(url);
      if (requestUrl.includes('/children') && !sessionStarted) {
        return jsonResponse({
          value: oneDrive.FILE_NAMES.map((name) => ({
            id: `${name}-id`,
            name,
            eTag: base.revision.files[name],
          })),
        });
      }
      if (requestUrl.includes('/createUploadSession')) {
        sessionStarted = true;
        return jsonResponse({ uploadUrl });
      }
      if (requestUrl === uploadUrl) {
        if (options.method === 'GET') return jsonResponse({}, { status: 404 });
        throw new Error('lost final response');
      }
      throw new Error('snapshot observation unavailable');
    },
  });
  await graph.list();

  await assert.rejects(
    graph.replaceFile('BOARD.md', `${base.boardSource}\n`, base.revision),
    (error) => error.code === 'write-ambiguous'
      && error.canRetry === false
      && error.notCommitted !== true,
  );
});

test('treats an acknowledged continuation without a final fragment as ambiguous', async () => {
  const base = snapshot();
  const uploadUrl = 'https://upload.example.test/never-acknowledged';
  const source = `${base.boardSource}\n`;
  const graph = oneDrive.createGraphTransport({
    auth: { accessToken: async () => 'token' },
    storage,
    retryAttempts: 1,
    fetchImpl: async (url) => {
      const requestUrl = String(url);
      if (requestUrl.includes('/children')) {
        return jsonResponse({
          value: oneDrive.FILE_NAMES.map((name) => ({
            id: `${name}-id`,
            name,
            eTag: base.revision.files[name],
          })),
        });
      }
      if (requestUrl.includes('/createUploadSession')) return jsonResponse({ uploadUrl });
      if (requestUrl === uploadUrl) {
        return jsonResponse(
          { nextExpectedRanges: [`${new TextEncoder().encode(source).length}-`] },
          { status: 202 },
        );
      }
      const id = requestUrl.split('/items/')[1].split('/content')[0];
      const name = oneDrive.FILE_NAMES.find((fileName) => id === `${fileName}-id`);
      return textResponse(storage.bundleSource(base, name));
    },
  });
  await graph.list();
  await assert.rejects(
    graph.replaceFile('BOARD.md', source, base.revision),
    (error) => error.code === 'write-ambiguous',
  );
});

test('clears Graph drive-item ownership on reset', async () => {
  const base = snapshot();
  let requests = 0;
  const graph = oneDrive.createGraphTransport({
    auth: { accessToken: async () => 'token' },
    storage,
    retryAttempts: 1,
    fetchImpl: async (url) => {
      requests += 1;
      assert.equal(String(url).includes('/children'), true);
      return jsonResponse({
        value: oneDrive.FILE_NAMES.map((name) => ({
          id: `${name}-id`,
          name,
          eTag: base.revision.files[name],
        })),
      });
    },
  });
  await graph.list();
  graph.reset();
  await assert.rejects(
    graph.replaceFile('BOARD.md', base.boardSource, base.revision),
    (error) => error.code === 'missing-bundle-file',
  );
  assert.equal(requests, 1);
});

test('rejects unsupported create recovery state and does not overwrite a changed prefix', async () => {
  const noInitial = fakeAdapter({ initialBundle: null });
  await assert.rejects(
    noInitial.adapter.create(),
    (error) => error.code === 'validation-failure',
  );

  const changedExpected = initialBundle();
  const present = new Set();
  const changedFixture = fakeAdapter({
    initialBundle: changedExpected,
    graph: {
      list: async () => new Map([...present].map((name) => [
        name,
        { id: `${name}-id`, name, eTag: `${name}-etag` },
      ])),
      createFile: async (name) => {
        if (present.size === 0) {
          throw new Error('first create failed');
        }
        present.add(name);
      },
      read: async () => snapshot(),
    },
  });
  await assert.rejects(changedFixture.adapter.create(), (error) => error.code === 'partial-create');
  changedExpected.boardSource += '\n';
  await assert.rejects(
    changedFixture.adapter.create(),
    (error) => error.code === 'retry-ineligible'
      && /does not match the fixed initial board files/.test(error.message),
  );

  const changedPrefix = new Set();
  let failConfig = true;
  const prefixFixture = fakeAdapter({
    graph: {
      list: async () => new Map([...changedPrefix].map((name) => [
        name,
        { id: `${name}-id`, name, eTag: `${name}-etag` },
      ])),
      createFile: async (name) => {
        if (name === 'KANBAN-CONFIG.md' && failConfig) {
          failConfig = false;
          throw new Error('config create failed');
        }
        changedPrefix.add(name);
      },
      read: async () => snapshot(),
    },
  });
  await assert.rejects(prefixFixture.adapter.create(), (error) => error.code === 'partial-create');
  changedPrefix.delete('BOARD.md');
  await assert.rejects(
    prefixFixture.adapter.create(),
    (error) => error.code === 'retry-ineligible'
      && /changed since its recovery record/.test(error.message),
  );
});

test('marks create ambiguous when recovery observation fails and rejects a mismatched result', async () => {
  let lists = 0;
  const observationFixture = fakeAdapter({
    graph: {
      list: async () => {
        lists += 1;
        if (lists > 1) throw new Error('cannot observe provider state');
        return new Map();
      },
      createFile: async () => { throw new Error('create response unavailable'); },
      read: async () => snapshot(),
    },
  });
  await assert.rejects(
    observationFixture.adapter.create(),
    (error) => error.code === 'create-ambiguous'
      && error.recovery.ambiguous === true,
  );

  const writes = [];
  const mismatchFixture = fakeAdapter({
    graph: {
      list: async () => new Map(),
      createFile: async (name) => { writes.push(name); },
      read: async () => ({
        ...snapshot(),
        boardSource: `${snapshot().boardSource}\n`,
      }),
    },
  });
  await assert.rejects(
    mismatchFixture.adapter.create(),
    (error) => error.code === 'provider-conflict'
      && /does not match the checked board files/.test(error.message),
  );
  assert.deepEqual(writes, oneDrive.FILE_NAMES);
});

test('covers the complete OneDrive adapter operation boundary', async () => {
  const fixture = fakeAdapter();
  const base = snapshot();

  assert.equal(await fixture.adapter.connect({
    clientId: '11111111-2222-3333-4444-555555555555',
  }), true);
  assert.deepEqual(
    await fixture.adapter.discover(),
    [{ id: 'approot', name: 'OneDrive app folder' }],
  );
  assert.deepEqual(await fixture.adapter.open({ id: 'approot' }), base);
  assert.deepEqual(await fixture.adapter.reload(), base);
  assert.equal(fixture.adapter.validate(base).bundleVersion, model.BUNDLE_FORMAT_VERSION);
  await assert.rejects(
    fixture.adapter.open({ id: 'another-target' }),
    (error) => error.code === 'unsupported-operation',
  );
  await assert.rejects(
    fixture.adapter.stageSave({}),
    /requires all three board files as a starting point/,
  );

  await assert.rejects(
    fixture.adapter.saveReviewed('not-the-current-review', true),
    (error) => error.code === 'review-expired',
  );
  const stage = await fixture.adapter.stageSave(saveRequest(base));
  await assert.rejects(
    fixture.adapter.saveReviewed(stage.operationId, true),
    (error) => error.code === 'retry-ineligible',
  );
  fixture.adapter.discardStagedSave();
  await assert.rejects(
    fixture.adapter.saveReviewed(stage.operationId),
    (error) => error.code === 'review-expired',
  );

  const saved = await fixture.adapter.save(saveRequest(base));
  assert.equal(saved.events.length, 1);
  assert.deepEqual(saved.events.map((event) => event.event), ['created']);
  await assert.rejects(
    fixture.adapter.export(),
    (error) => error.code === 'unsupported-operation',
  );
});
