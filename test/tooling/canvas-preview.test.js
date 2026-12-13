const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const path = require('node:path');
const test = require('node:test');
const { pathToFileURL } = require('node:url');
const model = require('../../src/webview/board-model.js');
const { REPOSITORY_ROOT } = require('../helpers/repository.js');

const EXTENSION_ROOT = path.join(REPOSITORY_ROOT, '.github', 'extensions', 'ledgerboard-preview');

test('project canvas resolves the current repository without branch-specific paths', async () => {
  const moduleUrl = pathToFileURL(path.join(EXTENSION_ROOT, 'repository-path.mjs')).href;
  const { repositoryRootFromExtensionRoot } = await import(moduleUrl);

  assert.equal(repositoryRootFromExtensionRoot(EXTENSION_ROOT), REPOSITORY_ROOT);
});

test('project canvas scripts have valid JavaScript syntax', () => {
  [
    'extension.mjs',
    'preview-save.mjs',
    'repository-path.mjs',
    'sample-data.mjs',
    'harness.js',
  ].forEach((fileName) => {
    const result = childProcess.spawnSync(
      process.execPath,
      ['--check', path.join(EXTENSION_ROOT, fileName)],
      { encoding: 'utf8' },
    );
    assert.equal(result.status, 0, result.stderr);
  });
});

test('project canvas injects its host into the self-contained webview', () => {
  const source = require('node:fs').readFileSync(path.join(EXTENSION_ROOT, 'extension.mjs'), 'utf8');

  assert.match(source, /LEDGERBOARD_HOST/);
  assert.match(source, /bGVkZ2VyYm9hcmQ/);
  assert.doesNotMatch(source, /\/assets\/(?:styles|board-model|app)/);
  assert.doesNotMatch(source, /\{\{(?:cspSource|nonce|stylesUri|modelUri|appUri)\}\}/);
});

test('project canvas reports labels with an entities compatibility alias', () => {
  const source = require('node:fs').readFileSync(path.join(EXTENSION_ROOT, 'extension.mjs'), 'utf8');

  assert.match(source, /description: "Report the number of tickets, people, labels, and history events in the sandbox\."/);
  assert.match(source, /labels: validation\.config\.entities\.length/);
  assert.match(source, /entities: validation\.config\.entities\.length/);
});

test('project canvas host correlates staged saves and cancellation responses', () => {
  const source = require('node:fs').readFileSync(path.join(EXTENSION_ROOT, 'harness.js'), 'utf8');

  assert.match(source, /message\.type === "stageSave"/);
  assert.match(source, /message\.type === "confirmSave" \|\| message\.type === "retrySave"/);
  assert.match(source, /message\.type === "cancelSave"/);
  assert.match(source, /requestId: message\.requestId/);
});

test('project canvas sample data validates against the shared model', async () => {
  const moduleUrl = pathToFileURL(path.join(EXTENSION_ROOT, 'sample-data.mjs')).href;
  const { createSampleBundle } = await import(moduleUrl);
  const bundle = createSampleBundle(model);
  const validation = model.validateBundleSources(
    bundle.boardSource,
    bundle.configSource,
    bundle.historySource,
  );

  assert.equal(validation.cardCount, 9);
  assert.equal(validation.config.entities.length, 3);
  assert.equal(validation.config.people.length, 4);
  assert.equal(validation.historyEvents.length, 5);
});

test('project canvas stages, confirms, and cancels correlated reviewed saves', async () => {
  const sampleModuleUrl = pathToFileURL(path.join(EXTENSION_ROOT, 'sample-data.mjs')).href;
  const saveModuleUrl = pathToFileURL(path.join(EXTENSION_ROOT, 'preview-save.mjs')).href;
  const [{ createSampleBundle }, { stagePreviewSave, confirmPreviewSave, cancelPreviewSave }] =
    await Promise.all([import(sampleModuleUrl), import(saveModuleUrl)]);
  const entry = {
    state: createSampleBundle(model),
    nextSaveOperation: 0,
    stagedSave: null,
    cancelledSaveRequests: new Set(),
    activeConfirmedSaveRequestId: null,
  };
  const originalBoard = entry.state.boardSource;
  const nextBoardSource = originalBoard.replace(
    'Confirm customer research themes',
    'Confirm reviewed customer research themes',
  );
  const review = stagePreviewSave(
    model,
    entry,
    {
      requestId: 'preview-request-1',
      request: {
        base: structuredClone(entry.state),
        nextBoardSource,
        nextConfigSource: entry.state.configSource,
        saveBoard: true,
        saveConfig: false,
      },
    },
    '2026-12-12T00:00:00.000Z',
  );

  assert.equal(entry.state.boardSource, originalBoard, 'Staging must not mutate preview files.');
  assert.match(review.operationId, /^preview-save-/);
  assert.deepEqual(review.changedFiles, ['BOARD.md', 'KANBAN-HISTORY.md']);
  const saved = confirmPreviewSave(model, entry, {
    requestId: 'preview-confirm-1',
    operationId: review.operationId,
  });
  assert.match(saved.boardSource, /Confirm reviewed customer research themes/);
  assert.equal(entry.stagedSave, null);

  const secondReview = stagePreviewSave(
    model,
    entry,
    {
      requestId: 'preview-request-2',
      request: {
        base: structuredClone(entry.state),
        nextBoardSource: entry.state.boardSource.replace(
          'Review local-first privacy guidance',
          'Review cancelled privacy guidance',
        ),
        nextConfigSource: entry.state.configSource,
        saveBoard: true,
        saveConfig: false,
      },
    },
    '2026-12-12T00:01:00.000Z',
  );
  cancelPreviewSave(entry, { requestId: 'preview-request-2' });

  assert.throws(
    () => confirmPreviewSave(model, entry, {
      requestId: 'preview-confirm-2',
      operationId: secondReview.operationId,
    }),
    /no longer available/,
  );
  assert.doesNotMatch(entry.state.boardSource, /Review cancelled privacy guidance/);
});
