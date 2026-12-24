import { expect, test } from '@playwright/test';

import { boardAction, boardSource, columnCardIds, historySource, openBoard, openCardDialog, waitForSaved } from './helpers.mjs';

const card = (page, id) => page.locator(`[data-card-id="${id}"]`);
const menu = (page) => page.locator('#cardActionMenu');
const action = (page, label) => menu(page).getByRole('menuitem', { name: label, exact: true });

async function choose(page, id, label) {
  await card(page, id).click({ button: 'right' });
  await action(page, label).click();
}

async function moves(page, id) {
  return page.evaluate((ticketId) => window.LedgerBoardModel
    .parseHistory(window.ledgerboardHarness.historySource()).events
    .filter((event) => event.card === ticketId && event.event === 'moved'), id);
}

test.describe('ticket context-menu ordering', () => {
  test('moves the menu ticket to top and bottom, not another selected ticket, and persists both orders and history', async ({ page }) => {
    await page.clock.install();
    await openBoard(page);
    await openCardDialog(page, 'AO-001');
    await page.keyboard.press('Escape');
    await expect(card(page, 'AO-001')).toBeFocused();

    await choose(page, 'AO-002', 'Move to top');
    await expect.poll(() => columnCardIds(page, 'inbox')).toEqual(['AO-002', 'AO-001']);
    await expect(card(page, 'AO-002')).toBeFocused();
    await expect(page.locator('#saveStateLabel')).toHaveText('Unsaved changes');
    await page.clock.fastForward(1001);
    await waitForSaved(page);
    expect(await boardSource(page)).toMatch(/## Inbox[\s\S]*AO-002[\s\S]*AO-001[\s\S]*## Next/);
    expect(await moves(page, 'AO-002')).toMatchObject([{ from: 'inbox', to: 'inbox' }]);
    expect(await moves(page, 'AO-001')).toEqual([]);
    await expect(page.locator('#saveReviewDialog')).toBeHidden();

    await boardAction(page, '#reloadButton');
    await expect.poll(() => columnCardIds(page, 'inbox')).toEqual(['AO-002', 'AO-001']);
    await choose(page, 'AO-002', 'Move to bottom');
    await expect.poll(() => columnCardIds(page, 'inbox')).toEqual(['AO-001', 'AO-002']);
    await expect(card(page, 'AO-002')).toBeFocused();
    await page.clock.fastForward(1001);
    await waitForSaved(page);
    expect(await boardSource(page)).toMatch(/## Inbox[\s\S]*AO-001[\s\S]*AO-002[\s\S]*## Next/);
    expect(await moves(page, 'AO-002')).toMatchObject([{ from: 'inbox', to: 'inbox' }, { from: 'inbox', to: 'inbox' }]);
    expect(await moves(page, 'AO-001')).toEqual([]);

    await boardAction(page, '#reloadButton');
    await expect.poll(() => columnCardIds(page, 'inbox')).toEqual(['AO-001', 'AO-002']);
  });

  test('disables boundary actions, safely ignores them, and skips them in keyboard navigation', async ({ page }) => {
    await page.clock.install();
    await openBoard(page);
    const originalHistory = await historySource(page);

    await card(page, 'AO-001').click({ button: 'right' });
    await expect(action(page, 'Move to top')).toBeDisabled();
    await expect(action(page, 'Move to bottom')).toBeEnabled();
    await expect(action(page, 'Move to top')).toHaveAttribute('aria-disabled', 'true');
    await action(page, 'Move to top').dispatchEvent('click');
    await expect(menu(page)).toBeHidden();
    await expect(card(page, 'AO-001')).toBeFocused();

    await card(page, 'AO-002').focus();
    await page.keyboard.press('Shift+F10');
    await expect(action(page, 'Move to bottom')).toBeDisabled();
    await expect(action(page, 'Move to top')).toBeEnabled();
    await expect(action(page, 'Edit')).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(action(page, 'Duplicate')).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(action(page, 'Move to top')).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(action(page, 'Linked diagrams')).toBeFocused();
    await page.keyboard.press('End');
    await expect(action(page, 'Delete')).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await expect(action(page, 'Linked diagrams')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(card(page, 'AO-002')).toBeFocused();

    await page.clock.fastForward(3000);
    await expect(page.locator('#unsavedIndicator')).toBeHidden();
    expect(await page.evaluate(() => window.ledgerboardHarness.lastPosted('stageSave'))).toBeNull();
    expect(await historySource(page)).toBe(originalHistory);
    expect(await columnCardIds(page, 'inbox')).toEqual(['AO-001', 'AO-002']);
  });

  test('orders a ticket with the ContextMenu key and Enter, preserving focus and skip behavior', async ({ page }) => {
    await openBoard(page);
    await card(page, 'AO-001').focus();
    await page.keyboard.press('ContextMenu');
    await expect(action(page, 'Edit')).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await expect(action(page, 'Move to bottom')).toBeFocused();
    await page.keyboard.press('Enter');

    await expect.poll(() => columnCardIds(page, 'inbox')).toEqual(['AO-002', 'AO-001']);
    await expect(card(page, 'AO-001')).toBeFocused();
    await waitForSaved(page);
    expect(await moves(page, 'AO-001')).toMatchObject([{ from: 'inbox', to: 'inbox' }]);
  });

  test('handles empty and single-ticket columns without a write or history event', async ({ page }) => {
    await page.clock.install();
    await openBoard(page, { scenario: 'empty' });
    await expect(page.locator('.card-list[data-column="inbox"] #quickAddComposer')).toBeVisible();
    await expect(page.locator('.kanban-card')).toHaveCount(0);
    await expect(menu(page)).toBeHidden();

    await openBoard(page);
    await card(page, 'AO-003').click({ button: 'right' });
    await expect(action(page, 'Move to top')).toBeDisabled();
    await expect(action(page, 'Move to bottom')).toBeDisabled();
    await action(page, 'Move to bottom').dispatchEvent('click');
    await expect(menu(page)).toBeHidden();
    await expect(card(page, 'AO-003')).toBeFocused();
    await page.clock.fastForward(3000);
    expect(await columnCardIds(page, 'next')).toEqual(['AO-003']);
    expect(await page.evaluate(() => window.ledgerboardHarness.lastPosted('stageSave'))).toBeNull();
    expect(await moves(page, 'AO-003')).toEqual([]);
  });

  test('moves middle tickets to both edges of a large filtered column and retains other tickets', async ({ page }) => {
    await openBoard(page, { scenario: 'long-column' });
    const original = await columnCardIds(page, 'next');
    expect(original).toHaveLength(40);
    await page.locator('#searchInput').fill('Long-column');
    await expect(card(page, 'AO-003')).toBeHidden();

    await choose(page, 'AO-025', 'Move to top');
    await expect.poll(() => columnCardIds(page, 'next')).toEqual(['AO-025', ...original.filter((id) => id !== 'AO-025')]);
    await expect(card(page, 'AO-025')).toBeInViewport();
    await waitForSaved(page);
    expect(await moves(page, 'AO-025')).toMatchObject([{ from: 'next', to: 'next' }]);

    await choose(page, 'AO-025', 'Move to bottom');
    await expect.poll(() => columnCardIds(page, 'next')).toEqual([...original.filter((id) => id !== 'AO-025'), 'AO-025']);
    await expect(card(page, 'AO-025')).toBeInViewport();
    await waitForSaved(page);
    expect(await moves(page, 'AO-025')).toHaveLength(2);
    expect(await moves(page, 'AO-003')).toEqual([]);
    await boardAction(page, '#reloadButton');
    await expect.poll(() => columnCardIds(page, 'next')).toEqual([...original.filter((id) => id !== 'AO-025'), 'AO-025']);
  });

  test('merges an external edit to another ticket while recording only the menu reorder', async ({ page }) => {
    await page.clock.install();
    await openBoard(page);
    await choose(page, 'AO-002', 'Move to top');
    await page.evaluate(() => {
      const harness = window.ledgerboardHarness;
      harness.externalWrite({ boardSource: harness.boardSource().replace('Ship assignment history', 'External edit') });
    });
    await page.clock.fastForward(3000);
    await waitForSaved(page);

    expect(await columnCardIds(page, 'inbox')).toEqual(['AO-002', 'AO-001']);
    expect(await boardSource(page)).toContain('External edit');
    expect(await moves(page, 'AO-002')).toMatchObject([{ from: 'inbox', to: 'inbox' }]);
    expect(await moves(page, 'AO-001')).toEqual([]);
    await expect(page.locator('#saveReviewDialog')).toBeHidden();
  });

  test('keeps competing placements explicit and records only the chosen local reorder', async ({ page }) => {
    await page.clock.install();
    await openBoard(page, { scenario: 'long-column' });
    await choose(page, 'AO-025', 'Move to top');
    await page.evaluate(() => {
      const harness = window.ledgerboardHarness;
      const board = window.LedgerBoardModel.parseBoard(harness.boardSource());
      window.LedgerBoardModel.moveCard(board, 'AO-025', 'next', 2);
      harness.externalWrite({ boardSource: window.LedgerBoardModel.serializeBoard(board) });
    });
    await page.clock.fastForward(3000);
    const conflict = page.locator('[data-conflict-id="ticket:AO-025:order"]');
    await expect(conflict).toBeVisible();
    await expect(page.locator('#saveReviewDialog')).toBeHidden();
    await conflict.getByRole('button', { name: 'Keep mine' }).click();
    await page.clock.fastForward(3000);
    await waitForSaved(page);

    expect((await columnCardIds(page, 'next'))[0]).toBe('AO-025');
    expect(await moves(page, 'AO-025')).toMatchObject([{ from: 'next', to: 'next' }]);
    expect(await moves(page, 'AO-003')).toEqual([]);
  });
});
