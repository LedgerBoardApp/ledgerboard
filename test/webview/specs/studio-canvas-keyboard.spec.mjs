import { createRequire } from 'node:module';

import { test, expect } from '@playwright/test';

import {
  HOME_VIEW, VIEWPORT, canUndo, canvasView, clickWorld, focusCanvas, openCanvas, pageOrder, selection, studioObject, toClient, waitForAdded,
} from './studio-canvas-fixture.mjs';

const { crossingDiagram } = createRequire(import.meta.url)('../../fixtures/diagram-fixtures.js');

test.use({ viewport: VIEWPORT });

const boxOf = async (page, id) => (await studioObject(page, id))?.box;

test.describe('Studio canvas keyboard', () => {
  test('copy and paste put the copy under the pointer, and pasting again steps it along', async ({ page }) => {
    const errors = await openCanvas(page, { view: HOME_VIEW });
    await clickWorld(page, [60, 30]);
    const before = await pageOrder(page);
    await page.keyboard.press('Control+c');
    const target = await toClient(page, 520, 320);
    await page.mouse.move(target.x, target.y);
    await page.keyboard.press('Control+v');
    const [first] = await waitForAdded(page, before);
    expect(first.box).toEqual([460, 290, 120, 60]);
    expect(first.text).toBe('Alpha');
    await expect.poll(() => selection(page)).toEqual([first.id]);

    await page.keyboard.press('Control+v');
    const added = await waitForAdded(page, before, 2);
    const second = added.find((object) => object.id !== first.id);
    expect(second.box).toEqual([480, 310, 120, 60]);
    expect(errors).toEqual([]);
  });

  test('copying crossing connectors to another page keeps each label on its own drawn line', async ({ page }) => {
    const errors = await openCanvas(page, { doc: crossingDiagram(), view: HOME_VIEW });
    const labels = () => page.evaluate(() => {
      const state = window.__studio.getState();
      const scene = state.document.pages[state.pageId];
      return Object.fromEntries(['Process order', 'Check stock'].map((text) => {
        const id = scene.order.find((key) => scene.objects[key].text === text);
        if (!id) return [text, null];
        const anchor = window.LedgerBoardDiagram.connectorGeometry(scene, id).label;
        const box = window.LedgerBoardDiagram.connectorLabelBox(scene, id);
        const halo = document.querySelector(`#studioScene [data-object-id="${id}"] [data-label-halo]`);
        const rounded = (value) => Math.round(value * 100) / 100;
        return [text, {
          id, anchor: [anchor.x, anchor.y], placement: box.placement,
          centre: [box.x + box.width / 2, box.y + box.height / 2].map(rounded),
          halo: halo && ['x', 'y', 'width', 'height'].map((key) => Number(halo.getAttribute(key))),
        }];
      }));
    });
    const near = (actual, expected) => expect(Math.abs(actual - expected)).toBeLessThanOrEqual(0.02);
    const original = await labels();
    original['Process order'].centre.forEach((value, axis) => near(value, original['Process order'].anchor[axis]));
    near(original['Check stock'].centre[0], original['Check stock'].anchor[0]);
    expect(original['Check stock'].centre[1]).toBeGreaterThan(original['Check stock'].anchor[1]);

    await focusCanvas(page);
    await page.keyboard.press('Control+a');
    await expect.poll(async () => (await selection(page)).length).toBe(6);
    await page.keyboard.press('Control+c');
    await page.locator('#studioPages').getByRole('tab', { name: 'Second' }).click();
    await expect.poll(() => pageOrder(page)).toEqual([]);
    await clickWorld(page, [600, 450]);
    await page.evaluate(() => {
      let call = 0;
      const letters = [1, 2, 3, 4, 25, 0];
      window.crypto.getRandomValues = (array) => {
        array[0] = letters[Math.floor(call++ / 8) % letters.length];
        return array;
      };
    });
    await page.keyboard.press('Control+v');
    await expect.poll(async () => (await selection(page)).length).toBe(6);
    await expect(page.locator('#studioScene [data-label-halo]')).toHaveCount(2);
    const pasted = await labels();
    expect(pasted['Process order'].id < pasted['Check stock'].id).toBe(false);
    for (const text of ['Process order', 'Check stock']) {
      const { anchor, centre, halo, placement } = pasted[text];
      expect(placement).toBe('center');
      centre.forEach((value, axis) => near(value - anchor[axis], original[text].centre[axis] - original[text].anchor[axis]));
      expect(halo).not.toBeNull();
      for (const [index, value] of [halo[0] + halo[2] / 2, halo[1] + halo[3] / 2].entries()) {
        near(value, centre[index]);
      }
    }
    expect(errors).toEqual([]);
  });

  test('cut removes the selection and paste brings it back; duplicate and delete work on the selection', async ({ page }) => {
    await openCanvas(page, { view: HOME_VIEW });
    await clickWorld(page, [60, 190]);
    await page.keyboard.press('Control+x');
    await expect.poll(() => pageOrder(page)).toEqual(['a', 'b', 'ab']);
    const before = await pageOrder(page);
    await page.keyboard.press('Control+v');
    const [restored] = await waitForAdded(page, before);
    expect(restored.text).toBe('Gamma');

    await page.keyboard.press('Control+d');
    const [, copy] = await waitForAdded(page, before, 2);
    expect(copy.text).toBe('Gamma');
    await expect.poll(() => selection(page)).toEqual([copy.id]);
    await page.keyboard.press('Delete');
    await waitForAdded(page, before, 1);
    await expect.poll(() => selection(page)).toEqual([]);
    await page.evaluate((id) => window.__studio.setSelection([id]), restored.id);
    await page.keyboard.press('Backspace');
    await expect.poll(() => pageOrder(page)).toEqual(['a', 'b', 'ab']);
  });

  test('text pasted from another app becomes a text object, and files are refused', async ({ page }) => {
    await openCanvas(page, { view: HOME_VIEW });
    await focusCanvas(page);
    const before = await pageOrder(page);
    const paste = (kind) => page.evaluate((type) => {
      const data = new DataTransfer();
      if (type === 'text') data.setData('text/plain', 'Shipped from the clipboard');
      else data.items.add(new File(['x'], 'picture.png', { type: 'image/png' }));
      document.getElementById('studioCanvas').dispatchEvent(new window.ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    }, kind);
    await paste('text');
    const [text] = await waitForAdded(page, before);
    expect(text.kind).toBe('text');
    expect(text.text).toBe('Shipped from the clipboard');
    await paste('file');
    await expect(page.locator('#studioAnnouncer')).toHaveText(/Only shapes and text can be pasted/);
    expect(await pageOrder(page)).toHaveLength(before.length + 1);
  });

  test('middle-drag ignores native selection paste without touching clipboard contents or normal paste', async ({ page }) => {
    await openCanvas(page, { view: HOME_VIEW });
    await focusCanvas(page);
    const before = await pageOrder(page);
    const paste = (text, shortcut = false) => page.evaluate(({ value, shortcut }) => {
      const data = new DataTransfer();
      data.setData('text/plain', value);
      const canvas = document.getElementById('studioCanvas');
      // Keep the explicit shortcut and its paste in one task without reading the system clipboard.
      if (shortcut) canvas.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'v', ctrlKey: true, bubbles: true, cancelable: true }));
      const event = new window.ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true });
      canvas.dispatchEvent(event);
      return { text: data.getData('text/plain'), prevented: event.defaultPrevented };
    }, { value: text, shortcut });
    const start = await toClient(page, 60, 30);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down({ button: 'middle' });
    await page.mouse.move(start.x - 50, start.y - 20, { steps: 4 });
    await page.mouse.up({ button: 'middle' });
    await expect.poll(() => canvasView(page)).toEqual({ x: -150, y: -180, zoom: 1 });
    expect(await paste('Native selection')).toEqual({ text: 'Native selection', prevented: true });
    expect(await pageOrder(page)).toEqual(before);
    expect(await selection(page)).toEqual([]);
    const compatibility = await page.evaluate(() => ['studioCanvas', 'studioCanvasHost'].flatMap((id) => {
      const target = document.getElementById(id);
      return ['mousedown', 'mouseup', 'auxclick'].map((type) => {
        const event = new window.MouseEvent(type, { button: 1, bubbles: true, cancelable: true });
        target.dispatchEvent(event);
        return event.defaultPrevented;
      });
    }));
    expect(compatibility).toEqual([true, true, true, true, true, true]);
    expect(await paste('Normal paste', true)).toEqual({ text: 'Normal paste', prevented: true });
    const [added] = await waitForAdded(page, before);
    expect(added.text).toBe('Normal paste');
    expect(await selection(page)).toEqual([added.id]);
  });

  test('select all, group, ungroup and lock from the keyboard', async ({ page }) => {
    await openCanvas(page, { view: HOME_VIEW });
    await focusCanvas(page);
    await page.keyboard.press('Control+a');
    await expect.poll(async () => (await selection(page)).sort()).toEqual(['a', 'ab', 'b', 'c']);
    await expect(page.locator('#studioAnnouncer')).toHaveText('4 shapes selected.');

    await page.evaluate(() => window.__studio.setSelection(['a', 'c']));
    await page.keyboard.press('Control+g');
    await expect.poll(async () => (await selection(page)).length).toBe(1);
    const [group] = await selection(page);
    expect((await studioObject(page, group)).kind).toBe('group');
    await page.keyboard.press('Control+Shift+g');
    await expect.poll(async () => (await selection(page)).sort()).toEqual(['a', 'c']);
    expect(await studioObject(page, group)).toBeNull();

    await page.keyboard.press('Control+Shift+l');
    await expect.poll(async () => [(await studioObject(page, 'a')).locked, (await studioObject(page, 'c')).locked]).toEqual([true, true]);
    await expect(page.locator('.studio-lock-badge')).not.toHaveCount(0);
    await page.keyboard.press('Control+Shift+l');
    await expect.poll(async () => [(await studioObject(page, 'a')).locked ?? false, (await studioObject(page, 'c')).locked ?? false]).toEqual([false, false]);
  });

  test('Ctrl+] and Ctrl+[ change the stacking order, with Shift for front and back', async ({ page }) => {
    await openCanvas(page, { view: HOME_VIEW });
    await clickWorld(page, [60, 30]);
    const order = await pageOrder(page);
    expect(order[0]).toBe('a');
    await page.keyboard.press('Control+Shift+]');
    await expect.poll(async () => (await pageOrder(page)).at(-1)).toBe('a');
    await page.keyboard.press('Control+[');
    await expect.poll(async () => (await pageOrder(page)).at(-2)).toBe('a');
    await page.keyboard.press('Control+Shift+[');
    await expect.poll(async () => (await pageOrder(page))[0]).toBe('a');
    await page.keyboard.press('Control+]');
    await expect.poll(async () => (await pageOrder(page))[0]).not.toBe('a');
  });

  test('undo and redo work from the canvas and from the rest of the page, but not inside a text field', async ({ page }) => {
    await openCanvas(page, { view: HOME_VIEW });
    await clickWorld(page, [60, 30]);
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => boxOf(page, 'a')).toEqual([1, 0, 120, 60]);
    await page.keyboard.press('Control+z');
    await expect.poll(() => boxOf(page, 'a')).toEqual([0, 0, 120, 60]);
    await page.keyboard.press('Control+Shift+z');
    await expect.poll(() => boxOf(page, 'a')).toEqual([1, 0, 120, 60]);
    await page.keyboard.press('Control+z');
    await page.keyboard.press('Control+y');
    await expect.poll(() => boxOf(page, 'a')).toEqual([1, 0, 120, 60]);

    await page.evaluate(() => {
      document.activeElement?.blur();
    });
    await page.keyboard.press('Control+z');
    await expect.poll(() => boxOf(page, 'a')).toEqual([0, 0, 120, 60]);
    await page.keyboard.press('Control+Shift+z');
    await expect.poll(() => boxOf(page, 'a')).toEqual([1, 0, 120, 60]);

    const search = page.locator('#studioLibrarySearch');
    await search.focus();
    await page.keyboard.press('Control+z');
    expect(await boxOf(page, 'a')).toEqual([1, 0, 120, 60]);
    expect(await canUndo(page)).toBe(true);
  });

  test('[ and ] step through the objects in reading order and announce each one', async ({ page }) => {
    await openCanvas(page, { view: HOME_VIEW });
    await focusCanvas(page);
    const seen = [];
    const messages = { a: 'Rectangle “Alpha” selected.', b: 'Ellipse “Beta” selected.', c: 'Rectangle “Gamma” selected.', ab: 'Arrow “calls” selected.' };
    for (let step = 0; step < 4; step += 1) {
      await page.keyboard.press(']');
      await expect.poll(async () => (await selection(page)).length).toBe(1);
      const [id] = await selection(page);
      expect(seen).not.toContain(id);
      seen.push(id);
      await expect(page.locator('#studioAnnouncer')).toHaveText(messages[id]);
    }
    expect([...seen].sort()).toEqual(['a', 'ab', 'b', 'c']);
    expect(seen[0]).toBe('a');
    await page.keyboard.press('[');
    await expect.poll(() => selection(page)).toEqual([seen[2]]);
  });

  test('only the latest rapid announcement reaches the live region', async ({ page }) => {
    await openCanvas(page, { view: HOME_VIEW });
    await page.evaluate(() => {
      window.studioAnnouncements = [];
      const node = document.getElementById('studioAnnouncer');
      const observer = new window.MutationObserver(() => {
        if (node.textContent) window.studioAnnouncements.push(node.textContent);
      });
      observer.observe(node, { childList: true, subtree: true, characterData: true });
      window.LedgerBoardStudio.ui.announce('First selection.');
      window.LedgerBoardStudio.ui.announce('Latest selection.');
    });
    await expect(page.locator('#studioAnnouncer')).toHaveText('Latest selection.');
    await expect.poll(() => page.evaluate(() => window.studioAnnouncements)).toEqual(['Latest selection.']);
  });

  test('? opens the shortcut sheet, and closing it returns focus to the canvas', async ({ page }) => {
    const errors = await openCanvas(page, { view: HOME_VIEW });
    await focusCanvas(page);
    await page.keyboard.press('?');
    const sheet = page.locator('dialog.studio-shortcuts');
    await expect(sheet).toBeVisible();
    await expect(sheet.getByRole('heading', { name: 'Keyboard shortcuts' })).toBeVisible();
    await expect(sheet).toContainText('These work while you are on the drawing. Everything the mouse does also works from the Outline and Format panels.');
    for (const label of ['Select', 'Rectangle', 'Arrow', 'Undo', 'Group / ungroup', 'Fit everything']) {
      await expect(sheet.locator('.studio-shortcuts-label', { hasText: label }).first()).toBeVisible();
    }
    expect(await sheet.locator('kbd').count()).toBeGreaterThan(40);
    const keysOf = (label) => sheet.locator('.studio-shortcuts-row').filter({ has: page.locator('dt', { hasText: label }) }).locator('dd');
    await expect(keysOf('Move by 10')).toHaveText('ShiftArrows');
    await expect(keysOf('Add a connected shape')).toHaveText('AltShiftArrows');
    await expect(keysOf('Turn snapping off while dragging')).toHaveText('CtrlDrag');
    await expect(keysOf('Cancel the text edit')).toHaveCount(0);
    await expect(keysOf('Finish the text')).toHaveText('Enter/Tab/Esc');
    const groups = await sheet.locator('.studio-shortcuts-group').evaluateAll((sections) => sections.map((section) => ({
      title: section.querySelector('h3').textContent,
      keys: [...section.querySelectorAll('dd')].map((dd) => dd.textContent),
    })));
    for (const { title, keys } of groups) expect(new Set(keys).size, `${title} rows share key text`).toBe(keys.length);

    const body = sheet.locator('.studio-shortcuts-body');
    const viewport = page.viewportSize();
    await page.setViewportSize({ width: 1000, height: 480 });
    await expect.poll(async () => {
      await page.keyboard.press('Tab');
      return body.evaluate((node) => node === document.activeElement);
    }).toBe(true);
    await page.keyboard.press('End');
    await expect.poll(() => body.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
    await page.setViewportSize(viewport);
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
    await expect(page.locator('#studioCanvas')).toBeFocused();

    await page.evaluate(() => window.__studio.canvas.showShortcuts());
    await expect(sheet).toBeVisible();
    await sheet.getByRole('button', { name: 'Close' }).click();
    await expect(sheet).toHaveCount(0);

    await page.getByTestId('topbar-more').click();
    await page.getByRole('menuitem', { name: /^Keyboard shortcuts/ }).click();
    await expect(sheet).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('keys typed into the library search never reach the canvas', async ({ page }) => {
    await openCanvas(page, { view: HOME_VIEW });
    await page.evaluate(() => window.__studio.setSelection(['a']));
    const search = page.locator('#studioLibrarySearch');
    await search.focus();
    await page.keyboard.type('rd');
    await page.keyboard.press('Delete');
    await page.keyboard.press('ArrowLeft');
    expect(await pageOrder(page)).toEqual(['a', 'b', 'c', 'ab']);
    expect(await page.evaluate(() => window.__studio.getState().tool)).toBe('select');
    expect(await boxOf(page, 'a')).toEqual([0, 0, 120, 60]);
  });
});
