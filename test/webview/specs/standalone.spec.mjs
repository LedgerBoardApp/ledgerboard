import { createRequire } from 'node:module';

import { expect, test } from '@playwright/test';

import { createBundle } from '../harness/bundle.mjs';
import { openCardDialog } from './helpers.mjs';

const require = createRequire(import.meta.url);
const model = require('../../../src/webview/board-model.js');

async function installStandaloneFolder(page, initial, name = 'offline-board') {
  await page.addInitScript((initial) => {
    const sources = {
      'BOARD.md': initial.bundle.boardSource,
      'KANBAN-CONFIG.md': initial.bundle.configSource,
      'KANBAN-HISTORY.md': initial.bundle.historySource,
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
    window.__standaloneSources = sources;
    window.showDirectoryPicker = async () => ({
      name: initial.name,
      getFileHandle: async (name) => {
        if (!handles[name]) throw new window.DOMException(`${name} missing`, 'NotFoundError');
        return handles[name];
      },
    });
  }, { bundle: initial, name });
}

async function installStandaloneOpfs(page, initial, name = 'remembered-board') {
  await page.addInitScript((initial) => {
    window.showDirectoryPicker = async () => {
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

test('opens, styles, edits, and saves a local Markdown bundle without companion assets', async ({ page }) => {
  const bundle = createBundle(model);
  const assetRequests = [];
  page.on('request', (request) => {
    if (request.resourceType() !== 'document') assetRequests.push(request.url());
  });
  await installStandaloneFolder(page, bundle);
  await page.goto('/?standalone=1');
  await expect(page.locator('#welcomePanel')).toBeVisible();
  await expect(page.locator('#welcomeConnectButton')).toHaveText('Choose board folder');
  const presentation = await page.locator('#appShell').evaluate((element) => {
    const styles = getComputedStyle(element);
    return { background: styles.backgroundColor, color: styles.color };
  });
  expect(presentation.background).not.toBe(presentation.color);
  expect(assetRequests).toEqual([]);

  await page.locator('#welcomeConnectButton').click();
  await expect(page.locator('.kanban-column')).toHaveCount(5);
  await expect(page.locator('#connectButton')).toHaveText('offline-board');

  await openCardDialog(page, 'AO-001');
  await page.locator('#cardTitle').fill('Saved in the air-gapped board');
  await page.locator('#submitCardButton').click();
  await page.locator('#saveButton').click();
  await expect(page.locator('#saveState')).toHaveAttribute('data-state', 'saved');

  const saved = await page.evaluate(() => ({ ...window.__standaloneSources }));
  expect(saved['BOARD.md']).toContain('Saved in the air-gapped board');
  expect(saved['KANBAN-HISTORY.md']).toContain('"event":"updated"');
});

test('duplicates a ticket and records its source in a local Markdown bundle', async ({ page }) => {
  const bundle = createBundle(model);
  await installStandaloneFolder(page, bundle);
  await page.goto('/?standalone=1');
  await page.locator('#welcomeConnectButton').click();

  await page.locator('[data-card-id="AO-001"]').click({ button: 'right' });
  await page.locator('#duplicateCardActionButton').click();
  await expect(page.locator('[data-card-id="AO-007"]')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.locator('#saveButton').click();
  await expect(page.locator('#saveState')).toHaveAttribute('data-state', 'saved');

  const saved = await page.evaluate(() => ({ ...window.__standaloneSources }));
  expect(saved['BOARD.md']).toContain('AO-007 — Confirm research themes (Copy)');
  expect(saved['KANBAN-HISTORY.md']).toContain('"duplicatedFrom":"AO-001"');

  await page.locator('#reloadButton').click();
  await expect(page.locator('[data-card-id="AO-007"]')).toContainText('Confirm research themes (Copy)');
});

test('normalizes a repairable board in the selected standalone folder', async ({ page }) => {
  const bundle = createBundle(model);
  bundle.boardSource = bundle.boardSource.replace(
    '    - **Assignee:** maya-chen\n\n- [ ] AO-002',
    '    - **Assignee:** maya-chen\n- [ ] AO-002',
  );
  await installStandaloneFolder(page, bundle, 'repairable-board');

  await page.goto('/?standalone=1');
  await page.locator('#welcomeConnectButton').click();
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
  await page.goto('/?standalone=1');

  await page.locator('#welcomeConnectButton').click();
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText(payload);
  await expect(page.locator('#kanbanBoard img')).toHaveCount(0);
  expect(await page.evaluate(() => window.__boardExecuted)).toBeUndefined();
  expect(await page.evaluate(() => document.querySelectorAll('[onerror]').length)).toBe(0);
});

test('remembers only the selected directory handle and disconnects without deleting files', async ({ page }) => {
  const bundle = createBundle(model);
  await installStandaloneOpfs(page, bundle);
  await page.goto('/?standalone=1');
  await page.locator('#welcomeConnectButton').click();
  await expect(page.locator('.kanban-column')).toHaveCount(5);
  await expect(page.locator('#disconnectBoardButton')).toBeVisible();

  const stored = await page.evaluate(() => new Promise((resolve, reject) => {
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
  }));
  expect(stored).toEqual({ keys: ['handle'], kind: 'directory' });

  await page.reload();
  await expect(page.locator('#openSavedBoardButton')).toBeVisible();
  await expect(page.locator('#directoryPermissionNote')).toContainText('remembered-board');
  await page.locator('#openSavedBoardButton').click();
  await expect(page.locator('.kanban-column')).toHaveCount(5);

  await page.locator('#disconnectBoardButton').click();
  await expect(page.locator('#welcomePanel')).toBeVisible();
  await expect(page.locator('#openSavedBoardButton')).toBeHidden();
  const filesRemain = await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const directory = await root.getDirectoryHandle('remembered-board');
    const file = await directory.getFileHandle('BOARD.md');
    return (await file.getFile()).text();
  });
  expect(filesRemain).toContain('Confirm research themes');
  const savedHandle = await page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open('ledgerboard-standalone', 1);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const transaction = request.result.transaction('directory', 'readonly');
      const read = transaction.objectStore('directory').get('selected-directory');
      read.onerror = () => reject(read.error);
      read.onsuccess = () => resolve(read.result ?? null);
    };
  }));
  expect(savedHandle).toBeNull();
});

test('remembers a repairable folder after normalization succeeds', async ({ page }) => {
  const bundle = createBundle(model);
  bundle.boardSource = bundle.boardSource.replace(
    '    - **Assignee:** maya-chen\n\n- [ ] AO-002',
    '    - **Assignee:** maya-chen\n- [ ] AO-002',
  );
  await installStandaloneOpfs(page, bundle, 'repaired-remembered-board');
  await page.goto('/?standalone=1');
  await page.locator('#welcomeConnectButton').click();
  await expect(page.locator('#welcomeNormalizeButton')).toBeVisible();
  await page.locator('#welcomeNormalizeButton').click();
  await expect(page.locator('.kanban-column')).toHaveCount(5);

  await page.reload();
  await expect(page.locator('#openSavedBoardButton')).toBeVisible();
  await expect(page.locator('#directoryPermissionNote')).toContainText('repaired-remembered-board');
  await page.locator('#openSavedBoardButton').click();
  await expect(page.locator('.kanban-column')).toHaveCount(5);
});

test('presents revoked, prompt, and persistence-failure states explicitly', async ({ page }) => {
  await installStandaloneFolder(page, createBundle(model));
  await page.goto('/?standalone=1');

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
    await expect(page.locator('#openSavedBoardButton')).toBeVisible();
    await expect(page.locator('#openSavedBoardButton')).toContainText('Reauthorize');
    await expect(page.locator('#directoryPermissionNote')).toContainText('needs review');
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

test('offers installation and exposes a save-first update action in the Pages shell', async ({ page }) => {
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

  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent('ledgerboard-pwa-update-available'));
  });
  await expect(page.locator('#ledgerboardUpdateNotice')).toBeVisible();
  await expect(page.locator('#ledgerboardUpdateNotice')).toContainText('Save any pending changes');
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
    '/pwa/',
    '/pwa/icon-192.png',
    '/pwa/icon-512.png',
    '/pwa/index.html',
    '/pwa/manifest.webmanifest',
  ]);

  await context.setOffline(true);
  await page.reload();
  await expect(page.locator('#welcomePanel')).toBeVisible();
  await expect(page.locator('#welcomeConnectButton')).toHaveText('Choose board folder');
  await context.setOffline(false);
});
