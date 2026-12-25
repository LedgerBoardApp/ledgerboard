import { expect } from '@playwright/test';

import { readDiagram, writeDiagram } from '../../../src/webview/diagram-codec.mjs';
import { checkoutDiagram } from '../../fixtures/diagram-fixtures.js';

/**
 * Shared steps for the Studio persistence and transfer specs. They drive the real tree, canvas and top
 * bar wherever a control exists, and call the controller or store only for paths without one.
 */

/** The checkout fixture as canonical `.ledgerdraw` text. */
export function checkoutSource(edit = (document) => document) {
  return writeDiagram(edit({ ...checkoutDiagram(), version: 2 }));
}

/** The checkout fixture as version 1 JSON text, the earlier `.ledger.json` format. */
export function legacySource() {
  return `${JSON.stringify(checkoutDiagram(), null, 2)}\n`;
}

export function parse(source) {
  const read = readDiagram(source);
  if (read.kind !== 'editable') throw new Error(`Expected an editable diagram, got ${read.kind}.`);
  return read.document;
}

/** Opens the harness and the Diagrams view; `standalone` loads the web app host instead of the fake VS Code host. */
export async function openStudio(page, { standalone = false } = {}) {
  await page.setViewportSize(STUDIO_VIEWPORT);
  await page.goto(standalone ? '/?standalone#diagrams' : '/');
  if (!standalone) await expect(page.locator('#welcomePanel')).toBeHidden();
  await showDiagrams(page);
  if (!standalone) await showFolders(page);
}

export async function showDiagrams(page) {
  const standalone = await page.locator('body').getAttribute('data-start-host') === 'true';
  await page.locator(standalone ? '#startDiagramsLink' : '.view-tab[data-view="diagrams"]').click();
  await expect(page.locator('#diagramsView')).toBeVisible();
}

export async function showFolders(page) {
  const home = page.locator('#studioHome');
  if (!await home.isVisible()) {
    if (!await page.locator('#studioTreePanel').isVisible()) await chooseFromMenu(page, 'topbar-more', 'Folders');
    return;
  }
  const folders = home.getByRole('button', { name: 'Folders', exact: true });
  if (await folders.isVisible() && await folders.getAttribute('aria-expanded') !== 'true') await folders.click();
}

/** Opens Format explicitly when a persistence spec edits a selected object in the inspector. */
export async function showInspector(page) {
  if (!await page.locator('#studioInspector').isVisible()) await chooseFromMenu(page, 'topbar-more', 'Format');
}

/** Seeds files into the fake host's diagrams folder and returns `[{path, fileId}]`. */
export function seed(page, entries) {
  return page.evaluate((list) => window.ledgerboardHarness.seedDiagramTree(list), entries);
}

export function treeSource(page, path) {
  return page.evaluate((target) => window.ledgerboardHarness.diagramTreeSource(target), path);
}

export function treePaths(page) {
  return page.evaluate(() => window.ledgerboardHarness.diagramTree().map((entry) => entry.path));
}

/** Calls an editor member in the page and returns its JSON-safe result. */
export function editor(page, member, ...args) {
  return page.evaluate(async ({ name, values }) => {
    const result = await window.LedgerBoardStudio.editor[name](...values);
    return result === undefined ? null : JSON.parse(JSON.stringify(result));
  }, { name: member, values: args });
}

/** Calls a store command in the page and returns its result. */
export function store(page, command, ...args) {
  return page.evaluate(({ name, values }) => {
    const result = window.LedgerBoardStudio.store[name](...values);
    return result === undefined ? null : JSON.parse(JSON.stringify(result));
  }, { name: command, values: args });
}

/** A JSON-safe projection of the store state. */
export function studioState(page) {
  return page.evaluate(() => {
    const state = window.LedgerBoardStudio.store.getState();
    return JSON.parse(JSON.stringify({
      open: state.open,
      file: state.file,
      save: state.save,
      busy: state.busy,
      externalChange: state.externalChange,
      pageId: state.pageId,
      selection: state.selection,
      title: state.document?.title ?? null,
      version: state.document?.version ?? null,
      objects: state.document ? state.document.pages[state.pageId].objects : null,
      tickets: state.document?.tickets ?? null,
    }));
  });
}

export function saveStatus(page) {
  return page.evaluate(() => window.LedgerBoardStudio.store.getState().save.status);
}

/** The viewport the Studio specs use, wide enough for the sidebar, canvas and inspector side by side. */
export const STUDIO_VIEWPORT = Object.freeze({ width: 1440, height: 900 });

export function treeItem(page, name) {
  return page.locator('#studioTreePanel').getByRole('treeitem', { name, exact: true });
}

/** Shows files that were seeded behind the tree's back, as the Refresh button does. */
export async function refreshTree(page) {
  await showFolders(page);
  await page.getByRole('button', { name: 'Refresh diagrams' }).click();
}

function stemOf(name) {
  return name.replace(/\.ledgerdraw$|\.ledger\.json$/i, '');
}

/** Clicks `path` in the Diagrams tree, expanding its folders first, and waits until it is open. */
export async function openFromTree(page, path) {
  await showFolders(page);
  const parts = path.split('/');
  for (const folderName of parts.slice(0, -1)) {
    const folder = treeItem(page, `${folderName}, folder`);
    if ((await folder.getAttribute('aria-expanded')) !== 'true') await folder.click();
    await expect(folder).toHaveAttribute('aria-expanded', 'true');
  }
  await treeItem(page, stemOf(parts.at(-1))).click();
  await expect.poll(async () => (await studioState(page)).file?.path).toBe(path);
  await showFolders(page);
}

/** Seeds `path` with `source` and opens it from the Diagrams tree. */
export async function openSeeded(page, path, source) {
  const [entry] = await seed(page, [{ path, source }]);
  await refreshTree(page);
  await openFromTree(page, path);
  await expect.poll(() => saveStatus(page)).toBe('saved');
  await showOnCanvas(page);
  return entry;
}

/** Pans so world (0, 0) sits 200 px in from the canvas corner, clear of the floating toolbars. */
export async function showOnCanvas(page) {
  await page.evaluate(() => window.LedgerBoardStudio.store.canvas.view.set({ x: -200, y: -200, zoom: 1 }));
  await expect.poll(() => page.evaluate(() => ({ ...window.LedgerBoardStudio.store.canvas.view.get() })))
    .toEqual({ x: -200, y: -200, zoom: 1 });
}

/** The viewport point of world point `[x, y]` on the canvas. */
export async function toClient(page, [x, y]) {
  const [cx, cy] = await page.evaluate(([px, py]) => window.LedgerBoardStudio.store.canvas.worldToClient(px, py), [x, y]);
  return { x: cx, y: cy };
}

export function selection(page) {
  return page.evaluate(() => [...window.LedgerBoardStudio.store.getState().selection]);
}

/**
 * The viewport centre of object `id`, once the canvas has painted it there. The canvas paints on the
 * next animation frame, so this polls; it fails loudly when something else keeps receiving the click.
 */
export async function objectPoint(page, id) {
  const box = await page.evaluate((target) => window.LedgerBoardStudio.store.getState().page.objects[target]?.box ?? null, id);
  if (!box) throw new Error(`Object ${id} is not on the current page.`);
  const point = await toClient(page, [box[0] + box[2] / 2, box[1] + box[3] / 2]);
  await expect.poll(() => page.evaluate(({ x, y }) => {
    const element = document.elementFromPoint(x, y);
    const hit = element?.closest('[data-object-id]')?.dataset.objectId ?? null;
    return hit ?? (element ? `nothing but ${element.tagName}#${element.id}` : 'nothing');
  }, point), { message: `object ${id} at (${point.x}, ${point.y})` }).toBe(id);
  return point;
}

/** Clicks object `id` on the canvas and waits until it is the selection. */
export async function clickObject(page, id) {
  const point = await objectPoint(page, id);
  await page.mouse.click(point.x, point.y);
  await expect.poll(() => selection(page)).toEqual([id]);
}

/** Selects `id` and moves it down by `dy` (a multiple of 10) with Shift+Arrow nudges, one undo step each. */
export async function nudgeDown(page, id, dy) {
  await clickObject(page, id);
  for (let moved = 0; moved < Math.abs(dy); moved += 10) await page.keyboard.press(dy < 0 ? 'Shift+ArrowUp' : 'Shift+ArrowDown');
}

/** Presses on world point `from`, drags to `to` and releases unless `release` is false. */
export async function dragWorld(page, from, to, { steps = 8, release = true } = {}) {
  const start = await toClient(page, from);
  const end = await toClient(page, to);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps });
  if (release) await page.mouse.up();
}

export function textInput(page) {
  return page.locator('#studioTextInput');
}

/** Selects `id`, opens its text editor with Enter and types `text`; `commit` presses Enter to keep it. */
export async function typeText(page, id, text, { commit = true } = {}) {
  await clickObject(page, id);
  await page.keyboard.press('Enter');
  await expect(textInput(page)).toBeVisible();
  await textInput(page).fill(text);
  if (!commit) return;
  await textInput(page).press('Enter');
  await expect(textInput(page)).toBeHidden();
}

/** Draws a rectangle from world `from` to `to` with the Rectangle tool, types `text` into it, keeps it with Enter and returns its id. */
export async function drawRectangle(page, from, to, text = '') {
  await expect.poll(() => page.evaluate(() => Boolean(window.LedgerBoardStudio?.store.getState().page))).toBe(true);
  const before = await page.evaluate(() => [...window.LedgerBoardStudio.store.getState().page.order]);
  await page.locator('#studioTool-rect').click();
  await dragWorld(page, from, to);
  await expect(textInput(page)).toBeFocused();
  if (text) await page.keyboard.type(text);
  await page.keyboard.press('Enter');
  await expect(textInput(page)).toBeHidden();
  const added = await page.evaluate((known) => window.LedgerBoardStudio.store.getState().page.order.filter((id) => !known.includes(id)), before);
  expect(added).toHaveLength(1);
  return added[0];
}

/** Clicks a top bar button by test id and then an item of the menu it opens, by its visible label. */
export async function chooseFromMenu(page, buttonTestId, label) {
  await page.getByTestId(buttonTestId).click();
  const pattern = new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);
  await page.locator('.studio-menu').last().getByRole('menuitem')
    .filter({ has: page.locator('.studio-menu-label', { hasText: pattern }) }).click();
}

export function banner(page, id) {
  return page.locator(`#studioBanners [data-banner="${id}"]`);
}

export function announcer(page) {
  return page.locator('#studioAnnouncer');
}

/** Keeps every announcement, because a later one from the same action replaces the live region's text. */
export function recordAnnouncements(page) {
  return page.evaluate(() => {
    const region = document.getElementById('studioAnnouncer');
    window.__studioAnnouncements = [];
    new window.MutationObserver(() => {
      const text = region.textContent.trim();
      if (text) window.__studioAnnouncements.push(text);
    }).observe(region, { childList: true, characterData: true, subtree: true });
  });
}

export function announcements(page) {
  return page.evaluate(() => window.__studioAnnouncements);
}

/** The message posted most recently with `type`. */
export function lastPosted(page, type) {
  return page.evaluate((name) => window.ledgerboardHarness.lastPosted(name), type);
}

export function posted(page, type) {
  return page.evaluate((name) => window.ledgerboardHarness.posted.filter((message) => message.type === name), type);
}

/** Changes the file on disk without telling LedgerBoard, as a sync tool that skips file events would. */
export function writeSilently(page, name, source) {
  return page.evaluate(({ fileName, text }) => window.ledgerboardHarness.writeDiagramExternally(fileName, text), { fileName: name, text: source });
}

/** Changes a tree file on disk and reports it like a file watcher. */
export function writeExternally(page, path, source) {
  return page.evaluate(({ target, text }) => window.ledgerboardHarness.writeDiagramTreeExternally(target, text), { target: path, text: source });
}

export function exports(page) {
  return page.evaluate(() => window.ledgerboardHarness.diagramExports);
}
