import { expect, test } from '@playwright/test';

import { canvasView, focusCanvas, nextFrames, openCanvas, selection, setView, simpleDiagram, toClient } from './studio-canvas-fixture.mjs';
import { inspectorTab } from './studio-panels-fixture.mjs';

function diagram() {
  const doc = simpleDiagram();
  doc.pages.p1.objects.a.name = 'Gateway';
  doc.pages.p1.objects.a.description = 'Key Vault backup';
  doc.pages.p2 = {
    name: 'Second',
    objects: {
      d: { kind: 'rect', text: 'Key Vault', box: [1800, 1200, 120, 60] },
      e: { kind: 'rect', name: 'KEY VAULT', text: 'Other', box: [2400, 1400, 120, 60], locked: true },
      f: { kind: 'shape', shape: 'flowchart.decision', text: 'Decision', box: [2800, 1600, 100, 100] },
    },
    order: ['d', 'e', 'f'],
  };
  doc.pageOrder.push('p2');
  return doc;
}

const find = (page) => page.getByRole('searchbox', { name: 'Find in this diagram' });
const count = (page) => page.getByTestId('canvas-find-count');
const mini = (page) => page.locator('#studioMinimapCanvas');

async function openFind(page) {
  await focusCanvas(page);
  await page.keyboard.press('Control+f');
  await expect(find(page)).toBeFocused();
}

async function viewMenu(page) {
  await page.getByTestId('topbar-more').click();
  await page.getByRole('menuitem', { name: 'View options' }).click();
}

async function showMini(page) {
  await viewMenu(page);
  await page.getByRole('menuitemcheckbox', { name: 'Mini-map' }).click();
  await expect(mini(page)).toBeVisible();
}

async function pointOnMini(page, world) {
  return page.evaluate((point) => {
    const model = window.LedgerBoardDiagram;
    const canvas = document.getElementById('studioMinimapCanvas');
    const box = canvas.getBoundingClientRect();
    const map = model.diagramMinimapGeometry(window.__studio.getState().page);
    const projection = model.diagramMinimapProjection(map.bounds, 168, 112);
    const coords = [projection.x + (point[0] - map.bounds[0]) * projection.scale, projection.y + (point[1] - map.bounds[1]) * projection.scale];
    return { x: box.left + canvas.clientLeft + coords[0] / projection.width * canvas.clientWidth,
      y: box.top + canvas.clientTop + coords[1] / projection.height * canvas.clientHeight, projection };
  }, world);
}

async function centreOn(page, world) {
  const box = await page.locator('#studioCanvasHost').boundingBox();
  const centre = await toClient(page, ...world);
  return Math.abs(centre.x - (box.x + box.width / 2)) < 2 && Math.abs(centre.y - (box.y + box.height / 2)) < 2;
}

test('canvas find searches across pages, marks hits, announces the count and keeps the selection on Escape', async ({ page }) => {
  const errors = await openCanvas(page, { doc: diagram() });
  await openFind(page);
  await expect(page.getByRole('combobox', { name: 'Find scope' })).toHaveCSS('appearance', 'auto');
  await find(page).fill('Key Vault');
  await expect(count(page)).toHaveText('1 of 3');
  await expect(count(page)).toHaveAttribute('aria-live', 'polite');
  await expect.poll(() => selection(page)).toEqual(['a']);
  await expect(page.getByTestId('canvas-find-marks')).toHaveAttribute('d', /M/);
  await expect(page.getByTestId('canvas-find-marks')).toHaveAttribute('data-count', '1');
  await page.keyboard.press('Enter');
  await expect(count(page)).toHaveText('2 of 3');
  await expect.poll(() => selection(page)).toEqual(['d']);
  await expect.poll(() => page.evaluate(() => window.__studio.getState().pageId)).toBe('p2');
  await expect.poll(() => centreOn(page, [1860, 1230])).toBe(true);
  await expect(page.getByTestId('canvas-find-marks')).toHaveAttribute('data-count', '2');
  await page.keyboard.press('Enter');
  await expect(count(page)).toHaveText('3 of 3');
  await expect.poll(() => selection(page)).toEqual(['e']);
  await expect.poll(() => centreOn(page, [2460, 1430])).toBe(true);
  await page.keyboard.press('Enter');
  await expect(count(page)).toHaveText('1 of 3');
  await expect.poll(() => selection(page)).toEqual(['a']);
  await page.keyboard.press('Shift+Enter');
  await expect(count(page)).toHaveText('3 of 3');
  await expect.poll(() => selection(page)).toEqual(['e']);
  await page.keyboard.press('Escape');
  await expect(find(page)).toBeHidden();
  await expect(page.locator('#studioCanvas')).toBeFocused();
  expect(await selection(page)).toEqual(['e']);
  await expect(page.getByTestId('canvas-find-marks')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('find scopes, case, locked objects and empty results work without intercepting Outline or other text fields', async ({ page }) => {
  const errors = await openCanvas(page, { doc: diagram() });
  await openFind(page);
  await find(page).fill('KEY VAULT');
  await expect(count(page)).toHaveText('1 of 3');
  await page.getByRole('checkbox', { name: 'Match case' }).check();
  await expect(count(page)).toHaveText('1 of 1');
  await expect.poll(() => selection(page)).toEqual(['e']);
  await page.getByRole('combobox', { name: 'Find scope' }).selectOption('page');
  await expect(count(page)).toHaveText('1 of 1');
  await page.keyboard.press('Escape');
  await openFind(page);
  await find(page).fill('nothing');
  await expect(count(page)).toHaveText('0 of 0');
  await expect.poll(() => selection(page)).toEqual(['e']);
  await page.keyboard.press('Escape');
  await viewMenu(page);
  await page.getByRole('menu', { name: 'View options' }).getByRole('menuitem', { name: 'Find…' }).click();
  await expect(find(page)).toBeFocused();
  await page.keyboard.press('Escape');

  await openFind(page);
  await page.getByRole('combobox', { name: 'Find scope' }).selectOption('all');
  await find(page).fill('calls');
  await expect(count(page)).toHaveText('1 of 1');
  await expect.poll(() => selection(page)).toEqual(['ab']);
  await expect(page.getByTestId('canvas-find-marks')).toHaveAttribute('d', /^M/);
  await page.keyboard.press('Escape');

  await inspectorTab(page, 'Outline');
  await page.locator('#studioInspector [role="listbox"]').focus();
  await page.keyboard.press('Control+f');
  await expect(page.getByRole('searchbox', { name: 'Find in the list' })).toBeFocused();
  await expect(find(page)).toBeHidden();
  expect(errors).toEqual([]);
});

test('mini-map is a single focusable canvas, toggles by shortcut and View options, and pans by click, drag and arrow keys', async ({ page }) => {
  const errors = await openCanvas(page, { doc: diagram() });
  await setView(page, { x: -200, y: -200, zoom: 1 });
  await expect(mini(page)).toBeHidden();
  await focusCanvas(page);
  await page.keyboard.press('m');
  await expect(mini(page)).toBeVisible();
  await expect(mini(page)).toHaveAttribute('tabindex', '0');
  await expect(page.locator('#studioMinimap canvas')).toHaveCount(1);
  await expect(page.locator('#studioMinimap [data-object-id]')).toHaveCount(0);
  await expect(mini(page)).toHaveAttribute('data-page-bounds', '[0,0,360,220]');
  await expect(mini(page)).toHaveAttribute('data-visible-bounds', /^\[/);
  const selectionColor = await page.evaluate(() => {
    const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    context.fillStyle = getComputedStyle(document.getElementById('studioCanvasHost')).getPropertyValue('--violet');
    context.fillRect(0, 0, 1, 1);
    return [...context.getImageData(0, 0, 1, 1).data];
  });
  await expect.poll(() => mini(page).evaluate((canvas) => [...canvas.getContext('2d').getImageData(1, 1, 1, 1).data])).toEqual(selectionColor);
  const click = await pointOnMini(page, [300, 150]);
  await page.mouse.click(click.x, click.y);
  await expect.poll(() => centreOn(page, [300, 150])).toBe(true);
  const before = await canvasView(page);
  await page.mouse.move(click.x, click.y);
  await page.mouse.down();
  await page.mouse.move(click.x + 20, click.y + 12, { steps: 4 });
  await page.mouse.up();
  await expect.poll(async () => (await canvasView(page)).x).toBeGreaterThan(before.x);
  await expect.poll(async () => (await canvasView(page)).y).toBeGreaterThan(before.y);
  const moved = await canvasView(page);
  expect(moved.zoom).toBe(1);
  await page.evaluate(() => window.__studio.setSelection(['a']));
  await mini(page).focus();
  await page.keyboard.press('ArrowRight');
  await expect.poll(async () => (await canvasView(page)).x).toBe(moved.x + 48);
  await page.keyboard.press('Shift+ArrowDown');
  await expect.poll(async () => (await canvasView(page)).y).toBe(moved.y + 240);
  await expect.poll(() => selection(page)).toEqual(['a']);
  expect(await page.evaluate(() => window.__studio.getState().page.objects.a.box)).toEqual([0, 0, 120, 60]);
  await page.keyboard.press('Escape');
  await expect(page.locator('#studioCanvas')).toBeFocused();
  await focusCanvas(page);
  await page.keyboard.press('Control+Shift+m');
  await expect(mini(page)).toBeHidden();
  await showMini(page);
  await page.reload();
  await openCanvas(page, { doc: diagram() });
  await expect(mini(page)).toBeVisible();
  await page.emulateMedia({ forcedColors: 'active' });
  await expect(page.locator('#studioCanvasHost')).toHaveAttribute('data-forced-colors');
  await expect.poll(() => page.locator('#studioCanvasHost').evaluate((host) => getComputedStyle(host).getPropertyValue('--studio-minimap-view').trim())).toBe('Highlight');
  await expect(mini(page)).toHaveCSS('forced-color-adjust', 'none');
  await page.emulateMedia({ media: 'print' });
  await expect(mini(page)).toBeHidden();
  expect(errors).toEqual([]);
});

test('mini-map updates its viewport once per frame without changing the scene on a large page', async ({ page }) => {
  await openCanvas(page);
  await showMini(page);
  await nextFrames(page);
  const draws = await page.evaluate(() => new Promise((resolve) => {
    const canvas = document.getElementById('studioMinimapCanvas');
    const context = canvas.getContext('2d');
    const clear = context.clearRect.bind(context);
    let inFrame = 0;
    let frames = 0;
    const counts = [];
    context.clearRect = (...args) => { inFrame += 1; clear(...args); };
    const frame = () => {
      counts.push(inFrame);
      inFrame = 0;
      if (++frames < 3) requestAnimationFrame(frame);
      else resolve(counts);
    };
    window.__studio.canvas.view.set({ x: 10, y: 20, zoom: 1 });
    window.__studio.canvas.view.set({ x: 30, y: 40, zoom: 1 });
    window.__studio.canvas.view.set({ x: 50, y: 60, zoom: 1 });
    requestAnimationFrame(frame);
  }));
  expect(draws.every((draw) => draw <= 1)).toBe(true);
  expect(draws[0]).toBe(1);
  expect(draws.slice(1)).toEqual([0, 0]);
});
