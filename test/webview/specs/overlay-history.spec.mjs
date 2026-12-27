import { expect, test } from '@playwright/test';
import { boardAction, openBoard } from './helpers.mjs';

test('Back closes a ticket without leaving the board and normal close removes the history step', async ({ page }) => {
  await openBoard(page);
  const address = page.url();
  const history = await page.evaluate(() => window.history.length);
  await page.locator('[data-card-id="AO-001"]').click();
  await expect(page.locator('#cardDialog')).toBeVisible();
  expect(page.url()).toBe(address);
  await expect.poll(() => page.evaluate(() => window.history.length)).toBe(history + 1);
  await page.goBack();
  await expect(page.locator('#cardDialog')).toBeHidden();
  await expect(page.locator('[data-card-id="AO-001"]')).toBeFocused();
  expect(page.url()).toBe(address);
  await page.locator('[data-card-id="AO-001"]').click();
  await expect(page.locator('#cardDialog')).toBeVisible();
  await page.locator('#cardPanelClose').click();
  await expect.poll(() => page.evaluate(() => window.history.state?.ledgerboardOverlay || null)).toBeNull();
  await page.goForward();
  await expect(page.locator('#cardDialog')).toBeHidden();
});

test('Back closes the top dialog, then its parent, and a normal close leaves no duplicate step', async ({ page }) => {
  await openBoard(page);
  await boardAction(page, '#boardSettingsButton');
  await expect(page.locator('#settingsView')).toBeVisible();
  await page.getByRole('tab', { name: 'Columns' }).click();
  await page.getByRole('button', { name: 'Remove Next' }).click();
  await expect(page.locator('#columnRemovalDialog')).toBeVisible();
  await page.goBack();
  await expect(page.locator('#columnRemovalDialog')).toBeHidden();
  await expect(page.locator('#settingsView')).toBeVisible();
  await page.goBack();
  await expect(page.locator('#settingsView')).toBeHidden();
  await expect(page.locator('#boardView')).toBeVisible();
  await boardAction(page, '#boardSettingsButton');
  await page.locator('#settingsCloseIcon').click();
  await expect.poll(() => page.evaluate(() => window.history.state?.ledgerboardOverlay || null)).toBeNull();
});
