import { readFile } from 'node:fs/promises';

import { expect, test } from '@playwright/test';

import {
  banner, checkoutSource, chooseFromMenu, drawRectangle, editor, nudgeDown, openStudio, parse, saveStatus, showOnCanvas,
  STUDIO_VIEWPORT, studioState, typeText,
} from './studio-persistence-helpers.mjs';
import { homeBlank, homeOpen, homeUnsaved } from './studio-chrome-fixture.mjs';

const NAME = 'Checkout.ledgerdraw';
const PNG_MAGIC = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

// A stand-in for the File System Access API: each handle is one in-page text file.
async function installPickers(page) {
  await page.addInitScript(() => {
    const files = new Map();
    function handle(name) {
      return {
        kind: 'file',
        name,
        isSameEntry: async (other) => other.name === name,
        async getFile() {
          if (window.__revokeDiagramAccess) throw new window.DOMException('File permission was revoked', 'NotAllowedError');
          return new File([files.get(name) ?? ''], name, { type: 'application/octet-stream' });
        },
        async createWritable() {
          let text = '';
          return {
            async write(value) {
              text = String(value);
            },
            async close() {
              files.set(name, text);
            },
          };
        },
      };
    }
    window.__diagramDisk = files;
    window.showOpenFilePicker = async () => [handle(window.__nextOpen)];
    window.showSaveFilePicker = async ({ suggestedName }) => handle(window.__nextSave ?? suggestedName);
  });
}

function disk(page, name) {
  return page.evaluate((file) => window.__diagramDisk.get(file), name);
}

function writeDisk(page, name, source) {
  return page.evaluate(({ file, text }) => window.__diagramDisk.set(file, text), { file: name, text: source });
}

function openFile(page) {
  return homeOpen(page, 'Open a file…');
}

/** Opens `source` with Home's "Open a file…", which uses the browser's open-file picker. */
async function openFromPicker(page, source) {
  await page.evaluate(({ file, text }) => {
    window.__diagramDisk.set(file, text);
    window.__nextOpen = file;
  }, { file: NAME, text: source });
  await openFile(page);
  await expect.poll(() => saveStatus(page)).toBe('saved');
  await expect(page.getByTestId('topbar-title')).toHaveText('Checkout');
  await showOnCanvas(page);
}

/** Opens an unsaved file through the browser's file input fallback. */
async function tryDraft(page) {
  await homeUnsaved(page);
  await expect(page.getByTestId('topbar-save')).toHaveText('Draft — not saved yet');
  await showOnCanvas(page);
}

async function startProjectDiagram(page) {
  await homeBlank(page);
  await expect(page.getByTestId('topbar-save')).toHaveText('Saved');
  await expect.poll(() => page.evaluate(() => {
    const state = window.LedgerBoardStudio.store.getState();
    return { open: state.open, readOnly: state.file?.readOnly };
  })).toEqual({ open: true, readOnly: false });
  await showOnCanvas(page);
}

function textsOf(source) {
  return Object.values(parse(source).pages.p1.objects).map(({ text }) => text).filter(Boolean);
}

async function downloadFrom(page, action) {
  const download = page.waitForEvent('download');
  await action();
  return download;
}

const releaseBuild = (version) => `release-${version}`;

function swapScope() {
  const info = test.info();
  return `studio-${info.testId}-${info.repeatEachIndex}-${info.retry}`.replace(/[^\w-]/g, '-').slice(0, 80);
}

async function serveSwapBuild(page, id, build) {
  const response = await page.request.post(`/__harness/pwa-swap?id=${id}&build=${build}`);
  expect(response.status()).toBe(204);
}

test.describe('Studio in the web app', () => {
  test('autosaves a device file in place, refuses a stale write, and continues in a saved copy', async ({ page }) => {
    await installPickers(page);
    await openStudio(page, { standalone: true });
    await openFromPicker(page, checkoutSource());
    expect(await studioState(page)).toMatchObject({ open: true, title: 'Checkout', file: { name: NAME, path: null } });

    await typeText(page, 'a', 'Pay');
    await expect.poll(async () => parse(await disk(page, NAME)).pages.p1.objects.a.text).toBe('Pay');
    await expect.poll(() => saveStatus(page)).toBe('saved');
    expect(await disk(page, NAME)).toBe(checkoutSource((document) => {
      document.pages.p1.objects.a.text = 'Pay';
      return document;
    }));

    // Another program rewrites the file; the next autosave must not overwrite it.
    const external = checkoutSource((document) => {
      document.pages.p1.objects.b.text = 'Changed on disk';
      return document;
    });
    await writeDisk(page, NAME, external);
    await typeText(page, 'a', 'Pay now');
    const recovery = banner(page, 'recovery');
    await expect(recovery).toContainText('changed outside LedgerBoard');
    expect(await saveStatus(page)).toBe('attention');
    expect(await disk(page, NAME)).toBe(external);
    expect((await studioState(page)).objects.a.text).toBe('Pay now');
    expect(await page.evaluate(() => window.LedgerBoardStudio.editor.hasUnsavedWork())).toBe(true);

    await page.evaluate(() => { window.__nextSave = 'Checkout copy.ledgerdraw'; });
    await recovery.getByRole('button', { name: 'Save a copy' }).click();
    await expect(recovery).toBeHidden();
    await expect.poll(() => saveStatus(page)).toBe('saved');
    expect((await studioState(page)).file.name).toBe('Checkout copy.ledgerdraw');
    expect(parse(await disk(page, 'Checkout copy.ledgerdraw')).pages.p1.objects.a.text).toBe('Pay now');
    expect(await disk(page, NAME)).toBe(external);

    // Edits now save to the copy.
    await typeText(page, 'a', 'Paid');
    await expect.poll(async () => parse(await disk(page, 'Checkout copy.ledgerdraw')).pages.p1.objects.a.text).toBe('Paid');
    expect(await disk(page, NAME)).toBe(external);
  });

  test('detects revoked access while visible and keeps the draft for download', async ({ page }) => {
    await installPickers(page);
    await openStudio(page, { standalone: true });
    await openFromPicker(page, checkoutSource());
    await page.evaluate(() => { window.__revokeDiagramAccess = true; });
    const recovery = banner(page, 'recovery');
    await expect(recovery).toContainText('File permission was revoked', { timeout: 8000 });
    expect(await saveStatus(page)).toBe('attention');

    await drawRectangle(page, [0, 100], [320, 180], 'Kept despite revoked access');
    expect(Object.values((await studioState(page)).objects).map(({ text }) => text)).toContain('Kept despite revoked access');
    const download = await downloadFrom(page, () => chooseFromMenu(page, 'topbar-share', 'LedgerBoard file'));
    expect(download.suggestedFilename()).toBe(NAME);
    expect(textsOf(await readFile(await download.path(), 'utf8'))).toContain('Kept despite revoked access');
    const receipt = banner(page, 'download');
    await expect(receipt).toBeVisible();
    await receipt.getByRole('button', { name: 'I kept the file' }).click();
    await expect(receipt).toBeHidden();
    // The recovery choice stays until the person resolves the file itself.
    await expect(recovery).toBeVisible();
  });

  test('falls back to a file input and downloads when the browser cannot write files', async ({ page }) => {
    await page.addInitScript(() => {
      window.showOpenFilePicker = undefined;
      window.showSaveFilePicker = undefined;
    });
    await openStudio(page, { standalone: true });
    const chooser = page.waitForEvent('filechooser');
    await openFile(page);
    await (await chooser).setFiles({ name: NAME, mimeType: 'application/octet-stream', buffer: Buffer.from(checkoutSource()) });
    await expect.poll(async () => (await studioState(page)).open).toBe(true);
    expect(await studioState(page)).toMatchObject({ title: 'Checkout', file: { name: NAME, fileId: null }, save: { status: 'draft' } });
    expect(await page.evaluate(() => window.LedgerBoardStudio.editor.hasUnsavedWork())).toBe(false);

    await showOnCanvas(page);
    await nudgeDown(page, 'a', 10);
    expect(await page.evaluate(() => window.LedgerBoardStudio.editor.hasUnsavedWork())).toBe(true);
    expect(await editor(page, 'flush')).toEqual({ ok: false, reason: 'draft' });

    // Without a save picker, "Save a copy as…" downloads the drawing instead.
    const download = await downloadFrom(page, () => chooseFromMenu(page, 'topbar-save', 'Save a copy as…'));
    expect(download.suggestedFilename()).toBe(NAME);
    expect(parse(await readFile(await download.path(), 'utf8')).pages.p1.objects.a.box).toEqual([0, 10, 140, 60]);
    expect(await page.evaluate(() => window.LedgerBoardStudio.editor.hasUnsavedWork())).toBe(true);
    await banner(page, 'download').getByRole('button', { name: 'I kept the file' }).click();
    // The chip says what happened: the drawing was downloaded, not saved to a folder.
    await expect.poll(async () => (await studioState(page)).save).toMatchObject({
      status: 'draft', label: 'Downloaded',
      message: 'Downloaded: the copy you kept has every change. It is not saved to a folder.',
    });
    await expect(page.getByTestId('topbar-save')).toHaveText('Downloaded');
    expect(await page.evaluate(() => window.LedgerBoardStudio.editor.hasUnsavedWork())).toBe(false);
    await nudgeDown(page, 'a', 10);
    await expect.poll(async () => (await studioState(page)).save).toMatchObject({ status: 'draft', label: 'Draft — not saved yet' });
    await expect(page.getByTestId('topbar-save')).toHaveText('Draft — not saved yet');
    expect(await page.evaluate(() => window.LedgerBoardStudio.editor.hasUnsavedWork())).toBe(true);

    const svg = await downloadFrom(page, () => chooseFromMenu(page, 'topbar-share', 'SVG'));
    expect(svg.suggestedFilename()).toBe('Checkout.svg');
    expect(await readFile(await svg.path(), 'utf8')).toContain('>Mail</tspan>');
  });

  test('downloads a PNG without a file picker or saving the drawing', async ({ page }) => {
    await openStudio(page, { standalone: true });
    await tryDraft(page);
    expect((await studioState(page)).file).toMatchObject({ name: 'Untitled diagram.ledgerdraw', path: null, fileId: null });
    await drawRectangle(page, [0, 0], [160, 60], 'PNG sample');
    await chooseFromMenu(page, 'topbar-share', 'PNG image');
    const dialog = page.getByRole('dialog', { name: 'Export PNG' });
    const download = await downloadFrom(page, () => dialog.getByRole('button', { name: 'Export PNG' }).click());
    expect(download.suggestedFilename()).toBe('Untitled diagram.png');
    expect((await readFile(await download.path())).subarray(0, 8)).toEqual(PNG_MAGIC);
    await expect(dialog).toBeHidden();
    expect(await saveStatus(page)).toBe('draft');
    expect(await page.evaluate(() => window.LedgerBoardStudio.editor.hasUnsavedWork())).toBe(true);
  });

  test('keeps proposals offline: paste is offered, VS Code models are not', async ({ page }) => {
    await openStudio(page, { standalone: true });
    await startProjectDiagram(page);
    expect(await page.evaluate(() => ({ ...window.LedgerBoardStudio.editor.transfers.available })))
      .toMatchObject({ model: false, tidy: false, proposal: true, pasteProposal: true });
    await page.getByTestId('topbar-more').click();
    await expect(page.getByRole('menuitem', { name: 'Paste a proposal…' })).toBeEnabled();
    await expect(page.getByRole('menuitem', { name: /Propose with VS Code/ })).toHaveCount(0);
    await expect(page.getByRole('menuitem', { name: 'Tidy with Copilot…' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    expect(await editor(page, 'proposeWithModel')).toBe(false);
    expect(await editor(page, 'tidyWithCopilot')).toBe(false);
    await expect(page.getByRole('dialog', { name: 'Propose with VS Code' })).toHaveCount(0);
    await expect(page.getByRole('dialog', { name: 'Tidy with Copilot' })).toHaveCount(0);
  });

  test('saves a chosen OneDrive version only after opting in, and opens a version as a local copy', async ({ page }) => {
    await installPickers(page);
    await page.addInitScript(() => {
      const versions = new Map();
      window.__oneDriveDiagramFiles = versions;
      window.__oneDriveDiagramConnectCalls = 0;
      window.__oneDriveDiagramUploadNames = [];
      window.__ledgerboardDiagramOneDriveConnect = async () => {
        window.__oneDriveDiagramConnectCalls += 1;
        return {
          list: async () => [...versions.values()],
          find: async (name) => versions.get(name) ?? null,
          read: async (item) => item.bytes,
          upload: async (name, bytes) => {
            if (versions.has(name)) throw new Error('Remote version replacement');
            const item = { id: name, name, eTag: '"1"', bytes };
            window.__oneDriveDiagramUploadNames.push(name);
            if (window.__interruptOneDriveDiagram) {
              window.__committedOneDriveDiagram = item;
              throw new Error('Mock acknowledgement lost');
            }
            versions.set(name, item);
          },
          disconnect: async () => {},
        };
      };
    });
    await openStudio(page, { standalone: true });
    await openFromPicker(page, checkoutSource());
    await typeText(page, 'a', 'Selected diagram');

    await page.getByTestId('topbar-more').click();
    await page.getByRole('menuitem', { name: 'Version history…' }).click();
    const history = page.getByRole('dialog', { name: 'Version history' });
    const status = history.locator('#diagramOneDriveStatus');
    const saveVersion = history.getByRole('button', { name: 'Save OneDrive version…' });
    await expect(saveVersion).toBeHidden();
    expect(await page.evaluate(() => window.__oneDriveDiagramConnectCalls)).toBe(0);
    await history.getByRole('button', { name: 'Connect to OneDrive' }).click();
    await expect(status).toContainText('No OneDrive diagram versions');

    const confirmation = page.getByRole('dialog', { name: 'Save a OneDrive version?' });
    await saveVersion.click();
    await confirmation.getByRole('button', { name: 'Cancel' }).click();
    expect(await page.evaluate(() => window.__oneDriveDiagramUploadNames)).toEqual([]);
    await saveVersion.click();
    await confirmation.getByRole('button', { name: 'Save version' }).click();
    await expect(status).toContainText('saved and verified');
    const [remote] = await page.evaluate(() => [...window.__oneDriveDiagramFiles.values()]
      .map(({ bytes }) => new TextDecoder().decode(bytes)));
    expect(parse(remote).pages.p1.objects.a.text).toBe('Selected diagram');

    await expect.poll(() => saveStatus(page)).toBe('saved');
    const onDisk = await disk(page, NAME);
    await history.getByRole('button', { name: /Open version / }).click();
    await expect(status).toContainText('unsaved local copy');
    await expect.poll(async () => (await studioState(page)).save.status).toBe('draft');
    expect((await studioState(page)).file.fileId).toBeNull();
    expect(await disk(page, NAME)).toBe(onDisk);

    await page.evaluate(() => { window.__interruptOneDriveDiagram = true; });
    await saveVersion.click();
    await confirmation.getByRole('button', { name: 'Save version' }).click();
    await expect(status).toContainText('has not verified this version');
    await expect(saveVersion).toBeDisabled();
    await page.evaluate(() => {
      const item = window.__committedOneDriveDiagram;
      window.__oneDriveDiagramFiles.set(item.name, item);
    });
    await history.getByRole('button', { name: 'Check interrupted save' }).click();
    await expect(status).toContainText('saved and verified');
    expect(await page.evaluate(() => window.__oneDriveDiagramUploadNames)).toHaveLength(2);
    await history.getByRole('button', { name: 'Disconnect diagram versions' }).click();
    await expect(status).toContainText('No OneDrive files were deleted');
    expect(await page.evaluate(() => window.__oneDriveDiagramFiles.size)).toBe(2);
    await history.getByRole('button', { name: 'Done' }).click();
    await expect(history).toBeHidden();
    await expect(page.getByTestId('topbar-more')).toBeFocused();
  });
});

test('an installed app update waits until the drawing is downloaded and the copy confirmed', async ({ page }) => {
  const id = swapScope();
  await page.addInitScript(() => {
    window.showSaveFilePicker = undefined;
  });
  await serveSwapBuild(page, id, releaseBuild('9.8.7'));
  await page.setViewportSize(STUDIO_VIEWPORT);
  await page.goto(`/pwa-swap/${id}/diagram/`);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null)).toBe(true);

  await page.locator('#startDiagramsLink').click();
  await tryDraft(page);
  await drawRectangle(page, [0, 0], [160, 60], 'Not saved yet');
  await serveSwapBuild(page, id, releaseBuild('9.9.0'));
  await page.evaluate(async () => (await navigator.serviceWorker.getRegistration()).update());
  const update = page.locator('#ledgerboardUpdateButton');
  await expect(update).toHaveText('Save the diagram first');
  await update.click();
  await expect(page.locator('#ledgerboardUpdateStatus')).toContainText('The open diagram has unsaved changes');
  expect(await page.evaluate(() => window.LedgerBoardBuildInfo.current.version)).toBe('9.8.7');
  expect(Object.values((await studioState(page)).objects).map(({ text }) => text)).toEqual(['Not saved yet']);

  const download = await downloadFrom(page, () => chooseFromMenu(page, 'topbar-save', 'Save a copy as…'));
  expect(textsOf(await readFile(await download.path(), 'utf8'))).toEqual(['Not saved yet']);
  await expect(update).toHaveText('Save the diagram first');
  await banner(page, 'download').getByRole('button', { name: 'I kept the file' }).click();
  await expect(update).toHaveText('Reload to update');
});
