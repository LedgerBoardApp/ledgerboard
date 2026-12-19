import { expect, test } from '@playwright/test';

import { focusCanvas, textInput } from './studio-canvas-fixture.mjs';
import {
  checkoutSource, emptyDiagram, inspectorTab, openFile, openStudio, reopenFile, savedFile, simpleDiagram, studioState,
} from './studio-panels-fixture.mjs';
import { exports } from './studio-persistence-helpers.mjs';

const pages = (page) => page.locator('#studioPages');
const tablist = (page) => pages(page).getByRole('tablist', { name: 'Pages' });
const tab = (page, name) => tablist(page).getByRole('tab', { name, exact: true });
const pageNames = (page) => studioState(page, (state) => state.document.pageOrder.map((id) => state.document.pages[id].name));
const currentPage = (page) => studioState(page, (state) => state.document.pages[state.pageId].name);

/** `simpleDiagram` plus two empty pages, "Two" and "Three". */
function threePages() {
  const doc = simpleDiagram();
  doc.pages.p2 = { name: 'Two', objects: {}, order: [] };
  doc.pages.p3 = { name: 'Three', objects: {}, order: [] };
  doc.pageOrder.push('p2', 'p3');
  return doc;
}

test.describe('Studio page tabs', () => {
  test('shows the pages as tabs, adds a page and switches between them', async ({ page }) => {
    const errors = await openStudio(page, { doc: simpleDiagram() });
    await expect(pages(page)).toBeVisible();
    await expect(tablist(page).getByRole('tab')).toHaveCount(1);
    await expect(tab(page, 'Page 1')).toHaveAttribute('aria-selected', 'true');
    await expect(tab(page, 'Page 1')).toHaveAttribute('aria-controls', 'studioCanvasHost');

    await pages(page).getByRole('button', { name: 'Add page' }).click();
    await expect.poll(() => pageNames(page)).toEqual(['Page 1', 'Page 2']);
    await expect.poll(() => currentPage(page)).toBe('Page 2');
    await expect(tab(page, 'Page 2')).toHaveAttribute('aria-selected', 'true');
    await expect(tab(page, 'Page 2')).toBeFocused();
    await expect(tab(page, 'Page 1')).toHaveAttribute('aria-selected', 'false');

    await tab(page, 'Page 1').click();
    await expect.poll(() => currentPage(page)).toBe('Page 1');
    await expect(tab(page, 'Page 1')).toHaveAttribute('aria-selected', 'true');
    await page.evaluate(() => window.__studio.switchPage('p2'));
    await expect(tab(page, 'Page 2')).toHaveAttribute('aria-selected', 'true');
    expect(errors).toEqual([]);
  });

  test('moves focus with the arrow keys and activates with Enter', async ({ page }) => {
    await openStudio(page, { doc: threePages() });
    await tab(page, 'Page 1').focus();
    await expect(tablist(page).locator('[role="tab"][tabindex="0"]')).toHaveCount(1);
    await page.keyboard.press('ArrowRight');
    await expect(tab(page, 'Two')).toBeFocused();
    await expect(tab(page, 'Two')).toHaveAttribute('tabindex', '0');
    await expect.poll(() => currentPage(page)).toBe('Page 1');
    await page.keyboard.press('End');
    await expect(tab(page, 'Three')).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(tab(page, 'Page 1')).toBeFocused();
    await page.keyboard.press('ArrowLeft');
    await expect(tab(page, 'Three')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect.poll(() => currentPage(page)).toBe('Three');
    await page.keyboard.press('Home');
    await page.keyboard.press(' ');
    await expect.poll(() => currentPage(page)).toBe('Page 1');
  });

  test('renames a page inline with double-click and F2, and Escape cancels', async ({ page }) => {
    await openStudio(page, { doc: threePages() });
    await tab(page, 'Two').dblclick();
    const input = pages(page).getByRole('textbox', { name: 'Rename page Two' });
    await expect(input).toBeFocused();
    await input.fill('Flows');
    await input.press('Enter');
    await expect.poll(() => pageNames(page)).toEqual(['Page 1', 'Flows', 'Three']);
    await expect(tab(page, 'Flows')).toBeFocused();

    await page.keyboard.press('F2');
    await pages(page).getByRole('textbox', { name: 'Rename page Flows' }).fill('Ignored');
    await page.keyboard.press('Escape');
    await expect(tab(page, 'Flows')).toBeFocused();
    await expect.poll(() => pageNames(page)).toEqual(['Page 1', 'Flows', 'Three']);

    await page.keyboard.press('F2');
    await pages(page).getByRole('textbox', { name: 'Rename page Flows' }).fill('  ');
    await page.keyboard.press('Enter');
    await expect.poll(() => pageNames(page)).toEqual(['Page 1', 'Flows', 'Three']);

    await page.keyboard.press('F2');
    await pages(page).getByRole('textbox', { name: 'Rename page Flows' }).fill('Sequence');
    await expect.poll(() => currentPage(page)).toBe('Flows');
    // Clicking another tab applies the name and also switches to the tab that was clicked.
    await tab(page, 'Page 1').click();
    await expect.poll(() => pageNames(page)).toEqual(['Page 1', 'Sequence', 'Three']);
    await expect.poll(() => currentPage(page)).toBe('Page 1');
    await expect(tab(page, 'Page 1')).toHaveAttribute('aria-selected', 'true');
    await page.evaluate(() => window.__studio.undo());
    await expect.poll(() => pageNames(page)).toEqual(['Page 1', 'Flows', 'Three']);
  });

  test('reorders with Alt+Arrow and the context menu, and duplicates a page', async ({ page }) => {
    await openStudio(page, { doc: threePages() });
    await tab(page, 'Page 1').focus();
    await page.keyboard.press('Alt+ArrowRight');
    await expect.poll(() => pageNames(page)).toEqual(['Two', 'Page 1', 'Three']);
    await expect(tab(page, 'Page 1')).toBeFocused();
    await page.keyboard.press('Alt+ArrowLeft');
    await page.keyboard.press('Alt+ArrowLeft');
    await expect.poll(() => pageNames(page)).toEqual(['Page 1', 'Two', 'Three']);

    await tab(page, 'Three').click({ button: 'right' });
    const menu = page.getByRole('menu', { name: 'Page Three actions' });
    await expect(menu).toBeVisible();
    await expect.poll(() => currentPage(page)).toBe('Three');
    await expect(menu.getByRole('menuitem', { name: 'Move right' })).toBeDisabled();
    await menu.getByRole('menuitem', { name: 'Move left' }).click();
    await expect.poll(() => pageNames(page)).toEqual(['Page 1', 'Three', 'Two']);

    await tab(page, 'Page 1').focus();
    await page.keyboard.press('Shift+F10');
    const first = page.getByRole('menu', { name: 'Page Page 1 actions' });
    await expect(first.getByRole('menuitem', { name: 'Move left' })).toBeDisabled();
    await first.getByRole('menuitem', { name: 'Duplicate' }).click();
    await expect.poll(() => studioState(page, (state) => state.document.pageOrder.length)).toBe(4);
    await expect.poll(() => studioState(page, (state) => Object.keys(state.document.pages[state.pageId].objects).sort()))
      .toEqual(['a', 'ab', 'b', 'c']);
    await expect(tablist(page).getByRole('tab', { selected: true })).toBeFocused();
    await expect(tablist(page).getByRole('tab').nth(1)).toHaveAttribute('aria-selected', 'true');
  });

  test('confirms before deleting a page with content and never deletes the last page', async ({ page }) => {
    await openStudio(page, { doc: threePages() });
    await tab(page, 'Two').focus();
    await page.keyboard.press('Delete');
    await expect.poll(() => pageNames(page)).toEqual(['Page 1', 'Three']);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(tablist(page).getByRole('tab', { selected: true })).toBeFocused();

    await tab(page, 'Page 1').focus();
    await page.keyboard.press('Delete');
    const dialog = page.getByRole('dialog', { name: 'Delete “Page 1”?' });
    await expect(dialog).toContainText('This page has 4 objects.');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
    await expect(tab(page, 'Page 1')).toBeFocused();
    await expect.poll(() => pageNames(page)).toEqual(['Page 1', 'Three']);

    await page.keyboard.press('Delete');
    await page.getByRole('dialog', { name: 'Delete “Page 1”?' }).getByRole('button', { name: 'Delete page' }).click();
    await expect.poll(() => pageNames(page)).toEqual(['Three']);
    await expect(tab(page, 'Three')).toHaveAttribute('aria-selected', 'true');

    await tab(page, 'Three').click({ button: 'right' });
    await expect(page.getByRole('menu', { name: 'Page Three actions' }).getByRole('menuitem', { name: 'Delete' })).toBeDisabled();
    await page.keyboard.press('Escape');
    await tab(page, 'Three').focus();
    await page.keyboard.press('Delete');
    await expect.poll(() => pageNames(page)).toEqual(['Three']);
    await page.evaluate(() => window.__studio.undo());
    await expect.poll(() => pageNames(page)).toEqual(['Page 1', 'Three']);
  });

  test('scrolls when there are many pages and stops adding at the limit', async ({ page }) => {
    await openStudio(page, { doc: emptyDiagram(31) });
    const right = pages(page).getByRole('button', { name: 'Scroll pages right' });
    await expect(right).toBeVisible();
    await expect(pages(page).getByRole('button', { name: 'Scroll pages left' })).toBeDisabled();
    const add = pages(page).getByRole('button', { name: 'Add page' });
    await add.click();
    await expect(tablist(page).getByRole('tab')).toHaveCount(32);
    await expect(tab(page, 'Page 32')).toBeInViewport();
    await expect(add).toBeDisabled();
    await expect(add).toHaveAttribute('title', 'A diagram can have at most 32 pages');
    await expect(pages(page).getByRole('button', { name: 'Scroll pages left' })).toBeEnabled();
  });

  test('blocks page edits for a read-only diagram', async ({ page }) => {
    await openStudio(page, { doc: threePages(), readOnly: true });
    await expect(pages(page).getByRole('button', { name: 'Add page' })).toBeDisabled();
    await tab(page, 'Two').click();
    await expect.poll(() => currentPage(page)).toBe('Two');
    await page.keyboard.press('F2');
    await expect(pages(page).getByRole('textbox')).toHaveCount(0);
    await tab(page, 'Two').click({ button: 'right' });
    const menu = page.getByRole('menu', { name: 'Page Two actions' });
    for (const name of ['Rename', 'Duplicate', 'Move left', 'Move right', 'Delete']) {
      await expect(menu.getByRole('menuitem', { name })).toBeDisabled();
    }
  });

  test('manages pages with the keyboard and saves and exports their current order', async ({ page }) => {
    const path = 'Checkout.ledgerdraw';
    const { entry, errors } = await openFile(page, path, checkoutSource());
    const outlineNames = async () => {
      await inspectorTab(page, 'Outline');
      return page.locator('#studioInspector').getByRole('option')
        .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('aria-label')));
    };
    await expect(tab(page, 'Overview')).toHaveAttribute('aria-selected', 'true');

    await pages(page).getByRole('button', { name: 'Add page' }).press('Enter');
    await expect(tab(page, 'Page 2')).toBeFocused();
    await page.keyboard.press('F2');
    const rename = pages(page).getByRole('textbox', { name: 'Rename page Page 2' });
    await expect(rename).toBeFocused();
    await rename.fill('Sketch');
    await rename.press('Enter');
    await expect(tab(page, 'Sketch')).toBeFocused();
    await expect.poll(() => currentPage(page)).toBe('Sketch');
    await page.keyboard.press('Delete');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect.poll(() => pageNames(page)).toEqual(['Overview']);
    await expect(tab(page, 'Overview')).toBeFocused();
    await expect.poll(outlineNames).toHaveLength(3);

    await pages(page).getByRole('button', { name: 'Add page' }).press('Enter');
    await expect(tab(page, 'Page 2')).toBeFocused();
    await page.keyboard.press('F2');
    await pages(page).getByRole('textbox', { name: 'Rename page Page 2' }).fill('Service map');
    await page.keyboard.press('Enter');
    await page.locator('#studioTabShapes').click();
    await page.locator('#studioLibraryPanel').getByRole('button', { name: /^Rectangle\b/ }).first().press('Enter');
    await expect.poll(() => studioState(page, (state) => state.selection.length)).toBe(1);
    await focusCanvas(page);
    await page.keyboard.press('Enter');
    await expect(textInput(page)).toBeFocused();
    await page.keyboard.type('API service');
    await page.keyboard.press('Enter');
    await expect.poll(() => studioState(page, (state) => Object.values(state.page.objects).map((object) => object.text)))
      .toEqual(['API service']);

    await tab(page, 'Service map').focus();
    await page.keyboard.press('Alt+ArrowLeft');
    await expect.poll(() => pageNames(page)).toEqual(['Service map', 'Overview']);
    await expect(tablist(page).getByRole('tab')).toHaveText(['Service map', 'Overview']);
    await expect(tab(page, 'Service map')).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Enter');
    await expect.poll(() => currentPage(page)).toBe('Overview');
    await expect.poll(() => outlineNames().then((names) => names.at(-1))).toBe('Arrow send, from Checkout to Mail');

    const share = page.getByTestId('topbar-share');
    await share.press('Enter');
    await page.getByRole('menuitem', { name: 'SVG — this page' }).press('Enter');
    await expect.poll(() => exports(page).then((list) => list.length)).toBe(1);
    await share.press('Enter');
    await page.getByRole('menuitem', { name: 'SVG — all pages' }).press('Enter');
    await expect.poll(() => exports(page).then((list) => list.length)).toBe(2);
    const [current, all] = await exports(page);
    expect(current).toMatchObject({ name: 'Checkout - Overview.svg', format: 'svg' });
    expect(current.source).toContain('>Mail</tspan>');
    expect(current.source).not.toContain('API service');
    expect(all).toMatchObject({ name: 'Checkout - all pages.svg', format: 'svg' });
    expect(all.source).toContain('API service');
    expect(all.source.indexOf('Service map')).toBeGreaterThan(-1);
    expect(all.source.indexOf('Service map')).toBeLessThan(all.source.indexOf('Overview'));

    const saved = await savedFile(page, path);
    expect(saved.pageOrder).toHaveLength(2);
    expect(saved.pageOrder[1]).toBe('p1');
    expect(saved.pages[saved.pageOrder[0]].name).toBe('Service map');
    expect(Object.values(saved.pages[saved.pageOrder[0]].objects).map((object) => object.text)).toEqual(['API service']);

    await reopenFile(page, entry);
    await expect(tablist(page).getByRole('tab')).toHaveText(['Service map', 'Overview']);
    await tab(page, 'Overview').click();
    await expect.poll(() => currentPage(page)).toBe('Overview');
    await expect.poll(outlineNames).toEqual([
      'Rectangle Checkout, connected to Mail (send)',
      'Rectangle Mail, connected from Checkout (send)',
      'Arrow send, from Checkout to Mail',
    ]);
    expect(errors).toEqual([]);
  });
});
