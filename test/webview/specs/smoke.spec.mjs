import { expect, test } from '@playwright/test';
import { createRequire } from 'node:module';

import { makeZip } from '../../fixtures/project-files.js';
import { createBundle } from '../harness/bundle.mjs';
import { openCanvas, pageOrder, waitForAdded } from './studio-canvas-fixture.mjs';
import { diagramSource } from './studio-chrome-fixture.mjs';
import {
  boardAction,
  boardSource,
  columnCardIds,
  dragCardTo,
  historySource,
  holdOrdinaryAutosave,
  openBoard,
  openCardDialog,
  quickAdd,
  saveNow,
  selectFilter,
  setHarnessTheme,
  waitForSaved,
} from './helpers.mjs';

const model = createRequire(import.meta.url)('../../../src/webview/board-model.js');
const zipDeadline = 15_000;

test.describe.configure({ retries: 0 });

const visibleCards = (page) => page.locator('.kanban-card:not(.is-filtered-out)');
const ticket = (page, id) => page.locator(`[data-card-id="${id}"]`);

function swapScope() {
  const info = test.info();
  return `${info.testId}-${info.repeatEachIndex}-${info.retry}`.replace(/[^\w-]/g, '-').slice(0, 80);
}

async function serveBuild(page, id, build) {
  const response = await page.request.post(`/__harness/pwa-swap?id=${id}&build=${build}`);
  expect(response.status(), `The harness rejected the ${build} build.`).toBe(204);
}

async function controller(page) {
  await page.evaluate(() => navigator.serviceWorker.ready);
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

async function findReplacement(page, id, build) {
  await serveBuild(page, id, build);
  await page.evaluate(async () => (await navigator.serviceWorker.getRegistration()).update());
  await expect.poll(() => page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    return Boolean(registration.waiting);
  })).toBe(true);
}

async function showColumn(page, column) {
  const tab = page.locator(`#mobileColumnTabs [data-column="${column}"]`);
  if (await tab.isVisible()) await tab.click();
  else await page.locator(`.kanban-column[data-column="${column}"]`).scrollIntoViewIfNeeded();
}

async function searchTickets(page, query) {
  const input = page.locator('#searchInput');
  if (await input.isHidden()) await page.locator('#showSearchButton').click();
  await input.fill(query);
}

async function ticketEvents(page, id) {
  const source = await historySource(page);
  return page.evaluate(({ source, id }) => window.LedgerBoardModel.parseHistory(source).events
    .filter((event) => event.card === id)
    .map(({ event, from, to, changes }) => ({
      event,
      ...(from ? { from } : {}),
      ...(to ? { to } : {}),
      ...(changes ? { changes } : {}),
    })), { source, id });
}

test.describe('board journeys across viewports and themes', () => {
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

  test('loads the fixture board and applies the configured viewport and host theme', async ({ page, colorScheme }, testInfo) => {
    await openBoard(page);

    expect(await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }))).toEqual(testInfo.project.use.viewport);
    expect(await page.evaluate(() => window.matchMedia('(prefers-color-scheme: dark)').matches)).toBe(colorScheme === 'dark');
    await expect(page.locator('body')).toHaveClass(new RegExp(`vscode-${colorScheme}`));
    expect(await page.locator('body').evaluate((body) => {
      const style = getComputedStyle(body);
      return { scheme: style.colorScheme, paper: style.backgroundColor };
    })).toEqual({ scheme: colorScheme, paper: colorScheme === 'dark' ? 'oklch(0.182 0.014 290)' : 'rgb(255, 255, 255)' });

    await expect(page.locator('#boardView')).toBeVisible();
    await expect(page.locator('#boardTitle')).toHaveText('Harness board');
    await expect(page.locator('.column-title-text')).toHaveText(['Inbox', 'Next', 'Doing', 'Review / Blocked', 'Done']);
    await expect(page.locator('.kanban-card')).toHaveCount(6);
    await expect(page.locator('#statusTotal')).toHaveText('5 open tickets');
    expect(await page.evaluate(() => window.LedgerBoardModel.parseHistory(window.ledgerboardHarness.historySource()).events.length)).toBe(3);
    await expect(page.locator('#addCardButton')).toBeVisible();
    await expect(ticket(page, 'AO-004')).toContainText('Ship assignment history');

    const doing = page.locator('#mobileColumnTabs [data-column="doing"]');
    if (testInfo.project.use.viewport.width <= 760) {
      await expect(doing).toBeVisible();
      await expect(page.locator('#mobileColumnTabs [data-column="inbox"]')).toHaveAttribute('aria-pressed', 'true');
      await expect(doing).toHaveAttribute('aria-pressed', 'false');
      await doing.click();
      await expect(doing).toHaveAttribute('aria-pressed', 'true');
    } else {
      await expect(doing).toBeHidden();
    }
  });

  test('creates, edits, moves, saves and reopens a ticket with matching Markdown and history', async ({ page }) => {
    await openBoard(page);
    await holdOrdinaryAutosave(page);
    await quickAdd(page, 'Validate viewport journeys', {
      description: 'Record the ticket state across themes.',
    });
    await saveNow(page);
    await openCardDialog(page, 'AO-007');
    await page.locator('#cardArea').selectOption('internal');
    await page.locator('#cardAssignee').selectOption('priya-shah');
    await page.locator('#cardPanelClose').click();

    await showColumn(page, 'inbox');
    await expect(ticket(page, 'AO-007')).toContainText('Validate viewport journeys');
    await expect(ticket(page, 'AO-007')).toContainText('Priya Shah');
    expect(await columnCardIds(page, 'inbox')).toEqual(['AO-001', 'AO-002', 'AO-007']);
    await saveNow(page);
    expect(await boardSource(page)).toContain('- [ ] AO-007 — Validate viewport journeys · P2 · area:internal');
    expect(await ticketEvents(page, 'AO-007')).toEqual([
      { event: 'created', to: 'inbox' }, { event: 'updated', to: 'inbox', changes: ['area', 'assignee'] },
    ]);

    await openCardDialog(page, 'AO-007');
    await page.locator('#cardTitle').fill('Verify viewport journeys');
    await page.locator('#cardDescription').fill('Keep the saved ticket and history after reopening.');
    await page.locator('#cardPriority').selectOption('P1');
    await page.locator('#cardAssignee').selectOption('maya-chen');
    await page.locator('#cardPanelClose').click();
    await expect(ticket(page, 'AO-007')).toContainText('Verify viewport journeys');
    await expect(ticket(page, 'AO-007')).toContainText('Maya Chen');
    await saveNow(page);
    expect(await boardSource(page)).toContain('- [ ] AO-007 — Verify viewport journeys · P1 · area:internal');
    expect(await boardSource(page)).toContain('    - **Description:** Keep the saved ticket and history after reopening.');

    await openCardDialog(page, 'AO-007');
    await page.locator('#cardColumn').selectOption('doing');
    await page.locator('#cardPanelClose').click();
    await expect(page.locator('.card-list[data-column="doing"] [data-card-id="AO-007"]')).toHaveCount(1);
    expect(await columnCardIds(page, 'doing')).toEqual(['AO-004', 'AO-007']);
    await waitForSaved(page);
    expect(await boardSource(page)).toMatch(/## Doing[\s\S]*AO-004[\s\S]*AO-007[\s\S]*## Review/);

    await showColumn(page, 'doing');
    await dragCardTo(page, 'AO-007', 'done');
    await showColumn(page, 'done');
    await expect(ticket(page, 'AO-007')).toHaveClass(/is-complete/);
    expect(await columnCardIds(page, 'done')).toEqual(['AO-006', 'AO-007']);
    expect(await columnCardIds(page, 'doing')).toEqual(['AO-004']);
    await waitForSaved(page);

    const savedBoard = await boardSource(page);
    const savedHistory = await historySource(page);
    expect(savedBoard).toMatch(/## Done[\s\S]*AO-006[\s\S]*- \[x\] AO-007 — Verify viewport journeys · P1 · area:internal/);
    expect(await ticketEvents(page, 'AO-007')).toEqual([
      { event: 'created', to: 'inbox' },
      { event: 'updated', to: 'inbox', changes: ['area', 'assignee'] },
      { event: 'updated', to: 'inbox', changes: ['title', 'description', 'priority', 'assignee'] },
      { event: 'moved', from: 'inbox', to: 'doing' },
      { event: 'moved', from: 'doing', to: 'done' },
    ]);
    await expect(page.locator('#lastLoadedLabel')).toHaveText(/^Saved /);

    await boardAction(page, '#reloadButton');
    await expect(page.locator('#lastLoadedLabel')).toHaveText(/^Loaded /);
    await waitForSaved(page);
    await showColumn(page, 'done');
    await expect(ticket(page, 'AO-007')).toContainText('Verify viewport journeys');
    await expect(ticket(page, 'AO-007')).toHaveClass(/is-complete/);
    expect(await columnCardIds(page, 'done')).toEqual(['AO-006', 'AO-007']);
    expect(await boardSource(page)).toBe(savedBoard);
    expect(await historySource(page)).toBe(savedHistory);
    await openCardDialog(page, 'AO-007');
    await expect(page.locator('#cardTitle')).toHaveValue('Verify viewport journeys');
    await expect(page.locator('#cardDescription')).toHaveValue('Keep the saved ticket and history after reopening.');
    await expect(page.locator('#cardAssignee')).toHaveValue('maya-chen');
    await expect(page.locator('#cardColumn')).toHaveValue('done');
  });

  test('searches and filters tickets, then drills into analytics without changing persisted files', async ({ page }) => {
    await openBoard(page);
    const savedBoard = await boardSource(page);
    const savedHistory = await historySource(page);

    await searchTickets(page, 'assignment');
    await expect(visibleCards(page)).toHaveCount(1);
    await expect(visibleCards(page)).toHaveAttribute('data-card-id', 'AO-004');
    await expect(page.locator('#filterSummary')).toContainText('Search: assignment');
    await page.getByRole('button', { name: 'Remove filter: Search: assignment' }).click();
    await expect(visibleCards(page)).toHaveCount(6);

    await selectFilter(page, '#areaFilter', 'northstar');
    await expect(visibleCards(page)).toHaveCount(3);
    await expect(ticket(page, 'AO-004')).toHaveClass(/is-filtered-out/);
    await selectFilter(page, '#priorityFilter', 'P1');
    await expect(visibleCards(page)).toHaveCount(0);
    await expect(page.locator('#filterSummary')).toContainText('0 of 6 tickets');
    await page.locator('#filterApply').click();
    await page.getByRole('button', { name: 'Clear all' }).click();
    await expect(visibleCards(page)).toHaveCount(6);
    await expect(page.locator('#unsavedIndicator')).toBeHidden();

    await page.locator('#boardAnalyticsButton').click();
    await expect(page.locator('#analyticsOverview')).toBeVisible();
    await expect(page.locator('#analyticsScope')).toHaveText('Current board · All tickets');
    await expect(page.locator('#overviewCompletionCount')).toHaveText('1 of 6 tickets finished');
    await expect(page.locator('#overviewProgress strong')).toHaveText('17%');
    await expect(page.getByRole('button', { name: 'Inbox: 2 tickets' })).toBeVisible();
    await page.getByRole('button', { name: 'Done: 1 ticket' }).click();
    await expect(page.locator('#boardView')).toBeVisible();
    await expect(visibleCards(page)).toHaveCount(1);
    await expect(visibleCards(page)).toHaveAttribute('data-card-id', 'AO-006');
    await expect(page.locator('#filterSummary')).toContainText('1 of 6 tickets');
    await page.getByRole('button', { name: 'Remove filter: Done' }).click();
    await expect(visibleCards(page)).toHaveCount(6);

    await page.locator('#boardAnalyticsButton').click();
    await page.locator('#analyticsDetailedToggle').click();
    await expect(page.locator('#analyticsDetails')).toBeVisible();
    await expect(page.locator('#analyticsScope')).toHaveText('Current board · Reports');
    const filters = page.locator('#analyticsFiltersToggle');
    if (await filters.isVisible()) await filters.click();
    await page.locator('#analyticsArea').selectOption('northstar');
    await expect(page.locator('#analyticsHealthSummary')).toContainText('3 open');
    await page.locator('#analyticsArea').selectOption('');
    if (await filters.isVisible()) await filters.click();
    await page.locator('#statusChart .status-legend-item').filter({ hasText: 'Doing' }).click();
    await expect(page.locator('#analyticsDrilldown [data-analytics-card-id="AO-004"]')).toBeVisible();
    expect(await boardSource(page)).toBe(savedBoard);
    expect(await historySource(page)).toBe(savedHistory);
    await expect(page.locator('#unsavedIndicator')).toBeHidden();
  });
});

test('a first Pages visit never offers its own version on Home or in the app', async ({ page, colorScheme }) => {
  await page.emulateMedia({ colorScheme });
  for (const route of ['', '#board']) {
    const id = `${swapScope().slice(0, 70)}-${route ? 'board' : 'home'}`;
    await serveBuild(page, id, 'release-9.8.7');
    await page.goto(`/pwa-swap/${id}/${route}`);
    await controller(page);
    await expect(page.locator(route ? '#kanbanBoard' : '#startHome')).toBeVisible();
    const notices = page.locator('#ledgerboardUpdateNotice');
    const dot = page.locator(route ? '#boardActionsToggle' : '#tourBuildButton');
    await expect(notices).toBeHidden();
    await expect(dot).not.toHaveAttribute('data-update-available', 'true');
    await expect(notices).toHaveCount(1);
  }
});

test('a replacement for the running version is never offered while its metadata is delayed', async ({ page }) => {
  const id = swapScope();
  await serveBuild(page, id, 'release-9.8.7');
  await page.goto(`/pwa-swap/${id}/#board`);
  await controller(page);
  await page.evaluate(() => {
    const post = window.ServiceWorker.prototype.postMessage;
    window.__heldBuildReplies = [];
    window.ServiceWorker.prototype.postMessage = function (message, ...rest) {
      if (message?.type === 'ledgerboard:build-info' && this !== navigator.serviceWorker.controller) {
        window.__heldBuildReplies.push(() => post.call(this, message, ...rest));
      } else post.call(this, message, ...rest);
    };
  });
  await findReplacement(page, id, 'release-9.8.7-rebuilt');
  await expect.poll(() => page.evaluate(() => window.__heldBuildReplies.length)).toBeGreaterThan(0);
  await expect(page.locator('#ledgerboardUpdateNotice')).toBeHidden();
  await expect(page.locator('#boardActionsToggle')).not.toHaveAttribute('data-update-available', 'true');
  await page.evaluate(() => window.__heldBuildReplies.splice(0).forEach((reply) => reply()));
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(page.locator('#ledgerboardUpdateNotice')).toBeHidden();
  await expect(page.locator('#boardActionsToggle')).not.toHaveAttribute('data-update-available', 'true');
});

test('a real Pages update found in an earlier visit still offers the dot, notice and reload', async ({ page, context }) => {
  const id = swapScope();
  await serveBuild(page, id, 'release-9.8.7');
  await page.goto(`/pwa-swap/${id}/#board`);
  await controller(page);
  await expect(page.locator('#ledgerboardUpdateNotice')).toBeHidden();
  const keeper = await context.newPage();
  await keeper.goto(`/pwa-swap/${id}/#board`);
  await controller(keeper);
  await findReplacement(page, id, 'release-9.9.0');
  await expect(page.locator('#ledgerboardUpdateNotice')).toBeVisible();
  await expect(page.locator('#ledgerboardUpdateCopy')).toContainText('LedgerBoard 9.9.0 is ready. You are using LedgerBoard 9.8.7.');
  await expect(page.locator('#boardActionsToggle')).toHaveAttribute('data-update-available', 'true');
  await page.close();

  const next = await context.newPage();
  await next.goto(`/pwa-swap/${id}/#board`);
  await controller(next);
  await expect(next.locator('#ledgerboardUpdateNotice')).toBeVisible();
  await expect(next.locator('#ledgerboardUpdateCopy')).toContainText('LedgerBoard 9.9.0 is ready. You are using LedgerBoard 9.8.7.');
  await expect(next.locator('#boardActionsToggle')).toHaveAttribute('data-update-available', 'true');
  await expect(next.locator('#ledgerboardUpdateButton')).toHaveText('Reload to update');
  await next.locator('#ledgerboardUpdateButton').click();
  await expect(next.locator('#ledgerboardUpdatedNotice')).toContainText('now running LedgerBoard 9.9.0');
  await expect(next.locator('#ledgerboardUpdateNotice')).toBeHidden();
  await expect(next.locator('#boardActionsToggle')).not.toHaveAttribute('data-update-available', 'true');
  await keeper.close();
});

test('an open Pages tab still offers an update found by the browser', async ({ page }) => {
  await page.addInitScript(() => {
    const original = window.ServiceWorkerRegistration.prototype.update;
    window.__pagesUpdateCalls = 0;
    window.ServiceWorkerRegistration.prototype.update = function (...args) {
      window.__pagesUpdateCalls += 1;
      return original.apply(this, args);
    };
  });
  const id = swapScope();
  await serveBuild(page, id, 'release-9.8.7');
  await page.goto(`/pwa-swap/${id}/#board`);
  await controller(page);
  await expect(page.locator('#ledgerboardUpdateNotice')).toBeHidden();
  await page.evaluate(() => {
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('online'));
    document.dispatchEvent(new Event('visibilitychange'));
  });
  expect(await page.evaluate(() => window.__pagesUpdateCalls)).toBe(0);
  await serveBuild(page, id, 'release-9.9.0');
  await page.evaluate(async () => (await navigator.serviceWorker.getRegistration()).update());
  await expect(page.locator('#ledgerboardUpdateNotice')).toBeVisible();
  await expect(page.locator('#ledgerboardUpdateCopy')).toContainText('LedgerBoard 9.9.0 is ready. You are using LedgerBoard 9.8.7.');
  expect(await page.evaluate(() => window.__pagesUpdateCalls)).toBe(1);
});

test('opening a ticket by mouse never frames the panel, but keyboard focus still frames its controls', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openBoard(page);
  await ticket(page, 'AO-001').click();
  const panel = page.locator('#cardDialog');
  await expect(panel).toBeVisible();
  await expect(panel).toBeFocused();
  await expect(panel).toHaveCSS('outline-style', 'none');
  await expect(panel).toHaveCSS('outline-width', '0px');
  await page.keyboard.press('Tab');
  await expect(page.locator('#cardPanelMore')).toBeFocused();
  await expect(page.locator('#cardPanelMore')).toHaveCSS('outline-style', 'solid');
});
