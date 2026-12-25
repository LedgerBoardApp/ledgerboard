import { expect, test } from '@playwright/test';

import { openBoard } from './helpers.mjs';
import { diagramSource, openDiagrams } from './studio-chrome-fixture.mjs';
import { openInspector, simpleDiagram } from './studio-panels-fixture.mjs';

const card = (page, id) => page.locator(`[data-card-id="${id}"]`);
const add = (page) => page.locator('.kanban-column[data-column="inbox"] .column-add-button');
const picture = (page) => page.locator('#studioHome').getByRole('button', { name: 'Open Alpha', exact: true });
const link = (page) => page.locator('#studioHome').getByRole('button', { name: 'Link Alpha to tickets', exact: true });
const fill = (page) => page.locator('#studioInspector').getByRole('group', { name: 'Fill', exact: true })
  .getByRole('button', { name: 'Light red', exact: true });

async function frames(page) {
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

async function remember(target) {
  await target.evaluate((node) => { window.__heldControl = node; });
}

async function same(target) {
  return target.evaluate((node) => node === window.__heldControl);
}

async function press(page, target, method) {
  if (method === 'Space') {
    await target.focus();
    await page.keyboard.down('Space');
    return () => page.keyboard.up('Space');
  }
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  if (method === 'mouse') {
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    return () => page.mouse.up();
  }
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...point, id: 1 }] });
  return async () => {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await cdp.detach();
  };
}

async function externalTitle(page) {
  await page.evaluate(() => {
    const harness = window.ledgerboardHarness;
    harness.externalWrite({ boardSource: harness.boardSource().replace('Define reporting signal', 'Define reporting signal externally') });
  });
}

async function galleryFile(page) {
  await page.evaluate((entry) => window.ledgerboardHarness.seedDiagramTree([entry]), {
    path: 'Beta.ledgerdraw', source: diagramSource('beta', 'Beta'),
  });
  await page.evaluate(() => document.getElementById('studioHome').__studioHome.render());
}

async function gallery(page) {
  const errors = await openDiagrams(page, { seed: [{ path: 'Alpha.ledgerdraw', source: diagramSource('alpha', 'Alpha') }], sidebar: false });
  await expect(picture(page)).toBeVisible();
  return errors;
}

for (const method of ['mouse', 'touch', 'Space']) {
  test(`opening a board ticket counts when an external redraw arrives during a ${method} press`, async ({ page }) => {
    await openBoard(page);
    const target = card(page, 'AO-001');
    await remember(target);
    const release = await press(page, target, method);
    await externalTitle(page);
    await frames(page);
    expect(await same(target)).toBe(true);
    await expect(card(page, 'AO-002')).toContainText('Define reporting signal');
    await expect(page.locator('#externalChangeSummary')).toBeHidden();
    await release();
    await expect(page.locator('#cardDialog')).toBeVisible();
    await expect(page.locator('#cardDialog')).toHaveAccessibleName('AO-001, Confirm research themes');
    await expect(card(page, 'AO-002')).toContainText('Define reporting signal externally');
    await expect(page.locator('#externalChangeSummary')).toBeVisible();
  });

  test(`the column Add counts when an external redraw arrives during a ${method} press`, async ({ page }) => {
    await openBoard(page);
    const target = add(page);
    await remember(target);
    const release = await press(page, target, method);
    await externalTitle(page);
    await frames(page);
    expect(await same(target)).toBe(true);
    await expect(page.locator('#externalChangeSummary')).toBeHidden();
    await release();
    await expect(page.locator('#quickAddComposer')).toBeVisible();
    await expect(page.locator('#quickAddComposer textarea')).toBeFocused();
    await expect(card(page, 'AO-002')).toContainText('Define reporting signal externally');
    await expect(page.locator('#externalChangeSummary')).toBeVisible();
  });

  test(`opening a gallery picture counts when a tree redraw arrives during a ${method} press`, async ({ page }) => {
    const errors = await gallery(page);
    const target = picture(page);
    await remember(target);
    const release = await press(page, target, method);
    await galleryFile(page);
    await frames(page);
    expect(await same(target)).toBe(true);
    await release();
    await expect(page.getByTestId('topbar-title')).toHaveText('Alpha');
    await page.getByTestId('topbar-home').click();
    await expect(page.locator('#studioHome').getByRole('button', { name: 'Open Beta', exact: true })).toBeVisible();
    expect(errors).toEqual([]);
  });

  test(`the gallery link button counts when a tree redraw arrives during a ${method} press`, async ({ page }) => {
    const errors = await gallery(page);
    const target = link(page);
    await remember(target);
    const release = await press(page, target, method);
    await galleryFile(page);
    await frames(page);
    expect(await same(target)).toBe(true);
    await release();
    await expect(page.getByRole('dialog', { name: 'Which tickets should show it?' })).toBeVisible();
    await expect(page.locator('#studioHome').getByRole('button', { name: 'Open Beta', exact: true })).toBeVisible();
    expect(errors).toEqual([]);
  });

}

test('a Format control counts for Space, mouse and touch when a store redraw arrives during the press', async ({ page }) => {
  const errors = await openInspector(page, { doc: simpleDiagram(), selection: ['a'] });
  for (const method of ['Space', 'mouse', 'touch']) {
    const target = fill(page);
    await page.evaluate(() => window.__studio.applyStyle({ fill: '#e7f5ff' }, ['a']));
    await frames(page);
    await expect(target).toHaveAttribute('aria-pressed', 'false');
    await remember(target);
    const release = await press(page, target, method);
    await page.evaluate((enabled) => window.__studio.setSettings({ grid: enabled }), method === 'Space');
    await frames(page);
    expect(await same(target), `The Format control must stay mounted during the ${method} press.`).toBe(true);
    await expect(target).toHaveAttribute('aria-pressed', 'false');
    await release();
    await expect(target).toHaveAttribute('aria-pressed', 'true');
    expect(await page.evaluate(() => window.__studio.getState().page.objects.a.style.fill)).toBe('#ffc9c9');
    expect(await page.evaluate(() => window.__studio.getState().settings.grid)).toBe(method === 'Space');
    await frames(page);
  }
  expect(errors).toEqual([]);
});

test('losing window focus releases board and gallery presses without waiting for their missing release', async ({ page }) => {
  await openBoard(page);
  const boardTarget = card(page, 'AO-001');
  await remember(boardTarget);
  await press(page, boardTarget, 'Space');
  await externalTitle(page);
  await frames(page);
  expect(await same(boardTarget)).toBe(true);
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await expect(card(page, 'AO-002')).toContainText('Define reporting signal externally');
  await expect(page.locator('#cardDialog')).toBeHidden();
  await page.keyboard.up('Space');

  await page.locator('#diagramsTab').click();
  await expect(page.locator('#studioHome')).toBeVisible();
  await page.evaluate((source) => window.ledgerboardHarness.seedDiagramTree([{ path: 'Alpha.ledgerdraw', source }]), diagramSource('alpha', 'Alpha'));
  await expect(picture(page)).toBeVisible();
  await remember(picture(page));
  const release = await press(page, picture(page), 'mouse');
  await galleryFile(page);
  await frames(page);
  expect(await same(picture(page))).toBe(true);
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await expect(page.locator('#studioHome').getByRole('button', { name: 'Open Beta', exact: true })).toBeVisible();
  await page.mouse.move(1, 1);
  await release();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await page.locator('#boardTab').click();
  await add(page).click();
  const input = page.locator('#quickAddComposer textarea');
  await input.fill('Typing');
  await page.keyboard.down('Space');
  await page.evaluate(() => {
    const harness = window.ledgerboardHarness;
    harness.externalWrite({ boardSource: harness.boardSource().replace('Define reporting signal externally', 'Typing stays live') });
  });
  await expect(card(page, 'AO-002')).toContainText('Typing stays live');
  await page.keyboard.up('Space');
  await expect(input).toHaveValue('Typing ');
  await expect(input).toBeFocused();
});

test('a finger scrolling away from a board control releases it without opening the control', async ({ page }) => {
  await openBoard(page);
  const target = add(page);
  await remember(target);
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2, id: 1 };
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    await externalTitle(page);
    await frames(page);
    expect(await same(target)).toBe(true);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ ...point, y: point.y + 60 }] });
    await expect(card(page, 'AO-002')).toContainText('Define reporting signal externally');
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(page.locator('#quickAddComposer')).toBeHidden();
  } finally {
    await cdp.detach();
  }
});
