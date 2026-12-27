import { createRequire } from 'node:module';

import { expect, test } from '@playwright/test';

import { authorizeDiagramFolder, installDiagramFolder, readDiagramFolder, seedDiagramFolder } from '../../fixtures/diagram-folder-fixture.mjs';
import { startHarness } from '../harness/server.mjs';
import { boardAction, quickAdd, returnFromSample, slowProcessor } from './helpers.mjs';
import { diagramSource, homeBlank } from './studio-chrome-fixture.mjs';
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
    window.__startDiagramTreeStacks = [];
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
            if (message.type === 'diagramTree') {
              window.__startDiagramTreeRequests += 1;
              window.__startDiagramTreeStacks.push(new Error().stack);
            }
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

async function workspaceHeader(page) {
  const header = page.locator('#boardTopbar');
  const brand = page.locator('#startHomeLink');
  const nav = workspace(page);
  const project = page.locator('#boardActionsToggle');
  const theme = page.locator('#startThemeButton');
  await expect(header).toBeVisible();
  await expect(brand).toBeVisible();
  await expect(nav).toBeVisible();
  await expect(project).toBeVisible();
  await expect(theme).toBeVisible();
  const [box, logo, icon, links, menu, mode] = await Promise.all([
    header.boundingBox(), brand.boundingBox(), brand.locator('svg').boundingBox(),
    nav.boundingBox(), project.boundingBox(), theme.boundingBox(),
  ]);
  return {
    box, logo, icon, links, help: menu, mode,
    brandText: await brand.locator('span').isVisible(),
    projectText: await project.locator('span').isVisible(),
  };
}

async function expectOpenBoard(page) {
  await expect(page.locator('#draftBoardHeading')).toBeVisible();
  await expect(page.locator('#boardActionsToggle')).toBeEnabled();
  await expect(page.locator('#saveStatePhrase')).toHaveText('Only in this browser');
}

test('the standalone entry shows the working actions and guide', async ({ page }) => {
  await page.goto('/?standalone');
  await expect(start(page)).toBeVisible();
  await expect(start(page).getByRole('heading', { name: 'Put the diagram on the ticket.' })).toBeVisible();
  await expect(page).toHaveTitle('LedgerBoard · Put the diagram on the ticket.');
  await expect(start(page).getByRole('heading', { name: 'Two ways to use it. Same files.' })).toBeVisible();
  await expect(start(page).getByRole('button', { name: 'New board' })).toBeVisible();
  await expect(start(page).getByRole('button', { name: 'New diagram' })).toBeVisible();
  await expect(start(page).getByRole('button', { name: 'open your own' })).toBeVisible();
  await page.locator('#landingOpenMenuButton').click();
  const chooser = page.getByRole('dialog', { name: 'Open a project' });
  await expect(chooser.getByRole('button', { name: /This computer/ })).toBeVisible();
  await expect(chooser.getByRole('button', { name: /OneDrive/ }).first()).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#appShell')).toBeHidden();
  await expect(workspace(page)).toBeHidden();
  await expect(page.locator('#tourBuildButton')).toBeVisible();

  await page.locator('#landingGuideButton').click();
  const guide = page.getByRole('dialog', { name: 'Quick guide' });
  await expect(guide).toBeVisible();
  await expect(guide).toContainText('Put the diagram on the ticket');
  await expect(guide.locator('#startGuidePane')).not.toContainText('folder and its subfolders');
  await expect(guide.getByRole('button', { name: 'Try the sample board' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#landingGuideButton')).toBeFocused();
  await start(page).getByRole('link', { name: 'Try the sample board' }).click();
  await expect(page.locator('#boardTitle')).toHaveText('Website launch');
  await expect(page.locator('[data-sample-link="AO-007"]')).toBeVisible();
  await returnFromSample(page);
  await page.goto('/?standalone#together');
  await expect(page.locator('#together')).toBeFocused();
  await expect(page).toHaveURL(/#together$/);
  await page.goto('/?standalone#about');
  await expect(page.locator('#startWelcome')).toBeFocused();
  await expect(page).toHaveURL(/#about$/);
});

test('entry actions stay independent and usable with the keyboard', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/?standalone');
  await page.locator('#startNewBoardButton').click();
  await expectOpenBoard(page);
  await page.locator('#startHomeLink').click();
  await page.locator('#landingOpenMenuButton').click();
  await expect(page.getByRole('dialog', { name: 'Open a project' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.locator('#startNewBoardButton').focus();
  await page.keyboard.press('Space');
  await expectOpenBoard(page);
  await page.locator('#startHomeLink').click();

  await page.locator('#startNewDiagramButton').click();
  await expect(page.locator('#studioCanvas')).toBeVisible();
  await page.locator('#startHomeLink').click();
  await page.evaluate(() => {
    window.showOpenFilePicker = async () => [{
      name: 'Secondary action.ledgerdraw',
      kind: 'file',
      getFile: async () => new File([window.__startDiagramSource], 'Secondary action.ledgerdraw'),
    }];
  });
  await page.evaluate((source) => { window.__startDiagramSource = source; }, diagramSource('secondary-action', 'Secondary action'));
  await page.locator('#landingOpenApp').click();
  await page.locator('#startDiagramsLink').click();
  await expect(page.locator('#diagramsView')).toBeVisible();
  if (await page.locator('#studioHome').isVisible()) await page.locator('#studioHome').getByRole('button', { name: 'Open', exact: true }).click();
  else await page.getByTestId('topbar-more').click();
  await page.getByRole('menuitem', { name: 'Open a file…' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('topbar-title')).toHaveText('Secondary action');
  await page.locator('#startHomeLink').click();
  await page.locator('#startNewDiagramButton').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('topbar-title')).toHaveText('Untitled diagram 2');
});

test('an in-flight new board does not take Home back from the user', async ({ page }) => {
  await page.addInitScript(() => {
    const dispatch = window.dispatchEvent.bind(window);
    window.__heldBoardLoad = null;
    window.dispatchEvent = (event) => {
      if (event.type === 'message' && event.data?.type === 'load' && event.data.bundle?.storageMode === 'draft'
          && !event.data.bundle.projectResume) {
        window.__heldBoardLoad = event;
        return true;
      }
      return dispatch(event);
    };
    window.__releaseBoardLoad = () => dispatch(window.__heldBoardLoad);
  });
  await page.goto('/?standalone');
  await page.locator('#startNewBoardButton').click();
  await expect.poll(() => page.evaluate(() => Boolean(window.__heldBoardLoad))).toBe(true);
  await page.locator('#startHomeLink').click();
  await expect(page.locator('#startHome')).toBeVisible();
  await expect(page.locator('#startWelcome')).toBeFocused();
  await page.evaluate(() => window.__releaseBoardLoad());
  await expect(page.locator('#startHome')).toBeVisible();
  await expect(page.locator('#startWelcome')).toBeFocused();
  await page.locator('#landingOpenMenuButton').click();
  await expect(page.getByRole('dialog', { name: 'Open a project' })).toBeVisible();
});

test('the project dialog queued close preserves a later focus and Escape still restores its opener', async ({ page }) => {
  await page.goto('/?standalone');
  await page.locator('#landingOpenMenuButton').click();
  await page.evaluate(async () => {
    const dialog = document.getElementById('projectPlaceDialog');
    const closed = new Promise((resolve) => dialog.addEventListener('close', resolve, { once: true }));
    dialog.close();
    document.getElementById('startNewBoardButton').focus();
    await closed;
  });
  await expect.poll(() => page.evaluate(() => window.history.state?.ledgerboardOverlay || null)).toBeNull();
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(page.locator('#startNewBoardButton')).toBeFocused();
  await page.keyboard.press('Space');
  await expectOpenBoard(page);
  await page.locator('#startHomeLink').click();
  await page.locator('#landingOpenMenuButton').click();
  await page.evaluate(() => {
    window.__folderClosed = new Promise((resolve) => document.getElementById('projectPlaceDialog')
      .addEventListener('close', resolve, { once: true }));
  });
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.__folderClosed);
  await expect(page.locator('#landingOpenMenuButton')).toBeFocused();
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
      await expect(page.locator('#studioHomeTitle')).toHaveText('Draw your first diagram');
      await page.locator('#studioHome').getByRole('button', { name: 'Open', exact: true }).click();
      await expect(page.getByRole('menuitem', { name: 'Open a project' })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.locator('#studioTreePanel')).toContainText('Choose a folder to keep your diagrams');
      await expect(page.locator('#diagramsView .studio-home__skeleton, #diagramsView .studio-tree__skeleton')).toHaveCount(0);
      await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
      await expect(page).toHaveURL(`${base}${hash}`);
      expect(await diagramTreeRequests(page), (await page.evaluate(() => window.__startDiagramTreeStacks)).join('\n')).toBe(1);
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
      await expect(page.locator('#studioHome [data-testid="home-card"]')).toHaveCount(1);
      await expect(page.locator('#studioHome').getByRole('button', { name: /^Remembered diagram(?: |$)/ })).toBeVisible();
      await expect(page.locator('#diagramsView .studio-home__skeleton, #diagramsView .studio-tree__skeleton')).toHaveCount(0);
      await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
      expect(await diagramTreeRequests(page), (await page.evaluate(() => window.__startDiagramTreeStacks)).join('\n')).toBe(1);
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      expect(await diagramTreeRequests(page)).toBe(1);
      await page.evaluate(() => { window.dispatchEvent(new Event('blur')); window.dispatchEvent(new Event('focus')); });
      await expect.poll(() => diagramTreeRequests(page)).toBe(2);

      await page.locator('#startHomeLink').click();
      await expect(start(page)).toBeVisible();
      expect(await diagramTreeRequests(page)).toBe(2);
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
      await expect(page.locator('#studioHome [data-testid="home-card"]')).toHaveCount(1);
      await expect(page.locator('#studioHome').getByRole('button', { name: /^Remembered diagram(?: |$)/ })).toBeVisible();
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
  await expect(page.locator('#quickAddComposer textarea')).toBeFocused();
  await page.keyboard.press('Escape');
  await page.locator('#draftBoardTitle').focus();
  await page.keyboard.press('n');
  await expect(page.locator('#quickAddComposer')).toBeVisible();
  await expect(page.locator('#addCardButton')).toHaveAttribute('aria-keyshortcuts', 'n');
  await expect(page.locator('#searchInput')).toHaveAttribute('aria-keyshortcuts', '/');
  await expect(page.locator('#quickAddComposer textarea')).toBeFocused();
  await page.keyboard.type('n/');
  await expect(page.locator('#quickAddComposer textarea')).toHaveValue('n/');
  await page.keyboard.press('Escape');
  await expect(page.locator('#quickAddComposer')).toHaveCount(0);

  await page.keyboard.press('/');
  await expect(page.locator('#searchInput')).toBeFocused();
  await page.keyboard.type('n/');
  await expect(page.locator('#searchInput')).toHaveValue('n/');
  await expect(page.locator('#cardDialog')).toBeHidden();
  await page.locator('#searchInput').fill('');
  await page.locator('#draftBoardTitle').focus();
  for (const shortcut of ['Control+n', 'Alt+n', 'Meta+n']) {
    await page.keyboard.press(shortcut);
    await expect(page.locator('#quickAddComposer')).toHaveCount(0);
  }
  await page.keyboard.press('n');
  await expect(page.locator('#quickAddComposer')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Shift+n');
  await expect(page.locator('#quickAddComposer')).toBeVisible();
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Edit Inbox column name' }).click();
  const column = page.getByRole('textbox', { name: 'Edit Inbox column name' });
  await column.fill('Inbox');
  await column.press('End');
  await page.keyboard.type('n/');
  await expect(column).toHaveValue('Inboxn/');
  await expect(page.locator('#quickAddComposer')).toHaveCount(0);
  await expect(page.locator('#searchInput')).not.toBeFocused();
  await page.keyboard.press('Escape');

  await boardAction(page, '#projectGuideButton');
  await page.keyboard.press('n');
  await page.keyboard.press('/');
  await expect(page.locator('#quickAddComposer')).toHaveCount(0);
  await expect(page.locator('#searchInput')).not.toBeFocused();
  await page.keyboard.press('Escape');
  await boardAction(page, '#boardSettingsButton');
  await page.locator('#settingsGeneralTab').focus();
  await page.keyboard.press('n');
  await page.keyboard.press('/');
  await expect(page.locator('#quickAddComposer')).toHaveCount(0);
  await expect(page.locator('#searchInput')).not.toBeFocused();
  await page.keyboard.press('Escape');
  await workspace(page).getByRole('link', { name: 'Diagrams' }).click();
  await workspace(page).getByRole('link', { name: 'Diagrams' }).focus();
  await page.keyboard.press('n');
  await page.keyboard.press('/');
  await expect(page.locator('#quickAddComposer')).toHaveCount(0);
  await expect(page.locator('#searchInput')).not.toBeFocused();
});

test('Home opens real board and diagram paths while preserving in-tab work and history', async ({ page }) => {
  await page.goto('/?standalone');
  await start(page).getByRole('button', { name: 'New board' }).click();
  await expectOpenBoard(page);
  await expect(workspace(page).getByRole('link', { name: 'Board' })).toHaveAttribute('aria-current', 'page');
  await expect(page).toHaveURL(/#board$/);
  await quickAdd(page, 'Kept across Home');
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Kept across Home');

  await page.locator('#startHomeLink').click();
  await expect(start(page)).toBeVisible();
  await expect(start(page).getByRole('heading', { name: 'Put the diagram on the ticket.' })).toBeFocused();
  await expect(start(page).getByRole('link', { name: /Continue/ })).toContainText('Untitled project');
  await start(page).getByRole('link', { name: /Continue/ }).click();
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Kept across Home');
  await page.locator('#startHomeLink').click();
  await start(page).getByRole('link', { name: /Continue/ }).click();
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Kept across Home');
  await page.goBack();
  await expect(start(page)).toBeVisible();
  await page.goForward();
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Kept across Home');

  await page.locator('#startHomeLink').click();
  await start(page).getByRole('button', { name: 'New diagram' }).click();
  await expect(page.locator('#diagramsView')).toBeVisible();
  await expect(page.locator('#studioCanvas')).toBeVisible();
  await expect(page.locator('#studioHome')).toBeHidden();
  await expect(page.locator('#studioSaveChip')).toContainText('Saved');
  await expect(page.locator('#boardTopbar')).toBeVisible();
  await expect(page.locator('.statusbar')).toHaveCSS('width', '1px');
  await expect(page.locator('.statusbar')).toHaveCSS('height', '1px');
  await expect(page.locator('.statusbar')).toHaveCSS('clip', 'rect(0px, 0px, 0px, 0px)');
  await expect(page.locator('#statusMessage')).toHaveAttribute('role', 'status');
  await drawRectangle(page, [0, 0], [120, 60], 'Kept diagram');
  await expect(workspace(page).getByRole('link', { name: 'Diagrams' })).toHaveAttribute('aria-current', 'page');
  await page.locator('#startHomeLink').click();
  await expect(start(page).getByRole('link', { name: /Continue/ })).toContainText('Untitled project');
  await start(page).getByRole('link', { name: /Continue/ }).click();
  await expect(page.locator('#studioCanvas')).toBeVisible();
  await expect(page.locator('#studioScene')).toContainText('Kept diagram');
  await workspace(page).getByRole('link', { name: 'Board' }).click();
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Kept across Home');
  await boardAction(page, '#boardSettingsButton');
  await expect(page.locator('#settingsView')).toBeVisible();
  await expect(workspace(page).getByRole('link', { name: 'Board' })).toHaveAttribute('aria-current', 'page');
  await page.locator('#settingsCloseButton').click();
  await workspace(page).getByRole('link', { name: 'Board' }).click();
  await page.locator('#boardAnalyticsButton').click();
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
  await page.evaluate(async (source) => {
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('start-board', { create: true });
    const file = await folder.getFileHandle('BOARD.md', { create: true });
    const writable = await file.createWritable();
    await writable.write(source);
    await writable.close();
  }, EMPTY_BOARD);
  await page.locator('#landingOpenMenuButton').click();
  const guide = page.getByRole('dialog', { name: 'Open a project' });
  await expect(guide).toBeVisible();
  await expect(guide.getByRole('button', { name: /This computer/ })).toContainText('Pick the folder it is in.');
  await expect(guide).toContainText('The board, its diagrams and their links all open together.');
  expect(await page.evaluate(() => window.__startPickerCalls)).toBe(0);
  await guide.getByRole('button', { name: /This computer/ }).click();
  await expect.poll(() => page.evaluate(() => window.__startPickerCalls)).toBe(1);
  await expect(page.locator('#welcomePanel')).toBeVisible();
  await expect(page.locator('#welcomeTitle')).toHaveText('KANBAN-CONFIG.md is missing from start-board');
  await expect(page.locator('#welcomeCopy')).toContainText('Nothing was changed.');
  await expect(page.locator('#welcomeRetryButton')).toHaveText('Try again');
  await expect(page.locator('#folderRecoveryPanel')).toBeHidden();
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
  await page.locator('#landingOpenMenuButton').click();
  await page.getByRole('dialog', { name: 'Open a project' }).getByRole('button', { name: /This computer/ }).click();
  await expect(page.locator('#boardTitle')).toHaveText('Current board');
  await expect(page.locator('.kanban-column')).toHaveCount(5);
  await expect(page.locator('#folderRecoveryPanel')).toBeHidden();
  await page.locator('#startHomeLink').click();
  await expect(start(page).getByRole('link', { name: /Continue/ })).toContainText('Current board');
  await start(page).getByRole('link', { name: /Continue/ }).click();
  await expect(page.locator('.kanban-column')).toHaveCount(5);
  expect(await page.evaluate(() => window.__startPickerCalls)).toBe(1);
  await page.locator('#startHomeLink').click();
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
  await page.locator('#landingOpenMenuButton').click();
  const guide = page.getByRole('dialog', { name: 'Open a project' });
  await guide.getByRole('button', { name: /This computer/ }).click();
  await expect(guide).toContainText('Works in Chrome and Edge. You can open a project from OneDrive or GitHub here.');
  await page.keyboard.press('Escape');
  await page.locator('#landingOpenApp').click();
  await expect(page.getByRole('button', { name: 'Import board files' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Import board folder' })).toBeVisible();
  await page.locator('#startHomeLink').click();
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
  await page.locator('#landingOpenApp').click();
  await page.locator('#startDiagramsLink').click();
  await page.locator('#studioHome').getByRole('button', { name: 'Open', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Open a file…' }).click();
  await expect(page.getByTestId('topbar-title')).toHaveText('From home');
  await expect(page.locator('#studioCanvas')).toBeVisible();
  await expect(page.locator('#boardView')).toBeHidden();
  await boardAction(page, '#projectGuideButton');
  await page.getByRole('dialog', { name: 'Quick guide' }).getByRole('button', { name: 'About', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'About LedgerBoard' })).toBeVisible();
});

test('Home New diagram reuses an authorized folder without opening another picker', async ({ page }) => {
  await installDiagramFolder(page);
  await page.goto('/?standalone');
  await page.goto('/?standalone#diagrams');
  await page.locator('#studioHome').getByRole('button', { name: 'Open', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Open a project' }).click();
  await page.locator('#projectPlaceComputer').click();
  await expect(page.locator('#projectFolderQuestion')).toBeVisible();
  await page.locator('#projectFolderStart').click();
  await expect(page.locator('#projectPlaceDialog')).toBeHidden();
  await expect(page.locator('#studioHomeTitle')).toHaveText('Draw your first diagram');
  await page.evaluate(() => {
    window.__startPickerCalls = 0;
    window.showDirectoryPicker = async () => {
      window.__startPickerCalls++;
      throw new Error('The folder was already chosen.');
    };
  });
  await page.locator('#startHomeLink').click();
  await start(page).getByRole('button', { name: 'New diagram' }).click();
  await expect(page.locator('#studioCanvas')).toBeVisible();
  await expect(page.locator('#studioSaveChip')).toHaveAttribute('data-status', 'saved');
  await expect.poll(async () => (await readDiagramFolder(page)).map(([path]) => path)).toEqual(['Untitled diagram.ledgerdraw']);
  expect(await page.evaluate(() => window.__startPickerCalls)).toBe(0);
});

test('the shared theme starts light, toggles in place and survives navigation', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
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
  await page.locator('#startHomeLink').click();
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
  await expect(page.locator('#boardTopbar')).toBeVisible();
  await expect(page.locator('#startHeader')).toBeHidden();
});

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`Home keeps the entry layout at ${viewport.width}x${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.emulateMedia({ colorScheme: 'light' });
    await page.goto('/?standalone');
    await expect(start(page)).toBeVisible();
    const header = await page.locator('#startHeader').boundingBox();
    const headline = await page.locator('#startWelcome').boundingBox();
    const actions = await page.locator('.hero-actions').boundingBox();
    expect(header.height).toBe(viewport.width === 1440 ? 66 : 58);
    if (viewport.width === 1440) {
      expect(headline.x).toBeCloseTo(76, 0);
      expect(headline.y).toBeGreaterThanOrEqual(90);
      expect(headline.y).toBeLessThan(155);
    } else {
      expect(headline.x).toBeCloseTo(14, 0);
      expect(headline.y).toBeGreaterThanOrEqual(70);
      expect(headline.y).toBeLessThan(125);
    }
    expect(actions.y).toBeGreaterThan(headline.y);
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
    await slowProcessor(page);
    await page.goto('/?standalone');
    await start(page).getByRole('button', { name: 'New board' }).click();
    await expectOpenBoard(page);
    const board = await workspaceHeader(page);

    expect(board.box.x).toBe(0);
    expect(board.box.width).toBe(viewport.width);
    expect(board.box.height).toBe(56);
    const padding = viewport.width <= 760 ? 10 : 14;
    expect(board.logo.x).toBeCloseTo(padding, 0);
    expect(board.mode.x + board.mode.width).toBeCloseTo(viewport.width - padding, 0);
    expect(board.icon.width).toBe(34);
    expect(board.icon.height).toBe(34);
    expect(board.brandText).toBe(false);
    expect(board.projectText).toBe(true);
    expect(board.logo.x + board.logo.width).toBeLessThan(board.help.x);
    expect(board.help.x + board.help.width).toBeLessThanOrEqual(board.links.x);
    expect(board.links.x + board.links.width).toBeLessThanOrEqual(board.mode.x);
    for (const link of await workspace(page).getByRole('link').all()) {
      const bounds = await link.boundingBox();
      expect(bounds.y).toBeGreaterThanOrEqual(board.box.y);
      expect(bounds.y + bounds.height).toBeLessThanOrEqual(board.box.y + board.box.height);
    }
    await workspace(page).getByRole('link', { name: 'Diagrams' }).click();
    await expect(page.locator('#studioHome')).toBeVisible();
    const gallery = await workspaceHeader(page);
    expect(gallery).toEqual(board);
    await homeBlank(page);
    await expect(page.locator('#studioCanvas')).toBeVisible();
    const diagram = await workspaceHeader(page);
    expect(diagram).toEqual(board);
    await expect(page.locator('#studioTopbar')).toBeVisible();
    const toolbar = await page.locator('#studioTopbar').boundingBox();
    expect(toolbar.y).toBe(board.box.height);
    expect(toolbar.width).toBe(viewport.width);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(viewport.width);

    await boardAction(page, '#projectGuideButton');
    await expect(page.getByRole('dialog', { name: 'Quick guide' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('#boardActionsToggle')).toBeFocused();
    await workspace(page).getByRole('link', { name: 'Board' }).click();
    await expectOpenBoard(page);
    expect(await workspaceHeader(page)).toEqual(board);
    await boardAction(page, '#projectGuideButton');
    await expect(page.getByRole('dialog', { name: 'Quick guide' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('#boardActionsToggle')).toBeFocused();
  });
}

test('the narrow workspace header fits when Arial is the fallback font', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto('/?standalone');
  await start(page).getByRole('button', { name: 'New board' }).click();
  await expectOpenBoard(page);
  await page.evaluate(() => {
    for (const link of document.querySelectorAll('#startNav a')) link.style.fontFamily = 'Arial, sans-serif';
  });
  await expect(page.locator('#startNav a').first()).toHaveCSS('font-family', 'Arial, sans-serif');
  const board = await workspaceHeader(page);
  expect(board.mode.x + board.mode.width).toBeCloseTo(310, 0);
  expect(board.logo.x + board.logo.width).toBeLessThan(board.help.x);
  expect(board.help.x + board.help.width).toBeLessThan(board.links.x);

  await workspace(page).getByRole('link', { name: 'Diagrams' }).click();
  await expect(page.locator('#studioHome')).toBeVisible();
  expect(await workspaceHeader(page)).toEqual(board);
});
