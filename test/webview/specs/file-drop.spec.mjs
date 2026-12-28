import { createRequire } from 'node:module';

import { expect, test } from '@playwright/test';

import { makeZip } from '../../fixtures/project-files.js';
import { createBundle } from '../harness/bundle.mjs';
import { openCardDialog, openOwn, quickAdd, returnFromSample, waitForSaved } from './helpers.mjs';
import { diagramSource } from './studio-chrome-fixture.mjs';

const model = createRequire(import.meta.url)('../../../src/webview/board-model.js');

function project() {
  const bundle = createBundle(model);
  return [
    { name: 'BOARD.md', source: bundle.boardSource },
    { name: 'KANBAN-CONFIG.md', source: bundle.configSource },
    { name: 'KANBAN-HISTORY.md', source: bundle.historySource },
  ];
}

function file(name, source) {
  return { name, source };
}

async function drop(page, selector, files, { enter = true, over = true, finish = true } = {}) {
  return page.evaluate(({ selector, files, enter, over, finish }) => {
    const target = document.querySelector(selector);
    if (!target) throw new Error(`Missing drop target ${selector}.`);
    const transfer = new DataTransfer();
    for (const value of files) {
      transfer.items.add(new File([value.bytes ? new Uint8Array(value.bytes) : value.source], value.name));
    }
    const fire = (type) => target.dispatchEvent(new DragEvent(type, {
      bubbles: true, cancelable: true, dataTransfer: transfer,
    }));
    const result = {};
    if (enter) result.enter = fire('dragenter');
    if (over) result.over = fire('dragover');
    if (enter || over) result.frame = document.body.dataset.fileDrop || null;
    if (finish) result.drop = fire('drop');
    return result;
  }, { selector, files, enter, over, finish });
}

async function openProject(page) {
  await page.goto('/?standalone=1#board');
  await page.locator('#importBoardFilesInput').setInputFiles(project().map(({ name, source }) => ({ name, mimeType: 'text/markdown', buffer: Buffer.from(source) })));
  await expect(page.locator('.kanban-card')).toHaveCount(6);
}

test('the whole site prevents file navigation and shows a frame while a file is over it', async ({ page }) => {
  await page.goto('/?standalone');
  const unknown = file('notes.txt', 'not a project');
  expect(await drop(page, '#startHome', [unknown], { finish: false })).toEqual({ enter: false, over: false, frame: 'page' });
  await expect(page.locator('body')).toHaveAttribute('data-file-drop', 'page');
  await page.evaluate(() => document.documentElement.dispatchEvent(new DragEvent('dragleave', { bubbles: true, clientX: -1 })));
  await expect(page.locator('body')).not.toHaveAttribute('data-file-drop');
  expect(await drop(page, '#startHome', [unknown])).toEqual({ enter: false, over: false, frame: 'page', drop: false });
  await expect(page.locator('#toastRegion')).toContainText('Drop a LedgerBoard diagram, a ZIP copy, the files of a project, or an Azure, AWS or Google Cloud icon set.');
  await expect(page.locator('#startHome')).toBeVisible();
  await expect(page.locator('body')).not.toHaveAttribute('data-file-drop');

  await page.locator('#landingSample').click();
  await expect(page.locator('#sampleFooter')).toBeVisible();
  expect(await drop(page, '#boardView', [unknown])).toEqual({ enter: false, over: false, frame: 'page', drop: false });
  await expect(page.locator('#sampleFooter')).toBeVisible();
  await expect(page.locator('#toastRegion')).toContainText('Drop a LedgerBoard diagram');

  await returnFromSample(page);
  await openOwn(page, 'projectPlaceDialog');
  expect(await drop(page, '#projectPlaceDialog', [unknown])).toEqual({ enter: false, over: false, frame: 'page', drop: false });
  await expect(page.locator('#projectPlaceDialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.locator('#landingOpenApp').click();
  await expect(page.locator('#boardView')).toBeVisible();
  expect(await drop(page, '#boardView', [unknown])).toEqual({ enter: false, over: false, frame: 'page', drop: false });

  await page.locator('#startDiagramsLink').click();
  await expect(page.locator('#studioHome')).toBeVisible();
  expect(await drop(page, '#studioHome', [unknown])).toEqual({ enter: false, over: false, frame: 'page', drop: false });
  await expect(page.locator('#studioHome')).toBeVisible();
  const drawing = file('Outside.ledgerdraw', diagramSource('outside', 'Outside'));
  expect(await drop(page, '#studioHome', [drawing])).toEqual({ enter: false, over: false, frame: 'page', drop: false });
  await expect(page.getByTestId('topbar-title')).toHaveText('Outside');
  await expect(page.locator('#studioCanvas')).toBeVisible();
  expect(await drop(page, '#studioCanvasHost', [unknown])).toEqual({ enter: false, over: false, frame: 'page', drop: false });
  await expect(page.getByTestId('topbar-title')).toHaveText('Outside');
  expect(await page.evaluate(() => window.LedgerBoardStudio.store.getState().file.fileId)).toBeNull();

  await openProject(page);
  await page.locator('#boardAnalyticsButton').click();
  await expect(page.locator('#analyticsOverview')).toBeVisible();
  expect(await drop(page, '#analyticsOverview', [unknown])).toEqual({ enter: false, over: false, frame: 'page', drop: false });
  await expect(page.locator('#analyticsOverview')).toBeVisible();
  await page.locator('#analyticsDetailedToggle').click();
  await expect(page.locator('#analyticsDetails')).toBeVisible();
  expect(await drop(page, '#analyticsDetails', [unknown])).toEqual({ enter: false, over: false, frame: 'page', drop: false });
  await expect(page.locator('#analyticsDetails')).toBeVisible();
});

test('a ticket drop copies and links a diagram, and several diagrams go into the project', async ({ page }) => {
  await openProject(page);
  const card = page.locator('[data-card-id="AO-001"]');
  expect(await drop(page, '[data-card-id="AO-001"] h3', [file('Ticket.ledgerdraw', diagramSource('ticket', 'Ticket'))], { finish: false }))
    .toEqual({ enter: false, over: false, frame: 'ticket' });
  await expect(card).toHaveAttribute('data-file-drop', 'true');
  expect(await drop(page, '[data-card-id="AO-001"] h3', [file('Ticket.ledgerdraw', diagramSource('ticket', 'Ticket'))], { enter: false, over: false }))
    .toEqual({ drop: false });
  await expect(card.locator('..').locator('.card-linked-preview')).toBeVisible();
  await expect(card).not.toHaveAttribute('data-file-drop');
  await expect(page.locator('#toastRegion')).toContainText('Copied Ticket to this project and linked it to AO-001.');
  await expect.poll(() => page.evaluate(async () => {
    const store = window.LedgerBoardProjectStorage.createStore(window.indexedDB);
    const project = await store.active();
    const files = await store.entries(project.id);
    const source = files.find((entry) => entry.path === 'diagrams/Ticket.ledgerdraw')?.source;
    return source ? window.LedgerBoardDiagram.readDiagram(source).document.tickets : [];
  })).toEqual(['AO-001']);

  await openCardDialog(page, 'AO-002');
  await expect(page.getByRole('button', { name: 'Pick a file' })).toBeHidden();
  await page.getByRole('button', { name: 'Choose a diagram' }).click();
  await expect(page.locator('#cardDiagramChoices button').last()).toHaveText('Pick a file');
  const picked = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Pick a file' }).click();
  await (await picked).setFiles({ name: 'Picked.ledgerdraw', mimeType: 'text/plain', buffer: Buffer.from(diagramSource('picked', 'Picked')) });
  await expect(page.getByRole('button', { name: 'Picked, open linked diagram' })).toBeVisible();
  await expect.poll(() => page.evaluate(async () => {
    const store = window.LedgerBoardProjectStorage.createStore(window.indexedDB);
    const project = await store.active();
    const files = await store.entries(project.id);
    const source = files.find((entry) => entry.path === 'diagrams/Picked.ledgerdraw')?.source;
    return source ? window.LedgerBoardDiagram.readDiagram(source).document.tickets : [];
  })).toEqual(['AO-002']);
  await page.locator('#cardPanelClose').click();

  await page.locator('#startDiagramsLink').click();
  await expect(page.locator('#studioHome')).toBeVisible();
  expect(await drop(page, '#studioHome', [
    file('One.ledgerdraw', diagramSource('one', 'One')),
    file('Two.ledgerdraw', diagramSource('two', 'Two')),
  ])).toEqual({ enter: false, over: false, frame: 'page', drop: false });
  await expect(page.getByTestId('topbar-title')).toHaveText('One');
  await expect.poll(() => page.evaluate(async () => {
    const store = window.LedgerBoardProjectStorage.createStore(window.indexedDB);
    const project = await store.active();
    return (await store.entries(project.id)).map((entry) => entry.path).filter((path) => ['diagrams/One.ledgerdraw', 'diagrams/Two.ledgerdraw'].includes(path)).sort();
  })).toEqual(['diagrams/One.ledgerdraw', 'diagrams/Two.ledgerdraw']);
});

test('the ticket keeps Pick a file below Draw when empty and last in the diagram list when there are choices', async ({ page }) => {
  await openProject(page);
  await openCardDialog(page, 'AO-001');
  const draw = page.getByRole('button', { name: 'Draw a new one' });
  const pick = page.getByRole('button', { name: 'Pick a file' });
  await expect(draw).toBeVisible();
  await expect(pick).toBeVisible();
  const empty = await page.evaluate(() => {
    const draw = document.querySelector('#cardDiagramDraw').getBoundingClientRect();
    const pick = document.querySelector('#cardDiagramPick').getBoundingClientRect();
    return { draw: draw.width, pick: pick.width, below: pick.top >= draw.bottom, background: getComputedStyle(document.querySelector('#cardDiagramPick')).backgroundColor };
  });
  expect(empty.draw).toBeGreaterThan(200);
  expect(empty.pick).toBeLessThan(empty.draw);
  expect(empty.below).toBe(true);
  expect(empty.background).toBe('rgba(0, 0, 0, 0)');
  await page.locator('#cardPanelClose').click();

  expect(await drop(page, '[data-card-id="AO-001"] h3', [file('Ticket.ledgerdraw', diagramSource('ticket', 'Ticket'))])).toEqual({ enter: false, over: false, frame: 'ticket', drop: false });
  await expect(page.locator('[data-card-id="AO-001"]').locator('..').locator('.card-linked-preview')).toBeVisible();
  await page.locator('[data-card-id="AO-001"] h3').click();
  await expect(page.locator('#cardDialog')).toBeVisible();
  await expect(pick).toBeHidden();
  await page.getByRole('button', { name: 'Add another' }).click();
  await expect(page.locator('#cardDiagramChoices button').last()).toHaveText('Pick a file');
  await page.getByRole('searchbox', { name: 'Find a diagram' }).fill('No match');
  await expect(page.getByText('No diagrams match that name.')).toBeVisible();
  await expect(page.locator('#cardDiagramChoices button').last()).toHaveText('Pick a file');
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(pick).toBeHidden();
  await page.locator('#cardPanelClose').click();

  await openCardDialog(page, 'AO-002');
  const choose = page.getByRole('button', { name: 'Choose a diagram' });
  await expect(choose).toBeVisible();
  await expect(draw).toBeVisible();
  await expect(pick).toBeHidden();
  const choices = await page.evaluate(() => {
    const choose = document.querySelector('#cardDiagramChoose').getBoundingClientRect();
    const draw = document.querySelector('#cardDiagramDraw').getBoundingClientRect();
    return { top: Math.abs(choose.top - draw.top), beside: draw.left >= choose.right };
  });
  expect(choices.top).toBeLessThan(2);
  expect(choices.beside).toBe(true);
  await choose.click();
  await expect(page.locator('#cardDiagramChoices button').last()).toHaveText('Pick a file');
});

test('an opened ZIP keeps its diagrams and opens a second copy without changing the first', async ({ page }) => {
  await page.goto('/?standalone');
  const entries = [...project(), { name: 'diagrams/Kept.ledgerdraw', source: diagramSource('kept', 'Kept', { tickets: ['AO-001'] }) }];
  const archive = makeZip(entries);
  expect(await drop(page, '#startHome', [{ name: 'copy.zip', bytes: [...archive] }]))
    .toEqual({ enter: false, over: false, frame: 'page', drop: false });
  await expect(page.locator('[data-card-id="AO-001"]').locator('..').locator('.card-linked-preview')).toBeVisible();
  const first = await page.evaluate(async () => (await window.LedgerBoardProjectStorage.createStore(window.indexedDB).active()).id);
  await page.locator('[data-card-id="AO-001"] h3').click();
  await expect(page.locator('#cardDialog')).toBeVisible();
  await page.locator('#cardTitle').fill('Kept in the first project');
  await page.locator('#cardPanelClose').click();
  await waitForSaved(page);
  expect(await drop(page, '#boardView', [{ name: 'copy.zip', bytes: [...archive] }]))
    .toEqual({ enter: false, over: false, frame: 'page', drop: false });
  await expect(page.locator('#projectName')).toHaveText('Harness board (2)');
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Confirm research themes');
  const copies = await page.evaluate(async () => {
    const store = window.LedgerBoardProjectStorage.createStore(window.indexedDB);
    return Promise.all((await store.list()).map(async (item) => ({
      id: item.id, name: item.name, board: await store.read(item.id, 'BOARD.md'),
      diagram: await store.read(item.id, 'diagrams/Kept.ledgerdraw'),
    })));
  });
  expect(copies.find((item) => item.id === first)).toMatchObject({ name: 'Harness board', board: expect.stringContaining('Kept in the first project'), diagram: expect.stringContaining('Kept') });
  expect(copies.find((item) => item.id !== first)).toMatchObject({ name: 'Harness board (2)', board: expect.stringContaining('Confirm research themes'), diagram: expect.stringContaining('Kept') });
  await page.reload();
  await expect(page.locator('#projectName')).toHaveText('Harness board (2)');
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Confirm research themes');
  await page.locator('#startHomeLink').click();
  await expect(page.locator('#startContinue')).toHaveAttribute('aria-label', 'Continue Harness board (2)');
});

test('a provisional ticket is stored before a dropped drawing links to it', async ({ page }) => {
  await page.goto('/?standalone=1#board');
  await page.locator('#addCardButton').click();
  const id = await quickAdd(page, 'A ticket from this tab');
  expect(await drop(page, `[data-card-id="${id}"]`, [file('Provisional.ledgerdraw', diagramSource('provisional', 'Provisional'))]))
    .toEqual({ enter: false, over: false, frame: 'ticket', drop: false });
  await expect.poll(() => page.evaluate(async () => {
    const store = window.LedgerBoardProjectStorage.createStore(window.indexedDB);
    const project = await store.active();
    const files = await store.entries(project.id);
    const diagram = files.find((entry) => entry.path === 'diagrams/Provisional.ledgerdraw');
    return diagram ? window.LedgerBoardDiagram.readDiagram(diagram.source).document.tickets : [];
  })).toEqual(['AO-001']);
  await expect(page.locator('.kanban-card').filter({ hasText: 'A ticket from this tab' })).toBeVisible();
});

test('a dropped project folder reads every batch before the browser clears its entries', async ({ page }) => {
  await page.goto('/?standalone');
  const entries = [...project(), { name: 'Flow.ledgerdraw', source: diagramSource('folder', 'Folder drawing') }];
  const result = await page.evaluate(({ entries }) => {
    const file = (name, source) => ({ name, isFile: true, file: (done) => done(new File([source], name)) });
    const reads = window.__droppedFolderReads = {};
    const folder = (name, batches) => ({
      name, isDirectory: true, createReader: () => {
        let at = 0;
        return { readEntries: (done) => {
          reads[name] = (reads[name] || 0) + 1;
          done(batches[at++] || []);
        } };
      },
    });
    const diagrams = folder('diagrams', [[file(entries[3].name, entries[3].source)], [folder('Empty', [[]])]]);
    const root = folder('Project', [[file(entries[0].name, entries[0].source), file(entries[1].name, entries[1].source)],
      [file(entries[2].name, entries[2].source), diagrams]]);
    const transfer = new DataTransfer();
    transfer.items.add(new File(['placeholder'], 'Project'));
    const items = [{ kind: 'file', webkitGetAsEntry: () => {
      Promise.resolve().then(() => { items.length = 0; });
      return root;
    }, getAsFile: () => null }];
    Object.defineProperty(transfer, 'items', { value: items });
    return document.querySelector('#startHome').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
  }, { entries });
  expect(result).toBe(false);
  await expect(page.locator('.kanban-card')).toHaveCount(6);
  await expect(page.locator('#projectName')).toHaveText('Harness board');
  expect(await page.evaluate(() => window.__droppedFolderReads)).toEqual({ Project: 3, diagrams: 3, Empty: 1 });
  await expect.poll(() => page.evaluate(async () => {
    const store = window.LedgerBoardProjectStorage.createStore(window.indexedDB);
    const active = await store.active();
    return { files: (await store.entries(active.id)).map((entry) => entry.path).sort(),
      folders: (await store.folders(active.id)).map((entry) => entry.path).sort() };
  })).toEqual({ files: ['BOARD.md', 'KANBAN-CONFIG.md', 'KANBAN-HISTORY.md', 'diagrams/Flow.ledgerdraw'],
    folders: ['diagrams/Empty'] });
});

test('a broken dropped copy keeps the open board and shows its file, line and retry in a dialog', async ({ page }) => {
  await openProject(page);
  const entries = project();
  const config = entries.find((entry) => entry.name === 'KANBAN-CONFIG.md');
  const broken = config.source.replace('"version": 1,', '"version": 1');
  const line = broken.split('\n').findIndex((value) => value.includes('"version": 1')) + 1;
  const archive = makeZip(entries.map((entry) => entry === config ? { ...entry, source: broken } : entry));
  expect(await drop(page, '#boardView', [{ name: 'broken.zip', bytes: [...archive] }]))
    .toEqual({ enter: false, over: false, frame: 'page', drop: false });
  const dialog = page.getByRole('dialog', { name: `KANBAN-CONFIG.md has a mistake in line ${line}` });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('A comma is missing at the end of this line.');
  await expect(dialog).toContainText('Your current board is unchanged.');
  await expect(dialog.locator('pre')).toContainText('"version": 1');
  await expect(page.locator('.kanban-card')).toHaveCount(6);
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toBeHidden();
  expect(await page.evaluate(async () => (await window.LedgerBoardProjectStorage.createStore(window.indexedDB).list()).length)).toBe(1);
  expect(await drop(page, '#boardView', [{ name: 'broken.zip', bytes: [...archive] }]))
    .toEqual({ enter: false, over: false, frame: 'page', drop: false });
  await expect(dialog).toBeVisible();
  const chooser = page.waitForEvent('filechooser');
  await dialog.getByRole('button', { name: 'Choose the files again' }).click();
  await (await chooser).setFiles(entries.map(({ name, source }) => ({ name, mimeType: 'text/markdown', buffer: Buffer.from(source) })));
  await expect(page.locator('#projectName')).toHaveText('Harness board (2)');
  await expect.poll(() => page.evaluate(async () => (await window.LedgerBoardProjectStorage.createStore(window.indexedDB).list()).length)).toBe(2);
});
