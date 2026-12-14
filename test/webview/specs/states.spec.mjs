import { expect, test } from '@playwright/test';

import { boardSource, openBoard, openCardDialog, saveNow, waitForSaved } from './helpers.mjs';

test.describe('load, save, and recovery states', () => {
  test('queues edits until the reviewed replacement is explicitly confirmed', async ({ page }) => {
    await page.clock.install();
    await openBoard(page);
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardTitle').fill('Review before writing');
    await page.locator('#submitCardButton').click();
    await page.clock.fastForward(3000);
    expect(await page.evaluate(() => window.ledgerboardHarness.lastPosted('save'))).toBeNull();
    await expect(page.locator('#saveStateLabel')).toHaveText('Review required');

    await page.locator('#saveButton').click();
    await expect(page.locator('#saveReviewDialog')).toBeVisible();
    await expect(page.locator('#saveStateLabel')).toHaveText('Review required');
    await expect(page.locator('#saveReviewDetails')).toContainText('BOARD.md');
    await expect(page.locator('#saveReviewDetails')).toContainText('KANBAN-HISTORY.md');
    expect(await page.evaluate(() => window.ledgerboardHarness.lastPosted('save'))).toBeNull();
    await expect(page.locator('#keepLocalButton')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.locator('#saveReviewDialog')).toBeHidden();
    await expect(page.locator('#saveButton')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('#saveReviewDialog')).toBeVisible();
    await page.locator('#replaceReviewedButton').focus();
    await page.keyboard.press('Enter');
    await waitForSaved(page);
    expect(await boardSource(page)).toContain('Review before writing');
  });

  test('blocks a changed preflight and exports both pending and current bundles', async ({ page }) => {
    await openBoard(page);
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardTitle').fill('Pending local change');
    await page.locator('#submitCardButton').click();
    await page.locator('#saveButton').click();
    await expect(page.locator('#saveReviewDialog')).toBeVisible();
    await page.evaluate(() => {
      const current = window.ledgerboardHarness;
      current.replaceSources({
        configSource: `${current.configSource()}\n`,
        historySource: `${current.historySource()}\n`,
      });
    });
    await page.locator('#replaceReviewedButton').click();
    await expect(page.locator('#saveReviewDialog')).toBeVisible();
    await expect(page.locator('#saveReviewNotice')).toContainText('KANBAN-CONFIG.md');
    await expect(page.locator('#saveReviewNotice')).toContainText('KANBAN-HISTORY.md');
    await expect(page.locator('#replaceReviewedButton')).toBeDisabled();
    await expect(page.locator('#saveState')).toHaveAttribute('data-state', 'error');
    await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Pending local change');
    const downloadPromise = page.waitForEvent('download');
    await page.locator('#exportRecoveryButton').click();
    const download = await downloadPromise;
    const payload = JSON.parse(await (await download.createReadStream()).toArray().then((chunks) => Buffer.concat(chunks).toString()));
    expect(payload.review.next.boardSource).toContain('Pending local change');
    expect(payload.failure.current.configSource.endsWith('\n\n')).toBe(true);
    expect(payload.failure.current.historySource.endsWith('\n\n')).toBe(true);
  });

  test('preserves and labels stored files and dirty editor buffers before reload', async ({ page }) => {
    await openBoard(page);
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardTitle').fill('Pending while editor is dirty');
    await page.locator('#submitCardButton').click();
    await page.locator('#saveButton').click();
    await expect(page.locator('#saveReviewDialog')).toBeVisible();
    await page.evaluate(() => {
      const harness = window.ledgerboardHarness;
      const stored = {
        boardSource: harness.boardSource(),
        configSource: harness.configSource(),
        historySource: harness.historySource(),
      };
      const editorBuffers = {
        ...stored,
        configSource: `${stored.configSource}\n# Unsaved editor change`,
      };
      harness.saveError({
        code: 'stale-conflict',
        message: 'The reviewed bundle changed: KANBAN-CONFIG.md.',
        canRetry: false,
        changedFiles: ['KANBAN-CONFIG.md'],
        current: stored,
        expected: editorBuffers,
        currentLabel: 'Stored files',
        expectedLabel: 'Open editor buffers',
        documentDiskDivergence: true,
      });
    });

    await expect(page.locator('#saveReviewComparison')).toContainText('Stored files');
    await expect(page.locator('#saveReviewComparison')).toContainText('Open editor buffers');
    await expect(page.locator('#saveReviewComparison')).toContainText('# Unsaved editor change');
    await expect(page.locator('#reviewReloadButton')).toBeDisabled();

    let dialogs = 0;
    page.on('dialog', async (dialog) => {
      dialogs += 1;
      await dialog.dismiss();
    });
    await page.locator('#keepLocalButton').click();
    await page.locator('#reloadButton').click();
    expect(dialogs).toBe(0);
    expect(await page.evaluate(() =>
      window.ledgerboardHarness.posted.filter((message) => message.type === 'reload').length)).toBe(0);

    const downloadPromise = page.waitForEvent('download');
    await page.locator('#exportRecoveryButton').click();
    const download = await downloadPromise;
    const payload = JSON.parse(await (await download.createReadStream()).toArray().then(
      (chunks) => Buffer.concat(chunks).toString(),
    ));
    expect(payload.failure.currentLabel).toBe('Stored files');
    expect(payload.failure.expectedLabel).toBe('Open editor buffers');
    expect(payload.failure.current.configSource).not.toContain('# Unsaved editor change');
    expect(payload.failure.expected.configSource).toContain('# Unsaved editor change');
  });

  test('requires a new review and separate confirmation before replacing a changed board', async ({ page }) => {
    await openBoard(page);
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardTitle').fill('Pending local replacement');
    await page.locator('#submitCardButton').click();
    await page.locator('#saveButton').click();
    await expect(page.locator('#saveReviewDialog')).toBeVisible();
    await page.evaluate(() => {
      const harness = window.ledgerboardHarness;
      harness.replaceSources({ boardSource: `${harness.boardSource()}\n` });
    });
    await page.locator('#replaceReviewedButton').click();
    await expect(page.locator('#reviewLatestButton')).toBeVisible();
    await page.locator('#reviewLatestButton').click();
    await expect(page.locator('#saveReviewDetails')).toContainText('Changes since the original base: BOARD.md');
    await expect(page.locator('#replaceReviewedButton')).toBeEnabled();
    page.once('dialog', (dialog) => dialog.accept());
    await page.locator('#replaceReviewedButton').click();
    await waitForSaved(page);
    expect(await boardSource(page)).toContain('Pending local replacement');
  });

  test('retains the original partial evidence when a later recovery read fails', async ({ page }) => {
    await openBoard(page);
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardTitle').fill('Recovery evidence');
    await page.locator('#submitCardButton').click();
    await page.locator('#saveButton').click();
    await expect(page.locator('#saveReviewDialog')).toBeVisible();
    await page.evaluate(() => {
      window.ledgerboardHarness.saveError({
        code: 'partial-write', message: 'A file failed.', canRetry: true,
        recovery: { operationId: 'original-operation', persistedFiles: ['BOARD.md'], ambiguous: false },
      });
      window.ledgerboardHarness.saveError({
        code: 'missing-bundle-file', message: 'KANBAN-HISTORY.md is missing.', canRetry: false,
      });
    });
    await expect(page.locator('#retryReviewedButton')).toBeHidden();
    const downloadPromise = page.waitForEvent('download');
    await page.locator('#exportRecoveryButton').click();
    const download = await downloadPromise;
    const payload = JSON.parse(await (await download.createReadStream()).toArray().then((chunks) => Buffer.concat(chunks).toString()));
    expect(payload.failure.recovery.operationId).toBe('original-operation');
    expect(payload.failure.recovery.persistedFiles).toEqual(['BOARD.md']);
    expect(payload.review.next.boardSource).toContain('Recovery evidence');
  });

  test('keeps review controls and comparison usable at a narrow viewport', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 720 });
    await openBoard(page);
    await openCardDialog(page, 'AO-004');
    await page.locator('#cardTitle').fill('Narrow review');
    await page.locator('#submitCardButton').click();
    await page.keyboard.press('Control+s');
    await expect(page.locator('#saveReviewDialog')).toBeVisible();
    await page.locator('#saveReviewDialog summary').click();
    const horizontalOverflow = await page.locator('#saveReviewDialog').evaluate(
      (dialog) => dialog.scrollWidth > dialog.clientWidth,
    );
    expect(horizontalOverflow).toBe(false);
    await expect(page.locator('#keepLocalButton')).toBeVisible();
    await expect(page.locator('#replaceReviewedButton')).toBeVisible();
  });

  test('shows the error panel when the bundle cannot be loaded', async ({ page }) => {
    await openBoard(page, { scenario: 'invalid' });

    await expect(page.locator('#welcomePanel')).toBeVisible();
    await expect(page.locator('#welcomeTitle')).toHaveText('This board could not be loaded.');
    await expect(page.locator('#saveState')).toHaveAttribute('data-state', 'error');
    await expect(page.locator('#addCardButton')).toBeDisabled();
    await expect(page.locator('.kanban-card')).toHaveCount(0);
  });

  test('guides users to repair persisted duplicate labels without changing ticket references', async ({ page }) => {
    await openBoard(page, { scenario: 'duplicate-labels' });

    await expect(page.locator('#welcomeCopy')).toHaveText(
      'Duplicate label name "northstar launch". Labels are matched without regard to case or surrounding whitespace. '
      + 'Rename one label in KANBAN-CONFIG.md while keeping label IDs unchanged so ticket references remain valid.',
    );
    await expect(page.locator('#addCardButton')).toBeDisabled();
  });

  test('blocks a newer bundle version without rewriting it', async ({ page }) => {
    await openBoard(page, { scenario: 'future-version' });

    await expect(page.locator('#welcomeCopy')).toContainText('Bundle format 2 is not supported');
    await expect(page.locator('#saveState')).toHaveAttribute('data-state', 'error');
    await expect(page.locator('#addCardButton')).toBeDisabled();
  });

  test('surfaces and preserves same-version extension fields', async ({ page }) => {
    await openBoard(page, { scenario: 'future-fields' });

    await expect(page.locator('#saveStateLabel')).toHaveText('Compatibility review');
    await expect(page.locator('#statusMessage')).toContainText('compatibility warning');
    await expect(page.locator('#toastRegion')).toContainText('Unknown extension fields are preserved');
    const config = await page.evaluate(() => window.ledgerboardHarness.configSource());
    expect(config).toContain('"futureBundleField": true');
    expect(config).toContain('"futureWorkspaceField": "preserve"');
  });

  test('offers an explicit repair for an unversioned legacy declaration', async ({ page }) => {
    await openBoard(page, { scenario: 'legacy-version' });
    const originalConfig = await page.evaluate(() => window.ledgerboardHarness.configSource());

    await expect(page.locator('#saveStateLabel')).toHaveText('Compatibility review');
    await expect(page.locator('#repairButton')).toBeVisible();
    await page.locator('.view-tab[data-view="settings"]').click();
    await page.locator('#configWorkspaceName').fill('Silent migration attempt');
    await page.locator('#configWorkspaceName').blur();
    await page.locator('#settingsSaveButton').click();

    await expect(page.locator('#saveStateLabel')).toHaveText('Migration required');
    expect(await page.evaluate(() => window.ledgerboardHarness.configSource())).toBe(originalConfig);

    await page.locator('#repairButton').click();

    await expect(page.locator('#saveStateLabel')).toHaveText('Up to date');
    const config = await page.evaluate(() => window.ledgerboardHarness.configSource());
    expect(config).toContain('"version": 1');
    expect(config).toContain('"entities"');
    expect(config).not.toContain('"customers"');
  });

  test('offers normalization only when the model says it is safe', async ({ page }) => {
    await openBoard(page, { scenario: 'invalid' });
    await expect(page.locator('#welcomeNormalizeButton')).toBeHidden();

    await page.evaluate(() => window.ledgerboardHarness.loadError('Formatting drifted.', true));
    await expect(page.locator('#welcomeNormalizeButton')).toBeVisible();
    await expect(page.locator('#welcomeCopy')).toHaveText('Formatting drifted.');
  });

  test('repairs missing directory entries from the load error without changing ticket references', async ({ page }) => {
    await openBoard(page, { scenario: 'missing-directory' });

    await expect(page.locator('#welcomeRepairButton')).toBeVisible();
    await expect(page.locator('#welcomeCopy')).toContainText('Missing label configuration: missing-label');
    await page.locator('#welcomeRepairButton').click();

    await expect(page.locator('#welcomePanel')).toBeHidden();
    await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Confirm research themes');
    expect(await page.evaluate(() => window.ledgerboardHarness.configSource())).toContain('"id": "missing-label"');
    expect(await page.evaluate(() => window.ledgerboardHarness.lastPosted('repair'))).not.toBeNull();
  });

  test('marks the board dirty after an edit and clean after a save', async ({ page }) => {
    await openBoard(page);
    await expect(page.locator('#unsavedIndicator')).toBeHidden();
    await expect(page.locator('#saveButton')).toBeDisabled();

    await openCardDialog(page, 'AO-001');
    await page.locator('#cardTitle').fill('Renamed ticket');
    await page.locator('#submitCardButton').click();

    await expect(page.locator('#unsavedIndicator')).toBeVisible();
    await expect(page.locator('#saveButton')).toBeEnabled();

    await saveNow(page);
    expect(await boardSource(page)).toContain('Renamed ticket');
  });

  test('turns a stalled Markdown check into a retryable failure without losing edits', async ({ page }) => {
    await page.clock.install();
    await openBoard(page);
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardTitle').fill('Still local after timeout');
    await page.locator('#submitCardButton').click();
    await page.evaluate(() => window.ledgerboardHarness.holdStageSave());

    await page.locator('#saveButton').click();
    await expect(page.locator('#saveStateLabel')).toHaveText('Saving…');
    await page.clock.fastForward(15_001);

    await expect(page.locator('#saveState')).toHaveAttribute('data-state', 'error');
    await expect(page.locator('#saveStateLabel')).toHaveText('Save timed out');
    await expect(page.locator('#saveStateDetail')).toContainText('Select Save to retry');
    await expect(page.locator('#unsavedIndicator')).toBeVisible();
    await expect(page.locator('#saveButton')).toBeEnabled();
    await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Still local after timeout');
    expect(await page.evaluate(() =>
      window.ledgerboardHarness.lastPosted('cancelSave')?.requestId)).toBeTruthy();
  });

  test('limits safe stage retries and keeps the pending edit after transient failures', async ({ page }) => {
    await page.clock.install();
    await openBoard(page);
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardTitle').fill('Retained after transient retries');
    await page.locator('#submitCardButton').click();
    await page.evaluate(() => window.ledgerboardHarness.queueStageFailures([
      { code: 'offline-pending', message: 'Temporary read failure.', canRetry: true },
      { code: 'offline-pending', message: 'Temporary read failure.', canRetry: true },
      { code: 'offline-pending', message: 'Temporary read failure.', canRetry: true },
    ]));

    await page.locator('#saveButton').click();
    await expect(page.locator('#saveStateLabel')).toHaveText('Retrying…');
    await page.clock.fastForward(501);
    await expect(page.locator('#saveStateLabel')).toHaveText('Retrying…');
    await page.clock.fastForward(1001);

    await expect(page.locator('#saveState')).toHaveAttribute('data-state', 'error');
    await expect(page.locator('#saveStateDetail')).toContainText('Temporary read failure');
    await expect(page.locator('#unsavedIndicator')).toBeVisible();
    await expect(page.locator('#saveButton')).toBeEnabled();
    const attempts = await page.evaluate(() =>
      window.ledgerboardHarness.posted.filter((message) => message.type === 'stageSave').length);
    expect(attempts).toBe(3);
  });

  test('ignores a late Markdown review after retrying a timed-out check', async ({ page }) => {
    await page.clock.install();
    await openBoard(page);
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardTitle').fill('Stalled first version');
    await page.locator('#submitCardButton').click();
    await page.evaluate(() => window.ledgerboardHarness.holdStageSave());
    await page.locator('#saveButton').click();
    await page.clock.fastForward(15_001);
    await expect(page.locator('#saveStateLabel')).toHaveText('Save timed out');

    await openCardDialog(page, 'AO-001');
    await page.locator('#cardTitle').fill('Fresh retry version');
    await page.locator('#submitCardButton').click();
    await page.evaluate(() => window.ledgerboardHarness.resumeStageSave());
    await page.locator('#saveButton').click();
    await expect(page.locator('#saveReviewDialog')).toBeVisible();
    await page.evaluate(() => window.ledgerboardHarness.releaseStageSave());

    await expect(page.locator('#saveReviewComparison')).toContainText('Fresh retry version');
    await expect(page.locator('#saveReviewComparison')).not.toContainText('Stalled first version');
    await page.locator('#replaceReviewedButton').click();
    await waitForSaved(page);
    expect(await boardSource(page)).toContain('Fresh retry version');
  });

  test('reports an unknown outcome when a confirmed save stops responding', async ({ page }) => {
    await page.clock.install();
    await openBoard(page);
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardTitle').fill('Retained after write timeout');
    await page.locator('#submitCardButton').click();
    await page.locator('#saveButton').click();
    await expect(page.locator('#saveReviewDialog')).toBeVisible();
    await page.evaluate(() => window.ledgerboardHarness.holdConfirmedSave());

    await page.locator('#replaceReviewedButton').click();
    await page.clock.fastForward(30_001);

    await expect(page.locator('#saveStateLabel')).toHaveText('Save outcome unknown');
    await expect(page.locator('#saveStateDetail')).toContainText('Review or export the pending save');
    await expect(page.locator('#saveReviewDialog')).toBeVisible();
    await expect(page.locator('#exportRecoveryButton')).toBeVisible();
    await expect(page.locator('#replaceReviewedButton')).toBeDisabled();
    await expect(page.locator('#saveButton')).toBeEnabled();
    await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Retained after write timeout');

    await page.locator('#keepLocalButton').click();
    await expect(page.locator('#saveReviewDialog')).toBeHidden();
    await page.locator('#saveButton').click();
    await expect(page.locator('#saveReviewDialog')).toBeVisible();

    await page.evaluate(() => window.ledgerboardHarness.releaseConfirmedSave());
    await expect(page.locator('#saveStateLabel')).toHaveText('Save outcome unknown');
    await expect(page.locator('#unsavedIndicator')).toBeVisible();
    expect(await boardSource(page)).toContain('Retained after write timeout');
  });

  test('shows adapter capabilities and an actionable partial-save state', async ({ page }) => {
    await openBoard(page);
    await expect(page.locator('#statusMessage')).toContainText('VS Code workspace adapter');
    await expect(page.locator('#statusMessage')).toContainText('Live external-change detection');

    await openCardDialog(page, 'AO-001');
    await page.locator('#cardTitle').fill('Pending provider write');
    await page.locator('#submitCardButton').click();
    await page.evaluate(() => window.ledgerboardHarness.saveError({
      code: 'partial-save',
      message: 'Persisted files: BOARD.md. Remaining files: KANBAN-HISTORY.md. Retry or reload.',
      canRetry: true,
      recovery: {
        persistedFiles: ['BOARD.md'],
        failedFile: 'KANBAN-HISTORY.md',
        eventTimestamp: '2026-04-03T12:00:00.000Z',
        ambiguous: false,
        canRetry: true,
      },
    }));

    await expect(page.locator('#saveStateLabel')).toHaveText('Save incomplete');
    await expect(page.locator('#saveStateDetail')).toContainText('Persisted files: BOARD.md');
    await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Pending provider write');
  });

  test('blocks automatic retry after an ambiguous storage outcome', async ({ page }) => {
    await openBoard(page);
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardTitle').fill('Provider outcome unknown');
    await page.locator('#submitCardButton').click();
    await page.evaluate(() => window.ledgerboardHarness.saveError({
      code: 'write-ambiguous',
      message: 'The provider write could not be verified. Reload or compare before continuing.',
      canRetry: false,
      recovery: {
        persistedFiles: ['BOARD.md'],
        failedFile: 'KANBAN-HISTORY.md',
        eventTimestamp: '2026-04-03T12:00:00.000Z',
        ambiguous: true,
        canRetry: false,
        observationUnavailable: true,
      },
    }));

    await expect(page.locator('#saveStateLabel')).toHaveText('Save outcome unknown');
    await expect(page.locator('#saveButton')).toBeDisabled();
  });

  test('saves with the keyboard shortcut', async ({ page }) => {
    await openBoard(page);
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardTitle').fill('Saved by shortcut');
    await page.locator('#submitCardButton').click();
    await expect(page.locator('#unsavedIndicator')).toBeVisible();

    await page.keyboard.press('Control+s');

    await expect(page.locator('#saveReviewDialog')).toBeVisible();
    await page.locator('#replaceReviewedButton').click();
    await waitForSaved(page);
    expect(await boardSource(page)).toContain('Saved by shortcut');
  });

  test('surfaces a save failure without losing the pending edit', async ({ page }) => {
    await openBoard(page);
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardTitle').fill('Conflicting edit');
    await page.locator('#submitCardButton').click();

    // Simulate the file changing on disk between the read and the write.
    await page.evaluate(() => window.ledgerboardHarness.corruptDisk('# Rewritten elsewhere\n'));
    await page.locator('#saveButton').click();

    await expect(page.locator('#saveReviewDialog')).toBeVisible();
    await expect(page.locator('#saveReviewDetails')).toContainText('BOARD.md');
    await expect(page.locator('#saveReviewComparison')).toContainText('# Rewritten elsewhere');
    expect(await boardSource(page)).toBe('# Rewritten elsewhere\n');
    await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Conflicting edit');
  });

  test('warns instead of reloading when an external change lands on dirty state', async ({ page }) => {
    await openBoard(page);
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardTitle').fill('Local work in progress');
    await page.locator('#submitCardButton').click();

    await page.evaluate(() => window.ledgerboardHarness.externalChange('BOARD.md'));

    await expect(page.locator('#saveStateLabel')).toHaveText('External change');
    await expect(page.locator('#statusMessage')).toContainText('Your unsaved changes are kept');
    await expect(page.locator('#externalChangeNotice')).toHaveAttribute('data-kind', 'conflict');
    await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Local work in progress');
  });

  test('reloads silently when an external change lands on clean state', async ({ page }) => {
    await openBoard(page);
    await page.evaluate(() => window.ledgerboardHarness.externalChange('BOARD.md'));

    await expect(page.locator('.kanban-card')).toHaveCount(6);
    await expect(page.locator('#saveState')).toHaveAttribute('data-state', 'saved');
    const reloads = await page.evaluate(() =>
      window.ledgerboardHarness.posted.filter((message) => message.type === 'reload').length);
    expect(reloads).toBe(1);
  });

  test('recovers to a working board after a reported save error', async ({ page }) => {
    await openBoard(page);
    await page.evaluate(() => window.ledgerboardHarness.saveError('Disk is read only.'));
    await expect(page.locator('#saveState')).toHaveAttribute('data-state', 'error');

    await page.locator('#reloadButton').click();

    await expect(page.locator('#saveState')).toHaveAttribute('data-state', 'saved');
    await expect(page.locator('.kanban-card')).toHaveCount(6);
  });
});
