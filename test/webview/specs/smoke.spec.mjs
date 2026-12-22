import { expect, test } from '@playwright/test';

import {
  boardAction,
  boardSource,
  columnCardIds,
  dragCardTo,
  historySource,
  holdOrdinaryAutosave,
  openBoard,
  openCardDialog,
  saveNow,
  selectFilter,
  waitForSaved,
} from './helpers.mjs';

const visibleCards = (page) => page.locator('.kanban-card:not(.is-filtered-out)');
const ticket = (page, id) => page.locator(`[data-card-id="${id}"]`);

async function showColumn(page, column) {
  const tab = page.locator(`#mobileColumnTabs [data-column="${column}"]`);
  if (await tab.isVisible()) await tab.click();
}

async function searchTickets(page, query) {
  const input = page.locator('#searchInput');
  if (await input.isHidden()) await page.locator('#showSearchButton').click();
  await input.fill(query);
}

async function ticketEvents(page, id) {
  const source = await historySource(page);
  return page.evaluate(({ source, id }) => window.LedgerBoardModel.parseHistory(source).events
    .filter((event) => event.card === id)
    .map(({ event, from, to, changes }) => ({
      event,
      ...(from ? { from } : {}),
      ...(to ? { to } : {}),
      ...(changes ? { changes } : {}),
    })), { source, id });
}

test.describe('board journeys across viewports and themes', () => {
  test.describe.configure({ retries: 0 });

  test.beforeEach(async ({ page, colorScheme }) => {
    // The harness has no VS Code host to add these theme classes; mirror them before the board renders.
    await page.addInitScript((scheme) => {
      const applyTheme = () => document.body.classList.add(`vscode-${scheme}`);
      if (document.body) applyTheme();
      else document.addEventListener('DOMContentLoaded', applyTheme, { once: true });
    }, colorScheme);
  });

  test('loads the fixture board and applies the configured viewport and host theme', async ({ page, colorScheme }, testInfo) => {
    await openBoard(page);

    expect(await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }))).toEqual(testInfo.project.use.viewport);
    expect(await page.evaluate(() => window.matchMedia('(prefers-color-scheme: dark)').matches)).toBe(colorScheme === 'dark');
    await expect(page.locator('body')).toHaveClass(new RegExp(`vscode-${colorScheme}`));
    expect(await page.locator('body').evaluate((body) => {
      const style = getComputedStyle(body);
      return { scheme: style.colorScheme, paper: style.getPropertyValue('--paper').trim() };
    })).toEqual({ scheme: colorScheme, paper: colorScheme === 'dark' ? '#1d2429' : '#f4f5f2' });

    await expect(page.locator('#boardView')).toBeVisible();
    await expect(page.locator('#boardTitle')).toHaveText('Harness board');
    await expect(page.locator('.column-title-text')).toHaveText(['Inbox', 'Next', 'Doing', 'Review / Blocked', 'Done']);
    await expect(page.locator('.kanban-card')).toHaveCount(6);
    await expect(page.locator('#statusTotal')).toHaveText('5 WIP tickets');
    await expect(page.locator('#historyEventCount')).toHaveText('3 events');
    await expect(page.locator('#addCardButton')).toBeVisible();
    await expect(ticket(page, 'AO-004')).toContainText('Ship assignment history');

    const doing = page.locator('#mobileColumnTabs [data-column="doing"]');
    if (testInfo.project.use.viewport.width < 1200) {
      await expect(doing).toBeVisible();
      await expect(doing).toHaveAttribute('aria-pressed', 'true');
    } else {
      await expect(doing).toBeHidden();
    }
  });

  test('creates, edits, moves, saves and reopens a ticket with matching Markdown and history', async ({ page }) => {
    await openBoard(page);
    await holdOrdinaryAutosave(page);
    await openCardDialog(page, null);

    await page.locator('#cardTitle').fill('Validate viewport journeys');
    await page.locator('#cardDescription').fill('Record the ticket state across themes.');
    await page.locator('#cardArea').selectOption('internal');
    await page.locator('#cardPriority').selectOption('P2');
    await page.locator('#cardAssignee').selectOption('priya-shah');
    await page.locator('#cardColumn').selectOption('inbox');
    await page.locator('#submitCardButton').click();

    await showColumn(page, 'inbox');
    await expect(ticket(page, 'AO-007')).toContainText('Validate viewport journeys');
    await expect(ticket(page, 'AO-007')).toContainText('Priya Shah');
    expect(await columnCardIds(page, 'inbox')).toEqual(['AO-001', 'AO-002', 'AO-007']);
    await saveNow(page);
    expect(await boardSource(page)).toContain('- [ ] AO-007 — Validate viewport journeys · P2 · area:internal');
    expect(await ticketEvents(page, 'AO-007')).toEqual([{ event: 'created', to: 'inbox' }]);

    await openCardDialog(page, 'AO-007');
    await page.locator('#cardTitle').fill('Verify viewport journeys');
    await page.locator('#cardDescription').fill('Keep the saved ticket and history after reopening.');
    await page.locator('#cardPriority').selectOption('P1');
    await page.locator('#cardAssignee').selectOption('maya-chen');
    await page.locator('#submitCardButton').click();
    await expect(ticket(page, 'AO-007')).toContainText('Verify viewport journeys');
    await expect(ticket(page, 'AO-007')).toContainText('Maya Chen');
    await saveNow(page);
    expect(await boardSource(page)).toContain('- [ ] AO-007 — Verify viewport journeys · P1 · area:internal');
    expect(await boardSource(page)).toContain('    - **Description:** Keep the saved ticket and history after reopening.');

    await openCardDialog(page, 'AO-007');
    await page.locator('#cardColumn').selectOption('doing');
    await page.locator('#submitCardButton').click();
    await expect(page.locator('.card-list[data-column="doing"] [data-card-id="AO-007"]')).toHaveCount(1);
    expect(await columnCardIds(page, 'doing')).toEqual(['AO-004', 'AO-007']);
    await waitForSaved(page);
    expect(await boardSource(page)).toMatch(/## Doing[\s\S]*AO-004[\s\S]*AO-007[\s\S]*## Review/);

    await showColumn(page, 'doing');
    await dragCardTo(page, 'AO-007', 'done');
    await showColumn(page, 'done');
    await expect(ticket(page, 'AO-007')).toHaveClass(/is-complete/);
    expect(await columnCardIds(page, 'done')).toEqual(['AO-006', 'AO-007']);
    expect(await columnCardIds(page, 'doing')).toEqual(['AO-004']);
    await waitForSaved(page);

    const savedBoard = await boardSource(page);
    const savedHistory = await historySource(page);
    expect(savedBoard).toMatch(/## Done[\s\S]*AO-006[\s\S]*- \[x\] AO-007 — Verify viewport journeys · P1 · area:internal/);
    expect(await ticketEvents(page, 'AO-007')).toEqual([
      { event: 'created', to: 'inbox' },
      { event: 'updated', to: 'inbox', changes: ['title', 'description', 'priority', 'assignee'] },
      { event: 'moved', from: 'inbox', to: 'doing' },
      { event: 'moved', from: 'doing', to: 'done' },
    ]);
    await expect(page.locator('#lastLoadedLabel')).toHaveText(/^Saved /);

    await boardAction(page, '#reloadButton');
    await expect(page.locator('#lastLoadedLabel')).toHaveText(/^Loaded /);
    await waitForSaved(page);
    await showColumn(page, 'done');
    await expect(ticket(page, 'AO-007')).toContainText('Verify viewport journeys');
    await expect(ticket(page, 'AO-007')).toHaveClass(/is-complete/);
    expect(await columnCardIds(page, 'done')).toEqual(['AO-006', 'AO-007']);
    expect(await boardSource(page)).toBe(savedBoard);
    expect(await historySource(page)).toBe(savedHistory);
    await openCardDialog(page, 'AO-007');
    await expect(page.locator('#cardTitle')).toHaveValue('Verify viewport journeys');
    await expect(page.locator('#cardDescription')).toHaveValue('Keep the saved ticket and history after reopening.');
    await expect(page.locator('#cardAssignee')).toHaveValue('maya-chen');
    await expect(page.locator('#cardColumn')).toHaveValue('done');
  });

  test('searches and filters tickets, then drills into analytics without changing persisted files', async ({ page }) => {
    await openBoard(page);
    const savedBoard = await boardSource(page);
    const savedHistory = await historySource(page);

    await searchTickets(page, 'assignment');
    await expect(visibleCards(page)).toHaveCount(1);
    await expect(visibleCards(page)).toHaveAttribute('data-card-id', 'AO-004');
    await expect(page.locator('#filterSummary')).toContainText('Search: assignment');
    await page.getByRole('button', { name: 'Remove filter: Search: assignment' }).click();
    await expect(visibleCards(page)).toHaveCount(6);

    await selectFilter(page, '#areaFilter', 'northstar');
    await expect(visibleCards(page)).toHaveCount(3);
    await expect(ticket(page, 'AO-004')).toHaveClass(/is-filtered-out/);
    await selectFilter(page, '#priorityFilter', 'P1');
    await expect(visibleCards(page)).toHaveCount(0);
    await expect(page.locator('#filterSummary')).toContainText('0 of 6 tickets');
    await page.locator('#filterApply').click();
    await page.getByRole('button', { name: 'Clear all' }).click();
    await expect(visibleCards(page)).toHaveCount(6);
    await expect(page.locator('#unsavedIndicator')).toBeHidden();

    await page.locator('#analyticsTab').click();
    await expect(page.locator('#analyticsOverview')).toBeVisible();
    await expect(page.locator('#analyticsScope')).toHaveText('Current board · All tickets');
    await expect(page.locator('#overviewCompletionCount')).toHaveText('1 of 6 tickets completed');
    await expect(page.locator('#overviewProgress strong')).toHaveText('17%');
    await expect(page.getByRole('button', { name: 'Inbox: 2 tickets' })).toBeVisible();
    await page.getByRole('button', { name: 'Done: 1 ticket' }).click();
    await expect(page.locator('#boardView')).toBeVisible();
    await expect(visibleCards(page)).toHaveCount(1);
    await expect(visibleCards(page)).toHaveAttribute('data-card-id', 'AO-006');
    await expect(page.locator('#filterSummary')).toContainText('1 of 6 tickets');
    await page.getByRole('button', { name: 'Remove filter: Done' }).click();
    await expect(visibleCards(page)).toHaveCount(6);

    await page.locator('#analyticsTab').click();
    await page.locator('#analyticsDetailedToggle').click();
    await expect(page.locator('#analyticsDetails')).toBeVisible();
    await expect(page.locator('#analyticsScope')).toHaveText('Current board · Reports');
    await page.locator('#analyticsArea').selectOption('northstar');
    await expect(page.locator('#analyticsHealthSummary')).toContainText('3 open');
    await page.locator('#analyticsArea').selectOption('');
    await page.locator('#statusChart .status-legend-item').filter({ hasText: 'Doing' }).click();
    await expect(page.locator('#analyticsDrilldown [data-analytics-card-id="AO-004"]')).toBeVisible();
    expect(await boardSource(page)).toBe(savedBoard);
    expect(await historySource(page)).toBe(savedHistory);
    await expect(page.locator('#unsavedIndicator')).toBeHidden();
  });
});
