import { expect, test } from '@playwright/test';
import { openBoard } from './helpers.mjs';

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
  await page.evaluate(() => window.ledgerboardHarness.replaceSources({ boardSource: window.ledgerboardHarness.boardSource().replace('## Inbox\n\n- [ ] AO-001 — Missing the rest of the columns · P2 · area:ledgerboard', '## Inbox\n\n<!-- empty -->') }));
  await page.locator('#welcomeRetryButton').click();
  await expect(page.locator('#welcomePanel')).toBeVisible();
  await expect(page.locator('#toastRegion .toast')).toHaveCount(0);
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
