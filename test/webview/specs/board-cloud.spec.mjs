import { expect, test } from '@playwright/test';
import { createRequire } from 'node:module';
import { createBundle } from '../harness/bundle.mjs';
import { boardAction } from './helpers.mjs';

const require = createRequire(import.meta.url);
const model = require('../../../src/webview/board-model.js');
const { boardSource, configSource, historySource } = createBundle(model, 'empty');
const board = { boardSource, configSource, historySource };

async function mock(page) {
  await page.addInitScript(({ bundle }) => {
    const state = window.__boardCloudMock = { saved: [], opened: 0 };
    window.__ledgerboardDiagramGithubBroker = {
      connect: async () => ({ login: 'fixture-user' }),
      disconnect: async () => {},
      repositories: async () => [{ id: 2, fullName: 'fixture/project', defaultBranch: 'main', push: true }],
      branches: async () => ['main'],
      contents: async () => [{ type: 'dir', name: 'boards', path: 'boards' }],
      boardRead: async () => { state.opened += 1; return { bundle, revisions: {} }; },
      boardSave: async (_repository, path, branch, value) => { state.saved.push({ path, branch, value }); return { commit: 'fixture-commit' }; },
    };
    window.__ledgerboardDiagramOneDriveConnect = async () => ({
      folders: async () => [{ id: 'boards', name: 'Boards' }],
      folder: async (path) => ({ id: path, name: path }),
      list: async () => [],
      boardRead: async () => { state.opened += 1; return { bundle, revisions: {} }; },
      boardSave: async (path, value) => { state.saved.push({ path, value }); return { revisions: {} }; },
      disconnect: async () => {},
    });
  }, { bundle: board });
}

test('the public board can be saved explicitly to GitHub and opened as a local copy', async ({ page }) => {
  await mock(page);
  await page.goto('/?standalone');
  await page.locator('#startNewBoardButton').click();
  await expect(page.locator('#boardWorkspace')).toBeVisible();
  await boardAction(page, '#boardCloudButton');
  const chooser = page.getByRole('dialog', { name: 'Board cloud storage' });
  await chooser.getByRole('button', { name: 'Save to GitHub' }).click();
  const github = page.getByRole('dialog', { name: 'Save board to GitHub' });
  await github.getByRole('button', { name: 'Connect GitHub' }).click();
  await github.getByRole('combobox', { name: 'Repository' }).selectOption('fixture/project');
  await github.getByRole('button', { name: 'Open folder boards' }).click();
  await github.getByRole('button', { name: 'Save board to this folder' }).click();
  await expect(github.getByRole('status').first()).toContainText('Saved board');
  expect(await page.evaluate(() => window.__boardCloudMock.saved[0].path)).toBe('boards');
  await github.getByRole('button', { name: 'Done', exact: true }).click();
  await boardAction(page, '#boardCloudButton');
  await page.getByRole('dialog', { name: 'Board cloud storage' }).getByRole('button', { name: 'Open from GitHub' }).click();
  const open = page.getByRole('dialog', { name: 'Open board from GitHub' });
  await open.getByRole('button', { name: 'Open board from this folder' }).click();
  await expect(open).toBeHidden();
  await expect(page.locator('#boardTitle')).toHaveText('Harness board');
  expect(await page.evaluate(() => window.__boardCloudMock.opened)).toBe(1);
});

test('the public board can choose an arbitrary OneDrive folder and save all three files', async ({ page }) => {
  await mock(page);
  await page.goto('/?standalone');
  await page.locator('#startNewBoardButton').click();
  await boardAction(page, '#boardCloudButton');
  await page.getByRole('dialog', { name: 'Board cloud storage' }).getByRole('button', { name: 'Save to OneDrive' }).click();
  const dialog = page.getByRole('dialog', { name: 'Save board to OneDrive' });
  await dialog.getByRole('button', { name: 'Open folder Boards' }).click();
  await dialog.getByRole('button', { name: 'Save board to this folder' }).click();
  await expect(dialog.getByRole('status').first()).toContainText('Saved board');
  expect(await page.evaluate(() => window.__boardCloudMock.saved[0].path)).toBe('Boards');
  expect(await page.evaluate(() => Object.keys(window.__boardCloudMock.saved[0].value))).toEqual(['boardSource', 'configSource', 'historySource']);
});

test('public Pages offers explicit board copies without enabling legacy automatic board sync', async ({ page }) => {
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
  await chooser.getByRole('button', { name: /GitHub/ }).click();
  const github = page.getByRole('dialog', { name: 'Open from GitHub' });
  await expect(github.getByRole('button', { name: 'Open board' })).toBeVisible();
  await expect(github.getByRole('button', { name: 'Open diagram' })).toBeVisible();
  expect(requests).toEqual([]);
  await github.getByRole('button', { name: 'Close' }).click();
  await expect(page.locator('#connectOneDriveButton')).toBeHidden();
  await expect(page.locator('#connectGoogleDriveButton')).toBeHidden();
  await expect(page.locator('body')).toHaveAttribute('data-board-cloud', 'false');
});

test('the empty Pages board places explicit OneDrive and GitHub actions beside each other', async ({ page }) => {
  await mock(page);
  await page.goto('/pwa/#board');
  const oneDrive = page.locator('#welcomeOneDriveButton');
  const github = page.locator('#welcomeGitHubButton');
  await expect(oneDrive).toBeVisible();
  await expect(github).toBeVisible();
  const [first, second] = await Promise.all([oneDrive.boundingBox(), github.boundingBox()]);
  expect(first.y).toBe(second.y);
  expect(first.x + first.width).toBeLessThan(second.x);
  await oneDrive.click();
  const chooser = page.getByRole('dialog', { name: 'Open a project' });
  await expect(chooser).toBeVisible();
  await expect(chooser.getByRole('button', { name: /OneDrive/ }).first()).toBeVisible();
  await chooser.getByRole('button', { name: 'Close' }).click();
  await github.click();
  await expect(page.getByRole('dialog', { name: 'Open board from GitHub' })).toBeVisible();
});
