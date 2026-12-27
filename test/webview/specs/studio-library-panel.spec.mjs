import { expect, test } from '@playwright/test';

import {
  HOME_VIEW, canUndo, dropBox, gridDiagram, openCanvas, pageOrder, selection, shapeRefOf, toClient, waitForAdded,
} from './studio-canvas-fixture.mjs';
import { emptyDiagram, openStudio, select, showShapes, simpleDiagram, studioState } from './studio-panels-fixture.mjs';
import { hostPaths, openDiagrams } from './studio-chrome-fixture.mjs';

const TEST_PACK = {
  format: 1,
  id: 'testcloud',
  name: 'Test cloud',
  version: '1.0.0',
  license: 'MIT',
  origin: 'Test geometry',
  description: 'A pack registered while the Studio is open.',
  categories: [{ id: 'compute', name: 'Compute' }, { id: 'data', name: 'Data' }],
  shapes: [
    {
      id: 'server', name: 'Server', category: 'compute', keywords: ['vm'], size: [80, 80],
      geometry: [{ d: [['M', 0, 0], ['L', 'w', 0], ['L', 'w', 'h'], ['L', 0, 'h'], ['Z']] }],
    },
    {
      id: 'bucket', name: 'Bucket', category: 'data', size: [80, 60],
      geometry: [{ d: [['M', 0, 0], ['L', 'w', 0], ['L', 'w*0.8', 'h'], ['L', 'w*0.2', 'h'], ['Z']] }],
    },
  ],
};

const library = (page) => page.locator('#studioLibraryPanel');
const search = (page) => page.locator('#studioLibrarySearch');
const packToggle = (page, name) => library(page).locator('.studio-lib-toggle--pack', { hasText: name });
const item = (page, name, scope) => (scope ?? library(page)).getByRole('button', { name: new RegExp(`^${name}\\b`) }).first();

function objectCount(page) {
  return studioState(page, (state) => Object.keys(state.document.pages[state.pageId].objects).length);
}

/** The world point at the centre of the visible canvas. */
function canvasCentre(page) {
  return page.evaluate(() => {
    const rect = document.getElementById('studioCanvasHost').getBoundingClientRect();
    return window.__studio.canvas.clientToWorld(rect.left + rect.width / 2, rect.top + rect.height / 2);
  });
}

/** Drags library `source` with the mouse, as a person would, and releases it over world point `at`. */
async function dragToWorld(page, source, at) {
  const target = await toClient(page, ...at);
  await source.hover();
  await page.mouse.down();
  await page.mouse.move(target.x - 40, target.y - 40, { steps: 4 });
  await page.mouse.move(target.x, target.y, { steps: 4 });
  await expect(page.locator('#studioCanvasHost')).toHaveAttribute('data-dropping', 'shape');
  await page.mouse.up();
}

const rendered = (page, id) => page.locator(`#studioScene [data-object-id="${id}"]`);

test.describe('Studio shape library', () => {
  test('lists every pack with counts, category accordions and live previews', async ({ page }) => {
    const errors = await openStudio(page, { doc: simpleDiagram() });
    await expect(search(page)).toHaveAttribute('aria-keyshortcuts', '/ Control+K');
    for (const [name, count] of [['Basic shapes', 38], ['Flowchart', 28], ['Symbols', 7], ['Annotation', 10]]) {
      const toggle = packToggle(page, name);
      await expect(toggle).toHaveAttribute('aria-expanded', 'true');
      await expect(toggle.locator('.studio-lib-count')).toHaveText(String(count));
    }
    const shapes = library(page).locator('.studio-lib-group', { hasText: 'Shapes' }).first();
    await expect(shapes.locator('.studio-lib-item')).toHaveCount(22);
    const rectangle = item(page, 'Rectangle', shapes);
    await expect(rectangle).toHaveAttribute('draggable', 'true');
    await expect(rectangle).toHaveAttribute('title', /Rectangle — Basic shapes/);
    await expect(rectangle.locator('.studio-lib-preview svg')).toHaveCount(1);
    await expect(rectangle.locator('.studio-lib-preview svg path, .studio-lib-preview svg rect').first()).toBeAttached();
    expect(errors).toEqual([]);
  });

  test('collapses packs and categories and remembers them for the session', async ({ page }) => {
    await openStudio(page, { doc: simpleDiagram() });
    const flowchart = packToggle(page, 'Flowchart');
    await flowchart.click();
    await expect(flowchart).toHaveAttribute('aria-expanded', 'false');
    await expect(page.locator(`#${await flowchart.getAttribute('aria-controls')}`)).toBeHidden();
    const callouts = library(page).locator('.studio-lib-toggle--group', { hasText: 'Callouts' });
    await callouts.click();
    await expect(callouts).toHaveAttribute('aria-expanded', 'false');

    await openStudio(page, { doc: simpleDiagram() });
    await expect(packToggle(page, 'Flowchart')).toHaveAttribute('aria-expanded', 'false');
    await expect(library(page).locator('.studio-lib-toggle--group', { hasText: 'Callouts' })).toHaveAttribute('aria-expanded', 'false');
    await expect(packToggle(page, 'Basic shapes')).toHaveAttribute('aria-expanded', 'true');
  });

  test('searches by name and keyword, reports empty results and clears with Escape', async ({ page }) => {
    await openStudio(page, { doc: simpleDiagram() });
    await search(page).fill('arrow');
    const results = library(page).locator('[data-section="results"]');
    await expect(results).toBeVisible();
    await expect(results.locator('.studio-lib-results-title')).toHaveText(/^\d+ shapes$/);
    await expect(item(page, 'Right arrow', results)).toBeVisible();
    await expect(library(page).locator('.studio-lib-packs')).toBeHidden();

    await search(page).fill('zzzz-no-shape');
    await expect(results.locator('.studio-lib-results-title')).toHaveText('No matches');
    await expect(results).toContainText('No shapes match “zzzz-no-shape”.');

    await search(page).press('Escape');
    await expect(search(page)).toHaveValue('');
    await expect(results).toBeHidden();
    await expect(library(page).locator('.studio-lib-packs')).toBeVisible();
  });

  test('click places a shape at the view centre, selects it and lists it under recently used', async ({ page }) => {
    await openCanvas(page, { doc: emptyDiagram(), view: HOME_VIEW });
    const recent = library(page).locator('[data-section="recent"]');
    await expect(recent).toBeHidden();
    await item(page, 'Diamond').click();
    await expect.poll(() => objectCount(page)).toBe(1);
    const state = await studioState(page);
    const [id] = state.selection;
    const diamond = state.document.pages[state.pageId].objects[id];
    expect(diamond).toMatchObject({ kind: 'diamond' });
    const [cx, cy] = await canvasCentre(page);
    const [x, y, w, h] = diamond.box;
    expect(Math.abs(x + w / 2 - cx)).toBeLessThanOrEqual(10);
    expect(Math.abs(y + h / 2 - cy)).toBeLessThanOrEqual(10);
    await expect(rendered(page, id)).toBeVisible();
    await expect(recent).toBeHidden();
    await library(page).getByRole('tab', { name: 'Azure', exact: true }).click();
    await library(page).getByRole('tab', { name: 'Shapes', exact: true }).click();
    await expect(recent).toBeVisible();
    await expect(item(page, 'Diamond', recent)).toBeVisible();

    await item(page, 'Cylinder').click();
    await expect.poll(() => objectCount(page)).toBe(2);
    await expect(recent.locator('.studio-lib-item').first()).toHaveAccessibleName(/^Diamond/);
    await library(page).getByRole('tab', { name: 'Azure', exact: true }).click();
    await library(page).getByRole('tab', { name: 'Shapes', exact: true }).click();
    await expect(recent.locator('.studio-lib-item').first()).toHaveAccessibleName(/^Cylinder/);
    const cylinder = await studioState(page, (current) => current.page.objects[current.selection[0]].box);
    expect(cylinder.slice(0, 2)).not.toEqual(diamond.box.slice(0, 2));
    await page.evaluate(() => window.__studio.undo());
    await expect.poll(() => objectCount(page)).toBe(1);
    await expect(rendered(page, id)).toBeVisible();
  });

  test('Alt+click, Alt+Enter and the item menu insert a shape connected to the selected one', async ({ page }) => {
    await openCanvas(page, { doc: simpleDiagram(), view: HOME_VIEW });
    const connectorsFrom = (from) => studioState(page, (state) => Object.entries(state.page.objects)
      .filter(([, object]) => object.from).map(([id, object]) => ({ id, from: object.from[0], to: object.to[0] })))
      .then((list) => list.filter((connector) => connector.from === from));
    await select(page, ['c']);
    await item(page, 'Ellipse').click({ modifiers: ['Alt'] });
    await expect.poll(() => objectCount(page)).toBe(6);
    const [first] = await connectorsFrom('c');
    expect(await shapeRefOf(page, first.to)).toBe('ellipse');
    await expect(rendered(page, first.id)).toBeAttached();
    await expect(rendered(page, first.to)).toBeVisible();
    await page.evaluate(() => window.__studio.undo());
    await expect.poll(() => objectCount(page)).toBe(4);

    await select(page, ['a']);
    await item(page, 'Cylinder').press('Alt+Enter');
    await expect.poll(() => connectorsFrom('a').then((list) => list.length)).toBe(2);
    const added = (await connectorsFrom('a')).find((connector) => connector.to !== 'b');
    expect(await shapeRefOf(page, added.to)).toBe('basic.cylinder');

    await select(page, []);
    await item(page, 'Triangle').click({ button: 'right' });
    const menu = page.getByRole('menu', { name: 'Triangle actions' });
    await expect(menu).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: /Insert and connect/ })).toBeDisabled();
    await menu.getByRole('menuitem', { name: /Insert at centre/ }).click();
    await expect.poll(() => objectCount(page)).toBe(7);
  });

  test('starts a new diagram with a shape inserted from its menu on Home', async ({ page }) => {
    const errors = await openDiagrams(page);
    await page.locator('[data-testid="sidebar-tab-shapes"]').click();
    await item(page, 'Triangle').click({ button: 'right' });
    await page.getByRole('menu', { name: 'Triangle actions' }).getByRole('menuitem', { name: /Insert at centre/ }).click();
    await expect(page.locator('#studioHome')).toBeHidden();
    await expect.poll(() => hostPaths(page)).toContain('Untitled diagram.ledgerdraw');
    await expect.poll(() => page.evaluate(() => {
      const state = window.LedgerBoardStudio.store.getState();
      return Object.values(state.document?.pages[state.pageId].objects ?? {}).map((object) => object.shape ?? object.kind);
    })).toEqual(['basic.triangle']);
    expect(errors).toEqual([]);
  });

  test('is fully keyboard operable with a roving tab stop', async ({ page }) => {
    await openStudio(page, { doc: emptyDiagram() });
    const stops = library(page).locator('[data-nav][tabindex="0"]');
    await expect(stops).toHaveCount(1);
    await expect(stops).toHaveClass(/studio-lib-item/);
    await search(page).focus();
    await search(page).press('ArrowDown');
    const first = library(page).locator('.studio-lib-item').first();
    await expect(first).toBeFocused();
    await expect(first).toHaveAccessibleName('Box');
    await page.keyboard.press('ArrowRight');
    await expect(library(page).locator('.studio-lib-item').nth(1)).toBeFocused();
    const columns = await library(page).locator('.studio-lib-grid').first()
      .evaluate((grid) => getComputedStyle(grid).gridTemplateColumns.trim().split(/\s+/).length);
    await page.keyboard.press('ArrowDown');
    await expect(library(page).locator('.studio-lib-item').nth(1 + columns)).toBeFocused();
    await expect(stops).toHaveCount(1);
    await page.keyboard.press('Enter');
    await expect.poll(() => objectCount(page)).toBe(1);
    await page.keyboard.press(' ');
    await expect.poll(() => objectCount(page)).toBe(2);

    await page.keyboard.press('/');
    await expect(search(page)).toBeFocused();
    await page.keyboard.type('cyl');
    await page.keyboard.press('Enter');
    await expect.poll(() => objectCount(page)).toBe(3);

    await library(page).locator('.studio-lib-toggle--pack').first().focus();
    await page.keyboard.press('Control+k');
    await expect(search(page)).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(search(page)).toHaveValue('');

    const pack = packToggle(page, 'Basic shapes');
    await pack.focus();
    await page.keyboard.press('ArrowLeft');
    await expect(pack).toHaveAttribute('aria-expanded', 'false');
    await page.keyboard.press('ArrowRight');
    await expect(pack).toHaveAttribute('aria-expanded', 'true');
  });

  test('drags a shape onto the canvas, drops it where the pointer is and undoes it in one step', async ({ page }) => {
    const errors = await openCanvas(page, { doc: emptyDiagram(), view: HOME_VIEW });
    const before = await pageOrder(page);
    await dragToWorld(page, item(page, 'Hexagon'), [320, 180]);
    const [shape] = await waitForAdded(page, before, 1);
    expect(await shapeRefOf(page, shape.id)).toBe('basic.hexagon');
    expect(shape.box).toEqual(await dropBox(page, 'basic.hexagon', [320, 180]));
    expect(await selection(page)).toEqual([shape.id]);
    await expect(rendered(page, shape.id)).toBeVisible();
    expect(await studioState(page, (state) => state.recentShapes[0])).toBe('basic.hexagon');

    const recent = library(page).locator('[data-section="recent"]');
    await library(page).getByRole('tab', { name: 'Azure', exact: true }).click();
    await library(page).getByRole('tab', { name: 'Shapes', exact: true }).click();
    await dragToWorld(page, item(page, 'Hexagon', recent), [80, 320]);
    const [, again] = await waitForAdded(page, before, 2);
    expect(again.box).toEqual(await dropBox(page, 'basic.hexagon', [80, 320]));

    await page.keyboard.press('Control+z');
    await expect.poll(() => pageOrder(page)).toEqual([shape.id]);
    await page.keyboard.press('Control+z');
    await expect.poll(() => pageOrder(page)).toEqual(before);
    expect(await canUndo(page)).toBe(false);
    expect(errors).toEqual([]);
  });

  test('shows a pack registered at runtime with no UI change and places its shapes', async ({ page }) => {
    const errors = await openCanvas(page, { doc: emptyDiagram(), view: HOME_VIEW });
    await page.evaluate((pack) => {
      window.LedgerBoardDiagram.registerPack(pack);
      window.__studio.emit('packs');
    }, TEST_PACK);
    const toggle = packToggle(page, 'Test cloud');
    await expect(toggle).toBeVisible();
    await expect(toggle.locator('.studio-lib-count')).toHaveText('2');
    const pack = library(page).locator('[data-section="pack:testcloud"]');
    await expect(pack.locator('.studio-lib-toggle--group')).toHaveText([/Compute\s*1/, /Data\s*1/]);
    await item(page, 'Bucket', pack).scrollIntoViewIfNeeded();
    await expect(item(page, 'Bucket', pack).locator('.studio-lib-preview svg path').first()).toBeAttached();
    await item(page, 'Bucket', pack).click();
    await expect.poll(() => studioState(page, (state) => Object.values(state.document.pages[state.pageId].objects)
      .map((object) => object.shape))).toEqual(['testcloud.bucket']);

    const before = await pageOrder(page);
    await dragToWorld(page, item(page, 'Server', pack), [100, 300]);
    const [server] = await waitForAdded(page, before, 1);
    expect(await shapeRefOf(page, server.id)).toBe('testcloud.server');
    expect(server.box).toEqual(await dropBox(page, 'testcloud.server', [100, 300]));
    await expect(rendered(page, server.id).locator('path').first()).toBeVisible();

    await search(page).fill('vm');
    await expect(item(page, 'Server', library(page).locator('[data-section="results"]'))).toBeVisible();

    await page.evaluate(() => {
      window.LedgerBoardDiagram.unregisterPack('testcloud');
      window.__studio.emit('packs');
    });
    await search(page).fill('');
    await expect(packToggle(page, 'Test cloud')).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('unchanged pack refreshes keep the previews, focus and scroll after a save', async ({ page }) => {
    await openStudio(page, { doc: simpleDiagram() });
    const body = library(page).locator('.studio-lib-body');
    const cylinder = item(page, 'Cylinder');
    await cylinder.scrollIntoViewIfNeeded();
    await cylinder.focus();
    await expect(cylinder.locator('.studio-lib-preview svg')).toBeAttached();
    const before = await body.evaluate((element) => {
      element.scrollTop = 120;
      window.__libraryItem = document.activeElement;
      return element.scrollTop;
    });
    await page.evaluate(() => { window.__studio.emit('packs'); window.__studio.emit('packs'); });
    await expect.poll(() => page.evaluate(() => document.activeElement === window.__libraryItem)).toBe(true);
    await expect.poll(() => body.evaluate((element) => element.scrollTop)).toBe(before);
    expect(await cylinder.evaluate((element) => element === window.__libraryItem)).toBe(true);
    await expect(cylinder.locator('.studio-lib-preview svg')).toBeAttached();
  });

  test('click places a shape in free space on a crowded page, clear of shapes, connectors and labels, and in view', async ({ page }) => {
    const doc = gridDiagram(20);
    const objects = doc.pages.p1.objects;
    objects.e1.text = 'calls';
    objects.e6.text = 'publishes events';
    // A long diagonal connector across the middle of the grid.
    objects.diagonal = { kind: 'arrow', from: ['n0', 'south'], to: ['n18', 'north'], text: 'feeds' };
    doc.pages.p1.order.push('diagonal');
    const errors = await openCanvas(page, { doc, view: { x: -40, y: -60, zoom: 1 } });
    const clashes = (id) => page.evaluate((newId) => {
      const model = window.LedgerBoardDiagram;
      const state = window.__studio.getState();
      const current = state.document.pages[state.pageId];
      const [x, y, w, h] = current.objects[newId].box;
      const bounds = [x - 8, y - 8, x + w + 8, y + h + 8];
      const hit = (other) => other[0] < bounds[2] && bounds[0] < other[2] && other[1] < bounds[3] && bounds[1] < other[3];
      const found = [];
      for (const [otherId, object] of Object.entries(current.objects)) {
        if (otherId === newId) continue;
        if (model.isNode(object) && hit(model.nodeBounds(object))) found.push(otherId);
        if (model.isConnector(object)) {
          const geometry = model.connectorGeometry(current, otherId);
          if (model.polylineIntersectsBounds(geometry.points.map(({ x: px, y: py }) => [px, py]), bounds)) found.push(otherId);
          if (object.text) {
            const { x: lx, y: ly } = geometry.label;
            if (hit([lx - 20, ly - 8, lx + 20, ly + 8])) found.push(`${otherId} label`);
          }
        }
      }
      return found;
    }, id);
    const before = await pageOrder(page);
    for (let count = 1; count <= 3; count += 1) {
      await item(page, 'Rectangle').click();
      const added = await waitForAdded(page, before, count);
      const { id } = added.at(-1);
      expect(await selection(page)).toEqual([id]);
      expect(await clashes(id)).toEqual([]);
      await expect(rendered(page, id)).toBeInViewport({ ratio: 1 });
    }
    expect(errors).toEqual([]);
  });

  test.describe('at a narrow width, where the Shapes panel is a drawer over the canvas', () => {
    test.use({ viewport: { width: 620, height: 800 } });

    const drawer = (page) => page.locator('#studioSidebar');

    async function openDrawer(page) {
      await showShapes(page);
      await expect(drawer(page)).toBeVisible();
      await item(page, 'Hexagon').scrollIntoViewIfNeeded();
    }

    test('the drawer slides away when a drag starts so the shape drops where the pointer is, under the old drawer', async ({ page }) => {
      const errors = await openCanvas(page, { doc: emptyDiagram(), view: { x: 0, y: 0, zoom: 1 } });
      await openDrawer(page);
      const panel = await drawer(page).boundingBox();
      const target = { x: Math.round(panel.x + panel.width / 2), y: Math.round(panel.y + panel.height / 2) };
      const world = await page.evaluate(({ x, y }) => window.__studio.canvas.clientToWorld(x, y), target);
      const before = await pageOrder(page);
      await item(page, 'Hexagon').hover();
      await page.mouse.down();
      await page.mouse.move(target.x + 30, target.y + 30, { steps: 4 });
      await expect(drawer(page)).toBeHidden();
      await page.mouse.move(target.x, target.y, { steps: 4 });
      await expect(page.locator('#studioCanvasHost')).toHaveAttribute('data-dropping', 'shape');
      await page.mouse.up();
      const [shape] = await waitForAdded(page, before, 1);
      expect(shape.box).toEqual(await dropBox(page, 'basic.hexagon', world));
      expect(await selection(page)).toEqual([shape.id]);
      await expect(rendered(page, shape.id)).toBeInViewport({ ratio: 1 });
      await expect(drawer(page)).toBeHidden();

      // A drag released somewhere that does not take shapes brings the drawer back for another try.
      await openDrawer(page);
      const bar = await page.locator('#studioTopbar').boundingBox();
      await item(page, 'Hexagon').hover();
      await page.mouse.down();
      await page.mouse.move(bar.x + bar.width / 2, bar.y + bar.height / 2 + 4, { steps: 4 });
      await expect(drawer(page)).toBeHidden();
      await page.mouse.move(bar.x + bar.width / 2, bar.y + bar.height / 2, { steps: 4 });
      await page.mouse.up();
      await expect(drawer(page)).toBeVisible();
      expect(await pageOrder(page)).toEqual([shape.id]);
      expect(errors).toEqual([]);
    });

    test('a click or Enter inserts the shape, closes the drawer and leaves the new shape selected in view', async ({ page }) => {
      const errors = await openCanvas(page, { doc: emptyDiagram(), view: { x: 0, y: 0, zoom: 1 } });
      await openDrawer(page);
      const before = await pageOrder(page);
      await item(page, 'Diamond').click();
      const [diamond] = await waitForAdded(page, before, 1);
      await expect(drawer(page)).toBeHidden();
      expect(await selection(page)).toEqual([diamond.id]);
      await expect(rendered(page, diamond.id)).toBeInViewport({ ratio: 1 });

      await openDrawer(page);
      await item(page, 'Cylinder').focus();
      await page.keyboard.press('Enter');
      const [, cylinder] = await waitForAdded(page, before, 2);
      await expect(drawer(page)).toBeHidden();
      expect(await selection(page)).toEqual([cylinder.id]);
      await expect(rendered(page, cylinder.id)).toBeInViewport({ ratio: 1 });
      await expect(page.locator('#studioCanvas')).toBeFocused();
      expect(errors).toEqual([]);
    });
  });
});