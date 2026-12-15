import { expect, test } from '@playwright/test';

import { openBoard, openCardDialog } from './helpers.mjs';

const CHECKOUT = `{
  "version": 1,
  "id": "checkout",
  "title": "Checkout",
  "tickets": ["AO-002"],
  "pages": {
    "p1": {
      "name": "Overview",
      "objects": {
        "a": {"box":[0,0,140,60],"kind":"rect","text":"Checkout"},
        "b": {"box":[260,0,140,60],"kind":"rect","text":"Mail"},
        "e": {"from":["a","east"],"kind":"arrow","text":"send","to":["b","west"]}
      },
      "order": [
        "e",
        "a",
        "b"
      ]
    }
  },
  "pageOrder": [
    "p1"
  ]
}
`;

async function openDiagrams(page) {
  await page.locator('.view-tab[data-view="diagrams"]').click();
  await expect(page.locator('#diagramsView')).toBeVisible();
}

async function newDiagram(page) {
  await openDiagrams(page);
  await page.locator('#diagramNewButton').click();
  await expect(page.locator('#diagramWorkspace')).toBeVisible();
}

async function addShape(page, label, { kind = 'rect', connect = true } = {}) {
  await page.locator('#diagramAddKind').selectOption(kind);
  await page.locator('#diagramAddLabel').fill(label);
  await page.locator('#diagramAddConnect').setChecked(connect);
  await page.locator('#diagramAddLabel').press('Enter');
}

function outline(page) {
  return page.locator('#diagramOutline .diagram-outline-item');
}

function savedDiagram(page, name) {
  return page.evaluate((fileName) => window.ledgerboardHarness.diagramSource(fileName), name);
}

async function reopen(page, name, source) {
  await page.evaluate(({ fileName, text }) => window.ledgerboardHarness.queueDiagramOpen(fileName, text), { fileName: name, text: source });
  await page.locator('#diagramOpenButton').click();
  await expect(page.locator('#diagramFileState')).toContainText(`${name} · All changes saved`);
}

async function canvasPoint(page, world) {
  return page.evaluate(([x, y]) => {
    const canvas = document.getElementById('diagramCanvas');
    const point = canvas.createSVGPoint();
    point.x = x;
    point.y = y;
    const screen = point.matrixTransform(canvas.getScreenCTM());
    return { x: screen.x, y: screen.y };
  }, world);
}

async function drag(page, from, to) {
  const start = await canvasPoint(page, from);
  const end = await canvasPoint(page, to);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move((start.x + end.x) / 2, (start.y + end.y) / 2, { steps: 4 });
  await page.mouse.move(end.x, end.y, { steps: 4 });
  await page.mouse.up();
}

function boxOf(page, id) {
  return page.evaluate((objectId) => {
    const shape = document.querySelector(`#diagramScene [data-object-id="${objectId}"] rect`);
    return shape ? ['x', 'y', 'width', 'height'].map((name) => Number(shape.getAttribute(name))) : null;
  }, id);
}

test.describe('Diagrams view', () => {
  test('switches between Board and Diagrams without reloading or losing either draft', async ({ page }) => {
    await openBoard(page);
    await page.evaluate(() => {
      window.__sameDocument = true;
    });
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardTitle').fill('Unsaved board title');
    await page.locator('#submitCardButton').click();
    await expect(page.locator('#unsavedIndicator')).toBeVisible();

    await newDiagram(page);
    await addShape(page, 'Kept across views');
    await expect(page.locator('#boardView')).toBeHidden();
    await expect(page.locator('.view-tab[data-view="diagrams"]')).toHaveAttribute('aria-pressed', 'true');

    await page.locator('.view-tab[data-view="board"]').click();
    await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Unsaved board title');
    await openDiagrams(page);
    await expect(outline(page)).toHaveText(['Rectangle Kept across views']);
    expect(await page.evaluate(() => window.__sameDocument)).toBe(true);
    // Opening Diagrams never asked the host to create or change board files.
    const posted = await page.evaluate(() => window.ledgerboardHarness.posted.map((message) => message.type));
    expect(posted.filter((type) => ['stageSave', 'confirmSave', 'normalize', 'repair'].includes(type))).toEqual([]);
  });

  test('builds, connects, reconnects and saves a labelled flow with the keyboard alone', async ({ page }) => {
    await openBoard(page);
    await page.locator('.view-tab[data-view="diagrams"]').focus();
    await page.keyboard.press('Enter');
    await page.locator('#diagramNewButton').focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#diagramAddLabel')).toBeFocused();

    await page.keyboard.type('Start');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Check stock');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Ship');
    await page.keyboard.press('Enter');
    await expect(outline(page)).toHaveText([
      'Rectangle Start, connected to Check stock',
      'Rectangle Check stock, connected from Start; to Ship',
      'Rectangle Ship, connected from Check stock',
      'Arrow e1, from Start to Check stock',
      'Arrow e2, from Check stock to Ship',
    ]);

    // Reconnect the second arrow so it leaves Start instead of Check stock.
    await outline(page).nth(4).focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#diagramSelectionSummary')).toHaveText('Arrow e2, from Check stock to Ship');
    await page.locator('#diagramFromSelect').selectOption({ label: 'Start' });
    await expect(page.locator('#diagramSelectionSummary')).toHaveText('Arrow e2, from Start to Ship');
    await page.locator('#diagramLabelInput').fill('express');
    await page.locator('#diagramLabelInput').press('Control+Enter');
    await expect(outline(page).first()).toHaveText('Rectangle Start, connected to Check stock; to Ship (express)');

    // Nudge a shape from the canvas, then undo and redo that one step.
    await outline(page).first().click();
    await page.locator('#diagramCanvas').focus();
    await page.keyboard.press('Shift+ArrowRight');
    await expect(page.locator('#diagramXInput')).toHaveValue('10');
    await page.keyboard.press('Control+z');
    await expect(page.locator('#diagramXInput')).toHaveValue('0');
    await page.keyboard.press('Control+Shift+z');
    await expect(page.locator('#diagramXInput')).toHaveValue('10');

    await page.locator('#diagramSaveButton').click();
    await expect(page.locator('#diagramFileState')).toContainText('untitled-diagram.ledger.json · All changes saved');
    const saved = JSON.parse(await savedDiagram(page, 'untitled-diagram.ledger.json'));
    const objects = saved.pages.p1.objects;
    expect(objects.n1).toMatchObject({ kind: 'rect', text: 'Start', box: [10, 0, 140, 60] });
    expect(objects.e2).toMatchObject({ kind: 'arrow', text: 'express', from: ['n1', expect.any(String)], to: ['n3', expect.any(String)] });
  });

  test('reopens a diagram with positions intact and refuses a stale write', async ({ page }) => {
    await openBoard(page);
    await openDiagrams(page);
    await reopen(page, 'checkout.ledger.json', CHECKOUT);
    await expect(outline(page)).toHaveText([
      'Rectangle Checkout, connected to Mail (send)',
      'Rectangle Mail, connected from Checkout (send)',
      'Arrow send, from Checkout to Mail',
    ]);
    expect(await boxOf(page, 'a')).toEqual([0, 0, 140, 60]);
    expect(await boxOf(page, 'b')).toEqual([260, 0, 140, 60]);

    // Saving an unchanged file keeps its exact canonical bytes.
    await outline(page).nth(1).click();
    await page.locator('#diagramYInput').fill('20');
    await page.locator('#diagramYInput').press('Enter');
    await page.locator('#diagramSaveButton').click();
    await expect(page.locator('#diagramFileState')).toContainText('All changes saved');
    expect(await savedDiagram(page, 'checkout.ledger.json')).toBe(CHECKOUT.replace('[260,0,140,60]', '[260,20,140,60]'));

    const external = CHECKOUT.replace('"Mail"', '"Mail service"');
    await page.evaluate((text) => window.ledgerboardHarness.writeDiagramExternally('checkout.ledger.json', text), external);
    await page.locator('#diagramHeightInput').fill('80');
    await page.locator('#diagramHeightInput').press('Enter');
    await page.locator('#diagramSaveButton').click();
    await expect(page.locator('#diagramFileState')).toContainText('changed outside LedgerBoard. Nothing was overwritten.');
    expect(await savedDiagram(page, 'checkout.ledger.json')).toBe(external);
    await expect(page.locator('#diagramsView')).toHaveAttribute('data-dirty', 'true');
  });

  test('draws, moves and resizes with the pointer, and one undo reverses one gesture', async ({ page }) => {
    await openBoard(page);
    await newDiagram(page);
    await page.locator('[data-tool="rect"]').click();
    await drag(page, [0, 0], [120, 60]);
    await page.locator('[data-tool="ellipse"]').click();
    await drag(page, [300, 0], [400, 80]);
    await expect(outline(page)).toHaveText(['Rectangle n1', 'Ellipse n2']);
    expect(await boxOf(page, 'n1')).toEqual([0, 0, 120, 60]);

    await drag(page, [60, 30], [100, 130]);
    expect(await boxOf(page, 'n1')).toEqual([40, 100, 120, 60]);
    await page.locator('#diagramUndoButton').click();
    expect(await boxOf(page, 'n1')).toEqual([0, 0, 120, 60]);
    await page.locator('#diagramRedoButton').click();
    expect(await boxOf(page, 'n1')).toEqual([40, 100, 120, 60]);

    // The resize handle sits on the selected shape's lower-right corner.
    await drag(page, [160, 160], [200, 180]);
    expect(await boxOf(page, 'n1')).toEqual([40, 100, 160, 80]);

    await page.locator('[data-tool="arrow"]').click();
    await drag(page, [120, 140], [350, 40]);
    await expect(outline(page).first()).toHaveText(/connected (to|from) /);
    await expect(page.locator('#diagramSelectionSummary')).toHaveText(/^Arrow e1, from Rectangle n1 to Ellipse n2$/);

    await page.locator('[data-tool="ink"]').click();
    await drag(page, [0, 300], [80, 340]);
    await expect(outline(page).last()).toHaveText('Pen stroke k1');
    await page.keyboard.press('Control+z');
    await expect(outline(page).last()).toHaveText('Arrow e1, from Rectangle n1 to Ellipse n2');
  });

  test('blocks reloads and updates while a diagram has unsaved changes', async ({ page }) => {
    await openBoard(page);
    await newDiagram(page);
    const unloadBlocked = () => page.evaluate(() => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    });
    expect(await unloadBlocked()).toBe(false);
    await addShape(page, 'Unsaved');
    expect(await unloadBlocked()).toBe(true);
    expect(await page.evaluate(() => window.LedgerBoardSession.updateSafety())).toMatchObject({ status: 'diagram' });
    expect(await page.evaluate(() => window.LedgerBoardSession.saveBeforeUpdate())).toMatchObject({ ok: false, status: 'diagram' });

    await page.locator('#diagramSaveAsButton').click();
    await expect(page.locator('#diagramFileState')).toContainText('All changes saved');
    expect(await unloadBlocked()).toBe(false);
    expect(await page.evaluate(() => window.LedgerBoardSession.updateSafety())).toMatchObject({ status: 'clean' });
  });

  test('exports a standalone SVG and a canonical download without linking either', async ({ page }) => {
    await openBoard(page);
    await openDiagrams(page);
    await reopen(page, 'checkout.ledger.json', CHECKOUT);
    await page.locator('#diagramSvgButton').click();
    await page.locator('#diagramDownloadButton').click();
    await expect.poll(() => page.evaluate(() => window.ledgerboardHarness.diagramExports.length)).toBe(2);
    const [svg, copy] = await page.evaluate(() => window.ledgerboardHarness.diagramExports);
    expect(svg).toMatchObject({ name: 'checkout.svg', format: 'svg' });
    expect(svg.source).toContain('<svg xmlns="http://www.w3.org/2000/svg"');
    expect(svg.source).toContain('<tspan x="330" dy="0">Mail</tspan>');
    expect(svg.source).not.toMatch(/<script|href=|<foreignObject/i);
    expect(copy).toMatchObject({ name: 'checkout.ledger.json', format: 'json', source: CHECKOUT });
    await expect(page.locator('#diagramFileState')).toContainText('checkout.ledger.json · All changes saved');
  });

  test('renders labels as text, never markup', async ({ page }) => {
    await openBoard(page);
    await newDiagram(page);
    await addShape(page, '<img src=x onerror="window.__injected=1">');
    await expect(page.locator('#diagramScene tspan')).toHaveText('<img src=x onerror="window.__injected=1">');
    expect(await page.locator('#diagramScene img').count()).toBe(0);
    expect(await page.evaluate(() => window.__injected)).toBeUndefined();
  });

  test('reports an unsupported version without opening or changing it', async ({ page }) => {
    await openBoard(page);
    await openDiagrams(page);
    await page.evaluate(() => window.ledgerboardHarness.queueDiagramOpen('future.ledger.json', '{"version":2}'));
    await page.locator('#diagramOpenButton').click();
    await expect(page.locator('#diagramAnnouncer')).toContainText('format version 2');
    await expect(page.locator('#diagramEmpty')).toBeVisible();
    expect(await savedDiagram(page, 'future.ledger.json')).toBe('{"version":2}');
  });

  test('the VS Code command reveals Diagrams with the chosen file', async ({ page }) => {
    await openBoard(page);
    await page.evaluate((text) => window.ledgerboardHarness.showDiagrams({ fileId: 'f1', name: 'checkout.ledger.json', source: text }), CHECKOUT);
    await expect(page.locator('#diagramsView')).toBeVisible();
    await expect(outline(page)).toHaveCount(3);
  });
});

test.describe('Diagrams in the web app', () => {
  // A stand-in for the File System Access API: each handle is one in-page text file.
  async function installPickers(page) {
    await page.addInitScript(() => {
      const files = new Map();
      function handle(name) {
        return {
          kind: 'file',
          name,
          async getFile() {
            return new File([files.get(name) ?? ''], name, { type: 'application/json' });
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
      window.showSaveFilePicker = async ({ suggestedName }) => handle(suggestedName);
    });
  }

  test('opens, edits and saves a file in place, and refuses a stale write', async ({ page }) => {
    await installPickers(page);
    await page.goto('/?standalone');
    await page.evaluate((text) => {
      window.__diagramDisk.set('checkout.ledger.json', text);
      window.__nextOpen = 'checkout.ledger.json';
    }, CHECKOUT);
    await openDiagrams(page);
    await page.locator('#diagramEmptyOpenButton').click();
    await expect(page.locator('#diagramFileState')).toContainText('checkout.ledger.json · All changes saved');
    await outline(page).first().click();
    await page.locator('#diagramLabelInput').fill('Pay');
    await page.locator('#diagramLabelInput').press('Control+Enter');
    await page.keyboard.press('Control+s');
    await expect(page.locator('#diagramFileState')).toContainText('All changes saved');
    expect(await page.evaluate(() => window.__diagramDisk.get('checkout.ledger.json')))
      .toBe(CHECKOUT.replace('"text":"Checkout"', '"text":"Pay"'));

    await page.evaluate(() => window.__diagramDisk.set('checkout.ledger.json', '{"changed":true}'));
    await page.locator('#diagramLabelInput').fill('Pay now');
    await page.locator('#diagramLabelInput').press('Control+Enter');
    await page.locator('#diagramSaveButton').click();
    await expect(page.locator('#diagramFileState')).toContainText('changed outside LedgerBoard');
    expect(await page.evaluate(() => window.__diagramDisk.get('checkout.ledger.json'))).toBe('{"changed":true}');

    await page.locator('#diagramSaveAsButton').click();
    await expect(page.locator('#diagramFileState')).toContainText('checkout.ledger.json · All changes saved');
  });

  test('falls back to a file input and a download when the browser cannot write files', async ({ page }) => {
    await page.addInitScript(() => {
      window.showOpenFilePicker = undefined;
      window.showSaveFilePicker = undefined;
    });
    await page.goto('/?standalone');
    await openDiagrams(page);
    const chooser = page.waitForEvent('filechooser');
    await page.locator('#diagramOpenButton').click();
    await (await chooser).setFiles({ name: 'checkout.ledger.json', mimeType: 'application/json', buffer: Buffer.from(CHECKOUT) });
    await expect(outline(page)).toHaveCount(3);
    await outline(page).first().click();
    await page.locator('#diagramCanvas').focus();
    await page.keyboard.press('ArrowDown');

    const download = page.waitForEvent('download');
    await page.locator('#diagramSaveButton').click();
    expect((await download).suggestedFilename()).toBe('checkout.ledger.json');
    await expect(page.locator('#diagramFileState')).toContainText('All changes saved');

    const svg = page.waitForEvent('download');
    await page.locator('#diagramSvgButton').click();
    expect((await svg).suggestedFilename()).toBe('checkout.svg');
  });
});

const releaseBuild = (version) => `release-${version}`;

function swapScope() {
  const info = test.info();
  return `${info.testId}-${info.repeatEachIndex}-${info.retry}`.replace(/[^\w-]/g, '-').slice(0, 80);
}

async function serveSwapBuild(page, id, build) {
  const response = await page.request.post(`/__harness/pwa-swap?id=${id}&build=${build}`);
  expect(response.status()).toBe(204);
}

test('an installed app update waits until the diagram is saved', async ({ page }) => {
  const id = swapScope();
  await page.addInitScript(() => {
    window.showSaveFilePicker = undefined;
  });
  await serveSwapBuild(page, id, releaseBuild('9.8.7'));
  await page.goto(`/pwa-swap/${id}/`);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null)).toBe(true);

  await newDiagram(page);
  await addShape(page, 'Not saved yet');
  await serveSwapBuild(page, id, releaseBuild('9.9.0'));
  await page.evaluate(async () => (await navigator.serviceWorker.getRegistration()).update());
  await expect(page.locator('#ledgerboardUpdateButton')).toHaveText('Save the diagram first');
  await page.locator('#ledgerboardUpdateButton').click();
  await expect(page.locator('#ledgerboardUpdateStatus')).toContainText('The open diagram has unsaved changes');
  expect(await page.evaluate(() => window.LedgerBoardBuildInfo.current.version)).toBe('9.8.7');
  await expect(outline(page)).toHaveText(['Rectangle Not saved yet']);

  const download = page.waitForEvent('download');
  await page.locator('#diagramSaveButton').click();
  await download;
  await expect(page.locator('#ledgerboardUpdateButton')).toHaveText('Reload to update');
});
