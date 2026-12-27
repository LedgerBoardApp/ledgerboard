import { expect, test } from '@playwright/test';

import { writeDiagram } from '../../../src/webview/diagram-codec.mjs';
import { HOME_VIEW, VIEWPORT, canUndo, focusCanvas, openCanvas, selection, setView, simpleDiagram, studioObject } from './studio-canvas-fixture.mjs';
import { containerDiagram, inspectorTab, largeDrawing, openStudio as openPanelStudio, showArrange } from './studio-panels-fixture.mjs';
import { chooseFromMenu, openSeeded, openStudio, treeSource } from './studio-persistence-helpers.mjs';

test.use({ viewport: VIEWPORT });

const panel = page => page.getByRole('region', { name: 'Auto layout' });
const status = page => page.getByTestId('studio-layout-status');
const apply = page => page.getByRole('button', { name: 'Apply', exact: true });
const cancel = page => page.getByRole('button', { name: 'Cancel', exact: true });
const boxes = page => page.evaluate(() => {
  const state = window.__studio.getState();
  return Object.fromEntries(Object.entries(state.page.objects).filter(([, object]) => object.box).map(([id, object]) => [id, object.box]));
});

test('the Arrange, context and command surfaces open a keyboard-accessible preview without autosaving', async ({ page }) => {
  const document = simpleDiagram();
  const errors = await openCanvas(page, { doc: document, view: HOME_VIEW, selection: ['a', 'b'] });
  await inspectorTab(page, 'Format');
  await showArrange(page);
  const button = page.locator('[data-control="arrange:layout"]');
  await expect(button).toBeVisible();
  const opener = await button.elementHandle();
  await button.focus();
  await page.keyboard.press('Enter');
  await expect(panel(page)).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Layout' })).toBeFocused();
  for (const name of ['Layout', 'Direction', 'Spacing']) await expect(page.getByRole('combobox', { name })).toHaveCSS('appearance', 'auto');
  await expect(status(page)).toContainText('2 shapes move');
  expect(await canUndo(page)).toBe(false);
  expect((await studioObject(page, 'a')).box).toEqual(document.pages.p1.objects.a.box);
  const preview = await page.evaluate(() => window.__studio.getState().preview.objects.a.box);
  expect(preview).not.toEqual(document.pages.p1.objects.a.box);
  expect(await page.evaluate(() => window.__studio.getState().preview.objects.ab.from)).toEqual(['a', 'auto']);
  await expect.poll(() => page.locator('#studioScene [data-object-id="a"] rect').first().getAttribute('x')).toBe(String(preview[0]));
  await page.evaluate(() => window.__studio.setSettings({ grid: false }));
  await expect.poll(() => opener.evaluate(node => node.isConnected)).toBe(false);
  await cancel(page).focus();
  await page.keyboard.press('Enter');
  await expect(panel(page)).toBeHidden();
  await expect(button).toBeFocused();
  expect(await canUndo(page)).toBe(false);
  expect(await page.evaluate(() => window.__studio.getState().preview)).toBeNull();
  expect((await studioObject(page, 'a')).box).toEqual(document.pages.p1.objects.a.box);

  await focusCanvas(page);
  await page.keyboard.press('Shift+F10');
  await page.getByRole('menuitem', { name: 'Auto layout…' }).click();
  await expect(panel(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(panel(page)).toBeHidden();
  await focusCanvas(page);
  await page.keyboard.press('Control+Alt+l');
  await expect(panel(page)).toBeVisible();
  await page.keyboard.press('Escape');
  expect(errors).toEqual([]);
});

test('Auto layout fields show their full words and native arrows at every width', async ({ page }) => {
  await openCanvas(page, { doc: simpleDiagram(), view: HOME_VIEW, selection: ['a', 'b'] });
  await focusCanvas(page);
  await page.keyboard.press('Control+Alt+l');
  await expect(panel(page)).toBeVisible();
  for (const width of [1440, 600, 320]) {
    await page.setViewportSize({ width, height: 900 });
    for (const [name, value] of [['Layout', 'layered'], ['Direction', 'down'], ['Spacing', 'normal']]) {
      const field = page.getByRole('combobox', { name, exact: true });
      await expect(field).toHaveValue(value);
      await expect(field).toHaveCSS('appearance', 'auto');
      const room = await field.evaluate((select) => {
        const style = getComputedStyle(select);
        const canvas = document.createElement('canvas');
        const context = canvas.getContext('2d');
        context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
        const text = select.selectedOptions[0].textContent;
        return select.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
          - context.measureText(text).width;
      });
      expect(room, `${name} at ${width}px has room for the native arrow`).toBeGreaterThanOrEqual(16);
    }
  }
});

test('changing options redraws the preview; Apply is one undo transaction and Escape leaves bytes untouched', async ({ page }) => {
  const document = simpleDiagram();
  const before = writeDiagram(document);
  await openPanelStudio(page, { doc: document });
  await page.waitForFunction(() => Boolean(window.__studio?.canvas));
  await focusCanvas(page);
  await focusCanvas(page);
  await page.keyboard.press('Control+Alt+l');
  await expect(panel(page)).toBeVisible();
  await expect(status(page)).toContainText('2 shapes move');
  await page.getByRole('combobox', { name: 'Layout' }).selectOption('grid');
  await expect(page.getByRole('combobox', { name: 'Direction' })).toBeDisabled();
  await page.getByRole('combobox', { name: 'Spacing' }).selectOption('spacious');
  await page.getByRole('checkbox', { name: 'Redraw the lines' }).uncheck();
  await page.getByRole('checkbox', { name: 'Leave unconnected shapes where they are' }).check();
  const preview = await boxes(page);
  expect(preview).toEqual(Object.fromEntries(Object.entries(document.pages.p1.objects).filter(([, object]) => object.box).map(([id, object]) => [id, object.box])));
  await expect.poll(() => page.evaluate(() => window.__studio.getState().preview?.objects.ab.from ?? null)).toEqual(['a', 'east']);
  await expect.poll(() => page.evaluate(() => window.__studio.getState().preview?.objects.c.box ?? null)).toEqual(document.pages.p1.objects.c.box);
  await apply(page).focus();
  await page.keyboard.press('Enter');
  await expect(panel(page)).toBeHidden();
  await expect.poll(() => canUndo(page)).toBe(true);
  expect(await boxes(page)).not.toEqual(preview);
  expect(await selection(page)).toEqual([]);
  await focusCanvas(page);
  await page.keyboard.press('Control+z');
  await expect.poll(() => canUndo(page)).toBe(false);
  expect(await page.evaluate(() => window.LedgerBoardDiagram.writeDiagram(window.__studio.getState().document))).toBe(before);
  await page.keyboard.press('Control+Shift+z');
  await expect.poll(() => canUndo(page)).toBe(true);
  await page.keyboard.press('Control+z');

  await page.keyboard.press('Control+Alt+l');
  await expect(panel(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(panel(page)).toBeHidden();
  expect(await page.evaluate(() => window.LedgerBoardDiagram.writeDiagram(window.__studio.getState().document))).toBe(before);
});

test('a real file never autosaves a preview or cancel, and the top-bar command opens it', async ({ page }) => {
  await openStudio(page);
  const document = simpleDiagram();
  document.title = 'Layout';
  const before = writeDiagram(document);
  await openSeeded(page, 'Layout.ledgerdraw', before);
  await page.evaluate(() => { window.__studio = window.LedgerBoardStudio.store; });
  await expect.poll(() => treeSource(page, 'Layout.ledgerdraw')).toBe(before);
  await chooseFromMenu(page, 'topbar-more', 'Auto layout…');
  await expect(panel(page)).toBeVisible();
  await expect(status(page)).toContainText('2 shapes move');
  expect(await treeSource(page, 'Layout.ledgerdraw')).toBe(before);
  await cancel(page).click();
  await expect(panel(page)).toBeHidden();
  expect(await treeSource(page, 'Layout.ledgerdraw')).toBe(before);
  await chooseFromMenu(page, 'topbar-more', 'Auto layout…');
  await expect(status(page)).toContainText('2 shapes move');
  await apply(page).click();
  await expect.poll(async () => (await treeSource(page, 'Layout.ledgerdraw')) !== before).toBe(true);
  await page.keyboard.press('Control+z');
  await expect.poll(() => treeSource(page, 'Layout.ledgerdraw')).toBe(before);
});

test('the large preview announces work and can be cancelled without committing', async ({ page }) => {
  const document = largeDrawing(1000);
  await openPanelStudio(page, { doc: document });
  await page.waitForFunction(() => Boolean(window.__studio?.canvas));
  const immediate = await page.evaluate(() => {
    const canvas = document.getElementById('studioCanvas');
    canvas.dispatchEvent(new KeyboardEvent('keydown', { key: 'l', code: 'KeyL', ctrlKey: true, altKey: true, bubbles: true, cancelable: true }));
    const status = document.querySelector('[data-testid="studio-layout-status"]')?.textContent;
    document.querySelector('[data-testid="studio-layout-cancel"]')?.click();
    return status;
  });
  expect(immediate).toBe('Laying out…');
  await expect(panel(page)).toBeHidden();
  expect(await canUndo(page)).toBe(false);
  expect((await studioObject(page, 'n999')).box).toEqual(document.pages.p1.objects.n999.box);
});

test('a locked selection explains why Apply is unavailable and never adds an undo step', async ({ page }) => {
  const document = simpleDiagram();
  document.pages.p1.objects.a.locked = true;
  document.pages.p1.objects.b.locked = true;
  await openCanvas(page, { doc: document, view: HOME_VIEW, selection: ['a', 'b'] });
  await focusCanvas(page);
  await page.keyboard.press('Control+Alt+l');
  await expect(status(page)).toContainText('unlock');
  await expect(apply(page)).toBeDisabled();
  expect(await canUndo(page)).toBe(false);
  await page.keyboard.press('Escape');
  await expect(panel(page)).toBeHidden();
  expect(await canUndo(page)).toBe(false);
});

test('an empty, hidden-frame or locked-frame container reports its own reason in the review panel', async ({ page }) => {
  const empty = containerDiagram();
  empty.pages.p1.objects.outer.members = ['frame'];
  await openCanvas(page, { doc: empty, view: HOME_VIEW, selection: ['outer'] });
  await focusCanvas(page);
  await page.keyboard.press('Control+Alt+l');
  await expect(status(page)).toContainText('No shapes can be laid out');
  await expect(apply(page)).toBeDisabled();
  expect(await canUndo(page)).toBe(false);
  await page.keyboard.press('Escape');

  const hidden = containerDiagram();
  hidden.pages.p1.extensions = { 'app.ledgerboard.layers': [{ id: 'base', name: 'Base' }, { id: 'secret', name: 'Secret', hidden: true }] };
  hidden.pages.p1.objects.frame.extensions = { 'app.ledgerboard.layers': 'secret' };
  await openPanelStudio(page, { doc: hidden, selection: ['outer'] });
  await page.waitForFunction(() => Boolean(window.__studio?.canvas));
  await focusCanvas(page);
  await page.keyboard.press('Control+Alt+l');
  await expect(status(page)).toContainText('show their hidden layer');
  await expect(apply(page)).toBeDisabled();
  expect(await canUndo(page)).toBe(false);
  await page.keyboard.press('Escape');

  const locked = containerDiagram();
  locked.pages.p1.objects.frame.locked = true;
  await openCanvas(page, { doc: locked, view: HOME_VIEW, selection: ['outer'] });
  await focusCanvas(page);
  await page.keyboard.press('Control+Alt+l');
  await expect(status(page)).toContainText('unlock');
  await expect(apply(page)).toBeDisabled();
  expect(await canUndo(page)).toBe(false);
});

test('the 1,999-object preview paints visible proposals and remains cancellable after calculation', async ({ page }) => {
  const document = largeDrawing(1000);
  await openPanelStudio(page, { doc: document });
  await page.waitForFunction(() => Boolean(window.__studio?.canvas));
  await setView(page, HOME_VIEW);
  await focusCanvas(page);
  await page.keyboard.press('Control+Alt+l');
  await expect(status(page)).toContainText('999 shapes move');
  await expect.poll(() => page.evaluate(() => window.__studio.getState().preview?.objects.n999.box[1])).toBe(99900);
  await expect(page.locator('#studioScene [data-object-id="n0"]')).toBeVisible();
  await expect(page.locator('#studioScene [data-object-id="n1"]')).toBeVisible();
  expect(await canUndo(page)).toBe(false);
  await page.keyboard.press('Escape');
  await expect(panel(page)).toBeHidden();
  expect(await canUndo(page)).toBe(false);
  expect((await studioObject(page, 'n999')).box).toEqual(document.pages.p1.objects.n999.box);
});
