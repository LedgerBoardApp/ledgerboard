import { expect, test } from '@playwright/test';

import { diagramSource, hostSource, libraryEntries, lowContrastText, menuItem, openDiagrams, openFromTree, openPath, parseDiagram, treeItem } from './studio-chrome-fixture.mjs';

const home = page => page.locator('#studioHome');
const gallery = page => page.locator('dialog.studio-templates-dialog[open]');
const search = page => gallery(page).getByRole('searchbox', { name: 'Search templates' });
const card = (page, name) => gallery(page).getByRole('button', { name, exact: true });
const title = page => page.getByTestId('topbar-title');

async function openGallery(page, from) {
  if (from === 'home') {
    await home(page).getByTestId('home-new').click();
    await gallery(page).getByText('More templates', { exact: true }).click();
    await page.keyboard.press('Tab');
  } else {
    if (from === 'tree') await page.getByTestId('tree-new-menu').click();
    if (from === 'topbar') {
      await page.getByTestId('topbar-more').click();
      await menuItem(page, 'New from template…').click();
    } else {
      await expect(menuItem(page, 'Blank diagram')).toBeVisible();
      await menuItem(page, 'New from template').click();
    }
  }
  await expect(gallery(page)).toBeVisible();
}

test('Home opens a grouped, searchable template gallery with rendered and memoized thumbnails', async ({ page }) => {
  const errors = await openDiagrams(page, { seed: libraryEntries() });
  await openGallery(page, 'home');
  await expect(search(page)).toBeFocused();
  await expect(gallery(page).locator('.studio-template-group')).toHaveCount(4);
  await expect(gallery(page).getByRole('heading', { name: 'Starters' })).toBeVisible();
  await expect(gallery(page).locator('.studio-template-card')).toHaveCount(11);
  const flow = card(page, 'Flowchart with decisions');
  await expect(flow.locator('svg.studio-template-thumb')).toBeVisible();
  await expect(flow.locator('svg.studio-template-thumb')).toContainText('Ready?');
  for (const dark of [false, true]) {
    await page.evaluate((on) => document.body.classList.toggle('vscode-dark', on), dark);
    await expect.poll(() => lowContrastText(page, '.studio-templates-dialog')).toEqual([]);
  }
  const first = await flow.locator('svg').innerHTML();

  await search(page).fill('network');
  await expect(gallery(page).locator('.studio-template-card')).toHaveCount(2);
  await expect(card(page, 'Network sketch')).toBeVisible();
  await expect(card(page, 'Network zones')).toBeVisible();
  await expect(page.locator('#studioAnnouncer')).toHaveText('2 templates match.');
  await search(page).fill('nothing here');
  await expect(gallery(page)).toContainText('No templates match');
  await expect(page.locator('#studioAnnouncer')).toHaveText('No templates match.');
  await search(page).press('Escape');
  await expect(search(page)).toHaveValue('');
  expect(await flow.locator('svg').innerHTML()).toBe(first);
  await expect(gallery(page).locator('.studio-template-card')).toHaveCount(11);
  await search(page).press('ArrowDown');
  await expect(card(page, 'Process flow')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(card(page, 'Service map')).toBeFocused();
  await page.keyboard.press('Home');
  await expect(card(page, 'Process flow')).toBeFocused();
  await page.keyboard.press('End');
  await expect(card(page, 'Org chart')).toBeFocused();
  await search(page).focus();
  await search(page).press('Escape');
  await expect(gallery(page)).toHaveCount(0);
  await expect(home(page).getByTestId('home-new')).toBeFocused();
  expect(errors).toEqual([]);
});

test('the gallery is keyboard accessible and creates in the current folder with unique names and fresh IDs', async ({ page }) => {
  const errors = await openDiagrams(page, { seed: [...libraryEntries(), {
    path: 'Architecture/Swimlane process.ledgerdraw', source: diagramSource('taken', 'Swimlane process'),
  }] });
  await treeItem(page, 'Architecture, folder').click();
  const trigger = page.getByTestId('tree-new-menu');
  await trigger.focus();
  await trigger.press('Enter');
  await expect(menuItem(page, 'Blank diagram')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(menuItem(page, 'New from template')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(search(page)).toBeFocused();
  await search(page).fill('swimlane');
  await search(page).press('ArrowDown');
  await expect(card(page, 'Swimlane process')).toBeFocused();
  await expect(card(page, 'Swimlane process')).toHaveCSS('outline-style', 'solid');
  await page.keyboard.press('Enter');
  await expect(gallery(page)).toHaveCount(0);
  await expect(home(page)).toBeHidden();
  await expect.poll(() => openPath(page)).toBe('Architecture/Swimlane process 2.ledgerdraw');
  await expect(title(page)).toHaveText('Swimlane process 2');
  await expect.poll(async () => parseDiagram(await hostSource(page, 'Architecture/Swimlane process 2.ledgerdraw')).title)
    .toBe('Swimlane process 2');
  const first = parseDiagram(await hostSource(page, 'Architecture/Swimlane process 2.ledgerdraw'));
  expect(first.title).toBe('Swimlane process 2');
  expect(Object.values(first.pages.p1.objects).some(object => object.kind === 'group')).toBe(true);
  await expect(page.locator('#studioCanvas')).toBeFocused();
  await expect(page.locator('#studioAnnouncer')).toHaveText(/Created Swimlane process 2/);

  await page.getByTestId('topbar-home').click();
  await openFromTree(page, 'Checkout flow');
  await page.getByTestId('topbar-home').click();
  await openGallery(page, 'home');
  await card(page, 'Swimlane process').click();
  await expect.poll(() => openPath(page)).toBe('Swimlane process.ledgerdraw');
  const second = parseDiagram(await hostSource(page, 'Swimlane process.ledgerdraw'));
  expect(second.id).not.toBe(first.id);
  expect(second.pages.p1.objects).toEqual(first.pages.p1.objects);
  expect(errors).toEqual([]);
});

test('the top bar and page tabs reach the gallery, and adding a template page is undoable', async ({ page }) => {
  const errors = await openDiagrams(page, { seed: libraryEntries() });
  await openFromTree(page, 'Checkout flow');
  await openGallery(page, 'topbar');
  await expect(search(page)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('topbar-more')).toBeFocused();

  const add = page.getByRole('button', { name: 'Add template page' });
  await expect(add).toBeVisible();
  await add.click();
  await expect(page.getByRole('dialog', { name: 'Add template page' })).toBeVisible();
  const template = page.getByRole('dialog', { name: 'Add template page' });
  await template.getByRole('searchbox', { name: 'Search templates' }).fill('decision');
  await template.getByRole('button', { name: 'Decision tree', exact: true }).click();
  await expect(template).toHaveCount(0);
  await expect(page.getByRole('tab', { name: 'Decision tree' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tab', { name: 'Decision tree' })).toBeFocused();
  await expect(page.locator('#studioAnnouncer')).toHaveText('Added Decision tree page.');
  await expect.poll(() => page.evaluate(() => window.LedgerBoardStudio.store.getState().document.pageOrder.length)).toBe(2);
  await expect.poll(async () => parseDiagram(await hostSource(page, 'Checkout flow.ledgerdraw')).pageOrder.length).toBe(2);
  await page.getByTestId('topbar-undo').click();
  await expect(page.getByRole('tab', { name: 'Decision tree' })).toHaveCount(0);
  await expect(page.getByRole('tab', { name: 'Page 1' })).toHaveAttribute('aria-selected', 'true');
  expect(errors).toEqual([]);
});

test('template page controls stay disabled for a full or read-only diagram', async ({ page }) => {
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
