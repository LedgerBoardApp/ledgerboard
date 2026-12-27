import { expect, test } from '@playwright/test';
import { createRequire } from 'node:module';

import { boardAction, historySource, openBoard, openOwn, openSettings, saveNow } from './helpers.mjs';
import { createBundle } from '../harness/bundle.mjs';

const require = createRequire(import.meta.url);
const model = require('../../../src/webview/board-model.js');

async function expectToolbarAtBar(page, width) {
  const geometry = await page.evaluate(() => {
    const rect = (element) => {
      const { x, y, width, height, bottom } = element.getBoundingClientRect();
      return { x, y, width, height, bottom };
    };
    return { bar: rect(document.querySelector('#boardTopbar')), toolbar: rect(document.querySelector('#boardToolbar')) };
  });
  expect(geometry.bar.height).toBe(56);
  expect(geometry.toolbar.y).toBe(geometry.bar.bottom);
  expect(geometry.toolbar.x).toBe(0);
  expect(geometry.toolbar.width).toBe(width);
}

async function openPagesFolder(page) {
  await page.addInitScript((bundle) => {
    const files = { 'BOARD.md': bundle.boardSource, 'KANBAN-CONFIG.md': bundle.configSource, 'KANBAN-HISTORY.md': bundle.historySource };
    window.showDirectoryPicker = async () => ({
      name: 'Geometry board',
      getFileHandle: async (name) => {
        if (!Object.hasOwn(files, name)) throw new window.DOMException(`${name} missing`, 'NotFoundError');
        return { getFile: async () => ({ text: async () => files[name] }) };
      },
    });
  }, createBundle(model));
  await page.goto('/pwa/');
  await openOwn(page, 'startOpenFolderButton');
  await page.locator('#projectPlaceComputer').click();
  await expect(page.locator('.kanban-column')).toHaveCount(5);
}

for (const width of [1280, 390]) {
  test(`the built Pages toolbar starts under the bar for sample, draft and folder boards at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/pwa/#example');
    await expect(page.locator('#boardTitle')).toHaveText('Website launch');
    await expectToolbarAtBar(page, width);
    await page.goto('/pwa/');
    await page.locator('#startNewBoardButton').click();
    await expect(page.locator('#quickAddComposer textarea')).toBeFocused();
    await expectToolbarAtBar(page, width);
    await openPagesFolder(page);
    await expectToolbarAtBar(page, width);
  });
}

test('phone actions fit without hiding project names or the search and jump controls', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/pwa/#example');
  await expect(page.locator('#saveState')).toBeHidden();
  await expect(page.locator('#sampleStartOwnButton')).toHaveCSS('white-space', 'nowrap');
  await expect(page.locator('#showSearchButton')).toBeVisible();
  for (const selector of ['#showSearchButton', '#filtersToggle', '#boardAnalyticsButton', '#addCardButton']) {
    const box = await page.locator(selector).boundingBox();
    expect(box.width).toBeGreaterThanOrEqual(40);
    expect(box.height).toBeGreaterThanOrEqual(40);
  }
  const jump = await page.locator('#mobileColumnTabs [data-column="inbox"]').boundingBox();
  expect(jump.height).toBeGreaterThanOrEqual(40);
  const notice = page.locator('#ledgerboardPreviewNotice');
  await expect(notice).toBeVisible();
  await expect.poll(() => page.evaluate(() => parseFloat(getComputedStyle(document.body)
    .getPropertyValue('--ledgerboard-pwa-notice-space')))).toBeGreaterThan(0);
  const noticeGeometry = await notice.boundingBox();
  const lane = await page.locator('.kanban-column').first().boundingBox();
  expect(jump.y + jump.height).toBeLessThanOrEqual(noticeGeometry.y);
  expect(lane.y + lane.height).toBeLessThanOrEqual(jump.y);
  await page.goto('/pwa/');
  await page.locator('#startNewBoardButton').click();
  await expect(page.locator('#draftSaveShortcut')).toHaveAccessibleName('Choose where to save');
  await expect(page.locator('#saveStatePhrase')).toHaveText('Only in this browser');
  const geometry = await page.evaluate(() => {
    const rect = (selector) => document.querySelector(selector).getBoundingClientRect();
    return { project: rect('#boardActionsToggle').right, nav: rect('#startNav').left,
      save: rect('#draftSaveShortcut'), page: document.documentElement.scrollWidth };
  });
  expect(geometry.project).toBeLessThanOrEqual(geometry.nav);
  expect(geometry.save.width).toBeGreaterThanOrEqual(40);
  expect(geometry.page).toBe(390);
});

test('the sample menu keeps one divider per gap and a uniform action edge', async ({ page }) => {
  await page.goto('/?standalone#example');
  await page.locator('#boardActionsToggle').click();
  const menu = page.locator('#boardActionsMenu');
  const actions = await menu.locator('button:visible').evaluateAll((buttons) => buttons.map((button) => {
    const style = getComputedStyle(button);
    const rect = button.getBoundingClientRect();
    return { x: rect.x, padding: style.paddingLeft, weight: style.fontWeight, color: style.color };
  }));
  expect(actions.length).toBeGreaterThan(5);
  expect(new Set(actions.map((action) => action.x)).size).toBe(1);
  expect(new Set(actions.map((action) => action.padding)).size).toBe(1);
  expect(new Set(actions.map((action) => action.weight)).size).toBe(1);
  expect(new Set(actions.map((action) => action.color)).size).toBe(1);
  expect(await menu.locator('.menu-divider:visible').count()).toBe(2);
  await expect(menu.getByRole('menuitem', { name: 'New board' })).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: 'Open another board' })).toBeVisible();
});

test('the board has one top bar and a keyboard project menu with real actions', async ({ page }) => {
  await openBoard(page);
  const bar = page.locator('#boardTopbar');
  await expect(bar).toBeVisible();
  expect((await bar.boundingBox()).height).toBe(56);
  await expect(page.locator('#boardWorkspace .board-heading')).toHaveCount(0);
  await expect(page.locator('#boardWorkspace .board-view-tabs')).toHaveCount(0);
  await expect(page.locator('#boardTopbar .view-tab[data-view="board"]')).toHaveAccessibleName('Board');
  await expect(page.locator('#boardTopbar .view-tab[data-view="diagrams"]')).toHaveAccessibleName('Diagrams');
  await expect(page.locator('#kanbanBoard')).toHaveRole('region');
  await expect(page.locator('#statusMessage')).toHaveAttribute('role', 'status');
  await expect(page.locator('#boardActionsToggle')).toHaveAccessibleName('Harness board, project menu');

  await page.locator('#boardActionsToggle').click();
  const menu = page.getByRole('menu', { name: 'Project menu' });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: 'Rename' })).toBeFocused();
  await page.keyboard.press('End');
  await expect(menu.getByRole('menuitem', { name: 'About' })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(menu.getByRole('menuitem', { name: 'Rename' })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(menu.getByRole('menuitem', { name: 'Board settings' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(page.locator('#boardActionsToggle')).toBeFocused();
  await expect(page.locator('#boardAnalyticsButton')).toBeVisible();
  await page.locator('#boardAnalyticsButton').click();
  await expect(page.getByRole('button', { name: 'Tickets', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Tickets', exact: true }).click();
  await expect(page.locator('#boardView')).toBeVisible();
});

test('quick add stays open, handles multiline input, and keeps existing editing separate', async ({ page }) => {
  await openBoard(page);
  await page.locator('#addCardButton').click();
  const composer = page.locator('.quick-add[data-column="inbox"]');
  await expect(composer).toBeVisible();
  await expect(page.locator('#cardDialog')).toBeHidden();
  const title = composer.getByRole('textbox', { name: 'Ticket title' });
  await expect(title).toBeFocused();
  await title.fill('First quick ticket');
  await page.keyboard.press('Enter');
  await expect(composer).toBeVisible();
  await expect(title).toBeFocused();
  await expect(title).toHaveValue('');
  await expect(page.locator('[data-card-id="AO-007"]')).toContainText('P2');
  await expect(page.locator('[data-card-id="AO-007"]')).toContainText('No one yet');
  await title.fill('Second quick ticket');
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.type('with more detail');
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-card-id="AO-008"]')).toContainText('Second quick ticket');
  await expect(page.locator('[data-card-id="AO-008"] .card-description')).toHaveText('with more detail');
  await page.keyboard.press('Escape');
  await expect(composer).toHaveCount(0);
  await expect(page.locator('#addCardButton')).toBeFocused();
  await saveNow(page);
  const history = await historySource(page);
  expect(history).toContain('"card":"AO-007","event":"created"');
  expect(history).toContain('"card":"AO-008","event":"created"');

  await page.locator('[data-card-id="AO-008"]').click();
  await expect(page.locator('#cardDialog')).toBeVisible();
  await expect(page.locator('#cardDescription')).toHaveValue('with more detail');
  await page.keyboard.press('Escape');
  await page.locator('.kanban-column[data-column="done"] .column-add-button').click();
  await expect(page.locator('.quick-add[data-column="done"]')).toBeVisible();
  await page.locator('.quick-add[data-column="done"] textarea').fill('Finished here');
  await page.locator('.quick-add[data-column="done"]').getByRole('button', { name: 'Add' }).click();
  await expect(page.locator('[data-card-id="AO-009"]')).toHaveClass(/is-complete/);
  await expect(page.locator('[data-card-id="AO-009"] h3')).not.toHaveCSS('text-decoration-line', 'line-through');
});

test('quick add keeps focus, selection and subsequent typing when a save finishes', async ({ page }) => {
  await page.clock.install();
  await openBoard(page);
  await page.evaluate(() => window.ledgerboardHarness.holdConfirmedSave());
  await page.keyboard.press('n');
  const title = page.locator('#quickAddComposer textarea');
  await expect(title).toBeFocused();
  await title.fill('First quick ticket');
  await page.keyboard.press('Enter');
  await page.clock.fastForward(1501);
  await expect.poll(() => page.evaluate(() => Boolean(window.ledgerboardHarness.lastPosted('confirmSave')))).toBe(true);

  const value = 'typing slowly while the first one is being saved';
  await title.fill(value);
  await title.evaluate((input) => input.setSelectionRange(7, 13, 'backward'));
  await page.evaluate(() => window.ledgerboardHarness.releaseConfirmedSave());
  await expect(page.locator('#saveState')).toHaveAttribute('data-state', 'saved');
  await expect(title).toBeFocused();
  expect(await title.evaluate((input) => [input.selectionStart, input.selectionEnd, input.selectionDirection])).toEqual([7, 13, 'backward']);
  await page.keyboard.type('carefully');
  await expect(title).toHaveValue(`${value.slice(0, 7)}carefully${value.slice(13)}`);
});

test('quick add keeps its caret through outside changes and filter redraws', async ({ page }) => {
  await openBoard(page);
  await page.keyboard.press('n');
  const title = page.locator('#quickAddComposer textarea');
  await title.fill('A title still being written');
  await title.evaluate((input) => input.setSelectionRange(4, 9, 'forward'));
  await page.evaluate(() => {
    const harness = window.ledgerboardHarness;
    harness.externalWrite({ boardSource: harness.boardSource().replace('Define reporting signal', 'Define reporting signal externally') });
  });
  await expect(page.locator('[data-card-id="AO-002"] h3')).toHaveText('Define reporting signal externally');
  await expect(title).toBeFocused();
  expect(await title.evaluate((input) => [input.selectionStart, input.selectionEnd, input.selectionDirection])).toEqual([4, 9, 'forward']);

  await page.evaluate(() => {
    const filter = document.getElementById('priorityFilter');
    filter.value = 'P2';
    filter.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await expect(page.locator('#filterSummary')).toContainText('P2');
  await expect(title).toBeFocused();
  expect(await title.evaluate((input) => [input.selectionStart, input.selectionEnd, input.selectionDirection])).toEqual([4, 9, 'forward']);
  await page.keyboard.type('X');
  await expect(title).toHaveValue('A tiXtill being written');
});

test('faces toggle a person and stay in sync with the filter popover', async ({ page }) => {
  await openBoard(page);
  const face = page.getByRole('button', { name: 'Filter by Maya Chen' });
  await face.click();
  await expect(face).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.kanban-card:not(.is-filtered-out)')).toHaveCount(1);
  await page.locator('#filtersToggle').click();
  await expect(page.locator('#assigneeFilter')).toHaveValue('maya-chen');
  const anchor = await page.locator('#filtersToggle').boundingBox();
  const popover = await page.locator('#filtersPopover').boundingBox();
  expect(Math.abs(popover.x - anchor.x)).toBeLessThan(2);
  await page.locator('#assigneeFilter').selectOption('jordan-lee');
  await expect(face).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByRole('button', { name: 'Filter by Jordan Lee' })).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Filter by Jordan Lee' }).click();
  await expect(page.locator('.kanban-card:not(.is-filtered-out)')).toHaveCount(6);
  await expect(page.locator('#filterSummary')).toBeHidden();
});

for (const width of [390, 600, 820, 1024, 1280]) {
  for (const count of [0, 1, 4, 14, 30]) {
    test(`the toolbar fits ${count} people in one row at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await openBoard(page, { scenario: 'empty' });
      await page.evaluate((count) => {
        const harness = window.ledgerboardHarness;
        const model = window.LedgerBoardModel;
        const config = model.parseConfig(harness.configSource());
        config.people = Array.from({ length: count }, (_, index) => ({
          id: `person-${index + 1}`, name: `Person ${index + 1}`, color: '#7257b5',
        }));
        harness.externalWrite({ configSource: model.serializeConfig(harness.configSource(), config) });
      }, count);
      await expect(page.locator('#boardMembers .board-person')).toHaveCount(count);
      if (await page.locator('#quickAddComposer').isVisible()) await page.keyboard.press('Escape');
      const visible = page.locator('#boardMembers .board-person:visible');
      const overflow = page.locator('#boardMembers .board-person-overflow');
      const visibleCount = await visible.count();
      if (count <= 1) {
        expect(visibleCount).toBe(count);
        await expect(overflow).toBeHidden();
      } else {
        expect(visibleCount).toBeGreaterThan(0);
        if (count === 30 && width === 1280 || count === 14 && width === 390) {
          expect(visibleCount).toBeLessThan(count);
        }
        if (visibleCount < count) {
          await expect(overflow).toHaveText(`+${count - visibleCount}`);
          await expect(overflow).toHaveAccessibleName(`Show ${count - visibleCount} more people`);
          await overflow.click();
          await expect(page.locator('#filtersPopover')).toBeVisible();
          await expect(page.locator('#assigneeFilter')).toBeFocused();
          await page.locator('#assigneeFilter').selectOption(`person-${count}`);
          const selected = page.locator(`#boardMembers [data-person-filter="person-${count}"]`);
          await expect(selected).toBeVisible();
          await expect(selected).toHaveAttribute('aria-pressed', 'true');
          await expect(overflow).toHaveText(`+${count - await visible.count()}`);
          await page.keyboard.press('Escape');
        }
      }
      if (count === 0) await expect(page.locator('#boardMembers')).toBeHidden();
      const geometry = await page.evaluate(() => {
        const rect = (element) => {
          const { x, y, width, height, right } = element.getBoundingClientRect();
          return { x, y, width, height, right };
        };
        return {
          toolbar: rect(document.getElementById('boardToolbar')),
          add: rect(document.getElementById('addCardButton')),
          filters: rect(document.getElementById('filtersToggle')),
          analytics: rect(document.getElementById('boardAnalyticsButton')),
          link: rect(document.getElementById('boardLinkDiagramsButton')),
          search: rect(document.querySelector(window.innerWidth <= 720 ? '#showSearchButton' : '#boardSearchControl')),
          page: document.documentElement.scrollWidth,
        };
      });
      expect(geometry.toolbar.height).toBe(56);
      expect(geometry.add.x).toBeGreaterThanOrEqual(0);
      expect(geometry.add.right).toBeLessThanOrEqual(width);
      expect(Math.abs(geometry.filters.y - geometry.add.y)).toBeLessThan(2);
      expect(Math.abs(geometry.analytics.y - geometry.add.y)).toBeLessThan(2);
      expect(Math.abs(geometry.link.y - geometry.add.y)).toBeLessThan(2);
      expect(geometry.link.x).toBeGreaterThanOrEqual(0);
      expect(geometry.link.right).toBeLessThanOrEqual(geometry.add.x);
      await expect(page.locator('#boardLinkDiagramsButton')).toHaveAccessibleName('Link diagrams');
      if (width <= 900) expect(geometry.link.width).toBeLessThanOrEqual(42);
      expect(Math.abs(geometry.search.y - geometry.add.y)).toBeLessThan(2);
      expect(geometry.search.width).toBeGreaterThanOrEqual(width <= 720 ? 40 : 140);
      expect(geometry.page).toBe(width);
    });
  }
}

test('Alt+Left and Alt+Right move a focused ticket and announce the new column', async ({ page }) => {
  await openBoard(page);
  const ticket = page.locator('[data-card-id="AO-001"]');
  await ticket.focus();
  await page.keyboard.press('Alt+ArrowLeft');
  await expect(ticket).toBeFocused();
  await expect(page.locator('.card-list[data-column="inbox"] [data-card-id="AO-001"]')).toHaveCount(1);
  await page.keyboard.press('Alt+ArrowRight');
  await expect(page.locator('.card-list[data-column="next"] [data-card-id="AO-001"]')).toHaveCount(1);
  await expect(ticket).toBeFocused();
  await expect(page.locator('#statusMessage')).toContainText('AO-001 moved to Next');
  await page.keyboard.press('Alt+ArrowRight');
  await expect(page.locator('.card-list[data-column="doing"] [data-card-id="AO-001"]')).toHaveCount(1);
  await saveNow(page);
});

test('Alt+arrows stop at the window and announce both board boundaries', async ({ page }) => {
  await openBoard(page);
  await page.evaluate(() => {
    window.boardBoundaryKeys = [];
    window.addEventListener('keydown', (event) => {
      if (event.altKey && ['ArrowLeft', 'ArrowRight'].includes(event.key)) window.boardBoundaryKeys.push(event.key);
    });
  });
  for (const [id, key, direction] of [['AO-001', 'ArrowLeft', 'left'], ['AO-006', 'ArrowRight', 'right']]) {
    const ticket = page.locator(`[data-card-id="${id}"]`);
    await ticket.focus();
    const event = await ticket.evaluate((card, key) => {
      const event = new KeyboardEvent('keydown', { key, altKey: true, bubbles: true, cancelable: true });
      const dispatch = card.dispatchEvent(event);
      return { dispatch, prevented: event.defaultPrevented };
    }, key);
    expect(event).toEqual({ dispatch: false, prevented: true });
    await expect(ticket).toBeFocused();
    await expect(page.locator('#statusMessage')).toContainText(`No further column to the ${direction}.`);
  }
  expect(await page.evaluate(() => window.boardBoundaryKeys)).toEqual([]);
});

test('Alt+Up and Alt+Down reorder only within the focused column and keep focus', async ({ page }) => {
  await openBoard(page);
  const ticket = page.locator('[data-card-id="AO-001"]');
  await ticket.focus();
  await page.keyboard.press('Alt+ArrowUp');
  await expect(ticket).toBeFocused();
  await expect(page.locator('#statusMessage')).toContainText('No further ticket above.');
  await page.keyboard.press('Alt+ArrowDown');
  await expect(page.locator('.card-list[data-column="inbox"] .kanban-card')).toHaveCount(2);
  await expect(page.locator('.card-list[data-column="inbox"] .kanban-card').nth(1)).toHaveAttribute('data-card-id', 'AO-001');
  await expect(ticket).toBeFocused();
  await expect(page.locator('#statusMessage')).toContainText('AO-001 moved down');
  await saveNow(page);
  await page.keyboard.press('Alt+ArrowDown');
  await expect(ticket).toBeFocused();
  await expect(page.locator('#statusMessage')).toContainText('No further ticket below.');
  await page.keyboard.press('Alt+ArrowUp');
  await expect(page.locator('.card-list[data-column="inbox"] .kanban-card').first()).toHaveAttribute('data-card-id', 'AO-001');
  await expect(ticket).toBeFocused();
  await saveNow(page);
  const history = await historySource(page);
  expect(history).toContain('AO-001');
});

test('Alt+Up and Alt+Down move past hidden tickets to the next visible neighbour', async ({ page }) => {
  await openBoard(page);
  await page.evaluate(() => {
    const harness = window.ledgerboardHarness;
    const model = window.LedgerBoardModel;
    const board = model.parseBoard(harness.boardSource());
    const inbox = board.columns.find((column) => column.id === 'inbox');
    const hidden = model.createCard(board, { title: 'A hidden middle ticket', area: 'northstar' });
    hidden.id = 'AO-100';
    inbox.cards.splice(1, 0, hidden);
    harness.externalWrite({ boardSource: model.serializeBoard(board) });
  });
  await expect(page.locator('.card-list[data-column="inbox"] .kanban-card')).toHaveCount(3);
  await page.locator('#searchInput').fill('AO-00');
  await expect(page.locator('.card-list[data-column="inbox"] .kanban-card:not(.is-filtered-out)')).toHaveCount(2);
  await expect(page.locator('[data-card-id="AO-100"]')).toHaveClass(/is-filtered-out/);
  const ticket = page.locator('[data-card-id="AO-001"]');
  await ticket.focus();
  await page.keyboard.press('Alt+ArrowDown');
  await expect(page.locator('.card-list[data-column="inbox"] .kanban-card').nth(2)).toHaveAttribute('data-card-id', 'AO-001');
  await expect(ticket).toBeFocused();
  await page.keyboard.press('Alt+ArrowUp');
  await expect(page.locator('.card-list[data-column="inbox"] .kanban-card').nth(1)).toHaveAttribute('data-card-id', 'AO-001');
  await expect(page.locator('.card-list[data-column="inbox"] .kanban-card').first()).toHaveAttribute('data-card-id', 'AO-100');
  await expect(ticket).toBeFocused();
});

test('columns own their vertical scroll and ten columns never widen the page', async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 900 });
  await openBoard(page);
  await page.evaluate(() => {
    const harness = window.ledgerboardHarness;
    const model = window.LedgerBoardModel;
    const bundle = { boardSource: harness.boardSource(), configSource: harness.configSource(), historySource: harness.historySource() };
    let board = model.parseBoard(bundle.boardSource);
    const config = model.parseConfig(bundle.configSource);
    config.columns.push(...Array.from({ length: 5 }, (_, index) => ({ id: `extra-${index}`, name: `Extra ${index + 1}` })));
    board = model.reconfigureColumns(board, config.columns);
    for (let index = 0; index < 60; index += 1) {
      board.columns[0].cards.push(model.createCard(board, { title: `Ticket ${index}`, area: 'ledgerboard' }));
    }
    harness.externalWrite({ boardSource: model.serializeBoard(board), configSource: model.serializeConfig(bundle.configSource, config) });
  });
  await expect(page.locator('.kanban-column')).toHaveCount(10);
  const sizing = await page.locator('#boardCanvas').evaluate((canvas) => {
    const list = canvas.querySelector('.card-list');
    return { page: document.documentElement.scrollWidth - window.innerWidth, width: canvas.scrollWidth - canvas.clientWidth,
      vertical: list.scrollHeight - list.clientHeight, height: canvas.getBoundingClientRect().height };
  });
  expect(sizing.page).toBe(0);
  expect(sizing.width).toBeGreaterThan(0);
  expect(sizing.vertical).toBeGreaterThan(0);
  expect(sizing.height).toBeLessThan(900);
  await page.locator('#mobileColumnTabs [data-column="inbox"]').click();
  await page.locator('.kanban-column').first().locator('.card-list').evaluate((list) => { list.scrollTop = list.scrollHeight; });
  await expect(page.locator('.kanban-column').first().locator('.kanban-card').last()).toBeInViewport();
  await expect(page.locator('#boardTopbar')).toBeInViewport();
});

test('settings remains reachable from the project menu', async ({ page }) => {
  await openBoard(page);
  await boardAction(page, '#boardSettingsButton');
  await expect(page.locator('#settingsView')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#boardActionsToggle')).toBeFocused();
  await openSettings(page, 'people');
  await expect(page.locator('#settingsPeoplePane')).toBeVisible();
});
