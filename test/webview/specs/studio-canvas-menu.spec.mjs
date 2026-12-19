import { test, expect } from '@playwright/test';

import {
  HOME_VIEW, VIEWPORT, canvasView, clickWorld, focusCanvas, openCanvas, pageOrder, selection, setView, studioObject, toClient, waitForAdded,
} from './studio-canvas-fixture.mjs';

test.use({ viewport: VIEWPORT });

/** Right-clicks the world point `at` and returns the menu that opens. */
async function contextMenuAt(page, at, label) {
  const point = await toClient(page, ...at);
  await page.mouse.click(point.x, point.y, { button: 'right' });
  const menu = page.getByRole('menu', { name: label });
  await expect(menu).toBeVisible();
  return menu;
}

const item = (menu, name) => menu.locator(`.studio-menu-item[data-label="${name.toLowerCase()}"]`);

test.describe('Studio canvas context menu', () => {
  test('right-clicking a shape selects it and lists its actions', async ({ page }) => {
    const errors = await openCanvas(page, { view: HOME_VIEW });
    const menu = await contextMenuAt(page, [60, 190], 'Selection actions');
    expect(await selection(page)).toEqual(['c']);
    for (const name of ['Cut', 'Copy', 'Paste', 'Duplicate', 'Edit text', 'Add connected shape…', 'Order', 'Lock', 'Copy style', 'Zoom to selection', 'Delete']) {
      await expect(item(menu, name)).toBeEnabled();
    }
    await expect(item(menu, 'Paste style')).toBeDisabled();
    await expect(item(menu, 'Group')).toHaveCount(0);
    await expect(item(menu, 'Cut')).toContainText('Ctrl+X');

    const before = await pageOrder(page);
    await item(menu, 'Duplicate').click();
    await expect(menu).toHaveCount(0);
    const [copy] = await waitForAdded(page, before);
    expect(copy.text).toBe('Gamma');

    // The copy sits a step down and right, so the corner of the original is still clear.
    const again = await contextMenuAt(page, [6, 166], 'Selection actions');
    await item(again, 'Delete').click();
    await expect.poll(() => pageOrder(page)).toEqual(['a', 'b', 'ab', copy.id]);
    expect(errors).toEqual([]);
  });

  test('right-clicking empty canvas offers paste, a new shape here, select all and zoom', async ({ page }) => {
    await openCanvas(page, { view: HOME_VIEW });
    await clickWorld(page, [60, 30]);
    const menu = await contextMenuAt(page, [620, 420], 'Canvas actions');
    expect(await selection(page)).toEqual([]);
    await expect(item(menu, 'Paste')).toBeEnabled();
    await expect(item(menu, 'Keyboard shortcuts')).toBeEnabled();

    const before = await pageOrder(page);
    await item(menu, 'Add shape here…').click();
    const input = page.locator('#studioQuickCreateInput');
    await expect(input).toBeFocused();
    await input.fill('ellipse');
    await expect(page.locator('.studio-quick-option[aria-selected="true"]')).toHaveAttribute('data-ref', 'ellipse');
    await page.keyboard.press('Enter');
    const [shape] = await waitForAdded(page, before);
    const [x, y, width, height] = shape.box;
    expect(Math.abs(x + width / 2 - 620)).toBeLessThanOrEqual(20);
    expect(Math.abs(y + height / 2 - 420)).toBeLessThanOrEqual(20);

    await page.keyboard.press('Escape');
    const second = await contextMenuAt(page, [500, 460], 'Canvas actions');
    await item(second, 'Select all').click();
    await expect.poll(async () => (await selection(page)).length).toBe(5);

    const third = await contextMenuAt(page, [500, 460], 'Canvas actions');
    await item(third, 'Zoom to 100%').click();
    await expect.poll(async () => (await canvasView(page)).zoom).toBe(1);
    await setView(page, { x: 3000, y: 3000, zoom: 2 });
    const fourth = await contextMenuAt(page, [3100, 3100], 'Canvas actions');
    await item(fourth, 'Zoom to fit').click();
    await expect.poll(async () => {
      const host = await page.locator('#studioCanvasHost').boundingBox();
      const inside = async (x, y) => {
        const point = await toClient(page, x, y);
        return point.x >= host.x && point.x <= host.x + host.width && point.y >= host.y && point.y <= host.y + host.height;
      };
      return (await inside(0, 0)) && (await inside(x + width, y + height));
    }).toBe(true);
  });

  test('a multi-selection can be grouped and aligned from the menu', async ({ page }) => {
    await openCanvas(page, { view: HOME_VIEW });
    await page.evaluate(() => window.__studio.setSelection(['b', 'c']));
    const menu = await contextMenuAt(page, [300, 30], 'Selection actions');
    expect((await selection(page)).sort()).toEqual(['b', 'c']);
    await item(menu, 'Align and distribute').click();
    const submenu = page.getByRole('menu', { name: 'Align and distribute' });
    await expect(submenu).toBeVisible();
    await expect(item(submenu, 'Align left')).toBeFocused();
    await expect(item(submenu, 'Distribute horizontally')).toHaveCount(0);
    await item(submenu, 'Align left').click();
    await expect.poll(async () => (await studioObject(page, 'b')).box[0]).toBe(0);

    await page.evaluate(() => window.__studio.setSelection(['a', 'b', 'c']));
    const three = await contextMenuAt(page, [60, 190], 'Selection actions');
    await item(three, 'Align and distribute').click();
    await expect(item(page.getByRole('menu', { name: 'Align and distribute' }), 'Distribute vertically')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(item(three, 'Align and distribute')).toBeFocused();
    await item(three, 'Group').click();
    await expect.poll(async () => (await selection(page)).length).toBe(1);
    const [group] = await selection(page);
    expect((await studioObject(page, group)).kind).toBe('group');

    const grouped = await contextMenuAt(page, [60, 190], 'Selection actions');
    await item(grouped, 'Ungroup').click();
    await expect.poll(async () => (await selection(page)).length).toBe(3);
  });

  test('copy style and paste style carry the look of one shape to another', async ({ page }) => {
    await openCanvas(page, { view: HOME_VIEW });
    await page.evaluate(() => window.__studio.applyStyle({ fill: '#fde68a', stroke: '#b45309', strokeWidth: 3 }, ['a']));
    const source = await contextMenuAt(page, [60, 30], 'Selection actions');
    await item(source, 'Copy style').click();
    await expect(page.locator('#studioAnnouncer')).toHaveText('Style copied.');

    const target = await contextMenuAt(page, [60, 190], 'Selection actions');
    await expect(item(target, 'Paste style')).toBeEnabled();
    await item(target, 'Paste style').click();
    await expect.poll(async () => (await studioObject(page, 'c')).style).toMatchObject({ fill: '#fde68a', stroke: '#b45309', strokeWidth: 3 });
    await page.keyboard.press('Control+z');
    await expect.poll(async () => (await studioObject(page, 'c')).style?.fill).toBeUndefined();

    await clickWorld(page, [300, 30]);
    await page.keyboard.press('Control+Alt+v');
    await expect.poll(async () => (await studioObject(page, 'b')).style).toMatchObject({ fill: '#fde68a', stroke: '#b45309' });
  });

  test('lock and unlock from the menu, and a locked shape cannot be cut or deleted', async ({ page }) => {
    await openCanvas(page, { view: HOME_VIEW });
    const menu = await contextMenuAt(page, [60, 30], 'Selection actions');
    await item(menu, 'Lock').click();
    await expect.poll(async () => (await studioObject(page, 'a')).locked).toBe(true);

    const locked = await contextMenuAt(page, [60, 30], 'Selection actions');
    await expect(item(locked, 'Cut')).toBeDisabled();
    await expect(item(locked, 'Delete')).toBeDisabled();
    await expect(item(locked, 'Copy')).toBeEnabled();
    await item(locked, 'Unlock').click();
    await expect.poll(async () => (await studioObject(page, 'a')).locked ?? false).toBe(false);
  });

  test('Fit to text resizes the selected shapes to their text and is not offered for connectors', async ({ page }) => {
    const errors = await openCanvas(page, { view: HOME_VIEW });
    await page.evaluate(() => {
      const store = window.__studio;
      const fitText = store.fitText;
      window.__fitCalls = [];
      store.fitText = (...args) => {
        window.__fitCalls.push(args);
        return fitText(...args);
      };
    });
    const menu = await contextMenuAt(page, [60, 30], 'Selection actions');
    await expect(item(menu, 'Fit to text')).toBeEnabled();
    await item(menu, 'Fit to text').click();
    await expect(menu).toHaveCount(0);
    expect(await page.evaluate(() => window.__fitCalls)).toEqual([[['a']]]);

    const connector = await contextMenuAt(page, [180, 30], 'Selection actions');
    await expect(item(connector, 'Fit to text')).toHaveCount(0);
    await page.keyboard.press('Escape');

    await page.evaluate(() => {
      window.__studio.setSelection(['c']);
      window.__studio.lock(true);
    });
    const locked = await contextMenuAt(page, [60, 190], 'Selection actions');
    await expect(item(locked, 'Fit to text')).toBeDisabled();
    expect(errors).toEqual([]);
  });

  test('a connector menu edits the label and switches the routing', async ({ page }) => {
    await openCanvas(page, { view: HOME_VIEW });
    const menu = await contextMenuAt(page, [180, 30], 'Selection actions');
    expect(await selection(page)).toEqual(['ab']);
    await expect(item(menu, 'Add connected shape…')).toHaveCount(0);
    await item(menu, 'Connector style').click();
    const styles = page.getByRole('menu', { name: 'Connector style' });
    await expect(styles.getByRole('menuitemcheckbox', { name: 'Straight' })).toHaveAttribute('aria-checked', 'true');
    await styles.getByRole('menuitemcheckbox', { name: 'Elbow' }).click();
    await expect.poll(() => page.evaluate(() => {
      const state = window.__studio.getState();
      return window.LedgerBoardDiagram.connectorRouting(state.document.pages[state.pageId].objects.ab);
    })).toBe('elbow');

    const again = await contextMenuAt(page, [180, 30], 'Selection actions');
    await item(again, 'Edit label').click();
    const editor = page.locator('#studioTextEditor');
    await expect(editor).toBeVisible();
    await expect(editor).toHaveAttribute('data-kind', 'connector');
  });

  test('Shift+F10 opens the menu from the keyboard, and Esc returns focus to the canvas', async ({ page }) => {
    await openCanvas(page, { view: HOME_VIEW });
    await focusCanvas(page);
    await page.evaluate(() => window.__studio.setSelection(['a']));
    await page.keyboard.press('Shift+F10');
    const menu = page.getByRole('menu', { name: 'Selection actions' });
    await expect(menu).toBeVisible();
    await expect(item(menu, 'Cut')).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(item(menu, 'Copy')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await expect(page.locator('#studioCanvas')).toBeFocused();

    await page.evaluate(() => window.__studio.clearSelection());
    await page.keyboard.press('ContextMenu');
    await expect(page.getByRole('menu', { name: 'Canvas actions' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('#studioCanvas')).toBeFocused();
  });
});
