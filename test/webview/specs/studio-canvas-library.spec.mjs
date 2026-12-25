import { test, expect } from '@playwright/test';

import {
  HOME_VIEW, VIEWPORT, canUndo, dropBox, openCanvas, pageOrder, selection, shapeRefOf, toClient, waitForAdded,
} from './studio-canvas-fixture.mjs';

test.use({ viewport: VIEWPORT });

const MIME = 'application/x-ledgerboard-shape';

/** Dispatches a synthetic drag over the canvas and a drop at world `at`, carrying `data` (`{type: value}`). */
async function dropOnCanvas(page, at, data, { files = false } = {}) {
  const point = await toClient(page, ...at);
  return page.evaluate(({ x, y, entries, withFile }) => {
    const host = document.getElementById('studioCanvasHost');
    const transfer = new DataTransfer();
    for (const [type, value] of Object.entries(entries)) transfer.setData(type, value);
    if (withFile) transfer.items.add(new File(['x'], 'picture.png', { type: 'image/png' }));
    const fire = (type) => host.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer: transfer }));
    const accepted = !fire('dragover');
    fire('drop');
    return accepted;
  }, { x: point.x, y: point.y, entries: data, withFile: files });
}

test.describe('Studio canvas library drops', () => {
  test('dragging a library shape shows where it lands and the drop places it centred and snapped', async ({ page }) => {
    const errors = await openCanvas(page, { view: HOME_VIEW });
    const before = await pageOrder(page);
    const item = page.locator('.studio-lib-item:visible').nth(3);
    await expect(item).toBeVisible();
    const ref = await item.getAttribute('data-ref');

    const target = await toClient(page, 413, 297);
    await item.hover();
    await page.mouse.down();
    await page.mouse.move(target.x - 40, target.y - 40, { steps: 4 });
    await page.mouse.move(target.x, target.y, { steps: 4 });
    await expect(page.locator('#studioCanvasHost')).toHaveAttribute('data-dropping', 'shape');
    await expect(page.locator('#studioGhost .studio-drop-ghost')).toHaveCount(1);
    await page.mouse.up();

    const [shape] = await waitForAdded(page, before, 1);
    expect(await shapeRefOf(page, shape.id)).toBe(ref);
    expect(shape.box).toEqual(await dropBox(page, ref, [413, 297]));
    expect(await selection(page)).toEqual([shape.id]);
    await expect(page.locator('#studioGhost .studio-drop-ghost')).toHaveCount(0);
    await expect(page.locator('#studioCanvasHost')).not.toHaveAttribute('data-dropping', /.*/);
    await expect(page.locator('#studioTextInput')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.locator('#studioCanvas')).toBeFocused();

    await page.keyboard.press('Control+z');
    await expect.poll(() => pageOrder(page)).toEqual(before);
    expect(await canUndo(page)).toBe(false);
    expect(errors).toEqual([]);
  });

  test('a shape ref dropped with the library MIME type is placed at the drop point', async ({ page }) => {
    await openCanvas(page, { view: HOME_VIEW });
    const before = await pageOrder(page);
    expect(await dropOnCanvas(page, [400, 300], { [MIME]: 'diamond' })).toBe(true);
    const [shape] = await waitForAdded(page, before, 1);
    expect(shape.kind).toBe('diamond');
    expect(shape.box).toEqual(await dropBox(page, 'diamond', [400, 300]));
  });

  test('dropped plain text becomes a text object and dropped files are ignored', async ({ page }) => {
    const errors = await openCanvas(page, { view: HOME_VIEW });
    const before = await pageOrder(page);
    expect(await dropOnCanvas(page, [400, 300], { 'text/plain': 'Dropped words' })).toBe(true);
    const [text] = await waitForAdded(page, before, 1);
    expect(text.kind).toBe('text');
    expect(text.text).toBe('Dropped words');

    const after = await pageOrder(page);
    expect(await dropOnCanvas(page, [100, 400], {}, { files: true })).toBe(false);
    await expect(page.locator('#studioCanvasHost')).not.toHaveAttribute('data-dropping', /.*/);
    expect(await pageOrder(page)).toEqual(after);
    expect(errors).toEqual([]);
  });

  test('placeFromLibrary places at the view centre, or connected beside the selected shape', async ({ page }) => {
    await openCanvas(page, { view: HOME_VIEW });
    let before = await pageOrder(page);
    const centre = await page.evaluate(() => {
      const view = window.__studio.canvas.view.get();
      const host = document.getElementById('studioCanvasHost').getBoundingClientRect();
      return [view.x + host.width / 2 / view.zoom, view.y + host.height / 2 / view.zoom];
    });
    const placed = await page.evaluate(() => window.__studio.canvas.placeFromLibrary('ellipse'));
    expect(placed.ok).toBe(true);
    const [shape] = await waitForAdded(page, before, 1);
    expect(shape.box).toEqual(await dropBox(page, 'ellipse', centre));

    const refused = await page.evaluate(() => {
      window.__studio.clearSelection();
      return window.__studio.canvas.placeFromLibrary('rect', { connectFromSelection: true });
    });
    expect(refused).toMatchObject({ ok: false, reason: 'empty' });

    before = await pageOrder(page);
    await page.evaluate(() => window.__studio.setSelection(['c']));
    const connected = await page.evaluate(() => window.__studio.canvas.placeFromLibrary('diamond', { connectFromSelection: true }));
    expect(connected.ok).toBe(true);
    const added = await waitForAdded(page, before, 2);
    const node = added.find((object) => object.kind === 'diamond');
    const edge = added.find((object) => object.kind === 'arrow');
    expect(edge.from[0]).toBe('c');
    expect(edge.to[0]).toBe(node.id);
  });

  test('at a narrow width a drop over the open drawer scrim or the tool dock still lands on the canvas', async ({ page }) => {
    await page.setViewportSize({ width: 620, height: 800 });
    const errors = await openCanvas(page, { view: HOME_VIEW });
    await page.getByTestId('topbar-more').click();
    await page.getByRole('menuitem', { name: 'View options' }).click();
    await page.getByRole('menuitemcheckbox', { name: 'Show sidebar' }).click();
    await expect(page.locator('#studioSidebar')).toBeInViewport();
    const dropAt = (at, data) => page.evaluate(async ({ world, entries }) => {
      const view = window.__studio.canvas.view.get();
      const host = document.getElementById('studioCanvasHost').getBoundingClientRect();
      const x = host.left + (world[0] - view.x) * view.zoom;
      const y = host.top + (world[1] - view.y) * view.zoom;
      const target = document.elementFromPoint(x, y);
      const transfer = new DataTransfer();
      for (const [type, value] of Object.entries(entries)) transfer.setData(type, value);
      const fire = (type) => target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer: transfer }));
      const accepted = !fire('dragover');
      fire('drop');
      return { accepted, target: target.id || target.className };
    }, { world: at, entries: data });

    let before = await pageOrder(page);
    // Right of the drawer the canvas is covered by the drawer's scrim.
    expect(await dropAt([360, 300], { [MIME]: 'diamond' })).toEqual({ accepted: true, target: 'studioStage' });
    let [shape] = await waitForAdded(page, before, 1);
    expect(shape.box).toEqual(await dropBox(page, 'diamond', [360, 300]));

    await page.getByTestId('topbar-more').click();
    await page.getByRole('menuitem', { name: 'View options' }).click();
    await page.getByRole('menuitemcheckbox', { name: 'Show sidebar' }).click();
    before = await pageOrder(page);
    const dock = await page.locator('#studioDock').boundingBox();
    const world = await page.evaluate(({ x, y }) => {
      const view = window.__studio.canvas.view.get();
      const host = document.getElementById('studioCanvasHost').getBoundingClientRect();
      return [Math.round(view.x + (x - host.left) / view.zoom), Math.round(view.y + (y - host.top) / view.zoom)];
    }, { x: dock.x + dock.width - 30, y: dock.y + dock.height / 2 });
    const onDock = await dropAt(world, { [MIME]: 'ellipse' });
    expect(onDock.accepted).toBe(true);
    [shape] = await waitForAdded(page, before, 1);
    expect(shape.kind).toBe('ellipse');
    expect(errors).toEqual([]);
  });
});
