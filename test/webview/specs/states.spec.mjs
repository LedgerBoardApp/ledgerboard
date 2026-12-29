import { expect, test } from '@playwright/test';

import { boardAction, boardSource, holdOrdinaryAutosave, openBoard, openCardDialog, saveNow, waitForSaved } from './helpers.mjs';

test.describe('saved time', () => {
  test.use({ locale: 'en-US', timezoneId: 'UTC' });

  test('uses the browser clock settings without seconds', async ({ page }) => {
    await page.clock.install({ time: new Date('2026-04-03T15:04:00Z') });
    await openBoard(page);
    await expect(page.locator('#statusMessage')).toContainText('Saved in the folder harness, 3:04 PM');
  });
});

test.describe('load, save, and recovery states', () => {
  test('autosaves ordinary edits after the brief pending state without a review dialog', async ({ page }) => {
    await page.clock.install();
    await openBoard(page);
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardTitle').fill('Review before writing');
    await page.locator('#cardPanelClose').click();
    await page.clock.fastForward(3000);
    await waitForSaved(page);
    await expect(page.locator('#saveReviewDialog')).toBeHidden();
    expect(await page.evaluate(() => window.ledgerboardHarness.lastPosted('save'))).toBeNull();
    expect(await boardSource(page)).toContain('Review before writing');
  });

  test('blocks a changed preflight and exports both pending and current bundles', async ({ page }) => {
    await openBoard(page);
    await holdOrdinaryAutosave(page);
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardTitle').fill('Pending local change');
    await page.locator('#cardPanelClose').click();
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
    await holdOrdinaryAutosave(page);
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardTitle').fill('Pending while editor is dirty');
    await page.locator('#cardPanelClose').click();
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
    await boardAction(page, '#reloadButton');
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
    await holdOrdinaryAutosave(page);
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardTitle').fill('Pending local replacement');
    await page.locator('#cardPanelClose').click();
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
    await page.locator('#replaceReviewedButton').click();
    await expect(page.locator('#appConfirmDialog')).toBeVisible();
    await page.locator('#appConfirmDialog').getByRole('button', { name: 'Replace files' }).click();
    await waitForSaved(page);
    expect(await boardSource(page)).toContain('Pending local replacement');
  });

  test('does not replace files when a newer review arrives during confirmation', async ({ page }) => {
    await openBoard(page);
    await holdOrdinaryAutosave(page);
    await page.evaluate(() => window.addEventListener('message', (event) => {
      if (event.data?.type === 'saveReview') window.__lastSaveReview = event.data;
    }));
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardTitle').fill('Keep the first review separate');
    await page.locator('#cardPanelClose').click();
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
    await page.locator('#replaceReviewedButton').click();
    await expect(page.locator('#appConfirmDialog')).toBeVisible();
    const previous = await page.evaluate(() => window.ledgerboardHarness.posted.filter((message) => message.type === 'confirmSave').map((message) => message.operationId));
    await page.evaluate(() => {
      const message = window.__lastSaveReview;
      window.__replacementReview = `${message.review.operationId}-new`;
      window.dispatchEvent(new MessageEvent('message', { data: {
        ...message, requestId: undefined, review: { ...message.review, operationId: window.__replacementReview, changes: [] },
      } }));
    });
    await expect.poll(() => page.evaluate(() => window.__lastSaveReview.review.operationId))
      .toBe(await page.evaluate(() => window.__replacementReview));
    await page.locator('#appConfirmDialog').getByRole('button', { name: 'Replace files' }).click();
    await expect(page.locator('#appConfirmDialog')).toBeHidden();
    await expect(page.locator('#saveReviewDialog')).toBeVisible();
    await expect(page.locator('.toast[data-tone="warning"]')).toContainText('The review changed');
    expect(await page.evaluate(() => window.ledgerboardHarness.posted.filter((message) => message.type === 'confirmSave').map((message) => message.operationId))).toEqual(previous);
  });

  test('does not reload unsaved work when the files change during confirmation', async ({ page }) => {
    await openBoard(page);
    await holdOrdinaryAutosave(page);
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardTitle').fill('Keep this local edit');
    await page.locator('#cardPanelClose').click();
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: {
      type: 'externalChange', fileName: 'BOARD.md', status: 'valid',
    } })));
    await expect(page.locator('#externalChangeNotice')).toBeVisible();
    await boardAction(page, '#reloadButton');
    await expect(page.locator('#appConfirmDialog')).toBeVisible();
    await page.evaluate(() => {
      const harness = window.ledgerboardHarness;
      const model = window.LedgerBoardModel;
      const board = model.parseBoard(harness.boardSource());
      model.findCard(board, 'AO-002').card.title = 'External edit during confirmation';
      harness.externalWrite({ boardSource: model.serializeBoard(board) });
    });
    await expect(page.locator('#externalChangeNotice')).toBeHidden();
    await page.locator('#appConfirmDialog').getByRole('button', { name: 'Reload board' }).click();
    await expect(page.locator('#appConfirmDialog')).toBeHidden();
    await expect(page.locator('.toast[data-tone="warning"]')).toContainText('The board changed');
    await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Keep this local edit');
    expect(await page.evaluate(() => window.ledgerboardHarness.lastPosted('reload'))).toBeNull();
  });

  test('retains the original partial evidence when a later recovery read fails', async ({ page }) => {
    await openBoard(page);
    await holdOrdinaryAutosave(page);
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardTitle').fill('Recovery evidence');
    await page.locator('#cardPanelClose').click();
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
    await page.locator('#cardPanelClose').click();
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
    await expect(page.locator('#welcomeTitle')).toHaveText('BOARD.md has a mistake');
    await expect(page.locator('#saveState')).toBeHidden();
    await expect(page.locator('#addCardButton')).toBeDisabled();
    await expect(page.locator('.kanban-card')).toHaveCount(0);
  });

  test('guides users to repair persisted duplicate labels without changing ticket references', async ({ page }) => {
    await openBoard(page, { scenario: 'duplicate-labels' });

    await expect(page.locator('#welcomeCopy')).toHaveText(
      'Two labels have the same name. Give one a different name and keep their IDs unchanged so tickets still point to the right label. Nothing was changed.',
    );
    await expect(page.locator('#addCardButton')).toBeDisabled();
  });

  test('blocks a newer bundle version without rewriting it', async ({ page }) => {
    await openBoard(page, { scenario: 'future-version' });

    await expect(page.locator('#welcomeTitle')).toHaveText('KANBAN-CONFIG.md uses a newer version');
    await expect(page.locator('#welcomeCopy')).toContainText('Open it with a newer version of LedgerBoard');
    await expect(page.locator('#welcomeConnectButton')).toHaveText('Open KANBAN-CONFIG.md');
    await expect(page.locator('#welcomeRepairButton')).toBeHidden();
    await expect(page.locator('#saveState')).toBeHidden();
    await expect(page.locator('#addCardButton')).toBeDisabled();
  });

  test('surfaces and preserves same-version extension fields', async ({ page }) => {
    await openBoard(page, { scenario: 'future-fields' });

    await expect(page.locator('#saveStateLabel')).toHaveText('Compatibility review');
    await expect(page.locator('#statusMessage')).toContainText('opened with 3 warnings');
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
    await boardAction(page, '#boardSettingsButton');
    await page.locator('#configBoardTitle').fill('Silent migration attempt');
    await page.locator('#configBoardTitle').blur();
    await page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true })));

    await expect(page.locator('#saveStateLabel')).toHaveText('Migration required');
    expect(await page.evaluate(() => window.ledgerboardHarness.configSource())).toBe(originalConfig);

    await page.locator('#settingsView #repairButton').click();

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
    await expect(page.locator('#welcomeCopy')).toHaveText('Correct the file in a text editor and try again. Nothing was changed.');
    await expect(page.locator('#welcomeDetails')).toContainText('Formatting drifted.');
  });

  test('repairs missing directory entries from the load error without changing ticket references', async ({ page }) => {
    await openBoard(page, { scenario: 'missing-directory' });

    await expect(page.locator('#welcomeRepairButton')).toBeVisible();
    await expect(page.locator('#welcomeCopy')).toContainText('uses the label missing-label');
    await expect(page.locator('#welcomeDetails')).toContainText('Missing label configuration: missing-label');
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
    await page.locator('#cardPanelClose').click();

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
    await page.locator('#cardPanelClose').click();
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
    await page.locator('#cardPanelClose').click();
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
    await page.locator('#cardPanelClose').click();
    await page.evaluate(() => window.ledgerboardHarness.holdStageSave());
    await page.locator('#saveButton').click();
    await page.clock.fastForward(15_001);
    await expect(page.locator('#saveStateLabel')).toHaveText('Save timed out');

    await openCardDialog(page, 'AO-001');
    await page.locator('#cardTitle').fill('Fresh retry version');
    await page.locator('#cardPanelClose').click();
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
    await page.locator('#cardPanelClose').click();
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
    await expect(page.locator('#statusMessage')).toContainText('Saved in the folder harness');
    await expect(page.locator('#statusMessage')).not.toContainText('adapter');

    await openCardDialog(page, 'AO-001');
    await page.locator('#cardTitle').fill('Pending provider write');
    await page.locator('#cardPanelClose').click();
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
    await page.locator('#cardPanelClose').click();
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
    await page.locator('#cardPanelClose').click();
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
    await page.locator('#cardPanelClose').click();

    // Simulate the file changing on disk between the read and the write.
    await page.evaluate(() => window.ledgerboardHarness.corruptDisk('# Rewritten elsewhere\n'));
    await page.locator('#saveButton').click();

    await expect(page.locator('#projectConflictDialog')).toBeVisible();
    await expect(page.locator('#projectConflictDialog')).toContainText('cannot be read');
    await page.locator('#projectConflictDetails summary').click();
    await expect(page.locator('#projectConflictMarkdown')).toContainText('# Rewritten elsewhere');
    await expect(page.locator('#saveReviewDialog')).toBeHidden();
    expect(await boardSource(page)).toBe('# Rewritten elsewhere\n');
    await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Conflicting edit');
  });

  test('warns instead of reloading when an external change lands on dirty state', async ({ page }) => {
    await openBoard(page);
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardTitle').fill('Local work in progress');
    await page.locator('#cardPanelClose').click();

    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: {
      type: 'externalChange', fileName: 'BOARD.md', status: 'valid',
    } })));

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

    await boardAction(page, '#reloadButton');

    await expect(page.locator('#saveState')).toHaveAttribute('data-state', 'saved');
    await expect(page.locator('.kanban-card')).toHaveCount(6);
  });
});
