import { createRequire } from 'node:module';

import { expect, test } from '@playwright/test';

import { diagramSource, hostSource, libraryEntries, lowContrastText, menuItem, openDiagrams, openFromTree, openPath, parseDiagram, treeItem } from './studio-chrome-fixture.mjs';

const { shapePackFixture } = createRequire(import.meta.url)('../../fixtures/diagram-fixtures.js');
const home = page => page.locator('#studioHome');
const gallery = page => page.locator('dialog.studio-start-dialog[open]');
const card = (page, name) => gallery(page).getByRole('button', { name, exact: true });
const title = page => page.getByTestId('topbar-title');

async function watchStartingPreviews(page) {
  await page.addInitScript(() => {
    const counts = window.__startingPreviews = { home: {}, dialog: {}, other: {}, lists: 0 };
    const seen = new WeakSet();
    new window.MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (!(node instanceof Element)) continue;
          const scope = (record.target.closest?.('#studioHome') || node.closest?.('#studioHome')) ? 'home'
            : (record.target.closest?.('dialog') || node.closest?.('dialog')) ? 'dialog' : 'other';
          for (const preview of [node, ...node.querySelectorAll('.studio-start-preview')]) {
            if (!preview.matches('.studio-start-preview') || preview.classList.contains('studio-start-wait') || seen.has(preview)) continue;
            seen.add(preview);
            const id = preview.closest('[data-start]')?.dataset.start;
            if (id) counts[scope][id] = (counts[scope][id] ?? 0) + 1;
          }
        }
      }
    }).observe(document, { subtree: true, childList: true });
    window.addEventListener('message', (event) => {
      if (event.data?.type === 'diagramResult' && Array.isArray(event.data.providers)) counts.lists++;
    });
  });
}

const previewCounts = (page, scope) => page.evaluate((scope) => window.__startingPreviews[scope], scope);
const settlePreviews = (page) => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

test('New diagram on the start page draws no starting cards while opening the canvas', async ({ page }) => {
  await watchStartingPreviews(page);
  await page.goto('/?standalone');
  await expect(page.locator('#startNewDiagramButton')).toBeVisible();
  await page.locator('#startNewDiagramButton').click();
  await expect(page.locator('#studioCanvas')).toBeVisible();
  await expect(page.locator('#studioHome')).toBeHidden();
  await settlePreviews(page);
  expect(await previewCounts(page, 'home')).toEqual({});
  expect(await previewCounts(page, 'dialog')).toEqual({});
  await page.getByTestId('topbar-home').click();
  await expect(home(page).getByTestId('home-card')).toHaveCount(1);
  await home(page).getByRole('button', { name: 'New diagram', exact: true }).click();
  await expect(gallery(page).locator('.studio-start-card')).toHaveCount(17);
  await expect.poll(async () => Object.keys(await previewCounts(page, 'dialog')).length).toBe(17);
});

test('the empty gallery draws every starting card once when this device has no icon sets', async ({ page }) => {
  await watchStartingPreviews(page);
  const errors = await openDiagrams(page);
  await expect(home(page).locator('.studio-start-card')).toHaveCount(17);
  await expect.poll(() => page.evaluate(() => window.__startingPreviews.lists)).toBeGreaterThan(0);
  await settlePreviews(page);
  expect(Object.values(await previewCounts(page, 'home'))).toEqual(Array(17).fill(1));
  expect(await previewCounts(page, 'dialog')).toEqual({});
  expect(errors).toEqual([]);
});

test('a stored cloud set draws only its starting previews once after the device answers', async ({ page }) => {
  const pack = shapePackFixture('azure-icons', { name: 'Azure icons', iconSet: { provider: 'azure' },
    categories: [{ id: 'security', name: 'Security' }], shapes: [{ id: 'key-vault', name: 'Key Vault', category: 'security',
      keywords: ['key', 'vault'], size: [18, 18], geometry: [{ svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 18"><path d="M0 0h18v18H0z"/></svg>' }] }] });
  await watchStartingPreviews(page);
  const errors = await openDiagrams(page, { prepare: async () => page.evaluate((pack) => window.ledgerboardHarness.seedDiagramIcons('azure', pack), pack) });
  await expect(home(page).locator('.studio-start-card')).toHaveCount(17);
  await expect(home(page).getByRole('checkbox', { name: 'Use official icons' })).toBeChecked();
  await expect.poll(() => page.evaluate(() => window.__startingPreviews.lists)).toBeGreaterThan(0);
  await settlePreviews(page);
  const counts = await previewCounts(page, 'home');
  expect(Object.keys(counts)).toHaveLength(17);
  expect(Object.values(counts)).toEqual(Array(17).fill(1));
  await home(page).getByRole('button', { name: 'New diagram', exact: true }).click();
  await expect(gallery(page).getByRole('checkbox', { name: 'Use official icons' })).toBeChecked();
  await expect(gallery(page).locator('[data-start="hosting-on-azure"] image')).toHaveCount(1);
  await settlePreviews(page);
  expect(Object.values(await previewCounts(page, 'dialog'))).toEqual(Array(17).fill(1));
  expect(errors).toEqual([]);
});

test('the open starting points notice an icon set added on this device', async ({ page }) => {
  const pack = shapePackFixture('azure-icons', { name: 'Azure icons', iconSet: { provider: 'azure' },
    categories: [{ id: 'security', name: 'Security' }], shapes: [{ id: 'key-vault', name: 'Key Vault', category: 'security',
      keywords: ['key', 'vault'], size: [18, 18], geometry: [{ svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 18"><path d="M0 0h18v18H0z"/></svg>' }] }] });
  await watchStartingPreviews(page);
  const errors = await openDiagrams(page);
  await expect(home(page).locator('.studio-start-card')).toHaveCount(17);
  await expect.poll(() => page.evaluate(() => window.__startingPreviews.lists)).toBeGreaterThan(0);
  await expect(home(page).getByRole('checkbox', { name: 'Use official icons' })).toHaveCount(0);
  await home(page).getByRole('button', { name: 'New diagram', exact: true }).click();
  await expect(gallery(page).getByRole('checkbox', { name: 'Use official icons' })).toHaveCount(0);
  await page.evaluate((pack) => {
    window.ledgerboardHarness.seedDiagramIcons('azure', pack);
    window.LedgerBoardStudio.store.emit('packs');
  }, pack);
  await expect(gallery(page).getByRole('checkbox', { name: 'Use official icons' })).toBeChecked();
  await expect(gallery(page).locator('[data-start="hosting-on-azure"] image')).toHaveCount(1);
  expect(errors).toEqual([]);
});

test('Home opens one grid of 17 starting points with pictures and keyboard focus', async ({ page }) => {
  const errors = await openDiagrams(page, { seed: libraryEntries() });
  await home(page).getByTestId('home-new').click();
  await expect(gallery(page)).toHaveAccessibleName('New diagram');
  await expect(card(page, 'Empty page')).toBeFocused();
  await expect(gallery(page).locator('.studio-start-card')).toHaveCount(17);
  await expect(gallery(page).locator('.studio-start-name')).toHaveText([
    'Empty page', 'Flowchart', 'Swimlanes', 'Decision tree', 'Sequence', 'Org chart', 'Site map', 'Screen sketch',
    'Web app on Azure', 'Hub and spoke network', 'AKS baseline', 'Chat with your documents', 'Web app on AWS',
    'Three-tier web app', 'Event-driven app', 'Web app on Google Cloud', 'Data pipeline',
  ]);
  await expect(gallery(page).locator('.studio-start-grid + *')).toHaveCount(0);
  await expect(gallery(page).getByRole('searchbox')).toHaveCount(0);
  await expect(gallery(page).getByText('More templates', { exact: true })).toHaveCount(0);
  const flow = card(page, 'Flowchart');
  await expect(flow.locator('svg.studio-start-thumb')).toBeVisible();
  await expect(flow.locator('svg.studio-start-thumb')).toContainText('Ready?');
  const lanes = card(page, 'Swimlanes').locator('svg.studio-start-thumb');
  for (const label of ['Customer', 'Support', 'Finance', 'Yes', 'No']) await expect(lanes).toContainText(label);
  for (const dark of [false, true]) {
    await page.evaluate(on => document.body.classList.toggle('vscode-dark', on), dark);
    await expect.poll(() => lowContrastText(page, '.studio-start-dialog')).toEqual([]);
  }
  await page.keyboard.press('ArrowRight');
  await expect(flow).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(card(page, 'Org chart')).toBeFocused();
  await page.keyboard.press('Home');
  await expect(card(page, 'Empty page')).toBeFocused();
  await page.keyboard.press('End');
  await expect(card(page, 'Data pipeline')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(gallery(page)).toHaveCount(0);
  await expect(home(page).getByTestId('home-new')).toBeFocused();
  expect(errors).toEqual([]);
});

test('the tree and top bar reach the same grid and copies stay independent in the current folder', async ({ page }) => {
  const errors = await openDiagrams(page, { seed: [...libraryEntries(), {
    path: 'Architecture/Swimlanes.ledgerdraw', source: diagramSource('taken', 'Swimlanes'),
  }] });
  await treeItem(page, 'Architecture, folder').click();
  const trigger = page.getByTestId('tree-new-menu');
  await trigger.focus();
  await trigger.press('Enter');
  await expect(menuItem(page, 'Empty page')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(menuItem(page, 'Starting points')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(card(page, 'Empty page')).toBeFocused();
  await card(page, 'Swimlanes').click();
  await expect(gallery(page)).toHaveCount(0);
  await expect(home(page)).toBeHidden();
  await expect.poll(() => openPath(page)).toBe('Architecture/Swimlanes 2.ledgerdraw');
  await expect(title(page)).toHaveText('Swimlanes 2');
  const first = parseDiagram(await hostSource(page, 'Architecture/Swimlanes 2.ledgerdraw'));
  expect(Object.values(first.pages.p1.objects).some(object => object.kind === 'group')).toBe(true);
  await expect(page.locator('#studioCanvas')).toBeFocused();
  await expect(page.locator('#studioAnnouncer')).toHaveText(/Created Swimlanes 2/);

  await page.getByTestId('topbar-home').click();
  await openFromTree(page, 'Checkout flow');
  await page.getByTestId('topbar-more').click();
  await expect(menuItem(page, 'New from template…')).toHaveCount(0);
  await menuItem(page, 'New diagram').click();
  await expect(card(page, 'Empty page')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('topbar-more')).toBeFocused();
  await page.getByTestId('topbar-home').click();
  await home(page).getByTestId('home-new').click();
  await card(page, 'Swimlanes').click();
  await expect.poll(() => openPath(page)).toBe('Swimlanes.ledgerdraw');
  const second = parseDiagram(await hostSource(page, 'Swimlanes.ledgerdraw'));
  expect(second.id).not.toBe(first.id);
  expect(second.pages.p1.objects).toEqual(first.pages.p1.objects);
  expect(errors).toEqual([]);
});

test('Add template page opens New page and adding it is undoable', async ({ page }) => {
  const errors = await openDiagrams(page, { seed: libraryEntries() });
  await openFromTree(page, 'Checkout flow');
  const add = page.getByRole('button', { name: 'Add template page' });
  await expect(add).toBeVisible();
  await add.click();
  const dialog = page.getByRole('dialog', { name: 'New page' });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.studio-start-card')).toHaveCount(17);
  await expect(dialog.getByRole('searchbox')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Decision tree', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('tab', { name: 'Decision tree' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tab', { name: 'Decision tree' })).toBeFocused();
  await expect(page.locator('#studioAnnouncer')).toHaveText('Added Decision tree page.');
  await expect.poll(() => page.evaluate(() => window.LedgerBoardStudio.store.getState().document.pageOrder.length)).toBe(2);
  await expect.poll(async () => parseDiagram(await hostSource(page, 'Checkout flow.ledgerdraw')).pageOrder.length).toBe(2);
  await page.getByTestId('topbar-undo').click();
  await expect(page.getByRole('tab', { name: 'Decision tree' })).toHaveCount(0);
  await expect(page.getByRole('tab', { name: 'Page 1' })).toHaveAttribute('aria-selected', 'true');
  await add.click();
  await dialog.getByRole('button', { name: 'Empty page', exact: true }).click();
  await expect(page.getByRole('tab', { name: 'Page 2' })).toHaveAttribute('aria-selected', 'true');
  expect(errors).toEqual([]);
});

test('Add template page stays disabled for a full or read-only diagram', async ({ page }) => {
  const errors = await openDiagrams(page, { seed: libraryEntries() });
  await openFromTree(page, 'Checkout flow');
  await page.evaluate(() => {
    const store = window.LedgerBoardStudio.store;
    store.host.setFile({ ...store.getState().file, readOnly: true });
  });
  await expect(page.getByRole('button', { name: 'Add template page' })).toBeDisabled();
  await page.evaluate(() => {
    const store = window.LedgerBoardStudio.store;
    store.host.setFile({ ...store.getState().file, readOnly: false });
    for (let index = 2; index <= 32; index++) store.addPage();
  });
  await expect(page.getByRole('button', { name: 'Add template page' })).toBeDisabled();
  expect(errors).toEqual([]);
});

test('a drawing added as a page fits the canvas like a new diagram', async ({ page }) => {
  const errors = await openDiagrams(page, { seed: libraryEntries(), viewport: { width: 1280, height: 720 } });
  await openFromTree(page, 'Checkout flow');
  await page.getByRole('button', { name: 'Add template page' }).click();
  await gallery(page).getByRole('button', { name: 'Swimlanes', exact: true }).click();
  await expect.poll(() => page.evaluate(() => {
    const host = document.getElementById('studioCanvasHost').getBoundingClientRect();
    const frame = document.querySelector('#studioScene [data-object-id="customer"]').getBoundingClientRect();
    return frame.left >= host.left + 12 && frame.right <= host.right - 12 && frame.top >= host.top && frame.bottom <= host.bottom;
  })).toBe(true);
  expect(errors).toEqual([]);
});
