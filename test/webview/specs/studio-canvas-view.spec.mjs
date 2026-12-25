import { test, expect } from '@playwright/test';

import {
  HOME_VIEW, VIEWPORT, canvasView, currentTool, dragWorld, focusCanvas, gridDiagram, openCanvas, selection, setView, simpleDiagram, toClient,
} from './studio-canvas-fixture.mjs';
import { showPanel } from './studio-panels-fixture.mjs';

test.use({ viewport: VIEWPORT });

/** The canvas host's client rectangle. */
const hostBox = (page) => page.locator('#studioCanvasHost').boundingBox();

/** The world point under client point (x, y) in `view`. */
async function worldAt(page, x, y) {
  const box = await hostBox(page);
  const view = await canvasView(page);
  return [view.x + (x - box.x) / view.zoom, view.y + (y - box.y) / view.zoom];
}

/** Whether every world point is inside the canvas host on screen. */
async function allOnScreen(page, points) {
  const box = await hostBox(page);
  for (const [x, y] of points) {
    const client = await toClient(page, x, y);
    if (client.x < box.x || client.x > box.x + box.width || client.y < box.y || client.y > box.y + box.height) return false;
  }
  return true;
}

const corners = [[0, 0], [360, 0], [0, 220], [360, 220]];

test.describe('Studio canvas viewport', () => {
  test('opening a diagram fits everything into view', async ({ page }) => {
    const errors = await openCanvas(page);
    await expect.poll(() => allOnScreen(page, corners)).toBe(true);
    const { zoom } = await canvasView(page);
    expect(zoom).toBeLessThanOrEqual(1.35);
    await expect(page.locator('#studioCanvasHost')).toHaveAttribute('data-zoom', String(Math.round(zoom * 100)));
    expect(errors).toEqual([]);
  });

  test('the opening fit follows the layout until the reader moves the view', async ({ page }) => {
    await openCanvas(page);
    const centred = async () => {
      const box = await hostBox(page);
      const middle = await toClient(page, 180, 110);
      return Math.abs(middle.x - (box.x + box.width / 2)) < 2 && Math.abs(middle.y - (box.y + box.height / 2)) < 2;
    };
    await expect.poll(centred).toBe(true);
    const narrow = (await hostBox(page)).width;

    await showPanel(page, 'sidebar', false);
    await expect.poll(async () => (await hostBox(page)).width).toBeGreaterThan(narrow);
    await expect.poll(centred).toBe(true);
    await showPanel(page, 'sidebar');
    await expect.poll(async () => (await hostBox(page)).width).toBe(narrow);
    await expect.poll(centred).toBe(true);

    const point = await toClient(page, 60, 30);
    await page.mouse.move(point.x, point.y);
    await page.mouse.wheel(0, 120);
    await expect.poll(centred).toBe(false);
    const moved = await canvasView(page);
    await showPanel(page, 'inspector');
    await expect.poll(async () => (await hostBox(page)).width).toBeLessThan(narrow);
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    expect(await canvasView(page)).toEqual(moved);
  });

  for (const motion of ['reduce', 'no-preference']) {
    test(`the opening fit gives way to a zoom key or a view set right after opening (${motion} motion)`, async ({ page }) => {
      const errors = await openCanvas(page, { reducedMotion: motion === 'reduce' });
      if (motion !== 'reduce') await page.emulateMedia({ reducedMotion: 'no-preference' });
      await showPanel(page, 'inspector');
      const host = page.locator('#studioCanvasHost');
      let opened = 0;
      // Opens `doc` as a new file in one task, so the next key arrives while the opening fit is fresh.
      const reopen = (doc, then = null) => page.evaluate(({ source, path, view }) => {
        const model = window.LedgerBoardDiagram;
        const file = { fileId: null, path, name: path, readOnly: false };
        window.__studio.host.load(model.readDiagram(model.encodeDiagram(source)).document, { file });
        document.getElementById('studioCanvas').focus();
        if (view) window.__studio.setView(view);
      }, { source: doc, path: `Opened ${(opened += 1)}.ledgerdraw`, view: then });
      const settled = async () => {
        await expect(host).not.toHaveAttribute('data-view-animating', 'true');
        return canvasView(page);
      };

      // A large page fits well below 100%; pressing 1 at once keeps 100%, and later layout changes leave it.
      await reopen(gridDiagram(400));
      await page.keyboard.press('1');
      const actual = await settled();
      expect(actual.zoom).toBe(1);
      const width = (await hostBox(page)).width;
      await showPanel(page, 'inspector', false);
      await expect.poll(async () => (await hostBox(page)).width).not.toBe(width);
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      expect(await settled()).toEqual(actual);
      await showPanel(page, 'inspector');
      await expect.poll(async () => (await hostBox(page)).width).toBe(width);

      // A small page fits at 100%; + steps on from there, not from a frame of the opening animation.
      await reopen(simpleDiagram());
      await page.keyboard.press('+');
      await expect.poll(async () => (await settled()).zoom).toBeGreaterThan(1);

      // A view another panel sets while the opening fit runs wins over the fit.
      const chosen = { x: 40, y: 30, zoom: 2 };
      await reopen(gridDiagram(400), chosen);
      expect(await settled()).toEqual(chosen);
      expect(errors).toEqual([]);
    });
  }

  test('the wheel pans and Ctrl+wheel zooms around the pointer', async ({ page }) => {
    await openCanvas(page, { view: HOME_VIEW });
    const point = await toClient(page, 60, 30);
    await page.mouse.move(point.x, point.y);
    await page.mouse.wheel(0, 120);
    await expect.poll(() => canvasView(page)).toEqual({ x: -200, y: -80, zoom: 1 });
    await page.mouse.wheel(90, 0);
    await expect.poll(() => canvasView(page)).toEqual({ x: -110, y: -80, zoom: 1 });

    const anchor = await worldAt(page, point.x, point.y);
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, -200);
    await page.keyboard.up('Control');
    await expect.poll(async () => (await canvasView(page)).zoom).toBeGreaterThan(1.2);
    const after = await worldAt(page, point.x, point.y);
    expect(after[0]).toBeCloseTo(anchor[0], 0);
    expect(after[1]).toBeCloseTo(anchor[1], 0);
  });

  test('zoom keys step, reset, fit everything and fit the selection, within 10% to 400%', async ({ page }) => {
    await openCanvas(page, { view: HOME_VIEW });
    await focusCanvas(page);
    await page.keyboard.press('+');
    await expect.poll(async () => (await canvasView(page)).zoom).toBeGreaterThan(1);
    await page.keyboard.press('1');
    await expect.poll(async () => (await canvasView(page)).zoom).toBe(1);
    await page.keyboard.press('-');
    await expect.poll(async () => (await canvasView(page)).zoom).toBeLessThan(1);
    await page.keyboard.press('Control+0');
    await expect.poll(async () => (await canvasView(page)).zoom).toBe(1);

    await setView(page, { x: 2000, y: 2000, zoom: 3 });
    await page.keyboard.press('0');
    await expect.poll(() => allOnScreen(page, corners)).toBe(true);

    await page.evaluate(() => window.__studio.setSelection(['c']));
    await page.keyboard.press('2');
    await expect.poll(async () => {
      const box = await hostBox(page);
      const centre = await toClient(page, 60, 190);
      return Math.abs(centre.x - (box.x + box.width / 2)) < 2 && Math.abs(centre.y - (box.y + box.height / 2)) < 2;
    }).toBe(true);

    await setView(page, { x: 0, y: 0, zoom: 4 });
    await page.keyboard.press('+');
    await page.keyboard.press('=');
    await expect.poll(async () => (await canvasView(page)).zoom).toBe(4);
    await setView(page, { x: 0, y: 0, zoom: 0.1 });
    await page.keyboard.press('-');
    await expect.poll(async () => (await canvasView(page)).zoom).toBe(0.1);
    await page.evaluate(() => window.__studio.canvas.view.set({ x: 0, y: 0, zoom: 50 }));
    await expect.poll(async () => (await canvasView(page)).zoom).toBe(4);
  });

  test('space-drag, middle-drag and the Hand tool pan without selecting', async ({ page }) => {
    const errors = await openCanvas(page, { view: HOME_VIEW });
    await focusCanvas(page);
    await page.keyboard.down(' ');
    await expect(page.locator('#studioCanvasHost')).toHaveAttribute('data-space', 'true');
    await dragWorld(page, [60, 30], [160, 80]);
    await page.keyboard.up(' ');
    await expect.poll(() => canvasView(page)).toEqual({ x: -300, y: -250, zoom: 1 });
    expect(await selection(page)).toEqual([]);
    await expect(page.locator('#studioCanvasHost')).not.toHaveAttribute('data-space', /.*/);

    await setView(page, HOME_VIEW);
    const start = await toClient(page, 60, 30);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down({ button: 'middle' });
    await page.mouse.move(start.x - 50, start.y - 20, { steps: 4 });
    await page.mouse.up({ button: 'middle' });
    await expect.poll(() => canvasView(page)).toEqual({ x: -150, y: -180, zoom: 1 });
    expect(await selection(page)).toEqual([]);

    await setView(page, HOME_VIEW);
    await page.keyboard.press('h');
    await expect.poll(() => currentTool(page)).toBe('hand');
    await expect(page.locator('#studioCanvasHost')).toHaveAttribute('data-tool', 'hand');
    await dragWorld(page, [60, 30], [40, 10]);
    await expect.poll(() => canvasView(page)).toEqual({ x: -180, y: -180, zoom: 1 });
    expect(await selection(page)).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('arrow keys pan the view when nothing is selected', async ({ page }) => {
    await openCanvas(page, { view: HOME_VIEW });
    await focusCanvas(page);
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => canvasView(page)).toEqual({ x: -152, y: -200, zoom: 1 });
    await page.keyboard.press('Shift+ArrowDown');
    await expect.poll(() => canvasView(page)).toEqual({ x: -152, y: 40, zoom: 1 });
  });

  test('the dot grid scales with the zoom and follows the settings', async ({ page }) => {
    await openCanvas(page, { view: HOME_VIEW });
    const gridSize = () => page.locator('#studioCanvasHost').evaluate((node) => node.style.backgroundSize.split(' ')[0]);
    await expect(page.locator('#studioCanvasHost')).toHaveAttribute('data-grid', 'on');
    expect(await gridSize()).toBe('20px');
    await setView(page, { ...HOME_VIEW, zoom: 2 });
    await expect.poll(gridSize).toBe('40px');
    // Far out, dots merge into wider steps instead of a dense blur.
    await setView(page, { ...HOME_VIEW, zoom: 0.25 });
    await expect.poll(async () => parseFloat(await gridSize())).toBeGreaterThanOrEqual(12);

    await page.evaluate(() => window.__studio.setSettings({ grid: false }));
    await expect(page.locator('#studioCanvasHost')).toHaveAttribute('data-grid', 'off');
  });

  test('the canvas keeps its view in the store', async ({ page }) => {
    await openCanvas(page, { doc: simpleDiagram(), view: { x: 10, y: 20, zoom: 1.5 } });
    const stored = await page.evaluate(() => ({ ...window.__studio.getState().view }));
    expect(stored).toMatchObject({ x: 10, y: 20, zoom: 1.5 });
  });
});
