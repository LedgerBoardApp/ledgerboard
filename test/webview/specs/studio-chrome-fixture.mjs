import { expect } from '@playwright/test';

import { readDiagram, writeDiagram } from '../../../src/webview/diagram-codec.mjs';
import { emptyDiagram, simpleDiagram } from './studio-panels-fixture.mjs';

/** Shared steps for the Studio tree, top bar, Home and ticket specs. */

/** A small writable `.ledgerdraw` source with a unique id and title. */
export function diagramSource(id, title, { tickets = [] } = {}) {
  return writeDiagram({ ...simpleDiagram(), id, title, tickets });
}

/** Parses a saved `.ledgerdraw` source, failing loudly when it is not an editable diagram. */
export function parseDiagram(source) {
  const read = readDiagram(source);
  if (read.kind !== 'editable') throw new Error(`Expected an editable diagram, got ${read.kind}.`);
  return read.document;
}

/** A folder of diagrams that exercises nesting, sorting and the legacy badge. */
export function libraryEntries() {
  return [
    { path: 'Checkout flow.ledgerdraw', source: diagramSource('checkout', 'Checkout flow') },
    { path: 'Architecture/Services.ledgerdraw', source: diagramSource('services', 'Services') },
    { path: 'Architecture/Data model.ledgerdraw', source: diagramSource('data', 'Data model') },
    { path: 'Onboarding/Signup.ledgerdraw', source: diagramSource('signup', 'Signup') },
    { path: 'Old sketch.ledger.json', source: '{"version":1}' },
  ];
}

/** Collects page errors and console errors; assert it stays empty at the end of a test. */
export function watchErrors(page) {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  return errors;
}

/**
 * Loads the fake VS Code host, seeds its diagrams folder and shows the Diagrams view.
 * `prepare(page)` runs after the board loads and before the view opens.
 */
export async function openDiagrams(page, { seed = [], prepare, viewport, sidebar = true } = {}) {
  const errors = watchErrors(page);
  if (viewport) await page.setViewportSize(viewport);
  await page.goto('/');
  await expect(page.locator('#welcomePanel')).toBeHidden();
  if (seed.length) await page.evaluate((list) => window.ledgerboardHarness.seedDiagramTree(list), seed);
  if (prepare) await prepare(page);
  await page.locator('.view-tab[data-view="diagrams"]').click();
  await expect(page.locator('#diagramsView')).toBeVisible();
  if (sidebar && (!viewport || viewport.width > 720)) {
    await expect(page.locator('#studioHome')).toBeVisible();
    const folders = page.locator('#studioHome').getByRole('button', { name: 'Folders', exact: true });
    if (await folders.isVisible()) await folders.click();
  }
  return errors;
}

export function tree(page) {
  return page.locator('#studioTreePanel');
}

/** A tree row by its accessible name: the diagram name, or "<name>, folder". */
export function treeItem(page, name) {
  return tree(page).getByRole('treeitem', { name, exact: true });
}

/** The accessible names of the visible tree rows, top to bottom. */
export function treeNames(page) {
  return tree(page).getByRole('treeitem').evaluateAll((rows) => rows.map((row) => row.getAttribute('aria-label')));
}

/** The paths in the fake host's diagrams folder. */
export function hostPaths(page) {
  return page.evaluate(() => window.ledgerboardHarness.diagramTree().map((entry) => entry.path));
}

export function hostSource(page, path) {
  return page.evaluate((target) => window.ledgerboardHarness.diagramTreeSource(target), path);
}

/** The open diagram's tree path, or null on Home. */
export function openPath(page) {
  return page.evaluate(() => {
    const state = window.LedgerBoardStudio.store.getState();
    return state.open ? state.file?.path ?? null : null;
  });
}

function menuEntry(page, role, name) {
  const label = typeof name === 'string' ? new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) : name;
  return page.locator('.studio-menu').last().getByRole(role)
    .filter({ has: page.locator('.studio-menu-label', { hasText: label }) });
}

/** An item of the most recently opened menu, by its visible label (the shortcut hint is ignored). */
export function menuItem(page, name) {
  return menuEntry(page, 'menuitem', name);
}

export async function homeOpen(page, name, place) {
  await page.locator('#studioHome').getByRole('button', { name: 'Open', exact: true }).click();
  await menuItem(page, name).click();
  if (place) await page.getByRole('dialog', { name: 'Open a project' }).locator(place).click();
}

export async function homeBlank(page) {
  await page.locator('#studioHome').getByRole('button', { name: 'New diagram', exact: true }).click();
  await blankFromDialog(page);
}

export async function blankFromDialog(page) {
  await page.getByRole('dialog', { name: 'New diagram', exact: true }).getByRole('button', { name: 'Empty page', exact: true }).click();
}

export async function homeUnsaved(page, name = 'Untitled diagram') {
  await page.evaluate(() => { window.showOpenFilePicker = undefined; window.showSaveFilePicker = undefined; });
  const chooser = page.waitForEvent('filechooser');
  await homeOpen(page, 'Open a file…');
  await (await chooser).setFiles({ name: `${name}.ledgerdraw`, mimeType: 'application/octet-stream',
    buffer: Buffer.from(writeDiagram({ ...emptyDiagram(), title: name })) });
  await expect(page.getByTestId('topbar-title')).toHaveText(name);
}

export function menuCheckbox(page, name) {
  return menuEntry(page, 'menuitemcheckbox', name);
}

/** The open confirmation or modal dialog. */
export function dialog(page) {
  return page.locator('dialog.studio-dialog[open]');
}

/** Opens a diagram from the tree and waits until the canvas replaces Home. */
export async function openFromTree(page, name) {
  await treeItem(page, name).click();
  await expect(page.locator('#studioHome')).toBeHidden();
  await expect(page.locator('[data-testid="topbar-title"]')).toHaveText(name);
}

/**
 * Visible text inside `selector` whose contrast with the background painted behind it is below
 * WCAG AA (4.5:1, or 3:1 for large text). Disabled controls and drawing text inside SVG are skipped.
 * Each problem reads "<ratio> <text>".
 */
export function lowContrastText(page, selector) {
  return page.evaluate((selector) => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    const rgba = (value) => {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = value;
      context.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
      return { r, g, b, a: a / 255 };
    };
    const over = (top, bottom) => ({
      r: top.r * top.a + bottom.r * (1 - top.a),
      g: top.g * top.a + bottom.g * (1 - top.a),
      b: top.b * top.a + bottom.b * (1 - top.a),
      a: 1,
    });
    const backdrop = (node) => {
      const layers = [];
      for (let current = node; current; current = current.parentElement) {
        const layer = rgba(getComputedStyle(current).backgroundColor);
        if (layer.a > 0) layers.unshift(layer);
        if (layer.a >= 1) break;
      }
      return layers.reduce((result, layer) => over(layer, result), { r: 255, g: 255, b: 255, a: 1 });
    };
    const luminance = ({ r, g, b }) => {
      const channel = (value) => {
        const c = value / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
    };
    const problems = new Set();
    for (const root of document.querySelectorAll(selector)) {
      const walker = document.createTreeWalker(root, window.NodeFilter.SHOW_TEXT);
      for (let text = walker.nextNode(); text; text = walker.nextNode()) {
        const element = text.parentElement;
        if (!text.textContent.trim() || element.closest('svg, [disabled], [aria-disabled="true"]')) continue;
        if (!element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
        const style = getComputedStyle(element);
        const background = backdrop(element);
        const [high, low] = [luminance(over(rgba(style.color), background)), luminance(background)].sort((a, b) => b - a);
        const ratio = (high + 0.05) / (low + 0.05);
        const size = parseFloat(style.fontSize);
        const large = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700);
        if (ratio < (large ? 3 : 4.5)) problems.add(`${ratio.toFixed(2)} ${text.textContent.trim()}`);
      }
    }
    return [...problems];
  }, selector);
}
