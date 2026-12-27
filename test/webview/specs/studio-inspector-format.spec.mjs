import { expect, test } from '@playwright/test';

import { openFile, openInspector as openStudio, select, showArrange, simpleDiagram, studioObject, studioState } from './studio-panels-fixture.mjs';
import { checkoutSource } from './studio-persistence-helpers.mjs';

const inspector = (page) => page.locator('#studioInspector');
const group = (page, name) => inspector(page).getByRole('group', { name, exact: true });
const button = (page, name) => inspector(page).getByRole('button', { name, exact: true });
const field = (page, name) => inspector(page).getByRole('textbox', { name, exact: true });
const style = async (page, id) => (await studioObject(page, id))?.style ?? {};
const undo = (page) => page.evaluate(() => window.__studio.undo());
const fontMenu = (page) => page.getByRole('dialog', { name: 'Font' });
const pickFont = async (page, name) => {
  await inspector(page).getByRole('button', { name: /^Font: / }).click();
  await fontMenu(page).getByRole('button', { name: `${name} font`, exact: true }).click();
};

test.describe('Studio inspector: Format', () => {
  test('summarises a single shape and edits its fill, stroke and custom colours', async ({ page }) => {
    const errors = await openStudio(page, { doc: simpleDiagram(), selection: ['a'] });
    const summary = inspector(page).locator('.studio-insp-summary');
    await expect(summary).toContainText('Rectangle');
    await expect(summary).toContainText('Alpha');
    await expect(field(page, 'Text')).toHaveValue('Alpha');

    const fill = group(page, 'Fill');
    await expect(fill.getByRole('button', { name: 'Light blue' })).toHaveAttribute('aria-pressed', 'false');
    await expect(field(page, 'Fill: hex colour')).toHaveValue('e7f5ff');
    await fill.getByRole('button', { name: 'Light red' }).click();
    await expect.poll(() => style(page, 'a').then((value) => value.fill)).toBe('#ffc9c9');
    await expect(group(page, 'Fill').getByRole('button', { name: 'Light red' })).toHaveAttribute('aria-pressed', 'true');
    await expect(field(page, 'Fill: hex colour')).toHaveValue('ffc9c9');

    await group(page, 'Stroke').getByRole('button', { name: 'No colour' }).click();
    await expect.poll(() => style(page, 'a').then((value) => value.stroke)).toBe('none');
    await expect(field(page, 'Stroke: hex colour')).toHaveAttribute('placeholder', 'None');

    await field(page, 'Stroke: hex colour').fill('12AB34');
    await field(page, 'Stroke: hex colour').press('Enter');
    await expect.poll(() => style(page, 'a').then((value) => value.stroke)).toBe('#12ab34');
    await field(page, 'Stroke: hex colour').fill('nope');
    await field(page, 'Stroke: hex colour').press('Enter');
    await expect(field(page, 'Stroke: hex colour')).toHaveAttribute('aria-invalid', 'true');
    await expect(field(page, 'Stroke: hex colour')).toHaveValue('12ab34');

    await group(page, 'Fill').getByRole('button', { name: 'Default colour' }).click();
    await expect.poll(() => style(page, 'a').then((value) => value.fill ?? null)).toBeNull();
    await undo(page);
    await expect.poll(() => style(page, 'a').then((value) => value.fill)).toBe('#ffc9c9');
    expect(errors).toEqual([]);
  });

  test('edits width, line style, sketch, corners, shadow and text styling', async ({ page }) => {
    await openStudio(page, { doc: simpleDiagram(), selection: ['a'] });
    const expectStyle = (key, value) => expect.poll(() => style(page, 'a').then((current) => current[key])).toEqual(value);

    await group(page, 'Stroke width').getByRole('button', { name: 'Bold (4 px)' }).click();
    await expectStyle('strokeWidth', 4);
    await field(page, 'Stroke width in pixels').fill('3');
    await field(page, 'Stroke width in pixels').press('Enter');
    await expectStyle('strokeWidth', 3);
    await group(page, 'Line style').getByRole('button', { name: 'Dashed' }).click();
    await expectStyle('dash', 'dashed');
    await group(page, 'Sketch level').getByRole('button', { name: 'Rough' }).click();
    await expectStyle('roughness', 2);
    await group(page, 'Corners').getByRole('button', { name: 'Rounded corners' }).click();
    await expectStyle('cornerRadius', 12);
    await field(page, 'Corner radius').fill('6');
    await field(page, 'Corner radius').press('Enter');
    await expectStyle('cornerRadius', 6);
    const shadow = inspector(page).getByRole('switch', { name: 'Shadow' });
    await expect(shadow).toHaveAttribute('aria-checked', 'false');
    await shadow.click();
    await expectStyle('shadow', true);
    await expect(inspector(page).getByRole('switch', { name: 'Shadow' })).toHaveAttribute('aria-checked', 'true');

    await pickFont(page, 'Handwritten');
    await expectStyle('fontFamily', 'hand');
    await group(page, 'Text size').getByRole('button', { name: 'Large (20 px)' }).click();
    await expectStyle('fontSize', 20);
    await group(page, 'Emphasis').getByRole('button', { name: 'Bold' }).click();
    await expectStyle('fontWeight', 'bold');
    await expect(group(page, 'Emphasis').getByRole('button', { name: 'Bold' })).toHaveAttribute('aria-pressed', 'true');
    await group(page, 'Emphasis').getByRole('button', { name: 'Italic' }).click();
    await expectStyle('fontStyle', 'italic');
    await group(page, 'Horizontal alignment').getByRole('button', { name: 'Align right' }).click();
    await expectStyle('textAlign', 'right');
    await group(page, 'Vertical alignment').getByRole('button', { name: 'Align top' }).click();
    await expectStyle('verticalAlign', 'top');
    await group(page, 'Text colour').getByRole('button', { name: 'Violet' }).click();
    await expectStyle('textColor', '#845ef7');
  });

  test('names each font in its own typeface, previews one on the canvas and applies it as one undo step', async ({ page }) => {
    const errors = await openStudio(page, { doc: simpleDiagram(), selection: ['a'] });
    const canvasFont = () => page.locator('#studioScene [data-object-id="a"] text').first().evaluate((node) => getComputedStyle(node).fontFamily);
    const before = await canvasFont();
    const fontButton = inspector(page).getByRole('button', { name: 'Font: Sans' });
    await expect(fontButton).toHaveText('Sans');
    await fontButton.focus();
    await page.keyboard.press('Enter');
    const options = fontMenu(page).getByRole('button');
    await expect(options.locator('.studio-insp-font-option-name')).toHaveText(['Sans', 'Serif', 'Monospace', 'Handwritten']);
    const families = await options.evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).fontFamily));
    expect(new Set(families).size).toBe(4);
    await expect(fontMenu(page).getByRole('button', { name: 'Sans font' })).toBeFocused();
    await expect(fontMenu(page).getByRole('button', { name: 'Sans font' })).toHaveAttribute('aria-pressed', 'true');

    // Moving through the list previews the font on the canvas without changing the diagram; Escape puts it back.
    await page.keyboard.press('ArrowDown');
    await expect(fontMenu(page).getByRole('button', { name: 'Serif font' })).toBeFocused();
    await expect.poll(canvasFont).not.toBe(before);
    expect((await style(page, 'a')).fontFamily).toBeUndefined();
    await page.keyboard.press('Escape');
    await expect(fontMenu(page)).toHaveCount(0);
    await expect(fontButton).toBeFocused();
    await expect.poll(canvasFont).toBe(before);
    expect(await page.evaluate(() => window.__studio.getState().canUndo)).toBeFalsy();

    await page.keyboard.press('Enter');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await expect(fontMenu(page).getByRole('button', { name: 'Handwritten font' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect.poll(() => style(page, 'a').then((value) => value.fontFamily)).toBe('hand');
    await expect(inspector(page).getByRole('button', { name: 'Font: Handwritten' })).toBeFocused();
    await undo(page);
    await expect.poll(() => style(page, 'a').then((value) => value.fontFamily)).toBeUndefined();
    await expect.poll(canvasFont).toBe(before);
    expect(errors).toEqual([]);
  });

  test('puts text controls under the label and folds sections, remembering them for the session', async ({ page }) => {
    await openStudio(page, { doc: simpleDiagram(), selection: ['a'] });
    const toggles = inspector(page).locator('.studio-insp-section-toggle');
    await expect(toggles).toHaveText(['Text', 'Style', 'Arrange', 'Position and size']);
    const style = inspector(page).getByRole('button', { name: 'Style', exact: true });
    await expect(style).toHaveAttribute('aria-expanded', 'true');
    await style.click();
    await expect(style).toHaveAttribute('aria-expanded', 'false');
    await expect(group(page, 'Fill')).toBeHidden();
    await expect(group(page, 'Text colour')).toBeVisible();

    await select(page, ['b']);
    await expect(inspector(page).locator('.studio-insp-summary')).toContainText('Beta');
    await expect(inspector(page).getByRole('button', { name: 'Style', exact: true })).toHaveAttribute('aria-expanded', 'false');
    await openStudio(page, { doc: simpleDiagram(), selection: ['a'] });
    await expect(inspector(page).getByRole('button', { name: 'Style', exact: true })).toHaveAttribute('aria-expanded', 'false');
    await inspector(page).getByRole('button', { name: 'Style', exact: true }).press('Enter');
    await expect(group(page, 'Fill')).toBeVisible();
  });

  test('coalesces a slider drag and a keyboard scrub into one undo step each', async ({ page }) => {
    await openStudio(page, { doc: simpleDiagram(), selection: ['a'] });
    const slider = inspector(page).getByRole('slider', { name: 'Opacity' });
    await slider.scrollIntoViewIfNeeded();
    const box = await slider.boundingBox();
    await page.mouse.move(box.x + box.width - 2, box.y + box.height / 2);
    await page.mouse.down();
    for (const fraction of [0.8, 0.6, 0.4, 0.25]) await page.mouse.move(box.x + box.width * fraction, box.y + box.height / 2, { steps: 3 });
    await page.mouse.up();
    await expect.poll(() => style(page, 'a').then((value) => value.opacity)).toBeLessThan(0.4);
    await expect(field(page, 'Opacity')).toHaveValue(/^\d+$/);
    await undo(page);
    await expect.poll(() => style(page, 'a').then((value) => value.opacity ?? 1)).toBe(1);

    const x = field(page, 'X position');
    await x.focus();
    await page.keyboard.down('Shift');
    for (let index = 0; index < 3; index += 1) await page.keyboard.down('ArrowUp');
    await page.keyboard.up('ArrowUp');
    await page.keyboard.up('Shift');
    await expect.poll(() => studioObject(page, 'a').then((object) => object.box[0])).toBe(30);
    await undo(page);
    await expect.poll(() => studioObject(page, 'a').then((object) => object.box[0])).toBe(0);
  });

  test('applies geometry fields on Enter and blur and rejects text that is not a number', async ({ page }) => {
    await openStudio(page, { doc: simpleDiagram(), selection: ['a'] });
    await expect(field(page, 'Width')).toHaveValue('120');
    await field(page, 'X position').fill('40');
    await field(page, 'X position').press('Enter');
    await expect.poll(() => studioObject(page, 'a').then((object) => object.box)).toEqual([40, 0, 120, 60]);
    await field(page, 'Width').fill('200');
    await field(page, 'Height').focus();
    await expect.poll(() => studioObject(page, 'a').then((object) => object.box)).toEqual([40, 0, 200, 60]);
    await field(page, 'Rotation in degrees').fill('45');
    await field(page, 'Rotation in degrees').press('Enter');
    await expect.poll(() => studioObject(page, 'a').then((object) => object.rotation)).toBe(45);
    await field(page, 'Y position').fill('abc');
    await field(page, 'Y position').press('Enter');
    await expect(field(page, 'Y position')).toHaveAttribute('aria-invalid', 'true');
    await expect(field(page, 'Y position')).toHaveValue('0');
    await field(page, 'Height').press('ArrowDown');
    await expect.poll(() => studioObject(page, 'a').then((object) => object.box[3])).toBe(59);
  });

  test('refused fields stay marked after an automatic save, until typing or leaving again', async ({ page }) => {
    const { errors } = await openFile(page, 'Checkout.ledgerdraw', checkoutSource());
    await select(page, ['a']);
    await page.getByTestId('topbar-more').click();
    await page.locator('.studio-menu').last().getByRole('menuitem').filter({ has: page.locator('.studio-menu-label', { hasText: /^Format$/ }) }).click();
    await page.evaluate(() => window.ledgerboardHarness.holdDiagramSaves());
    await field(page, 'Width').fill('141');
    await field(page, 'Width').press('Enter');
    await expect.poll(() => page.evaluate(() => window.ledgerboardHarness.heldDiagramSaveCount())).toBe(1);
    await field(page, 'Stroke: hex colour').fill('nothex');
    await field(page, 'Stroke: hex colour').press('Enter');
    await expect(field(page, 'Stroke: hex colour')).toHaveAttribute('aria-invalid', 'true');
    await expect(field(page, 'Stroke: hex colour')).toBeFocused();
    const original = await field(page, 'Stroke: hex colour').elementHandle();
    await page.evaluate(() => window.ledgerboardHarness.releaseDiagramSaves());
    await expect.poll(() => studioState(page, (state) => state.save.status)).toBe('saved');
    await expect.poll(() => original.evaluate((node) => !node.isConnected)).toBe(true);
    await expect(field(page, 'Stroke: hex colour')).toHaveAttribute('aria-invalid', 'true');
    await expect(field(page, 'Stroke: hex colour')).toBeFocused();
    await field(page, 'Stroke: hex colour').fill('123456');
    await expect(field(page, 'Stroke: hex colour')).not.toHaveAttribute('aria-invalid', 'true');
    await field(page, 'Stroke: hex colour').press('Enter');
    await expect.poll(() => style(page, 'a').then(value => value.stroke)).toBe('#123456');
    await field(page, 'Y position').fill('letters');
    await field(page, 'Y position').press('Enter');
    await expect(field(page, 'Y position')).toHaveAttribute('aria-invalid', 'true');
    await field(page, 'Height').focus();
    await expect(field(page, 'Y position')).not.toHaveAttribute('aria-invalid', 'true');
    expect(errors).toEqual([]);
  });

  test('shows mixed values for a multi-selection and edits every selected object', async ({ page }) => {
    await openStudio(page, { doc: simpleDiagram(), selection: ['a', 'b'] });
    await expect(inspector(page).locator('.studio-insp-summary')).toContainText('2 shapes');
    const fillRow = inspector(page).locator('.studio-insp-row', { has: page.getByRole('group', { name: 'Fill', exact: true }) });
    await expect(fillRow.locator('.studio-insp-mixed')).toHaveText('Mixed');
    await expect(group(page, 'Fill').locator('[aria-pressed="true"]')).toHaveCount(0);
    await expect(field(page, 'Fill: hex colour')).toHaveAttribute('placeholder', 'Mixed');
    await group(page, 'Fill').getByRole('button', { name: 'Light green' }).click();
    await expect.poll(async () => [(await style(page, 'a')).fill, (await style(page, 'b')).fill]).toEqual(['#b2f2bb', '#b2f2bb']);
    await expect(fillRow.locator('.studio-insp-mixed')).toHaveCount(0);
    await undo(page);
    await expect.poll(async () => [(await style(page, 'a')).fill, (await style(page, 'b')).fill]).toEqual(['#e7f5ff', '#ffe3e3']);
  });

  test('arranges, aligns, distributes, groups and locks the selection', async ({ page }) => {
    await openStudio(page, { doc: simpleDiagram(), selection: ['a'] });
    await showArrange(page);
    await expect(group(page, 'Align')).toHaveCount(0);
    await button(page, 'Send to back (Ctrl+Shift+[)').click();
    await expect.poll(() => studioState(page, (state) => state.document.pages[state.pageId].order[0])).toBe('a');
    await button(page, 'Bring to front (Ctrl+Shift+])').click();
    await expect.poll(() => studioState(page, (state) => state.document.pages[state.pageId].order.at(-1))).toBe('a');

    await select(page, ['a', 'b', 'c']);
    await expect(group(page, 'Align').getByRole('button', { name: 'Distribute horizontally' })).toBeEnabled();
    await group(page, 'Align').getByRole('button', { name: 'Align left' }).click();
    await expect.poll(() => studioObject(page, 'b').then((object) => object.box[0])).toBe(0);
    await group(page, 'Align').getByRole('button', { name: 'Align top' }).click();
    await expect.poll(() => studioObject(page, 'c').then((object) => object.box[1])).toBe(0);
    await select(page, ['a', 'b']);
    await expect(group(page, 'Align').getByRole('button', { name: 'Distribute horizontally (select three or more)' })).toBeDisabled();

    await button(page, 'Group (Ctrl+G)').click();
    await expect.poll(() => studioState(page, (state) => state.selection.map((id) => state.document.pages[state.pageId].objects[id].kind)))
      .toEqual(['group']);
    await expect(inspector(page).locator('.studio-insp-summary')).toContainText('Group');
    await button(page, 'Ungroup (Ctrl+Shift+G)').click();
    await expect.poll(() => studioState(page, (state) => state.selection.length)).toBe(2);

    await select(page, ['c']);
    await button(page, 'Lock (Ctrl+Shift+L)').click();
    await expect.poll(() => studioObject(page, 'c').then((object) => object.locked)).toBe(true);
    await expect(inspector(page).locator('.studio-insp-locked')).toHaveText('Locked');
    await expect(group(page, 'Fill').getByRole('button', { name: 'Red', exact: true })).toBeDisabled();
    await expect(field(page, 'X position')).toBeDisabled();
    await expect(button(page, 'Unlock (Ctrl+Shift+L)')).toHaveAttribute('aria-pressed', 'true');
    await button(page, 'Unlock (Ctrl+Shift+L)').click();
    await expect.poll(() => studioObject(page, 'c').then((object) => Boolean(object.locked))).toBe(false);
  });

  test('edits connector routing, arrowheads and label position', async ({ page }) => {
    await openStudio(page, { doc: simpleDiagram(), selection: ['ab'] });
    await expect(inspector(page).locator('.studio-insp-summary')).toContainText('Arrow');
    await expect(inspector(page).getByRole('button', { name: 'Line', exact: true })).toHaveAttribute('title', 'Hide line');
    await group(page, 'Line shape').getByRole('button', { name: 'Right angles' }).click();
    await expect.poll(() => style(page, 'ab').then((value) => value.routing)).toBe('elbow');
    await expect(group(page, 'Line shape').getByRole('button', { name: 'Right angles' })).toHaveAttribute('aria-pressed', 'true');

    await inspector(page).getByRole('button', { name: /^End arrowhead:/ }).click();
    const picker = page.locator('.studio-insp-arrow-pop');
    await expect(picker).toBeVisible();
    await expect(picker.getByRole('button', { name: 'Triangle', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(picker.getByRole('button', { name: 'Triangle', exact: true })).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(picker.getByRole('button', { name: 'Open triangle', exact: true })).toBeFocused();
    await picker.getByRole('button', { name: 'Diamond', exact: true }).click();
    await expect(picker).toBeHidden();
    await expect.poll(() => style(page, 'ab').then((value) => value.arrowEnd)).toBe('diamond');
    await expect(inspector(page).getByRole('button', { name: 'End arrowhead: Diamond' })).toBeVisible();

    await button(page, 'Swap arrowheads').click();
    await expect.poll(() => style(page, 'ab').then((value) => [value.arrowStart, value.arrowEnd])).toEqual(['diamond', 'none']);

    await field(page, 'Label position along the line').fill('25');
    await field(page, 'Label position along the line').press('Enter');
    await expect.poll(() => style(page, 'ab').then((value) => value.labelPosition)).toBe(0.25);
  });

  test('connects, duplicates and deletes from the keyboard', async ({ page }) => {
    await openStudio(page, { doc: simpleDiagram(), selection: ['c'] });
    await page.waitForFunction(() => Boolean(window.__studio.canvas));
    const connect = inspector(page).getByRole('button', { name: 'Connect to…' });
    await connect.focus();
    await page.keyboard.press('Enter');
    const menu = page.getByRole('menu', { name: 'Connect to' });
    const items = menu.getByRole('menuitem');
    await expect(items.first()).toBeFocused();
    const names = await items.evaluateAll((nodes) => nodes.map((node) => node.textContent));
    const target = names.findIndex((name) => /Alpha/.test(name));
    expect(target).toBeGreaterThanOrEqual(0);
    for (let step = 0; step < target; step++) await page.keyboard.press('ArrowDown');
    await expect(items.nth(target)).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(menu).toBeHidden();
    const connectorId = () => studioState(page, (state) => Object.entries(state.document.pages[state.pageId].objects)
      .filter(([, object]) => object.from?.[0] === 'c' && object.to?.[0] === 'a').map(([id]) => id));
    await expect.poll(() => connectorId().then((ids) => ids.length)).toBe(1);
    const [arrow] = await connectorId();
    await expect(page.locator(`#studioScene [data-object-id="${arrow}"]`)).toBeAttached();
    await page.evaluate(() => window.__studio.undo());
    await expect.poll(() => connectorId().then((ids) => ids.length)).toBe(0);

    await select(page, ['c']);
    await button(page, 'Duplicate').click();
    await expect.poll(() => studioState(page, (state) => Object.keys(state.document.pages[state.pageId].objects).length)).toBe(5);
    await select(page, ['c']);
    const remove = button(page, 'Delete rectangle');
    await remove.focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => studioObject(page, 'c')).toBeNull();
    await expect(inspector(page).getByRole('textbox', { name: 'Page name' })).toBeVisible();
  });

  test('shows page settings and the default style when nothing is selected', async ({ page }) => {
    await openStudio(page, { doc: simpleDiagram() });
    const name = inspector(page).getByRole('textbox', { name: 'Page name' });
    await expect(name).toHaveValue('Page 1');
    await name.fill('Overview');
    await name.press('Enter');
    await expect.poll(() => studioState(page, (state) => state.page.name)).toBe('Overview');

    await group(page, 'Background').getByRole('button', { name: 'Dark background' }).click();
    await expect.poll(() => studioState(page, (state) => state.settings.theme)).toBe('dark');
    const grid = inspector(page).getByRole('switch', { name: 'Show grid' });
    await expect(grid).toHaveAttribute('aria-checked', 'true');
    await grid.click();
    await expect.poll(() => studioState(page, (state) => state.settings.grid)).toBe(false);
    await inspector(page).getByRole('switch', { name: 'Snap to grid' }).click();
    await expect.poll(() => studioState(page, (state) => state.settings.snap)).toBe(false);

    await expect(inspector(page).getByRole('heading', { name: 'Default style' })).toBeVisible();
    const reset = inspector(page).getByRole('button', { name: 'Reset' });
    await expect(reset).toBeDisabled();
    await group(page, 'Fill').getByRole('button', { name: 'Light yellow' }).click();
    await pickFont(page, 'Monospace');
    await expect.poll(() => studioState(page, (state) => state.defaults)).toMatchObject({ fill: '#ffec99', fontFamily: 'mono' });
    await expect.poll(() => style(page, 'a').then((value) => value.fill)).toBe('#e7f5ff');
    await expect(reset).toBeEnabled();
    await reset.click();
    await expect.poll(() => studioState(page, (state) => state.defaults.fill ?? null)).toBeNull();
    await expect(inspector(page).getByRole('button', { name: 'Reset' })).toBeDisabled();
  });

  test('disables editing for a read-only diagram', async ({ page }) => {
    await openStudio(page, { doc: simpleDiagram(), selection: ['a'], readOnly: true });
    await expect(inspector(page).getByRole('note')).toContainText('This diagram is read-only.');
    await expect(group(page, 'Fill').getByRole('button', { name: 'Red', exact: true })).toBeDisabled();
    await expect(field(page, 'X position')).toBeDisabled();
    await expect(button(page, 'Delete rectangle')).toBeDisabled();
    await expect(inspector(page).getByRole('button', { name: 'Connect to…' })).toBeDisabled();
  });

  test('moves through swatches and segmented controls with the arrow keys', async ({ page }) => {
    await openStudio(page, { doc: simpleDiagram(), selection: ['a'] });
    const tabs = inspector(page).getByRole('tablist');
    await expect(tabs.getByRole('tab', { name: 'Format' })).toHaveAttribute('aria-selected', 'true');
    const swatches = group(page, 'Fill').getByRole('button');
    await swatches.first().focus();
    await page.keyboard.press('ArrowRight');
    await expect(swatches.nth(1)).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(swatches.nth(11)).toBeFocused();
    await page.keyboard.press('End');
    await expect(swatches.last()).toBeFocused();
    await page.keyboard.press('Enter');
    await expect.poll(() => style(page, 'a').then((value) => value.fill)).toBe('#d6336c');

    const dashes = group(page, 'Line style').getByRole('button');
    await dashes.first().focus();
    await page.keyboard.press('ArrowRight');
    await expect(dashes.nth(1)).toBeFocused();
    await page.keyboard.press(' ');
    await expect.poll(() => style(page, 'a').then((value) => value.dash)).toBe('dashed');
  });
});
