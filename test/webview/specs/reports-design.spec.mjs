import { expect, test } from '@playwright/test';
import { openBoard, setHarnessTheme } from './helpers.mjs';

async function reports(page) {
  await page.clock.setFixedTime(new Date('2026-03-10T12:00:00.000Z'));
  await openBoard(page);
  await page.locator('#boardAnalyticsButton').click();
  await page.locator('#analyticsDetailedToggle').click();
}

async function columnPaints(page) {
  return page.evaluate(() => {
    const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    const rgb = (color) => {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
    };
    const luminance = (color) => {
      const [r, g, b] = rgb(color).map((channel) => {
        const value = channel / 255;
        return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const tokens = ['--status-slate', '--status-review', '--success'];
    const probes = tokens.map((token) => {
      const probe = document.createElement('span');
      probe.style.color = `var(${token})`;
      document.body.append(probe);
      return probe;
    });
    const resolved = Object.fromEntries(tokens.map((token, index) => [token, rgb(getComputedStyle(probes[index]).color)]));
    probes.forEach((probe) => probe.remove());
    return [...document.querySelectorAll('.kanban-column .column-status')].map((icon) => {
      const column = icon.closest('.kanban-column');
      const foreground = getComputedStyle(icon).color;
      const background = getComputedStyle(column).backgroundColor;
      const [light, dark] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
      return { id: column.dataset.column, foreground: rgb(foreground), ratio: (light + 0.05) / (dark + 0.05), tokens: resolved };
    });
  });
}

test('reports opens at its heading and shows tickets in a right-hand panel', async ({ page }) => {
  await reports(page);
  const title = page.locator('#analyticsTitle');
  await expect(title).toBeFocused();
  await expect(title).toHaveCSS('outline-style', 'none');
  await expect(title).not.toContainText('Detailed reports');
  await expect(page.getByRole('button', { name: 'Overview', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reports', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Tickets', exact: true })).toBeVisible();
  await expect(page.locator('.metric-grid')).toHaveAttribute('aria-label', 'Key numbers');
  await expect(page.locator('#analyticsDrilldownPanel')).toBeHidden();
  await expect(page.locator('#analyticsDetails')).not.toContainText(/\b(Unavailable|WIP|P85|drill-down|ledger|aggregates|assignee)\b/i);
  const open = page.locator('#analyticsTitle button').first();
  await open.click();
  await expect(page.locator('#analyticsDrilldownPanel')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(open).toBeFocused();
  await page.locator('#metricBlocked').click();
  const panel = page.locator('#analyticsDrilldownPanel');
  await expect(panel).toBeVisible();
  await expect(page.locator('#analyticsDrilldownTitle')).toHaveText('1 waiting');
  await expect(page.locator('#analyticsDrilldownTitle')).toHaveCSS('outline-style', 'none');
  await expect(panel.locator('[data-analytics-card-id]')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await expect(page.locator('#metricBlocked')).toBeFocused();
  await page.locator('#metricBlocked').click();
  await panel.locator('[data-analytics-card-id]').click();
  await expect(page.locator('#cardDialog')).toBeVisible();
  await page.locator('#cardPanelClose').click();
  await expect(panel.locator('[data-analytics-card-id]')).toBeFocused();
});

test('reports keeps filters quiet, shows a custom period and moves rare actions into More', async ({ page }) => {
  await reports(page);
  await expect(page.locator('#analyticsArea')).toBeVisible();
  await expect(page.locator('#analyticsClear')).toBeHidden();
  await page.locator('#analyticsArea').selectOption('northstar');
  await expect(page.locator('#analyticsArea')).toHaveAccessibleName('Label');
  await expect(page.locator('#analyticsArea').locator('..')).toHaveAttribute('data-set', 'true');
  await expect(page.locator('#analyticsClear')).toBeVisible();
  await page.locator('#analyticsClear').click();
  await expect(page.locator('#analyticsArea')).toHaveValue('');
  await page.locator('#analyticsMoreButton').click();
  await expect(page.getByRole('menuitem', { name: 'Remember these filters' })).toHaveCount(0);
  await expect(page.getByRole('menuitem', { name: 'Use the remembered filters' })).toHaveCount(0);
  await expect(page.getByRole('menuitem', { name: 'Download the numbers' })).toBeVisible();
  await expect(page.getByRole('menuitemcheckbox', { name: "Show people's names" })).toHaveAttribute('aria-checked', 'true');
  await expect(page.locator('#workload')).toContainText('Alex Smith');
  await page.getByRole('menuitemcheckbox', { name: "Show people's names" }).click();
  await expect(page.getByRole('menuitemcheckbox', { name: "Show people's names" })).toHaveAttribute('aria-checked', 'false');
  await expect(page.locator('#workload')).not.toContainText('Alex Smith');
  await expect(page.locator('#analyticsAssignee')).not.toContainText('Alex Smith');
  await page.keyboard.press('Escape');
  await page.locator('#analyticsRange').selectOption('custom');
  await expect(page.locator('#analyticsCustomRange')).toBeVisible();
});

test('reports uses a first-known-day chart and exposes the same data as a table', async ({ page }) => {
  await reports(page);
  await page.locator('#analyticsRange').selectOption('custom');
  await page.locator('#analyticsStartDate').fill('2026-03-01');
  await page.locator('#analyticsEndDate').fill('2026-03-03');
  await expect(page.getByRole('heading', { name: 'How the board filled up' })).toBeVisible();
  const chart = page.locator('#cumulativeFlow .reports-flow');
  await expect(chart).toBeVisible();
  await expect(chart.locator('.reports-flow-day')).toHaveCount(3);
  await expect(chart.locator('button')).toHaveCount(3);
  await page.getByRole('button', { name: 'Show as a table' }).click();
  await expect(page.locator('#cumulativeFlow table')).toBeVisible();
  await expect(page.locator('#cumulativeFlow table')).toContainText('Doing');
});

test('each chart has one tab stop and arrows visit only bars with tickets', async ({ page }) => {
  await reports(page);
  await page.locator('#analyticsRange').selectOption('custom');
  await page.locator('#analyticsStartDate').fill('2026-03-01');
  await page.locator('#analyticsEndDate').fill('2026-03-10');
  const finished = page.locator('#throughputChart .reports-bars');
  await expect(finished).toHaveAttribute('tabindex', '0');
  await expect(finished.locator('button')).toHaveCount(1);
  await expect(finished.locator('button')).toHaveAttribute('tabindex', '-1');
  await expect(finished.locator('[data-value="0"]')).toHaveCount(9);
  await expect(finished.locator('[data-value="0"][aria-hidden="true"]')).toHaveCount(9);
  await finished.focus();
  await page.keyboard.press('ArrowRight');
  await expect(finished.locator('button')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('#analyticsDrilldownPanel')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(finished.locator('button')).toBeFocused();
  const status = page.locator('#statusChart');
  await expect(status).toHaveAttribute('tabindex', '0');
  await expect(status.locator('.status-segment[tabindex="0"]')).toHaveCount(0);
  await expect(status.locator('.status-legend-item[tabindex="0"]')).toHaveCount(0);
  await status.focus();
  await page.keyboard.press('ArrowRight');
  await expect(status.locator('.status-segment').first()).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(status.locator('.status-segment').nth(1)).toBeFocused();
});

test('flow arrows move between days and between its columns', async ({ page }) => {
  await reports(page);
  await page.evaluate(() => {
    const harness = window.ledgerboardHarness;
    const events = [
      { at: '2026-03-02T08:00:00.000Z', card: 'AO-001', event: 'created', to: 'inbox', area: 'northstar', title: 'Confirm research themes', priority: 'P2' },
      { at: '2026-03-02T09:00:00.000Z', card: 'AO-002', event: 'created', to: 'next', area: 'ledgerboard', title: 'Define reporting signal', priority: 'P3' },
    ];
    harness.externalWrite({ historySource: window.LedgerBoardModel.appendHistory(harness.historySource(), events) });
  });
  await page.locator('#analyticsRange').selectOption('custom');
  await page.locator('#analyticsStartDate').fill('2026-03-01');
  await page.locator('#analyticsEndDate').fill('2026-03-03');
  const chart = page.locator('#cumulativeFlow .reports-flow');
  await expect(chart).toHaveAttribute('tabindex', '0');
  const day = chart.locator('[data-date="2026-03-02"]');
  await expect(day.locator('button')).toHaveCount(2);
  await chart.focus();
  await page.keyboard.press('ArrowRight');
  await expect(chart.locator('[data-date="2026-03-01"] button')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(day.locator('[data-column="inbox"]')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(day.locator('[data-column="next"]')).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(day.locator('[data-column="inbox"]')).toBeFocused();
});

test('finished tickets can be grouped by week or month and invalid periods explain the problem', async ({ page }) => {
  await reports(page);
  await page.locator('#analyticsRange').selectOption('custom');
  await page.locator('#analyticsStartDate').fill('2026-03-01');
  await page.locator('#analyticsEndDate').fill('2026-03-10');
  await page.getByRole('button', { name: 'Week', exact: true }).click();
  await expect(page.locator('#throughputChart .activity-bar')).toHaveCount(3);
  await page.getByRole('button', { name: 'Month', exact: true }).click();
  await expect(page.locator('#throughputChart .activity-bar')).toHaveCount(1);
  await expect(page.locator('#throughputChart .activity-bar')).toHaveAttribute('data-date', '2026-03');
  await expect(page.locator('#throughputChart .activity-bar')).toHaveAccessibleName('Mar 2026: 1 finished');
  await page.locator('#analyticsStartDate').fill('2026-03-11');
  await page.locator('#analyticsStartDate').press('Tab');
  await expect(page.locator('#toastRegion')).toContainText('The end date must be on or after the start date.');
  await expect(page.locator('#analyticsEndDate')).toHaveJSProperty('validationMessage', 'The end date must be on or after the start date.');
  await page.locator('#analyticsEndDate').fill('2026-03-12');
  await expect(page.locator('#analyticsEndDate')).toHaveJSProperty('validationMessage', '');
  await expect(page.locator('#throughputChart')).toContainText('No finished tickets were recorded in this period.');
});

test('reports fits a phone and puts all filters behind one button', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await reports(page);
  await expect(page.getByRole('button', { name: 'Filters', exact: true })).toBeVisible();
  await expect(page.locator('#analyticsArea')).toBeHidden();
  await expect(page.locator('#analyticsTitle button').nth(0)).toHaveText('5 tickets are open,');
  await expect(page.locator('#analyticsTitle button').nth(1)).toHaveText('1 of them waiting.');
  await page.getByRole('button', { name: 'Filters', exact: true }).click();
  await expect(page.locator('#analyticsArea')).toBeVisible();
  await expect(page.locator('#analyticsFiltersToggle')).toBeFocused();
  await expect(page.locator('#analyticsFiltersToggle')).toHaveAttribute('data-set', 'false');
  await page.locator('#analyticsArea').selectOption('northstar');
  await expect(page.locator('#analyticsFiltersToggle')).toHaveAttribute('data-set', 'true');
  await expect(page.getByRole('button', { name: 'Filters (1)', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#analyticsArea')).toBeHidden();
  await expect(page.locator('#analyticsFiltersToggle')).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});

test('the forecast stays readable and on one line on a phone', async ({ page }) => {
  await reports(page);
  await page.clock.setFixedTime(new Date('2026-12-25T12:00:00.000Z'));
  await page.evaluate(() => {
    const harness = window.ledgerboardHarness;
    const model = window.LedgerBoardModel;
    const board = model.parseBoard(harness.boardSource());
    const inbox = board.columns.find((column) => column.id === 'inbox');
    for (let index = 0; index < 26; index++) {
      inbox.cards.push(model.createCard(board, { title: `Forecast ticket ${index + 1}`, priority: 'P2', area: 'northstar', columnId: 'inbox' }));
    }
    const events = model.createBaselineEvents(board, '2026-11-01T08:00:00.000Z');
    for (const day of ['01', '08', '15', '16', '22', '23']) {
      const base = { card: 'AO-006', event: 'moved', area: 'ledgerboard', title: 'Publish the validation standard', priority: 'P2' };
      events.push({ ...base, at: `2026-12-${day}T08:00:00.000Z`, from: 'done', to: 'doing' });
      events.push({ ...base, at: `2026-12-${day}T09:00:00.000Z`, from: 'doing', to: 'done' });
    }
    harness.externalWrite({ boardSource: model.serializeBoard(board), historySource: model.appendHistory('# Kanban History\n\n## Events\n', events) });
  });
  await page.locator('#analyticsRange').selectOption('7');
  await page.locator('#analyticsRange').selectOption('30');
  await expect(page.locator('#metricForecast strong')).toHaveText('Apr to Jul 2027');
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    const bounds = await page.locator('#metricForecast').evaluate((tile) => {
      const value = tile.querySelector('strong');
      const range = document.createRange();
      range.selectNodeContents(value);
      const style = getComputedStyle(tile);
      return {
        size: parseFloat(getComputedStyle(value).fontSize),
        text: range.getBoundingClientRect().width,
        available: tile.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
      };
    });
    expect(bounds.size).toBeGreaterThanOrEqual(width === 320 ? 17 : 19);
    expect(bounds.text).toBeLessThanOrEqual(bounds.available);
  }
});

test('dark report label chips use the same colours and contrast as board cards', async ({ page }) => {
  await setHarnessTheme(page, 'dark');
  await reports(page);
  for (const [id, label] of [['AO-001', 'Northstar launch'], ['AO-002', 'LedgerBoard']]) {
    const paint = (selector) => page.locator(selector).evaluate((chip) => {
      const style = getComputedStyle(chip);
      return { color: style.color, background: style.backgroundColor, mix: style.getPropertyValue('--entity-mix').trim() };
    });
    const board = await paint(`[data-card-id="${id}"] .card-entity`);
    const report = await paint(`#entityChart .analytics-bar-row:has-text("${label}") .card-entity`);
    expect(report).toEqual(board);
  }
});

test('quick guide explains ticket diagrams and stays on a person’s board', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openBoard(page);
  await page.locator('#boardActionsToggle').click();
  await page.locator('#projectGuideButton').click();
  const guide = page.locator('#startGuidePane');
  await expect(guide.getByRole('heading', { name: 'Quick guide' })).toBeFocused();
  await expect(guide.getByRole('heading', { name: 'Quick guide' })).toHaveCSS('outline-style', 'none');
  await expect(guide).toContainText('Put the diagram on the ticket');
  await expect(guide).toContainText('Draw a new one');
  await expect(guide).toContainText('Choose a diagram');
  await expect(guide).toContainText('Link diagrams');
  await expect(guide).toContainText('Alt');
  await expect(guide).toContainText('Everything is saved in the workspace folder.');
  await expect(guide).not.toContainText(/folder permission|assignee|status|completed/i);
  await expect(page.locator('#startGuideSampleButton')).toBeHidden();
  await expect(guide.getByRole('link', { name: 'Guides on GitHub' })).toBeVisible();
  await expect(guide.getByRole('link', { name: 'Privacy' })).toHaveAttribute('href', 'https://github.com/LedgerBoardApp/ledgerboard/blob/main/docs/web-privacy.md');
  await expect(guide.getByRole('link', { name: 'Report a problem' })).toHaveAttribute('href', 'https://github.com/LedgerBoardApp/ledgerboard/issues/new/choose');
  for (const name of ['Privacy', 'Report a problem']) {
    await expect(guide.getByRole('link', { name })).toHaveAttribute('target', '_blank');
    await expect(guide.getByRole('link', { name })).toHaveAttribute('rel', 'noopener noreferrer');
  }
  await expect(guide.getByRole('button', { name: 'About' })).toBeVisible();
  await expect(guide.getByRole('heading', { name: 'Plan', exact: true })).toBeVisible();
  await expect(guide.getByRole('heading', { name: 'Draw', exact: true })).toBeVisible();
  await expect(guide.getByRole('heading', { name: 'Keys', exact: true })).toBeVisible();
  await expect(guide.locator('.start-guide-keys dl > div')).toHaveCount(8);
  expect(await page.locator('#startGuideDialog').evaluate((dialog) => dialog.getBoundingClientRect().width)).toBe(760);
  expect(await guide.locator('.start-guide-parts').evaluate((parts) => getComputedStyle(parts).gridTemplateColumns.split(' ').length)).toBe(2);
  await expect(guide.locator('.start-guide-footer')).toBeInViewport();
  const keys = await guide.locator('.start-guide-keys dl > div').last().evaluate((row) => ({
    bottom: row.getBoundingClientRect().bottom,
    contentBottom: row.closest('.start-guide-content').getBoundingClientRect().bottom,
  }));
  expect(keys.bottom).toBeLessThan(keys.contentBottom - 2);
});

test('the early guide puts focus on its heading', async ({ page }) => {
  await page.goto('/?standalone');
  await page.evaluate(() => window.LedgerBoardEntry.guide('guide'));
  await expect(page.locator('#startGuideTitle')).toBeFocused();
  await expect(page.locator('#startGuideTitle')).toHaveCSS('outline-style', 'none');
});

test('the quick guide uses Mac modifier symbols without loading Studio', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { configurable: true, get: () => 'MacIntel' }));
  await openBoard(page);
  await page.locator('#boardActionsToggle').click();
  await page.locator('#projectGuideButton').click();
  const guide = page.locator('#startGuidePane');
  await expect(guide.locator('.guide-plan-desktop kbd')).toHaveText('⌥');
  await expect(guide.locator('.start-guide-keys dl > div').nth(5).locator('kbd').first()).toHaveText('⌥');
  await expect(guide.locator('.start-guide-keys dl > div').nth(6).locator('kbd').first()).toHaveText('⌥');
  await expect(guide.locator('.start-guide-keys dl > div').nth(7).locator('kbd').first()).toHaveText('⌘');
  expect(await page.evaluate(() => typeof window.LedgerBoardDiagramEditor)).toBe('undefined');
  await page.goto('/?standalone=1');
  await page.locator('#landingGuideButton').click();
  await expect(guide.locator('.guide-plan-desktop kbd')).toHaveText('⌥');
  await expect(guide.locator('.start-guide-keys dl > div').nth(7).locator('kbd').first()).toHaveText('⌘');
});

test.describe('guide on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test('uses ticket controls rather than Alt and omits the keys without a keyboard', async ({ page }) => {
    await page.goto('/?standalone=1');
    await page.locator('#landingGuideButton').click();
    const guide = page.locator('#startGuidePane');
    await expect(guide).toContainText('Open a ticket to move it to another column.');
    await expect(guide.locator('.start-guide-keys')).toBeHidden();
    await expect(guide.locator('#startGuideSampleButton')).toBeVisible();
    await expect(guide.locator('#startGuideSampleButton')).toBeInViewport();
  });
});

test.describe('local dates', () => {
  test.use({ timezoneId: 'Etc/GMT-13' });

  test('a new website board uses the computer zone and reports agree with its activity', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-12-24T20:30:00.000Z'));
    await page.goto('/?standalone=1');
    await page.locator('#startNewBoardButton').click();
    await expect(page.locator('#boardView')).toBeVisible();
    await page.locator('#addCardButton').click();
    await page.locator('#quickAddComposer textarea').fill('A local-day ticket');
    await page.locator('#quickAddComposer textarea').press('Enter');
    const card = page.locator('.kanban-card').filter({ hasText: 'A local-day ticket' });
    await card.click();
    await page.locator('#cardColumn').selectOption('done');
    await page.locator('#cardPanelClose').click();
    await page.locator('#boardAnalyticsButton').click();
    await page.locator('#analyticsDetailedToggle').click();
    await expect(page.locator('#analyticsRangeSummary')).toContainText('25 Dec 2026');
    await expect(page.locator('#recentActivity')).toContainText('today 09:30');
    await page.getByRole('button', { name: 'Day', exact: true }).click();
    const row = page.locator('#throughputChart .activity-bar[data-date="2026-12-25"]');
    await expect(row).toHaveCount(1);
    await expect(row).toHaveAttribute('data-value', '1');
    await expect(page.locator('#analyticsDefinitions')).toBeHidden();
    await page.locator('#analyticsDefinitionsButton').click();
    await expect(page.locator('#analyticsDefinitions')).toContainText('Etc/GMT-13');
    await expect(page.locator('#analyticsDefinitions')).toBeVisible();
  });

  test('an existing board keeps its stored zone and activity uses that zone', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-03-06T12:00:00.000Z'));
    await openBoard(page);
    await page.locator('#boardAnalyticsButton').click();
    await page.locator('#analyticsDetailedToggle').click();
    await expect(page.locator('#analyticsRangeSummary')).not.toContainText('Etc/GMT-13');
    await page.locator('#analyticsDefinitionsButton').click();
    await expect(page.locator('#analyticsDefinitions')).toContainText('Etc/UTC');
    await expect(page.locator('#analyticsRangeSummary')).toContainText('6 Mar 2026');
    await expect(page.locator('#recentActivity')).toContainText('yesterday 09:00');
  });

  test('an unusable stored zone falls back to UTC without rewriting the board', async ({ page }) => {
    await reports(page);
    const setZone = (zone) => page.evaluate((value) => {
      const harness = window.ledgerboardHarness;
      const model = window.LedgerBoardModel;
      const config = model.parseConfig(harness.configSource());
      config.workspace.timezone = value;
      const source = model.serializeConfig(harness.configSource(), config);
      harness.externalWrite({ configSource: source });
      return source;
    }, zone);
    await setZone('Etc/GMT-13');
    await expect(page.locator('#analyticsDefinitions')).toContainText('Etc/GMT-13');
    const stored = await setZone('Not/AZone');
    await expect(page.locator('#analyticsDefinitions')).toContainText('Etc/UTC');
    await expect(page.locator('#recentActivity')).toContainText('5 March');
    expect(await page.evaluate(() => window.ledgerboardHarness.configSource())).toBe(stored);
  });
});

test('an event without a label does not interrupt the rest of reports', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-03-10T12:00:00.000Z'));
  await openBoard(page);
  await page.evaluate(() => {
    const harness = window.ledgerboardHarness;
    const model = window.LedgerBoardModel;
    const events = model.parseHistory(harness.historySource()).events;
    const latest = { ...events[events.length - 1], at: '2026-03-09T12:00:00.000Z' };
    delete latest.area;
    harness.externalWrite({ historySource: model.appendHistory(harness.historySource(), [latest]) });
  });
  await page.locator('#boardAnalyticsButton').click();
  await page.locator('#analyticsDetailedToggle').click();
  await expect(page.locator('#recentActivity')).toContainText('yesterday 12:00');
  await expect(page.locator('#recentActivity .recent-event').first()).not.toContainText(/undefined|null/);
  await expect(page.locator('#analyticsWorth')).toBeVisible();
  await expect(page.locator('#forecast')).toBeVisible();
});

test('comparisons need the previous period and repeated finishes open the distinct tickets', async ({ page }) => {
  await reports(page);
  await expect(page.locator('#analyticsTitle')).not.toContainText('more than');
  await page.clock.setFixedTime(new Date('2026-03-30T12:00:00.000Z'));
  await page.evaluate(() => {
    const harness = window.ledgerboardHarness;
    const model = window.LedgerBoardModel;
    const events = [{ at: '2026-01-01T08:00:00.000Z', card: 'AO-001', event: 'baseline', to: 'inbox', area: 'northstar', title: 'Confirm research themes', priority: 'P2' }];
    for (const day of ['08', '15', '22', '29']) {
      const base = { card: 'AO-006', event: 'moved', area: 'ledgerboard', title: 'Publish the validation standard', priority: 'P2' };
      events.push({ ...base, at: `2026-03-${day}T08:00:00.000Z`, from: 'done', to: 'doing' });
      events.push({ ...base, at: `2026-03-${day}T09:00:00.000Z`, from: 'doing', to: 'done' });
    }
    harness.externalWrite({ historySource: model.appendHistory(harness.historySource(), events) });
  });
  await page.locator('#analyticsRange').selectOption('7');
  await page.locator('#analyticsRange').selectOption('30');
  await expect(page.locator('#analyticsTitle')).toContainText('5 more than in the 30 days before');
  await expect(page.locator('#analyticsTitle button')).toHaveCount(3);
  const headlineLines = await page.locator('#analyticsTitle').evaluate((heading) => (
    heading.getBoundingClientRect().height / parseFloat(getComputedStyle(heading).lineHeight)
  ));
  expect(Math.round(headlineLines)).toBe(2);
  await expect(page.locator('#metricForecast strong')).toHaveText('May to Jul');
  await expect(page.locator('#metricForecast small')).toHaveText('5 to 17 weeks at the present pace');
  await expect(page.locator('#analyticsForecastDate')).toHaveValue('2026-04-30');
  await expect(page.locator('#analyticsForecastLabel')).toHaveText('by 30 April');
  await expect(page.locator('#forecast')).toContainText('About 4 of the 5 open tickets, if work goes on as in the last 4 weeks.');
  await page.locator('#analyticsForecastDate').fill('2026-05-31');
  await expect(page.locator('#analyticsForecastLabel')).toHaveText('by 31 May');
  await page.locator('#metricCompletedRange').click();
  await expect(page.locator('#analyticsDrilldownTitle')).toHaveText('1 ticket, finished 5 times');
  await expect(page.locator('#analyticsDrilldown [data-analytics-card-id]')).toHaveCount(1);
});

test('nothing finished is said plainly and only compares when the previous period had finishes', async ({ page }) => {
  await reports(page);
  await page.evaluate(() => {
    const harness = window.ledgerboardHarness;
    const model = window.LedgerBoardModel;
    const baseline = [{ at: '2025-12-01T08:00:00.000Z', card: 'AO-001', event: 'moved', from: 'inbox', to: 'doing', area: 'northstar', title: 'Confirm research themes', priority: 'P2' }];
    harness.externalWrite({ historySource: model.appendHistory('# Kanban History\n\n## Events\n', baseline) });
  });
  await expect(page.locator('#analyticsTitle')).toContainText('None were finished in the last 30 days.');
  await expect(page.locator('#analyticsTitle')).not.toContainText('30 days before');
  await page.evaluate(() => {
    const harness = window.ledgerboardHarness;
    const model = window.LedgerBoardModel;
    const events = ['AO-001', 'AO-002', 'AO-003', 'AO-004'].map((card, index) => ({
      at: `2026-01-${21 + index}T08:00:00.000Z`, card, event: 'moved', from: 'doing', to: 'done', area: 'northstar', title: `Ticket ${index + 1}`, priority: 'P2',
    }));
    harness.externalWrite({ historySource: model.appendHistory(harness.historySource(), events) });
  });
  await expect(page.locator('#analyticsTitle')).toContainText('None were finished in the last 30 days, 4 in the 30 days before.');
});

test('reports rounds usual and nearly-always time but counts ages in whole days', async ({ page }) => {
  await reports(page);
  await page.evaluate(() => {
    const harness = window.ledgerboardHarness;
    const model = window.LedgerBoardModel;
    const existing = model.parseHistory(harness.historySource()).events;
    const finished = existing.find((event) => event.card === 'AO-006');
    const events = existing.filter((event) => event !== finished);
    events.push({ ...finished, from: 'doing' });
    events.push({ ...finished, at: '2026-03-02T11:24:00.000Z', from: 'inbox', to: 'doing' });
    for (const [card, title] of [['AO-001', 'Confirm research themes'], ['AO-002', 'Define reporting signal']]) {
      events.push({ at: '2026-02-27T16:48:00.000Z', card, event: 'created', to: 'inbox', area: 'northstar', title, priority: 'P2' });
    }
    harness.externalWrite({ historySource: model.appendHistory('# Kanban History\n\n## Events\n', events) });
  });
  await expect(page.locator('#metricCycle strong')).toHaveText('3 days');
  const inbox = page.locator('#timeInStatus tr').filter({ hasText: 'Inbox' });
  await expect(inbox.locator('td').nth(1)).toHaveText('11 days');
  await expect(inbox.locator('td').nth(2)).toHaveText('11 days');
  await expect(page.locator('#agingWork')).toContainText('10 days in Inbox');
});

test('the flow includes gaps inside its box and activity puts movement and time together', async ({ page }) => {
  await reports(page);
  await page.evaluate(() => {
    const harness = window.ledgerboardHarness;
    const model = window.LedgerBoardModel;
    const board = model.parseBoard(harness.boardSource());
    const baseline = model.createBaselineEvents(board, '2026-03-01T09:00:00.000Z');
    harness.externalWrite({ historySource: model.appendHistory(harness.historySource(), baseline) });
  });
  const chart = page.locator('#cumulativeFlow .reports-flow');
  const day = chart.locator('[data-date="2026-03-10"]');
  await expect(day.locator('button')).toHaveCount(5);
  const bounds = await day.evaluate((node) => ({
    top: node.getBoundingClientRect().top,
    bottom: node.getBoundingClientRect().bottom,
    segmentTop: node.firstElementChild.getBoundingClientRect().top,
    segmentBottom: node.lastElementChild.getBoundingClientRect().bottom,
  }));
  expect(bounds.segmentTop).toBeGreaterThanOrEqual(bounds.top);
  expect(bounds.segmentBottom).toBeLessThanOrEqual(bounds.bottom);
  await expect(day.locator('button').first()).toHaveAttribute('data-column', 'inbox');
  await expect(day.locator('button').last()).toHaveAttribute('data-column', 'done');
  const detail = page.locator('#recentActivity .recent-event').first().locator('.reports-record-detail');
  await expect(detail).toContainText('Review / Blocked to Done, 5 March');
  await expect(detail.locator('time')).toHaveCount(1);
});

test('board symbols keep their former tones and every added column stays legible', async ({ page }) => {
  await openBoard(page);
  const configure = (customFirst) => page.evaluate((first) => {
    const harness = window.ledgerboardHarness;
    const model = window.LedgerBoardModel;
    const config = model.parseConfig(harness.configSource());
    const defaults = config.columns.filter((column) => !column.id.startsWith('extra-'));
    const extras = Array.from({ length: 5 }, (_, index) => ({ id: `extra-${index + 1}`, name: `Extra ${index + 1}` }));
    config.columns = first ? [...extras, ...defaults] : [...defaults, ...extras];
    const board = model.reconfigureColumns(model.parseBoard(harness.boardSource()), config.columns);
    harness.externalWrite({ boardSource: model.serializeBoard(board), configSource: model.serializeConfig(harness.configSource(), config) });
  }, customFirst);
  await configure(false);
  await expect(page.locator('.kanban-column .column-status')).toHaveCount(10);
  const expected = { inbox: '--status-slate', next: '--status-slate', blocked: '--status-review', done: '--success' };
  for (const theme of ['light', 'dark']) {
    const custom = new Set();
    for (const customFirst of [false, true]) {
      await configure(customFirst);
      await expect(page.locator('.kanban-column').first()).toHaveAttribute('data-column', customFirst ? 'extra-1' : 'inbox');
      await page.emulateMedia({ colorScheme: theme });
      await page.evaluate((name) => {
        document.body.classList.remove('vscode-light', 'vscode-dark');
        document.body.classList.add(`vscode-${name}`);
      }, theme);
      const paints = await columnPaints(page);
      for (const paint of paints) {
        expect(paint.ratio, `${theme} ${paint.id}`).toBeGreaterThanOrEqual(3);
        if (expected[paint.id]) expect(paint.foreground, `${theme} ${paint.id}`).toEqual(paint.tokens[expected[paint.id]]);
        else if (paint.id.startsWith('extra-')) custom.add(paint.foreground.join(','));
      }
    }
    expect(custom.size, theme).toBe(10);
  }
  await page.locator('#boardAnalyticsButton').click();
  await page.locator('#analyticsDetailedToggle').click();
  for (const id of ['inbox', 'next', 'blocked', 'done']) {
    const segment = id === 'done'
      ? page.locator('#cumulativeFlow .reports-flow-segment[data-column="done"]').first()
      : page.locator(`#statusChart .status-segment[data-status="${id}"]`);
    const report = await segment.evaluate((node) => getComputedStyle(node).backgroundColor);
    const board = await page.locator(`.kanban-column[data-column="${id}"] .column-status`).evaluate((icon) => getComputedStyle(icon).color);
    expect(report, id).not.toBe(board);
  }
  const inbox = await page.locator('#statusChart .status-segment[data-status="inbox"]').evaluate((node) => getComputedStyle(node).backgroundColor);
  const next = await page.locator('#statusChart .status-segment[data-status="next"]').evaluate((node) => getComputedStyle(node).backgroundColor);
  expect(inbox).not.toBe(next);
});

test('reports show eight labels and people before expanding without an inner scroll', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await reports(page);
  await page.evaluate(() => {
    const harness = window.ledgerboardHarness;
    const model = window.LedgerBoardModel;
    const config = model.parseConfig(harness.configSource());
    const board = model.parseBoard(harness.boardSource());
    config.people[0].name = 'Bartholomew Anderson';
    config.people[1].name = 'Person Number Two';
    config.people.push(...Array.from({ length: 8 }, (_, index) => ({ id: `person-${index + 1}`, name: `Person ${index + 1}`, color: '#7257b5' })));
    config.entities.push(...Array.from({ length: 11 }, (_, index) => ({ id: `label-${index + 1}`, name: `Label ${index + 1}`, color: '#167d74' })));
    const cards = board.columns.flatMap((column) => column.cards);
    cards.forEach((card, index) => {
      card.area = config.entities[index % config.entities.length].id;
      card.detailValues.assignee = config.people[index % config.people.length].id;
    });
    for (let index = 0; index < 14; index++) {
      const card = model.createCard(board, {
        title: `List ticket ${index + 1}`, priority: 'P2', area: config.entities[index].id, columnId: 'inbox',
        detailValues: { assignee: config.people[index % config.people.length].id },
      });
      board.columns[0].cards.push(card);
    }
    harness.externalWrite({ boardSource: model.serializeBoard(board), configSource: model.serializeConfig(harness.configSource(), config) });
  });
  const labels = page.locator('#entityChart');
  const people = page.locator('#workload');
  await expect(labels.locator('.analytics-bar-row')).toHaveCount(8);
  await expect(people.locator('.analytics-bar-row')).toHaveCount(8);
  await expect(page.locator('#entityChartMore')).toHaveText('Show all 14');
  await expect(page.locator('#workloadMore')).toHaveText('Show all 12');
  const name = people.getByText('Bartholomew Anderson', { exact: true });
  expect(await name.evaluate((node) => node.getBoundingClientRect().width)).toBeGreaterThanOrEqual(150);
  for (const chart of [labels, people]) {
    const size = await chart.evaluate((node) => ({ height: node.clientHeight, scroll: node.scrollHeight, overflow: getComputedStyle(node).overflowY }));
    expect(size.scroll).toBeLessThanOrEqual(size.height + 1);
    expect(size.overflow).toBe('visible');
  }
  await page.locator('#entityChartMore').click();
  await expect(labels.locator('.analytics-bar-row')).toHaveCount(14);
  await expect(page.locator('#entityChartMore')).toHaveText('Show fewer');
  await expect(page.locator('#entityChartMore')).toBeFocused();
  await page.locator('#workloadMore').click();
  await expect(people.locator('.analytics-bar-row')).toHaveCount(12);
  await expect(page.locator('#workloadMore')).toHaveText('Show fewer');
  for (const chart of ['#throughputChart .reports-bars', '#cumulativeFlow .reports-flow']) {
    expect(await page.locator(chart).evaluate((node) => node.getBoundingClientRect().height)).toBeGreaterThan(150);
  }
  for (const chart of [labels, people]) {
    expect(await chart.evaluate((node) => node.scrollHeight <= node.clientHeight + 1)).toBe(true);
  }
  await people.focus();
  await page.keyboard.press('End');
  await expect(people.locator('.analytics-bar-row').last()).toBeFocused();
  await page.locator('#entityChartMore').click();
  await expect(labels.locator('.analytics-bar-row')).toHaveCount(8);
  await page.locator('#workloadMore').click();
  await expect(people.locator('.analytics-bar-row')).toHaveCount(8);
  await page.locator('#analyticsArea').selectOption('ledgerboard');
  await expect(page.locator('#entityChartMore')).toBeHidden();
  await expect(page.locator('#workloadMore')).toBeHidden();
});

test('reports stays usable with ten columns, thirty people, forty labels and a thousand tickets', async ({ page }) => {
  await reports(page);
  await page.evaluate(() => {
    const harness = window.ledgerboardHarness;
    const model = window.LedgerBoardModel;
    const config = model.parseConfig(harness.configSource());
    config.columns.push(...Array.from({ length: 5 }, (_, index) => ({ id: `extra-${index + 1}`, name: `Extra ${index + 1}` })));
    config.people.push(...Array.from({ length: 26 }, (_, index) => ({ id: `person-${index + 1}`, name: `Person ${index + 1}`, color: '#7257b5' })));
    config.entities.push(...Array.from({ length: 37 }, (_, index) => ({ id: `label-${index + 1}`, name: `Label ${index + 1}`, color: '#167d74' })));
    config.entities.at(-1).name = 'A very long label that still belongs to a ticket';
    const board = model.reconfigureColumns(model.parseBoard(harness.boardSource()), config.columns);
    for (let index = 0; index < 994; index++) {
      const column = board.columns[index % board.columns.length];
      const card = model.createCard(board, {
        title: `Scale ticket ${index + 1}`, priority: 'P2', area: config.entities[(index + Math.floor(index / 10)) % config.entities.length].id, columnId: column.id,
        detailValues: { assignee: config.people[(index + Math.floor(index / 10)) % config.people.length].id },
      });
      card.checked = column.id === 'done';
      column.cards.push(card);
    }
    harness.externalWrite({
      boardSource: model.serializeBoard(board),
      configSource: model.serializeConfig(harness.configSource(), config),
      historySource: model.appendHistory(harness.historySource(), model.createBaselineEvents(board, '2026-03-01T08:00:00.000Z')),
    });
  });
  await expect(page.locator('#statusChart .status-legend-item')).toHaveCount(9);
  await expect(page.locator('#entityChart .analytics-bar-row')).toHaveCount(8);
  await expect(page.locator('#workload .analytics-bar-row')).toHaveCount(8);
  await page.locator('#entityChartMore').click();
  await expect(page.locator('#entityChart .analytics-bar-row')).toHaveCount(40);
  await page.locator('#workloadMore').click();
  await expect(page.locator('#workload .analytics-bar-row')).toHaveCount(31);
  await expect(page.locator('#analyticsStatus option')).toHaveCount(11);
  await expect(page.locator('#analyticsAssignee option')).toHaveCount(32);
  await expect(page.locator('#analyticsArea option')).toHaveCount(41);
  await expect(page.locator('#metricActive strong')).toHaveText('900');
  await expect(page.locator('#analyticsTitle')).toContainText('900 tickets are open');
  await expect(page.locator('#entityChart .analytics-bar-row').filter({ hasText: 'A very long label that still belongs to a ticket' })).toHaveAttribute('title', 'A very long label that still belongs to a ticket');
  const colors = await page.locator('#statusChart .status-segment').evaluateAll((segments) => segments.map((segment) => getComputedStyle(segment).backgroundColor));
  expect(new Set(colors).size).toBe(9);
  for (const id of ['extra-1', 'extra-5']) {
    const board = await page.locator(`.kanban-column[data-column="${id}"] .column-status`).evaluate((node) => getComputedStyle(node).color);
    await expect(page.locator(`#statusChart .status-segment[data-status="${id}"]`)).toHaveCSS('background-color', board);
  }
  await page.locator('#analyticsStatus').selectOption('extra-5');
  await expect(page.locator('#metricActive strong')).toHaveText('99');
  await expect(page.locator('#statusChart .status-segment')).toHaveCount(1);
  await page.locator('#analyticsArea').selectOption('label-37');
  await expect(page.locator('#analyticsArea')).toHaveAttribute('title', 'A very long label that still belongs to a ticket');
});

test('reports accepts one column and keeps the host themes distinct', async ({ page }) => {
  await openBoard(page, { scenario: 'empty' });
  await page.evaluate(() => {
    const harness = window.ledgerboardHarness;
    const model = window.LedgerBoardModel;
    const config = model.parseConfig(harness.configSource());
    config.columns = [{ id: 'inbox', name: 'Only column' }];
    const board = model.reconfigureColumns(model.parseBoard(harness.boardSource()), config.columns);
    harness.externalWrite({
      boardSource: model.serializeBoard(board),
      configSource: model.serializeConfig(harness.configSource(), config),
    });
  });
  await page.locator('#boardAnalyticsButton').click();
  await page.locator('#analyticsDetailedToggle').click();
  await expect(page.locator('#analyticsStatus option')).toHaveCount(2);
  await expect(page.locator('#analyticsTitle')).toContainText('0 tickets are open');
  await expect(page.locator('#statusChart')).toContainText('No open tickets match these filters.');
  const themes = [];
  for (const theme of ['vscode-light', 'vscode-dark', 'vscode-high-contrast', 'vscode-high-contrast vscode-high-contrast-light']) {
    await page.emulateMedia({ forcedColors: theme.includes('high-contrast') ? 'active' : 'none' });
    const colors = await page.evaluate((name) => {
      document.body.classList.remove('vscode-light', 'vscode-dark', 'vscode-high-contrast', 'vscode-high-contrast-light');
      document.body.classList.add(...name.split(' '));
      const style = getComputedStyle(document.documentElement);
      return [style.getPropertyValue('--c-inbox').trim(), style.getPropertyValue('--c-next').trim()];
    }, theme);
    expect(colors[0]).not.toBe(colors[1]);
    themes.push(colors);
  }
  expect(themes[0]).toEqual(themes[3]);
  expect(themes[1]).toEqual(themes[2]);
  expect(themes[0]).not.toEqual(themes[1]);
});
