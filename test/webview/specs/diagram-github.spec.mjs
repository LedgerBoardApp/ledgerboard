import { expect, test } from '@playwright/test';

import fixture from '../../fixtures/project-github.js';
import { diagramSource, homeBlank, homeOpen, menuItem } from './studio-chrome-fixture.mjs';

const { install } = fixture;

async function mock(page, options = {}) {
  await page.addInitScript({ content: `(${install.toString()})(window, ${JSON.stringify(options)});` });
}

async function start(page) {
  await page.goto('/?standalone#diagrams');
  await page.locator('#startDiagramsLink').click();
}

test('the site diagram shortcut opens a whole GitHub project and keeps ticket links', async ({ page }) => {
  const source = diagramSource('github-existing', 'GitHub existing', { tickets: ['AO-001'] });
  await mock(page, { files: { 'work/diagrams/GitHub existing.ledgerdraw': source } });
  await start(page);
  expect(await page.evaluate(() => window.__projectGithub.connections)).toBe(0);
  await homeOpen(page, 'Open a project', '#projectPlaceGithub');
  const dialog = page.getByRole('dialog', { name: 'Open a project' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('radio', { name: 'fixture/project, Private' })).toBeChecked();
  await dialog.getByRole('button', { name: /work/ }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('#studioHome')).toBeVisible();
  await page.locator('#studioHome').getByRole('button', { name: /^GitHub existing(?: |$)/ }).click();
  await expect(page.locator('[data-testid="topbar-title"]')).toHaveText('GitHub existing');
  await expect(page.locator('#studioCanvas')).toBeFocused();
  expect(await page.evaluate(() => window.__projectGithub.connections)).toBe(1);
  expect(await page.evaluate(() => window.__projectGithub.files.get('work/diagrams/GitHub existing.ledgerdraw'))).toBe(source);
});

test('the site diagram shortcut saves a project through the shared place dialog', async ({ page }) => {
  await mock(page);
  await start(page);
  await homeBlank(page);
  await expect(page.locator('[data-testid="topbar-title-input"]')).toBeFocused();
  await page.locator('[data-testid="topbar-title-input"]').fill('My diagram');
  await page.locator('[data-testid="topbar-title-input"]').press('Enter');
  await page.locator('[data-testid="topbar-more"]').click();
  await menuItem(page, 'Save to GitHub…').click();
  const dialog = page.getByRole('dialog', { name: 'Where should this project live?' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('radio', { name: 'fixture/project, Private' })).toBeChecked();
  await expect(dialog.getByRole('textbox', { name: 'Folder' })).toHaveValue('my-diagram');
  await dialog.getByRole('button', { name: 'Save here' }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => page.evaluate(() => window.__projectGithub.commits.length)).toBe(1);
  expect(await page.evaluate(() => [...window.__projectGithub.files.keys()])).toEqual(['my-diagram/diagrams/My diagram.ledgerdraw']);
});

test('the shared place follows a late diagram name without replacing typed fields', async ({ page }) => {
  await mock(page);
  await start(page);
  await homeBlank(page);
  await expect.poll(() => page.evaluate(async () => (await window.LedgerBoardProjectStorage.createStore(window.indexedDB).active())?.kind)).toBe('diagram');
  await page.evaluate(() => {
    const api = window.acquireVsCodeApi();
    const post = api.postMessage;
    window.__heldDiagramName = [];
    api.postMessage = (message) => {
      if (message.type === 'projectDiagram' && message.title === 'My diagram') window.__heldDiagramName.push(message);
      else post(message);
    };
    window.__releaseDiagramName = () => { for (const message of window.__heldDiagramName.splice(0)) post(message); };
  });
  await page.locator('[data-testid="topbar-title-input"]').fill('My diagram');
  await page.locator('[data-testid="topbar-title-input"]').press('Enter');
  await expect.poll(() => page.evaluate(() => window.__heldDiagramName.length)).toBe(1);
  await page.locator('[data-testid="topbar-more"]').click();
  await menuItem(page, 'Save to GitHub…').click();
  const dialog = page.getByRole('dialog', { name: 'Where should this project live?' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('textbox', { name: 'Project name' })).toHaveValue('Untitled project');
  await expect(dialog.getByRole('textbox', { name: 'Folder' })).toHaveValue('untitled-project');
  await page.evaluate(() => window.__releaseDiagramName());
  await expect(dialog.getByRole('textbox', { name: 'Project name' })).toHaveValue('My diagram');
  await expect(dialog.getByRole('textbox', { name: 'Folder' })).toHaveValue('my-diagram');
  await dialog.getByRole('textbox', { name: 'Project name' }).fill('Typed project');
  await expect(dialog.getByRole('textbox', { name: 'Folder' })).toHaveValue('typed-project');
  await dialog.getByRole('textbox', { name: 'Folder' }).fill('typed-folder');
  await page.evaluate(async () => {
    const project = await window.LedgerBoardProjectStorage.createStore(window.indexedDB).active();
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'projectState',
      project: { id: project.id, kind: 'diagram', diagramTitle: 'Later name' }, state: 'local' } }));
  });
  await expect(dialog.getByRole('textbox', { name: 'Project name' })).toHaveValue('Typed project');
  await expect(dialog.getByRole('textbox', { name: 'Folder' })).toHaveValue('typed-folder');
});

test('VS Code has no GitHub diagram buttons or panel', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#welcomePanel')).toBeHidden();
  await page.locator('.view-tab[data-view="diagrams"]').click();
  await page.locator('#studioHome').getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.locator('.studio-menu').last().getByRole('menuitem', { name: 'Open from GitHub…' })).toHaveCount(0);
});
