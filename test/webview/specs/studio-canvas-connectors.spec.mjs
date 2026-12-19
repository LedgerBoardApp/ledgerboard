import { test, expect } from '@playwright/test';

import {
  HOME_VIEW, VIEWPORT, canUndo, clickWorld, currentTool, dragHandle, dragWorld, handleCentre, hoverShape, openCanvas,
  pageOrder, selection, studioObject, textInput, toClient, waitForAdded,
} from './studio-canvas-fixture.mjs';

test.use({ viewport: VIEWPORT });

/** The single added connector and node among `added` (in either order). */
function split(added) {
  const connector = added.find((object) => object.kind === 'arrow' || object.kind === 'line');
  const node = added.find((object) => object !== connector);
  return { connector, node };
}

test.describe('Studio canvas connectors', () => {
  test('hovering a shape shows connection handles and dragging one onto another shape connects them', async ({ page }) => {
    const errors = await openCanvas(page, { view: HOME_VIEW });
    const before = await pageOrder(page);
    await hoverShape(page, [60, 190]);
    for (const side of ['north', 'east', 'south', 'west']) {
      await expect(page.getByTestId(`studio-connect-${side}`)).toBeVisible();
    }
    const hit = await page.getByTestId('studio-connect-east').boundingBox();
    expect(Math.min(hit.width, hit.height)).toBeGreaterThanOrEqual(24);

    await dragHandle(page, 'studio-connect-east', [300, 30], { release: false });
    await expect(page.locator('#studioOverlay .studio-target-outline')).toHaveCount(1);
    await expect(page.locator('#studioCanvasHost')).toHaveAttribute('data-gesture', 'connect');
    await page.mouse.up();

    const [edge] = await waitForAdded(page, before, 1);
    expect(edge.kind).toBe('arrow');
    expect(edge.from[0]).toBe('c');
    expect(edge.to[0]).toBe('b');
    await expect(page.locator('#studioOverlay .studio-target-outline')).toHaveCount(0);
    expect(await selection(page)).toEqual([edge.id]);

    await page.keyboard.press('Control+z');
    await expect.poll(() => pageOrder(page)).toEqual(before);
    expect(await canUndo(page)).toBe(false);
    expect(errors).toEqual([]);
  });

  test('dropping near a port snaps the end to that port', async ({ page }) => {
    await openCanvas(page, { view: HOME_VIEW });
    const before = await pageOrder(page);
    await hoverShape(page, [60, 190]);
    await dragHandle(page, 'studio-connect-east', [303, 64], { release: false });
    await expect(page.locator('#studioOverlay .studio-port.is-active')).toHaveCount(1);
    await page.mouse.up();
    const [edge] = await waitForAdded(page, before, 1);
    expect(edge.to).toEqual(['b', 'south']);
  });

  test('dragging from a connection handle to empty canvas opens quick create and connects the new shape', async ({ page }) => {
    const errors = await openCanvas(page, { view: HOME_VIEW });
    const before = await pageOrder(page);
    await hoverShape(page, [60, 190]);
    await dragHandle(page, 'studio-connect-east', [400, 300]);

    const input = page.locator('#studioQuickCreateInput');
    await expect(input).toBeFocused();
    await expect(input).toHaveAttribute('placeholder', 'Add a connected shape…');
    await expect(page.locator('#studioOverlay .studio-quick-anchor')).toHaveCount(1);
    await input.fill('diamond');
    await expect(page.locator('.studio-quick-option').first()).toHaveAttribute('data-ref', /diamond/);
    await page.keyboard.press('Enter');

    const added = await waitForAdded(page, before, 2);
    const { connector, node } = split(added);
    expect(node.kind).toBe('diamond');
    expect(connector.from[0]).toBe('c');
    expect(connector.to[0]).toBe(node.id);
    const [x, y, width, height] = node.box;
    expect(Math.abs(x + width / 2 - 400)).toBeLessThanOrEqual(20);
    expect(Math.abs(y + height / 2 - 300)).toBeLessThanOrEqual(20);

    // The new shape opens for typing straight away.
    await expect(textInput(page)).toBeFocused();
    await page.keyboard.type('Decide');
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await studioObject(page, node.id)).text).toBe('Decide');
    expect(errors).toEqual([]);
  });

  test('Escape closes quick create without adding anything', async ({ page }) => {
    await openCanvas(page, { view: HOME_VIEW });
    const before = await pageOrder(page);
    await hoverShape(page, [60, 190]);
    await dragHandle(page, 'studio-connect-east', [400, 300]);
    await expect(page.locator('#studioQuickCreateInput')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.locator('#studioQuickCreate')).toHaveCount(0);
    await expect(page.locator('#studioOverlay .studio-quick-anchor')).toHaveCount(0);
    expect(await pageOrder(page)).toEqual(before);
  });

  test('clicking a connection handle creates and connects the next shape in that direction', async ({ page }) => {
    await openCanvas(page, { view: HOME_VIEW });
    const before = await pageOrder(page);
    await hoverShape(page, [60, 190]);
    const plus = await handleCentre(page, 'studio-connect-south');
    await page.mouse.click(plus.x, plus.y);

    const added = await waitForAdded(page, before, 2);
    const { connector, node } = split(added);
    expect(connector.from[0]).toBe('c');
    expect(connector.to[0]).toBe(node.id);
    expect(node.box[1]).toBeGreaterThan(220);
    expect(node.box[0] + node.box[2] / 2).toBeCloseTo(60, 0);

    await expect(textInput(page)).toBeFocused();
    await page.keyboard.type('Next');
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await studioObject(page, node.id)).text).toBe('Next');
    await expect(page.locator('#studioCanvas')).toBeFocused();
  });

  test('a shape can connect to itself through two of its ports', async ({ page }) => {
    await openCanvas(page, { view: HOME_VIEW });
    const before = await pageOrder(page);
    await hoverShape(page, [60, 190]);
    await dragHandle(page, 'studio-connect-east', [61, 222], { steps: 12 });
    const [loop] = await waitForAdded(page, before, 1);
    expect(loop.from).toEqual(['c', 'east']);
    expect(loop.to).toEqual(['c', 'south']);
  });

  test('a connector dragged from a side handle leaves from that side; one drawn from the body stays automatic', async ({ page }) => {
    const errors = await openCanvas(page, { view: HOME_VIEW });
    const start = await pageOrder(page);
    for (const side of ['north', 'east', 'south', 'west']) {
      await hoverShape(page, [60, 190]);
      await dragHandle(page, `studio-connect-${side}`, [300, 30], { steps: 10 });
      const [edge] = await waitForAdded(page, start, 1);
      expect(edge.from, side).toEqual(['c', side]);
      expect(edge.to).toEqual(['b', 'auto']);
      await page.keyboard.press('Control+z');
      await expect.poll(() => pageOrder(page)).toEqual(start);
    }

    // Dropped on empty canvas, the shape chosen in quick create is joined from the same side.
    await hoverShape(page, [60, 190]);
    await dragHandle(page, 'studio-connect-south', [420, 320]);
    await expect(page.locator('#studioQuickCreateInput')).toBeFocused();
    await page.keyboard.press('Enter');
    const created = split(await waitForAdded(page, start, 2));
    expect(created.connector.from).toEqual(['c', 'south']);
    expect(created.connector.to[0]).toBe(created.node.id);
    await page.keyboard.press('Enter');
    await page.keyboard.press('Control+z');
    await expect.poll(() => pageOrder(page)).toEqual(start);

    // The "+" on a handle pins the side it was clicked on as well.
    await hoverShape(page, [60, 190]);
    const plus = await handleCentre(page, 'studio-connect-west');
    await page.mouse.click(plus.x, plus.y);
    const next = split(await waitForAdded(page, start, 2));
    expect(next.connector.from).toEqual(['c', 'west']);
    await page.keyboard.press('Enter');
    await page.keyboard.press('Control+z');
    await expect.poll(() => pageOrder(page)).toEqual(start);

    await page.locator('#studioCanvas').focus();
    await page.keyboard.press('a');
    await dragWorld(page, [60, 200], [300, 30]);
    const [body] = await waitForAdded(page, start, 1);
    expect(body.from).toEqual(['c', 'auto']);
    expect(body.to).toEqual(['b', 'auto']);
    expect(errors).toEqual([]);
  });

  test('the arrow and line tools draw connectors between shapes or free points', async ({ page }) => {
    const errors = await openCanvas(page, { view: HOME_VIEW });
    let before = await pageOrder(page);
    await page.locator('#studioCanvas').focus();
    await page.keyboard.press('a');
    await expect.poll(() => currentTool(page)).toBe('arrow');
    await dragWorld(page, [60, 30], [60, 190]);
    const [arrow] = await waitForAdded(page, before, 1);
    expect(arrow.kind).toBe('arrow');
    expect(arrow.from[0]).toBe('a');
    expect(arrow.to[0]).toBe('c');
    await expect.poll(() => currentTool(page)).toBe('select');

    before = await pageOrder(page);
    await page.keyboard.press('l');
    await expect.poll(() => currentTool(page)).toBe('line');
    await dragWorld(page, [-99, 301], [101, 299]);
    const [line] = await waitForAdded(page, before, 1);
    expect(line.kind).toBe('line');
    expect(line.from).toEqual([-100, 300]);
    expect(line.to).toEqual([100, 300]);
    expect(errors).toEqual([]);
  });

  test('a short click with the arrow tool does not leave a stray connector', async ({ page }) => {
    await openCanvas(page, { view: HOME_VIEW });
    const before = await pageOrder(page);
    await page.locator('#studioCanvas').focus();
    await page.keyboard.press('a');
    await clickWorld(page, [-100, 300]);
    await expect.poll(() => currentTool(page)).toBe('arrow');
    expect(await pageOrder(page)).toEqual(before);
  });

  test('dragging a connector end reconnects it and is one undo step', async ({ page }) => {
    await openCanvas(page, { view: HOME_VIEW, selection: ['ab'] });
    await expect(page.locator('#studioOverlay .studio-sel-connector')).toHaveCount(1);
    await dragHandle(page, 'studio-handle-to', [60, 190], { release: false });
    await expect(page.locator('#studioOverlay .studio-target-outline')).toHaveCount(1);
    await page.mouse.up();
    await expect.poll(async () => (await studioObject(page, 'ab')).to[0]).toBe('c');
    expect((await studioObject(page, 'ab')).from).toEqual(['a', 'east']);
    await page.keyboard.press('Control+z');
    await expect.poll(async () => (await studioObject(page, 'ab')).to).toEqual(['b', 'west']);
    expect(await canUndo(page)).toBe(false);
  });

  test('a connector end can be detached onto empty canvas', async ({ page }) => {
    await openCanvas(page, { view: HOME_VIEW, selection: ['ab'] });
    await dragHandle(page, 'studio-handle-to', [301, 281]);
    await expect.poll(async () => (await studioObject(page, 'ab')).to).toEqual([300, 280]);
  });

  test('segment handles add, move and remove bends', async ({ page }) => {
    const errors = await openCanvas(page, { view: HOME_VIEW, selection: ['ab'] });
    await expect(page.getByTestId('studio-bend-insert-0')).toBeVisible();
    await dragHandle(page, 'studio-bend-insert-0', [181, 99]);
    await expect.poll(async () => (await studioObject(page, 'ab')).bends).toEqual([[180, 100]]);

    await expect(page.getByTestId('studio-bend-0')).toBeVisible();
    await dragHandle(page, 'studio-bend-0', [179, 141]);
    await expect.poll(async () => (await studioObject(page, 'ab')).bends).toEqual([[180, 140]]);

    const bend = await handleCentre(page, 'studio-bend-0');
    await page.mouse.dblclick(bend.x, bend.y);
    await expect.poll(async () => (await studioObject(page, 'ab')).bends ?? []).toEqual([]);
    await expect(page.getByTestId('studio-bend-0')).toHaveCount(0);

    for (let step = 0; step < 3; step += 1) await page.keyboard.press('Control+z');
    await expect.poll(async () => (await studioObject(page, 'ab')).bends ?? []).toEqual([]);
    expect(await canUndo(page)).toBe(false);
    expect(errors).toEqual([]);
  });

  test('double-clicking a connector edits its label on the line, as one undo step', async ({ page }) => {
    const errors = await openCanvas(page, { view: HOME_VIEW });
    const point = await toClient(page, 180, 30);
    await page.mouse.dblclick(point.x, point.y);
    await expect(page.locator('#studioTextEditor')).toHaveAttribute('data-kind', 'connector');
    await expect(textInput(page)).toBeFocused();
    await expect(textInput(page)).toHaveValue('calls');

    const box = await textInput(page).boundingBox();
    expect(Math.abs(box.x + box.width / 2 - point.x)).toBeLessThan(12);
    expect(Math.abs(box.y + box.height / 2 - point.y)).toBeLessThan(12);

    await page.keyboard.press('Control+a');
    await page.keyboard.type('invokes');
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await studioObject(page, 'ab')).text).toBe('invokes');
    await expect(page.locator('#studioTextEditor')).toBeHidden();
    await page.keyboard.press('Control+z');
    await expect.poll(async () => (await studioObject(page, 'ab')).text).toBe('calls');
    expect(await canUndo(page)).toBe(false);
    expect(errors).toEqual([]);
  });

  test('Enter on a selected connector edits its label and a new label can be added', async ({ page }) => {
    await openCanvas(page, { view: HOME_VIEW });
    await page.evaluate(() => window.__studio.connect(['a', 'south'], ['c', 'north']));
    await expect.poll(async () => (await selection(page)).length).toBe(1);
    const [id] = await selection(page);
    expect((await studioObject(page, id)).kind).toBe('arrow');
    await page.locator('#studioCanvas').focus();
    await page.keyboard.press('Enter');
    await expect(textInput(page)).toBeFocused();
    await expect(textInput(page)).toHaveValue('');
    await page.keyboard.type('returns');
    await page.locator('#studioCanvas').click({ position: { x: 40, y: 600 } });
    await expect.poll(async () => (await studioObject(page, id)).text).toBe('returns');
  });
});
