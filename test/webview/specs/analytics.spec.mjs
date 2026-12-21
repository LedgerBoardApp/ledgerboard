import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';

import { dragCardTo, openBoard } from './helpers.mjs';

async function detailedReports(page) {
  await page.locator('#analyticsDetailedToggle').click();
  await expect(page.locator('#analyticsDetails')).toBeVisible();
}

test.describe('analytics view', () => {
  test('opens a quiet overview scoped to the current board independently of detailed filters', async ({ page }) => {
    await openBoard(page);
    await page.locator('.view-tab[data-view="analytics"]').click();

    await expect(page.locator('#analyticsOverview')).toBeVisible();
    await expect(page.locator('#analyticsDetails')).toBeHidden();
    await expect(page.locator('#analyticsScope')).toHaveText('Current board · All tickets');
    await expect(page.locator('#analyticsDetailedToggle')).toHaveAccessibleName('Detailed reports');
    await expect(page.locator('#overviewCompletionCount')).toHaveText('1 of 6 tickets completed');
    await expect(page.locator('#overviewProgress')).toHaveAccessibleName('17% completed');
    await expect(page.locator('#overviewProgress strong')).toHaveText('17%');
    await expect(page.locator('#overviewColumns button')).toHaveCount(5);
    await expect(page.getByRole('button', { name: 'Inbox: 2 tickets' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Done: 1 ticket' })).toBeVisible();
    await expect(page.locator('#overviewWorkload button')).toHaveCount(5);
    await expect(page.getByRole('button', { name: 'Priya Shah: 0 open tickets' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Unassigned: 1 open ticket' })).toBeVisible();
    await expect(page.locator('#overviewCritical .overview-card')).toHaveCount(1);
    await expect(page.locator('#overviewCritical')).toContainText('Ship assignment history');

    await detailedReports(page);
    await page.locator('#analyticsArea').selectOption('northstar');
    await expect(page.locator('#analyticsHealthSummary')).toContainText('3 open');
    await page.locator('#analyticsDetailedToggle').click();
    await expect(page.locator('#overviewCompletionCount')).toHaveText('1 of 6 tickets completed');
    await expect(page.getByRole('button', { name: 'Inbox: 2 tickets' })).toBeVisible();
    await expect(page.locator('#overviewCritical .overview-card')).toHaveCount(1);
    await expect(page.locator('#analyticsScope')).toHaveText('Current board · All tickets');
  });

  test('drills into exact columns and open assignees by keyboard with removable filters', async ({ page }) => {
    await openBoard(page);
    await page.locator('.view-tab[data-view="analytics"]').click();
    const done = page.getByRole('button', { name: 'Done: 1 ticket' });
    await done.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#boardView')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Remove filter: Done' })).toBeVisible();
    await expect(page.locator('.kanban-card:not(.is-filtered-out)')).toHaveCount(1);
    await expect(page.locator('[data-card-id="AO-006"]')).not.toHaveClass(/is-filtered-out/);
    await expect(page.locator('.view-tab[data-view="board"]')).toBeFocused();
    await page.getByRole('button', { name: 'Remove filter: Done' }).click();
    await expect(page.locator('.kanban-card:not(.is-filtered-out)')).toHaveCount(6);

    await page.locator('.view-tab[data-view="analytics"]').click();
    await page.locator('#overviewCompletedLink').click();
    await expect(page.getByRole('button', { name: 'Remove filter: Done' })).toBeVisible();
    await expect(page.locator('.kanban-card:not(.is-filtered-out)')).toHaveCount(1);
    await page.getByRole('button', { name: 'Clear all' }).click();

    await page.locator('.view-tab[data-view="analytics"]').click();
    await page.getByRole('button', { name: 'Jordan Lee: 2 open tickets' }).focus();
    await page.keyboard.press('Space');
    await expect(page.locator('#filterSummary')).toContainText('2 of 6 tickets');
    await expect(page.locator('#filterSummary')).toContainText('Open tickets');
    await expect(page.locator('.kanban-card:not(.is-filtered-out)')).toHaveCount(2);
    await expect(page.locator('[data-card-id="AO-003"]')).not.toHaveClass(/is-filtered-out/);
    await expect(page.locator('[data-card-id="AO-005"]')).not.toHaveClass(/is-filtered-out/);
    await page.getByRole('button', { name: 'Clear all' }).click();

    await page.locator('.view-tab[data-view="analytics"]').click();
    await page.getByRole('button', { name: 'Unassigned: 1 open ticket' }).click();
    await expect(page.locator('.kanban-card:not(.is-filtered-out)')).toHaveCount(1);
    await expect(page.locator('[data-card-id="AO-002"]')).not.toHaveClass(/is-filtered-out/);
    await page.locator('[data-card-id="AO-002"]').click();
    await expect(page.locator('#cardDialog')).toBeVisible();
    await page.locator('#cardDialog [aria-label="Close"]').click();
    await page.getByRole('button', { name: 'Clear all' }).click();
    await page.locator('.view-tab[data-view="analytics"]').click();
    await page.getByRole('button', { name: 'Priya Shah: 0 open tickets' }).click();
    await expect(page.locator('.kanban-card:not(.is-filtered-out)')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Remove filter: Assignee: Priya Shah' })).toBeVisible();
  });

  test('updates the overview after moves and critical ticket edits and restores focus', async ({ page }) => {
    await openBoard(page);
    await page.locator('.view-tab[data-view="analytics"]').click();
    await page.locator('#overviewCritical [data-overview-card-id="AO-004"]').click();
    await expect(page.locator('#cardDialog')).toBeVisible();
    await page.locator('#cardTitle').fill('Updated critical ticket');
    await page.locator('#cardAssignee').selectOption('maya-chen');
    await page.locator('#submitCardButton').click();
    await expect(page.locator('#overviewCritical [data-overview-card-id="AO-004"]')).toBeFocused();
    await expect(page.locator('#overviewCritical')).toContainText('Updated critical ticket');
    await expect(page.getByRole('button', { name: 'Maya Chen: 2 open tickets' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Alex Smith: 0 open tickets' })).toBeVisible();

    await page.locator('.view-tab[data-view="board"]').click();
    await dragCardTo(page, 'AO-001', 'done');
    await page.locator('.view-tab[data-view="analytics"]').click();
    await expect(page.locator('#overviewCompletionCount')).toHaveText('2 of 6 tickets completed');
    await expect(page.locator('#overviewProgress strong')).toHaveText('33%');
    await expect(page.getByRole('button', { name: 'Done: 2 tickets' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Maya Chen: 1 open ticket' })).toBeVisible();

    await page.locator('#overviewCritical [data-overview-card-id="AO-004"]').click();
    await page.locator('#cardPriority').selectOption('P2');
    await page.locator('#submitCardButton').click();
    await expect(page.locator('#overviewCritical')).toHaveText('No open P1 tickets.');
    await expect(page.locator('#overviewCriticalTitle')).toBeFocused();
  });

  test('refreshes overview data and an open critical drawer from an external board', async ({ page }) => {
    await openBoard(page);
    await page.locator('.view-tab[data-view="analytics"]').click();
    await page.getByRole('button', { name: 'Inbox: 2 tickets' }).focus();
    await page.evaluate(() => {
      const harness = window.ledgerboardHarness;
      harness.externalWrite({
        boardSource: harness.boardSource().replace('Ship assignment history', 'External critical ticket'),
      });
    });
    await expect(page.locator('#overviewCritical')).toContainText('External critical ticket');
    await expect(page.getByRole('button', { name: 'Inbox: 2 tickets' })).toBeFocused();
    await page.locator('#overviewCritical [data-overview-card-id="AO-004"]').click();
    await expect(page.locator('#cardTitle')).toHaveValue('External critical ticket');
    await page.locator('#cardDialog [aria-label="Close"]').click();
    await expect(page.locator('#overviewCritical [data-overview-card-id="AO-004"]')).toBeFocused();
  });

  test('shows empty and custom workflows without inventing columns or completions', async ({ page }) => {
    await openBoard(page, { scenario: 'empty' });
    await page.locator('.view-tab[data-view="analytics"]').click();
    await expect(page.locator('#overviewCompletionCount')).toHaveText('No tickets on this board yet.');
    await expect(page.locator('#overviewProgress strong')).toHaveText('0%');
    await expect(page.locator('#overviewCompletedLink')).toBeDisabled();
    await expect(page.locator('#overviewCritical')).toHaveText('No open P1 tickets.');
    await expect(page.locator('#overviewWorkload button')).toHaveCount(5);
    await expect(page.getByRole('button', { name: 'Unassigned: 0 open tickets' })).toBeVisible();

    await page.evaluate(() => {
      const harness = window.ledgerboardHarness;
      const model = window.LedgerBoardModel;
      const config = model.parseConfig(harness.configSource());
      config.columns = [{ id: 'intake', name: 'Intake' }, { id: 'review', name: 'Peer review' }];
      const board = model.reconfigureColumns(model.parseBoard(harness.boardSource()), config.columns);
      harness.externalWrite({
        boardSource: model.serializeBoard(board),
        configSource: model.serializeConfig(harness.configSource(), config),
      });
    });
    await expect(page.locator('#overviewColumns button')).toHaveCount(2);
    await expect(page.getByRole('button', { name: 'Intake: 0 tickets' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Peer review: 0 tickets' })).toBeVisible();
    await expect(page.locator('#overviewCompletedLink')).toBeDisabled();
    await expect(page.locator('#overviewCompletionCount')).toHaveText('No completion column configured.');
    await expect(page.locator('#overviewCritical')).toHaveText('No open P1 tickets.');

    await page.evaluate(() => {
      const harness = window.ledgerboardHarness;
      const model = window.LedgerBoardModel;
      const config = model.parseConfig(harness.configSource());
      const board = model.parseBoard(harness.boardSource());
      board.columns[0].cards.push(model.createCard(board, {
        title: 'Custom critical ticket', priority: 'P1', area: 'northstar', columnId: 'intake',
        detailValues: { assignee: 'alex-smith' },
      }));
      harness.externalWrite({ boardSource: model.serializeBoard(board), configSource: model.serializeConfig(harness.configSource(), config) });
    });
    await expect(page.getByRole('button', { name: 'Intake: 1 ticket' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Alex Smith: 1 open ticket' })).toBeVisible();
    await expect(page.locator('#overviewCritical')).toContainText('Custom critical ticket');
    await expect(page.locator('#overviewCompletionCount')).toHaveText('No completion column configured.');
  });

  test('keeps overview geometry and toolbar controls usable at desktop and mobile widths', async ({ page }) => {
    await openBoard(page);
    await page.locator('.view-tab[data-view="analytics"]').click();
    await page.setViewportSize({ width: 1440, height: 900 });
    const desktop = await page.locator('.overview-panel').evaluateAll((panels) => panels.map((panel) => {
      const rect = panel.getBoundingClientRect();
      return { x: rect.x, y: rect.y, width: rect.width };
    }));
    expect(desktop).toHaveLength(3);
    expect(desktop[0].x).toBeCloseTo(46, 0);
    expect(desktop[1].y).toBe(desktop[0].y);
    expect(desktop[2].y).toBe(desktop[0].y);
    expect(desktop[0].width).toBeGreaterThan(desktop[1].width);
    expect(await page.locator('#overviewProgress').evaluate((ring) => ring.getBoundingClientRect().width)).toBe(163);

    await page.setViewportSize({ width: 390, height: 844 });
    const mobile = await page.locator('.overview-panel').evaluateAll((panels) => panels.map((panel) => {
      const rect = panel.getBoundingClientRect();
      return { x: rect.x, y: rect.y, width: rect.width };
    }));
    expect(mobile[0].x).toBe(16);
    expect(mobile[1].x).toBe(16);
    expect(mobile[1].y).toBeGreaterThan(mobile[0].y);
    expect(mobile[2].y).toBeGreaterThan(mobile[1].y);
    expect(await page.locator('#overviewProgress').evaluate((ring) => ring.getBoundingClientRect().width)).toBe(112);
    const toolbar = await page.locator('#boardToolbar').evaluate((node) => node.getBoundingClientRect().height);
    expect(toolbar).toBeLessThan(60);
    await expect(page.locator('#analyticsScope')).toBeVisible();
    await expect(page.locator('#analyticsDetailedToggle')).toBeVisible();
    await detailedReports(page);
    await expect(page.locator('#analyticsDetailedToggle')).toHaveAccessibleName('Back to overview');
  });

  test('does not rebuild detailed history while filtering tickets after visiting analytics', async ({ page }) => {
    await openBoard(page);
    await page.locator('.view-tab[data-view="analytics"]').click();
    await page.evaluate(() => {
      const model = window.LedgerBoardModel;
      const original = model.buildAnalytics;
      window.analyticsBuilds = 0;
      model.buildAnalytics = (...args) => {
        window.analyticsBuilds += 1;
        return original(...args);
      };
    });
    await page.locator('.view-tab[data-view="board"]').click();
    await page.locator('#searchInput').fill('AO-001');
    await expect(page.locator('.kanban-card:not(.is-filtered-out)')).toHaveCount(1);
    expect(await page.evaluate(() => window.analyticsBuilds)).toBe(0);
    await page.locator('.view-tab[data-view="analytics"]').click();
    expect(await page.evaluate(() => window.analyticsBuilds)).toBe(1);
  });

  test('renders headline metrics from the fixture history', async ({ page }) => {
    await openBoard(page);
    await page.locator('.view-tab[data-view="analytics"]').click();
    await detailedReports(page);

    await expect(page.locator('#analyticsView')).toBeVisible();
    await expect(page.locator('#analyticsTimeZone')).toHaveText('Etc/UTC');
    await expect(page.locator('#metricActive')).not.toBeEmpty();
    await expect(page.locator('#metricBlocked')).not.toBeEmpty();
    await expect(page.locator('#statusChart')).not.toBeEmpty();
    await expect(page.locator('#statusChart')).not.toContainText('Done');
    await expect(page.locator('#statusTotal')).toHaveText('5 WIP tickets');
    await expect(page.locator('#priorityChart')).not.toBeEmpty();
    await expect(page.locator('#throughputChart')).not.toBeEmpty();
    await expect(page.locator('#completedWorkTotal')).not.toBeEmpty();
    await expect(page.locator('#completedWorkComparison')).toContainText('Grouped by day');
  });

  test('respects the selected reporting range', async ({ page }) => {
    await openBoard(page);
    await page.locator('.view-tab[data-view="analytics"]').click();
    await detailedReports(page);

    const initial = await page.locator('#analyticsRangeSummary').textContent();
    await page.locator('#analyticsRange').selectOption('7');
    await expect(page.locator('#analyticsRangeSummary')).not.toHaveText(initial ?? '');
  });

  test('includes unsaved lifecycle movements when analytics is reopened', async ({ page }) => {
    await openBoard(page);
    await page.locator('.view-tab[data-view="analytics"]').click();
    await detailedReports(page);
    await expect(page.locator('#completedWorkTotal')).toHaveText('0 completed');
    await expect(page.locator('#historyEventCount')).toHaveText('3 events');

    await page.locator('.view-tab[data-view="board"]').click();
    await dragCardTo(page, 'AO-001', 'done');
    await page.locator('.view-tab[data-view="analytics"]').click();
    if (await page.locator('#analyticsDetails').isHidden()) await detailedReports(page);

    await expect(page.locator('#completedWorkTotal')).toHaveText('1 completed');
    await expect(page.locator('#historyEventCount')).toHaveText('4 events');
    await expect(page.locator('#recentActivity')).toContainText('AO-001');
  });

  test('narrows analytics with the shared filters', async ({ page }) => {
    await openBoard(page);
    await page.locator('.view-tab[data-view="analytics"]').click();
    await detailedReports(page);
    await expect(page.locator('#analyticsHealthSummary')).toContainText('5 open');

    await page.locator('#analyticsArea').selectOption('northstar');

    await expect(page.locator('#analyticsHealthSummary')).toContainText('3 open');
    await expect(page.locator('#analyticsHealthSummary')).toContainText('1 blocked');
  });

  test('drills into separate WIP and completed-work chart data', async ({ page }) => {
    await openBoard(page);
    await page.locator('.view-tab[data-view="analytics"]').click();
    await detailedReports(page);
    await page.locator('#analyticsRange').selectOption('custom');
    await page.locator('#analyticsStartDate').fill('2026-03-01');
    await page.locator('#analyticsEndDate').fill('2026-03-10');
    await page.locator('#analyticsEndDate').press('Tab');

    await expect(page.locator('#completedWorkTotal')).toHaveText('1 completed');
    await page.getByRole('button', { name: 'Doing: 1 tickets' }).first().click();
    await expect(page.locator('#analyticsDrilldown')).toContainText('AO-004: Ship assignment history');

    await page.getByRole('button', { name: '2026-03-05: 1 completed' }).click();
    await expect(page.locator('#analyticsDrilldown')).toContainText('AO-006: Publish the validation standard');

    await page.locator('#analyticsArea').selectOption('northstar');
    await expect(page.locator('#statusTotal')).toHaveText('3 WIP tickets');
    await expect(page.locator('#throughputChart')).toContainText('No completed work matches this selected period and filter.');
  });

  test('handles a board with no history without erroring', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));

    await openBoard(page, { scenario: 'empty' });
    await page.locator('.view-tab[data-view="analytics"]').click();
    await detailedReports(page);

    await expect(page.locator('#analyticsView')).toBeVisible();
    await expect(page.locator('#historyEventCount')).toHaveText('0 events');
    await expect(page.locator('#statusChart')).toContainText('No work in progress matches this filter.');
    await expect(page.locator('#throughputChart')).toContainText('No completed work matches this selected period and filter.');
    expect(errors).toEqual([]);
  });

  test('exports the current analytics selection', async ({ page }) => {
    await openBoard(page);
    await page.locator('.view-tab[data-view="analytics"]').click();
    await detailedReports(page);

    const download = page.waitForEvent('download');
    await page.locator('#analyticsExport').click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(/\.(csv|json|md)$/);
    const exported = JSON.parse(await readFile(await file.path(), 'utf8'));
    expect(exported.distribution.labels).toHaveProperty('northstar');
    expect(exported.distribution.entities).toEqual(exported.distribution.labels);
  });
});
