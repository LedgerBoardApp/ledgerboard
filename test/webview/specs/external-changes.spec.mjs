import { expect, test } from '@playwright/test';

import { boardSource, openBoard, openCardDialog } from './helpers.mjs';

function externalWrite(page, edit) {
  return page.evaluate(({ edit }) => {
    const harness = window.ledgerboardHarness;
    const sources = {};
    if (edit.board) sources.boardSource = harness.boardSource().replace(edit.board[0], edit.board[1]);
    if (edit.config) sources.configSource = harness.configSource().replace(edit.config[0], edit.config[1]);
    if (edit.boardSource !== undefined) sources.boardSource = edit.boardSource;
    harness.externalWrite(sources);
  }, { edit });
}

function externalReloads(page) {
  return page.evaluate(() => window.ledgerboardHarness.posted
    .filter((message) => message.type === 'reload' && message.external).length);
}

const RENAME_AO_002 = ['Define reporting signal', 'Define reporting signal externally'];

test.describe('external Markdown changes', () => {
  test('refreshes a clean board in place and keeps filters and focus', async ({ page }) => {
    await openBoard(page);
    await page.locator('#priorityFilter').selectOption('P2');
    await page.locator('[data-card-id="AO-003"]').focus();

    await externalWrite(page, { board: RENAME_AO_002 });

    await expect(page.locator('[data-card-id="AO-002"]')).toContainText('Define reporting signal externally');
    await expect(page.locator('#priorityFilter')).toHaveValue('P2');
    await expect(page.locator('[data-card-id="AO-002"]')).toHaveClass(/is-filtered-out/);
    await expect(page.locator('[data-card-id="AO-003"]')).toBeFocused();
    await expect(page.locator('#statusMessage')).toContainText('BOARD.md changed outside LedgerBoard. The board was refreshed.');
    await expect(page.locator('#saveState')).toHaveAttribute('data-state', 'saved');
    await expect(page.locator('#externalChangeNotice')).toBeHidden();
    expect(await externalReloads(page)).toBe(1);
  });

  test('coalesces repeated notifications into a single refresh', async ({ page }) => {
    await openBoard(page);
    await page.evaluate(() => window.ledgerboardHarness.holdExternalReloads());

    await externalWrite(page, { board: ['Define reporting signal', 'Draft one'] });
    await externalWrite(page, { board: ['Draft one', 'Draft two'] });
    await externalWrite(page, { board: ['Draft two', 'Final reporting signal'] });
    expect(await externalReloads(page)).toBe(1);

    await page.evaluate(() => window.ledgerboardHarness.releaseExternalReloads());

    await expect(page.locator('[data-card-id="AO-002"]')).toContainText('Final reporting signal');
    await expect(page.locator('#statusMessage')).toContainText('BOARD.md changed outside LedgerBoard');
    expect(await externalReloads(page)).toBe(1);
  });

  test('refreshes labels, filters, and analytics after an external configuration change', async ({ page }) => {
    await openBoard(page);

    await externalWrite(page, { config: ['Northstar launch', 'Northstar programme'] });

    await expect(page.locator('[data-card-id="AO-001"] .card-entity')).toHaveText('Northstar programme');
    await expect(page.locator('#areaFilter option[value="northstar"]')).toHaveText('Northstar programme');
    await expect(page.locator('#statusMessage')).toContainText('KANBAN-CONFIG.md changed outside LedgerBoard');
    await page.locator('.view-tab[data-view="analytics"]').click();
    await expect(page.locator('#entityChart')).toContainText('Northstar programme');
  });

  test('keeps unsaved edits and offers a decision when the files change underneath them', async ({ page }) => {
    await openBoard(page);
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardTitle').fill('Local work in progress');
    await page.locator('#submitCardButton').click();
    const reloadsBefore = await externalReloads(page);

    await externalWrite(page, { board: RENAME_AO_002 });

    const notice = page.locator('#externalChangeNotice');
    await expect(notice).toBeVisible();
    await expect(notice).toHaveAttribute('data-kind', 'conflict');
    await expect(notice).toContainText('while you have unsaved changes. Nothing was overwritten.');
    await expect(page.locator('#saveStateLabel')).toHaveText('External change');
    await expect(page.locator('#statusMessage')).toContainText('Your unsaved changes are kept');
    await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Local work in progress');
    await expect(page.locator('[data-card-id="AO-002"]')).not.toContainText('externally');
    expect(await boardSource(page)).toContain('Define reporting signal externally');
    expect(await externalReloads(page)).toBe(reloadsBefore);

    await page.locator('#externalCompareButton').click();
    await expect(page.locator('#saveReviewDialog')).toBeVisible();
    await expect(page.locator('#saveReviewComparison')).toContainText('Define reporting signal externally');
    await expect(page.locator('#saveReviewComparison')).toContainText('Local work in progress');
    await page.locator('#keepLocalButton').click();
    await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Local work in progress');

    page.once('dialog', (dialog) => dialog.accept());
    await page.locator('#externalLoadButton').click();

    await expect(page.locator('[data-card-id="AO-002"]')).toContainText('Define reporting signal externally');
    await expect(page.locator('[data-card-id="AO-001"]')).not.toContainText('Local work in progress');
    await expect(notice).toBeHidden();
  });

  test('keeps the conflict visible when the user chooses to keep editing', async ({ page }) => {
    await openBoard(page);
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardTitle').fill('Still editing locally');
    await page.locator('#submitCardButton').click();
    await externalWrite(page, { board: RENAME_AO_002 });

    await page.locator('#externalDismissButton').click();

    await expect(page.locator('#externalChangeNotice')).toBeHidden();
    await expect(page.locator('#searchInput')).toBeFocused();
    await expect(page.locator('#saveStateLabel')).toHaveText('External change');
    await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Still editing locally');
  });

  test('defers the refresh while a ticket dialog is open and applies it on close', async ({ page }) => {
    await openBoard(page);
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardTitle').fill('Typed but not applied');

    await externalWrite(page, { board: RENAME_AO_002 });

    await expect(page.locator('#externalChangeNotice')).toHaveAttribute('data-kind', 'deferred');
    await expect(page.locator('#cardDialog')).toBeVisible();
    await expect(page.locator('#cardTitle')).toHaveValue('Typed but not applied');
    expect(await externalReloads(page)).toBe(0);

    await page.keyboard.press('Escape');

    await expect(page.locator('#cardDialog')).toBeHidden();
    await expect(page.locator('[data-card-id="AO-002"]')).toContainText('Define reporting signal externally');
    await expect(page.locator('#externalChangeNotice')).toBeHidden();
  });

  test('turns a deferred refresh into a conflict when the open dialog creates local edits', async ({ page }) => {
    await openBoard(page);
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardTitle').fill('Applied after the external write');

    await externalWrite(page, { board: RENAME_AO_002 });
    await page.locator('#submitCardButton').click();

    await expect(page.locator('#externalChangeNotice')).toHaveAttribute('data-kind', 'conflict');
    await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Applied after the external write');
    expect(await externalReloads(page)).toBe(0);
  });

  test('keeps the last valid board when an external write is malformed, then recovers', async ({ page }) => {
    await openBoard(page);
    const original = await boardSource(page);

    await externalWrite(page, { boardSource: '# Harness Board\n\n---\n\n## Inbox\n\n- [ ] broken ticket line\n' });

    const notice = page.locator('#externalChangeNotice');
    await expect(notice).toHaveAttribute('data-kind', 'invalid');
    await expect(notice).toContainText('BOARD.md changed outside LedgerBoard but cannot be loaded');
    await expect(notice).toContainText('The board still shows the last valid version');
    await expect(page.locator('#externalRepairButton')).toBeVisible();
    await expect(page.locator('#saveStateLabel')).toHaveText('External file invalid');
    await expect(page.locator('.kanban-card')).toHaveCount(6);
    await expect(page.locator('#welcomePanel')).toBeHidden();

    await externalWrite(page, { boardSource: original.replace(RENAME_AO_002[0], RENAME_AO_002[1]) });

    await expect(notice).toBeHidden();
    await expect(page.locator('[data-card-id="AO-002"]')).toContainText('Define reporting signal externally');
    await expect(page.locator('#saveState')).toHaveAttribute('data-state', 'saved');
  });

  test('reports a file that turns malformed during the refresh without replacing the board', async ({ page }) => {
    await openBoard(page);
    await page.evaluate(() => window.ledgerboardHarness.holdExternalReloads());
    await externalWrite(page, { board: RENAME_AO_002 });
    await page.evaluate(() => window.ledgerboardHarness.corruptDisk('# Rewritten mid-refresh\n'));

    await page.evaluate(() => window.ledgerboardHarness.releaseExternalReloads());

    await expect(page.locator('#externalChangeNotice')).toHaveAttribute('data-kind', 'invalid');
    await expect(page.locator('.kanban-card')).toHaveCount(6);
    await expect(page.locator('#welcomePanel')).toBeHidden();
  });
});
