import { expect, test } from '@playwright/test';

import { openBoard } from './helpers.mjs';

test('the first board action is ready without mounting hidden Studio or computing analytics', async ({ page }) => {
  await openBoard(page);

  await expect(page.locator('#addCardButton')).toBeEnabled();
  await expect(page.locator('#studioCanvasHost')).not.toHaveClass(/studio-canvas-ready/);
  await expect(page.locator('#studioTabDiagrams')).toHaveCount(0);
  await expect(page.locator('#metricActive strong')).toHaveText('0');
  expect(await page.evaluate(() => typeof window.LedgerBoardStart)).toBe('undefined');
  expect(await page.evaluate(() => window.ledgerboardHarness.posted
    .filter(({ type }) => ['diagramDriveStatus', 'diagramOneDriveStatus', 'diagramTree'].includes(type)))).toEqual([]);

  await page.locator('#addCardButton').click();
  await expect(page.locator('#quickAddComposer')).toHaveAttribute('data-column', 'inbox');
  await expect(page.locator('#cardDialog')).toBeHidden();
  await page.locator('#quickAddComposer').getByRole('button', { name: 'Cancel' }).click();

  await page.locator('#boardAnalyticsButton').click();
  await page.locator('#analyticsDetailedToggle').click();
  await expect(page.locator('#metricActive strong')).toHaveText('5');
  await expect(page.locator('#statusChart')).not.toBeEmpty();
  await page.locator('.view-tab[data-view="diagrams"]').click();
  await expect(page.locator('#studioCanvasHost')).toHaveClass(/studio-canvas-ready/);
  await expect(page.locator('#studioTabDiagrams')).toHaveCount(1);
  await expect(page.locator('#studioTabDiagrams')).toBeHidden();
  await expect(page.locator('#studioHome')).toBeVisible();
  await page.locator('#studioHome').getByRole('button', { name: 'Folders', exact: true }).click();
  await expect(page.locator('#studioTabDiagrams')).toBeVisible();
  expect(await page.evaluate(() => window.ledgerboardHarness.posted
    .filter(({ type }) => type === 'diagramTree').length)).toBe(1);
  await page.locator('.view-tab[data-view="board"]').click();
  await page.locator('#addCardButton').click();
  await expect(page.locator('#quickAddComposer')).toBeVisible();
});

test('the first ticket action uses board data changed while the initial host load is held', async ({ page }) => {
  await page.addInitScript(() => { window.ledgerboardHoldInitialLoad = true; });
  await page.goto('/');
  await expect.poll(() => page.evaluate(() => Boolean(window.ledgerboardHarness?.lastPosted('ready')))).toBe(true);
  await expect(page.locator('#addCardButton')).toBeDisabled();
  await expect(page.locator('#entryWaiting')).toBeVisible();
  await expect(page.locator('#welcomePanel')).toBeHidden();
  await expect(page.locator('#startHome')).toBeHidden();
  await page.evaluate(() => window.ledgerboardHarness.openNewCard());
  await expect(page.locator('#quickAddComposer')).toBeHidden();

  await page.evaluate(() => {
    const harness = window.ledgerboardHarness;
    harness.replaceSources({
      boardSource: harness.boardSource().replace('Confirm research themes', 'Current disk ticket'),
    });
    harness.releaseInitialLoad();
  });
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Current disk ticket');
  await expect(page.locator('#entryWaiting')).toBeHidden();
  await expect(page.locator('#quickAddComposer')).toHaveAttribute('data-column', 'inbox');
  await page.locator('#quickAddComposer').getByRole('button', { name: 'Cancel' }).click();
  await page.locator('[data-card-id="AO-001"]').click();
  await expect(page.locator('#cardTitle')).toHaveValue('Current disk ticket');
});

test('the standalone shell loads optional Studio assets once when Diagrams opens', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/?standalone');
  await expect(page.locator('#startHome')).toBeVisible();
  await expect(page.locator('#appShell')).toBeHidden();
  expect(await page.evaluate(() => typeof window.LedgerBoardStart)).toBe('object');
  expect(await page.evaluate(() => typeof window.LedgerBoardDiagramEditor)).toBe('undefined');
  expect(await page.evaluate(() => typeof window.LedgerBoardDiagramTreeRules)).toBe('undefined');
  expect(await page.evaluate(() => window.LedgerBoardDiagramAssets.loadTreeRules().DIAGRAMS_FOLDER)).toBe('diagrams');
  expect(await page.evaluate(() => typeof window.LedgerBoardDiagramEditor)).toBe('undefined');
  await expect(page.locator('#startBoardLink')).toHaveAttribute('href', /\?standalone#board$/);
  await expect(page.locator('#startDiagramsLink')).toHaveAttribute('href', /\?standalone#diagrams$/);
  await expect(page.locator('style[data-ledgerboard-studio-style]')).toHaveCount(0);

  await page.goto('/?standalone#diagrams');
  await expect(page.locator('#studioHome')).toBeVisible();
  await expect(page.locator('#studioCanvasHost')).toHaveClass(/studio-canvas-ready/);
  expect(await page.evaluate(() => typeof window.LedgerBoardDiagram.readDiagram)).toBe('function');
  await expect(page.locator('style[data-ledgerboard-studio-style]')).toHaveCount(3);
  await page.locator('#startHomeLink').click();
  await expect(page.locator('#startHome')).toBeVisible();
  await page.goto('/?standalone#diagrams');
  await expect(page.locator('style[data-ledgerboard-studio-style]')).toHaveCount(3);
  expect(await page.evaluate(() => window.LedgerBoardDiagramAssets.load() === window.LedgerBoardDiagram)).toBe(true);
  expect(errors).toEqual([]);
});
