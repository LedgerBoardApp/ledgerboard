import { expect, test } from '@playwright/test';

import { openBoard } from './helpers.mjs';

async function openDraft(page) {
  await page.goto('/?standalone');
  await page.locator('#startNewBoardButton').click();
  await expect(page.locator('#draftBoardHeading')).toBeVisible();
}

test('places the project, true save state and scoped navigation in a compact workspace', async ({ page }) => {
  await openBoard(page);
  const workspace = page.locator('#boardWorkspace');
  await expect(workspace).toBeVisible();
  await expect(workspace.locator('#boardTitle')).toHaveText('Harness board');
  await expect(workspace.locator('#saveStateLabel')).toHaveText('Up to date');
  await expect(workspace.locator('.view-tab[data-view="board"]')).toHaveText('Tickets');
  await expect(workspace.locator('.view-tab[data-view="analytics"]')).toHaveText('Analytics');
  await expect(workspace.locator('#boardSettingsButton')).toHaveAccessibleName('Board settings');
  await expect(workspace.locator('#boardMembers .person-avatar')).toHaveCount(4);
  await expect(workspace.locator('#boardActionsMenu')).toBeHidden();
  await expect(workspace.locator('#searchInput')).toHaveAttribute('aria-keyshortcuts', '/');
  await expect(workspace.locator('#addCardButton')).toHaveAttribute('aria-keyshortcuts', 'n');
  await expect(page.locator('.board-stats')).toBeHidden();
  await expect(page.locator('.select-control')).toHaveCount(3);
  await expect(page.locator('.select-control').first()).toBeHidden();
  await expect(page.locator('.kanban-column').first().locator('.column-status use')).toHaveAttribute('href', '#board-inbox');
  await expect(page.locator('.kanban-column').last().locator('.column-status use')).toHaveAttribute('href', '#board-done');
});

test('opens filters as a keyboard popover and shows removable, resettable chips', async ({ page }) => {
  await openBoard(page);
  const filters = page.locator('#filtersToggle');
  await filters.click();
  await expect(filters).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('#areaFilter')).toBeFocused();
  await page.locator('#areaFilter').selectOption('northstar');
  await page.locator('#priorityFilter').selectOption('P1');
  await expect(page.locator('#filterCount')).toHaveText('2');
  await expect(page.locator('#filterSummary')).toContainText('0 of 6 tickets');
  await expect(page.locator('#filterSummary')).toContainText('Northstar launch');
  await expect(page.locator('#filterSummary')).toContainText('P1');
  await page.keyboard.press('Escape');
  await expect(page.locator('#filtersPopover')).toBeHidden();
  await expect(filters).toBeFocused();
  await page.getByRole('button', { name: 'Remove filter: P1' }).click();
  await expect(page.locator('#filterCount')).toHaveText('1');
  await expect(page.locator('#filterSummary')).toContainText('3 of 6 tickets');
  await page.getByRole('button', { name: 'Clear all' }).click();
  await expect(page.locator('#filterSummary')).toBeHidden();
  await expect(page.locator('#filterCount')).toBeHidden();
  await expect(page.locator('.kanban-card:not(.is-filtered-out)')).toHaveCount(6);
  await filters.click();
  await page.locator('.view-tab[data-view="analytics"]').click();
  await page.locator('.view-tab[data-view="board"]').click();
  await expect(page.locator('#filtersPopover')).toBeHidden();
  await expect(filters).toHaveAttribute('aria-expanded', 'false');
});

test('exposes secondary board actions through a keyboard menu without a legacy toolbar', async ({ page }) => {
  await openBoard(page);
  const toggle = page.locator('#boardActionsToggle');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('#reloadButton')).toBeVisible();
  await expect(page.locator('#reloadButton')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('#boardActionsMenu')).toBeHidden();
  await expect(toggle).toBeFocused();
  await page.keyboard.press('/');
  await expect(page.locator('#searchInput')).toBeFocused();
});

test('uses the real guide for a new board and keeps storage actions in context', async ({ page }) => {
  await openDraft(page);
  await expect(page.locator('#draftBoardTitle')).toHaveText('Untitled board');
  await expect(page.locator('#boardView')).toHaveAccessibleName('Untitled board');
  await expect(page.locator('#draftBoardStatus')).toHaveText('Draft in this tab');
  await expect(page.locator('#draftSaveButton')).toBeVisible();
  await expect(page.locator('#boardMembers')).toBeHidden();
  await expect(page.locator('#draftHint')).toContainText('Add it to Inbox');
  await expect(page.locator('.kanban-column[data-column="next"] .empty-column')).toHaveText('Ready to start');
  await expect(page.locator('.kanban-column[data-column="doing"] .empty-column')).toHaveText('Work in progress');
  await expect(page.locator('.kanban-column[data-column="blocked"] .empty-column')).toHaveText('Waiting for review');
  await expect(page.locator('.kanban-column[data-column="done"] .empty-column')).toHaveText('Completed work');
  await page.locator('#boardGuideButton').click();
  await expect(page.getByRole('dialog', { name: 'How they work together' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#boardGuideButton')).toBeFocused();
  await page.locator('#boardActionsToggle').click();
  await expect(page.locator('#newBoardButton')).toBeVisible();
  await expect(page.locator('#exportBundleButton')).toBeVisible();
  await expect(page.locator('#aboutButton')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.locator('#draftHintDismissButton').click();
  await expect(page.locator('#draftHint')).toBeHidden();
  await expect(page.locator('#addCardButton')).toBeFocused();
});

test('shows the empty-board hint for a connected board and names its real first column', async ({ page }) => {
  await openBoard(page, { scenario: 'empty' });
  await expect(page.locator('#draftHint')).toBeVisible();
  await expect(page.locator('#draftHint')).toContainText('Add it to Inbox');
  await expect(page.getByRole('button', { name: 'Add first ticket' })).toBeVisible();
  await page.getByRole('button', { name: 'Edit Inbox column name' }).click();
  const editor = page.getByRole('textbox', { name: 'Edit Inbox column name' });
  await editor.fill('Capture');
  await page.keyboard.press('Enter');
  await expect(page.locator('#draftHint')).toContainText('Add it to Capture');
  await page.locator('#draftHintDismissButton').click();
  await expect(page.locator('#draftHint')).toBeHidden();
  await expect(page.getByRole('button', { name: 'Add first ticket' })).toBeVisible();
});

test('keeps a narrow column navigator, a neighboring lane and touch search usable', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openBoard(page);
  const tabs = page.locator('#mobileColumnTabs .mobile-column-tab');
  await expect(tabs).toHaveCount(5);
  await expect(tabs.filter({ hasText: 'Doing' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#saveStateLabel')).toBeVisible();
  await expect(page.locator('#connectButton')).toBeVisible();
  await expect(tabs.filter({ hasText: 'Review' })).toHaveAccessibleName('Review / Blocked, 1 ticket');
  await expect(tabs.filter({ hasText: 'Review' }).locator('.mobile-column-count')).toBeHidden();
  await tabs.filter({ hasText: 'Next' }).click();
  await expect(tabs.filter({ hasText: 'Next' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.kanban-column[data-column="next"]')).toHaveClass(/is-mobile-active/);
  await expect.poll(() => page.locator('#boardCanvas').evaluate((canvas) => canvas.scrollLeft)).toBeGreaterThan(0);
  const geometry = await page.evaluate(() => {
    const lane = document.querySelector('.kanban-column[data-column="next"]').getBoundingClientRect();
    const neighbor = document.querySelector('.kanban-column[data-column="doing"]').getBoundingClientRect();
    return { left: lane.left, width: lane.width, neighbor: neighbor.left, viewport: window.innerWidth };
  });
  expect(geometry.left).toBeGreaterThanOrEqual(10);
  expect(geometry.width).toBeGreaterThan(280);
  expect(geometry.width).toBeLessThan(350);
  expect(geometry.neighbor).toBeLessThan(geometry.viewport);
  await page.locator('#showSearchButton').click();
  await expect(page.locator('#searchInput')).toBeFocused();
  await page.locator('#searchInput').fill('AO-003');
  await expect(page.locator('.kanban-card:not(.is-filtered-out)')).toHaveCount(1);
  await expect(page.locator('#filterSummary')).toContainText('Search: AO-003');
});

test('applies configured density and completion styling without losing ticket details', async ({ page }) => {
  await openBoard(page);
  const done = page.locator('[data-card-id="AO-006"]');
  await expect(done).toHaveClass(/is-complete/);
  await expect(done.locator('h3')).toHaveCSS('text-decoration-line', 'line-through');
  await expect(page.locator('[data-card-id="AO-004"] .priority-bars i')).toHaveCount(4);
  await expect(page.locator('[data-card-id="AO-002"] .card-assignee')).toHaveText('Unassigned');
  await page.locator('#boardSettingsButton').click();
  await page.getByRole('radio', { name: 'Compact' }).check();
  await page.locator('.view-tab[data-view="board"]').click();
  await expect(page.locator('#appShell')).toHaveAttribute('data-density', 'compact');
  await expect(page.locator('[data-card-id="AO-004"] .card-description')).toBeHidden();
});

test('renders dynamic columns and honors the configured accent in the active lane', async ({ page }) => {
  await openBoard(page);
  await page.locator('#boardSettingsButton').click();
  await page.locator('#addColumnButton').click();
  await page.locator('#configAccent').fill('#123456');
  await page.locator('#configAccent').dispatchEvent('input');
  await page.locator('.view-tab[data-view="board"]').click();
  await expect(page.locator('.kanban-column')).toHaveCount(6);
  await expect(page.locator('#mobileColumnTabs .mobile-column-tab')).toHaveCount(6);
  await expect(page.locator('#kanbanBoard')).toHaveCSS('--column-count', '6');
  await expect(page.locator('.kanban-column').last().locator('.column-status use')).toHaveAttribute('href', '#board-custom');
  await expect(page.locator('.kanban-column[data-column="doing"] .column-status')).toHaveCSS('color', 'rgb(18, 52, 86)');
});

test('uses the approved standalone light and dark board surfaces', async ({ page }) => {
  await openDraft(page);
  const workspace = page.locator('#boardWorkspace');
  await expect(workspace).toHaveCSS('background-color', 'rgb(250, 249, 246)');
  await page.locator('#startThemeButton').click();
  await expect(workspace).toHaveCSS('background-color', 'rgb(20, 21, 25)');
  await expect(page.locator('.kanban-column').first()).toHaveCSS('border-radius', '16px');
  await page.locator('#startThemeButton').click();
  await expect(workspace).toHaveCSS('background-color', 'rgb(250, 249, 246)');
});
