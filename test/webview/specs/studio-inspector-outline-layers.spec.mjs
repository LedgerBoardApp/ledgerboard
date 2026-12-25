import { expect, test } from '@playwright/test';

import { dragWorld, focusCanvas, gridDiagram } from './studio-canvas-fixture.mjs';
import {
  checkoutSource, inspectorTab, openFile, openInspector as openStudio, reopenFile, savedFile, select, showShapes, simpleDiagram, studioObject, studioState,
} from './studio-panels-fixture.mjs';

const inspector = (page) => page.locator('#studioInspector');
const outline = (page) => inspector(page).getByRole('listbox', { name: /in reading order/ });
const option = (page, name) => outline(page).getByRole('option', { name });

/** `simpleDiagram` with a second, unlocked layer "Notes" that holds Gamma. */
function layeredDiagram() {
  const doc = simpleDiagram();
  const page = doc.pages.p1;
  page.extensions = { 'app.ledgerboard.layers': [{ id: 'base', name: 'Base' }, { id: 'notes', name: 'Notes' }] };
  page.objects.c.extensions = { 'app.ledgerboard.layers': 'notes' };
  return doc;
}

/** The current page's layers as `{id, name, hidden, locked}` objects, bottom first. */
function layers(page) {
  return page.evaluate(() => {
    const state = window.__studio.getState();
    return window.LedgerBoardDiagram.pageLayers(state.page).map(({ id, name, hidden, locked }) => ({ id, name, hidden: Boolean(hidden), locked: Boolean(locked) }));
  });
}

function layerOf(page, id) {
  return page.evaluate((key) => {
    const state = window.__studio.getState();
    return window.LedgerBoardDiagram.objectLayer(state.page, state.page.objects[key]).id;
  }, id);
}

/** The accessible names of the outline's options, in order. */
function outlineNames(page) {
  return outline(page).getByRole('option').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('aria-label')));
}

/** The accessible name of the option the outline's `aria-activedescendant` points at. */
function activeOption(page) {
  return outline(page).evaluate((list) => document.getElementById(list.getAttribute('aria-activedescendant') ?? '')?.getAttribute('aria-label') ?? null);
}

/** Expects keyboard focus on the outline with `name` (a string or pattern) as its active option. */
async function expectActive(page, name) {
  await expect(outline(page)).toBeFocused();
  await expect.poll(() => activeOption(page)).toMatch(name);
}

/** Whether object `id` lies wholly inside the visible canvas. */
function onScreen(page, id) {
  return page.evaluate((key) => {
    const state = window.__studio.getState();
    const [left, top, right, bottom] = window.LedgerBoardDiagram.boundsOf(state.page, [key]);
    const host = document.getElementById('studioCanvasHost').getBoundingClientRect();
    const [x1, y1] = window.__studio.canvas.worldToClient(left, top);
    const [x2, y2] = window.__studio.canvas.worldToClient(right, bottom);
    return x1 >= host.left && y1 >= host.top && x2 <= host.right && y2 <= host.bottom;
  }, id);
}

/** Whether the canvas text editor is showing wholly inside the visible canvas. */
function editorOnScreen(page) {
  return page.evaluate(() => {
    const editor = document.getElementById('studioTextInput').getBoundingClientRect();
    const host = document.getElementById('studioCanvasHost').getBoundingClientRect();
    return editor.width > 0 && editor.left >= host.left && editor.top >= host.top && editor.right <= host.right && editor.bottom <= host.bottom;
  });
}

test.describe('Studio inspector: Outline', () => {
  test('lists objects in reading order with connections and keeps the selection in sync', async ({ page }) => {
    const errors = await openStudio(page, { doc: simpleDiagram(), selection: ['b'] });
    await inspectorTab(page, 'Outline');
    await expect(outline(page)).toHaveAttribute('aria-multiselectable', 'true');
    const names = await outline(page).getByRole('option').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('aria-label')));
    expect(names).toEqual([
      'Rectangle Alpha, connected to Beta (calls)',
      'Ellipse Beta, connected from Alpha (calls)',
      'Rectangle Gamma',
      'Arrow calls, from Alpha to Beta',
    ]);
    await expect(inspector(page).getByText('4 objects in reading order.')).toBeVisible();
    await expect(option(page, /^Ellipse Beta/)).toHaveAttribute('aria-selected', 'true');
    await expect.poll(() => activeOption(page)).toMatch(/^Ellipse Beta/);
    await expect(option(page, /^Rectangle Alpha/)).toHaveAttribute('aria-selected', 'false');

    await select(page, ['a', 'c']);
    await expect(option(page, /^Rectangle Alpha/)).toHaveAttribute('aria-selected', 'true');
    await expect(option(page, 'Rectangle Gamma')).toHaveAttribute('aria-selected', 'true');
    await expect(option(page, /^Ellipse Beta/)).toHaveAttribute('aria-selected', 'false');

    await option(page, /^Arrow calls/).click();
    await expect.poll(() => studioState(page, (state) => state.selection)).toEqual(['ab']);
    await option(page, 'Rectangle Gamma').click({ modifiers: ['Control'] });
    await expect.poll(() => studioState(page, (state) => [...state.selection].sort())).toEqual(['ab', 'c']);
    expect(errors).toEqual([]);
  });

  test('moves, selects, shows, edits and deletes from the keyboard', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openStudio(page, { doc: simpleDiagram(), selection: ['a'] });
    await page.waitForFunction(() => Boolean(window.__studio?.canvas));
    await inspectorTab(page, 'Outline');
    await outline(page).focus();
    await expectActive(page, /^Rectangle Alpha/);
    await page.keyboard.press('ArrowDown');
    await expectActive(page, /^Ellipse Beta/);
    await expect.poll(() => studioState(page, (state) => state.selection)).toEqual(['b']);
    await page.keyboard.press('End');
    await expectActive(page, /^Arrow calls/);
    await expect.poll(() => studioState(page, (state) => state.selection)).toEqual(['ab']);
    await page.keyboard.press('Home');
    await expectActive(page, /^Rectangle Alpha/);
    await page.keyboard.press('Shift+ArrowDown');
    await expect.poll(() => studioState(page, (state) => [...state.selection].sort())).toEqual(['a', 'b']);
    await page.keyboard.press('ArrowDown');
    await expectActive(page, /^Rectangle Gamma$/);
    await page.keyboard.press(' ');
    await expect.poll(() => studioState(page, (state) => state.selection)).toEqual([]);
    await page.keyboard.press(' ');
    await expect.poll(() => studioState(page, (state) => state.selection)).toEqual(['c']);

    // Enter pans the canvas (keeping the zoom) until Gamma is on screen, and moves focus to the canvas.
    await page.evaluate(() => window.__studio.canvas.view.set({ x: 3000, y: 3000, zoom: 1.5 }));
    await expect.poll(() => onScreen(page, 'c')).toBe(false);
    await page.keyboard.press('Enter');
    await expect(page.locator('#studioCanvas')).toBeFocused();
    await expect.poll(() => onScreen(page, 'c')).toBe(true);
    expect(await page.evaluate(() => window.__studio.canvas.view.get().zoom)).toBe(1.5);
    const shown = await page.evaluate(() => ({ ...window.__studio.canvas.view.get() }));
    await outline(page).focus();
    await expectActive(page, /^Rectangle Gamma$/);
    await page.keyboard.press('Enter');
    await expect(page.locator('#studioCanvas')).toBeFocused();
    expect(await page.evaluate(() => ({ ...window.__studio.canvas.view.get() }))).toEqual(shown);

    // F2 and double-click open the canvas text editor on the object, bringing an off-screen one into view first.
    await page.evaluate(() => window.__studio.canvas.view.set({ x: 3000, y: 3000, zoom: 1.5 }));
    await expect.poll(() => onScreen(page, 'c')).toBe(false);
    await outline(page).focus();
    await page.keyboard.press('F2');
    await expect(page.locator('#studioTextInput')).toBeFocused();
    await expect(page.locator('#studioTextInput')).toHaveValue('Gamma');
    await expect.poll(() => onScreen(page, 'c')).toBe(true);
    await expect.poll(() => editorOnScreen(page)).toBe(true);
    await page.keyboard.press('Escape');
    await expect(page.locator('#studioTextEditor')).toBeHidden();
    await page.evaluate(() => window.__studio.canvas.view.set({ x: 3000, y: 3000, zoom: 1.5 }));
    await expect.poll(() => onScreen(page, 'c')).toBe(false);
    // A person's double-click is slow enough for the panel to redraw after the first click.
    const gamma = await option(page, /^Rectangle Gamma$/).boundingBox();
    await page.mouse.click(gamma.x + gamma.width / 2, gamma.y + gamma.height / 2);
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.mouse.down({ clickCount: 2 });
    await page.mouse.up({ clickCount: 2 });
    await expect(page.locator('#studioTextInput')).toBeFocused();
    await expect.poll(() => onScreen(page, 'c')).toBe(true);
    await expect.poll(() => editorOnScreen(page)).toBe(true);
    await page.keyboard.press('Escape');
    await expect(page.locator('#studioTextEditor')).toBeHidden();

    await outline(page).focus();
    await expectActive(page, /^Rectangle Gamma$/);
    await page.keyboard.press('Delete');
    await expect.poll(() => studioObject(page, 'c')).toBeNull();
    await expect(outline(page).getByRole('option')).toHaveCount(3);
    await expectActive(page, /^Arrow calls/);
  });

  test('keeps a 1,999-object outline to a window of rows that opens fast and walks, types ahead and filters by keyboard', async ({ page }) => {
    const errors = await openStudio(page, { doc: gridDiagram(1666) });
    await page.waitForFunction(() => Boolean(window.__studio?.canvas));
    // The fastest of three opens, so a busy machine does not fail the check; 1,999 rendered rows took
    // several times longer than this bound.
    const opened = await page.evaluate(() => {
      const times = [];
      for (let attempt = 0; attempt < 3; attempt += 1) {
        document.querySelector('#studioInspector [data-tab="format"]').click();
        performance.mark('outline-open');
        document.querySelector('#studioInspector [data-tab="outline"]').click();
        document.querySelector('#studioInspector [role="listbox"]').getBoundingClientRect();
        times.push(performance.measure('outline-opened', 'outline-open').duration);
      }
      return Math.min(...times);
    });
    expect(opened).toBeLessThan(50);
    await expect(inspector(page).getByText('1999 objects in reading order.')).toBeVisible();
    const options = outline(page).getByRole('option');
    const rendered = () => options.count();
    expect(await rendered()).toBeLessThan(80);
    await expect(options.first()).toHaveAttribute('aria-setsize', '1999');
    await expect(options.first()).toHaveAttribute('aria-posinset', '1');

    const active = (name) => outline(page).evaluate((list, attribute) => document.getElementById(list.getAttribute('aria-activedescendant') ?? '')?.getAttribute(attribute) ?? null, name);
    // The inspector redraws the list on the next frame after a selection change, so a list resolved just
    // before that is detached and measures nothing. Callers poll until the live list reports the row in view.
    const inView = () => outline(page).evaluate((list) => {
      const row = list.isConnected ? document.getElementById(list.getAttribute('aria-activedescendant')) : null;
      if (!row) return false;
      const { top, bottom } = row.getBoundingClientRect();
      const box = list.getBoundingClientRect();
      return top >= box.top - 1 && bottom <= box.bottom + 1;
    });
    await outline(page).focus();
    await page.keyboard.press('Home');
    await expect.poll(() => active('aria-posinset')).toBe('1');
    await page.keyboard.press('PageDown');
    const step = Number(await active('aria-posinset')) - 1;
    expect(step).toBeGreaterThan(3);
    await page.keyboard.press('PageDown');
    await expect.poll(() => active('aria-posinset')).toBe(String(2 * step + 1));
    await expect.poll(inView).toBe(true);

    // Type-ahead jumps to the next object whose label starts with what was typed; Arrow keys walk on.
    await page.keyboard.type('Item 1499');
    await expect.poll(() => active('aria-label')).toBe('Rectangle Item 1499');
    await expect.poll(() => active('aria-posinset')).toBe('1500');
    await expect.poll(() => studioState(page, (state) => state.selection)).toEqual(['n1499']);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowUp');
    await expect.poll(() => active('aria-posinset')).toBe('1500');
    await expect.poll(inView).toBe(true);
    expect(await rendered()).toBeLessThan(80);

    // Scrolling paints the rows that come into view and keeps the active one in the DOM.
    await outline(page).evaluate((list) => {
      list.scrollTop = 0;
    });
    await expect(options.first()).toHaveAttribute('aria-posinset', '1');
    await expect.poll(() => active('aria-posinset')).toBe('1500');
    expect(await rendered()).toBeLessThan(80);

    // Ctrl+F filters; Arrow Down returns to the list; Escape clears the filter.
    await outline(page).focus();
    await page.keyboard.press('Control+F');
    const filter = inspector(page).getByRole('searchbox', { name: 'Filter objects' });
    await expect(filter).toBeFocused();
    await filter.fill('item 1234');
    await expect(inspector(page).getByText('1 of 1999 objects match.')).toBeVisible();
    await expect(options).toHaveCount(1);
    await page.keyboard.press('ArrowDown');
    await expect(outline(page)).toBeFocused();
    await page.keyboard.press('Home');
    await expect.poll(() => studioState(page, (state) => state.selection)).toEqual(['n1234']);
    await filter.focus();
    await page.keyboard.press('Escape');
    await expect(filter).toHaveValue('');
    await expect(inspector(page).getByText('1999 objects in reading order.')).toBeVisible();
    await expect.poll(() => active('aria-posinset')).toBe('1235');
    await expect.poll(inView).toBe(true);

    // A selection made on the canvas scrolls its row into view.
    await select(page, ['n1600']);
    await expect.poll(() => active('aria-label')).toBe('Rectangle Item 1600, connected to Item 1601');
    await expect.poll(inView).toBe(true);
    expect(errors).toEqual([]);
  });

  test('F2 on a far object of a 1,999-object grid at 100% edits it in view', async ({ page }) => {
    const errors = await openStudio(page, { doc: gridDiagram(1666) });
    await page.waitForFunction(() => Boolean(window.__studio?.canvas));
    await page.evaluate(() => window.__studio.canvas.view.zoomTo(1));
    await expect.poll(() => onScreen(page, 'n0')).toBe(false);
    await inspectorTab(page, 'Outline');
    await outline(page).focus();
    await page.keyboard.press('Home');
    await expect.poll(() => activeOption(page)).toMatch(/^\w+ Item 0\b/);
    await page.keyboard.press('F2');
    await expect(page.locator('#studioTextInput')).toBeFocused();
    await expect(page.locator('#studioTextInput')).toHaveValue('Item 0');
    await expect.poll(() => onScreen(page, 'n0')).toBe(true);
    await expect.poll(() => editorOnScreen(page)).toBe(true);
    expect(await page.evaluate(() => window.__studio.canvas.view.get().zoom)).toBe(1);
    await page.keyboard.press('Escape');
    await expect(page.locator('#studioTextEditor')).toBeHidden();
    expect(errors).toEqual([]);
  });

  test('switches inspector tabs with the arrow keys and shows an empty page', async ({ page }) => {
    const doc = simpleDiagram();
    doc.pages.p2 = { name: 'Blank', objects: {}, order: [] };
    doc.pageOrder.push('p2');
    await openStudio(page, { doc });
    const tabs = inspector(page).getByRole('tablist', { name: 'Inspector' });
    const format = tabs.getByRole('tab', { name: 'Format' });
    await format.click();
    await expect(format).toHaveAttribute('aria-selected', 'true');
    await format.press('ArrowRight');
    const outlineTab = tabs.getByRole('tab', { name: 'Outline' });
    await expect(outlineTab).toBeFocused();
    await expect(outlineTab).toHaveAttribute('aria-selected', 'true');
    await expect(inspector(page).getByRole('tabpanel', { name: 'Outline' })).toBeVisible();
    await page.keyboard.press('End');
    await expect(tabs.getByRole('tab', { name: 'Layers' })).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('ArrowRight');
    await expect(format).toBeFocused();
    await page.keyboard.press('ArrowLeft');
    await expect(tabs.getByRole('tab', { name: 'Layers' })).toBeFocused();
    await page.keyboard.press('ArrowLeft');
    await expect(outlineTab).toHaveAttribute('aria-selected', 'true');

    await page.evaluate(() => window.__studio.switchPage('p2'));
    await expect(inspector(page).getByText('This page is empty')).toBeVisible();
  });
});

test.describe('Studio inspector: Layers', () => {
  test('lists layers top first and sets the active layer, visibility and lock', async ({ page }) => {
    const errors = await openStudio(page, { doc: layeredDiagram(), selection: ['c'] });
    await inspectorTab(page, 'Layers');
    const list = inspector(page).getByRole('list', { name: 'Layers on Page 1, top first' });
    await expect(list.getByRole('listitem')).toHaveCount(2);
    await expect(list.locator('.studio-insp-layer-label')).toHaveText(['Notes', 'Base']);
    await expect(inspector(page).getByRole('button', { name: 'Base, 3 objects, active' })).toBeVisible();
    await expect(inspector(page).getByRole('button', { name: 'Notes, 1 object' })).toBeVisible();
    await expect(inspector(page).getByRole('button', { name: 'Draw on Base' })).toHaveAttribute('aria-pressed', 'true');

    await inspector(page).getByRole('button', { name: 'Draw on Notes' }).click();
    await expect.poll(() => studioState(page, (state) => state.activeLayer)).toBe('notes');
    await expect(inspector(page).getByRole('button', { name: 'Draw on Notes' })).toHaveAttribute('aria-pressed', 'true');

    const hide = inspector(page).getByRole('button', { name: 'Hide Notes' });
    await expect(hide).toHaveAttribute('aria-pressed', 'false');
    await hide.click();
    await expect.poll(() => layers(page).then((list) => list[1].hidden)).toBe(true);
    await expect(inspector(page).getByRole('button', { name: 'Hide Notes' })).toHaveAttribute('aria-pressed', 'true');
    await expect(inspector(page).getByRole('button', { name: 'Notes, 1 object, active, hidden' })).toBeVisible();
    await inspector(page).getByRole('button', { name: 'Hide Notes' }).click();
    await expect.poll(() => layers(page).then((list) => list[1].hidden)).toBe(false);

    await inspector(page).getByRole('button', { name: 'Lock Base' }).click();
    await expect.poll(() => layers(page).then((list) => list[0].locked)).toBe(true);
    await expect(inspector(page).getByRole('button', { name: 'Lock Base' })).toHaveAttribute('aria-pressed', 'true');
    await page.evaluate(() => window.__studio.undo());
    await expect.poll(() => layers(page).then((list) => list[0].locked)).toBe(false);
    expect(errors).toEqual([]);
  });

  test('adds, renames and reorders layers and moves the selection between them', async ({ page }) => {
    await openStudio(page, { doc: layeredDiagram(), selection: ['a'] });
    await inspectorTab(page, 'Layers');
    await inspector(page).getByRole('button', { name: 'Add layer' }).click();
    const rename = inspector(page).getByRole('textbox', { name: /^Rename layer / });
    await expect(rename).toBeFocused();
    await rename.fill('Callouts');
    await rename.press('Enter');
    await expect.poll(() => layers(page).then((list) => list.map((layer) => layer.name))).toEqual(['Base', 'Notes', 'Callouts']);
    await expect(inspector(page).getByRole('button', { name: 'Callouts, 0 objects, active' })).toBeFocused();

    await page.keyboard.press('ArrowDown');
    await expect(inspector(page).getByRole('button', { name: /^Notes, / })).toBeFocused();
    await page.keyboard.press('F2');
    await inspector(page).getByRole('textbox', { name: 'Rename layer Notes' }).fill('Ignored');
    await page.keyboard.press('Escape');
    await expect(inspector(page).getByRole('button', { name: /^Notes, / })).toBeFocused();
    await inspector(page).getByRole('button', { name: /^Notes, / }).dblclick();
    await inspector(page).getByRole('textbox', { name: 'Rename layer Notes' }).fill('Sticky notes');
    await inspector(page).getByRole('button', { name: 'Add layer' }).focus();
    await expect.poll(() => layers(page).then((list) => list[1].name)).toBe('Sticky notes');

    // Clicking another control while renaming applies the name and that control.
    await inspector(page).getByRole('button', { name: /^Callouts, / }).dblclick();
    await inspector(page).getByRole('textbox', { name: 'Rename layer Callouts' }).fill('Labels');
    await inspector(page).getByRole('button', { name: 'Lock Sticky notes' }).click();
    await expect.poll(() => layers(page).then((list) => list[2].name)).toBe('Labels');
    await expect.poll(() => layers(page).then((list) => list[1].locked)).toBe(true);
    await inspector(page).getByRole('button', { name: 'Lock Sticky notes' }).click();
    await expect.poll(() => layers(page).then((list) => list[1].locked)).toBe(false);

    await inspector(page).getByRole('button', { name: 'More actions for Base' }).click();
    const menu = page.getByRole('menu', { name: 'Base layer actions' });
    await expect(menu.getByRole('menuitem', { name: 'Move down' })).toBeDisabled();
    await expect(menu.getByRole('menuitem', { name: 'Delete layer' })).toBeDisabled();
    await menu.getByRole('menuitem', { name: 'Move up' }).click();
    await expect.poll(() => layers(page).then((list) => list.map((layer) => layer.id))).toEqual(['notes', 'base', expect.any(String)]);

    const move = inspector(page).getByRole('button', { name: 'Move 1 object to…' });
    await move.click();
    await page.getByRole('menu', { name: 'Move selection to layer' }).getByRole('menuitem', { name: 'Sticky notes' }).click();
    await expect.poll(() => layerOf(page, 'a')).toBe('notes');
    await select(page, []);
    await expect(inspector(page).getByRole('button', { name: 'Move selection to…' })).toBeDisabled();
    await expect(inspector(page).getByText('Select objects on the canvas to move them between layers.')).toBeVisible();
  });

  test('explains how to move objects when the page has a single layer', async ({ page }) => {
    await openStudio(page, { doc: simpleDiagram(), selection: ['a'] });
    await inspectorTab(page, 'Layers');
    await expect(inspector(page).getByRole('button', { name: 'Move 1 object to…' })).toBeDisabled();
    await expect(inspector(page).getByText('Add a layer to move objects between layers.')).toBeVisible();
    await inspector(page).getByRole('button', { name: 'Add layer' }).click();
    await inspector(page).getByRole('textbox', { name: /^Rename layer / }).press('Enter');
    await expect(inspector(page).getByRole('button', { name: 'Move 1 object to…' })).toBeEnabled();
    await expect(inspector(page).getByText('Add a layer to move objects between layers.')).toHaveCount(0);
  });

  test('deletes a layer after confirmation and moves its objects to Base', async ({ page }) => {
    await openStudio(page, { doc: layeredDiagram() });
    await inspectorTab(page, 'Layers');
    const name = inspector(page).getByRole('button', { name: /^Notes, / });
    await name.focus();
    await page.keyboard.press('Delete');
    const dialog = page.getByRole('dialog', { name: 'Delete layer “Notes”?' });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('Its 1 object will move to the Base layer.');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
    await expect.poll(() => layers(page).then((list) => list.length)).toBe(2);

    await name.focus();
    await page.keyboard.press('Delete');
    await page.getByRole('dialog', { name: 'Delete layer “Notes”?' }).getByRole('button', { name: 'Delete layer' }).click();
    await expect.poll(() => layers(page).then((list) => list.map((layer) => layer.id))).toEqual(['base']);
    await expect.poll(() => layerOf(page, 'c')).toBe('base');
    await expect(inspector(page).getByRole('list', { name: /^Layers on/ }).getByRole('listitem')).toHaveCount(1);
  });

  test('disables layer editing for a read-only diagram', async ({ page }) => {
    await openStudio(page, { doc: layeredDiagram(), selection: ['a'], readOnly: true });
    await inspectorTab(page, 'Layers');
    await expect(inspector(page).getByRole('button', { name: 'Add layer' })).toBeDisabled();
    await expect(inspector(page).getByRole('button', { name: 'Hide Notes' })).toBeDisabled();
    await expect(inspector(page).getByRole('button', { name: 'Lock Base' })).toBeDisabled();
    await expect(inspector(page).getByRole('button', { name: /^Move .* to…$/ })).toBeDisabled();
  });

  test('locks and hides layers by keyboard without moving or losing objects and their edges', async ({ page }) => {
    const path = 'Checkout.ledgerdraw';
    const { entry, errors } = await openFile(page, path, checkoutSource());
    await inspectorTab(page, 'Outline');
    await outline(page).focus();
    await expectActive(page, /^Rectangle Checkout/);
    await page.keyboard.press('ArrowDown');
    await expectActive(page, /^Rectangle Mail/);
    await expect.poll(() => studioState(page, (state) => state.selection)).toEqual(['b']);

    await inspector(page).getByRole('tab', { name: 'Outline' }).press('ArrowRight');
    await expect(inspector(page).getByRole('tab', { name: 'Layers' })).toHaveAttribute('aria-selected', 'true');
    await inspector(page).getByRole('button', { name: 'Add layer' }).press('Enter');
    const rename = inspector(page).getByRole('textbox', { name: /^Rename layer / });
    await expect(rename).toBeFocused();
    await rename.fill('Services');
    await rename.press('Enter');
    await inspector(page).getByRole('button', { name: 'Move 1 object to…' }).press('Enter');
    await page.getByRole('menu', { name: 'Move selection to layer' }).getByRole('menuitem', { name: 'Services' }).press('Enter');
    const services = await layers(page).then((list) => list.find((layer) => layer.name === 'Services').id);
    await expect.poll(() => layerOf(page, 'b')).toBe(services);
    await expect(inspector(page).getByRole('button', { name: /^Services, 1 object/ })).toBeVisible();

    await inspector(page).getByRole('button', { name: /^Services, / }).press('Shift+F10');
    await page.getByRole('menu', { name: 'Services layer actions' }).getByRole('menuitem', { name: 'Move down' }).press('Enter');
    await expect.poll(() => layers(page).then((list) => list.map((layer) => layer.name))).toEqual(['Services', 'Base']);
    await expect(inspector(page).locator('.studio-insp-layer-label')).toHaveText(['Base', 'Services']);
    await expect(page.locator('#studioScene [data-object-id]').first()).toHaveAttribute('data-object-id', 'b');

    const lock = inspector(page).getByRole('button', { name: 'Lock Services' });
    await lock.press('Space');
    await expect(lock).toHaveAttribute('aria-pressed', 'true');
    await inspectorTab(page, 'Format');
    await expect(inspector(page).getByRole('textbox', { name: 'X position', exact: true })).toBeDisabled();
    await expect(inspector(page).getByText('Layer locked')).toBeVisible();
    await focusCanvas(page);
    await page.keyboard.press('ArrowRight');
    await dragWorld(page, [330, 30], [430, 130]);
    expect(await studioObject(page, 'b').then((object) => object.box)).toEqual([260, 0, 140, 60]);

    await inspectorTab(page, 'Layers');
    await inspector(page).getByRole('button', { name: 'Hide Services' }).press('Space');
    await expect(inspector(page).getByRole('button', { name: 'Hide Services' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#studioScene [data-object-id="e"]')).toHaveCount(0);
    await expect(page.locator('#studioScene [data-object-id="b"]')).toHaveCount(0);
    await inspectorTab(page, 'Outline');
    await expect.poll(() => outlineNames(page)).toEqual(['Rectangle Checkout']);

    const saved = await savedFile(page, path);
    expect(saved.pages.p1.order).toEqual(['e', 'a', 'b']);
    expect(saved.pages.p1.objects.b).toMatchObject({ box: [260, 0, 140, 60], text: 'Mail' });
    expect(saved.pages.p1.objects.e).toMatchObject({ from: ['a', 'east'], to: ['b', 'west'] });

    await reopenFile(page, entry);
    await inspectorTab(page, 'Layers');
    await expect(inspector(page).getByRole('button', { name: /^Services, 1 object(, active)?, hidden, locked$/ })).toBeVisible();
    await inspector(page).getByRole('button', { name: 'Hide Services' }).press('Space');
    await inspector(page).getByRole('button', { name: 'Lock Services' }).press('Space');
    await inspector(page).getByRole('button', { name: 'Draw on Services' }).press('Enter');
    await expect.poll(() => layers(page).then((list) => list[0])).toEqual({ id: services, name: 'Services', hidden: false, locked: false });
    await inspectorTab(page, 'Outline');
    await expect.poll(() => outlineNames(page).then((names) => names.at(-1))).toBe('Arrow send, from Checkout to Mail');

    await showShapes(page);
    const before = await studioState(page, (state) => state.page.order);
    await page.locator('#studioLibraryPanel').getByRole('button', { name: /^Cylinder\b/ }).first().press('Enter');
    await expect.poll(() => studioState(page, (state) => state.page.order.length)).toBe(before.length + 1);
    const [added] = await studioState(page, (state) => state.selection);
    expect(await layerOf(page, added)).toBe(services);
    await expect(page.locator(`#studioScene [data-object-id="${added}"]`)).toBeVisible();
    await expect.poll(() => outlineNames(page).then((names) => names.filter((name) => name.startsWith('Cylinder')).length)).toBe(1);
    expect(errors).toEqual([]);
  });
});
