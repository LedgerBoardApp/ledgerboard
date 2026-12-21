const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const test = require('node:test');
const model = require('../../src/webview/board-model.js');
const oneDrive = require('../../src/webview/onedrive-storage.js');
const storage = require('../../src/webview/storage-contract.js');
const { CURRENT_CONFIG, HISTORY } = require('../fixtures/board-fixtures.js');

function createBoard(cardCount) {
  const cards = Array.from({ length: cardCount }, (_, index) => {
    const id = `AO-${String(index + 1).padStart(4, '0')}`;
    return `- [ ] ${id} — Ticket ${index + 1} · P3 · area:internal\n    - **Description:** Deterministic performance fixture ${index + 1}.`;
  }).join('\n\n');
  return `# Performance Board

---

## Inbox

${cards}

---

## Next

<!-- empty -->

---

## Doing

<!-- empty -->

---

## Review / Blocked

<!-- empty -->

---

## Done

<!-- empty -->
`;
}

test('validates and serializes 1,000 cards within the performance budget', () => {
  const source = createBoard(1_000);
  const started = performance.now();
  const report = model.analyzeBoardSource(source);
  const durationMs = performance.now() - started;

  assert.equal(report.errors.length, 0);
  assert.equal(report.board.columns[0].cards.length, 1_000);
  assert.equal(report.canonicalSource, source);
  assert.ok(durationMs < 2_000, `1,000-card validation took ${Math.round(durationMs)}ms; budget is 2000ms.`);
});

test('builds analytics for 10,000 history events within the performance budget', () => {
  const board = model.parseBoard(createBoard(100));
  const events = Array.from({ length: 10_000 }, (_, index) => ({
    at: `2026-01-${String((index % 28) + 1).padStart(2, '0')}T12:00:00+00:00`,
    card: `AO-${String((index % 100) + 1).padStart(4, '0')}`,
    event: index % 3 === 0 ? 'moved' : 'updated',
    from: index % 3 === 0 ? 'inbox' : undefined,
    to: 'next',
    changes: index % 3 === 0 ? undefined : ['priority'],
    area: 'internal',
    priority: 'P3',
    title: `Ticket ${(index % 100) + 1}`,
  }));
  const started = performance.now();
  const analytics = model.buildAnalytics(board, events, {
    now: '2026-01-31T23:59:59+00:00',
    days: 30,
  });

  const durationMs = performance.now() - started;

  assert.equal(analytics.total, 100);
  assert.equal(analytics.historyEvents, 10_000);
  assert.ok(durationMs < 2_000, `10,000-event analytics took ${Math.round(durationMs)}ms; budget is 2000ms.`);
});

test('builds the current-board overview for 10,000 tickets without history within budget', () => {
  const board = model.parseBoard(createBoard(10_000));
  const started = performance.now();
  const overview = model.buildAnalyticsOverview(board);
  const durationMs = performance.now() - started;

  assert.equal(overview.total, 10_000);
  assert.equal(overview.columns[0].cardIds.length, 10_000);
  assert.deepEqual(overview.workload, [{ assignee: null, cardIds: overview.columns[0].cardIds }]);
  assert.deepEqual(overview.critical, []);
  assert.ok(durationMs < 2_000, `10,000-ticket overview took ${Math.round(durationMs)}ms; budget is 2000ms.`);
});

test('keeps every critical ticket in current-board order without history within budget', () => {
  const board = model.parseBoard(createBoard(10_000).replaceAll('· P3', '· P1'));
  const started = performance.now();
  const overview = model.buildAnalyticsOverview(board);
  const durationMs = performance.now() - started;

  assert.equal(overview.total, 10_000);
  assert.equal(overview.completed, 0);
  assert.equal(overview.critical.length, 10_000);
  assert.deepEqual(overview.critical, overview.columns[0].cardIds);
  assert.equal(overview.critical[0], 'AO-0001');
  assert.equal(overview.critical.at(-1), 'AO-10000');
  assert.deepEqual(overview.workload, [{ assignee: null, cardIds: overview.critical }]);
  assert.ok(durationMs < 2_000, `10,000 critical tickets took ${Math.round(durationMs)}ms; budget is 2000ms.`);
});

test('prepares and verifies a reviewed 1,000-card save within the performance budget', async () => {
  const base = { boardSource: createBoard(1_000), configSource: CURRENT_CONFIG, historySource: HISTORY };
  const nextBoardSource = base.boardSource.replace('Ticket 1000', 'Reviewed ticket 1000');
  const started = performance.now();
  const plan = model.planBundleSave({
    base, current: base, nextBoardSource, nextConfigSource: base.configSource,
    saveBoard: true, saveConfig: false, at: '2026-04-03T12:00:00.000Z',
  });
  const stored = { ...base };
  await storage.commitReviewedBundle({
    adapterId: 'performance-fixture',
    capabilities: storage.createCapabilities(),
    operationId: 'performance-save',
    eventTimestamp: '2026-04-03T12:00:00.000Z',
    base, reviewed: base, next: plan.bundle, events: plan.events, changedFiles: plan.changedFiles,
    validate: (bundle) => model.validateBundleSources(bundle.boardSource, bundle.configSource, bundle.historySource),
    read: async () => ({ ...stored }),
    writeFile: async (name, value) => {
      if (name === 'BOARD.md') stored.boardSource = value;
      if (name === 'KANBAN-HISTORY.md') stored.historySource = value;
    },
  });
  const durationMs = performance.now() - started;
  assert.deepEqual(stored, plan.bundle);
  assert.ok(durationMs < 2_000, `Reviewed 1,000-card save took ${Math.round(durationMs)}ms; budget is 2000ms.`);
});

test('merges disjoint 1,000-card reorders within the performance budget', () => {
  const base = { boardSource: createBoard(1_000), configSource: CURRENT_CONFIG, historySource: HISTORY };
  const local = model.parseBoard(base.boardSource);
  const external = model.parseBoard(base.boardSource);
  model.moveCard(local, 'AO-0002', 'inbox', 0);
  model.moveCard(external, 'AO-1000', 'inbox', 998);
  const started = performance.now();
  const result = model.mergeBoardBundles({
    base,
    local: { ...base, boardSource: model.serializeBoard(local) },
    external: { ...base, boardSource: model.serializeBoard(external) },
  });
  const durationMs = performance.now() - started;
  assert.deepEqual(result.conflicts, []);
  const ids = model.parseBoard(result.bundle.boardSource).columns[0].cards.map((card) => card.id);
  assert.equal(ids[0], 'AO-0002');
  assert.equal(ids[998], 'AO-1000');
  assert.ok(durationMs < 2_000, `1,000-card semantic merge took ${Math.round(durationMs)}ms; budget is 2000ms.`);
});

test('identifies a 1,000-card boundary reorder for history with or without explicit ticket metadata', () => {
  const source = createBoard(1_000);
  const before = model.parseBoard(source);
  const after = model.parseBoard(source);
  model.moveCard(after, 'AO-1000', 'inbox', 0);
  const reparsed = model.parseBoard(model.serializeBoard(after));
  const started = performance.now();
  const explicit = model.diffBoardEvents(before, reparsed, '2026-04-03T12:00:00.000Z', undefined, undefined, ['AO-1000']);
  const inferred = model.diffBoardEvents(before, reparsed, '2026-04-03T12:00:00.000Z');
  const durationMs = performance.now() - started;

  assert.deepEqual(explicit.map((event) => event.card), ['AO-1000']);
  assert.deepEqual(inferred.map((event) => event.card), ['AO-1000']);
  assert.ok(durationMs < 2_000, `1,000-card reorder history took ${Math.round(durationMs)}ms; budget is 2000ms.`);
});

test('streams a large OneDrive board through bounded upload fragments', async () => {
  const stored = {
    boardSource: createBoard(10_000),
    configSource: CURRENT_CONFIG,
    historySource: HISTORY,
    revision: {
      files: {
        'BOARD.md': 'board-1',
        'KANBAN-CONFIG.md': 'config-1',
        'KANBAN-HISTORY.md': 'history-1',
      },
    },
  };
  const nextSource = stored.boardSource.replace('Ticket 10000', 'Reviewed ticket 10000');
  const uploadUrl = 'https://upload.example.test/performance';
  let fragments = 0;
  const fragmentSize = 320 * 1024;
  const graph = oneDrive.createGraphTransport({
    auth: { accessToken: async () => 'performance-token' },
    storage,
    retryAttempts: 1,
    uploadFragmentBytes: fragmentSize,
    fetchImpl: async (url, options = {}) => {
      const requestUrl = String(url);
      if (requestUrl.includes('/children')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            value: oneDrive.FILE_NAMES.map((name) => ({
              id: `${name}-id`,
              name,
              eTag: stored.revision.files[name],
              '@microsoft.graph.downloadUrl':
                `https://tenant.files.1drv.com/LedgerBoard/${encodeURIComponent(name)}`,
            })),
          }),
        };
      }
      if (requestUrl.includes('/createUploadSession')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ uploadUrl }),
        };
      }
      if (requestUrl === uploadUrl) {
        fragments += 1;
        const [, range, total] = options.headers['Content-Range'].match(/^bytes \d+-(\d+)\/(\d+)$/);
        const complete = Number(range) + 1 === Number(total);
        if (complete) {
          stored.boardSource = nextSource;
          stored.revision.files['BOARD.md'] = 'board-2';
        }
        return {
          ok: true,
          status: complete ? 201 : 202,
          json: async () => complete
            ? { id: 'BOARD.md-id', eTag: 'board-2' }
            : { nextExpectedRanges: [`${Number(range) + 1}-`] },
        };
      }
      const encodedName = new URL(requestUrl).pathname.split('/').at(-1);
      const name = oneDrive.FILE_NAMES.find((fileName) =>
        encodeURIComponent(fileName) === encodedName);
      return {
        ok: true,
        status: 200,
        text: async () => storage.bundleSource(stored, name),
      };
    },
  });
  await graph.list();

  const started = performance.now();
  const revision = await graph.replaceFile('BOARD.md', nextSource, stored.revision);
  const durationMs = performance.now() - started;

  assert.equal(revision.files['BOARD.md'], 'board-2');
  assert.ok(fragments > 1, 'The performance fixture must exercise bounded fragments.');
  assert.ok(
    durationMs < 2_000,
    `OneDrive ${Math.round(nextSource.length / 1024)} KiB upload took ${Math.round(durationMs)}ms; budget is 2000ms.`,
  );
});
