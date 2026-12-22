import { expect, test } from '@playwright/test';

import { openBoard, openCardDialog, setHarnessTheme } from './helpers.mjs';

const boardSurface = (page) => page.locator('#appShell > main');

async function setVisualFonts(page) {
  await page.evaluate(() => {
    const style = document.createElement('style');
    const nonce = document.querySelector('style[nonce]')?.nonce;
    if (!nonce) throw new Error('The harness did not expose the nonce for visual test styles.');
    style.nonce = nonce;
    style.textContent = `
      body, body * { font-family: "Liberation Sans", Arial, sans-serif !important; }
      .card-id, code, kbd { font-family: "Liberation Mono", Consolas, monospace !important; }
    `;
    document.head.append(style);
  });
  await page.evaluate(() => document.fonts.ready);
}

const screenshot = { animations: 'disabled', caret: 'hide' };

async function waitForLoadToast(page) {
  await expect(page.locator('#toastRegion .toast')).toHaveCount(0, { timeout: 8_000 });
}

test('scopes the board surface to one rendered main', async ({ page }) => {
  await openBoard(page);
  await expect(boardSurface(page)).toHaveCount(1);
  await expect(boardSurface(page)).toBeVisible();
});

test('waits for the initial load toast before board captures', async ({ page }) => {
  await openBoard(page);
  await waitForLoadToast(page);
  await expect(page.locator('#toastRegion .toast')).toHaveCount(0);
});

test.describe('stable Chromium board visuals', () => {
  test.skip(({ browserName }) => browserName !== 'chromium' || process.platform !== 'linux',
    'Visual baselines are captured on Chromium/Linux with the GitHub Ubuntu runner fonts.');

  test.beforeEach(async ({ page }) => {
    await setHarnessTheme(page, 'light');
  });

  test('matches the desktop board', async ({ page }) => {
    await openBoard(page);
    await setVisualFonts(page);
    await expect(page.locator('#kanbanBoard .kanban-card')).toHaveCount(6);
    await waitForLoadToast(page);
    await expect(boardSurface(page)).toHaveScreenshot('board-desktop-linux.png', screenshot);
  });

  test('matches the narrow board and selected column', async ({ page }) => {
    await page.setViewportSize({ width: 620, height: 900 });
    await openBoard(page);
    await setVisualFonts(page);
    await expect(page.locator('#mobileColumnTabs [data-column="doing"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('[data-card-id="AO-004"]')).toBeVisible();
    await waitForLoadToast(page);
    await expect(boardSurface(page)).toHaveScreenshot('board-narrow-linux.png', screenshot);
  });

  test('matches the populated ticket dialog', async ({ page }) => {
    await openBoard(page);
    await setVisualFonts(page);
    await openCardDialog(page, 'AO-004');
    await expect(page.locator('#cardTitle')).toHaveValue('Ship assignment history');
    await expect(page.locator('#cardDialog')).toHaveScreenshot('ticket-dialog-linux.png', screenshot);
  });
});
