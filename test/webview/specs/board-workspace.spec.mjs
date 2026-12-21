import { expect, test } from '@playwright/test';

import { closeSettings, openBoard, openCardDialog, openSettings } from './helpers.mjs';

async function openDraft(page) {
  await page.goto('/?standalone');
  await page.locator('#startNewBoardButton').click();
  await expect(page.locator('#draftBoardHeading')).toBeVisible();
}

async function settleBoardScroll(page) {
  await page.evaluate(() => new Promise((resolve) => {
    const canvas = document.getElementById('boardCanvas');
    let previous = canvas.scrollLeft;
    let stable = 0;
    const deadline = performance.now() + 1_000;
    function frame() {
      const current = canvas.scrollLeft;
      stable = current === previous ? stable + 1 : 0;
      previous = current;
      if (stable >= 6 || performance.now() >= deadline) resolve();
      else requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  }));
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

test('launches the sample from a new board and keeps storage actions in context', async ({ page }) => {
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
  await expect(page.locator('#boardTitle')).toHaveText('Website launch');
  await page.locator('#sampleReturn').click();
  await expect(page.locator('#draftBoardTitle')).toHaveText('Untitled board');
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
  await closeSettings(page);
  await page.locator('.view-tab[data-view="board"]').click();
  await expect(page.locator('#appShell')).toHaveAttribute('data-density', 'compact');
  await expect(page.locator('[data-card-id="AO-004"] .card-description')).toBeHidden();
});

test('renders dynamic columns and honors the configured accent in the active lane', async ({ page }) => {
  await openBoard(page);
  await page.locator('#boardSettingsButton').click();
  await openSettings(page, 'columns');
  await page.locator('#addColumnButton').click();
  await openSettings(page);
  await page.locator('#configAccent').fill('#123456');
  await page.locator('#configAccent').dispatchEvent('input');
  await closeSettings(page);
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

for (const width of [600, 768, 960, 1100]) {
  test(`preserves explicit draft lane choices after scroll settles at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 768 ? 1024 : 900 });
    await openDraft(page);
    const canvas = page.locator('#boardCanvas');
    for (const column of ['done', 'blocked', 'doing', 'next', 'inbox']) {
      const tab = page.locator(`#mobileColumnTabs [data-column="${column}"]`);
      await tab.click();
      await settleBoardScroll(page);
      await expect(tab).toHaveAttribute('aria-pressed', 'true');
      await expect(page.locator(`#mobileColumnTabs [aria-pressed="true"]`)).toHaveCount(1);
      await expect(page.locator(`.kanban-column[data-column="${column}"]`)).toHaveClass(/is-mobile-active/);
      const geometry = await page.evaluate((id) => {
        const canvas = document.getElementById('boardCanvas').getBoundingClientRect();
        const lane = document.querySelector(`.kanban-column[data-column="${id}"]`).getBoundingClientRect();
        return { visible: Math.min(lane.right, canvas.right) - Math.max(lane.left, canvas.left) };
      }, column);
      expect(geometry.visible).toBeGreaterThan(75);
      await expect(canvas).toBeVisible();
    }
  });
}

test('keeps touch swipes in charge of the active lane after an explicit jump', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openDraft(page);
  const tabs = page.locator('#mobileColumnTabs');
  await tabs.locator('[data-column="done"]').click();
  await settleBoardScroll(page);
  await expect(tabs.locator('[data-column="done"]')).toHaveAttribute('aria-pressed', 'true');
  const canvas = page.locator('#boardCanvas');
  const bounds = await canvas.boundingBox();
  const client = await page.context().newCDPSession(page);
  const y = Math.min(bounds.y + 100, 700);
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 50, y }] });
  for (const x of [90, 130, 170, 210, 250, 290, 320]) {
    await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] });
  }
  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await settleBoardScroll(page);
  await expect(tabs.locator('[data-column="done"]')).toHaveAttribute('aria-pressed', 'false');
  await expect(tabs.locator('[aria-pressed="true"]')).toHaveCount(1);
  await client.detach();
});

test('keeps a clamped draft lane through a board render and viewport resize', async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 1024 });
  await openDraft(page);
  const done = page.locator('#mobileColumnTabs [data-column="done"]');
  await done.click();
  await settleBoardScroll(page);
  await expect(done).toHaveAttribute('aria-pressed', 'true');
  await openCardDialog(page, null);
  await page.locator('#cardTitle').fill('A ticket while Done is selected');
  await page.locator('#submitCardButton').click();
  await settleBoardScroll(page);
  await expect(done).toHaveAttribute('aria-pressed', 'true');
  await page.setViewportSize({ width: 600, height: 900 });
  await settleBoardScroll(page);
  await expect(done).toHaveAttribute('aria-pressed', 'true');
});

test('places lane counts next to their names and leaves long names and hover rename usable', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openDraft(page);
  const lane = page.locator('.kanban-column[data-column="inbox"]');
  const title = lane.locator('.column-title-text');
  const count = lane.locator('.column-count');
  const add = lane.locator('.column-add-button');
  const geometry = await lane.evaluate((column) => {
    const title = column.querySelector('.column-title-text').getBoundingClientRect();
    const count = column.querySelector('.column-count').getBoundingClientRect();
    const add = column.querySelector('.column-add-button').getBoundingClientRect();
    return { gap: count.left - title.right, addGap: add.left - count.right };
  });
  expect(geometry.gap).toBeGreaterThanOrEqual(6);
  expect(geometry.gap).toBeLessThanOrEqual(9);
  expect(geometry.addGap).toBeGreaterThan(100);
  await title.hover();
  await expect(lane.locator('.column-edit-cue')).toHaveCSS('opacity', '1');
  await page.getByRole('button', { name: 'Edit Inbox column name' }).click();
  const editor = page.getByRole('textbox', { name: 'Edit Inbox column name' });
  await editor.fill('A very long inbox for incoming work');
  await page.keyboard.press('Enter');
  const long = await lane.evaluate((column) => {
    const title = column.querySelector('.column-title-text');
    const count = column.querySelector('.column-count').getBoundingClientRect();
    const add = column.querySelector('.column-add-button').getBoundingClientRect();
    return {
      overflow: getComputedStyle(title).textOverflow,
      titleRight: title.getBoundingClientRect().right,
      countLeft: count.left,
      addLeft: add.left,
    };
  });
  expect(long.overflow).toBe('ellipsis');
  expect(long.titleRight).toBeLessThanOrEqual(long.countLeft);
  expect(long.countLeft).toBeLessThan(long.addLeft);
  await expect(count).toHaveText('0');
  await expect(add).toHaveAccessibleName('Add ticket to A very long inbox for incoming work');
});

test('renders the reference status icon geometry for every default lane', async ({ page }) => {
  await openDraft(page);
  await expect(page.locator('#board-inbox path')).toHaveAttribute('d', 'M3 13 6.5 5h11l3.5 8v6H3zm0 0h5l1.7 2.5h4.6L16 13h5');
  await expect(page.locator('#board-next path')).toHaveAttribute('d', 'M8 12h8m-3.5-3.5L16 12l-3.5 3.5');
  await expect(page.locator('#board-doing circle')).toHaveAttribute('r', '9');
  await expect(page.locator('#board-doing path')).toHaveAttribute('d', 'M12 5.8a6.2 6.2 0 0 1 0 12.4Z');
  await expect(page.locator('#board-blocked circle')).toHaveAttribute('r', '9');
  await expect(page.locator('#board-blocked path')).toHaveAttribute('d', 'M10 9v6m4-6v6');
  await expect(page.locator('#board-done circle')).toHaveAttribute('r', '9');
  await expect(page.locator('#board-done path')).toHaveAttribute('d', 'm8 12 2.6 2.6L16 9.4');
  await expect(page.locator('#board-done path')).toHaveAttribute('stroke', '#fff');
});

test('uses the standalone dark primary button tokens on a fresh draft', async ({ page }) => {
  await openDraft(page);
  const add = page.locator('#addCardButton');
  await expect(add).toHaveCSS('background-color', 'rgb(30, 32, 39)');
  await expect(add).toHaveCSS('color', 'rgb(255, 255, 255)');
  await page.locator('#startThemeButton').click();
  await expect(page.locator('html')).toHaveClass(/dark/);
  await expect(add).toHaveCSS('background-color', 'rgb(245, 244, 241)');
  await expect(add).toHaveCSS('color', 'rgb(24, 25, 30)');
  await add.hover();
  await expect.poll(() => add.evaluate((button) => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d');
    context.fillStyle = getComputedStyle(button).backgroundColor;
    context.fillRect(0, 0, 1, 1);
    return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
  })).toEqual([214, 213, 211]);
  await expect(add).toHaveCSS('color', 'rgb(24, 25, 30)');
});

test('themes draft save and fresh-board confirmation surfaces and controls in dark mode', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'showDirectoryPicker', { configurable: true, value: () => {} });
  });
  await openDraft(page);
  await page.locator('#startThemeButton').click();
  await page.locator('#draftSaveButton').click();
  const save = page.locator('#draftSaveDialog');
  await expect(save).toBeVisible();
  await expect(save).toHaveCSS('background-color', 'rgb(32, 33, 38)');
  await expect(save).toHaveCSS('color', 'rgb(248, 247, 243)');
  await expect(save.locator('.draft-file-detail')).toHaveCSS('background-color', 'rgb(42, 43, 50)');
  await expect(save.locator('.draft-file-detail')).toHaveCSS('border-top-color', 'rgb(52, 53, 62)');
  await expect(save.locator('#draftSaveCopy')).toHaveCSS('color', 'rgb(179, 180, 191)');
  await expect(save.locator('#draftSaveCancelButton')).toHaveCSS('background-color', 'rgb(32, 33, 38)');
  await expect(save.locator('#draftSaveCancelButton')).toHaveCSS('color', 'rgb(248, 247, 243)');
  await expect(save.locator('#draftSaveCancelButton')).toHaveCSS('border-top-color', 'rgb(76, 76, 87)');
  await expect(save.locator('#draftChooseFolderButton')).toHaveCSS('background-color', 'rgb(245, 244, 241)');
  await expect(save.locator('#draftChooseFolderButton')).toHaveCSS('color', 'rgb(24, 25, 30)');
  await page.locator('#draftSaveCancelButton').click();
  await openCardDialog(page, null);
  await page.locator('#cardTitle').fill('A ticket to keep');
  await page.locator('#submitCardButton').click();
  await page.locator('#boardActionsToggle').click();
  await page.locator('#newBoardButton').click();
  const fresh = page.locator('#freshBoardDialog');
  await expect(fresh).toBeVisible();
  await expect(fresh).toHaveCSS('background-color', 'rgb(32, 33, 38)');
  await expect(fresh.locator('#freshBoardCopy')).toHaveCSS('color', 'rgb(179, 180, 191)');
  await expect(fresh.locator('#continueDraftButton')).toHaveCSS('background-color', 'rgb(245, 244, 241)');
  await expect(fresh.locator('#continueDraftButton')).toHaveCSS('color', 'rgb(24, 25, 30)');
  await expect(fresh.locator('#startFreshBoardButton')).toHaveCSS('background-color', 'rgb(32, 33, 38)');
  await expect(fresh.locator('#startFreshBoardButton')).toHaveCSS('color', 'rgb(248, 247, 243)');
});

test('dismisses Board actions after export and restores focus to its toggle', async ({ page }) => {
  await openDraft(page);
  await openCardDialog(page, null);
  await page.locator('#cardTitle').fill('A ticket to export');
  await page.locator('#submitCardButton').click();
  const toggle = page.locator('#boardActionsToggle');
  await toggle.click();
  const download = page.waitForEvent('download');
  await page.locator('#exportBundleButton').click();
  await expect(page.locator('#boardActionsMenu')).toBeHidden();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(toggle).toBeFocused();
  expect((await download).suggestedFilename()).toBe('ledgerboard-board-bundle.zip');
  await expect(page.locator('#boardActionsMenu')).toBeHidden();
  await expect(toggle).toBeFocused();
  await page.locator('#draftSaveButton').click();
  await expect(page.locator('#draftSaveDialog')).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.activeElement.id))
    .toMatch(/draft(ChooseFolder|Export)Button/);
  await page.keyboard.press('Escape');
  await expect(page.locator('#draftSaveDialog')).toBeHidden();
  await expect(page.locator('#draftSaveButton')).toBeFocused();
});

test('describes draft loss in short status copy and keeps adapter diagnostics in About', async ({ page }) => {
  await openDraft(page);
  const status = page.locator('#statusMessage');
  await expect(status).toHaveText('Draft in this tab. Save to a folder or export a ZIP before reloading or closing.');
  await expect(status).not.toContainText('Browser-draft adapter');
  await expect(status).not.toContainText('Reload rechecks');
  await openCardDialog(page, null);
  await page.locator('#cardTitle').fill('A ticket saved only in this tab');
  await page.locator('#submitCardButton').click();
  await expect(status).toHaveText('Changes saved in this tab. Save or export before reloading or closing to keep them.');
  await page.locator('#boardActionsToggle').click();
  await page.locator('#aboutButton').click();
  const details = page.locator('#aboutStorageDetails');
  await expect(details).toBeVisible();
  await details.locator('summary').click();
  await expect(page.locator('#aboutStorageNote')).toContainText('Browser-draft adapter');
  await expect(page.locator('#aboutStorageNote')).toContainText('exists only in this tab');
  await expect(page.locator('#aboutStorageNote')).not.toContainText('Reload rechecks');
});
