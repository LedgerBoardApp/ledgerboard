import { createRequire } from 'node:module';

import { expect, test } from '@playwright/test';

import { installDiagramFolder, readDiagramFolder } from '../../fixtures/diagram-folder-fixture.mjs';
import fixture from '../../fixtures/project-github.js';
import onedrive from '../../fixtures/project-onedrive.js';
import { createBundle } from '../harness/bundle.mjs';
import { boardAction, openCardDialog, quickAdd } from './helpers.mjs';
import { diagramSource } from './studio-chrome-fixture.mjs';
import { drawRectangle } from './studio-persistence-helpers.mjs';

const { install } = fixture;
const model = createRequire(import.meta.url)('../../../src/webview/board-model.js');
const { shapePackFixture } = createRequire(import.meta.url)('../../fixtures/diagram-fixtures.js');
const iconArt = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><path fill="#123456" d="M0 0h8v8H0z"/></svg>';
const iconPack = () => shapePackFixture('azure-icons', { name: 'Azure icons', iconSet: { provider: 'azure' },
  categories: [{ id: 'security', name: 'Security' }], shapes: [{ id: 'key-vault', name: 'Key Vault', category: 'security',
    size: [112, 104], geometry: [{ svg: iconArt }] }] });
const iconPath = 'diagrams/packs/azure-icons-key-vault.ledgerpack.json';
test.use({ timezoneId: 'UTC' });

async function fake(page, options = {}) {
  await page.addInitScript({ content: `(${install.toString()})(window, ${JSON.stringify(options)});` });
}

async function newBoard(page) {
  await page.goto('/?standalone=1#board');
  await page.locator('#addCardButton').click();
  await expect(page.locator('#saveStatePhrase')).toHaveText('Only in this browser');
}

async function choose(page, name = 'Website launch') {
  await page.locator('#draftSaveShortcut').click();
  const dialog = page.locator('#projectPlaceDialog');
  await expect(dialog).toBeVisible();
  if (await page.locator('#projectPlaceName').isVisible()) await page.locator('#projectPlaceName').fill(name);
  await page.locator('#projectPlaceGithub').click();
  const repository = dialog.getByRole('radio', { name: 'fixture/project, Private' });
  await expect(repository).toBeVisible();
  if (!await repository.isChecked()) await repository.check();
  return dialog;
}

async function save(page, name = 'Website launch') {
  const dialog = await choose(page, name);
  await dialog.getByRole('button', { name: 'Save here' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('#saveStateLabel')).toHaveText('Saved to GitHub');
}

test('GitHub uses the shared places, searchable repositories, folder and quiet branch choice', async ({ page }) => {
  const repositories = [
    { fullName: 'fixture/project', private: true, defaultBranch: 'main', push: true },
    { fullName: 'fixture/one', private: true, defaultBranch: 'main', push: true },
    { fullName: 'fixture/two', private: true, defaultBranch: 'main', push: true },
    { fullName: 'fixture/three', private: true, defaultBranch: 'main', push: true },
    { fullName: 'fixture/four', private: true, defaultBranch: 'main', push: true },
    { fullName: 'public/project', private: false, defaultBranch: 'main', push: true },
  ];
  await fake(page, { repositories });
  await newBoard(page);
  const dialog = await choose(page);
  await expect(dialog.getByRole('textbox', { name: 'Folder' })).toHaveValue('website-launch');
  await expect(dialog.getByRole('searchbox', { name: 'Search repositories' })).toBeVisible();
  await dialog.getByRole('searchbox', { name: 'Search repositories' }).fill('public');
  await expect(dialog.getByRole('radio')).toHaveCount(1);
  await dialog.getByRole('radio', { name: 'public/project, Public' }).check();
  await expect(dialog.getByText('Anyone can see this project.')).toBeVisible();
  await expect(dialog.getByRole('checkbox')).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Save here' })).toBeEnabled();
  await dialog.getByRole('textbox', { name: 'Folder' }).fill('team/website');
  await dialog.locator('#projectGithubBranchDetails summary').click();
  await expect(dialog.getByRole('combobox', { name: 'Branch' })).toHaveValue('main');
  await expect(dialog.getByText('Branch', { exact: true })).toHaveCount(1);
  expect(await dialog.locator('#projectGithubBranchDetails > label').evaluate((node) =>
    [...node.childNodes].filter((child) => child.nodeType === Node.TEXT_NODE).map((child) => child.textContent.trim()).filter(Boolean))).toEqual([]);
  await dialog.getByRole('combobox', { name: 'Branch' }).selectOption('feature/work');
  await expect(dialog.getByRole('link', { name: 'Give LedgerBoard access to another repository' })).toHaveAttribute('href', 'https://github.com/apps/ledgerboard-diagrams/installations/new');
  await dialog.getByRole('button', { name: 'Save here' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('#saveStateLabel')).toHaveText('Saved to GitHub');
  expect(await page.evaluate(() => window.__projectGithub.commits[0])).toMatchObject({ repository: 'public/project', branch: 'feature/work', folder: 'team/website' });
});

test('GitHub configuration failure leaves the other places usable', async ({ page }) => {
  await fake(page, { fail: 'configuration-error' });
  await newBoard(page);
  await page.locator('#draftSaveShortcut').click();
  const dialog = page.locator('#projectPlaceDialog');
  await dialog.locator('#projectPlaceGithub').click();
  await expect(dialog.locator('#projectPlaceGithub small')).toHaveText('GitHub sign-in is not switched on for this site yet.');
  await expect(dialog.locator('#projectPlaceMessage')).toHaveText('GitHub sign-in is not switched on for this site yet.');
  await expect(dialog.locator('#projectPlaceComputer')).toBeEnabled();
  await expect(dialog.locator('#projectPlaceOneDrive')).toBeEnabled();
});

test('a closed GitHub window keeps waiting and accepts a late answer after Try again', async ({ page }) => {
  await fake(page, { fail: 'waiting' });
  await newBoard(page);
  await page.locator('#draftSaveShortcut').click();
  const dialog = page.locator('#projectPlaceDialog');
  await dialog.locator('#projectPlaceGithub').click();
  await expect(dialog.locator('#projectPlaceMessage')).toHaveText('The GitHub window closed. Try again, or keep waiting.');
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Try again' }).click();
  await expect.poll(() => page.evaluate(() => window.__projectGithub.retries)).toBe(1);
  await page.evaluate(() => window.__projectGithub.finish());
  await expect(dialog.getByRole('radio', { name: 'fixture/project, Private' })).toBeChecked();
  expect(await page.evaluate(() => window.__projectGithub.connections)).toBe(1);
  await expect.poll(() => page.evaluate(() => window.__projectGithub.calls.filter((call) => call[0] === 'repositories').length)).toBe(1);
});

test('a GitHub sign-in can be cancelled without losing the local project', async ({ page }) => {
  await fake(page, { fail: 'waiting' });
  await newBoard(page);
  await quickAdd(page, 'Still here');
  await page.locator('#draftSaveShortcut').click();
  const dialog = page.locator('#projectPlaceDialog');
  await dialog.locator('#projectPlaceGithub').click();
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog.locator('#projectPlaceMessage')).toHaveText('Sign-in cancelled. Your work is still here.');
  await expect(dialog.locator('#projectPlaceGithub small')).not.toContainText('Waiting');
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(page.locator('.kanban-card')).toContainText('Still here');
  expect(await page.evaluate(() => window.__projectGithub.commits.length)).toBe(0);
});

test('a revoked GitHub session is forgotten and one bar press really signs in again', async ({ page }) => {
  await fake(page);
  await newBoard(page);
  await save(page);
  await page.evaluate(() => { window.__projectGithub.fail = 'reconnect'; });
  await quickAdd(page, 'Keep after reconnect');
  await boardAction(page, '#projectSaveButton');
  await expect(page.locator('#saveStateAction')).toHaveText('Sign in to GitHub to save');
  await expect.poll(() => page.evaluate(() => window.__projectGithub.reset)).toBe(1);
  await page.evaluate(() => { window.__projectGithub.fail = 'waiting'; });
  await page.locator('#saveStateAction').click();
  await expect.poll(() => page.evaluate(() => window.__projectGithub.connections)).toBe(2);
  expect(await page.evaluate(() => window.__projectGithub.reset)).toBe(1);
  await page.evaluate(() => {
    window.__projectGithub.finish();
    window.acquireVsCodeApi().postMessage({ type: 'projectFlush' });
  });
  await expect.poll(() => page.evaluate(() => window.__projectGithub.files.get('website-launch/BOARD.md'))).toContain('Keep after reconnect');
  await expect(page.locator('#projectPlaceDialog')).toBeHidden();
  await expect(page.locator('#saveStateLabel')).toHaveText('Saved to GitHub');
  expect(await page.evaluate(() => window.__projectGithub.session)).toBe(true);
  expect(await page.evaluate(() => window.__projectGithub.reset)).toBe(1);
});

test('a GitHub reload paints the local board while an existing session status waits', async ({ page }) => {
  await fake(page, { signed: true, statusDelay: 6000 });
  await newBoard(page);
  await save(page);
  const start = Date.now();
  await page.reload();
  await expect(page.locator('.kanban-card')).toHaveCount(0, { timeout: 2500 });
  await expect(page.locator('#projectName')).toHaveText('Website launch', { timeout: 2500 });
  expect(Date.now() - start).toBeLessThan(3000);
  expect(await page.evaluate(() => window.__projectGithub.statusCalls)).toBeGreaterThan(0);
});

test('removed repository access is explained above choices and offers access again', async ({ page }) => {
  await fake(page, { repositories: [
    { fullName: 'octo/first', private: true, defaultBranch: 'main', push: true },
    { fullName: 'octo/website', private: true, defaultBranch: 'main', push: true },
  ] });
  await newBoard(page);
  await page.locator('#draftSaveShortcut').click();
  const dialog = page.locator('#projectPlaceDialog');
  await dialog.locator('#projectPlaceGithub').click();
  await dialog.getByRole('radio', { name: 'octo/website, Private' }).check();
  await dialog.getByRole('button', { name: 'Save here' }).click();
  await expect(dialog).toBeHidden();
  await page.evaluate(() => { window.__projectGithub.fail = 'forbidden'; });
  await quickAdd(page, 'Still safe');
  await boardAction(page, '#projectSaveButton');
  await expect(page.locator('#saveStateLabel')).toHaveText('Could not save. Your copy is still here.');
  await page.locator('#saveStateAction').click();
  await expect(dialog.getByText('LedgerBoard can no longer reach octo/website. Give it access again, or choose another place. Your copy is still here.')).toBeVisible();
  await expect(dialog.getByRole('link', { name: 'Give LedgerBoard access to another repository' })).toBeVisible();
  await expect(dialog.getByRole('radio', { name: 'octo/website, Private' })).toBeChecked();
  await expect(page.locator('.kanban-card')).toContainText('Still safe');
});

test('a taken GitHub folder offers the next free name and saves with one more press', async ({ page }) => {
  const bundle = createBundle(model, 'empty');
  await fake(page, { files: { 'website-launch/BOARD.md': bundle.boardSource, 'website-launch-2/BOARD.md': bundle.boardSource } });
  await newBoard(page);
  const dialog = await choose(page);
  await dialog.getByRole('button', { name: 'Save here' }).click();
  await expect(dialog.getByRole('textbox', { name: 'Folder' })).toHaveValue('website-launch-3');
  await expect(dialog.getByText('That folder already has a project. The next free name is website-launch-3.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Save here' }).click();
  await expect(dialog).toBeHidden();
  expect(await page.evaluate(() => window.__projectGithub.files.has('website-launch-3/BOARD.md'))).toBe(true);
});

test('GitHub sign-in stops showing waiting after server failures', async ({ page }) => {
  await fake(page, { fail: 'offline' });
  await newBoard(page);
  await page.locator('#draftSaveShortcut').click();
  const dialog = page.locator('#projectPlaceDialog');
  await dialog.locator('#projectPlaceGithub').click();
  await expect(dialog.getByText('GitHub sign-in does not work right now. Try again later.')).toBeVisible();
  await expect(dialog.locator('#projectPlaceGithub small')).not.toContainText('Waiting');
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeHidden();
});

test('repositories prefer writable and recent work and choose only a single writable one', async ({ page }) => {
  await fake(page, { repositories: [
    { fullName: 'octo/aaa', private: true, push: false, pushed_at: '2026-12-25T12:00:00Z' },
    { fullName: 'octo/old', private: true, push: true, pushed_at: '2026-12-20T12:00:00Z' },
    { fullName: 'octo/new', private: true, push: true, pushed_at: '2026-12-26T12:00:00Z' },
  ] });
  await newBoard(page);
  await page.locator('#draftSaveShortcut').click();
  const dialog = page.locator('#projectPlaceDialog');
  await dialog.locator('#projectPlaceGithub').click();
  await expect(dialog.getByRole('radio')).toHaveCount(3);
  await expect(dialog.getByRole('radio').nth(0)).toHaveAccessibleName('octo/new, Private');
  await expect(dialog.getByRole('radio').nth(1)).toHaveAccessibleName('octo/old, Private');
  await expect(dialog.getByRole('radio').nth(2)).toHaveAccessibleName('octo/aaa, Private');
  await expect(dialog.locator('input:checked')).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Save here' })).toBeDisabled();
});

test('GitHub keeps Unicode folder names and leaves manual folder edits alone', async ({ page }) => {
  await fake(page);
  await newBoard(page);
  const dialog = await choose(page, 'Größe & Maß');
  await expect(dialog.getByRole('textbox', { name: 'Folder' })).toHaveValue('größe-maß');
  await dialog.getByRole('textbox', { name: 'Project name' }).fill('花园计划');
  await expect(dialog.getByRole('textbox', { name: 'Folder' })).toHaveValue('花园计划');
  await dialog.getByRole('textbox', { name: 'Folder' }).fill('manual');
  await dialog.getByRole('textbox', { name: 'Project name' }).fill('Проект');
  await expect(dialog.getByRole('textbox', { name: 'Folder' })).toHaveValue('manual');
});

test('GitHub open shows board settings names and puts folder and branch behind a quiet choice', async ({ page }) => {
  const bundle = createBundle(model, 'empty');
  const config = model.parseConfig(bundle.configSource);
  config.workspace.boardTitle = 'Garden plan';
  const configSource = model.serializeConfig(bundle.configSource, config);
  await fake(page, { files: { 'garden/BOARD.md': bundle.boardSource, 'garden/KANBAN-CONFIG.md': configSource, 'garden/KANBAN-HISTORY.md': bundle.historySource } });
  await page.goto('/?standalone');
  await page.locator('#landingOpenMenuButton').click();
  const dialog = page.getByRole('dialog', { name: 'Open a project' });
  await dialog.locator('#projectPlaceGithub').click();
  await expect(dialog.getByRole('button', { name: /Garden plan/ })).toBeVisible();
  await expect(dialog.getByRole('button', { name: /Garden plan/ })).toContainText('garden');
  await expect(dialog.getByRole('textbox', { name: 'Folder' })).toBeHidden();
  await expect(dialog.getByRole('button', { name: 'Look here' })).toBeHidden();
  await dialog.getByText('Not here? Look in a folder or on another branch.').click();
  await expect(dialog.getByRole('textbox', { name: 'Folder' })).toBeVisible();
  await expect(dialog.getByRole('combobox', { name: 'Branch' })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Look here' })).toBeVisible();
});

test('an empty GitHub list shows only an access action and no folder or disabled save', async ({ page }) => {
  await fake(page, { repositories: [] });
  await newBoard(page);
  await page.locator('#draftSaveShortcut').click();
  const dialog = page.locator('#projectPlaceDialog');
  await dialog.locator('#projectPlaceGithub').click();
  await expect(dialog.getByText('No repositories yet. Give LedgerBoard access to one.')).toBeVisible();
  await expect(dialog.getByRole('link', { name: 'Choose repositories on GitHub' })).toBeVisible();
  await expect(dialog.getByRole('textbox', { name: 'Folder' })).toBeHidden();
  await expect(dialog.getByRole('button', { name: 'Save here' })).toBeHidden();
});

test('the empty GitHub access action stays on one phone line', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fake(page, { repositories: [] });
  await newBoard(page);
  await page.locator('#draftSaveShortcut').click();
  const dialog = page.locator('#projectPlaceDialog');
  await dialog.locator('#projectPlaceGithub').click();
  const link = dialog.getByRole('link', { name: 'Choose repositories on GitHub' });
  await expect(link).toBeVisible();
  expect((await link.boundingBox()).height).toBeLessThanOrEqual(44);
});

test('GitHub branch and access stay separate on a phone and the access link uses ink', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fake(page);
  await newBoard(page);
  const dialog = await choose(page);
  const link = dialog.getByRole('link', { name: 'Give LedgerBoard access to another repository' });
  const colors = await link.evaluate((node) => ({ link: getComputedStyle(node).color, ink: getComputedStyle(node.closest('dialog')).color,
    line: getComputedStyle(node).textDecorationLine }));
  expect(colors.link).toBe(colors.ink);
  expect(colors.line).toBe('underline');
  await dialog.locator('#projectGithubBranchDetails summary').click();
  const branch = await dialog.locator('#projectGithubBranchDetails').boundingBox();
  const access = await link.boundingBox();
  expect(branch.y + branch.height).toBeLessThanOrEqual(access.y);
});

for (const [width, height] of [[1280, 720], [390, 844]]) {
  test(`GitHub keeps the question, reason and save in sight at ${width} by ${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await fake(page, { repositories: Array.from({ length: 40 }, (_, index) => ({ fullName: `fixture/repo-${index}`, private: index !== 1, push: true, defaultBranch: 'main' })) });
    await newBoard(page);
    await page.locator('#draftSaveShortcut').click();
    const dialog = page.locator('#projectPlaceDialog');
    await dialog.locator('#projectPlaceGithub').click();
    await expect(dialog.getByRole('searchbox', { name: 'Search repositories' })).toBeVisible();
    if (width === 390) {
      await expect(dialog.locator('#projectPlaceComputer')).toBeHidden();
      await expect(dialog.getByRole('button', { name: 'Another place' })).toBeVisible();
    }
    await dialog.getByRole('radio', { name: 'fixture/repo-1, Public' }).check();
    await expect(dialog.getByText('Anyone can see this project.')).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Save here' })).toBeEnabled();
    const layout = await dialog.evaluate((node) => {
      const box = (selector) => node.querySelector(selector).getBoundingClientRect();
      const folder = box('#projectGithubFolder');
      const save = box('#projectGithubSave');
      const notice = box('#projectGithubPublic');
      const tiles = node.querySelectorAll('#projectGithubRepositories label span');
      const tile = tiles[Math.min(window.innerWidth > 760 ? 2 : 0, tiles.length - 1)].getBoundingClientRect();
      const copy = box('#projectPlaceCopy');
      const name = box('#projectPlaceNameField');
      const places = box('#projectPlacePlaces');
      const github = box('#projectGithub');
      const question = box('#projectGithubQuestion');
      const symbol = box('#projectPlaceGithub svg');
      const title = box('#projectPlaceGithub strong');
      return { folder: [folder.top, folder.bottom], save: [save.top, save.bottom, save.right], notice: notice.bottom, tile: tile.right,
        gaps: [name.top - copy.bottom, places.top - name.bottom, github.top - places.bottom, question.top - github.top], symbol: title.left - symbol.left };
    });
    expect(Math.abs(layout.folder[0] - layout.save[0]), JSON.stringify(layout)).toBeLessThan(2);
    expect(Math.abs(layout.save[2] - layout.tile)).toBeLessThan(2);
    expect(layout.notice).toBeLessThanOrEqual(layout.folder[0]);
    if (width === 1280) {
      for (const gap of layout.gaps) expect(gap).toBeGreaterThanOrEqual(14);
      expect(layout.symbol).toBeGreaterThanOrEqual(4);
    }
    const bounds = await dialog.evaluate((node) => {
      const rect = node.getBoundingClientRect();
      const list = node.querySelector('#projectGithubRepositories');
      const names = ['#projectPlaceTitle', '#projectPlaceCopy', '#projectGithubSearch', '#projectGithubFolder', '#projectGithubSave', '#projectGithubPublic'];
      const layout = ['#projectPlaceNameField', '#projectPlacePlaces', '#projectPlaceGithub', '#projectPlaceMore', '#projectGithub', '#projectGithubQuestion', '#projectGithubSearchField', '#projectGithubRepositories', '#projectGithubOptions', '#projectGithubBranchDetails', '#projectGithubInstallRow'];
      return { top: rect.top, bottom: rect.bottom, scroll: node.scrollHeight - node.clientHeight, listScroll: list.scrollHeight - list.clientHeight,
        outside: names.filter((name) => { const box = node.querySelector(name).getBoundingClientRect(); return box.top < rect.top || box.bottom > rect.bottom || box.bottom > window.innerHeight; }),
        boxes: Object.fromEntries([...names, ...layout].map((name) => { const item = node.querySelector(name); const box = item.getBoundingClientRect(); const style = getComputedStyle(item); return [name, [box.top, box.bottom, style.display, style.height, style.maxHeight, style.overflowY, item.dataset.many]]; })) };
    });
    expect(bounds.outside, JSON.stringify(bounds)).toEqual([]);
    expect(bounds.scroll, JSON.stringify(bounds)).toBeLessThan(2);
    expect(bounds.listScroll).toBeGreaterThan(0);
  });
}

test('GitHub opens 60 diagrams at one commit and keeps links in the working copy', async ({ page }) => {
  const bundle = createBundle(model, 'empty');
  const files = { 'work/BOARD.md': bundle.boardSource, 'work/KANBAN-CONFIG.md': bundle.configSource, 'work/KANBAN-HISTORY.md': bundle.historySource };
  for (let index = 0; index < 60; index++) files[`work/diagrams/Diagram ${index}.ledgerdraw`] = diagramSource(`d${index}`, `Diagram ${index}`, { tickets: index === 0 ? ['AO-001'] : [] });
  await fake(page, { files });
  await page.goto('/?standalone');
  await page.locator('#landingOpenMenuButton').click();
  const dialog = page.getByRole('dialog', { name: 'Open a project' });
  await dialog.locator('#projectPlaceGithub').click();
  await dialog.getByRole('button', { name: /work/ }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('#saveStateLabel')).toHaveText('Saved to GitHub');
  const calls = await page.evaluate(() => window.__projectGithub.calls.filter((call) => call[0] === 'read'));
  expect(calls.some((call) => call[2] === 'a'.repeat(40) && call[4].length === 63)).toBe(true);
  await page.locator('#startNav').getByRole('link', { name: 'Diagrams' }).click();
  const diagrams = page.getByRole('region', { name: 'All diagrams' });
  await expect(diagrams.getByRole('button', { name: /^Diagram \d+(?: |$)/ })).toHaveCount(60);
  await expect(diagrams.getByRole('button', { name: /^Diagram 59(?: |$)/ })).toBeVisible();
  expect(await page.evaluate(() => window.__projectGithub.files.get('work/diagrams/Diagram 0.ledgerdraw'))).toContain('AO-001');
});

test('the first board joins a GitHub diagram project and commits only once for its files', async ({ page }) => {
  await fake(page, { files: { 'work/diagrams/Cloud.ledgerdraw': diagramSource('cloud', 'Cloud') } });
  await page.clock.install();
  await page.goto('/?standalone');
  await page.locator('#landingOpenMenuButton').click();
  const dialog = page.getByRole('dialog', { name: 'Open a project' });
  await dialog.locator('#projectPlaceGithub').click();
  await dialog.getByRole('button', { name: /work/ }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('#studioHome')).toBeVisible();
  const id = await page.evaluate(async () => (await window.LedgerBoardProjectStorage.createStore(window.indexedDB).active()).id);
  await page.locator('#startNav').getByRole('link', { name: 'Board' }).click();
  await quickAdd(page, 'Cloud board ticket');
  expect(await page.evaluate(async () => (await window.LedgerBoardProjectStorage.createStore(window.indexedDB).active()).id)).toBe(id);
  await expect(page.locator('#projectName')).toHaveText('work');
  await expect(page.locator('#saveStateLabel')).toHaveText('Saves in a moment');
  await page.clock.fastForward(31_000);
  await expect.poll(() => page.evaluate(() => window.__projectGithub.files.get('work/BOARD.md'))).toContain('Cloud board ticket');
  const files = await page.evaluate(() => [...window.__projectGithub.files]);
  expect(files.find(([path]) => path === 'work/KANBAN-CONFIG.md')?.[1]).toBeTruthy();
  expect(files.find(([path]) => path === 'work/KANBAN-HISTORY.md')?.[1]).toBeTruthy();
  expect(files.find(([path]) => path === 'work/diagrams/Cloud.ledgerdraw')?.[1]).toContain('Cloud');
  expect(await page.evaluate(() => window.__projectGithub.commits.map((commit) => commit.additions.map(({ path }) => path)))).toEqual([
    expect.arrayContaining(['BOARD.md', 'KANBAN-CONFIG.md', 'KANBAN-HISTORY.md']),
  ]);
});

test('GitHub batches edits, exposes Save now and reports a protected branch without losing work', async ({ page }) => {
  await fake(page);
  await newBoard(page);
  await save(page);
  await quickAdd(page, 'A later ticket');
  await expect(page.locator('#saveStateLabel')).toHaveText('Saves in a moment');
  await expect(page.locator('#saveStateAction')).toHaveText('Save now');
  await expect(page.locator('#saveStateAction')).toHaveAttribute('data-short', 'Save now');
  await expect(page.locator('#saveStateIcon use')).toHaveAttribute('href', '#landing-github');
  await page.locator('#boardActionsToggle').click();
  await expect(page.locator('#projectSaveButton')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.locator('#saveStateAction').click();
  await expect.poll(() => page.evaluate(() => window.__projectGithub.commits.length)).toBe(2);
  await expect(page.locator('#saveStateLabel')).toHaveText('Saved to GitHub');
  await expect(page.locator('#projectSaveButton')).toBeHidden();
  await expect(page.locator('#saveStateIcon use')).toHaveAttribute('href', '#landing-github');
  await page.evaluate(() => { window.__projectGithub.fail = 'protected'; });
  await quickAdd(page, 'Another ticket');
  await expect(page.locator('#saveStateLabel')).toHaveText('Saves in a moment');
  await page.locator('#saveStateAction').click();
  await expect(page.locator('#saveStateAction')).toHaveAccessibleName('This branch is protected. Choose another branch or place to save.');
  await expect(page.locator('#saveStateIcon use')).toHaveAttribute('href', '#landing-github');
  await page.locator('#saveStateAction').click();
  const dialog = page.locator('#projectPlaceDialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('#projectGithubBranchDetails')).toHaveAttribute('open', '');
  await expect(dialog.getByText('This branch is protected. Choose another branch or place to save.')).toBeVisible();
  await expect(dialog.getByRole('radio', { name: 'fixture/project, Private' })).toBeChecked();
  await expect(dialog.getByText('Changes must be made through a pull request.')).toBeHidden();
  await dialog.getByText('Details', { exact: true }).click();
  await expect(dialog.getByText('Changes must be made through a pull request.')).toBeVisible();
  await expect(page.locator('.kanban-card').filter({ hasText: 'A later ticket' })).toBeVisible();
  await expect(page.locator('.kanban-card').filter({ hasText: 'Another ticket' })).toBeVisible();
  await page.evaluate(() => { window.__projectGithub.fail = null; });
  await dialog.getByRole('combobox', { name: 'Branch' }).selectOption('feature/work');
  await dialog.getByRole('button', { name: 'Save here' }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => page.evaluate(() => window.__projectGithub.commits.length)).toBe(3);
});

test('GitHub acknowledges a lost commit and sends a subsequent edit without a second ticket', async ({ page }) => {
  await fake(page);
  await newBoard(page);
  await save(page);
  await page.evaluate(() => { window.__projectGithub.lost = true; });
  await quickAdd(page, 'One ticket');
  await boardAction(page, '#projectSaveButton');
  await expect(page.locator('#saveStateAction')).toHaveText('Will save when the connection is back');
  await quickAdd(page, 'Another ticket');
  await boardAction(page, '#projectSaveButton');
  await expect(page.locator('#saveStateLabel')).toHaveText('Saved to GitHub');
  const board = await page.evaluate(() => window.__projectGithub.files.get('website-launch/BOARD.md'));
  expect(board.match(/One ticket/g)).toHaveLength(1);
  expect(board.match(/Another ticket/g)).toHaveLength(1);
  expect(await page.evaluate(() => window.__projectGithub.commits.length)).toBe(3);
});

test('a GitHub board field changed in both places waits only for that value', async ({ page }) => {
  await fake(page);
  await newBoard(page);
  await quickAdd(page, 'Starting title');
  await save(page);
  await page.evaluate(() => { window.__projectGithub.fail = 'offline'; });
  await openCardDialog(page, 'AO-001');
  await page.locator('#cardTitle').fill('Mine here');
  await page.locator('#cardPanelClose').click();
  await expect.poll(() => page.evaluate(async () => {
    const store = window.LedgerBoardProjectStorage.createStore(window.indexedDB);
    return store.read((await store.active()).id, 'BOARD.md');
  })).toContain('Mine here');
  await page.evaluate(() => {
    const state = window.__projectGithub;
    const path = 'website-launch/BOARD.md';
    const board = window.LedgerBoardModel.parseBoard(state.files.get(path));
    board.columns[0].cards[0].title = 'Theirs there';
    state.external(path, window.LedgerBoardModel.serializeBoard(board));
    state.fail = null;
    window.acquireVsCodeApi().postMessage({ type: 'projectCheck', force: true });
  });
  const dialog = page.locator('#projectConflictDialog');
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('here and on another computer');
  await expect(dialog).toContainText('Theirs there');
  await expect(dialog.locator('#projectConflictOtherTime')).toHaveText('in GitHub, 12:00 PM');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(page.locator('#saveStateAction')).toHaveText('Choose');
  await quickAdd(page, 'Another ticket');
  await boardAction(page, '#projectSaveButton');
  await expect.poll(() => page.evaluate(() => window.__projectGithub.files.get('website-launch/BOARD.md'))).toContain('Another ticket');
  expect(await page.evaluate(() => window.__projectGithub.files.get('website-launch/BOARD.md'))).toContain('Theirs there');
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Mine here');
  await page.locator('#saveStateAction').click();
  await dialog.locator('#projectConflictMine').click();
  await expect.poll(() => page.evaluate(() => window.__projectGithub.files.get('website-launch/BOARD.md'))).toContain('Mine here');
});

test('an unreadable GitHub board names the other computer in its comparison', async ({ page }) => {
  await fake(page);
  await newBoard(page);
  await save(page);
  await page.evaluate(() => {
    window.__projectGithub.external('website-launch/BOARD.md', '# Invalid board');
    window.acquireVsCodeApi().postMessage({ type: 'projectCheck', force: true });
  });
  const dialog = page.locator('#projectConflictDialog');
  await expect(dialog.locator('#projectConflictTitle')).toHaveText('BOARD.md in GitHub cannot be read.');
  await dialog.locator('#projectConflictDetails summary').click();
  await expect(dialog.locator('#projectConflictMarkdown')).toContainText('On another computer');
  await expect(dialog.locator('#projectConflictMarkdown')).not.toContainText('In the file');
});

test('a GitHub deletion names GitHub and keeps Undo available', async ({ page }) => {
  await fake(page);
  await newBoard(page);
  await save(page);
  const path = 'diagrams/Removed.ledgerdraw';
  const source = diagramSource('removed', 'Removed');
  await page.evaluate(async ({ path, source }) => {
    const store = window.LedgerBoardProjectStorage.createStore(window.indexedDB);
    await store.write((await store.active()).id, path, source);
    window.acquireVsCodeApi().postMessage({ type: 'projectFlush' });
  }, { path, source });
  await expect.poll(() => page.evaluate((path) => window.__projectGithub.files.has(`website-launch/${path}`), path)).toBe(true);
  await page.evaluate((path) => {
    window.__projectGithub.external(`website-launch/${path}`, null);
    window.acquireVsCodeApi().postMessage({ type: 'projectCheck', force: true });
  }, path);
  const toast = page.locator('#toastRegion .toast').filter({ hasText: 'A file was deleted in GitHub.' });
  await expect(toast).toBeVisible();
  await expect(toast.getByRole('button', { name: 'Undo' })).toBeVisible();
  await toast.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => page.evaluate((path) => window.__projectGithub.files.has(`website-launch/${path}`), path)).toBe(true);
});

test('a project moves between OneDrive and GitHub with board and diagrams intact', async ({ page }) => {
  await fake(page);
  await page.addInitScript({ content: `(${onedrive.install.toString()})(window, { browser: true });` });
  await newBoard(page);
  await quickAdd(page, 'Moves together');
  await openCardDialog(page, 'AO-001');
  await page.locator('#cardDiagramDraw').click();
  await expect(page.locator('#studioCanvas')).toBeVisible();
  await drawRectangle(page, [0, 0], [120, 60], 'Moves in a picture');
  await page.evaluate(async (pack) => {
    const model = window.LedgerBoardDiagramAssets.loadIconStore();
    model.registerDeviceIconPack(pack);
    await model.createIconDeviceStore({ standalone: true }).write('azure', pack);
    window.LedgerBoardStudio.store.insertShape('azure-icons.key-vault', { box: [240, 0, 112, 104], text: 'Key Vault' });
  }, iconPack());
  await expect.poll(() => page.evaluate(async (path) => {
    const store = window.LedgerBoardProjectStorage.createStore(window.indexedDB);
    const source = (await store.active()) ? await store.read((await store.active()).id, path) : null;
    return source ? JSON.parse(source).shapes[0].geometry[0].svg : null;
  }, iconPath)).toBe(iconArt);
  await page.locator('#startNav').getByRole('link', { name: 'Board' }).click();
  await page.locator('#draftSaveShortcut').click();
  await page.locator('#projectPlaceName').fill('Together');
  await page.locator('#projectPlaceOneDrive').click();
  await expect(page.locator('#saveStateLabel')).toHaveText('Saved to OneDrive');
  await boardAction(page, '#projectPlaceButton');
  await page.locator('#projectPlaceGithub').click();
  await expect(page.locator('#projectGithubFolder')).toHaveValue('together');
  await page.locator('#projectGithubSave').click();
  await expect(page.locator('#projectPlaceDialog')).toBeHidden();
  await expect(page.locator('#saveStateLabel')).toHaveText('Saved to GitHub');
  expect(await page.evaluate(() => window.__projectGithub.files.get('together/BOARD.md'))).toContain('Moves together');
  const githubDiagram = await page.evaluate(() => [...window.__projectGithub.files].find(([path]) => path.startsWith('together/diagrams/') && path.endsWith('.ledgerdraw'))?.[1]);
  expect(githubDiagram).toContain('Moves in a picture');
  expect(githubDiagram).toContain('AO-001');
  expect(githubDiagram).toContain('azure-icons.key-vault');
  const githubPack = await page.evaluate((path) => window.__projectGithub.files.get(`together/${path}`), iconPath);
  expect(JSON.parse(githubPack)).toMatchObject({ iconSet: { provider: 'azure', fragment: true }, shapes: [{ id: 'key-vault', geometry: [{ svg: iconArt }] }] });
  await boardAction(page, '#projectPlaceButton');
  await page.locator('#projectPlaceOneDrive').click();
  await expect(page.locator('#projectPlaceDialog')).toBeHidden();
  await expect(page.locator('#saveStateLabel')).toHaveText('Saved to OneDrive');
  expect(await page.evaluate(() => window.__projectDrive.files()['Apps/LedgerBoard/Together/BOARD.md'])).toContain('Moves together');
  expect(await page.evaluate(() => window.__projectGithub.files.get('together/BOARD.md'))).toContain('Moves together');
  const driveDiagram = await page.evaluate(() => Object.entries(window.__projectDrive.files()).find(([path]) => path.startsWith('Apps/LedgerBoard/Together/diagrams/') && path.endsWith('.ledgerdraw'))?.[1]);
  expect(driveDiagram).toBe(githubDiagram);
  expect(await page.evaluate((path) => window.__projectDrive.files()[`Apps/LedgerBoard/Together/${path}`], iconPath)).toBe(githubPack);
});

test('a GitHub project moves to this computer without losing its board, diagram or GitHub copy', async ({ page }) => {
  await installDiagramFolder(page);
  await fake(page);
  await newBoard(page);
  await quickAdd(page, 'Still together');
  await openCardDialog(page, 'AO-001');
  await page.locator('#cardDiagramDraw').click();
  await drawRectangle(page, [0, 0], [120, 60], 'Together on disk');
  await page.locator('#startNav').getByRole('link', { name: 'Board' }).click();
  await save(page);
  await boardAction(page, '#projectPlaceButton');
  await page.locator('#projectPlaceComputer').click();
  await expect(page.locator('#projectPlaceDialog')).toBeHidden();
  await expect(page.locator('#toastRegion')).toContainText('The copy in GitHub stays where it was.');
  const board = await page.evaluate(async () => {
    const directory = await (await navigator.storage.getDirectory()).getDirectoryHandle('workspace');
    return (await (await directory.getFileHandle('BOARD.md')).getFile()).text();
  });
  expect(board).toContain('Still together');
  const diagrams = await readDiagramFolder(page);
  expect(diagrams.some(([, source]) => source?.includes('Together on disk') && source.includes('AO-001'))).toBe(true);
  expect(await page.evaluate(() => window.__projectGithub.files.get('website-launch/BOARD.md'))).toContain('Still together');
  expect(await page.evaluate(() => [...window.__projectGithub.files].some(([path, source]) => path.endsWith('.ledgerdraw') && source.includes('Together on disk')))).toBe(true);
});

for (const [width, theme] of [[1280, 'light'], [1280, 'dark'], [390, 'light'], [390, 'dark']]) {
  test(`GitHub repository selection remains accessible at ${width}px in ${theme}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 860 });
    await page.emulateMedia({ colorScheme: theme });
    await fake(page, { repositories: [
      { fullName: 'your-name/website', private: true, defaultBranch: 'main', push: true },
      { fullName: 'your-name/notes', private: true, defaultBranch: 'main', push: true },
      { fullName: 'your-team/handbook', private: false, defaultBranch: 'main', push: true },
    ] });
    await newBoard(page);
    await page.evaluate((theme) => window.LedgerBoardEntry.theme(theme === 'dark'), theme);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await boardAction(page, '#projectRenameButton');
    await page.locator('#projectRenameName').fill('Website launch');
    await page.locator('#projectRenameForm').getByRole('button', { name: 'Rename' }).click();
    await expect(page.locator('#projectName')).toHaveText('Website launch');
    await page.evaluate(() => document.fonts.ready);
    await page.locator('#draftSaveShortcut').click();
    const dialog = page.locator('#projectPlaceDialog');
    await expect(dialog).toBeVisible();
    if (process.env.LEDGERBOARD_VISUAL) await page.screenshot({ path: testInfo.outputPath(`place-${width}-${theme}.png`) });
    await dialog.locator('#projectPlaceGithub').click();
    await expect(dialog.getByRole('radio', { name: 'your-name/website, Private' })).not.toBeChecked();
    await dialog.getByRole('radio', { name: 'your-name/website, Private' }).check();
    await expect(dialog.getByRole('button', { name: 'Save here' })).toBeVisible();
    await expect(dialog.getByRole('heading', { name: 'Where should this project live?' })).toBeInViewport();
    const rect = await dialog.boundingBox();
    expect(rect.x).toBeGreaterThanOrEqual(0);
    expect(rect.x + rect.width).toBeLessThanOrEqual(width);
    if (process.env.LEDGERBOARD_VISUAL) await page.screenshot({ path: testInfo.outputPath(`github-${width}-${theme}.png`) });
    await dialog.getByRole('button', { name: 'Close' }).click();
    await boardAction(page, '#connectButton');
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('#projectOpenLocal .project-open-row')).toHaveCount(1);
    await expect(dialog.locator('#projectPlaceComputer')).toHaveAttribute('aria-current', 'true');
    if (process.env.LEDGERBOARD_VISUAL) await page.screenshot({ path: testInfo.outputPath(`open-${width}-${theme}.png`) });
  });
}
