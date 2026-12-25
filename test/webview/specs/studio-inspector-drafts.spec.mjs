import { expect, test } from '@playwright/test';

import { pageLayers } from '../../../src/webview/diagram-layers.mjs';
import { announcements, checkoutSource, recordAnnouncements } from './studio-persistence-helpers.mjs';
import { inspectorTab, openFile as openWritable, savedFile, select, showPanel, studioObject } from './studio-panels-fixture.mjs';

/**
 * Typed values the inspector has not applied yet are drafts: they are marked in the panel, registered
 * with the store as pending input (so saving, switching or a change on disk commits them first),
 * applied by Enter, Tab or leaving the field, reverted by Escape, kept when the store refuses them and
 * restored when the panel redraws. Names are limited to 120 characters and text to the store's limit.
 */

const PATH = 'Drafts.ledgerdraw';
const inspector = (page) => page.locator('#studioInspector');
const field = (page, name) => inspector(page).getByRole('textbox', { name, exact: true });
// has: takes a locator relative to the element it filters.
const named = (page, name) => page.getByRole('textbox', { name, exact: true });
const hasPending = (page) => page.evaluate(() => window.__studio.pending.hasPending());
const undo = (page) => page.evaluate(() => window.__studio.undo());
const saveChip = (page) => page.getByTestId('topbar-save');

async function openFile(page, path, source) {
  const result = await openWritable(page, path, source);
  await showPanel(page, 'inspector');
  return result;
}

test.describe('Studio inspector: drafts', () => {
  test('the Text field marks a draft, Escape reverts it, Shift+Enter adds a line and Enter applies it as one step', async ({ page }) => {
    const { errors } = await openFile(page, PATH, checkoutSource());
    await select(page, ['a']);
    const text = field(page, 'Text');
    const box = inspector(page).locator('.studio-insp-label-field');
    await expect(text).toHaveValue('Checkout');
    await expect(box).not.toHaveClass(/is-draft/);

    await text.click();
    await text.press('End');
    await page.keyboard.type(' now');
    await expect(box).toHaveClass(/is-draft/);
    await expect(box.getByText('Not applied')).toBeVisible();
    await expect(text).toHaveAttribute('aria-describedby', /\S/);
    expect(await hasPending(page)).toBe(true);
    await expect(saveChip(page)).toHaveText('Unsaved changes');
    expect((await studioObject(page, 'a')).text).toBe('Checkout');

    await text.press('Escape');
    await expect(text).toHaveValue('Checkout');
    await expect(text).toBeFocused();
    await expect(box).not.toHaveClass(/is-draft/);
    expect(await hasPending(page)).toBe(false);
    expect(await page.evaluate(() => [...window.__studio.getState().selection])).toEqual(['a']);

    // Typing the value back to what is applied is not a draft either.
    await page.keyboard.type('!');
    await expect(box).toHaveClass(/is-draft/);
    await page.keyboard.press('Backspace');
    await expect(box).not.toHaveClass(/is-draft/);
    expect(await hasPending(page)).toBe(false);

    await text.press('End');
    await text.press('Shift+Enter');
    await page.keyboard.type('Step 2');
    await expect(text).toHaveValue('Checkout\nStep 2');
    expect((await studioObject(page, 'a')).text).toBe('Checkout');
    await text.press('Enter');
    await expect.poll(async () => (await studioObject(page, 'a')).text).toBe('Checkout\nStep 2');
    await expect(box).not.toHaveClass(/is-draft/);
    expect(await hasPending(page)).toBe(false);
    expect((await savedFile(page, PATH)).pages.p1.objects.a.text).toBe('Checkout\nStep 2');
    await undo(page);
    expect((await studioObject(page, 'a')).text).toBe('Checkout');
    expect(errors).toEqual([]);
  });

  test('leaving the Text field by pressing a style control applies both the text and that control', async ({ page }) => {
    const { errors } = await openFile(page, PATH, checkoutSource());
    await select(page, ['a']);
    const text = field(page, 'Text');
    const group = (name) => inspector(page).getByRole('group', { name, exact: true });
    const textOf = async () => (await studioObject(page, 'a')).text;
    // A person presses the centre of a control and holds it for a moment: the text is applied and the panel
    // would redraw before the release. Nothing may move or be replaced under the pointer in between.
    const press = async (control, applied) => {
      const box = await control.boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await expect.poll(textOf).toBe(applied);
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      expect(await control.boundingBox()).toEqual(box);
      await page.mouse.up();
    };
    const typeDraft = async (value) => {
      await text.click();
      await page.keyboard.press('Control+a');
      await page.keyboard.type(value);
      await expect(text).toHaveValue(value);
      await expect(text).toBeFocused();
    };

    await typeDraft('Pending');
    await press(group('Emphasis').getByRole('button', { name: 'Bold' }), 'Pending');
    await expect.poll(async () => (await studioObject(page, 'a')).style?.fontWeight).toBe('bold');
    await expect(group('Emphasis').getByRole('button', { name: 'Bold' })).toHaveAttribute('aria-pressed', 'true');

    await typeDraft('Pending green');
    await press(group('Fill').getByRole('button', { name: 'Light green' }), 'Pending green');
    await expect.poll(async () => (await studioObject(page, 'a')).style?.fill).toBe('#b2f2bb');

    await typeDraft('Pending font');
    await press(inspector(page).getByRole('button', { name: /^Font: / }), 'Pending font');
    await expect(page.getByRole('dialog', { name: 'Font' })).toBeVisible();
    await page.keyboard.press('Escape');
    expect(await hasPending(page)).toBe(false);
    await page.keyboard.press('Control+s');
    const saved = (await savedFile(page, PATH)).pages.p1.objects.a;
    expect(saved.text).toBe('Pending font');
    expect(saved.style).toMatchObject({ fontWeight: 'bold', fill: '#b2f2bb' });
    expect(errors).toEqual([]);
  });

  test('the length counter has its own line under the Text field and stays in view while typing', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openFile(page, PATH, checkoutSource());
    await select(page, ['a']);
    const text = field(page, 'Text');
    const counter = inspector(page).locator('.studio-insp-label-field .studio-insp-counter');
    await text.click();
    await text.fill(`${'Long label text '.repeat(257)}x`);
    await expect(text).toBeFocused();
    await expect(counter).toHaveText('4,113 / 4,096 · 17 over');
    await expect(counter.locator('svg')).toBeVisible();
    const layout = await page.evaluate(() => {
      const rect = (node) => node.getBoundingClientRect();
      const panel = rect(document.getElementById('studioInspector'));
      const field = document.querySelector('#studioInspector .studio-insp-label-field');
      const count = rect(field.querySelector('.studio-insp-counter'));
      const area = rect(field.querySelector('textarea'));
      return {
        inPanel: count.width > 0 && count.left >= panel.left && count.right <= panel.right && count.top >= panel.top && count.bottom <= panel.bottom,
        inViewport: count.left >= 0 && count.right <= window.innerWidth && count.bottom <= window.innerHeight,
        below: count.top >= area.bottom,
        fieldFits: rect(field).right <= panel.right,
      };
    });
    expect(layout).toEqual({ inPanel: true, inViewport: true, below: true, fieldFits: true });
  });

  test('a refused over-long draft stays in the field with a counter and comes back after the panel redraws', async ({ page }) => {
    await openFile(page, PATH, checkoutSource());
    await recordAnnouncements(page);
    await select(page, ['a']);
    const text = field(page, 'Text');
    const counter = inspector(page).locator('.studio-insp-label-field .studio-insp-counter');
    await expect(counter).toBeHidden();
    await expect(text).not.toHaveAttribute('maxlength', /./);

    await text.fill('x'.repeat(3950));
    await expect(counter).toBeVisible();
    await expect(counter).toHaveText('3,950 / 4,096');
    await expect(text).not.toHaveAttribute('aria-invalid', 'true');

    await text.fill('x'.repeat(4100));
    await expect(counter).toHaveText('4,100 / 4,096 · 4 over');
    await expect(text).toHaveAttribute('aria-invalid', 'true');
    await expect.poll(() => announcements(page)).toContain('The text is 4 characters over the 4,096 limit. Shorten it to apply it.');

    await text.blur();
    await expect(page.locator('.toast[data-tone="warning"]').last()).toHaveText('Text can be up to 4,096 characters; this is 4 over. The edit was not applied.');
    await expect(text).toHaveValue('x'.repeat(4100));
    expect(await hasPending(page)).toBe(true);
    expect((await studioObject(page, 'a')).text).toBe('Checkout');

    await select(page, ['b']);
    await expect(field(page, 'Text')).not.toHaveValue('x'.repeat(4100));
    await select(page, ['a']);
    await expect(field(page, 'Text')).toHaveValue('x'.repeat(4100));
    await expect(inspector(page).locator('.studio-insp-label-field')).toHaveClass(/is-draft/);

    await field(page, 'Text').fill('Short again');
    await expect(counter).toBeHidden();
    await field(page, 'Text').press('Enter');
    await expect.poll(async () => (await studioObject(page, 'a')).text).toBe('Short again');
    expect(await hasPending(page)).toBe(false);
  });

  test('number and hex fields hold a draft until Enter, Ctrl+S or Escape', async ({ page }) => {
    await openFile(page, PATH, checkoutSource());
    await select(page, ['a']);
    const x = field(page, 'X position');
    await x.fill('40');
    await expect(inspector(page).locator('.studio-insp-number', { has: named(page, 'X position') })).toHaveClass(/is-draft/);
    expect(await hasPending(page)).toBe(true);
    await expect(saveChip(page)).toHaveText('Unsaved changes');
    await x.press('Control+s');
    await expect.poll(async () => (await studioObject(page, 'a')).box[0]).toBe(40);
    await expect(saveChip(page)).toHaveText('Saved');
    expect(await hasPending(page)).toBe(false);
    await expect(inspector(page).locator('.studio-insp-number', { has: named(page, 'X position') })).not.toHaveClass(/is-draft/);

    const hex = field(page, 'Fill: hex colour');
    await hex.fill('ff0000');
    await expect(inspector(page).locator('.studio-insp-hex-wrap', { has: named(page, 'Fill: hex colour') })).toHaveClass(/is-draft/);
    expect(await hasPending(page)).toBe(true);
    await hex.press('Escape');
    expect(await hasPending(page)).toBe(false);
    await expect(inspector(page).locator('.studio-insp-hex-wrap', { has: named(page, 'Fill: hex colour') })).not.toHaveClass(/is-draft/);
    expect((await studioObject(page, 'a')).style?.fill).not.toBe('#ff0000');
    await hex.fill('ff0000');
    await hex.press('Enter');
    await expect.poll(async () => (await studioObject(page, 'a')).style?.fill).toBe('#ff0000');
    expect(await hasPending(page)).toBe(false);
  });

  test('with nothing left to apply, Ctrl+Z and Ctrl+Shift+Z in a field step the document; with a draft they edit the typing', async ({ page }) => {
    const { errors } = await openFile(page, PATH, checkoutSource());
    await select(page, ['a']);
    const text = field(page, 'Text');
    const box = inspector(page).locator('.studio-insp-label-field');
    const textOf = async () => (await studioObject(page, 'a')).text;
    await text.click();
    await text.press('End');
    await page.keyboard.type('A');
    await page.keyboard.press('Control+s');
    expect((await savedFile(page, PATH)).pages.p1.objects.a.text).toBe('CheckoutA');
    await expect(text).toBeFocused();
    expect(await hasPending(page)).toBe(false);

    await page.keyboard.press('Control+z');
    await expect.poll(textOf).toBe('Checkout');
    await expect(text).toHaveValue('Checkout');
    await expect(text).toBeFocused();
    await page.keyboard.press('Control+Shift+z');
    await expect.poll(textOf).toBe('CheckoutA');
    await expect(text).toHaveValue('CheckoutA');
    await expect(text).toBeFocused();

    // Typed text is a draft: Ctrl+Z takes back the typing and leaves the document alone.
    await text.press('End');
    await page.keyboard.type('B');
    await expect(box).toHaveClass(/is-draft/);
    await page.keyboard.press('Control+z');
    await expect(text).toHaveValue('CheckoutA');
    await expect(box).not.toHaveClass(/is-draft/);
    expect(await textOf()).toBe('CheckoutA');
    expect(await hasPending(page)).toBe(false);

    // Number fields follow the same rule.
    const x = field(page, 'X position');
    const before = (await studioObject(page, 'a')).box[0];
    await x.click();
    await x.fill(String(before + 25));
    await x.press('Enter');
    await expect.poll(async () => (await studioObject(page, 'a')).box[0]).toBe(before + 25);
    await expect(x).toBeFocused();
    await page.keyboard.press('Control+z');
    await expect.poll(async () => (await studioObject(page, 'a')).box[0]).toBe(before);
    await expect(x).toHaveValue(String(before));
    await page.keyboard.press('Control+y');
    await expect.poll(async () => (await studioObject(page, 'a')).box[0]).toBe(before + 25);

    // A rename with nothing typed yet ends and hands Ctrl+Z to the document too.
    const renameInput = page.locator('#studioPages input');
    await page.locator('#studioPages').getByRole('tab', { selected: true }).press('F2');
    await expect(renameInput).toBeFocused();
    await page.keyboard.press('Control+z');
    await expect.poll(async () => (await studioObject(page, 'a')).box[0]).toBe(before);
    await expect(renameInput).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('page and layer names refuse more than 120 characters and Ctrl+S applies a name being typed', async ({ page }) => {
    await openFile(page, PATH, checkoutSource());
    await recordAnnouncements(page);
    await select(page, []);
    const name = field(page, 'Page name');
    await expect(name).toHaveAttribute('maxlength', '120');
    const original = await name.inputValue();
    await name.fill('n'.repeat(130));
    await expect(name).toHaveValue(original);
    await expect.poll(() => announcements(page)).toContain('Names can be up to 120 characters.');
    const pageNote = inspector(page).getByText('Names can be up to 120 characters.');
    await expect(pageNote).toBeVisible();
    await expect(name).toHaveAttribute('aria-describedby', new RegExp(await pageNote.getAttribute('id')));

    await name.fill('Checkout flow');
    await expect(pageNote).toBeHidden();
    expect(await hasPending(page)).toBe(true);
    await name.press('Control+s');
    await expect.poll(async () => (await savedFile(page, PATH)).pages.p1.name).toBe('Checkout flow');
    expect(await hasPending(page)).toBe(false);

    // The page tab rename passes Ctrl+S through too.
    await page.locator('#studioPages').getByRole('tab', { name: /Checkout flow/ }).dblclick();
    const tabName = page.locator('#studioPages').getByRole('textbox', { name: 'Rename page Checkout flow' });
    await expect(tabName).toHaveAttribute('maxlength', '120');
    await tabName.fill('p'.repeat(121));
    await expect(tabName).toHaveValue('Checkout flow');
    const tabNote = page.locator('#studioPages').getByText('Names can be up to 120 characters.');
    await expect(tabNote).toBeVisible();
    await tabName.fill('Summary');
    await expect(tabNote).toBeHidden();
    expect(await hasPending(page)).toBe(true);
    await tabName.press('Control+s');
    await expect.poll(async () => (await savedFile(page, PATH)).pages.p1.name).toBe('Summary');
    expect(await hasPending(page)).toBe(false);
    await expect(page.locator('#studioPages').getByRole('tab', { name: /Summary/ })).toBeVisible();

    await inspectorTab(page, 'Layers');
    await inspector(page).getByRole('button', { name: 'Add layer' }).click();
    const layerName = inspector(page).getByRole('textbox', { name: /^Rename layer / });
    await expect(layerName).toHaveAttribute('maxlength', '120');
    await layerName.fill('l'.repeat(121));
    await expect(layerName).not.toHaveValue('l'.repeat(121));
    const layerNote = inspector(page).getByText('Names can be up to 120 characters.');
    await expect(layerNote).toBeVisible();
    await layerName.fill('Notes');
    await expect(layerNote).toBeHidden();
    expect(await hasPending(page)).toBe(true);
    await layerName.press('Control+s');
    await expect.poll(async () => pageLayers((await savedFile(page, PATH)).pages.p1).map((layer) => layer.name)).toContain('Notes');
    expect(await hasPending(page)).toBe(false);
  });

  test('Fit to text sizes the selected shape to its text in one step', async ({ page }) => {
    await openFile(page, PATH, checkoutSource());
    const sentence = 'Customer authorisation and payment method validation required before dispatch';
    expect(await page.evaluate((value) => window.__studio.setText('a', value), sentence)).toMatchObject({ ok: true });
    const grown = (await studioObject(page, 'a')).box;
    expect(grown[3]).toBeGreaterThan(60);
    expect(await page.evaluate(() => window.__studio.setText('a', 'Pay'))).toMatchObject({ ok: true });
    await select(page, ['a']);
    const fit = inspector(page).getByRole('button', { name: 'Fit to text' });
    await expect(fit).toBeVisible();
    await fit.click();
    await expect.poll(async () => (await studioObject(page, 'a')).box).toEqual([0, 0, 140, 60]);
    await undo(page);
    expect((await studioObject(page, 'a')).box).toEqual(grown);

    await select(page, ['a', 'b']);
    await expect(inspector(page).getByRole('button', { name: 'Fit to text' })).toBeVisible();
  });
});
