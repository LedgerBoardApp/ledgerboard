import { test, expect } from '@playwright/test';

import {
  HOME_VIEW, VIEWPORT, canUndo, clickWorld, diagramOf, dragWorld, focusCanvas, openCanvas, pageOrder, selection,
  simpleDiagram, studioObject, textInput, waitForAdded,
} from './studio-canvas-fixture.mjs';

test.use({ viewport: VIEWPORT });

const boxOf = async (page, id) => (await studioObject(page, id)).box;
const sorted = async (page) => (await selection(page)).sort();

function groupedDiagram() {
  return diagramOf({
    a: { kind: 'rect', text: 'Alpha', box: [0, 0, 120, 60] },
    c: { kind: 'rect', text: 'Gamma', box: [0, 160, 120, 60] },
    b: { kind: 'ellipse', text: 'Beta', box: [240, 0, 120, 60] },
    g: { kind: 'group', members: ['a', 'c'] },
  }, ['g', 'a', 'c', 'b']);
}

test.describe('Studio canvas selection and moving', () => {
  test('click selects, Shift-click adds and toggles, and an empty click clears', async ({ page }) => {
    const errors = await openCanvas(page, { view: HOME_VIEW });
    await clickWorld(page, [60, 30]);
    await expect.poll(() => selection(page)).toEqual(['a']);
    await expect(page.getByTestId('studio-handle-se')).toBeVisible();
    await expect(page.getByTestId('studio-handle-rotate')).toBeVisible();
    await expect(page.locator('#studioCanvas')).toBeFocused();

    await clickWorld(page, [60, 190], { modifiers: ['Shift'] });
    await expect.poll(() => sorted(page)).toEqual(['a', 'c']);
    await expect(page.locator('#studioOverlay .studio-sel-item')).toHaveCount(2);
    await clickWorld(page, [60, 30], { modifiers: ['Shift'] });
    await expect.poll(() => selection(page)).toEqual(['c']);

    await clickWorld(page, [500, 300]);
    await expect.poll(() => selection(page)).toEqual([]);
    await expect(page.getByTestId('studio-handle-se')).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('clicking one shape of a multi-selection narrows to it, and dragging moves them all', async ({ page }) => {
    await openCanvas(page, { view: HOME_VIEW, selection: ['a', 'c'] });
    await dragWorld(page, [60, 30], [100, 30]);
    await expect.poll(() => boxOf(page, 'a')).toEqual([40, 0, 120, 60]);
    expect(await boxOf(page, 'c')).toEqual([40, 160, 120, 60]);
    expect(await sorted(page)).toEqual(['a', 'c']);
    await clickWorld(page, [100, 30]);
    await expect.poll(() => selection(page)).toEqual(['a']);
  });

  test('a marquee selects what it contains, Alt selects what it touches and Shift adds', async ({ page }) => {
    await openCanvas(page, { view: HOME_VIEW });
    await dragWorld(page, [-40, -40], [140, 240], { release: false });
    await expect(page.locator('#studioOverlay .studio-marquee')).toBeVisible();
    await expect.poll(() => sorted(page)).toEqual(['a', 'c']);
    await page.mouse.up();
    await expect(page.locator('#studioOverlay .studio-marquee')).toHaveCount(0);

    await dragWorld(page, [100, -30], [260, 40], { modifiers: ['Alt'] });
    await expect.poll(() => sorted(page)).toEqual(['a', 'ab', 'b']);

    await clickWorld(page, [300, 30]);
    await expect.poll(() => selection(page)).toEqual(['b']);
    await dragWorld(page, [-20, 140], [140, 240], { modifiers: ['Shift'] });
    await expect.poll(() => sorted(page)).toEqual(['b', 'c']);
  });

  test('a group is selected and moved as a whole, and double-click edits the text of the shape inside it', async ({ page }) => {
    const errors = await openCanvas(page, { doc: groupedDiagram(), view: HOME_VIEW });
    await clickWorld(page, [60, 30]);
    await expect.poll(() => selection(page)).toEqual(['g']);
    await dragWorld(page, [60, 190], [60, 230]);
    await expect.poll(() => boxOf(page, 'a')).toEqual([0, 40, 120, 60]);
    expect(await boxOf(page, 'c')).toEqual([0, 200, 120, 60]);

    const point = await page.evaluate(() => window.__studio.canvas.worldToClient(60, 230));
    await page.mouse.dblclick(point[0], point[1]);
    await expect(textInput(page)).toBeFocused();
    await expect(textInput(page)).toHaveValue('Gamma');
    await page.keyboard.type('Delta');
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await studioObject(page, 'c')).text).toBe('Delta');
    expect((await studioObject(page, 'a')).text).toBe('Alpha');
    expect(await selection(page)).toEqual(['g']);
    await expect(page.locator('#studioCanvas')).toBeFocused();

    await page.keyboard.press('Escape');
    await expect.poll(() => selection(page)).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('a drag snaps to the grid, shows guides when edges line up, and is one undo step', async ({ page }) => {
    await openCanvas(page, { view: HOME_VIEW });
    await dragWorld(page, [60, 30], [153, 77], { steps: 12 });
    await expect.poll(() => boxOf(page, 'a')).toEqual([100, 40, 120, 60]);
    await page.keyboard.press('Control+z');
    await expect.poll(() => boxOf(page, 'a')).toEqual([0, 0, 120, 60]);
    expect(await canUndo(page)).toBe(false);

    await dragWorld(page, [60, 190], [303, 191], { steps: 12, release: false });
    // Guides are hairlines (zero-width boxes), so check that they are drawn rather than "visible".
    await expect(page.locator('#studioGuides .studio-guide')).not.toHaveCount(0);
    await page.mouse.up();
    await expect.poll(() => boxOf(page, 'c')).toEqual([240, 160, 120, 60]);
    await expect(page.locator('#studioGuides .studio-guide')).toHaveCount(0);
  });

  test('Ctrl moves freely, Shift locks to one axis and Alt drags out a copy', async ({ page }) => {
    await openCanvas(page, { view: HOME_VIEW });
    await dragWorld(page, [60, 190], [73, 197], { modifiers: ['Control'] });
    await expect.poll(() => boxOf(page, 'c')).toEqual([13, 167, 120, 60]);
    await page.keyboard.press('Control+z');
    await expect.poll(() => boxOf(page, 'c')).toEqual([0, 160, 120, 60]);
    await clickWorld(page, [500, 300]);

    await dragWorld(page, [60, 190], [157, 203], { modifiers: ['Shift'] });
    await expect.poll(() => boxOf(page, 'c')).toEqual([100, 160, 120, 60]);
    await clickWorld(page, [500, 300]);

    const before = await pageOrder(page);
    await dragWorld(page, [160, 190], [160, 290], { modifiers: ['Alt'] });
    const [copy] = await waitForAdded(page, before);
    expect(copy.box).toEqual([100, 260, 120, 60]);
    expect(copy.text).toBe('Gamma');
    expect(await boxOf(page, 'c')).toEqual([100, 160, 120, 60]);
    expect(await selection(page)).toEqual([copy.id]);
    await page.keyboard.press('Control+z');
    await expect.poll(() => pageOrder(page)).toEqual(before);
  });

  test('Esc cancels a move and leaves no undo step', async ({ page }) => {
    await openCanvas(page, { view: HOME_VIEW });
    await dragWorld(page, [60, 30], [200, 130], { release: false });
    await expect(page.locator('#studioCanvasHost')).toHaveAttribute('data-gesture', 'move');
    await page.keyboard.press('Escape');
    await page.mouse.up();
    expect(await boxOf(page, 'a')).toEqual([0, 0, 120, 60]);
    expect(await canUndo(page)).toBe(false);
  });

  test('arrow keys nudge the selection by one unit, or ten with Shift', async ({ page }) => {
    await openCanvas(page, { view: HOME_VIEW, selection: ['a'] });
    await focusCanvas(page);
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Shift+ArrowDown');
    await expect.poll(() => boxOf(page, 'a')).toEqual([2, 10, 120, 60]);
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('Shift+ArrowUp');
    await expect.poll(() => boxOf(page, 'a')).toEqual([1, 0, 120, 60]);
  });

  test('a locked shape shows a lock, stays put and is left out of a marquee', async ({ page }) => {
    const doc = simpleDiagram();
    doc.pages[doc.pageOrder[0]].objects.c.locked = true;
    await openCanvas(page, { doc, view: HOME_VIEW });
    await clickWorld(page, [60, 190]);
    await expect.poll(() => selection(page)).toEqual(['c']);
    await expect(page.locator('#studioOverlay .studio-lock-badge')).toBeVisible();
    await dragWorld(page, [60, 190], [200, 290]);
    expect(await boxOf(page, 'c')).toEqual([0, 160, 120, 60]);
    expect(await canUndo(page)).toBe(false);

    await dragWorld(page, [-40, -40], [140, 240]);
    await expect.poll(() => selection(page)).toEqual(['a']);
  });
});
