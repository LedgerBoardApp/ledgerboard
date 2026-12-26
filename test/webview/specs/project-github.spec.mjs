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

async function fake(page, options = {}) {
  await page.addInitScript({ content: `(${install.toString()})(window, ${JSON.stringify(options)});` });
}

async function newBoard(page) {
  await page.goto('/?standalone=1#board');
  await page.locator('#welcomeNewBoardButton').click();
  await expect(page.locator('#saveStatePhrase')).toHaveText('Only in this browser');
}

async function choose(page, name = 'Website launch') {
  await page.locator('#draftSaveShortcut').click();
  const dialog = page.locator('#projectPlaceDialog');
  await expect(dialog).toBeVisible();
  if (await page.locator('#projectPlaceName').isVisible()) await page.locator('#projectPlaceName').fill(name);
  await page.locator('#projectPlaceGithub').click();
  await expect(dialog.getByRole('radio', { name: 'fixture/project, Private' })).toBeChecked();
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
  await expect(dialog.getByText('Anyone can see this project in a public repository.')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Save here' })).toBeDisabled();
  await dialog.getByRole('checkbox', { name: 'I understand anyone can see it.' }).check();
  await expect(dialog.getByRole('button', { name: 'Save here' })).toBeEnabled();
  await dialog.getByRole('textbox', { name: 'Folder' }).fill('team/website');
  await dialog.locator('#projectGithubBranchDetails summary').click();
  await expect(dialog.getByRole('combobox', { name: 'Branch' })).toHaveValue('main');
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
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(page.locator('.kanban-card')).toContainText('Still here');
  expect(await page.evaluate(() => window.__projectGithub.commits.length)).toBe(0);
});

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
  await expect(diagrams.getByRole('button', { name: /^Open Diagram / })).toHaveCount(60);
  await expect(diagrams.getByRole('button', { name: 'Open Diagram 59', exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.__projectGithub.files.get('work/diagrams/Diagram 0.ledgerdraw'))).toContain('AO-001');
});

test('GitHub batches edits, exposes Save now and reports a protected branch without losing work', async ({ page }) => {
  await fake(page);
  await newBoard(page);
  await save(page);
  await quickAdd(page, 'A later ticket');
  await expect(page.locator('#saveStateLabel')).toHaveText('Saves in a moment');
  await expect.poll(() => page.evaluate(() => window.__projectGithub.commits.length)).toBe(1);
  await page.evaluate(() => { window.__projectGithub.fail = 'protected'; });
  await boardAction(page, '#projectSaveButton');
  await expect(page.locator('#saveStateAction')).toHaveAccessibleName('This branch is protected. Choose another branch or place to save.');
  await page.locator('#saveStateAction').click();
  const dialog = page.locator('#projectPlaceDialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('#projectGithubBranchDetails')).toHaveAttribute('open', '');
  await expect(page.locator('.kanban-card')).toContainText('A later ticket');
  await page.evaluate(() => { window.__projectGithub.fail = null; });
  await dialog.getByRole('combobox', { name: 'Branch' }).selectOption('feature/work');
  await dialog.getByRole('button', { name: 'Save here' }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => page.evaluate(() => window.__projectGithub.commits.length)).toBe(2);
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
  await boardAction(page, '#projectPlaceButton');
  await page.locator('#projectPlaceOneDrive').click();
  await expect(page.locator('#projectPlaceDialog')).toBeHidden();
  await expect(page.locator('#saveStateLabel')).toHaveText('Saved to OneDrive');
  expect(await page.evaluate(() => window.__projectDrive.files()['Apps/LedgerBoard/Together/BOARD.md'])).toContain('Moves together');
  expect(await page.evaluate(() => window.__projectGithub.files.get('together/BOARD.md'))).toContain('Moves together');
  const driveDiagram = await page.evaluate(() => Object.entries(window.__projectDrive.files()).find(([path]) => path.startsWith('Apps/LedgerBoard/Together/diagrams/') && path.endsWith('.ledgerdraw'))?.[1]);
  expect(driveDiagram).toBe(githubDiagram);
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
    await expect(dialog.getByRole('radio', { name: 'your-name/website, Private' })).toBeChecked();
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
