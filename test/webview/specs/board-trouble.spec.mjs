import { expect, test } from '@playwright/test';
import { openBoard } from './helpers.mjs';
import { createBundle } from '../harness/bundle.mjs';

const model = (await import('../../../src/webview/board-model.js')).default;

test('an unreadable board has one plain page and retries its files without a save warning', async ({ page }) => {
  await openBoard(page, { scenario: 'invalid' });
  const panel = page.locator('#welcomePanel');
  await expect(panel).toBeVisible();
  await expect(page.locator('#welcomeTitle')).toHaveText('BOARD.md has a mistake');
  await expect(page.locator('#welcomeCopy')).toContainText('columns');
  await expect(page.locator('#welcomeCopy')).toContainText('Nothing was changed.');
  await expect(page.locator('#welcomeDetails')).toHaveJSProperty('open', false);
  await expect(page.locator('#welcomeDetails')).toContainText('Expected five board columns');
  await expect(page.locator('#toastRegion .toast')).toHaveCount(0);
  await expect(page.locator('#saveState')).toBeHidden();
  await expect(page.locator('#statusMessage')).toHaveText('');
  await expect(page.locator('#kanbanBoard .kanban-column')).toHaveCount(0);
  await expect(page.locator('#welcomeRetryButton')).toBeFocused();
  await expect(page.locator('#welcomeNewBoardButton')).toBeHidden();
  await expect(panel.locator('h2:visible')).toHaveCount(1);
  await expect(panel.locator('.welcome-actions button:visible')).toHaveText(['Try again', 'Open BOARD.md', 'See the repair']);
  await expect(page.locator('#repairButton')).toBeHidden();
  await page.evaluate((sources) => window.ledgerboardHarness.replaceSources(sources), createBundle(model));
  await page.locator('#welcomeRetryButton').click();
  await expect(page.locator('#welcomePanel')).toBeHidden();
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Confirm research themes');
  await expect(page.locator('#toastRegion .toast')).toHaveCount(0);
});

test('the open action names the damaged file and carries its physical line', async ({ page }) => {
  await openBoard(page, { scenario: 'invalid' });
  const source = createBundle(model).configSource;
  const broken = source.replace('"name": "Harness workspace",', '"name": "Harness workspace"');
  const physicalLine = broken.split('\n').findIndex((line) => line.includes('"name": "Harness workspace"')) + 1;
  expect(physicalLine).toBeGreaterThan(0);
  await page.evaluate((configSource) => {
    window.ledgerboardHarness.replaceSources({ configSource });
    window.ledgerboardHarness.load();
  }, broken);
  await expect(page.locator('#welcomeConnectButton')).toHaveText('Open KANBAN-CONFIG.md');
  await expect(page.locator('#welcomeLine i')).toHaveText(String(physicalLine));
  await page.locator('#welcomeConnectButton').click();
  expect(await page.evaluate(() => window.ledgerboardHarness.lastPosted('openBoardFile'))).toMatchObject({
    fileName: 'KANBAN-CONFIG.md', line: physicalLine,
  });
});

test('late folder messages cannot restore the old guide or extra buttons on a failed board', async ({ page }) => {
  await page.goto('/?standalone=1#board');
  await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: {
    type: 'loadError', code: 'missing-bundle-file', fileName: 'BOARD.md', folderName: 'my-project', message: 'BOARD.md is missing.',
  } })));
  await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: {
    type: 'directoryState', canChoose: true, canPersist: true, permission: 'granted', folderName: 'my-project',
  } })));
  const panel = page.locator('#welcomePanel');
  await expect(panel).toHaveAttribute('data-state', 'error');
  await expect(panel.locator('h2:visible, h3:visible')).toHaveText(['BOARD.md is missing from my-project']);
  await expect(panel.locator('.welcome-actions button:visible')).toHaveText(['Try again', 'Choose another folder']);
  await expect(page.locator('#folderPermissionGuide')).toBeHidden();
  await expect(page.locator('#welcomeNewBoardButton')).toBeHidden();
});

test('a missing folder puts its main action first in the page and Tab order', async ({ page }) => {
  await page.goto('/?standalone=1#board');
  await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: {
    type: 'loadError', code: 'folder-not-found', folderName: 'garden', message: 'garden cannot be found.',
  } })));
  const actions = page.locator('#welcomePanel .welcome-actions button:visible');
  await expect(actions).toHaveText(['Choose the folder', 'Try again']);
  await expect(page.locator('#welcomeConnectButton')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.locator('#welcomeRetryButton')).toBeFocused();
  await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: {
    type: 'loadError', code: 'missing-bundle-file', fileName: 'BOARD.md', folderName: 'garden', message: 'BOARD.md is missing.',
  } })));
  await expect(actions).toHaveText(['Try again', 'Choose another folder']);
});

test('a long detail line stays inside its phone box and scrolls there', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openBoard(page, { scenario: 'invalid' });
  const line = `  - **Description:** ${'A long line that stays in the file and scrolls inside its box. '.repeat(8)}`;
  const source = createBundle(model).boardSource.replace('    - **Description:** Consolidate interview findings into three launch themes.', line);
  await page.evaluate((boardSource) => {
    window.ledgerboardHarness.replaceSources({ boardSource });
    window.ledgerboardHarness.load();
  }, source);
  await expect(page.locator('#welcomeLine span')).toContainText('A long line');
  const geometry = await page.locator('#welcomeLine').evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const copy = document.getElementById('welcomeCopy').getBoundingClientRect();
    return { left: rect.left, right: rect.right, width: rect.width, copyWidth: copy.width,
      scroll: element.scrollWidth, client: element.clientWidth, overflow: getComputedStyle(element).overflowX };
  });
  expect(geometry.left).toBeGreaterThanOrEqual(0);
  expect(geometry.right).toBeLessThanOrEqual(390);
  expect(Math.abs(geometry.width - geometry.copyWidth)).toBeLessThanOrEqual(1);
  expect(geometry.scroll).toBeGreaterThan(geometry.client);
  expect(geometry.overflow).toBe('auto');
});

test('missing files use the same page and keep diagrams reachable', async ({ page }) => {
  await openBoard(page, { scenario: 'invalid' });
  await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { type: 'loadError', code: 'missing-bundle-file',
    fileName: 'BOARD.md', folderName: 'my-project', message: 'BOARD.md is missing.' } })));
  await expect(page.locator('#welcomeTitle')).toHaveText('BOARD.md is missing from my-project');
  await expect(page.locator('#welcomeCopy')).toContainText('Nothing was changed.');
  await expect(page.locator('#welcomeRetryButton')).toBeVisible();
  await expect(page.locator('#welcomeConnectButton')).toBeVisible();
  await expect(page.locator('#welcomeNewBoardButton')).toBeHidden();
  await expect(page.locator('#welcomeSampleButton')).toBeHidden();
  await expect(page.locator('#welcomeOneDriveButton')).toBeHidden();
  await expect(page.locator('#diagramsTab')).toBeVisible();
});

test('a Git conflict is shown in plain words and is never offered for Normalize', async ({ page }) => {
  await openBoard(page, { scenario: 'invalid' });
  const source = createBundle(model).boardSource.replace('## Inbox', '<<<<<<< ours\n## Inbox');
  await page.evaluate((boardSource) => {
    window.ledgerboardHarness.replaceSources({ boardSource });
    window.ledgerboardHarness.load();
  }, source);
  await expect(page.locator('#welcomeTitle')).toContainText('BOARD.md has an open Git conflict');
  await expect(page.locator('#welcomeCopy')).toContainText('Two versions of the same place stand in the file.');
  await expect(page.locator('#welcomeLine span')).toHaveText('<<<<<<< ours');
  await expect(page.locator('#welcomeNormalizeButton')).toBeHidden();
});

test('a duplicate description shows its second line and is not offered for Normalize', async ({ page }) => {
  await openBoard(page, { scenario: 'invalid' });
  const source = createBundle(model).boardSource.replace('    - **Description:** Consolidate interview findings into three launch themes.', '    - **Description:** Consolidate interview findings into three launch themes.\n    - **Description:** Keep these words.');
  await page.evaluate((boardSource) => {
    window.ledgerboardHarness.replaceSources({ boardSource });
    window.ledgerboardHarness.load();
  }, source);
  await expect(page.locator('#welcomeCopy')).toContainText('has two descriptions');
  await expect(page.locator('#welcomeLine span')).toHaveText('    - **Description:** Keep these words.');
  await expect(page.locator('#welcomeNormalizeButton')).toBeHidden();
});
