import { expect, test } from '@playwright/test';

import {
  diagramSource, hostPaths, hostSource, menuItem, openDiagrams, openFromTree, openPath, parseDiagram, tree, treeItem, treeNames, watchErrors,
} from './studio-chrome-fixture.mjs';

function home(page) {
  return page.locator('#studioHome');
}

function linkedSeed() {
  return [
    { path: 'Checkout.ledgerdraw', source: diagramSource('checkout', 'Checkout', { tickets: ['AO-001', 'AO-002', 'AO-999'] }) },
    { path: 'Unrelated.ledgerdraw', source: diagramSource('unrelated', 'Unrelated') },
  ];
}

async function showFolders(page) {
  if (await tree(page).isVisible()) return;
  await page.getByTestId('topbar-more').click();
  await menuItem(page, 'Folders').click();
}

/** Loads the board with a seeded diagrams folder and stays on the board view. */
async function openBoardWith(page, seed) {
  const errors = watchErrors(page);
  await page.goto('/');
  await expect(page.locator('#welcomePanel')).toBeHidden();
  await page.evaluate((list) => window.ledgerboardHarness.seedDiagramTree(list), seed);
  return errors;
}

async function showLinkedDiagrams(page, cardId) {
  if (!await page.locator('#boardView').isVisible()) await page.locator('.view-tab[data-view="board"]').click();
  await page.locator(`[data-card-id="${cardId}"]`).press('Shift+F10');
  await page.getByRole('menuitem', { name: 'Linked diagrams' }).click();
  await expect(page.locator('#diagramsView')).toBeVisible();
  await expect(tree(page).locator('[data-testid="tree-ticket-filter"]')).toContainText(cardId);
  const folders = home(page).getByRole('button', { name: 'Folders', exact: true });
  if (await folders.getAttribute('aria-expanded') !== 'true') await folders.click();
}

test.describe('Studio ticket links', () => {
  test('finds linked diagrams from a ticket and creates a linked file without editing the board', async ({ page }) => {
    const errors = await openBoardWith(page, linkedSeed());
    await showLinkedDiagrams(page, 'AO-001');
    await expect.poll(() => treeNames(page)).toEqual(['Checkout']);
    await expect(home(page).locator('[data-testid="home-ticket"]')).toContainText('AO-001');
    await expect(home(page).locator('.studio-home__card-name')).toHaveText(['Checkout']);
    await expect(home(page).getByTestId('home-card')).toHaveCount(1);
    await expect(home(page).getByRole('region', { name: 'Linked diagrams', exact: true })).toHaveCount(1);

    await treeItem(page, 'Checkout').click();
    await expect(home(page)).toBeHidden();
    const chips = page.locator('[data-testid="topbar-tickets"]');
    await expect(chips.locator('[data-ticket]')).toHaveCount(2);
    await expect(chips.locator('[data-ticket="AO-001"]')).toBeEnabled();
    await chips.getByRole('button', { name: '+1' }).click();
    await expect(menuItem(page, 'AO-999 (ticket not found on this board)')).toBeDisabled();
    await page.keyboard.press('Escape');

    await page.getByTestId('topbar-home').click();
    await expect(page.locator('#boardView')).toBeVisible();
    await expect(page.locator('[data-card-id="AO-001"]')).toBeFocused();

    await showLinkedDiagrams(page, 'AO-001');
    await expect(home(page)).toBeVisible();
    await home(page).locator('[data-testid="home-new-linked"]').click();
    await expect(page.locator('[data-testid="topbar-title"]')).toHaveText('AO-001 diagram');
    await expect.poll(() => hostPaths(page)).toContain('AO-001 diagram.ledgerdraw');
    await expect.poll(async () => parseDiagram(await hostSource(page, 'AO-001 diagram.ledgerdraw')).tickets).toEqual(['AO-001']);
    await expect(page.locator('[data-testid="topbar-tickets"] [data-ticket]')).toHaveText([/^AO-001 /]);
    await showFolders(page);
    await expect.poll(() => treeNames(page)).toEqual(['AO-001 diagram', 'Checkout']);
    await expect(page.locator('#unsavedIndicator')).toBeHidden();
    expect(errors).toEqual([]);
  });

  test('opens a ticket from a topbar chip and clears the ticket filter', async ({ page }) => {
    const errors = await openBoardWith(page, linkedSeed());
    await showLinkedDiagrams(page, 'AO-002');
    await tree(page).locator('[data-testid="tree-ticket-clear"]').click();
    await expect(tree(page).locator('[data-testid="tree-ticket-filter"]')).toBeHidden();
    await expect.poll(() => treeNames(page)).toEqual(['Checkout', 'Unrelated']);

    await showLinkedDiagrams(page, 'AO-002');
    await home(page).locator('[data-testid="home-show-all"]').click();
    await expect(home(page).locator('.studio-home__card-name')).toHaveText(['Checkout', 'Unrelated']);

    await treeItem(page, 'Checkout').click();
    await page.locator('[data-testid="topbar-tickets"] [data-ticket="AO-002"]').click();
    await expect(page.locator('#cardDialog')).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('ticket numbers stay on one line in the link list', async ({ page }) => {
    const errors = await openDiagrams(page, { seed: [{ path: 'Checkout.ledgerdraw', source: diagramSource('checkout', 'Checkout') }] });
    await openFromTree(page, 'Checkout');
    await page.getByTestId('topbar-link-tickets').click();
    const list = page.locator('.studio-ticket-links');
    await expect(list.getByText('Which tickets should show it?', { exact: true })).toBeVisible();
    const number = list.locator('.studio-ticket-number').filter({ hasText: 'AO-001' });
    await expect(number).toHaveCSS('white-space', 'nowrap');
    expect(await number.evaluate(element => ({ width: element.clientWidth, content: element.scrollWidth, lines: element.getClientRects().length })))
      .toMatchObject({ lines: 1 });
    expect(errors).toEqual([]);
  });

  test('keeps the ticket filter tidy when the ticket leaves the board', async ({ page }) => {
    const errors = await openBoardWith(page, linkedSeed());
    await showLinkedDiagrams(page, 'AO-002');
    await page.evaluate(() => {
      const harness = window.ledgerboardHarness;
      harness.externalWrite({ boardSource: harness.boardSource().replace(/^- \[[ x]\] AO-002\b[^\n]*\n(?:[ \t]+[^\n]*\n)*/m, '') });
    });
    const filter = tree(page).locator('[data-testid="tree-ticket-filter"]');
    await expect(filter).toContainText('AO-002 (not on this board)');
    await expect(filter.locator('button')).toHaveCount(1);
    await expect(filter).not.toContainText('null');
    expect(errors).toEqual([]);
  });

  test('offers a linked diagram when nothing links to the ticket yet', async ({ page }) => {
    const errors = await openBoardWith(page, linkedSeed());
    await showLinkedDiagrams(page, 'AO-003');
    await expect(home(page).locator('[data-testid="home-state-no-linked"]')).toContainText('Nothing linked to AO-003 yet');
    await expect(page.locator('#diagramsView .studio-btn--primary:visible')).toHaveCount(1);
    await expect(home(page).locator('[data-testid="home-new-linked"]')).toHaveClass(/studio-btn--primary/);
    await expect.poll(() => treeNames(page)).toEqual([]);
    await tree(page).locator('[data-testid="tree-new-linked"]').click();
    await expect(page.locator('[data-testid="topbar-title"]')).toHaveText('AO-003 diagram');
    await expect.poll(async () => parseDiagram(await hostSource(page, 'AO-003 diagram.ledgerdraw') ?? '{}').tickets)
      .toEqual(['AO-003']);
    expect(errors).toEqual([]);
  });

  test('reveals and opens a diagram the host asks to show', async ({ page }) => {
    const errors = await openBoardWith(page, linkedSeed());
    await page.evaluate(() => window.ledgerboardHarness.showDiagrams());
    await expect(page.locator('#diagramsView')).toBeVisible();
    await expect(home(page)).toBeVisible();

    await page.locator('.view-tab[data-view="board"]').click();
    await expect(page.locator('#boardView')).toBeVisible();
    await page.evaluate(() => {
      const entry = window.ledgerboardHarness.diagramTree().find((item) => item.path === 'Unrelated.ledgerdraw');
      window.ledgerboardHarness.showDiagrams({ fileId: entry.fileId, name: 'Unrelated.ledgerdraw' });
    });
    await expect(page.locator('#diagramsView')).toBeVisible();
    await expect(page.locator('[data-testid="topbar-title"]')).toHaveText('Unrelated');
    expect(await openPath(page)).toBe('Unrelated.ledgerdraw');
    await showFolders(page);
    await expect(treeItem(page, 'Unrelated')).toHaveAttribute('aria-selected', 'true');
    expect(errors).toEqual([]);
  });
});

test('opens the direct Pages diagram address in an authorized folder and keeps it offline', async ({ page, context }) => {
  const sources = [
    ['Different from id.ledgerdraw', diagramSource('checkout', 'Checkout')],
    ['Second.ledgerdraw', diagramSource('another', 'Another')],
  ];
  await page.addInitScript(() => {
    window.FileSystemDirectoryHandle.prototype.queryPermission = async () => 'granted';
  });
  await page.goto('/pwa/');
  await page.evaluate(async (files) => {
    const origin = await navigator.storage.getDirectory();
    const root = await origin.getDirectoryHandle('workspace', { create: true });
    const directory = await root.getDirectoryHandle('diagrams', { create: true });
    for (const [name, source] of files) {
      const handle = await directory.getFileHandle(name, { create: true });
      const writable = await handle.createWritable();
      await writable.write(source);
      await writable.close();
    }
    await new Promise((resolve, reject) => {
      const request = indexedDB.open('ledgerboard-standalone', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('directory');
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const transaction = request.result.transaction('directory', 'readwrite');
        transaction.objectStore('directory').put({ handle: root }, 'diagram-directory');
        transaction.objectStore('directory').put({ handle: root }, 'selected-directory');
        transaction.oncomplete = () => { request.result.close(); resolve(); };
        transaction.onerror = () => reject(transaction.error);
      };
    });
  }, sources);
  await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null)).toBe(true);

  const errors = watchErrors(page);
  await page.goto('/pwa/diagram/#d=checkout');
  const title = page.locator('[data-testid="topbar-title"]');
  await expect(title).toHaveText('Different from id');
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', 'https://ledgerboard.app/diagram/');
  await context.setOffline(true);
  await page.reload();
  await expect(title).toHaveText('Different from id');
  await showFolders(page);
  await expect(treeItem(page, 'Different from id')).toHaveAttribute('aria-selected', 'true');

  await treeItem(page, 'Second').click();
  await expect(title).toHaveText('Second');
  await expect(page).toHaveURL(/\/diagram\/#d=another$/);

  await page.locator('[data-testid="topbar-more"]').click();
  await menuItem(page, 'Import Mermaid…').click();
  await expect(page.locator('#diagramTransfer')).toBeVisible();
  await page.goBack();
  await expect(page.locator('#diagramTransfer')).toBeHidden();
  await expect(page).toHaveURL(/\/diagram\/#d=another$/);
  await expect(title).toHaveText('Second');
  await page.goBack();
  await expect(page).toHaveURL(/\/diagram\/#d=checkout$/);
  await expect(title).toHaveText('Different from id');
  expect(errors).toEqual([]);
});
