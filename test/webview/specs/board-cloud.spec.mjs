import { expect, test } from '@playwright/test';
import fixture from '../../fixtures/project-github.js';

const { install } = fixture;

async function mock(page) {
  await page.addInitScript({ content: `(${install.toString()})(window);` });
}

test('the board menu has no separate cloud dialog and GitHub saves the whole project', async ({ page }) => {
  await mock(page);
  await page.goto('/?standalone');
  await page.locator('#startNewBoardButton').click();
  await expect(page.locator('#boardWorkspace')).toBeVisible();
  await page.locator('#boardActionsToggle').click();
  await expect(page.locator('#boardCloudButton')).toHaveCount(0);
  await page.locator('#projectPlaceButton').click();
  const dialog = page.getByRole('dialog', { name: 'Where should this project live?' });
  await expect(dialog).toBeVisible();
  await dialog.locator('#projectPlaceGithub').click();
  await expect(dialog.getByRole('radio', { name: 'fixture/project, Private' })).toBeChecked();
  await dialog.getByRole('button', { name: 'Save here' }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => page.evaluate(() => window.__projectGithub.commits.length)).toBe(1);
  expect(await page.evaluate(() => window.__projectGithub.commits[0].additions.map((item) => item.path))).toEqual(['BOARD.md', 'KANBAN-CONFIG.md', 'KANBAN-HISTORY.md']);
  await expect(page.locator('#boardCloudDialog')).toHaveCount(0);
});

test('public Pages opens the shared place dialog without contacting GitHub before selection', async ({ page }) => {
  const requests = [];
  page.on('request', (request) => {
    if (/^https:\/\/(?:graph\.microsoft\.com|login\.microsoftonline\.com|api\.ledgerboard\.app)/.test(request.url())) requests.push(request.url());
  });
  await mock(page);
  await page.goto('/pwa/');
  await page.locator('#landingOpenMenuButton').click();
  const chooser = page.getByRole('dialog', { name: 'Open a project' });
  await expect(chooser.getByRole('button', { name: /OneDrive/ }).first()).toBeVisible();
  await expect(chooser.getByRole('button', { name: /GitHub/ })).toBeVisible();
  expect(requests).toEqual([]);
  await chooser.getByRole('button', { name: /GitHub/ }).click();
  await expect(chooser.getByRole('radio', { name: 'fixture/project, Private' })).toBeChecked();
  await expect(page.locator('#landingCloudDialog')).toHaveCount(0);
  await chooser.getByRole('button', { name: 'Close' }).click();
  await expect(page.locator('#connectOneDriveButton')).toBeHidden();
  await expect(page.locator('#connectGoogleDriveButton')).toBeHidden();
  await expect(page.locator('body')).toHaveAttribute('data-board-cloud', 'false');
});

test('the empty Pages board opens a project with OneDrive and GitHub beside each other', async ({ page }) => {
  await mock(page);
  await page.goto('/pwa/#board');
  await page.locator('#boardOpenProjectButton').click();
  const chooser = page.getByRole('dialog', { name: 'Open a project' });
  const oneDrive = chooser.locator('#projectPlaceOneDrive');
  const github = chooser.locator('#projectPlaceGithub');
  await expect(oneDrive).toBeVisible();
  await expect(github).toBeVisible();
  const [first, second] = await Promise.all([oneDrive.boundingBox(), github.boundingBox()]);
  expect(first.y).toBe(second.y);
  expect(first.x + first.width).toBeLessThan(second.x);
  await github.click();
  await expect(chooser).toBeVisible();
  await expect(chooser.getByRole('radio', { name: 'fixture/project, Private' })).toBeChecked();
});
