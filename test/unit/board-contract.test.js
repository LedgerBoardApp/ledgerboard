'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const model = require('../../src/webview/board-model.js');
const {
  AMBIGUOUS_MIGRATION_CONFIG,
  CURRENT_CONFIG,
  FUTURE_FIELDS_CONFIG,
  FUTURE_VERSION_CONFIG,
  HISTORY,
  LEGACY_CONFIG,
  boardWith,
  card,
} = require('../fixtures/board-fixtures.js');

test('advertises and writes the current bundle format', () => {
  assert.equal(model.BUNDLE_FORMAT_VERSION, 1);
  assert.deepEqual([...model.SUPPORTED_BUNDLE_VERSIONS], [1]);
  assert.equal(model.createDefaultConfig().version, 1);

  const validation = model.validateBundleSources(
    boardWith(card({ id: 'AO-001', title: 'Current contract' })),
    CURRENT_CONFIG,
    HISTORY,
  );

  assert.equal(validation.bundleVersion, 1);
  assert.equal(validation.declaredBundleVersion, 1);
  assert.equal(validation.requiresMigration, false);
});

test('previews a deterministic legacy migration without changing identities or history', () => {
  const boardSource = boardWith(card({
    id: 'AO-007',
    title: 'Preserve the legacy ticket',
    details: [['Assignee', 'alex-smith']],
  }));
  const historySource = model.appendHistory(HISTORY, [{
    at: '2026-01-01T10:00:00Z',
    card: 'AO-041',
    event: 'deleted',
    from: 'doing',
    area: 'internal',
    priority: 'P2',
    title: 'Deleted legacy ticket',
  }]);
  const plan = model.planBundleMigration(boardSource, LEGACY_CONFIG, historySource);

  assert.equal(plan.changed, true);
  assert.equal(plan.sourceVersion, null);
  assert.equal(plan.targetVersion, 1);
  assert.deepEqual(plan.migrations.map((migration) => migration.code), [
    'declare-version',
    'rename-customers-to-entities',
    'materialize-v1-defaults',
  ]);
  assert.equal(plan.boardSource, boardSource);
  assert.equal(plan.historySource, historySource);

  const migrated = model.validateBundleSources(
    plan.boardSource,
    plan.configSource,
    plan.historySource,
  );
  assert.equal(migrated.bundleVersion, 1);
  assert.deepEqual(
    migrated.board.columns.map((column) => column.id),
    ['inbox', 'next', 'doing', 'blocked', 'done'],
  );
  assert.deepEqual(
    migrated.config.entities.map((entity) => entity.id),
    ['internal'],
  );
  assert.deepEqual(
    migrated.config.people.map((person) => person.id),
    ['alex-smith'],
  );
  assert.deepEqual(
    migrated.board.columns.flatMap((column) => column.cards.map((ticket) => ticket.id)),
    ['AO-007'],
  );
  assert.equal(migrated.historyEvents[0].card, 'AO-041');
  assert.equal(model.nextCardId(migrated.board, migrated.historyEvents), 'AO-042');
});

test('routes legacy migration through the ordinary repair preview', () => {
  const boardSource = boardWith(card({ id: 'AO-001', title: 'Repairable legacy board' }));
  const repair = model.planBundleRepair(boardSource, LEGACY_CONFIG, HISTORY);

  assert.equal(repair.canApply, true);
  assert.ok(repair.repairs.some((step) => step.fileName === 'KANBAN-CONFIG.md'));
  assert.equal(repair.boardSource, boardSource);
  assert.equal(repair.historySource, HISTORY);
  assert.doesNotThrow(() => model.validateBundleSources(
    repair.boardSource,
    repair.configSource,
    repair.historySource,
  ));
});

test('preserves same-version extension fields and reports that they are not interpreted', () => {
  const event = {
    at: '2026-01-01T10:00:00Z',
    card: 'AO-001',
    event: 'created',
    to: 'inbox',
    area: 'internal',
    priority: 'P2',
    title: 'Future metadata fixture',
    futureEventField: { source: 'extension' },
  };
  const historySource = model.appendHistory(HISTORY, [event]);
  const validation = model.validateBundleSources(
    boardWith(card({ id: 'AO-001', title: 'Future metadata fixture' })),
    FUTURE_FIELDS_CONFIG,
    historySource,
  );
  const parsed = model.parseConfig(FUTURE_FIELDS_CONFIG);
  const serialized = model.serializeConfig(FUTURE_FIELDS_CONFIG, parsed);

  assert.equal(model.parseConfig(serialized).futureBundleField, true);
  assert.equal(
    model.parseConfig(serialized).workspace.futureWorkspaceField.mode,
    'preserve',
  );
  assert.equal(model.parseConfig(serialized).entities[0].futureLabelField, 'preserve');
  assert.deepEqual(model.parseHistory(historySource).events[0], event);
  assert.ok(
    validation.warnings.some((warning) => warning.code === 'unknown-config-field'),
    'Unknown configuration fields must be observable.',
  );
  assert.ok(
    validation.warnings.some((warning) => warning.code === 'unknown-history-field'),
    'Unknown history fields must remain observable.',
  );
});

test('rejects future bundle versions without planning any downgrade', () => {
  const boardSource = boardWith(card({ id: 'AO-001', title: 'Future board' }));
  for (const operation of [
    () => model.validateBundleSources(boardSource, FUTURE_VERSION_CONFIG, HISTORY),
    () => model.planBundleMigration(boardSource, FUTURE_VERSION_CONFIG, HISTORY),
    () => model.serializeConfig(FUTURE_VERSION_CONFIG, model.createDefaultConfig()),
  ]) {
    assert.throws(operation, (error) => {
      assert.equal(error.code, 'unsupported-bundle-version');
      assert.match(error.message, /format 2.*supports version 1/i);
      return true;
    });
  }

  assert.throws(
    () => model.validateBundleSources('# Future grammar\n', FUTURE_VERSION_CONFIG, HISTORY),
    (error) => error.code === 'unsupported-bundle-version',
  );
  const repair = model.planBundleRepair('# Future grammar\n', FUTURE_VERSION_CONFIG, HISTORY);
  assert.equal(repair.canApply, false);
  assert.equal(repair.remainingIssues[0].fileName, 'KANBAN-CONFIG.md');
  assert.match(repair.remainingIssues[0].diagnosis, /format 2.*supports version 1/i);
  assert.equal(repair.boardSource, '# Future grammar\n');
  assert.equal(repair.configSource, FUTURE_VERSION_CONFIG);
  assert.equal(repair.historySource, HISTORY);
});

test('rejects malformed versions and ambiguous legacy field migrations', () => {
  const boardSource = boardWith(card({ id: 'AO-001', title: 'Invalid migration' }));
  const malformedVersion = CURRENT_CONFIG.replace('"version": 1', '"version": "1"');

  assert.throws(
    () => model.validateBundleSources(boardSource, malformedVersion, HISTORY),
    /bundle version must be a positive integer/,
  );
  assert.throws(
    () => model.planBundleMigration(boardSource, AMBIGUOUS_MIGRATION_CONFIG, HISTORY),
    /both "entities" and legacy "customers"/,
  );

  const invalidContainer = `# Kanban Configuration

\`\`\`json
[]
\`\`\`
`;
  assert.throws(() => model.parseConfig(invalidContainer), /requires workspace\.name/);

  const ambiguousConfig = model.parseConfig(CURRENT_CONFIG);
  ambiguousConfig.customers = ambiguousConfig.entities;
  assert.throws(
    () => model.serializeConfig('', ambiguousConfig),
    /both "entities" and legacy "customers"/,
  );
});

test('a current bundle migration plan is an explicit no-op', () => {
  const boardSource = boardWith(card({ id: 'AO-001', title: 'Current board' }));
  const plan = model.planBundleMigration(boardSource, CURRENT_CONFIG, HISTORY);

  assert.equal(plan.changed, false);
  assert.equal(plan.configSource, CURRENT_CONFIG);
  assert.deepEqual(plan.migrations, []);
});
