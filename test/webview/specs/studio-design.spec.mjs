import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { writeDiagram } from '../../../src/webview/diagram-codec.mjs';
import { exampleDiagram } from '../../../src/webview/diagram-examples.mjs';
import { diagramSource, homeBlank, menuItem, openDiagrams } from './studio-chrome-fixture.mjs';
import { emptyDiagram, openStudio, showArrange, showPanel, simpleDiagram, studioObject } from './studio-panels-fixture.mjs';
import { HOME_VIEW, openCanvas, toClient } from './studio-canvas-fixture.mjs';

const field = (page, name) => page.locator('#studioInspector').getByRole('textbox', { name, exact: true });

test('the drawing opens with Shapes, a quiet bar and four empty starting points', async ({ page }) => {
  const errors = await openStudio(page, { doc: emptyDiagram() });
  await expect(page.locator('#studioLibraryPanel [role="tab"][aria-selected="true"]')).toHaveText('Shapes');
  await expect(page.locator('#studioLibraryPanel').getByRole('tab')).toHaveText(['Shapes', 'Azure', 'AWS', 'Google']);
  await expect(page.locator('#studioEmptyHint')).toContainText('Drag a shape in, or start from one of these.');
  await expect(page.locator('#studioEmptyHint [data-start] > span:last-child')).toHaveText(['Flowchart', 'Azure', 'AWS', 'Google Cloud']);
  await expect(page.locator('#studioEmptyHint [data-start] svg')).toHaveCount(4);
  await expect(page.locator('#studioEmptyHint').getByRole('button', { name: 'Search shapes' })).toHaveCount(0);
  await expect(page.locator('#studioTopbar').getByRole('button', { name: 'Share', exact: true })).toBeVisible();
  await expect(page.locator('#studioTopbar').getByRole('button', { name: 'More', exact: true })).toBeVisible();
  await expect(page.getByRole('group', { name: 'Diagram actions', exact: true })).toHaveCount(1);
  await expect(page.locator('#studioTopbar')).not.toHaveAttribute('role', 'toolbar');
  await expect(page.getByRole('heading', { level: 1, name: 'Fixture', exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});

test('a slow gallery file does not hold the picture transition or block the gallery', async ({ page }) => {
  await openDiagrams(page, { sidebar: false, seed: [{ path: 'Slow.ledgerdraw', source: diagramSource('slow', 'Slow') }] });
  await page.evaluate(() => {
    window.__ledgerboardTransitionCommitted = false;
    window.ledgerboardHarness.holdDiagramReads();
    Object.defineProperty(document, 'startViewTransition', { configurable: true, value(callback) {
      const started = performance.now();
      let finish;
      const finished = new Promise((resolve) => { finish = resolve; });
      Promise.resolve(callback()).then(() => {
        window.__ledgerboardTransitionElapsed = performance.now() - started;
        window.__ledgerboardTransitionCommitted = true;
        finish();
      });
      return { finished };
    } });
  });
  await page.locator('#studioHome').getByRole('button', { name: /^Slow(?: |$)/ }).click();
  await expect.poll(() => page.evaluate(() => window.__ledgerboardTransitionCommitted), { timeout: 500 }).toBe(true);
  expect(await page.evaluate(() => window.__ledgerboardTransitionElapsed)).toBeLessThan(250);
  await page.locator('#studioHome').getByRole('button', { name: 'New diagram', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'New diagram', exact: true })).toBeVisible();
  await page.getByRole('dialog', { name: 'New diagram', exact: true }).getByRole('button', { name: 'Close', exact: true }).click();
  await page.evaluate(() => window.ledgerboardHarness.releaseDiagramReads());
  await expect(page.getByTestId('topbar-title')).toHaveText('Slow');
});

test('a starting point draws its picture and leaves the format panel closed', async ({ page }) => {
  await openDiagrams(page, { sidebar: false });
  await homeBlank(page);
  await page.locator('#studioEmptyHint [data-start="launch-flow"]').click();
  await expect(page.locator('#studioEmptyHint')).toBeHidden();
  await expect.poll(() => page.evaluate(() => {
    const state = window.LedgerBoardStudio.store.getState();
    return Object.values(state.page.objects).filter((object) => object.kind === 'arrow').length;
  })).toBe(4);
  await expect(page.locator('#studioInspector')).toBeHidden();
  await expect(page.locator('#studioScene [data-object-id="start"]')).toBeVisible();
});

test('cloud tabs show boundaries before named services and global search finds provider names', async ({ page }) => {
  await openStudio(page, { doc: emptyDiagram() });
  const palette = page.locator('#studioLibraryPanel');
  for (const [provider, boundary, firstService] of [
    ['Azure', 'Resource group', 'Front Door'], ['AWS', 'AWS Cloud', 'CloudFront'], ['Google Cloud', 'Project', 'Cloud Run'],
  ]) {
    await palette.getByRole('tab', { name: provider, exact: true }).click();
    await expect(palette.getByRole('button', { name: 'Add icons', exact: true })).toBeVisible();
    await expect(palette.locator('.studio-lib-cloud-note')).toBeHidden();
    await expect(palette.locator('.studio-lib-item').first()).toHaveAttribute('aria-label', boundary);
    await expect(palette.getByRole('button', { name: firstService, exact: true })).toBeVisible();
  }
  await palette.getByRole('searchbox').fill('Managed Redis');
  await expect(palette.getByRole('button', { name: 'Managed Redis', exact: true })).toBeVisible();
  await palette.getByRole('searchbox').fill('EC2');
  await expect(palette.getByRole('button', { name: 'EC2', exact: true })).toBeVisible();
  await palette.getByRole('searchbox').fill('Cloud SQL');
  await expect(palette.getByRole('button', { name: 'Cloud SQL', exact: true })).toBeVisible();
  await palette.getByRole('button', { name: 'Cloud SQL', exact: true }).click();
  await expect.poll(async () => {
    const state = await page.evaluate(() => window.__studio.getState());
    return state.document.pages[state.pageId].objects[state.selection[0]]?.text;
  }).toBe('Cloud SQL');
});

test('cloud tabs end with a More boundaries group and keep their heading levels valid', async ({ page }) => {
  await openStudio(page, { doc: emptyDiagram() });
  const palette = page.locator('#studioLibraryPanel');
  const extra = {
    Azure: ['Subscription', 'Region', 'Availability zone'],
    AWS: ['Region', 'Availability Zone', 'Security group', 'Auto Scaling group'],
    'Google Cloud': ['VPC network'],
  };
  for (const [provider, names] of Object.entries(extra)) {
    await palette.getByRole('tab', { name: provider, exact: true }).click();
    const last = palette.locator('.studio-lib-cloud-group').last();
    await expect(last.getByRole('heading', { level: 2 })).toHaveText('More boundaries');
    for (const name of names) await expect(last.getByRole('button', { name, exact: true })).toBeVisible();
  }
  await palette.getByRole('tab', { name: 'Shapes', exact: true }).click();
  await expect(palette.getByRole('heading', { level: 2, name: 'Shapes', exact: true })).toBeVisible();
  await expect(palette.getByRole('heading', { level: 2, name: 'Basic shapes', exact: true })).toBeVisible();
  await expect(palette.getByRole('heading', { level: 3, name: 'Shapes', exact: true })).toBeVisible();
  await expect(palette.getByRole('heading', { level: 1 })).toHaveCount(0);
});

test('Format opens explicitly, stays open through selection changes and preserves the canvas position', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => localStorage.setItem('ledgerboard.studio.layout', JSON.stringify({ sidebar: true, inspector: true, tab: 'shapes' })));
  const errors = await openDiagrams(page, { sidebar: false, seed: [{ path: 'Selected.ledgerdraw', source: diagramSource('selected', 'Selected') }] });
  await page.locator('#studioHome').getByRole('button', { name: /^Selected(?: |$)/ }).click();
  await expect(page.locator('#studioHome')).toBeHidden();
  await expect(page.locator('#studioInspector')).toBeHidden();
  await expect.poll(() => page.evaluate(() => Boolean(window.LedgerBoardStudio.store.canvas))).toBe(true);
  await page.evaluate(() => window.LedgerBoardStudio.store.setSelection(['a']));
  const toolbar = page.locator('#studioSelectionToolbar');
  await expect(toolbar).toBeVisible();
  await expect(page.locator('#studioInspector')).toBeHidden();
  const swatch = await toolbar.getByRole('button', { name: 'Colour: White', exact: true }).boundingBox();
  expect(swatch.width).toBeGreaterThanOrEqual(24);
  expect(swatch.height).toBeGreaterThanOrEqual(24);
  const point = () => page.evaluate(() => window.LedgerBoardStudio.store.canvas.worldToClient(60, 30));
  const before = await point();
  const width = (await page.locator('#studioCanvasHost').boundingBox()).width;
  await toolbar.getByRole('button', { name: 'Format', exact: true }).click();
  await expect(page.locator('#studioInspector')).toBeVisible();
  await expect(page.locator('#studioInspector [aria-selected="true"]')).toHaveText('Format');
  await expect.poll(() => page.locator('#studioCanvasHost').evaluate((node) => node.clientWidth)).toBeLessThan(width);
  await expect.poll(point).toEqual(before);
  await expect(page.locator('#studioInspector').getByRole('button', { name: /pin inspector/i })).toHaveCount(0);
  await page.evaluate(() => window.LedgerBoardStudio.store.setSelection(['b']));
  await expect(page.locator('#studioInspector')).toBeVisible();
  await expect(page.locator('#studioInspector .studio-insp-summary')).toContainText('Beta');
  await page.evaluate(() => window.LedgerBoardStudio.store.setSelection([]));
  await expect(page.locator('#studioInspector')).toBeVisible();
  await page.getByRole('button', { name: 'Close Format', exact: true }).click();
  await expect(page.locator('#studioInspector')).toBeHidden();
  await page.locator('#studioTopbar').getByRole('button', { name: 'More', exact: true }).click();
  await menuItem(page, 'Outline').click();
  await expect(page.locator('#studioInspector [aria-selected="true"]')).toHaveText('Outline');
  await page.evaluate(() => window.LedgerBoardStudio.store.setSelection(['a']));
  await toolbar.getByRole('button', { name: 'Format', exact: true }).click();
  await expect(page.locator('#studioInspector')).toBeHidden();
  await page.locator('#studioTopbar').getByRole('button', { name: 'More', exact: true }).click();
  await menuItem(page, 'Layers').click();
  await expect(page.locator('#studioInspector [aria-selected="true"]')).toHaveText('Layers');
  await page.locator('#studioTopbar').getByRole('button', { name: 'More', exact: true }).click();
  await menuItem(page, 'Hide panel').click();
  await expect(page.locator('#studioInspector')).toBeHidden();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('ledgerboard.studio.layout')))).toMatchObject({ inspector: false, inspectorVersion: 2 });
  expect(errors).toEqual([]);
});

test('Format pans only a covered selection and its toolbar into view at a narrow desktop width', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const flow = writeDiagram(exampleDiagram('launch-flow'));
  await openDiagrams(page, { sidebar: false, viewport: { width: 1180, height: 860 }, seed: [{ path: 'Launch flow.ledgerdraw', source: flow }] });
  await page.locator('#studioHome').getByRole('button', { name: /^Launch flow(?: |$)/ }).click();
  await expect(page.locator('#studioCanvas')).toBeVisible();
  await expect.poll(() => page.locator('#studioCanvasHost').getAttribute('data-view-animating')).toBeNull();
  await page.evaluate(() => window.LedgerBoardStudio.store.setSelection(['launch']));
  const toolbar = page.locator('#studioSelectionToolbar');
  const selection = page.locator('#studioScene [data-object-id="launch"]');
  await expect(toolbar).toBeVisible();
  const before = await page.evaluate(() => {
    const studio = window.LedgerBoardStudio.store;
    const frame = window.LedgerBoardDiagram.canvasSelectionFrame(studio.getState().page, ['launch']);
    return studio.canvas.worldToClient(frame.box[0] + frame.box[2], frame.box[1])[0];
  });
  const view = await page.evaluate(() => window.LedgerBoardStudio.store.canvas.view.get());
  await toolbar.getByRole('button', { name: 'Format', exact: true }).click();
  await expect(page.locator('#studioInspector')).toBeVisible();
  const host = await page.locator('#studioCanvasHost').boundingBox();
  await expect.poll(async () => {
    const box = await selection.boundingBox();
    return box.x + box.width;
  }).toBeLessThanOrEqual(host.x + host.width - 16);
  const after = await selection.boundingBox();
  const chrome = await toolbar.boundingBox();
  expect(after.x + after.width).toBeLessThanOrEqual(host.x + host.width - 16);
  expect(chrome.x).toBeGreaterThanOrEqual(host.x);
  expect(chrome.x + chrome.width).toBeLessThanOrEqual(host.x + host.width);
  const next = await page.evaluate(() => window.LedgerBoardStudio.store.canvas.view.get());
  expect(next.x - view.x).toBeCloseTo((before - (host.x + host.width - 24)) / view.zoom, 1);
  expect(next.y).toBe(view.y);
  expect(next.zoom).toBe(view.zoom);
});

test('the phone has a bottom shape palette, a compact dock and Format over the palette', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const errors = await openDiagrams(page, { sidebar: false, seed: [{ path: 'Selected.ledgerdraw', source: diagramSource('selected', 'Selected') }] });
  await page.locator('#studioHome').getByRole('button', { name: /^Selected(?: |$)/ }).click();
  await expect(page.locator('#studioHome')).toBeHidden();
  const palette = await page.locator('#studioSidebar').boundingBox();
  const stage = await page.locator('#studioStage').boundingBox();
  expect(palette.y).toBeGreaterThan(stage.y);
  expect(palette.y + palette.height).toBeGreaterThan(800);
  expect(palette.width).toBe(390);
  expect(stage.height).toBeLessThan(650);
  await expect(page.locator('#studioLibraryPanel [role="tab"][aria-selected="true"]')).toHaveText('Shapes');
  for (const id of ['select', 'hand', 'arrow', 'line', 'pen', 'eraser']) await expect(page.locator(`#studioTool-${id}`)).toBeVisible();
  for (const id of ['rect', 'rounded', 'ellipse', 'diamond', 'text']) await expect(page.locator(`#studioTool-${id}`)).toBeHidden();
  await page.evaluate(() => window.LedgerBoardStudio.store.setSelection(['a']));
  await page.locator('#studioSelectionToolbar').getByRole('button', { name: 'Format', exact: true }).click();
  const inspector = await page.locator('#studioInspector').boundingBox();
  expect(inspector.y).toBeGreaterThanOrEqual(palette.y - 1);
  expect(inspector.height).toBe(172);
  expect((await page.locator('#studioCanvasHost').boundingBox()).height).toBe(stage.height);
  expect(errors).toEqual([]);
});

test('a selected numeric field is ready for replacement before a redraw', async ({ page }) => {
  await openStudio(page, { doc: simpleDiagram(), selection: ['a'] });
  await showPanel(page, 'inspector');
  const width = field(page, 'Width');
  await width.click();
  await width.press('Control+a');
  const selected = await width.evaluate((input) => [input.selectionStart, input.selectionEnd, input.value]);
  expect(selected).toEqual([0, 3, '120']);
  await page.evaluate(() => {
    const input = document.querySelector('#studioInspector [data-control="geometry:width"]');
    input.dataset.stale = 'true';
    window.__studio.emit('packs');
  });
  await expect.poll(() => width.evaluate((input) => [input.dataset.stale ?? '', input.selectionStart, input.selectionEnd])).toEqual(['', 0, 3]);
  await page.keyboard.type('6');
  await width.press('Enter');
  await expect.poll(async () => (await studioObject(page, 'a')).box[2]).toBe(6);
});

test('a fully selected field selects the whole changed value after a redraw', async ({ page }) => {
  await openStudio(page, { doc: simpleDiagram(), selection: ['a'] });
  await showPanel(page, 'inspector');
  const radius = field(page, 'Corner radius');
  await radius.focus();
  await radius.press('Control+a');
  await expect.poll(() => radius.evaluate((input) => [input.selectionStart, input.selectionEnd, input.value])).toEqual([0, 1, '0']);
  await page.evaluate(() => window.__studio.applyStyle({ cornerRadius: 12 }, ['a'], { remember: false }));
  await expect.poll(() => radius.evaluate((input) => [input.selectionStart, input.selectionEnd, input.value])).toEqual([0, 2, '12']);
  await page.keyboard.type('6');
  await radius.press('Enter');
  await expect.poll(async () => (await studioObject(page, 'a')).style.cornerRadius).toBe(6);
});

test('several selected shapes share colours, Format and delete without Rename', async ({ page }) => {
  await openStudio(page, { doc: simpleDiagram(), selection: ['a', 'b'] });
  const toolbar = page.locator('#studioSelectionToolbar');
  await expect(toolbar).toBeVisible();
  await expect(toolbar.getByRole('button', { name: 'Rename', exact: true })).toBeHidden();
  await toolbar.getByRole('button', { name: 'Colour: Mint', exact: true }).click();
  await expect.poll(async () => [(await studioObject(page, 'a')).style.fill, (await studioObject(page, 'b')).style.fill])
    .toEqual(['#b6efd9', '#b6efd9']);
  await toolbar.getByRole('button', { name: 'Format', exact: true }).click();
  await expect(page.locator('#studioInspector')).toBeVisible();
  await toolbar.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect.poll(async () => [await studioObject(page, 'a'), await studioObject(page, 'b')]).toEqual([null, null]);
});

test('the canvas frame appears only when focus arrived with Tab, not Escape or a tool key', async ({ page }) => {
  const errors = await openDiagrams(page, { sidebar: false });
  await homeBlank(page);
  const canvas = page.locator('#studioCanvas');
  const studio = page.locator('#diagramsView');
  await canvas.click({ position: { x: 70, y: 110 } });
  await expect(studio).toHaveAttribute('data-keyboard', 'false');
  await page.keyboard.press('Escape');
  await page.keyboard.press('v');
  await expect(studio).toHaveAttribute('data-keyboard', 'false');
  await expect(canvas).toHaveCSS('outline-style', 'none');
  await page.keyboard.press('Tab');
  await expect(studio).toHaveAttribute('data-keyboard', 'true');
  await canvas.focus();
  await expect(canvas).toHaveCSS('outline-style', 'solid');
  expect(errors).toEqual([]);
});

test('gallery distinguishes Top level with folders from All diagrams without them', async ({ page }) => {
  const entry = (index, path = `Root ${index}.ledgerdraw`) => ({
    path, source: diagramSource(`root-${index}`, `Root ${index}`), modified: 1_700_000_000_000 + index * 1000,
  });
  const errors = await openDiagrams(page, { seed: Array.from({ length: 12 }, (_, index) => entry(index)) });
  const headings = page.locator('#studioHome .studio-home__section-title');
  await expect(headings).toHaveText(['Recent', 'All diagrams']);
  await expect(page.locator('#studioHome [data-section="recent"] .studio-home__card-where')).toHaveCount(0);
  await page.evaluate(() => window.ledgerboardHarness.seedDiagramTree([{ path: 'Empty folder' }]));
  await expect(headings).toHaveText(['Recent', 'Top level']);
  await expect(page.locator('#studioHome [data-section="recent"] .studio-home__card-where')).toHaveText(['Top level', 'Top level', 'Top level', 'Top level']);
  expect(errors).toEqual([]);
});

async function drop(page, source, at) {
  await source.hover();
  await page.mouse.down();
  const point = await page.evaluate(([x, y]) => window.LedgerBoardStudio.store.canvas.worldToClient(x, y), at);
  await page.mouse.move(point[0] - 40, point[1] - 40, { steps: 4 });
  await page.mouse.move(point[0], point[1], { steps: 4 });
  await expect(page.locator('#studioCanvasHost')).toHaveAttribute('data-dropping', 'shape');
  await page.mouse.up();
  return page.evaluate(() => {
    const { page, selection } = window.LedgerBoardStudio.store.getState();
    const frame = window.LedgerBoardDiagram.containerFrame(page, selection[0]);
    return page.objects[frame ?? selection[0]];
  });
}

test('the palette keeps a stable order and recent list while drawing, and drops room-sized boundaries', async ({ page }) => {
  const errors = await openDiagrams(page, { sidebar: false });
  await homeBlank(page);
  const library = page.locator('#studioLibraryPanel');
  const section = (name) => library.getByRole('button', { name, exact: true });
  await expect.poll(() => library.locator('.studio-lib-packs .studio-lib-quick-heading, .studio-lib-packs .studio-lib-toggle--pack .studio-lib-toggle-label').allTextContents())
    .toEqual(['Shapes', 'Boundaries', 'Basic shapes', 'Flowchart', 'Symbols', 'Annotation', 'Services']);
  await expect(section('Group')).toBeVisible();
  const group = await drop(page, section('Group'), [410, 250]);
  expect(group.box).toEqual([260, 160, 300, 180]);
  const recent = library.locator('[data-section="recent"]');
  await expect(recent).toBeHidden();
  await library.getByRole('tab', { name: 'Azure', exact: true }).click();
  await library.getByRole('tab', { name: 'Shapes', exact: true }).click();
  await expect(recent).toBeVisible();
  const before = await section('Group').boundingBox();
  await library.getByRole('tab', { name: 'Azure', exact: true }).click();
  const boundary = await drop(page, section('Resource group'), [710, 250]);
  expect(boundary.box).toEqual([560, 160, 300, 180]);
  expect(boundary.shape).toBe('cloud-boundaries.azure-resource-group');
  await library.getByRole('tab', { name: 'Shapes', exact: true }).click();
  expect(await section('Group').boundingBox()).toEqual(before);
  expect(errors).toEqual([]);
});

test('a newcomer can draw a named Azure boundary, three services and two arrows in under two minutes', async ({ page }, testInfo) => {
  const started = performance.now();
  const errors = await openDiagrams(page, { sidebar: false, viewport: { width: 1280, height: 860 } });
  await homeBlank(page);
  const library = page.locator('#studioLibraryPanel');
  await library.getByRole('tab', { name: 'Azure', exact: true }).click();
  await drop(page, library.getByRole('button', { name: 'Resource group', exact: true }), [650, 320]);
  const ids = [];
  for (const [name, x] of [['Front Door', 560], ['App Service', 650], ['SQL Database', 740]]) {
    await drop(page, library.getByRole('button', { name, exact: true }), [x, 320]);
    ids.push(await page.evaluate(() => window.LedgerBoardStudio.store.getState().selection[0]));
  }
  const point = ([x, y]) => page.evaluate(([x, y]) => window.LedgerBoardStudio.store.canvas.worldToClient(x, y), [x, y]);
  for (const [start, end] of [[560, 650], [650, 740]]) {
    const from = await point([start, 300]);
    const to = await point([end, 300]);
    await page.mouse.move(from[0], from[1]);
    const dot = page.getByTestId('studio-connect-east');
    await expect(dot).toBeVisible();
    const box = await dot.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(to[0], to[1], { steps: 8 });
    await page.mouse.up();
  }
  await expect.poll(() => page.evaluate(() => {
    const { page } = window.LedgerBoardStudio.store.getState();
    return Object.values(page.objects).filter((object) => object.kind === 'arrow').map((object) => [object.from[0], object.to[0]]);
  })).toEqual([[ids[0], ids[1]], [ids[1], ids[2]]]);
  expect(await page.evaluate(() => {
    const { page } = window.LedgerBoardStudio.store.getState();
    return Object.values(page.objects).filter((object) => object.kind === 'shape').map((object) => object.text);
  })).toEqual(['Resource group', 'Front Door', 'App Service', 'SQL Database']);
  await expect(page.locator('#studioScene')).toContainText('Resource group');
  const elapsed = performance.now() - started;
  expect(elapsed).toBeLessThan(120_000);
  console.info(`STUDIO_AZURE_JOURNEY ${Math.round(elapsed)}ms`);
  await page.screenshot({ path: testInfo.outputPath('azure-journey.png') });
  expect(errors).toEqual([]);
});

test('Share gives away the picture and More holds imports and proposals', async ({ page }) => {
  const errors = await openDiagrams(page, { sidebar: false });
  await homeBlank(page);
  await page.getByTestId('topbar-share').click();
  await expect(page.locator('.studio-menu').last().getByRole('menuitem').locator('.studio-menu-label')).toHaveText([
    'PNG image', 'SVG', 'Print', 'Mermaid text', 'LedgerBoard file',
  ]);
  await page.keyboard.press('Escape');
  await page.getByTestId('topbar-more').click();
  await expect(menuItem(page, 'Find…')).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Import Mermaid…' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Paste changes (JSON)…' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Print', exact: true })).toHaveCount(0);
  expect(errors).toEqual([]);
});

async function pictureTransitions(page) {
  await page.evaluate(() => {
    window.__pictureTransitions = [];
    Object.defineProperty(document, 'startViewTransition', { configurable: true, value(callback) {
      const name = (element) => element?.dataset.studioTransition || element?.id || element?.className || '';
      const source = [...document.querySelectorAll('[style]')].find((element) => element.style.viewTransitionName);
      const record = { source: name(source) };
      window.__pictureTransitions.push(record);
      let finish;
      const finished = new Promise((resolve) => { finish = resolve; });
      Promise.resolve(callback()).then(() => {
        const target = [...document.querySelectorAll('[style]')].find((element) => element.style.viewTransitionName);
        record.target = name(target);
        if (target?.classList.contains('studio-transition-picture')) {
          record.picture = { inert: target.inert, pointer: getComputedStyle(target).pointerEvents, objects: target.querySelector('svg > g')?.children.length ?? 0 };
        }
        setTimeout(finish, 0);
      });
      return { finished };
    } });
  });
}

test('gallery pictures grow into the editor and shrink back, without delaying a reduced-motion switch', async ({ page }) => {
  const errors = await openDiagrams(page, { sidebar: false, seed: [{ path: 'Launch.ledgerdraw', source: diagramSource('launch', 'Launch') }] });
  await pictureTransitions(page);
  await page.locator('#studioHome').getByRole('button', { name: /^Launch(?: |$)/ }).click();
  await expect(page.getByTestId('topbar-title')).toHaveText('Launch');
  await page.getByTestId('topbar-home').click();
  await expect(page.locator('#studioHome')).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.__pictureTransitions)).toEqual([
    { source: 'studio-home__thumb', target: 'studioCanvasHost', picture: { inert: true, pointer: 'none', objects: 4 } },
    { source: 'studioCanvasHost', target: 'studio-home__thumb' },
  ]);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.locator('#studioHome').getByRole('button', { name: /^Launch(?: |$)/ }).click();
  await expect(page.getByTestId('topbar-title')).toHaveText('Launch');
  await page.getByTestId('topbar-home').click();
  await expect(page.locator('#studioHome')).toBeVisible();
  expect(await page.evaluate(() => window.__pictureTransitions.length)).toBe(2);
  expect(errors).toEqual([]);
});

test('the ticket picture grows into the sample editor and shrinks back to the same ticket', async ({ page }) => {
  await page.goto('/?standalone#example');
  const link = page.locator('[data-sample-link="AO-007"]');
  await expect(link).toBeVisible();
  await pictureTransitions(page);
  await link.click();
  await expect(page.getByTestId('topbar-title')).toHaveText('Launch flow');
  await page.getByRole('button', { name: 'AO-007, back to ticket' }).click();
  await expect(link).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.__pictureTransitions.map(({ source, target }) => [source, target]))).toEqual([
    ['diagram-picture-art', 'studioCanvasHost'], ['studioCanvasHost', 'diagram-picture-art'],
  ]);
});

test('the sample gallery picture grows and returns to its own gallery card', async ({ page }) => {
  await page.goto('/?standalone#example/diagrams');
  const launch = page.locator('#studioHome').getByRole('button', { name: /^Launch flow(?: |$)/ });
  await expect(launch).toBeVisible();
  await pictureTransitions(page);
  await launch.click();
  await expect(page.getByTestId('topbar-title')).toHaveText('Launch flow');
  await page.getByRole('button', { name: 'Diagrams, back to all', exact: true }).click();
  await expect(launch).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.__pictureTransitions)).toEqual([
    { source: 'studio-home__thumb', target: 'studioCanvasHost', picture: { inert: true, pointer: 'none', objects: 8 } },
    { source: 'studioCanvasHost', target: 'studio-home__thumb' },
  ]);
});

test('the sample shares PNG, SVG, print, Mermaid and a LedgerBoard file without a project', async ({ page }) => {
  await page.goto('/?standalone#flow');
  await expect(page.getByTestId('topbar-title')).toHaveText('Launch flow');
  await expect(page.getByTestId('topbar-save')).toBeHidden();
  const share = async (name) => {
    await page.getByTestId('topbar-share').click();
    await menuItem(page, name).click();
  };
  const download = async (action) => {
    const waiting = page.waitForEvent('download');
    await action();
    return waiting;
  };
  const svg = await download(() => share('SVG'));
  expect(svg.suggestedFilename()).toBe('Launch flow.svg');
  expect(await readFile(await svg.path(), 'utf8')).toContain('Start');
  await share('PNG image');
  const pngDialog = page.getByRole('dialog', { name: 'Export PNG' });
  const png = await download(() => pngDialog.getByRole('button', { name: 'Export PNG' }).click());
  expect(png.suggestedFilename()).toBe('Launch flow.png');
  expect((await readFile(await png.path())).subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  await page.evaluate(() => { window.print = () => { window.__samplePrint = true; }; });
  await share('Print');
  expect(await page.evaluate(() => window.__samplePrint)).toBe(true);
  await share('Mermaid text');
  const mermaid = page.getByRole('dialog', { name: 'Export Mermaid' });
  await expect(mermaid.getByRole('status')).toContainText('closes a directed cycle');
  await expect(mermaid.getByRole('button', { name: 'Export with losses' })).toBeDisabled();
  await mermaid.getByRole('button', { name: 'Cancel' }).click();
  const copy = await download(() => share('LedgerBoard file'));
  expect(copy.suggestedFilename()).toBe('Launch flow.ledgerdraw');
  expect(await readFile(await copy.path(), 'utf8')).toContain('Launch flow');
  await page.goto('/?standalone#sample/diagram/site-map');
  await expect(page.getByTestId('topbar-title')).toHaveText('Site map');
  await share('Mermaid text');
  const text = await download(() => mermaid.getByRole('button', { name: 'Export with losses' }).click());
  expect(text.suggestedFilename()).toBe('Site map.mmd');
  expect(await readFile(await text.path(), 'utf8')).toContain('flowchart');
});

test('the reference screens stay quiet in the site and VS Code in both themes and at phone width', async ({ page }, testInfo) => {
  const flow = writeDiagram(exampleDiagram('launch-flow'));
  for (const [host, theme, phone] of ['site', 'vscode'].flatMap(host =>
    ['light', 'dark'].flatMap(theme => [false, true].map(phone => [host, theme, phone])))) {
    await page.emulateMedia({ colorScheme: theme });
    const viewport = phone ? { width: 390, height: 844 } : { width: 1280, height: 860 };
    if (host === 'site') {
      await page.setViewportSize(viewport);
      await page.goto('/?standalone#flow');
      await page.evaluate((scheme) => localStorage.setItem('ledgerboard.start.theme', scheme), theme);
      await page.reload();
    } else {
      await openDiagrams(page, { sidebar: false, viewport, seed: [{ path: 'Launch flow.ledgerdraw', source: flow }] });
      await page.evaluate((scheme) => {
        document.body.classList.toggle('vscode-dark', scheme === 'dark');
        document.body.classList.toggle('vscode-light', scheme === 'light');
      }, theme);
      await page.locator('#studioHome').getByRole('button', { name: /^Launch flow(?: |$)/ }).click();
    }
    await expect(page.locator('body')).toHaveClass(new RegExp(`vscode-${theme}`));
    await expect(page.getByTestId('topbar-title')).toHaveText('Launch flow');
    await expect(page.locator('#studioCanvas')).toBeVisible();
    await expect(page.locator('#studioInspector')).toBeHidden();
    await expect(page.locator('#studioLibraryPanel')).toBeVisible();
    await expect(page.locator('#studioScene')).toContainText('Ready?');
    await expect.poll(() => page.evaluate(() => [...document.querySelectorAll('[style*="view-transition-name"]')].length)).toBe(0);
    await expect.poll(() => page.evaluate(() => document.getAnimations().filter((animation) => animation.playState === 'running' && animation.effect?.getTiming().iterations !== Infinity).length)).toBe(0);
    await expect.poll(() => page.locator('#studioCanvasHost').getAttribute('data-view-animating')).toBeNull();
    const drawnWidth = await page.evaluate(() => {
      const start = document.querySelector('#studioScene [data-object-id="start"]').getBoundingClientRect();
      const launch = document.querySelector('#studioScene [data-object-id="launch"]').getBoundingClientRect();
      return launch.right - start.left;
    });
    if (phone) expect(drawnWidth).toBeGreaterThanOrEqual(340);
    const controls = await page.evaluate(() => {
      const root = document.getElementById('diagramsView');
      return [...root.querySelectorAll('button, input, select, textarea, [role="tab"]')].filter((node) => {
        const box = node.getBoundingClientRect();
        if (!box.width || !box.height || getComputedStyle(node).visibility === 'hidden') return false;
        const x = box.x + box.width / 2;
        const y = box.y + box.height / 2;
        return x >= 0 && y >= 0 && x < window.innerWidth && y < window.innerHeight && node.contains(document.elementFromPoint(x, y));
      }).length;
    });
    console.info(`STUDIO_REFERENCE ${host} ${theme} ${phone ? 'phone' : 'desktop'} ${controls}`);
    expect(controls).toBeLessThanOrEqual(60);
    const name = `${host}-${theme}-${phone ? 'phone' : 'desktop'}.png`;
    const output = process.env.LEDGERBOARD_STUDIO_SCREENSHOTS;
    await page.screenshot({ path: output ? join(output, name) : testInfo.outputPath(name), animations: 'disabled' });
  }
});

test('VS Code keeps the studio and its lines readable in light, dark and both high contrast themes', async ({ page }) => {
  const flow = writeDiagram(exampleDiagram('launch-flow'));
  const errors = await openDiagrams(page, { sidebar: false, viewport: { width: 1280, height: 860 },
    seed: [{ path: 'Launch flow.ledgerdraw', source: flow }] });
  await page.locator('#studioHome').getByRole('button', { name: /^Launch flow(?: |$)/ }).click();
  const host = page.locator('#studioCanvasHost');
  const line = page.locator('#studioScene [data-object-id="start-ready"]').locator('polyline:not(.diagram-hit), path:not(.diagram-hit)').first();
  for (const [theme, scheme, forced] of [
    ['vscode-light', 'light', false], ['vscode-dark', 'dark', false],
    ['vscode-high-contrast', 'dark', true], ['vscode-high-contrast-light', 'light', true],
  ]) {
    await page.emulateMedia({ colorScheme: scheme, forcedColors: forced ? 'active' : 'none' });
    await page.evaluate((name) => {
      document.body.classList.remove('vscode-light', 'vscode-dark', 'vscode-high-contrast', 'vscode-high-contrast-light');
      document.body.classList.add(name);
      if (name === 'vscode-high-contrast-light') document.body.classList.add('vscode-high-contrast');
    }, theme);
    await expect(page.getByTestId('topbar-share')).toHaveText('Share');
    await expect(host).toBeVisible();
    if (forced) {
      await expect(host).toHaveAttribute('data-forced-colors');
      await expect(page.locator('#studioScene')).toHaveCSS('forced-color-adjust', 'none');
      const system = await page.evaluate(() => {
        const probe = document.createElement('span');
        probe.style.color = 'CanvasText';
        document.body.append(probe);
        const color = getComputedStyle(probe).color;
        probe.remove();
        return color;
      });
      await expect(line).toHaveCSS('stroke', system);
    } else {
      await expect(host).not.toHaveAttribute('data-forced-colors');
      await expect(line).toHaveCSS('stroke', scheme === 'dark' ? 'rgb(230, 233, 239)' : 'rgb(23, 32, 42)');
    }
  }
  expect(errors).toEqual([]);
});

test('a placed boundary keeps its size for the first service and grows at an edge in one undo', async ({ page }) => {
  await openCanvas(page, { doc: emptyDiagram(), view: HOME_VIEW });
  const palette = page.locator('#studioLibraryPanel');
  const section = (name) => palette.getByRole('button', { name, exact: true });
  await palette.getByRole('tab', { name: 'Azure', exact: true }).click();
  const boundary = await drop(page, section('Virtual network'), [210, 210]);
  expect(boundary.box).toEqual([60, 120, 300, 180]);
  const group = await page.evaluate(() => window.__studio.getState().selection[0]);
  await drop(page, section('Container Apps'), [176, 212]);
  const frame = () => page.evaluate((id) => {
    const { page } = window.__studio.getState();
    return page.objects[page.objects[id].members[0]].box;
  }, group);
  expect(await frame()).toEqual([60, 120, 300, 180]);
  await drop(page, section('PostgreSQL'), [336, 212]);
  const edge = await page.evaluate(() => window.__studio.getState().selection[0]);
  expect(await frame()).toEqual([60, 120, 356, 180]);
  await expect.poll(() => page.evaluate((id) => {
    const { page } = window.__studio.getState();
    return page.objects[id].members.length;
  }, group)).toBe(3);
  await page.keyboard.press('Control+z');
  expect(await frame()).toEqual([60, 120, 300, 180]);
  expect(await page.evaluate((id) => {
    const { page } = window.__studio.getState();
    return Object.hasOwn(page.objects, id);
  }, edge)).toBe(false);
  await page.evaluate((id) => window.__studio.setSelection([id]), group);
  if (!await page.locator('#studioInspector').isVisible()) {
    await page.locator('#studioSelectionToolbar').getByRole('button', { name: 'Format', exact: true }).click();
  }
  await showArrange(page);
  await page.locator('#studioInspector').getByRole('button', { name: 'Fit to contents', exact: true }).click();
  await expect.poll(frame).toEqual([96, 104, 160, 184]);
});

test('new shapes and arrows have the example style but plain pages and chosen defaults still win', async ({ page }) => {
  await openCanvas(page, { doc: emptyDiagram(), view: HOME_VIEW });
  const insert = (ref, box) => page.evaluate(({ ref, box }) => {
    const store = window.__studio;
    store.insertShape(ref, { box });
    const { page, selection } = store.getState();
    return page.objects[selection[0]];
  }, { ref, box });
  const first = await insert('rect', [0, 0, 120, 60]);
  expect(first.style).toMatchObject({ stroke: '#2c2941', strokeWidth: 2, fontSize: 16, fontWeight: 'bold', cornerRadius: 8 });
  const second = await insert('rect', [240, 0, 120, 60]);
  const arrow = await page.evaluate(() => {
    const store = window.__studio;
    const ids = Object.keys(store.getState().page.objects);
    store.connect(ids[0], ids[1]);
    const { page, selection } = store.getState();
    return page.objects[selection[0]];
  });
  expect(second.style).toMatchObject({ strokeWidth: 2, fontWeight: 'bold' });
  expect(arrow.style).toMatchObject({ strokeWidth: 2, arrowEnd: 'arrow', cornerRadius: 8 });
  await page.evaluate(() => window.__studio.setDefaults({ strokeWidth: 4, fontWeight: 'normal' }));
  const chosen = await insert('rect', [480, 0, 120, 60]);
  expect(chosen.style).toMatchObject({ strokeWidth: 4, fontWeight: 'normal' });

  await page.evaluate(() => window.__studio.setDefaults({ strokeWidth: null, fontWeight: null }));
  await openCanvas(page, { doc: simpleDiagram(), view: HOME_VIEW });
  const plain = await insert('rect', [480, 160, 120, 60]);
  expect(plain.style?.strokeWidth ?? 1).toBe(1);
  expect(plain.style?.fontWeight ?? 'normal').toBe('normal');
});

test('quick shapes and Group edit their label on pointer insertion but keyboard insertion stays as it was', async ({ page }) => {
  await openCanvas(page, { doc: emptyDiagram(), view: HOME_VIEW });
  const palette = page.locator('#studioLibraryPanel');
  const box = palette.getByRole('button', { name: 'Box', exact: true });
  const editor = page.locator('#studioTextInput');
  await box.click();
  await expect(editor).toBeFocused();
  await page.keyboard.type('Order');
  await page.keyboard.press('Enter');
  await expect.poll(() => page.evaluate(() => {
    const { page, selection } = window.__studio.getState();
    return page.objects[selection[0]]?.text;
  })).toBe('Order');
  await box.focus();
  await box.press('Enter');
  await expect(editor).toBeHidden();
  await expect(box).toBeFocused();
  await palette.getByRole('button', { name: 'Group', exact: true }).click();
  await expect(editor).toBeFocused();
  await page.keyboard.type('Network');
  await page.keyboard.press('Enter');
  await expect.poll(() => page.evaluate(() => {
    const { page, selection } = window.__studio.getState();
    return page.objects[page.objects[selection[0]].members[0]]?.text;
  })).toBe('Network');
  await expect(editor).toBeHidden();
  await palette.getByRole('button', { name: 'Box', exact: true }).click();
  await expect(editor).toBeFocused();
  await page.keyboard.type('Source');
  await page.keyboard.press('Enter');
  await page.getByTestId('studio-connect-east').click();
  await expect(editor).toBeFocused();
  await page.keyboard.type('Next');
  await page.keyboard.press('Enter');
  const clone = await page.evaluate(() => {
    const { page, selection } = window.__studio.getState();
    return { text: page.objects[selection[0]].text, style: page.objects[selection[0]].style };
  });
  expect(clone.text).toBe('Next');
  expect(clone.style).toMatchObject({ strokeWidth: 2, fontWeight: 'bold', cornerRadius: 8 });
});

test('service connections use icon ports for the arrow tool and visible dots', async ({ page }) => {
  await openCanvas(page, { doc: emptyDiagram(), view: HOME_VIEW });
  const [first, second] = await page.evaluate(() => {
    const store = window.__studio;
    store.insertShape('services.container', { box: [0, 0, 112, 104], text: 'Container Apps' });
    const first = store.getState().selection[0];
    store.insertShape('services.database', { box: [320, 0, 112, 104], text: 'PostgreSQL' });
    const second = store.getState().selection[0];
    store.setSelection([first]);
    return [first, second];
  });
  const east = page.getByTestId('studio-connect-east');
  await expect(east).toBeVisible();
  const expected = await toClient(page, 92, 32);
  const dot = await east.boundingBox();
  expect(dot.y + dot.height / 2).toBeCloseTo(expected.y, 0);
  await page.getByRole('button', { name: /^Arrow \(/ }).click();
  const from = await toClient(page, 56, 32);
  const to = await toClient(page, 376, 32);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await page.mouse.up();
  const ends = await page.evaluate(([first, second]) => {
    const { page } = window.__studio.getState();
    const arrow = Object.values(page.objects).find((object) => object.kind === 'arrow');
    return {
      from: arrow.from, to: arrow.to,
      start: window.LedgerBoardDiagram.nodeEndpoint(page.objects[first], arrow.from[1], [376, 32]),
      end: window.LedgerBoardDiagram.nodeEndpoint(page.objects[second], arrow.to[1], [56, 32]),
    };
  }, [first, second]);
  expect(ends.from).toEqual([first, 'auto']);
  expect(ends.to).toEqual([second, 'auto']);
  expect(ends.start).toMatchObject({ x: 92, y: 32 });
  expect(ends.end).toMatchObject({ x: 340, y: 32 });
});
