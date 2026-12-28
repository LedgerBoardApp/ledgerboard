import { expect, test } from '@playwright/test';
import { createRequire } from 'node:module';

import { makeZip } from '../../fixtures/project-files.js';
import { shapePackFixture } from '../../fixtures/diagram-fixtures.js';
import { writeDiagram } from '../../../src/webview/diagram-codec.mjs';
import { createBundle } from '../harness/bundle.mjs';
import { columnCardIds, openBoard, setHarnessTheme } from './helpers.mjs';
import { emptyDiagram, openCanvas, pageOrder, waitForAdded } from './studio-canvas-fixture.mjs';
import { diagramSource } from './studio-chrome-fixture.mjs';
import { chooseFromMenu, exports, openSeeded, openStudio } from './studio-persistence-helpers.mjs';

const model = createRequire(import.meta.url)('../../../src/webview/board-model.js');
const zipDeadline = 15_000;
const ticket = (page, id) => page.locator(`[data-card-id="${id}"]`);

test.describe.configure({ retries: 0 });

test.beforeEach(async ({ page, colorScheme }) => {
  await setHarnessTheme(page, colorScheme);
});

test('a ticket lands when released immediately after entering its nested contents', async ({ page }) => {
  await openBoard(page);
  const result = await page.evaluate(() => {
    const source = document.querySelector('[data-card-id="AO-002"]');
    const target = document.querySelector('[data-card-id="AO-001"] h3');
    const transfer = new DataTransfer();
    source.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: transfer }));
    const y = target.getBoundingClientRect().top + 1;
    const enter = target.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, clientY: y, dataTransfer: transfer }));
    const drop = target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, clientY: y, dataTransfer: transfer }));
    source.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: transfer }));
    return [enter, drop];
  });
  expect(result).toEqual([false, false]);
  expect(await columnCardIds(page, 'inbox')).toEqual(['AO-002', 'AO-001']);
});

test('a library shape still lands when WebKit hides its drag MIME types', async ({ page }) => {
  await openCanvas(page);
  const before = await pageOrder(page);
  const result = await page.evaluate(() => {
    const item = document.querySelector('.studio-lib-item[data-ref="basic.diamond"]') || document.querySelector('.studio-lib-item[data-ref="diamond"]');
    const host = document.getElementById('studioCanvasHost');
    if (!item || !host) throw new Error('The library shape and canvas must be mounted.');
    const transfer = new DataTransfer();
    item.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: transfer }));
    const get = transfer.getData.bind(transfer);
    Object.defineProperty(transfer, 'types', { get: () => [] });
    Object.defineProperty(transfer, 'getData', { value: (type) => type.startsWith('application/x-ledgerboard') ? '' : get(type) });
    const rect = host.getBoundingClientRect();
    const point = { clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 };
    const enter = host.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: transfer, ...point }));
    const drop = host.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer, ...point }));
    item.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: transfer }));
    return [enter, drop];
  });
  expect(result).toEqual([false, false]);
  const [shape] = await waitForAdded(page, before, 1);
  expect(shape.kind).toBe('diamond');
});

test('PNG export paints the centre of an isolated SVG image in every engine', async ({ page }) => {
  await openStudio(page);
  const art = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><defs><linearGradient id="g"><stop stop-color="#123456"/></linearGradient><clipPath id="c"><path d="M0 0h64v64H0z"/></clipPath><mask id="m"><path fill="white" d="M0 0h64v64H0z"/></mask></defs><style>.same{fill:url(#g)}</style><path class="same" clip-path="url(#c)" mask="url(#m)" d="M0 0h64v64H0z"/></svg>';
  const pack = shapePackFixture('pixel', { shapes: [{ id: 'icon', name: 'Pixel', category: 'items', keywords: [], size: [64, 88], geometry: [{ svg: art }] }] });
  await page.evaluate((source) => {
    window.ledgerboardHarness.seedDiagramPacks([{ name: 'pixel.ledgerpack.json', source }]);
    window.ledgerboardHarness.signalDiagramTreeChange();
  }, JSON.stringify(pack));
  const document = emptyDiagram();
  document.pages.p1.objects = { icon: { kind: 'shape', shape: 'pixel.icon', box: [0, 0, 64, 88] } };
  document.pages.p1.order = ['icon'];
  await openSeeded(page, 'Pixel.ledgerdraw', writeDiagram(document));
  await expect(page.locator('#studioScene image')).toHaveCount(1);
  await chooseFromMenu(page, 'topbar-share', 'PNG image');
  const dialog = page.getByRole('dialog', { name: 'Export PNG' });
  await dialog.getByRole('button', { name: 'Export PNG' }).click();
  await expect.poll(async () => (await exports(page)).length).toBe(1);
  const [result] = await exports(page);
  expect(result.format).toBe('png');
  const pixel = await page.evaluate(async (source) => {
    const image = new window.Image();
    image.src = `data:image/png;base64,${source}`;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    return [...context.getImageData(52, 52, 1, 1).data];
  }, result.source);
  expect(pixel).toEqual([18, 52, 86, 255]);
});

test('the project picker and global file drop work without a folder chooser', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(window, 'showDirectoryPicker', { configurable: true, value: undefined }));
  await page.goto('/?standalone');
  await page.locator('#landingOpenMenuButton').click();
  await expect(page.locator('#projectPlaceComputer')).toContainText('Pick a ZIP copy or the files of a project');
  const chooser = page.waitForEvent('filechooser');
  await page.locator('#projectPlaceComputer').click();
  const bundle = createBundle(model);
  await (await chooser).setFiles([
    { name: 'BOARD.md', mimeType: 'text/markdown', buffer: Buffer.from(bundle.boardSource) },
    { name: 'KANBAN-CONFIG.md', mimeType: 'text/markdown', buffer: Buffer.from(bundle.configSource) },
    { name: 'KANBAN-HISTORY.md', mimeType: 'text/markdown', buffer: Buffer.from(bundle.historySource) },
  ]);
  await expect(page.locator('.kanban-card')).toHaveCount(6);
  await expect(page.locator('#saveStatePhrase')).toHaveText('Only in this browser');
  await page.locator('#startHomeLink').click();
  await expect(page.locator('#startHome')).toBeVisible();
  const accepted = await page.evaluate(() => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(['not a project'], 'notes.txt'));
    return document.querySelector('#startHome').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
  });
  expect(accepted).toBe(false);
  await expect(page.locator('#toastRegion')).toContainText('Drop a LedgerBoard diagram');
  await expect(page.locator('#startHome')).toBeVisible();
});

test('a picked ZIP opens its linked ticket picture in every browser', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(window, 'showDirectoryPicker', { configurable: true, value: undefined }));
  await page.addInitScript(() => {
    let links;
    Object.defineProperty(window, 'LedgerBoardDiagramLinks', {
      configurable: true,
      get: () => links,
      set(value) {
        links = value;
        const create = value.create;
        value.create = (...options) => {
          const api = create(...options);
          const start = api.start;
          api.start = (identity, ...rest) => {
            if (window.__ticketLinkStarts) window.__ticketLinkStarts.push(typeof identity === 'string' ? identity : identity === null ? null : 'object');
            return start(identity, ...rest);
          };
          return api;
        };
      },
    });
  });
  await page.goto('/?standalone');
  await page.locator('#landingOpenMenuButton').click();
  const bundle = createBundle(model);
  const archive = makeZip([
    { name: 'BOARD.md', source: bundle.boardSource },
    { name: 'KANBAN-CONFIG.md', source: bundle.configSource },
    { name: 'KANBAN-HISTORY.md', source: bundle.historySource },
    { name: 'diagrams/Beds.ledgerdraw', source: diagramSource('beds', 'Beds', { tickets: ['AO-001'] }) },
  ]);
  const chooser = page.waitForEvent('filechooser');
  await page.locator('#projectPlaceComputer').click();
  await page.evaluate(() => { window.__ticketLinkStarts = []; });
  await (await chooser).setFiles({ name: 'garden.zip', mimeType: 'application/zip', buffer: archive });
  await expect(page.locator('.kanban-card')).toHaveCount(6, { timeout: zipDeadline });
  await expect(ticket(page, 'AO-001').locator('..').locator('.card-linked-preview .diagram-picture-art svg')).toBeVisible({ timeout: zipDeadline });
  const opened = await page.evaluate(async () => {
    const store = window.LedgerBoardProjectStorage.createStore(window.indexedDB);
    const project = await store.active();
    return {
      files: (await store.entries(project.id)).map((entry) => entry.path).filter((path) => path.startsWith('diagrams/')),
      project: project.id, starts: window.__ticketLinkStarts,
    };
  });
  expect(opened.files).toEqual(['diagrams/Beds.ledgerdraw']);
  expect(opened.starts.length).toBeGreaterThan(0);
  expect(opened.starts.every((identity) => identity === opened.project)).toBe(true);
});

for (const [name, hash] of [['Home', ''], ['the board', '#board'], ['diagrams', '#diagrams']]) {
  test(`a ZIP drop is taken before the app script in every browser on ${name}`, async ({ page }) => {
    const bundle = createBundle(model);
    const archive = [...makeZip([
      { name: 'BOARD.md', source: bundle.boardSource },
      { name: 'KANBAN-CONFIG.md', source: bundle.configSource },
      { name: 'KANBAN-HISTORY.md', source: bundle.historySource },
    ])];
    await page.route(/\/\?standalone(?:=1)?$/, async (route) => {
      const response = await route.fetch();
      const html = await response.text();
      const marker = html.match(/<script nonce="[^"]+" data-ledgerboard-module="app">/)?.[0];
      expect(marker).toBeTruthy();
      const nonce = marker.match(/nonce="([^"]+)"/)[1];
      const early = `<script nonce="${nonce}">{
        const transfer = new DataTransfer();
        transfer.items.add(new File([new Uint8Array(${JSON.stringify(archive)})], 'early.zip', { type: 'application/zip' }));
        window.__earlyFileEvents = ['dragenter', 'dragover', 'drop'].map((type) => {
          const event = new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer });
          document.body.dispatchEvent(event);
          return event.defaultPrevented;
        });
        window.__earlyFileReady = document.body.dataset.entryReady || '';
      }</script>`;
      await route.fulfill({ response, body: html.replace(marker, early + marker) });
    });
    await page.goto(`/?standalone${hash}`);
    expect(await page.evaluate(() => window.__earlyFileEvents)).toEqual([true, true, true]);
    expect(await page.evaluate(() => window.__earlyFileReady)).toBe('');
    await expect(page.locator('.kanban-card')).toHaveCount(6, { timeout: zipDeadline });
    await expect(page.locator('#saveStatePhrase')).toHaveText('Only in this browser');
  });
}

test('an external file drag stops the Home demo from replacing its target', async ({ page }) => {
  await page.addInitScript(() => {
    const set = window.setTimeout.bind(window);
    const clear = window.clearTimeout.bind(window);
    let timer = null;
    window.setTimeout = (callback, delay, ...args) => {
      if (delay !== 1600) return set(callback, delay, ...args);
      timer = { callback, args, id: -1600 };
      return timer.id;
    };
    window.clearTimeout = (id) => {
      if (timer?.id === id) timer = null;
      clear(id);
    };
    window.__landingAutoplay = {
      pending: () => Boolean(timer),
      fire: () => {
        if (!timer) return false;
        const next = timer;
        timer = null;
        next.callback(...next.args);
        return true;
      },
    };
  });
  await page.goto('/?standalone');
  const target = page.locator('#landingBoard [data-demo-card-id="AO-006"]');
  await expect(target).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.__landingAutoplay.pending())).toBe(true);
  const bundle = createBundle(model);
  const archive = [...makeZip([
    { name: 'BOARD.md', source: bundle.boardSource },
    { name: 'KANBAN-CONFIG.md', source: bundle.configSource },
    { name: 'KANBAN-HISTORY.md', source: bundle.historySource },
  ])];
  const enter = await page.evaluate((archive) => {
    const target = document.querySelector('#landingBoard [data-demo-card-id="AO-006"]');
    const transfer = new DataTransfer();
    transfer.items.add(new File([new Uint8Array(archive)], 'copy.zip', { type: 'application/zip' }));
    window.__homeFileDrag = { target, transfer };
    const event = new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: transfer });
    target.dispatchEvent(event);
    return event.defaultPrevented;
  }, archive);
  expect(enter).toBe(true);
  await page.evaluate(() => window.__landingAutoplay.fire());
  const events = await page.evaluate(() => {
    const { target, transfer } = window.__homeFileDrag;
    const connected = target.isConnected;
    const results = ['dragover', 'drop'].map((type) => {
      const event = new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer });
      target.dispatchEvent(event);
      return event.defaultPrevented;
    });
    return { connected, results };
  });
  expect(events).toEqual({ connected: true, results: [true, true] });
  await expect(page.locator('.kanban-card')).toHaveCount(6, { timeout: zipDeadline });
});

test('a picked project with a missing comma names the config file and its physical line', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(window, 'showDirectoryPicker', { configurable: true, value: undefined }));
  await page.goto('/?standalone');
  await page.locator('#landingOpenMenuButton').click();
  const bundle = createBundle(model);
  const broken = bundle.configSource.replace('"version": 1,', '"version": 1');
  const line = broken.split('\n').findIndex((value) => value.includes('"version": 1')) + 1;
  const chooser = page.waitForEvent('filechooser');
  await page.locator('#projectPlaceComputer').click();
  await (await chooser).setFiles([
    { name: 'BOARD.md', mimeType: 'text/markdown', buffer: Buffer.from(bundle.boardSource) },
    { name: 'KANBAN-CONFIG.md', mimeType: 'text/markdown', buffer: Buffer.from(broken) },
    { name: 'KANBAN-HISTORY.md', mimeType: 'text/markdown', buffer: Buffer.from(bundle.historySource) },
  ]);
  await expect(page.locator('#welcomeTitle')).toHaveText(`KANBAN-CONFIG.md has a mistake in line ${line}`);
  await expect(page.locator('#welcomeCopy')).toContainText('A comma is missing at the end of this line.');
  await expect(page.locator('#welcomeLine')).toContainText('"version": 1');
  await expect(page.locator('#welcomeRetryButton')).toHaveText('Choose the files again');
  const retry = page.waitForEvent('filechooser');
  await page.locator('#welcomeRetryButton').click();
  await (await retry).setFiles([
    { name: 'BOARD.md', mimeType: 'text/markdown', buffer: Buffer.from(bundle.boardSource) },
    { name: 'KANBAN-CONFIG.md', mimeType: 'text/markdown', buffer: Buffer.from(bundle.configSource) },
    { name: 'KANBAN-HISTORY.md', mimeType: 'text/markdown', buffer: Buffer.from(bundle.historySource) },
  ]);
  await expect(page.locator('.kanban-card')).toHaveCount(6);
  const archive = [...makeZip([
    { name: 'BOARD.md', source: bundle.boardSource },
    { name: 'KANBAN-CONFIG.md', source: broken },
    { name: 'KANBAN-HISTORY.md', source: bundle.historySource },
  ])];
  expect(await page.evaluate((archive) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([new Uint8Array(archive)], 'broken.zip', { type: 'application/zip' }));
    return document.querySelector('#boardView').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
  }, archive)).toBe(false);
  const dialog = page.getByRole('dialog', { name: `KANBAN-CONFIG.md has a mistake in line ${line}` });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('pre')).toContainText('"version": 1');
  await expect(dialog).toContainText('Your current board is unchanged.');
  await expect(dialog.getByRole('button', { name: 'Choose the files again' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('.kanban-card')).toHaveCount(6);
});

test('the sample gallery keeps every toolbar button clear at tablet widths', async ({ page }) => {
  await page.goto('/?standalone#example');
  await expect(page.locator('#sampleFooter')).toBeVisible();
  await page.locator('#startDiagramsLink').click();
  await expect(page.locator('#studioHome')).toBeVisible();
  await expect(page.locator('.studio-home__filters')).toBeVisible();
  const widths = [[641, false], [768, false], [834, false], [1024, false], [1024, true], [1280, false], [1280, true]];
  for (const [width, folders] of widths) {
    await page.setViewportSize({ width, height: 820 });
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const sidebar = page.locator('#diagramsView');
    const button = page.locator('#studioHome [data-testid="home-folders"]');
    if ((await sidebar.getAttribute('data-sidebar') === 'expanded') !== folders) await button.click();
    await expect(sidebar).toHaveAttribute('data-sidebar', folders ? 'expanded' : 'collapsed');
    const layout = await page.evaluate(() => {
      const toolbar = document.querySelector('#studioHome .studio-home__toolbar');
      const bar = toolbar.getBoundingClientRect();
      const controls = [...toolbar.querySelectorAll('button, input')].filter((node) => node.checkVisibility()).map((node) => {
        const box = node.getBoundingClientRect();
        const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        return {
          name: node.getAttribute('aria-label') || node.textContent.trim(), left: box.left, right: box.right, top: box.top, bottom: box.bottom,
          covered: !node.contains(hit),
        };
      });
      const outside = controls.filter((control) => control.left < bar.left - 1 || control.right > bar.right + 1 || control.top < bar.top - 1 || control.bottom > bar.bottom + 1);
      const overlaps = [];
      for (const [index, left] of controls.entries()) {
        for (const right of controls.slice(index + 1)) {
          if (Math.min(left.right, right.right) - Math.max(left.left, right.left) > 1 && Math.min(left.bottom, right.bottom) - Math.max(left.top, right.top) > 1) {
            overlaps.push([left.name, right.name]);
          }
        }
      }
      const search = toolbar.querySelector('.studio-home__search').getBoundingClientRect();
      const add = toolbar.querySelector('[data-testid="home-new"]');
      const next = add.getBoundingClientRect();
      return {
        outside, overlaps, covered: controls.filter((control) => control.covered), search: search.width, add: next.width,
        row: Math.abs(search.top - next.top), text: add.scrollWidth - add.clientWidth,
      };
    });
    const at = `${width}px${folders ? ' with Folders' : ''}`;
    expect(layout.outside, `outside at ${at}`).toEqual([]);
    expect(layout.overlaps, `overlap at ${at}`).toEqual([]);
    expect(layout.covered, `covered at ${at}`).toEqual([]);
    expect(layout.search, `search at ${at}`).toBeGreaterThanOrEqual(199);
    expect(layout.add, `New at ${at}`).toBeGreaterThanOrEqual(100);
    expect(layout.row, `search and New at ${at}`).toBeLessThanOrEqual(1);
    expect(layout.text, `New text at ${at}`).toBeLessThanOrEqual(1);
  }
});
