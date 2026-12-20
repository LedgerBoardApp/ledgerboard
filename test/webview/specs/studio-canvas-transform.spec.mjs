import { createRequire } from 'node:module';

import { test, expect } from '@playwright/test';

import {
  HOME_VIEW, VIEWPORT, canUndo, diagramOf, dragHandle, dragWorld, handleCentre, nextFrames, openCanvas, simpleDiagram, studioObject, toClient,
} from './studio-canvas-fixture.mjs';

const { crossingDiagram, mailDragDiagram } = createRequire(import.meta.url)('../../fixtures/diagram-fixtures.js');

test.use({ viewport: VIEWPORT });

const boxOf = async (page, id) => (await studioObject(page, id)).box;

const halos = (page, ids) => page.evaluate((keys) => Object.fromEntries(keys.map((id) => {
  const node = document.querySelector(`#studioScene [data-object-id="${id}"] [data-label-halo]`);
  return [id, node && ['x', 'y', 'width', 'height'].map((key) => Number(node.getAttribute(key)))];
})), ids);

const overlapping = (a, b) => a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3];
const centre = (box) => [box[0] + box[2] / 2, box[1] + box[3] / 2];

async function sampleDrag(page, from, to, ids, steps) {
  const start = await toClient(page, ...from);
  const end = await toClient(page, ...to);
  await page.keyboard.down('Control');
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  const initial = await halos(page, ids);
  for (const id of ids) expect(initial[id], `${id} is drawn before the drag`).not.toBeNull();
  const samples = [initial];
  for (let step = 1; step <= steps; step++) {
    await page.mouse.move(start.x + (end.x - start.x) * step / steps, start.y + (end.y - start.y) * step / steps);
    await nextFrames(page);
    const boxes = await halos(page, ids);
    for (const id of ids) expect(boxes[id], `${id} is drawn at step ${step}`).not.toBeNull();
    expect(overlapping(...ids.map((id) => boxes[id])), `labels overlap at step ${step}`).toBe(false);
    if (samples.length) {
      for (const id of ids) {
        const [x, y] = centre(samples.at(-1)[id]);
        const [nextX, nextY] = centre(boxes[id]);
        expect(Math.hypot(nextX - x, nextY - y), `${id} jumps at step ${step}`).toBeLessThanOrEqual(80);
      }
    }
    samples.push(boxes);
  }
  await page.mouse.up();
  await page.keyboard.up('Control');
  await expect.poll(() => page.evaluate(() => window.__studio.getState().preview === null)).toBe(true);
  await nextFrames(page);
  const released = await halos(page, ids);
  for (const id of ids) {
    for (const [index, value] of samples.at(-1)[id].entries()) expect(Math.abs(value - released[id][index]), `${id} differs on release`).toBeLessThanOrEqual(0.02);
  }
  return samples;
}

/** Polls until `id`'s box is within one unit of `expected` (the press lands on a handle's pixel centre). */
async function expectBoxNear(page, id, expected) {
  await expect.poll(async () => {
    const box = await boxOf(page, id);
    return box.every((value, index) => Math.abs(value - expected[index]) <= 1) ? expected : box;
  }).toEqual(expected);
}

test.describe('Studio canvas resizing and rotating', () => {
  test('a corner handle resizes with snapping, shows the size and is one undo step', async ({ page }) => {
    const errors = await openCanvas(page, { view: HOME_VIEW, selection: ['a'] });
    for (const handle of ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']) {
      await expect(page.getByTestId(`studio-handle-${handle}`)).toBeVisible();
    }
    const hit = await page.getByTestId('studio-handle-se').boundingBox();
    expect(Math.min(hit.width, hit.height)).toBeGreaterThanOrEqual(24);

    await dragHandle(page, 'studio-handle-se', [203, 121], { release: false });
    await expect(page.locator('#studioOverlay .studio-badge-text')).toHaveText('200 × 120');
    await page.mouse.up();
    await expect.poll(() => boxOf(page, 'a')).toEqual([0, 0, 200, 120]);
    await expect(page.locator('#studioOverlay .studio-badge')).toHaveCount(0);
    await page.keyboard.press('Control+z');
    await expect.poll(() => boxOf(page, 'a')).toEqual([0, 0, 120, 60]);
    expect(await canUndo(page)).toBe(false);
    expect(errors).toEqual([]);
  });

  test('Shift keeps the aspect ratio and Alt resizes from the centre', async ({ page }) => {
    await openCanvas(page, { view: HOME_VIEW, selection: ['a'] });
    await dragHandle(page, 'studio-handle-se', [190, 70], { modifiers: ['Shift'] });
    await expect.poll(async () => (await boxOf(page, 'a'))[2]).toBeGreaterThan(160);
    const [x, y, width, height] = await boxOf(page, 'a');
    expect([x, y]).toEqual([0, 0]);
    expect(width / height).toBeCloseTo(2, 1);

    await page.keyboard.press('Control+z');
    await expect.poll(() => boxOf(page, 'a')).toEqual([0, 0, 120, 60]);
    await dragHandle(page, 'studio-handle-e', [160, 30], { modifiers: ['Alt'] });
    await expectBoxNear(page, 'a', [-40, 0, 200, 60]);
  });

  test('a shape never resizes below the minimum size', async ({ page }) => {
    await openCanvas(page, { view: HOME_VIEW, selection: ['c'] });
    await dragHandle(page, 'studio-handle-se', [1, 161], { modifiers: ['Control'] });
    await expect.poll(async () => (await boxOf(page, 'c')).slice(2).every((size) => size >= 8)).toBe(true);
    expect((await boxOf(page, 'c')).slice(2)).toEqual([8, 8]);
  });

  test('a multi-selection resizes as one unit', async ({ page }) => {
    await openCanvas(page, { view: HOME_VIEW, selection: ['a', 'c'] });
    await dragHandle(page, 'studio-handle-se', [240, 440]);
    await expect.poll(() => boxOf(page, 'a')).toEqual([0, 0, 240, 120]);
    expect(await boxOf(page, 'c')).toEqual([0, 320, 240, 120]);
    await page.keyboard.press('Control+z');
    await expect.poll(() => boxOf(page, 'c')).toEqual([0, 160, 120, 60]);
    expect(await boxOf(page, 'a')).toEqual([0, 0, 120, 60]);
  });

  test('narrowing a text box reflows its text onto more lines', async ({ page }) => {
    const doc = diagramOf({ t: { kind: 'text', text: 'Several words that wrap when the box is narrow', box: [0, 0, 400, 20] } });
    await openCanvas(page, { doc, view: HOME_VIEW, selection: ['t'] });
    const before = await boxOf(page, 't');
    await dragHandle(page, 'studio-handle-e', [120, before[1] + before[3] / 2], { modifiers: ['Control'] });
    await expect.poll(async () => (await boxOf(page, 't'))[2]).toBeLessThan(140);
    const after = await boxOf(page, 't');
    expect(after[3]).toBeGreaterThan(before[3] * 2);
  });

  test('the rotate handle turns a shape, Shift snaps to 15 degrees and the angle is shown', async ({ page }) => {
    await openCanvas(page, { view: HOME_VIEW, selection: ['a'] });
    const knob = await handleCentre(page, 'studio-handle-rotate');
    const top = await page.evaluate(() => window.__studio.canvas.worldToClient(60, 0));
    expect(knob.y).toBeLessThan(top[1] - 10);

    await dragHandle(page, 'studio-handle-rotate', [200, 40], { modifiers: ['Shift'], release: false });
    await expect(page.locator('#studioOverlay .studio-badge-text')).toHaveText('90°');
    await page.mouse.up();
    await page.keyboard.up('Shift');
    await expect.poll(async () => (await studioObject(page, 'a')).rotation).toBe(90);

    await page.keyboard.press('Control+z');
    await expect.poll(async () => (await studioObject(page, 'a')).rotation ?? 0).toBe(0);
    await dragHandle(page, 'studio-handle-rotate', [200, 30 + 140 * Math.tan(Math.PI / 18)]);
    await expect.poll(async () => Math.round((await studioObject(page, 'a')).rotation ?? 0)).toBe(100);
  });

  test('Esc cancels a resize', async ({ page }) => {
    await openCanvas(page, { view: HOME_VIEW, selection: ['a'] });
    await dragHandle(page, 'studio-handle-se', [300, 200], { release: false });
    await expect(page.locator('#studioCanvasHost')).toHaveAttribute('data-gesture', 'resize');
    await page.keyboard.press('Escape');
    await page.mouse.up();
    expect(await boxOf(page, 'a')).toEqual([0, 0, 120, 60]);
    expect(await canUndo(page)).toBe(false);
  });

  test('connectors follow a shape live while it moves', async ({ page }) => {
    await openCanvas(page, { doc: simpleDiagram(), view: HOME_VIEW });
    const connector = page.locator('#studioScene [data-object-id="ab"]');
    const before = await connector.boundingBox();
    await dragWorld(page, [300, 30], [300, 230], { release: false });
    await expect.poll(async () => (await connector.boundingBox()).height).toBeGreaterThan(before.height + 100);
    await page.mouse.up();
    await expect.poll(async () => (await studioObject(page, 'b')).box).toEqual([240, 200, 120, 60]);
    expect((await studioObject(page, 'ab')).to).toEqual(['b', 'west']);
  });

  test('crossing connector labels redraw in the preview and match their released positions', async ({ page }) => {
    const errors = await openCanvas(page, { doc: crossingDiagram(), view: HOME_VIEW });
    await sampleDrag(page, [40, 200], [40, 350], ['across', 'down'], 20);
    expect((await studioObject(page, 'west')).box).toEqual([0, 320, 80, 60]);
    expect(errors).toEqual([]);
  });

  test('long connector labels keep their sides through a diagonal drag preview', async ({ page }) => {
    const errors = await openCanvas(page, { doc: mailDragDiagram(), view: HOME_VIEW });
    await sampleDrag(page, [330, 30], [342, 212], ['e', 'r'], 22);
    expect((await studioObject(page, 'b')).box).toEqual([272, 182, 140, 60]);
    expect(errors).toEqual([]);
  });
});
