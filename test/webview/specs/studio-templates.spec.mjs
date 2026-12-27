import { expect, test } from '@playwright/test';

import { diagramSource, hostSource, libraryEntries, lowContrastText, menuItem, openDiagrams, openFromTree, openPath, parseDiagram, treeItem } from './studio-chrome-fixture.mjs';

const home = page => page.locator('#studioHome');
const gallery = page => page.locator('dialog.studio-start-dialog[open]');
const card = (page, name) => gallery(page).getByRole('button', { name, exact: true });
const title = page => page.getByTestId('topbar-title');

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
