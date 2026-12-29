import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

import { expect, test } from '@playwright/test';

import { createBundle } from '../harness/bundle.mjs';
import { readDiagram } from '../../../src/webview/diagram-codec.mjs';
import { makeZip } from '../../fixtures/project-files.js';
import { boardAction, chooseBoardFolder, columnCardIds, dragCardTo, holdOrdinaryAutosave, openCardDialog, openOwn, selectFilter, showBoardAction, waitForSaved, quickAdd, returnFromSample, slowProcessor } from './helpers.mjs';
import { diagramSource } from './studio-chrome-fixture.mjs';

const require = createRequire(import.meta.url);
const model = require('../../../src/webview/board-model.js');
const { shapePackFixture } = require('../../fixtures/diagram-fixtures.js');

async function chooseDraftFolder(page) {
  await boardAction(page, '#projectPlaceButton');
  await expect(page.locator('#projectPlaceDialog')).toBeVisible();
}

async function chooseAnotherFolder(page) {
  await boardAction(page, '#connectButton');
  await expect(page.locator('#projectPlaceDialog')).toBeVisible();
  await page.locator('#projectPlaceComputer').click();
}

function isOneDriveDownloadUrl(value) {
  try {
    const parsed = new URL(String(value));
    const hostname = parsed.hostname.toLowerCase();
    return parsed.protocol === 'https:' && (
      hostname === 'files.1drv.com'
      || hostname.endsWith('.files.1drv.com')
      || hostname.endsWith('.sharepoint.com')
    );
  } catch {
    return false;
  }
}

async function installStandaloneFolder(
  page,
  initial,
  name = 'offline-board',
  failOnce = [],
  failAfterWrite = [],
) {
  await page.addInitScript(({ initial, failOnce, failAfterWrite }) => {
    const sources = {
      'BOARD.md': initial.bundle.boardSource,
      'KANBAN-CONFIG.md': initial.bundle.configSource,
      'KANBAN-HISTORY.md': initial.bundle.historySource,
    };
    const failures = new Set(failOnce);
    const ambiguousFailures = new Set(failAfterWrite);
    window.__standaloneFileReads = [];
    const handles = Object.fromEntries(Object.keys(sources).map((name) => [
      name,
      {
        getFile: async () => {
          window.__standaloneFileReads.push(name);
          return { text: async () => sources[name] };
        },
        createWritable: async () => ({
          write: async (content) => {
            if (failures.delete(name)) {
              if (ambiguousFailures.has(name)) {
                sources[name] = String(content);
              }
              throw new Error(`Injected provider failure for ${name}`);
            }
            sources[name] = String(content);
          },
          close: async () => undefined,
        }),
      },
    ]));
    window.__standaloneSources = sources;
    window.__standaloneMissing = new Set();
    const directory = {
      name: initial.name,
      getDirectoryHandle: async (name) => { throw new window.DOMException(`${name} missing`, 'NotFoundError'); },
      getFileHandle: async (name) => {
        if (!handles[name] || window.__standaloneMissing.has(name)) throw new window.DOMException(`${name} missing`, 'NotFoundError');
        return handles[name];
      },
      entries: async function* () {
        for (const [name, handle] of Object.entries(handles)) {
          if (!window.__standaloneMissing.has(name)) yield [name, handle];
        }
      },
    };
    window.__standaloneDirectory = directory;
    window.showDirectoryPicker = async () => directory;
  }, { initial: { bundle: initial, name }, failOnce, failAfterWrite });
}

async function installStandaloneOpfs(page, initial, name = 'remembered-board') {
  await page.addInitScript((initial) => {
    window.__standalonePickerCalls = 0;
    window.__standalonePermissionRequests = 0;
    window.__standaloneWriteCalls = 0;
    window.__standaloneFileReads = [];
    window.__standaloneStartupReady = false;
    window.addEventListener('message', (event) => {
      if (event.data?.type === 'entryReady' && event.data.opening === false) window.__standaloneStartupReady = true;
    });
    const getFileHandle = window.FileSystemDirectoryHandle.prototype.getFileHandle;
    window.FileSystemDirectoryHandle.prototype.getFileHandle = function (name, options) {
      if (this.name === initial.name && !options?.create) window.__standaloneFileReads.push(name);
      return getFileHandle.call(this, name, options);
    };
    window.FileSystemDirectoryHandle.prototype.queryPermission = async () => (
      localStorage.getItem('test-directory-permission') || 'granted'
    );
    window.FileSystemDirectoryHandle.prototype.requestPermission = async () => {
      window.__standalonePermissionRequests += 1;
      const result = window.__standalonePermissionResult || 'granted';
      localStorage.setItem('test-directory-permission', result);
      return result;
    };
    const createWritable = window.FileSystemFileHandle.prototype.createWritable;
    window.FileSystemFileHandle.prototype.createWritable = function (...args) {
      window.__standaloneWriteCalls += 1;
      return createWritable.apply(this, args);
    };
    window.showDirectoryPicker = async () => {
      window.__standalonePickerCalls += 1;
      const root = await navigator.storage.getDirectory();
      const directory = await root.getDirectoryHandle(initial.name, { create: true });
      const sources = {
        'BOARD.md': initial.bundle.boardSource,
        'KANBAN-CONFIG.md': initial.bundle.configSource,
        'KANBAN-HISTORY.md': initial.bundle.historySource,
      };
      for (const [fileName, source] of Object.entries(sources)) {
        const handle = await directory.getFileHandle(fileName, { create: true });
        const writable = await handle.createWritable();
        await writable.write(source);
        await writable.close();
      }
      window.__standaloneOpfsDirectory = directory;
      return directory;
    };
  }, { bundle: initial, name });
}

async function installDraftFolder(page, existing = {}) {
  await page.addInitScript(({ existing }) => {
    const getFileHandle = window.FileSystemDirectoryHandle.prototype.getFileHandle;
    const createWritable = window.FileSystemFileHandle.prototype.createWritable;
    const getFile = window.FileSystemFileHandle.prototype.getFile;
    window.__draftPickerCalls = 0;
    window.__draftWrites = [];
    window.__draftWriteModes = [];
    window.__draftCreates = [];
    window.__draftWritten = new Set();
    window.__draftReadCounts = {};
    window.__draftBoardReads = 0;
    window.__draftIdentityGeneration = 0;
    window.__draftFolderName = 'draft-folder';
    window.FileSystemDirectoryHandle.prototype.getFileHandle = async function (name, options) {
      if (this.name === window.__draftFolderName) {
        if (options?.create) window.__draftCreates.push(name);
        if (options?.create && name === 'KANBAN-HISTORY.md' && window.__draftRace && !window.__draftRaceInjected) {
          const board = await getFileHandle.call(this, 'BOARD.md');
          if (window.__draftRace.kind === 'identity' || window.__draftRace.kind === 'stamp') {
            await this.removeEntry('BOARD.md');
            await getFileHandle.call(this, 'BOARD.md', { create: true });
            if (window.__draftRace.kind === 'identity') window.__draftIdentityGeneration += 1;
          } else {
            const writable = await createWritable.call(board);
            await writable.write(window.__draftRace.source);
            await writable.close();
          }
          window.__draftRaceInjected = true;
        }
        if (window.__draftPostReadbackFailure && window.__draftWritten.size === 3 && name === 'BOARD.md') {
          window.__draftReadCounts[name] = (window.__draftReadCounts[name] || 0) + 1;
          if (window.__draftReadCounts[name] === 2) throw new window.DOMException('Second load failed', 'NotAllowedError');
        }
      }
      const handle = await getFileHandle.call(this, name, options);
      if (this.name === window.__draftFolderName && name === 'BOARD.md'
          && (window.__draftRace?.kind === 'identity' || window.__draftRace?.kind === 'stamp')) {
        const generation = window.__draftIdentityGeneration;
        return {
          name: handle.name,
          kind: handle.kind,
          getFile: (...args) => handle.getFile(...args),
          createWritable: (...args) => handle.createWritable(...args),
          isSameEntry: async (other) => window.__draftRace.kind === 'stamp' || other?.draftGeneration === generation,
          draftGeneration: generation,
        };
      }
      return handle;
    };
    window.FileSystemFileHandle.prototype.createWritable = async function (...args) {
      window.__draftWrites.push(this.name);
      window.__draftWriteModes.push(args[0]?.mode);
      if (window.__draftFailure === this.name) throw new window.DOMException('Write denied', 'NotAllowedError');
      if (this.name === 'BOARD.md' && window.__draftWriterRace && !window.__draftRaceInjected) {
        const external = await createWritable.call(this);
        await external.write(window.__draftWriterRace);
        await external.close();
        window.__draftRaceInjected = true;
      }
      const writable = await createWritable.apply(this, args);
      const write = writable.write.bind(writable);
      writable.write = async (...values) => {
        await write(...values);
        window.__draftWritten.add(this.name);
      };
      return writable;
    };
    window.FileSystemFileHandle.prototype.getFile = async function (...args) {
      if (this.name === 'BOARD.md' && window.__draftSecondReadTitle && window.__draftWritten.size === 3) {
        window.__draftBoardReads += 1;
        if (window.__draftBoardReads === 2) {
          const file = await getFile.apply(this, args);
          const board = window.LedgerBoardModel.parseBoard(await file.text());
          const card = board.columns.flatMap((column) => column.cards).find((item) => item.id === 'AO-001');
          if (!card) throw new Error('The second-read fixture requires AO-001.');
          card.title = window.__draftSecondReadTitle;
          const source = window.LedgerBoardModel.serializeBoard(board);
          const writable = await createWritable.call(this);
          await writable.write(source);
          await writable.close();
          window.__draftSecondReadSource = source;
        }
      }
      if (window.__draftReadbackFailure === this.name && window.__draftWritten.has(this.name)) {
        return { text: async () => 'readback mismatch' };
      }
      const file = await getFile.apply(this, args);
      if (this.name === 'BOARD.md' && window.__draftRace?.kind === 'stamp' && window.__draftRaceInjected) {
        return new File([await file.arrayBuffer()], file.name, { type: file.type, lastModified: file.lastModified + 1 });
      }
      return file;
    };
    window.showDirectoryPicker = async () => {
      window.__draftPickerCalls += 1;
      if (window.__draftPickerError) throw new window.DOMException('Picker dismissed', window.__draftPickerError);
      const root = await navigator.storage.getDirectory();
      const directory = await root.getDirectoryHandle(window.__draftFolderName, { create: true });
      for (const [name, source] of Object.entries(existing)) {
        const handle = await getFileHandle.call(directory, name, { create: true });
        const writable = await createWritable.call(handle);
        await writable.write(source);
        await writable.close();
      }
      window.__draftDirectory = directory;
      return directory;
    };
  }, { existing });
}

function draftBoardWithTicket(title) {
  const board = model.parseBoard(model.createDraftBundle().boardSource);
  board.columns[0].cards.push(model.createCard(board, { title, area: 'general' }));
  return model.serializeBoard(board);
}

async function draftFiles(page) {
  return page.evaluate(async () => {
    const directory = window.__draftDirectory
      || await (await navigator.storage.getDirectory()).getDirectoryHandle(window.__draftFolderName);
    const result = {};
    for (const name of ['BOARD.md', 'KANBAN-CONFIG.md', 'KANBAN-HISTORY.md']) {
      try {
        result[name] = await (await (await directory.getFileHandle(name)).getFile()).text();
      } catch (error) {
        if (error.name !== 'NotFoundError') throw error;
      }
    }
    return result;
  });
}

async function installGoogleDriveProvider(page, initial) {
  await page.addInitScript(({ initial }) => {
    const provider = structuredClone(initial);
    provider.revision = {
      files: {
        'BOARD.md': '1:board',
        'KANBAN-CONFIG.md': '1:config',
        'KANBAN-HISTORY.md': '1:history',
      },
      aggregate: '1:board|1:config|1:history',
    };
    window.__googleDriveSources = provider;
    window.__googleDriveConfig = null;
    window.__googleDriveAdapterFactoryCalls = 0;
    window.__googleDriveCreateCalls = 0;
    window.__googleDriveDisconnectedAdapters = [];
    window.__googleDriveReplacementCalls = 0;
    window.__ledgerboardGoogleDriveAdapterFactory = () => {
      window.__googleDriveAdapterFactoryCalls += 1;
      const adapterNumber = window.__googleDriveAdapterFactoryCalls;
      const storage = window.LedgerBoardStorage;
      const model = window.LedgerBoardModel;
      const descriptor = storage.createDescriptor('google-drive-appdata', {
        directoryPersistence: false,
        externalChangeDetection: false,
        revisions: true,
        offlineQueueing: false,
        deletion: false,
        multiFileTransactions: false,
        conditionalWrite: false,
      });
      let review = null;
      return {
        descriptor,
        async connect(config) {
          if (window.__providerReconnectGate) {
            window.__providerReconnectStarted = true;
            await window.__providerReconnectGate;
            window.__providerReconnectFinished = true;
          }
          window.__googleDriveConfig = { brokerUrl: config.brokerUrl };
          return true;
        },
        async create() {
          window.__googleDriveCreateCalls += 1;
          if (window.__googleDriveCreateFailure) {
            throw new storage.BundleStorageError(
              window.__googleDriveCreateFailure,
              'partial-create',
              {
                canRetry: window.__googleDriveCreateAmbiguous !== true,
                recovery: {
                  kind: 'incomplete-create',
                  adapterId: descriptor.adapterId,
                  operationId: 'google-drive-create-test',
                  expected: structuredClone(provider),
                  createdFiles: [],
                  failedFile: 'BOARD.md',
                  ambiguous: window.__googleDriveCreateAmbiguous === true,
                },
              },
            );
          }
          window.__googleDriveMissing = false;
          return { created: storage.BUNDLE_FILES, preserved: [] };
        },
        async discover() { return [{ id: 'appDataFolder', name: 'Google Drive app data' }]; },
        async open() {
          if (window.__googleDriveMissing) {
            throw new storage.MissingBundleFileError('BOARD.md');
          }
          return structuredClone(provider);
        },
        async read() { return structuredClone(provider); },
        validate(bundle) { return model.validateBundleSources(
          bundle.boardSource, bundle.configSource, bundle.historySource,
        ); },
        async stageSave(request) {
          const plan = model.planBundleSave({
            ...request,
            recovery: null,
            current: request.base,
            at: '2026-04-03T12:00:00.000Z',
          });
          review = {
            operationId: 'google-drive-test',
            base: request.base,
            current: structuredClone(provider),
            next: plan.bundle,
            events: plan.events,
            changedFiles: plan.changedFiles,
            eventTimestamp: '2026-04-03T12:00:00.000Z',
          };
          window.__googleDriveReviewActive = true;
          return review;
        },
        async saveReviewed(operationId) {
          window.__googleDriveReplacementCalls += 1;
          if (!review || review.operationId !== operationId) {
            throw new storage.BundleStorageError(
              'The reviewed save is no longer available.',
              'review-expired',
            );
          }
          const error = new storage.BundleStorageError(
            'Google Drive replacement was blocked because no conditional app-data write is available.',
            'unsafe-provider-write',
            { canRetry: false },
          );
          error.notCommitted = true;
          throw error;
        },
        discardStagedSave() {
          review = null;
          window.__googleDriveReviewActive = false;
        },
        async reload() { return structuredClone(provider); },
        async disconnect() {
          window.__googleDriveDisconnected = true;
          window.__googleDriveDisconnectedAdapters.push(adapterNumber);
          if (window.__googleDriveDisconnectFailure) {
            throw new Error('Broker revocation could not be confirmed.');
          }
        },
        async export() {
          return {
            fileName: 'google-drive-export.zip',
            mimeType: 'application/zip',
            bytes: new Uint8Array([1, 2, 3]),
          };
        },
      };
    };
  }, { initial });
}

function importFiles(bundle, {
  board = bundle.boardSource,
  config = bundle.configSource,
  history = bundle.historySource,
} = {}) {
  return [
    { name: 'BOARD.md', mimeType: 'text/markdown', buffer: Buffer.from(board) },
    { name: 'KANBAN-CONFIG.md', mimeType: 'text/markdown', buffer: Buffer.from(config) },
    { name: 'KANBAN-HISTORY.md', mimeType: 'text/markdown', buffer: Buffer.from(history) },
  ];
}

function readStoredZip(bytes) {
  const files = new Map();
  let offset = 0;
  while (bytes.readUInt32LE(offset) === 0x04034b50) {
    const method = bytes.readUInt16LE(offset + 8);
    const size = bytes.readUInt32LE(offset + 18);
    const nameLength = bytes.readUInt16LE(offset + 26);
    const extraLength = bytes.readUInt16LE(offset + 28);
    const name = bytes.toString('utf8', offset + 30, offset + 30 + nameLength);
    const dataStart = offset + 30 + nameLength + extraLength;
    const data = bytes.subarray(dataStart, dataStart + size);
    expect(method).toBe(0);
    expect(zipCrc32(data)).toBe(bytes.readUInt32LE(offset + 14));
    files.set(name, data.toString('utf8'));
    offset = dataStart + size;
  }
  expect(bytes.readUInt32LE(offset)).toBe(0x02014b50);
  return files;
}

async function confirmReviewed(page) {
  await expect(page.locator('#saveReviewDialog')).toBeVisible();
  if (await page.locator('#replaceReviewedButton').isEnabled()) await page.locator('#replaceReviewedButton').click();
  else await expect(page.locator('#saveState')).toHaveAttribute('data-state', 'error');
}

function zipCrc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 1) !== 0
        ? (crc >>> 1) ^ 0xedb88320
        : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

test('starts an editable standalone draft immediately without prompting or writing', async ({ page }) => {
  await installDraftFolder(page);
  await page.goto('/?standalone=1#board');
  await expect(page.locator('#addCardButton')).toHaveText('New ticket');
  await page.locator('#addCardButton').click();
  await expect(page.locator('#draftBoardTitle')).toHaveText('Untitled project');
  await expect(page.locator('#saveStatePhrase')).toHaveText('Only in this browser');
  await expect(page.locator('#draftSaveShortcut')).toHaveText('Choose where to save');
  await expect(page.locator('#draftHint')).toBeHidden();
  await expect(page.locator('.kanban-column')).toHaveCount(5);
  await expect(page.locator('.kanban-column').first()).toContainText('Inbox');
  await expect(page.locator('.kanban-column').last()).toContainText('Done');
  await expect(page.locator('#quickAddComposer')).toBeVisible();
  await expect(page.locator('#quickAddComposer textarea')).toBeFocused();
  expect(await page.evaluate(() => ({ pickers: window.__draftPickerCalls, writes: window.__draftWrites })))
    .toEqual({ pickers: 0, writes: [] });

  await quickAdd(page, 'Draft ticket');
  await expect(page.locator('[data-card-id="AO-001"] .card-entity')).toHaveText('General');
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Draft ticket');
  await waitForSaved(page);
  await expect(page.locator('#saveStateLabel')).toHaveText('Only in this browser');
  expect(await page.evaluate(() => ({ pickers: window.__draftPickerCalls, writes: window.__draftWrites })))
    .toEqual({ pickers: 0, writes: [] });
  expect(await page.evaluate(() => window.LedgerBoardSession.updateSafety().status)).toBe('clean');
});

test('explains dedicated folder access, then saves and reads back the complete draft', async ({ page }) => {
  await installDraftFolder(page);
  await page.goto('/?standalone=1#board');
  await page.locator('#addCardButton').click();
  await quickAdd(page, 'Saved to an explicit folder');
  await chooseDraftFolder(page);
  await expect(page.locator('#projectPlaceDialog')).toBeVisible();
  await expect(page.locator('#projectPlaceComputer')).toContainText('In a folder you pick');
  await expect(page.locator('#projectPlaceSummary')).toContainText('One folder holds');
  expect(await page.evaluate(() => ({ pickers: window.__draftPickerCalls, writes: window.__draftWrites })))
    .toEqual({ pickers: 0, writes: [] });

  await page.locator('#projectPlaceComputer').click();
  await expect(page.locator('#projectPlaceDialog')).toBeHidden();
  await expect(page.locator('#draftBoardHeading')).toBeHidden();
  await expect(page.locator('#statusMessage')).toContainText('Saved in the folder draft-folder');
  await expect(page.locator('#connectButton')).toHaveText('Open a project');
  await expect(page.locator('#connectButton')).toHaveAttribute('title', 'draft-folder');
  const files = await draftFiles(page);
  expect(Object.keys(files)).toEqual(['BOARD.md', 'KANBAN-CONFIG.md', 'KANBAN-HISTORY.md']);
  expect(files['BOARD.md']).toContain('Saved to an explicit folder');
  expect(files['KANBAN-HISTORY.md']).toContain('"event":"created"');
  expect(model.parseConfig(files['KANBAN-CONFIG.md']).workspace.boardTitle).toBe('Untitled project');
  expect(model.validateBundleSources(files['BOARD.md'], files['KANBAN-CONFIG.md'], files['KANBAN-HISTORY.md']).cardCount).toBe(1);
  expect(await page.evaluate(() => window.__draftWrites))
    .toEqual(['BOARD.md', 'KANBAN-CONFIG.md', 'KANBAN-HISTORY.md']);
  expect(await page.evaluate(() => window.__draftWriteModes)).toEqual(['exclusive', 'exclusive', 'exclusive']);
  expect(await page.evaluate(() => window.LedgerBoardSession.updateSafety().status)).toBe('clean');
  await page.reload();
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Saved to an explicit folder');
});

test('saves typed and pasted ticket text in a real folder and reopens it unchanged', async ({ page }) => {
  await installDraftFolder(page);
  await page.goto('/?standalone=1#board');
  await page.locator('#addCardButton').click();
  await quickAdd(page, 'Text round trip');
  await openCardDialog(page, 'AO-001');
  const title = page.locator('#cardTitle');
  const details = page.locator('#cardDescription');
  await title.fill('  Text\u2028round\u2029trip  ');
  await title.blur();
  await expect(title).toHaveValue('  Text round trip');
  await details.fill('Start\n  - child\n\t- tabbed\n---\n```js\nconst a = 1;\n```\n\\---\n\\```\n<!-- empty -->\n## Next\n- [ ] AO-009 — Fake · P2 · area:general\n- **Assignee:** someone\n😀 אבג');
  await details.blur();
  const expected = 'Start\n  - child\n    - tabbed\n---\n```js\nconst a = 1;\n```\n\\---\n\\```\n<!-- empty -->\n## Next\n- [ ] AO-009 — Fake · P2 · area:general\n- **Assignee:** someone\n😀 אבג';
  await expect(details).toHaveValue(expected);
  await page.locator('#cardPanelClose').click();
  await waitForSaved(page);
  await chooseDraftFolder(page);
  await page.locator('#projectPlaceComputer').click();
  await expect(page.locator('#projectPlaceDialog')).toBeHidden();
  const first = await draftFiles(page);
  expect(model.validateBundleSources(first['BOARD.md'], first['KANBAN-CONFIG.md'], first['KANBAN-HISTORY.md']).cardCount).toBe(1);
  expect(model.findCard(model.parseBoard(first['BOARD.md']), 'AO-001').card.detailValues.description).toBe(expected);

  await page.reload();
  await expect(page.locator('[data-card-id="AO-001"]')).toBeVisible();
  await openCardDialog(page, 'AO-001');
  await expect(title).toHaveValue('  Text round trip');
  await expect(details).toHaveValue(expected);
  await page.locator('#cardPanelClose').click();
  await expect.poll(() => draftFiles(page)).toEqual(first);
});

test('refuses any existing board file without overwriting and keeps the draft exportable', async ({ page }) => {
  await installDraftFolder(page, { 'KANBAN-CONFIG.md': 'existing configuration' });
  await page.goto('/?standalone=1#board');
  await page.locator('#addCardButton').click();
  await quickAdd(page, 'Kept after a folder conflict');
  await chooseDraftFolder(page);
  await page.locator('#projectPlaceComputer').click();
  await expect(page.locator('#projectPlaceMessage')).toContainText('KANBAN-CONFIG.md already exists');
  await expect(page.locator('#projectPlaceDialog')).toBeVisible();
  await expect(page.locator('#saveStatePhrase')).toHaveText('Only in this browser');
  expect(await page.evaluate(() => ({ writes: window.__draftWrites, creates: window.__draftCreates })))
    .toEqual({ writes: [], creates: [] });
  expect(await draftFiles(page)).toEqual({ 'KANBAN-CONFIG.md': 'existing configuration' });
  await page.locator('#projectPlaceClose').click();
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Kept after a folder conflict');
  const downloadPromise = page.waitForEvent('download');
  await boardAction(page, '#exportBundleButton');
  const archive = readStoredZip(await readFile(await (await downloadPromise).path()));
  expect(archive.get('BOARD.md')).toContain('Kept after a folder conflict');
});

for (const race of ['content', 'writer', 'identity', 'stamp']) {
  test(`does not overwrite a draft file after the ${race} race`, async ({ page }) => {
    await installDraftFolder(page);
    await page.goto('/?standalone=1#board');
    await page.locator('#addCardButton').click();
    await quickAdd(page, 'Draft kept after a file race');
    await waitForSaved(page);
    const external = draftBoardWithTicket('External board edit');
    await page.evaluate(({ race, external }) => {
      if (race === 'writer') window.__draftWriterRace = external;
      else window.__draftRace = { kind: race, source: external };
    }, { race, external });
    await chooseDraftFolder(page);
    await page.locator('#projectPlaceComputer').click();
    await expect.poll(() => page.evaluate(() => window.__draftRaceInjected)).toBe(true);
    await expect(page.locator('#projectPlaceMessage')).toHaveText('The project could not be saved in that folder. Some files are already there, and your project is still here.');
    await expect(page.locator('#projectPlaceDialog')).toBeVisible();
    await expect(page.locator('#draftBoardHeading')).toBeVisible();
    expect(await page.evaluate(() => [...window.__draftWritten])).toEqual([]);
    const files = await draftFiles(page);
    if (race === 'identity' || race === 'stamp') expect(files['BOARD.md']).toBe('');
    else expect(files['BOARD.md']).toBe(external);
    await page.locator('#projectPlaceClose').click();
    const downloadPromise = page.waitForEvent('download');
    await boardAction(page, '#exportBundleButton');
    const archive = readStoredZip(await readFile(await (await downloadPromise).path()));
    expect(archive.get('BOARD.md')).toContain('Draft kept after a file race');
    expect(archive.get('BOARD.md')).not.toContain('External board edit');
    expect(model.validateBundleSources(archive.get('BOARD.md'), archive.get('KANBAN-CONFIG.md'), archive.get('KANBAN-HISTORY.md')).cardCount).toBe(1);
  });
}

test('does not adopt a changed bundle on the second folder read', async ({ page }) => {
  await installDraftFolder(page);
  await page.goto('/?standalone=1#board');
  await page.locator('#addCardButton').click();
  await quickAdd(page, 'Original draft title');
  await waitForSaved(page);
  await page.evaluate(() => {
    window.__draftSecondReadTitle = 'External title after verification';
    window.__draftDirectLoads = 0;
    window.addEventListener('message', (event) => {
      if (event.data?.type === 'load' && event.data.bundle?.storageMode === 'direct') window.__draftDirectLoads += 1;
    });
  });
  await chooseDraftFolder(page);
  await page.locator('#projectPlaceComputer').click();
  await expect.poll(() => page.evaluate(() => window.__draftSecondReadSource)).toBeTruthy();
  await expect(page.locator('#projectPlaceMessage')).toHaveText('The project could not be saved in that folder. Some files are already there, and your project is still here.');
  await expect(page.locator('#projectPlaceDialog')).toBeVisible();
  await expect(page.locator('#draftBoardHeading')).toBeVisible();
  await expect(page.locator('#saveStatePhrase')).toHaveText('Only in this browser');
  await expect(page.locator('#connectButton')).toHaveText('Open a project');
  await expect(page.locator('#toastRegion')).not.toContainText('Draft saved to the selected folder');
  expect(await page.evaluate(() => window.__draftDirectLoads)).toBe(0);
  expect(await page.evaluate(() => window.__draftBoardReads)).toBe(2);
  const files = await draftFiles(page);
  expect(files['BOARD.md']).toContain('External title after verification');
  expect(model.validateBundleSources(files['BOARD.md'], files['KANBAN-CONFIG.md'], files['KANBAN-HISTORY.md']).cardCount).toBe(1);
  await page.locator('#projectPlaceClose').click();
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Original draft title');
  const downloadPromise = page.waitForEvent('download');
  await boardAction(page, '#exportBundleButton');
  const archive = readStoredZip(await readFile(await (await downloadPromise).path()));
  expect(archive.get('BOARD.md')).toContain('Original draft title');
  expect(archive.get('BOARD.md')).not.toContain('External title after verification');
});

for (const failure of ['AbortError', 'NotAllowedError', 'partial', 'readback', 'postreadback']) {
  test(`keeps a draft recoverable after ${failure} while saving to a folder`, async ({ page }) => {
    await installDraftFolder(page);
    await page.goto('/?standalone=1#board');
    await page.locator('#addCardButton').click();
    await quickAdd(page, `Kept after ${failure}`);
    await chooseDraftFolder(page);
    await page.evaluate((failure) => {
      if (failure === 'partial') window.__draftFailure = 'KANBAN-CONFIG.md';
      else if (failure === 'readback') window.__draftReadbackFailure = 'KANBAN-HISTORY.md';
      else if (failure === 'postreadback') window.__draftPostReadbackFailure = true;
      else window.__draftPickerError = failure;
    }, failure);
    await page.locator('#projectPlaceComputer').click();
    await expect(page.locator('#projectPlaceMessage')).toContainText(
      failure === 'AbortError' ? 'not saved' : failure === 'NotAllowedError' ? 'not granted' : 'could not be saved',
    );
    if (failure === 'partial') {
      await expect(page.locator('#projectPlaceMessage')).toHaveText('The project could not be saved in that folder. Some files are already there, and your project is still here.');
      expect(await page.evaluate(() => [...window.__draftWritten])).toEqual(['BOARD.md']);
    } else if (failure === 'readback' || failure === 'postreadback') {
      await expect(page.locator('#projectPlaceMessage')).toHaveText('The project could not be saved in that folder. Some files are already there, and your project is still here.');
      expect(await page.evaluate(() => [...window.__draftWritten])).toEqual(['BOARD.md', 'KANBAN-CONFIG.md', 'KANBAN-HISTORY.md']);
    }
    await expect(page.locator('#projectPlaceDialog')).toBeVisible();
    await expect(page.locator('#saveStatePhrase')).toHaveText('Only in this browser');
    await page.locator('#projectPlaceClose').click();
    await expect(page.locator('[data-card-id="AO-001"]')).toContainText(`Kept after ${failure}`);
    const downloadPromise = page.waitForEvent('download');
    await boardAction(page, '#exportBundleButton');
    const archive = readStoredZip(await readFile(await (await downloadPromise).path()));
    expect(archive.get('BOARD.md')).toContain(`Kept after ${failure}`);
    expect(await page.evaluate(() => window.LedgerBoardSession.updateSafety().status)).toBe('clean');
  });
}

test('exports a complete draft ZIP in browsers without a folder API', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'showDirectoryPicker', { configurable: true, value: undefined });
  });
  await page.goto('/?standalone=1#board');
  await page.locator('#addCardButton').click();
  await expect(page.locator('#draftSaveShortcut')).toHaveText('Choose where to save');
  await chooseDraftFolder(page);
  await expect(page.locator('#projectPlaceComputer')).toContainText('Download a copy');
  await page.locator('#projectPlaceClose').click();
  await quickAdd(page, 'Exported without folder access');
  const iconPath = 'diagrams/packs/azure-icons-key-vault.ledgerpack.json';
  const iconArt = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><path d="M0 0h8v8H0z"/></svg>';
  const icon = shapePackFixture('azure-icons', { iconSet: { provider: 'azure', fragment: true },
    shapes: [{ id: 'key-vault', name: 'Key Vault', category: 'items', size: [112, 104], geometry: [{ svg: iconArt }] }] });
  await page.evaluate(async ({ path, source }) => {
    const store = window.LedgerBoardProjectStorage.createStore(window.indexedDB);
    await store.write((await store.active()).id, path, source);
  }, { path: iconPath, source: JSON.stringify(icon) });
  const downloadPromise = page.waitForEvent('download');
  await boardAction(page, '#exportBundleButton');
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe('ledgerboard-board.zip');
  const files = readStoredZip(await readFile(await download.path()));
  expect([...files.keys()]).toEqual(['BOARD.md', 'KANBAN-CONFIG.md', 'KANBAN-HISTORY.md', iconPath]);
  expect(files.get('BOARD.md')).toContain('Exported without folder access');
  expect(files.get('KANBAN-HISTORY.md')).toContain('"event":"created"');
  expect(JSON.parse(files.get(iconPath)).shapes[0].geometry[0].svg).toBe(iconArt);
  expect(model.validateBundleSources(files.get('BOARD.md'), files.get('KANBAN-CONFIG.md'), files.get('KANBAN-HISTORY.md')).cardCount).toBe(1);
  await expect(page.locator('#saveStatePhrase')).toHaveText('Only in this browser');
  expect(await page.evaluate(() => window.LedgerBoardSession.updateSafety().status)).toBe('clean');
});

test('exports pending panel text in a draft ZIP without an extra save', async ({ page }) => {
  await page.goto('/?standalone=1#board');
  await page.locator('#addCardButton').click();
  await quickAdd(page, 'Exported panel ticket');
  await waitForSaved(page);
  await openCardDialog(page, 'AO-001');
  await page.locator('#cardTitle').fill('Exported pending title');
  await page.locator('#cardDescription').fill('Exported pending details');
  const downloadPromise = page.waitForEvent('download');
  await boardAction(page, '#exportBundleButton');
  const files = readStoredZip(await readFile(await (await downloadPromise).path()));
  expect(files.get('BOARD.md')).toContain('AO-001 — Exported pending title');
  expect(files.get('BOARD.md')).toContain('**Description:** Exported pending details');
  expect(files.get('KANBAN-HISTORY.md')).toContain('Exported pending title');
  await expect(page.locator('#saveReviewDialog')).toBeHidden();
  await expect(page.locator('#cardDialog')).toBeVisible();
});

test('a new draft confirms before replacing work and an old reconnect cannot replace it', async ({ page }) => {
  await installStandaloneOpfs(page, createBundle(model));
  await page.goto('/?standalone=1#board');
  await chooseBoardFolder(page);
  await expect(page.locator('#directoryPermissionNote')).toContainText('remembered-board');
  await page.addInitScript(() => {
    const getFileHandle = window.FileSystemDirectoryHandle.prototype.getFileHandle;
    window.__draftReconnectGated = false;
    window.FileSystemDirectoryHandle.prototype.getFileHandle = async function (name, ...args) {
      if (!window.__draftReconnectGated && this.name === 'remembered-board' && name === 'BOARD.md') {
        window.__draftReconnectGated = true;
        await new Promise((resolve) => { window.__releaseDraftReconnect = resolve; });
      }
      return getFileHandle.call(this, name, ...args);
    };
  });
  await page.reload();
  await expect.poll(() => page.evaluate(() => typeof window.__releaseDraftReconnect)).toBe('function');
  await page.locator('#addCardButton').click();
  await expect(page.locator('#saveStatePhrase')).toHaveText('Only in this browser');
  await page.evaluate(() => new Promise((resolve) => {
    window.addEventListener('message', function onState(event) {
      if (event.data?.type === 'directoryState') {
        window.removeEventListener('message', onState);
        resolve();
      }
    });
    window.__releaseDraftReconnect();
  }));
  await expect(page.locator('#saveStatePhrase')).toHaveText('Only in this browser');
  await expect(page.locator('.kanban-card')).toHaveCount(0);
  await boardAction(page, '#newBoardButton');
  await expect(page.locator('#freshBoardDialog')).toBeHidden();
  await quickAdd(page, 'Keep this draft');
  await waitForSaved(page);
  await boardAction(page, '#newBoardButton');
  await expect(page.locator('#freshBoardDialog')).toBeHidden();
  await expect(page.locator('.kanban-card')).toHaveCount(0);
  await expect(page.locator('#saveStatePhrase')).toHaveText('Only in this browser');
  expect(await page.evaluate(() => window.__standalonePickerCalls)).toBe(0);
  expect(await page.evaluate(async () => {
    const store = window.LedgerBoardProjectStorage.createStore(window.indexedDB);
    const projects = await store.list();
    return (await Promise.all(projects.map((project) => store.read(project.id, 'BOARD.md')))).some((source) => source?.includes('Keep this draft'));
  })).toBe(true);
  expect(await page.evaluate(() => window.__standalonePickerCalls)).toBe(0);
});

test('a new draft confirms before discarding unsaved work from an existing folder', async ({ page }) => {
  await installStandaloneFolder(page, createBundle(model));
  await page.goto('/?standalone=1#board');
  await chooseBoardFolder(page);
  await expect(page.locator('[data-card-id="AO-001"]')).toBeVisible();
  await holdOrdinaryAutosave(page);
  await openCardDialog(page, 'AO-001');
  await page.locator('#cardTitle').fill('Unsaved folder edit');
  await page.locator('#cardPanelClose').click();
  await expect(page.locator('#unsavedIndicator')).toBeVisible();
  await boardAction(page, '#newBoardButton');
  await expect(page.locator('#freshBoardDialog')).toBeVisible();
  await expect(page.locator('#freshBoardCopy')).toContainText('Save any unsaved changes first');
  await page.locator('#continueDraftButton').click();
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Unsaved folder edit');
  await boardAction(page, '#newBoardButton');
  await page.locator('#startFreshBoardButton').click();
  await expect(page.locator('#saveStatePhrase')).toHaveText('Only in this browser');
  await expect(page.locator('.kanban-card')).toHaveCount(0);
  expect(await page.evaluate(() => window.__standaloneSources['BOARD.md'])).not.toContain('Unsaved folder edit');
});

test('clears ticket filters only when a fresh draft actually starts', async ({ page }) => {
  await installDraftFolder(page);
  await page.goto('/?standalone=1#board');
  await page.locator('#addCardButton').click();
  const filters = () => page.evaluate(() => ({
    search: document.querySelector('#searchInput').value,
    area: document.querySelector('#areaFilter').value,
    assignee: document.querySelector('#assigneeFilter').value,
    priority: document.querySelector('#priorityFilter').value,
  }));
  const setFilters = async () => {
    await page.locator('#searchInput').fill('Keep');
    await selectFilter(page, '#areaFilter', 'general');
    await selectFilter(page, '#assigneeFilter', '__unassigned__');
    await selectFilter(page, '#priorityFilter', 'P1');
  };
  await setFilters();
  await boardAction(page, '#newBoardButton');
  await expect(page.locator('#freshBoardDialog')).toBeHidden();
  expect(await filters()).toEqual({ search: 'Keep', area: 'general', assignee: '__unassigned__', priority: 'P1' });
  await quickAdd(page, 'Keep existing draft');
  await waitForSaved(page);
  await setFilters();
  await boardAction(page, '#newBoardButton');
  await expect(page.locator('#freshBoardDialog')).toBeHidden();
  await expect(page.locator('.kanban-card')).toHaveCount(0);
  expect(await filters()).toEqual({ search: '', area: '', assignee: '', priority: '' });
  await expect(page.locator('#draftHint')).toBeHidden();
  await expect(page.locator('#quickAddComposer')).toBeVisible();
  await expect(page.locator('#quickAddComposer textarea')).toBeFocused();
  await quickAdd(page, 'Future ticket');
  await expect(page.locator('[data-card-id="AO-001"]')).toBeVisible();
  await expect(page.locator('[data-card-id="AO-001"]')).not.toHaveClass(/is-filtered-out/);
});

test('an old Google Drive reconnect cannot replace a new draft', async ({ page }) => {
    await installGoogleDriveProvider(page, createBundle(model));
    await page.goto('/?standalone=1#board');
    await boardAction(page, '#connectGoogleDriveMenuButton');
    await page.locator('#submitGoogleDriveButton').click();
    await expect(page.locator('#connectButton')).toHaveText('Reconnect Google Drive');
    await page.evaluate(() => {
      window.__providerReconnectGate = new Promise((resolve) => { window.__releaseProviderReconnect = resolve; });
    });
    await boardAction(page, '#connectButton');
    await page.locator('#submitGoogleDriveButton').click();
    await expect.poll(() => page.evaluate(() => window.__providerReconnectStarted)).toBe(true);
    await boardAction(page, '#newBoardButton');
    await expect(page.locator('#draftBoardHeading')).toBeVisible();
    await expect(page.locator('#saveStatePhrase')).toHaveText('Only in this browser');
    await page.evaluate(() => new Promise((resolve) => {
      window.__releaseProviderReconnect();
      window.requestAnimationFrame(resolve);
    }));
    await expect.poll(() => page.evaluate(() => window.__providerReconnectFinished)).toBe(true);
    await expect(page.locator('#connectButton')).toHaveText('Open a project');
    await expect(page.locator('#connectionLabel')).toHaveText('');
    await expect(page.locator('#saveStateLabel')).toHaveText('Only in this browser');
    await quickAdd(page, 'Kept after a stale provider reconnect');
    await waitForSaved(page);
    await expect(page.locator('#saveStateLabel')).toHaveText('Only in this browser');
    const downloadPromise = page.waitForEvent('download');
    await boardAction(page, '#exportBundleButton');
    const archive = readStoredZip(await readFile(await (await downloadPromise).path()));
    expect(archive.get('BOARD.md')).toContain('Kept after a stale provider reconnect');
});

test('a draft starts even when revoking the previous Google Drive session fails', async ({ page }) => {
  await installGoogleDriveProvider(page, createBundle(model));
  await page.goto('/?standalone=1#board');
  await boardAction(page, '#connectGoogleDriveMenuButton');
  await page.locator('#submitGoogleDriveButton').click();
  await expect(page.locator('#connectButton')).toHaveText('Reconnect Google Drive');
  await page.evaluate(() => { window.__googleDriveDisconnectFailure = true; });
  await boardAction(page, '#newBoardButton');
  await expect(page.locator('#draftBoardHeading')).toBeVisible();
  await expect(page.locator('#saveStatePhrase')).toHaveText('Only in this browser');
  await expect(page.locator('#toastRegion')).toContainText('revocation could not be confirmed');
  await quickAdd(page, 'Kept after a provider revocation failure');
  await waitForSaved(page);
  await expect(page.locator('#saveStateLabel')).toHaveText('Only in this browser');
  const downloadPromise = page.waitForEvent('download');
  await boardAction(page, '#exportBundleButton');
  const archive = readStoredZip(await readFile(await (await downloadPromise).path()));
  expect(archive.get('BOARD.md')).toContain('Kept after a provider revocation failure');
});

test('draft actions and empty-board guidance stay accessible on a narrow viewport', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installDraftFolder(page);
  await page.goto('/?standalone=1#board');
  await page.locator('#addCardButton').click();
  await expect(page.locator('.kanban-column.is-mobile-active')).toHaveAttribute('data-column', 'inbox');
  await expect(page.locator('#draftHint')).toBeHidden();
  await expect(page.locator('#quickAddComposer')).toBeVisible();
  await expect(page.locator('#quickAddComposer textarea')).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.locator('#quickAddComposer').getByRole('button', { name: 'Cancel' }).click();
  await expect(page.locator('#addCardButton')).toBeFocused();
  await expect(page.locator('#draftHint')).toBeHidden();
  await boardAction(page, '#projectRenameButton');
  await expect(page.locator('#projectRenameName')).toBeFocused();
  await page.locator('#projectRenameName').fill('Mobile project');
  await page.locator('#projectRenameForm').getByRole('button', { name: 'Rename' }).click();
  await expect(page.locator('#projectName')).toHaveText('Mobile project');
  await chooseDraftFolder(page);
  await expect(page.locator('#projectPlaceComputer')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('a draft folder save preserves already autosaved history and pending edits', async ({ page }) => {
  await installDraftFolder(page);
  await page.goto('/?standalone=1#board');
  await page.locator('#addCardButton').click();
  await quickAdd(page, 'Already autosaved');
  await waitForSaved(page);
  await holdOrdinaryAutosave(page);
  await quickAdd(page, 'Pending when folder was chosen');
  await chooseDraftFolder(page);
  await page.locator('#projectPlaceComputer').click();
  await expect(page.locator('#projectPlaceDialog')).toBeHidden();
  const files = await draftFiles(page);
  const history = model.parseHistory(files['KANBAN-HISTORY.md']).events;
  expect(history.map(({ card, event }) => [card, event])).toEqual([
    ['AO-001', 'created'],
    ['AO-002', 'created'],
  ]);
  expect(model.validateBundleSources(files['BOARD.md'], files['KANBAN-CONFIG.md'], files['KANBAN-HISTORY.md']).cardCount).toBe(2);
});

test('uses Microsoft download URLs without bearer headers in a browser', async ({ page }) => {
  await page.goto('/?standalone=1#board');
  const result = await page.evaluate(async () => {
    const names = [...window.LedgerBoardOneDrive.FILE_NAMES];
    const sources = {
      'BOARD.md': '# Browser download',
      'KANBAN-CONFIG.md': '# Browser config',
      'KANBAN-HISTORY.md': '# Browser history',
    };
    const requests = [];
    const graph = window.LedgerBoardOneDrive.createGraphTransport({
      storage: window.LedgerBoardStorage,
      auth: { accessToken: async () => 'private-browser-token' },
      retryAttempts: 1,
      fetchImpl: async (url, options = {}) => {
        const requestUrl = String(url);
        requests.push({
          url: requestUrl,
          authorization: options.headers?.Authorization,
          ifMatch: options.headers?.['If-Match'],
          redirect: options.redirect,
        });
        if (requestUrl.includes('/children')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              value: names.map((name) => ({
                id: `${name}-id`,
                name,
                eTag: `${name}-etag`,
                '@microsoft.graph.downloadUrl':
                  `https://tenant.files.1drv.com/LedgerBoard/${encodeURIComponent(name)}`,
              })),
            }),
          };
        }
        const name = names.find((candidate) =>
          requestUrl.endsWith(encodeURIComponent(candidate)));
        return {
          ok: true,
          status: 200,
          text: async () => sources[name],
        };
      },
    });
    const bundle = await graph.read();
    return { requests, bundle };
  });

  expect(result.bundle.boardSource).toBe('# Browser download');
  expect(result.requests.filter(({ url }) => url.includes('/children'))).toHaveLength(2);
  const downloads = result.requests.filter(({ url }) => isOneDriveDownloadUrl(url));
  expect(downloads).toHaveLength(3);
  expect(isOneDriveDownloadUrl(
    'https://evil.example/.files.1drv.com/BOARD.md?source=tenant.files.1drv.com',
  )).toBe(false);
  expect(downloads.every(({ authorization, ifMatch, redirect }) =>
    authorization === undefined && ifMatch === undefined && redirect === 'manual')).toBe(true);
  expect(result.requests.every(({ url }) => !/\/items\/[^/]+\/content$/.test(url))).toBe(true);
});

test('opens, styles, edits, and saves a local Markdown bundle without companion assets', async ({ page }) => {
  const bundle = createBundle(model);
  const assetRequests = [];
  page.on('request', (request) => {
    if (request.resourceType() !== 'document') assetRequests.push(request.url());
  });
  await installStandaloneFolder(page, bundle);
  await page.goto('/?standalone=1#board');
  await expect(page.locator('#welcomePanel')).toBeHidden();
  await expect(page.locator('#boardOpenProjectButton')).toHaveText('Open a project');
  const presentation = await page.locator('#appShell').evaluate((element) => {
    const styles = getComputedStyle(element);
    return { background: styles.backgroundColor, color: styles.color };
  });
  expect(presentation.background).not.toBe(presentation.color);
  expect(assetRequests).toEqual([]);

  await chooseBoardFolder(page);
  await expect(page.locator('.kanban-column')).toHaveCount(5);
  await expect(page.locator('#connectButton')).toHaveText('Open a project');
  await expect(page.locator('#connectButton')).toHaveAttribute('title', 'offline-board');
  await expect(page.locator('#statusMessage')).toContainText('Saved in the folder offline-board');
  await expect(page.locator('#directoryPermissionNote')).toContainText('could not remember');
  await expect(page.locator('#browserNote')).toContainText('Folder persistence is unavailable');

  await openCardDialog(page, 'AO-001');
  await page.locator('#cardTitle').fill('Saved in the air-gapped board');
  await page.locator('#cardPanelClose').click();
  await waitForSaved(page);

  const saved = await page.evaluate(() => ({ ...window.__standaloneSources }));
  expect(saved['BOARD.md']).toContain('Saved in the air-gapped board');
  expect(saved['KANBAN-HISTORY.md']).toContain('"event":"updated"');
});

async function openStandaloneFolder(page, initial = createBundle(model)) {
  await installStandaloneFolder(page, initial);
  await page.addInitScript(() => {
    window.__externalChangeMessages = [];
    window.addEventListener('message', (event) => {
      if (event.data?.type === 'externalChange') window.__externalChangeMessages.push(event.data);
    });
  });
  await page.goto('/?standalone=1#board');
  await chooseBoardFolder(page);
  await expect(page.locator('.kanban-column')).toHaveCount(5);
  await expect(page.locator('#appShell')).toHaveAttribute('data-board-loaded', 'true');
}

function writeStandaloneFile(page, fileName, from, to) {
  return page.evaluate(({ fileName, from, to }) => {
    const current = window.__standaloneSources[fileName];
    if (!current.includes(from)) throw new Error(`The fixture ${fileName} does not contain ${from}.`);
    window.__standaloneSources[fileName] = current.replace(from, to);
  }, { fileName, from, to });
}

test('refreshes a browser-folder board after another program edits the Markdown', async ({ page }) => {
  await openStandaloneFolder(page);

  await writeStandaloneFile(page, 'BOARD.md', 'Define reporting signal', 'Reporting signal from a script');

  await expect(page.locator('[data-card-id="AO-002"]')).toContainText('Reporting signal from a script');
  await expect(page.locator('#statusMessage')).toContainText('BOARD.md changed outside LedgerBoard. The board was refreshed.');
  await expect(page.locator('#externalChangeNotice')).toBeHidden();
});

test('detects a same-size browser-folder edit even when file metadata is unchanged', async ({ page }) => {
  await openStandaloneFolder(page);
  await page.evaluate(() => {
    const directory = window.__standaloneDirectory;
    const getHandle = directory.getFileHandle;
    directory.getFileHandle = async (name) => {
      const handle = await getHandle(name);
      return {
        ...handle,
        getFile: async () => ({
          lastModified: 1234,
          size: window.__standaloneSources[name].length,
          text: async () => window.__standaloneSources[name],
        }),
      };
    };
  });
  await writeStandaloneFile(page, 'BOARD.md', 'Define reporting signal', 'Define reporting signaX');
  await expect(page.locator('[data-card-id="AO-002"]')).toContainText('Define reporting signaX');
});

test('does not report its own browser-folder save as an external change', async ({ page }) => {
  await openStandaloneFolder(page);
  await openCardDialog(page, 'AO-001');
  await page.locator('#cardTitle').fill('Saved from this tab');
  await page.locator('#cardPanelClose').click();
  await waitForSaved(page);

  // A later genuine edit anchors the assertion: once it is reported, any
  // report of the earlier own save would already have been delivered.
  await writeStandaloneFile(page, 'KANBAN-CONFIG.md', 'Northstar launch', 'Northstar programme');
  await expect(page.locator('[data-card-id="AO-001"] .card-entity')).toHaveText('Northstar programme');

  const reports = await page.evaluate(() => window.__externalChangeMessages);
  expect(reports.map((message) => message.fileNames)).toEqual([['KANBAN-CONFIG.md']]);
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Saved from this tab');
});

test('does not report its own verified partial browser-folder save as an external change', async ({ page }) => {
  const bundle = createBundle(model);
  await installStandaloneFolder(page, bundle, 'partial-watch', ['KANBAN-HISTORY.md']);
  await page.addInitScript(() => {
    window.__externalChangeMessages = [];
    window.addEventListener('message', (event) => {
      if (event.data?.type === 'externalChange') window.__externalChangeMessages.push(event.data);
    });
  });
  await page.goto('/?standalone=1#board');
  await chooseBoardFolder(page);
  await expect(page.locator('#appShell')).toHaveAttribute('data-board-loaded', 'true');
  await holdOrdinaryAutosave(page);
  await openCardDialog(page, 'AO-001');
  await page.locator('#cardTitle').fill('Own partial write');
  await page.locator('#cardPanelClose').click();
  await page.locator('#saveButton').click();
  await confirmReviewed(page);
  await expect(page.locator('#saveStateLabel')).toHaveText('Save incomplete');
  await page.locator('#keepLocalButton').click();
  await expect(page.locator('#saveReviewDialog')).toBeHidden();
  await page.evaluate(() => {
    window.__watchReadStart = window.__standaloneFileReads.length;
    window.dispatchEvent(new Event('focus'));
  });
  await expect.poll(() => page.evaluate(() => window.__standaloneFileReads.slice(window.__watchReadStart)
    .filter((name) => name === 'KANBAN-HISTORY.md').length)).toBeGreaterThan(0);
  await writeStandaloneFile(page, 'KANBAN-CONFIG.md', 'Northstar launch', 'Northstar programme');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect.poll(() => page.evaluate(() => window.__externalChangeMessages.flatMap((message) => message.fileNames))).toContain('KANBAN-CONFIG.md');
  expect(await page.evaluate(() => window.__externalChangeMessages.map((message) => message.fileNames))).toEqual([['KANBAN-CONFIG.md']]);
});

test('autosaves a browser-folder ticket move without reviewing or reporting it as external', async ({ page }) => {
  await openStandaloneFolder(page);
  await dragCardTo(page, 'AO-001', 'doing');
  await waitForSaved(page);

  const saved = await page.evaluate(() => ({ ...window.__standaloneSources }));
  expect(saved['BOARD.md']).toMatch(/## Doing[\s\S]*AO-004[\s\S]*AO-001[\s\S]*## Review/);
  expect(saved['KANBAN-HISTORY.md']).toContain('"card":"AO-001","event":"moved"');
  await expect(page.locator('#saveReviewDialog')).toBeHidden();

  await writeStandaloneFile(page, 'KANBAN-CONFIG.md', 'Northstar launch', 'Northstar programme');
  await expect(page.locator('[data-card-id="AO-001"] .card-entity')).toHaveText('Northstar programme');
  const reports = await page.evaluate(() => window.__externalChangeMessages);
  expect(reports.map((message) => message.fileNames)).toEqual([['KANBAN-CONFIG.md']]);
});

test('merges browser-folder edits when another program changes a different ticket', async ({ page }) => {
  await openStandaloneFolder(page);
  await openCardDialog(page, 'AO-001');
  await page.locator('#cardTitle').fill('Unsaved local title');
  await page.locator('#cardPanelClose').click();

  await writeStandaloneFile(page, 'BOARD.md', 'Define reporting signal', 'Reporting signal from a script');

  await waitForSaved(page);
  await expect(page.locator('#externalChangeNotice')).toBeHidden();
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Unsaved local title');
  const disk = await page.evaluate(() => window.__standaloneSources['BOARD.md']);
  expect(disk).toContain('Reporting signal from a script');
  expect(disk).toContain('Unsaved local title');
});

test('a waiting browser-folder title keeps mine and saves unrelated changes without overwriting theirs', async ({ page }) => {
  await openStandaloneFolder(page);
  await openCardDialog(page, 'AO-001');
  await page.locator('#cardTitle').fill('Mine here');
  await page.locator('#cardPanelClose').click();
  await writeStandaloneFile(page, 'BOARD.md', 'Confirm research themes', 'Theirs in the file');
  const dialog = page.locator('#projectConflictDialog');
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('here and in the file');
  await page.keyboard.press('Escape');
  await expect(page.locator('#saveStateAction')).toHaveText('Choose');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('#saveStateAction')).toHaveAttribute('data-short', 'Choose');
  expect(await page.locator('#saveStateAction').evaluate((button) => getComputedStyle(button, '::after').content)).toBe('"Choose"');
  await page.setViewportSize({ width: 1280, height: 900 });
  await quickAdd(page, 'Another local ticket');
  await expect.poll(() => page.evaluate(() => window.__standaloneSources['BOARD.md'])).toContain('Another local ticket');
  expect(await page.evaluate(() => window.__standaloneSources['BOARD.md'])).toContain('Theirs in the file');
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Mine here');
  await writeStandaloneFile(page, 'BOARD.md', 'Consolidate interview findings into three launch themes.', 'A later external description');
  await expect.poll(() => page.evaluate(() => window.__standaloneSources['BOARD.md'])).toContain('A later external description');
  await expect(page.locator('#saveStateAction')).toHaveText('Choose');
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Mine here');
  await expect(page.locator('#saveState')).toHaveAttribute('data-board-conflict', 'true');
  await expect(page.locator('#saveStateIcon use')).toHaveAttribute('href', '#board-folder');
  await expect(page.locator('#draftSaveShortcut')).toBeHidden();
  const frame = await page.locator('#saveState').boundingBox();
  const phrase = await page.locator('#saveStatePhrase').boundingBox();
  const action = await page.locator('#saveStateAction').boundingBox();
  if (phrase) {
    expect(Math.abs(phrase.y + phrase.height / 2 - action.y - action.height / 2)).toBeLessThan(3);
    expect(phrase.y).toBeGreaterThanOrEqual(frame.y);
  }
  await expect(page.locator('#saveStateAction')).toHaveAttribute('aria-label', 'Choose which change to keep');
  await page.locator('#saveStateAction').click();
  await page.locator('#projectConflictMine').click();
  await expect.poll(() => page.evaluate(() => window.__standaloneSources['BOARD.md'])).toContain('Mine here');
  expect(await page.evaluate(() => window.__standaloneSources['BOARD.md'])).toContain('A later external description');
});

for (const order of ['before', 'after']) {
  test(`a folder keeps an outside bundle when its watcher reports ${order} the field-only save review`, async ({ page }) => {
    await openStandaloneFolder(page);
    await page.evaluate(() => { window.__ordinaryTimeout = window.setTimeout; });
    await holdOrdinaryAutosave(page);
    await page.evaluate(() => {
      window.__folderHeld = [];
      window.__folderMessages = [];
      window.__holdFolderChanges = true;
      const dispatch = window.dispatchEvent.bind(window);
      window.dispatchEvent = (event) => {
        if (event.type === 'message' && ['externalChange', 'saveReview', 'saveResult'].includes(event.data?.type)) {
          window.__folderMessages.push(event.data);
          if (event.data.type === 'externalChange' && window.__holdFolderChanges) {
            window.__folderHeld.push(event);
            return true;
          }
        }
        return dispatch(event);
      };
      window.__releaseFolderChanges = () => {
        window.__holdFolderChanges = false;
        for (const event of window.__folderHeld.splice(0)) dispatch(event);
      };
    });
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardTitle').fill('My title');
    await page.locator('#cardPanelClose').click();
    await page.evaluate(() => {
      const model = window.LedgerBoardModel;
      const files = window.__standaloneSources;
      const board = model.parseBoard(files['BOARD.md']);
      model.findCard(board, 'AO-001').card.title = 'Their first title';
      model.findCard(board, 'AO-002').card.title = 'Their second title';
      board.columns[0].cards.reverse();
      const blocked = board.columns.find((column) => column.id === 'blocked');
      blocked.cards = blocked.cards.filter((card) => card.id !== 'AO-005');
      const added = model.createCard(board, { title: 'Their new ticket', area: 'northstar', columnId: 'inbox' });
      board.columns[0].cards.push(added);
      files['BOARD.md'] = model.serializeBoard(board);
      const config = model.parseConfig(files['KANBAN-CONFIG.md']);
      config.entities.find((entry) => entry.id === 'northstar').name = 'Outside label';
      files['KANBAN-CONFIG.md'] = model.serializeConfig(files['KANBAN-CONFIG.md'], config);
      files['KANBAN-HISTORY.md'] = model.appendHistory(files['KANBAN-HISTORY.md'], [{
        at: '2026-04-03T12:00:00.000Z', card: 'AO-005', event: 'deleted', from: 'blocked', title: 'Outside deletion',
      }]);
      window.dispatchEvent(new Event('focus'));
    });
    await expect.poll(() => page.evaluate(() => window.__folderHeld.length)).toBe(1);
    if (order === 'before') await page.evaluate(() => window.__releaseFolderChanges());
    await page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true })));
    await expect.poll(() => page.evaluate(() => window.__folderMessages.filter((message) => message.type === 'saveReview').length)).toBe(1);
    const dialog = page.locator('#projectConflictDialog');
    await expect(dialog).toBeVisible();
    const review = await page.evaluate(() => window.__folderMessages.find((message) => message.type === 'saveReview').review);
    expect(review.safeChanges).toBe(false);
    if (order === 'after') expect(review.conflicts.map((item) => item.id)).toEqual(['ticket:AO-001:title']);
    if (order === 'after') await page.evaluate(() => window.__releaseFolderChanges());
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-card-id="AO-002"]')).toContainText('Their second title');
    await expect(page.locator('[data-card-id="AO-007"]')).toContainText('Their new ticket');
    await expect(page.locator('[data-card-id="AO-005"]')).toHaveCount(0);
    await expect(page.locator('[data-card-id="AO-003"]')).toContainText('Outside label');
    await expect(page.locator('[data-card-id="AO-001"]')).toContainText('My title');
    await page.evaluate(() => { window.setTimeout = window.__ordinaryTimeout; });
    await openCardDialog(page, 'AO-004');
    await page.locator('#cardTitle').fill('My unrelated edit');
    await page.locator('#cardPanelClose').click();
    await expect.poll(() => page.evaluate(() => window.__standaloneSources['BOARD.md'])).toContain('My unrelated edit');
    const saved = await page.evaluate(() => ({ ...window.__standaloneSources }));
    expect(saved['BOARD.md']).toContain('Their first title');
    expect(saved['BOARD.md']).toContain('Their second title');
    expect(saved['BOARD.md']).toContain('Their new ticket');
    expect(saved['BOARD.md']).not.toContain('AO-005');
    expect(saved['KANBAN-CONFIG.md']).toContain('Outside label');
    expect(saved['KANBAN-HISTORY.md']).toContain('Outside deletion');
  });
}

test('a second contradiction keeps unfinished browser-folder typing and saves an unrelated ticket', async ({ page }) => {
  await openStandaloneFolder(page);
  await openCardDialog(page, 'AO-001');
  await page.locator('#cardTitle').fill('Mine first');
  await page.locator('#cardPanelClose').click();
  await writeStandaloneFile(page, 'BOARD.md', 'Confirm research themes', 'Theirs first');
  const dialog = page.locator('#projectConflictDialog');
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await openCardDialog(page, 'AO-001');
  await page.locator('#cardTitle').fill('Mine while typing');
  await writeStandaloneFile(page, 'BOARD.md', 'Theirs first', 'Theirs second');
  await expect(page.locator('#cardTitle')).toHaveValue('Mine while typing');
  await expect(page.locator('#saveStateAction')).toHaveText('Choose');
  await page.locator('#cardPanelClose').click();
  await expect.poll(() => page.evaluate(() => window.__standaloneSources['BOARD.md'])).toContain('Theirs second');
  await quickAdd(page, 'Another folder ticket');
  await expect.poll(() => page.evaluate(() => window.__standaloneSources['BOARD.md'])).toContain('Another folder ticket');
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Mine while typing');
  await page.locator('#saveStateAction').click();
  await expect(dialog).toContainText('Theirs second');
  await expect(dialog).toContainText('Mine while typing');
  await dialog.getByRole('button', { name: 'Mine', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__standaloneSources['BOARD.md'])).toContain('Mine while typing');
});

test('a folder field note ends when the panel closes and a saved edit is not a new contradiction', async ({ page }) => {
  await openStandaloneFolder(page);
  await page.evaluate(() => { window.__ordinaryTimeout = window.setTimeout; });
  await holdOrdinaryAutosave(page);
  await openCardDialog(page, 'AO-001');
  await page.locator('#cardTitle').fill('First local');
  await page.locator('#cardTitle').press('Tab');
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('First local');
  await page.locator('#cardTitle').focus();
  await writeStandaloneFile(page, 'BOARD.md', 'Define reporting signal', 'Their unrelated title');
  await expect(page.locator('[data-card-id="AO-002"]')).toContainText('Their unrelated title');
  await page.locator('#cardPanelClose').click();
  await page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true })));
  await expect.poll(async () => (await page.evaluate(() => window.__standaloneSources['BOARD.md'])).includes('First local')
    || await page.locator('#saveReviewDialog').isVisible()).toBe(true);
  if (await page.locator('#saveReviewDialog').isVisible()) await page.locator('#replaceReviewedButton').click();
  await expect.poll(() => page.evaluate(() => window.__standaloneSources['BOARD.md'])).toContain('First local');
  await page.evaluate(() => { window.setTimeout = window.__ordinaryTimeout; });
  await openCardDialog(page, 'AO-001');
  await page.locator('#cardTitle').fill('Second local');
  await page.locator('#cardPanelClose').click();
  await expect.poll(() => page.evaluate(() => window.__standaloneSources['BOARD.md'])).toContain('Second local');
  await expect(page.locator('#projectConflictDialog')).toBeHidden();
  expect(await page.evaluate(() => window.__standaloneSources['BOARD.md'])).toContain('Their unrelated title');
});

for (const field of ['title', 'description']) {
  test(`a folder ${field} note does not treat an earlier unsaved edit as an outside change`, async ({ page }) => {
    await openStandaloneFolder(page);
    await holdOrdinaryAutosave(page);
    await openCardDialog(page, 'AO-001');
    const input = page.locator(field === 'title' ? '#cardTitle' : '#cardDescription');
    await input.fill('My first edit');
    await input.press('Tab');
    await input.fill('My second edit');
    await writeStandaloneFile(page, 'BOARD.md', 'Define reporting signal', 'Their unrelated title');
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(page.locator('[data-card-id="AO-002"]')).toContainText('Their unrelated title');
    await page.locator('#cardPanelClose').click();
    await expect(page.locator('#projectConflictDialog')).toBeHidden();
    await page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true })));
    await expect(page.locator('#saveReviewDialog')).toBeVisible();
    await page.locator('#replaceReviewedButton').click();
    await expect.poll(() => page.evaluate(() => window.__standaloneSources['BOARD.md'])).toContain('My second edit');
    await expect(page.locator('#projectConflictDialog')).toBeHidden();
    expect(await page.evaluate(() => window.__standaloneSources['BOARD.md'])).toContain('Their unrelated title');
  });
}

test('a folder edit of a new ticket never asks about its absence from the file', async ({ page }) => {
  await openStandaloneFolder(page);
  await holdOrdinaryAutosave(page);
  await quickAdd(page, 'My new ticket');
  await openCardDialog(page, 'AO-007');
  await page.locator('#cardTitle').fill('My renamed ticket');
  await writeStandaloneFile(page, 'BOARD.md', 'Define reporting signal', 'Their unrelated title');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.locator('[data-card-id="AO-002"]')).toContainText('Their unrelated title');
  await page.locator('#cardPanelClose').click();
  await expect(page.locator('#projectConflictDialog')).toBeHidden();
  await page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true })));
  await expect(page.locator('#saveReviewDialog')).toBeVisible();
  await page.locator('#replaceReviewedButton').click();
  await expect.poll(() => page.evaluate(() => window.__standaloneSources['BOARD.md'])).toContain('My renamed ticket');
  await expect(page.locator('#projectConflictDialog')).toBeHidden();
});

test('a folder deletion while typing keeps the applied edit and asks before removing it', async ({ page }) => {
  await openStandaloneFolder(page);
  await holdOrdinaryAutosave(page);
  await openCardDialog(page, 'AO-001');
  await page.locator('#cardTitle').fill('My unsaved title');
  await page.evaluate(() => {
    const model = window.LedgerBoardModel;
    const files = window.__standaloneSources;
    const board = model.parseBoard(files['BOARD.md']);
    const found = model.findCard(board, 'AO-001');
    found.column.cards.splice(found.cardIndex, 1);
    files['BOARD.md'] = model.serializeBoard(board);
    window.dispatchEvent(new Event('focus'));
  });
  const dialog = page.locator('#projectConflictDialog');
  await expect(page.locator('#cardTitle')).toHaveValue('My unsaved title');
  await expect(page.locator('#cardTitle')).toBeFocused();
  await expect(page.locator('[data-card-id="AO-001"]')).toBeVisible();
  await page.locator('#cardPanelClose').click();
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('deleted');
  await dialog.getByRole('button', { name: 'Keep the ticket', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__standaloneSources['BOARD.md'])).toContain('My unsaved title');
});

test('a folder deletion before typing leaves the open ticket editable and asks for the edit', async ({ page }) => {
  await openStandaloneFolder(page);
  await holdOrdinaryAutosave(page);
  await openCardDialog(page, 'AO-001');
  await page.evaluate(() => {
    const model = window.LedgerBoardModel;
    const files = window.__standaloneSources;
    const board = model.parseBoard(files['BOARD.md']);
    const found = model.findCard(board, 'AO-001');
    found.column.cards.splice(found.cardIndex, 1);
    files['BOARD.md'] = model.serializeBoard(board);
    window.dispatchEvent(new Event('focus'));
  });
  await expect(page.locator('#cardExternalNotice')).toContainText('deleted outside LedgerBoard');
  await expect(page.locator('[data-card-id="AO-001"]')).toHaveCount(0);
  await expect(page.locator('#projectConflictDialog')).toBeHidden();
  await page.locator('#cardTitle').fill('My edit after deletion');
  await page.locator('#cardTitle').press('Tab');
  const dialog = page.locator('#projectConflictDialog');
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('deleted');
  await dialog.getByRole('button', { name: 'Keep the ticket', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__standaloneSources['BOARD.md'])).toContain('My edit after deletion');
});

for (const kind of ['new ticket', 'existing field']) {
  test(`a folder held save result keeps a newer edit to ${kind === 'new ticket' ? 'a new ticket' : 'an existing field'} without duplicating or asking`, async ({ page }) => {
    await openStandaloneFolder(page);
    await page.evaluate(() => { window.__ordinaryTimeout = window.setTimeout; });
    await holdOrdinaryAutosave(page);
    await page.evaluate(() => {
      const dispatch = window.dispatchEvent.bind(window);
      window.dispatchEvent = (event) => {
        if (event.type === 'message' && event.data?.type === 'saveResult' && !window.__heldFolderSave) {
          window.__heldFolderSave = event;
          return true;
        }
        return dispatch(event);
      };
      window.__releaseFolderSave = () => dispatch(window.__heldFolderSave);
    });
    if (kind === 'new ticket') await quickAdd(page, 'My new ticket');
    else {
      await openCardDialog(page, 'AO-001');
      await page.locator('#cardTitle').fill('My first title');
      await page.locator('#cardPanelClose').click();
    }
    await page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true })));
    await expect(page.locator('#saveReviewDialog')).toBeVisible();
    await page.locator('#replaceReviewedButton').click();
    await expect.poll(() => page.evaluate(() => Boolean(window.__heldFolderSave))).toBe(true);
    const id = kind === 'new ticket' ? 'AO-007' : 'AO-001';
    await openCardDialog(page, id);
    const field = page.locator(kind === 'new ticket' ? '#cardDescription' : '#cardTitle');
    await field.fill(kind === 'new ticket' ? 'My newer description' : 'My newer title');
    await page.evaluate(() => {
      window.setTimeout = window.__ordinaryTimeout;
      window.__releaseFolderSave();
    });
    await expect(field).toHaveValue(kind === 'new ticket' ? 'My newer description' : 'My newer title');
    await expect(field).toBeFocused();
    await expect(page.locator('#projectConflictDialog')).toBeHidden();
    await field.press('Tab');
    await page.locator('#cardPanelClose').click();
    await expect.poll(() => page.evaluate(() => window.__standaloneSources['BOARD.md']))
      .toContain(kind === 'new ticket' ? 'My newer description' : 'My newer title');
    if (kind === 'new ticket') {
      await expect(page.locator('.kanban-card').filter({ hasText: 'My new ticket' })).toHaveCount(1);
      expect(await page.evaluate(() => window.__standaloneSources['BOARD.md'].match(/My new ticket/g))).toHaveLength(1);
    }
  });
}

for (const [moment, same] of [['BOARD.md', false], ['KANBAN-HISTORY.md', false], ['BOARD.md', true]]) {
  test(`a folder reconciles a concurrent ${same ? 'same-field' : 'disjoint'} write after ${moment}`, async ({ page }) => {
    await openStandaloneFolder(page);
    await page.evaluate(({ moment, same }) => {
      const directory = window.__standaloneDirectory;
      const get = directory.getFileHandle;
      let changed = false;
      directory.getFileHandle = async (name) => {
        const handle = await get(name);
        return { ...handle, createWritable: async () => {
          const writable = await handle.createWritable();
          return { ...writable, write: async (value) => {
            await writable.write(value);
            if (name !== moment || changed) return;
            changed = true;
            const sources = window.__standaloneSources;
            const from = same ? 'Confirm research themes' : 'Define reporting signal';
            const title = same ? 'Their concurrent title' : 'Their disjoint title';
            const current = sources['BOARD.md'];
            sources['BOARD.md'] = current.replace(same ? 'My concurrent title' : from, title);
            window.__concurrentFolderWrite = true;
          } };
        } };
      };
    }, { moment, same });
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardTitle').fill('My concurrent title');
    await page.locator('#cardPanelClose').click();
    await expect.poll(() => page.evaluate(() => window.__concurrentFolderWrite)).toBe(true);
    if (same) {
      const dialog = page.locator('#projectConflictDialog');
      await expect(dialog).toBeVisible();
      await expect(dialog.locator('#projectConflictMinePicture')).toHaveText('My concurrent title');
      await expect(dialog.locator('#projectConflictOtherPicture')).toHaveText('Their concurrent title');
      await expect.poll(() => page.evaluate(() => window.__standaloneSources['BOARD.md'])).toContain('Their concurrent title');
      await expect(page.locator('[data-card-id="AO-001"]')).toContainText('My concurrent title');
    } else {
      await expect.poll(() => page.evaluate(() => window.__standaloneSources['BOARD.md'])).toContain('Their disjoint title');
      await expect.poll(() => page.evaluate(() => window.__standaloneSources['BOARD.md'])).toContain('My concurrent title');
      await expect(page.locator('#projectConflictDialog')).toBeHidden();
    }
    await expect(page.locator('#saveReviewDialog')).toBeHidden();
  });
}

test('a folder save takes the assigned ticket number everywhere without duplicating it', async ({ page }) => {
  await openStandaloneFolder(page);
  await holdOrdinaryAutosave(page);
  await quickAdd(page, 'Local proposal');
  await openCardDialog(page, 'AO-007');
  await page.locator('#cardColumn').selectOption('next');
  await page.locator('#cardTitle').focus();
  await page.locator('#cardTitle').evaluate((input) => input.setSelectionRange(4, 4));
  await page.evaluate(() => {
    const model = window.LedgerBoardModel;
    const files = window.__standaloneSources;
    const board = model.parseBoard(files['BOARD.md']);
    const done = board.columns.find((column) => column.id === 'done');
    const external = model.createCard(board, { title: 'External proposal', area: 'northstar', columnId: 'done' });
    external.checked = true;
    done.cards.push(external);
    files['BOARD.md'] = model.serializeBoard(board);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true }));
  });
  await expect.poll(() => page.evaluate(() => window.__standaloneSources['BOARD.md'])).toContain('AO-008 — Local proposal');
  expect(await page.evaluate(() => window.__standaloneSources['BOARD.md'])).toContain('AO-007 — External proposal');
  await expect(page.locator('[data-card-id="AO-008"]')).toContainText('Local proposal');
  await expect(page.locator('.kanban-card').filter({ hasText: 'Local proposal' })).toHaveCount(1);
  expect(await columnCardIds(page, 'next')).toContain('AO-008');
  expect(await columnCardIds(page, 'done')).toContain('AO-007');
  await expect(page.locator('#cardId')).toHaveValue('AO-008');
  await expect(page.locator('#cardColumn')).toHaveValue('next');
  await expect(page.locator('#cardTitle')).toBeFocused();
  expect(await page.locator('#cardTitle').evaluate((input) => input.selectionStart)).toBe(4);
  await page.locator('#cardPanelClose').click();
  await page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true })));
  await expect(page.locator('#projectConflictDialog')).toBeHidden();
  expect(await page.evaluate(() => window.__standaloneSources['BOARD.md'].match(/Local proposal/g))).toHaveLength(1);
});

test('a folder priority taken from the file is never a local edit after the last question is answered', async ({ page }) => {
  await openStandaloneFolder(page);
  await openCardDialog(page, 'AO-001');
  await page.locator('#cardTitle').fill('My title');
  await page.locator('#cardPanelClose').click();
  await writeStandaloneFile(page, 'BOARD.md', 'Confirm research themes', 'Their title');
  const dialog = page.locator('#projectConflictDialog');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'The other one', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__standaloneSources['BOARD.md'])).toContain('Their title');
  await expect(dialog).toBeHidden();
  await writeStandaloneFile(page, 'BOARD.md', 'Finalize readiness checklist · P2', 'Finalize readiness checklist · P1');
  await expect(page.locator('[data-card-id="AO-003"]')).toContainText('P1');
  await writeStandaloneFile(page, 'BOARD.md', 'Finalize readiness checklist · P1', 'Finalize readiness checklist · P3');
  await expect(page.locator('[data-card-id="AO-003"]')).toContainText('P3');
  await expect(dialog).toBeHidden();
  expect(await page.evaluate(() => window.__standaloneSources['BOARD.md'])).toContain('Finalize readiness checklist · P3');
  await openCardDialog(page, 'AO-001');
  await page.locator('#cardTitle').fill('My second title');
  await page.locator('#cardPanelClose').click();
  await page.evaluate(() => {
    const files = window.__standaloneSources;
    files['BOARD.md'] = files['BOARD.md'].replace('Their title', 'Their second title').replace('Finalize readiness checklist · P3', 'Finalize readiness checklist · P2');
    window.dispatchEvent(new Event('focus'));
  });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('Their second title');
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-card-id="AO-003"]')).toContainText('P2');
  await openCardDialog(page, 'AO-004');
  await page.locator('#cardTitle').fill('My unrelated title');
  await page.locator('#cardPanelClose').click();
  await expect.poll(() => page.evaluate(() => window.__standaloneSources['BOARD.md'])).toContain('My unrelated title');
  expect(await page.evaluate(() => window.__standaloneSources['BOARD.md'])).toContain('Finalize readiness checklist · P2');
});

test('a new folder contradiction while another waits keeps the typing after the external value arrives', async ({ page }) => {
  await openStandaloneFolder(page);
  await openCardDialog(page, 'AO-001');
  await page.locator('#cardTitle').fill('Mine first');
  await page.locator('#cardPanelClose').click();
  await writeStandaloneFile(page, 'BOARD.md', 'Confirm research themes', 'Theirs first');
  const dialog = page.locator('#projectConflictDialog');
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await openCardDialog(page, 'AO-002');
  await page.locator('#cardTitle').fill('My second');
  await writeStandaloneFile(page, 'BOARD.md', 'Define reporting signal', 'Their second');
  await expect.poll(() => page.evaluate(() => window.__externalChangeMessages.length)).toBeGreaterThan(1);
  await expect(page.locator('#cardTitle')).toHaveValue('My second');
  await page.locator('#cardTitle').pressSequentially(' one');
  await page.locator('#cardPanelClose').click();
  await expect.poll(() => page.evaluate(() => window.__standaloneSources['BOARD.md'])).toContain('Their second');
  await expect(page.locator('[data-card-id="AO-002"]')).toContainText('My second one');
  await expect(dialog).toContainText('My second one');
  await page.keyboard.press('Escape');
  await page.locator('#saveStateAction').click();
  await expect(dialog).toContainText('Mine first');
  await dialog.getByRole('button', { name: 'Mine', exact: true }).click();
  await expect(dialog).toContainText('My second one');
  await expect(dialog).toContainText('Their second');
  await dialog.getByRole('button', { name: 'Mine', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__standaloneSources['BOARD.md'])).toContain('My second one');
  expect(await page.evaluate(() => window.__standaloneSources['BOARD.md'])).toContain('Mine first');
});

test('an empty folder title while another question waits keeps the external title until mine is valid', async ({ page }) => {
  await openStandaloneFolder(page);
  await openCardDialog(page, 'AO-001');
  await page.locator('#cardTitle').fill('Mine first');
  await page.locator('#cardPanelClose').click();
  await writeStandaloneFile(page, 'BOARD.md', 'Confirm research themes', 'Theirs first');
  const dialog = page.locator('#projectConflictDialog');
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await openCardDialog(page, 'AO-002');
  await page.locator('#cardTitle').fill('');
  const before = await page.evaluate(() => window.__externalChangeMessages.length);
  await writeStandaloneFile(page, 'BOARD.md', 'Define reporting signal', 'Their second');
  await expect.poll(() => page.evaluate(() => window.__externalChangeMessages.length)).toBeGreaterThan(before);
  await expect(page.locator('#cardTitle')).toHaveValue('');
  await expect(page.locator('#cardTitle')).toBeFocused();
  await page.locator('#cardTitle').pressSequentially('My second');
  await expect(page.locator('#cardTitle')).toHaveValue('My second');
  await page.locator('#cardPanelClose').click();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect.poll(() => page.evaluate(() => window.__standaloneSources['BOARD.md'])).toContain('Their second');
  await expect(page.locator('[data-card-id="AO-002"]')).toContainText('My second');
  await expect.poll(() => page.evaluate(async () => new Promise((resolve) => {
    const request = indexedDB.open('ledgerboard-standalone', 1);
    request.onsuccess = () => {
      const database = request.result;
      const read = database.transaction('directory').objectStore('directory').get('folder-questions:offline-board');
      read.onsuccess = () => { resolve(read.result?.[0]?.questions?.some((question) => question.id === 'ticket:AO-002:title') || false); database.close(); };
    };
  }))).toBe(true);
  await expect(dialog).toContainText('My second');
  await expect(dialog).toContainText('Their second');
  await page.keyboard.press('Escape');
  await page.locator('#saveStateAction').click();
  await expect(dialog).toContainText('Mine first');
  await dialog.getByRole('button', { name: 'Mine', exact: true }).click();
  await expect(dialog).toContainText('My second');
  await expect(dialog).toContainText('Their second');
});

test('same-name folders keep separate choices and a reopened folder refreshes the external value', async ({ page }) => {
  await openStandaloneFolder(page);
  await page.evaluate(() => {
    const directory = window.__standaloneDirectory;
    directory.name = 'Shared';
    directory.id = 'first';
    directory.isSameEntry = (other) => other?.id === 'first';
    window.__firstFolder = directory;
  });
  await openCardDialog(page, 'AO-001');
  await page.locator('#cardTitle').fill('Mine in the first folder');
  await page.locator('#cardPanelClose').click();
  await writeStandaloneFile(page, 'BOARD.md', 'Confirm research themes', 'Theirs in the first folder');
  const dialog = page.locator('#projectConflictDialog');
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect.poll(() => page.evaluate(async () => new Promise((resolve) => {
    const request = indexedDB.open('ledgerboard-standalone', 1);
    request.onsuccess = () => {
      const database = request.result;
      const read = database.transaction('directory').objectStore('directory').get('folder-questions:Shared');
      read.onsuccess = () => { resolve(read.result?.[0]?.questions?.length || 0); database.close(); };
    };
  }))).toBe(1);
  const bundle = createBundle(model);
  bundle.boardSource = bundle.boardSource.replace('Confirm research themes', 'A separate folder');
  await page.evaluate((bundle) => {
    const files = { 'BOARD.md': bundle.boardSource, 'KANBAN-CONFIG.md': bundle.configSource, 'KANBAN-HISTORY.md': bundle.historySource };
    const second = { id: 'second', name: 'Shared', isSameEntry: (other) => other?.id === 'second',
      getFileHandle: async (name) => ({ getFile: async () => ({ text: async () => files[name] }),
        createWritable: async () => ({ write: async (source) => { files[name] = String(source); }, close: async () => {} }) }) };
    window.__secondFolder = second;
    window.showDirectoryPicker = async () => second;
  }, bundle);
  await chooseAnotherFolder(page);
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('A separate folder');
  await expect(dialog).toBeHidden();
  await expect(page.locator('#saveStateAction')).toBeHidden();
  await writeStandaloneFile(page, 'BOARD.md', 'Theirs in the first folder', 'Newer in the first folder');
  await page.evaluate(() => { window.showDirectoryPicker = async () => window.__firstFolder; });
  await chooseAnotherFolder(page);
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Mine in the first folder');
  await expect(page.locator('#saveStateAction')).toHaveText('Choose');
  if (await dialog.isHidden()) await page.locator('#saveStateAction').click();
  await expect(dialog).toContainText('Newer in the first folder');
  await page.locator('#projectConflictOther').click();
  await expect.poll(() => page.evaluate(() => window.__standaloneSources['BOARD.md'])).toContain('Newer in the first folder');
});

test('keeps the last valid browser-folder board when a file becomes malformed or missing', async ({ page }) => {
  await openStandaloneFolder(page);

  await writeStandaloneFile(page, 'BOARD.md', '## Next', 'Next heading lost');

  const notice = page.locator('#projectConflictDialog');
  await expect(notice).toBeVisible();
  await expect(notice).toContainText('BOARD.md');
  await expect(notice).toContainText('Your version is still here');
  await expect(notice.getByRole('button', { name: 'Save mine again' })).toBeVisible();
  await expect(page.locator('#externalChangeNotice')).toBeHidden();
  await expect(page.locator('.kanban-card')).toHaveCount(6);

  await page.evaluate(() => window.__standaloneMissing.add('KANBAN-CONFIG.md'));
  await expect(notice).toContainText('KANBAN-CONFIG.md');
  await expect(page.locator('.kanban-card')).toHaveCount(6);
});

test('a folder save between a two-file column rename waits without undoing either edit', async ({ page }) => {
  const initial = createBundle(model);
  initial.boardSource = model.COLUMNS.reduce((source, column) =>
    source.replace(`## ${column.label}\n`, `## ${column.label} <!-- ledgerboard-column:${column.id} -->\n`), initial.boardSource);
  await openStandaloneFolder(page, initial);
  await page.evaluate(() => { window.__ordinaryTimeout = window.setTimeout; });
  await holdOrdinaryAutosave(page);
  await page.evaluate(() => {
    window.__folderHeld = [];
    window.__holdFolderChanges = true;
    const dispatch = window.dispatchEvent.bind(window);
    window.dispatchEvent = (event) => {
      if (window.__holdFolderChanges && event.type === 'message' && event.data?.type === 'externalChange') {
        window.__folderHeld.push(event);
        return true;
      }
      return dispatch(event);
    };
    window.__releaseFolderChanges = () => {
      window.__holdFolderChanges = false;
      for (const event of window.__folderHeld.splice(0)) dispatch(event);
    };
  });
  await openCardDialog(page, 'AO-001');
  await page.locator('#cardTitle').fill('My concurrent title');
  await page.locator('#cardPanelClose').click();
  await writeStandaloneFile(page, 'BOARD.md', '## Inbox', '## New name');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect.poll(() => page.evaluate(() => window.__folderHeld.length)).toBe(1);
  await page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true })));
  await expect(page.locator('#projectConflictDialog')).toBeVisible();
  expect(await page.evaluate(() => window.__standaloneSources['BOARD.md'])).toContain('## New name');
  expect(await page.evaluate(() => window.__standaloneSources['BOARD.md'])).not.toContain('My concurrent title');
  expect(await page.evaluate(() => window.__standaloneSources['KANBAN-CONFIG.md'])).toContain('"Inbox"');
  await page.evaluate(() => {
    const model = window.LedgerBoardModel;
    const files = window.__standaloneSources;
    const config = model.parseConfig(files['KANBAN-CONFIG.md']);
    config.columns.find((column) => column.id === 'inbox').name = 'New name';
    files['KANBAN-CONFIG.md'] = model.serializeConfig(files['KANBAN-CONFIG.md'], config);
    window.setTimeout = window.__ordinaryTimeout;
    window.__releaseFolderChanges();
    window.dispatchEvent(new Event('focus'));
  });
  await expect.poll(() => page.evaluate(() => window.__standaloneSources['BOARD.md'])).toContain('My concurrent title');
  expect(await page.evaluate(() => window.__standaloneSources['BOARD.md'])).toContain('## New name');
  expect(await page.evaluate(() => window.__standaloneSources['KANBAN-CONFIG.md'])).toContain('"New name"');
  await expect(page.locator('#projectConflictDialog')).toBeHidden();
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('My concurrent title');
});

test('a folder refresh response never takes focus back from a field clicked while it was loading', async ({ page }) => {
  await openStandaloneFolder(page);
  await openCardDialog(page, 'AO-001');
  await expect(page.locator('#cardDialog')).toBeFocused();
  await page.evaluate(() => {
    const dispatch = window.dispatchEvent.bind(window);
    window.__heldExternalLoads = [];
    window.dispatchEvent = (event) => {
      if (event.type === 'message' && event.data?.type === 'load') {
        window.__heldExternalLoads.push(event);
        return true;
      }
      return dispatch(event);
    };
    window.__releaseExternalLoad = () => {
      for (const event of window.__heldExternalLoads.splice(0)) dispatch(event);
    };
  });
  await writeStandaloneFile(page, 'BOARD.md', 'Define reporting signal', 'Their unrelated title');
  await expect.poll(() => page.evaluate(() => window.__heldExternalLoads.length)).toBe(1);
  await page.locator('#cardDescription').click();
  await page.locator('#cardDescription').evaluate((input) => input.setSelectionRange(2, 2));
  const scroll = await page.locator('#boardCanvas').evaluate((node) => { node.scrollLeft = 45; return node.scrollLeft; });
  expect(scroll).toBeGreaterThan(0);
  await page.evaluate(() => window.__releaseExternalLoad());
  await expect(page.locator('#cardDescription')).toBeFocused();
  expect(await page.locator('#cardDescription').evaluate((input) => input.selectionStart)).toBe(2);
  expect(await page.locator('#boardCanvas').evaluate((node) => node.scrollLeft)).toBe(scroll);
  await page.keyboard.press('Control+a');
  await page.keyboard.type('What I typed');
  await expect(page.locator('#cardDescription')).toHaveValue('What I typed');
  await page.locator('#cardPanelClose').click();
  await expect.poll(() => page.evaluate(() => window.__standaloneSources['BOARD.md'])).toContain('What I typed');
  expect(await page.evaluate(() => window.__standaloneSources['BOARD.md'])).toContain('Their unrelated title');
});

test('connects, reviews, blocks, exports, reloads, and disconnects Google Drive app data', async ({ page }) => {
  await installGoogleDriveProvider(page, createBundle(model));
  await page.goto('/?standalone=1#board');

  await showBoardAction(page, '#connectGoogleDriveMenuButton');
  await expect(page.locator('#connectGoogleDriveMenuButton')).toBeVisible();
  await page.locator('#connectGoogleDriveMenuButton').click();
  await expect(page.locator('#googleDriveConnectDialog')).toBeVisible();
  await expect(page.locator('#googleDriveBrokerUrl')).toBeFocused();
  await expect(page.locator('#googleDriveConnectCopy')).toContainText('drive.appdata');
  await expect(page.locator('#googleDriveConnectCopy')).toContainText('token broker');
  await page.locator('#googleDriveBrokerUrl').fill('https://api.ledgerboard.app/google-drive');
  await page.locator('#submitGoogleDriveButton').click();

  await expect(page.locator('.kanban-column')).toHaveCount(5);
  await expect(page.locator('#connectButton')).toHaveText('Reconnect Google Drive');
  await expect(page.locator('#disconnectBoardButton')).toHaveText('Disconnect Google Drive');
  await expect(page.locator('#statusMessage')).toContainText('Saved in Google Drive');
  await showBoardAction(page, '#exportBundleButton');
  await expect(page.locator('#exportBundleButton')).toBeVisible();
  await page.keyboard.press('Escape');

  await openCardDialog(page, 'AO-001');
  await page.locator('#cardTitle').fill('Pending local Google Drive export');
  await page.locator('#cardPanelClose').click();
  await page.locator('#saveButton').click();
  await expect(page.locator('#saveReviewDialog')).toBeVisible();
  await expect(page.locator('#saveReviewNotice')).toContainText('cannot atomically check and replace');
  expect(await page.evaluate(() => window.__googleDriveReviewActive)).toBe(true);
  await page.locator('#replaceReviewedButton').click();
  await expect(page.locator('#saveState')).toHaveAttribute('data-state', 'error');
  await expect(page.locator('#saveStateLabel')).toHaveText('Save blocked');
  expect(await page.evaluate(() => window.__googleDriveReplacementCalls)).toBe(1);

  const stored = await page.evaluate(() => window.__googleDriveSources);
  expect(stored.boardSource).not.toContain('Pending local Google Drive export');
  expect(stored.historySource).not.toContain('Pending local Google Drive export');

  await expect(page.locator('#exportBundleButton')).toBeEnabled();
  const pendingDownloadPromise = page.waitForEvent('download');
  await boardAction(page, '#exportBundleButton');
  const pendingDownload = await pendingDownloadPromise;
  expect(pendingDownload.suggestedFilename()).toBe('ledgerboard-pending-board.zip');
  const archive = await readFile(await pendingDownload.path());
  expect(readStoredZip(archive).get('BOARD.md')).toContain('Pending local Google Drive export');
  await expect(page.locator('#directoryPermissionNote')).toContainText(
    'A copy of the pending board files is downloaded. Provider content was not changed.',
  );
  await expect(page.locator('#directoryPermissionNote')).not.toContainText('OneDrive');

  await boardAction(page, '#reloadButton');
  await expect(page.locator('#appConfirmDialog')).toBeVisible();
  await page.locator('#appConfirmDialog').getByRole('button', { name: 'Reload board' }).click();
  await expect(page.locator('#saveState')).toHaveAttribute('data-state', 'saved');
  await expect(page.locator('[data-card-id="AO-001"]')).not.toContainText(
    'Pending local Google Drive export',
  );

  await boardAction(page, '#disconnectBoardButton');
  await expect(page.locator('#kanbanBoard')).toBeVisible();
  expect(await page.evaluate(() => window.__googleDriveDisconnected)).toBe(true);
});

test('sanitizes provider metadata from Google Drive recovery downloads', async ({ page }) => {
  await installGoogleDriveProvider(page, createBundle(model));
  await page.goto('/?standalone=1#board');
  await boardAction(page, '#connectGoogleDriveMenuButton');
  await page.locator('#submitGoogleDriveButton').click();
  await expect(page.locator('.kanban-column')).toHaveCount(5);

  await openCardDialog(page, 'AO-001');
  await page.locator('#cardTitle').fill('Export this pending Drive repair');
  await page.locator('#cardPanelClose').click();
  await page.locator('#saveButton').click();
  await expect(page.locator('#saveReviewDialog')).toBeVisible();
  await page.evaluate(() => {
    const base = structuredClone(window.__googleDriveSources);
    const next = structuredClone(base);
    next.boardSource = `${next.boardSource}\nPending recovery export`;
    next.revision = {
      aggregate: 'drive-version-secret',
      files: {
        'BOARD.md': 'head-revision-secret',
        'KANBAN-CONFIG.md': 'modified-time-secret',
        'KANBAN-HISTORY.md': 'drive-version-secret',
      },
      itemIds: { 'BOARD.md': 'provider-item-secret' },
      uploadUrl: 'provider-upload-secret',
    };
    const recovery = {
      operationId: 'google-drive-repair',
      adapterId: 'google-drive-appdata',
      base,
      reviewed: structuredClone(next),
      expected: structuredClone(next),
      next,
      observed: structuredClone(next),
      persistedFiles: [],
      failedFile: 'BOARD.md',
      ambiguous: false,
      canRetry: true,
      events: [{ event: 'provider-neutral-repair', version: 'preserve-extension' }],
      sessionId: 'broker-session-secret',
      accessToken: 'access-token-secret',
    };
    window.dispatchEvent(new MessageEvent('message', {
      data: {
        type: 'saveError',
        code: 'partial-write',
        message: 'The reviewed save stopped.',
        canRetry: true,
        recovery,
        current: next,
        expected: next,
      },
    }));
  });
  await expect(page.locator('#saveReviewDialog')).toBeVisible();

  const recoveryDownloadPromise = page.waitForEvent('download');
  await page.locator('#exportRecoveryButton').click();
  const recoveryDownload = await recoveryDownloadPromise;
  expect(recoveryDownload.suggestedFilename()).toBe('ledgerboard-recovery.json');
  const payload = JSON.parse(await (await recoveryDownload.createReadStream()).toArray()
    .then((chunks) => Buffer.concat(chunks).toString()));
  expect(payload.pendingLocal.boardSource).toContain('Export this pending Drive repair');
  expect(payload.review.next.boardSource).toContain('Export this pending Drive repair');
  const serialized = JSON.stringify(payload);
  expect(serialized).not.toContain('drive-version-secret');
  expect(serialized).not.toContain('head-revision-secret');
  expect(serialized).not.toContain('modified-time-secret');
  expect(serialized).not.toContain('provider-item-secret');
  expect(serialized).not.toContain('provider-upload-secret');
  expect(serialized).not.toContain('broker-session-secret');
  expect(serialized).not.toContain('access-token-secret');
  expect(payload.failure.recovery.base.revision).toBeUndefined();
  expect(payload.failure.recovery.expected.revision).toBeUndefined();
  expect(payload.failure.recovery.events[0].version).toBe('preserve-extension');
});

test('clears the local Google Drive connection when broker revocation fails', async ({ page }) => {
  await installGoogleDriveProvider(page, createBundle(model));
  await page.goto('/?standalone=1#board');
  await boardAction(page, '#connectGoogleDriveMenuButton');
  await page.locator('#submitGoogleDriveButton').click();
  await expect(page.locator('.kanban-column')).toHaveCount(5);
  await page.evaluate(() => { window.__googleDriveDisconnectFailure = true; });

  await boardAction(page, '#disconnectBoardButton');

  await expect(page.locator('#kanbanBoard')).toBeVisible();
  await expect(page.locator('#directoryPermissionNote')).toContainText(
    'provider session revocation could not be confirmed',
  );
  expect(await page.evaluate(() => window.__googleDriveDisconnected)).toBe(true);
});

test('reuses the incomplete Google Drive adapter when creation can resume', async ({ page }) => {
  await installGoogleDriveProvider(page, createBundle(model));
  await page.goto('/?standalone=1#board');
  await page.evaluate(() => {
    window.__googleDriveMissing = true;
    window.__googleDriveCreateFailure = 'The first app-data file was not created.';
  });

  await boardAction(page, '#connectGoogleDriveMenuButton');
  await page.locator('#submitGoogleDriveButton').click();
  await expect(page.locator('#saveStateLabel')).toHaveText('Google Drive setup incomplete');
  await expect(page.locator('#connectGoogleDriveButton')).toHaveText('Retry Google Drive setup');
  expect(await page.evaluate(() => ({
    factoryCalls: window.__googleDriveAdapterFactoryCalls,
    createCalls: window.__googleDriveCreateCalls,
  }))).toEqual({ factoryCalls: 1, createCalls: 1 });

  await page.evaluate(() => { window.__googleDriveCreateFailure = null; });
  await page.locator('#connectGoogleDriveButton').click();
  await page.locator('#submitGoogleDriveButton').click();
  await expect(page.locator('.kanban-column')).toHaveCount(5);
  expect(await page.evaluate(() => ({
    factoryCalls: window.__googleDriveAdapterFactoryCalls,
    createCalls: window.__googleDriveCreateCalls,
    disconnected: window.__googleDriveDisconnectedAdapters,
  }))).toEqual({ factoryCalls: 1, createCalls: 2, disconnected: [] });
});

test('retains ambiguous Google Drive creation on the same adapter without another popup', async ({ page }) => {
  await installGoogleDriveProvider(page, createBundle(model));
  await page.goto('/?standalone=1#board');
  await page.evaluate(() => {
    window.__googleDriveMissing = true;
    window.__googleDriveCreateFailure = 'The app-data creation result is unknown.';
    window.__googleDriveCreateAmbiguous = true;
  });

  await boardAction(page, '#connectGoogleDriveMenuButton');
  await page.locator('#submitGoogleDriveButton').click();
  await expect(page.locator('#saveStateLabel')).toHaveText('Google Drive setup needs review');
  await expect(page.locator('#connectGoogleDriveButton')).toHaveText('Review Google Drive setup');
  await page.locator('#connectGoogleDriveButton').click();
  await page.locator('#submitGoogleDriveButton').click();
  await expect(page.locator('#saveStateLabel')).toHaveText('Google Drive setup needs review');

  expect(await page.evaluate(() => ({
    factoryCalls: window.__googleDriveAdapterFactoryCalls,
    createCalls: window.__googleDriveCreateCalls,
    disconnected: window.__googleDriveDisconnectedAdapters,
  }))).toEqual({ factoryCalls: 1, createCalls: 2, disconnected: [] });
});

test('preserves an ambiguous partial folder save and forbids an unsafe retry', async ({ page }) => {
  const bundle = createBundle(model);
  await installStandaloneFolder(page, bundle, 'recoverable-board', ['KANBAN-HISTORY.md'], ['KANBAN-HISTORY.md']);
  await page.goto('/?standalone=1#board');
  await chooseBoardFolder(page);
  await holdOrdinaryAutosave(page);

  await openCardDialog(page, 'AO-001');
  await page.locator('#cardTitle').fill('Resume the unfinished bundle save');
  await page.locator('#cardPanelClose').click();
  await page.locator('#saveButton').click();
  await confirmReviewed(page);

  await expect(page.locator('#saveStateLabel')).toHaveText('Save outcome unknown');
  await expect(page.locator('#saveStateDetail')).toContainText('Files saved: BOARD.md');
  await expect(page.locator('#saveStateDetail')).toContainText(
    'Remaining files: KANBAN-HISTORY.md',
  );
  const partial = await page.evaluate(() => ({ ...window.__standaloneSources }));
  expect(partial['BOARD.md']).toContain('Resume the unfinished bundle save');
  expect(partial['KANBAN-HISTORY.md']).toContain('Resume the unfinished bundle save');

  await expect(page.locator('#saveReviewDialog')).toBeVisible();
  await expect(page.locator('#replaceReviewedButton')).toBeDisabled();
  await expect(page.locator('#retryReviewedButton')).toBeHidden();
  await expect(page.locator('#saveReviewNotice')).toContainText('result of writing KANBAN-HISTORY.md is unknown');
  await expect(page.locator('#saveState')).toHaveAttribute('data-state', 'error');
  const recovered = await page.evaluate(() => ({ ...window.__standaloneSources }));
  expect(recovered).toEqual(partial);
});

test('blocks a reviewed save when a required file disappears', async ({ page }) => {
  const bundle = createBundle(model);
  await installStandaloneFolder(page, bundle);
  await page.goto('/?standalone=1#board');
  await chooseBoardFolder(page);
  await holdOrdinaryAutosave(page);
  await openCardDialog(page, 'AO-001');
  await page.locator('#cardTitle').fill('Pending after deletion');
  await page.locator('#cardPanelClose').click();
  await page.locator('#saveButton').click();
  await expect(page.locator('#saveReviewDialog')).toBeVisible();
  await page.evaluate(() => window.__standaloneMissing.add('KANBAN-CONFIG.md'));
  await page.locator('#replaceReviewedButton').click();
  await expect(page.locator('#saveReviewNotice')).toContainText('KANBAN-CONFIG.md is missing');
  await expect(page.locator('#replaceReviewedButton')).toBeDisabled();
  await expect(page.locator('#saveState')).toHaveAttribute('data-state', 'error');
  const actual = await page.evaluate(() => ({ ...window.__standaloneSources }));
  expect(actual['BOARD.md']).toBe(bundle.boardSource);
  expect(actual['KANBAN-HISTORY.md']).toBe(bundle.historySource);
});

test('blocks a reviewed folder write when multiple files change after review', async ({ page }) => {
  const bundle = createBundle(model);
  await installStandaloneFolder(page, bundle);
  await page.goto('/?standalone=1#board');
  await chooseBoardFolder(page);
  await holdOrdinaryAutosave(page);
  await openCardDialog(page, 'AO-001');
  await page.locator('#cardTitle').fill('Pending folder change');
  await page.locator('#cardPanelClose').click();
  await page.locator('#saveButton').click();
  await expect(page.locator('#saveReviewDialog')).toBeVisible();
  await page.evaluate(() => {
    window.__standaloneSources['KANBAN-CONFIG.md'] += '\n';
    window.__standaloneSources['KANBAN-HISTORY.md'] += '\n';
  });
  await page.locator('#replaceReviewedButton').click();
  await expect(page.locator('#saveReviewNotice')).toContainText('KANBAN-CONFIG.md');
  await expect(page.locator('#saveReviewNotice')).toContainText('KANBAN-HISTORY.md');
  await expect(page.locator('#replaceReviewedButton')).toBeDisabled();
  const actual = await page.evaluate(() => ({ ...window.__standaloneSources }));
  expect(actual['BOARD.md']).toBe(bundle.boardSource);
  expect(actual['KANBAN-CONFIG.md']).toBe(`${bundle.configSource}\n`);
  expect(actual['KANBAN-HISTORY.md']).toBe(`${bundle.historySource}\n`);
});

test('reconnects after a partial save without claiming the bundle was saved', async ({ page }) => {
  const bundle = createBundle(model);
  await installStandaloneFolder(page, bundle, 'reconnect-board', ['KANBAN-HISTORY.md']);
  await page.goto('/?standalone=1#board');
  await chooseBoardFolder(page);
  await holdOrdinaryAutosave(page);

  await openCardDialog(page, 'AO-001');
  await page.locator('#cardTitle').fill('Visible after reconnect');
  await page.locator('#cardPanelClose').click();
  await page.locator('#saveButton').click();
  await confirmReviewed(page);
  await expect(page.locator('#saveStateLabel')).toHaveText('Save incomplete');

  await page.locator('#keepLocalButton').click();
  await expect(page.locator('#saveReviewDialog')).toBeHidden();
  await boardAction(page, '#disconnectBoardButton');
  await expect(page.locator('#appConfirmDialog')).toBeVisible();
  await page.locator('#appConfirmDialog').getByRole('button', { name: 'Close board' }).click();
  await expect(page.locator('#saveStateLabel')).toHaveText('Not connected', { timeout: 15000 });
  await expect(page.locator('[data-card-id="AO-001"]')).toBeHidden();
  await chooseBoardFolder(page);

  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Visible after reconnect');
  await expect(page.locator('#saveReviewDialog')).toBeVisible();
  await expect(page.locator('#saveStateLabel')).toHaveText('Save incomplete');
  await expect(page.locator('#saveStateDetail')).toContainText('unfinished storage operation');
  const detail = await page.locator('#saveStateDetail').textContent();
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
    delete document.visibilityState;
  });
  await expect(page.locator('#saveStateLabel')).toHaveText('Save incomplete');
  await expect(page.locator('#saveStateDetail')).toHaveText(detail);
  await page.locator('#retryReviewedButton').click();
  await expect(page.locator('#saveState')).toHaveAttribute('data-state', 'saved');
  const reconnected = await page.evaluate(() => ({ ...window.__standaloneSources }));
  expect(reconnected['KANBAN-HISTORY.md']).toContain('Visible after reconnect');
});

test('duplicates a ticket and records its source in a local Markdown bundle', async ({ page }) => {
  const bundle = createBundle(model);
  await installStandaloneFolder(page, bundle);
  await page.goto('/?standalone=1#board');
  await chooseBoardFolder(page);

  await page.locator('[data-card-id="AO-001"]').click({ button: 'right' });
  await page.locator('#duplicateCardActionButton').click();
  await expect(page.locator('[data-card-id="AO-007"]')).toBeVisible();
  await page.keyboard.press('Escape');
  await waitForSaved(page);

  const saved = await page.evaluate(() => ({ ...window.__standaloneSources }));
  expect(saved['BOARD.md']).toContain('AO-007 — Confirm research themes (Copy)');
  expect(saved['KANBAN-HISTORY.md']).toContain('"duplicatedFrom":"AO-001"');

  await boardAction(page, '#reloadButton');
  await expect(page.locator('[data-card-id="AO-007"]')).toContainText('Confirm research themes (Copy)');
});

test('normalizes a repairable board in the selected standalone folder', async ({ page }) => {
  const bundle = createBundle(model);
  bundle.boardSource = bundle.boardSource.replace(
    '    - **Assignee:** maya-chen\n\n- [ ] AO-002',
    '    - **Assignee:** maya-chen\n- [ ] AO-002',
  );
  await installStandaloneFolder(page, bundle, 'repairable-board');

  await page.goto('/?standalone=1#board');
  await chooseBoardFolder(page);
  await expect(page.locator('#welcomePanel')).toHaveAttribute('data-state', 'error');
  await expect(page.locator('#welcomeNormalizeButton')).toBeVisible();

  await page.locator('#welcomeNormalizeButton').click();

  await expect(page.locator('.kanban-column')).toHaveCount(5);
  const saved = await page.evaluate(() => ({ ...window.__standaloneSources }));
  expect(saved['BOARD.md']).toContain('    - **Assignee:** maya-chen\n\n- [ ] AO-002');
});

test('renders injection-shaped board content as inert text', async ({ page }) => {
  const bundle = createBundle(model);
  const payload = "<img src=x onerror='window.__boardExecuted=true'>";
  bundle.boardSource = bundle.boardSource.replace(
    'Confirm research themes',
    payload,
  );
  bundle.configSource = bundle.configSource.replace(
    'Maya Chen',
    payload,
  );
  await installStandaloneFolder(page, bundle);
  await page.goto('/?standalone=1#board');

  await chooseBoardFolder(page);
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText(payload);
  await expect(page.locator('#kanbanBoard img')).toHaveCount(0);
  expect(await page.evaluate(() => window.__boardExecuted)).toBeUndefined();
  expect(await page.evaluate(() => document.querySelectorAll('[onerror]').length)).toBe(0);
});

test('remembers only the selected directory handle and disconnects without deleting files', async ({ page }) => {
  const bundle = createBundle(model);
  await installStandaloneOpfs(page, bundle);
  await page.goto('/?standalone=1#board');
  await chooseBoardFolder(page);
  await expect(page.locator('.kanban-column')).toHaveCount(5);
  await showBoardAction(page, '#disconnectBoardButton');
  await expect(page.locator('#disconnectBoardButton')).toBeVisible();

  await expect.poll(() => page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open('ledgerboard-standalone', 1);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const transaction = request.result.transaction('directory', 'readonly');
      const read = transaction.objectStore('directory').get('selected-directory');
      read.onerror = () => reject(read.error);
      read.onsuccess = () => resolve({
        keys: Object.keys(read.result ?? {}),
        kind: read.result?.handle?.kind,
      });
    };
  }))).toEqual({ keys: ['handle', 'kind'], kind: 'directory' });

  await page.reload();
  await expect(page.locator('#welcomePanel')).toBeHidden();
  await expect(page.locator('#directoryPermissionNote')).toContainText('remembered-board');
  await expect(page.locator('.kanban-column')).toHaveCount(5);
  expect(await page.evaluate(() => ({
    pickers: window.__standalonePickerCalls,
    prompts: window.__standalonePermissionRequests,
    writes: window.__standaloneWriteCalls,
  }))).toEqual({ pickers: 0, prompts: 0, writes: 0 });

  await boardAction(page, '#disconnectBoardButton');
  await expect(page.locator('#kanbanBoard')).toBeVisible();
  await expect(page.locator('#openSavedBoardButton')).toBeHidden();
  const filesRemain = await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const directory = await root.getDirectoryHandle('remembered-board');
    const file = await directory.getFileHandle('BOARD.md');
    return (await file.getFile()).text();
  });
  expect(filesRemain).toContain('Confirm research themes');
  await expect.poll(() => page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open('ledgerboard-standalone', 1);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const transaction = request.result.transaction('directory', 'readonly');
      const read = transaction.objectStore('directory').get('selected-directory');
      read.onerror = () => reject(read.error);
      read.onsuccess = () => resolve(read.result ?? null);
    };
  }))).toBeNull();
  await page.reload();
  await expect(page.locator('#boardOpenProjectButton')).toHaveText('Open a project');
  await expect(page.locator('#openSavedBoardButton')).toBeHidden();
  await expect(page.locator('.kanban-column')).toHaveCount(5);
});

test('sample board and Studio suspend connected folder polling and resume external changes on Return', async ({ page }) => {
  await installStandaloneFolder(page, createBundle(model), 'watched-board');
  await page.goto('/?standalone#board');
  await chooseBoardFolder(page);
  await expect(page.locator('#connectButton')).toHaveAttribute('title', 'watched-board');
  await expect.poll(() => page.evaluate(() => window.__standaloneFileReads.length)).toBeGreaterThan(3);
  await page.locator('#startHomeLink').click();
  await page.locator('#startTogetherLink').click();
  await expect(page.locator('#sampleMeta')).toBeVisible();
  await page.evaluate(() => { window.__standaloneFileReads = []; });
  await page.evaluate(() => {
    window.dispatchEvent(new Event('focus'));
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.clock.install();
  await page.clock.runFor(2500);
  expect(await page.evaluate(() => window.__standaloneFileReads)).toEqual([]);
  await page.locator('[data-sample-link="AO-007"]').click();
  await expect(page.locator('#studioCanvas')).toBeVisible();
  await page.evaluate(() => {
    window.dispatchEvent(new Event('focus'));
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.clock.runFor(2500);
  expect(await page.evaluate(() => window.__standaloneFileReads)).toEqual([]);
  await page.evaluate(() => {
    window.__standaloneSources['BOARD.md'] = window.__standaloneSources['BOARD.md'].replace('Confirm research themes', 'External edit while sampling');
  });
  await returnFromSample(page);
  await page.clock.runFor(1600);
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('External edit while sampling');
  expect(await page.evaluate(() => window.__standaloneFileReads.length)).toBeGreaterThan(0);
});

test('an invalid connected ticket stays on its board through Home, Continue, replacement and reload', async ({ page }) => {
  const bundle = createBundle(model);
  const other = createBundle(model);
  other.boardSource = other.boardSource.replace('Confirm research themes', 'Another folder ticket');
  await installStandaloneFolder(page, bundle, 'first-board');
  await page.goto('/?standalone#board');
  await chooseBoardFolder(page);
  await expect(page.locator('#connectButton')).toHaveAttribute('title', 'first-board');
  await page.evaluate((bundle) => {
    window.__replacementPickerCalls = 0;
    window.showDirectoryPicker = async () => {
      window.__replacementPickerCalls += 1;
      const files = { 'BOARD.md': bundle.boardSource, 'KANBAN-CONFIG.md': bundle.configSource, 'KANBAN-HISTORY.md': bundle.historySource };
      return { name: 'other-board', getFileHandle: async (name) => ({ getFile: async () => ({ text: async () => files[name] }) }) };
    };
  }, other);
  const safety = () => page.evaluate(() => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return { guarded: event.defaultPrevented, status: window.LedgerBoardSession.updateSafety().status };
  });
  const homeWithEdit = async () => {
    await page.evaluate(() => { window.location.hash = 'example'; });
    await expect(page.locator('#sampleMeta')).toBeVisible();
    expect(await safety()).toEqual({ guarded: true, status: 'editing' });
    await page.locator('#startHomeLink').click();
    await expect(page.locator('#startHome')).toBeVisible();
    await expect(page.locator('#startContinue')).toBeVisible();
    expect(await safety()).toEqual({ guarded: true, status: 'editing' });
  };
  const originalEditor = async ({ blocked = false } = {}) => {
    await expect(page.locator('#connectButton')).toHaveAttribute('title', 'first-board');
    await expect(page.locator('#cardDialog')).toBeVisible();
    await expect(page.locator('#cardTitle')).toHaveValue('');
    await expect(page.locator(blocked ? '#cardTitle' : '#cardDialog')).toBeFocused();
    await expect(page.locator('#cardId')).toHaveValue('AO-001');
  };

  await page.locator('#startHomeLink').click();
  await page.locator('#startTogetherLink').click();
  await returnFromSample(page);
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Confirm research themes');
  await page.locator('[data-card-id="AO-001"] h3').click();
  await page.locator('#cardTitle').fill('');
  await page.goBack();
  await expect(page.locator('#cardDialog')).toBeVisible();
  await expect(page.locator('#cardTitle')).toBeFocused();
  await page.evaluate(() => { window.location.hash = 'example'; });
  await expect(page.locator('#sampleMeta')).toBeVisible();
  expect(await safety()).toEqual({ guarded: true, status: 'editing' });
  await page.locator('#startHomeLink').click();
  await expect(page.locator('#startHome')).toBeVisible();
  await expect(page.locator('#startContinue')).toBeVisible();
  expect(await safety()).toEqual({ guarded: true, status: 'editing' });
  expect(await page.evaluate(async () => ({
    save: await window.LedgerBoardSession.saveBeforeUpdate(),
    export: await window.LedgerBoardSession.exportBeforeUpdate(),
  }))).toEqual({
    save: { ok: false, status: 'editing', message: 'Finish the open edit, then try the update again.' },
    export: { ok: false, status: 'editing', message: 'Finish the open edit, then try the update again.' },
  });
  await page.locator('#startContinue').click();
  await originalEditor();

  await homeWithEdit();
  await openOwn(page, 'projectPlaceDialog');
  await page.locator('#projectPlaceComputer').click();
  await originalEditor({ blocked: true });
  await expect(page.locator('#cardDialog .toast').last()).toHaveText('Finish the ticket title before replacing or reloading this board.');
  expect(await page.evaluate(() => window.__replacementPickerCalls)).toBe(0);

  await homeWithEdit();
  await page.locator('#startNewBoardButton').click();
  await originalEditor({ blocked: true });
  await expect(page.locator('#draftBoardHeading')).toBeHidden();

  await homeWithEdit();
  await page.locator('#reloadButton').evaluate((button) => button.click());
  await originalEditor({ blocked: true });
  await homeWithEdit();
  await page.evaluate(() => {
    const sources = window.__standaloneSources;
    sources['BOARD.md'] = sources['BOARD.md'].replace('Confirm research themes', 'External edit after suspension');
    window.dispatchEvent(new MessageEvent('message', { data: {
      type: 'externalChange', status: 'valid', fileName: 'BOARD.md', fileNames: ['BOARD.md'],
      bundle: { boardSource: sources['BOARD.md'], configSource: sources['KANBAN-CONFIG.md'], historySource: sources['KANBAN-HISTORY.md'] },
    } }));
  });
  await expect(page.locator('#externalChangeNotice')).toHaveAttribute('data-kind', 'deferred');
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Confirm research themes');
  await page.locator('#startContinue').click();
  await originalEditor();
  await expect(page.locator('#cardExternalNotice')).toHaveText('A board file changed outside LedgerBoard. Your typing is kept; review after applying it.');
  await page.locator('#cardTitle').fill('Confirm research themes');
  await page.locator('#cardDialog').getByRole('button', { name: 'Close' }).click();
  await expect(page.locator('#cardDialog')).toBeHidden();
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('External edit after suspension');
  expect(await safety()).toEqual({ guarded: false, status: 'clean' });
  await page.locator('#startHomeLink').click();
  await openOwn(page, 'projectPlaceDialog');
  await page.locator('#projectPlaceComputer').click();
  await expect(page.locator('#connectButton')).toHaveAttribute('title', 'other-board');
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Another folder ticket');
  await expect(page.locator('#cardDialog')).toBeHidden();
  expect(await page.evaluate(() => window.__replacementPickerCalls)).toBe(1);

  await page.locator('#startHomeLink').click();
  await page.locator('#startNewBoardButton').click();
  await expect(page.locator('#draftBoardHeading')).toBeVisible();
  await expect(page.locator('[data-card-id="AO-001"]')).toHaveCount(0);
  await expect(page.locator('#cardDialog')).toBeHidden();
});

async function suspendPristineConnectedTicket(page) {
  await page.locator('#startHomeLink').click();
  await page.locator('#startTogetherLink').click();
  await returnFromSample(page);
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Confirm research themes');
  await page.locator('[data-card-id="AO-001"] h3').click();
  await expect(page.locator('#cardTitle')).toHaveValue('Confirm research themes');
  await page.goBack();
  await expect(page.locator('#cardDialog')).toBeHidden();
  await page.locator('[data-card-id="AO-001"] h3').click();
  await page.evaluate(() => { window.location.hash = 'example'; });
  await expect(page.locator('#sampleMeta')).toBeVisible();
  const sample = await page.evaluate(() => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return { guarded: event.defaultPrevented, status: window.LedgerBoardSession.updateSafety().status };
  });
  await page.locator('#startHomeLink').click();
  await expect(page.locator('#startHome')).toBeVisible();
  const home = await page.evaluate(() => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return { guarded: event.defaultPrevented, status: window.LedgerBoardSession.updateSafety().status };
  });
  return { sample, home };
}

for (const [folderKind, folderName] of [['different-named', 'second-board'], ['same-named', 'first-board']]) {
  test(`a pristine suspended ticket cannot overwrite the same ID in a ${folderKind} folder`, async ({ page }) => {
    const bundle = createBundle(model);
    const replacement = createBundle(model);
    replacement.boardSource = replacement.boardSource.replace('Confirm research themes', 'Second folder ticket');
    await installStandaloneFolder(page, bundle, 'first-board');
    await page.goto('/?standalone#board');
    await chooseBoardFolder(page);
    await expect(page.locator('#connectButton')).toHaveAttribute('title', 'first-board');
    await page.evaluate(({ bundle, name }) => {
      window.__replacementPickerCalls = 0;
      window.__replacementSources = {
        'BOARD.md': bundle.boardSource,
        'KANBAN-CONFIG.md': bundle.configSource,
        'KANBAN-HISTORY.md': bundle.historySource,
      };
      window.showDirectoryPicker = async () => {
        window.__replacementPickerCalls += 1;
        const sources = window.__replacementSources;
        return {
          name,
          getFileHandle: async (file) => {
            if (!(file in sources)) throw new window.DOMException(`${file} missing`, 'NotFoundError');
            return {
              getFile: async () => ({ text: async () => sources[file] }),
              createWritable: async () => ({
                write: async (value) => { sources[file] = String(value); },
                close: async () => undefined,
              }),
            };
          },
        };
      };
    }, { bundle: replacement, name: folderName });
    const safety = await suspendPristineConnectedTicket(page);
    await openOwn(page, 'projectPlaceDialog');
    await page.locator('#projectPlaceComputer').click();
    await expect(page.locator('#connectButton')).toHaveAttribute('title', folderName);
    await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Second folder ticket');
    expect(await page.evaluate(() => window.__replacementPickerCalls)).toBe(1);
    const staleDrawer = await page.locator('#cardDialog').evaluate((dialog) => dialog.open);
    if (staleDrawer) await page.locator('#cardPanelClose').click();
    await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Second folder ticket');
    expect(staleDrawer).toBe(false);
    expect(await page.evaluate(() => window.LedgerBoardSession.updateSafety().status)).toBe('clean');
    expect(safety).toEqual({
      sample: { guarded: false, status: 'clean' },
      home: { guarded: false, status: 'clean' },
    });
    await page.locator('[data-card-id="AO-001"] h3').click();
    await expect(page.locator('#cardTitle')).toHaveValue('Second folder ticket');
    await page.locator('#cardPanelClose').click();
    await expect(page.locator('#cardDialog')).toBeHidden();
    await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Second folder ticket');
    await expect.poll(() => page.evaluate(() => window.__replacementSources['BOARD.md'])).toContain('Second folder ticket');
    expect(await page.evaluate(() => window.__replacementSources['BOARD.md'])).not.toContain('Confirm research themes');
  });
}

test('New board clears a pristine suspended ticket and does not block updates', async ({ page }) => {
  await installStandaloneFolder(page, createBundle(model), 'first-board');
  await page.goto('/?standalone#board');
  await chooseBoardFolder(page);
  await expect(page.locator('#connectButton')).toHaveAttribute('title', 'first-board');
  const safety = await suspendPristineConnectedTicket(page);
  await page.locator('#startNewBoardButton').click();
  await expect(page.locator('#draftBoardHeading')).toBeVisible();
  await expect(page.locator('[data-card-id="AO-001"]')).toHaveCount(0);
  await expect(page.locator('#cardDialog')).toBeHidden();
  expect(safety).toEqual({
    sample: { guarded: false, status: 'clean' },
    home: { guarded: false, status: 'clean' },
  });
  expect(await page.evaluate(() => window.LedgerBoardSession.updateSafety().status)).toBe('clean');
  await expect(page.locator('#quickAddComposer textarea')).toHaveValue('');
  await quickAdd(page, 'New board ticket');
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('New board ticket');
});

test('direct samples leave a remembered OPFS folder untouched and offer it after Return', async ({ page }) => {
  await installStandaloneOpfs(page, createBundle(model));
  await page.goto('/?standalone#board');
  await chooseBoardFolder(page);
  await expect(page.locator('#connectButton')).toHaveAttribute('title', 'remembered-board');
  await page.goto('/?standalone=1#example');
  await expect(page.locator('#sampleMeta')).toBeVisible();
  expect(await page.evaluate(() => window.__standalonePickerCalls)).toBe(0);
  expect(await page.evaluate(() => window.__standaloneFileReads)).toEqual([]);
  await returnFromSample(page);
  await openOwn(page, 'projectPlaceDialog');
  await expect(page.locator('#projectOpenLocal').getByRole('button', { name: /remembered-board/ })).toBeVisible();
});

for (const [entry, address] of [
  ['standalone', '/?standalone=1#about'],
  ['standalone root', '/?standalone=1'],
  ['hosted', '/pwa/about/'],
  ['hosted files', '/pwa/#files'],
]) {
  test(`direct ${entry} start-page alias and reload resume a valid remembered folder in place`, async ({ page }) => {
    await installStandaloneOpfs(page, createBundle(model));
    await page.goto('/?standalone#board');
    await chooseBoardFolder(page);
    await expect(page.locator('#directoryPermissionNote')).toContainText('remembered-board');
    await page.addInitScript(() => {
      const getFileHandle = window.FileSystemDirectoryHandle.prototype.getFileHandle;
      window.FileSystemDirectoryHandle.prototype.getFileHandle = function (name, options) {
        if (this.name === 'remembered-board' && name === 'BOARD.md'
            && window.sessionStorage.getItem('test-folder-resume-gate') === 'yes') {
          window.__folderResumeStarted = true;
          return new Promise((resolve, reject) => {
            window.__folderResumeRelease = () => {
              window.sessionStorage.removeItem('test-folder-resume-gate');
              return getFileHandle.call(this, name, options).then(resolve, reject);
            };
          });
        }
        return getFileHandle.call(this, name, options);
      };
    });
    const hold = async () => {
      await page.evaluate(() => window.sessionStorage.setItem('test-folder-resume-gate', 'yes'));
    };
    const position = async () => {
      await expect.poll(() => page.evaluate(() => window.__folderResumeStarted)).toBe(true);
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await page.evaluate(() => {
        document.getElementById('files').scrollIntoView({ block: 'start' });
        document.getElementById('startNewBoardButton').focus({ preventScroll: true });
      });
      return page.evaluate(() => ({ url: window.location.href, scroll: window.scrollY, focus: document.activeElement.id }));
    };
    await hold();
    await page.goto(address);
    await expect(page.locator('#startHome')).toBeVisible();
    const before = await position();
    await page.evaluate(() => window.__folderResumeRelease());
    await expect(page.locator('#startContinue')).toHaveText('Continue Harness board');
    await expect(page.locator('#connectButton')).toHaveAttribute('title', 'remembered-board');
    await expect.poll(() => page.evaluate(() => [...new Set(window.__standaloneFileReads)].sort()))
      .toEqual(['BOARD.md', 'KANBAN-CONFIG.md', 'KANBAN-HISTORY.md']);
    expect(await page.evaluate(() => ({ url: window.location.href, scroll: window.scrollY, focus: document.activeElement.id }))).toEqual(before);
    await hold();
    await page.reload();
    await expect(page.locator('#startHome')).toBeVisible();
    const reloaded = await position();
    await page.evaluate(() => window.__folderResumeRelease());
    await expect(page.locator('#startContinue')).toHaveText('Continue Harness board');
    await expect(page.locator('#connectButton')).toHaveAttribute('title', 'remembered-board');
    await expect(page.locator('#startContinue')).toBeVisible();
    await expect.poll(() => page.evaluate(() => [...new Set(window.__standaloneFileReads)].sort()))
      .toEqual(['BOARD.md', 'KANBAN-CONFIG.md', 'KANBAN-HISTORY.md']);
    expect(await page.evaluate(() => ({ url: window.location.href, scroll: window.scrollY, focus: document.activeElement.id }))).toEqual(reloaded);
    // The folder watcher can read independently; Continue must not ask the host to reopen it.
    await page.evaluate(() => {
      window.__folderContinueRequests = [];
      const host = window.acquireVsCodeApi();
      const post = host.postMessage;
      host.postMessage = (message) => {
        if (['openSavedBoard', 'selectBoard', 'ready'].includes(message.type)) window.__folderContinueRequests.push(message.type);
        return post(message);
      };
    });
    await page.locator('#startContinue').click();
    await expect(page.locator('#boardView')).toBeVisible();
    await expect(page.locator('#connectButton')).toHaveAttribute('title', 'remembered-board');
    expect(await page.evaluate(() => window.__folderContinueRequests)).toEqual([]);
    expect(await page.evaluate(() => window.__standalonePickerCalls)).toBe(0);
  });
}

test('an empty remembered folder loads behind the start page without taking focus', async ({ page }) => {
  await slowProcessor(page);
  await installStandaloneOpfs(page, createBundle(model, 'empty'));
  await page.goto('/?standalone#board');
  await chooseBoardFolder(page);
  await expect(page.locator('#directoryPermissionNote')).toContainText('remembered-board');
  await page.addInitScript(() => {
    const getFileHandle = window.FileSystemDirectoryHandle.prototype.getFileHandle;
    window.FileSystemDirectoryHandle.prototype.getFileHandle = function (name, options) {
      if (this.name === 'remembered-board' && name === 'BOARD.md'
          && window.sessionStorage.getItem('test-empty-resume-gate') === 'yes') {
        window.__emptyResumeStarted = true;
        return new Promise((resolve, reject) => {
          window.__emptyResumeRelease = () => {
            window.sessionStorage.removeItem('test-empty-resume-gate');
            return getFileHandle.call(this, name, options).then(resolve, reject);
          };
        });
      }
      return getFileHandle.call(this, name, options);
    };
  });
  await page.evaluate(() => window.sessionStorage.setItem('test-empty-resume-gate', 'yes'));
  await page.goto('/?standalone=1');
  await expect(page.locator('#startHome')).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.__emptyResumeStarted)).toBe(true);
  await page.evaluate(() => {
    document.getElementById('files').scrollIntoView({ block: 'start' });
    document.getElementById('startNewBoardButton').focus({ preventScroll: true });
  });
  const before = await page.evaluate(() => ({ url: window.location.href, scroll: window.scrollY, focus: document.activeElement.id }));
  await page.evaluate(() => window.__emptyResumeRelease());
  await expect.poll(() => page.evaluate(() => window.__standaloneStartupReady)).toBe(true);
  await expect(page.locator('#startContinue')).toHaveText('Continue Harness board');
  await expect(page.locator('#quickAddComposer')).toBeHidden();
  await expect(page.locator('#entryActionStatus')).toHaveText('');
  expect(await page.evaluate(() => ({ url: window.location.href, scroll: window.scrollY, focus: document.activeElement.id }))).toEqual(before);
  await page.locator('#startContinue').click();
  await expect(page.locator('#boardView')).toBeVisible();
  await expect(page.locator('#entryActionStatus')).toHaveText('Board ready.');
  await expect(page.locator('#column-inbox .draft-first-ticket')).toHaveText('What needs doing?');
  await expect(page.locator('#quickAddComposer')).toBeHidden();
  await page.locator('#column-inbox .draft-first-ticket').click();
  await expect(page.locator('#quickAddComposer textarea')).toBeFocused();
  await expect(page.locator('#draftHint')).toBeHidden();
});

test('a tab keeps its board folder name when another project was used last', async ({ page }) => {
  const bundle = createBundle(model);
  await installStandaloneOpfs(page, bundle);
  await page.goto('/?standalone#board');
  await chooseBoardFolder(page);
  await expect(page.locator('#directoryPermissionNote')).toContainText('remembered-board');
  await expect.poll(() => page.evaluate(() => JSON.parse(window.sessionStorage.getItem('ledgerboard-tab-project')).value.name)).toBe('Harness board');
  await page.evaluate(async () => {
    localStorage.setItem('ledgerboard.start.project', 'Another project');
    await window.__standaloneOpfsDirectory.removeEntry('KANBAN-HISTORY.md');
  });
  await page.goto('/?standalone=1');
  await expect.poll(() => page.evaluate(() => window.__standaloneStartupReady)).toBe(true);
  await expect(page.locator('#startContinue')).toHaveText('Continue Harness board');
  await page.evaluate(async (source) => {
    const directory = await (await navigator.storage.getDirectory()).getDirectoryHandle('remembered-board');
    const handle = await directory.getFileHandle('KANBAN-HISTORY.md', { create: true });
    const writable = await handle.createWritable();
    await writable.write(source);
    await writable.close();
  }, bundle.historySource);
  await page.goto('/?standalone#board');
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Confirm research themes');
  await expect(page.locator('#projectName')).toHaveText('Harness board');
  expect(await page.evaluate(() => localStorage.getItem('ledgerboard.start.project'))).toBe('Another project');
});

for (const address of ['/?standalone=1', '/pwa/', '/pwa/about/']) {
  test(`an invalid remembered folder stays quiet on ${address} and is retryable through the sample`, async ({ page }) => {
    const bundle = createBundle(model);
    await installStandaloneOpfs(page, bundle);
    await page.goto('/?standalone#board');
    await chooseBoardFolder(page);
    await expect(page.locator('#directoryPermissionNote')).toContainText('remembered-board');
    await page.evaluate(async () => { await window.__standaloneOpfsDirectory.removeEntry('KANBAN-HISTORY.md'); });
    await page.goto(address);
    await expect(page.locator('#startHome')).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.LedgerBoardEntry?.recentKnown())).toBe(true);
    await expect.poll(() => page.evaluate(() => window.__standaloneFileReads.includes('KANBAN-HISTORY.md'))).toBe(true);
    await expect.poll(() => page.evaluate(() => window.__standaloneStartupReady)).toBe(true);
    await expect(page.locator('#startContinue')).toHaveText('Continue Harness board');
    await expect(page.locator('#folderRecoveryPanel')).toBeHidden();
    await expect(page.locator('#toastRegion')).toHaveText('');
    await expect.poll(() => page.evaluate(() => `${window.location.pathname}${window.location.search}${window.location.hash}`)).toBe(address);
    expect(await page.evaluate(() => window.__standalonePickerCalls)).toBe(0);
    await page.reload();
    await expect(page.locator('#startHome')).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.__standaloneFileReads.includes('KANBAN-HISTORY.md'))).toBe(true);
    await expect.poll(() => page.evaluate(() => window.__standaloneStartupReady)).toBe(true);
    await expect(page.locator('#startContinue')).toHaveText('Continue Harness board');
    await expect(page.locator('#folderRecoveryPanel')).toBeHidden();
    await expect(page.locator('#toastRegion')).toHaveText('');
    await page.locator('#landingSample').click();
    await expect(page.locator('#sampleMeta')).toBeVisible();
    await page.evaluate(() => { window.__standaloneFileReads = []; });
    await returnFromSample(page);
    await expect(page.locator('#startHome')).toBeVisible();
    await page.locator('#startContinue').click();
    await expect(page.locator('#welcomeTitle')).toHaveText('KANBAN-HISTORY.md is missing from remembered-board');
    await expect(page.locator('#welcomePanel')).toBeVisible();
    await expect(page.locator('#welcomeRetryButton')).toBeVisible();
    await expect(page).toHaveURL(/#board$/);
    await page.evaluate(async (source) => {
      const root = await navigator.storage.getDirectory();
      const directory = await root.getDirectoryHandle('remembered-board');
      const handle = await directory.getFileHandle('KANBAN-HISTORY.md', { create: true });
      const writable = await handle.createWritable();
      await writable.write(source);
      await writable.close();
    }, bundle.historySource);
    await page.locator('#welcomeRetryButton').click();
    await expect(page.locator('#welcomePanel')).toBeHidden();
    await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Confirm research themes');
  });
}

for (const failure of ['invalid', 'unreadable', 'permission']) {
  test(`a remembered folder stays quiet on the start page after ${failure} failure until Continue is pressed`, async ({ page }) => {
    await installStandaloneOpfs(page, createBundle(model));
    await page.goto('/?standalone#board');
    await chooseBoardFolder(page);
    await expect(page.locator('#directoryPermissionNote')).toContainText('remembered-board');
    if (failure === 'invalid') {
      await page.evaluate(async () => {
        const handle = await window.__standaloneOpfsDirectory.getFileHandle('BOARD.md');
        const writable = await handle.createWritable();
        await writable.write('# Broken board\n');
        await writable.close();
      });
    } else if (failure === 'unreadable') {
      await page.evaluate(() => window.sessionStorage.setItem('test-unreadable-board', 'yes'));
      await page.addInitScript(() => {
        const getFile = window.FileSystemFileHandle.prototype.getFile;
        window.FileSystemFileHandle.prototype.getFile = function (...args) {
          if (this.name === 'BOARD.md' && window.sessionStorage.getItem('test-unreadable-board') === 'yes') {
            return Promise.reject(new window.DOMException('Cannot read BOARD.md', 'NotReadableError'));
          }
          return getFile.apply(this, args);
        };
      });
    } else {
      await page.evaluate(() => localStorage.setItem('test-directory-permission', 'denied'));
    }
    await page.goto('/?standalone=1');
    await expect(page.locator('#startHome')).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.__standaloneStartupReady)).toBe(true);
    await expect(page.locator('#startContinue')).toHaveText('Continue Harness board');
    await expect(page.locator('#folderRecoveryPanel')).toBeHidden();
    await expect(page.locator('#toastRegion')).toHaveText('');
    if (failure === 'permission') {
      expect(await page.evaluate(() => window.__standalonePermissionRequests)).toBe(0);
      await page.evaluate(() => { window.__standalonePermissionResult = 'denied'; });
    }
    await page.locator('#startContinue').click();
    if (failure === 'permission') {
      await expect(page.locator('#welcomeTitle')).toHaveText('Open Harness board again');
      await expect(page.locator('#welcomeRetryButton')).toBeFocused();
      expect(await page.evaluate(() => window.__standalonePermissionRequests)).toBe(1);
    } else {
      await expect(page.locator('#boardView')).toBeVisible();
      await expect(page.locator('#welcomePanel')).toHaveAttribute('data-state', 'error');
      await expect(page.locator('#welcomeTitle')).toHaveText(failure === 'unreadable' ? 'BOARD.md could not be read' : 'BOARD.md has no columns');
      if (failure === 'unreadable') await expect(page.locator('#welcomeCopy')).toContainText('Check that the file is still there');
      else await expect(page.locator('#welcomeCopy')).not.toHaveText('');
      await expect(page.locator('#toastRegion')).toHaveText('');
    }
  });
}

for (const hash of ['', 'about', 'files', 'example']) {
  test(`an in-flight folder resume handles a missing file after navigating to ${hash ? `#${hash}` : 'the start page'}`, async ({ page }) => {
    await installStandaloneOpfs(page, createBundle(model));
    await page.goto('/?standalone#board');
    await chooseBoardFolder(page);
    await expect(page.locator('#directoryPermissionNote')).toContainText('remembered-board');
    await page.evaluate(async () => {
      await window.__standaloneOpfsDirectory.removeEntry('KANBAN-HISTORY.md');
      localStorage.setItem('test-tour-resume-gate', 'yes');
    });
    await page.addInitScript(() => {
      const getFileHandle = window.FileSystemDirectoryHandle.prototype.getFileHandle;
      window.FileSystemDirectoryHandle.prototype.getFileHandle = function (name, options) {
        if (this.name === 'remembered-board' && name === 'KANBAN-HISTORY.md'
            && localStorage.getItem('test-tour-resume-gate') === 'yes') {
          window.__tourResumeStarted = true;
          return new Promise((resolve, reject) => {
            window.__tourResumeRelease = () => {
              localStorage.removeItem('test-tour-resume-gate');
              return getFileHandle.call(this, name, options).then(resolve, reject);
            };
          });
        }
        return getFileHandle.call(this, name, options);
      };
    });
    await page.goto('/?standalone=1');
    await expect.poll(() => page.evaluate(() => window.__tourResumeStarted)).toBe(true);
    if (hash) await page.evaluate((hash) => { window.location.hash = hash; }, hash);
    if (hash !== 'example') await expect(page.locator('#startHome')).toBeVisible();
    else await expect(page.locator('#sampleMeta')).toBeVisible();
    const before = await page.evaluate(() => ({ url: window.location.href, scroll: window.scrollY, focus: document.activeElement.id }));
    await page.evaluate(() => window.__tourResumeRelease());
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect.poll(() => page.evaluate(() => window.__standaloneStartupReady)).toBe(true);
    if (hash !== 'example') {
      await expect(page.locator('#startHome')).toBeVisible();
      await expect(page.locator('#startContinue')).toHaveText('Continue Harness board');
      await expect(page.locator('#folderRecoveryPanel')).toBeHidden();
      await expect(page.locator('#toastRegion')).toHaveText('');
      expect(await page.evaluate(() => ({ url: window.location.href, scroll: window.scrollY, focus: document.activeElement.id }))).toEqual(before);
      await page.locator('#startContinue').click();
      await expect(page.locator('#welcomeTitle')).toHaveText('KANBAN-HISTORY.md is missing from remembered-board');
      await expect(page.locator('#welcomePanel')).toBeVisible();
      await expect(page.locator('#welcomeRetryButton')).toBeVisible();
      await expect(page.locator('#startHome')).toBeHidden();
      await expect(page).toHaveURL(/\?standalone=1#board$/);
    } else {
      await expect(page.locator('#sampleMeta')).toBeVisible();
      await expect(page.locator('#welcomePanel')).toBeHidden();
      await expect(page).toHaveURL(/\?standalone=1#example$/);
      await returnFromSample(page);
      await expect(page.locator('#startHome')).toBeVisible();
      await openOwn(page, 'projectPlaceDialog');
      await expect(page.locator('#projectOpenLocal').getByRole('button', { name: /remembered-board/ })).toBeVisible();
    }
  });
}

test('remembers a repairable folder after normalization succeeds', async ({ page }) => {
  const bundle = createBundle(model);
  bundle.boardSource = bundle.boardSource.replace(
    '    - **Assignee:** maya-chen\n\n- [ ] AO-002',
    '    - **Assignee:** maya-chen\n- [ ] AO-002',
  );
  await installStandaloneOpfs(page, bundle, 'repaired-remembered-board');
  await page.goto('/?standalone=1#board');
  await chooseBoardFolder(page);
  await expect(page.locator('#welcomeNormalizeButton')).toBeVisible();
  await page.locator('#welcomeNormalizeButton').click();
  await expect(page.locator('.kanban-column')).toHaveCount(5);
  // The handle is remembered after the board renders; reload only once it is stored.
  await expect(page.locator('#directoryPermissionNote')).toContainText('repaired-remembered-board');

  await page.reload();
  await expect(page.locator('#welcomePanel')).toBeHidden();
  await expect(page.locator('#directoryPermissionNote')).toContainText('repaired-remembered-board');
  await expect(page.locator('.kanban-column')).toHaveCount(5);
});

test('explains the folder grant before any prompt and fits a narrow welcome screen', async ({ page }) => {
  await installStandaloneOpfs(page, createBundle(model));
  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto('/?standalone=1#board');
  await expect(page.getByRole('region', { name: 'What happens next' })).toBeHidden();
  await page.locator('#boardOpenProjectButton').focus();
  await expect(page.locator('#boardOpenProjectButton')).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.locator('#startHomeLink').click();
  await openOwn(page, 'projectPlaceDialog');
  await expect(page.locator('#projectPlaceComputer')).toContainText('Pick the folder it is in.');
  await page.keyboard.press('Escape');
  await page.locator('#landingGuideButton').click();
  const guidance = page.getByRole('region', { name: 'What happens next' });
  const guide = page.getByRole('dialog', { name: 'Quick guide' }).locator('#startGuidePane');
  await expect(guide).not.toContainText('folder and its subfolders');
  await expect(guidance).toBeHidden();
  await expect(page.locator('#openSavedBoardButton')).toBeHidden();
  expect(await page.evaluate(() => window.__standalonePickerCalls)).toBe(0);
  await page.keyboard.press('Escape');
  await openOwn(page, 'projectPlaceDialog');
  await expect(page.getByRole('dialog', { name: 'Open a project' })).toContainText('Pick the folder it is in.');
  await page.locator('#projectPlaceComputer').click();
  await expect(page.locator('.kanban-column')).toHaveCount(5);
  expect(await page.evaluate(() => window.__standalonePickerCalls)).toBe(1);
});

test('does not show browser folder permission guidance in the VS Code panel', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.kanban-column')).toHaveCount(5);
  await expect(page.locator('#folderPermissionGuide')).toBeHidden();
});

test('leaves a neutral retry path when the folder picker is dismissed or access is not granted', async ({ page }) => {
  await installStandaloneOpfs(page, createBundle(model));
  await page.goto('/?standalone=1#board');
  for (const name of ['AbortError', 'NotAllowedError']) {
    await page.evaluate((name) => {
      window.showDirectoryPicker = async () => {
        window.__standalonePickerCalls += 1;
        throw new window.DOMException('Browser did not open the folder', name);
      };
    }, name);
    await chooseBoardFolder(page);
    await expect(page.locator('#directoryPermissionNote')).toContainText(
      name === 'AbortError' ? 'not opened' : 'not granted',
    );
    await expect(page.locator('#welcomeConnectButton')).toBeEnabled();
    await expect(page.locator('#openSavedBoardButton')).toBeHidden();
    await expect(page.locator('.kanban-column')).toHaveCount(5);
    expect(await page.evaluate(() => window.__standalonePickerCalls)).toBe(
      name === 'AbortError' ? 1 : 2,
    );
    expect(await page.evaluate(() => window.__standaloneWriteCalls)).toBe(0);
  }
});

test('automatically resumes current disk files in a new page without prompting or writing', async ({ page, context }) => {
  const bundle = createBundle(model);
  await installStandaloneOpfs(page, bundle);
  await page.goto('/?standalone=1#board');
  await chooseBoardFolder(page);
  await expect(page.locator('#directoryPermissionNote')).toContainText('remembered-board');
  await page.evaluate(async () => {
    const file = await window.__standaloneOpfsDirectory.getFileHandle('BOARD.md');
    const text = await (await file.getFile()).text();
    const writable = await file.createWritable();
    await writable.write(text.replace('Confirm research themes', 'Updated while the app was closed'));
    await writable.close();
  });
  const returning = await context.newPage();
  await installStandaloneOpfs(returning, bundle);
  await page.close();
  await returning.goto('/?standalone=1');
  await expect(returning.locator('#startHome')).toBeVisible();
  await expect(returning.locator('#landingBoard .landing-column')).toHaveCount(3);
  await expect(returning.locator('#landingFilesBoard .landing-column')).toHaveCount(2);
  await expect(returning.locator('#kanbanBoard .kanban-column')).toHaveCount(5);
  await expect(returning.locator('#kanbanBoard')).toBeHidden();
  await returning.locator('#startContinue').click();
  await expect(returning.locator('#kanbanBoard .kanban-card').filter({ hasText: 'Updated while the app was closed' })).toBeVisible();
  expect(await returning.evaluate(() => ({
    pickers: window.__standalonePickerCalls,
    prompts: window.__standalonePermissionRequests,
    writes: window.__standaloneWriteCalls,
  }))).toEqual({ pickers: 0, prompts: 0, writes: 0 });
});

test('does not replace a user-selected board with a late automatic resume', async ({ page }) => {
  await installStandaloneOpfs(page, createBundle(model));
  await page.goto('/?standalone=1#board');
  await chooseBoardFolder(page);
  await expect(page.locator('#directoryPermissionNote')).toContainText('remembered-board');
  await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const original = await root.getDirectoryHandle('remembered-board');
    const replacement = await root.getDirectoryHandle('replacement-board', { create: true });
    for (const name of ['BOARD.md', 'KANBAN-CONFIG.md', 'KANBAN-HISTORY.md']) {
      const source = await (await (await original.getFileHandle(name)).getFile()).text();
      const writable = await (await replacement.getFileHandle(name, { create: true })).createWritable();
      await writable.write(source.replaceAll('Confirm research themes', 'User-selected replacement'));
      await writable.close();
    }
  });
  await page.addInitScript(() => {
    const getFileHandle = window.FileSystemDirectoryHandle.prototype.getFileHandle;
    window.FileSystemDirectoryHandle.prototype.getFileHandle = async function (name, ...args) {
      if (this.name === 'remembered-board' && name === 'BOARD.md') {
        await new Promise((resolve) => { window.__releaseResume = resolve; });
      }
      return getFileHandle.call(this, name, ...args);
    };
  });
  await page.reload();
  await expect.poll(() => page.evaluate(() => typeof window.__releaseResume)).toBe('function');
  await page.evaluate(() => {
    window.showDirectoryPicker = async () => (
      (await navigator.storage.getDirectory()).getDirectoryHandle('replacement-board')
    );
  });
  await chooseBoardFolder(page, { remembered: false });
  await expect(page.locator('#directoryPermissionNote')).toContainText('replacement-board');
  await page.evaluate(() => new Promise((resolve) => {
    window.addEventListener('message', function onState(event) {
      if (event.data?.type === 'directoryState') {
        window.removeEventListener('message', onState);
        resolve();
      }
    });
    window.__releaseResume();
  }));
  await expect(page.locator('.kanban-card').filter({ hasText: 'User-selected replacement' })).toBeVisible();
  await expect(page.locator('#directoryPermissionNote')).toContainText('replacement-board');
});

for (const permission of ['prompt', 'denied', 'unknown']) {
  test(`retains the saved folder with ${permission} access and reauthorizes only on demand`, async ({ page }) => {
    await installStandaloneOpfs(page, createBundle(model));
    await page.goto('/?standalone=1#board');
    await chooseBoardFolder(page);
    await expect(page.locator('#directoryPermissionNote')).toContainText('remembered-board');
    await page.evaluate((permission) => localStorage.setItem('test-directory-permission', permission), permission);
    await page.reload();
    await expect(page.locator('#welcomeTitle')).toHaveText('Open Harness board again');
    await expect(page.locator('#welcomeCopy')).toHaveText('After a restart, your browser asks before a site may use a folder.');
    await expect(page.locator('#welcomeRetryButton')).toHaveText('Open Harness board');
    await expect(page.locator('#welcomeRetryButton')).toBeFocused();
    await expect(page.locator('#welcomeConnectButton')).toHaveText('Choose another folder');
    await expect(page.locator('#welcomePanel .welcome-actions button:visible')).toHaveText(['Open Harness board', 'Choose another folder']);
    await expect(page.locator('#openSavedBoardButton')).toBeHidden();
    await expect(page.locator('#directoryPermissionNote')).toBeHidden();
    await expect(page.locator('.kanban-column')).toHaveCount(0);
    expect(await page.evaluate(() => window.__standalonePermissionRequests)).toBe(0);
    await page.evaluate(() => { window.__standalonePermissionResult = 'denied'; });
    await page.locator('#welcomeRetryButton').click();
    await expect(page.locator('#welcomeCopy')).toContainText('Your browser did not allow it. Nothing was changed.');
    await expect(page.locator('#welcomePanel .welcome-actions button:visible')).toHaveText(['Open Harness board', 'Choose another folder']);
    await expect(page.locator('#welcomePanel')).not.toContainText('Reauthorize');
    expect(await page.evaluate(() => window.__standaloneWriteCalls)).toBe(0);
    expect(await page.evaluate(() => window.__standalonePermissionRequests)).toBe(1);
    await page.evaluate(() => { window.__standalonePermissionResult = 'granted'; });
    await page.locator('#welcomeRetryButton').click();
    await expect(page.locator('.kanban-column')).toHaveCount(5);
    expect(await page.evaluate(() => window.__standalonePickerCalls)).toBe(0);
  });
}

for (const [address, destination] of [['#diagrams', 'gallery'], ['#d=beds', 'drawing'], ['#analytics', 'reports']]) {
  test(`a remembered folder blocks ${destination} until permission and then opens that address`, async ({ page }) => {
    const bundle = createBundle(model);
    const config = model.parseConfig(bundle.configSource);
    bundle.configSource = model.serializeConfig('', { ...config, workspace: { ...config.workspace, boardTitle: 'Garden plan' } });
    await installStandaloneOpfs(page, bundle, 'garden');
    await page.goto('/?standalone=1#board');
    await chooseBoardFolder(page);
    await expect(page.locator('#directoryPermissionNote')).toContainText('garden');
    await page.evaluate(async (source) => {
      const directory = await window.__standaloneOpfsDirectory.getDirectoryHandle('diagrams', { create: true });
      const file = await directory.getFileHandle('Beds.ledgerdraw', { create: true });
      const writable = await file.createWritable();
      await writable.write(source);
      await writable.close();
      localStorage.setItem('test-directory-permission', 'prompt');
    }, diagramSource('beds', 'Beds', { tickets: ['AO-001'] }));
    await page.goto('about:blank');
    await page.goto(`/?standalone=1${address}`);
    await expect(page.locator('#welcomeTitle')).toHaveText('Open Garden plan again');
    await expect(page.locator('#welcomeCopy')).toContainText('After a restart');
    await expect(page.locator('#welcomeRetryButton')).toBeFocused();
    await expect(page.locator('#welcomePanel .welcome-actions button:visible')).toHaveText(['Open Garden plan', 'Choose another folder']);
    await expect(page.locator('#projectName')).toHaveText('Garden plan');
    await expect(page.locator('#studioHome')).toBeHidden();
    expect(await page.evaluate(() => window.__standalonePermissionRequests)).toBe(0);
    await page.locator('#welcomeRetryButton').click();
    if (destination === 'gallery') {
      await expect(page.locator('#studioHome')).toBeVisible();
      await expect(page.locator('#studioHome').getByRole('button', { name: /^Beds/ })).toBeVisible();
    } else if (destination === 'drawing') {
      await expect(page.locator('#studioCanvas')).toBeVisible();
      await expect(page.locator('[data-testid="topbar-title"]')).toHaveText('Beds');
    } else {
      await expect(page.locator('#analyticsOverview')).toBeVisible();
      await expect(page.locator('#overviewTitle')).toHaveText('Overview');
    }
    await expect(page.locator('#welcomePanel')).toBeHidden();
    expect(await page.evaluate(() => window.__standalonePermissionRequests)).toBe(1);
  });
}

test('New diagram cannot bypass a remembered folder waiting for permission', async ({ page }) => {
  await installStandaloneOpfs(page, createBundle(model), 'garden');
  await page.goto('/?standalone=1#board');
  await chooseBoardFolder(page);
  await expect(page.locator('#directoryPermissionNote')).toContainText('garden');
  await page.evaluate(() => localStorage.setItem('test-directory-permission', 'prompt'));
  await page.goto('about:blank');
  await page.goto('/?standalone=1');
  await expect(page.locator('#startNewDiagramButton')).toBeVisible();
  await page.locator('#startNewDiagramButton').click();
  await expect(page.locator('#welcomeTitle')).toHaveText('Open Harness board again');
  await expect(page.locator('#welcomeRetryButton')).toBeFocused();
  await expect(page.locator('#studioCanvas')).toBeHidden();
  await expect(page.locator('#projectName')).toHaveText('Harness board');
  expect(await page.evaluate(() => window.__standalonePermissionRequests)).toBe(0);
});

for (const missing of [
  ['BOARD.md', 'KANBAN-CONFIG.md', 'KANBAN-HISTORY.md'],
  ['KANBAN-CONFIG.md', 'KANBAN-HISTORY.md'],
]) {
  test(`lists all missing root files and retries a complete folder (${missing.length} missing)`, async ({ page }) => {
    await installStandaloneFolder(page, createBundle(model));
    await page.goto('/?standalone=1#board');
    await page.evaluate((missing) => {
      window.__standaloneMissing = new Set(missing);
      const getFileHandle = window.__standaloneDirectory.getFileHandle;
      window.__checkedRootFiles = [];
      window.__standaloneDirectory.getFileHandle = async (name, options) => {
        window.__checkedRootFiles.push(name);
        if (options?.create) throw new Error('Recovery must not create files');
        return getFileHandle(name);
      };
    }, missing);
    await chooseBoardFolder(page);
    if (missing.length === 3) {
      await expect(page.locator('#projectFolderQuestion')).toBeVisible();
      await expect(page.locator('#projectFolderQuestionCopy')).toContainText('offline-board');
      expect(await page.evaluate(() => window.__checkedRootFiles)).toEqual(['BOARD.md', 'KANBAN-CONFIG.md', 'KANBAN-HISTORY.md']);
      await expect(page.locator('#folderRecoveryPanel')).toBeHidden();
      await page.evaluate(() => window.__standaloneMissing.clear());
      await page.locator('#projectFolderAnother').click();
      await expect(page.locator('.kanban-column')).toHaveCount(5);
      await expect(page.locator('#folderRecoveryPanel')).toBeHidden();
      return;
    }
    await expect(page.locator('#welcomeTitle')).toHaveText('KANBAN-CONFIG.md is missing from offline-board');
    await expect(page.locator('#welcomeCopy')).toContainText('KANBAN-HISTORY.md is also missing');
    expect(await page.evaluate(() => [...new Set(window.__checkedRootFiles)].sort()))
      .toEqual(['BOARD.md', 'KANBAN-CONFIG.md', 'KANBAN-HISTORY.md']);
    await expect(page.locator('#folderRecoveryPanel')).toBeHidden();
    await expect(page.locator('#welcomePanel')).toBeVisible();
    await expect(page.locator('#boardToolGroup')).toBeHidden();
    await expect(page.locator('#welcomeRepairButton')).toBeHidden();
    await expect(page.locator('#welcomeNormalizeButton')).toBeHidden();
    await expect(page.locator('#welcomeRetryButton')).toBeFocused();
    await page.evaluate(() => window.__standaloneMissing.clear());
    await page.keyboard.press('Enter');
    await expect(page.locator('.kanban-column')).toHaveCount(5);
    await expect(page.locator('#folderRecoveryPanel')).toBeHidden();
  });
}

test('a remembered folder with no files ends its opening message and has no toolbar', async ({ page }) => {
  await installStandaloneOpfs(page, createBundle(model));
  await page.goto('/?standalone#board');
  await chooseBoardFolder(page);
  await expect(page.locator('#directoryPermissionNote')).toContainText('remembered-board');
  await page.evaluate(async () => {
    for (const name of ['BOARD.md', 'KANBAN-CONFIG.md', 'KANBAN-HISTORY.md']) {
      await window.__standaloneOpfsDirectory.removeEntry(name);
    }
  });
  await page.reload();
  await expect(page.locator('#welcomeTitle')).toHaveText('BOARD.md is missing from remembered-board');
  await expect(page.locator('#welcomePanel')).toBeVisible();
  await expect(page.locator('#welcomeCopy')).not.toContainText('other files');
  await expect(page.locator('#folderRecoveryPanel')).toBeHidden();
  await expect(page.locator('#boardToolGroup')).toBeHidden();
});

test('preserves edits and the save target after rejecting an incomplete replacement', async ({ page }) => {
  await installStandaloneOpfs(page, createBundle(model));
  await page.goto('/?standalone=1#board');
  await chooseBoardFolder(page);
  await expect(page.locator('.kanban-column')).toHaveCount(5);
  await openCardDialog(page, 'AO-001');
  await page.locator('#cardTitle').fill('Kept local edit');
  await page.locator('#cardPanelClose').click();
  await page.evaluate(async () => {
    const rejected = await (await navigator.storage.getDirectory())
      .getDirectoryHandle('incomplete-replacement', { create: true });
    const board = await rejected.getFileHandle('BOARD.md', { create: true });
    const writable = await board.createWritable();
    await writable.write(await (await (await window.__standaloneOpfsDirectory.getFileHandle('BOARD.md')).getFile()).text());
    await writable.close();
    window.__rejectedSource = await (await board.getFile()).text();
    window.showDirectoryPicker = async () => rejected;
    window.__standaloneWriteCalls = 0;
  });
  await chooseAnotherFolder(page);
  if (await page.locator('#appConfirmDialog').isVisible()) await page.locator('#appConfirmDialog').getByRole('button', { name: 'Leave board' }).click();
  await expect(page.locator('#folderRecoveryPanel')).toBeVisible();
  await expect(page.locator('.kanban-card').filter({ hasText: 'Kept local edit' })).toBeVisible();
  await expect(page.locator('#directoryPermissionNote')).toContainText('remembered-board');
  await page.locator('#folderRecoveryKeepButton').click();
  await expect(page.locator('#folderRecoveryPanel')).toBeHidden();
  await waitForSaved(page);
  await expect.poll(() => page.evaluate(async () => (
    await (await (await window.__standaloneOpfsDirectory.getFileHandle('BOARD.md')).getFile()).text()
  ))).toContain('Kept local edit');
  expect(await page.evaluate(async () => {
    const rejected = await (await navigator.storage.getDirectory())
      .getDirectoryHandle('incomplete-replacement');
    const names = [];
    for await (const name of rejected.keys()) names.push(name);
    return names;
  })).toEqual(['BOARD.md']);
  expect(await page.evaluate(async () => {
    const rejected = await (await navigator.storage.getDirectory()).getDirectoryHandle('incomplete-replacement');
    return (await (await rejected.getFileHandle('BOARD.md')).getFile()).text();
  })).toBe(await page.evaluate(() => window.__rejectedSource));
  await page.reload();
  await expect(page.locator('.kanban-card').filter({ hasText: 'Kept local edit' })).toBeVisible();
});

for (const failure of ['permission', 'invalid Markdown']) {
  test(`keeps ${failure} distinct from missing files and preserves the active save target`, async ({ page }) => {
    await installStandaloneFolder(page, createBundle(model));
    await page.goto('/?standalone=1#board');
    await chooseBoardFolder(page);
    await expect(page.locator('.kanban-column')).toHaveCount(5);
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardTitle').fill('Edit survives rejected replacement');
    await page.locator('#cardPanelClose').click();
    await page.evaluate((failure) => {
      window.__rejectedWrites = 0;
      window.showDirectoryPicker = async () => ({
        name: 'rejected-board',
        getFileHandle: async (name) => {
          if (failure === 'permission') {
            if (name === 'BOARD.md') throw new window.DOMException('Denied', 'NotAllowedError');
            throw new window.DOMException('Missing', 'NotFoundError');
          }
          return {
            getFile: async () => ({
              text: async () => name === 'KANBAN-CONFIG.md' ? '{invalid' : window.__standaloneSources[name],
            }),
            createWritable: async () => {
              window.__rejectedWrites += 1;
              throw new Error('Must not write to a rejected board');
            },
          };
        },
      });
    }, failure);
    await chooseAnotherFolder(page);
    if (await page.locator('#appConfirmDialog').isVisible()) await page.locator('#appConfirmDialog').getByRole('button', { name: 'Leave board' }).click();
    await expect(page.locator('#statusMessage')).toContainText(
      failure === 'permission' ? 'Your browser did not allow access to that folder' : 'KANBAN-CONFIG.md',
    );
    await expect(page.locator('#folderRecoveryPanel')).toBeHidden();
    await expect(page.locator('.kanban-card').filter({ hasText: 'Edit survives rejected replacement' }))
      .toBeVisible();
    await expect(page.locator('#boardActionsToggle')).toBeFocused();
    await waitForSaved(page);
    await expect.poll(() => page.evaluate(() => window.__standaloneSources['BOARD.md']))
      .toContain('Edit survives rejected replacement');
    expect(await page.evaluate(() => window.__rejectedWrites)).toBe(0);
  });
}

test('only replaces the saved folder after a valid open, not cancellation or an invalid bundle', async ({ page }) => {
  await installStandaloneOpfs(page, createBundle(model));
  await page.goto('/?standalone=1#board');
  await chooseBoardFolder(page);
  await expect(page.locator('#directoryPermissionNote')).toContainText('remembered-board');
  await page.evaluate(() => {
    window.showDirectoryPicker = () => new Promise((resolve, reject) => {
      window.__rejectFolderPicker = () => reject(new window.DOMException('Dismissed', 'AbortError'));
    });
  });
  await chooseAnotherFolder(page);
  await expect.poll(() => page.evaluate(() => typeof window.__rejectFolderPicker)).toBe('function');
  await expect(page.locator('#boardView')).toHaveJSProperty('inert', true);
  await expect(page.locator('#boardToolGroup')).toHaveJSProperty('inert', true);
  await page.evaluate(() => window.__rejectFolderPicker());
  await expect(page.locator('#directoryPermissionNote')).toContainText('not opened');
  await expect(page.locator('#boardView')).toHaveJSProperty('inert', false);
  await expect(page.locator('.kanban-column')).toHaveCount(5);
  await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const invalid = await root.getDirectoryHandle('invalid-board', { create: true });
    window.showDirectoryPicker = async () => invalid;
  });
  await chooseAnotherFolder(page);
  await expect(page.locator('#projectFolderQuestion')).toBeVisible();
  await expect(page.locator('#projectFolderQuestionCopy')).toContainText('invalid-board');
  await page.reload();
  await expect(page.locator('.kanban-column')).toHaveCount(5);
  await expect(page.locator('#directoryPermissionNote')).toContainText('remembered-board');
  await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const original = await root.getDirectoryHandle('remembered-board');
    const replacement = await root.getDirectoryHandle('replacement-board', { create: true });
    for (const name of ['BOARD.md', 'KANBAN-CONFIG.md', 'KANBAN-HISTORY.md']) {
      const file = await replacement.getFileHandle(name, { create: true });
      const writable = await file.createWritable();
      await writable.write(await (await (await original.getFileHandle(name)).getFile()).text());
      await writable.close();
    }
    window.showDirectoryPicker = async () => replacement;
  });
  await chooseAnotherFolder(page);
  await expect(page.locator('#directoryPermissionNote')).toContainText('replacement-board');
  await page.reload();
  await expect(page.locator('.kanban-column')).toHaveCount(5);
  await expect(page.locator('#directoryPermissionNote')).toContainText('replacement-board');
});

test('validates a saved folder again on startup and keeps an unavailable folder retryable', async ({ page }) => {
  await installStandaloneOpfs(page, createBundle(model));
  await page.goto('/?standalone=1#board');
  await chooseBoardFolder(page);
  await expect(page.locator('#directoryPermissionNote')).toContainText('remembered-board');
  await page.evaluate(async () => {
    await window.__standaloneOpfsDirectory.removeEntry('KANBAN-HISTORY.md');
  });
  await page.reload();
  await expect(page.locator('#welcomeTitle')).toHaveText('KANBAN-HISTORY.md is missing from remembered-board');
  await expect(page.locator('#welcomeRetryButton')).toHaveText('Try again');
  await expect(page.locator('#welcomeConnectButton')).toBeVisible();
  expect(await page.evaluate(() => window.__standaloneWriteCalls)).toBe(0);
});

test('presents revoked, prompt, and persistence-failure states explicitly', async ({ page }) => {
  await installStandaloneFolder(page, createBundle(model));
  await page.goto('/?standalone=1#board');
  await expect(page.locator('#directoryPermissionNote')).toContainText('dedicated folder');

  for (const permission of ['prompt', 'denied']) {
    await page.evaluate((nextPermission) => {
      window.dispatchEvent(new MessageEvent('message', {
        data: {
          type: 'directoryState',
          canChoose: true,
          canPersist: true,
          hasSavedBoard: true,
          folderName: 'remembered-board',
          permission: nextPermission,
          message: 'Folder permission needs review.',
        },
      }));
    }, permission);
    await expect(page.locator('#welcomeRetryButton')).toBeVisible();
    await expect(page.locator('#welcomeRetryButton')).toHaveText('Open remembered-board');
    await expect(page.locator('#welcomeTitle')).toHaveText('Open remembered-board again');
  }

  await page.evaluate(() => {
    window.dispatchEvent(new MessageEvent('message', {
      data: {
        type: 'directoryState',
        canChoose: true,
        canPersist: false,
        hasSavedBoard: false,
        folderName: '',
        permission: 'granted',
        message: 'This browser opened the folder but could not remember it.',
      },
    }));
  });
  await expect(page.locator('#directoryPermissionNote')).toContainText('could not remember');
  await expect(page.locator('#openSavedBoardButton')).toBeHidden();
});

test('picks a persistent browser copy without folder access, edits it and reopens its ZIP', async ({ page }) => {
  const bundle = createBundle(model);
  await page.addInitScript(() => {
    Object.defineProperty(window, 'showDirectoryPicker', { configurable: true, value: undefined });
  });
  await page.goto('/?standalone');
  await openOwn(page, 'projectPlaceDialog');
  await expect(page.locator('#projectPlaceComputer')).toContainText('Pick a ZIP copy or the files of a project');
  await expect(page.locator('#projectPlaceComputer')).toContainText('It becomes a copy in this browser');
  await expect(page.locator('#projectPlaceZipRow')).toBeHidden();
  const chooserPromise = page.waitForEvent('filechooser');
  await page.locator('#projectPlaceComputer').click();
  await (await chooserPromise).setFiles(importFiles(bundle));

  await expect(page.locator('#welcomeConnectButton')).toBeHidden();
  await expect(page.getByRole('region', { name: 'What happens next' })).toBeHidden();
  await expect(page.locator('.kanban-column')).toHaveCount(5);
  await expect(page.locator('#connectButton')).toHaveText('Open a project');
  await showBoardAction(page, '#exportBundleButton');
  await expect(page.locator('#exportBundleButton')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#saveStatePhrase')).toHaveText('Only in this browser');

  await openCardDialog(page, 'AO-001');
  await page.locator('#cardTitle').fill('Kept in the browser');
  await page.locator('#cardPanelClose').click();
  await waitForSaved(page);
  await expect(page.locator('#saveStateLabel')).toHaveText('Only in this browser');

  const downloadPromise = page.waitForEvent('download');
  await boardAction(page, '#exportBundleButton');
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe('ledgerboard-board.zip');
  const archive = await readFile(await download.path());
  const files = readStoredZip(archive);
  expect([...files.keys()]).toEqual(['BOARD.md', 'KANBAN-CONFIG.md', 'KANBAN-HISTORY.md']);
  expect(files.get('BOARD.md')).toContain('Kept in the browser');
  expect(files.get('KANBAN-HISTORY.md')).toContain('"event":"updated"');

  await page.reload();
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Kept in the browser');
  await page.locator('#startHomeLink').click();
  await expect(page.locator('#startContinue')).toBeVisible();
  await page.locator('#startContinue').click();
  await expect(page.locator('.kanban-column')).toHaveCount(5);
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Kept in the browser');
  await page.locator('#startHomeLink').click();
  await openOwn(page, 'projectPlaceDialog');
  const zipChooser = page.waitForEvent('filechooser');
  await page.locator('#projectPlaceComputer').click();
  await (await zipChooser).setFiles({ name: 'A copy.zip', mimeType: 'application/zip', buffer: archive });
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Kept in the browser');
  await expect(page.locator('#projectName')).toHaveText('Harness board (2)');
  const projects = await page.evaluate(async () => (await window.LedgerBoardProjectStorage.createStore(window.indexedDB).list()).map(({ name }) => name));
  expect(projects.sort()).toEqual(['Harness board', 'Harness board (2)']);
});

test('opens a ZIP from the quiet row when the computer card picks a folder', async ({ page }) => {
  await page.goto('/?standalone');
  await openOwn(page, 'projectPlaceDialog');
  await expect(page.locator('#projectPlaceComputer')).toContainText('Pick the folder it is in.');
  await expect(page.locator('#projectPlaceZipRow')).toBeVisible();
  const chooser = page.waitForEvent('filechooser');
  await page.locator('#projectPlaceZip').click();
  const bundle = createBundle(model);
  await (await chooser).setFiles({ name: 'A copy.zip', mimeType: 'application/zip', buffer: makeZip([
    { name: 'BOARD.md', source: bundle.boardSource },
    { name: 'KANBAN-CONFIG.md', source: bundle.configSource },
    { name: 'KANBAN-HISTORY.md', source: bundle.historySource },
  ]) });
  await expect(page.locator('.kanban-card')).toHaveCount(6);
  await expect(page.locator('#saveStatePhrase')).toHaveText('Only in this browser');
});

test('switches from a browser copy to the browser-folder adapter when a folder is selected', async ({ page }) => {
  const bundle = createBundle(model);
  await page.addInitScript(() => {
    Object.defineProperty(window, 'showDirectoryPicker', { configurable: true, value: undefined });
  });
  await page.goto('/?standalone=1#board');
  await page.locator('#importBoardFilesInput').setInputFiles(importFiles(bundle));
  await expect(page.locator('#saveStatePhrase')).toHaveText('Only in this browser');

  await page.evaluate((initial) => {
    const sources = {
      'BOARD.md': initial.boardSource,
      'KANBAN-CONFIG.md': initial.configSource,
      'KANBAN-HISTORY.md': initial.historySource,
    };
    const handles = Object.fromEntries(Object.keys(sources).map((name) => [
      name,
      {
        getFile: async () => ({ text: async () => sources[name] }),
        createWritable: async () => ({
          write: async (content) => {
            sources[name] = String(content);
          },
          close: async () => undefined,
        }),
      },
    ]));
    window.showDirectoryPicker = async () => ({
      name: 'direct-after-import',
      getFileHandle: async (name) => handles[name],
    });
    window.dispatchEvent(new MessageEvent('message', {
      data: {
        type: 'directoryState',
        canChoose: true,
        canPersist: true,
        hasSavedBoard: false,
        folderName: '',
        permission: 'unavailable',
        message: 'Direct folder selection is now available.',
      },
    }));
  }, bundle);

  await chooseAnotherFolder(page);
  await expect(page.locator('#connectButton')).toHaveAttribute('title', 'direct-after-import');
  await expect(page.locator('#statusMessage')).toContainText('Saved in the folder direct-after-import');
  await expect(page.locator('#exportBundleButton')).toBeHidden();
});

test('rejects missing, duplicate and malformed files without keeping a partial project', async ({ page }) => {
  const bundle = createBundle(model);
  await page.addInitScript(() => {
    Object.defineProperty(window, 'showDirectoryPicker', { configurable: true, value: undefined });
  });
  await page.goto('/?standalone=1#board');

  await page.locator('#importBoardFilesInput').setInputFiles(importFiles(bundle).slice(0, 2));
  await expect(page.locator('#welcomePanel')).toHaveAttribute('data-state', 'error');
  await expect(page.locator('#welcomeTitle')).toHaveText('KANBAN-HISTORY.md is missing');
  await expect(page.locator('#welcomeCopy')).toContainText('The record of changes is in that file');
  await expect(page.locator('#welcomeRetryButton')).toHaveText('Choose the files again');

  await page.locator('#importBoardFilesInput').setInputFiles([
    ...importFiles(bundle),
    { name: 'BOARD.md', mimeType: 'text/markdown', buffer: Buffer.from(bundle.boardSource) },
  ]);
  await expect(page.locator('#welcomeCopy')).toContainText('more than once');

  await page.locator('#importBoardFilesInput').setInputFiles(
    importFiles(bundle, { config: '{ invalid json' }),
  );
  await expect(page.locator('#welcomeTitle')).toContainText('KANBAN-CONFIG.md');
  await expect(page.locator('#welcomeCopy')).toContainText('The columns, people and labels');
  await expect(page.locator('#welcomeCopy')).not.toContainText(/syntaxerror|invalid json/i);
  await page.locator('#importBoardFilesInput').setInputFiles(importFiles(bundle, { board: Buffer.from([0xff, 0xfe]) }));
  await expect(page.locator('#welcomeTitle')).toHaveText('BOARD.md is not UTF-8 text.');
  await expect(page.locator('#welcomeRetryButton')).toHaveText('Choose the files again');
  await page.locator('#importBoardFilesInput').setInputFiles({
    name: 'broken.zip', mimeType: 'application/zip',
    buffer: makeZip([{ name: 'README.md', source: 'not a board' }]),
  });
  await expect(page.locator('#welcomeTitle')).toHaveText('This ZIP copy has no BOARD.md.');
  await expect(page.locator('#welcomeRetryButton')).toHaveText('Choose the files again');
  const projects = await page.evaluate(async () => (await window.LedgerBoardProjectStorage.createStore(window.indexedDB).list()).length);
  expect(projects).toBe(0);
  const retry = page.waitForEvent('filechooser');
  await page.locator('#welcomeRetryButton').click();
  await (await retry).setFiles(importFiles(bundle));
  await expect(page.locator('.kanban-column')).toHaveCount(5);
  await expect(page.locator('#saveStatePhrase')).toHaveText('Only in this browser');
});

test('opens a project ZIP dropped on the board in an unsupported browser', async ({ page }) => {
  const bundle = createBundle(model);
  await page.addInitScript(() => {
    Object.defineProperty(window, 'showDirectoryPicker', { configurable: true, value: undefined });
  });
  await page.goto('/?standalone=1#board');
  await expect(page.locator('#welcomeDropzone')).toHaveCount(0);

  const accepted = await page.evaluate((bytes) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([new Uint8Array(bytes)], 'project.zip', { type: 'application/zip' }));
    const target = document.querySelector('#boardView');
    const fire = (type) => target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer }));
    const enter = fire('dragenter');
    const over = fire('dragover');
    const drop = fire('drop');
    return [enter, over, drop];
  }, [...makeZip([
    { name: 'BOARD.md', source: bundle.boardSource },
    { name: 'KANBAN-CONFIG.md', source: bundle.configSource },
    { name: 'KANBAN-HISTORY.md', source: bundle.historySource },
  ])]);
  expect(accepted).toEqual([false, false, false]);
  await expect(page.locator('.kanban-column')).toHaveCount(5);
  await expect(page.locator('#connectButton')).toHaveText('Open a project');
  await expect(page.locator('#saveStatePhrase')).toHaveText('Only in this browser');
});

test('offers installation in the Pages shell', async ({ page }) => {
  await page.goto('/pwa/');

  await page.evaluate(() => {
    const event = new Event('beforeinstallprompt');
    event.prompt = async () => undefined;
    event.userChoice = Promise.resolve({ outcome: 'accepted', platform: 'web' });
    window.dispatchEvent(event);
  });
  await expect(page.locator('#ledgerboardInstallButton')).toBeVisible();
  await page.locator('#ledgerboardInstallButton').click();
  await expect(page.locator('#ledgerboardInstallButton')).toBeHidden();
});

test('opens the installed Pages app shell from cache while offline', async ({ page, context }) => {
  await page.goto('/pwa/');
  await page.evaluate(() => navigator.serviceWorker.ready);
  await expect.poll(
    () => page.evaluate(async () => {
      const cacheNames = await caches.keys();
      const cache = cacheNames.length ? await caches.open(cacheNames[0]) : null;
      return cache ? (await cache.keys()).map((request) => new URL(request.url).pathname).sort() : [];
    }),
  ).toEqual([
    '/pwa/404.html',
    '/pwa/about/index.html',
    '/pwa/diagram/index.html',
    '/pwa/icon-192.png',
    '/pwa/icon-512.png',
    '/pwa/index.html',
    '/pwa/manifest.webmanifest',
  ]);

  await context.setOffline(true);
  await page.reload();
  await expect(page.locator('#startHome')).toBeVisible();
  await page.evaluate(() => { window.location.hash = 'board'; });
  await expect(page.locator('#welcomePanel')).toBeHidden();
  await expect(page.locator('#boardOpenProjectButton')).toHaveText('Open a project');
  await page.locator('#startHomeLink').click();
  await expect(page.locator('#startHome')).toBeVisible();
  await page.locator('#startNewBoardButton').click();
  await expect(page.locator('#draftBoardHeading')).toBeVisible();
  await expect(page.locator('#boardActionsToggle')).toBeEnabled();
  await page.locator('#startHomeLink').click();
  await expect(page.locator('#startHome')).toBeVisible();
  await page.goto('/pwa/diagram/');
  await expect(page.locator('#diagramsView')).toBeVisible();
  await expect(page.locator('#studioHome')).toBeVisible();
  for (const route of ['/pwa/', '/pwa/?x=y', '/pwa/diagram', '/pwa/diagram/', '/pwa/about/', '/pwa/about/?x=y']) {
    const response = await page.goto(route);
    expect(response.status()).toBe(200);
    await expect(page.locator(route.includes('diagram') ? '#studioHome' : '#startHome')).toBeVisible();
  }
  const missing = await page.goto('/pwa/missing/deep/page');
  expect(missing.status()).toBe(404);
  await expect(page.getByRole('heading', { name: 'Page not found.' })).toBeVisible();
  await context.setOffline(false);
});

for (const [width, height, channel] of [[390, 844, 'release'], [320, 640, 'release'], [768, 1024, 'preview']]) {
  test(`sample Return stays pointer reachable with ${channel} notices at ${width}px`, async ({ page, context }) => {
    await page.setViewportSize({ width, height });
    await page.goto(channel === 'release' ? '/pwa-release/#example' : '/pwa/#example');
    await expect(page.locator('#sampleMeta')).toHaveText('Sample board');
    if (channel === 'release') {
      await page.evaluate(() => navigator.serviceWorker.ready);
      await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
      await context.setOffline(true);
      await page.reload();
      await expect(page.locator('#ledgerboardOfflineNotice')).toBeVisible();
    } else {
      await expect(page.locator('#ledgerboardPreviewNotice')).toBeVisible();
    }
    const reachable = async () => {
      const target = page.locator('#startHomeLink');
      await target.scrollIntoViewIfNeeded();
      return target.evaluate((button) => {
        button.scrollIntoView({ block: 'center', behavior: 'instant' });
        const rect = button.getBoundingClientRect();
        const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        return { hit: button.contains(hit), top: rect.top, bottom: rect.bottom, viewport: window.innerHeight };
      });
    };
    const board = await reachable();
    expect(board.hit).toBe(true);
    expect(board.bottom).toBeLessThanOrEqual(height);
    await returnFromSample(page);
    await expect(page.locator('#startHome')).toBeVisible();
    await page.locator('#startTogetherLink').click();
    await page.locator('[data-sample-link="AO-007"]').click();
    await expect(page.locator('#studioCanvas')).toBeVisible();
    const studio = await reachable();
    expect(studio.hit).toBe(true);
    expect(studio.bottom).toBeLessThanOrEqual(height);
    await returnFromSample(page);
    await expect(page.locator('#startHome')).toBeVisible();
  });
}

async function servedBuilds(page) {
  await page.evaluate(() => navigator.serviceWorker.ready);
  await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null)).toBe(true);
  return page.evaluate(async () => ({
    document: { ...window.LedgerBoardBuildInfo.current },
    worker: await window.LedgerBoardPwa.describeWorker(navigator.serviceWorker.controller),
  }));
}

test('marks an untagged Pages build as a preview and its worker describes the same build', async ({ page }) => {
  await page.goto('/pwa/');

  const builds = await servedBuilds(page);
  expect(builds.document).toMatchObject({ channel: 'preview', version: null, releaseUrl: null });
  expect(builds.document.revision).toMatch(/^[0-9a-f]{40}$/);
  expect(builds.worker).toEqual(builds.document);
  await expect(page.locator('#ledgerboardPreviewNotice')).toBeVisible();
  await expect(page.locator('#ledgerboardPreviewNotice')).toContainText(
    `Preview build ${builds.document.revision.slice(0, 7)}. This is not a published LedgerBoard release.`,
  );
});

test('a release Pages build reports its own version and release notes from the shell and worker', async ({ page }) => {
  await page.goto('/pwa-release/');

  const builds = await servedBuilds(page);
  expect(builds.document).toMatchObject({
    channel: 'release',
    version: '9.8.7',
    releaseUrl: 'https://github.com/LedgerBoardApp/ledgerboard/releases/tag/v9.8.7',
  });
  expect(builds.worker).toEqual(builds.document);
  await expect(page.locator('#ledgerboardPreviewNotice')).toHaveCount(0);
});

test('the standalone file without a stamp reports an unknown development build', async ({ page }) => {
  await page.goto('/?standalone');

  await expect.poll(() => page.evaluate(() => ({ ...window.LedgerBoardBuildInfo.current }))).toEqual({
    schema: 1,
    channel: 'development',
    version: null,
    revision: null,
    releaseUrl: null,
  });
});

const releaseNotes = (version) => `https://github.com/LedgerBoardApp/ledgerboard/releases/tag/v${version}`;

// Each spec gets its own service-worker scope so parallel runs never share a
// registration or a selected build.
function swapScope() {
  const info = test.info();
  return `${info.testId}-${info.repeatEachIndex}-${info.retry}`.replace(/[^\w-]/g, '-').slice(0, 80);
}

async function serveSwapBuild(page, id, build) {
  const response = await page.request.post(`/__harness/pwa-swap?id=${id}&build=${build}`);
  expect(response.status(), `The harness rejected the ${build} swap build.`).toBe(204);
}

async function waitForController(page) {
  await page.evaluate(() => navigator.serviceWorker.ready);
  await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null)).toBe(true);
}

async function openSwapScope(page, build, id = swapScope()) {
  await serveSwapBuild(page, id, build);
  await page.goto(`/pwa-swap/${id}/#board`);
  await waitForController(page);
  return id;
}

async function deployReplacement(page, id, build) {
  await serveSwapBuild(page, id, build);
  await page.evaluate(async () => (await navigator.serviceWorker.getRegistration()).update());
  await expect(page.locator('#ledgerboardUpdateNotice')).toBeVisible();
}

function runningBuild(page) {
  return page.evaluate(() => ({ ...window.LedgerBoardBuildInfo.current }));
}

async function editFirstCard(page, title) {
  await openCardDialog(page, 'AO-001');
  await page.locator('#cardTitle').fill(title);
  await page.locator('#cardPanelClose').click();
  await expect(page.locator('#unsavedIndicator')).toBeVisible();
}

for (const width of [900, 360, 320]) {
  test(`the updated confirmation keeps the version and actions separate at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const id = await openSwapScope(page, 'release-9.8.7');
    await deployReplacement(page, id, 'release-9.9.0');
    await page.locator('#ledgerboardUpdateButton').click();

    const notice = page.locator('#ledgerboardUpdatedNotice');
    await expect(notice).toContainText('now running LedgerBoard 9.9.0');
    const copy = notice.locator('p');
    const link = notice.getByRole('link', { name: "What's new in 9.9.0" });
    const dismiss = notice.getByRole('button', { name: 'Dismiss' });
    await expect(copy).toHaveText('This tab is now running LedgerBoard 9.9.0.');
    await expect(link).toHaveAttribute('href', releaseNotes('9.9.0'));
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    await expect(dismiss).toBeVisible();

    const geometry = await notice.evaluate((root) => {
      const rect = (element) => element.getBoundingClientRect();
      const copy = rect(root.querySelector('p'));
      const link = rect(root.querySelector('a'));
      const dismiss = rect(root.querySelector('button'));
      const notice = rect(root);
      return {
        copyBottom: copy.bottom,
        linkTop: link.top,
        linkBottom: link.bottom,
        linkLeft: link.left,
        linkRight: link.right,
        dismissTop: dismiss.top,
        dismissLeft: dismiss.left,
        dismissRight: dismiss.right,
        dismissBottom: dismiss.bottom,
        noticeLeft: notice.left,
        noticeRight: notice.right,
        noticeTop: notice.top,
        noticeBottom: notice.bottom,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
      };
    });
    expect(geometry.noticeLeft).toBeGreaterThanOrEqual(8);
    expect(geometry.noticeRight).toBeLessThanOrEqual(geometry.viewportWidth - 8);
    expect(geometry.noticeTop).toBeGreaterThanOrEqual(8);
    expect(geometry.noticeBottom).toBeLessThanOrEqual(geometry.viewportHeight - 8);
    expect(geometry.linkTop - geometry.copyBottom).toBeGreaterThanOrEqual(8);
    expect(geometry.linkLeft).toBeGreaterThanOrEqual(geometry.noticeLeft + 8);
    expect(geometry.dismissRight).toBeLessThanOrEqual(geometry.noticeRight - 8);
    expect(geometry.dismissBottom).toBeLessThanOrEqual(geometry.noticeBottom - 8);
    if (width <= 420) {
      expect(geometry.dismissTop - geometry.linkBottom).toBeGreaterThanOrEqual(8);
    } else {
      expect(geometry.dismissLeft - geometry.linkRight).toBeGreaterThanOrEqual(8);
    }

    await expect(page.getByRole('region', { name: 'LedgerBoard updated' })).toBeVisible();
    await expect(notice.getByRole('heading', { name: 'LedgerBoard updated' })).toBeVisible();
    await link.focus();
    await expect(link).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(dismiss).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(notice).toBeHidden();
    await expect(page.locator('#boardActionsToggle')).toBeFocused();
  });
}

test('the updated confirmation omits unavailable release notes and keeps dismissal reachable', async ({ page }) => {
  const id = await openSwapScope(page, 'release-9.8.7');
  await deployReplacement(page, id, 'preview');
  await page.locator('#ledgerboardUpdateButton').click();

  const notice = page.getByRole('region', { name: 'LedgerBoard updated' });
  await expect(notice.locator('p')).toHaveText(/^This tab is now running LedgerBoard preview [0-9a-f]{7}\.$/);
  await expect(notice.getByRole('link')).toHaveCount(0);
  await expect(notice.getByRole('button', { name: 'Dismiss' })).toBeVisible();
  await notice.getByRole('button', { name: 'Dismiss' }).click();
  await expect(notice).toBeHidden();
  await expect(page.locator('#boardActionsToggle')).toBeFocused();
});

test('About on the Pages shell names the running build and links only a release to its notes', async ({ page }) => {
  await page.goto('/pwa-release/');
  await page.locator('#tourBuildButton').click();
  await expect(page.locator('#aboutVersion')).toHaveText('LedgerBoard 9.8.7');
  await expect(page.locator('#aboutChannel')).toContainText('published LedgerBoard 9.8.7 release');
  await expect(page.getByRole('link', { name: "What's new in this version" }))
    .toHaveAttribute('href', releaseNotes('9.8.7'));

  await page.goto('/pwa/');
  await page.locator('#tourBuildButton').click();
  await expect(page.locator('#aboutVersion')).toHaveText(/^LedgerBoard preview [0-9a-f]{7}$/);
  await expect(page.locator('#aboutChannel')).toContainText('not a published LedgerBoard release');
  await expect(page.locator('#aboutWhatsNewLink')).toBeHidden();
});

test('Home keeps Pages update controls and focus reachable in dark mode', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  const id = swapScope();
  await serveSwapBuild(page, id, 'release-9.8.7');
  await page.goto(`/pwa-swap/${id}/`);
  await waitForController(page);
  await expect(page.locator('#startHome')).toBeVisible();
  await page.locator('#startThemeButton').click();
  await deployReplacement(page, id, 'release-9.9.0');
  await expect(page.locator('#tourBuildButton')).toHaveAttribute('aria-label', 'About this build (update available)');
  const notice = page.locator('#ledgerboardUpdateNotice');
  expect(await notice.evaluate((node) => getComputedStyle(node).backgroundColor)).toBe('oklch(0.252 0.018 290)');
  await page.locator('#ledgerboardUpdateLaterButton').click();
  await expect(page.locator('#tourBuildButton')).toBeFocused();
  await page.locator('#tourBuildButton').click();
  await expect(page.getByRole('dialog', { name: 'About LedgerBoard' })).toBeVisible();
  await expect(page.locator('#aboutUpdateButton')).toHaveText('Reload to update');
});

test('a connected board keeps app updates discoverable in Board actions', async ({ page }) => {
  await installStandaloneOpfs(page, createBundle(model));
  const id = await openSwapScope(page, 'release-9.8.7');
  await chooseBoardFolder(page);
  await expect(page.locator('.kanban-column')).toHaveCount(5);
  await deployReplacement(page, id, 'release-9.9.0');
  await page.locator('#ledgerboardUpdateLaterButton').click();
  await expect(page.locator('#boardActionsToggle')).toBeFocused();
  await expect(page.locator('#boardActionsToggle')).toHaveAttribute('aria-label', 'Harness board, project menu (update available)');
  await page.locator('#boardActionsToggle').click();
  await expect(page.locator('#aboutButton')).toBeVisible();
  await boardAction(page, '#aboutButton');
  await expect(page.getByRole('dialog', { name: 'About LedgerBoard' })).toBeVisible();
  await expect(page.locator('#aboutUpdateButton')).toHaveText('Reload to update');
});

test('installs a real replacement build, defers it with Later, and resumes it from About', async ({ page, context }) => {
  const id = await openSwapScope(page, 'release-9.8.7');
  // The first installation is not an update and must not prompt.
  await expect(page.locator('#ledgerboardUpdateNotice')).toBeHidden();

  await deployReplacement(page, id, 'release-9.9.0');
  const notice = page.getByRole('region', { name: 'Update available' });
  await expect(notice).toContainText('LedgerBoard 9.9.0 is ready. You are using LedgerBoard 9.8.7.');
  await expect(notice.getByRole('link', { name: "What's new in 9.9.0" }))
    .toHaveAttribute('href', releaseNotes('9.9.0'));
  await expect(page.locator('#ledgerboardUpdateButton')).toHaveText('Reload to update');

  await page.locator('#ledgerboardUpdateLaterButton').click();
  await expect(page.locator('#ledgerboardUpdateNotice')).toBeHidden();
  await expect(page.locator('#boardActionsToggle')).toBeFocused();
  await expect(page.locator('#aboutButton')).toHaveAttribute('aria-label', 'About LedgerBoard (update available)');
  await expect(page.locator('#welcomeConnectButton')).toBeEnabled();
  expect(await runningBuild(page)).toMatchObject({ version: '9.8.7' });

  await boardAction(page, '#aboutButton');
  await expect(page.locator('#aboutVersion')).toHaveText('LedgerBoard 9.8.7');
  await expect(page.locator('#aboutUpdateCopy')).toContainText('LedgerBoard 9.9.0 is ready');
  await page.locator('#aboutUpdateButton').click();

  await expect(page.locator('#ledgerboardUpdatedNotice')).toContainText('now running LedgerBoard 9.9.0');
  expect(await runningBuild(page)).toMatchObject({ channel: 'release', version: '9.9.0' });
  await boardAction(page, '#aboutButton');
  await expect(page.locator('#aboutVersion')).toHaveText('LedgerBoard 9.9.0');
  await expect(page.locator('#aboutUpdate')).toBeHidden();

  await expect.poll(() => page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready;
    return Boolean(registration.active?.state === 'activated' && navigator.serviceWorker.controller === registration.active
      && await caches.match(new URL('index.html', window.location.href).href));
  })).toBe(true);
  await context.setOffline(true);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.locator('#kanbanBoard')).toBeVisible();
  expect(await runningBuild(page)).toMatchObject({ version: '9.9.0' });
  await context.setOffline(false);
});

test('Save and reload waits for a confirmed save and keeps the remembered folder', async ({ page }) => {
  await installStandaloneOpfs(page, createBundle(model));
  const id = await openSwapScope(page, 'release-9.8.7');
  await chooseBoardFolder(page);
  await expect(page.locator('.kanban-column')).toHaveCount(5);
  await expect(page.locator('#directoryPermissionNote')).toContainText('remembered-board');
  await holdOrdinaryAutosave(page);
  await editFirstCard(page, 'Saved before the update');

  await deployReplacement(page, id, 'release-9.9.0');
  await expect(page.locator('#ledgerboardUpdateButton')).toHaveText('Save and reload');
  await page.locator('#ledgerboardUpdateButton').click();
  // The reload waits until the reviewed write is confirmed.
  await expect(page.locator('#ledgerboardUpdateStatus')).toContainText('Saving your changes');
  expect(await runningBuild(page)).toMatchObject({ version: '9.8.7' });
  await confirmReviewed(page);

  await expect(page.locator('#ledgerboardUpdatedNotice')).toContainText('now running LedgerBoard 9.9.0');
  const saved = await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const directory = await root.getDirectoryHandle('remembered-board');
    return (await (await directory.getFileHandle('BOARD.md')).getFile()).text();
  });
  expect(saved).toContain('Saved before the update');
  // The updated tab resumes the remembered folder on load, so the saved edit is back on screen.
  await expect(page.locator('#directoryPermissionNote')).toContainText('remembered-board');
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Saved before the update');
  await expect(page.locator('#unsavedIndicator')).toBeHidden();
});

test('a failed save keeps the board open and the update waiting', async ({ page }) => {
  await installStandaloneFolder(page, createBundle(model), 'offline-board', ['BOARD.md']);
  const id = await openSwapScope(page, 'release-9.8.7');
  await chooseBoardFolder(page);
  await holdOrdinaryAutosave(page);
  await editFirstCard(page, 'Kept when the save fails');

  await deployReplacement(page, id, 'release-9.9.0');
  await page.locator('#ledgerboardUpdateButton').click();
  await confirmReviewed(page);

  await expect(page.locator('#ledgerboardUpdateStatus')).toContainText('not saved, so this tab did not reload');
  await expect(page.locator('#ledgerboardUpdateStatus')).toContainText('The update is still waiting.');
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Kept when the save fails');
  expect(await runningBuild(page)).toMatchObject({ version: '9.8.7' });
});

test('an update waits for an unsaved external diagram but not for a persistent board copy', async ({ page }) => {
  const bundle = createBundle(model);
  await page.addInitScript(() => {
    Object.defineProperty(window, 'showDirectoryPicker', { configurable: true, value: undefined });
    Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined });
  });
  const id = await openSwapScope(page, 'release-9.8.7');
  await page.locator('#importBoardFilesInput').setInputFiles(importFiles(bundle));
  await editFirstCard(page, 'Kept before the update');
  await waitForSaved(page);
  await expect(page.locator('#saveStateLabel')).toHaveText('Only in this browser');

  const diagramsTab = page.locator('#startDiagramsLink');
  await expect(diagramsTab).toBeInViewport({ ratio: 1 });
  await diagramsTab.click();
  // An explicitly unsaved drawing remains a separate download-only copy.
  await page.evaluate(async () => {
    const { editor, store } = window.LedgerBoardStudio;
    await editor.createNew({ draft: true });
    store.addNode({ text: 'Kept separately from the board' });
  });
  await deployReplacement(page, id, 'release-9.9.0');
  await expect(page.locator('#ledgerboardUpdateButton')).toHaveText('Save the diagram first');
  await page.getByTestId('topbar-save').click();
  const diagramDownload = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: 'Download .ledgerdraw copy' }).click();
  const diagram = readDiagram(await readFile(await (await diagramDownload).path(), 'utf8'));
  expect(Object.values(diagram.document.pages.p1.objects).map(({ text }) => text)).toEqual(['Kept separately from the board']);
  await expect(page.locator('#ledgerboardUpdateButton')).toHaveText('Save the diagram first');
  await page.locator('#studioBanners [data-banner="download"]').getByRole('button', { name: 'I kept the file' }).click();
  await page.locator('#startBoardLink').click();
  await expect(page.locator('#ledgerboardUpdateButton')).toHaveText('Reload to update');
  await expect(page.locator('.kanban-column')).toHaveCount(5);
  expect(await runningBuild(page)).toMatchObject({ version: '9.8.7' });

  await page.locator('#ledgerboardUpdateButton').click();
  await expect(page.locator('#ledgerboardUpdatedNotice')).toContainText('now running LedgerBoard 9.9.0');
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Kept before the update');
});
test('an update from a Draw-era worker drops its cached Draw page and opens the board at old Draw URLs', async ({ page }) => {
  const id = await openSwapScope(page, 'draw-era');
  const cachedPaths = () => page.evaluate(async () => {
    const paths = [];
    for (const name of await caches.keys()) {
      for (const request of await (await caches.open(name)).keys()) paths.push(new URL(request.url).pathname);
    }
    return paths.sort();
  });
  await expect.poll(cachedPaths).toContain(`/pwa-swap/${id}/draw/index.html`);

  await deployReplacement(page, id, 'release-9.9.0');
  await page.locator('#ledgerboardUpdateButton').click();
  await expect(page.locator('#ledgerboardUpdatedNotice')).toContainText('now running LedgerBoard 9.9.0');
  await expect.poll(cachedPaths).toEqual([
    `/pwa-swap/${id}/404.html`,
    `/pwa-swap/${id}/about/index.html`,
    `/pwa-swap/${id}/diagram/index.html`,
    `/pwa-swap/${id}/icon-192.png`,
    `/pwa-swap/${id}/icon-512.png`,
    `/pwa-swap/${id}/index.html`,
    `/pwa-swap/${id}/manifest.webmanifest`,
  ]);

  for (const path of ['draw', 'draw/', 'draw/index.html']) {
    await page.goto(`/pwa-swap/${id}/${path}`);
    await expect(page.locator('#kanbanBoard')).toBeVisible();
    await expect(page.locator('#drawView')).toHaveCount(0);
    expect(await runningBuild(page)).toMatchObject({ version: '9.9.0' });
  }
});

test('activating an update in one tab never reloads another tab that is still editing', async ({ context }) => {
  const editing = await context.newPage();
  await installStandaloneFolder(editing, createBundle(model));
  const id = await openSwapScope(editing, 'release-9.8.7');
  await chooseBoardFolder(editing);
  await holdOrdinaryAutosave(editing);
  await editFirstCard(editing, 'Still editing in the other tab');
  await editing.evaluate(() => {
    window.__originalDocument = true;
  });
  const updating = await context.newPage();
  await updating.goto(`/pwa-swap/${id}/`);
  await waitForController(updating);

  await deployReplacement(editing, id, 'release-9.9.0');
  await expect(updating.locator('#ledgerboardUpdateNotice')).toBeVisible();
  await updating.locator('#ledgerboardUpdateButton').click();
  await expect(updating.locator('#ledgerboardUpdatedNotice')).toContainText('now running LedgerBoard 9.9.0');

  await expect(editing.locator('#ledgerboardUpdateCopy')).toContainText('Another LedgerBoard tab already switched to it');
  await expect(editing.locator('#ledgerboardUpdateButton')).toHaveText('Save and reload');
  expect(await editing.evaluate(() => window.__originalDocument)).toBe(true);
  expect(await runningBuild(editing)).toMatchObject({ version: '9.8.7' });
  await expect(editing.locator('[data-card-id="AO-001"]')).toContainText('Still editing in the other tab');
});

for (const { build, copy, notes } of [
  {
    build: 'release-9.8.6',
    copy: 'LedgerBoard 9.8.6 is ready to replace LedgerBoard 9.8.7. It is an earlier version',
    notes: '9.8.6',
  },
  { build: 'preview', copy: /^LedgerBoard preview [0-9a-f]{7} is ready\. You are using LedgerBoard 9\.8\.7\.$/ },
  { build: 'legacy', copy: 'A LedgerBoard update is ready. You are using LedgerBoard 9.8.7.' },
]) {
  test(`describes a ${build} replacement without calling it newer`, async ({ page }) => {
    const id = await openSwapScope(page, 'release-9.8.7');
    await deployReplacement(page, id, build);
    if (build === 'legacy') {
      // A worker without build metadata never answers, so no version is guessed.
      await expect.poll(
        () => page.evaluate(() => window.LedgerBoardPwa.describeWorker(window.LedgerBoardPwa.waitingWorker())),
        { timeout: 10_000 },
      ).toBeNull();
    }

    const updateCopy = page.locator('#ledgerboardUpdateCopy');
    if (typeof copy === 'string') {
      await expect(updateCopy).toContainText(copy);
    } else {
      await expect(updateCopy).toHaveText(copy);
    }
    await expect(updateCopy).not.toContainText(/newer/i);
    if (notes) {
      await expect(page.locator('#ledgerboardUpdateWhatsNew')).toHaveAttribute('href', releaseNotes(notes));
    } else {
      await expect(page.locator('#ledgerboardUpdateWhatsNew')).toBeHidden();
    }
  });
}

test('a rollback reloads into the earlier build it described', async ({ page }) => {
  const id = await openSwapScope(page, 'release-9.8.7');
  await deployReplacement(page, id, 'release-9.8.6');
  await page.locator('#ledgerboardUpdateButton').click();
  await expect(page.locator('#ledgerboardUpdatedNotice')).toContainText('now running LedgerBoard 9.8.6');
  expect(await runningBuild(page)).toMatchObject({ version: '9.8.6' });
});

test('a failed activation keeps the current build running and offers a retry', async ({ page }) => {
  test.setTimeout(60_000);
  await page.addInitScript(() => {
    window.__blockActivation = true;
    const postMessage = window.ServiceWorker.prototype.postMessage;
    window.ServiceWorker.prototype.postMessage = function blockSkipWaiting(message, ...rest) {
      if (message === 'SKIP_WAITING' && window.__blockActivation) return undefined;
      return postMessage.call(this, message, ...rest);
    };
  });
  const id = await openSwapScope(page, 'release-9.8.7');
  await deployReplacement(page, id, 'release-9.9.0');
  await page.locator('#ledgerboardUpdateButton').click();

  await expect(page.locator('#ledgerboardUpdateStatus')).toContainText(
    'did not activate, so this tab is still running LedgerBoard 9.8.7',
    { timeout: 20_000 },
  );
  await expect(page.locator('#ledgerboardUpdateButton')).toHaveText('Retry update');
  expect(await runningBuild(page)).toMatchObject({ version: '9.8.7' });

  await page.evaluate(() => {
    window.__blockActivation = false;
  });
  await page.locator('#ledgerboardUpdateButton').click();
  await expect(page.locator('#ledgerboardUpdatedNotice')).toContainText('now running LedgerBoard 9.9.0');
});
