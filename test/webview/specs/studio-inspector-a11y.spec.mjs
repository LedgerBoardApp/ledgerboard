import { expect, test } from '@playwright/test';

import { inspectorTab, openInspector as openStudio, showArrange, simpleDiagram } from './studio-panels-fixture.mjs';

const PANELS = ['#studioLibraryPanel', '#studioInspector', '#studioPages'];

/**
 * Audits the visible controls and text in the shape library, the inspector and the page tabs:
 * controls without an accessible name, targets smaller than 24 × 24 px, and text whose contrast
 * against its effective background is below WCAG AA (4.5:1, or 3:1 for large text).
 */
function audit(page) {
  return page.evaluate((selectors) => {
    const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    const parse = (value) => {
      const rgb = /rgba?\(([^)]+)\)/.exec(value);
      if (rgb) {
        const [r, g, b, a = 1] = rgb[1].split(/[\s,/]+/).filter(Boolean).map(Number);
        return { r, g, b, a };
      }
      const srgb = /color\(srgb ([^)]+)\)/.exec(value);
      if (srgb) {
        const [r, g, b, a = 1] = srgb[1].split(/[\s/]+/).filter(Boolean).map(Number);
        return { r: r * 255, g: g * 255, b: b * 255, a };
      }
      if (!window.CSS.supports('color', value)) return null;
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = 'transparent';
      context.fillStyle = value;
      context.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
      return { r, g, b, a: a / 255 };
    };
    const luminance = ({ r, g, b }) => {
      const [lr, lg, lb] = [r, g, b].map((channel) => {
        const value = channel / 255;
        return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
    };
    const blend = (top, bottom) => ({
      r: top.r * top.a + bottom.r * (1 - top.a), g: top.g * top.a + bottom.g * (1 - top.a), b: top.b * top.a + bottom.b * (1 - top.a), a: 1,
    });
    const background = (node) => {
      const layers = [];
      for (let current = node; current; current = current.parentElement) {
        const colour = parse(getComputedStyle(current).backgroundColor);
        if (colour && colour.a > 0) {
          layers.push(colour);
          if (colour.a >= 1) break;
        }
      }
      return layers.reduceRight((under, over) => blend(over, under), { r: 255, g: 255, b: 255, a: 1 });
    };
    const visible = (node) => {
      const box = node.getBoundingClientRect();
      if (!box.width || !box.height) return false;
      const style = getComputedStyle(node);
      return style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity) > 0;
    };
    const name = (node) => {
      const label = node.getAttribute('aria-label')?.trim();
      if (label) return label;
      const by = node.getAttribute('aria-labelledby');
      if (by) return by.split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? '').join(' ').trim();
      const labels = [...(node.labels ?? [])].map((entry) => entry.textContent.trim()).join(' ');
      return labels || node.textContent.trim() || node.getAttribute('title')?.trim() || '';
    };
    const nameless = [];
    const small = [];
    const lowContrast = [];
    for (const selector of selectors) {
      const host = document.querySelector(selector);
      if (!host || !visible(host)) continue;
      const controls = host.querySelectorAll('button, input, textarea, select, [role="tab"], [role="option"], [role="switch"], [role="slider"]');
      for (const control of controls) {
        if (!visible(control)) continue;
        const described = `${selector} ${control.tagName.toLowerCase()}.${[...control.classList].join('.')} "${name(control)}"`;
        if (!name(control)) nameless.push(described);
        const box = control.getBoundingClientRect();
        if (control.type !== 'color' && (box.width < 23.5 || box.height < 23.5)) small.push(`${described} ${Math.round(box.width)}×${Math.round(box.height)}`);
      }
      const walker = document.createTreeWalker(host, window.NodeFilter.SHOW_TEXT);
      for (let text = walker.nextNode(); text; text = walker.nextNode()) {
        const element = text.parentElement;
        if (!text.textContent.trim() || !element || !visible(element) || element.closest(':disabled, [aria-disabled="true"], svg')) continue;
        const style = getComputedStyle(element);
        const colour = parse(style.color);
        if (!colour) {
          lowContrast.push(`${selector} "${text.textContent.trim().slice(0, 24)}" unreadable colour ${style.color}`);
          continue;
        }
        const under = background(element);
        const over = colour.a < 1 ? blend(colour, under) : colour;
        const [light, dark] = [luminance(over), luminance(under)].sort((x, y) => y - x);
        const ratio = (light + 0.05) / (dark + 0.05);
        const size = parseFloat(style.fontSize);
        const large = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700);
        if (ratio < (large ? 3 : 4.5)) lowContrast.push(`${selector} "${text.textContent.trim().slice(0, 24)}" ${ratio.toFixed(2)}`);
      }
    }
    return { nameless, small, lowContrast };
  }, PANELS);
}

for (const theme of ['light', 'dark']) {
  test(`names every control, keeps targets at least 24 px and text readable in the ${theme} theme`, async ({ page }) => {
    const errors = await openStudio(page, { doc: simpleDiagram(), selection: ['a'], theme });
    const clean = { nameless: [], small: [], lowContrast: [] };
    const results = { shape: await audit(page) };
    await page.evaluate(() => window.__studio.setSelection(['ab']));
    await expect(page.locator('#studioInspector .studio-insp-summary')).toContainText('Arrow');
    results.connector = await audit(page);
    await page.evaluate(() => window.__studio.setSelection([]));
    await expect(page.locator('#studioInspector').getByRole('textbox', { name: 'Page name' })).toBeVisible();
    results.page = await audit(page);
    await inspectorTab(page, 'Outline');
    results.outline = await audit(page);
    await inspectorTab(page, 'Layers');
    results.layers = await audit(page);
    expect(results).toEqual({ shape: clean, connector: clean, page: clean, outline: clean, layers: clean });
    expect(errors).toEqual([]);
  });
}

test('the visible Auto theme label is included in its accessible name', async ({ page }) => {
  await openStudio(page, { doc: simpleDiagram() });
  await expect(page.locator('#studioInspector').getByRole('button', { name: 'Auto: match the editor', exact: true })).toHaveText('Auto');
});

test('keeps swatch colours and marks the pressed state in forced colours', async ({ page }) => {
  await page.emulateMedia({ forcedColors: 'active' });
  const errors = await openStudio(page, { doc: simpleDiagram(), selection: ['a'] });
  const fill = page.locator('#studioInspector').getByRole('group', { name: 'Fill', exact: true });
  await fill.getByRole('button', { name: 'Light red' }).click();
  const pressed = fill.getByRole('button', { name: 'Light red' });
  await expect(pressed).toHaveAttribute('aria-pressed', 'true');
  await expect(pressed).toHaveCSS('outline-style', 'solid');
  await expect(pressed.locator('.studio-insp-swatch-chip')).toHaveCSS('background-color', 'rgb(255, 201, 201)');
  await expect(page.locator('#studioPages [role="tab"][aria-selected="true"]')).toHaveCSS('outline-style', 'solid');
  await expect(page.locator('#studioInspector [role="tab"][aria-selected="true"]')).toHaveCSS('outline-style', 'solid');
  expect(errors).toEqual([]);
});

test.describe('platform shortcuts', () => {
  const shortcutText = (page) => page.evaluate(() => [...document.querySelectorAll('#studioLibraryPanel, #studioInspector, #studioPages')]
    .flatMap((panel) => [...panel.querySelectorAll('[title], [aria-label], [aria-keyshortcuts], kbd, .studio-menu-shortcut, .studio-insp-label-hint')])
    .flatMap((node) => [node.title, node.getAttribute('aria-label'), node.getAttribute('aria-keyshortcuts'), node.matches('kbd, .studio-menu-shortcut, .studio-insp-label-hint') ? node.textContent : null])
    .filter(Boolean).join('\n'));

  test('names the command key ⌘ on macOS in tooltips, menus and aria-keyshortcuts', async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(window.Navigator.prototype, 'platform', { configurable: true, get: () => 'MacIntel' });
      Object.defineProperty(window.Navigator.prototype, 'userAgentData', { configurable: true, get: () => ({ platform: 'macOS', mobile: false, brands: [] }) });
    });
    const errors = await openStudio(page, { doc: simpleDiagram(), selection: ['a', 'b'] });
    const inspector = page.locator('#studioInspector');
    const button = (name) => inspector.getByRole('button', { name, exact: true });
    await showArrange(page);
    await expect(button('Duplicate')).toHaveAttribute('title', 'Duplicate (⌘D)');
    await expect(inspector.getByRole('button', { name: /^Delete / })).toHaveAttribute('title', 'Delete (⌫)');
    await expect(button('Bring to front (⇧⌘])')).toHaveAttribute('title', 'Bring to front (⇧⌘])');
    await expect(button('Bring forward (⌘])')).toBeVisible();
    await expect(button('Send backward (⌘[)')).toBeVisible();
    await expect(button('Send to back (⇧⌘[)')).toBeVisible();
    await expect(button('Group (⌘G)')).toBeVisible();
    await expect(button('Ungroup (⇧⌘G)')).toBeVisible();
    await expect(button('Lock (⇧⌘L)')).toBeVisible();
    await expect(page.locator('#studioLibrarySearch')).toHaveAttribute('aria-keyshortcuts', '/ Meta+K');

    await page.evaluate(() => window.__studio.setSelection(['a']));
    await expect(inspector.locator('.studio-insp-label-hint')).toHaveText('Enter applies · ⇧Enter new line · Esc cancels');
    await page.locator('#studioLibraryPanel').getByRole('button', { name: /^Rectangle, / }).first().click({ button: 'right' });
    await expect(page.getByRole('menuitem', { name: /Insert and connect/ }).locator('.studio-menu-shortcut')).toHaveText('⌥Enter');
    await page.keyboard.press('Escape');

    // ⌘G, as the tooltip says, groups the selection on the canvas.
    await page.locator('#studioScene [data-object-id="a"]').click();
    await page.locator('#studioScene [data-object-id="b"]').click({ modifiers: ['Shift'] });
    await page.keyboard.press('Meta+g');
    await expect(button('Ungroup (⇧⌘G)')).toBeEnabled();

    await inspectorTab(page, 'Outline');
    await expect(inspector.getByRole('searchbox', { name: 'Find in the list' })).toHaveAttribute('aria-keyshortcuts', 'Meta+F');
    await expect(inspector.getByRole('listbox')).toHaveAttribute('aria-keyshortcuts', /Meta\+F$/);
    await expect(inspector.locator('.studio-insp-keys')).toContainText('⌫ remove');
    await inspector.getByRole('listbox').focus();
    await page.keyboard.press('Meta+f');
    await expect(inspector.getByRole('searchbox', { name: 'Find in the list' })).toBeFocused();
    expect(await shortcutText(page)).not.toMatch(/Ctrl|Control/);
    expect(errors).toEqual([]);
  });

  test('names the command key Ctrl elsewhere', async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(window.Navigator.prototype, 'platform', { configurable: true, get: () => 'Win32' });
      Object.defineProperty(window.Navigator.prototype, 'userAgentData', { configurable: true, get: () => ({ platform: 'Windows', mobile: false, brands: [] }) });
    });
    const errors = await openStudio(page, { doc: simpleDiagram(), selection: ['a'] });
    const inspector = page.locator('#studioInspector');
    await showArrange(page);
    await expect(inspector.getByRole('button', { name: 'Duplicate', exact: true })).toHaveAttribute('title', 'Duplicate (Ctrl+D)');
    await expect(inspector.getByRole('button', { name: /^Delete / })).toHaveAttribute('title', 'Delete (Del)');
    await expect(inspector.getByRole('button', { name: 'Bring to front (Ctrl+Shift+])', exact: true })).toBeVisible();
    await expect(inspector.locator('.studio-insp-label-hint')).toHaveText('Enter applies · Shift+Enter new line · Esc cancels');
    await expect(page.locator('#studioLibrarySearch')).toHaveAttribute('aria-keyshortcuts', '/ Control+K');
    await inspectorTab(page, 'Outline');
    await expect(inspector.getByRole('searchbox', { name: 'Find in the list' })).toHaveAttribute('aria-keyshortcuts', 'Control+F');
    expect(await shortcutText(page)).not.toMatch(/⌘|⌥|⇧|⌫/);
    expect(errors).toEqual([]);
  });
});