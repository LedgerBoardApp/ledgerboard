import { createRequire } from 'node:module';

import { expect, test } from '@playwright/test';

import { authorizeDiagramFolder, installDiagramFolder, readDiagramFolder, seedDiagramFolder } from '../../fixtures/diagram-folder-fixture.mjs';
import { startHarness } from '../harness/server.mjs';
import { diagramSource } from './studio-chrome-fixture.mjs';
import { drawRectangle } from './studio-persistence-helpers.mjs';

const require = createRequire(import.meta.url);
const { CURRENT_CONFIG, EMPTY_BOARD, HISTORY } = require('../../fixtures/board-fixtures.js');
const start = (page) => page.locator('#startHome');
const workspace = (page) => page.getByRole('navigation', { name: 'Workspace' });

async function withHostedPage(run) {
  const hosted = await startHarness(0, { pagesRoot: true });
  try {
    await run(hosted.url);
  } finally {
    await hosted.close();
  }
}

async function trackDiagramTree(page) {
  await page.addInitScript(() => {
    window.__startDiagramTreeRequests = 0;
    let acquire;
    Object.defineProperty(window, 'acquireVsCodeApi', {
      configurable: true,
      get: () => acquire,
      set(value) {
        let api;
        acquire = () => {
          if (api) return api;
          api = value();
          const post = api.postMessage.bind(api);
          api.postMessage = (message) => {
            if (message.type === 'diagramTree') window.__startDiagramTreeRequests += 1;
            return post(message);
          };
          return api;
        };
      },
    });
  });
}

async function diagramTreeRequests(page) {
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  return page.evaluate(() => window.__startDiagramTreeRequests);
}

async function rememberDiagram(page, base) {
  await installDiagramFolder(page);
  await page.goto(base);
  await seedDiagramFolder(page, [{ path: 'Remembered diagram.ledgerdraw', source: diagramSource('remembered', 'Remembered diagram') }]);
  await authorizeDiagramFolder(page);
}

async function clickArtwork(page, index) {
  const art = start(page).locator('.choice').nth(index).locator('.art');
  await expect(art).toBeVisible();
  const bounds = await art.boundingBox();
  await page.mouse.click(bounds.x + bounds.width * 0.2, bounds.y + bounds.height * 0.3);
}

async function workspaceHeader(page) {
  const header = page.locator('#startHeader');
  const brand = page.locator('#startBrand');
  const nav = workspace(page);
  const guide = page.locator('#startGuideButton');
  const theme = page.locator('#startThemeButton');
  await expect(header).toBeVisible();
  await expect(brand).toBeVisible();
  await expect(nav).toBeVisible();
  await expect(guide).toBeVisible();
  await expect(theme).toBeVisible();
  const [box, logo, icon, links, help, mode] = await Promise.all([
    header.boundingBox(), brand.boundingBox(), brand.locator('svg').boundingBox(),
    nav.boundingBox(), guide.boundingBox(), theme.boundingBox(),
  ]);
  return {
    box, logo, icon, links, help, mode,
    brandText: await brand.locator('span').isVisible(),
    guideText: await guide.locator('span').isVisible(),
  };
}

test('the standalone entry shows only the approved choices and a working guide', async ({ page }) => {
  await page.goto('/?standalone');
  await expect(start(page)).toBeVisible();
  await expect(start(page).getByRole('heading', { name: 'Plan it. Draw it.' })).toBeVisible();
  await expect(page).toHaveTitle('LedgerBoard · Start');
  await expect(start(page).getByRole('heading', { name: 'Kanban board' })).toBeVisible();
  await expect(start(page).getByRole('heading', { name: 'Diagram studio' })).toBeVisible();
  await expect(start(page).getByRole('button', { name: 'New board' })).toBeVisible();
  await expect(start(page).getByRole('button', { name: 'Open folder' })).toBeVisible();
  await expect(start(page).getByRole('button', { name: 'New diagram' })).toBeVisible();
  await expect(start(page).getByRole('button', { name: 'Open file' })).toBeVisible();
  await expect(page.locator('#appShell')).toBeHidden();
  await expect(workspace(page)).toBeHidden();
  await expect(page.locator('#startWhyButton')).toBeVisible();

  await page.locator('#startGuideButton').click();
  const guide = page.getByRole('dialog', { name: 'Quick guide' });
  await expect(guide).toBeVisible();
  await expect(guide).toContainText('without a board');
  await expect(guide).toContainText('folder and its subfolders');
  await page.keyboard.press('Escape');
  await expect(page.locator('#startGuideButton')).toBeFocused();
  await start(page).getByRole('link', { name: 'See how they work together' }).click();
  await expect(page.locator('#boardTitle')).toHaveText('Website launch');
  await expect(page.locator('[data-sample-link="AO-007"]')).toBeVisible();
  await page.locator('#sampleReturn').click();
  await page.goto('/?standalone#together');
  await expect(page.getByRole('dialog', { name: 'How they work together' })).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'How they work together' })).toContainText('linked diagram');
  await expect(page).toHaveURL(/#together$/);
  await page.keyboard.press('Escape');
  await page.goto('/?standalone#about');
  await expect(page.locator('#marketing')).toBeVisible();
  await expect(page).toHaveURL(/#about$/);
});

test('both full illustrations launch their primary action without stealing independent or keyboard actions', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/?standalone');
  await clickArtwork(page, 0);
  await expect(page.locator('#draftBoardHeading')).toBeVisible();
  await workspace(page).getByRole('link', { name: 'Home' }).click();
  await page.locator('#startOpenFolderButton').click();
  await expect(page.getByRole('dialog', { name: 'Open a board folder' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.locator('#startNewBoardButton').focus();
  await page.keyboard.press('Space');
  await expect(page.locator('#draftBoardHeading')).toBeVisible();
  await workspace(page).getByRole('link', { name: 'Home' }).click();

  await clickArtwork(page, 1);
  await expect(page.locator('#studioCanvas')).toBeVisible();
  await workspace(page).getByRole('link', { name: 'Home' }).click();
  await page.evaluate(() => {
    window.showOpenFilePicker = async () => [{
      name: 'Secondary action.ledgerdraw',
      kind: 'file',
      getFile: async () => new File([window.__startDiagramSource], 'Secondary action.ledgerdraw'),
    }];
  });
  await page.evaluate((source) => { window.__startDiagramSource = source; }, diagramSource('secondary-action', 'Secondary action'));
  await page.locator('#startOpenFileButton').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('topbar-title')).toHaveText('Secondary action');
  await workspace(page).getByRole('link', { name: 'Home' }).click();
  await page.locator('#startNewDiagramButton').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('topbar-title')).toHaveText('Untitled diagram');
});

test('the folder guide queued close preserves a later focus and Escape still restores its opener', async ({ page }) => {
  await page.goto('/?standalone');
  await page.locator('#startOpenFolderButton').click();
  await page.evaluate(async () => {
    const dialog = document.getElementById('startGuideDialog');
    const closed = new Promise((resolve) => dialog.addEventListener('close', resolve, { once: true }));
    dialog.close();
    document.getElementById('startNewBoardButton').focus();
    await closed;
  });
  await expect(page.locator('#startNewBoardButton')).toBeFocused();
  await page.keyboard.press('Space');
  await expect(page.locator('#draftBoardHeading')).toBeVisible();
  await workspace(page).getByRole('link', { name: 'Home' }).click();
  await page.locator('#startOpenFolderButton').click();
  await page.evaluate(() => {
    window.__folderClosed = new Promise((resolve) => document.getElementById('startGuideDialog')
      .addEventListener('close', resolve, { once: true }));
  });
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.__folderClosed);
  await expect(page.locator('#startOpenFolderButton')).toBeFocused();
});

test('the illustration hit areas remain full at narrow widths', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/?standalone');
  for (const [index, primary, destination] of [
    [0, 'startNewBoardButton', '#draftBoardHeading'],
    [1, 'startNewDiagramButton', '#studioCanvas'],
  ]) {
    const art = start(page).locator('.choice').nth(index).locator('.art');
    await art.scrollIntoViewIfNeeded();
    const bounds = await art.boundingBox();
    for (const [x, y] of [[0.15, 0.15], [0.8, 0.75]]) {
      expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.id, {
        x: bounds.x + bounds.width * x,
        y: bounds.y + bounds.height * y,
      })).toBe(primary);
    }
    await clickArtwork(page, index);
    await expect(page.locator(destination)).toBeVisible();
    await workspace(page).getByRole('link', { name: 'Home' }).click();
    await expect(start(page)).toBeVisible();
  }
});

test('standalone diagram entry aliases are valid and malformed IDs still warn', async ({ page }) => {
  for (const address of ['/?standalone#diagrams', '/?standalone#diagram', '/pwa/diagram/#diagrams', '/pwa/diagram/#diagram']) {
    await page.goto(address);
    await page.reload();
    await expect(page.locator('#diagramsView')).toBeVisible();
    await expect(page.locator('#studioHomeTitle')).toBeVisible();
    expect(await page.locator('#toastRegion').textContent()).not.toContain('This diagram address is not valid');
    await expect(page).toHaveURL(new RegExp(`${address.slice(address.indexOf('#'))}$`));
  }
  await page.goto('/?standalone#d=bad!');
  await page.reload();
  await expect(page.locator('#toastRegion')).toContainText('This diagram address is not valid');
  await page.goto('/pwa/diagram/#bad');
  await page.reload();
  await expect(page.locator('#toastRegion')).toContainText('This diagram address is not valid');
  await page.goto('/pwa/diagram/#d=bad!');
  await page.reload();
  await expect(page.locator('#toastRegion')).toContainText('This diagram address is not valid');
  await page.goto('/?standalone#d=');
  await page.reload();
  await expect(page.locator('#toastRegion')).toContainText('This diagram address is not valid');
});

for (const hash of ['#diagrams', '#diagram']) {
  test(`a fresh hosted ${hash} entry finishes the diagram directory without a folder`, async ({ page }) => {
    await withHostedPage(async (base) => {
      await trackDiagramTree(page);
      await page.goto(`${base}${hash}`);
      await expect(page.locator('link[rel="manifest"]')).toHaveCount(1);
      await expect(page.locator('#diagramsView')).toBeVisible();
      await expect(workspace(page).getByRole('link', { name: 'Diagrams' })).toHaveAttribute('aria-current', 'page');
      await expect(page.locator('#studioHome')).toHaveAttribute('data-status', 'ready');
      await expect(page.locator('#studioHomeTitle')).toHaveText('Draw it out, right beside your board');
      await expect(page.locator('#studioHome [data-testid="home-choose-folder"]')).toBeVisible();
      await expect(page.locator('#studioTreePanel')).toContainText('Choose a folder to keep your diagrams');
      await expect(page.locator('#diagramsView .studio-home__skeleton, #diagramsView .studio-tree__skeleton')).toHaveCount(0);
      await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
      await expect(page).toHaveURL(`${base}${hash}`);
      expect(await diagramTreeRequests(page)).toBe(1);
    });
  });

  test(`a fresh hosted ${hash} entry lists a remembered folder once`, async ({ page }) => {
    await withHostedPage(async (base) => {
      await trackDiagramTree(page);
      await rememberDiagram(page, base);
      await page.goto(`${base}${hash}`);
      await page.reload();
      await expect(page.locator('#studioHome')).toHaveAttribute('data-status', 'ready');
      await expect(page.locator('#studioHomeTitle')).toHaveText('Diagrams');
      await expect(page.locator('#studioHome [data-testid="home-count"]')).toHaveText('1');
      await expect(page.locator('#studioHome').getByRole('button', { name: 'Open Remembered diagram', exact: true })).toBeVisible();
      await expect(page.locator('#diagramsView .studio-home__skeleton, #diagramsView .studio-tree__skeleton')).toHaveCount(0);
      await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
      expect(await diagramTreeRequests(page)).toBe(1);

      await workspace(page).getByRole('link', { name: 'Home' }).click();
      await expect(start(page)).toBeVisible();
      expect(await diagramTreeRequests(page)).toBe(1);
      await start(page).getByRole('button', { name: 'New board' }).click();
      await expect(page.locator('#boardView')).toBeVisible();
      // Loading a board refreshes the gallery's context; showing Diagrams itself must not read again.
      const afterBoard = await diagramTreeRequests(page);
      await workspace(page).getByRole('link', { name: 'Diagrams' }).click();
      await expect(page.locator('#studioHome')).toBeVisible();
      await expect(page).toHaveURL(`${base}diagram/`);
      await page.goBack();
      await expect(page.locator('#boardView')).toBeVisible();
      await page.goForward();
      await expect(page.locator('#studioHome')).toBeVisible();
      await expect(page.locator('#studioHome [data-testid="home-count"]')).toHaveText('1');
      expect(await diagramTreeRequests(page)).toBe(afterBoard);
    });
  });
}

test('a hosted diagram ID reads its folder once before opening the matching document', async ({ page }) => {
  await withHostedPage(async (base) => {
    await trackDiagramTree(page);
    await rememberDiagram(page, base);
    await page.goto(`${base}diagram/#d=remembered`);
    await expect(page.locator('[data-testid="topbar-title"]')).toHaveText('Remembered diagram');
    await expect(page.locator('#studioHome')).toBeHidden();
    await expect(page.locator('#studioCanvas')).toBeVisible();
    await expect(page.locator('#studioHome')).toHaveAttribute('data-status', 'ready');
    expect(await diagramTreeRequests(page)).toBe(1);
  });
});

for (const hash of ['#flow', '#example']) {
  test(`a hosted ${hash} sample never reads a remembered diagram folder`, async ({ page }) => {
    await withHostedPage(async (base) => {
      await trackDiagramTree(page);
      await rememberDiagram(page, base);
      await page.goto(`${base}${hash}`);
      await page.reload();
      if (hash === '#flow') {
        await expect(page.locator('#studioCanvas')).toBeVisible();
        await expect(page.locator('#studioScene')).toContainText('Ready?');
        await expect(page.locator('#sampleFooterMessage')).toContainText('No files are read or saved.');
      } else {
        await expect(page.locator('#boardView')).toBeVisible();
        await expect(page.locator('#boardTitle')).toHaveText('Website launch');
      }
      expect(await diagramTreeRequests(page)).toBe(0);
    });
  });
}

test('draft board N and slash shortcuts work without interrupting inputs, dialogs, edits or other views', async ({ page }) => {
  await page.goto('/?standalone');
  await page.keyboard.press('n');
  await expect(page.locator('#cardDialog')).toBeHidden();
  await start(page).getByRole('button', { name: 'New board' }).click();
  await expect(page.locator('#draftBoardTitle')).toBeFocused();
  await page.keyboard.press('n');
  await expect(page.locator('#cardDialog')).toBeVisible();
  await expect(page.locator('#addCardButton')).toHaveAttribute('aria-keyshortcuts', 'n');
  await expect(page.locator('#searchInput')).toHaveAttribute('aria-keyshortcuts', '/');
  await expect(page.locator('#cardTitle')).toBeFocused();
  await page.keyboard.type('n/');
  await expect(page.locator('#cardTitle')).toHaveValue('n/');
  await page.keyboard.press('Escape');
  await expect(page.locator('#cardDialog')).toBeHidden();

  await page.keyboard.press('/');
  await expect(page.locator('#searchInput')).toBeFocused();
  await page.keyboard.type('n/');
  await expect(page.locator('#searchInput')).toHaveValue('n/');
  await expect(page.locator('#cardDialog')).toBeHidden();
  await page.locator('#searchInput').fill('');
  await page.locator('#draftBoardTitle').focus();
  for (const shortcut of ['Control+n', 'Alt+n', 'Meta+n']) {
    await page.keyboard.press(shortcut);
    await expect(page.locator('#cardDialog')).toBeHidden();
  }
  await page.keyboard.press('n');
  await expect(page.locator('#cardDialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Shift+n');
  await expect(page.locator('#cardDialog')).toBeVisible();
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Edit Inbox column name' }).click();
  const column = page.getByRole('textbox', { name: 'Edit Inbox column name' });
  await column.fill('Inbox');
  await column.press('End');
  await page.keyboard.type('n/');
  await expect(column).toHaveValue('Inboxn/');
  await expect(page.locator('#cardDialog')).toBeHidden();
  await expect(page.locator('#searchInput')).not.toBeFocused();
  await page.keyboard.press('Escape');

  await page.locator('#startGuideButton').click();
  await page.keyboard.press('n');
  await page.keyboard.press('/');
  await expect(page.locator('#cardDialog')).toBeHidden();
  await expect(page.locator('#searchInput')).not.toBeFocused();
  await page.keyboard.press('Escape');
  await page.locator('.view-tab[data-view="settings"]').click();
  await page.locator('#settingsGeneralTab').focus();
  await page.keyboard.press('n');
  await page.keyboard.press('/');
  await expect(page.locator('#cardDialog')).toBeHidden();
  await expect(page.locator('#searchInput')).not.toBeFocused();
  await page.keyboard.press('Escape');
  await workspace(page).getByRole('link', { name: 'Diagrams' }).click();
  await workspace(page).getByRole('link', { name: 'Diagrams' }).focus();
  await page.keyboard.press('n');
  await page.keyboard.press('/');
  await expect(page.locator('#cardDialog')).toBeHidden();
  await expect(page.locator('#searchInput')).not.toBeFocused();
});

test('Home opens real board and diagram paths while preserving in-tab work and history', async ({ page }) => {
  await page.goto('/?standalone');
  await start(page).getByRole('button', { name: 'New board' }).click();
  await expect(page.locator('#draftBoardHeading')).toBeVisible();
  await expect(workspace(page).getByRole('link', { name: 'Board' })).toHaveAttribute('aria-current', 'page');
  await expect(page).toHaveURL(/#board$/);
  await page.locator('#addCardButton').click();
  await page.locator('#cardTitle').fill('Kept across Home');
  await page.locator('#submitCardButton').click();
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Kept across Home');

  await workspace(page).getByRole('link', { name: 'Home' }).click();
  await expect(start(page)).toBeVisible();
  await expect(start(page).getByRole('heading', { name: 'Plan it. Draw it.' })).toBeFocused();
  await expect(start(page).getByRole('link', { name: /Continue/ })).toContainText('Untitled board');
  await start(page).getByRole('button', { name: 'New board' }).click();
  const fresh = page.getByRole('dialog', { name: 'Start a fresh board?' });
  await expect(fresh).toBeVisible();
  await fresh.getByRole('button', { name: 'Continue my draft' }).click();
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Kept across Home');
  await workspace(page).getByRole('link', { name: 'Home' }).click();
  await start(page).getByRole('link', { name: /Continue/ }).click();
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Kept across Home');
  await page.goBack();
  await expect(start(page)).toBeVisible();
  await page.goForward();
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Kept across Home');

  await workspace(page).getByRole('link', { name: 'Home' }).click();
  await start(page).getByRole('button', { name: 'New diagram' }).click();
  await expect(page.locator('#diagramsView')).toBeVisible();
  await expect(page.locator('#studioCanvas')).toBeVisible();
  await expect(page.locator('#studioHome')).toBeHidden();
  await expect(page.locator('#studioSaveChip')).toContainText('Draft');
  await expect(page.locator('.topbar')).toBeHidden();
  await expect(page.locator('.statusbar')).toBeHidden();
  await drawRectangle(page, [0, 0], [120, 60], 'Kept diagram');
  await expect(workspace(page).getByRole('link', { name: 'Diagrams' })).toHaveAttribute('aria-current', 'page');
  await workspace(page).getByRole('link', { name: 'Home' }).click();
  await expect(start(page).getByRole('link', { name: /Continue/ })).toContainText('Untitled diagram');
  await start(page).getByRole('link', { name: /Continue/ }).click();
  await expect(page.locator('#studioCanvas')).toBeVisible();
  await expect(page.locator('#studioScene')).toContainText('Kept diagram');
  await workspace(page).getByRole('link', { name: 'Board' }).click();
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Kept across Home');
  await page.locator('.view-tab[data-view="settings"]').click();
  await expect(page.locator('#settingsView')).toBeVisible();
  await expect(workspace(page).getByRole('link', { name: 'Board' })).toHaveAttribute('aria-current', 'page');
  await page.locator('#settingsCloseButton').click();
  await workspace(page).getByRole('link', { name: 'Board' }).click();
  await page.locator('.view-tab[data-view="analytics"]').click();
  await expect(page.locator('#analyticsView')).toBeVisible();
  await workspace(page).getByRole('link', { name: 'Board' }).click();
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Kept across Home');
});

test('Open folder explains permissions before selecting and shows recovery for missing files', async ({ page }) => {
  await page.addInitScript(() => {
    window.__startPickerCalls = 0;
    window.showDirectoryPicker = async () => {
      window.__startPickerCalls++;
      const root = await navigator.storage.getDirectory();
      return root.getDirectoryHandle('start-board', { create: true });
    };
  });
  await page.goto('/?standalone');
  await start(page).getByRole('button', { name: 'Open folder' }).click();
  const guide = page.getByRole('dialog', { name: 'Open a board folder' });
  await expect(guide).toBeVisible();
  await expect(guide).toContainText('folder and its subfolders');
  expect(await page.evaluate(() => window.__startPickerCalls)).toBe(0);
  await guide.getByRole('button', { name: 'Choose board folder' }).click();
  await expect.poll(() => page.evaluate(() => window.__startPickerCalls)).toBe(1);
  await expect(page.locator('#folderRecoveryPanel')).toBeVisible();
  await expect(page.locator('#folderRecoveryFiles')).toContainText('BOARD.md: Missing');
  await expect(start(page)).toBeHidden();
});

test('Home opens a valid board folder and returns to it without reopening the picker', async ({ page }) => {
  await page.addInitScript((sources) => {
    window.__startPickerCalls = 0;
    window.FileSystemDirectoryHandle.prototype.queryPermission = async () => 'granted';
    window.showDirectoryPicker = async () => {
      window.__startPickerCalls++;
      const root = await navigator.storage.getDirectory();
      const folder = await root.getDirectoryHandle('valid-board', { create: true });
      for (const [name, source] of Object.entries(sources)) {
        const handle = await folder.getFileHandle(name, { create: true });
        const writable = await handle.createWritable();
        await writable.write(source);
        await writable.close();
      }
      return folder;
    };
  }, { 'BOARD.md': EMPTY_BOARD, 'KANBAN-CONFIG.md': CURRENT_CONFIG, 'KANBAN-HISTORY.md': HISTORY });
  await page.goto('/?standalone');
  await start(page).getByRole('button', { name: 'Open folder' }).click();
  await page.getByRole('button', { name: 'Choose board folder' }).click();
  await expect(page.locator('#boardTitle')).toHaveText('Current board');
  await expect(page.locator('.kanban-column')).toHaveCount(5);
  await expect(page.locator('#folderRecoveryPanel')).toBeHidden();
  await workspace(page).getByRole('link', { name: 'Home' }).click();
  await expect(start(page).getByRole('link', { name: /Continue/ })).toContainText('Current board');
  await start(page).getByRole('link', { name: /Continue/ }).click();
  await expect(page.locator('.kanban-column')).toHaveCount(5);
  expect(await page.evaluate(() => window.__startPickerCalls)).toBe(1);
  await workspace(page).getByRole('link', { name: 'Home' }).click();
  await page.reload();
  await expect(start(page)).toBeVisible();
  await expect(start(page).getByRole('link', { name: /Continue/ })).toContainText('Current board');
  await start(page).getByRole('link', { name: /Continue/ }).click();
  await expect(page.locator('.kanban-column')).toHaveCount(5);
  expect(await page.evaluate(() => window.__startPickerCalls)).toBe(0);
});

test('Home offers real fallback import and drop paths when direct folder access is unavailable', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'showDirectoryPicker', { configurable: true, value: undefined });
  });
  await page.goto('/?standalone');
  await start(page).getByRole('button', { name: 'Open folder' }).click();
  const guide = page.getByRole('dialog', { name: 'Open a board folder' });
  await expect(guide).toContainText('cannot open local folders directly');
  await expect(guide.getByRole('button', { name: 'Choose board folder' })).toBeHidden();
  await expect(guide.getByRole('button', { name: 'Import board files' })).toBeVisible();
  await expect(guide.getByRole('button', { name: 'Import board folder' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.evaluate((sources) => {
    const transfer = new DataTransfer();
    for (const [name, source] of Object.entries(sources)) {
      transfer.items.add(new File([source], name, { type: 'text/markdown' }));
    }
    document.querySelector('#startHome').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
  }, { 'BOARD.md': EMPTY_BOARD, 'KANBAN-CONFIG.md': CURRENT_CONFIG, 'KANBAN-HISTORY.md': HISTORY });
  await expect(page.locator('.kanban-column')).toHaveCount(5);
  await expect(page.locator('#boardTitle')).toHaveText('Current board');
  await expect(start(page)).toBeHidden();
});

test('Open file uses the real diagram picker without a board and keeps About reachable', async ({ page }) => {
  await page.addInitScript(() => {
    window.showOpenFilePicker = async () => [{
      name: 'From home.ledgerdraw',
      kind: 'file',
      getFile: async () => new File([window.__startDiagramSource], 'From home.ledgerdraw'),
    }];
  });
  await page.goto('/?standalone');
  await page.evaluate((source) => { window.__startDiagramSource = source; }, diagramSource('from-home', 'From home'));
  await start(page).getByRole('button', { name: 'Open file' }).click();
  await expect(page.getByTestId('topbar-title')).toHaveText('From home');
  await expect(page.locator('#studioCanvas')).toBeVisible();
  await expect(page.locator('#boardView')).toBeHidden();
  await page.locator('#startGuideButton').click();
  await page.getByRole('button', { name: 'About this build' }).click();
  await expect(page.getByRole('dialog', { name: 'About LedgerBoard' })).toBeVisible();
});

test('Home New diagram reuses an authorized folder without opening another picker', async ({ page }) => {
  await installDiagramFolder(page);
  await page.goto('/?standalone');
  await page.goto('/?standalone#together');
  await page.locator('#startTogetherDiagramsButton').click();
  await page.locator('#studioHome [data-testid="home-choose-folder"]').click();
  await expect(page.locator('#studioHomeTitle')).toHaveText('Draw your first diagram');
  await page.evaluate(() => {
    window.__startPickerCalls = 0;
    window.showDirectoryPicker = async () => {
      window.__startPickerCalls++;
      throw new Error('The folder was already chosen.');
    };
  });
  await workspace(page).getByRole('link', { name: 'Home' }).click();
  await start(page).getByRole('button', { name: 'New diagram' }).click();
  await expect(page.locator('#studioCanvas')).toBeVisible();
  await expect(page.locator('#studioSaveChip')).toHaveAttribute('data-status', 'saved');
  await expect.poll(async () => (await readDiagramFolder(page)).map(([path]) => path)).toEqual(['Untitled diagram.ledgerdraw']);
  expect(await page.evaluate(() => window.__startPickerCalls)).toBe(0);
});

test('the shared theme follows the browser, toggles in place and survives navigation', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/?standalone');
  await expect(page.locator('html')).not.toHaveClass(/dark/);
  await expect(page.locator('#startThemeButton')).toHaveAttribute('aria-pressed', 'false');
  const paper = await page.locator('body').evaluate((node) => getComputedStyle(node).backgroundColor);
  expect(paper).toBe('rgb(255, 255, 255)');
  await page.locator('#startThemeButton').click();
  await expect(page.locator('html')).toHaveClass(/dark/);
  await expect(page.locator('#startThemeButton')).toHaveAttribute('aria-pressed', 'true');
  expect(await page.locator('body').evaluate((node) => getComputedStyle(node).backgroundColor)).toBe('oklch(0.182 0.014 290)');
  await start(page).getByRole('button', { name: 'New diagram' }).click();
  await expect(page.locator('#diagramsView')).toBeVisible();
  await expect(page.locator('#studioCanvasHost')).toHaveAttribute('data-theme', 'dark');
  await workspace(page).getByRole('link', { name: 'Home' }).click();
  await expect(page.locator('html')).toHaveClass(/dark/);
  await page.reload();
  await expect(page.locator('html')).toHaveClass(/dark/);
});

test('the web app and direct diagram URL expose distinct entry points', async ({ page }) => {
  await page.goto('/pwa/');
  await expect(start(page)).toBeVisible();
  await expect(page.locator('#appShell')).toBeHidden();
  await start(page).getByRole('button', { name: 'New diagram' }).click();
  await expect(page).toHaveURL(/\/pwa\/diagram\/$/);
  await expect(page.locator('#studioCanvas')).toBeVisible();
  await page.reload();
  await expect(start(page)).toBeHidden();
  await expect(page.locator('#diagramsView')).toBeVisible();
  await expect(page.locator('#studioHome')).toBeVisible();
  await expect(page.locator('.topbar')).toBeHidden();
});

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`Home keeps the reference layout at ${viewport.width}x${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.emulateMedia({ colorScheme: 'light' });
    await page.goto('/?standalone');
    await expect(start(page)).toBeVisible();
    const header = await page.locator('#startHeader').boundingBox();
    const headline = await start(page).locator('.headline').boundingBox();
    const choices = await start(page).locator('.choices').boundingBox();
    const board = await start(page).locator('.choice').first().boundingBox();
    const diagram = await start(page).locator('.choice').last().boundingBox();
    expect(header.height).toBe(viewport.width === 1440 ? 80 : 61);
    if (viewport.width === 1440) {
      expect(board.y).toBe(diagram.y);
      expect(board.width).toBeGreaterThan(500);
      expect(choices.x).toBeCloseTo(172, 0);
      expect(headline.y).toBeGreaterThan(105);
      expect(headline.y).toBeLessThan(150);
    } else {
      expect(board.x).toBe(diagram.x);
      expect(diagram.y).toBeGreaterThan(board.y + board.height);
      expect(choices.x).toBe(15);
      expect(board.width).toBe(360);
      expect(headline.y).toBeGreaterThan(85);
      expect(headline.y).toBeLessThan(120);
    }
  });
}

for (const viewport of [
  { width: 320, height: 568 },
  { width: 390, height: 844 },
  { width: 620, height: 900 },
  { width: 720, height: 900 },
  { width: 721, height: 900 },
  { width: 768, height: 1024 },
  { width: 1024, height: 768 },
  { width: 1440, height: 900 },
  { width: 1920, height: 1080 },
  { width: 2560, height: 1440 },
]) {
  test(`Board and Diagrams share a full-width, aligned workspace header at ${viewport.width}x${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.emulateMedia({ colorScheme: 'light' });
    await page.goto('/?standalone');
    await start(page).getByRole('button', { name: 'New board' }).click();
    await expect(page.locator('#draftBoardHeading')).toBeVisible();
    const board = await workspaceHeader(page);

    expect(board.box.x).toBe(0);
    expect(board.box.width).toBe(viewport.width);
    expect(board.box.height).toBe(viewport.width <= 720 ? 61 : 66);
    const padding = viewport.width <= 378 ? 10 : viewport.width <= 720 ? 14 : Math.min(64, Math.max(24, viewport.width * 0.032));
    expect(board.logo.x).toBeCloseTo(padding, 0);
    expect(board.mode.x + board.mode.width).toBeCloseTo(viewport.width - padding, 0);
    expect(board.icon.width).toBe(33);
    expect(board.icon.height).toBe(33);
    expect(board.brandText).toBe(viewport.width > 720);
    expect(board.guideText).toBe(viewport.width > 720);
    expect(board.logo.x + board.logo.width).toBeLessThan(board.links.x);
    expect(board.links.x + board.links.width).toBeLessThan(board.help.x);
    expect(board.help.x + board.help.width).toBeLessThanOrEqual(board.mode.x);
    for (const link of await workspace(page).getByRole('link').all()) {
      const bounds = await link.boundingBox();
      expect(bounds.y).toBeGreaterThanOrEqual(board.box.y);
      expect(bounds.y + bounds.height).toBeLessThanOrEqual(board.box.y + board.box.height);
    }
    if (viewport.width > 720) expect(board.links.x + board.links.width / 2).toBeCloseTo(viewport.width / 2, 0);

    await workspace(page).getByRole('link', { name: 'Diagrams' }).click();
    await expect(page.locator('#studioHome')).toBeVisible();
    const gallery = await workspaceHeader(page);
    expect(gallery).toEqual(board);
    await page.locator('#studioHome [data-testid="home-try-draft"]').click();
    await expect(page.locator('#studioCanvas')).toBeVisible();
    const diagram = await workspaceHeader(page);
    expect(diagram).toEqual(board);
    await expect(page.locator('#studioTopbar')).toBeVisible();
    const toolbar = await page.locator('#studioTopbar').boundingBox();
    expect(toolbar.y).toBe(board.box.height);
    expect(toolbar.width).toBe(viewport.width);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(viewport.width);

    await page.locator('#startGuideButton').click();
    await expect(page.getByRole('dialog', { name: 'Quick guide' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('#startGuideButton')).toBeFocused();
    await workspace(page).getByRole('link', { name: 'Board' }).click();
    await expect(page.locator('#draftBoardHeading')).toBeVisible();
    expect(await workspaceHeader(page)).toEqual(board);
    await page.locator('#startGuideButton').click();
    await expect(page.getByRole('dialog', { name: 'Quick guide' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('#startGuideButton')).toBeFocused();
  });
}

test('the narrow workspace header fits when Arial is the fallback font', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto('/?standalone');
  await start(page).getByRole('button', { name: 'New board' }).click();
  await expect(page.locator('#draftBoardHeading')).toBeVisible();
  await page.evaluate(() => {
    for (const link of document.querySelectorAll('#startNav a')) link.style.fontFamily = 'Arial, sans-serif';
  });
  await expect(page.locator('#startNav a').first()).toHaveCSS('font-family', 'Arial, sans-serif');
  const board = await workspaceHeader(page);
  expect(board.mode.x + board.mode.width).toBeCloseTo(310, 0);
  expect(board.logo.x + board.logo.width).toBeLessThan(board.links.x);
  expect(board.links.x + board.links.width).toBeLessThan(board.help.x);

  await workspace(page).getByRole('link', { name: 'Diagrams' }).click();
  await expect(page.locator('#studioHome')).toBeVisible();
  expect(await workspaceHeader(page)).toEqual(board);
});
