import { test, expect } from '@playwright/test';

import {
  HOME_VIEW, VIEWPORT, canUndo, clickWorld, currentTool, diagramOf, focusCanvas, gridDiagram, openCanvas, pageOrder, selection, studioObject, textInput,
  toClient, waitForAdded,
} from './studio-canvas-fixture.mjs';
import { inspectorTab } from './studio-panels-fixture.mjs';

test.use({ viewport: VIEWPORT });

const styled = () => diagramOf({
  note: {
    kind: 'rect', text: 'Styled', box: [0, 0, 200, 80],
    style: { fontSize: 20, fontFamily: 'mono', fontWeight: 'bold', fontStyle: 'italic', textColor: '#c2410c', textAlign: 'left' },
  },
  turned: { kind: 'rect', text: 'Turned', box: [0, 200, 160, 60], rotation: 30 },
  label: { kind: 'text', text: 'Caption', box: [300, 0, 80, 24] },
});

const editorStyle = (page) => textInput(page).evaluate((input) => {
  const style = getComputedStyle(input);
  return {
    size: style.fontSize, weight: style.fontWeight, italic: style.fontStyle, color: style.color, align: style.textAlign, family: style.fontFamily,
  };
});

test.describe('Studio canvas text editing', () => {
  test('service title lines stay bold and an edited subtitle stays on its own line', async ({ page }) => {
    const doc = diagramOf({ service: { kind: 'shape', shape: 'services.people', box: [0, 0, 112, 104],
      text: 'Visitors', style: { fontSize: 12 } } });
    await openCanvas(page, { doc, view: HOME_VIEW, selection: ['service'] });
    const lines = page.locator('#studioScene [data-object-id="service"] text tspan');
    await expect(lines).toHaveText(['Visitors']);
    await expect(lines.first()).toHaveAttribute('font-weight', 'bold');
    await focusCanvas(page);
    await page.keyboard.press('F2');
    await textInput(page).fill('Account API\nContainer Apps');
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await studioObject(page, 'service')).text).toBe('Account API\nContainer Apps');
    await expect(lines).toHaveText(['Account API', 'Container Apps']);
    await expect(lines.first()).toHaveAttribute('font-weight', 'bold');
    await expect(lines.nth(1)).not.toHaveAttribute('font-weight', 'bold');
  });

  test('double-clicking a shape edits its text in place with the shape font and colour', async ({ page }) => {
    const errors = await openCanvas(page, { doc: styled(), view: HOME_VIEW });
    const centre = await toClient(page, 100, 40);
    await page.mouse.dblclick(centre.x, centre.y);
    await expect(page.locator('#studioTextEditor')).toBeVisible();
    await expect(page.locator('#studioCanvasHost')).toHaveAttribute('data-editing', 'true');
    await expect(textInput(page)).toBeFocused();
    await expect(textInput(page)).toHaveValue('Styled');
    const style = await editorStyle(page);
    expect(style).toMatchObject({ size: '20px', weight: '700', italic: 'italic', color: 'rgb(194, 65, 12)', align: 'left' });
    expect(style.family.toLowerCase()).toContain('mono');

    // The scene hides the shape's own text while the editor covers it.
    await expect(page.locator('#studioScene [data-object-id="note"][data-editing]')).toHaveCount(1);

    // The editor covers the shape's text area (its box less the text inset), in page coordinates.
    const frame = await page.evaluate(() => {
      const state = window.__studio.getState();
      return window.LedgerBoardDiagram.canvasTextFrame(state.document.pages[state.pageId].objects.note).box;
    });
    const box = await page.locator('#studioTextEditor').boundingBox();
    const corner = await toClient(page, frame[0], frame[1]);
    expect(Math.abs(box.x - corner.x)).toBeLessThanOrEqual(2);
    expect(Math.abs(box.width - frame[2])).toBeLessThanOrEqual(2);
    expect(frame[2]).toBeGreaterThan(160);

    await page.keyboard.press('Control+a');
    await page.keyboard.type('First');
    await page.keyboard.press('Shift+Enter');
    await page.keyboard.type('Second');
    await expect(page.locator('#studioTextEditor')).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(page.locator('#studioTextEditor')).toBeHidden();
    await expect(page.locator('#studioCanvas')).toBeFocused();
    await expect.poll(async () => (await studioObject(page, 'note')).text).toBe('First\nSecond');
    expect(await selection(page)).toEqual(['note']);

    await page.keyboard.press('Control+z');
    await expect.poll(async () => (await studioObject(page, 'note')).text).toBe('Styled');
    expect(await canUndo(page)).toBe(false);
    expect(errors).toEqual([]);
  });

  test('Enter and F2 edit the selected shape and unchanged text adds no undo step', async ({ page }) => {
    await openCanvas(page, { doc: styled(), view: HOME_VIEW, selection: ['note'] });
    await focusCanvas(page);
    await page.keyboard.press('F2');
    await expect(textInput(page)).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.locator('#studioTextEditor')).toBeHidden();
    expect(await canUndo(page)).toBe(false);

    await page.keyboard.press('Enter');
    await expect(textInput(page)).toBeFocused();
    await page.keyboard.press('End');
    await page.keyboard.type('!');
    await page.keyboard.press('Tab');
    await expect.poll(async () => (await studioObject(page, 'note')).text).toBe('Styled!');
  });

  test('editing an object that is off screen brings it into view first, from every entry point', async ({ page }) => {
    // The largest page a reader is likely to have, viewed far from every object, so each shape is culled.
    await openCanvas(page, { doc: gridDiagram(1999), view: { x: 12000, y: 8000, zoom: 1 }, selection: ['n0'] });
    const shape = (id) => page.locator(`#studioScene [data-object-id="${id}"]`);
    await expect(shape('n0')).toBeHidden();
    const stage = await page.locator('#studioCanvasHost').boundingBox();
    const editorOnStage = async () => {
      const box = await page.locator('#studioTextEditor').boundingBox();
      return Boolean(box) && box.x >= stage.x && box.y >= stage.y
        && box.x + box.width <= stage.x + stage.width && box.y + box.height <= stage.y + stage.height;
    };
    const farAway = async (id) => {
      await page.evaluate(() => window.__studio.canvas.view.set({ x: -12000, y: -8000, zoom: 1 }));
      await expect(shape(id)).toBeHidden();
    };

    await focusCanvas(page);
    await page.keyboard.press('F2');
    await expect(textInput(page)).toBeFocused();
    await expect(textInput(page)).toHaveValue('Item 0');
    await expect.poll(editorOnStage).toBe(true);
    await expect(shape('n0')).toBeVisible();
    await page.keyboard.press('Escape');

    await farAway('n7');
    await page.evaluate(() => window.__studio.setSelection(['n7']));
    await focusCanvas(page);
    await page.keyboard.press('Shift+F10');
    await page.getByRole('menu', { name: 'Selection actions' }).getByRole('menuitem', { name: 'Edit text' }).click();
    await expect(textInput(page)).toHaveValue('Item 7');
    await expect.poll(editorOnStage).toBe(true);
    await page.keyboard.press('Escape');

    for (const [member, id] of [['editText', 'n1998'], ['beginTextEdit', 'n5']]) {
      await farAway(id);
      await page.evaluate(({ name, target }) => window.__studio.canvas[name](target), { name: member, target: id });
      await expect(textInput(page)).toHaveValue(`Item ${id.slice(1)}`);
      await expect.poll(editorOnStage).toBe(true);
      await expect(shape(id)).toBeVisible();
      await page.keyboard.press('Escape');
    }

    // The Outline reaches every object, including one far outside the view: Home, then F2.
    await farAway('n0');
    await inspectorTab(page, 'Outline');
    const outlineTab = page.locator('#studioInspector [role="tab"]', { hasText: 'Outline' });
    await expect(outlineTab).toHaveAttribute('aria-selected', 'true');
    const outline = page.locator('#studioInspector').getByRole('listbox', { name: /in reading order/ });
    await outline.focus();
    await page.keyboard.press('Home');
    await page.keyboard.press('F2');
    await expect(textInput(page)).toBeFocused();
    await expect(textInput(page)).toHaveValue('Item 0');
    await expect.poll(editorOnStage).toBe(true);
    await expect(shape('n0')).toBeVisible();
    await page.keyboard.press('Escape');
  });

  test('the editor follows rotation and zoom', async ({ page }) => {
    await openCanvas(page, { doc: styled(), view: { x: -100, y: -100, zoom: 2 } });
    await page.locator('#studioCanvas').focus();
    await page.evaluate(() => window.__studio.setSelection(['turned']));
    await page.keyboard.press('Enter');
    await expect(textInput(page)).toBeFocused();
    const transform = await page.locator('#studioTextEditor').evaluate((node) => node.style.transform);
    expect(transform).toContain('rotate(30deg)');
    expect(transform).toContain('scale(2)');
    await page.keyboard.press('Escape');

    await page.evaluate(() => window.__studio.setSelection(['note']));
    await page.keyboard.press('Enter');
    const frameWidth = await page.evaluate(() => {
      const state = window.__studio.getState();
      return window.LedgerBoardDiagram.canvasTextFrame(state.document.pages[state.pageId].objects.note).box[2];
    });
    const box = await page.locator('#studioTextEditor').boundingBox();
    expect(Math.abs(box.width - frameWidth * 2)).toBeLessThanOrEqual(3);
  });

  test('a fitted text object grows wider as it is typed and clearing it removes the object', async ({ page }) => {
    await openCanvas(page, { doc: styled(), view: HOME_VIEW });
    const before = await pageOrder(page);
    await focusCanvas(page);
    await page.keyboard.press('t');
    await clickWorld(page, [300, 300]);
    await expect(textInput(page)).toBeFocused();
    await page.keyboard.type('Caption');
    await page.keyboard.press('Enter');
    const [text] = await waitForAdded(page, before, 1);
    expect(text.kind).toBe('text');

    const [x, y, width, height] = text.box;
    const centre = await toClient(page, x + width / 2, y + height / 2);
    await page.mouse.dblclick(centre.x, centre.y);
    await expect(textInput(page)).toHaveValue('Caption');
    const narrow = (await textInput(page).boundingBox()).width;
    await page.keyboard.press('End');
    await page.keyboard.type(' that keeps going');
    await expect.poll(async () => (await textInput(page).boundingBox()).width).toBeGreaterThan(narrow + 60);
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await studioObject(page, text.id)).box[2]).toBeGreaterThan(width + 60);

    await page.keyboard.press('Enter');
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await pageOrder(page)).includes(text.id)).toBe(false);
  });

  test('a fixed-width text object wraps and grows taller as it is typed', async ({ page }) => {
    await openCanvas(page, { doc: styled(), view: HOME_VIEW });
    const centre = await toClient(page, 340, 12);
    await page.mouse.dblclick(centre.x, centre.y);
    await expect(textInput(page)).toHaveValue('Caption');
    const short = (await textInput(page).boundingBox()).height;
    await page.keyboard.press('End');
    await page.keyboard.type(' that keeps going and going');
    await expect.poll(async () => (await textInput(page).boundingBox()).height).toBeGreaterThan(short * 2);
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await studioObject(page, 'label')).box[3]).toBeGreaterThan(40);
    expect((await studioObject(page, 'label')).box[2]).toBe(80);
  });

  test('clicking elsewhere commits the text', async ({ page }) => {
    await openCanvas(page, { view: HOME_VIEW });
    const centre = await toClient(page, 60, 30);
    await page.mouse.dblclick(centre.x, centre.y);
    await page.keyboard.press('Control+a');
    await page.keyboard.type('Start');
    await clickWorld(page, [-100, 400]);
    await expect.poll(async () => (await studioObject(page, 'a')).text).toBe('Start');
    await expect(page.locator('#studioTextEditor')).toBeHidden();
  });

  test('a shape editor grows with long text and commits it through the fitting text edit, keeping a group selected', async ({ page }) => {
    const errors = await openCanvas(page, { view: HOME_VIEW });
    await page.evaluate(() => {
      const store = window.__studio;
      const setText = store.setText;
      window.__textCalls = [];
      store.setText = (...args) => {
        window.__textCalls.push(args);
        return setText(...args);
      };
      store.setSelection(['a', 'c']);
      store.group();
    });
    const [group] = await selection(page);
    expect(group).not.toBe('a');

    const centre = await toClient(page, 60, 30);
    await page.mouse.dblclick(centre.x, centre.y);
    await expect(textInput(page)).toHaveValue('Alpha');
    const editor = page.locator('#studioTextEditor');
    const start = await editor.boundingBox();
    await expect(editor).not.toHaveAttribute('data-overflow', 'true');
    const lines = ['Customer authorisation', 'and payment method', 'validation required', 'before proceeding', 'to the next step'];
    await page.keyboard.press('Control+a');
    await page.keyboard.type(lines[0]);
    for (const line of lines.slice(1)) {
      await page.keyboard.press('Shift+Enter');
      await page.keyboard.type(line);
    }
    // The editor grows around the shape's middle so every typed line stays inside it.
    await expect.poll(async () => (await editor.boundingBox()).height).toBeGreaterThan(start.height + 40);
    await expect(editor).toHaveAttribute('data-overflow', 'true');
    const grown = await editor.boundingBox();
    const input = await textInput(page).boundingBox();
    expect(input.y).toBeGreaterThanOrEqual(grown.y - 1);
    expect(input.y + input.height).toBeLessThanOrEqual(grown.y + grown.height + 1);
    expect(Math.abs((grown.y + grown.height / 2) - (start.y + start.height / 2))).toBeLessThanOrEqual(2);

    await page.keyboard.press('Enter');
    const text = lines.join('\n');
    await expect.poll(async () => (await studioObject(page, 'a')).text).toBe(text);
    expect(await page.evaluate(() => window.__textCalls)).toEqual([['a', text]]);
    expect(await selection(page)).toEqual([group]);
    expect(errors).toEqual([]);
  });

  test('the editor counts characters near the limit and refuses text past it with an announcement', async ({ page }) => {
    const errors = await openCanvas(page, { view: HOME_VIEW });
    const limit = await page.evaluate(() => window.__studio.limits?.text ?? 4096);
    expect(limit).toBe(4096);
    const centre = await toClient(page, 60, 30);
    await page.mouse.dblclick(centre.x, centre.y);
    const counter = page.locator('#studioTextCounter');
    await expect(counter).toBeHidden();

    const fill = (length) => textInput(page).evaluate((input, size) => {
      input.value = 'x'.repeat(size);
      input.setSelectionRange(size, size);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }, length);
    await fill(limit - 300);
    await expect(counter).toBeHidden();
    await fill(limit - 150);
    await expect(counter).toBeVisible();
    await expect(counter).toHaveText('3,946 / 4,096');
    await expect(textInput(page)).toHaveAttribute('aria-describedby', 'studioTextCounter');

    // Pasting more than fits is refused as a whole; typing stops at the limit. Both say why.
    await fill(limit - 2);
    await page.keyboard.insertText('pasted words');
    await expect(page.locator('#studioAnnouncer')).toContainText('Text can be up to 4,096 characters.');
    await expect.poll(async () => (await textInput(page).inputValue()).length).toBe(limit - 2);
    await page.evaluate(() => window.LedgerBoardStudio.ui.announce(''));
    await page.keyboard.type('abcde');
    await expect(page.locator('#studioAnnouncer')).toContainText('Text can be up to 4,096 characters.');
    await expect(textInput(page)).toHaveValue(`${'x'.repeat(limit - 2)}ab`);
    await expect(counter).toHaveText('4,096 / 4,096');
    await expect(counter).toHaveAttribute('data-full', 'true');

    await page.keyboard.press('Enter');
    await expect(page.locator('#studioTextEditor')).toBeHidden();
    await expect(counter).toBeHidden();
    await expect.poll(async () => (await studioObject(page, 'a')).text.length).toBe(limit);
    expect(errors).toEqual([]);
  });

  test('Escape keeps edited shape, connector and new text, and Undo restores each old value', async ({ page }) => {
    const errors = await openCanvas(page, { view: HOME_VIEW });
    const before = await pageOrder(page);
    const centre = await toClient(page, 60, 30);
    await page.mouse.dblclick(centre.x, centre.y);
    await expect(textInput(page)).toHaveValue('Alpha');
    await page.keyboard.press('Control+a');
    await page.keyboard.type('Keep this');
    await page.keyboard.press('Escape');
    await expect(page.locator('#studioTextEditor')).toBeHidden();
    await expect(page.locator('#studioCanvas')).toBeFocused();
    await expect.poll(async () => (await studioObject(page, 'a')).text).toBe('Keep this');
    await page.keyboard.press('Control+z');
    await expect.poll(async () => (await studioObject(page, 'a')).text).toBe('Alpha');
    expect(await canUndo(page)).toBe(false);
    await page.mouse.dblclick(centre.x, centre.y);
    await expect(textInput(page)).toHaveValue('Alpha');
    await page.keyboard.press('Escape');
    expect(await canUndo(page)).toBe(false);

    await page.evaluate(() => window.__studio.setSelection(['ab']));
    await page.keyboard.press('Enter');
    await expect(textInput(page)).toHaveValue('calls');
    await textInput(page).press('End');
    await page.keyboard.type(' twice');
    await page.keyboard.press('Escape');
    await expect(page.locator('#studioTextEditor')).toBeHidden();
    await expect.poll(async () => (await studioObject(page, 'ab')).text).toBe('calls twice');
    await page.keyboard.press('Control+z');
    await expect.poll(async () => (await studioObject(page, 'ab')).text).toBe('calls');

    await page.keyboard.press('t');
    await clickWorld(page, [300, 300]);
    await expect(textInput(page)).toBeFocused();
    await page.keyboard.type('Keep this too');
    await page.keyboard.press('Escape');
    await expect(page.locator('#studioTextEditor')).toBeHidden();
    await expect.poll(() => currentTool(page)).toBe('select');
    await expect.poll(() => pageOrder(page)).not.toEqual(before);
    const added = (await pageOrder(page)).find(id => !before.includes(id));
    await expect.poll(async () => (await studioObject(page, added)).text).toBe('Keep this too');
    await page.keyboard.press('Control+z');
    await expect.poll(() => pageOrder(page)).toEqual(before);
    expect(await canUndo(page)).toBe(false);
    expect(errors).toEqual([]);
  });

  test('a connector label that wraps off its path is hit, edited and fitted where it is drawn', async ({ page }) => {
    const doc = diagramOf({
      a: { kind: 'rect', box: [0, 0, 120, 60], text: 'A' },
      b: { kind: 'rect', box: [180, 0, 120, 60], text: 'B' },
      ab: { kind: 'arrow', from: ['a', 'auto'], to: ['b', 'auto'], text: 'sends the nightly settlement batch to' },
    });
    const errors = await openCanvas(page, { doc, view: HOME_VIEW });
    const drawn = await page.evaluate(() => {
      const state = window.__studio.getState();
      return window.LedgerBoardDiagram.connectorLabelBox(state.document.pages[state.pageId], 'ab');
    });
    // The label sits above the path, clear of the shapes, where the path itself is not.
    expect(drawn.placement).toBe('offset');
    expect(drawn.y + drawn.height).toBeLessThan(0);
    const inLabel = [drawn.x + 24, drawn.y + drawn.height / 2];

    await clickWorld(page, inLabel);
    await expect.poll(() => selection(page)).toEqual(['ab']);
    await clickWorld(page, [400, 300]);
    await expect.poll(() => selection(page)).toEqual([]);

    const spot = await toClient(page, ...inLabel);
    await page.mouse.dblclick(spot.x, spot.y);
    await expect(textInput(page)).toHaveValue('sends the nightly settlement batch to');
    const editor = await page.locator('#studioTextEditor').boundingBox();
    const [left, top] = [await toClient(page, drawn.x, drawn.y), await toClient(page, drawn.x + drawn.width, drawn.y + drawn.height)];
    const centre = { x: editor.x + editor.width / 2, y: editor.y + editor.height / 2 };
    expect(Math.abs(centre.x - (left.x + top.x) / 2)).toBeLessThan(4);
    expect(Math.abs(centre.y - (left.y + top.y) / 2)).toBeLessThan(4);
    expect(editor.width).toBeLessThanOrEqual(top.x - left.x + 4);
    await page.keyboard.press('Escape');

    // Fitting the view frames the drawn label, not only the shapes and the path.
    await focusCanvas(page);
    await page.keyboard.press('0');
    const host = await page.locator('#studioCanvasHost').boundingBox();
    const margins = async () => {
      const labelTop = await toClient(page, drawn.x, drawn.y);
      const shapesBottom = await toClient(page, 300, 60);
      return { above: labelTop.y - host.y, below: host.y + host.height - shapesBottom.y };
    };
    // The frame is centred on shapes and label together, so the margins above and below match.
    await expect.poll(async () => {
      const { above, below } = await margins();
      return above > 8 && Math.abs(above - below) < 6;
    }).toBe(true);
    expect(errors).toEqual([]);
  });

  test('a displaced connector label draws a non-interactive leader to its own shaft', async ({ page }) => {
    const doc = diagramOf({
      a: { kind: 'rect', box: [0, 0, 100, 60] },
      b: { kind: 'rect', box: [220, 0, 100, 60] },
      e: { kind: 'arrow', from: ['a', 'east'], to: ['b', 'west'], text: 'Validates the payment token and forwards the approved order' },
    });
    const errors = await openCanvas(page, { doc, view: HOME_VIEW });
    const leader = page.locator('#studioScene [data-object-id="e"] [data-label-leader]');
    await expect(leader).toHaveCount(1);
    expect(await leader.evaluate((node) => node.getBoundingClientRect().height)).toBeGreaterThan(0);
    await expect(leader).toHaveAttribute('pointer-events', 'none');
    await expect(leader).toHaveAttribute('aria-hidden', 'true');
    expect(errors).toEqual([]);
  });

  test('slash, Ctrl+K and double-clicking empty canvas open quick create', async ({ page }) => {
    const errors = await openCanvas(page, { view: HOME_VIEW });
    const before = await pageOrder(page);
    const input = page.locator('#studioQuickCreateInput');

    await focusCanvas(page);
    await page.keyboard.press('/');
    await expect(input).toBeFocused();
    await expect(page.locator('.studio-quick-option')).not.toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.locator('#studioQuickCreate')).toHaveCount(0);
    await expect(page.locator('#studioCanvas')).toBeFocused();

    await page.keyboard.press('Control+k');
    await expect(input).toBeFocused();
    await page.keyboard.press('Escape');

    const spot = await toClient(page, 400, 300);
    await page.mouse.dblclick(spot.x, spot.y);
    await expect(input).toBeFocused();
    await expect(input).toHaveAttribute('placeholder', 'Search shapes…');
    await input.fill('zzzz-nothing');
    await expect(page.locator('.studio-quick-empty')).toBeVisible();
    await input.fill('ell');
    await expect(page.locator('.studio-quick-option').first()).toHaveAttribute('data-ref', 'ellipse');
    await expect(page.locator('.studio-quick-option').first()).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Enter');

    const [shape] = await waitForAdded(page, before, 1);
    expect(shape.kind).toBe('ellipse');
    const [x, y, width, height] = shape.box;
    expect(Math.abs(x + width / 2 - 400)).toBeLessThanOrEqual(20);
    expect(Math.abs(y + height / 2 - 300)).toBeLessThanOrEqual(20);
    await expect(textInput(page)).toBeFocused();
    await page.keyboard.type('Store');
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await studioObject(page, shape.id)).text).toBe('Store');
    expect(errors).toEqual([]);
  });

  test('quick create options can be picked with the pointer', async ({ page }) => {
    await openCanvas(page, { view: HOME_VIEW });
    const before = await pageOrder(page);
    await focusCanvas(page);
    await page.keyboard.press('/');
    await page.locator('#studioQuickCreateInput').fill('diamond');
    await page.locator('.studio-quick-option[data-ref="diamond"]').click();
    const [shape] = await waitForAdded(page, before, 1);
    expect(shape.kind).toBe('diamond');
  });
});
