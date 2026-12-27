import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Key, Origin } from 'selenium-webdriver';
import { By, InputBox, VSBrowser, WebView, Workbench, type WebElement } from 'vscode-extension-tester';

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

async function quickAdd(view: WebView, value: string): Promise<void> {
  const input = await element(view, '#quickAddComposer textarea');
  await input.sendKeys(value);
  await input.sendKeys(Key.ENTER);
  await element(view, '.kanban-column[data-column="inbox"] .kanban-card[data-card-id="AO-001"]');
}

async function dragTicket(view: WebView): Promise<void> {
  const ticket = await element(view, '.kanban-column[data-column="inbox"] .kanban-card[data-card-id="AO-001"]');
  const target = await element(view, '.card-list[data-column="doing"]');
  const driver = VSBrowser.instance.driver;
  const geometry = await driver.executeScript<{ viewport: number; canvas: { x: number; width: number } }>(
    `const canvas = document.getElementById("boardCanvas"); canvas.scrollLeft = 0; const rect = canvas.getBoundingClientRect();
     window.ledgerboardUiDragTrace = [];
     for (const type of ["pointerdown", "pointerup", "dragstart", "dragenter", "dragover", "drop", "dragend"]) {
       document.addEventListener(type, (event) => {
         const target = event.target instanceof Element ? event.target.closest(".kanban-card,.card-list,.kanban-column,.quick-add") : null;
         window.ledgerboardUiDragTrace.push({ type, target: target?.className, column: target?.dataset.column, x: event.clientX, y: event.clientY, buttons: event.buttons });
         if (window.ledgerboardUiDragTrace.length > 60) window.ledgerboardUiDragTrace.shift();
       }, true);
     }
     return { viewport: innerWidth, canvas: { x: rect.x, width: rect.width } };`,
  );
  const sourceRect = await ticket.getRect();
  const targetRect = await target.getRect();
  const visible = Math.min(targetRect.width, Math.min(geometry.viewport, geometry.canvas.x + geometry.canvas.width) - targetRect.x - 12);
  assert.ok(sourceRect.x >= 0 && sourceRect.x < targetRect.x && visible > 40,
    `The source and a usable part of the target must be visible in the editor: ${JSON.stringify({ geometry, sourceRect, targetRect, visible })}`);
  const start = { x: sourceRect.x + 30, y: sourceRect.y + 20 };
  const end = { x: targetRect.x + visible / 2, y: targetRect.y + 75 };
  await driver.actions()
    .move({ origin: ticket, x: Math.round(-sourceRect.width / 2 + 30), y: Math.round(-sourceRect.height / 2 + 20) })
    .press()
    .move({ origin: Origin.POINTER, x: 16, y: 10, duration: 150 })
    .perform();
  await wait('native ticket drag start', async () => (await ticket.getAttribute('class') ?? '').includes('is-dragging'));
  await driver.actions()
    .move({ origin: Origin.POINTER, x: Math.round(end.x - start.x - 16), y: Math.round(end.y - start.y - 10), duration: 250 })
    .perform();
  await driver.actions().move({ origin: Origin.POINTER, x: 1, y: 1, duration: 50 }).perform();
  try {
    await wait('native ticket drag target', async () => (await target.findElements(By.css('.is-drop-target'))).length > 0);
    await driver.actions().release().perform();
    await element(view, '.kanban-column[data-column="doing"] .kanban-card[data-card-id="AO-001"]');
  } catch (error) {
    const trace = await driver.executeScript('return window.ledgerboardUiDragTrace;');
    throw new Error(`Native ticket drag did not reach Doing: ${JSON.stringify({ geometry, start, end, trace })}`, { cause: error });
  }
}

async function closeTicket(view: WebView): Promise<void> {
  const button = await element(view, '#cardPanelClose');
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

async function boardStaysActive(workbench: Workbench): Promise<void> {
  const title = `LedgerBoard · ${path.basename(environment('LEDGERBOARD_UI_WORKSPACE'))}`;
  await wait('board stays the active editor', async () => await (await workbench.getEditorView().getActiveTab())?.getTitle() === title);
}

async function keyboardMove(view: WebView, workbench: Workbench, from: string, to: string, key: string): Promise<void> {
  await inFrame(view, async () => {
    const ticket = await element(view, `.kanban-column[data-column="${from}"] .kanban-card[data-card-id="AO-001"]`);
    await VSBrowser.instance.driver.executeScript('arguments[0].focus();', ticket);
    await ticket.sendKeys(Key.chord(Key.ALT, key));
    await element(view, `.kanban-column[data-column="${to}"] .kanban-card[data-card-id="AO-001"]`);
    assert.equal(await VSBrowser.instance.driver.executeScript('return document.activeElement.dataset.cardId;'), 'AO-001');
  });
  await boardStaysActive(workbench);
}

async function reportsThemes(view: WebView, workbench: Workbench): Promise<void> {
  for (const [theme, hostClass] of [
    ['Light Modern', 'vscode-light'],
    ['Dark Modern', 'vscode-dark'],
    ['Dark High Contrast', 'vscode-high-contrast'],
    ['Light High Contrast', 'vscode-high-contrast-light'],
  ]) {
    await workbench.executeCommand('Preferences: Color Theme');
    const picker = await InputBox.create(deadline);
    await picker.setText(theme);
    await picker.confirm();
    await inFrame(view, async () => {
      await wait(`${theme} reports`, async () => {
        const body = await view.findWebElement(By.css('body'));
        const classes = (await body.getAttribute('class') || '').split(' ');
        if (!classes.includes(hostClass)) {return false;}
        if (hostClass === 'vscode-high-contrast' && classes.includes('vscode-high-contrast-light')) {return false;}
        const reports = await view.findWebElements(By.css('#analyticsDetails:not([hidden])'));
        if (reports.length) {return true;}
        const toggle = await view.findWebElements(By.css('#analyticsDetailedToggle'));
        if (toggle.length && await toggle[0].isDisplayed()) {await toggle[0].click(); return false;}
        const board = await view.findWebElements(By.css('#boardAnalyticsButton'));
        if (board.length && await board[0].isDisplayed()) {await board[0].click();}
        return false;
      });
      const title = await element(view, '#analyticsTitle');
      assert.ok((await title.getText()).includes('tickets are open'), 'Reports must use plain ticket wording.');
      assert.equal(await title.getCssValue('outline-style'), 'none');
      const palette = await VSBrowser.instance.driver.executeScript<string[]>('const style = getComputedStyle(document.documentElement); return [style.getPropertyValue("--c-inbox").trim(), style.getPropertyValue("--c-next").trim()];');
      assert.notEqual(palette[0], palette[1], 'Inbox and Next must remain distinct in every host theme.');
      await (await element(view, '#boardActionsToggle')).click();
      await (await element(view, '#projectGuideButton')).click();
      const heading = await element(view, '#startGuideTitle');
      assert.equal(await VSBrowser.instance.driver.executeScript('return document.activeElement.id;'), 'startGuideTitle');
      assert.equal(await heading.getCssValue('outline-style'), 'none');
      assert.equal(await (await element(view, '#startGuideKeep')).getText(), 'Everything is saved in the workspace folder.');
      assert.equal(await (await view.findWebElement(By.id('startGuideSampleButton'))).isDisplayed(), false);
      await (await element(view, '#startGuideClose')).click();
    });
  }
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
    const navigation = path.join(environment('LEDGERBOARD_UI_WORKSPACE'), 'navigation.md');
    fs.writeFileSync(navigation, '# Navigation fixture\n', 'utf8');
    await VSBrowser.instance.openResources(navigation);
    await wait('the previous editor', async () => await (await workbench.getEditorView().getActiveTab())?.getTitle() === 'navigation.md');
    await workbench.executeCommand('LedgerBoard: Initialize Board in Folder');
    let view = await openBoard(workbench);
    await dismissInitialization(workbench);
    await boardStaysActive(workbench);
    if (await workbench.getSideBar().isDisplayed()) {
      const explorer = await workbench.getActivityBar().getViewControl('Explorer');
      assert.ok(explorer, 'The Explorer control must be available to close the primary sidebar.');
      await explorer.closeView();
      await wait('hidden primary sidebar', async () => !await workbench.getSideBar().isDisplayed());
    }

    await inFrame(view, async () => {
      const add = await element(view, '#addCardButton');
      assert.equal(await add.isEnabled(), true);
      await add.click();
      await quickAdd(view, firstTitle);
      await saved(view);
    });

    await wait('the created card and history on disk', () => {
      const board = read('BOARD.md');
      const created = history().find((event) => event.card === 'AO-001' && event.event === 'created');
      return column(board, 'inbox').includes(card({ id: 'AO-001', title: firstTitle, area: 'meta' }))
        && created?.title === firstTitle && created.to === 'inbox';
    });
    assert.ok(fs.existsSync(path.join(environment('LEDGERBOARD_UI_WORKSPACE'), 'KANBAN-CONFIG.md')));

    await keyboardMove(view, workbench, 'inbox', 'inbox', Key.ARROW_LEFT);
    await keyboardMove(view, workbench, 'inbox', 'next', Key.ARROW_RIGHT);
    await keyboardMove(view, workbench, 'next', 'inbox', Key.ARROW_LEFT);
    await inFrame(view, () => saved(view));

    await inFrame(view, async () => {
      const ticket = await element(view, '.kanban-column[data-column="inbox"] .kanban-card[data-card-id="AO-001"]');
      await ticket.click();
      await fill(view, movedTitle);
      await closeTicket(view);
      await saved(view);
      await dragTicket(view);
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
    await reportsThemes(view, workbench);
  });
});
