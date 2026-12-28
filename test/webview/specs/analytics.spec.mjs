import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';

import { dragCardTo, openBoard } from './helpers.mjs';

async function detailedReports(page) {
  await page.clock.setFixedTime(new Date('2026-03-10T12:00:00.000Z'));
  await page.locator('#analyticsDetailedToggle').click();
  await expect(page.locator('#analyticsDetails')).toBeVisible();
}

const drilldownPlaceholder = 'Choose a number or a bar to see its tickets.';

async function selectDoing(page) {
  await page.locator('#statusChart .status-legend-item').filter({ hasText: 'Doing' }).click();
  await expect(page.locator('#analyticsDrilldown [data-analytics-card-id="AO-004"]')).toBeVisible();
}

test.describe('analytics view', () => {
  test('opens a quiet overview scoped to the current board independently of detailed filters', async ({ page }) => {
    await openBoard(page);
    await page.locator('#boardAnalyticsButton').click();

    await expect(page.locator('#analyticsOverview')).toBeVisible();
    await expect(page.locator('#analyticsDetails')).toBeHidden();
    await expect(page.locator('#analyticsScope')).toHaveText('Current board · All tickets');
    await expect(page.locator('#analyticsDetailedToggle')).toHaveAccessibleName('Reports');
    await expect(page.locator('#overviewCompletionCount')).toHaveText('1 of 6 tickets finished');
    await expect(page.locator('#overviewProgress')).toHaveAccessibleName('17% finished');
    await expect(page.locator('#overviewProgress strong')).toHaveText('17%');
    await expect(page.locator('#overviewColumns button')).toHaveCount(5);
    await expect(page.getByRole('button', { name: 'Inbox: 2 tickets' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Done: 1 ticket' })).toBeVisible();
    await expect(page.locator('#overviewWorkload button')).toHaveCount(5);
    await expect(page.getByRole('button', { name: 'Priya Shah: 0 open tickets' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'No one yet: 1 open ticket' })).toBeVisible();
    await expect(page.locator('#overviewCritical .overview-card')).toHaveCount(1);
    await expect(page.locator('#overviewCritical')).toContainText('Ship assignment history');

    await detailedReports(page);
    await page.locator('#analyticsArea').selectOption('northstar');
    await expect(page.locator('#analyticsHealthSummary')).toContainText('3 open');
    await page.locator('#analyticsOverviewToggle').click();
    await expect(page.locator('#overviewCompletionCount')).toHaveText('1 of 6 tickets finished');
    await expect(page.getByRole('button', { name: 'Inbox: 2 tickets' })).toBeVisible();
    await expect(page.locator('#overviewCritical .overview-card')).toHaveCount(1);
    await expect(page.locator('#analyticsScope')).toHaveText('Current board · All tickets');
  });

  test('overview faces match the board and status colors stay distinct from diagrams', async ({ page }) => {
    await openBoard(page);
    const face = await page.locator('#boardMembers [data-person-filter="maya-chen"] .person-avatar').evaluate((element) => {
      const style = getComputedStyle(element);
      return { color: style.color, fill: style.backgroundColor };
    });
    await page.locator('#boardAnalyticsButton').click();
    const overview = await page.locator('#overviewWorkload [data-overview-assignee="maya-chen"] .overview-avatar').evaluate((element) => {
      const style = getComputedStyle(element);
      return { color: style.color, fill: style.backgroundColor };
    });
    expect(overview).toEqual(face);
    const tones = await page.evaluate(() => {
      const probe = document.createElement('span');
      document.body.append(probe);
      const color = (value) => {
        probe.style.color = value;
        return getComputedStyle(probe).color;
      };
      const tones = {
        slate: color('var(--status-slate)'), review: color('var(--status-review)'),
        next: color(document.querySelector('[data-overview-column="next"]').style.getPropertyValue('--tone')),
        blocked: color(document.querySelector('[data-overview-column="blocked"]').style.getPropertyValue('--tone')),
      };
      probe.remove();
      return tones;
    });
    expect(tones.next).toBe(tones.slate);
    expect(tones.blocked).toBe(tones.review);
  });

  test('drills into exact columns and open assignees by keyboard with removable filters', async ({ page }) => {
    await openBoard(page);
    await page.locator('#boardAnalyticsButton').click();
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

    await page.locator('#boardAnalyticsButton').click();
    await page.locator('#overviewCompletedLink').click();
    await expect(page.getByRole('button', { name: 'Remove filter: Done' })).toBeVisible();
    await expect(page.locator('.kanban-card:not(.is-filtered-out)')).toHaveCount(1);
    await page.getByRole('button', { name: 'Clear all' }).click();

    await page.locator('#boardAnalyticsButton').click();
    await page.getByRole('button', { name: 'Jordan Lee: 2 open tickets' }).focus();
    await page.keyboard.press('Space');
    await expect(page.locator('#filterSummary')).toContainText('2 of 6 tickets');
    await expect(page.locator('#filterSummary')).toContainText('Open tickets');
    await expect(page.locator('.kanban-card:not(.is-filtered-out)')).toHaveCount(2);
    await expect(page.locator('[data-card-id="AO-003"]')).not.toHaveClass(/is-filtered-out/);
    await expect(page.locator('[data-card-id="AO-005"]')).not.toHaveClass(/is-filtered-out/);
    await page.getByRole('button', { name: 'Clear all' }).click();

    await page.locator('#boardAnalyticsButton').click();
    await page.getByRole('button', { name: 'No one yet: 1 open ticket' }).click();
    await expect(page.locator('.kanban-card:not(.is-filtered-out)')).toHaveCount(1);
    await expect(page.locator('[data-card-id="AO-002"]')).not.toHaveClass(/is-filtered-out/);
    await page.locator('[data-card-id="AO-002"]').click();
    await expect(page.locator('#cardDialog')).toBeVisible();
    await page.locator('#cardDialog [aria-label="Close"]').click();
    await page.getByRole('button', { name: 'Clear all' }).click();
    await page.locator('#boardAnalyticsButton').click();
    await page.getByRole('button', { name: 'Priya Shah: 0 open tickets' }).click();
    await expect(page.locator('.kanban-card:not(.is-filtered-out)')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Remove filter: Person: Priya Shah' })).toBeVisible();
  });

  test('updates the overview after moves and critical ticket edits and restores focus', async ({ page }) => {
    await openBoard(page);
    await page.locator('#boardAnalyticsButton').click();
    await page.locator('#overviewCritical [data-overview-card-id="AO-004"]').click();
    await expect(page.locator('#cardDialog')).toBeVisible();
    await page.locator('#cardTitle').fill('Updated critical ticket');
    await page.locator('#cardAssignee').selectOption('maya-chen');
    await page.locator('#cardPanelClose').click();
    await expect(page.locator('#overviewCritical [data-overview-card-id="AO-004"]')).toBeFocused();
    await expect(page.locator('#overviewCritical')).toContainText('Updated critical ticket');
    await expect(page.getByRole('button', { name: 'Maya Chen: 2 open tickets' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Alex Smith: 0 open tickets' })).toBeVisible();

    await page.locator('.view-tab[data-view="board"]').click();
    await dragCardTo(page, 'AO-001', 'done');
    await page.locator('#boardAnalyticsButton').click();
    await expect(page.locator('#overviewCompletionCount')).toHaveText('2 of 6 tickets finished');
    await expect(page.locator('#overviewProgress strong')).toHaveText('33%');
    await expect(page.getByRole('button', { name: 'Done: 2 tickets' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Maya Chen: 1 open ticket' })).toBeVisible();

    await page.locator('#overviewCritical [data-overview-card-id="AO-004"]').click();
    await page.locator('#cardPriority').selectOption('P2');
    await page.locator('#cardPanelClose').click();
    await expect(page.locator('#overviewCritical')).toHaveText('No open P1 tickets.');
    await expect(page.locator('#overviewCriticalTitle')).toBeFocused();
  });

  test('refreshes overview data and an open critical drawer from an external board', async ({ page }) => {
    await openBoard(page);
    await page.locator('#boardAnalyticsButton').click();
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
    await page.locator('#boardAnalyticsButton').click();
    await expect(page.locator('#overviewCompletionCount')).toHaveText('No tickets on this board yet.');
    await expect(page.locator('#overviewProgress strong')).toHaveText('0%');
    await expect(page.locator('#overviewCompletedLink')).toBeDisabled();
    await expect(page.locator('#overviewCritical')).toHaveText('No open P1 tickets.');
    await expect(page.locator('#overviewWorkload button')).toHaveCount(5);
    await expect(page.getByRole('button', { name: 'No one yet: 0 open tickets' })).toBeVisible();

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
    await expect(page.locator('#overviewCompletionCount')).toHaveText('No finished column configured.');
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
    await expect(page.locator('#overviewCompletionCount')).toHaveText('No finished column configured.');
  });

  test('keeps overview geometry and toolbar controls usable at desktop and mobile widths', async ({ page }) => {
    await openBoard(page);
    await page.locator('#boardAnalyticsButton').click();
    await page.setViewportSize({ width: 1440, height: 900 });
    const desktop = await page.locator('.overview-panel').evaluateAll((panels) => panels.map((panel) => {
      const rect = panel.getBoundingClientRect();
      return { x: rect.x, y: rect.y, width: rect.width };
    }));
    expect(desktop).toHaveLength(3);
    expect(desktop[0].x).toBeCloseTo(16, 0);
    expect(desktop[1].y).toBe(desktop[0].y);
    expect(desktop[2].y).toBe(desktop[0].y);
    expect(desktop[0].width).toBeGreaterThan(desktop[1].width);
    expect(await page.locator('#overviewProgress').evaluate((ring) => ring.getBoundingClientRect().width)).toBe(163);

    await page.setViewportSize({ width: 390, height: 844 });
    const mobile = await page.locator('.overview-panel').evaluateAll((panels) => panels.map((panel) => {
      const rect = panel.getBoundingClientRect();
      return { x: rect.x, y: rect.y, width: rect.width };
    }));
    expect(mobile[0].x).toBe(10);
    expect(mobile[1].x).toBe(10);
    expect(mobile[1].y).toBeGreaterThan(mobile[0].y);
    expect(mobile[2].y).toBeGreaterThan(mobile[1].y);
    expect(await page.locator('#overviewProgress').evaluate((ring) => ring.getBoundingClientRect().width)).toBe(112);
    const toolbar = await page.locator('#boardToolbar').evaluate((node) => node.getBoundingClientRect().height);
    expect(toolbar).toBeLessThan(60);
    await expect(page.locator('#analyticsScope')).toBeVisible();
    await expect(page.locator('#analyticsDetailedToggle')).toBeVisible();
    await detailedReports(page);
    await expect(page.locator('#analyticsDetailedToggle')).toHaveAccessibleName('Reports');
    await expect(page.locator('#analyticsDetailedToggle')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#analyticsOverviewToggle')).toHaveAttribute('aria-pressed', 'false');
  });

  for (const width of [320, 350, 390]) {
    test(`keeps the analytics toolbar and scope in bounds at ${width}px with wider fonts`, async ({ page }) => {
      await openBoard(page);
      await page.setViewportSize({ width, height: 844 });
      await page.locator('#boardAnalyticsButton').click();

      for (const font of [null, 'Arial', 'Verdana']) {
        if (font) {
          await page.evaluate((family) => {
            for (const element of document.querySelectorAll('#analyticsBackButton, #analyticsDetailedToggle, #analyticsScope')) {
              element.style.fontFamily = `${family}, sans-serif`;
              element.style.letterSpacing = '0.06em';
            }
          }, font);
        }
        const back = page.locator('#analyticsBackButton');
        const tools = page.locator('#boardAnalyticsTools');
        for (const details of [false, true]) {
          if (details) await detailedReports(page);
          const toolbar = page.locator('#boardToolbar');
          const scope = page.locator('#analyticsScope');
          const toggle = page.locator('#analyticsDetailedToggle');
          await expect(toggle).toHaveAccessibleName('Reports');
          await expect(toggle).toHaveAttribute('aria-pressed', String(details));
          await expect(scope).toHaveText(details ? 'Current board · Reports' : 'Current board · All tickets');
          await expect(toggle).toBeVisible();
          await expect(scope).toBeVisible();
          const geometry = await toolbar.evaluate((strip) => {
            const rect = (element) => {
              const { x, y, right, bottom, width, height } = element.getBoundingClientRect();
              return { x, y, right, bottom, width, height };
            };
            const back = document.querySelector('#analyticsBackButton');
            const tools = document.querySelector('#boardAnalyticsTools');
            const toggle = document.querySelector('#analyticsDetailedToggle');
            const scope = document.querySelector('#analyticsScope');
            return {
              strip: rect(strip), back: rect(back), tools: rect(tools), toggle: rect(toggle), scope: rect(scope),
              toggleFits: toggle.scrollWidth <= toggle.clientWidth && toggle.scrollHeight <= toggle.clientHeight,
              scopeFits: scope.scrollWidth <= scope.clientWidth && scope.scrollHeight <= scope.clientHeight,
              fontSize: Number.parseFloat(getComputedStyle(toggle).fontSize),
              pageWidth: document.documentElement.scrollWidth,
            };
          });
          expect(geometry.strip.height, `${width}px, ${font ?? 'default'}, details=${details}: ${JSON.stringify(geometry)}`).toBeLessThan(60);
          expect(geometry.pageWidth).toBe(width);
          expect(geometry.back.x).toBeGreaterThanOrEqual(geometry.tools.x);
          expect(geometry.back.right).toBeLessThanOrEqual(geometry.toggle.x);
          expect(geometry.tools.x).toBeGreaterThanOrEqual(geometry.strip.x);
          expect(geometry.tools.right).toBeLessThanOrEqual(geometry.strip.right);
          for (const control of [geometry.toggle]) {
            expect(control.x).toBeGreaterThanOrEqual(geometry.tools.x);
            expect(control.right).toBeLessThanOrEqual(geometry.tools.right);
            expect(control.y).toBeGreaterThanOrEqual(geometry.strip.y);
            expect(control.bottom).toBeLessThanOrEqual(geometry.strip.bottom);
          }
          expect(geometry.toggleFits).toBe(true);
          expect(geometry.fontSize).toBeGreaterThanOrEqual(11);
          if (details) await page.locator('#analyticsOverviewToggle').click();
        }
        await expect(back).toBeVisible();
        await expect(tools).toBeVisible();
      }
    });
  }

  test('indexes critical tickets once and preserves their exact overview order', async ({ page }) => {
    await openBoard(page, { scenario: 'empty' });
    const expected = await page.evaluate(() => {
      const harness = window.ledgerboardHarness;
      const model = window.LedgerBoardModel;
      const board = model.parseBoard(harness.boardSource());
      for (let index = 0; index < 50; index += 1) {
        const card = model.createCard(board, {
          title: `Critical ticket ${index + 1}`, priority: 'P1', area: 'ledgerboard', columnId: 'doing',
        });
        board.columns.find((column) => column.id === 'doing').cards.push(card);
      }
      harness.externalWrite({ boardSource: model.serializeBoard(board) });
      return model.buildAnalyticsOverview(board).critical;
    });
    await expect(page.locator('#doingCount')).toHaveText('50');
    await page.evaluate(() => {
      const model = window.LedgerBoardModel;
      const original = model.findCard;
      window.criticalFindCardCalls = 0;
      model.findCard = (...args) => {
        window.criticalFindCardCalls += 1;
        return original(...args);
      };
    });
    await page.locator('#boardAnalyticsButton').click();
    await expect(page.locator('#overviewCritical .overview-card')).toHaveCount(50);
    expect(await page.locator('#overviewCritical .overview-card').evaluateAll((cards) =>
      cards.map((card) => card.dataset.overviewCardId))).toEqual(expected);
    expect(await page.evaluate(() => window.criticalFindCardCalls)).toBeLessThanOrEqual(1);
    await expect(page.locator('#overviewCompletionCount')).toHaveText('0 of 50 tickets finished');
    await expect(page.getByRole('button', { name: 'Doing: 50 tickets' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'No one yet: 50 open tickets' })).toBeVisible();
  });

  test('does not rebuild detailed history while filtering tickets after visiting analytics', async ({ page }) => {
    await openBoard(page);
    await page.locator('#boardAnalyticsButton').click();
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
    await page.locator('#boardAnalyticsButton').click();
    expect(await page.evaluate(() => window.analyticsBuilds)).toBe(1);
  });

  test('renders headline metrics from the fixture history', async ({ page }) => {
    await openBoard(page);
    await page.locator('#boardAnalyticsButton').click();
    await detailedReports(page);

    await expect(page.locator('#analyticsView')).toBeVisible();
    await expect(page.locator('#analyticsDefinitions')).toContainText('Etc/UTC');
    await expect(page.locator('#metricActive')).not.toBeEmpty();
    await expect(page.locator('#metricBlocked')).not.toBeEmpty();
    await expect(page.locator('#statusChart')).not.toBeEmpty();
    await expect(page.locator('#statusChart')).not.toContainText('Done');
    await expect(page.locator('#statusTotal')).toHaveText('5 open tickets');
    await expect(page.locator('#priorityChart')).not.toBeEmpty();
    await expect(page.locator('#throughputChart')).not.toBeEmpty();
    await expect(page.locator('#completedWorkTotal')).not.toBeEmpty();
    await expect(page.getByRole('button', { name: 'Week', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: 'Day', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Day', exact: true })).toHaveAttribute('aria-pressed', 'true');
  });

  test('respects the selected reporting range', async ({ page }) => {
    await openBoard(page);
    await page.locator('#boardAnalyticsButton').click();
    await detailedReports(page);

    const initial = await page.locator('#analyticsRangeSummary').textContent();
    await page.locator('#analyticsRange').selectOption('7');
    await expect(page.locator('#analyticsRangeSummary')).not.toHaveText(initial ?? '');
  });

  test('includes unsaved lifecycle movements when analytics is reopened', async ({ page }) => {
    await openBoard(page);
    await page.locator('#boardAnalyticsButton').click();
    await detailedReports(page);
    await expect(page.locator('#completedWorkTotal')).toHaveText('1 finished');
    await expect(page.locator('#recentActivity .recent-event')).toHaveCount(3);

    await page.locator('.view-tab[data-view="board"]').click();
    await dragCardTo(page, 'AO-001', 'done');
    await page.locator('#boardAnalyticsButton').click();
    if (await page.locator('#analyticsDetails').isHidden()) await detailedReports(page);

    await expect(page.locator('#completedWorkTotal')).toHaveText('2 finished');
    await expect(page.locator('#recentActivity .recent-event')).toHaveCount(4);
    await expect(page.locator('#recentActivity')).toContainText('AO-001');
  });

  test('narrows analytics with the shared filters', async ({ page }) => {
    await openBoard(page);
    await page.locator('#boardAnalyticsButton').click();
    await detailedReports(page);
    await expect(page.locator('#analyticsHealthSummary')).toContainText('5 open');

    await page.locator('#analyticsArea').selectOption('northstar');

    await expect(page.locator('#analyticsHealthSummary')).toContainText('3 open');
    await expect(page.locator('#analyticsHealthSummary')).toContainText('1 waiting');
  });

  test('drills into separate WIP and completed-work chart data', async ({ page }) => {
    await openBoard(page);
    await page.locator('#boardAnalyticsButton').click();
    await detailedReports(page);
    await page.locator('#analyticsRange').selectOption('custom');
    await page.locator('#analyticsStartDate').fill('2026-03-01');
    await page.locator('#analyticsEndDate').fill('2026-03-10');
    await page.locator('#analyticsEndDate').press('Tab');

    await expect(page.locator('#completedWorkTotal')).toHaveText('1 finished');
    await page.getByRole('button', { name: 'Doing: 1 ticket' }).first().click();
    await expect(page.locator('#analyticsDrilldown')).toContainText('AO-004: Ship assignment history');

    await page.getByRole('button', { name: '5 Mar: 1 finished' }).click();
    await expect(page.locator('#analyticsDrilldown')).toContainText('AO-006: Publish the validation standard');

    await page.locator('#analyticsArea').selectOption('northstar');
    await expect(page.locator('#statusTotal')).toHaveText('3 open tickets');
    await expect(page.locator('#throughputChart')).toContainText('No finished tickets were recorded in this period.');
  });

  test('clears a stale detailed selection after moving its supporting ticket and restores focus', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await openBoard(page);
    await page.locator('#boardAnalyticsButton').click();
    await detailedReports(page);
    await selectDoing(page);
    await page.locator('#analyticsDrilldown [data-analytics-card-id="AO-004"]').click();
    await page.locator('#cardColumn').selectOption('done');
    await page.locator('#cardPanelClose').click();
    await expect(page.locator('#cardDialog')).toBeHidden();
    await expect(page.locator('#statusTotal')).toHaveText('4 open tickets');
    await expect(page.locator('#analyticsDrilldown')).toHaveText(drilldownPlaceholder);
    await expect(page.locator('#analyticsDrilldown [data-analytics-card-id="AO-004"]')).toHaveCount(0);
    await expect(page.locator('#analyticsDrilldownTitle')).toBeFocused();
    expect(errors).toEqual([]);
  });

  test('clears a stale detailed selection after changing the supporting ticket priority', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await openBoard(page);
    await page.locator('#boardAnalyticsButton').click();
    await detailedReports(page);
    await page.locator('#priorityChart .analytics-bar-row').filter({ hasText: 'P1' }).click();
    await expect(page.locator('#analyticsDrilldown [data-analytics-card-id="AO-004"]')).toBeVisible();
    await page.locator('#analyticsDrilldown [data-analytics-card-id="AO-004"]').click();
    await page.locator('#cardPriority').selectOption('P2');
    await page.locator('#cardPanelClose').click();
    await expect(page.locator('#analyticsDrilldown')).toHaveText(drilldownPlaceholder);
    await expect(page.locator('#analyticsDrilldown [data-analytics-card-id="AO-004"]')).toHaveCount(0);
    await expect(page.locator('#analyticsDrilldownTitle')).toBeFocused();
    expect(errors).toEqual([]);
  });

  test('clears a detailed selection when a filter excludes its supporting tickets', async ({ page }) => {
    await openBoard(page);
    await page.locator('#boardAnalyticsButton').click();
    await detailedReports(page);
    await selectDoing(page);
    await page.locator('#analyticsArea').focus();
    await page.locator('#analyticsArea').selectOption('northstar');
    await expect(page.locator('#statusTotal')).toHaveText('3 open tickets');
    await expect(page.locator('#analyticsDrilldown')).toHaveText(drilldownPlaceholder);
    await expect(page.locator('#analyticsDrilldown [data-analytics-card-id="AO-004"]')).toHaveCount(0);
    await expect(page.locator('#analyticsArea')).toBeFocused();
  });

  test('clears a detailed selection and restores focus after an external board refresh', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await openBoard(page);
    await page.locator('#boardAnalyticsButton').click();
    await detailedReports(page);
    await selectDoing(page);
    await page.locator('#analyticsDrilldown [data-analytics-card-id="AO-004"]').focus();
    await page.evaluate(() => {
      const harness = window.ledgerboardHarness;
      harness.externalWrite({
        boardSource: harness.boardSource().replace('Ship assignment history', 'External replacement'),
      });
    });
    await expect(page.locator('#analyticsDrilldown')).toHaveText(drilldownPlaceholder);
    await expect(page.locator('#analyticsDrilldownTitle')).toBeFocused();
    await selectDoing(page);
    await expect(page.locator('#analyticsDrilldown')).toContainText('External replacement');
    expect(errors).toEqual([]);
  });

  test('deletes the last detailed drilldown ticket without a page error and focuses the heading', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await openBoard(page);
    await page.locator('#boardAnalyticsButton').click();
    await detailedReports(page);
    await selectDoing(page);
    await page.locator('#analyticsDrilldown [data-analytics-card-id="AO-004"]').click();
    await page.locator('#cardPanelMore').click();
    await page.locator('#deleteCardButton').click();
    await expect(page.locator('#deleteConfirmationDialog')).toBeVisible();
    await page.locator('#confirmDeleteCardButton').click();
    await expect(page.locator('#cardDialog')).toBeHidden();
    await expect(page.locator('#statusTotal')).toHaveText('4 open tickets');
    expect(errors).toEqual([]);
    await expect(page.locator('#analyticsDrilldown')).toHaveText(drilldownPlaceholder);
    await expect(page.locator('#analyticsDrilldownTitle')).toBeFocused();
  });

  test('clears a detailed selection across same-name browser projects and drafts', async ({ page }) => {
    await openBoard(page);
    await page.locator('#boardAnalyticsButton').click();
    await detailedReports(page);
    await selectDoing(page);
    await page.evaluate(() => {
      const harness = window.ledgerboardHarness;
      window.dispatchEvent(new MessageEvent('message', { data: { type: 'load', bundle: {
        rootName: 'harness',
        storageMode: 'draft',
        project: { id: 'first', name: 'harness', kind: 'board', persistent: true },
        boardSource: harness.boardSource().replace('Ship assignment history', 'Imported replacement'),
        configSource: harness.configSource(),
        historySource: harness.historySource(),
      } } }));
    });
    if (await page.locator('#analyticsDetails').isHidden()) await detailedReports(page);
    await expect(page.locator('#analyticsDrilldown')).toHaveText(drilldownPlaceholder);
    await expect(page.locator('#analyticsDrilldown [data-analytics-card-id="AO-004"]')).toHaveCount(0);
    await selectDoing(page);
    await expect(page.locator('#analyticsDrilldown')).toContainText('Imported replacement');

    await page.evaluate(() => {
      const harness = window.ledgerboardHarness;
      window.dispatchEvent(new MessageEvent('message', { data: { type: 'load', bundle: {
        rootName: 'harness',
        storageMode: 'draft',
        project: { id: 'second', name: 'harness', kind: 'board', persistent: true },
        boardSource: harness.boardSource().replace('Ship assignment history', 'Second imported replacement'),
        configSource: harness.configSource(),
        historySource: harness.historySource(),
      } } }));
    });
    if (await page.locator('#analyticsDetails').isHidden()) await detailedReports(page);
    await expect(page.locator('#analyticsDrilldown')).toHaveText(drilldownPlaceholder);
    await selectDoing(page);
    await expect(page.locator('#analyticsDrilldown')).toContainText('Second imported replacement');

    await page.evaluate(() => {
      const harness = window.ledgerboardHarness;
      window.dispatchEvent(new MessageEvent('message', { data: { type: 'load', bundle: {
        rootName: 'harness',
        storageMode: 'draft',
        boardSource: harness.boardSource().replace('Ship assignment history', 'Draft replacement'),
        configSource: harness.configSource(),
        historySource: harness.historySource(),
      } } }));
    });
    if (await page.locator('#boardView').isVisible()) await page.locator('#boardAnalyticsButton').click();
    if (await page.locator('#analyticsDetails').isHidden()) await detailedReports(page);
    await expect(page.locator('#analyticsDrilldown')).toHaveText(drilldownPlaceholder);
    await expect(page.locator('#analyticsDrilldown [data-analytics-card-id="AO-004"]')).toHaveCount(0);
    await selectDoing(page);
    await expect(page.locator('#analyticsDrilldown')).toContainText('Draft replacement');
  });

  test('handles a board with no history without erroring', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));

    await openBoard(page, { scenario: 'empty' });
    await page.locator('#boardAnalyticsButton').click();
    await detailedReports(page);

    await expect(page.locator('#analyticsView')).toBeVisible();
    await expect(page.locator('#recentActivity .recent-event')).toHaveCount(0);
    await expect(page.locator('#statusChart')).toContainText('No open tickets match these filters.');
    await expect(page.locator('#throughputChart')).toContainText('No finished tickets were recorded in this period.');
    expect(errors).toEqual([]);
  });

  test('exports the current analytics selection', async ({ page }) => {
    await openBoard(page);
    await page.locator('#boardAnalyticsButton').click();
    await detailedReports(page);
    await selectDoing(page);

    const download = page.waitForEvent('download');
    await page.locator('#analyticsMoreButton').click();
    await page.locator('#analyticsExport').click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(/\.(csv|json|md)$/);
    const exported = JSON.parse(await readFile(await file.path(), 'utf8'));
    expect(exported.distribution.labels).toHaveProperty('northstar');
    expect(exported.distribution.entities).toEqual(exported.distribution.labels);
    await expect(page.locator('#analyticsDrilldown [data-analytics-card-id="AO-004"]')).toBeVisible();
    await page.locator('.view-tab[data-view="board"]').click();
    await page.locator('#boardAnalyticsButton').click();
    await expect(page.locator('#analyticsDrilldown [data-analytics-card-id="AO-004"]')).toBeVisible();
  });
});
