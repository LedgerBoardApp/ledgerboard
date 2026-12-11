const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const test = require('node:test');
const model = require('../../src/webview/board-model.js');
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
