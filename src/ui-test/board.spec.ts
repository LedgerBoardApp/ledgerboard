import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Select } from 'selenium-webdriver/lib/select';
import { By, VSBrowser, WebView, Workbench, type WebElement } from 'vscode-extension-tester';

const repository = path.resolve(__dirname, '..', '..');
const manifest = JSON.parse(fs.readFileSync(path.join(repository, 'package.json'), 'utf8')) as {
  publisher: string; name: string; version: string;
};
const identity = `${manifest.publisher}.${manifest.name}`;
const { card } = require(path.join(repository, 'test', 'fixtures', 'board-fixtures.js')) as {
  card(options: { id: string; title: string; area: string }): string;
};
const { column, externalTicket, installedIdentity } = require(path.join(repository, 'test', 'fixtures', 'vscode-ui-fixture.js')) as {
  column(source: string, id: string): string;
  externalTicket(source: string, title: string): string;
  installedIdentity(extensions: string, id: string, version: string, repository: string): string;
};
const deadline = 20_000;
const firstTitle = 'Smoke ticket created';
const movedTitle = 'Smoke ticket moved';
const externalTitle = 'Watcher ticket from disk';

function environment(name: string): string {
  const value = process.env[name];
  assert.ok(value, `Missing UI test environment: ${name}`);
  return value;
}

function read(file: string): string {
  return fs.readFileSync(path.join(environment('LEDGERBOARD_UI_WORKSPACE'), file), 'utf8');
}

function history(): Array<{ card: string; event: string; title: string; from?: string; to?: string }> {
  return read('KANBAN-HISTORY.md').split(/\r?\n/)
    .filter((line) => line.startsWith('    {'))
    .map((line) => JSON.parse(line));
}

async function wait<T>(label: string, probe: () => T | Promise<T>): Promise<NonNullable<T>> {
  const started = Date.now();
  let last: unknown;
  while (Date.now() - started < deadline) {
    try {
      const value = await probe();
      if (value) {return value;}
    } catch (error) {
      last = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`${label} did not appear within ${deadline}ms.`, { cause: last });
}

async function element(view: WebView, selector: string): Promise<WebElement> {
  return wait(selector, async () => {
    const found = await view.findWebElements(By.css(selector));
    if (found.length !== 1 || !await found[0].isDisplayed()) {return undefined;}
    return found[0];
  });
}

async function inFrame(view: WebView, body: () => Promise<void>): Promise<void> {
  await view.switchToFrame(deadline);
  try {
    await body();
  } catch (error) {
    try {
      await VSBrowser.instance.takeScreenshot('ledgerboard-webview-failure');
    } catch (captureError) {
      console.warn(`Could not capture the webview failure: ${String(captureError)}`);
    }
    throw error;
  } finally {
    await view.switchBack();
  }
}

async function saved(view: WebView): Promise<void> {
  await wait('saved board state', async () => {
    const state = await view.findWebElements(By.css('#saveState[data-state="saved"]'));
    return state.length === 1;
  });
}

async function fill(view: WebView, value: string): Promise<void> {
  const input = await element(view, '#cardTitle');
  await input.clear();
  await input.sendKeys(value);
  assert.equal(await input.getAttribute('value'), value);
}

async function submit(view: WebView): Promise<void> {
  const button = await element(view, '#submitCardButton');
  assert.equal(await button.isEnabled(), true);
  await button.click();
  await wait('closed ticket dialog', async () => {
    const dialog = await view.findWebElement(By.id('cardDialog'));
    return !await dialog.isDisplayed();
  });
}

async function dismissInitialization(workbench: Workbench): Promise<void> {
  await wait('initialization notification', async () => {
    for (const notification of await workbench.getNotifications()) {
      if ((await notification.getMessage()).includes('LedgerBoard initialized')) {
        await notification.dismiss();
        return true;
      }
    }
    return false;
  });
}

async function openBoard(workbench: Workbench): Promise<WebView> {
  const title = `LedgerBoard · ${path.basename(environment('LEDGERBOARD_UI_WORKSPACE'))}`;
  const editor = await wait(title, async () => {
    const found = await workbench.getEditorView().getOpenEditorTitles();
    return found.includes(title);
  });
  assert.equal(editor, true);
  return new WebView();
}

describe('Installed LedgerBoard VSIX', function () {
  this.timeout(240_000);

  before(async function () {
    this.timeout(60_000);
    assert.deepEqual(fs.readdirSync(environment('LEDGERBOARD_UI_WORKSPACE')), [], 'The single-folder UI workspace must start empty.');
    const extensions = environment('EXTENSIONS_FOLDER');
    const location = await wait('installed extension registry', () => installedIdentity(extensions, identity, manifest.version, repository));
    assert.ok(fs.statSync(environment('LEDGERBOARD_UI_VSIX')).isFile(), 'The exact input VSIX must still exist.');
    const requested = environment('CODE_VERSION');
    if (requested !== 'latest') {assert.equal(VSBrowser.instance.version, requested);}
    console.log(`Installed ${identity}@${manifest.version} from ${location}; VS Code ${VSBrowser.instance.version}.`);
  });

  it('initializes, edits, moves, persists and refreshes an externally changed board', async () => {
    const workbench = new Workbench();
    await VSBrowser.instance.setSize(1000, 700);
    await workbench.executeCommand('LedgerBoard: Initialize Board in Folder');
    let view = await openBoard(workbench);
    await dismissInitialization(workbench);

    await inFrame(view, async () => {
      const add = await element(view, '#addCardButton');
      assert.equal(await add.isEnabled(), true);
      await add.click();
      await fill(view, firstTitle);
      await submit(view);
      await saved(view);
    });

    await wait('the created card and history on disk', () => {
      const board = read('BOARD.md');
      const created = history().find((event) => event.card === 'AO-001' && event.event === 'created');
      return column(board, 'inbox').includes(card({ id: 'AO-001', title: firstTitle, area: 'meta' }))
        && created?.title === firstTitle && created.to === 'inbox';
    });
    assert.ok(fs.existsSync(path.join(environment('LEDGERBOARD_UI_WORKSPACE'), 'KANBAN-CONFIG.md')));

    await inFrame(view, async () => {
      const ticket = await element(view, '.kanban-column[data-column="inbox"] .kanban-card[data-card-id="AO-001"]');
      await ticket.click();
      await fill(view, movedTitle);
      const select = new Select(await element(view, '#cardColumn'));
      await select.selectByValue('doing');
      await submit(view);
      await element(view, '.kanban-column[data-column="doing"] .kanban-card[data-card-id="AO-001"]');
      await saved(view);
    });

    await wait('the edited and moved card and history on disk', () => {
      const board = read('BOARD.md');
      const events = history().filter((event) => event.card === 'AO-001');
      return column(board, 'doing').includes(card({ id: 'AO-001', title: movedTitle, area: 'meta' }))
        && !column(board, 'inbox').includes('AO-001')
        && events.some((event) => event.event === 'moved' && event.from === 'inbox' && event.to === 'doing')
        && events.some((event) => event.event === 'updated' && event.title === movedTitle);
    });

    await VSBrowser.instance.reloadWindow();
    await workbench.executeCommand('LedgerBoard: Open Board');
    view = await openBoard(workbench);
    await inFrame(view, async () => {
      const ticket = await element(view, '.kanban-column[data-column="doing"] .kanban-card[data-card-id="AO-001"]');
      assert.ok((await ticket.getText()).includes(movedTitle), 'The edited ticket must survive reopening.');
      await saved(view);
    });

    const boardFile = path.join(environment('LEDGERBOARD_UI_WORKSPACE'), 'BOARD.md');
    const current = fs.readFileSync(boardFile, 'utf8');
    fs.writeFileSync(boardFile, externalTicket(current, externalTitle), 'utf8');
    await inFrame(view, async () => {
      const external = await element(view, '.kanban-column[data-column="inbox"] .kanban-card[data-card-id="AO-002"]');
      assert.ok((await external.getText()).includes(externalTitle), 'The watcher must refresh the open board without a manual reload.');
      const moved = await element(view, '.kanban-column[data-column="doing"] .kanban-card[data-card-id="AO-001"]');
      assert.ok((await moved.getText()).includes(movedTitle));
    });
    assert.ok(read('BOARD.md').includes(externalTitle), 'The watcher must not overwrite the external edit.');
  });
});
