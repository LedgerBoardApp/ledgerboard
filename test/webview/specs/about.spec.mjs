import { readFile } from 'node:fs/promises';

import { expect, test } from '@playwright/test';

import { boardSource, openBoard, openCardDialog, waitForSaved, boardAction } from './helpers.mjs';

const packageVersion = JSON.parse(
  await readFile(new URL('../../../package.json', import.meta.url), 'utf8'),
).version;

async function renameCard(page, cardId, title) {
  await openCardDialog(page, cardId);
  await page.locator('#cardTitle').fill(title);
  await page.locator('#cardPanelClose').click();
  await expect(page.locator('#cardDialog')).toBeHidden();
}

function startSaveBeforeUpdate(page) {
  return page.evaluate(() => {
    window.__updateSafetyResult = null;
    window.LedgerBoardSession.saveBeforeUpdate().then((result) => {
      window.__updateSafetyResult = result;
    });
  });
}

function saveBeforeUpdateResult(page) {
  return page.evaluate(() => window.__updateSafetyResult);
}

test('opens About from an open board, closes with Escape, and restores focus', async ({ page }) => {
  await openBoard(page);

  await boardAction(page, '#aboutButton');
  const about = page.getByRole('dialog', { name: 'About LedgerBoard' });
  await expect(about).toBeVisible();
  await expect(page.locator('#aboutTitle')).toBeFocused();
  await expect(page.locator('#aboutTitle')).toHaveCSS('outline-style', 'none');
  // The harness serves an unstamped panel, which must not borrow a release.
  await expect(page.locator('#aboutVersion')).toHaveText('LedgerBoard development build');
  await expect(page.locator('#aboutChannel')).toContainText('does not identify a published release');
  await expect(page.locator('#aboutWhatsNewLink')).toBeHidden();

  await page.keyboard.press('Escape');
  await expect(about).toBeHidden();
  await expect(page.locator('#boardActionsToggle')).toBeFocused();
});

test('small dialogs and settings share the same close control geometry', async ({ page }) => {
  await page.goto('/?standalone');
  await page.locator('#startNewBoardButton').click();
  const geometry = async (selector) => page.locator(selector).evaluate((button) => {
    const rect = button.getBoundingClientRect();
    const parent = button.closest('dialog, .board-drawer').getBoundingClientRect();
    const icon = button.querySelector('svg').getBoundingClientRect();
    return [rect.width, rect.height, icon.width, icon.height, parent.right - rect.right];
  });
  await boardAction(page, '#aboutButton');
  const about = await geometry('#aboutDialog .close-dialog-button');
  expect(about.slice(0, 4)).toEqual([36, 36, 18, 18]);
  await expect(page.locator('#aboutStorageDetails')).toBeVisible();
  const storageFont = await page.locator('#aboutStorageDetails summary').evaluate((element) => getComputedStyle(element).fontSize);
  const licencesFont = await page.locator('#aboutDialog .font-licences > summary').evaluate((element) => getComputedStyle(element).fontSize);
  expect(storageFont).toBe(licencesFont);
  expect(storageFont).toBe('16px');
  await page.keyboard.press('Escape');
  await boardAction(page, '#boardSettingsButton');
  expect(await geometry('#settingsCloseIcon')).toEqual(about);
  await page.keyboard.press('Escape');
  await boardAction(page, '#projectGuideButton');
  expect(await geometry('#startGuideClose')).toEqual(about);
  await page.keyboard.press('Escape');
  await boardAction(page, '#connectButton');
  await expect(page.locator('#projectPlaceDialog')).toBeVisible();
  expect(await geometry('#projectPlaceClose')).toEqual(about);
});

test('opens About from the empty board project menu and returns focus there', async ({ page }) => {
  await page.goto('/?standalone#board');
  await expect(page.locator('#welcomePanel')).toBeHidden();
  await expect(page.locator('#kanbanBoard .kanban-column')).toHaveCount(5);

  await boardAction(page, '#aboutButton');
  await expect(page.getByRole('dialog', { name: 'About LedgerBoard' })).toBeVisible();
  await page.getByRole('button', { name: 'Close', exact: true }).last().click();
  await expect(page.locator('#aboutDialog')).toBeHidden();
  await expect(page.locator('#boardActionsToggle')).toBeFocused();
});

test('opens the landing page from standalone and keeps its build dialog reachable', async ({ page }) => {
  await page.goto('/?standalone');
  await page.locator('#startBrand').click();
  await expect(page.locator('#startHome')).toBeVisible();
  await page.locator('#tourBuildButton').click();
  await expect(page.getByRole('dialog', { name: 'About LedgerBoard' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#tourBuildButton')).toBeFocused();
});

test('the installed VS Code extension shows its own version without a web reload action', async ({ page }) => {
  await page.goto('/?installedExtension');
  await expect(page.locator('.kanban-column')).toHaveCount(5);

  await boardAction(page, '#aboutButton');
  await expect(page.locator('#aboutVersion')).toHaveText(`LedgerBoard ${packageVersion}`);
  await expect(page.locator('#aboutChannel')).toContainText(
    `version ${packageVersion} of the installed LedgerBoard VS Code extension`,
  );
  const whatsNew = page.getByRole('link', { name: "What's new in this version" });
  await expect(whatsNew).toHaveAttribute(
    'href',
    `https://github.com/LedgerBoardApp/ledgerboard/releases/tag/v${packageVersion}`,
  );
  await expect(whatsNew).toHaveAttribute('target', '_blank');
  await expect(page.locator('#aboutUpdate')).toBeHidden();
  await expect(page.locator('#ledgerboardUpdateNotice')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /reload to update|save and reload/i })).toHaveCount(0);
});

test('keeps About reachable and inside the viewport at a narrow width', async ({ page }) => {
  await page.setViewportSize({ width: 620, height: 900 });
  await openBoard(page);

  await expect(page.locator('#boardActionsToggle')).toBeInViewport({ ratio: 1 });
  await page.locator('#boardActionsToggle').click();
  await expect(page.locator('#aboutButton')).toBeInViewport({ ratio: 1 });
  await boardAction(page, '#aboutButton');
  const box = await page.locator('#aboutDialog').boundingBox();
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(620);
  await expect(page.locator('#closeAboutButton')).toBeInViewport();
});

test('a board waits for an in-flight save and later edits before it is safe to update', async ({ page }) => {
  await openBoard(page);
  await renameCard(page, 'AO-001', 'First edit before the update');
  await page.evaluate(() => window.ledgerboardHarness.holdConfirmedSave());

  await startSaveBeforeUpdate(page);
  await expect(page.locator('#saveReviewDialog')).toBeVisible();
  await page.locator('#replaceReviewedButton').click();
  await expect(page.locator('#saveState')).toHaveAttribute('data-state', 'saving');

  // A change made while the first write is still in flight must also be saved.
  await renameCard(page, 'AO-002', 'Second edit during the save');
  await page.evaluate(() => window.ledgerboardHarness.releaseConfirmedSave());
  expect(await saveBeforeUpdateResult(page)).toBeNull();

  await expect(page.locator('#saveReviewDialog')).toBeVisible();
  await page.locator('#replaceReviewedButton').click();
  await expect.poll(() => saveBeforeUpdateResult(page)).toEqual({ ok: true, status: 'clean' });
  await waitForSaved(page);
  const saved = await boardSource(page);
  expect(saved).toContain('First edit before the update');
  expect(saved).toContain('Second edit during the save');
});

test('a failed or declined save leaves the board open and reports why', async ({ page }) => {
  await openBoard(page);
  await renameCard(page, 'AO-001', 'Kept after a failed save');
  await page.evaluate(() => window.ledgerboardHarness.queueStageFailures([
    { message: 'The disk is unavailable', code: 'storage-error', canRetry: false },
  ]));

  await startSaveBeforeUpdate(page);
  await expect.poll(() => saveBeforeUpdateResult(page)).toMatchObject({
    ok: false,
    status: 'failed',
    message: expect.stringContaining('The disk is unavailable'),
  });
  await expect(page.locator('#unsavedIndicator')).toBeVisible();
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Kept after a failed save');

  await startSaveBeforeUpdate(page);
  await expect(page.locator('#saveReviewDialog')).toBeVisible();
  await page.locator('#keepLocalButton').click();
  await expect.poll(() => saveBeforeUpdateResult(page)).toMatchObject({ ok: false, status: 'failed' });
  await expect(page.locator('#unsavedIndicator')).toBeVisible();
});

test('an open pristine ticket is safe and pending typing blocks an update until it is applied', async ({ page }) => {
  await openBoard(page);
  await openCardDialog(page, 'AO-001');

  expect(await page.evaluate(() => window.LedgerBoardSession.updateSafety())).toMatchObject({ status: 'clean' });
  await page.locator('#cardTitle').fill('Pending during the update');
  const safety = await page.evaluate(() => window.LedgerBoardSession.updateSafety());
  expect(safety).toMatchObject({ status: 'editing' });
  await page.keyboard.press('Escape');
  await expect(page.locator('#cardDialog')).toBeHidden();
  expect(await page.evaluate(() => window.LedgerBoardSession.updateSafety())).toMatchObject({ status: 'unsaved' });
  await waitForSaved(page);
  expect(await page.evaluate(() => window.LedgerBoardSession.updateSafety())).toMatchObject({ status: 'clean' });
});
