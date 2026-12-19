import { expect } from '@playwright/test';

import { emptyDiagram, openStudio, simpleDiagram, studioObject, studioState } from './studio-panels-fixture.mjs';

export { emptyDiagram, simpleDiagram, studioObject, studioState };

/** Shared steps for the canvas specs: open a drawing, convert coordinates and read the store. */

/**
 * Opens `doc` in the Studio with reduced motion (so view changes are immediate), waits until the canvas
 * has mounted and painted, and returns the list of page and console errors (it keeps filling).
 */
export async function openCanvas(page, { doc = simpleDiagram(), reducedMotion = true, view = null, ...options } = {}) {
  if (reducedMotion) await page.emulateMedia({ reducedMotion: 'reduce' });
  const errors = await openStudio(page, { doc, ...options });
  await expect(page.locator('#studioDock .studio-dock-button').first()).toBeVisible();
  await page.waitForFunction(() => Boolean(window.__studio?.canvas));
  await expect(page.locator('#studioScene > *')).toHaveCount(visibleCount(doc));
  if (view) await setView(page, view);
  return errors;
}

/**
 * The view most specs use at a 1440×900 viewport: world (0, 0) sits about 200 px in from the canvas's
 * top-left corner, so world x -150…620 and y -120…500 are on screen and clear of the dock.
 */
export const HOME_VIEW = Object.freeze({ x: -200, y: -200, zoom: 1 });
export const VIEWPORT = Object.freeze({ width: 1440, height: 900 });

function visibleCount(doc) {
  const page = doc.pages[doc.pageOrder[0]];
  return page.order.filter((id) => page.objects[id]?.kind !== 'group').length;
}

/** A one-page diagram holding `objects` in `order` (all of them, in key order, by default). */
export function diagramOf(objects, order = Object.keys(objects)) {
  return {
    version: 2, id: 'canvas', title: 'Canvas', tickets: [],
    pages: { p1: { name: 'Page 1', objects, order } },
    pageOrder: ['p1'],
  };
}

/** A diagram with `count` shapes in a grid (and a connector between neighbours every few shapes). */
export function gridDiagram(count, { connectors = true } = {}) {
  const objects = {};
  const order = [];
  const columns = Math.ceil(Math.sqrt(count));
  for (let index = 0; index < count; index += 1) {
    const id = `n${index}`;
    const x = (index % columns) * 160;
    const y = Math.floor(index / columns) * 100;
    objects[id] = { kind: index % 3 === 0 ? 'ellipse' : 'rect', text: `Item ${index}`, box: [x, y, 120, 60] };
    order.push(id);
    if (connectors && index % 5 === 1) {
      const edge = `e${index}`;
      objects[edge] = { kind: 'arrow', from: [`n${index - 1}`, 'east'], to: [id, 'west'] };
      order.push(edge);
    }
  }
  return {
    version: 2, id: 'grid', title: 'Grid', tickets: [],
    pages: { p1: { name: 'Page 1', objects, order } },
    pageOrder: ['p1'],
  };
}

/** The client (viewport) point of a world point on the canvas. */
export async function toClient(page, x, y) {
  const [cx, cy] = await page.evaluate(([px, py]) => window.__studio.canvas.worldToClient(px, py), [x, y]);
  return { x: cx, y: cy };
}

/** The current viewport `{x, y, zoom}`. */
export function canvasView(page) {
  return page.evaluate(() => ({ ...window.__studio.canvas.view.get() }));
}

/** Resolves after the page has run `count` animation frames, so work the canvas scheduled is drawn. */
export function nextFrames(page, count = 2) {
  return page.evaluate((frames) => new Promise((resolve) => {
    const step = (left) => (left === 0 ? resolve() : requestAnimationFrame(() => step(left - 1)));
    step(frames);
  }), count);
}

/**
 * Sets the viewport so world point (x, y) is at the top-left of the canvas, at `zoom`. `view.get()`
 * changes at once but the canvas redraws in its next animation frame, so this also waits for that
 * frame: until then the handles still sit where the previous view put them.
 */
export async function setView(page, { x = -40, y = -80, zoom = 1 } = {}) {
  await page.evaluate((next) => window.__studio.canvas.view.set(next), { x, y, zoom });
  await expect.poll(() => canvasView(page)).toEqual({ x, y, zoom });
  await nextFrames(page);
}

/**
 * Presses the mouse at world point `from`, moves through `steps` points to `to` and releases. With
 * `release: false` the button and any `modifiers` stay down for the caller to release.
 */
export async function dragWorld(page, from, to, { steps = 8, modifiers = [], release = true } = {}) {
  const start = await toClient(page, ...from);
  const end = await toClient(page, ...to);
  for (const key of modifiers) await page.keyboard.down(key);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps });
  if (!release) return;
  await page.mouse.up();
  for (const key of modifiers) await page.keyboard.up(key);
}

/** Clicks the world point `at`, holding `modifiers` (e.g. `['Shift']`) while it does. */
export async function clickWorld(page, at, { modifiers = [], ...options } = {}) {
  const point = await toClient(page, ...at);
  for (const key of modifiers) await page.keyboard.down(key);
  await page.mouse.click(point.x, point.y, options);
  for (const key of modifiers) await page.keyboard.up(key);
}

/** The ids of the current selection. */
export function selection(page) {
  return page.evaluate(() => [...window.__studio.getState().selection]);
}

/** The ids on the current page, in z-order. */
export function pageOrder(page) {
  return page.evaluate(() => {
    const state = window.__studio.getState();
    return [...state.document.pages[state.pageId].order];
  });
}

/** The objects on the current page that are not in `before`. */
export async function addedObjects(page, before) {
  const ids = await pageOrder(page);
  const known = new Set(before);
  const out = [];
  for (const id of ids) if (!known.has(id)) out.push({ id, ...(await studioObject(page, id)) });
  return out;
}

/** Whether the store has an edit to undo. */
export function canUndo(page) {
  return page.evaluate(() => window.__studio.getState().history.canUndo);
}

/** The tool the store holds. */
export function currentTool(page) {
  return page.evaluate(() => window.__studio.getState().tool);
}

/** Focuses the canvas without clicking it. */
export async function focusCanvas(page) {
  await page.evaluate(() => document.getElementById('studioCanvas').focus());
  await expect(page.locator('#studioCanvas')).toBeFocused();
}

/** Waits until exactly `count` objects exist that are not in `before`, and returns them. */
export async function waitForAdded(page, before, count = 1) {
  await expect.poll(async () => (await addedObjects(page, before)).length).toBe(count);
  return addedObjects(page, before);
}

/** The pack ref the object `id` draws, e.g. `rect` or `basic.cylinder`. */
export function shapeRefOf(page, id) {
  return page.evaluate((key) => {
    const state = window.__studio.getState();
    return window.LedgerBoardDiagram.shapeRef(state.document.pages[state.pageId].objects[key]);
  }, id);
}

/** The box a shape `ref` gets when it is placed centred on world `point`, snapped to the default grid. */
export function dropBox(page, ref, point) {
  return page.evaluate(([shape, at]) => window.LedgerBoardDiagram.canvasDropBox(shape, at, { grid: 20 }), [ref, point]);
}

/** The inline text editor's field. */
export function textInput(page) {
  return page.locator('#studioTextInput');
}

/**
 * The whole-pixel centre of a handle (by test id) in client coordinates, read once the handle holds
 * still. The canvas redraws its overlay in the animation frame after a view or store change, so a box
 * read before that frame is where the previous frame drew the handle; a press there misses it.
 */
export async function handleCentre(page, testId) {
  await expect(page.getByTestId(testId)).toBeVisible();
  let centre = null;
  await expect.poll(async () => {
    centre = await page.evaluate((id) => new Promise((resolve) => {
      const find = () => document.querySelector(`[data-testid="${id}"]`);
      const read = (node) => {
        const box = node?.getBoundingClientRect();
        return box && box.width > 0 && box.height > 0 ? [box.x, box.y, box.width, box.height] : null;
      };
      const first = read(find());
      requestAnimationFrame(() => requestAnimationFrame(() => {
        const node = find();
        const last = read(node);
        if (!first || !last || first.some((value, index) => value !== last[index])) return resolve(null);
        const x = Math.round(last[0] + last[2] / 2);
        const y = Math.round(last[1] + last[3] / 2);
        // The point must reach the handle itself, not something drawn over it.
        resolve(node.contains(document.elementFromPoint(x, y)) ? { x, y } : null);
      }));
    }), testId);
    return centre !== null;
  }, { message: `${testId} to hold still and take presses at its centre` }).toBe(true);
  return centre;
}

/** Drags a handle (by test id) to world point `to`. */
export async function dragHandle(page, testId, to, { steps = 8, modifiers = [], release = true } = {}) {
  const start = await handleCentre(page, testId);
  const end = await toClient(page, ...to);
  for (const key of modifiers) await page.keyboard.down(key);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps });
  if (!release) return;
  await page.mouse.up();
  for (const key of modifiers) await page.keyboard.up(key);
}

/** Hovers world point `at` and waits until the canvas shows its connection handles. */
export async function hoverShape(page, at) {
  const point = await toClient(page, ...at);
  await page.mouse.move(point.x - 3, point.y - 3);
  await page.mouse.move(point.x, point.y);
  await expect(page.getByTestId('studio-connect-east')).toBeVisible();
}
