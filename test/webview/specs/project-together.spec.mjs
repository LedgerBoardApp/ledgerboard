import { expect, test } from '@playwright/test';

import { installDiagramFolder, seedDiagramFolder } from '../../fixtures/diagram-folder-fixture.mjs';
import { diagramSource } from './studio-chrome-fixture.mjs';

async function start(page) {
  await page.goto('/?standalone');
  await expect(page.locator('#startHome')).toBeVisible();
}

async function newDiagram(page, name = 'Bridge') {
  if (await page.locator('#startHome').isVisible()) await page.locator('#startNewDiagramButton').click();
  else {
    await page.locator('#startDiagramsLink').click();
    if (await page.getByTestId('topbar-home').isVisible()) await page.getByTestId('topbar-home').click();
    await page.getByTestId('home-new').click();
    await page.getByRole('dialog', { name: 'New diagram' }).getByRole('button', { name: 'Empty page' }).click();
  }
  const title = page.getByTestId('topbar-title-input');
  const titleButton = page.getByTestId('topbar-title');
  await expect.poll(async () => (await title.isVisible()) || (await titleButton.isVisible())).toBe(true);
  if (!await title.isVisible()) await titleButton.click();
  await title.fill(name);
  await page.getByTestId('topbar-title-input').press('Enter');
  await expect(page.getByTestId('topbar-title')).toHaveText(name);
}

async function board(page) {
  await page.locator('#startBoardLink').click();
  await expect(page.locator('#boardView')).toBeVisible();
}

async function addTicket(page, title = 'First ticket') {
  if (await page.locator('#quickAddComposer textarea').isHidden()) await page.locator('#addCardButton').click();
  await page.locator('#quickAddComposer textarea').fill(title);
  await page.locator('#quickAddComposer textarea').press('Enter');
  await expect(page.locator('.kanban-card').filter({ hasText: title })).toBeVisible();
}

async function renameProject(page, name) {
  await page.locator('#boardActionsToggle').click();
  await page.locator('#projectRenameButton').click();
  await page.locator('#projectRenameName').fill(name);
  await page.locator('#projectRenameForm button[type="submit"]').click();
  await expect(page.locator('#projectName')).toHaveText(name);
}

async function heldSaveResult(page) {
  await page.evaluate(() => {
    window.__heldSaveResult = null;
    window.addEventListener('message', (event) => {
      if (event.data?.type !== 'saveResult' || window.__heldSaveResult) return;
      window.__heldSaveResult = event.data;
      event.stopImmediatePropagation();
    }, true);
  });
}

async function storedTicket(page, title) {
  return page.evaluate(async (title) => {
    const store = window.LedgerBoardProjectStorage.createStore(window.indexedDB);
    const project = await store.active();
    if (!project) return null;
    const board = await store.read(project.id, 'BOARD.md');
    const history = await store.read(project.id, 'KANBAN-HISTORY.md');
    const pending = await store.pending(project.id);
    return { project: project.id, board, created: history ? window.LedgerBoardModel.parseHistory(history).events.filter((event) => event.event === 'created' && event.title === title) : [],
      pending: pending && { saveId: pending.saveId, board: pending.boardSource } };
  }, title);
}

test('a stored ticket is exactly once when the page leaves before hearing the save', async ({ page }) => {
  await start(page);
  await page.locator('#startNewBoardButton').click();
  await expect(page.locator('#boardView')).toBeVisible();
  await heldSaveResult(page);
  await addTicket(page, 'Stored before answer');
  await expect.poll(async () => (await storedTicket(page, 'Stored before answer'))?.board?.split('Stored before answer').length).toBe(2);
  await expect.poll(() => page.evaluate(() => window.__heldSaveResult?.type)).toBe('saveResult');
  await expect.poll(async () => (await storedTicket(page, 'Stored before answer'))?.pending).toBe(null);
  await page.evaluate(() => {
    window.dispatchEvent(new Event('pagehide'));
    return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  await page.reload();
  await expect(page.locator('#boardView')).toBeVisible();
  await expect(page.locator('.kanban-card').filter({ hasText: 'Stored before answer' })).toHaveCount(1);
  const stored = await storedTicket(page, 'Stored before answer');
  expect(stored.board.split('Stored before answer')).toHaveLength(2);
  expect(stored.created.map((event) => event.card)).toEqual(['AO-001']);
  expect(stored.pending).toBeNull();
});

test('sleep immediately after a board transaction cannot leave its earlier pending ticket behind', async ({ page }) => {
  await page.addInitScript(() => {
    let storage;
    Object.defineProperty(window, 'LedgerBoardProjectStorage', {
      configurable: true, get: () => storage,
      set(value) {
        if (!value?.createStore) { storage = value; return; }
        const create = value.createStore;
        window.__sleeping = false;
        window.__committed = false;
        window.__snapshots = 0;
        storage = { ...value, createStore: (...args) => {
          const store = create(...args);
          const board = store.board;
          const pending = store.pending;
          const pendingNow = store.pendingNow;
          const wrappedBoard = async (...args) => {
            const result = await board(...args);
            if (window.__sleepAfterBoard && result?.changed?.includes('BOARD.md')) window.__committed = true;
            return result;
          };
          const wrappedPending = async (id, value, expected, owner) => {
            if (value === null && window.__committed) {
              window.__sleeping = true;
              throw new window.DOMException('The page was thrown away.', 'InvalidStateError');
            }
            const result = await pending(id, value, expected, owner);
            if (value?.boardSource && !window.__committed) window.__snapshots++;
            return result;
          };
          const wrappedPendingNow = (id, value, owner) => {
            if (value?.boardSource && !window.__committed) window.__snapshots++;
            return pendingNow(id, value, owner);
          };
          return { ...store, get persistent() { return store.persistent; }, board: wrappedBoard, pending: wrappedPending, pendingNow: wrappedPendingNow };
        } };
      },
    });
  });
  await start(page);
  await page.locator('#startNewBoardButton').click();
  await expect(page.locator('#boardView')).toBeVisible();
  await heldSaveResult(page);
  await page.evaluate(() => { window.__sleepAfterBoard = true; });
  await addTicket(page, 'Kept after sleep');
  await expect.poll(() => page.evaluate(() => window.__snapshots)).toBeGreaterThan(0);
  await expect.poll(() => page.evaluate(() => window.__committed)).toBe(true);
  await page.reload();
  await expect(page.locator('#boardView')).toBeVisible();
  await expect(page.locator('.kanban-card').filter({ hasText: 'Kept after sleep' })).toHaveCount(1);
  const stored = await storedTicket(page, 'Kept after sleep');
  expect(stored.board.split('Kept after sleep')).toHaveLength(2);
  expect(stored.created.map((event) => event.card)).toEqual(['AO-001']);
  expect(stored.pending).toBeNull();
});

test('Enter then Escape keeps a submitted ticket while a new board is opening', async ({ page }) => {
  await page.goto('/?standalone#board');
  await expect(page.locator('#addCardButton')).toBeEnabled();
  await page.evaluate(() => {
    const api = window.acquireVsCodeApi();
    const post = api.postMessage;
    window.__heldNewBoard = null;
    api.postMessage = (message) => {
      if (message.type === 'newBoard') window.__heldNewBoard = message;
      else post(message);
    };
    window.__releaseNewBoard = () => { post(window.__heldNewBoard); };
  });
  await page.getByRole('button', { name: 'Add ticket to Doing' }).click();
  await expect.poll(() => page.evaluate(() => window.__heldNewBoard?.type)).toBe('newBoard');
  const field = page.getByRole('textbox', { name: 'Ticket title' });
  await field.fill('Submitted while opening');
  await field.press('Enter');
  await field.press('Escape');
  await expect(field).toBeHidden();
  await page.evaluate(() => window.__releaseNewBoard());
  await expect(page.locator('#column-doing .kanban-card').filter({ hasText: 'Submitted while opening' })).toHaveCount(1);
  await expect(field).toBeHidden();
  await expect.poll(async () => (await storedTicket(page, 'Submitted while opening'))?.created?.map((event) => event.card)).toEqual(['AO-001']);
});

test('a diagram keeps its project when the first board and ticket join it', async ({ page }) => {
  await start(page);
  await newDiagram(page);
  const project = await page.evaluate(async () => (await window.LedgerBoardProjectStorage.createStore(window.indexedDB).active())?.id);
  await board(page);
  await expect(page.locator('#welcomePanel')).toBeHidden();
  await expect(page.locator('#kanbanBoard .kanban-column')).toHaveCount(5);
  await expect(page.locator('#boardToolbar').getByRole('button', { name: 'New ticket' })).toBeVisible();
  await expect(page.locator('#boardToolbar').getByRole('button', { name: 'Filters' })).toBeHidden();
  await addTicket(page);
  await expect(page.locator('#projectName')).toHaveText('Bridge');
  await page.locator('#startDiagramsLink').click();
  await page.getByTestId('topbar-home').click();
  await page.getByRole('button', { name: 'Link Bridge to tickets' }).click();
  await expect(page.locator('.studio-ticket-links')).not.toContainText('null');
  await page.getByRole('button', { name: 'New ticket', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Ticket title' })).toBeFocused();
  await page.getByRole('textbox', { name: 'Ticket title' }).press('Escape');
  await expect(page.getByRole('textbox', { name: 'Ticket title' })).toBeHidden();
  await page.getByRole('checkbox', { name: 'AO-001: First ticket' }).check();
  await board(page);
  await page.locator('.kanban-card').filter({ hasText: 'First ticket' }).locator('h3').click();
  await expect(page.getByRole('button', { name: 'Bridge, open linked diagram' })).toBeVisible();
  if (project) expect(await page.evaluate(async () => (await window.LedgerBoardProjectStorage.createStore(window.indexedDB).active())?.id)).toBe(project);
});

test('a folder containing only diagrams opens, is named and survives Continue', async ({ page, context }) => {
  await installDiagramFolder(page);
  await page.addInitScript(() => {
    window.__tabSelections = [];
    const set = window.Storage.prototype.setItem;
    window.Storage.prototype.setItem = function (key, value) {
      if (key === 'ledgerboard-tab-project') window.__tabSelections.push(JSON.parse(value).value);
      return set.call(this, key, value);
    };
  });
  await page.goto('/?standalone');
  await seedDiagramFolder(page, [{ path: 'Bridge.ledgerdraw', source: diagramSource('bridge', 'Bridge') }]);
  await page.locator('#landingOpenMenuButton').click();
  await page.locator('#projectPlaceComputer').click();
  await expect(page.locator('#projectName')).toHaveText('workspace');
  await expect(page.locator('#saveStateLabel')).toHaveText('Saved');
  await expect(page.locator('#diagramsView')).toBeVisible();
  await expect(page.getByTestId('home-card').filter({ hasText: 'Bridge' })).toBeVisible();
  expect(await page.evaluate(() => window.__tabSelections)).toEqual([{ computer: expect.any(String) }]);
  await page.locator('#boardActionsToggle').click();
  await page.locator('#projectPlaceButton').click();
  await expect(page.locator('#projectPlaceDialog')).toBeVisible();
  await expect(page.locator('#projectPlaceSummary')).toHaveText('One folder holds 1 diagram.');
  await expect(page.locator('#projectPlaceName')).toHaveValue('workspace');
  await page.locator('#projectPlaceClose').click();
  await page.locator('#startHomeLink').click();
  await expect(page.locator('#startContinue')).toHaveAccessibleName('Continue workspace');
  await page.reload();
  await expect(page.locator('#startContinue')).toHaveAccessibleName('Continue workspace');
  await expect(page.locator('#startContinue')).toBeVisible();
  await page.reload();
  await expect(page.locator('#startContinue')).toHaveAccessibleName('Continue workspace');
  await expect(page.locator('#startContinue')).toBeVisible();
  expect(await page.evaluate(() => window.__tabSelections)).not.toContainEqual({ id: null });
  const second = await context.newPage();
  await second.goto('/?standalone');
  await expect(second.locator('#startContinue')).toHaveAccessibleName('Continue workspace');
  await expect(second.locator('#startContinue')).toBeVisible();
  await second.close();
  await page.locator('#startContinue').click();
  await expect(page.locator('#projectName')).toHaveText('workspace');
  await expect(page.locator('#startHome')).toBeHidden();
  await expect(page.locator('#diagramsView')).toBeVisible();
  await board(page);
  await expect(page.locator('#saveStateLabel')).toHaveText('Saved');
  await addTicket(page);
  await expect.poll(() => page.evaluate(async () => {
    const directory = await (await navigator.storage.getDirectory()).getDirectoryHandle('workspace');
    return Promise.all(['BOARD.md', 'KANBAN-CONFIG.md', 'KANBAN-HISTORY.md'].map(async (name) => {
      try { return Boolean(await directory.getFileHandle(name)); } catch (error) { if (error.name === 'NotFoundError') return false; throw error; }
    }));
  })).toEqual([true, true, true]);
});

test('a second project clears the gallery and the open drawing', async ({ page }) => {
  await start(page);
  await newDiagram(page, 'First');
  await board(page);
  await addTicket(page);
  await page.evaluate(() => {
    window.__tabSelections = [];
    const set = window.Storage.prototype.setItem;
    window.Storage.prototype.setItem = function (key, value) {
      if (key === 'ledgerboard-tab-project') window.__tabSelections.push(JSON.parse(value).value);
      return set.call(this, key, value);
    };
  });
  await page.locator('#boardActionsToggle').click();
  await page.locator('#newBoardButton').click();
  await expect(page.locator('.kanban-card')).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.__tabSelections)).toEqual([{ id: expect.any(String) }]);
  await page.locator('#startDiagramsLink').click();
  await expect(page.getByTestId('topbar-title')).toBeHidden();
  await expect(page.getByTestId('home-card')).toHaveCount(0);
  await expect(page.locator('#studioHome').getByText('First', { exact: true })).toHaveCount(0);
});

for (const route of ['project menu', 'Home']) {
  test(`New board from ${route} leaves an open drawing and focuses the new board`, async ({ page }) => {
    await start(page);
    await newDiagram(page, 'First');
    await board(page);
    await addTicket(page);
    await newDiagram(page, 'Second');
    const old = await page.evaluate(async () => (await window.LedgerBoardProjectStorage.createStore(window.indexedDB).active()).id);
    if (route === 'project menu') {
      await page.locator('#boardActionsToggle').click();
      await page.locator('#newBoardButton').click();
    } else {
      await page.locator('#startHomeLink').click();
      await expect(page.locator('#startHome')).toBeVisible();
      await page.locator('#startNewBoardButton').click();
    }
    await expect(page.locator('#boardView')).toBeVisible();
    await expect(page.locator('#quickAddComposer textarea')).toBeFocused();
    await expect(page.locator('.kanban-card')).toHaveCount(0);
    await page.locator('#quickAddComposer textarea').fill('New project ticket');
    await page.locator('#quickAddComposer textarea').press('Enter');
    await expect(page.locator('[data-card-id="AO-001"]')).toContainText('New project ticket');
    expect(await page.evaluate(async () => (await window.LedgerBoardProjectStorage.createStore(window.indexedDB).active()).id)).not.toBe(old);
    await page.locator('#startDiagramsLink').click();
    await expect(page.getByTestId('home-card')).toHaveCount(0);
    await expect(page.getByTestId('topbar-title')).toBeHidden();
  });
}

test('opening a board project from the studio leaves the old drawing and shows its tickets', async ({ page }) => {
  await start(page);
  await newDiagram(page, 'First');
  await board(page);
  await addTicket(page, 'First project ticket');
  await renameProject(page, 'First project');
  await page.locator('#boardActionsToggle').click();
  await page.locator('#newBoardButton').click();
  await expect(page.locator('#quickAddComposer textarea')).toBeFocused();
  await addTicket(page, 'Second project ticket');
  await renameProject(page, 'Second project');
  await newDiagram(page, 'Second drawing');
  await page.locator('#boardActionsToggle').click();
  await page.getByRole('menuitem', { name: 'Open a project' }).click();
  await page.locator('#projectOpenLocal').getByRole('button', { name: /First project/ }).click();
  await expect(page.locator('#boardView')).toBeVisible();
  await expect(page.locator('[data-card-id="AO-001"]')).toContainText('First project ticket');
  await expect(page.locator('#quickAddComposer')).toBeHidden();
  await page.locator('#startDiagramsLink').click();
  await expect(page.getByTestId('topbar-title')).toBeHidden();
  await expect(page.getByTestId('home-card').filter({ hasText: 'Second drawing' })).toHaveCount(0);
});

test('starting an empty folder from a drawing leaves the drawing and shows the board invitation', async ({ page }) => {
  await installDiagramFolder(page);
  await start(page);
  await newDiagram(page, 'First');
  await page.locator('#boardActionsToggle').click();
  await page.getByRole('menuitem', { name: 'Open a project' }).click();
  await page.locator('#projectPlaceComputer').click();
  await expect(page.locator('#projectFolderQuestion')).toBeVisible();
  await page.locator('#projectFolderStart').click();
  await expect(page.locator('#boardView')).toBeVisible();
  await expect(page.locator('.draft-first-ticket')).toHaveText('What needs doing?');
  await expect(page.getByTestId('topbar-title')).toBeHidden();
  expect(await page.evaluate(async () => {
    const directory = await (await navigator.storage.getDirectory()).getDirectoryHandle('workspace');
    const names = [];
    for await (const name of directory.keys()) names.push(name);
    return names;
  })).toEqual([]);
});

test('an empty folder asks before it becomes a project', async ({ page }) => {
  await installDiagramFolder(page);
  await start(page);
  await page.locator('#landingOpenMenuButton').click();
  await page.locator('#projectPlaceComputer').click();
  await expect(page.getByRole('dialog')).toContainText('workspace');
  await expect(page.locator('#projectPlaceCopy')).toBeHidden();
  await expect(page.locator('#projectFolderQuestionCopy')).toHaveText('The folder “workspace” has no board or diagrams yet.');
  await expect(page.getByRole('button', { name: 'Start a new project here' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Choose another folder' })).toBeVisible();
  expect(await page.evaluate(async () => {
    const directory = await (await navigator.storage.getDirectory()).getDirectoryHandle('workspace');
    const names = [];
    for await (const name of directory.keys()) names.push(name);
    return names;
  })).toEqual([]);
  await page.getByRole('button', { name: 'Start a new project here' }).click();
  await expect(page.locator('#projectPlaceDialog')).toBeHidden();
  await expect(page.locator('#kanbanBoard .kanban-column')).toHaveCount(5);
  expect(await page.evaluate(async () => {
    const directory = await (await navigator.storage.getDirectory()).getDirectoryHandle('workspace');
    const names = [];
    for await (const name of directory.keys()) names.push(name);
    return names;
  })).toEqual([]);
  await addTicket(page);
  await expect.poll(() => page.evaluate(async () => {
    const directory = await (await navigator.storage.getDirectory()).getDirectoryHandle('workspace');
    return Promise.all(['BOARD.md', 'KANBAN-CONFIG.md', 'KANBAN-HISTORY.md'].map(async (name) => {
      try { return Boolean(await directory.getFileHandle(name)); } catch (error) { if (error.name === 'NotFoundError') return false; throw error; }
    }));
  })).toEqual([true, true, true]);
});

test('removing a diagrams-only folder forgets it without deleting its files', async ({ page }) => {
  await installDiagramFolder(page);
  await start(page);
  await seedDiagramFolder(page, [{ path: 'Bridge.ledgerdraw', source: diagramSource('bridge', 'Bridge') }]);
  await page.locator('#landingOpenMenuButton').click();
  await page.locator('#projectPlaceComputer').click();
  await expect(page.locator('#projectName')).toHaveText('workspace');
  await page.locator('#boardActionsToggle').click();
  await page.getByRole('menuitem', { name: 'Remove from this device' }).click();
  await expect(page.locator('#startHome')).toBeVisible();
  await expect(page.locator('#toastRegion')).toContainText('workspace');
  await page.reload();
  await expect(page.locator('#startHome')).toBeVisible();
  await page.locator('#landingOpenApp').click();
  await page.locator('#startDiagramsLink').click();
  await expect(page.getByTestId('home-card')).toHaveCount(0);
  expect(await page.evaluate(async () => {
    const directory = await (await navigator.storage.getDirectory()).getDirectoryHandle('workspace');
    return Boolean(await (await directory.getDirectoryHandle('diagrams')).getFileHandle('Bridge.ledgerdraw'));
  })).toBe(true);
});

test('an empty studio offers a ticket field and links the first ticket without leaving the drawing', async ({ page }) => {
  await start(page);
  await newDiagram(page);
  await page.getByTestId('topbar-link-tickets').click();
  const title = page.locator('.studio-ticket-links').getByRole('textbox', { name: 'Ticket title' });
  await expect(title).toBeFocused();
  await expect(page.getByText('Put it on a new ticket')).toBeVisible();
  await expect(page.getByText('No open tickets on this board.')).toBeHidden();
  await expect(page.locator('.studio-ticket-links')).not.toContainText('null');
  const row = page.locator('.studio-ticket-links__new');
  const field = await row.getByRole('textbox').boundingBox();
  const add = await row.getByRole('button', { name: 'Add' }).boundingBox();
  expect(Math.abs(field.y - add.y)).toBeLessThan(2);
  expect(Math.abs(field.height - add.height)).toBeLessThan(2);
  expect(field.width).toBeGreaterThan(add.width);
  await expect(row.getByRole('textbox')).toHaveCSS('font-size', '15px');
  await title.fill('From the drawing');
  await title.press('Enter');
  await expect(page.getByRole('checkbox', { name: 'AO-001: From the drawing' })).toBeChecked();
  await expect(title).toBeHidden();
  await expect(page.getByRole('button', { name: 'New ticket', exact: true })).toBeFocused();
  await expect(page.getByTestId('topbar-title')).toHaveText('Bridge');
  await expect(page.locator('#projectName')).toHaveText('Bridge');
  await page.keyboard.press('Escape');
  await board(page);
  await page.locator('.kanban-card').filter({ hasText: 'From the drawing' }).locator('h3').click();
  await expect(page.getByRole('button', { name: 'Bridge, open linked diagram' })).toBeVisible();
});

test('an external file is copied before linking and its original stays untouched', async ({ page }) => {
  await start(page);
  await page.locator('#startNewBoardButton').click();
  await expect(page.locator('#boardView')).toBeVisible();
  await addTicket(page);
  const source = diagramSource('outside', 'Outside');
  await page.evaluate(async (value) => {
    const directory = await (await navigator.storage.getDirectory()).getDirectoryHandle('external', { create: true });
    const file = await directory.getFileHandle('Outside.ledgerdraw', { create: true });
    const writable = await file.createWritable();
    await writable.write(value);
    await writable.close();
    window.showOpenFilePicker = async () => [file];
  }, source);
  await page.locator('#startDiagramsLink').click();
  await page.getByTestId('home-open').click();
  await page.getByRole('menuitem', { name: 'Open a file…' }).click();
  await expect(page.getByTestId('topbar-title')).toHaveText('Outside');
  await page.getByTestId('topbar-link-tickets').click();
  await page.getByRole('checkbox', { name: 'AO-001: First ticket' }).check();
  await expect(page.locator('#toastRegion')).toContainText('Copied Outside to this project and linked it to AO-001.');
  await expect.poll(() => page.evaluate(async () => {
    const store = window.LedgerBoardProjectStorage.createStore(window.indexedDB);
    const project = await store.active();
    const file = (await store.entries(project.id)).find((item) => item.path === 'diagrams/Outside.ledgerdraw');
    return Boolean(file?.source && file.source.includes('AO-001'));
  })).toBe(true);
  expect(await page.evaluate(async () => {
    const directory = await (await navigator.storage.getDirectory()).getDirectoryHandle('external');
    return (await (await directory.getFileHandle('Outside.ledgerdraw')).getFile()).text();
  })).toBe(source);
  await board(page);
  await page.locator('.kanban-card').filter({ hasText: 'First ticket' }).locator('h3').click();
  await expect(page.getByRole('button', { name: 'Outside, open linked diagram' })).toBeVisible();
});

test('each tab resumes its own project and a diagram address opens its owner', async ({ page, context }) => {
  await start(page);
  await newDiagram(page, 'First project');
  await board(page);
  await addTicket(page, 'In first');
  const first = await page.evaluate(async () => (await window.LedgerBoardProjectStorage.createStore(window.indexedDB).active()).id);
  const second = await context.newPage();
  await start(second);
  await second.locator('#startNewBoardButton').click();
  await expect(second.locator('#boardView')).toBeVisible();
  await renameProject(second, 'Second project');
  await newDiagram(second, 'Other drawing');
  const address = await second.evaluate(() => window.location.hash);
  const secondId = await second.evaluate(async () => (await window.LedgerBoardProjectStorage.createStore(window.indexedDB).active()).id);
  expect(secondId).not.toBe(first);
  await page.reload();
  await expect(page.locator('#projectName')).toHaveText('First project');
  await expect(page.locator('.kanban-card').filter({ hasText: 'In first' })).toBeVisible();
  await page.goto(`/?standalone${address}`);
  await expect(page.locator('#projectName')).toHaveText('Second project');
  await expect(page.getByTestId('topbar-title')).toHaveText('Other drawing');
  await expect(second.locator('#projectName')).toHaveText('Second project');
});

test('a second tab sees the first board and tickets added to the same diagram project', async ({ page, context }) => {
  await start(page);
  await newDiagram(page, 'Bridge');
  const project = await page.evaluate(async () => (await window.LedgerBoardProjectStorage.createStore(window.indexedDB).active()).id);
  const second = await context.newPage();
  await second.goto('/?standalone#board');
  await expect(second.locator('#projectName')).toHaveText('Bridge');
  await expect(second.locator('#column-inbox .draft-first-ticket')).toHaveText('What needs doing?');
  await page.locator('#startHomeLink').click();
  await page.locator('#startNewBoardButton').click();
  await expect(page.locator('#boardView')).toBeVisible();
  await expect(second.locator('#boardToolbar').getByRole('button', { name: 'Filters' })).toBeVisible();
  await addTicket(page, 'First in this project');
  await expect(second.locator('.kanban-card').filter({ hasText: 'First in this project' })).toBeVisible();
  await addTicket(page, 'Second in this project');
  await expect(second.locator('.kanban-card').filter({ hasText: 'Second in this project' })).toBeVisible();
  expect(await second.evaluate(async () => (await window.LedgerBoardProjectStorage.createStore(window.indexedDB).active()).id)).toBe(project);
});

test('a second tab never saves a live tab’s pending ticket twice', async ({ page, context }) => {
  await start(page);
  await page.locator('#startNewBoardButton').click();
  await expect(page.locator('#boardView')).toBeVisible();
  await addTicket(page, 'Only once');
  const project = await page.evaluate(async () => (await window.LedgerBoardProjectStorage.createStore(window.indexedDB).active()).id);
  await expect.poll(() => page.evaluate(async (id) => Boolean((await window.LedgerBoardProjectStorage.createStore(window.indexedDB).pending(id))?.owner), project)).toBe(true);
  const second = await context.newPage();
  await second.goto('/?standalone#board');
  await expect(second.locator('#boardView')).toBeVisible();
  await expect.poll(() => page.evaluate(async (id) => {
    const store = window.LedgerBoardProjectStorage.createStore(window.indexedDB);
    return (await store.read(id, 'BOARD.md')).split('Only once').length - 1;
  }, project)).toBe(1);
  await expect(second.locator('.kanban-card').filter({ hasText: 'Only once' })).toHaveCount(1);
  await expect(second.locator('[data-card-id="AO-002"]')).toHaveCount(0);
  await expect.poll(() => page.evaluate(async (id) => (await window.LedgerBoardProjectStorage.createStore(window.indexedDB).pending(id)) === null, project)).toBe(true);
});

test('an unnamed project has one name in the bar, browser and Rename', async ({ page }) => {
  await start(page);
  await newDiagram(page, 'Untitled diagram');
  await expect(page.locator('#projectName')).toHaveText('Untitled project');
  await expect(page).toHaveTitle('LedgerBoard · Untitled project');
  await page.locator('#boardActionsToggle').click();
  await page.locator('#projectRenameButton').click();
  await expect(page.locator('#projectRenameName')).toHaveValue('Untitled project');
});

test('a diagrams-only workspace in VS Code starts its board from the selected column', async ({ page }) => {
  await page.addInitScript(() => { window.ledgerboardHoldInitialLoad = true; });
  await page.goto('/');
  await expect.poll(() => page.evaluate(() => Boolean(window.ledgerboardHarness?.lastPosted('ready')))).toBe(true);
  await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { type: 'diagramWorkspace', name: 'workspace' } })));
  await expect(page.locator('#projectName')).toHaveText('workspace');
  await expect(page.locator('#kanbanBoard .kanban-column')).toHaveCount(5);
  await page.getByRole('button', { name: 'Add ticket to Doing' }).click();
  await expect.poll(() => page.evaluate(() => window.ledgerboardHarness.lastPosted('initializeDiagramBoard'))).toMatchObject({ type: 'initializeDiagramBoard' });
  await expect(page.locator('.draft-first-ticket')).toHaveCount(0);
  await page.keyboard.type('Kept while the workspace opens');
  await expect(page.locator('#quickAddComposer textarea')).toHaveValue('Kept while the workspace opens');
  await page.getByRole('button', { name: 'Add ticket to Doing' }).click();
  expect(await page.evaluate(() => window.ledgerboardHarness.posted.filter((message) => message.type === 'initializeDiagramBoard').length)).toBe(1);
  await page.evaluate(() => window.ledgerboardHarness.releaseInitialLoad());
  await expect(page.locator('#quickAddComposer')).toHaveAttribute('data-column', 'doing');
  await expect(page.locator('#quickAddComposer textarea')).toBeFocused();
  await expect(page.locator('#quickAddComposer textarea')).toHaveValue('Kept while the workspace opens');
  await page.keyboard.press('Enter');
  await expect(page.locator('#column-doing .kanban-card').filter({ hasText: 'Kept while the workspace opens' })).toHaveCount(1);
});

for (const width of [1280, 390, 375]) {
  test(`the empty Board tab keeps its invitation and toolbar in place at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto('/?standalone#board');
    const toolbar = page.locator('#boardToolbar');
    const add = page.locator('#addCardButton');
    await expect(add).toBeEnabled();
    await expect(toolbar.getByRole('button', { name: 'Open a project' })).toBeVisible();
    if (width < 380) await expect(toolbar.getByRole('button', { name: 'Try the sample board' })).toBeHidden();
    else await expect(toolbar.getByRole('button', { name: 'Try the sample board' })).toBeVisible();
    await expect(toolbar.getByRole('button', { name: 'Dismiss tip' })).toBeHidden();
    await expect(page.locator('#boardGuideButton svg')).toBeHidden();
    await expect(page.locator('#boardGuideButton')).toHaveCSS('text-decoration-line', 'underline');
    await expect(page.locator('#boardGuideButton')).toHaveCSS('font-size', width < 400 ? '12px' : '13px');
    await expect(toolbar.getByRole('button', { name: 'Filters' })).toBeHidden();
    await expect(toolbar.getByRole('button', { name: 'Analytics' })).toBeHidden();
    await expect(toolbar.getByRole('button', { name: 'Link diagrams' })).toBeHidden();
    const bounds = await toolbar.boundingBox();
    const action = await add.boundingBox();
    const open = await page.locator('#boardOpenProjectButton').boundingBox();
    expect(Math.abs(bounds.x + bounds.width - action.x - action.width)).toBeLessThan(18);
    expect(open.x + open.width).toBeLessThan(action.x);
    await expect(page.locator('#column-inbox .draft-first-ticket')).toHaveText('What needs doing?');
    await expect(page.locator('#column-inbox #draftHint')).toHaveCount(0);
    if (width < 760) await page.locator('#mobileColumnTabs [data-column="doing"]').click();
    await page.getByRole('button', { name: 'Add ticket to Doing' }).click();
    await expect(page.locator('#quickAddComposer')).toHaveAttribute('data-column', 'doing');
    await expect(page.locator('#column-doing #quickAddComposer textarea')).toBeFocused();
    await expect(page.locator('#column-doing').getByText('Work in progress')).toHaveCount(0);
    await expect(page.locator('#column-inbox .draft-first-ticket')).toHaveCount(0);
    await page.locator('#quickAddComposer').getByRole('button', { name: 'Cancel' }).click();
    await expect(page.locator('#column-inbox .draft-first-ticket')).toHaveText('What needs doing?');
    await page.getByRole('button', { name: 'Add ticket to Doing' }).click();
    await addTicket(page, 'In another column');
    await expect(page.locator('#column-inbox .empty-column')).toContainText('Inbox is clear');
    await expect(page.locator('#quickAddComposer')).toHaveAttribute('data-column', 'doing');
  });
}

for (const width of [1280, 390]) {
  test(`the ticket popover keeps its place when New ticket opens at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await start(page);
    await page.locator('#startNewBoardButton').click();
    await addTicket(page);
    await newDiagram(page);
    await page.getByTestId('topbar-home').click();
    await page.getByRole('button', { name: 'Link Bridge to tickets' }).click();
    const dialog = page.getByRole('dialog', { name: 'Which tickets should show it?' });
    const before = await dialog.boundingBox();
    await page.getByRole('button', { name: 'New ticket', exact: true }).click();
    await expect(page.getByRole('textbox', { name: 'Ticket title' })).toBeVisible();
    const bounds = await dialog.boundingBox();
    expect(bounds.x).toBeGreaterThanOrEqual(8);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(width - 8);
    expect(bounds.x).toBe(before.x);
    expect(bounds.width).toBe(before.width);
    await page.getByRole('textbox', { name: 'Ticket title' }).press('Escape');
    await expect(page.getByRole('textbox', { name: 'Ticket title' })).toBeHidden();
    await expect(page.getByRole('button', { name: 'New ticket', exact: true })).toBeFocused();
    const after = await dialog.boundingBox();
    expect(after.x).toBe(before.x);
    expect(after.width).toBe(before.width);
  });
}

test('an empty ticket and diagram tray offer a new drawing, and Remove returns to Home', async ({ page }) => {
  await start(page);
  await page.locator('#startNewBoardButton').click();
  await addTicket(page, 'No diagram');
  await page.locator('.kanban-card').filter({ hasText: 'No diagram' }).locator('h3').click();
  await expect(page.locator('#cardDiagramHint')).toHaveText('If a picture would help, draw one.');
  await expect(page.locator('#cardDiagramChoose')).toBeHidden();
  await expect(page.locator('#cardDiagramDraw')).toBeVisible();
  await expect(page.locator('#cardDiagramContent')).toHaveAttribute('data-state', 'unavailable');
  const primary = await page.locator('#cardDiagramDraw').evaluate((button) => getComputedStyle(button).backgroundColor);
  await page.locator('#cardPanelClose').click();
  await page.locator('#boardLinkDiagramsButton').click();
  await expect(page.locator('#boardDiagramTrayHint')).toHaveText('No diagrams yet.');
  await expect(page.locator('#boardDiagramTrayNew')).toBeVisible();
  await expect(page.locator('#boardDiagramTrayNew')).toHaveCSS('background-color', primary);
  await page.locator('#boardDiagramTrayClose').click();
  await page.locator('#boardActionsToggle').click();
  await page.getByRole('menuitem', { name: 'Remove from this device' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(page.locator('#startHome')).toBeVisible();
  await expect(page.locator('#toastRegion')).toContainText('was removed from this device.');
});
