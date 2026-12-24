import { mkdir } from 'node:fs/promises';
import path from 'node:path';

import { expect, test } from '@playwright/test';

import { watchErrors } from './studio-chrome-fixture.mjs';

const output = process.env.LEDGERBOARD_GALLERY_SHOTS;

async function shot(page, locator, name) {
  if (!output) return;
  await mkdir(output, { recursive: true });
  await (locator ?? page).screenshot({ path: path.join(output, `${name}.png`), animations: 'disabled' });
}

async function theme(page, dark) {
  await page.emulateMedia({ colorScheme: dark ? 'dark' : 'light' });
  await page.evaluate((value) => document.body.classList.toggle('vscode-dark', value), dark);
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.body).color)).not.toBe('');
}

test('the gallery and its menus match in both themes and on a phone', async ({ page }) => {
  const errors = watchErrors(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/?standalone#example/diagrams');
  const home = page.locator('#studioHome');
  await expect(home).toBeVisible();
  await expect(home.locator('.studio-home__card-name')).toHaveText(['Launch flow', 'Hosting on Azure', 'Sign-up flow',
    'Sign-up reporting', 'Newsletter on AWS', 'Company network', 'Site map']);
  for (const dark of [false, true]) {
    await theme(page, dark);
    await expect(home.locator('.studio-home__thumb-svg')).toHaveCount(await page.evaluate(() => window.LedgerBoardSample.diagrams().length));
    await shot(page, null, `gallery-${dark ? 'dark' : 'light'}`);
    const hosting = home.locator('[data-testid="home-card"]').filter({ hasText: 'Hosting on Azure' });
    await hosting.getByRole('button', { name: 'Link Hosting on Azure to tickets' }).click();
    await expect(page.locator('.studio-ticket-links')).toBeVisible();
    await shot(page, null, `links-${dark ? 'dark' : 'light'}`);
    await page.keyboard.press('Escape');
    await home.getByRole('button', { name: 'New diagram', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'New diagram', exact: true });
    await expect(dialog.locator('.studio-start-card')).toHaveCount(12);
    await shot(page, null, `new-${dark ? 'dark' : 'light'}`);
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await theme(page, false);
  await shot(page, null, 'gallery-phone');
  await home.getByRole('button', { name: 'New diagram', exact: true }).click();
  await shot(page, null, 'new-phone');
  await page.getByRole('dialog', { name: 'New diagram', exact: true }).getByRole('button', { name: 'Close', exact: true }).click();
  await page.setViewportSize({ width: 320, height: 760 });
  await shot(page, null, 'gallery-320');
  expect(errors).toEqual([]);
});

test('the empty page and New diagram dialog match in both themes and on a phone', async ({ page }) => {
  const errors = watchErrors(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/?standalone#diagrams');
  const home = page.locator('#studioHome');
  await expect(home.getByRole('heading', { name: 'Draw your first diagram' })).toBeVisible();
  for (const dark of [false, true]) {
    await theme(page, dark);
    await shot(page, null, `empty-${dark ? 'dark' : 'light'}`);
    await home.getByRole('button', { name: 'New diagram', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'New diagram', exact: true });
    await expect(dialog.locator('.studio-start-card')).toHaveCount(12);
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await theme(page, false);
  await shot(page, null, 'empty-phone');
  expect(errors).toEqual([]);
});

test('every starting point opens at full size and stays editable in both themes', async ({ page }) => {
  test.setTimeout(60_000);
  const errors = watchErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/?standalone#example/diagrams');
  const home = page.locator('#studioHome');
  const starting = await page.evaluate(() => window.LedgerBoardDiagram.diagramStartingPoints);
  await expect(home).toBeVisible();
  for (const choice of starting) {
    await home.getByRole('button', { name: 'New diagram', exact: true }).click();
    await page.getByRole('dialog', { name: 'New diagram', exact: true }).getByRole('button', { name: choice.name, exact: true }).click();
    await expect(home).toBeHidden();
    await expect(page.getByTestId('topbar-title')).toHaveText(choice.name);
    await expect(page.locator('#studioScene [data-object-id]')).not.toHaveCount(0);
    for (const [panel, toggle] of [['#studioSidebar', '#studioSidebarToggle'], ['#studioInspector', '#studioInspectorToggle']]) {
      if (await page.locator(panel).isVisible()) await page.locator(toggle).click();
      await expect(page.locator(panel)).toBeHidden();
    }
    await page.evaluate(() => window.LedgerBoardStudio.store.canvas.view.fit());
    await expect(page.locator('#studioCanvasHost')).not.toHaveAttribute('data-view-animating', 'true');
    for (const dark of [false, true]) {
      await theme(page, dark);
      await expect.poll(() => page.evaluate(() => window.LedgerBoardStudio.store.getState().document.pages.p1.order.length)).toBeGreaterThan(0);
      if (choice.id === 'company-network') {
        const geometry = await page.evaluate(() => {
          const D = window.LedgerBoardDiagram;
          const drawing = window.LedgerBoardStudio.store.getState().document.pages.p1;
          return ['fw-agw', 'fw-vm'].map((id) => {
            const { label } = D.connectorGeometry(drawing, id);
            return [label.x, label.y, label.angle];
          });
        });
        for (const [index, [x, y, angle]] of geometry.entries()) {
          expect(x).toBeGreaterThan(620);
          expect(x).toBeLessThan(680);
          expect(y).toBe(index ? 293 : 80);
          expect(Math.abs(angle)).toBeLessThan(0.01);
        }
      }
      await shot(page, null, `starting-${choice.id}-${dark ? 'dark' : 'light'}`);
    }
    await page.getByRole('button', { name: 'Back to diagrams', exact: true }).click();
    await expect(home).toBeVisible();
  }
  expect(errors).toEqual([]);
});
