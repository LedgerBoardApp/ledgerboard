'use strict';

const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const model = require('../../src/webview/board-model.js');
const storage = require('../../src/webview/storage-contract.js');
const { REPOSITORY_ROOT } = require('../helpers/repository.js');

const FIXTURE_ROOT = path.join(REPOSITORY_ROOT, 'test', 'fixtures', 'git-collaboration');
const VALIDATE_CLI = path.join(REPOSITORY_ROOT, 'scripts', 'validate-board.js');
const GUIDE_PATH = path.join(REPOSITORY_ROOT, 'docs', 'git-collaboration.md');

function read(relativePath) {
  return fs.readFileSync(path.join(REPOSITORY_ROOT, relativePath), 'utf8');
}

function readFixtureBundle() {
  return {
    boardSource: fs.readFileSync(path.join(FIXTURE_ROOT, 'BOARD.md'), 'utf8'),
    configSource: fs.readFileSync(path.join(FIXTURE_ROOT, 'KANBAN-CONFIG.md'), 'utf8'),
    historySource: fs.readFileSync(path.join(FIXTURE_ROOT, 'KANBAN-HISTORY.md'), 'utf8'),
  };
}

function validateFixture(bundle) {
  return model.validateBundleSources(
    bundle.boardSource,
    bundle.configSource,
    bundle.historySource,
  );
}

test('the synthetic Git collaboration fixture validates as one complete three-file bundle', () => {
  assert.deepEqual(
    fs.readdirSync(FIXTURE_ROOT).sort(),
    [...storage.BUNDLE_FILES].sort(),
    'The reusable fixture must contain the complete bundle and no competing board files.',
  );

  const bundle = readFixtureBundle();
  const result = childProcess.spawnSync(
    process.execPath,
    [VALIDATE_CLI, FIXTURE_ROOT],
    { encoding: 'utf8' },
  );

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Kanban bundle valid: bundle format v1, 2 tickets, 1 label, 2 people, 5 history events/);
  assert.equal(validateFixture(bundle).cardCount, 2);
});

test('the fixture blocks a reviewed replacement when the complete base is stale', async () => {
  const base = readFixtureBundle();
  const emptyColumnAnchor = '<!-- empty -->';
  assert.ok(
    base.boardSource.includes(emptyColumnAnchor),
    'The fixture must retain the empty Inbox anchor used to build the intended save.',
  );
  const config = model.parseConfig(base.configSource);
  config.workspace.boardTitle = 'Externally updated synthetic board';
  const current = {
    ...base,
    configSource: model.serializeConfig(base.configSource, config),
  };
  const plan = model.planBundleSave({
    base,
    current: base,
    nextBoardSource: base.boardSource.replace(
      emptyColumnAnchor,
      '- [ ] AO-003 — Recheck the branch base · P3 · area:team-ops',
    ),
    nextConfigSource: base.configSource,
    saveBoard: true,
    saveConfig: false,
    at: '2026-01-07T09:00:00.000Z',
  });
  let writes = 0;

  await assert.rejects(storage.commitReviewedBundle({
    adapterId: 'git-collaboration-fixture',
    capabilities: storage.createCapabilities(),
    operationId: 'synthetic-stale-review',
    eventTimestamp: '2026-01-07T09:00:00.000Z',
    base,
    reviewed: base,
    next: plan.bundle,
    events: plan.events,
    changedFiles: plan.changedFiles,
    validate: validateFixture,
    read: async () => current,
    writeFile: async () => { writes += 1; },
  }), (error) => {
    assert.equal(error.code, 'stale-conflict');
    assert.deepEqual(error.changedFiles, ['KANBAN-CONFIG.md']);
    return true;
  });
  assert.equal(writes, 0, 'A stale complete-bundle review must never begin replacing files.');
});

test('Git collaboration documentation is linked from each relevant public workflow', () => {
  for (const relativePath of ['README.md', 'BOARD-STANDARDS.md', 'CONTRIBUTING.md']) {
    assert.match(
      read(relativePath),
      /(?:docs\/)?git-collaboration\.md/,
      `${relativePath} must link to the Git-backed collaboration workflow.`,
    );
  }
  assert.match(
    read('BOARD-STANDARDS.md'),
    /BOARD-STANDARDS\.md#agent-workflow|git-collaboration\.md/,
    'The board standard must connect collaboration guidance to agent generation.',
  );
});

test('the workflow treats the three files as one review and replacement boundary', () => {
  const guide = fs.readFileSync(GUIDE_PATH, 'utf8');

  for (const fileName of storage.BUNDLE_FILES) {
    assert.ok(guide.includes(fileName), `The workflow must name ${fileName}.`);
  }
  assert.match(
    guide,
    /review all three files as one bundle/i,
    'The workflow must forbid reviewing or replacing only the visibly edited file.',
  );
  assert.match(
    guide,
    /validate the complete intended three-file bundle before replacement/i,
    'The workflow must require complete-bundle validation before replacement.',
  );
});

test('the workflow preserves identities, history order, and unknown versioned fields', () => {
  const guide = fs.readFileSync(GUIDE_PATH, 'utf8');

  assert.match(guide, /ticket, label, person, and column IDs/i);
  assert.match(guide, /never renumber/i);
  assert.match(guide, /highest.*ID.*board.*history/is);
  assert.match(guide, /append-only history/i);
  assert.match(guide, /preserve.*unknown same-version fields/is);
});

test('the workflow makes stale recovery and non-transactional writes explicit', () => {
  const guide = fs.readFileSync(GUIDE_PATH, 'utf8');

  assert.match(
    guide,
    /does not provide transactional simultaneous\s+direct writes/i,
    'The workflow must not imply that simultaneous editors receive a database-like transaction.',
  );
  assert.match(guide, /reload/i);
  assert.match(guide, /compare/i);
  assert.match(guide, /export/i);
  assert.match(guide, /partial write/i);
  assert.doesNotMatch(
    guide,
    /automatic\s+retry\s+is\s+available/i,
    'The workflow must not describe recovery retries as automatic.',
  );
  assert.match(
    guide,
    /manual,\s*user-confirmed\s+retry.*verified,\s*non-ambiguous\s+prefix.*fresh\s+complete-bundle\s+read/is,
    'The workflow must require a manual retry only after verified, non-ambiguous recovery.',
  );
  assert.match(
    guide,
    /Git(?:'s)?\s+concurrency,\s+review,\s+merge,\s+or\s+access model/i,
    'LedgerBoard stale checks must not be described as a replacement for Git.',
  );
});

test('the workflow names access, sensitive-content, and network boundaries', () => {
  const guide = fs.readFileSync(GUIDE_PATH, 'utf8');

  assert.match(guide, /sensitive content/i);
  assert.match(guide, /Git.*history.*retain|retain.*Git.*history/is);
  assert.match(guide, /credentials/i);
  assert.match(
    guide,
    /LedgerBoard itself sends no board content to an application service/i,
  );
  assert.match(guide, /Git host|Git hosting/i);
  assert.match(guide, /CI runner/i);
});

test('the workflow includes the exact validation command and reviewable PR summaries', () => {
  const guide = fs.readFileSync(GUIDE_PATH, 'utf8');

  assert.match(
    guide,
    /npm run validate:board -- "\$BoardFolder"/,
    'The collaboration guide must use the supported validation command.',
  );
  assert.match(guide, /git diff --stat/);
  assert.match(guide, /git diff --numstat/);
  assert.doesNotMatch(
    guide,
    /first four commands summarize/i,
    'The workflow must not describe the whitespace safety check as a change summary.',
  );
  assert.match(
    guide,
    /first command checks diff whitespace and safety.*next three summarize file and line/is,
    'The workflow must distinguish the whitespace check from the summary commands.',
  );
  assert.match(
    guide,
    /future hosted collaboration tier/i,
    'The decision guide must distinguish future hosted synchronization.',
  );
  assert.match(
    guide,
    /shared storage adapter and conflict contracts/i,
  );
});

test('the workflow reuses the evidence-backed agent contract', () => {
  const guide = fs.readFileSync(GUIDE_PATH, 'utf8');

  assert.match(guide, /BOARD-STANDARDS\.md#agent-workflow/);
  assert.match(guide, /evidence-backed tickets/i);
  assert.match(guide, /highest-ID scanning/i);
  assert.match(guide, /never fabricate.*timestamp|no fabricated timestamps/i);
  assert.match(guide, /full validation/i);
  assert.match(guide, /no claim of success unless all required checks have passed/i);
});
