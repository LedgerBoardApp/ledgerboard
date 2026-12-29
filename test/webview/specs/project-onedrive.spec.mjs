import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

import { expect, test } from '@playwright/test';

import fixture from '../../fixtures/project-onedrive.js';
import { boardAction, holdOrdinaryAutosave, openCardDialog, openSettings, quickAdd, waitForSaved } from './helpers.mjs';
import { simpleDiagram } from './studio-panels-fixture.mjs';
import { drawRectangle } from './studio-persistence-helpers.mjs';

const { install } = fixture;
const model = createRequire(import.meta.url)('../../../src/webview/board-model.js');

async function fake(page, options = {}) {
  await page.addInitScript({ content: `(${install.toString()})(window, ${JSON.stringify({ browser: true, ...options })});` });
}

async function sharedFake(page, drive) {
  await page.exposeFunction('__sharedProjectFetch', async (url, options) => {
    const reply = await drive.fetch(url, options);
    return { status: reply.status, headers: Object.fromEntries(reply.headers), body: await reply.text() };
  });
  await page.addInitScript({ content: `(${install.toString()})(window, { browser: true }); (() => {
    const local = window.fetch;
    window.fetch = async (url, options = {}) => {
      const address = new URL(url);
      if (!['graph.microsoft.com', 'fake-my.sharepoint.com', 'my.microsoftpersonalcontent.com'].includes(address.hostname)) return local(url, options);
      const reply = await window.__sharedProjectFetch(url, options);
      return new Response(reply.status === 204 ? null : reply.body, { status: reply.status, headers: reply.headers });
    };
  })();` });
}

async function newBoard(page) {
  await page.addInitScript(() => {
    window.__projectStartup = [];
    window.addEventListener('click', (event) => {
      if (event.target.closest?.('#addCardButton')) window.__projectStartup.push('click:new-board');
    }, true);
    window.addEventListener('message', (event) => { if (event.data?.type) window.__projectStartup.push(`received:${event.data.type}`); });
    window.addEventListener('error', (event) => window.__projectStartup.push(`error:${event.error?.name || 'error'}`));
    window.addEventListener('unhandledrejection', (event) => window.__projectStartup.push(`rejection:${event.reason?.name || 'rejection'}`));
  });
  await page.goto('/?standalone=1#board');
  await expect.poll(() => page.evaluate(() => Boolean(window.LedgerBoardSession && window.LedgerBoardProjectStorage))).toBe(true);
  await page.evaluate(() => {
    const host = window.acquireVsCodeApi();
    const post = host.postMessage;
    host.postMessage = (message) => {
      if (message?.type) window.__projectStartup.push(`sent:${message.type}`);
      return post(message);
    };
  });
  await page.locator('#addCardButton').click();
  await expect.poll(async () => {
    const text = await page.locator('#saveStatePhrase').textContent();
    if (text === 'Only in this browser') return text;
    const state = await page.evaluate(() => ({
      events: window.__projectStartup,
      view: document.getElementById('appShell').dataset.view,
      welcome: document.getElementById('welcomePanel').hidden,
      notice: document.getElementById('statusMessage').textContent,
    }));
    return `${text || '<empty>'} ${JSON.stringify(state)}`;
  }).toBe('Only in this browser');
  await expect(page.locator('#quickAddComposer')).toBeVisible();
}

async function choose(page, name = 'Project') {
  await page.locator('#draftSaveShortcut').click();
  await expect(page.locator('#projectPlaceDialog')).toBeVisible();
  const field = page.locator('#projectPlaceName');
  if (await field.isVisible()) await field.fill(name);
  await page.locator('#projectPlaceOneDrive').click();
}

async function saved(page, path) {
  await expect.poll(() => page.evaluate((path) => window.__projectDrive.files()[path], path)).toBeTruthy();
  await expect(page.locator('#saveStateLabel')).toHaveText('Saved to OneDrive');
}

function appFile(name) { return `Apps/LedgerBoard/${name}/BOARD.md`; }

async function folderPicker(page) {
  await page.addInitScript(() => {
    class Folder {
      constructor(name, path = '') { this.kind = 'directory'; this.name = name; this.path = path; this.files = new Map(); this.folders = new Map(); }
      async getFileHandle(name, options = {}) {
        if (!this.files.has(name) && options.create) {
          const folder = this;
          const handle = { kind: 'file', name, source: '', stamp: 0,
            async getFile() { return new File([this.source], name, { lastModified: this.stamp }); },
            async createWritable() {
              const file = this;
              return { async write(source) { file.next = String(source); }, async close() {
                const path = folder.path ? `${folder.path}/${name}` : name;
                if (window.__projectFolderFailure === path) { window.__projectFolderFailure = null; throw new Error('Interrupted copy'); }
                file.source = file.next ?? file.source; file.stamp++;
              }, async abort() { file.next = undefined; } };
            },
            async isSameEntry(other) { return this === other; },
          };
          this.files.set(name, handle);
          folder.files.set(name, handle);
        }
        if (!this.files.has(name)) throw new window.DOMException(name, 'NotFoundError');
        return this.files.get(name);
      }
      async getDirectoryHandle(name, options = {}) {
        if (!this.folders.has(name) && options.create) this.folders.set(name, new Folder(name, this.path ? `${this.path}/${name}` : name));
        if (!this.folders.has(name)) throw new window.DOMException(name, 'NotFoundError');
        return this.folders.get(name);
      }
      async removeEntry(name) { if (!this.files.delete(name) && !this.folders.delete(name)) throw new window.DOMException(name, 'NotFoundError'); }
      async *entries() { yield* [...this.folders, ...this.files]; }
      async *values() { for (const [, value] of this.entries()) yield value; }
      async *keys() { for (const [key] of this.entries()) yield key; }
      async isSameEntry(other) { return this === other; }
      async seed(name, source) { const handle = await this.getFileHandle(name, { create: true }); handle.source = source; handle.stamp++; }
      async source(path) {
        const parts = path.split('/');
        let folder = this;
        for (const part of parts.slice(0, -1)) folder = await folder.getDirectoryHandle(part);
        return (await (await folder.getFileHandle(parts.at(-1))).getFile()).text();
      }
    }
    window.__projectFolder = new Folder('Other board');
    Object.defineProperty(window, 'showDirectoryPicker', { configurable: true, value: async () => window.__projectFolder });
  });
}

async function seedFolder(page) {
  await page.evaluate(async () => {
    const bundle = window.LedgerBoardModel.createDraftBundle();
    for (const [name, source] of Object.entries({ 'BOARD.md': bundle.boardSource, 'KANBAN-CONFIG.md': bundle.configSource.replace('Untitled board', 'Other board'), 'KANBAN-HISTORY.md': bundle.historySource })) {
      await window.__projectFolder.seed(name, source);
    }
  });
}

async function activeProject(page) {
  return page.evaluate(async () => {
    const store = window.__specProjectStore ||= window.LedgerBoardProjectStorage.createStore(window.indexedDB);
    return (await store.active()).id;
  });
}

async function pagehideOnly(page) {
  await page.addInitScript(() => {
    const add = window.addEventListener;
    window.addEventListener = function (type, ...args) {
      if (type === 'beforeunload') return;
      return add.call(this, type, ...args);
    };
    const listen = document.addEventListener;
    document.addEventListener = function (type, listener, ...args) {
      if (type !== 'visibilitychange') return listen.call(this, type, listener, ...args);
      return listen.call(this, type, (event) => {
        if (document.visibilityState !== 'hidden') listener.call(this, event);
      }, ...args);
    };
  });
}

async function holdProjectSaves(page, release = false) {
  await page.evaluate((release) => {
    const api = window.acquireVsCodeApi();
    const post = api.postMessage;
    window.__heldProjectSaves = [];
    window.__releaseProjectSaves = () => { for (const message of window.__heldProjectSaves.splice(0)) post(message); };
    api.postMessage = (message) => {
      if (message.type !== 'projectSave') return post(message);
      else if (release) window.__heldProjectSaves.push(message);
    };
  }, release);
}

async function projectNotes(page, id) {
  return page.evaluate(async (id) => {
    const store = window.__specProjectStore ||= window.LedgerBoardProjectStorage.createStore(window.indexedDB);
    return store.pendingNotes(id);
  }, id);
}

async function projectVisual(page, testInfo, name) {
  if (!process.env.LEDGERBOARD_VISUAL) return;
  await page.evaluate(() => document.fonts.ready);
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: width === 1280 ? 860 : 844 });
    for (const theme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: theme });
      await page.evaluate((theme) => window.LedgerBoardEntry.theme(theme === 'dark'), theme);
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await page.screenshot({ path: testInfo.outputPath(`${name}-${width}-${theme}.png`) });
    }
  }
}

async function projectColors(page, text, background) {
  return page.evaluate(({ text, background }) => {
    const probe = document.createElement('span');
    probe.style.color = `var(${text})`;
    probe.style.backgroundColor = `var(${background})`;
    document.body.append(probe);
    const style = getComputedStyle(probe);
    const colors = { text: style.color, background: style.backgroundColor };
    probe.remove();
    return colors;
  }, { text, background });
}

async function cloudPixels(page, icon) {
  const screenshot = await icon.screenshot({ animations: 'disabled' });
  return page.evaluate(async (base64) => {
    const image = new window.Image(); image.src = `data:image/png;base64,${base64}`; await image.decode();
    const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
    const context = canvas.getContext('2d'); context.drawImage(image, 0, 0);
    const pixel = (x, y) => [...context.getImageData(Math.floor(image.width * x), Math.floor(image.height * y), 1, 1).data];
    return { corner: pixel(.05, .05), center: pixel(.5, .6) };
  }, screenshot.toString('base64'));
}

async function storedBoard(page, id) {
  return page.evaluate(async (id) => {
    const store = window.__specProjectStore ||= window.LedgerBoardProjectStorage.createStore(window.indexedDB);
    return store.read(id, 'BOARD.md');
  }, id);
}

async function dropBundle(page) {
  await page.evaluate(() => {
    const bundle = window.LedgerBoardModel.createDraftBundle();
    const transfer = new DataTransfer();
    for (const [name, source] of Object.entries({ 'BOARD.md': bundle.boardSource, 'KANBAN-CONFIG.md': bundle.configSource, 'KANBAN-HISTORY.md': bundle.historySource })) {
      transfer.items.add(new File([source], name, { type: 'text/markdown' }));
    }
    document.getElementById('startHome').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
  });
}

test('the last ticket description survives leaving before its debounce when Safari omits beforeunload', async ({ page }) => {
  await pagehideOnly(page);
  await page.goto('/?standalone');
  await page.locator('#startNewBoardButton').click();
  await expect(page.locator('#boardView')).toBeVisible();
  await quickAdd(page, 'Description survives');
  await waitForSaved(page);
  const id = await activeProject(page);
  await holdProjectSaves(page);
  await openCardDialog(page, 'AO-001');
  await page.locator('#cardDescription').fill('Typed just before leaving');
  await page.goto('about:blank');
  await page.goto('/?standalone#board');
  await expect(page.locator('.kanban-card').filter({ hasText: 'Description survives' })).toBeVisible();
  await openCardDialog(page, 'AO-001');
  await expect(page.locator('#cardDescription')).toHaveValue('Typed just before leaving');
  await expect.poll(() => projectNotes(page, id)).toEqual([]);
});

test('the last diagram stroke survives leaving before autosave when Safari omits beforeunload', async ({ page }) => {
  await pagehideOnly(page);
  await page.goto('/?standalone');
  await page.locator('#startNewDiagramButton').click();
  await expect(page.getByTestId('topbar-title-input')).toBeVisible();
  await page.getByTestId('topbar-title-input').fill('Stroke');
  await page.getByTestId('topbar-title-input').press('Enter');
  await expect(page.getByTestId('topbar-title')).toHaveText('Stroke');
  const address = page.url();
  const id = await activeProject(page);
  await page.evaluate(() => {
    const api = window.acquireVsCodeApi();
    const post = api.postMessage;
    api.postMessage = (message) => { if (message.type !== 'diagramSave') post(message); };
  });
  const stroke = await drawRectangle(page, [80, 80], [220, 160], 'Last stroke');
  await page.goto('about:blank');
  await page.goto(address);
  await expect(page.getByTestId('topbar-title')).toHaveText('Stroke');
  await expect.poll(() => page.evaluate((id) => window.LedgerBoardStudio?.store.getState().page?.objects[id]?.text, stroke)).toBe('Last stroke');
  await expect.poll(() => page.evaluate(async (id) => {
    const store = window.__specProjectStore ||= window.LedgerBoardProjectStorage.createStore(window.indexedDB);
    const file = (await store.entries(id)).find((item) => item.path === 'diagrams/Stroke.ledgerdraw');
    return Boolean(file?.source.includes('Last stroke')) && (await store.pendingNotes(id)).length === 0;
  }, id)).toBe(true);
});

test('a held diagram save plus a later stroke recovers as one drawing with both strokes', async ({ page }) => {
  await page.goto('/?standalone');
  await page.locator('#startNewDiagramButton').click();
  await expect(page.getByTestId('topbar-title-input')).toBeVisible();
  await page.getByTestId('topbar-title-input').fill('Held');
  await page.getByTestId('topbar-title-input').press('Enter');
  await expect(page.getByTestId('topbar-title')).toHaveText('Held');
  const id = await activeProject(page);
  await expect.poll(() => page.evaluate(async (id) => {
    const store = window.__specProjectStore ||= window.LedgerBoardProjectStorage.createStore(window.indexedDB);
    return (await store.entries(id)).some((item) => item.path === 'diagrams/Held.ledgerdraw');
  }, id)).toBe(true);
  const address = page.url();
  await page.evaluate(() => {
    const api = window.acquireVsCodeApi();
    const post = api.postMessage;
    window.__heldDiagram = [];
    api.postMessage = (message) => {
      if (message.type !== 'diagramSave') return post(message);
      if (window.__heldDiagram.length) return;
      window.__heldDiagram.push(message);
      return;
    };
  });
  const first = await drawRectangle(page, [80, 80], [220, 160], 'First held stroke');
  await expect.poll(() => page.evaluate(() => window.__heldDiagram?.length)).toBe(1);
  await page.evaluate(async (id) => {
    const message = window.__heldDiagram[0];
    const store = window.__specProjectStore ||= window.LedgerBoardProjectStorage.createStore(window.indexedDB);
    await store.write(id, 'diagrams/Held.ledgerdraw', message.source);
  }, id);
  const second = await drawRectangle(page, [240, 80], [380, 160], 'Second held stroke');
  await page.goto('about:blank');
  await page.goto(address);
  await expect(page.getByTestId('topbar-title')).toHaveText('Held');
  await expect.poll(() => page.evaluate(({ first, second }) => {
    const objects = window.LedgerBoardStudio?.store.getState().page?.objects ?? {};
    return [objects[first]?.text, objects[second]?.text];
  }, { first, second })).toEqual(['First held stroke', 'Second held stroke']);
  await expect.poll(() => page.evaluate(async (id) => {
    const store = window.__specProjectStore ||= window.LedgerBoardProjectStorage.createStore(window.indexedDB);
    return (await store.entries(id)).filter((file) => file.path.endsWith('.ledgerdraw')).map((file) => file.path);
  }, id)).toEqual(['diagrams/Held.ledgerdraw']);
});

test('a project drawing covered by a pending note does not prompt, but refused storage still does', async ({ page }) => {
  await page.goto('/?standalone');
  await page.locator('#startNewDiagramButton').click();
  await expect(page.getByTestId('topbar-title-input')).toBeVisible();
  await page.getByTestId('topbar-title-input').fill('Covered');
  await page.getByTestId('topbar-title-input').press('Enter');
  await expect(page.getByTestId('topbar-title')).toHaveText('Covered');
  await page.evaluate(() => {
    const api = window.acquireVsCodeApi();
    const post = api.postMessage;
    api.postMessage = (message) => { if (message.type !== 'diagramSave') return post(message); };
  });
  await drawRectangle(page, [80, 80], [220, 160], 'Covered stroke');
  const beforeunload = () => page.evaluate(() => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  });
  expect(await beforeunload()).toBe(false);
  await page.evaluate(() => {
    const set = window.Storage.prototype.setItem;
    window.Storage.prototype.setItem = function (key, value) {
      if (key.startsWith('pending:')) throw new window.DOMException('Refused', 'QuotaExceededError');
      return set.call(this, key, value);
    };
  });
  await drawRectangle(page, [240, 80], [380, 160], 'Not covered');
  expect(await beforeunload()).toBe(true);
});

test('a project board pending note suppresses beforeunload only when storage accepts it', async ({ page }) => {
  await page.goto('/?standalone');
  await page.locator('#startNewBoardButton').click();
  await expect(page.locator('#boardView')).toBeVisible();
  await quickAdd(page, 'Stored');
  await waitForSaved(page);
  await holdProjectSaves(page);
  const beforeunload = () => page.evaluate(() => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  });
  await quickAdd(page, 'Covered');
  expect(await beforeunload()).toBe(false);
  await page.evaluate(() => {
    const set = window.Storage.prototype.setItem;
    window.Storage.prototype.setItem = function (key, value) {
      if (key.startsWith('pending:')) throw new window.DOMException('Refused', 'QuotaExceededError');
      return set.call(this, key, value);
    };
  });
  await quickAdd(page, 'Refused');
  expect(await beforeunload()).toBe(true);
});

test('a damaged pending note is retained without blocking the stored project or the next tab note', async ({ page }) => {
  const warnings = [];
  page.on('console', (message) => { if (message.type() === 'warning') warnings.push(message.text()); });
  await page.goto('/?standalone');
  await page.locator('#startNewBoardButton').click();
  await expect(page.locator('#boardView')).toBeVisible();
  await quickAdd(page, 'Stored');
  await waitForSaved(page);
  const id = await activeProject(page);
  await page.evaluate(async (id) => {
    const store = window.__specProjectStore ||= window.LedgerBoardProjectStorage.createStore(window.indexedDB);
    const board = await store.read(id, 'BOARD.md');
    const config = await store.read(id, 'KANBAN-CONFIG.md');
    const base = { boardSource: board, configSource: config };
    await store.pending(id, { owner: 'ledgerboard-pending-damaged', boardSource: 'not a board', base: 'not a base' });
    const parsed = window.LedgerBoardModel.parseBoard(board);
    parsed.columns[0].cards.push(window.LedgerBoardModel.createCard(parsed, { title: 'Recovered', area: 'general' }));
    await store.pending(id, { owner: 'ledgerboard-pending-valid', boardSource: window.LedgerBoardModel.serializeBoard(parsed), configSource: config, base });
  }, id);
  await page.goto('about:blank');
  await page.goto('/?standalone#board');
  await expect(page.locator('.kanban-card').filter({ hasText: 'Stored' })).toBeVisible();
  await expect(page.locator('.kanban-card').filter({ hasText: 'Recovered' })).toBeVisible();
  const notes = await projectNotes(page, id);
  expect(notes.map((note) => note.owner)).toEqual(['ledgerboard-pending-damaged']);
  expect(warnings.some((message) => message.includes('LedgerBoard could not recover a pending save.'))).toBe(true);
});

test('a real diagram conflict keeps both drawings with distinct document ids', async ({ page }) => {
  await page.goto('/?standalone');
  await page.locator('#startNewDiagramButton').click();
  await expect(page.getByTestId('topbar-title-input')).toBeVisible();
  await page.getByTestId('topbar-title-input').fill('Conflict');
  await page.getByTestId('topbar-title-input').press('Enter');
  await expect(page.getByTestId('topbar-title')).toHaveText('Conflict');
  const id = await activeProject(page);
  await expect.poll(() => page.evaluate(async (id) => {
    const store = window.__specProjectStore ||= window.LedgerBoardProjectStorage.createStore(window.indexedDB);
    return (await store.entries(id)).some((item) => item.path === 'diagrams/Conflict.ledgerdraw');
  }, id)).toBe(true);
  const address = page.url();
  await page.evaluate(() => {
    const api = window.acquireVsCodeApi();
    const post = api.postMessage;
    api.postMessage = (message) => { if (message.type !== 'diagramSave') return post(message); };
  });
  await drawRectangle(page, [80, 80], [220, 160], 'Local conflict');
  await page.evaluate(async (id) => {
    const store = window.__specProjectStore ||= window.LedgerBoardProjectStorage.createStore(window.indexedDB);
    const path = 'diagrams/Conflict.ledgerdraw';
    const source = await store.read(id, path);
    const document = window.LedgerBoardDiagram.readDiagram(source).document;
    await store.write(id, path, window.LedgerBoardDiagram.writeDiagram({ ...document, title: 'External conflict' }));
  }, id);
  await page.goto('about:blank');
  await page.goto(address);
  await expect.poll(() => page.evaluate(async (id) => {
    const store = window.__specProjectStore ||= window.LedgerBoardProjectStorage.createStore(window.indexedDB);
    const files = (await store.entries(id)).filter((item) => item.path.endsWith('.ledgerdraw'));
    return files.map((item) => ({
      path: item.path,
      document: window.LedgerBoardDiagram?.readDiagram(item.source)?.document,
    }));
  }, id)).toEqual(expect.arrayContaining([
    expect.objectContaining({ path: 'diagrams/Conflict.ledgerdraw', document: expect.objectContaining({ title: 'External conflict' }) }),
    expect.objectContaining({ path: 'diagrams/Conflict 2.ledgerdraw', document: expect.objectContaining({ title: 'Conflict (other)' }) }),
  ]));
  const documents = await page.evaluate(async (id) => {
    const store = window.__specProjectStore ||= window.LedgerBoardProjectStorage.createStore(window.indexedDB);
    return (await store.entries(id)).filter((item) => item.path.endsWith('.ledgerdraw'))
      .map((item) => window.LedgerBoardDiagram.readDiagram(item.source).document);
  }, id);
  expect(new Set(documents.map((document) => document.id)).size).toBe(2);
  expect(documents.some((document) => Object.values(document.pages.p1.objects).some((object) => object.text === 'Local conflict'))).toBe(true);
});

test('two tabs keep their unsaved notes when the first tab leaves', async ({ page, context }) => {
  await page.goto('/?standalone');
  await page.locator('#startNewBoardButton').click();
  await expect(page.locator('#boardView')).toBeVisible();
  await quickAdd(page, 'T0');
  const project = await activeProject(page);
  const created = (title) => page.evaluate(async ({ id, title }) => {
    const store = window.__specProjectStore ||= window.LedgerBoardProjectStorage.createStore(window.indexedDB);
    const history = await store.read(id, 'KANBAN-HISTORY.md');
    return history ? window.LedgerBoardModel.parseHistory(history).events.filter((event) => event.event === 'created' && event.title === title).map((event) => event.card) : [];
  }, { id: project, title });
  await expect.poll(() => created('T0')).toEqual(['AO-001']);
  const second = await context.newPage();
  await second.goto('/?standalone#board');
  await expect(second.locator('.kanban-card').filter({ hasText: 'T0' })).toBeVisible();
  await holdProjectSaves(page, true);
  await holdProjectSaves(second, true);
  await openCardDialog(page, 'AO-001');
  await expect(page.locator('#cardTitle')).toHaveValue('T0');
  await page.locator('#cardTitle').fill('T0x');
  await page.locator('#cardTitle').press('Escape');
  await quickAdd(page, 'Tab one');
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  await expect.poll(() => page.evaluate(() => window.__heldProjectSaves.length)).toBeGreaterThan(0);
  await quickAdd(second, 'Tab two');
  await second.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  await expect.poll(() => second.evaluate(() => window.__heldProjectSaves.length)).toBeGreaterThan(0);
  await expect.poll(async () => (await projectNotes(page, project)).length).toBe(2);
  const notes = await projectNotes(page, project);
  expect(notes.some((note) => note.boardSource.includes('T0x') && note.boardSource.includes('Tab one'))).toBe(true);
  expect(notes.some((note) => note.boardSource.includes('Tab two'))).toBe(true);
  expect(new Set(notes.map((note) => note.owner)).size).toBe(2);
  await page.goto('about:blank');
  await page.goto('/?standalone#board');
  await expect(page.locator('.kanban-card').filter({ hasText: 'T0x' })).toBeVisible();
  await expect(page.locator('.kanban-card').filter({ hasText: 'Tab one' })).toBeVisible();
  await second.evaluate(() => window.__releaseProjectSaves());
  await expect.poll(() => created('Tab two')).toEqual(['AO-003']);
  await expect.poll(() => projectNotes(page, project)).toEqual([]);
  const board = model.parseBoard(await storedBoard(page, project));
  expect(board.columns.flatMap((column) => column.cards).map((card) => card.title)).toEqual(['T0x', 'Tab one', 'Tab two']);
});

test('a new project, its linked diagram and its pending edits continue after a reload', async ({ page }) => {
  await fake(page);
  await newBoard(page);
  await expect(page.locator('#draftSaveShortcut')).toHaveText('Choose where to save');
  await expect(page.locator('#saveButton')).toBeHidden();
  await expect(page.locator('#projectSaveButton')).toBeHidden();
  await expect(page.locator('#statusMessage')).toHaveText('');
  await expect(page.locator('#saveState')).toHaveAttribute('aria-live', 'off');
  await expect(page.locator('#projectSaveAnnouncer')).toHaveText('Only in this browser');
  await page.locator('#boardActionsToggle').click();
  await expect(page.locator('#reloadButton')).toBeHidden();
  await page.keyboard.press('Escape');
  await page.locator('#draftSaveShortcut').click();
  await expect(page.locator('#projectPlaceDialog')).toBeVisible();
  await expect(page.locator('#projectPlaceName')).toHaveValue('Untitled project');
  expect(await page.locator('#projectPlaceName').evaluate((input) => [input.selectionStart, input.selectionEnd])).toEqual([0, 16]);
  await expect(page.locator('#projectPlaceSummary')).toHaveText('One folder holds the board, its diagrams and their links.');
  await expect(page.locator('#projectPlaceSummary')).not.toContainText('0 diagrams');
  await page.locator('#projectPlaceClose').click();

  await quickAdd(page, 'Kept ticket');
  await waitForSaved(page);
  await openCardDialog(page, 'AO-001');
  await expect(page.locator('#cardDiagramDraw')).toBeEnabled();
  await page.locator('#cardDiagramDraw').click();
  await expect(page.locator('#studioCanvas')).toBeVisible();
  await expect.poll(() => page.evaluate(async () => {
    const store = window.__specProjectStore ||= window.LedgerBoardProjectStorage.createStore(window.indexedDB);
    const record = await store.active();
    return (await store.entries(record.id)).filter((file) => file.path.endsWith('.ledgerdraw')).length;
  })).toBe(1);
  await drawRectangle(page, [0, 0], [120, 60], 'Kept picture');
  await expect.poll(() => page.evaluate(async () => {
    const store = window.__specProjectStore;
    const record = await store.active();
    return (await store.entries(record.id)).find((file) => file.path.endsWith('.ledgerdraw'))?.source;
  })).toContain('Kept picture');
  await page.locator('#startNav').getByRole('link', { name: 'Board' }).click();
  await expect(page.locator('.kanban-card-shell:has([data-card-id="AO-001"]) .card-linked-action')).toBeVisible();
  await page.locator('[data-card-id="AO-001"] h3').click();
  await expect(page.locator('#cardDialog')).toBeVisible();
  await page.locator('#cardTitle').fill('Kept pending ticket');
  await page.locator('#cardPanelClose').click();
  await page.reload();
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Kept pending ticket');
  await expect(page.locator('.kanban-card-shell:has([data-card-id="AO-001"]) .card-linked-action')).toBeVisible();
  await expect(page.locator('#saveStatePhrase')).toHaveText('Only in this browser');
});

test('open a project shows the device first, then OneDrive and old saves without copying twice', async ({ page }, testInfo) => {
  await fake(page);
  await page.goto('/?standalone=1');
  await page.evaluate(() => {
    const bundle = window.LedgerBoardModel.createDraftBundle();
    const drive = window.__projectDrive;
    drive.put('Apps/LedgerBoard/BOARD.md', bundle.boardSource);
    drive.put('Apps/LedgerBoard/KANBAN-CONFIG.md', bundle.configSource.replace('Untitled board', 'Old board'));
    drive.put('Apps/LedgerBoard/KANBAN-HISTORY.md', bundle.historySource);
  });
  await page.locator('#landingOpenMenuButton').click();
  await expect(page.getByRole('heading', { name: 'Open a project' })).toBeVisible();
  await expect(page.locator('#projectPlaceCopy')).toHaveText('The board, its diagrams and their links all open together.');
  await expect(page.locator('#projectOpenList')).toBeHidden();
  await expect(page.locator('#projectOpenSignIn')).toBeHidden();
  await expect(page.locator('#projectPlaceMessage')).toBeHidden();
  await page.locator('#projectPlaceOneDrive').click();
  const old = page.locator('#projectOpenRemote').getByRole('button', { name: 'Old board' });
  await expect(old).toBeVisible();
  await expect(page.locator('#projectPlaceOneDrivePath')).toHaveText('Apps / LedgerBoard');
  await old.click();
  await expect(page.locator('#projectName')).toHaveText('Old board');
  await expect.poll(() => page.evaluate(() => window.__projectDrive.files()['Apps/LedgerBoard/Old board/BOARD.md'])).toBeTruthy();
  const before = await page.evaluate(() => window.__projectDrive.files()['Apps/LedgerBoard/BOARD.md']);
  await page.locator('#boardActionsToggle').click();
  await page.getByRole('menuitem', { name: 'Open a project' }).click();
  await expect(page.locator('#projectOpenLocal').getByRole('button', { name: 'Old board' })).toBeVisible();
  await projectVisual(page, testInfo, 'open-board');
  if (process.env.LEDGERBOARD_VISUAL) await page.setViewportSize({ width: 1280, height: 720 });
  await page.locator('#projectOpenRemote').getByRole('button', { name: 'Old board' }).click();
  await expect.poll(() => page.evaluate(() => Object.keys(window.__projectDrive.files()).filter((path) => path.endsWith('/BOARD.md') && path !== 'Apps/LedgerBoard/BOARD.md').length)).toBe(1);
  expect(await page.evaluate(() => window.__projectDrive.files()['Apps/LedgerBoard/BOARD.md'])).toBe(before);
});

test('opening a large project reads six files at once, reports progress and cancels without leaving a copy', async ({ page }) => {
  await fake(page);
  await page.goto('/?standalone=1');
  await page.evaluate((drawing) => {
    const drive = window.__projectDrive;
    const bundle = window.LedgerBoardModel.createDraftBundle();
    const root = 'Apps/LedgerBoard/Garden plan';
    drive.put(`${root}/BOARD.md`, bundle.boardSource);
    drive.put(`${root}/KANBAN-CONFIG.md`, bundle.configSource.replace('Untitled board', 'Garden plan'));
    drive.put(`${root}/KANBAN-HISTORY.md`, bundle.historySource);
    for (let index = 1; index <= 12; index++) {
      drive.put(`${root}/diagrams/Drawing ${index}.ledger.json`,
        JSON.stringify({ ...drawing, version: 1, id: `drawing${index}`, title: `Drawing ${index}` }));
    }
    const ids = new Set([...drive.state.files].filter(([path]) => path.startsWith(`${root}/`)).map(([, id]) => id));
    const fetch = window.fetch;
    let release;
    window.__projectOpenReads = { started: [], active: 0, maximum: 0, done: 0, hold: false };
    window.__releaseProjectOpen = () => { const previous = release; release = undefined; window.__projectOpenGate = null; previous?.(); };
    window.fetch = async (url, options) => {
      const address = new URL(url);
      if (window.__projectOpenReads.hold && address.hostname === 'fake-my.sharepoint.com' && ids.has(address.pathname.split('/')[2])) {
        const reads = window.__projectOpenReads;
        reads.started.push(address.pathname.split('/')[2]);
        reads.active++;
        reads.maximum = Math.max(reads.maximum, reads.active);
        if (!window.__projectOpenGate) window.__projectOpenGate = new Promise((done) => { release = done; });
        const gate = window.__projectOpenGate;
        try { await gate; return await fetch(url, options); }
        finally { reads.active--; reads.done++; }
      }
      return fetch(url, options);
    };
  }, simpleDiagram());
  await page.locator('#landingOpenMenuButton').click();
  await page.locator('#projectPlaceOneDrive').click();
  const row = page.locator('#projectOpenRemote').getByRole('button', { name: 'Garden plan' });
  await expect(row).toBeVisible();
  await expect(row.locator('.project-open-details')).toContainText('12 diagrams');
  await page.evaluate(() => { window.__projectOpenReads.hold = true; });
  await row.click();
  await expect(page.locator('#projectOpenProgress')).toHaveText('Opening Garden plan');
  await expect(row.locator('.project-open-details')).toHaveText('Opening… 0 of 15');
  await expect.poll(() => page.evaluate(() => window.__projectOpenReads.started.length), { timeout: 2000 }).toBe(6);
  await page.evaluate(() => window.__releaseProjectOpen());
  await expect(row.locator('.project-open-details')).toHaveText('Opening… 6 of 15');
  await expect.poll(() => page.evaluate(() => window.__projectOpenReads.started.length)).toBe(12);
  await page.locator('#projectPlaceClose').click();
  await expect(page.locator('#projectPlaceDialog')).toBeHidden();
  await expect.poll(() => page.evaluate(async () => (await window.LedgerBoardProjectStorage.createStore(window.indexedDB).list()).some((item) => item.name === 'Garden plan'))).toBe(false);
  await expect(page.locator('#startContinue')).toBeHidden();
  await page.evaluate(() => { window.__projectOpenReads.hold = false; window.__releaseProjectOpen(); });
  await page.locator('#landingOpenMenuButton').click();
  await expect(page.locator('#projectOpenRemote').getByRole('button', { name: 'Garden plan' })).toBeVisible();
  await page.locator('#projectOpenRemote').getByRole('button', { name: 'Garden plan' }).click();
  await expect(page.locator('#projectPlaceDialog')).toBeHidden();
  await expect(page.locator('#projectName')).toHaveText('Garden plan');
  expect(await page.evaluate(() => window.__projectOpenReads.maximum)).toBe(6);
});

test('Open uses its own copy, and the cloud and project menu use their real symbols', async ({ page }, testInfo) => {
  await fake(page);
  await page.goto('/?standalone=1');
  await page.locator('#landingOpenMenuButton').click();
  const chooser = await page.evaluate(() => typeof window.showDirectoryPicker === 'function');
  await expect(page.locator('#projectPlaceComputer span')).toHaveText(chooser ? 'Pick the folder it is in.' : 'Pick a ZIP copy or the files of a project. It becomes a copy in this browser.');
  await expect(page.locator('#projectPlaceComputer small')).toHaveText(chooser ? 'Any folder' : 'No account needed');
  if (chooser) await expect(page.locator('#projectPlaceZipRow')).toBeVisible();
  else await expect(page.locator('#projectPlaceZipRow')).toBeHidden();
  await expect(page.locator('#projectPlaceOneDrive span')).toHaveText('Sign in to see your projects.');
  await expect(page.locator('#projectPlaceOneDrive small')).toHaveText('Apps / LedgerBoard');
  await expect(page.locator('#projectPlaceGithub span')).toHaveText('Sign in and pick a repository.');
  await expect(page.locator('#projectPlaceGithub small')).toHaveText('A repository you pick');
  await expect(page.locator('#projectPlaceMore')).toBeHidden();
  await expect(page.locator('#landing-onedrive clipPath circle')).toHaveCount(3);
  await expect(page.locator('#landing-onedrive clipPath circle').first()).toHaveAttribute('cx', '20.500');
  await expect(page.locator('#landing-onedrive clipPath circle').first()).toHaveAttribute('r', '12.500');
  await expect(page.locator('#landing-onedrive clipPath rect')).toHaveAttribute('width', '26.500');
  await expect(page.locator('#landing-onedrive clipPath rect')).toHaveAttribute('height', '13.300');
  await expect(page.locator('#landing-onedrive > g > path').first()).toHaveAttribute('fill', '#0f62b8');
  await expect(page.locator('#landing-onedrive > g > path').last()).toHaveAttribute('fill', '#3bbaf6');
  await projectVisual(page, testInfo, 'open-newcomer');
  if (process.env.LEDGERBOARD_VISUAL) await page.setViewportSize({ width: 1280, height: 720 });
  for (const theme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: theme });
    await page.evaluate((theme) => window.LedgerBoardEntry.theme(theme === 'dark'), theme);
    const pixels = await cloudPixels(page, page.locator('#projectPlaceOneDrive svg'));
    expect(Math.abs(pixels.corner[2] - pixels.corner[0])).toBeLessThan(20);
    expect(pixels.center[2] - pixels.center[0]).toBeGreaterThan(60);
  }
  await page.locator('#projectPlaceOneDrive').click();
  await expect(page.locator('#projectOpenRemote')).toHaveText('No projects in OneDrive yet.');
  await expect(page.locator('#projectPlaceOneDrive')).toBeFocused();
  await expect(page.locator('#projectPlaceMore')).toBeVisible();
  await page.locator('#projectPlaceClose').click();
  await page.locator('#startNewBoardButton').click();
  await quickAdd(page, 'Cloud icons');
  await choose(page, 'Icons');
  await saved(page, appFile('Icons'));
  const pixels = await cloudPixels(page, page.locator('#saveStateIcon svg'));
  expect(Math.abs(pixels.corner[2] - pixels.corner[0])).toBeLessThan(20);
  expect(pixels.center[2] - pixels.center[0]).toBeGreaterThan(60);
  await page.locator('#boardActionsToggle').click();
  await expect(page.locator('#projectPlaceButton svg use')).toHaveAttribute('href', '#board-folder');
  await expect(page.locator('#boardCloudButton')).toHaveCount(0);
  await expect(page.locator('#projectSaveButton')).toBeHidden();
  await expect(page.locator('#projectDisconnectButton')).toHaveText('Sign out of OneDrive');
  await expect(page.locator('#projectDisconnectButton svg use')).toHaveAttribute('href', '#board-signout');
  await expect(page.locator('#projectRemoveButton svg use')).toHaveAttribute('href', '#board-trash');
  await page.getByRole('menuitem', { name: 'Open a project' }).click();
  await expect(page.locator('#projectPlaceOneDrive span')).toHaveText('Your projects are below.');
  await expect(page.locator('#projectPlaceOneDrive small')).toHaveText('Apps / LedgerBoard');
  await expect(page.locator('#projectPlaceSummary')).toBeHidden();
  await expect(page.locator('#projectPlaceDialog')).not.toContainText('It lives here now');
  await expect(page.locator('#projectPlaceMore')).toBeVisible();
  const order = await page.locator('#projectPlaceDialog').evaluate(() => {
    const browse = document.getElementById('projectPlaceMore');
    const rows = document.getElementById('projectOpenList');
    return Boolean(rows.compareDocumentPosition(browse) & Node.DOCUMENT_POSITION_FOLLOWING);
  });
  expect(order).toBe(true);
  await page.locator('#projectPlaceMore').click();
  await expect(page.locator('#projectPlaceHere')).toHaveText('Open');
  await expect(page.locator('#projectPlaceHere')).toBeDisabled();
  const disabled = await projectColors(page, '--disabled-ink', '--disabled-surface');
  await expect(page.locator('#projectPlaceHere')).toHaveCSS('background-color', disabled.background);
  await expect(page.locator('#projectPlaceHere')).toHaveCSS('color', disabled.text);
  await projectVisual(page, testInfo, 'open-folders');
});

test('the project name focus frame stays inside the field at desktop and phone sizes', async ({ page }) => {
  await fake(page);
  await newBoard(page);
  await page.locator('#draftSaveShortcut').click();
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await page.locator('#projectPlaceName').focus();
    await expect(page.locator('#projectPlaceName')).toHaveCSS('outline-offset', '-2px');
    const frame = await page.locator('#projectPlaceName').evaluate((input) => {
      const dialog = document.getElementById('projectPlaceDialog').getBoundingClientRect();
      const field = input.getBoundingClientRect();
      return { left: field.left - dialog.left, right: dialog.right - field.right };
    });
    expect(frame.left).toBeGreaterThanOrEqual(16);
    expect(frame.right).toBeGreaterThanOrEqual(16);
  }
});

test('project rows have one left picture, counts and an arrow, and signing in lists and focuses once', async ({ page }, testInfo) => {
  await page.clock.setFixedTime(new Date('2026-12-26T12:00:00.000Z'));
  await fake(page);
  await page.goto('/?standalone=1');
  await page.evaluate((drawing) => {
    const drive = window.__projectDrive;
    const bundle = window.LedgerBoardModel.createDraftBundle();
    const board = window.LedgerBoardModel.parseBoard(bundle.boardSource);
    for (const [index, title] of ['One', 'Two', 'Three', 'Four', 'Five', 'Six'].entries()) {
      const card = window.LedgerBoardModel.createCard(board, { title, area: 'general' });
      card.id = `AO-00${index + 1}`;
      board.columns[0].cards.push(card);
    }
    const path = 'Apps/LedgerBoard/Rows';
    drive.put(`${path}/BOARD.md`, window.LedgerBoardModel.serializeBoard(board));
    drive.put(`${path}/KANBAN-CONFIG.md`, bundle.configSource);
    drive.put(`${path}/KANBAN-HISTORY.md`, bundle.historySource);
    for (const [index, title] of ['First picture', 'Second picture'].entries()) {
      drive.put(`${path}/diagrams/${title}.ledger.json`, JSON.stringify({ ...drawing, version: 1, id: `picture${index}`, title }));
    }
    const empty = 'Apps/LedgerBoard/Board only';
    drive.put(`${empty}/BOARD.md`, bundle.boardSource);
    drive.state.calls.length = 0;
  }, simpleDiagram());
  await page.locator('#landingOpenMenuButton').click();
  await expect(page.locator('#projectOpenSignIn')).toBeHidden();
  await page.locator('#projectPlaceOneDrive').click();
  const row = page.locator('#projectOpenRemote').getByRole('button', { name: 'Rows' });
  const board = page.locator('#projectOpenRemote').getByRole('button', { name: 'Board only' });
  await expect(row).toBeVisible();
  await expect(row).toBeFocused();
  await expect.soft(row.locator('.project-open-details')).toHaveText('6 tickets, 2 diagrams · Changed yesterday');
  await expect(board.locator('.project-open-details')).toHaveText('Changed yesterday');
  await expect(row.locator('.project-open-pictures > *')).toHaveCount(1);
  await expect(row.locator('.project-open-pictures')).toHaveAttribute('data-kind', 'diagram');
  await expect(row.locator('.project-open-pictures svg[viewBox]')).toHaveCount(1);
  await expect(row.locator('.project-open-pictures [data-object-id="a"]')).toHaveCount(1);
  await expect(row.locator('.project-open-arrow use')).toHaveAttribute('href', '#start-arrow');
  await expect(board.locator('.project-open-pictures')).toHaveAttribute('data-kind', 'board');
  await expect(board.locator('.project-open-pictures use')).toHaveAttribute('href', '#start-board-icon');
  await expect(row).toHaveCSS('border-top-width', '1px');
  await expect(row).toHaveCSS('border-radius', '13px');
  await expect.soft(page.locator('#projectOpenRemote')).toHaveCSS('row-gap', '8px');
  const rowBox = await row.boundingBox();
  const boardBox = await board.boundingBox();
  // Firefox can report an integer CSS pixel with a small floating-point remainder.
  expect.soft(Math.round(boardBox.y - rowBox.y - rowBox.height)).toBe(8);
  await expect(page.locator('#projectOpenDeviceHeading')).toBeHidden();
  await expect(page.locator('#projectOpenLocal')).toBeHidden();
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    const picture = await row.locator('.project-open-pictures').boundingBox();
    const name = await row.locator('strong').boundingBox();
    expect(picture.width).toBe(width === 1280 ? 104 : 84);
    expect(Math.round(picture.height)).toBe(width === 1280 ? 65 : 52);
    expect(picture.x).toBeLessThan(name.x);
    await expect(row.locator('strong')).toHaveCSS('white-space', 'nowrap');
    await expect.soft(row.locator('.project-open-details')).toHaveCSS('white-space', width === 1280 ? 'nowrap' : 'normal');
    if (width === 390) {
      const lines = await row.locator('.project-open-details').evaluate((node) => ({
        height: node.getBoundingClientRect().height, line: parseFloat(getComputedStyle(node).lineHeight),
      }));
      expect.soft(lines.height).toBeGreaterThan(lines.line * 1.5);
    }
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.locator('#projectPlaceOneDrive').click();
  await expect(row).toBeFocused();
  await projectVisual(page, testInfo, 'open-rows');
  const calls = await page.evaluate(() => window.__projectDrive.state.calls.map((call) => ({
    ...call, path: new URL(call.url).pathname.replace('/v1.0/me/drive', ''),
  })));
  expect(calls.filter((call) => call.path === '/special/approot')).toHaveLength(1);
  expect(calls.filter((call) => call.path === '/items/app-root/children')).toHaveLength(1);
  const ids = await page.evaluate(() => [...window.__projectDrive.state.items.values()].filter((item) => item.name === 'Rows' || item.name === 'Board only').map((item) => item.id));
  for (const id of ids) expect(calls.filter((call) => call.path === `/items/${id}/children`)).toHaveLength(1);
  expect(calls.filter((call) => /^\/items\/item-\d+$/.test(call.path))).toHaveLength(0);
  const previews = await page.evaluate(() => ['First picture', 'Second picture'].map((title) => window.__projectDrive.state.files.get(`Apps/LedgerBoard/Rows/diagrams/${title}.ledger.json`)));
  expect(calls.filter((call) => previews.some((id) => call.path === `/dl/${id}/1`))).toHaveLength(1);
});

test('newly visible project rows take the next detail reads and rows left behind are dropped', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await fake(page);
  await page.goto('/?standalone=1');
  await page.evaluate(() => {
    const drive = window.__projectDrive;
    const bundle = window.LedgerBoardModel.createDraftBundle();
    for (let index = 1; index <= 24; index++) {
      drive.put(`Apps/LedgerBoard/Project ${String(index).padStart(2, '0')}/BOARD.md`, bundle.boardSource);
    }
    const fetch = window.fetch;
    let release;
    window.__projectDetailsGate = new Promise((resolve) => { release = resolve; });
    window.__releaseProjectDetails = release;
    window.__projectDetailsStarted = [];
    window.fetch = async (url, options) => {
      const address = new URL(url);
      const match = address.pathname.match(/^\/v1\.0\/me\/drive\/items\/(item-\d+)\/children$/);
      const name = match && drive.state.items.get(match[1])?.name;
      if (name?.startsWith('Project ')) {
        window.__projectDetailsStarted.push(name);
        await window.__projectDetailsGate;
      }
      return fetch(url, options);
    };
  });
  await page.locator('#landingOpenMenuButton').click();
  await expect(page.locator('#projectOpenSignIn')).toBeHidden();
  await page.locator('#projectPlaceOneDrive').click();
  await expect.poll(() => page.evaluate(() => window.__projectDetailsStarted.length)).toBe(3);
  await page.locator('#projectPlaceDialog').evaluate((dialog) => { dialog.scrollTop = dialog.scrollHeight; });
  const last = page.locator('#projectOpenRemote').getByRole('button', { name: 'Project 24' });
  await expect(last).toBeInViewport();
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const visible = await page.locator('#projectPlaceDialog').evaluate((dialog) => {
    const root = dialog.getBoundingClientRect();
    return [...dialog.querySelectorAll('.project-open-row')].filter((row) => {
      const rect = row.getBoundingClientRect();
      return rect.bottom >= root.top && rect.top <= root.bottom + 80;
    }).map((row) => row.title);
  });
  await page.evaluate(() => window.__releaseProjectDetails());
  await expect.poll(() => page.evaluate(() => window.__projectDetailsStarted.length)).toBeGreaterThanOrEqual(6);
  const started = await page.evaluate(() => window.__projectDetailsStarted);
  expect(started.slice(0, 3)).toEqual(['Project 01', 'Project 02', 'Project 03']);
  expect(started.slice(3).every((name) => visible.includes(name)), JSON.stringify(started)).toBe(true);
  expect(started).not.toContain('Project 04');
  await expect.poll(() => page.evaluate(() => window.__projectDetailsStarted.includes('Project 24'))).toBe(true);
});

test('the shared folder list replaces the cards, sorts naturally and keeps its footer in view', async ({ page }, testInfo) => {
  await fake(page);
  await newBoard(page);
  await page.evaluate(() => {
    window.__projectDrive.mkdir('Documents/Plan 10');
    window.__projectDrive.mkdir('Documents/Plan 2');
    window.__projectDrive.put('Documents/Plan 2/BOARD.md', 'board');
  });
  await page.locator('#draftSaveShortcut').click();
  await page.locator('#projectPlaceMore').click();
  await expect(page.locator('#projectPlacePlaces')).toBeHidden();
  await expect(page.locator('#projectPlaceNameField')).toBeHidden();
  await expect(page.locator('#projectPlaceFolderList').getByRole('button', { name: 'Documents' })).toBeVisible();
  await page.locator('#projectPlaceFolderList').getByRole('button', { name: 'Documents' }).click();
  await expect(page.locator('#projectPlacePath')).toHaveText('OneDrive/Documents');
  await expect(page.locator('#projectPlaceFolderList button span:nth-child(2)')).toHaveText(['Plan 2', 'Plan 10']);
  const first = page.locator('#projectPlaceFolderList').getByRole('button', { name: 'Plan 2' });
  await expect(first).toContainText('Project');
  await expect(first).toBeFocused();
  await expect(first.locator('svg use').last()).toHaveAttribute('href', '#start-arrow');
  await expect(page.locator('#projectPlaceWait')).toBeHidden();
  await expect(page.locator('#projectPlaceMessage')).toBeHidden();
  await page.evaluate(() => {
    window.__lateProjectAuth = false;
    window.addEventListener('message', (event) => { if (event.data?.type === 'projectAuthState') window.__lateProjectAuth = true; });
    window.postMessage({ type: 'projectAuthState', message: 'Waiting for Microsoft' }, window.location.origin);
  });
  await expect.poll(() => page.evaluate(() => Boolean(window.__lateProjectAuth))).toBe(true);
  await expect(page.locator('#projectPlaceWait')).toBeHidden();
  await expect(page.locator('#projectPlaceMessage')).toBeHidden();
  await expect(page.locator('#projectPlaceHere')).toBeInViewport();
  await expect(page.locator('#projectPlaceHere')).toBeEnabled();
  const primary = await projectColors(page, '--board-button-text', '--board-button');
  await expect(page.locator('#projectPlaceHere')).toHaveCSS('background-color', primary.background);
  await expect(page.locator('#projectPlaceHere')).toHaveCSS('color', primary.text);
  await expect(page.locator('#projectPlaceHere')).toHaveCSS('box-shadow', 'none');
  await projectVisual(page, testInfo, 'folders');
  await page.locator('#projectPlaceBack').click();
  await expect(page.locator('#projectPlacePath')).toHaveText('OneDrive');
  await page.locator('#projectPlaceBack').click();
  await expect(page.locator('#projectPlacePlaces')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#projectPlaceDialog')).toBeHidden();
});

test('old diagram versions open once under their own titles and keep the originals', async ({ page }) => {
  await fake(page);
  await page.goto('/?standalone=1');
  await page.evaluate(() => {
    const source = JSON.stringify({ version: 1, id: 'old', title: 'Earlier drawing', tickets: [], pages: { p1: { name: 'Page 1', objects: {}, order: [] } }, pageOrder: ['p1'] });
    const group = 'a'.repeat(64);
    const parent = '1'.repeat(32);
    const child = '2'.repeat(32);
    const sibling = '3'.repeat(32);
    const first = window.__projectDrive.put(`Apps/LedgerBoard/lb-diagram-v1-${group}-${parent}-0-${'3'.repeat(64)}.ledger.json`, source);
    const second = window.__projectDrive.put(`Apps/LedgerBoard/lb-diagram-v1-${group}-${child}-${parent}-${'4'.repeat(64)}.ledger.json`, source.replace('Earlier drawing', 'Latest drawing').replace('"id":"old"', '"id":"child"'));
    const third = window.__projectDrive.put(`Apps/LedgerBoard/lb-diagram-v1-${group}-${sibling}-${parent}-${'5'.repeat(64)}.ledger.json`, source.replace('Earlier drawing', 'Latest drawing').replace('"id":"old"', '"id":"sibling"'));
    first.modified = '2026-12-20T12:00:00Z'; second.modified = '2026-12-21T12:00:00Z'; third.modified = '2026-12-22T12:00:00Z';
  });
  await page.locator('#landingOpenMenuButton').click();
  await page.locator('#projectPlaceOneDrive').click();
  const old = page.locator('#projectOpenRemote').getByRole('button', { name: 'Diagrams saved earlier' });
  await expect(old).toBeVisible();
  await old.click();
  await expect(page.locator('#studioHome')).toBeVisible();
  await expect(page.getByTestId('home-card-open').getByText('Latest drawing', { exact: true })).toBeVisible();
  await expect(page.getByTestId('home-card-open').getByText('Latest drawing 2', { exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => Object.keys(window.__projectDrive.files()).filter((path) => path.endsWith('/Latest drawing.ledger.json')).length)).toBe(1);
  await expect.poll(() => page.evaluate(() => Object.keys(window.__projectDrive.files()).filter((path) => path.endsWith('/Latest drawing 2.ledger.json')).length)).toBe(1);
  expect(await page.evaluate(() => Object.keys(window.__projectDrive.files()).filter((path) => path.startsWith('Apps/LedgerBoard/lb-diagram-v1-')).length)).toBe(3);
});

test('cancelling an old diagram copy removes only the new folder and keeps the originals', async ({ page }) => {
  await fake(page);
  await page.goto('/?standalone=1');
  await page.evaluate((drawing) => {
    const drive = window.__projectDrive;
    const path = `Apps/LedgerBoard/lb-diagram-v1-${'a'.repeat(64)}-${'1'.repeat(32)}-0-${'2'.repeat(64)}.ledger.json`;
    drive.put(path, JSON.stringify({ ...drawing, version: 1, id: 'old', title: 'Legacy cancel' }));
    const fetch = window.fetch;
    let release;
    const gate = new Promise((done) => { release = done; });
    window.__releaseLegacyOpen = () => release();
    window.fetch = async (url, options = {}) => {
      if (options.method === 'PUT' && String(options.body).includes('Legacy cancel')) {
        window.__legacyWriteStarted = true;
        await gate;
      }
      return fetch(url, options);
    };
  }, simpleDiagram());
  await page.locator('#landingOpenMenuButton').click();
  await page.locator('#projectPlaceOneDrive').click();
  await page.locator('#projectOpenRemote').getByRole('button', { name: 'Diagrams saved earlier' }).click();
  await expect.poll(() => page.evaluate(() => Boolean(window.__legacyWriteStarted))).toBe(true);
  await page.locator('#projectPlaceClose').click();
  await expect(page.locator('#projectPlaceDialog')).toBeHidden();
  await expect(page.locator('#startContinue')).toBeHidden();
  await page.evaluate(() => window.__releaseLegacyOpen());
  await expect.poll(() => page.evaluate(() => [...window.__projectDrive.state.items.values()].some((item) => item.name === 'Diagrams saved earlier'))).toBe(false);
  await expect.poll(() => page.evaluate(async () => (await window.LedgerBoardProjectStorage.createStore(window.indexedDB).list()).some((item) => item.legacy === 'diagrams'))).toBe(false);
  expect(await page.evaluate(() => Object.keys(window.__projectDrive.files()).filter((path) => path.startsWith('Apps/LedgerBoard/lb-diagram-v1-')).length)).toBe(1);
});

for (const [field, remote] of [['title', 'description'], ['description', 'title']]) {
  test(`a focused ticket ${field} keeps its trailing space when another computer changes ${remote}`, async ({ page }) => {
    await fake(page);
    await newBoard(page);
    await quickAdd(page, 'Here');
    await choose(page, 'Focused field');
    await saved(page, appFile('Focused field'));
    await page.clock.install({ time: new Date('2026-12-25T12:00:00Z') });
    await page.clock.pauseAt(new Date('2026-12-25T12:00:01Z'));
    await openCardDialog(page, 'AO-001');
    const input = page.locator(field === 'title' ? '#cardTitle' : '#cardDescription');
    await input.fill('Half a sentence, and ');
    await expect(input).toHaveValue('Half a sentence, and ');
    await page.evaluate((remote) => {
      const drive = window.__projectDrive;
      const path = 'Apps/LedgerBoard/Focused field/BOARD.md';
      const board = window.LedgerBoardModel.parseBoard(drive.files()[path]);
      const card = board.columns[0].cards[0];
      if (remote === 'title') card.title = 'A title from another computer';
      else card.detailValues.description = 'Details from another computer';
      drive.put(path, window.LedgerBoardModel.serializeBoard(board));
      window.__focusedProjectChange = false;
      window.addEventListener('message', (event) => { if (event.data?.type === 'externalChange') window.__focusedProjectChange = true; });
      window.acquireVsCodeApi().postMessage({ type: 'projectFlush' });
    }, remote);
    await expect.poll(() => page.evaluate(() => Boolean(window.__focusedProjectChange))).toBe(true);
    await expect(input).toBeFocused();
    await expect(input).toHaveValue('Half a sentence, and ');
    await page.clock.fastForward(1600);
    await expect(page.locator(remote === 'title' ? '#cardTitle' : '#cardDescription')).toHaveValue(remote === 'title' ? 'A title from another computer' : 'Details from another computer');
    await input.pressSequentially('the rest');
    await expect(input).toHaveValue('Half a sentence, and the rest');
  });
}

test('an unanswered OneDrive ticket keeps mine, receives other fields and saves unrelated work', async ({ page }) => {
  const drive = install({});
  await sharedFake(page, drive);
  await newBoard(page);
  await quickAdd(page, 'Starting title');
  await choose(page, 'Waiting ticket');
  const path = appFile('Waiting ticket');
  await expect.poll(() => drive.files()[path]).toContain('Starting title');
  await expect(page.locator('#saveStateLabel')).toHaveText('Saved to OneDrive');
  drive.offline(true);
  await openCardDialog(page, 'AO-001');
  await page.locator('#cardTitle').fill('Mine here');
  await page.locator('#cardPanelClose').click();
  await expect.poll(async () => storedBoard(page, await activeProject(page))).toContain('Mine here');
  const remote = modelSource(drive.files()[path], (board) => { board.columns[0].cards[0].title = 'Theirs there'; });
  drive.put(path, remote);
  drive.offline(false);
  await page.evaluate(() => window.acquireVsCodeApi().postMessage({ type: 'projectCheck', force: true }));
  const dialog = page.locator('#projectConflictDialog');
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('here and on another computer');
  await expect(dialog.getByText('Details', { exact: true })).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(page.locator('#saveStateAction')).toHaveText('Choose');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('#saveStateAction')).toHaveAttribute('data-short', 'Choose');
  expect(await page.locator('#saveStateAction').evaluate((button) => getComputedStyle(button, '::after').content)).toBe('"Choose"');
  await page.setViewportSize({ width: 1280, height: 900 });

  await page.reload();
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Mine here');
  await expect(page.locator('#saveStateAction')).toHaveText('Choose');
  await expect(dialog).toBeVisible();
  await page.evaluate(async () => {
    const store = window.LedgerBoardProjectStorage.createStore(window.indexedDB);
    const id = (await store.active()).id;
    const conflict = (await store.conflicts(id))['ticket:AO-001:title'];
    const dialog = document.getElementById('projectConflictDialog');
    dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
    if (dialog.open) dialog.close();
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'projectRemote', id, kind: 'field-conflict', path: conflict.id, conflict } }));
  });
  await expect(dialog).toBeHidden();
  await page.locator('#boardActionsToggle').click();
  await page.locator('#projectPlaceButton').click();
  await page.locator('#projectPlaceOneDrive').click();
  await expect(page.locator('#projectPlaceDialog')).toBeHidden();
  await expect(page.locator('#saveStateAction')).toHaveText('Choose');
  await quickAdd(page, 'Another ticket');
  await page.keyboard.press('Escape');
  await expect.poll(() => drive.files()[path]).toContain('Another ticket');
  expect(drive.files()[path]).toContain('Theirs there');
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Mine here');

  await page.evaluate(() => {
    window.__waitingBoardChanges = 0;
    window.addEventListener('message', (event) => {
      if (event.data?.type === 'projectRemote' && event.data.kind === 'board-conflict') window.__waitingBoardChanges += 1;
    });
  });
  drive.put(path, modelSource(drive.files()[path], (board) => {
    board.columns[0].cards.find((card) => card.id === 'AO-001').detailValues.description = 'A later external detail';
  }));
  await page.evaluate(() => window.acquireVsCodeApi().postMessage({ type: 'projectCheck', force: true }));
  await expect.poll(() => page.evaluate(() => window.__waitingBoardChanges)).toBeGreaterThan(0);
  await expect.poll(async () => storedBoard(page, await activeProject(page))).toContain('A later external detail');
  await expect(dialog).toBeHidden();
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Mine here');
  await expect(page.locator('#saveStateAction')).toHaveText('Choose');
  drive.put(path, modelSource(drive.files()[path], (board) => {
    board.columns[0].cards.find((card) => card.id === 'AO-001').title = 'Their newest title';
  }));
  await page.evaluate(() => window.acquireVsCodeApi().postMessage({ type: 'projectCheck', force: true }));
  await expect.poll(() => page.evaluate(() => window.__waitingBoardChanges)).toBeGreaterThan(1);
  await expect(dialog).toBeHidden();
  await page.locator('#saveStateAction').click();
  await expect(dialog).toContainText('Their newest title');
  await page.locator('#projectConflictMine').click();
  await expect.poll(() => drive.files()[path]).toContain('Mine here');
  expect(drive.files()[path]).toContain('A later external detail');
  expect(drive.files()[path]).toContain('Another ticket');
});

test('an open waiting question follows a newer ticket saved in another tab of the same browser', async ({ page, context }) => {
  const drive = install({});
  await sharedFake(page, drive);
  await newBoard(page);
  await quickAdd(page, 'Starting title');
  await choose(page, 'Open question');
  const path = appFile('Open question');
  await expect.poll(() => drive.files()[path]).toContain('Starting title');
  await expect(page.locator('#saveStateLabel')).toHaveText('Saved to OneDrive');
  const id = await activeProject(page);
  drive.offline(true);
  await openCardDialog(page, 'AO-001');
  await page.locator('#cardTitle').fill('Mine one');
  await page.locator('#cardPanelClose').click();
  await expect.poll(async () => storedBoard(page, id)).toContain('Mine one');
  const remote = modelSource(drive.files()[path], (board) => { board.columns[0].cards[0].title = 'Theirs'; });
  drive.put(path, remote);
  drive.offline(false);
  await page.evaluate(() => window.acquireVsCodeApi().postMessage({ type: 'projectCheck', force: true }));
  const dialog = page.locator('#projectConflictDialog');
  await expect(dialog.locator('#projectConflictMinePicture')).toHaveText('Mine one');
  await page.keyboard.press('Escape');
  await holdProjectSaves(page, true);
  await quickAdd(page, 'Another ticket');
  await expect.poll(() => page.evaluate(() => window.__heldProjectSaves?.length)).toBeGreaterThan(0);
  await page.locator('#saveStateAction').click();
  await expect(dialog.locator('#projectConflictMinePicture')).toHaveText('Mine one');
  const second = await context.newPage();
  await sharedFake(second, drive);
  await second.goto('/?standalone');
  await expect.poll(() => second.evaluate(() => Boolean(window.LedgerBoardProjectStorage))).toBe(true);
  await second.evaluate(async (id) => {
    const store = window.LedgerBoardProjectStorage.createStore(window.indexedDB);
    await store.board(id, ({ bundle }) => {
      const board = window.LedgerBoardModel.parseBoard(bundle.boardSource);
      board.columns[0].cards[0].title = 'Mine three';
      return { bundle: { ...bundle, boardSource: window.LedgerBoardModel.serializeBoard(board) } };
    });
  }, id);
  await expect.poll(async () => storedBoard(page, id)).toContain('Mine three');
  await expect(dialog.locator('#projectConflictMinePicture')).toHaveText('Mine three');
  await expect(dialog.locator('#projectConflictOtherPicture')).toHaveText('Theirs');
  await page.evaluate(() => window.__releaseProjectSaves());
  await page.locator('#projectConflictMine').click();
  await expect.poll(() => drive.files()[path]).toContain('Mine three');
  await second.close();
});

test('later holds every OneDrive question when another ticket changes there', async ({ page }) => {
  const drive = install({});
  await sharedFake(page, drive);
  await newBoard(page);
  await quickAdd(page, 'First ticket');
  await quickAdd(page, 'Second ticket');
  await choose(page, 'Held questions');
  const path = appFile('Held questions');
  await expect.poll(() => drive.files()[path]).toContain('Second ticket');
  await expect(page.locator('#saveStateLabel')).toHaveText('Saved to OneDrive');
  drive.offline(true);
  for (const [id, title] of [['AO-001', 'First mine'], ['AO-002', 'Second mine']]) {
    await openCardDialog(page, id);
    await page.locator('#cardTitle').fill(title);
    await page.locator('#cardPanelClose').click();
  }
  await expect.poll(async () => storedBoard(page, await activeProject(page))).toContain('Second mine');
  drive.put(path, modelSource(drive.files()[path], (board) => {
    board.columns[0].cards[0].title = 'First theirs';
    board.columns[0].cards[1].title = 'Second theirs';
  }));
  drive.offline(false);
  await page.evaluate(() => window.acquireVsCodeApi().postMessage({ type: 'projectCheck', force: true }));
  const dialog = page.locator('#projectConflictDialog');
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('1 of 2');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await quickAdd(page, 'Third ticket');
  await page.keyboard.press('Escape');
  await expect.poll(() => drive.files()[path]).toContain('Third ticket');
  await page.evaluate(() => {
    window.__heldBoardChanges = 0;
    window.addEventListener('message', (event) => {
      if (event.data?.type === 'projectRemote' && event.data.kind === 'board-conflict') window.__heldBoardChanges += 1;
    });
  });
  drive.put(path, modelSource(drive.files()[path], (board) => {
    board.columns[0].cards.find((card) => card.id === 'AO-003').title = 'Third changed there';
  }));
  await page.evaluate(() => window.acquireVsCodeApi().postMessage({ type: 'projectCheck', force: true }));
  await expect.poll(() => page.evaluate(() => window.__heldBoardChanges)).toBeGreaterThan(0);
  await expect.poll(async () => storedBoard(page, await activeProject(page))).toContain('Third changed there');
  await expect(dialog).toBeHidden();
  await expect(page.locator('#saveStateAction')).toHaveText('Choose');
  await page.locator('#saveStateAction').click();
  await expect(dialog).toContainText('1 of 2');
  await expect(dialog).toContainText('First theirs');
  await page.locator('#projectConflictMine').click();
  await expect(dialog).toContainText('2 of 2');
  await expect(dialog).toContainText('Second theirs');
  await page.locator('#projectConflictMine').click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => drive.files()[path]).toContain('Second mine');
  expect(drive.files()[path]).toContain('First mine');
  expect(drive.files()[path]).toContain('Third changed there');
});

function modelSource(source, edit) {
  const board = model.parseBoard(source);
  edit(board);
  return model.serializeBoard(board);
}

test('opening a project on this device works offline and never asks to sign in again', async ({ page }) => {
  await fake(page);
  await newBoard(page);
  await quickAdd(page, 'Still here');
  await choose(page, 'Offline opening');
  await saved(page, appFile('Offline opening'));
  await page.locator('#startHomeLink').click();
  await expect(page.locator('#startHome')).toBeVisible();
  await page.evaluate(() => window.__projectDrive.offline(true));
  await page.locator('#landingOpenMenuButton').click();
  const row = page.locator('#projectOpenLocal').getByRole('button', { name: 'Offline opening' });
  await expect(row).toBeVisible();
  await expect(page.locator('#projectOpenRemote')).toContainText('OneDrive did not answer. Try again.');
  await expect(page.locator('#projectOpenSignIn')).toHaveText('Try again');
  await expect(page.locator('#projectPlaceMessage')).not.toContainText('Sign in');
  await expect(page.locator('#projectPlaceOneDrive')).not.toContainText('Sign in to see your projects.');
  await row.click();
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Still here');
  await expect(page.locator('#saveStateAction')).toHaveAccessibleName('Will save when the connection is back');
  await expect(page.locator('#projectPlaceDialog')).toBeHidden();
});

test('removing a local project asks in the app and erases only this device copy', async ({ page }) => {
  await newBoard(page);
  await quickAdd(page, 'Still mine');
  await waitForSaved(page);
  const questions = [];
  page.on('dialog', async (dialog) => { questions.push(dialog.message()); await dialog.dismiss(); });
  await page.locator('#boardActionsToggle').click();
  await page.getByRole('menuitem', { name: 'Remove from this device' }).click();
  const confirmation = page.getByRole('dialog', { name: 'Remove “Untitled project”?' });
  await expect(confirmation).toBeVisible();
  await expect(confirmation).toContainText('It is only in this browser. If you remove it, it is gone for good.');
  await expect(confirmation.getByRole('button', { name: 'Keep it' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(confirmation).toBeHidden();
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Still mine');
  await page.locator('#boardActionsToggle').click();
  await page.getByRole('menuitem', { name: 'Remove from this device' }).click();
  const download = page.waitForEvent('download');
  await confirmation.getByRole('button', { name: 'Download a copy' }).click();
  await download;
  await expect(confirmation).toBeVisible();
  await confirmation.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(page.locator('#startHome')).toBeVisible();
  await expect.poll(() => page.evaluate(async () => {
    const store = window.LedgerBoardProjectStorage.createStore(window.indexedDB);
    return (await store.list()).length;
  })).toBe(0);
  expect(questions).toEqual([]);
  await page.reload();
  await expect(page.locator('#startContinueButton')).toBeHidden();
});

test('removing a saved OneDrive project clears the bar and Continue and leaves the remote copy', async ({ page }) => {
  await fake(page);
  await newBoard(page);
  await quickAdd(page, 'Still in OneDrive');
  await choose(page, 'Garden plan');
  await saved(page, appFile('Garden plan'));
  await page.locator('#boardActionsToggle').click();
  await page.getByRole('menuitem', { name: 'Remove from this device' }).click();
  await expect(page.locator('#startHome')).toBeVisible();
  await expect(page.locator('#projectName')).toHaveText('LedgerBoard');
  await expect(page.locator('#welcomePanel')).toBeHidden();
  await expect(page.locator('#browserNote')).toBeHidden();
  await expect(page.locator('#directoryPermissionNote')).toBeHidden();
  await expect(page.locator('#toastRegion .toast')).toHaveCount(1);
  await expect(page.locator('#toastRegion')).toContainText('“Garden plan” was removed from this device. It is still in OneDrive.');
  expect(await page.evaluate(() => window.__projectDrive.files()['Apps/LedgerBoard/Garden plan/BOARD.md'])).toContain('Still in OneDrive');
  await expect(page.locator('#startHomeLink')).toBeHidden();
  await expect(page.locator('#startContinue')).toBeHidden();
});

test('removing a project with unsent OneDrive edits warns without losing the working copy', async ({ page }) => {
  await fake(page);
  await newBoard(page);
  await quickAdd(page, 'Already saved');
  await choose(page, 'Garden plan');
  await saved(page, appFile('Garden plan'));
  const id = await activeProject(page);
  await page.evaluate(() => window.__projectDrive.offline(true));
  await quickAdd(page, 'Not sent');
  await expect.poll(() => storedBoard(page, id)).toContain('Not sent');
  await page.locator('#boardActionsToggle').click();
  await page.getByRole('menuitem', { name: 'Remove from this device' }).click();
  const confirmation = page.getByRole('dialog', { name: 'Remove “Garden plan” from this device?' });
  await expect(confirmation).toBeVisible();
  await expect(confirmation).toContainText('Your last changes have not reached OneDrive yet. They would be lost.');
  await expect(confirmation.getByRole('button', { name: 'Keep it' })).toBeFocused();
  await expect(confirmation.getByRole('button', { name: 'Download a copy' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-card-id="AO-002"]')).toContainText('Not sent');
  await page.locator('#boardActionsToggle').click();
  await page.getByRole('menuitem', { name: 'Remove from this device' }).click();
  await confirmation.getByRole('button', { name: 'Remove anyway' }).click();
  await expect(page.locator('#startHome')).toBeVisible();
  expect(await page.evaluate(() => window.__projectDrive.files()['Apps/LedgerBoard/Garden plan/BOARD.md'])).not.toContain('Not sent');
});

test('disconnecting stops OneDrive without removing the project or its remote files', async ({ page }) => {
  await fake(page);
  await newBoard(page);
  await quickAdd(page, 'Still connected');
  await choose(page, 'Disconnect');
  await saved(page, appFile('Disconnect'));
  await page.locator('#boardActionsToggle').click();
  await page.getByRole('menuitem', { name: 'Sign out of OneDrive', exact: true }).click();
  await expect(page.locator('#saveStateAction')).toHaveAccessibleName('Sign in to OneDrive');
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Still connected');
  expect(await page.evaluate(() => window.__projectDrive.files()['Apps/LedgerBoard/Disconnect/BOARD.md'])).toContain('Still connected');
  await expect(page.locator('#projectPlaceDialog')).toBeHidden();
});

test('a folder with only diagrams opens as a project and an empty folder says so', async ({ page }) => {
  await fake(page);
  await page.goto('/?standalone=1');
  await page.evaluate(() => {
    const drive = window.__projectDrive;
    const source = JSON.stringify({ version: 1, id: 'folder', title: 'Folder drawing', tickets: [], pages: { p1: { name: 'Page 1', objects: {}, order: [] } }, pageOrder: ['p1'] });
    drive.put('Documents/Only/diagrams/Folder drawing.ledger.json', source);
    drive.mkdir('Documents/Empty');
  });
  await page.locator('#landingOpenMenuButton').click();
  await page.locator('#projectPlaceOneDrive').click();
  await page.locator('#projectPlaceMore').click();
  await page.locator('#projectPlaceFolderList').getByRole('button', { name: 'Documents' }).click();
  await expect(page.locator('#projectPlaceFolderList').getByRole('button', { name: 'Only' })).toContainText('Project');
  await page.locator('#projectPlaceFolderList').getByRole('button', { name: 'Only' }).click();
  await page.locator('#projectPlaceHere').click();
  await expect(page.locator('#studioHome')).toBeVisible();
  await expect(page.getByTestId('home-card-open').getByText('Folder drawing', { exact: true })).toBeVisible();
  await expect(page.locator('#projectName')).toHaveText('Only');
  await page.evaluate(() => { window.__projectNameNode = document.getElementById('projectName').firstChild; });
  await page.evaluate((id) => window.dispatchEvent(new MessageEvent('message', { data: {
    type: 'projectState', project: { id, name: 'Only', kind: 'diagram', place: 'onedrive', path: ['Documents', 'Only'], persistent: true }, state: 'saved',
  } })), await activeProject(page));
  expect(await page.evaluate(() => window.__projectNameNode === document.getElementById('projectName').firstChild)).toBe(true);
  await page.locator('#boardActionsToggle').click();
  await page.getByRole('menuitem', { name: 'Open a project' }).click();
  await page.locator('#projectPlaceMore').click();
  await page.locator('#projectPlaceFolderList').getByRole('button', { name: 'Documents' }).click();
  await page.locator('#projectPlaceFolderList').getByRole('button', { name: 'Empty' }).click();
  await page.locator('#projectPlaceHere').click();
  await expect(page.locator('#projectPlaceMessage')).toHaveText('This folder has no board or diagrams.');
  await expect(page.locator('#projectPlaceDialog')).toBeVisible();
});

test('the first board joins an existing OneDrive diagram project in the same folder', async ({ page }) => {
  await fake(page);
  await page.goto('/?standalone=1');
  await page.evaluate((source) => {
    window.__projectDrive.put('Documents/Only/diagrams/Cloud.ledgerdraw', source);
  }, JSON.stringify({ ...simpleDiagram(), id: 'cloud', title: 'Cloud' }));
  await page.locator('#landingOpenMenuButton').click();
  await page.locator('#projectPlaceOneDrive').click();
  await page.locator('#projectPlaceMore').click();
  await page.locator('#projectPlaceFolderList').getByRole('button', { name: 'Documents' }).click();
  await page.locator('#projectPlaceFolderList').getByRole('button', { name: 'Only' }).click();
  await page.locator('#projectPlaceHere').click();
  await expect(page.locator('#studioHome')).toBeVisible();
  const id = await activeProject(page);
  await page.locator('#startNav').getByRole('link', { name: 'Board' }).click();
  await quickAdd(page, 'Cloud board ticket');
  await expect.poll(() => activeProject(page)).toBe(id);
  await expect(page.locator('#projectName')).toHaveText('Only');
  await expect.poll(() => page.evaluate(() => window.__projectDrive.files()['Documents/Only/BOARD.md'])).toContain('Cloud board ticket');
  const files = await page.evaluate(() => window.__projectDrive.files());
  expect(files['Documents/Only/KANBAN-CONFIG.md']).toContain('Only');
  expect(files['Documents/Only/KANBAN-HISTORY.md']).toBeTruthy();
  expect(files['Documents/Only/diagrams/Cloud.ledgerdraw']).toContain('Cloud');
});

test('moving to another OneDrive folder copies before switching and keeps the old copy', async ({ page }) => {
  await fake(page);
  await newBoard(page);
  await quickAdd(page, 'Move me');
  await choose(page, 'Move');
  await saved(page, appFile('Move'));
  await page.evaluate(() => window.__projectDrive.mkdir('Documents/Work'));
  await page.locator('#saveStateAction').click();
  await expect(page.locator('#projectPlaceCopy')).toHaveText('Moving copies everything. The old copy stays where it was.');
  await page.locator('#projectPlaceMore').click();
  await page.locator('#projectPlaceFolderList').getByRole('button', { name: 'Documents' }).click();
  await page.locator('#projectPlaceFolderList').getByRole('button', { name: 'Work' }).click();
  await page.evaluate(() => window.__projectDrive.fault('upload-stop'));
  await page.locator('#projectPlaceHere').click();
  await expect(page.locator('#projectPlaceMessage')).toContainText('connection');
  await expect(page.locator('#projectPlaceDialog')).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.__projectDrive.files()['Apps/LedgerBoard/Move/BOARD.md'])).toContain('Move me');
  await expect(page.locator('#projectName')).toHaveText('Move');
  await page.locator('#projectPlaceHere').click();
  await expect.poll(() => page.evaluate(() => Object.entries(window.__projectDrive.files()).find(([path]) => path.startsWith('Documents/Work/') && path.endsWith('/BOARD.md'))?.[1])).toContain('Move me');
  await expect(page.locator('#projectPlaceDialog')).toBeHidden();
  expect(await page.evaluate(() => window.__projectDrive.files()['Apps/LedgerBoard/Move/BOARD.md'])).toContain('Move me');
});

for (const failure of ['UnknownError', 'NotSupportedError', 'missing method']) {
  test(`a computer folder does not inspect browser-private storage (${failure})`, async ({ page }) => {
    await fake(page);
    await folderPicker(page);
    await page.addInitScript((failure) => {
      window.__privateStorageCalls = 0;
      Object.defineProperty(navigator.storage, 'getDirectory', {
        configurable: true,
        value: async () => {
          window.__privateStorageCalls += 1;
          if (failure === 'missing method') return {};
          throw new window.DOMException('Browser storage unavailable', failure);
        },
      });
    }, failure);
    await page.goto('/?standalone=1');
    await seedFolder(page);
    await page.locator('#landingOpenMenuButton').click();
    await page.locator('#projectPlaceComputer').click();
    await expect(page.locator('#projectName')).toHaveText('Other board');
    await expect(page.locator('#welcomePanel')).toBeHidden();
    await quickAdd(page, 'Folder remains usable');
    await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Folder remains usable');
    expect(await page.evaluate(() => window.__privateStorageCalls)).toBe(0);
  });
}

for (const custom of [false, true]) {
  test(`a computer folder can move to ${custom ? 'a chosen' : 'the app'} OneDrive folder with its real counts`, async ({ page }) => {
    await fake(page);
    await folderPicker(page);
    await page.goto('/?standalone=1');
    await seedFolder(page);
    await page.evaluate(async () => {
      const folder = window.__projectFolder;
      const diagrams = await folder.getDirectoryHandle('diagrams', { create: true });
      for (let index = 0; index < 7; index++) {
        const file = await diagrams.getFileHandle(`Drawing ${index}.ledger.json`, { create: true });
        const writer = await file.createWritable();
        await writer.write(JSON.stringify({ version: 1, id: `drawing${index}`, title: `Drawing ${index}`,
          tickets: index < 3 ? ['AO-001'] : [], pages: { p1: { name: 'Page 1', objects: {}, order: [] } }, pageOrder: ['p1'] }));
        await writer.close();
      }
      window.__projectDrive.mkdir('Documents/Work');
    });
    await page.locator('#landingOpenMenuButton').click();
    await page.locator('#projectPlaceComputer').click();
    await expect(page.locator('#projectName')).toHaveText('Other board');
    await quickAdd(page, 'In the folder');
    await waitForSaved(page);
    await page.locator('#boardActionsToggle').click();
    await page.getByRole('menuitem', { name: 'Where it is saved' }).click();
    await expect(page.locator('#projectPlaceSummary')).toHaveText('One folder holds the board, 7 diagrams and 3 links.');
    if (custom) {
      await page.locator('#projectPlaceMore').click();
      await page.locator('#projectPlaceFolderList').getByRole('button', { name: 'Documents' }).click();
      await page.locator('#projectPlaceFolderList').getByRole('button', { name: 'Work' }).click();
      await page.locator('#projectPlaceHere').click();
    } else await page.locator('#projectPlaceOneDrive').click();
    const path = custom ? 'Documents/Work/Other board' : 'Apps/LedgerBoard/Other board';
    await saved(page, `${path}/BOARD.md`);
    const files = await page.evaluate(() => window.__projectDrive.files());
    expect(files[`${path}/BOARD.md`]).toContain('In the folder');
    expect(Object.keys(files).filter((name) => name.startsWith(`${path}/diagrams/`) && name.endsWith('.ledger.json'))).toHaveLength(7);
    expect(await page.evaluate(() => window.__projectFolder.source('BOARD.md'))).toContain('In the folder');
  });
}

test('another computer opens the same project and a move releases the old tab', async ({ page, browser }) => {
  const drive = install({});
  const secondContext = await browser.newContext();
  const second = await secondContext.newPage();
  try {
    await sharedFake(page, drive);
    await sharedFake(second, drive);
    await newBoard(page);
    await quickAdd(page, 'Shared');
    const diagram = simpleDiagram();
    diagram.version = 1;
    diagram.id = 'shared';
    diagram.title = 'Shared';
    diagram.tickets = ['AO-001'];
    diagram.pages.p1.objects = { a: { kind: 'rect', text: 'Shared picture', box: [0, 0, 120, 60] } };
    diagram.pages.p1.order = ['a'];
    await page.evaluate(async (source) => {
      const requestId = 'seed-shared-diagram';
      const reply = await new Promise((resolve) => {
        const listener = (event) => {
          if (event.data?.type !== 'diagramResult' || event.data.requestId !== requestId) return;
          window.removeEventListener('message', listener);
          resolve(event.data);
        };
        window.addEventListener('message', listener);
        window.acquireVsCodeApi().postMessage({ type: 'diagramCreate', requestId, path: 'Shared.ledger.json', source, boardOnly: true });
      });
      if (!reply.ok) throw new Error(reply.message || 'The linked diagram could not be seeded.');
    }, JSON.stringify(diagram));
    await choose(page, 'Shared project');
    await expect.poll(() => drive.files()['Apps/LedgerBoard/Shared project/BOARD.md']).toContain('Shared');
    await expect.poll(() => drive.files()['Apps/LedgerBoard/Shared project/diagrams/Shared.ledger.json']).toContain('Shared picture');
    await second.goto('/?standalone=1');
    await second.locator('#landingOpenMenuButton').click();
    await second.locator('#projectPlaceOneDrive').click();
    const project = second.locator('#projectOpenRemote').getByRole('button', { name: 'Shared project' });
    await expect(project).toContainText('1 ticket');
    await expect(project.locator('.project-open-pictures svg')).toHaveCount(1);
    await project.click();
    await expect(second.locator('[data-card-id="AO-001"]')).toContainText('Shared');
    await expect.poll(() => second.locator('.kanban-card-shell:has([data-card-id="AO-001"]) .card-linked-action svg text')
      .evaluate((node) => [...node.querySelectorAll('tspan')].map((line) => line.textContent).join(' '))).toBe('Shared picture');
    drive.mkdir('Documents/Work');
    await page.locator('#saveStateAction').click();
    await page.locator('#projectPlaceMore').click();
    await page.locator('#projectPlaceFolderList').getByRole('button', { name: 'Documents' }).click();
    await page.locator('#projectPlaceFolderList').getByRole('button', { name: 'Work' }).click();
    await page.locator('#projectPlaceHere').click();
    await expect.poll(() => drive.files()['Documents/Work/Shared project/BOARD.md']).toContain('Shared');
    await expect(page.locator('#projectPlaceDialog')).toBeHidden();
    expect(drive.files()['Apps/LedgerBoard/Shared project/BOARD.md']).toContain('Shared');
    expect(JSON.parse(drive.files()['Documents/Work/Shared project/diagrams/Shared.ledger.json']).tickets).toEqual(['AO-001']);
  } finally { await secondContext.close(); }
});
test('a lost database connection reconnects and retains the next two tickets after reload', async ({ page }) => {
  await page.addInitScript(() => {
    const open = window.IDBFactory.prototype.open;
    window.__projectDatabases = new Set();
    window.IDBFactory.prototype.open = function (...args) {
      const request = open.apply(this, args);
      request.addEventListener('success', () => window.__projectDatabases.add(request.result));
      return request;
    };
  });
  await newBoard(page);
  await page.evaluate(() => {
    const transaction = window.IDBDatabase.prototype.transaction;
    const lost = new Set(window.__projectDatabases);
    window.IDBDatabase.prototype.transaction = function (...args) {
      if (lost.has(this)) throw new window.DOMException('Connection to Indexed Database server lost', 'InvalidStateError');
      return transaction.apply(this, args);
    };
  });
  await quickAdd(page, 'After the connection was lost');
  await quickAdd(page, 'Still here after reconnect');
  await waitForSaved(page);
  await expect(page.locator('#saveStatePhrase')).toHaveText('Only in this browser');
  await page.reload();
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('After the connection was lost');
  await expect(page.locator('[data-card-id="AO-002"]')).toContainText('Still here after reconnect');
});

test('a failed browser save is visible for a project with no place', async ({ page }) => {
  await newBoard(page);
  await page.evaluate(() => {
    window.IDBDatabase.prototype.transaction = () => { throw new window.DOMException('Connection to Indexed Database server lost', 'InvalidStateError'); };
  });
  await quickAdd(page, 'The device cannot keep this');
  await expect(page.locator('#saveStateAction')).toHaveText('Could not save. Your copy is still here.');
  await expect(page.locator('#saveState')).toHaveAttribute('data-state', 'error');
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('The device cannot keep this');
});

test('a memory-only diagram can be downloaded and confirmed before an update', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'indexedDB', { configurable: true, value: undefined });
    window.showSaveFilePicker = undefined;
  });
  await page.goto('/?standalone');
  await page.locator('#startNewDiagramButton').click();
  await expect(page.locator('#studioCanvas')).toBeVisible();
  await drawRectangle(page, [0, 0], [120, 60], 'Keep this diagram');
  await expect.poll(() => page.evaluate(() => window.LedgerBoardSession.updateSafety().status)).toBe('diagram');
  const download = page.waitForEvent('download');
  await page.getByTestId('topbar-more').click();
  await page.getByRole('menuitem', { name: 'Save a copy as…' }).click();
  await download;
  await expect.poll(() => page.evaluate(() => window.LedgerBoardSession.updateSafety().status)).toBe('diagram');
  await page.locator('#studioBanners [data-banner="download"]').getByRole('button', { name: 'I kept the file' }).click();
  await expect.poll(() => page.evaluate(() => window.LedgerBoardSession.updateSafety().status)).toBe('clean');
});

test('empty diagram folders stay in the working copy and move with the project', async ({ page }) => {
  await folderPicker(page);
  await newBoard(page);
  await page.locator('#startNav').getByRole('link', { name: 'Diagrams' }).click();
  await page.locator('#studioHome').getByRole('button', { name: 'Folders', exact: true }).click();
  await page.getByTestId('tree-new-folder').click();
  const name = page.getByTestId('tree-rename-input');
  await name.fill('Empty');
  await name.press('Enter');
  await expect(page.getByRole('treeitem', { name: 'Empty, folder' })).toBeVisible();
  await page.reload();
  await page.locator('#startNav').getByRole('link', { name: 'Diagrams' }).click();
  const folders = page.locator('#studioHome').getByRole('button', { name: 'Folders', exact: true });
  if (await folders.isVisible()) await folders.click();
  await expect(page.getByRole('treeitem', { name: 'Empty, folder' })).toBeVisible();
  await page.locator('#startNav').getByRole('link', { name: 'Board' }).click();
  await page.locator('#draftSaveShortcut').click();
  await page.locator('#projectPlaceComputer').click();
  await expect.poll(() => page.evaluate(async () => {
    try { return (await (await window.__projectFolder.getDirectoryHandle('diagrams')).getDirectoryHandle('Empty')).kind; }
    catch (error) { if (error.name === 'NotFoundError') return null; throw error; }
  })).toBe('directory');
});

test('an interrupted move can be retried in the same folder without overwriting a different board', async ({ page }) => {
  await folderPicker(page);
  await newBoard(page);
  await quickAdd(page, 'Move this ticket');
  await page.evaluate(() => { window.__projectFolderFailure = 'KANBAN-CONFIG.md'; });
  await page.locator('#draftSaveShortcut').click();
  await page.locator('#projectPlaceName').fill('Move retry');
  await page.locator('#projectPlaceComputer').click();
  await expect(page.locator('#projectPlaceMessage')).toHaveText('The project could not be saved in that folder. Some files are already there, and your project is still here.');
  await expect(page.locator('#projectPlaceDialog')).toBeVisible();
  expect(await page.evaluate(() => window.__projectFolder.source('BOARD.md'))).toContain('Move this ticket');
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Move this ticket');
  await page.locator('#projectPlaceComputer').click();
  await expect(page.locator('#projectPlaceDialog')).toBeHidden();
  await expect.poll(() => page.evaluate(() => window.__projectFolder.source('KANBAN-CONFIG.md'))).toContain('Move retry');
  expect(await page.evaluate(() => window.__projectFolder.source('BOARD.md'))).toContain('Move this ticket');
});

test('OneDrive saves the actual board, diagrams and links together with the returned folder name', async ({ page }, testInfo) => {
  await fake(page, { rootName: 'LedgerBoard from Microsoft' });
  await newBoard(page);
  await quickAdd(page, 'Cloud ticket');
  await waitForSaved(page);
  await openCardDialog(page, 'AO-001');
  await page.locator('#cardDiagramDraw').click();
  await expect(page.locator('#studioCanvas')).toBeVisible();
  await expect.poll(() => page.evaluate(async () => {
    const store = window.__specProjectStore ||= window.LedgerBoardProjectStorage.createStore(window.indexedDB);
    const record = await store.active();
    return (await store.entries(record.id)).some((file) => file.path.endsWith('.ledgerdraw'));
  })).toBe(true);
  await drawRectangle(page, [0, 0], [120, 60], 'Cloud picture');
  await expect.poll(() => page.evaluate(async () => {
    const store = window.__specProjectStore;
    const record = await store.active();
    return (await store.entries(record.id)).find((file) => file.path.endsWith('.ledgerdraw'))?.source;
  })).toContain('Cloud picture');
  await page.locator('#startNav').getByRole('link', { name: 'Board' }).click();
  await page.locator('#draftSaveShortcut').click();
  await expect(page.locator('#projectPlaceDialog')).toBeVisible();
  await page.locator('#projectPlaceName').fill('Together');
  await projectVisual(page, testInfo, 'place-project');
  if (process.env.LEDGERBOARD_VISUAL) await page.setViewportSize({ width: 1280, height: 720 });
  await page.locator('#projectPlaceOneDrive').click();
  const root = 'Apps/LedgerBoard from Microsoft/Together';
  await saved(page, `${root}/BOARD.md`);
  await projectVisual(page, testInfo, 'saved-project');
  if (process.env.LEDGERBOARD_VISUAL) await page.setViewportSize({ width: 1280, height: 720 });
  const files = await page.evaluate(() => window.__projectDrive.files());
  expect(files[`${root}/BOARD.md`]).toContain('Cloud ticket');
  expect(files[`${root}/KANBAN-CONFIG.md`]).toBeTruthy();
  expect(files[`${root}/KANBAN-HISTORY.md`]).toContain('"event":"created"');
  const diagram = Object.entries(files).find(([path]) => path.startsWith(`${root}/diagrams/`) && path.endsWith('.ledgerdraw'));
  expect(diagram).toBeTruthy();
  expect(diagram[1]).toContain('AO-001');
  expect(diagram[1]).toContain('Cloud picture');
  expect(files[`${root}/BOARD.md`]).toContain(diagram[0].split('/').at(-1).replace('.ledgerdraw', ''));
  expect(await page.evaluate(() => window.__projectDrive.state.calls.some((call) => call.url.includes('/createUploadSession')))).toBe(false);
  await page.locator('#saveStateAction').click();
  await expect(page.locator('#projectPlaceOneDrivePath')).toContainText('Apps / LedgerBoard from Microsoft / Together');
  await expect(page.locator('#projectPlaceOneDrive')).toHaveAttribute('aria-current', 'true');
});

test('browser persistence is requested only after saving and never holds up a save', async ({ page }) => {
  await fake(page);
  await page.addInitScript(() => {
    window.__projectPersistenceCalls = 0;
    Object.defineProperty(navigator, 'storage', { configurable: true, value: {
      persist() { window.__projectPersistenceCalls++; return new Promise(() => {}); },
    } });
  });
  await newBoard(page);
  expect(await page.evaluate(() => window.__projectPersistenceCalls)).toBe(0);
  await choose(page, 'Durable');
  await saved(page, appFile('Durable'));
  await expect.poll(() => page.evaluate(() => window.__projectPersistenceCalls)).toBe(1);
  await quickAdd(page, 'Still saved');
  await expect.poll(() => page.evaluate(() => window.__projectDrive.files()['Apps/LedgerBoard/Durable/BOARD.md'])).toContain('Still saved');
  await expect(page.locator('#saveStateLabel')).toHaveText('Saved to OneDrive');
  expect(await page.evaluate(() => window.__projectPersistenceCalls)).toBe(1);
});

test('the project name is the board title in OneDrive and settings', async ({ page }) => {
  await fake(page);
  await newBoard(page);
  await choose(page, 'Garden plan');
  await saved(page, appFile('Garden plan'));
  await expect(page.locator('#projectName')).toHaveText('Garden plan');
  await expect(page).toHaveTitle('LedgerBoard · Garden plan');
  await expect.poll(() => page.evaluate(() => window.__projectDrive.files()['Apps/LedgerBoard/Garden plan/KANBAN-CONFIG.md']))
    .toContain('"boardTitle": "Garden plan"');
  await openSettings(page);
  await expect(page.locator('#configBoardTitle')).toHaveValue('Garden plan');
  await page.locator('#settingsCloseButton').click();

  await boardAction(page, '#projectRenameButton');
  await page.locator('#projectRenameName').fill('Allotment');
  await page.locator('#projectRenameForm').getByRole('button', { name: 'Rename' }).click();
  await expect(page.locator('#projectName')).toHaveText('Allotment');
  await expect(page).toHaveTitle('LedgerBoard · Allotment');
  await expect.poll(() => page.evaluate(() => window.__projectDrive.files()['Apps/LedgerBoard/Garden plan/KANBAN-CONFIG.md']))
    .toContain('"boardTitle": "Allotment"');
  await page.locator('#startNav').getByRole('link', { name: 'Diagrams' }).click();
  await expect(page.locator('.studio-tree__root')).toContainText('Allotment');
  await page.locator('#startNav').getByRole('link', { name: 'Board' }).click();
  await openSettings(page);
  await expect(page.locator('#configBoardTitle')).toHaveValue('Allotment');
  await page.locator('#configBoardTitle').fill('The garden');
  await expect(page.locator('#projectName')).toHaveText('The garden');
  await expect(page).toHaveTitle('LedgerBoard · The garden');
  await page.locator('#settingsCloseButton').click();
  await expect.poll(() => page.evaluate(() => window.__projectDrive.files()['Apps/LedgerBoard/Garden plan/KANBAN-CONFIG.md']))
    .toContain('"boardTitle": "The garden"');
});

test('the renamed project travels to a computer folder and survives reopening', async ({ page }) => {
  await fake(page);
  await folderPicker(page);
  await newBoard(page);
  await choose(page, 'Garden plan');
  await saved(page, appFile('Garden plan'));
  await boardAction(page, '#projectRenameButton');
  await page.locator('#projectRenameName').fill('The garden');
  await page.locator('#projectRenameForm').getByRole('button', { name: 'Rename' }).click();
  await expect.poll(() => page.evaluate(() => window.__projectDrive.files()['Apps/LedgerBoard/Garden plan/KANBAN-CONFIG.md']))
    .toContain('"boardTitle": "The garden"');
  await page.locator('#saveStateAction').click();
  await page.locator('#projectPlaceComputer').click();
  await expect(page.locator('#projectPlaceDialog')).toBeHidden();
  await expect(page.locator('#saveStateLabel')).toHaveText('Saved');
  await expect(page.locator('#saveState')).toHaveAttribute('data-state', 'saved');
  await expect(page.locator('#toastRegion')).toContainText('The garden is now in the folder Other board. The copy in OneDrive stays where it was.');
  await expect.poll(() => page.evaluate(() => window.__projectFolder.source('KANBAN-CONFIG.md')))
    .toContain('"boardTitle": "The garden"');
  await expect(page.locator('#projectName')).toHaveText('The garden');
  await expect(page).toHaveTitle('LedgerBoard · The garden');
  await page.locator('#startHomeLink').click();
  await page.locator('#startNewBoardButton').click();
  await page.locator('#boardActionsToggle').click();
  await page.locator('#connectButton').click();
  await page.locator('#projectPlaceComputer').click();
  await expect(page.locator('#projectName')).toHaveText('The garden');
  await openSettings(page);
  await expect(page.locator('#configBoardTitle')).toHaveValue('The garden');
});

test('a taken name is never overwritten and a later conflict keeps both versions', async ({ page }) => {
  await fake(page);
  await newBoard(page);
  await quickAdd(page, 'Our ticket');
  await waitForSaved(page);
  await page.evaluate(() => window.__projectDrive.put('Apps/LedgerBoard/Taken/BOARD.md', 'another project'));
  await choose(page, 'Taken');
  await saved(page, appFile('Taken 2'));
  const files = await page.evaluate(() => window.__projectDrive.files());
  expect(files[appFile('Taken')]).toBe('another project');
  expect(files[appFile('Taken 2')]).toContain('Our ticket');
  expect(files['Apps/LedgerBoard/Taken 2/KANBAN-CONFIG.md']).toContain('"boardTitle": "Taken 2"');
  await expect(page.locator('#projectName')).toHaveText('Taken 2');
  await expect(page.locator('#toastRegion')).toContainText('That name was taken');

  await page.evaluate(() => window.__projectDrive.put('Apps/LedgerBoard/Taken 2/BOARD.md', 'remote edit'));
  await quickAdd(page, 'Local after conflict');
  await expect(page.locator('#saveStateAction')).toHaveText('Choose');
  await expect(page.locator('#saveStatePhrase')).toHaveText('Changed in both places');
  expect(await page.evaluate(() => window.__projectDrive.files()['Apps/LedgerBoard/Taken 2/BOARD.md'])).toBe('remote edit');
  await expect(page.locator('[data-card-id="AO-002"]')).toContainText('Local after conflict');
});

test('a blocked sign-in and a cancelled sign-in keep the project, and retry works', async ({ page }) => {
  await fake(page);
  await newBoard(page);
  await quickAdd(page, 'Still local');
  await waitForSaved(page);
  await page.evaluate(() => { window.__projectDrive.state.blocked = true; });
  await choose(page, 'Retry');
  await expect(page.locator('#projectPlaceMessage')).toContainText('popup');
  await expect(page.locator('#projectPlaceRetry')).toBeVisible();
  await page.evaluate(() => { window.__projectDrive.state.blocked = false; window.__projectDrive.authorize('wait'); });
  await page.locator('#projectPlaceRetry').click();
  await expect(page.locator('#projectPlaceMessage')).toHaveText('Waiting for Microsoft');
  await page.locator('#projectPlaceCancel').click();
  await expect(page.locator('#projectPlaceMessage')).toContainText('Sign-in cancelled');
  await page.locator('#projectPlaceClose').click();
  await expect(page.locator('#saveStatePhrase')).toHaveText('Only in this browser');
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Still local');
  await page.evaluate(() => window.__projectDrive.authorize('accept'));
  await choose(page, 'Retry');
  await saved(page, appFile('Retry'));
});

test('a severed opener still accepts matching sign-in and offline work retries without an event', async ({ page }) => {
  await fake(page, { sever: true });
  await newBoard(page);
  await choose(page, 'Offline');
  await saved(page, appFile('Offline'));
  await page.setViewportSize({ width: 360, height: 844 });
  await page.evaluate(() => window.__projectDrive.offline(true));
  await quickAdd(page, 'Offline edit');
  await expect(page.locator('#saveStateAction')).toHaveText('Will save when the connection is back');
  await expect(page.locator('#saveStateAction')).toHaveAccessibleName('Will save when the connection is back');
  expect(await page.locator('#saveStateAction').evaluate((button) => getComputedStyle(button, '::after').content)).toBe('"Offline"');
  expect(await page.evaluate(() => window.__projectDrive.files()['Apps/LedgerBoard/Offline/BOARD.md'])).not.toContain('Offline edit');
  await page.locator('#saveStateAction').click();
  await expect(page.locator('#toastRegion')).toContainText('Will save when the connection is back');
  await page.evaluate(() => window.__projectDrive.offline(false));
  await expect.poll(() => page.evaluate(() => window.__projectDrive.files()['Apps/LedgerBoard/Offline/BOARD.md'])).toContain('Offline edit');
  await expect(page.locator('#saveStateLabel')).toHaveText('Saved to OneDrive');
});

test('a quota, an interrupted upload and a closed tab retain the working copy', async ({ page, context }) => {
  await fake(page);
  await newBoard(page);
  await choose(page, 'Recover');
  await saved(page, appFile('Recover'));
  await page.evaluate(() => window.__projectDrive.fault('full'));
  await quickAdd(page, 'Quota edit');
  await expect(page.locator('#saveStateAction')).toHaveText('OneDrive is full. Your copy is safe here.');
  expect(await page.evaluate(() => window.__projectDrive.files()['Apps/LedgerBoard/Recover/BOARD.md'])).not.toContain('Quota edit');
  await page.locator('#saveStateAction').click();
  await expect.poll(() => page.evaluate(() => window.__projectDrive.files()['Apps/LedgerBoard/Recover/BOARD.md'])).toContain('Quota edit');
  await page.evaluate(() => window.__projectDrive.fault('upload-stop'));
  await quickAdd(page, 'Interrupted edit');
  await expect(page.locator('#saveStateAction')).toHaveText('Will save when the connection is back');
  expect(await page.evaluate(() => window.__projectDrive.files()['Apps/LedgerBoard/Recover/BOARD.md'])).not.toContain('Interrupted edit');
  await page.evaluate(() => window.__projectDrive.offline(true));
  await page.close();
  const next = await context.newPage();
  await fake(next);
  await next.goto('/?standalone=1#board');
  await expect(next.locator('[data-card-id="AO-002"]')).toContainText('Interrupted edit');
  await expect(next.locator('#saveStateAction')).toHaveText('Sign in to OneDrive to save');
  await expect.poll(() => next.evaluate(async () => {
    const store = window.__specProjectStore ||= window.LedgerBoardProjectStorage.createStore(window.indexedDB);
    const record = await store.active();
    return (await store.read(record.id, 'BOARD.md'));
  })).toContain('Interrupted edit');
});

test('token refresh is silent and an expired sign-in offers one selection without losing edits', async ({ page }) => {
  await page.clock.install();
  await fake(page, { expiresIn: 61 });
  await newBoard(page);
  await choose(page, 'Tokens');
  await saved(page, appFile('Tokens'));
  await page.clock.fastForward(2_000);
  await expect.poll(() => page.evaluate(() => window.__projectDrive.state.tokens.length)).toBeGreaterThan(1);
  expect(await page.evaluate(() => window.__projectDrive.state.calls.some((call) => call.url.includes('/oauth2/v2.0/token')))).toBe(true);
  await expect(page.locator('#saveStateLabel')).toHaveText('Saved to OneDrive');
  await page.evaluate(() => window.__projectDrive.expire());
  await page.clock.fastForward(62_000);
  await quickAdd(page, 'Kept after token expiry');
  await page.clock.fastForward(4_000);
  await expect(page.locator('#saveStateAction')).toHaveText('Sign in to OneDrive to save');
  expect(await page.evaluate(() => window.__projectDrive.files()['Apps/LedgerBoard/Tokens/BOARD.md'])).not.toContain('Kept after token expiry');
  await page.evaluate(() => window.__projectDrive.authorize('accept'));
  await page.locator('#saveStateAction').click();
  await expect.poll(() => page.evaluate(() => window.__projectDrive.files()['Apps/LedgerBoard/Tokens/BOARD.md'])).toContain('Kept after token expiry');
  await expect(page.locator('#saveStateLabel')).toHaveText('Saved to OneDrive');
});

test('a 401 renews the token and repeats the write without asking for sign-in', async ({ page }) => {
  await fake(page);
  await newBoard(page);
  await choose(page, 'Renew');
  await saved(page, appFile('Renew'));
  await page.evaluate(() => window.__projectDrive.fault('unauthorized'));
  await quickAdd(page, 'Renewed without interruption');
  await expect.poll(() => page.evaluate(() => window.__projectDrive.files()['Apps/LedgerBoard/Renew/BOARD.md'])).toContain('Renewed without interruption');
  await expect(page.locator('#saveStateLabel')).toHaveText('Saved to OneDrive');
  expect(await page.evaluate(() => window.__projectDrive.state.tokens.length)).toBe(2);
  expect(await page.evaluate(() => window.__projectDrive.state.calls.filter((call) => call.url.includes('/oauth2/v2.0/token')).length)).toBe(2);
});

test('follows opaque browser download redirects without bearer headers', async ({ page }) => {
  await page.goto('/?standalone=1#board');
  const result = await page.evaluate(async () => {
    const requests = [];
    const graph = window.LedgerBoardOneDrive.createGraphTransport({
      storage: window.LedgerBoardStorage, auth: { accessToken: async () => 'private-browser-token' }, retryAttempts: 1,
      fetchImpl: async (url, options) => {
        requests.push({ url, headers: options.headers, redirect: options.redirect });
        if (options.redirect === 'manual') return { ok: false, status: 0, type: 'opaqueredirect' };
        return { ok: true, status: 200, url: 'https://my.microsoftpersonalcontent.com/final', text: async () => 'redirected board' };
      },
    });
    const source = await graph.readFile('BOARD.md', {
      id: 'board-id', name: 'BOARD.md', eTag: 'board-1',
      '@microsoft.graph.downloadUrl': 'https://tenant.files.1drv.com/first',
    });
    return { source, requests };
  });
  expect(result.source).toBe('redirected board');
  expect(result.requests.map(({ redirect }) => redirect)).toEqual(['manual', 'follow']);
  expect(result.requests.every(({ headers }) => headers.Authorization === undefined && headers['If-Match'] === undefined)).toBe(true);
});

test('a file deleted remotely is never recreated and two tabs share the same working copy', async ({ page, context }) => {
  await fake(page);
  await newBoard(page);
  await choose(page, 'Tabs');
  await saved(page, appFile('Tabs'));
  const initialWrites = await page.evaluate(() => window.__projectDrive.state.calls.filter((call) => call.method === 'PUT').length);
  const initialBoardWrites = await page.evaluate(() => window.__projectDrive.state.calls.filter((call) => call.method === 'PUT' && call.url.includes('BOARD.md')).length);
  const second = await context.newPage();
  await fake(second);
  await second.goto('/?standalone=1#board');
  await expect(second.locator('#saveStateAction')).toHaveText('Sign in to OneDrive');
  await quickAdd(page, 'Changed in the first tab');
  await expect.poll(() => page.evaluate(() => window.__projectDrive.files()['Apps/LedgerBoard/Tabs/BOARD.md'])).toContain('Changed in the first tab');
  await expect(second.locator('[data-card-id="AO-001"]')).toContainText('Changed in the first tab');
  await quickAdd(second, 'Changed in the second tab');
  await expect.poll(() => page.evaluate(() => window.__projectDrive.files()['Apps/LedgerBoard/Tabs/BOARD.md'])).toContain('Changed in the second tab');
  await expect(page.locator('[data-card-id="AO-002"]')).toContainText('Changed in the second tab');
  await expect(page.locator('#saveStateLabel')).toHaveText('Saved to OneDrive');
  const writes = await page.evaluate(() => window.__projectDrive.state.calls.filter((call) => call.method === 'PUT' && call.url.includes('BOARD.md')).length);
  expect(writes).toBe(initialBoardWrites + 2);
  const itemWrites = await page.evaluate(() => window.__projectDrive.state.calls.filter((call) => call.method === 'PUT').length);
  expect(itemWrites).toBe(initialWrites + 4);
  await page.evaluate(() => window.__projectDrive.remove('Apps/LedgerBoard/Tabs/BOARD.md'));
  await quickAdd(page, 'Kept after remote deletion');
  await expect(page.locator('#saveStateAction')).toHaveText('Choose');
  await expect(page.locator('#saveStatePhrase')).toHaveText('Changed in both places');
  expect(await page.evaluate(() => window.__projectDrive.files()['Apps/LedgerBoard/Tabs/BOARD.md'])).toBeUndefined();
  await expect(second.locator('[data-card-id="AO-003"]')).toContainText('Kept after remote deletion');
});

test('the place dialog fits a phone and exposes only the cloud in the saved bar', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fake(page);
  await newBoard(page);
  await expect(page.locator('#draftSaveShortcut')).toHaveText('Choose where to save');
  const shortcut = await page.locator('#draftSaveShortcut').boundingBox();
  const diagrams = await page.locator('#startNav [data-start-view="diagrams"]').boundingBox();
  expect(shortcut.x).toBeGreaterThanOrEqual(diagrams.x + diagrams.width);
  expect(await page.locator('#draftSaveShortcut').evaluate((button) => getComputedStyle(button, '::after').content)).toBe('"Save"');
  await page.locator('#draftSaveShortcut').click();
  const dialog = page.locator('#projectPlaceDialog');
  await expect(dialog).toBeVisible();
  const bounds = await dialog.boundingBox();
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.width).toBeLessThanOrEqual(390);
  await expect(page.locator('#projectPlaceGithub')).toBeVisible();
  await projectVisual(page, testInfo, 'place');
  if (process.env.LEDGERBOARD_VISUAL) await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('#projectPlaceOneDrive').click();
  await saved(page, appFile('Untitled project'));
  await expect(page.locator('#saveStateAction')).toHaveCSS('font-size', '0px');
  await expect(page.locator('#saveStateIcon svg')).toBeVisible();
  await expect(page.locator('#saveStateIcon')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(page.locator('#draftSaveShortcut')).toBeHidden();
  await projectVisual(page, testInfo, 'saved');
  if (process.env.LEDGERBOARD_VISUAL) await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(page.locator('#saveStateAction')).toHaveText('Sign in to OneDrive');
  await expect(page.locator('#saveStateAction')).toHaveCSS('font-size', '0px');
  await expect(page.locator('#saveStateAction')).toBeVisible();
  await expect(page.locator('#startThemeButton')).toBeVisible();
  expect(await page.locator('#saveStateAction').evaluate((button) => getComputedStyle(button, '::after').content)).toBe('"Sign in"');
  const signIn = await page.locator('#saveStateAction').boundingBox();
  const theme = await page.locator('#startThemeButton').boundingBox();
  expect(signIn.x + signIn.width).toBeLessThanOrEqual(theme.x);
});

test('phone project states keep short labels clear of the cloud and theme button', async ({ page }) => {
  await fake(page);
  await newBoard(page);
  await choose(page, 'Phone');
  await saved(page, appFile('Phone'));
  const id = await activeProject(page);
  for (const width of [320, 360, 390]) {
    await page.setViewportSize({ width, height: 844 });
    const statuses = [
      ['saved', 'Saved to OneDrive', ''],
      ['saving', 'Saving', 'Saving'],
      ['auth', 'Sign in to OneDrive', 'Sign in'],
      ['offline', 'Will save when the connection is back', 'Offline'],
      ['full', 'OneDrive is full. Your copy is safe here.', 'Full'],
      ['conflict', 'Changed in both places. Your copy is still here.', 'Choose'],
      ['retry', 'OneDrive is busy. Your changes will save shortly.', 'Not saved'],
      ['error', 'Could not save. Your copy is still here.', 'Not saved'],
    ];
    for (const [state, phrase, short] of statuses) {
      await page.evaluate(({ id, state }) => {
        window.dispatchEvent(new MessageEvent('message', { data: {
          type: 'projectState', project: { id, name: 'Phone', kind: 'board', place: 'onedrive', persistent: true }, state: { state },
        } }));
      }, { id, state });
      const action = page.locator('#saveStateAction');
      const icon = page.locator('#saveStateIcon');
      await expect(action).toHaveAccessibleName(state === 'saved' ? 'Saved to OneDrive. Change where this project lives' : phrase);
      expect(await action.evaluate((button) => getComputedStyle(button, '::after').content)).toBe(short ? `"${short}"` : '""');
      if (state === 'saved') {
        await expect(icon.locator('svg')).toBeVisible();
        expect((await action.boundingBox()).width).toBe(0);
      } else {
        await expect(icon).toBeHidden();
        expect(await action.evaluate((button) => getComputedStyle(button, '::after').position)).toBe('static');
        const button = await action.boundingBox();
        const theme = await page.locator('#startThemeButton').boundingBox();
        expect(button.x + button.width).toBeLessThanOrEqual(theme.x);
      }
    }
  }
  await page.reload();
  await expect(page.locator('#saveStateAction')).toHaveText('Sign in to OneDrive');
  await page.locator('#saveStateAction').click();
  await expect(page.locator('#projectPlaceMessage')).toContainText('Sign in to OneDrive');
});

test('focus checks wait ten seconds while an explicit check reads OneDrive at once', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-25T12:00:00.000Z'));
  await fake(page);
  await newBoard(page);
  await choose(page, 'Focus checks');
  await saved(page, appFile('Focus checks'));
  await page.evaluate(() => new Promise((resolve) => {
    const listener = (event) => {
      if (event.data?.type !== 'diagramResult' || event.data.requestId !== 'initial-focus-check') return;
      window.removeEventListener('message', listener);
      resolve();
    };
    window.addEventListener('message', listener);
    window.acquireVsCodeApi().postMessage({ type: 'projectCheck', force: true, requestId: 'initial-focus-check' });
  }));
  await page.evaluate(() => {
    window.__projectDrive.state.calls.length = 0;
    window.__focusReplies = 0;
    window.addEventListener('message', (event) => {
      if (event.data?.type === 'diagramResult' && event.data.requestId === undefined) window.__focusReplies++;
    });
    for (let index = 0; index < 3; index++) window.dispatchEvent(new Event('focus'));
  });
  await expect.poll(() => page.evaluate(() => window.__focusReplies)).toBe(3);
  const folderReads = () => page.evaluate(() => window.__projectDrive.state.calls.filter((call) =>
    new URL(call.url).pathname.endsWith(`/items/${window.__projectDrive.state.children.get('app-root').get('Focus checks')}/children`)).length);
  expect(await folderReads()).toBe(0);
  await page.clock.setFixedTime(new Date('2026-12-25T12:00:11.000Z'));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect.poll(folderReads).toBe(1);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect.poll(() => page.evaluate(() => window.__focusReplies)).toBe(5);
  expect(await folderReads()).toBe(1);
  await page.evaluate(() => new Promise((resolve) => {
    const listener = (event) => {
      if (event.data?.type !== 'diagramResult' || event.data.requestId !== 'explicit-focus-check') return;
      window.removeEventListener('message', listener);
      resolve();
    };
    window.addEventListener('message', listener);
    window.acquireVsCodeApi().postMessage({ type: 'projectCheck', force: true, requestId: 'explicit-focus-check' });
  }));
  expect(await folderReads()).toBe(2);
});

test('an incoming diagram conflict shows both pictures and keeps both versions when chosen', async ({ page }, testInfo) => {
  await fake(page);
  await newBoard(page);
  await quickAdd(page, 'Two versions');
  await openCardDialog(page, 'AO-001');
  await page.locator('#cardDiagramDraw').click();
  await expect(page.locator('#studioCanvas')).toBeVisible();
  await drawRectangle(page, [0, 0], [120, 60], 'My version');
  await page.locator('#startNav').getByRole('link', { name: 'Board' }).click();
  await choose(page, 'Diagram conflict');
  await saved(page, appFile('Diagram conflict'));
  const path = await page.evaluate(() => Object.keys(window.__projectDrive.files()).find((path) => path.endsWith('.ledgerdraw')));
  await expect.poll(() => page.evaluate((path) => window.__projectDrive.files()[path], path)).toContain('My version');
  await page.locator('#startNav').getByRole('link', { name: 'Diagrams' }).click();
  await expect(page.locator('#studioCanvas')).toBeVisible();
  await page.evaluate(() => window.__projectDrive.offline(true));
  await page.evaluate(() => {
    const store = window.LedgerBoardStudio.store;
    store.setText(store.getState().page.order[0], 'My version / My change');
  });
  await expect.poll(() => page.evaluate(async (path) => {
    const store = window.__specProjectStore ||= window.LedgerBoardProjectStorage.createStore(window.indexedDB);
    return store.read((await store.active()).id, path.slice(path.indexOf('/diagrams/') + 1));
  }, path)).toContain('My change');
  await page.evaluate((path) => {
    const drive = window.__projectDrive;
    const source = drive.files()[path];
    const document = window.LedgerBoardDiagram.readDiagram(source).document;
    document.title = 'The other version';
    drive.put(path, window.LedgerBoardDiagram.writeDiagram(document));
    drive.offline(false);
  }, path);
  await page.evaluate(() => window.acquireVsCodeApi().postMessage({ type: 'projectFlush' }));
  await expect(page.locator('#projectConflictDialog')).toBeVisible();
  await expect(page.locator('#projectConflictTitle')).toHaveText('“Two versions” changed in both places.');
  await expect(page.locator('#projectConflictTitle')).toBeFocused();
  await expect(page.locator('#projectConflictClose svg use')).toHaveAttribute('href', '#board-close');
  await expect(page.locator('#projectConflictMine')).toHaveAccessibleName(/Mine.*here, just now/);
  await expect(page.locator('#projectConflictOther')).toHaveAccessibleName(/The other one.*in OneDrive/);
  await expect(page.locator('#projectConflictBoth')).toBeVisible();
  await expect(page.locator('#projectConflictBothCopy')).toHaveText('The other one is added as “Two versions (other)”.');
  await expect(page.locator('#projectConflictMinePicture svg')).toHaveCount(1);
  await expect(page.locator('#projectConflictOtherPicture svg')).toHaveCount(1);
  const colors = new Set();
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: width === 1280 ? 860 : 844 });
    for (const theme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: theme });
      await page.evaluate((theme) => window.LedgerBoardEntry.theme(theme === 'dark'), theme);
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      const mine = await page.locator('#projectConflictMine').boundingBox();
      const other = await page.locator('#projectConflictOther').boundingBox();
      if (width === 390) expect(other.y).toBeGreaterThan(mine.y + mine.height);
      else expect(other.y).toBe(mine.y);
      await expect(page.locator('#projectConflictMinePicture')).toHaveCSS('background-image', /radial-gradient/);
      const violet = await page.evaluate(() => {
        const probe = document.createElement('span');
        probe.style.background = 'var(--violet)';
        document.body.append(probe);
        const color = getComputedStyle(probe).backgroundColor;
        probe.remove();
        return color;
      });
      await expect.poll(() => page.locator('#projectConflictBoth').evaluate((button) => getComputedStyle(button).backgroundColor)).toBe(violet);
      colors.add(await page.locator('#projectConflictBoth').evaluate((button) => getComputedStyle(button).backgroundColor));
      if (process.env.LEDGERBOARD_VISUAL) await page.screenshot({ path: testInfo.outputPath(`conflict-${width}-${theme}.png`) });
    }
  }
  expect(colors.size).toBe(2);
  await page.locator('#projectConflictBoth').click();
  await expect(page.locator('#projectConflictDialog')).toBeHidden();
  await expect.poll(() => page.evaluate((path) => Object.keys(window.__projectDrive.files()).filter((item) => item.endsWith('.ledgerdraw') && item.startsWith(path.slice(0, path.lastIndexOf('/') + 1))).length, path)).toBe(2);
  const copies = await page.evaluate(() => Object.entries(window.__projectDrive.files()).filter(([path]) => path.endsWith('.ledgerdraw')));
  expect(copies.some(([, source]) => source.includes('My change'))).toBe(true);
  expect(copies.some(([, source]) => source.includes('The other version'))).toBe(true);
});

test('an incoming diagram question waits while typing and the bar opens it without stealing focus', async ({ page }) => {
  await fake(page);
  await newBoard(page);
  await quickAdd(page, 'Two versions');
  await openCardDialog(page, 'AO-001');
  await page.locator('#cardDiagramDraw').click();
  await drawRectangle(page, [0, 0], [120, 60], 'My version');
  await page.locator('#startNav').getByRole('link', { name: 'Board' }).click();
  await choose(page, 'Busy');
  await saved(page, appFile('Busy'));
  const path = await page.evaluate(() => Object.keys(window.__projectDrive.files()).find((path) => path.endsWith('.ledgerdraw')));
  await page.locator('#startNav').getByRole('link', { name: 'Diagrams' }).click();
  await page.evaluate(() => {
    const store = window.LedgerBoardStudio.store;
    store.setText(store.getState().page.order[0], 'Mine changed');
  });
  await expect.poll(() => page.evaluate(async (path) => {
    const store = window.LedgerBoardProjectStorage.createStore(window.indexedDB);
    return store.read((await store.active()).id, path.slice(path.indexOf('/diagrams/') + 1));
  }, path)).toContain('Mine changed');
  await page.locator('#startNav').getByRole('link', { name: 'Board' }).click();
  await page.locator('[data-card-id="AO-001"]').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#cardDialog')).toBeVisible();
  await page.locator('#cardTitle').fill('Still typing');
  await page.evaluate((path) => {
    const drive = window.__projectDrive;
    const source = drive.files()[path];
    const document = window.LedgerBoardDiagram.readDiagram(source).document;
    document.title = 'Their title';
    drive.put(path, window.LedgerBoardDiagram.writeDiagram(document));
    window.acquireVsCodeApi().postMessage({ type: 'projectFlush' });
  }, path);
  await expect(page.locator('#saveStateAction')).toHaveAttribute('data-short', 'Choose');
  await expect(page.locator('#projectConflictDialog')).toBeHidden();
  await expect(page.locator('#cardTitle')).toBeFocused();
  await expect(page.locator('#cardTitle')).toHaveValue('Still typing');
  await page.locator('#cardDialog [data-close-dialog]').click();
  await expect(page.locator('#projectConflictDialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#projectConflictDialog')).toBeHidden();
  await page.locator('#saveStateAction').click();
  await expect(page.locator('#projectConflictDialog')).toBeVisible();
  await expect(page.locator('#projectConflictTitle')).toBeFocused();
  await expect(page.locator('#projectConflictTitle')).toHaveText('“Two versions” changed in both places.');
});

test('deleted files wait on Home, survive a reload and stay until Undo or Close', async ({ page }) => {
  test.setTimeout(60_000);
  await fake(page);
  await newBoard(page);
  await quickAdd(page, 'With a diagram');
  await openCardDialog(page, 'AO-001');
  await page.locator('#cardDiagramDraw').click();
  await drawRectangle(page, [0, 0], [120, 60], 'A diagram');
  await page.locator('#startNav').getByRole('link', { name: 'Board' }).click();
  await choose(page, 'Deletion');
  await saved(page, appFile('Deletion'));
  const path = await page.evaluate(() => Object.keys(window.__projectDrive.files()).find((path) => path.endsWith('.ledgerdraw')));
  await expect.poll(() => page.evaluate((path) => window.__projectDrive.files()[path], path)).toContain('A diagram');
  await page.locator('#startHomeLink').click();
  await page.evaluate((path) => {
    window.__projectDrive.remove(path);
    window.acquireVsCodeApi().postMessage({ type: 'projectFlush' });
  }, path);
  await expect.poll(() => page.evaluate(async () => {
    const store = window.LedgerBoardProjectStorage.createStore(window.indexedDB);
    return Object.keys(await store.deletions((await store.active()).id)).length;
  })).toBe(1);
  await expect(page.locator('#toastRegion')).not.toContainText('deleted in OneDrive');
  await page.evaluate(() => window.sessionStorage.setItem('project-test-drive', JSON.stringify(window.__projectDrive.files())));
  await page.reload();
  await expect(page.locator('#toastRegion')).not.toContainText('deleted in OneDrive');
  await page.evaluate(() => {
    window.__projectDrive.mkdir('Apps/LedgerBoard/Deletion');
    for (const [path, source] of Object.entries(JSON.parse(window.sessionStorage.getItem('project-test-drive')))) window.__projectDrive.put(path, source);
  });
  await page.clock.install();
  await page.locator('#startContinue').click();
  const toast = page.locator('#toastRegion .toast').filter({ hasText: 'A file was deleted in OneDrive.' });
  await expect(toast).toBeVisible();
  await page.clock.fastForward(10_000);
  await expect(toast).toBeVisible();
  await page.locator('#saveStateAction').click();
  await expect(page.locator('#saveStateLabel')).toHaveText('Saved to OneDrive');
  await toast.getByRole('button', { name: 'Undo' }).click();
  await expect(toast).toHaveCount(0);
  await expect.poll(() => page.evaluate((path) => window.__projectDrive.files()[path], path)).toContain('A diagram');
  await page.evaluate((path) => {
    window.__projectDrive.remove(path);
    window.acquireVsCodeApi().postMessage({ type: 'projectFlush' });
  }, path);
  await expect(toast).toBeVisible();
  await toast.getByRole('button', { name: 'Close message' }).click();
  await expect(toast).toHaveCount(0);
  await page.clock.resume();
  await page.reload();
  await expect(page.locator('#toastRegion')).not.toContainText('deleted in OneDrive');
});

test('the project name focus frame is not clipped at desktop or phone widths', async ({ page }) => {
  await fake(page);
  await newBoard(page);
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await page.locator('#draftSaveShortcut').click();
    const field = page.locator('#projectPlaceName');
    await expect(field).toBeFocused();
    const body = await page.locator('#projectPlaceDialog .dialog-body').evaluate((node) => ({ x: getComputedStyle(node).overflowX, y: getComputedStyle(node).overflowY }));
    expect(body).toEqual({ x: 'visible', y: 'visible' });
    const bounds = await field.boundingBox();
    const dialog = await page.locator('#projectPlaceDialog').boundingBox();
    expect(bounds.x - dialog.x).toBeGreaterThanOrEqual(8);
    expect(dialog.x + dialog.width - bounds.x - bounds.width).toBeGreaterThanOrEqual(8);
    await page.locator('#projectPlaceClose').click();
  }
});

test('an incoming board change keeps an open ticket and applies after it closes', async ({ page }) => {
  await fake(page);
  await newBoard(page);
  await quickAdd(page, 'Here');
  await choose(page, 'Incoming board');
  await saved(page, appFile('Incoming board'));
  await openCardDialog(page, 'AO-001');
  await page.evaluate(() => {
    const drive = window.__projectDrive;
    const path = 'Apps/LedgerBoard/Incoming board/BOARD.md';
    const board = window.LedgerBoardModel.parseBoard(drive.files()[path]);
    const card = window.LedgerBoardModel.createCard(board, { title: 'There', area: 'general' });
    card.id = 'AO-002';
    board.columns[0].cards.push(card);
    drive.put(path, window.LedgerBoardModel.serializeBoard(board));
    window.acquireVsCodeApi().postMessage({ type: 'projectFlush' });
  });
  await expect.poll(() => page.evaluate(async () => {
    const store = window.__specProjectStore ||= window.LedgerBoardProjectStorage.createStore(window.indexedDB);
    return store.read((await store.active()).id, 'BOARD.md');
  })).toContain('There');
  await expect(page.locator('#cardDialog')).toBeVisible();
  await expect(page.locator('#cardTitle')).toHaveValue('Here');
  await page.locator('#cardDialog [data-close-dialog]').click();
  await expect(page.locator('[data-card-id="AO-002"]')).toBeVisible();
});

test('a held save result never takes a newer title behind typing', async ({ page }) => {
  await fake(page);
  await newBoard(page);
  await quickAdd(page, 'T4');
  await quickAdd(page, 'Second');
  await choose(page, 'Held result');
  const path = appFile('Held result');
  await saved(page, path);
  await page.evaluate(() => {
    const dispatch = window.dispatchEvent;
    window.__heldBoardResolved = [];
    window.dispatchEvent = (event) => {
      if (event.type === 'message' && event.data?.type === 'projectRemote' && event.data.kind === 'board-resolved' && window.__heldSaveResult) {
        window.__heldBoardResolved.push(event);
        return true;
      }
      if (event.type === 'message' && event.data?.type === 'saveResult' && !window.__heldSaveResult) {
        window.__heldSaveResult = event;
        return true;
      }
      return dispatch.call(window, event);
    };
    window.__releaseSaveResult = () => {
      dispatch.call(window, window.__heldSaveResult);
      for (const event of window.__heldBoardResolved.splice(0)) dispatch.call(window, event);
    };
  });
  await openCardDialog(page, 'AO-002');
  await page.locator('#cardTitle').fill('Second local');
  await page.locator('#cardPanelClose').click();
  await expect.poll(() => page.evaluate(() => Boolean(window.__heldSaveResult))).toBe(true);
  await openCardDialog(page, 'AO-001');
  await page.locator('#cardTitle').fill('Mine while saving');
  await page.evaluate((path) => {
    const drive = window.__projectDrive;
    const board = window.LedgerBoardModel.parseBoard(drive.files()[path]);
    board.columns[0].cards.find((card) => card.id === 'AO-001').title = 'T12';
    const source = window.LedgerBoardModel.serializeBoard(board);
    drive.put(path, source);
    window.__heldSaveResult.data.result.boardSource = source;
    window.__releaseSaveResult();
  }, path);
  await expect(page.locator('#cardTitle')).toHaveValue('Mine while saving');
  await expect(page.locator('#cardTitle')).toBeFocused();
  await expect.poll(() => page.evaluate(async () => {
    const store = window.LedgerBoardProjectStorage.createStore(window.indexedDB);
    return (await store.conflicts((await store.active()).id))['ticket:AO-001:title'];
  })).toMatchObject({ local: 'Mine while saving', external: 'T12' });
  await expect(page.locator('[data-card-id="AO-002"]')).toContainText('Second local');
  await expect(page.locator('#projectConflictDialog')).toBeHidden();
  await page.locator('#cardPanelClose').click();
  await expect(page.locator('#projectConflictDialog')).toBeVisible();
  await expect(page.locator('#projectConflictMinePicture')).toHaveText('Mine while saving');
  await expect(page.locator('#projectConflictOtherPicture')).toHaveText('T12');
});

test('a held save result keeps typing when the ticket was deleted outside', async ({ page }) => {
  await fake(page);
  await newBoard(page);
  await quickAdd(page, 'Still here');
  await quickAdd(page, 'Second');
  await choose(page, 'Held deletion');
  const path = appFile('Held deletion');
  await saved(page, path);
  await page.evaluate(() => {
    const dispatch = window.dispatchEvent;
    window.__heldBoardResolved = [];
    window.dispatchEvent = (event) => {
      if (event.type === 'message' && event.data?.type === 'projectRemote' && event.data.kind === 'board-resolved' && window.__heldSaveResult) {
        window.__heldBoardResolved.push(event);
        return true;
      }
      if (event.type === 'message' && event.data?.type === 'saveResult' && !window.__heldSaveResult) {
        window.__heldSaveResult = event;
        return true;
      }
      return dispatch.call(window, event);
    };
    window.__releaseSaveResult = () => {
      dispatch.call(window, window.__heldSaveResult);
      for (const event of window.__heldBoardResolved.splice(0)) dispatch.call(window, event);
    };
  });
  await openCardDialog(page, 'AO-002');
  await page.locator('#cardTitle').fill('Second local');
  await page.locator('#cardPanelClose').click();
  await expect.poll(() => page.evaluate(() => Boolean(window.__heldSaveResult))).toBe(true);
  await openCardDialog(page, 'AO-001');
  await page.locator('#cardTitle').fill('My unsaved title');
  await page.evaluate((path) => {
    const drive = window.__projectDrive;
    const board = window.LedgerBoardModel.parseBoard(drive.files()[path]);
    board.columns[0].cards = board.columns[0].cards.filter((card) => card.id !== 'AO-001');
    const source = window.LedgerBoardModel.serializeBoard(board);
    drive.put(path, source);
    window.__heldSaveResult.data.result.boardSource = source;
    window.__releaseSaveResult();
  }, path);
  await expect(page.locator('#cardTitle')).toHaveValue('My unsaved title');
  await expect(page.locator('#cardTitle')).toBeFocused();
  await expect.poll(() => page.evaluate(async () => {
    const store = window.LedgerBoardProjectStorage.createStore(window.indexedDB);
    return (await store.conflicts((await store.active()).id))['ticket:AO-001:ticket'];
  })).toMatchObject({ kind: 'delete-edit', deleted: 'there' });
  await expect(page.locator('#projectConflictDialog')).toBeHidden();
  await page.locator('#cardPanelClose').click();
  await expect(page.locator('#projectConflictDialog')).toBeVisible();
  await expect(page.locator('#projectConflictMinePicture')).toContainText('My unsaved title');
});

test('a concurrent ticket number keeps both and an open panel follows the local ticket', async ({ page }) => {
  await fake(page);
  await newBoard(page);
  await choose(page, 'Two computers');
  await saved(page, appFile('Two computers'));
  await page.evaluate(() => {
    window.__baseBoard = window.__projectDrive.files()['Apps/LedgerBoard/Two computers/BOARD.md'];
    window.__projectDrive.offline(true);
    let release;
    // Hold an editor save until the cloud has renumbered its ticket.
    window.__diagramSaveGate = new Promise((resolve) => { release = resolve; });
    window.__releaseDiagramSave = () => release();
    const host = window.acquireVsCodeApi();
    const post = host.postMessage;
    host.postMessage = (message) => {
      if (message?.type === 'diagramSave' && message.source.includes('My linked drawing') && !window.__diagramSaveStarted) {
        window.__diagramSaveStarted = true;
        void window.__diagramSaveGate.then(() => post(message));
        return;
      }
      return post(message);
    };
  });
  await quickAdd(page, 'Mine');
  await expect.poll(() => page.evaluate(async () => {
    const store = window.LedgerBoardProjectStorage.createStore(window.indexedDB);
    return store.read((await store.active()).id, 'BOARD.md');
  })).toContain('Mine');
  await openCardDialog(page, 'AO-001');
  await page.locator('#cardDiagramDraw').click();
  await drawRectangle(page, [0, 0], [120, 60], 'My linked drawing');
  await page.locator('#startNav').getByRole('link', { name: 'Board' }).click();
  await page.locator('[data-card-id="AO-001"]').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#cardDialog')).toBeVisible();
  await page.locator('#cardTitle').fill('Still typing');
  await expect.poll(() => page.evaluate(() => Boolean(window.__diagramSaveStarted))).toBe(true);
  await page.evaluate(() => {
    const drive = window.__projectDrive;
    const path = 'Apps/LedgerBoard/Two computers/BOARD.md';
    const board = window.LedgerBoardModel.parseBoard(window.__baseBoard);
    const card = window.LedgerBoardModel.createCard(board, { title: 'Theirs', area: 'general' });
    card.id = 'AO-001';
    board.columns[0].cards.push(card);
    drive.put(path, window.LedgerBoardModel.serializeBoard(board));
    drive.offline(false);
    window.acquireVsCodeApi().postMessage({ type: 'projectFlush' });
  });
  await expect(page.locator('#toastRegion')).toContainText('AO-001 was already taken. Yours is AO-002 now.');
  await expect(page.locator('#cardId')).toHaveValue('AO-002');
  await expect(page.locator('#cardTitle')).toHaveValue('Still typing');
  await page.evaluate(() => window.__releaseDiagramSave());
  await page.locator('#cardDialog [data-close-dialog]').click();
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Theirs');
  await expect(page.locator('[data-card-id="AO-002"]')).toContainText('Still typing');
  await expect.poll(() => page.evaluate(() => Object.entries(window.__projectDrive.files()).find(([path]) => path.endsWith('.ledgerdraw'))?.[1])).toContain('My linked drawing');
  await expect.poll(() => page.evaluate(() => Object.entries(window.__projectDrive.files()).find(([path]) => path.endsWith('.ledgerdraw'))?.[1])).toContain('"tickets":["AO-002"]');
  await expect.poll(() => page.evaluate(() => window.LedgerBoardStudio.store.getState().document.tickets)).toEqual(['AO-002']);
  await expect.poll(() => page.evaluate(() => window.LedgerBoardStudio.store.getState().externalChange)).toBeNull();
  await expect(page.locator('.kanban-card-shell:has([data-card-id="AO-002"]) .card-linked-action')).toBeVisible();
  await expect(page.locator('.kanban-card-shell:has([data-card-id="AO-001"]) .card-linked-action')).toHaveCount(0);
});

test('a ticket typed while a focus check is reading keeps both without a question or duplicate', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-25T12:00:00.000Z'));
  await fake(page);
  await newBoard(page);
  await quickAdd(page, 'First');
  await quickAdd(page, 'Second');
  await page.evaluate(() => {
    const fetch = window.fetch;
    window.fetch = async (url, options) => {
      const address = new URL(url);
      const id = window.__projectDrive.state.files.get('Apps/LedgerBoard/Focus race/BOARD.md');
      if (window.__projectReadGate && id && address.hostname === 'fake-my.sharepoint.com' && address.pathname.startsWith(`/dl/${id}/`)) {
        window.__projectReadStarted = true;
        await window.__projectReadGate;
      }
      return fetch(url, options);
    };
  });
  await choose(page, 'Focus race');
  await saved(page, appFile('Focus race'));
  await page.clock.setFixedTime(new Date('2026-12-25T12:00:11.000Z'));
  await holdOrdinaryAutosave(page);
  await page.evaluate(() => {
    const path = 'Apps/LedgerBoard/Focus race/BOARD.md';
    const drive = window.__projectDrive;
    const board = window.LedgerBoardModel.parseBoard(drive.files()[path]);
    const card = window.LedgerBoardModel.createCard(board, { title: 'Theirs', area: 'general' });
    card.id = 'AO-003';
    board.columns[0].cards.push(card);
    drive.put(path, window.LedgerBoardModel.serializeBoard(board));
    let release;
    window.__projectReadGate = new Promise((resolve) => { release = resolve; });
    window.__releaseProjectRead = release;
    window.addEventListener('message', (event) => {
      if (event.data?.type === 'externalChange') window.__projectRemoteSeen = true;
    });
    window.dispatchEvent(new Event('focus'));
  });
  await expect.poll(() => page.evaluate(() => Boolean(window.__projectReadStarted))).toBe(true);
  await quickAdd(page, 'Mine');
  await page.evaluate(() => window.__releaseProjectRead());
  await expect.poll(() => page.evaluate(() => Boolean(window.__projectRemoteSeen))).toBe(true);
  await expect(page.locator('#mergeConflictPanel')).toHaveCount(0);
  await expect(page.locator('.kanban-card').filter({ hasText: 'Mine' })).toHaveCount(1);
  await page.evaluate(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true }));
  });
  await expect.poll(() => page.evaluate(() => window.__projectDrive.files()['Apps/LedgerBoard/Focus race/BOARD.md'])).toContain('Mine');
  await expect(page.locator('.kanban-card').filter({ hasText: 'Theirs' })).toHaveCount(1);
  const titles = await page.evaluate(() => window.LedgerBoardModel.parseBoard(window.__projectDrive.files()['Apps/LedgerBoard/Focus race/BOARD.md'])
    .columns[0].cards.map((card) => [card.id, card.title]));
  expect(titles).toEqual([['AO-001', 'First'], ['AO-002', 'Second'], ['AO-003', 'Theirs'], ['AO-004', 'Mine']]);
  await expect(page.locator('#mergeConflictPanel')).toHaveCount(0);
  await expect(page.locator('.kanban-card').filter({ hasText: 'Mine' })).toHaveCount(1);
});

test('a ticket saved while an offline project is being checked never disappears', async ({ page }) => {
  await fake(page);
  await newBoard(page);
  await quickAdd(page, 'Base one');
  await quickAdd(page, 'Base two');
  await page.evaluate(() => {
    const fetch = window.fetch;
    window.fetch = async (url, options) => {
      const address = new URL(url);
      const id = window.__projectDrive.state.files.get('Apps/LedgerBoard/Late ticket/BOARD.md');
      if (window.__projectReadGate && id && address.hostname === 'fake-my.sharepoint.com' && address.pathname.startsWith(`/dl/${id}/`)) {
        window.__projectReadStarted = true;
        await window.__projectReadGate;
      }
      return fetch(url, options);
    };
  });
  await choose(page, 'Late ticket');
  await saved(page, appFile('Late ticket'));
  await page.evaluate(() => { window.__projectDrive.offline(true); });
  await quickAdd(page, 'B one');
  await quickAdd(page, 'B two');
  await expect.poll(() => page.evaluate(async () => {
    const store = window.LedgerBoardProjectStorage.createStore(window.indexedDB);
    return store.read((await store.active()).id, 'BOARD.md');
  })).toContain('B two');
  await page.evaluate(() => {
    const path = 'Apps/LedgerBoard/Late ticket/BOARD.md';
    const drive = window.__projectDrive;
    const board = window.LedgerBoardModel.parseBoard(drive.files()[path]);
    for (const title of ['A one', 'A two']) {
      const card = window.LedgerBoardModel.createCard(board, { title, area: 'general' });
      board.columns[0].cards.push(card);
    }
    drive.put(path, window.LedgerBoardModel.serializeBoard(board));
    drive.offline(false);
    let release;
    window.__projectReadGate = new Promise((resolve) => { release = resolve; });
    window.__releaseProjectRead = release;
    window.acquireVsCodeApi().postMessage({ type: 'projectFlush' });
  });
  await expect.poll(() => page.evaluate(() => Boolean(window.__projectReadStarted))).toBe(true);
  await quickAdd(page, 'B three');
  await page.keyboard.press('Control+s');
  await expect.poll(() => page.evaluate(async () => {
    const store = window.LedgerBoardProjectStorage.createStore(window.indexedDB);
    return store.read((await store.active()).id, 'BOARD.md');
  })).toContain('B three');
  await page.evaluate(() => window.__releaseProjectRead());
  await expect.poll(() => page.evaluate(() => window.__projectDrive.files()['Apps/LedgerBoard/Late ticket/BOARD.md'])).toContain('B three');
  await expect(page.locator('#mergeConflictPanel')).toHaveCount(0);
  await expect(page.locator('#saveStateLabel')).toHaveText('Saved to OneDrive');
  const titles = await page.evaluate(() => window.LedgerBoardModel.parseBoard(window.__projectDrive.files()['Apps/LedgerBoard/Late ticket/BOARD.md'])
    .columns[0].cards.map((card) => card.title));
  expect(titles).toEqual(['Base one', 'Base two', 'A one', 'A two', 'B one', 'B two', 'B three']);
  for (const title of titles) await expect(page.locator('.kanban-card').filter({ hasText: title })).toHaveCount(1);
});

test('an unreadable board in OneDrive stays separate and offers to save ours again', async ({ page }) => {
  await fake(page);
  await newBoard(page);
  await quickAdd(page, 'Good board');
  await choose(page, 'Readable');
  await saved(page, appFile('Readable'));
  await page.evaluate(() => {
    window.__projectDrive.put('Apps/LedgerBoard/Readable/BOARD.md', '# Shopping list\n- Milk');
    window.acquireVsCodeApi().postMessage({ type: 'projectFlush' });
  });
  await expect(page.locator('#projectConflictTitle')).toHaveText('BOARD.md in OneDrive cannot be read.');
  await expect(page.locator('#projectConflictCopy')).toHaveText('Your copy is still here.');
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Good board');
  await page.locator('#projectConflictSave').click();
  await expect.poll(() => page.evaluate(() => window.__projectDrive.files()['Apps/LedgerBoard/Readable/BOARD.md'])).toContain('Good board');
});

for (const route of ['new board', 'new diagram', 'folder', 'sample', 'drop', 'computer']) {
  test(`a change immediately before ${route} reaches its working copy`, async ({ page }) => {
    await fake(page);
    await folderPicker(page);
    await newBoard(page);
    await choose(page, 'Handoff');
    await saved(page, appFile('Handoff'));
    const id = await activeProject(page);
    const title = `Before ${route}`;
    await quickAdd(page, title);
    if (route === 'new board') {
      await page.locator('#boardActionsToggle').click();
      await page.locator('#newBoardButton').click();
      await expect(page.locator('[data-card-id="AO-001"]')).toHaveCount(0);
      await expect.poll(async () => {
        const next = await activeProject(page);
        return Boolean(next && next !== id);
      }).toBe(true);
    } else if (route === 'new diagram') {
      await page.locator('#startHomeLink').click();
      await page.locator('#startNewDiagramButton').click();
      await expect(page.locator('#studioCanvas')).toBeVisible();
    } else if (route === 'folder') {
      await seedFolder(page);
      await page.locator('#boardActionsToggle').click();
      await page.locator('#connectButton').click();
      await page.locator('#projectPlaceComputer').click();
      await expect(page.locator('#projectName')).toHaveText('Other board');
      await expect(page.locator('#saveState')).not.toHaveAttribute('data-place', 'onedrive');
      await page.locator('#boardActionsToggle').click();
      await expect(page.locator('#reloadButton')).toBeVisible();
      await page.locator('#startHomeLink').click();
      await expect(page.locator('#startContinue')).toHaveAccessibleName('Continue Other board');
    } else if (route === 'sample') {
      await page.locator('#startHomeLink').click();
      await page.locator('#landingSample').click();
      await expect(page.locator('body')).toHaveAttribute('data-sample', 'true');
      await expect(page.locator('#projectName')).toHaveText('Website launch');
      await expect(page.locator('#saveState')).not.toHaveAttribute('data-place', 'onedrive');
    } else if (route === 'drop') {
      await page.locator('#startHomeLink').click();
      await dropBundle(page);
      await expect(page.locator('#projectName')).not.toHaveText('Handoff');
      await expect(page.locator('#saveState')).not.toHaveAttribute('data-place', 'onedrive');
    } else {
      await page.locator('#saveStateAction').click();
      await expect(page.locator('#projectPlaceDialog')).toBeVisible();
      await page.locator('#projectPlaceComputer').click();
      await expect(page.locator('#projectPlaceDialog')).toBeHidden();
      await expect.poll(() => page.evaluate(() => window.__projectFolder.source('BOARD.md'))).toContain(title);
      await expect.poll(() => page.evaluate(async (id) => (await window.__specProjectStore.list(id))[0]?.released, id)).toBe(true);
      expect(await page.evaluate(async (id) => (await window.__specProjectStore.list()).some((item) => item.id === id && !item.released), id)).toBe(false);
    }
    if (route !== 'computer') {
      await expect.poll(() => storedBoard(page, id)).toContain(title);
      await expect.poll(() => page.evaluate(() => window.__projectDrive.files()['Apps/LedgerBoard/Handoff/BOARD.md'])).toContain(title);
    }
  });
}

test('a computer folder gives way to a new project and does not remain in Continue', async ({ page }) => {
  await fake(page);
  await folderPicker(page);
  await page.goto('/?standalone=1');
  await expect.poll(() => page.evaluate(() => Boolean(window.LedgerBoardSession && window.LedgerBoardProjectStorage))).toBe(true);
  await seedFolder(page);
  await page.locator('#landingOpenMenuButton').click();
  await page.locator('#projectPlaceComputer').click();
  await expect(page.locator('#projectName')).toHaveText('Other board');
  await page.locator('#startHomeLink').click();
  await expect(page.locator('#startContinue')).toHaveAccessibleName('Continue Other board');
  await page.locator('#startContinue').click();
  await page.locator('#boardActionsToggle').click();
  await page.locator('#newBoardButton').click();
  await expect(page.locator('#projectName')).toHaveText('Untitled project');
  await expect(page.locator('#saveStatePhrase')).toHaveText('Only in this browser');
  await page.locator('#startHomeLink').click();
  await expect(page.locator('#startContinue')).toHaveAccessibleName('Continue Untitled project');
});

test('This computer opens the chooser directly and an existing board is never changed', async ({ page }) => {
  await fake(page);
  await folderPicker(page);
  await newBoard(page);
  await quickAdd(page, 'Keep the project');
  await page.locator('#draftSaveShortcut').click();
  await seedFolder(page);
  await page.locator('#projectPlaceComputer').click();
  await expect(page.locator('#projectPlaceDialog')).toBeVisible();
  await expect(page.locator('#projectPlaceMessage')).toContainText('A board already exists in that folder');
  await expect(page.locator('#projectPlaceMessage')).toContainText('BOARD.md already exists');
  expect(await page.evaluate(() => window.__projectFolder.source('BOARD.md'))).not.toContain('Keep the project');
  await expect(page.locator('#saveStatePhrase')).toHaveText('Only in this browser');
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Keep the project');
});

test('a browser without a folder chooser offers Download a copy in the place dialog', async ({ page }) => {
  await fake(page);
  await page.addInitScript(() => Object.defineProperty(window, 'showDirectoryPicker', { configurable: true, value: undefined }));
  await newBoard(page);
  await quickAdd(page, 'Download this ticket');
  await page.locator('#draftSaveShortcut').click();
  const computer = page.locator('#projectPlaceComputer');
  await expect(computer.locator('span')).toHaveText('Download a copy');
  await expect(computer.locator('small')).toHaveText('One ZIP file with everything in it.');
  await expect(computer.getByText('Download a copy', { exact: true })).toHaveCount(1);
  const download = page.waitForEvent('download');
  await computer.click();
  expect((await download).suggestedFilename()).toBe('ledgerboard-board.zip');
});

for (const anotherEdit of [false, true]) {
  test(`Download a copy waits for a running save${anotherEdit ? ' and a second edit' : ''}`, async ({ page }) => {
    await fake(page);
    await page.addInitScript(() => Object.defineProperty(window, 'showDirectoryPicker', { configurable: true, value: undefined }));
    await newBoard(page);
    await holdProjectSaves(page, true);
    await quickAdd(page, 'First ticket in the copy');
    await page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true })));
    await expect.poll(() => page.evaluate(() => window.__heldProjectSaves.length)).toBe(1);
    const downloads = [];
    page.on('download', (download) => downloads.push(download));
    await page.locator('#draftSaveShortcut').click();
    const computer = page.locator('#projectPlaceComputer');
    const download = page.waitForEvent('download', { timeout: 5000 });
    await computer.click();
    expect(downloads).toHaveLength(0);
    if (anotherEdit) {
      await page.locator('#projectPlaceClose').click();
      await quickAdd(page, 'Second ticket in the copy');
    }
    await page.evaluate(() => window.__releaseProjectSaves());
    if (anotherEdit) {
      await expect.poll(() => page.evaluate(() => window.__heldProjectSaves.length)).toBe(1);
      expect(downloads).toHaveLength(0);
      await page.evaluate(() => window.__releaseProjectSaves());
    }
    const file = await download;
    expect(file.suggestedFilename()).toBe('ledgerboard-board.zip');
    const archive = await readFile(await file.path());
    expect(archive.includes(Buffer.from('First ticket in the copy'))).toBe(true);
    if (anotherEdit) expect(archive.includes(Buffer.from('Second ticket in the copy'))).toBe(true);
    expect(downloads).toHaveLength(1);
  });
}

test('Download a copy reports a failed running save in the place dialog', async ({ page }) => {
  await fake(page);
  await page.addInitScript(() => Object.defineProperty(window, 'showDirectoryPicker', { configurable: true, value: undefined }));
  await newBoard(page);
  await holdProjectSaves(page, true);
  await quickAdd(page, 'Keep this ticket after failure');
  await page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true })));
  await expect.poll(() => page.evaluate(() => window.__heldProjectSaves.length)).toBe(1);
  const downloads = [];
  page.on('download', (download) => downloads.push(download));
  await page.locator('#draftSaveShortcut').click();
  await page.locator('#projectPlaceComputer').click();
  await page.evaluate(() => {
    const message = window.__heldProjectSaves.shift();
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'saveError', requestId: message.requestId,
      code: 'save-failed', message: 'The project could not be saved.' } }));
  });
  await expect(page.locator('#projectPlaceMessage')).toContainText('The project could not be saved.');
  await expect(page.locator('#toastRegion')).toContainText('The project could not be saved.');
  expect(downloads).toHaveLength(0);
});
