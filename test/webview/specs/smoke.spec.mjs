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
  quickAdd,
  saveNow,
  selectFilter,
  setHarnessTheme,
  waitForSaved,
} from './helpers.mjs';

test.describe.configure({ retries: 0 });

const visibleCards = (page) => page.locator('.kanban-card:not(.is-filtered-out)');
const ticket = (page, id) => page.locator(`[data-card-id="${id}"]`);

function swapScope() {
  const info = test.info();
  return `${info.testId}-${info.repeatEachIndex}-${info.retry}`.replace(/[^\w-]/g, '-').slice(0, 80);
}

async function serveBuild(page, id, build) {
  const response = await page.request.post(`/__harness/pwa-swap?id=${id}&build=${build}`);
  expect(response.status(), `The harness rejected the ${build} build.`).toBe(204);
}

async function controller(page) {
  await page.evaluate(() => navigator.serviceWorker.ready);
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

async function findReplacement(page, id, build) {
  await serveBuild(page, id, build);
  await page.evaluate(async () => (await navigator.serviceWorker.getRegistration()).update());
  await expect.poll(() => page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    return Boolean(registration.waiting);
  })).toBe(true);
}

async function showColumn(page, column) {
  const tab = page.locator(`#mobileColumnTabs [data-column="${column}"]`);
  if (await tab.isVisible()) await tab.click();
  else await page.locator(`.kanban-column[data-column="${column}"]`).scrollIntoViewIfNeeded();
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
  test.beforeEach(async ({ page, colorScheme }) => {
    await setHarnessTheme(page, colorScheme);
  });

  test('loads the fixture board and applies the configured viewport and host theme', async ({ page, colorScheme }, testInfo) => {
    await openBoard(page);

    expect(await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }))).toEqual(testInfo.project.use.viewport);
    expect(await page.evaluate(() => window.matchMedia('(prefers-color-scheme: dark)').matches)).toBe(colorScheme === 'dark');
    await expect(page.locator('body')).toHaveClass(new RegExp(`vscode-${colorScheme}`));
    expect(await page.locator('body').evaluate((body) => {
      const style = getComputedStyle(body);
      return { scheme: style.colorScheme, paper: style.backgroundColor };
    })).toEqual({ scheme: colorScheme, paper: colorScheme === 'dark' ? 'oklch(0.182 0.014 290)' : 'rgb(255, 255, 255)' });

    await expect(page.locator('#boardView')).toBeVisible();
    await expect(page.locator('#boardTitle')).toHaveText('Harness board');
    await expect(page.locator('.column-title-text')).toHaveText(['Inbox', 'Next', 'Doing', 'Review / Blocked', 'Done']);
    await expect(page.locator('.kanban-card')).toHaveCount(6);
    await expect(page.locator('#statusTotal')).toHaveText('5 open tickets');
    expect(await page.evaluate(() => window.LedgerBoardModel.parseHistory(window.ledgerboardHarness.historySource()).events.length)).toBe(3);
    await expect(page.locator('#addCardButton')).toBeVisible();
    await expect(ticket(page, 'AO-004')).toContainText('Ship assignment history');

    const doing = page.locator('#mobileColumnTabs [data-column="doing"]');
    if (testInfo.project.use.viewport.width <= 760) {
      await expect(doing).toBeVisible();
      await expect(page.locator('#mobileColumnTabs [data-column="inbox"]')).toHaveAttribute('aria-pressed', 'true');
      await expect(doing).toHaveAttribute('aria-pressed', 'false');
      await doing.click();
      await expect(doing).toHaveAttribute('aria-pressed', 'true');
    } else {
      await expect(doing).toBeHidden();
    }
  });

  test('creates, edits, moves, saves and reopens a ticket with matching Markdown and history', async ({ page }) => {
    await openBoard(page);
    await holdOrdinaryAutosave(page);
    await quickAdd(page, 'Validate viewport journeys', {
      description: 'Record the ticket state across themes.',
    });
    await saveNow(page);
    await openCardDialog(page, 'AO-007');
    await page.locator('#cardArea').selectOption('internal');
    await page.locator('#cardAssignee').selectOption('priya-shah');
    await page.locator('#cardPanelClose').click();

    await showColumn(page, 'inbox');
    await expect(ticket(page, 'AO-007')).toContainText('Validate viewport journeys');
    await expect(ticket(page, 'AO-007')).toContainText('Priya Shah');
    expect(await columnCardIds(page, 'inbox')).toEqual(['AO-001', 'AO-002', 'AO-007']);
    await saveNow(page);
    expect(await boardSource(page)).toContain('- [ ] AO-007 — Validate viewport journeys · P2 · area:internal');
    expect(await ticketEvents(page, 'AO-007')).toEqual([
      { event: 'created', to: 'inbox' }, { event: 'updated', to: 'inbox', changes: ['area', 'assignee'] },
    ]);

    await openCardDialog(page, 'AO-007');
    await page.locator('#cardTitle').fill('Verify viewport journeys');
    await page.locator('#cardDescription').fill('Keep the saved ticket and history after reopening.');
    await page.locator('#cardPriority').selectOption('P1');
    await page.locator('#cardAssignee').selectOption('maya-chen');
    await page.locator('#cardPanelClose').click();
    await expect(ticket(page, 'AO-007')).toContainText('Verify viewport journeys');
    await expect(ticket(page, 'AO-007')).toContainText('Maya Chen');
    await saveNow(page);
    expect(await boardSource(page)).toContain('- [ ] AO-007 — Verify viewport journeys · P1 · area:internal');
    expect(await boardSource(page)).toContain('    - **Description:** Keep the saved ticket and history after reopening.');

    await openCardDialog(page, 'AO-007');
    await page.locator('#cardColumn').selectOption('doing');
    await page.locator('#cardPanelClose').click();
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
      { event: 'updated', to: 'inbox', changes: ['area', 'assignee'] },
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

    await page.locator('#boardAnalyticsButton').click();
    await expect(page.locator('#analyticsOverview')).toBeVisible();
    await expect(page.locator('#analyticsScope')).toHaveText('Current board · All tickets');
    await expect(page.locator('#overviewCompletionCount')).toHaveText('1 of 6 tickets finished');
    await expect(page.locator('#overviewProgress strong')).toHaveText('17%');
    await expect(page.getByRole('button', { name: 'Inbox: 2 tickets' })).toBeVisible();
    await page.getByRole('button', { name: 'Done: 1 ticket' }).click();
    await expect(page.locator('#boardView')).toBeVisible();
    await expect(visibleCards(page)).toHaveCount(1);
    await expect(visibleCards(page)).toHaveAttribute('data-card-id', 'AO-006');
    await expect(page.locator('#filterSummary')).toContainText('1 of 6 tickets');
    await page.getByRole('button', { name: 'Remove filter: Done' }).click();
    await expect(visibleCards(page)).toHaveCount(6);

    await page.locator('#boardAnalyticsButton').click();
    await page.locator('#analyticsDetailedToggle').click();
    await expect(page.locator('#analyticsDetails')).toBeVisible();
    await expect(page.locator('#analyticsScope')).toHaveText('Current board · Reports');
    const filters = page.locator('#analyticsFiltersToggle');
    if (await filters.isVisible()) await filters.click();
    await page.locator('#analyticsArea').selectOption('northstar');
    await expect(page.locator('#analyticsHealthSummary')).toContainText('3 open');
    await page.locator('#analyticsArea').selectOption('');
    if (await filters.isVisible()) await filters.click();
    await page.locator('#statusChart .status-legend-item').filter({ hasText: 'Doing' }).click();
    await expect(page.locator('#analyticsDrilldown [data-analytics-card-id="AO-004"]')).toBeVisible();
    expect(await boardSource(page)).toBe(savedBoard);
    expect(await historySource(page)).toBe(savedHistory);
    await expect(page.locator('#unsavedIndicator')).toBeHidden();
  });
});

test('a first Pages visit never offers its own version on Home or in the app', async ({ page, colorScheme }) => {
  await page.emulateMedia({ colorScheme });
  for (const route of ['', '#board']) {
    const id = `${swapScope().slice(0, 70)}-${route ? 'board' : 'home'}`;
    await serveBuild(page, id, 'release-9.8.7');
    await page.goto(`/pwa-swap/${id}/${route}`);
    await controller(page);
    await expect(page.locator(route ? '#kanbanBoard' : '#startHome')).toBeVisible();
    const notices = page.locator('#ledgerboardUpdateNotice');
    const dot = page.locator(route ? '#boardActionsToggle' : '#tourBuildButton');
    await expect(notices).toBeHidden();
    await expect(dot).not.toHaveAttribute('data-update-available', 'true');
    await expect(notices).toHaveCount(1);
  }
});

test('a replacement for the running version is never offered while its metadata is delayed', async ({ page }) => {
  const id = swapScope();
  await serveBuild(page, id, 'release-9.8.7');
  await page.goto(`/pwa-swap/${id}/#board`);
  await controller(page);
  await page.evaluate(() => {
    const post = window.ServiceWorker.prototype.postMessage;
    window.__heldBuildReplies = [];
    window.ServiceWorker.prototype.postMessage = function (message, ...rest) {
      if (message?.type === 'ledgerboard:build-info' && this !== navigator.serviceWorker.controller) {
        window.__heldBuildReplies.push(() => post.call(this, message, ...rest));
      } else post.call(this, message, ...rest);
    };
  });
  await findReplacement(page, id, 'release-9.8.7-rebuilt');
  await expect.poll(() => page.evaluate(() => window.__heldBuildReplies.length)).toBeGreaterThan(0);
  await expect(page.locator('#ledgerboardUpdateNotice')).toBeHidden();
  await expect(page.locator('#boardActionsToggle')).not.toHaveAttribute('data-update-available', 'true');
  await page.evaluate(() => window.__heldBuildReplies.splice(0).forEach((reply) => reply()));
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(page.locator('#ledgerboardUpdateNotice')).toBeHidden();
  await expect(page.locator('#boardActionsToggle')).not.toHaveAttribute('data-update-available', 'true');
});

test('a real Pages update found in an earlier visit still offers the dot, notice and reload', async ({ page, context }) => {
  const id = swapScope();
  await serveBuild(page, id, 'release-9.8.7');
  await page.goto(`/pwa-swap/${id}/#board`);
  await controller(page);
  await expect(page.locator('#ledgerboardUpdateNotice')).toBeHidden();
  const keeper = await context.newPage();
  await keeper.goto(`/pwa-swap/${id}/#board`);
  await controller(keeper);
  await findReplacement(page, id, 'release-9.9.0');
  await expect(page.locator('#ledgerboardUpdateNotice')).toBeVisible();
  await expect(page.locator('#ledgerboardUpdateCopy')).toContainText('LedgerBoard 9.9.0 is ready. You are using LedgerBoard 9.8.7.');
  await expect(page.locator('#boardActionsToggle')).toHaveAttribute('data-update-available', 'true');
  await page.close();

  const next = await context.newPage();
  await next.goto(`/pwa-swap/${id}/#board`);
  await controller(next);
  await expect(next.locator('#ledgerboardUpdateNotice')).toBeVisible();
  await expect(next.locator('#ledgerboardUpdateCopy')).toContainText('LedgerBoard 9.9.0 is ready. You are using LedgerBoard 9.8.7.');
  await expect(next.locator('#boardActionsToggle')).toHaveAttribute('data-update-available', 'true');
  await expect(next.locator('#ledgerboardUpdateButton')).toHaveText('Reload to update');
  await next.locator('#ledgerboardUpdateButton').click();
  await expect(next.locator('#ledgerboardUpdatedNotice')).toContainText('now running LedgerBoard 9.9.0');
  await expect(next.locator('#ledgerboardUpdateNotice')).toBeHidden();
  await expect(next.locator('#boardActionsToggle')).not.toHaveAttribute('data-update-available', 'true');
  await keeper.close();
});

test('an open Pages tab still offers an update found by the browser', async ({ page }) => {
  await page.addInitScript(() => {
    const original = window.ServiceWorkerRegistration.prototype.update;
    window.__pagesUpdateCalls = 0;
    window.ServiceWorkerRegistration.prototype.update = function (...args) {
      window.__pagesUpdateCalls += 1;
      return original.apply(this, args);
    };
  });
  const id = swapScope();
  await serveBuild(page, id, 'release-9.8.7');
  await page.goto(`/pwa-swap/${id}/#board`);
  await controller(page);
  await expect(page.locator('#ledgerboardUpdateNotice')).toBeHidden();
  await page.evaluate(() => {
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('online'));
    document.dispatchEvent(new Event('visibilitychange'));
  });
  expect(await page.evaluate(() => window.__pagesUpdateCalls)).toBe(0);
  await serveBuild(page, id, 'release-9.9.0');
  await page.evaluate(async () => (await navigator.serviceWorker.getRegistration()).update());
  await expect(page.locator('#ledgerboardUpdateNotice')).toBeVisible();
  await expect(page.locator('#ledgerboardUpdateCopy')).toContainText('LedgerBoard 9.9.0 is ready. You are using LedgerBoard 9.8.7.');
  expect(await page.evaluate(() => window.__pagesUpdateCalls)).toBe(1);
});

test('opening a ticket by mouse never frames the panel, but keyboard focus still frames its controls', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openBoard(page);
  await ticket(page, 'AO-001').click();
  const panel = page.locator('#cardDialog');
  await expect(panel).toBeVisible();
  await expect(panel).toBeFocused();
  await expect(panel).toHaveCSS('outline-style', 'none');
  await expect(panel).toHaveCSS('outline-width', '0px');
  await page.keyboard.press('Tab');
  await expect(page.locator('#cardPanelMore')).toBeFocused();
  await expect(page.locator('#cardPanelMore')).toHaveCSS('outline-style', 'solid');
});
