import { expect, test } from '@playwright/test';

import { menuItem } from './studio-chrome-fixture.mjs';

async function mockGithub(page) {
  await page.addInitScript(() => {
    const files = new Map();
    const state = window.__diagramGithubMock = { connections: 0, disconnects: 0, files };
    window.__ledgerboardDiagramGithubBroker = {
      connect: async () => { state.connections += 1; return { login: 'fixture-user' }; },
      disconnect: async () => { state.disconnects += 1; },
      repositories: async () => [{ id: 2, fullName: 'fixture/project', private: true, defaultBranch: 'main', push: true }],
      branches: async () => ['main', 'design'],
      contents: async (repository, path) => path === '' ? [
        { type: 'dir', name: 'diagrams', path: 'diagrams' }, { type: 'file', name: 'existing.ledgerdraw', path: 'existing.ledgerdraw' },
      ] : [{ type: 'file', name: 'saved.ledgerdraw', path: 'diagrams/saved.ledgerdraw' }],
      read: async (_repository, path) => {
        const source = '["ledgerdraw",2,{"id":"github-existing","title":"GitHub existing","tickets":[]}]\n["page","p1","Page 1"]\n';
        return { name: path.split('/').at(-1), source };
      },
      save: async (repository, path, name, branch, source, expectedSha) => {
        if (files.has(`${path}/${name}`) && !expectedSha) {
          const error = new Error('Exists');
          error.code = 'exists';
          error.sha = 'old-sha';
          throw error;
        }
        files.set(`${path}/${name}`, { repository, branch, source });
        return { name, path: `${path}/${name}`, sha: 'new-sha' };
      },
    };
  });
}

async function start(page) {
  await page.goto('/?standalone#diagrams');
  await page.locator('#startDiagramsLink').click();
}

test('users open GitHub from Home, choose an installed repository and folder, and open a local copy', async ({ page }) => {
  await mockGithub(page);
  await start(page);
  await expect.poll(() => page.evaluate(() => window.__diagramGithubMock.connections)).toBe(0);
  await page.getByRole('button', { name: 'Open from GitHub…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Open from GitHub' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Connect GitHub' }).click();
  await expect(dialog.getByRole('status').first()).toContainText('fixture-user');
  await dialog.getByRole('combobox', { name: 'Repository' }).selectOption('fixture/project');
  await expect(dialog.getByRole('combobox', { name: 'Branch' })).toHaveValue('main');
  await dialog.getByRole('button', { name: 'Open folder diagrams' }).click();
  await dialog.getByRole('button', { name: 'Open file saved.ledgerdraw' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('[data-testid="topbar-title"]')).toHaveText('saved');
  await expect(page.locator('#studioCanvas')).toBeFocused();
  expect(await page.evaluate(() => window.__diagramGithubMock.connections)).toBe(1);
});

test('the toolbar saves to GitHub and asks before replacing a file', async ({ page }) => {
  await mockGithub(page);
  await start(page);
  await page.locator('[data-testid="home-try-draft"]').click();
  await page.locator('[data-testid="topbar-title"]').click();
  await page.locator('[data-testid="topbar-title-input"]').fill('My diagram');
  await page.locator('[data-testid="topbar-title-input"]').press('Enter');
  await page.locator('[data-testid="topbar-more"]').click();
  await menuItem(page, 'Save to GitHub…').click();
  const dialog = page.getByRole('dialog', { name: 'Save to GitHub' });
  await dialog.getByRole('button', { name: 'Connect GitHub' }).click();
  await dialog.getByRole('combobox', { name: 'Repository' }).selectOption('fixture/project');
  await dialog.getByRole('combobox', { name: 'Branch' }).selectOption('design');
  await dialog.getByRole('button', { name: 'Open folder diagrams' }).click();
  await dialog.getByRole('textbox', { name: 'File name' }).fill('saved.ledgerdraw');
  await dialog.getByRole('button', { name: 'Save diagram', exact: true }).click();
  await expect(dialog.getByRole('status').first()).toContainText('Saved');
  expect(await page.evaluate(() => [...window.__diagramGithubMock.files.values()][0])).toMatchObject({
    repository: 'fixture/project', branch: 'design',
  });
  await dialog.getByRole('button', { name: 'Save diagram', exact: true }).click();
  const confirm = page.getByRole('dialog', { name: 'Replace the GitHub file?' });
  await expect(confirm).toBeVisible();
  await confirm.getByRole('button', { name: 'Keep existing file' }).click();
  await expect(dialog.getByRole('status').first()).toContainText('not replaced');
  await dialog.getByRole('button', { name: 'Save diagram', exact: true }).click();
  await page.getByRole('dialog', { name: 'Replace the GitHub file?' }).getByRole('button', { name: 'Replace file' }).click();
  await expect(dialog.getByRole('status').first()).toContainText('Saved');
});
