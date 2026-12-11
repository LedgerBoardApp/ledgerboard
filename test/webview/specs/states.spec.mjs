import { expect, test } from '@playwright/test';

import { boardSource, openBoard, openCardDialog, saveNow, waitForSaved } from './helpers.mjs';

test.describe('load, save, and recovery states', () => {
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

    await expect(page.locator('#saveState')).toHaveAttribute('data-state', 'error');
    await expect(page.locator('#toastRegion')).toContainText('Reload before saving');
    await expect(page.locator('#repairButton')).toBeVisible();
    await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Conflicting edit');
  });

  test('warns instead of reloading when an external change lands on dirty state', async ({ page }) => {
    await openBoard(page);
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardTitle').fill('Local work in progress');
    await page.locator('#submitCardButton').click();

    await page.evaluate(() => window.ledgerboardHarness.externalChange('BOARD.md'));

    await expect(page.locator('#saveStateLabel')).toHaveText('External change');
    await expect(page.locator('#statusMessage')).toContainText('Reload to reconcile');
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
