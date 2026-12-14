import { createRequire } from 'node:module';
import { readFile, writeFile } from 'node:fs/promises';

import { expect, test } from '@playwright/test';

import { createBundle } from '../harness/bundle.mjs';
import { openBoard, openCardDialog, tabAndEnter } from './helpers.mjs';

const require = createRequire(import.meta.url);
const model = require('../../../src/webview/board-model.js');
const drawLink = require('../../../src/webview/draw-link.js');
const { loadReceiptExample } = require('../../fixtures/draw-fixtures.js');

const receipt = loadReceiptExample();
const harnessBundle = createBundle(model);
const linkedNote = (id, title) => drawLink.createTicketNote({ id, title });

/** A writable in-memory board folder with an optional draw/ folder of notes. */
async function installNoteFolder(page, { notes = {}, bundle = harnessBundle } = {}) {
  await page.addInitScript(({ bundle, notes }) => {
    const files = {
      'BOARD.md': bundle.boardSource,
      'KANBAN-CONFIG.md': bundle.configSource,
      'KANBAN-HISTORY.md': bundle.historySource,
      ...notes,
    };
    const folders = new Set(Object.keys(files).filter((path) => path.includes('/')).map((path) => `${path.split('/')[0]}/`));
    window.__noteFiles = files;
    window.__noteWriteFailures = [];
    const missing = (path) => new window.DOMException(`${path} is missing`, 'NotFoundError');
    const fileHandle = (path) => ({
      kind: 'file',
      name: path.split('/').pop(),
      getFile: async () => {
        if (!(path in files)) throw missing(path);
        return { text: async () => files[path] };
      },
      createWritable: async () => {
        const index = window.__noteWriteFailures.findIndex((failure) => failure.path === path);
        if (index >= 0) {
          const [failure] = window.__noteWriteFailures.splice(index, 1);
          throw new window.DOMException('Injected write failure', failure.name);
        }
        let pending = '';
        return {
          write: async (content) => { pending = String(content); },
          close: async () => { files[path] = pending; },
          abort: async () => undefined,
        };
      },
    });
    const directory = (prefix, name) => ({
      kind: 'directory',
      name,
      getFileHandle: async (child, { create = false } = {}) => {
        const path = `${prefix}${child}`;
        if (!(path in files)) {
          if (!create) throw missing(path);
          files[path] = '';
        }
        return fileHandle(path);
      },
      getDirectoryHandle: async (child, { create = false } = {}) => {
        const path = `${prefix}${child}/`;
        const exists = folders.has(path) || Object.keys(files).some((name) => name.startsWith(path));
        if (!exists) {
          if (!create) throw missing(path);
          folders.add(path);
        }
        return directory(path, child);
      },
    });
    window.showDirectoryPicker = async () => directory('', 'note-board');
  }, { bundle, notes });
}

async function openFolderBoard(page, options) {
  await installNoteFolder(page, options);
  await page.goto('/?standalone');
  await page.locator('#welcomeConnectButton').click();
  await expect(page.locator('.kanban-column')).toHaveCount(5);
}

async function openNoteFromDialog(page, cardId) {
  await openCardDialog(page, cardId);
  await page.locator('#cardDrawNoteButton').click();
  await expect(page.locator('#drawView')).toBeVisible();
  await expect(page.locator('#drawHostTitle')).toBeFocused();
}

async function addNode(page, id, label) {
  await page.getByRole('button', { name: 'Add node', exact: true }).click();
  await page.getByRole('textbox', { name: 'Node ID', exact: true }).fill(id);
  await page.getByRole('textbox', { name: 'Node label', exact: true }).fill(label);
  await page.getByRole('button', { name: 'Create', exact: true }).click();
}

async function noteFile(page, path) {
  return page.evaluate((target) => window.__noteFiles[target] ?? null, path);
}

test.describe('Receipt delivery walkthrough', () => {
  for (const keyboard of [false, true]) {
    test(`reviews and exports the public sample using ${keyboard ? 'only the keyboard' : 'the visual editor'}`, async ({ page, context }, testInfo) => {
      const activate = (locator) => keyboard ? tabAndEnter(page, locator) : locator.click();
      const button = (name) => page.getByRole('button', { name, exact: true });
      await page.addInitScript(() => {
        window.__pickerCalls = [];
        for (const picker of ['showDirectoryPicker', 'showOpenFilePicker', 'showSaveFilePicker']) {
          window[picker] = async () => {
            window.__pickerCalls.push(picker);
            throw new window.DOMException('The in-memory example must not request file access', 'NotAllowedError');
          };
        }
      });
      const dialogs = [];
      page.on('dialog', async (dialog) => {
        dialogs.push(dialog.message());
        await dialog.dismiss();
      });
      await page.goto('/?standalone');
      await activate(button('Try an example'));
      await expect(page.locator('#sampleBanner')).toContainText('in memory only');
      await activate(page.locator('[data-card-id="AO-002"]'));
      await expect(page.locator('#cardDescription')).toHaveValue(/Payment authorization stays synchronous/);
      await activate(button('Decision note'));
      await expect(page.locator('#drawHostContext')).toHaveText('AO-002 · decision note');
      await activate(page.getByText('Resulting Markdown', { exact: true }));
      const markdown = page.getByLabel('Resulting Markdown source');
      await expect(markdown).toBeVisible();
      await expect(markdown).toContainText('still waits for the payment authorizer');
      await activate(button('Back to board'));
      await activate(page.locator('[data-card-id="AO-001"]'));
      await activate(button('Decision note'));
      await expect(page.locator('#drawHostContext')).toHaveText('AO-001 · decision note');

      for (const [id, label] of [['receipt_queue', 'Receipt queue'], ['receipt_worker', 'Receipt worker']]) {
        await activate(button('Add node'));
        if (keyboard) {
          await expect(page.getByRole('textbox', { name: 'Node ID' })).toBeFocused();
          await page.keyboard.type(id);
          await page.keyboard.press('Tab');
          await page.keyboard.type(label);
        } else {
          await page.getByRole('textbox', { name: 'Node ID' }).fill(id);
          await page.getByRole('textbox', { name: 'Node label' }).fill(label);
        }
        await activate(button('Create'));
      }

      const originalEdge = 'checkout --> mailer: send receipt';
      const existing = keyboard ? button(originalEdge) : button(`Edit connection ${originalEdge}`).locator('text');
      await activate(existing);
      const from = page.getByRole('combobox', { name: 'From node' });
      const to = page.getByRole('combobox', { name: 'To node' });
      const labelInput = page.getByRole('textbox', { name: 'Connection label (optional)' });
      if (keyboard) {
        await expect(from).toBeFocused();
        await page.keyboard.press('End');
      } else {
        await from.selectOption('receipt_worker');
      }
      await expect(from).toHaveValue('receipt_worker');
      await activate(button('Apply'));

      for (const [origin, target, label, fromKeys, toKeys] of [
        ['checkout', 'receipt_queue', 'enqueue receipt', ['Home'], ['End', 'ArrowUp']],
        ['receipt_queue', 'receipt_worker', 'deliver', ['End', 'ArrowUp'], ['End']],
      ]) {
        await activate(button('Add connection'));
        if (keyboard) {
          await expect(from).toBeFocused();
          for (const key of fromKeys) await page.keyboard.press(key);
          await page.keyboard.press('Tab');
          for (const key of toKeys) await page.keyboard.press(key);
          await page.keyboard.press('Tab');
          await page.keyboard.type(label);
        } else {
          await from.selectOption(origin);
          await to.selectOption(target);
          await labelInput.fill(label);
        }
        await expect(from).toHaveValue(origin);
        await expect(to).toHaveValue(target);
        await activate(button('Create'));
      }

      const review = page.getByLabel('Draw proposal comparison');
      await expect(review).toContainText('Changes: changed');
      const { edges, statedUnchanged } = receipt.expectedChanges;
      const connectionLines = (kind, items) => items.map(({ from, to, label }) =>
        `Connection ${kind}: ${from} --> ${to} (${JSON.stringify(label)})`);
      expect((await review.textContent()).split('\n').filter((line) => line.startsWith('Connection '))).toEqual([
        ...connectionLines('added', edges.added),
        ...connectionLines('removed', edges.removed),
        ...connectionLines('unchanged', statedUnchanged.edges),
      ]);

      const downloading = page.waitForEvent('download');
      await activate(button('Download note'));
      const download = await downloading;
      expect(download.suggestedFilename()).toBe('ao-001.md');
      const exported = testInfo.outputPath(download.suggestedFilename());
      await download.saveAs(exported);
      const source = await readFile(exported, 'utf8');
      const flowLines = (text) => text.split('```mermaid\n')[1].split('```')[0].split('\n').sort();
      expect(flowLines(source)).toEqual(flowLines(receipt.proposedSource));
      expect(source).toContain('Ticket: [AO-001](../BOARD.md)');
      await expect(button('Save note')).toBeHidden();
      await expect(page.locator('#drawSaveState')).toContainText('not a save in place');
      expect(await page.evaluate(() => window.__pickerCalls)).toEqual([]);
      expect(dialogs).toEqual([]);

      if (keyboard) return;
      await activate(button('Back to board'));
      await page.locator('.view-tab[data-view="analytics"]').click();
      await expect(page.locator('#historyEventCount')).toHaveText('5 events');

      const imported = await context.newPage();
      await imported.addInitScript(() => { window.showOpenFilePicker = undefined; });
      await imported.goto('/draw/');
      async function openFromDisk() {
        const choosing = imported.waitForEvent('filechooser');
        await imported.locator('#drawOpenFileButton').click();
        await (await choosing).setFiles(exported);
      }
      const edited = source.replace('Receipt worker', 'Receipt worker (text edit)');
      await writeFile(exported, edited);
      await openFromDisk();
      await expect(imported.getByRole('region', { name: 'Flow outline' })).toContainText('Receipt worker (text edit)');
      await expect(imported.locator('#drawHostNotice')).toContainText('never changes a file in place');
      await expect(imported.locator('#drawSaveButton')).toBeHidden();
      await imported.locator('#drawBackButton').click();

      const unsupported = edited.replace('flowchart LR', 'sequenceDiagram');
      await writeFile(exported, unsupported);
      await openFromDisk();
      await expect(imported.getByRole('button', { name: 'Add node', exact: true })).toBeDisabled();
      expect(await imported.getByLabel('Resulting Markdown source').textContent()).toBe(unsupported);
      const downloadingUnsupported = imported.waitForEvent('download');
      await imported.locator('#drawDownloadButton').click();
      const copy = await downloadingUnsupported;
      expect(Buffer.concat(await (await copy.createReadStream()).toArray()).toString('utf8')).toBe(unsupported);
      expect(await readFile(exported, 'utf8')).toBe(unsupported);
    });
  }
});

test.describe('Try an example', () => {
  test('opens a synthetic ticket diagram in memory, edits it, and offers separate downloads', async ({ page }) => {
    const requests = [];
    page.on('request', (request) => requests.push(new URL(request.url()).origin));
    await page.goto('/?standalone');
    await page.locator('#tryExampleButton').click();

    await expect(page.locator('#sampleBanner')).toBeVisible();
    await expect(page.locator('#sampleBanner')).toContainText('in memory only');
    await openNoteFromDialog(page, 'AO-002');
    await expect(page.locator('#drawHostContext')).toHaveText('AO-002 · decision note');
    await expect(page.locator('#drawHostPath')).toHaveText('draw/ao-002.md (in memory)');
    await expect(page.locator('#drawHostNotice')).toContainText('Example note in memory only');
    await expect(page.locator('#drawSaveButton')).toBeHidden();
    await expect(page.getByRole('region', { name: 'Flow outline', exact: true }))
      .toContainText('receipt_worker --> mailer: send receipt');

    await addNode(page, 'audit_log', 'Audit log');
    await expect(page.getByLabel('Draw proposal comparison')).toContainText('audit_log');
    await expect(page.locator('#drawSaveState')).toHaveText('Changes are in memory only. Download note to keep them.');

    const noteDownload = page.waitForEvent('download');
    await page.locator('#drawDownloadButton').click();
    const download = await noteDownload;
    expect(download.suggestedFilename()).toBe('ao-002.md');
    const downloaded = await (await download.createReadStream()).toArray();
    const text = Buffer.concat(downloaded).toString('utf8');
    expect(text).toContain('audit_log["Audit log"]');
    expect(text).toContain('Ticket: [AO-002](../BOARD.md)');
    await expect(page.locator('#drawSaveState')).toContainText('not a save in place');

    await page.locator('#drawBackButton').click();
    await expect(page.locator('#drawView')).toBeHidden();
    await expect(page.locator('[data-card-id="AO-002"]')).toBeFocused();
    await expect(page.locator('#drawResumeText')).toHaveText('The decision note for AO-002 is open.');

    const bundleDownload = page.waitForEvent('download');
    await page.locator('#exportBundleButton').click();
    expect((await bundleDownload).suggestedFilename()).toBe('ledgerboard-board-bundle.zip');
    expect(new Set(requests)).toEqual(new Set([new URL(page.url()).origin]));
  });

  test('the sample notes come from the published receipt-delivery example', async ({ page }) => {
    await page.goto('/?standalone');
    const sample = await page.evaluate(() => window.LedgerBoardDrawSample);
    expect(sample.board).toEqual(receipt.board);
    expect(sample.notes['AO-002']).toBe(receipt.proposedSource.replace('](../board/BOARD.md)', '](../BOARD.md)'));
    expect(sample.notes['AO-001']).toBe(receipt.baseSource.replace('](../board/BOARD.md)', '](../BOARD.md)'));
  });
});

test.describe('Draw entry', () => {
  for (const path of ['/draw/', '/draw']) {
    test(`${path} opens a standalone note without adopting a board`, async ({ page }) => {
      await page.goto(path);
      await expect(page.locator('#drawLanding')).toBeVisible();
      await expect(page.locator('#appShell')).toBeHidden();
      await expect(page.locator('#drawNewNoteButton')).toBeFocused();

      await page.locator('#drawNewNoteButton').click();
      await expect(page.locator('#drawHostContext')).toHaveText('Standalone decision note');
      await expect(page.locator('#drawHostPath')).toHaveText('Not saved to any file');
      await addNode(page, 'cache', 'Cache');
      await expect(page.locator('#drawView')).toHaveAttribute('data-unsaved', 'true');

      page.once('dialog', (dialog) => dialog.dismiss());
      await page.locator('#drawBackButton').click();
      await expect(page.getByRole('region', { name: 'Flow outline', exact: true })).toContainText('cache');

      page.once('dialog', (dialog) => dialog.accept());
      await page.locator('#drawBackButton').click();
      await expect(page.locator('#drawLanding')).toBeVisible();

      await page.reload();
      await expect(page.locator('#drawLanding')).toBeVisible();
    });
  }

  test('imports a note without file access, edits it in memory, and downloads it separately', async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(window, 'showOpenFilePicker', { configurable: true, value: undefined });
    });
    await page.goto('/draw/');
    const chooser = page.waitForEvent('filechooser');
    await page.locator('#drawOpenFileButton').click();
    await (await chooser).setFiles({
      name: 'receipt-delivery.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from(receipt.baseSource),
    });
    await expect(page.locator('#drawHostPath')).toHaveText('receipt-delivery.md (in memory)');
    await expect(page.locator('#drawSaveButton')).toBeHidden();
    await addNode(page, 'receipt_queue', 'Receipt queue');

    let prompted = false;
    page.on('dialog', async (dialog) => {
      prompted = dialog.type() === 'beforeunload';
      await dialog.dismiss();
    });
    await page.close({ runBeforeUnload: true });
    await expect.poll(() => prompted).toBe(true);
  });

  test('the download contains exactly the applied edits', async ({ page }) => {
    await page.goto('/draw/');
    await page.locator('#drawNewNoteButton').click();
    await addNode(page, 'worker', 'Worker');
    await page.getByRole('button', { name: 'Add node', exact: true }).click();
    await page.getByRole('textbox', { name: 'Node ID', exact: true }).fill('pending_only');
    const download = page.waitForEvent('download');
    await page.locator('#drawDownloadButton').click();
    const text = Buffer.concat(await (await (await download).createReadStream()).toArray()).toString('utf8');
    expect(text).toContain('worker["Worker"]');
    expect(text).not.toContain('pending_only');
    await expect(page.locator('#drawSaveState')).toContainText('applied edits only');
    await expect(page.getByRole('textbox', { name: 'Node ID', exact: true })).toHaveValue('pending_only');
  });
});

test.describe('Board folder round trip', () => {
  test('creates, saves, and reopens a ticket note in the chosen folder without touching the board', async ({ page }) => {
    await openFolderBoard(page);
    await openNoteFromDialog(page, 'AO-002');
    await expect(page.locator('#drawHostPath')).toHaveText('draw/ao-002.md');
    await expect(page.locator('#drawHostNotice')).toContainText('No note exists yet. Save note creates draw/ao-002.md');
    await expect(page.locator('#drawSaveButton')).toBeEnabled();

    await page.locator('#drawSaveButton').click();
    await expect(page.locator('#drawSaveState')).toHaveText('Saved draw/ao-002.md.');
    expect(await noteFile(page, 'draw/ao-002.md')).toBe(linkedNote('AO-002', 'Define reporting signal'));

    await addNode(page, 'metrics', 'Assignee metrics');
    await expect(page.locator('#drawSaveState')).toHaveText('Unsaved changes.');
    await page.locator('#drawSaveButton').click();
    await expect(page.locator('#drawSaveState')).toHaveText('Saved draw/ao-002.md.');
    await expect(page.locator('#drawSaveButton')).toBeDisabled();
    const saved = await noteFile(page, 'draw/ao-002.md');
    expect(saved).toContain('metrics["Assignee metrics"]');
    expect(await noteFile(page, 'BOARD.md')).toBe(harnessBundle.boardSource);

    await page.locator('#drawBackButton').click();
    await expect(page.locator('[data-card-id="AO-002"]')).toBeFocused();
    await openNoteFromDialog(page, 'AO-001');
    await page.locator('#drawBackButton').click();
    await openNoteFromDialog(page, 'AO-002');
    await expect(page.locator('#drawHostNotice')).not.toContainText('No note exists yet');
    await expect(page.getByRole('region', { name: 'Flow outline', exact: true })).toContainText('Assignee metrics');
  });

  test('an intervening external edit is blocked, kept, compared, and reloadable', async ({ page }) => {
    const original = receipt.proposedSource.replace('](../board/BOARD.md)', '](../BOARD.md)');
    await openFolderBoard(page, { bundle: receipt.board, notes: { 'draw/ao-002.md': original } });
    await openNoteFromDialog(page, 'AO-002');
    await addNode(page, 'mine', 'My change');

    const external = original.replace('Receipt worker', 'Edited elsewhere');
    await page.evaluate((text) => { window.__noteFiles['draw/ao-002.md'] = text; }, external);
    await page.locator('#drawSaveButton').click();
    await expect(page.locator('#drawHostAlert')).toBeVisible();
    await expect(page.locator('#drawAlertMessage')).toContainText('changed outside LedgerBoard');
    expect(await noteFile(page, 'draw/ao-002.md')).toBe(external);
    await expect(page.getByRole('region', { name: 'Flow outline', exact: true })).toContainText('My change');
    await expect(page.locator('#drawRetryButton')).toBeHidden();

    await page.locator('#drawCompareButton').click();
    await expect(page.locator('#drawConflictComparison')).toContainText('Node added: mine');
    await expect(page.locator('#drawConflictComparison pre')).toBeFocused();

    const downloading = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download my version', exact: true }).click();
    const copy = await downloading;
    const draft = Buffer.concat(await (await copy.createReadStream()).toArray()).toString('utf8');
    expect(draft).toContain('mine["My change"]');
    expect(draft).toContain('receipt_worker["Receipt worker"]');
    expect(draft).not.toContain('Edited elsewhere');
    expect(await noteFile(page, 'draw/ao-002.md')).toBe(external);
    expect(await noteFile(page, 'BOARD.md')).toBe(receipt.board.boardSource);
    expect(await noteFile(page, 'KANBAN-CONFIG.md')).toBe(receipt.board.configSource);
    expect(await noteFile(page, 'KANBAN-HISTORY.md')).toBe(receipt.board.historySource);

    page.once('dialog', (dialog) => dialog.accept());
    await page.locator('#drawReloadButton').click();
    await expect(page.locator('#drawHostAlert')).toBeHidden();
    await expect(page.getByRole('region', { name: 'Flow outline', exact: true })).toContainText('Edited elsewhere');
    await expect(page.getByRole('region', { name: 'Flow outline', exact: true })).not.toContainText('My change');
  });

  test('a file created elsewhere is never replaced by a new note', async ({ page }) => {
    await openFolderBoard(page);
    await openNoteFromDialog(page, 'AO-003');
    await page.evaluate(() => { window.__noteFiles['draw/ao-003.md'] = 'Someone else\n'; });
    await page.locator('#drawSaveButton').click();
    await expect(page.locator('#drawAlertMessage')).toContainText('was created by something else');
    expect(await noteFile(page, 'draw/ao-003.md')).toBe('Someone else\n');
  });

  test('a denied write is recoverable and pending fields are never saved', async ({ page }) => {
    await openFolderBoard(page, { notes: { 'draw/ao-002.md': linkedNote('AO-002', 'Define reporting signal') } });
    await openNoteFromDialog(page, 'AO-002');
    await addNode(page, 'kept', 'Kept edit');

    await page.evaluate(() => window.__noteWriteFailures.push({ path: 'draw/ao-002.md', name: 'NotAllowedError' }));
    await page.locator('#drawSaveButton').click();
    await expect(page.locator('#drawAlertMessage')).toContainText('Permission to write draw/ao-002.md was denied');
    await expect(page.locator('#drawHostAlert')).toHaveAttribute('data-code', 'denied');
    await expect(page.getByRole('region', { name: 'Flow outline', exact: true })).toContainText('Kept edit');

    await page.getByRole('button', { name: 'Add node', exact: true }).click();
    await page.getByRole('textbox', { name: 'Node ID', exact: true }).fill('unapplied');
    await page.locator('#drawRetryButton').click();
    await expect(page.locator('#drawSaveState')).toContainText('Apply or cancel the open edit before saving');
    await expect(page.getByRole('textbox', { name: 'Node ID', exact: true })).toHaveValue('unapplied');
    expect(await noteFile(page, 'draw/ao-002.md')).not.toContain('kept');

    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.locator('#drawRetryButton').click();
    await expect(page.locator('#drawSaveState')).toHaveText('Saved draw/ao-002.md.');
    expect(await noteFile(page, 'draw/ao-002.md')).toContain('kept["Kept edit"]');
    expect(await noteFile(page, 'draw/ao-002.md')).not.toContain('unapplied');
  });

  test('a note linked to another ticket is reported and never adopted', async ({ page }) => {
    await openFolderBoard(page, { notes: { 'draw/ao-002.md': linkedNote('AO-004', 'Moved') } });
    await openNoteFromDialog(page, 'AO-002');
    await expect(page.locator('#drawHostNotice')).toContainText('draw/ao-002.md is linked to AO-004, not AO-002');
  });
});

test.describe('Dirty navigation', () => {
  test('switching tickets keeps unsaved note edits unless discard is confirmed', async ({ page }) => {
    await openFolderBoard(page);
    await openNoteFromDialog(page, 'AO-002');
    await addNode(page, 'draft', 'Draft');
    await page.locator('#drawBackButton').click();
    await expect(page.locator('#drawResumeText')).toHaveText('The decision note for AO-002 has unsaved changes.');

    page.once('dialog', (dialog) => dialog.dismiss());
    await page.locator('[data-card-id="AO-001"]').focus();
    await page.keyboard.press('Shift+F10');
    await expect(page.locator('#cardActionMenu')).toBeVisible();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await expect(page.locator('#drawNoteCardActionButton')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('#drawView')).toBeHidden();

    await page.locator('#drawResumeButton').click();
    await expect(page.locator('#drawHostContext')).toHaveText('AO-002 · decision note');
    await expect(page.getByRole('region', { name: 'Flow outline', exact: true })).toContainText('Draft');
  });

  test('the ticket dialog refuses to discard unapplied ticket edits', async ({ page }) => {
    await openFolderBoard(page);
    await openCardDialog(page, 'AO-002');
    await page.locator('#cardTitle').fill('Changed title');
    await page.locator('#cardDrawNoteButton').click();
    await expect(page.locator('#cardDialog')).toBeVisible();
    await expect(page.locator('#cardTitle')).toHaveValue('Changed title');
    await expect(page.locator('#drawView')).toBeHidden();
  });
});

test.describe('VS Code board panel', () => {
  test('keyboard users open, save, and return from a ticket note', async ({ page }) => {
    await openBoard(page);
    await page.locator('[data-card-id="AO-001"]').focus();
    await page.keyboard.press('Shift+F10');
    await page.keyboard.press('End');
    await page.keyboard.press('ArrowUp');
    await expect(page.locator('#drawNoteCardActionButton')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('#drawHostTitle')).toBeFocused();
    await expect(page.locator('#drawHostNotice')).toContainText('in this workspace');
    await expect(page.locator('#drawDownloadButton')).toHaveText('Export copy');

    await page.locator('#drawSaveButton').click();
    await expect(page.locator('#drawSaveState')).toHaveText('Saved draw/ao-001.md.');
    expect(await page.evaluate(() => window.ledgerboardHarness.drawFile('draw/ao-001.md')))
      .toBe(linkedNote('AO-001', 'Confirm research themes'));
    await expect(page.locator('#drawRevealButton')).toBeVisible();

    await page.locator('#drawBackButton').focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('[data-card-id="AO-001"]')).toBeFocused();
  });

  test('a dirty editor buffer or external change blocks the save without losing edits', async ({ page }) => {
    await openBoard(page);
    const original = linkedNote('AO-002', 'Define reporting signal');
    await page.evaluate((text) => window.ledgerboardHarness.setDrawFile('draw/ao-002.md', text), original);
    await openNoteFromDialog(page, 'AO-002');
    await addNode(page, 'vscode_edit', 'VS Code edit');

    await page.evaluate(() => window.ledgerboardHarness.setDrawDirtyBuffer(true));
    await page.locator('#drawSaveButton').click();
    await expect(page.locator('#drawAlertMessage')).toContainText('unsaved changes in an editor');
    expect(await page.evaluate(() => window.ledgerboardHarness.drawFile('draw/ao-002.md'))).toBe(original);

    await page.evaluate(() => {
      window.ledgerboardHarness.setDrawDirtyBuffer(false);
      window.ledgerboardHarness.drawExternalChange();
    });
    await expect(page.locator('#drawAlertMessage')).toContainText('changed on disk after you opened it');
    await expect(page.locator('#drawAlertDownloadButton')).toHaveText('Export my version');
    await page.locator('#drawAlertDownloadButton').click();
    await expect.poll(() => page.evaluate(() => window.ledgerboardHarness.lastPosted('drawExport')?.fileName))
      .toBe('ao-002.md');

    await page.locator('#drawSaveButton').click();
    await expect(page.locator('#drawSaveState')).toHaveText('Saved draw/ao-002.md.');
    await expect(page.getByRole('region', { name: 'Flow outline', exact: true })).toContainText('VS Code edit');
  });
});

test.describe('Pages /draw/ entry', () => {
  test('serves the same app with a /draw/ canonical, redirects /draw, and guards updates', async ({ page }) => {
    const response = await page.goto('/pwa/draw');
    expect(new URL(response.url()).pathname).toBe('/pwa/draw/');
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', 'https://ledgerboard.app/draw/');
    await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', '../manifest.webmanifest');
    await expect(page.locator('#drawLanding')).toBeVisible();

    await page.locator('#drawNewNoteButton').click();
    await addNode(page, 'update_guard', 'Update guard');
    await page.evaluate(() => {
      window.__postedToWorker = [];
      window.dispatchEvent(new CustomEvent('ledgerboard-pwa-update-available', {
        detail: { worker: { postMessage: (message) => window.__postedToWorker.push(message) } },
      }));
    });
    await page.locator('#ledgerboardUpdateButton').click();
    await expect(page.locator('#ledgerboardUpdateNotice')).toContainText('Save or download your decision note first');
    expect(await page.evaluate(() => window.__postedToWorker)).toEqual([]);

    await page.locator('#drawDownloadButton').click();
    await page.locator('#ledgerboardUpdateButton').click();
    await expect.poll(() => page.evaluate(() => window.__postedToWorker)).toEqual(['SKIP_WAITING']);
  });

  test('opens /draw/ from the offline app shell cache', async ({ page, context }) => {
    await page.goto('/pwa/');
    await page.evaluate(() => navigator.serviceWorker.ready);
    await expect.poll(
      () => page.evaluate(async () => {
        const names = await caches.keys();
        const cache = names.length ? await caches.open(names[0]) : null;
        return cache ? (await cache.keys()).map((request) => new URL(request.url).pathname).sort() : [];
      }),
    ).toContain('/pwa/draw/index.html');
    await context.setOffline(true);
    await page.goto('/pwa/draw');
    await expect(page.locator('#drawLanding')).toBeVisible();
    await page.goto('/pwa/');
    await expect(page.locator('#welcomePanel')).toBeVisible();
    await expect(page.locator('#drawView')).toBeHidden();
    await context.setOffline(false);
  });
});
