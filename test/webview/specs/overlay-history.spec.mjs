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

test('a picture in the sample ticket opens its diagram and Back returns to the board', async ({ page }) => {
  await page.goto('/?standalone=1#example');
  await page.locator('[data-card-id="AO-007"] h3').click();
  await expect(page.locator('#cardDialog')).toBeVisible();
  await page.locator('#cardDialog').getByRole('button', { name: /Launch flow/ }).click();
  await expect(page).toHaveURL(/#flow$/);
  await expect(page.locator('#cardDialog')).toBeHidden();
  await expect(page.locator('#diagramsView')).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/#example$/);
  await expect(page.locator('#boardView')).toBeVisible();
  await expect(page.locator('#cardDialog')).toBeHidden();
});

test('id-less dialogs have a Back step and a closed ticket cannot queue itself forever', async ({ page }) => {
  await openBoard(page);
  await page.evaluate(() => {
    const dialog = document.createElement('dialog');
    dialog.innerHTML = '<button>Close</button>';
    document.body.append(dialog);
    dialog.querySelector('button').addEventListener('click', () => dialog.close());
    dialog.showModal();
  });
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('dialog')).toBeHidden();
  await page.evaluate(() => {
    document.querySelector('#cardDialog').show();
    document.querySelector('#aboutDialog').showModal();
  });
  await expect(page.locator('#aboutDialog')).toBeVisible();
  await page.evaluate(() => {
    document.querySelector('#cardDialog').close();
    document.querySelector('#appConfirmDialog').showModal();
  });
  await expect(page.locator('#appConfirmDialog')).toBeVisible();
  await page.evaluate(() => document.querySelector('#appConfirmDialog').close());
  await expect(page.locator('#appConfirmDialog')).toBeHidden();
  await page.evaluate(() => document.querySelector('#aboutDialog').close());
  await expect(page.locator('#aboutDialog')).toBeHidden();
  await expect.poll(() => page.evaluate(() => window.history.state?.ledgerboardOverlay || null)).toBeNull();
});

test('a ticket still opens when browser history is full and never goes back for an unmade step', async ({ page }) => {
  await openBoard(page);
  const address = page.url();
  await page.evaluate(() => {
    window.__historyBack = 0;
    const go = window.history.go.bind(window.history);
    window.history.go = (distance) => { window.__historyBack += 1; return go(distance); };
    window.history.pushState = () => { throw new DOMException('History limit', 'SecurityError'); };
  });
  await page.locator('[data-card-id="AO-001"]').click();
  await expect(page.locator('#cardDialog')).toBeVisible();
  await page.locator('#cardPanelClose').click();
  await expect(page.locator('#cardDialog')).toBeHidden();
  expect(await page.evaluate(() => window.__historyBack)).toBe(0);
  expect(page.url()).toBe(address);
});
