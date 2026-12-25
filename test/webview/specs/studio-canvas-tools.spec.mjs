import { test, expect } from '@playwright/test';

import {
  HOME_VIEW, VIEWPORT, addedObjects, canUndo, clickWorld, currentTool, dragWorld, dropBox, emptyDiagram,
  focusCanvas, openCanvas, pageOrder, shapeRefOf, simpleDiagram, studioObject, studioState, textInput, waitForAdded,
} from './studio-canvas-fixture.mjs';
import { showShapes } from './studio-panels-fixture.mjs';

test.use({ viewport: VIEWPORT });

const toolLocked = (page) => studioState(page, (state) => state.toolLocked);

test.describe('Studio canvas tools', () => {
  for (const [key, tool, ref] of [['r', 'rect', 'rect'], ['u', 'rounded', 'roundedRect'], ['o', 'ellipse', 'ellipse'], ['d', 'diamond', 'diamond']]) {
    test(`the ${tool} tool draws a shape by dragging, then returns to Select with its text open`, async ({ page }) => {
      const errors = await openCanvas(page, { view: HOME_VIEW });
      await focusCanvas(page);
      await page.keyboard.press(key);
      await expect.poll(() => currentTool(page)).toBe(tool);
      await expect(page.locator(`#studioTool-${tool}`)).toHaveAttribute('aria-pressed', 'true');
      const before = await pageOrder(page);

      await dragWorld(page, [401, 42], [519, 101]);

      const [shape] = await waitForAdded(page, before);
      expect(shape.box).toEqual([400, 40, 120, 60]);
      expect(await shapeRefOf(page, shape.id)).toBe(ref);
      await expect.poll(() => currentTool(page)).toBe('select');
      await expect(textInput(page)).toBeFocused();
      await page.keyboard.type('Drawn');
      await page.keyboard.press('Enter');
      await expect(page.locator('#studioCanvas')).toBeFocused();
      expect((await studioObject(page, shape.id)).text).toBe('Drawn');
      expect(await studioState(page, (state) => state.selection)).toEqual([shape.id]);
      expect(errors).toEqual([]);
    });
  }

  test('a click places the default size centred on the pointer, and Shift drags a square', async ({ page }) => {
    await openCanvas(page, { view: HOME_VIEW });
    await focusCanvas(page);
    await page.keyboard.press('o');
    let before = await pageOrder(page);
    await clickWorld(page, [500, 300]);
    const [clicked] = await waitForAdded(page, before);
    expect(clicked.box).toEqual(await dropBox(page, 'ellipse', [500, 300]));
    await page.keyboard.press('Escape');

    await page.keyboard.press('r');
    before = await pageOrder(page);
    await dragWorld(page, [400, 260], [440, 380], { modifiers: ['Shift'] });
    const [square] = await waitForAdded(page, before);
    expect(square.box).toEqual([400, 260, 120, 120]);
  });

  test('a drawn shape is one undo step and the preview never reaches the document mid-drag', async ({ page }) => {
    await openCanvas(page, { view: HOME_VIEW });
    await focusCanvas(page);
    await page.keyboard.press('r');
    const before = await pageOrder(page);
    await dragWorld(page, [400, 40], [520, 100], { release: false });
    await expect(page.locator('#studioCanvasHost')).toHaveAttribute('data-gesture', 'draw');
    expect(await pageOrder(page)).toEqual(before);
    await expect(page.locator('#studioOverlay .studio-badge-text')).toHaveText('120 × 60');
    await page.mouse.up();
    await waitForAdded(page, before);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+z');
    await expect.poll(() => pageOrder(page)).toEqual(before);
  });

  test('Esc during a drag cancels the shape', async ({ page }) => {
    await openCanvas(page, { view: HOME_VIEW });
    await focusCanvas(page);
    await page.keyboard.press('r');
    const before = await pageOrder(page);
    await dragWorld(page, [400, 40], [520, 100], { release: false });
    await page.keyboard.press('Escape');
    await expect(page.locator('#studioCanvasHost')).not.toHaveAttribute('data-gesture', /.+/);
    await page.mouse.up();
    expect(await pageOrder(page)).toEqual(before);
    expect(await canUndo(page)).toBe(false);
  });

  test('the text tool writes a text object where it is clicked, and a dragged box sets its width', async ({ page }) => {
    await openCanvas(page, { view: HOME_VIEW });
    await focusCanvas(page);
    await page.keyboard.press('t');
    let before = await pageOrder(page);
    await clickWorld(page, [400, 300]);
    await expect(textInput(page)).toBeFocused();
    await page.keyboard.type('Hello there');
    await page.keyboard.press('Enter');
    const [text] = await waitForAdded(page, before);
    expect(text.kind).toBe('text');
    expect(text.text).toBe('Hello there');
    expect(text.box[0]).toBe(400);
    await expect.poll(() => currentTool(page)).toBe('select');

    await page.keyboard.press('t');
    before = await pageOrder(page);
    await dragWorld(page, [300, 380], [500, 420]);
    await expect(textInput(page)).toBeFocused();
    await page.keyboard.type('A longer note that wraps inside the box that was dragged out');
    await page.keyboard.press('Enter');
    const [boxed] = await waitForAdded(page, before);
    expect(boxed.box.slice(0, 3)).toEqual([300, 380, 200]);
    // The box keeps the dragged width and grows to the wrapped lines (more than one line high).
    expect(boxed.box[3]).toBeGreaterThan(14 * 1.2 * 1.5);
  });

  test('the text tool leaves nothing behind when the text is left empty', async ({ page }) => {
    await openCanvas(page, { view: HOME_VIEW });
    await focusCanvas(page);
    await page.keyboard.press('t');
    const before = await pageOrder(page);
    await clickWorld(page, [400, 300]);
    await expect(textInput(page)).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(textInput(page)).toBeHidden();
    expect(await pageOrder(page)).toEqual(before);
    expect(await canUndo(page)).toBe(false);
  });

  test('the pen draws a freehand stroke in one step', async ({ page }) => {
    await openCanvas(page, { view: HOME_VIEW });
    await focusCanvas(page);
    await page.keyboard.press('p');
    const before = await pageOrder(page);
    const start = await page.evaluate(() => window.__studio.canvas.worldToClient(400, 300));
    await page.mouse.move(start[0], start[1]);
    await page.mouse.down();
    for (let step = 1; step <= 12; step += 1) await page.mouse.move(start[0] + step * 10, start[1] + Math.sin(step / 2) * 30);
    await expect(page.locator('#studioGhost .studio-pen-stroke')).toHaveCount(1);
    await page.mouse.up();
    const [ink] = await waitForAdded(page, before);
    expect(ink.kind).toBe('ink');
    expect(ink.chunks.flat().length).toBeGreaterThan(3);
    await expect(page.locator('#studioGhost .studio-pen-stroke')).toHaveCount(0);
  });

  test('the eraser removes what it passes over, in one undo step', async ({ page }) => {
    await openCanvas(page, { view: HOME_VIEW });
    await focusCanvas(page);
    await page.keyboard.press('e');
    const before = await pageOrder(page);
    await dragWorld(page, [60, 20], [60, 200], { steps: 12, release: false });
    await expect(page.locator('#studioScene [data-erasing]')).not.toHaveCount(0);
    await page.mouse.up();
    await expect.poll(async () => (await pageOrder(page)).filter((id) => ['a', 'c'].includes(id))).toEqual([]);
    expect(await pageOrder(page)).toContain('b');
    await page.keyboard.press('Control+z');
    await expect.poll(() => pageOrder(page)).toEqual(before);
  });

  test('a locked tool keeps drawing: double press, Q, Shift+letter and the dock lock', async ({ page }) => {
    await openCanvas(page, { doc: emptyDiagram(), view: HOME_VIEW });
    await focusCanvas(page);
    await page.keyboard.press('r');
    await page.keyboard.press('r');
    await expect.poll(() => toolLocked(page)).toBe(true);
    await expect(page.locator('#studioDockLock')).toHaveAttribute('aria-pressed', 'true');
    const before = await pageOrder(page);
    await dragWorld(page, [0, 0], [100, 60]);
    await dragWorld(page, [200, 0], [300, 60]);
    await waitForAdded(page, before, 2);
    expect(await currentTool(page)).toBe('rect');
    await expect(textInput(page)).toBeHidden();

    await page.keyboard.press('q');
    await expect.poll(() => toolLocked(page)).toBe(false);
    await page.locator('#studioDockLock').click();
    await expect.poll(() => toolLocked(page)).toBe(true);
    await expect(page.locator('#studioCanvas')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect.poll(() => currentTool(page)).toBe('select');
    await expect.poll(() => toolLocked(page)).toBe(false);

    await page.keyboard.press('Shift+O');
    await expect.poll(() => currentTool(page)).toBe('ellipse');
    await expect.poll(() => toolLocked(page)).toBe(true);
  });

  test('only a real double press locks a tool: held keys, other keys and drawing in between do not', async ({ page }) => {
    await openCanvas(page, { doc: emptyDiagram(), view: HOME_VIEW });
    // However fast the input, every press below lands inside the double-press window.
    await page.evaluate(() => {
      const frozen = performance.now();
      performance.now = () => frozen;
    });
    await focusCanvas(page);
    const svg = page.locator('#studioCanvas');
    for (const [key, tool] of [['r', 'rect'], ['l', 'line'], ['a', 'arrow'], ['v', 'select']]) {
      await page.keyboard.down(key);
      for (let count = 0; count < 4; count += 1) {
        await svg.dispatchEvent('keydown', { key, code: `Key${key.toUpperCase()}`, repeat: true, bubbles: true, cancelable: true });
      }
      await page.keyboard.up(key);
      await expect.poll(() => currentTool(page)).toBe(tool);
      expect(await toolLocked(page)).toBe(false);
    }

    for (const key of ['r', 'l', 'r', 'a', 'l']) await page.keyboard.press(key);
    await expect.poll(() => currentTool(page)).toBe('line');
    expect(await toolLocked(page)).toBe(false);

    await page.keyboard.press('Escape');
    await page.keyboard.press('r');
    let before = await pageOrder(page);
    await dragWorld(page, [0, 0], [120, 60]);
    await waitForAdded(page, before);
    await expect(textInput(page)).toBeFocused();
    await page.keyboard.type('Cart');
    await page.keyboard.press('Enter');
    await expect(page.locator('#studioCanvas')).toBeFocused();
    await page.keyboard.press('r');
    await expect.poll(() => currentTool(page)).toBe('rect');
    expect(await toolLocked(page)).toBe(false);
    before = await pageOrder(page);
    await dragWorld(page, [200, 0], [320, 60]);
    await waitForAdded(page, before);
    await expect(textInput(page)).toBeFocused();
    await expect.poll(() => currentTool(page)).toBe('select');

    await page.keyboard.press('Escape');
    await page.keyboard.press('t');
    await page.keyboard.press('t');
    await page.keyboard.press('t');
    await expect.poll(() => toolLocked(page)).toBe(true);
    expect(await currentTool(page)).toBe('text');
  });

  test('the dock is one tab stop with arrow-key navigation, pressed state and tooltips', async ({ page }) => {
    await openCanvas(page, { view: HOME_VIEW });
    const dock = page.locator('#studioDock');
    await expect(dock.locator('[tabindex="0"]')).toHaveCount(1);
    await expect(page.locator('#studioTool-select')).toHaveAttribute('aria-pressed', 'true');
    await page.locator('#studioTool-ellipse').click();
    await expect.poll(() => currentTool(page)).toBe('ellipse');
    await expect(page.locator('#studioTool-ellipse')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#studioTool-select')).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('#studioCanvas')).toBeFocused();

    await page.locator('#studioTool-ellipse').focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('#studioTool-diamond')).toBeFocused();
    await expect(dock.locator('[tabindex="0"]')).toHaveCount(1);
    await expect(page.locator('#studioTool-diamond')).toHaveAttribute('tabindex', '0');
    await page.keyboard.press('Enter');
    await expect.poll(() => currentTool(page)).toBe('diamond');
    await page.keyboard.press('Home');
    await expect(page.locator('#studioTool-select')).toBeFocused();
    await page.keyboard.press('End');
    await expect(page.locator('#studioDockLock')).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('#studioTool-select')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.locator('#studioCanvas')).toBeFocused();

    await page.locator('#studioTool-rect').hover();
    const tip = page.locator('#studioTool-rect .studio-dock-tip');
    await expect(tip).toBeVisible();
    await expect(tip).toContainText('Rectangle');
    await expect(tip.locator('kbd')).toHaveText('R');
    await expect(page.locator('#studioTool-rect')).toHaveAccessibleName('Rectangle (R)');
  });

  test('the shape picker arms a library shape, remembers it as recent and opens the library', async ({ page }) => {
    await openCanvas(page, { view: HOME_VIEW });
    await page.getByTestId('topbar-more').click();
    await page.getByRole('menuitem', { name: 'Folders', exact: true }).click();
    await page.locator('#studioDockShapes').click();
    const pop = page.locator('.studio-dock-pop');
    await expect(pop).toBeVisible();
    await expect(pop.locator('.studio-dock-shapes-title')).toHaveText('Common shapes');
    const first = pop.locator('.studio-dock-shape').first();
    await expect(first).toBeFocused();
    const ref = await pop.locator('.studio-dock-shape').nth(1).getAttribute('data-ref');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Enter');
    await expect(pop).toBeHidden();
    await expect.poll(() => studioState(page, (state) => [state.tool, state.toolShape])).toEqual(['shape', ref]);
    await expect(page.locator('#studioDockShapes')).toHaveAttribute('aria-pressed', 'true');

    const before = await pageOrder(page);
    await clickWorld(page, [500, 300]);
    const [placed] = await waitForAdded(page, before);
    expect(await shapeRefOf(page, placed.id)).toBe(ref);
    await page.keyboard.press('Escape');

    await page.locator('#studioDockShapes').click();
    await expect(pop.locator('.studio-dock-shapes-title')).toHaveText('Recent and common shapes');
    await expect(pop.locator('.studio-dock-shape').first()).toHaveAttribute('data-ref', ref);
    await expect(page.locator('#studioTabShapes')).not.toHaveAttribute('aria-selected', 'true');
    await pop.locator('#studioDockMoreShapes').click();
    await expect(pop).toBeHidden();
    await expect(page.locator('#studioTabShapes')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('#studioLibrarySearch')).toBeFocused();
  });

  test('"More shapes…" reopens a hidden sidebar on the Shapes tab with the search focused', async ({ page }) => {
    await openCanvas(page, { view: HOME_VIEW, panel: 'tree' });
    await page.getByTestId('topbar-more').click();
    await page.getByRole('menuitem', { name: 'View options' }).click();
    await page.getByRole('menuitemcheckbox', { name: 'Show sidebar' }).click();
    await expect(page.locator('#studioSidebar')).toBeHidden();
    await page.locator('#studioDockShapes').click();
    await page.locator('#studioDockMoreShapes').click();
    await expect(page.locator('#studioSidebar')).toBeVisible();
    await expect(page.locator('#studioTabShapes')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('#studioLibrarySearch')).toBeFocused();
    const before = await pageOrder(page);
    await page.keyboard.type('diamond');
    await page.keyboard.press('Enter');
    const [placed] = await waitForAdded(page, before);
    expect(await shapeRefOf(page, placed.id)).toMatch(/diamond$/);
  });

  test('an empty page shows a hint until something is drawn', async ({ page }) => {
    await openCanvas(page, { doc: emptyDiagram(), view: HOME_VIEW });
    const hint = page.locator('#studioEmptyHint');
    await expect(hint).toBeVisible();
    await expect(hint).toContainText('Drag a shape in, or start from one of these.');
    await focusCanvas(page);
    await page.keyboard.press('r');
    await dragWorld(page, [0, 0], [100, 60], { release: false });
    await expect(hint).toBeHidden();
    await page.mouse.up();
    await page.keyboard.press('Escape');
    await expect(hint).toBeHidden();
    await page.keyboard.press('Control+z');
    await expect(hint).toBeVisible();
    expect(await addedObjects(page, [])).toEqual([]);
  });

  for (const viewport of [VIEWPORT, { width: 620, height: 800 }]) {
    test(`the empty page keeps shape search in the library at ${viewport.width} px`, async ({ page }) => {
      await page.setViewportSize(viewport);
      const errors = await openCanvas(page, { doc: emptyDiagram() });
      await expect(page.locator('#studioEmptyHint').getByRole('button', { name: 'Search shapes' })).toHaveCount(0);
      await showShapes(page);
      await expect(page.locator('#studioTabShapes')).toHaveAttribute('aria-selected', 'true');
      const field = page.locator('#studioLibrarySearch');
      await field.focus();
      await expect(field).toBeInViewport();
      const before = await pageOrder(page);
      await page.keyboard.type('diamond');
      await page.keyboard.press('Enter');
      const [placed] = await waitForAdded(page, before);
      expect(await shapeRefOf(page, placed.id)).toMatch(/diamond$/);
      await expect(page.locator('#studioEmptyHint')).toBeHidden();
      expect(errors).toEqual([]);
    });
  }

  test('the empty-page search shortcut works from the keyboard', async ({ page }) => {
    await openCanvas(page, { doc: emptyDiagram() });
    await focusCanvas(page);
    await page.keyboard.press('/');
    await expect(page.locator('#studioQuickCreateInput')).toBeFocused();
  });

  test('Esc returns any tool to Select', async ({ page }) => {
    await openCanvas(page, { doc: simpleDiagram(), view: HOME_VIEW });
    await focusCanvas(page);
    for (const key of ['h', 'a', 'l', 'p', 'e', 't']) {
      await page.keyboard.press(key);
      await expect.poll(() => currentTool(page)).not.toBe('select');
      await page.keyboard.press('Escape');
      await expect.poll(() => currentTool(page)).toBe('select');
    }
  });
});
