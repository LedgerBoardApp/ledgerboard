import { expect, test } from '@playwright/test';

import { writeDiagram } from '../../../src/webview/diagram-codec.mjs';
import { exampleDiagram } from '../../../src/webview/diagram-examples.mjs';
import { diagramSource, homeOpen, hostPaths, libraryEntries, menuItem, openDiagrams, openPath, parseDiagram, hostSource, tree, treeItem } from './studio-chrome-fixture.mjs';
import { installDiagramFolder, seedDiagramFolder } from '../../fixtures/diagram-folder-fixture.mjs';

const home = (page) => page.locator('#studioHome');
const card = (page, path) => home(page).locator(`[data-testid="home-card"][data-path="${path}"]`);

async function measure(page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  const first = await cdp.send('Performance.getMetrics');
  await page.evaluate(() => new Promise((resolve) => {
    const end = performance.now() + 1700;
    const frame = () => performance.now() >= end ? resolve() : requestAnimationFrame(frame);
    requestAnimationFrame(frame);
  }));
  const last = await cdp.send('Performance.getMetrics');
  await cdp.detach();
  const value = (metrics, name) => metrics.metrics.find((metric) => metric.name === name)?.value ?? 0;
  return { seconds: value(last, 'Timestamp') - value(first, 'Timestamp'),
    task: value(last, 'TaskDuration') - value(first, 'TaskDuration'),
    script: value(last, 'ScriptDuration') - value(first, 'ScriptDuration') };
}

test('the gallery starts with the folders closed and puts the real tree menu at its button', async ({ page }) => {
  const errors = await openDiagrams(page, { seed: libraryEntries(), sidebar: false });
  await expect(page.locator('#diagramsView')).toHaveAttribute('data-sidebar', 'collapsed');
  await expect(tree(page)).toBeHidden();
  await expect(home(page).getByTestId('home-new-menu')).toHaveCount(0);
  await expect(home(page).getByTestId('home-root')).toHaveCount(0);
  await expect(home(page).getByTestId('home-count')).toHaveCount(0);
  await expect(home(page).getByText('All diagrams', { exact: true })).toHaveCount(0);
  await home(page).getByRole('button', { name: 'Folders', exact: true }).click();
  await expect(tree(page)).toBeVisible();
  const row = treeItem(page, 'Checkout flow');
  await row.hover();
  const more = row.locator('[data-role="more"]');
  const target = await more.boundingBox();
  await more.click();
  const menu = page.locator('.studio-menu');
  await expect(menu).toBeVisible();
  const box = await menu.boundingBox();
  expect(box.x).toBeGreaterThan(8);
  expect(Math.abs(box.x + box.width - target.x - target.width)).toBeLessThan(10);
  expect(box.y).toBeGreaterThan(target.y);
  expect(box.y).toBeLessThan(target.y + target.height + 15);
  await menuItem(page, 'Open').click();
  await expect(home(page)).toBeHidden();
  expect(errors).toEqual([]);
});

test('the gallery searches linked ticket titles, shows only present kinds and offers quiet Open actions', async ({ page }) => {
  const errors = await openDiagrams(page, { sidebar: false, seed: [
    { path: 'Plans/Checkout.ledgerdraw', source: diagramSource('checkout', 'Checkout', { tickets: ['AO-001'] }) },
    { path: 'Plans/Azure named only.ledgerdraw', source: diagramSource('named', 'Azure named only') },
  ] });
  await expect(home(page).locator('.studio-home__filters')).toBeHidden();
  await expect(home(page).getByRole('button', { name: 'Azure', exact: true })).toHaveCount(0);
  const search = home(page).getByRole('searchbox', { name: 'Search diagrams' });
  await search.fill('AO-001');
  await expect(card(page, 'Plans/Checkout.ledgerdraw')).toBeVisible();
  await expect(card(page, 'Plans/Azure named only.ledgerdraw')).toHaveCount(0);
  await search.fill('Plans');
  await expect(home(page).getByTestId('home-card')).toHaveCount(2);
  await search.fill('');
  const open = home(page).getByRole('button', { name: 'Open', exact: true });
  await open.click();
  await expect(menuItem(page, 'Open a file…')).toBeVisible();
  await expect(menuItem(page, 'Import Mermaid…')).toBeVisible();
  expect(errors).toEqual([]);
});

test('gallery pictures wait still and draw only when visible with 300 diagrams in nested folders', async ({ page }) => {
  test.setTimeout(60_000);
  const seed = Array.from({ length: 300 }, (_, index) => ({
    path: `Folder ${Math.floor(index / 50)}/Nested ${Math.floor(index / 10)}/Drawing ${String(index).padStart(3, '0')}.ledgerdraw`,
    source: diagramSource(`drawing-${index}`, `Drawing ${index}`),
    modified: Date.UTC(2026, 5, 15, 12) - index * 86_400_000,
  }));
  const errors = await openDiagrams(page, { seed, sidebar: false });
  await expect(home(page).locator('[data-section="recent"] .studio-home__card')).toHaveCount(4);
  await expect(home(page).getByTestId('home-card')).toHaveCount(304);
  const waiting = home(page).locator('.studio-home__thumb[data-state="loading"]');
  await expect.poll(() => waiting.count()).toBeGreaterThan(275);
  const visible = await home(page).evaluate((root) => {
    const box = root.getBoundingClientRect();
    return [...root.querySelectorAll('.studio-home__card')].filter((card) => {
      const rect = card.getBoundingClientRect();
      return rect.bottom > box.top && rect.top < box.bottom && rect.right > box.left && rect.left < box.right;
    }).length;
  });
  expect(visible).toBeGreaterThan(0);
  await expect.poll(() => home(page).locator('.studio-home__thumb-svg').count()).toBe(visible);
  expect(await home(page).locator('.studio-home__thumb-svg').count()).toBeLessThan(25);
  const animations = await waiting.evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).animationName).filter((name) => name !== 'none'));
  await expect(home(page).locator('.studio-home__filters')).toBeHidden();
  await page.evaluate(() => Promise.all(document.getElementById('studioHome').getAnimations({ subtree: true })
    .filter((animation) => animation.effect?.getTiming().iterations !== Infinity).map((animation) => animation.finished.catch(() => {}))));
  const gallery = await measure(page);
  console.info(`gallery-300 ${JSON.stringify({ animations: animations.length, gallery, core: gallery.task / gallery.seconds })}`);
  const last = card(page, seed.at(-1).path);
  await last.scrollIntoViewIfNeeded();
  await expect(last.locator('.studio-home__thumb-svg')).toBeVisible();
  await page.locator('#boardTab').click();
  await expect(page.locator('#boardView')).toBeVisible();
  const board = await measure(page);
  console.info(`board-300 ${JSON.stringify({ board, core: board.task / board.seconds })}`);
  expect(animations.length).toBe(0);
  expect(gallery.task / gallery.seconds).toBeLessThan(0.08);
  expect(gallery.task / gallery.seconds).toBeLessThan(board.task / board.seconds + 0.04);
  expect(errors).toEqual([]);
});

test('gallery and sample tabs keep thumb targets and navigation usable at 320 pixels', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 760 });
  await page.goto('/?standalone#example/diagrams');
  await expect(home(page)).toBeVisible();
  const diagrams = page.locator('#startDiagramsLink');
  const own = page.locator('#sampleStartOwnButton');
  const first = card(page, 'Launch flow.ledgerdraw');
  for (const control of [diagrams, own, home(page).getByRole('button', { name: 'New diagram', exact: true }),
    home(page).getByRole('button', { name: 'Open', exact: true }), home(page).getByRole('searchbox', { name: 'Search diagrams' }),
    home(page).getByRole('button', { name: 'All', exact: true }),
    first.getByRole('button', { name: 'Link Launch flow to tickets' }), first.getByRole('button', { name: 'Actions for Launch flow' })]) {
    await expect(control).toBeVisible();
    const box = await control.boundingBox();
    expect(box.width, await control.evaluate((node) => node.outerHTML.slice(0, 180))).toBeGreaterThanOrEqual(44);
    expect(box.height, await control.evaluate((node) => node.outerHTML.slice(0, 180))).toBeGreaterThanOrEqual(44);
    await control.scrollIntoViewIfNeeded();
    const covered = await control.evaluate((node) => {
      const rect = node.getBoundingClientRect();
      return node.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
    });
    expect(covered).toBe(true);
  }
  await expect(first.locator('[data-testid="home-card-link"] .studio-icon')).toHaveCSS('stroke-width', '2.7px');
  await diagrams.click();
  await expect(home(page)).toBeVisible();
});

test('horizontal arrows and Tab follow reading order while Enter opens the focused picture', async ({ page }) => {
  const errors = await openDiagrams(page, { seed: [
    { path: 'Alpha.ledgerdraw', source: diagramSource('alpha', 'Alpha') },
    { path: 'Beta.ledgerdraw', source: diagramSource('beta', 'Beta') },
    { path: 'Gamma.ledgerdraw', source: diagramSource('gamma', 'Gamma') },
  ], sidebar: false });
  const open = (name) => home(page).getByRole('button', { name: new RegExp(`^${name}(?: |$)`) });
  await open('Alpha').focus();
  await page.keyboard.press('ArrowRight');
  await expect(open('Beta')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(open('Beta')).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(open('Alpha')).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(home(page).getByRole('searchbox', { name: 'Search diagrams' })).toBeFocused();
  await open('Beta').focus();
  await page.keyboard.press('ArrowRight');
  await expect(open('Gamma')).toBeFocused();
  await page.keyboard.press('End');
  await expect(open('Gamma')).toBeFocused();
  await page.keyboard.press('Home');
  await expect(open('Alpha')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(card(page, 'Alpha.ledgerdraw').getByRole('button', { name: 'Link Alpha to tickets' })).toBeFocused();
  await open('Beta').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('topbar-title')).toHaveText('Beta');
  await page.getByTestId('topbar-home').click();
  await expect(open('Beta')).toBeFocused();
  expect(errors).toEqual([]);
});

test('vertical arrows choose the picture above or below while horizontal arrows stay in reading order', async ({ page }) => {
  const seed = Array.from({ length: 8 }, (_, index) => ({
    path: `Drawing ${String(index + 1).padStart(2, '0')}.ledgerdraw`,
    source: diagramSource(`drawing-${index + 1}`, `Drawing ${String(index + 1).padStart(2, '0')}`),
  }));
  const errors = await openDiagrams(page, { seed, sidebar: false, viewport: { width: 1280, height: 820 } });
  const open = (number) => home(page).getByRole('button', { name: new RegExp(`^Drawing ${String(number).padStart(2, '0')}(?: |$)`) });
  const columns = await home(page).locator('.studio-home__grid').evaluate((grid) =>
    getComputedStyle(grid).gridTemplateColumns.split(' ').length);
  expect(columns).toBe(4);
  await open(1).focus();
  await page.keyboard.press('ArrowDown');
  await expect(open(5)).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(open(6)).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(open(2)).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(open(1)).toBeFocused();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => home(page).locator('.studio-home__grid').evaluate((grid) =>
    getComputedStyle(grid).gridTemplateColumns.split(' ').length)).toBe(1);
  await open(1).focus();
  await page.keyboard.press('ArrowDown');
  await expect(open(2)).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(open(1)).toBeFocused();
  expect(errors).toEqual([]);
});

test('Recent is the first row at twelve diagrams and the picture tooltip says when it changed', async ({ page }) => {
  const now = Date.UTC(2026, 5, 15, 12);
  const day = 86_400_000;
  await page.clock.setFixedTime(now);
  const entry = (index) => ({
    path: `Drawing ${String(index).padStart(2, '0')}.ledgerdraw`,
    source: diagramSource(`drawing-${index}`, `Drawing ${String(index).padStart(2, '0')}`),
    modified: now - (index === 12 ? 2 : index + 2) * day,
  });
  const errors = await openDiagrams(page, { seed: Array.from({ length: 11 }, (_, index) => entry(index + 1)), sidebar: false });
  await expect(home(page).getByTestId('home-card')).toHaveCount(11);
  await expect(home(page).locator('[data-section="recent"]')).toHaveCount(0);
  await page.evaluate((item) => window.ledgerboardHarness.seedDiagramTree([item]), entry(12));
  const recent = home(page).locator('[data-section="recent"]');
  await expect(recent.getByRole('heading', { name: 'Recent' })).toBeVisible();
  await expect(recent.locator('.studio-home__card-name')).toHaveText(['Drawing 12', 'Drawing 01', 'Drawing 02', 'Drawing 03']);
  await expect(home(page).getByTestId('home-section').first()).toHaveAttribute('data-section', 'recent');
  await expect(home(page).locator('[data-section="top"] .studio-home__card')).toHaveCount(12);
  const open = recent.getByRole('button', { name: /^Drawing 12(?: |$)/ });
  await expect(open).toHaveAttribute('title', 'Drawing 12\nChanged 2 days ago');
  await expect(recent.locator('.studio-home__card-name').first()).toHaveAttribute('title', 'Drawing 12\nChanged 2 days ago');
  await open.click();
  await expect(page.getByTestId('topbar-title')).toHaveText('Drawing 12');
  await page.getByTestId('topbar-home').click();
  await expect(open).toBeFocused();
  expect(errors).toEqual([]);
});

test('deleting a grouped diagram focuses the next grouped picture when Recent repeats it', async ({ page }) => {
  const now = Date.UTC(2026, 5, 15, 12);
  await page.clock.setFixedTime(now);
  const seed = Array.from({ length: 13 }, (_, index) => ({
    path: `Drawing ${String(index + 1).padStart(2, '0')}.ledgerdraw`,
    source: diagramSource(`drawing-${index + 1}`, `Drawing ${String(index + 1).padStart(2, '0')}`),
    modified: now - (index + 2) * 86_400_000,
  }));
  const errors = await openDiagrams(page, { seed, sidebar: false });
  const recent = home(page).locator('[data-section="recent"]');
  const grouped = home(page).locator('[data-section="top"]');
  await expect(recent.locator('.studio-home__card')).toHaveCount(4);
  await expect(grouped.locator('.studio-home__card')).toHaveCount(13);
  await grouped.getByRole('button', { name: 'Actions for Drawing 02', exact: true }).click();
  await menuItem(page, 'Move to trash…').click();
  await page.getByRole('dialog').getByRole('button', { name: 'Move to trash', exact: true }).click();
  await expect(grouped.getByRole('button', { name: /^Drawing 03(?: |$)/ })).toBeFocused();
  await expect(recent.getByRole('button', { name: /^Drawing 03(?: |$)/ })).not.toBeFocused();
  expect(errors).toEqual([]);
});

test('the gallery hides unreadable words in own drawings and still hides them after an example icon moves', async ({ page }) => {
  const own = parseDiagram(diagramSource('large', 'Large'));
  own.pages.p1.objects = Object.fromEntries(Array.from({ length: 160 }, (_, index) => [
    `box${index}`, { kind: 'rect', box: [(index % 16) * 180, Math.floor(index / 16) * 140, 140, 90], text: `Step ${index}` },
  ]));
  own.pages.p1.order = Object.keys(own.pages.p1.objects);
  const azure = exampleDiagram('hosting-on-azure');
  azure.id = 'own-azure';
  azure.title = 'Own Azure';
  azure.pages.p1.objects.edge.box[0] += 15;
  azure.pages.p1.objects.edge.box[1] += 10;
  const errors = await openDiagrams(page, { seed: [
    { path: 'Large.ledgerdraw', source: writeDiagram(own) },
    { path: 'Own Azure.ledgerdraw', source: writeDiagram(azure) },
  ], sidebar: false });
  const large = card(page, 'Large.ledgerdraw').locator('.studio-home__thumb-svg');
  await expect(large).toBeVisible();
  await expect(large.locator('[data-object-id]')).toHaveCount(160);
  await expect(large.locator('text')).toHaveCount(0);
  const cloud = card(page, 'Own Azure.ledgerdraw').locator('.studio-home__thumb-svg');
  await expect(cloud).toBeVisible();
  await expect(cloud.locator('[data-object-id="all"] text')).toHaveCount(0);
  await expect(cloud.locator('[data-object-id="net"] text')).toHaveCount(0);
  await expect(cloud.locator('[data-object-id="accounts-replica"] text')).toHaveCount(0);
  await expect(cloud.locator('[data-object-id="accounts-replica"] [data-label-halo]')).toHaveCount(0);
  await expect.poll(() => cloud.locator('[data-object-id="edge"] path[transform]').count()).toBeGreaterThan(0);
  expect(errors).toEqual([]);
});

test('New opens one grid of editable starting pictures and gives each copy a fresh ID', async ({ page }) => {
  const errors = await openDiagrams(page, { seed: libraryEntries(), sidebar: false });
  const trigger = home(page).getByRole('button', { name: 'New diagram', exact: true });
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: 'New diagram', exact: true });
  await expect(dialog.getByRole('button', { name: 'Empty page', exact: true })).toBeFocused();
  await expect(dialog.locator('.studio-start-card')).toHaveCount(17);
  await expect(dialog.getByRole('button', { name: 'Close', exact: true })).toBeVisible();
  await expect(dialog.getByText('More templates', { exact: true })).toHaveCount(0);
  await expect(dialog.getByRole('searchbox')).toHaveCount(0);
  await expect(dialog.locator('.studio-start-grid + *')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(trigger).toBeFocused();
  await trigger.click();
  await dialog.getByRole('button', { name: 'Web app on Google Cloud', exact: true }).click();
  await expect.poll(() => openPath(page)).toBe('Web app on Google Cloud.ledgerdraw');
  const first = parseDiagram(await hostSource(page, 'Web app on Google Cloud.ledgerdraw'));
  expect(first.id).not.toBe('hosting-on-gcp');
  expect(Object.values(first.pages.p1.objects).some((object) => object.shape === 'cloud-boundaries.google-project')).toBe(true);
  await page.getByTestId('topbar-home').click();
  await expect(home(page).getByRole('button', { name: /^Web app on Google Cloud(?: |$)/ })).toBeFocused();
  await trigger.click();
  await dialog.getByRole('button', { name: 'Web app on Google Cloud', exact: true }).click();
  await expect.poll(() => openPath(page)).toBe('Web app on Google Cloud 2.ledgerdraw');
  const second = parseDiagram(await hostSource(page, 'Web app on Google Cloud 2.ledgerdraw'));
  expect(second.id).not.toBe(first.id);
  expect(errors).toEqual([]);
});

test('Back shows the gallery and focuses the same picture; Forward reopens it', async ({ page }) => {
  await installDiagramFolder(page);
  await page.goto('/pwa/diagram/');
  await seedDiagramFolder(page, [
    { path: 'Hosting.ledgerdraw', source: diagramSource('hosting', 'Hosting') },
    { path: 'Second.ledgerdraw', source: diagramSource('second', 'Second') },
  ]);
  await homeOpen(page, 'Open a project', '#projectPlaceComputer');
  const picture = home(page).getByRole('button', { name: /^Hosting(?: |$)/ });
  await expect(picture).toBeVisible();
  await picture.click();
  await expect(page.getByTestId('topbar-title')).toHaveText('Hosting');
  await expect(page).toHaveURL(/\/diagram\/#d=hosting$/);
  await page.goBack();
  await expect(home(page)).toBeVisible();
  await expect(picture).toBeFocused();
  await expect.poll(() => page.evaluate(() => window.LedgerBoardStudio.store.getState().open)).toBe(false);
  await expect(page.locator('#studioCanvas')).toBeHidden();
  await page.goForward();
  await expect(page.getByTestId('topbar-title')).toHaveText('Hosting');
  await expect(page.locator('#studioCanvas')).toBeVisible();
  await expect(page).toHaveURL(/\/diagram\/#d=hosting$/);
});

test('Board and Diagrams keep the open drawing in the address and in browser history', async ({ page }) => {
  await installDiagramFolder(page);
  await page.goto('/pwa/diagram/');
  await seedDiagramFolder(page, [{ path: 'Hosting.ledgerdraw', source: diagramSource('hosting', 'Hosting') }]);
  await homeOpen(page, 'Open a project', '#projectPlaceComputer');
  await home(page).getByRole('button', { name: /^Hosting(?: |$)/ }).click();
  await expect(page).toHaveURL(/\/diagram\/#d=hosting$/);
  await page.locator('#boardTab, #startBoardLink').locator('visible=true').first().click();
  await expect(page.locator('#boardView')).toBeVisible();
  await page.locator('#diagramsTab, #startDiagramsLink').locator('visible=true').first().click();
  await expect(page.getByTestId('topbar-title')).toHaveText('Hosting');
  await expect(page).toHaveURL(/\/diagram\/#d=hosting$/);
  await page.reload();
  await expect(page.getByTestId('topbar-title')).toHaveText('Hosting');
  await page.locator('#boardTab, #startBoardLink').locator('visible=true').first().click();
  await page.goBack();
  await expect(page.getByTestId('topbar-title')).toHaveText('Hosting');
  await expect(page).toHaveURL(/\/diagram\/#d=hosting$/);
});

test('deleting a diagram focuses the next picture and cancelling preserves the current one', async ({ page }) => {
  const errors = await openDiagrams(page, { seed: [
    { path: 'First.ledgerdraw', source: diagramSource('first', 'First') },
    { path: 'Next.ledgerdraw', source: diagramSource('next', 'Next') },
  ], sidebar: false });
  const first = card(page, 'First.ledgerdraw');
  const next = home(page).getByRole('button', { name: /^Next(?: |$)/ });
  await first.getByRole('button', { name: 'Actions for First' }).click();
  await menuItem(page, 'Move to trash…').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(first.getByRole('button', { name: 'Actions for First' })).toBeFocused();
  await first.getByRole('button', { name: 'Actions for First' }).click();
  await menuItem(page, 'Move to trash…').click();
  await dialog.getByRole('button', { name: 'Move to trash', exact: true }).click();
  await expect(first).toHaveCount(0);
  await expect(next).toBeFocused();
  expect(errors).toEqual([]);
});

test('permanent deletion in a folder focuses the next and then the previous picture', async ({ page }) => {
  await installDiagramFolder(page);
  await page.goto('/pwa/diagram/');
  await seedDiagramFolder(page, [
    { path: 'Alpha.ledgerdraw', source: diagramSource('alpha', 'Alpha') },
    { path: 'Hosting.ledgerdraw', source: diagramSource('hosting', 'Hosting') },
    { path: 'Launch.ledgerdraw', source: diagramSource('launch', 'Launch') },
  ]);
  await homeOpen(page, 'Open a project', '#projectPlaceComputer');
  const hosting = card(page, 'Hosting.ledgerdraw');
  await hosting.getByRole('button', { name: 'Actions for Hosting' }).click();
  await menuItem(page, 'Delete…').click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete permanently', exact: true }).click();
  await expect(hosting).toHaveCount(0);
  await expect(home(page).getByRole('button', { name: /^Launch(?: |$)/ })).toBeFocused();
  const launch = card(page, 'Launch.ledgerdraw');
  await launch.getByRole('button', { name: 'Actions for Launch' }).click();
  await menuItem(page, 'Delete…').click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete permanently', exact: true }).click();
  await expect(launch).toHaveCount(0);
  await expect(home(page).getByRole('button', { name: /^Alpha(?: |$)/ })).toBeFocused();
});

test('gallery cards move to a folder with a real mouse drag', async ({ page }) => {
  const errors = await openDiagrams(page, { seed: libraryEntries(), sidebar: false });
  await home(page).getByRole('button', { name: 'Folders', exact: true }).click();
  const source = card(page, 'Checkout flow.ledgerdraw');
  const folder = treeItem(page, 'Architecture, folder');
  await source.dragTo(folder);
  await expect.poll(() => hostPaths(page)).toContain('Architecture/Checkout flow.ledgerdraw');
  expect(errors).toEqual([]);
});

test('the sample creates an editable cloud starting point in this tab', async ({ page }) => {
  await page.goto('/?standalone#example/diagrams');
  await expect(home(page)).toBeVisible();
  await home(page).getByRole('button', { name: 'New diagram', exact: true }).click();
  await page.getByRole('dialog', { name: 'New diagram', exact: true }).getByRole('button', { name: 'Web app on AWS', exact: true }).click();
  await expect(page.getByTestId('topbar-title')).toHaveText('Web app on AWS');
  await expect.poll(() => page.evaluate(() => Object.values(window.LedgerBoardStudio.store.getState().document.pages.p1.objects)
    .some((object) => object.shape === 'cloud-boundaries.aws-cloud'))).toBe(true);
  await page.getByRole('button', { name: 'Diagrams, back to all', exact: true }).click();
  await expect(home(page).getByRole('button', { name: /^Web app on AWS(?: |$)/ })).toBeVisible();
});
