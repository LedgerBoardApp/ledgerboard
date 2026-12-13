'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const model = require('../../src/webview/board-model.js');
const storage = require('../../src/webview/storage-contract.js');
const googleDrive = require('../../src/webview/google-drive-storage.js');
const {
  CURRENT_CONFIG,
  EMPTY_BOARD,
  HISTORY,
  boardWith,
  card,
} = require('../fixtures/board-fixtures.js');

function response(value, {
  status = 200,
  headers = {},
  text = false,
} = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get(name) {
        const entry = Object.entries(headers)
          .find(([candidate]) => candidate.toLowerCase() === name.toLowerCase());
        return entry?.[1] ?? null;
      },
    },
    json: async () => value,
    text: async () => text ? value : JSON.stringify(value),
  };
}

function initialBundle() {
  return {
    boardSource: EMPTY_BOARD,
    configSource: CURRENT_CONFIG,
    historySource: HISTORY,
  };
}

function authorizationUrl(state) {
  const url = new URL('https://accounts.google.com/oauth');
  url.searchParams.set('state', state);
  url.searchParams.set('scope', googleDrive.DRIVE_SCOPE);
  return url.toString();
}

function snapshot(revisions = {
  'BOARD.md': '7:rev-board:2026-01-01',
  'KANBAN-CONFIG.md': '3:rev-config:2026-01-01',
  'KANBAN-HISTORY.md': '9:rev-history:2026-01-01',
}) {
  return {
    ...initialBundle(),
    revision: {
      aggregate: googleDrive.FILE_NAMES.map((name) => revisions[name]).join('|'),
      files: { ...revisions },
    },
  };
}

function saveRequest(base) {
  return {
    base,
    nextBoardSource: boardWith(card({
      id: 'AO-001',
      title: 'Persist through Google Drive',
    })),
    nextConfigSource: base.configSource,
    saveBoard: true,
    saveConfig: false,
  };
}

function fakeAdapter(overrides = {}) {
  let stored = overrides.snapshot ?? snapshot();
  const calls = {
    creates: [],
    replacements: [],
    disconnects: 0,
    revokes: 0,
    resets: 0,
  };
  const graph = {
    read: async () => structuredClone(stored),
    readFile: async (name) => storage.bundleSource(stored, name),
    list: async () => new Map(googleDrive.FILE_NAMES.map((name) => [
      name,
      {
        id: `${name}-id`,
        name,
        version: stored.revision.files[name].split(':')[0],
        headRevisionId: stored.revision.files[name].split(':')[1],
        modifiedTime: stored.revision.files[name].split(':')[2],
      },
    ])),
    createFile: async (name, source) => {
      calls.creates.push({ name, source });
      return { id: `${name}-id`, name, version: '1', headRevisionId: 'new' };
    },
    replaceFile: async (name, source, revision) => {
      calls.replacements.push({ name, source, revision: structuredClone(revision) });
      if (name === 'BOARD.md') stored.boardSource = source;
      if (name === 'KANBAN-CONFIG.md') stored.configSource = source;
      if (name === 'KANBAN-HISTORY.md') stored.historySource = source;
      const [version] = stored.revision.files[name].split(':');
      stored.revision.files[name] = `${Number(version) + 1}:next:${name}`;
      stored.revision.aggregate = googleDrive.FILE_NAMES
        .map((fileName) => stored.revision.files[fileName]).join('|');
      return structuredClone(stored.revision);
    },
    reset: () => { calls.resets += 1; },
    ...overrides.graph,
  };
  const auth = {
    connect: async () => true,
    accessToken: async () => 'memory-only-token',
    revoke: async () => { calls.revokes += 1; },
    disconnect: async () => { calls.disconnects += 1; },
    ...overrides.auth,
  };
  const adapter = googleDrive.createAdapter({
    storage,
    model,
    auth,
    graph,
    initialBundle: Object.hasOwn(overrides, 'initialBundle')
      ? overrides.initialBundle
      : initialBundle(),
    archiveBundle: overrides.archiveBundle,
    operationPrefix: 'test-google-drive',
  });
  return {
    adapter,
    auth,
    calls,
    graph,
    stored: () => stored,
    replace: (next) => { stored = next; },
  };
}

test('does not stage a cancelled Google Drive review', async () => {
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

test('advertises truthful app-data capabilities without claiming conditional writes', () => {
  const { adapter } = fakeAdapter();

  assert.equal(adapter.descriptor.adapterId, googleDrive.ADAPTER_ID);
  assert.equal(googleDrive.DRIVE_SCOPE, 'https://www.googleapis.com/auth/drive.appdata');
  assert.deepEqual(adapter.descriptor.capabilities, {
    directoryPersistence: false,
    externalChangeDetection: false,
    revisions: true,
    offlineQueueing: false,
    deletion: false,
    multiFileTransactions: false,
    conditionalWrite: false,
  });
  assert.doesNotThrow(() => JSON.parse(JSON.stringify(adapter.descriptor)));
});

test('blocks a reviewed Drive replacement without starting a provider upload', async () => {
  const fixture = fakeAdapter();
  const review = await fixture.adapter.stageSave(saveRequest(snapshot()));

  await assert.rejects(
    fixture.adapter.saveReviewed(review.operationId),
    (error) => error.code === 'unsafe-provider-write'
      && error.notCommitted === true
      && error.canRetry === false,
  );
  assert.deepEqual(fixture.calls.replacements, []);
});

test('detects a Drive writer interleaving before rejecting the unsafe replacement', async () => {
  const base = snapshot();
  let listCalls = 0;
  let uploadStarted = false;
  const graph = googleDrive.createDriveTransport({
    storage,
    auth: { accessToken: async () => 'token' },
    retryAttempts: 1,
    fetchImpl: async (url) => {
      const requestUrl = String(url);
      if (requestUrl.includes('/files?')) {
        listCalls += 1;
        return response({ files: googleDrive.FILE_NAMES.map((name) => ({
          id: `${name}-id`,
          name,
          version: listCalls === 1 ? base.revision.files[name].split(':')[0] : '12',
          headRevisionId: listCalls === 1 ? base.revision.files[name].split(':')[1] : 'external',
          modifiedTime: listCalls === 1 ? base.revision.files[name].split(':')[2] : 'external',
        })) });
      }
      if (requestUrl.includes('/upload/drive/v3/')) {
        uploadStarted = true;
        throw new Error('An unsafe replacement must not start an upload.');
      }
      throw new Error(`Unexpected Drive request: ${requestUrl}`);
    },
  });

  await graph.list();
  await assert.rejects(
    graph.replaceFile('BOARD.md', `${base.boardSource}\n`, base.revision),
    (error) => error.code === 'revision-mismatch' && error.notCommitted === true,
  );
  assert.equal(uploadStarted, false);
});

test('refuses exact-origin broker authorization URLs without the sole app-data scope', async () => {
  for (const scope of [
    null,
    'https://www.googleapis.com/auth/drive',
    'https://www.googleapis.com/auth/drive.appdata https://www.googleapis.com/auth/drive.readonly',
  ]) {
    let popupOpened = false;
    const authorizationUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    authorizationUrl.searchParams.set('state', 'expected');
    if (scope) authorizationUrl.searchParams.set('scope', scope);
    const auth = googleDrive.createBrokerAuth({
      storage,
      windowObject: {
        location: { origin: 'https://ledgerboard.app' },
        open() {
          popupOpened = true;
          return null;
        },
        setTimeout: () => 1,
        clearTimeout() {},
        clearInterval() {},
      },
      fetchImpl: async (url) => String(url).endsWith('/sessions')
        ? response({
          authorizationUrl: authorizationUrl.toString(),
          sessionId: 'session',
          state: 'expected',
        })
        : response({}),
    });

    await assert.rejects(
      auth.connect({ brokerUrl: 'https://api.ledgerboard.app/google-drive' }),
      (error) => error.code === 'provider-error',
    );
    assert.equal(popupOpened, false, `Scope ${scope ?? 'missing'} must be rejected before popup.`);
  }
});

test('retries Drive 403 rate-limit reasons and distinguishes quota or permission failures', async () => {
  for (const reason of ['rateLimitExceeded', 'userRateLimitExceeded']) {
    let calls = 0;
    const delays = [];
    const graph = googleDrive.createDriveTransport({
      storage,
      auth: { accessToken: async () => 'token' },
      retryAttempts: 2,
      retryDelayMs: 5,
      sleep: async (milliseconds) => { delays.push(milliseconds); },
      fetchImpl: async () => {
        calls += 1;
        return calls === 1
          ? response({ error: { errors: [{ reason }] } }, { status: 403 })
          : response({ files: [] });
      },
    });

    assert.equal((await graph.list()).size, 0);
    assert.equal(calls, 2);
    assert.deepEqual(delays, [5]);
  }

  for (const [reason, code] of [
    ['storageQuotaExceeded', 'provider-quota-exceeded'],
    ['dailyLimitExceeded', 'provider-quota-exceeded'],
    ['insufficientFilePermissions', 'provider-access-denied'],
    ['domainPolicy', 'provider-access-denied'],
  ]) {
    let calls = 0;
    const graph = googleDrive.createDriveTransport({
      storage,
      auth: { accessToken: async () => 'token' },
      retryAttempts: 2,
      sleep: async () => assert.fail('Non-retryable Drive 403 must not be retried.'),
      fetchImpl: async () => {
        calls += 1;
        return response({ error: { errors: [{ reason }] } }, { status: 403 });
      },
    });
    await assert.rejects(graph.list(), (error) => error.code === code && error.canRetry === false);
    assert.equal(calls, 1);
  }
});

test('caps numeric and HTTP-date Retry-After values', async () => {
  for (const retryAfter of ['999999', 'Tue, 01 Jan 2999 00:00:01 GMT']) {
    let calls = 0;
    const delays = [];
    const graph = googleDrive.createDriveTransport({
      storage,
      auth: { accessToken: async () => 'token' },
      retryAttempts: 2,
      retryDelayMs: 10,
      sleep: async (milliseconds) => { delays.push(milliseconds); },
      fetchImpl: async () => {
        calls += 1;
        return calls === 1
          ? response({}, { status: 429, headers: { 'Retry-After': retryAfter } })
          : response({ files: [] });
      },
    });

    await graph.list();
    assert.deepEqual(delays, [30_000]);
  }
});

test('requires the reviewed LedgerBoard broker and rejects arbitrary origins', () => {
  assert.deepEqual(
    googleDrive.assertBrokerConfig({}),
    { brokerUrl: 'https://api.ledgerboard.app/google-drive' },
  );
  assert.deepEqual(
    googleDrive.assertBrokerConfig({ brokerUrl: 'https://api.ledgerboard.app/google-drive' }),
    { brokerUrl: 'https://api.ledgerboard.app/google-drive' },
  );
  assert.deepEqual(
    googleDrive.assertBrokerConfig({ brokerUrl: 'https://api.ledgerboard.app/google-drive/' }),
    { brokerUrl: 'https://api.ledgerboard.app/google-drive' },
  );
  for (const brokerUrl of [
    'https://api.ledgerboard.app/',
    'https://api.ledgerboard.app/other',
    'https://api.ledgerboard.app/google-drive?state=other',
    'https://api.ledgerboard.app/google-drive#other',
    'http://api.ledgerboard.app/',
    'https://example.com/',
    'https://api.ledgerboard.app.evil.example/',
    ['https://user', 'api.ledgerboard.app/'].join('@'),
  ]) {
    assert.throws(
      () => googleDrive.assertBrokerConfig({ brokerUrl }),
      /reviewed LedgerBoard Google Drive token broker/,
    );
  }
});

test('keeps the real connector disabled on an unreviewed application origin', async () => {
  const auth = googleDrive.createBrokerAuth({
    storage,
    windowObject: {
      location: { origin: 'https://example.com' },
    },
    fetchImpl: async () => assert.fail('An unreviewed origin must not contact the broker.'),
  });

  await assert.rejects(
    auth.connect({ brokerUrl: 'https://api.ledgerboard.app/google-drive' }),
    (error) => error.code === 'configuration-error',
  );
});

test('accepts OAuth completion only from the popup started for the session', async () => {
  const listeners = new Map();
  let popup;
  const windowObject = {
    location: { origin: 'https://ledgerboard.app', pathname: '/' },
    setTimeout: () => 1,
    clearTimeout() {},
    setInterval: undefined,
    clearInterval() {},
    addEventListener: (name, listener) => listeners.set(name, listener),
    removeEventListener: (name) => listeners.delete(name),
    open(url) {
      popup = { closed: false, close() {} };
      const state = new URL(url).searchParams.get('state');
      globalThis.queueMicrotask(() => {
        const listener = listeners.get('message');
        listener?.({
          origin: 'https://api.ledgerboard.app',
          source: windowObject,
          data: {
            type: 'ledgerboard-google-drive-oauth',
            sessionId: 'session',
            state,
            error: 'access_denied',
          },
        });
        listener?.({
          origin: 'https://api.ledgerboard.app',
          source: popup,
          data: {
            type: 'ledgerboard-google-drive-oauth',
            sessionId: 'session',
            state,
          },
        });
      });
      return popup;
    },
  };
  const auth = googleDrive.createBrokerAuth({
    storage,
    windowObject,
    fetchImpl: async (url) => String(url).endsWith('/sessions')
      ? response({
        authorizationUrl: authorizationUrl('expected'),
        sessionId: 'session',
        state: 'expected',
      })
      : response({ accessToken: 'memory-only-token', expiresIn: 300 }),
  });

  await assert.doesNotReject(
    auth.connect({ brokerUrl: 'https://api.ledgerboard.app/google-drive' }),
  );
});

test('creates a bundle only in an empty app-data folder and rejects a partial prefix for first open', async () => {
  const fixture = fakeAdapter({
    graph: {
      list: async () => new Map([
        ['BOARD.md', { id: 'board-id', name: 'BOARD.md', version: '1' }],
      ]),
      readFile: async () => initialBundle().boardSource,
    },
  });

  await assert.doesNotReject(fixture.adapter.create());
  assert.deepEqual(fixture.calls.creates.map((item) => item.name), [
    'KANBAN-CONFIG.md',
    'KANBAN-HISTORY.md',
  ]);

  const mismatched = fakeAdapter({
    graph: {
      list: async () => new Map([
        ['BOARD.md', { id: 'board-id', name: 'BOARD.md', version: '1' }],
      ]),
      readFile: async () => '# Different board\n',
      createFile: async () => assert.fail('A mismatched prefix must not be overwritten'),
    },
  });
  await assert.rejects(
    mismatched.adapter.create(),
    (error) => error.code === 'provider-conflict',
  );
});

test('uses browser and default clock/sleep paths when options are omitted', async () => {
  const originalWindow = globalThis.window;
  const originalFetch = globalThis.fetch;
  const listeners = new Map();
  globalThis.window = {
    location: { origin: 'https://ledgerboard.app', pathname: '/' },
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    clearInterval() {},
    addEventListener: (name, listener) => listeners.set(name, listener),
    removeEventListener: (name) => listeners.delete(name),
    open(url) {
      const state = new URL(url).searchParams.get('state');
      globalThis.queueMicrotask(() => listeners.get('message')?.({
        origin: 'https://api.ledgerboard.app',
        data: {
          type: 'ledgerboard-google-drive-oauth',
          sessionId: 'session',
          state,
        },
      }));
      return { closed: false, close() {} };
    },
  };
  let requests = 0;
  globalThis.fetch = async (url) => {
    requests += 1;
    if (String(url).endsWith('/sessions')) {
      return response({
        authorizationUrl: authorizationUrl('state'),
        sessionId: 'session',
        state: 'state',
      });
    }
    return response({ accessToken: 'default-fetch-token', expiresIn: 120 });
  };
  try {
    const auth = googleDrive.createBrokerAuth({ storage });
    await auth.connect({ brokerUrl: 'https://api.ledgerboard.app/google-drive' });
    assert.equal(await auth.accessToken(), 'default-fetch-token');
    assert.equal(googleDrive.captureOAuthCallback(globalThis.window), false);
    assert.ok(requests >= 2);
  } finally {
    globalThis.window = originalWindow;
    globalThis.fetch = originalFetch;
  }

  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    if (fetchCalls === 1) throw new Error('transient');
    return response({ files: [] });
  };
  try {
    const graph = googleDrive.createDriveTransport({
      storage,
      auth: { accessToken: async () => 'token' },
      retryAttempts: 2,
      retryDelayMs: 1,
    });
    assert.equal((await graph.list()).size, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('covers retry date fallback and missing Drive metadata/content paths', async () => {
  let retries = 0;
  const graph = googleDrive.createDriveTransport({
    storage,
    auth: { accessToken: async () => 'token' },
    retryAttempts: 2,
    retryDelayMs: 1,
    sleep: async () => undefined,
    fetchImpl: async () => {
      retries += 1;
      if (retries === 1) {
        return {
          ok: false,
          status: 429,
          headers: { get: () => 'not-a-retry-date' },
          json: async () => ({}),
          text: async () => '',
        };
      }
      return response({ files: [] });
    },
  });
  assert.equal((await graph.list()).size, 0);

  const missing = googleDrive.createDriveTransport({
    storage,
    auth: { accessToken: async () => 'token' },
    fetchImpl: async () => response({ files: [
      { id: 'other', name: 'KANBAN-CONFIG.md', version: '1' },
    ] }),
  });
  await assert.rejects(missing.read(), (error) => error.code === 'missing-bundle-file');
});

test('blocks unchanged Drive replacement and resets only local transport state', async () => {
  const base = snapshot();
  const files = googleDrive.FILE_NAMES.map((name) => ({
    id: `${name}-id`,
    name,
    version: base.revision.files[name].split(':')[0],
    headRevisionId: base.revision.files[name].split(':')[1],
    modifiedTime: base.revision.files[name].split(':')[2],
  }));
  let listCalls = 0;
  let uploadStarted = false;
  const graph = googleDrive.createDriveTransport({
    storage,
    auth: { accessToken: async () => 'token' },
    retryAttempts: 1,
    fetchImpl: async (url) => {
      const requestUrl = String(url);
      if (requestUrl.includes('/files?')) {
        listCalls += 1;
        return response({ files });
      }
      if (requestUrl.includes('/upload/drive/v3/files/')) {
        uploadStarted = true;
        throw new Error('Replacement must not start an upload.');
      }
      throw new Error(`Unexpected Drive request: ${requestUrl}`);
    },
  });
  await graph.list();
  await assert.rejects(
    graph.replaceFile('BOARD.md', `${base.boardSource}\n`, base.revision),
    (error) => error.code === 'unsafe-provider-write' && error.notCommitted === true,
  );
  assert.equal(uploadStarted, false);
  graph.reset();
  await graph.list();
  assert.equal(listCalls, 3);
});

test('rejects an empty Drive replacement before reading or uploading', async () => {
  const base = snapshot();
  let requestCount = 0;
  const graph = googleDrive.createDriveTransport({
    storage,
    auth: { accessToken: async () => 'token' },
    fetchImpl: async () => {
      requestCount += 1;
      throw new Error('Empty replacements must not make a request.');
    },
  });

  await assert.rejects(
    graph.replaceFile('BOARD.md', '', base.revision),
    (error) => error.code === 'validation-failure' && error.notCommitted === true,
  );
  assert.equal(requestCount, 0);
});

test('detects a changed Drive head revision without starting a replacement', async () => {
  const base = snapshot();
  let listCalls = 0;
  let uploadStarted = false;
  const graph = googleDrive.createDriveTransport({
    storage,
    auth: { accessToken: async () => 'token' },
    retryAttempts: 1,
    fetchImpl: async (url) => {
      const requestUrl = String(url);
      if (requestUrl.includes('/files?')) {
        listCalls += 1;
        return response({ files: googleDrive.FILE_NAMES.map((name) => ({
          id: `${name}-id`,
          name,
          version: base.revision.files[name].split(':')[0],
          headRevisionId: listCalls === 1
            ? base.revision.files[name].split(':')[1]
            : `external-${name}`,
          modifiedTime: base.revision.files[name].split(':')[2],
        })) });
      }
      if (requestUrl.includes('/upload/drive/v3/')) {
        uploadStarted = true;
        throw new Error('Stale replacement must not start an upload.');
      }
      throw new Error(`Unexpected Drive request: ${requestUrl}`);
    },
  });

  await graph.list();
  await assert.rejects(
    graph.replaceFile('BOARD.md', `${base.boardSource}\n`, base.revision),
    (error) => error.code === 'revision-mismatch' && error.notCommitted === true,
  );
  assert.equal(uploadStarted, false);
});

test('treats a missing Drive item as a stale conflict before replacement', async () => {
  const base = snapshot();
  let listCalls = 0;
  const graph = googleDrive.createDriveTransport({
    storage,
    auth: { accessToken: async () => 'token' },
    retryAttempts: 1,
    fetchImpl: async (url) => {
      const requestUrl = String(url);
      if (requestUrl.includes('/files?')) {
        listCalls += 1;
        return response({
          files: googleDrive.FILE_NAMES
            .filter((name) => listCalls === 1 || name !== 'BOARD.md')
            .map((name) => ({
              id: `${name}-id`,
              name,
              version: base.revision.files[name].split(':')[0],
              headRevisionId: base.revision.files[name].split(':')[1],
              modifiedTime: base.revision.files[name].split(':')[2],
            })),
        });
      }
      throw new Error('Missing-item checks must not start an upload.');
    },
  });

  await graph.list();
  await assert.rejects(
    graph.replaceFile('BOARD.md', `${base.boardSource}\n`, base.revision),
    (error) => error.code === 'missing-bundle-file',
  );
});

test('covers creation recovery observation failure without creating a write recovery path', async () => {
  const base = initialBundle();
  let listCalls = 0;
  const state = new Map();
  const fixture = fakeAdapter({
    initialBundle: base,
    graph: {
      list: async () => {
        listCalls += 1;
        if (listCalls === 2) throw new Error('observation unavailable');
        return new Map(state);
      },
      read: async () => base,
      readFile: async (name) => state.get(name).content,
      createFile: async (name, source) => {
        state.set(name, { id: `${name}-id`, name, version: '1', content: source });
        throw new Error('lost acknowledgement');
      },
      replaceFile: async () => assert.fail('Creation must not replace'),
    },
  });
  await assert.rejects(
    fixture.adapter.create(),
    (error) => error.code === 'create-ambiguous' && error.recovery.ambiguous,
  );
  await assert.rejects(
    fixture.adapter.create(),
    (error) => error.code === 'retry-ineligible',
  );

  const changed = fakeAdapter();
  const stage = await changed.adapter.stageSave(saveRequest(snapshot()));
  await assert.rejects(
    changed.adapter.saveReviewed(stage.operationId),
    (error) => error.code === 'unsafe-provider-write' && error.recovery === null,
  );
  assert.equal(changed.adapter.stagedRecovery, undefined);
  assert.equal(changed.calls.replacements.length, 0);
});

test('covers broker defaults, missing configuration, and popup duplicate completion', async () => {
  assert.throws(
    () => googleDrive.createBrokerAuth(),
    /requires window and fetch/,
  );
  assert.deepEqual(
    googleDrive.assertBrokerConfig({}),
    { brokerUrl: 'https://api.ledgerboard.app/google-drive' },
  );
  assert.throws(
    () => googleDrive.assertBrokerConfig({ brokerUrl: 42 }),
    /HTTPS Google Drive broker URL/,
  );

  const authWithoutBroker = googleDrive.createBrokerAuth({
    storage,
    windowObject: { location: { origin: 'https://ledgerboard.app', pathname: '/' } },
    fetchImpl: async () => assert.fail('No broker should be contacted'),
  });
  await assert.rejects(
    authWithoutBroker.accessToken({ interactive: true }),
    (error) => error.code === 'configuration-error',
  );

  assert.equal(googleDrive.captureOAuthCallback(), false);
});

test('covers broker refresh failure, fallback expiry, revoke, and malformed claims', async () => {
  const listeners = new Map();
  let now = 1_000;
  let tokenCalls = 0;
  const windowObject = {
    location: { origin: 'https://ledgerboard.app', pathname: '/' },
    setTimeout: () => 1,
    clearTimeout() {},
    setInterval: undefined,
    clearInterval() {},
    addEventListener: (name, listener) => listeners.set(name, listener),
    removeEventListener: (name) => listeners.delete(name),
    open(url) {
      const state = new URL(url).searchParams.get('state');
      globalThis.queueMicrotask(() => listeners.get('message')?.({
        origin: 'https://api.ledgerboard.app',
        data: {
          type: 'ledgerboard-google-drive-oauth',
          sessionId: 'session',
          state,
        },
      }));
      return { closed: false };
    },
  };
  const auth = googleDrive.createBrokerAuth({
    storage,
    windowObject,
    now: () => now,
    fetchImpl: async (url) => {
      if (String(url).endsWith('/sessions')) {
        return response({
          authorizationUrl: authorizationUrl('state'),
          sessionId: 'session',
          state: 'state',
        });
      }
      if (String(url).endsWith('/revoke')) return response({});
      tokenCalls += 1;
      if (tokenCalls === 1) return response({ accessToken: 'token' });
      if (tokenCalls === 2) return response({ accessToken: '' });
      return response({ accessToken: 'refreshed', expiresIn: 120 });
    },
  });
  await auth.connect({ brokerUrl: 'https://api.ledgerboard.app/google-drive' });
  now += 271_000;
  await assert.rejects(
    auth.accessToken(),
    (error) => error.code === 'reconnect-required',
  );
  await assert.doesNotReject(auth.accessToken({ interactive: true }));
  await auth.revoke();
});

test('handles Drive response header fallbacks, retries, and generic errors', async () => {
  const attempts = [];
  const graph = googleDrive.createDriveTransport({
    storage,
    auth: { accessToken: async () => 'token' },
    retryAttempts: 2,
    retryDelayMs: 5,
    sleep: async (value) => attempts.push(value),
    fetchImpl: async () => {
      if (attempts.length === 0) throw new Error('offline detail');
      return response({ files: [] });
    },
  });
  assert.equal((await graph.list()).size, 0);
  assert.deepEqual(attempts, [5]);

  const plainHeaders = googleDrive.createDriveTransport({
    storage,
    auth: { accessToken: async () => 'token' },
    retryAttempts: 2,
    retryDelayMs: 3,
    sleep: async () => undefined,
    fetchImpl: async () => ({
      ok: false,
      status: 429,
      headers: { 'Retry-After': '1' },
      json: async () => ({}),
    }),
  });
  await assert.rejects(
    plainHeaders.list(),
    (error) => error.code === 'provider-rate-limited',
  );
});

test('rejects missing and stale Drive revisions before replacement', async () => {
  const base = snapshot();
  const files = googleDrive.FILE_NAMES.map((name) => ({
    id: `${name}-id`,
    name,
    version: base.revision.files[name].split(':')[0],
    headRevisionId: name,
    modifiedTime: 'time',
  }));
  const graph = googleDrive.createDriveTransport({
    storage,
    auth: { accessToken: async () => 'token' },
    retryAttempts: 1,
    fetchImpl: async (url, options = {}) => {
      const requestUrl = String(url);
      if (requestUrl.includes('/files?')) return response({ files });
      if (requestUrl.includes('/upload/drive/v3/files/')) {
        return response({}, { headers: { Location: 'https://www.googleapis.com/upload/session' } });
      }
      if (requestUrl.endsWith('/session')) {
        if (options.headers?.['Content-Length'] === '0') {
          return response({}, { status: 308, headers: { Range: 'invalid' } });
        }
        return response({}, { status: 308, headers: { Range: 'bytes=0-0' } });
      }
      return response(storage.bundleSource(base, googleDrive.FILE_NAMES.find((name) =>
        requestUrl.includes(encodeURIComponent(`${name}-id`)))), { text: true });
    },
  });
  await graph.list();
  await assert.rejects(
    graph.replaceFile('BOARD.md', base.boardSource, { files: {} }),
    (error) => error.code === 'missing-bundle-file',
  );
  await assert.rejects(
    graph.replaceFile('BOARD.md', '', base.revision),
    (error) => error.code === 'validation-failure',
  );
  await assert.rejects(
    graph.replaceFile('BOARD.md', `${base.boardSource}\n`, base.revision),
    (error) => error.code === 'revision-mismatch' && error.notCommitted === true,
  );
});

test('records changed, ambiguous, and failed partial creation recovery paths', async () => {
  const base = initialBundle();
  const state = new Map();
  let mode = 'known';
  const graph = {
    list: async () => new Map(state),
    read: async () => base,
    readFile: async (name) => state.get(name).content,
    createFile: async (name, source) => {
      if (name === 'BOARD.md') {
        state.set(name, { id: `${name}-id`, name, version: '1', content: source });
        return;
      }
      if (name === 'KANBAN-CONFIG.md') {
        if (mode === 'known') {
          mode = 'ambiguous';
          throw new Error('not committed');
        }
        if (mode === 'ambiguous') {
          throw new Error('lost acknowledgement');
        }
      }
      state.set(name, { id: `${name}-id`, name, version: '1', content: source });
    },
    replaceFile: async () => assert.fail('Creation must not replace'),
  };
  const fixture = fakeAdapter({ graph, initialBundle: base });

  await assert.rejects(
    fixture.adapter.create(),
    (error) => error.code === 'partial-create'
      && error.recovery?.createdFiles.join(',') === 'BOARD.md',
  );
  state.get('BOARD.md').content = '# externally changed';
  await assert.rejects(
    fixture.adapter.create(),
    (error) => error.code === 'provider-conflict'
      || error.code === 'retry-ineligible',
  );
});

test('keeps replacement blocked without creating partial-write recovery', async () => {
  const fixture = fakeAdapter();
  const base = snapshot();
  const stage = await fixture.adapter.stageSave(saveRequest(base));
  await assert.rejects(
    fixture.adapter.saveReviewed(stage.operationId),
    (error) => error.code === 'unsafe-provider-write' && error.canRetry === false,
  );
  assert.equal(fixture.calls.replacements.length, 0);
  assert.equal(fixture.adapter.stagedRecovery, undefined);
  const secondReview = await fixture.adapter.stageSave(saveRequest(base));
  await assert.rejects(
    fixture.adapter.saveReviewed(stage.operationId, false),
    (error) => error.code === 'review-expired',
  );
  await assert.rejects(
    fixture.adapter.saveReviewed(secondReview.operationId, true),
    (error) => error.code === 'retry-ineligible',
  );
});

test('covers broker configure, popup response, refresh, and revoke edge branches', async () => {
  const listeners = new Map();
  let now = 1_000;
  let authorize = 0;
  let tokenCalls = 0;
  const windowObject = {
    location: { origin: 'https://ledgerboard.app', pathname: '/' },
    setTimeout: () => 1,
    clearTimeout() {},
    setInterval: undefined,
    clearInterval() {},
    addEventListener: (name, listener) => listeners.set(name, listener),
    removeEventListener: (name) => listeners.delete(name),
    open(url) {
      authorize += 1;
      const state = new URL(url).searchParams.get('state');
      globalThis.queueMicrotask(() => listeners.get('message')?.({
        origin: 'https://example.com',
        data: {
          type: 'ledgerboard-google-drive-oauth',
          sessionId: 'session',
          state,
        },
      }));
      globalThis.queueMicrotask(() => listeners.get('message')?.({
        origin: 'https://api.ledgerboard.app',
        data: {
          type: 'ledgerboard-google-drive-oauth',
          sessionId: 'wrong',
          state,
        },
      }));
      globalThis.queueMicrotask(() => {
        const listener = listeners.get('message');
        listener?.({
          origin: 'https://api.ledgerboard.app',
          data: {
            type: 'ledgerboard-google-drive-oauth',
            sessionId: 'session',
            state,
          },
        });
        listener?.({
          origin: 'https://api.ledgerboard.app',
          data: {
            type: 'ledgerboard-google-drive-oauth',
            sessionId: 'session',
            state,
          },
        });
      });
      return { closed: false, close() {} };
    },
  };
  const requests = [];
  const auth = googleDrive.createBrokerAuth({
    storage,
    windowObject,
    now: () => now,
    fetchImpl: async (url) => {
      requests.push(String(url));
      if (String(url).endsWith('/sessions')) {
        const expectedState = `state-${authorize + 1}`;
        return response({
          authorizationUrl: authorizationUrl(expectedState),
          sessionId: 'session',
          state: expectedState,
        });
      }
      tokenCalls += 1;
      if (tokenCalls === 2) return response({ accessToken: 'refreshed', expiresIn: 120 });
      if (String(url).endsWith('/revoke')) return response({});
      return response({ accessToken: 'initial', expiresIn: 1 });
    },
  });
  await auth.connect({ brokerUrl: 'https://api.ledgerboard.app/google-drive' });
  now += 31_000;
  assert.equal(await auth.accessToken(), 'refreshed');
  now += 100_000;
  assert.equal(await auth.accessToken({ interactive: true }), 'initial');
  await auth.revoke();
  assert.ok(requests.some((url) => url.endsWith('/revoke')));
});

test('retries Drive network requests and maps generic/JSON-independent provider responses', async () => {
  let networkCalls = 0;
  const delays = [];
  const graph = googleDrive.createDriveTransport({
    storage,
    auth: { accessToken: async () => 'token' },
    retryAttempts: 2,
    retryDelayMs: 7,
    sleep: async (value) => { delays.push(value); },
    fetchImpl: async () => {
      networkCalls += 1;
      if (networkCalls === 1) throw new Error('network detail');
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => ({ files: [] }),
        text: async () => '',
      };
    },
  });
  assert.equal((await graph.list()).size, 0);
  assert.deepEqual(delays, [7]);

  const generic = googleDrive.createDriveTransport({
    storage,
    auth: { accessToken: async () => 'token' },
    fetchImpl: async () => ({
      ok: false,
      status: 418,
      headers: {},
      json: async () => ({}),
      text: async () => '',
    }),
  });
  await assert.rejects(generic.list(), (error) => error.code === 'provider-error');
});

test('never contacts a Drive upload endpoint for a reviewed replacement', async () => {
  const base = snapshot();
  const files = googleDrive.FILE_NAMES.map((name) => ({
    id: `${name}-id`,
    name,
    version: base.revision.files[name].split(':')[0],
    headRevisionId: base.revision.files[name].split(':')[1],
    modifiedTime: base.revision.files[name].split(':')[2],
  }));
  let writeRequests = 0;
  const graph = googleDrive.createDriveTransport({
    storage,
    auth: { accessToken: async () => 'token' },
    retryAttempts: 1,
    fetchImpl: async (url, options = {}) => {
      const requestUrl = String(url);
      if (requestUrl.includes('/files?')) return response({ files });
      if (options.method !== 'GET' || requestUrl.includes('/upload/drive/v3/')) writeRequests += 1;
      throw new Error(`Unexpected provider request: ${requestUrl}`);
    },
  });
  await graph.list();
  await assert.rejects(
    graph.replaceFile('BOARD.md', `${base.boardSource}\n`, base.revision),
    (error) => error.code === 'unsafe-provider-write',
  );
  assert.equal(writeRequests, 0);
});

test('guards every adapter review/recovery operation and unsupported target/export path', async () => {
  const fixture = fakeAdapter();
  await assert.rejects(fixture.adapter.stageSave({}), TypeError);
  await assert.rejects(
    fixture.adapter.saveReviewed('unknown'),
    (error) => error.code === 'review-expired',
  );

  const base = snapshot();
  const stage = await fixture.adapter.stageSave(saveRequest(base));
  await assert.rejects(
    fixture.adapter.saveReviewed(stage.operationId),
    (error) => error.code === 'unsafe-provider-write',
  );
  assert.equal(fixture.calls.replacements.length, 0);
  assert.equal(fixture.adapter.stagedRecovery, undefined);
  await assert.doesNotReject(fixture.adapter.stageSave(saveRequest(base)));

  fixture.adapter.discardStagedSave();
  assert.deepEqual(await fixture.adapter.discover(), [
    { id: 'appDataFolder', name: 'Google Drive app data' },
  ]);
  await assert.rejects(
    fixture.adapter.open({ id: 'other', name: 'Other' }),
    (error) => error.code === 'unsupported-operation',
  );
  await assert.rejects(
    fixture.adapter.save(saveRequest(base)),
    (error) => error.code === 'unsupported-operation',
  );
  assert.deepEqual(await fixture.adapter.reload(), fixture.stored());
});

test('handles failed and changed partial creation recovery states', async () => {
  const base = initialBundle();
  const state = new Map();
  let fail = true;
  const graph = {
    list: async () => new Map(state),
    read: async () => base,
    readFile: async (name) => state.get(name).content,
    createFile: async (name, source) => {
      if (fail && name === 'KANBAN-CONFIG.md') {
        fail = false;
        throw new Error('not committed');
      }
      state.set(name, { id: `${name}-id`, name, version: '1', content: source });
    },
    replaceFile: async () => assert.fail('Creation must not replace'),
  };
  const fixture = fakeAdapter({ graph, initialBundle: base });
  await assert.rejects(
    fixture.adapter.create(),
    (error) => error.code === 'partial-create'
      && error.recovery.createdFiles.join(',') === 'BOARD.md',
  );

  state.get('BOARD.md').content = '# changed externally';
  await assert.rejects(
    fixture.adapter.create(),
    (error) => error.code === 'provider-conflict'
      || error.code === 'retry-ineligible',
  );
});

test('stages a reviewed Drive replacement but blocks unsafe publication and stale revisions', async () => {
  const fixture = fakeAdapter();
  const base = snapshot();
  await fixture.adapter.connect({ brokerUrl: 'https://api.ledgerboard.app/google-drive' });
  const review = await fixture.adapter.stageSave(saveRequest(base));

  assert.deepEqual(review.changedFiles, ['BOARD.md', 'KANBAN-HISTORY.md']);
  assert.equal(review.events.length, 1);
  assert.equal(review.events[0].at, review.eventTimestamp);
  await assert.rejects(
    fixture.adapter.saveReviewed(review.operationId),
    (error) => error.code === 'unsafe-provider-write' && error.notCommitted === true,
  );
  assert.equal(fixture.calls.replacements.length, 0);

  const stale = structuredClone(base);
  stale.revision.files['BOARD.md'] = '8:external:newer';
  stale.revision.aggregate = googleDrive.FILE_NAMES
    .map((name) => stale.revision.files[name]).join('|');
  fixture.replace(stale);
  await assert.rejects(
    fixture.adapter.saveReviewed(review.operationId),
    (error) => error.code === 'stale-conflict'
      && error.changedFiles.includes('BOARD.md'),
  );
  await assert.rejects(
    fixture.adapter.stageSave(saveRequest(base)),
    (error) => error.code === 'stale-conflict'
      && error.changedFiles.includes('BOARD.md'),
  );
});

test('blocks an unchanged reviewed Drive operation without claiming success', async () => {
  const fixture = fakeAdapter();
  const base = snapshot();
  const review = await fixture.adapter.stageSave({
    base,
    nextBoardSource: base.boardSource,
    nextConfigSource: base.configSource,
    saveBoard: false,
    saveConfig: false,
  });
  assert.deepEqual(review.changedFiles, []);

  await assert.rejects(
    fixture.adapter.saveReviewed(review.operationId),
    (error) => error.code === 'unsafe-provider-write' && error.notCommitted === true,
  );
  assert.equal(fixture.calls.replacements.length, 0);
});

test('refuses an unreviewed Google Drive save for the non-conditional adapter', async () => {
  const fixture = fakeAdapter();
  await assert.rejects(
    fixture.adapter.save(saveRequest(snapshot())),
    (error) => error.code === 'unsupported-operation',
  );
  assert.equal(fixture.calls.replacements.length, 0);
});

test('uses a broker session popup and stores only a current-tab token', async () => {
  const listeners = new Map();
  let authorizeUrl = "";
  let now = 1_000;
  const requests = [];
  const windowObject = {
    location: { origin: "https://ledgerboard.app", pathname: "/" },
    setTimeout,
    clearTimeout,
    clearInterval,
    setInterval: () => 1,
    addEventListener: (name, listener) => listeners.set(name, listener),
    removeEventListener: (name, listener) => {
      if (listeners.get(name) === listener) listeners.delete(name);
    },
    open(url) {
      authorizeUrl = String(url);
      globalThis.queueMicrotask(() => listeners.get("message")?.({
        origin: "https://api.ledgerboard.app",
        data: {
          type: "ledgerboard-google-drive-oauth",
          sessionId: "session-1",
          state: "broker-state",
        },
      }));
      return { closed: false, close() {} };
    },
  };
  const auth = googleDrive.createBrokerAuth({
    storage,
    windowObject,
    now: () => now,
    fetchImpl: async (url, options) => {
      requests.push({ url: String(url), options });
      if (String(url).endsWith("/sessions")) {
        return response({
          authorizationUrl: authorizationUrl('broker-state'),
          sessionId: "session-1",
          state: "broker-state",
        });
      }
      return response({ accessToken: "private-memory-token", expiresIn: 120 });
    },
  });

  await auth.connect({ brokerUrl: "https://api.ledgerboard.app/google-drive" });
  assert.equal(await auth.accessToken(), "private-memory-token");
  assert.match(authorizeUrl, /^https:\/\/accounts\.google\.com/);
  assert.equal(requests[0].options.credentials, "include");
  assert.doesNotMatch(JSON.stringify(auth), /private-memory-token|session-1/);

  now += 91_000;
  assert.equal(await auth.accessToken(), "private-memory-token");
  assert.equal(
    requests.filter(({ url }) => url.endsWith("/sessions/session-1/token")).length,
    2,
  );
  await auth.disconnect();
  assert.equal(auth.configured, false);
});

test('normalizes broker denial, popup block, and rate-limited token failures', async () => {
  const blockedRequests = [];
  const blockedWindow = {
    location: { origin: "https://ledgerboard.app", pathname: "/" },
    setTimeout,
    clearTimeout,
    open: () => null,
  };
  const blocked = googleDrive.createBrokerAuth({
    storage,
    windowObject: blockedWindow,
    fetchImpl: async (url) => {
      blockedRequests.push(String(url));
      return response({
        authorizationUrl: authorizationUrl('x'),
        sessionId: "session",
        state: "x",
      });
    },
  });
  await assert.rejects(
    blocked.connect({ brokerUrl: "https://api.ledgerboard.app/google-drive" }),
    (error) => error.code === "reconnect-required",
  );
  assert.ok(
    blockedRequests.some((url) => url.endsWith('/sessions/session/revoke')),
    'A blocked popup must still revoke the challenged broker session.',
  );

  const cleanupFailure = googleDrive.createBrokerAuth({
    storage,
    windowObject: blockedWindow,
    fetchImpl: async (url) => String(url).endsWith('/sessions')
      ? response({
        authorizationUrl: authorizationUrl('x'),
        sessionId: "cleanup-session",
        state: "x",
      })
      : response({}, { status: 503 }),
  });
  await assert.rejects(
    cleanupFailure.connect({ brokerUrl: "https://api.ledgerboard.app/google-drive" }),
    (error) => error.code === "provider-unavailable"
      && error.canRetry === true,
  );

  const rateLimited = googleDrive.createBrokerAuth({
    storage,
    windowObject: {
      location: { origin: "https://ledgerboard.app", pathname: "/" },
    },
    fetchImpl: async () => response({}, { status: 429 }),
  });
  await assert.rejects(
    rateLimited.connect({ brokerUrl: "https://api.ledgerboard.app/google-drive" }),
    (error) => error.code === "provider-unavailable",
  );
});

test('lists only canonical app-data items and detects duplicate revisions', async () => {
  const files = [
    { id: 'b', name: 'BOARD.md', version: '4', headRevisionId: 'rb', modifiedTime: '2026-01-01' },
    { id: 'c', name: 'KANBAN-CONFIG.md', version: '5', headRevisionId: 'rc', modifiedTime: '2026-01-01' },
    { id: 'h', name: 'KANBAN-HISTORY.md', version: '6', headRevisionId: 'rh', modifiedTime: '2026-01-01' },
    { id: 'x', name: 'unrelated.txt', version: '1' },
  ];
  const graph = googleDrive.createDriveTransport({
    storage,
    auth: { accessToken: async () => 'memory-token' },
    fetchImpl: async (url) => {
      assert.match(String(url), /spaces=appDataFolder/);
      return response({ files });
    },
  });
  const entries = await graph.list();
  assert.deepEqual([...entries.keys()], [...googleDrive.FILE_NAMES]);

  files.push({ ...files[0], id: 'duplicate' });
  await assert.rejects(graph.list(), (error) => error.code === 'provider-conflict');
});

test('reads a complete Drive bundle twice and returns a verified snapshot', async () => {
  const base = snapshot();
  const metadata = googleDrive.FILE_NAMES.map((name) => ({
    id: `${name}-id`,
    name,
    version: base.revision.files[name].split(':')[0],
    headRevisionId: base.revision.files[name].split(':')[1],
    modifiedTime: base.revision.files[name].split(':')[2],
  }));
  let listCalls = 0;
  const graph = googleDrive.createDriveTransport({
    storage,
    auth: { accessToken: async () => 'memory-token' },
    fetchImpl: async (url) => {
      const requestUrl = String(url);
      if (requestUrl.includes('/files?')) {
        listCalls += 1;
        return response({ files: metadata });
      }
      const name = googleDrive.FILE_NAMES.find((candidate) =>
        requestUrl.includes(`/files/${encodeURIComponent(`${candidate}-id`)}?alt=media`));
      assert.ok(name, `Unexpected Drive content request: ${requestUrl}`);
      return response(storage.bundleSource(base, name), { text: true });
    },
  });

  assert.deepEqual(await graph.read(), base);
  assert.equal(listCalls, 2);
});

test('maps Drive provider errors without leaking token or provider account detail', async () => {
  const cases = [
    [401, 'reconnect-required'],
    [403, 'provider-access-denied'],
    [404, 'missing-provider-item'],
    [409, 'revision-mismatch'],
    [429, 'provider-rate-limited'],
    [503, 'provider-unavailable'],
  ];
  for (const [status, code] of cases) {
    const graph = googleDrive.createDriveTransport({
      storage,
      auth: { accessToken: async () => 'private-token' },
      retryAttempts: 1,
      fetchImpl: async () => response({}, { status }),
    });
    await assert.rejects(
      graph.list(),
      (error) => {
        assert.equal(error.code, code);
        assert.doesNotMatch(
          JSON.stringify(storage.serializeError(error)),
          /private-token|account|email/i,
        );
        return true;
      },
    );
  }

  const malformedReason = googleDrive.createDriveTransport({
    storage,
    auth: { accessToken: async () => 'private-token' },
    retryAttempts: 1,
    fetchImpl: async () => ({
      ok: false,
      status: 403,
      headers: { get: () => null },
      json: async () => { throw new Error('private provider detail'); },
    }),
  });
  await assert.rejects(
    malformedReason.list(),
    (error) => error.code === 'provider-access-denied'
      && !error.message.includes('private provider detail'),
  );

  const failedRequests = googleDrive.createDriveTransport({
    storage,
    auth: { accessToken: async () => 'private-token' },
    retryAttempts: 1,
    fetchImpl: async () => { throw new Error('private network detail'); },
  });
  await assert.rejects(
    failedRequests.list(),
    (error) => error.code === 'offline-pending'
      && !error.message.includes('private network detail'),
  );
});

test('blocks reviewed Drive replacement without issuing a resumable request or leaking the token', async () => {
  const base = snapshot();
  const files = {
    'BOARD.md': { id: 'board-id' },
    'KANBAN-CONFIG.md': { id: 'config-id' },
    'KANBAN-HISTORY.md': { id: 'history-id' },
  };
  for (const [name, item] of Object.entries(files)) {
    const [version, headRevisionId, modifiedTime] = base.revision.files[name].split(':');
    Object.assign(item, { version, headRevisionId, modifiedTime });
  }
  const requests = [];
  const graph = googleDrive.createDriveTransport({
    storage,
    auth: { accessToken: async () => 'memory-token' },
    fetchImpl: async (url, options = {}) => {
      requests.push({ url: String(url), options });
      const requestUrl = String(url);
      if (requestUrl.includes('/files?')) {
        return response({ files: googleDrive.FILE_NAMES.map((name) => ({ name, ...files[name] })) });
      }
      throw new Error(`Unexpected request: ${requestUrl}`);
    },
  });
  await graph.list();
  await assert.rejects(
    graph.replaceFile('BOARD.md', `${base.boardSource}\n`, base.revision),
    (error) => error.code === 'unsafe-provider-write',
  );
  assert.equal(requests.some((request) => request.url.includes('/upload/drive/v3/')), false);
  assert.equal(requests.every((request) => request.options.method === 'GET'), true);
});

test('reports any Drive replacement as not committed and never claims Saved', async () => {
  const base = snapshot();
  const item = {
    id: 'board-id',
    name: 'BOARD.md',
    version: base.revision.files['BOARD.md'].split(':')[0],
    headRevisionId: base.revision.files['BOARD.md'].split(':')[1],
    modifiedTime: base.revision.files['BOARD.md'].split(':')[2],
  };
  const graph = googleDrive.createDriveTransport({
    storage,
    auth: { accessToken: async () => 'memory-token' },
    retryAttempts: 1,
    fetchImpl: async (url, options = {}) => {
      const requestUrl = String(url);
      if (requestUrl.includes('/files?')) return response({ files: [item] });
      assert.equal(options.method, 'GET');
      throw new Error(`Unexpected request: ${requestUrl}`);
    },
  });
  await graph.list();
  await assert.rejects(
    graph.replaceFile('BOARD.md', `${base.boardSource}\n`, base.revision),
    (error) => {
      assert.equal(error.code, 'unsafe-provider-write');
      assert.equal(error.notCommitted, true);
      assert.equal(error.canRetry, false);
      return true;
    },
  );
});

test('does not create shared save recovery for an unsupported Drive replacement', async () => {
  const fixture = fakeAdapter();
  const review = await fixture.adapter.stageSave(saveRequest(snapshot()));

  await assert.rejects(
    fixture.adapter.saveReviewed(review.operationId),
    (error) => {
      assert.equal(error.code, 'unsafe-provider-write');
      assert.equal(error.canRetry, false);
      assert.equal(error.recovery, null);
      return true;
    },
  );
  assert.equal(fixture.adapter.stagedRecovery, undefined);
});

test('keeps broker tokens and account metadata out of exports and snapshots', async () => {
  const bytes = new Uint8Array([1, 2, 3]);
  const fixture = fakeAdapter({
    archiveBundle: () => bytes,
  });
  const exported = await fixture.adapter.export();
  await fixture.adapter.disconnect();

  assert.deepEqual(exported.bytes, bytes);
  assert.equal(fixture.calls.revokes, 1);
  assert.equal(fixture.calls.disconnects, 1);
  assert.doesNotMatch(JSON.stringify(exported), /token|account|email|broker/i);
});

test('clears local auth and transport state even when broker revocation fails', async () => {
  const revokeError = Object.assign(new Error('broker unavailable'), {
    code: 'provider-unavailable',
  });
  const fixture = fakeAdapter({
    auth: {
      revoke: async () => { throw revokeError; },
    },
  });

  await assert.rejects(fixture.adapter.disconnect(), (error) => error === revokeError);
  assert.equal(fixture.calls.disconnects, 1);
  assert.equal(fixture.calls.resets, 1);
});

test('creates a canonical initial bundle and rejects unknown source fields', () => {
  const initial = googleDrive.createInitialBundle(model);

  model.validateBundleSources(
    initial.boardSource,
    initial.configSource,
    initial.historySource,
  );
  assert.equal(googleDrive.bundleSource(initial, 'BOARD.md'), initial.boardSource);
  assert.throws(
    () => googleDrive.bundleSource(initial, 'UNKNOWN.md'),
    /Unknown Google Drive bundle file/,
  );
});

test('runs a stateful Drive lifecycle without ever replacing a reviewed file', async () => {
  const providerFiles = new Map();
  const initial = initialBundle();
  let version = 0;
  const revisions = () => Object.fromEntries(
    googleDrive.FILE_NAMES.map((name) => [
      name,
      `${providerFiles.get(name)?.version}:${providerFiles.get(name)?.headRevisionId}:fixed`,
    ]),
  );
  const graph = {
    list: async () => new Map([...providerFiles].map(([name, item]) => [name, { ...item }])),
    readFile: async (name) => {
      const item = providerFiles.get(name);
      if (!item) throw new storage.MissingBundleFileError(name);
      return item.source;
    },
    read: async () => {
      for (const name of googleDrive.FILE_NAMES) {
        if (!providerFiles.has(name)) throw new storage.MissingBundleFileError(name);
      }
      const revisionFiles = revisions();
      return {
        boardSource: providerFiles.get('BOARD.md').source,
        configSource: providerFiles.get('KANBAN-CONFIG.md').source,
        historySource: providerFiles.get('KANBAN-HISTORY.md').source,
        revision: {
          aggregate: googleDrive.FILE_NAMES.map((name) => revisionFiles[name]).join('|'),
          files: revisionFiles,
        },
      };
    },
    createFile: async (name, source) => {
      version += 1;
      const item = {
        id: `${name}-id`,
        name,
        source,
        version: String(version),
        headRevisionId: `revision-${version}`,
        modifiedTime: 'fixed',
      };
      providerFiles.set(name, item);
      return { ...item };
    },
    replaceFile: async () => assert.fail('Stateful lifecycle must not replace Drive files.'),
    reset: () => undefined,
  };
  let revocations = 0;
  let disconnects = 0;
  const archive = new Uint8Array([4, 5, 6]);
  const adapter = googleDrive.createAdapter({
    storage,
    model,
    graph,
    auth: {
      connect: async () => true,
      accessToken: async () => 'memory-token',
      revoke: async () => { revocations += 1; },
      disconnect: async () => { disconnects += 1; },
    },
    initialBundle: initial,
    archiveBundle: () => archive,
  });

  await assert.rejects(
    adapter.open(),
    (error) => error.code === 'missing-bundle-file',
  );
  await adapter.create();
  const opened = await adapter.open();
  const review = await adapter.stageSave(saveRequest(opened));
  await assert.rejects(
    adapter.saveReviewed(review.operationId),
    (error) => error.code === 'unsafe-provider-write' && error.notCommitted === true,
  );
  assert.equal(providerFiles.get('BOARD.md').source, initial.boardSource);
  assert.deepEqual(await adapter.reload(), opened);
  const exported = await adapter.export();
  assert.deepEqual(exported.bytes, archive);
  await adapter.disconnect();
  assert.equal(revocations, 1);
  assert.equal(disconnects, 1);
});

test('validates broker configuration and auth dependencies explicitly', () => {
  assert.throws(
    () => googleDrive.assertBrokerConfig(null),
    /must be an object/,
  );
  assert.throws(
    () => googleDrive.assertBrokerConfig({ brokerUrl: 'not a URL' }),
    /valid HTTPS/,
  );
  assert.throws(
    () => googleDrive.createBrokerAuth({ windowObject: null, fetchImpl: async () => {} }),
    /requires window and fetch/,
  );
  assert.throws(
    () => googleDrive.createDriveTransport({
      auth: {},
      storage,
      fetchImpl: async () => response({}),
    }),
    /requires auth, fetch/,
  );
  assert.throws(
    () => googleDrive.createDriveTransport({
      auth: { accessToken: async () => 'token' },
      storage,
      fetchImpl: async () => response({}),
      retryAttempts: 0,
    }),
    /retry settings/,
  );
  assert.throws(
    () => googleDrive.createDriveTransport({
      auth: { accessToken: async () => 'token' },
      storage,
      fetchImpl: async () => response({}),
      retryDelayMs: Number.POSITIVE_INFINITY,
    }),
    /retry settings/,
  );
});

test('normalizes broker network, authorization, response, and missing-session failures', async () => {
  const baseWindow = {
    location: { origin: 'https://ledgerboard.app', pathname: '/' },
    setTimeout,
    clearTimeout,
  };
  const network = googleDrive.createBrokerAuth({
    storage,
    windowObject: baseWindow,
    fetchImpl: async () => { throw new Error('network detail'); },
  });
  await assert.rejects(
    network.connect({ brokerUrl: 'https://api.ledgerboard.app/google-drive' }),
    (error) => error.code === 'offline-pending' && error.notCommitted === true,
  );

  for (const [status, code] of [
    [401, 'reconnect-required'],
    [403, 'consent-denied'],
    [400, 'reconnect-required'],
    [503, 'provider-unavailable'],
  ]) {
    const auth = googleDrive.createBrokerAuth({
      storage,
      windowObject: baseWindow,
      fetchImpl: async () => response({ error: 'provider detail' }, { status }),
    });
    await assert.rejects(
      auth.connect({ brokerUrl: 'https://api.ledgerboard.app/google-drive' }),
      (error) => error.code === code,
    );
  }

  const malformed = googleDrive.createBrokerAuth({
    storage,
    windowObject: baseWindow,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => { throw new Error('invalid JSON detail'); },
    }),
  });
  await assert.rejects(
    malformed.connect({ brokerUrl: 'https://api.ledgerboard.app/google-drive' }),
    (error) => error.code === 'provider-error'
      && !error.message.includes('invalid JSON detail'),
  );

  const incomplete = googleDrive.createBrokerAuth({
    storage,
    windowObject: baseWindow,
    fetchImpl: async () => response({ authorizationUrl: 'https://accounts.google.com/o/oauth2' }),
  });
  await assert.rejects(
    incomplete.connect({ brokerUrl: 'https://api.ledgerboard.app/google-drive' }),
    (error) => error.code === 'provider-error',
  );
});

test('rejects unsafe broker authorization URLs and popup lifecycle failures', async () => {
  const listenerMap = new Map();
  const makeWindow = (open) => ({
    location: { origin: 'https://ledgerboard.app', pathname: '/' },
    setTimeout: (callback) => {
      globalThis.queueMicrotask(callback);
      return 1;
    },
    clearTimeout() {},
    setInterval: () => 2,
    clearInterval() {},
    addEventListener: (name, listener) => listenerMap.set(name, listener),
    removeEventListener: (name) => listenerMap.delete(name),
    open,
  });

  for (const authorizationUrl of [
    'http://accounts.google.com/oauth',
    'https://example.com/oauth',
  ]) {
    const auth = googleDrive.createBrokerAuth({
      storage,
      windowObject: makeWindow(() => assert.fail('Unsafe URL must not open a popup')),
      fetchImpl: async () => response({
        authorizationUrl,
        sessionId: 'session',
        state: 'state',
      }),
    });
    await assert.rejects(
      auth.connect({ brokerUrl: 'https://api.ledgerboard.app/google-drive' }),
      (error) => error.code === 'provider-error',
    );
  }

  const timedOut = googleDrive.createBrokerAuth({
    storage,
    windowObject: makeWindow(() => ({ closed: false })),
    fetchImpl: async () => response({
      authorizationUrl: authorizationUrl('state'),
      sessionId: 'session',
      state: 'state',
    }),
  });
  await assert.rejects(
    timedOut.connect({ brokerUrl: 'https://api.ledgerboard.app/google-drive' }),
    (error) => error.code === 'reconnect-required',
  );

  const closed = googleDrive.createBrokerAuth({
    storage,
    windowObject: {
      ...makeWindow(() => ({ closed: true })),
      setTimeout: () => 3,
      setInterval: (callback) => {
        globalThis.queueMicrotask(callback);
        return 4;
      },
    },
    fetchImpl: async () => response({
      authorizationUrl: authorizationUrl('state'),
      sessionId: 'session',
      state: 'state',
    }),
  });
  await assert.rejects(
    closed.connect({ brokerUrl: 'https://api.ledgerboard.app/google-drive' }),
    (error) => error.code === 'consent-denied',
  );
});

test('forwards a validated OAuth callback without reading the cross-origin opener location', () => {
  const messages = [];
  const closeCalls = [];
  const opener = {
    get location() {
      throw new Error('cross-origin access is forbidden');
    },
    postMessage: (message, origin) => messages.push({ message, origin }),
  };
  const base = {
    opener,
    close: () => closeCalls.push(true),
    location: {
      origin: googleDrive.DEFAULT_BROKER_ORIGIN,
      search: `?sessionId=session-1&state=state-1&openerOrigin=${encodeURIComponent('https://ledgerboard.app')}`,
    },
  };
  assert.equal(googleDrive.captureOAuthCallback(base), true);
  assert.deepEqual(messages[0], {
    message: {
      type: 'ledgerboard-google-drive-oauth',
      sessionId: 'session-1',
      state: 'state-1',
      error: null,
    },
    origin: 'https://ledgerboard.app',
  });
  assert.equal(closeCalls.length, 1);
  assert.equal(googleDrive.captureOAuthCallback({}), false);
  assert.equal(googleDrive.captureOAuthCallback({
    ...base,
    location: {
      origin: googleDrive.DEFAULT_BROKER_ORIGIN,
      search: '?sessionId=x&state=y',
    },
  }), false, 'The callback must carry the broker-validated opener origin.');
  assert.equal(googleDrive.captureOAuthCallback({
    ...base,
    location: {
      origin: googleDrive.DEFAULT_BROKER_ORIGIN,
      search: `?sessionId=x&state=y&openerOrigin=${encodeURIComponent('https://example.com')}`,
    },
  }), false, 'The callback cannot redirect completion to an unreviewed opener origin.');
  assert.equal(googleDrive.captureOAuthCallback({
    ...base,
    location: {
      origin: googleDrive.DEFAULT_BROKER_ORIGIN,
      search: '?sessionId=x&state=y&openerOrigin=not-a-url',
    },
  }), false);
  assert.equal(googleDrive.captureOAuthCallback({
    ...base,
    location: { origin: 'https://example.com', search: '?sessionId=x&state=y' },
  }), false);
  assert.equal(googleDrive.captureOAuthCallback({
    ...base,
    location: { origin: googleDrive.DEFAULT_BROKER_ORIGIN, search: '?state=only' },
  }), false);
});

test('uses bounded Retry-After parsing and plain response headers for Drive requests', async () => {
  const delays = [];
  let calls = 0;
  const graph = googleDrive.createDriveTransport({
    storage,
    auth: { accessToken: async () => 'token' },
    retryAttempts: 3,
    retryDelayMs: 10,
    sleep: async (milliseconds) => { delays.push(milliseconds); },
    fetchImpl: async () => {
      calls += 1;
      if (calls === 1) {
        return response({}, { status: 429, headers: { 'Retry-After': 'Tue, 01 Jan 2999 00:00:01 GMT' } });
      }
      if (calls === 2) return response({}, { status: 429 });
      return response({ files: [] });
    },
  });
  await graph.list();

  assert.equal(calls, 3);
  assert.ok(delays[0] > 0);
  assert.equal(delays[1], 20);
});

test('validates Drive metadata, unsafe continuation, and inconsistent snapshot revisions', async () => {
  const invalidCases = [
    { files: [{ id: '', name: 'BOARD.md', version: '1' }] },
    { files: [{ id: 'x', name: 'BOARD.md' }] },
    { files: 'not-an-array' },
  ];
  for (const body of invalidCases) {
    const graph = googleDrive.createDriveTransport({
      storage,
      auth: { accessToken: async () => 'token' },
      fetchImpl: async () => response(body),
    });
    await assert.rejects(graph.list(), (error) =>
      error.code === 'provider-error' || !error.code || error instanceof TypeError);
  }

  let pageRequests = 0;
  const unsafePageToken = googleDrive.createDriveTransport({
    storage,
    auth: { accessToken: async () => 'token' },
    fetchImpl: async () => {
      pageRequests += 1;
      return response({
        files: [],
        ...(pageRequests === 1 ? { nextPageToken: 'next' } : {}),
      });
    },
  });
  assert.equal((await unsafePageToken.list()).size, 0);
  assert.equal(pageRequests, 2);

  const stored = snapshot();
  let lists = 0;
  const inconsistent = googleDrive.createDriveTransport({
    storage,
    auth: { accessToken: async () => 'token' },
    fetchImpl: async (url) => {
      if (String(url).includes('/files?')) {
        lists += 1;
        return response({
          files: googleDrive.FILE_NAMES.map((name) => ({
            id: `${name}-id`,
            name,
            version: lists === 1 ? '1' : '2',
          })),
        });
      }
      const name = googleDrive.FILE_NAMES.find((item) =>
        String(url).includes(encodeURIComponent(`${item}-id`)));
      return response(storage.bundleSource(stored, name), { text: true });
    },
  });
  await assert.rejects(inconsistent.read(), (error) => error.code === 'revision-mismatch');
});

test('creates, resets, and validates Drive app-data upload helpers', async () => {
  const requests = [];
  const graph = googleDrive.createDriveTransport({
    storage,
    auth: { accessToken: async () => 'token' },
    fetchImpl: async (url, options = {}) => {
      requests.push({ url: String(url), options });
      return response({
        id: 'item-id',
        name: 'BOARD.md',
        version: '1',
        headRevisionId: 'revision',
      });
    },
  });
  const item = await graph.createFile('BOARD.md', snapshot().boardSource);
  assert.equal(item.id, 'item-id');
  assert.match(requests[0].url, /uploadType=multipart/);
  assert.match(requests[0].options.body, /appDataFolder/);
  assert.match(requests[0].options.body, /BOARD\.md/);
  graph.reset();

  const noItem = googleDrive.createDriveTransport({
    storage,
    auth: { accessToken: async () => 'token' },
    fetchImpl: async () => response({ files: [] }),
  });
  await assert.rejects(
    noItem.readFile('BOARD.md'),
    (error) => error.code === 'missing-bundle-file',
  );
});

test('exercises broker token failure, refresh, interactive reconnect, and revoke paths', async () => {
  const listeners = new Map();
  let authorize = 0;
  let tokenCalls = 0;
  let revokeCalls = 0;
  let currentTime = 1_000;
  const windowObject = {
    location: { origin: 'https://ledgerboard.app', pathname: '/' },
    setTimeout: () => 1,
    clearTimeout() {},
    setInterval: () => 2,
    clearInterval() {},
    addEventListener: (name, listener) => listeners.set(name, listener),
    removeEventListener: (name) => listeners.delete(name),
    open(url) {
      authorize += 1;
      const state = new URL(url).searchParams.get('state');
      globalThis.queueMicrotask(() => listeners.get('message')?.({
        origin: 'https://api.ledgerboard.app',
        data: {
          type: 'ledgerboard-google-drive-oauth',
          sessionId: 'session-refresh',
          state,
        },
      }));
      return { closed: false, close() {} };
    },
  };
  const auth = googleDrive.createBrokerAuth({
    storage,
    windowObject,
    fetchImpl: async (url) => {
      const requestUrl = String(url);
      if (requestUrl.endsWith('/sessions')) {
        return response({
          authorizationUrl: authorizationUrl(`state-${authorize + 1}`),
          sessionId: 'session-refresh',
          state: `state-${authorize + 1}`,
        });
      }
      if (requestUrl.endsWith('/revoke')) {
        revokeCalls += 1;
        return response({});
      }
      tokenCalls += 1;
      if (tokenCalls === 2) return response({}, { status: 503 });
      return response({ accessToken: `token-${tokenCalls}`, expiresIn: 1 });
    },
    now: () => currentTime,
  });

  await assert.rejects(
    auth.accessToken({ interactive: false }),
    (error) => error.code === 'reconnect-required',
  );
  await auth.connect({ brokerUrl: 'https://api.ledgerboard.app/google-drive' });
  assert.equal(authorize, 1);
  currentTime += 91_000;
  assert.equal(await auth.accessToken({ interactive: true }), 'token-3');
  assert.equal(authorize, 2);
  assert.equal(revokeCalls, 1, 'Replacing a broker session must revoke the expired session first.');
  auth.configure({ brokerUrl: 'https://api.ledgerboard.app/google-drive' });
  await auth.revoke();
  assert.equal(revokeCalls, 2);
});

test('maps malformed broker sessions and token claims to provider errors', async () => {
  for (const setup of [
    {
      response: { authorizationUrl: 'https://example.com/oauth', sessionId: 'x', state: 'y' },
      expected: 'provider-error',
    },
    {
      response: { authorizationUrl: 'not a URL', sessionId: 'x', state: 'y' },
      expected: 'provider-error',
    },
    {
      response: { authorizationUrl: 'https://accounts.google.com/oauth' },
      expected: 'provider-error',
    },
  ]) {
    const windowObject = {
      location: { origin: 'https://ledgerboard.app', pathname: '/' },
      setTimeout: () => 1,
      clearTimeout() {},
      open: () => assert.fail('Malformed sessions must not open a popup'),
    };
    const auth = googleDrive.createBrokerAuth({
      storage,
      windowObject,
      fetchImpl: async () => response(setup.response),
    });
    await assert.rejects(
      auth.connect({ brokerUrl: 'https://api.ledgerboard.app/google-drive' }),
      (error) => error.code === setup.expected,
    );
  }
});

test('supports Drive pagination, metadata validation, and generic provider failures', async () => {
  const pages = [
    response({
      files: [{ id: 'board', name: 'BOARD.md', version: '1' }],
      nextPageToken: 'second',
    }),
    response({
      files: [
        { id: 'config', name: 'KANBAN-CONFIG.md', version: '2' },
        { id: 'history', name: 'KANBAN-HISTORY.md', version: '3' },
      ],
    }),
  ];
  const graph = googleDrive.createDriveTransport({
    storage,
    auth: { accessToken: async () => 'token' },
    fetchImpl: async () => pages.shift(),
  });
  const entries = await graph.list();
  assert.equal(entries.size, 3);

  let repeated = 0;
  const repeat = googleDrive.createDriveTransport({
    storage,
    auth: { accessToken: async () => 'token' },
    fetchImpl: async () => {
      repeated += 1;
      return response({ files: [], ...(repeated < 3 ? { nextPageToken: 'again' } : {}) });
    },
  });
  await assert.rejects(repeat.list(), (error) => error.code === 'provider-error');

  const invalid = googleDrive.createDriveTransport({
    storage,
    auth: { accessToken: async () => 'token' },
    fetchImpl: async () => response({ files: [{ id: '', name: 'BOARD.md', version: '' }] }),
  });
  await assert.rejects(invalid.list(), (error) => error.code === 'provider-error');

  const generic = googleDrive.createDriveTransport({
    storage,
    auth: { accessToken: async () => 'token' },
    fetchImpl: async () => response({}, { status: 400 }),
  });
  await assert.rejects(generic.list(), (error) => error.code === 'provider-error');
});

test('validates exact replacements without using provider upload locations', async () => {
  const base = snapshot();
  let uploadRequests = 0;
  const graph = googleDrive.createDriveTransport({
    storage,
    auth: { accessToken: async () => 'token' },
    retryAttempts: 1,
    fetchImpl: async (url) => {
      const requestUrl = String(url);
      if (requestUrl.includes('/files?')) {
        return response({ files: googleDrive.FILE_NAMES.map((name) => ({
          id: `${name}-id`,
          name,
          version: base.revision.files[name].split(':')[0],
          headRevisionId: base.revision.files[name].split(':')[1],
          modifiedTime: base.revision.files[name].split(':')[2],
        })) });
      }
      if (requestUrl.includes('/upload/drive/v3/')) uploadRequests += 1;
      throw new Error(`Unexpected request: ${requestUrl}`);
    },
  });
  await graph.list();
  await assert.rejects(
    graph.replaceFile('BOARD.md', `${base.boardSource}\n`, base.revision),
    (error) => error.code === 'unsafe-provider-write',
  );
  await assert.rejects(
    graph.replaceFile('BOARD.md', base.boardSource, { files: {} }),
    (error) => error.code === 'missing-bundle-file',
  );
  await assert.rejects(
    graph.replaceFile('BOARD.md', '', base.revision),
    (error) => error.code === 'validation-failure',
  );
  assert.equal(uploadRequests, 0);
});

test('covers adapter discovery, review guards, recovery guards, reload, and unsupported export', async () => {
  const fixture = fakeAdapter();
  await assert.rejects(
    fixture.adapter.stageSave({ base: undefined }),
    TypeError,
  );
  await fixture.adapter.connect({ brokerUrl: 'https://api.ledgerboard.app/google-drive' });
  assert.deepEqual(await fixture.adapter.discover(), [
    { id: 'appDataFolder', name: 'Google Drive app data' },
  ]);
  await assert.rejects(
    fixture.adapter.open({ id: 'wrong', name: 'Wrong' }),
    (error) => error.code === 'unsupported-operation',
  );
  assert.deepEqual(await fixture.adapter.open(), fixture.stored());
  assert.deepEqual(await fixture.adapter.reload(), fixture.stored());

  await assert.rejects(
    fixture.adapter.saveReviewed('missing'),
    (error) => error.code === 'review-expired',
  );
  const stage = await fixture.adapter.stageSave(saveRequest(snapshot()));
  await assert.rejects(
    fixture.adapter.saveReviewed(stage.operationId, true),
    (error) => error.code === 'retry-ineligible',
  );
  fixture.adapter.discardStagedSave();
  await assert.rejects(
    fixture.adapter.export(),
    (error) => error.code === 'unsupported-operation',
  );
});

test('normalizes callback consent errors, missing token claims, and broker token revocation', async () => {
  const listeners = new Map();
  const createWindow = (callbackData) => ({
    location: { origin: 'https://ledgerboard.app', pathname: '/' },
    setTimeout: () => 1,
    clearTimeout() {},
    setInterval: () => 2,
    clearInterval() {},
    addEventListener: (name, listener) => listeners.set(name, listener),
    removeEventListener: (name) => listeners.delete(name),
    open(url) {
      const state = new URL(url).searchParams.get('state');
      globalThis.queueMicrotask(() => listeners.get('message')?.({
        origin: 'https://api.ledgerboard.app',
        data: { ...callbackData, state },
      }));
      return { closed: false, close() {} };
    },
  });
  const challenge = {
    authorizationUrl: authorizationUrl('broker-state'),
    sessionId: 'session',
    state: 'broker-state',
  };

  const denied = googleDrive.createBrokerAuth({
    storage,
    windowObject: createWindow({
      type: 'ledgerboard-google-drive-oauth',
      sessionId: 'session',
      error: 'access_denied',
    }),
    fetchImpl: async () => response(challenge),
  });
  await assert.rejects(
    denied.connect({ brokerUrl: 'https://api.ledgerboard.app/google-drive' }),
    (error) => error.code === 'consent-denied',
  );

  const noToken = googleDrive.createBrokerAuth({
    storage,
    windowObject: createWindow({
      type: 'ledgerboard-google-drive-oauth',
      sessionId: 'session',
    }),
    fetchImpl: async (url) => String(url).endsWith('/sessions')
      ? response(challenge)
      : response({ expiresIn: 60 }),
  });
  await assert.rejects(
    noToken.connect({ brokerUrl: 'https://api.ledgerboard.app/google-drive' }),
    (error) => error.code === 'reconnect-required',
  );
});

test('retries Drive metadata network failures and returns a bounded generic error', async () => {
  const calls = [];
  const delays = [];
  const graph = googleDrive.createDriveTransport({
    storage,
    auth: { accessToken: async () => 'token' },
    retryAttempts: 2,
    retryDelayMs: 5,
    sleep: async (value) => { delays.push(value); },
    fetchImpl: async () => {
      calls.push(true);
      if (calls.length === 1) throw new Error('network detail');
      return response({ files: [] });
    },
  });
  assert.equal((await graph.list()).size, 0);
  assert.deepEqual(delays, [5]);

  const generic = googleDrive.createDriveTransport({
    storage,
    auth: { accessToken: async () => 'token' },
    fetchImpl: async () => response({}, { status: 400 }),
  });
  await assert.rejects(generic.list(), (error) => error.code === 'provider-error');
});

test('keeps replacement blocked after transient metadata retries', async () => {
  const base = snapshot();
  const files = googleDrive.FILE_NAMES.map((name) => ({
    id: `${name}-id`,
    name,
    version: base.revision.files[name].split(':')[0],
    headRevisionId: base.revision.files[name].split(':')[1],
    modifiedTime: base.revision.files[name].split(':')[2],
  }));
  let metadataCalls = 0;
  let uploadCalls = 0;
  const graph = googleDrive.createDriveTransport({
    storage,
    auth: { accessToken: async () => 'token' },
    retryAttempts: 2,
    sleep: async () => undefined,
    fetchImpl: async (url) => {
      const requestUrl = String(url);
      if (requestUrl.includes('/files?')) {
        metadataCalls += 1;
        return metadataCalls === 1
          ? response({}, { status: 503 })
          : response({ files });
      }
      if (requestUrl.includes('/upload/drive/v3/')) uploadCalls += 1;
      throw new Error(`Unexpected request: ${requestUrl}`);
    },
  });
  await graph.list();
  await assert.rejects(
    graph.replaceFile('BOARD.md', `${base.boardSource}\n`, base.revision),
    (error) => error.code === 'unsafe-provider-write',
  );
  assert.equal(metadataCalls, 3);
  assert.equal(uploadCalls, 0);
});

test('records and resumes a partial app-data creation without rewriting a prefix', async () => {
  const base = initialBundle();
  const state = new Map();
  let failAt = 'KANBAN-CONFIG.md';
  const graph = {
    list: async () => new Map(state),
    read: async () => {
      const complete = snapshot();
      for (const [name, source] of state.entries()) {
        if (name === 'BOARD.md') complete.boardSource = source.content;
        if (name === 'KANBAN-CONFIG.md') complete.configSource = source.content;
        if (name === 'KANBAN-HISTORY.md') complete.historySource = source.content;
      }
      return complete;
    },
    readFile: async (name) => state.get(name).content,
    createFile: async (name, source) => {
      if (name === failAt) {
        failAt = '';
        throw Object.assign(new Error('not committed'), { notCommitted: true });
      }
      state.set(name, {
        id: `${name}-id`,
        name,
        version: '1',
        content: source,
      });
    },
    replaceFile: async () => assert.fail('Creation must not replace files'),
  };
  const fixture = fakeAdapter({ graph, initialBundle: base });

  await assert.rejects(
    fixture.adapter.create(),
    (error) => error.code === 'partial-create'
      && error.recovery.createdFiles.join(',') === 'BOARD.md',
  );
  const result = await fixture.adapter.create();
  assert.deepEqual(result.preserved, ['BOARD.md']);
  assert.deepEqual(result.created, ['KANBAN-CONFIG.md', 'KANBAN-HISTORY.md']);
  assert.deepEqual([...state.keys()], [...googleDrive.FILE_NAMES]);
});

test('rejects creation recovery when the partial provider prefix changes', async () => {
  const base = initialBundle();
  const state = new Map();
  let failConfig = true;
  const fixture = fakeAdapter({
    initialBundle: base,
    graph: {
      list: async () => new Map(state),
      readFile: async (name) => state.get(name).content,
      createFile: async (name, source) => {
        if (name === 'KANBAN-CONFIG.md' && failConfig) {
          failConfig = false;
          throw Object.assign(new Error('known failure'), {
            notCommitted: true,
          });
        }
        state.set(name, { id: `${name}-id`, name, version: '1', content: source });
      },
    },
  });

  await assert.rejects(
    fixture.adapter.create(),
    (error) => error.code === 'partial-create',
  );
  state.set('KANBAN-CONFIG.md', {
    id: 'KANBAN-CONFIG.md-external',
    name: 'KANBAN-CONFIG.md',
    version: '1',
    content: base.configSource,
  });
  await assert.rejects(
    fixture.adapter.create(),
    (error) => error.code === 'retry-ineligible' && Boolean(error.recovery),
  );
});

test('rejects unresolved creation recovery and final-bundle mismatch', async () => {
  const fixture = fakeAdapter();
  const base = initialBundle();
  const state = new Map();
  fixture.graph.list = async () => new Map(state);
  fixture.graph.readFile = async (name) => storage.bundleSource(base, name);
  fixture.graph.createFile = async (name, source) => {
    if (name === 'BOARD.md') {
      state.set(name, { id: 'board-id', name, version: '1', content: source });
      throw new Error('lost acknowledgement');
    }
    state.set(name, { id: `${name}-id`, name, version: '1', content: source });
  };

  await assert.rejects(
    fixture.adapter.create(),
    (error) => error.code === 'create-ambiguous',
  );
  await assert.rejects(
    fixture.adapter.create(),
    (error) => error.code === 'retry-ineligible',
  );

  const mismatched = fakeAdapter({
    initialBundle: base,
    graph: {
      list: async () => new Map(),
      createFile: async () => undefined,
      read: async () => ({
        ...base,
        configSource: `${base.configSource}\n`,
      }),
    },
  });
  await assert.rejects(
    mismatched.adapter.create(),
    (error) => error.code === 'provider-conflict',
  );
});

test('rejects invalid adapter dependencies and unresolved or ambiguous creation state', async () => {
  assert.throws(
    () => googleDrive.createAdapter({
      storage,
      model,
      auth: {},
      graph: {},
    }),
    /requires complete storage/,
  );
  const noInitial = fakeAdapter({ initialBundle: null });
  await assert.rejects(
    noInitial.adapter.create(),
    (error) => error.code === 'validation-failure',
  );

  const nonPrefix = fakeAdapter({
    graph: {
      list: async () => new Map([
        ['KANBAN-HISTORY.md', { id: 'history', name: 'KANBAN-HISTORY.md', version: '1' }],
      ]),
      readFile: async () => initialBundle().historySource,
    },
  });
  await assert.rejects(
    nonPrefix.adapter.create(),
    (error) => error.code === 'provider-conflict',
  );
});
