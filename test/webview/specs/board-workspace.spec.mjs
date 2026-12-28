import { expect, test } from '@playwright/test';

import { boardAction, closeSettings, openBoard, openSettings, quickAdd, returnFromSample, selectFilter, showBoardAction } from './helpers.mjs';

async function openDraft(page) {
  await page.goto('/?standalone');
  await page.locator('#startNewBoardButton').click();
  await expect(page.locator('#draftBoardHeading')).toBeVisible();
  await expect(page.locator('.kanban-column[data-column="inbox"] .column-title-edit')).toBeEnabled();
}

async function chooseDraftFolder(page) {
  await boardAction(page, '#projectPlaceButton');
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
  await expect(page.locator('#saveStateLabel')).toHaveText('Up to date');
  await expect(page.locator('.view-tab[data-view="board"]')).toHaveText('Board');
  await expect(workspace.locator('#boardAnalyticsButton')).toHaveText('Analytics');
  await expect(workspace.locator('#boardMembers .person-avatar')).toHaveCount(4);
  await expect(page.locator('#boardActionsMenu')).toBeHidden();
  await page.locator('#boardActionsToggle').click();
  await expect(page.locator('#boardSettingsButton')).toHaveAccessibleName('Board settings');
  await page.keyboard.press('Escape');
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
  await page.locator('#boardAnalyticsButton').click();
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
  await expect(page.locator('#boardRenameButton')).toBeFocused();
  await page.keyboard.press('End');
  await expect(page.locator('#aboutButton')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('#boardActionsMenu')).toBeHidden();
  await expect(toggle).toBeFocused();
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await page.keyboard.press('/');
  await expect(page.locator('#searchInput')).toBeFocused();
});

test('board action and filter helpers wait for delayed controls instead of pressing nothing', async ({ page }) => {
  await openBoard(page);
  const later = (id) => page.evaluate((id) => {
    const element = document.getElementById(id);
    element.hidden = true;
    requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => { element.hidden = false; })));
  }, id);
  await later('boardActionsToggle');
  await showBoardAction(page, '#boardSettingsButton');
  await expect(page.locator('#boardSettingsButton')).toBeVisible();
  await page.keyboard.press('Escape');
  await later('filtersToggle');
  await selectFilter(page, '#priorityFilter', 'P2');
  await expect(page.locator('#priorityFilter')).toHaveValue('P2');
  await expect(page.locator('#filterCount')).toHaveText('1');
});

test('launches the sample from a new board and keeps storage actions in context', async ({ page }) => {
  await openDraft(page);
  await expect(page.locator('#draftBoardTitle')).toHaveText('Untitled project');
  await expect(page.locator('#boardView')).toHaveAccessibleName('Untitled project');
  await expect(page.locator('#saveStatePhrase')).toHaveText('Only in this browser');
  await page.locator('#boardActionsToggle').click();
  await expect(page.locator('#projectPlaceButton')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#boardMembers')).toBeHidden();
  await expect(page.locator('#draftHint')).toBeHidden();
  await expect(page.locator('.kanban-column[data-column="next"] .empty-column')).toHaveText('Ready to start');
  await expect(page.locator('.kanban-column[data-column="doing"] .empty-column')).toHaveText('Work in progress');
  await expect(page.locator('.kanban-column[data-column="blocked"] .empty-column')).toHaveText('Waiting for review');
  await expect(page.locator('.kanban-column[data-column="done"] .empty-column')).toHaveText('Finished work');
  await boardAction(page, '#projectGuideButton');
  await expect(page.getByRole('dialog', { name: 'Quick guide' }).getByRole('button', { name: 'Try the sample board' })).toBeHidden();
  await page.keyboard.press('Escape');
  await page.locator('#startHomeLink').click();
  await page.locator('#startTogetherLink').click();
  await expect(page.locator('#boardTitle')).toHaveText('Website launch');
  await returnFromSample(page);
  await expect(page.locator('#draftBoardTitle')).toHaveText('Untitled project');
  await expect(page.locator('#draftBoardTitle')).toBeFocused();
  await page.locator('#boardActionsToggle').click();
  await expect(page.locator('#newBoardButton')).toBeVisible();
  await expect(page.locator('#exportBundleButton')).toBeVisible();
  await expect(page.locator('#aboutButton')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#draftHint')).toBeHidden();
});

test('shows the empty-board hint for a connected board and names its real first column', async ({ page }) => {
  await openBoard(page, { scenario: 'empty' });
  await expect(page.locator('#draftHint')).toBeVisible();
  await expect(page.locator('#draftHint')).toContainText('Add it to Inbox');
  await expect(page.locator('#quickAddComposer')).toBeVisible();
  await page.getByRole('button', { name: 'Edit Inbox column name' }).click();
  const editor = page.getByRole('textbox', { name: 'Edit Inbox column name' });
  await editor.fill('Capture');
  await page.keyboard.press('Enter');
  await expect(page.locator('#draftHint')).toContainText('Add it to Capture');
  await page.locator('#draftHintDismissButton').click();
  await expect(page.locator('#draftHint')).toBeHidden();
  await expect(page.locator('#quickAddComposer')).toBeVisible();
});

test('keeps a narrow column navigator, a neighboring lane and touch search usable', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openBoard(page);
  const tabs = page.locator('#mobileColumnTabs .mobile-column-tab');
  await expect(tabs).toHaveCount(5);
  await expect(tabs.filter({ hasText: 'Inbox' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#saveStateLabel')).toBeVisible();
  await page.locator('#boardActionsToggle').click();
  await expect(page.locator('#connectButton')).toBeVisible();
  await page.keyboard.press('Escape');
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
  await expect(done.locator('h3')).not.toHaveCSS('text-decoration-line', 'line-through');
  await expect(page.locator('[data-card-id="AO-004"] .priority-bars i')).toHaveCount(4);
  await expect(page.locator('[data-card-id="AO-002"] .card-assignee')).toHaveText('No one yet');
  await boardAction(page, '#boardSettingsButton');
  await page.getByRole('radio', { name: 'Compact' }).check();
  await closeSettings(page);
  await page.locator('.view-tab[data-view="board"]').click();
  await expect(page.locator('#appShell')).toHaveAttribute('data-density', 'compact');
  await expect(page.locator('[data-card-id="AO-004"] .card-description')).toBeHidden();
});

test('renders dynamic columns and honors the configured accent in the active lane', async ({ page }) => {
  await openBoard(page);
  await boardAction(page, '#boardSettingsButton');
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
  const icon = page.locator('.kanban-column[data-column="doing"] .column-status');
  await expect(icon).toHaveCSS('color', 'rgb(18, 52, 86)');
  await page.locator('html').evaluate((node) => { node.dataset.theme = 'dark'; });
  await expect(icon).not.toHaveCSS('color', 'rgb(18, 52, 86)');
  expect(await icon.evaluate((element) => {
    const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    const rgb = (color) => {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
    };
    const luminance = (color) => rgb(color).map((channel) => {
      const value = channel / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    }).reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
    const foreground = luminance(getComputedStyle(element).color);
    const background = luminance(getComputedStyle(element.closest('.kanban-column')).backgroundColor);
    return (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05);
  })).toBeGreaterThanOrEqual(3);
});

test('uses the approved standalone light and dark board surfaces', async ({ page }) => {
  await openDraft(page);
  const workspace = page.locator('#boardWorkspace');
  await expect(workspace).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await page.locator('#startThemeButton').click();
  await expect(workspace).toHaveCSS('background-color', 'oklch(0.182 0.014 290)');
  await expect(page.locator('.kanban-column').first()).toHaveCSS('border-radius', '16px');
  await page.locator('#startThemeButton').click();
  await expect(workspace).toHaveCSS('background-color', 'rgb(255, 255, 255)');
});

for (const width of [600, 760, 761, 768, 960, 1100]) {
  test(`preserves explicit draft lane choices after scroll settles at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 768 ? 1024 : 900 });
    await openDraft(page);
    const canvas = page.locator('#boardCanvas');
    if (width > 760) {
      await expect(page.locator('#mobileColumnTabs')).toBeHidden();
      await expect(canvas).toBeVisible();
      return;
    }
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
  await page.setViewportSize({ width: 600, height: 900 });
  await openDraft(page);
  const done = page.locator('#mobileColumnTabs [data-column="done"]');
  await done.click();
  await settleBoardScroll(page);
  await expect(done).toHaveAttribute('aria-pressed', 'true');
  await quickAdd(page, 'A ticket while Done is selected', { column: 'done' });
  await settleBoardScroll(page);
  await expect(done).toHaveAttribute('aria-pressed', 'true');
  await page.setViewportSize({ width: 768, height: 1024 });
  await settleBoardScroll(page);
  await expect(page.locator('#mobileColumnTabs')).toBeHidden();
  await expect(page.locator('.kanban-column[data-column="done"]')).toHaveClass(/is-mobile-active/);
});

test('keyboard moves still bring a column into view above the phone width', async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 1024 });
  await openDraft(page);
  await quickAdd(page, 'A moving ticket');
  const card = page.locator('[data-card-id="AO-001"]');
  await card.focus();
  await page.keyboard.press('Alt+ArrowRight');
  await page.keyboard.press('Alt+ArrowRight');
  await page.keyboard.press('Alt+ArrowRight');
  await expect(page.locator('.kanban-column[data-column="blocked"] [data-card-id="AO-001"]')).toBeFocused();
  await expect.poll(() => page.locator('#boardCanvas').evaluate((node) => node.scrollLeft)).toBeGreaterThan(0);
  await expect(page.locator('#mobileColumnTabs')).toBeHidden();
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
  await expect(page.locator('#board-inbox circle')).toHaveAttribute('stroke-dasharray', '2.5 3.5');
  await expect(page.locator('#board-next circle')).toHaveAttribute('r', '8.5');
  await expect(page.locator('#board-next path')).toHaveCount(0);
  await expect(page.locator('#board-doing circle')).toHaveAttribute('r', '9');
  await expect(page.locator('#board-doing path')).toHaveAttribute('d', 'M12 5.8a6.2 6.2 0 0 1 0 12.4Z');
  await expect(page.locator('#board-blocked circle')).toHaveAttribute('r', '9');
  await expect(page.locator('#board-blocked path')).toHaveAttribute('d', 'M12 5.8a6.2 6.2 0 1 1-6.2 6.2H12Z');
  await expect(page.locator('#board-done circle')).toHaveAttribute('r', '9');
  await expect(page.locator('#board-done path')).toHaveAttribute('d', 'm8 12 2.6 2.6L16 9.4');
  await expect(page.locator('#board-done path')).toHaveAttribute('stroke', 'var(--on)');
});

test('uses the approved coral primary button tokens on a fresh draft', async ({ page }) => {
  await openDraft(page);
  const add = page.locator('#addCardButton');
  await expect(add).toHaveCSS('background-color', 'oklch(0.58 0.195 35)');
  await expect(add).toHaveCSS('color', 'rgb(255, 255, 255)');
  await page.locator('#startThemeButton').click();
  await expect(page.locator('html')).toHaveClass(/dark/);
  await expect(add).toHaveCSS('background-color', 'oklch(0.735 0.155 40)');
  await expect(add).toHaveCSS('color', 'oklch(0.19 0.03 290)');
  await add.hover();
  await expect(add).toHaveCSS('background-color', 'oklch(0.785 0.135 42)');
  await expect(add).toHaveCSS('color', 'oklch(0.19 0.03 290)');
});

test('themes project place and fresh-board confirmation surfaces and controls in dark mode', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'showDirectoryPicker', { configurable: true, value: () => {} });
    Object.defineProperty(window, 'indexedDB', { configurable: true, value: undefined });
  });
  await openDraft(page);
  await page.locator('#startThemeButton').click();
  await chooseDraftFolder(page);
  const save = page.locator('#projectPlaceDialog');
  await expect(save).toBeVisible();
  await expect(save).toHaveCSS('background-color', 'oklch(0.252 0.018 290)');
  await expect(save).toHaveCSS('color', 'oklch(0.955 0.007 290)');
  await expect(save.locator('#projectPlaceCopy')).toHaveCSS('color', 'oklch(0.81 0.014 290)');
  await expect(save.locator('#projectPlaceComputer')).toHaveCSS('background-color', 'oklch(0.222 0.016 290)');
  await expect(save.locator('#projectPlaceComputer')).toHaveCSS('color', 'oklch(0.955 0.007 290)');
  await expect(save.locator('#projectPlaceComputer')).toHaveCSS('border-top-width', '0px');
  await page.locator('#projectPlaceClose').click();
  await quickAdd(page, 'A ticket to keep');
  await page.locator('#boardActionsToggle').click();
  await page.locator('#newBoardButton').click();
  const fresh = page.locator('#freshBoardDialog');
  await expect(fresh).toBeVisible();
  await expect(fresh).toHaveCSS('background-color', 'oklch(0.252 0.018 290)');
  await expect(fresh.locator('#freshBoardCopy')).toHaveCSS('color', 'oklch(0.81 0.014 290)');
  await expect(fresh.locator('#continueDraftButton')).toHaveCSS('background-color', 'oklch(0.955 0.007 290)');
  await expect(fresh.locator('#continueDraftButton')).toHaveCSS('color', 'oklch(0.182 0.014 290)');
  await expect(fresh.locator('#startFreshBoardButton')).toHaveCSS('background-color', 'oklch(0.252 0.018 290)');
  await expect(fresh.locator('#startFreshBoardButton')).toHaveCSS('color', 'oklch(0.955 0.007 290)');
});

test('dismisses Board actions after export and restores focus to its toggle', async ({ page }) => {
  await openDraft(page);
  await quickAdd(page, 'A ticket to export');
  const toggle = page.locator('#boardActionsToggle');
  await toggle.click();
  const download = page.waitForEvent('download');
  await page.locator('#exportBundleButton').click();
  await expect(page.locator('#boardActionsMenu')).toBeHidden();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(toggle).toBeFocused();
  expect((await download).suggestedFilename()).toBe('ledgerboard-board.zip');
  await expect(page.locator('#boardActionsMenu')).toBeHidden();
  await expect(toggle).toBeFocused();
  await chooseDraftFolder(page);
  await expect(page.locator('#projectPlaceDialog')).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.activeElement.id))
    .toBe('projectPlaceName');
  await page.keyboard.press('Escape');
  await expect(page.locator('#projectPlaceDialog')).toBeHidden();
  await expect(page.locator('#boardActionsToggle')).toBeFocused();
});

test('describes draft loss in short status copy and keeps adapter diagnostics in About', async ({ page }) => {
  await openDraft(page);
  const status = page.locator('#statusMessage');
  await expect(status).toHaveText('');
  await expect(status).not.toContainText('Browser-draft adapter');
  await expect(status).not.toContainText('Reload rechecks');
  await quickAdd(page, 'A ticket saved only in this tab');
  await expect(status).toHaveText('');
  await page.locator('#boardActionsToggle').click();
  await boardAction(page, '#aboutButton');
  const details = page.locator('#aboutStorageDetails');
  await expect(details).toBeVisible();
  await details.locator('summary').click();
  await expect(page.locator('#aboutStorageNote')).toContainText('Browser-project adapter');
  await expect(page.locator('#aboutStorageNote')).toContainText('kept in this browser');
  await expect(page.locator('#aboutStorageNote')).not.toContainText('Reload rechecks');
});
