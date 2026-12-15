import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { checkoutDiagram, queueOperations } from '../../fixtures/diagram-fixtures.js';
import { layerEdit } from '../../../src/webview/diagram-layers.mjs';
import { makeProposal } from '../../../src/webview/diagram-proposal.mjs';
import { applyTransaction } from '../../../src/webview/diagram-transaction.mjs';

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
  test('manages pages with the keyboard and saves and exports their current order', async ({ page }) => {
    await openBoard(page);
    await openDiagrams(page);
    await reopen(page, 'checkout.ledger.json', CHECKOUT);

    const pages = page.getByRole('combobox', { name: 'Current page', exact: true });
    await page.getByRole('button', { name: 'Add blank page' }).press('Enter');
    const name = page.getByLabel('Page name', { exact: true });
    await expect(name).toBeFocused();
    await name.fill('Sketch');
    await name.press('Enter');
    await expect(pages.getByRole('option', { selected: true })).toHaveText('Sketch');
    await page.getByRole('button', { name: 'Remove page' }).press('Enter');
    await expect(pages).toBeFocused();
    await expect(outline(page)).toHaveCount(3);

    await page.getByLabel('Page template').selectOption({ label: 'Service map' });
    await page.getByRole('button', { name: 'Add template page' }).press('Enter');
    await page.getByRole('button', { name: 'Move page earlier' }).press('Enter');
    await expect(pages).toBeFocused();
    await expect(pages.locator('option')).toHaveText(['Service map', 'Overview']);
    await expect(outline(page)).toHaveCount(7);
    await pages.press('ArrowDown');
    await expect(outline(page).last()).toHaveText('Arrow send, from Checkout to Mail');

    await page.getByRole('button', { name: 'Export SVG' }).press('Enter');
    await expect.poll(() => page.evaluate(() => window.ledgerboardHarness.diagramExports.length)).toBe(1);
    await page.getByLabel('SVG pages').selectOption('all');
    await page.getByRole('button', { name: 'Export SVG' }).press('Enter');
    await expect.poll(() => page.evaluate(() => window.ledgerboardHarness.diagramExports.length)).toBe(2);
    const [current, all] = await page.evaluate(() => window.ledgerboardHarness.diagramExports);
    expect(current).toMatchObject({ name: 'checkout-overview.svg', format: 'svg' });
    expect(current.source).not.toContain('API service');
    expect(all).toMatchObject({ name: 'checkout-all-pages.svg', format: 'svg' });
    expect(all.source).toContain('API service');
    expect(all.source.indexOf('Service map')).toBeLessThan(all.source.indexOf('Overview'));

    await page.getByRole('button', { name: 'Save', exact: true }).press('Enter');
    await expect(page.locator('#diagramFileState')).toContainText('All changes saved');
    const saved = await savedDiagram(page, 'checkout.ledger.json');
    expect(JSON.parse(saved).pageOrder).toEqual(['p2', 'p1']);
    await reopen(page, 'checkout.ledger.json', saved);
    await expect(outline(page)).toHaveCount(7);
    await pages.press('ArrowDown');
    await expect(outline(page).last()).toHaveText('Arrow send, from Checkout to Mail');
  });

  test('locks and hides layers by keyboard without moving or losing objects and their edges', async ({ page }) => {
    await openBoard(page);
    await openDiagrams(page);
    await reopen(page, 'checkout.ledger.json', CHECKOUT);
    await outline(page).nth(1).press('Enter');
    const add = page.getByRole('button', { name: 'Add layer' });
    await add.press('Enter');
    const layerName = page.getByLabel('Layer name');
    await expect(layerName).toBeFocused();
    await layerName.fill('Services');
    await layerName.press('Enter');
    await page.getByRole('button', { name: 'Move selection to layer' }).press('Enter');
    await expect(page.getByText('Layer: Services', { exact: true })).toBeVisible();

    await page.getByRole('button', { name: 'Send layer back' }).press('Enter');
    const layers = page.getByLabel('Active layer');
    await expect(layers).toBeFocused();
    await expect(layers.locator('option')).toHaveText(['Services', 'Base']);
    await expect(page.locator('#diagramScene > g').first()).toHaveAttribute('data-object-id', 'b');
    await page.getByRole('button', { name: 'Lock layer' }).press('Space');
    await expect(page.getByRole('button', { name: 'Lock layer' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByLabel('X', { exact: true })).toBeDisabled();
    await page.getByRole('application', { name: 'Diagram canvas' }).press('ArrowRight');
    expect(await boxOf(page, 'b')).toEqual([260, 0, 140, 60]);

    await page.getByRole('button', { name: 'Hide layer' }).press('Space');
    await expect(outline(page)).toHaveText(['Rectangle Checkout']);
    await expect(page.locator('#diagramScene [data-object-id="e"]')).toHaveCount(0);
    await page.getByRole('button', { name: 'Save', exact: true }).press('Enter');
    await expect(page.locator('#diagramFileState')).toContainText('All changes saved');
    const saved = await savedDiagram(page, 'checkout.ledger.json');
    await reopen(page, 'checkout.ledger.json', saved);
    await layers.press('ArrowUp');
    await expect(layers.locator('option:checked')).toHaveText('Services (hidden) (locked)');
    await page.getByRole('button', { name: 'Hide layer' }).press('Space');
    await expect(outline(page).last()).toHaveText('Arrow send, from Checkout to Mail');
    await page.getByRole('button', { name: 'Lock layer' }).press('Space');
    await addShape(page, '', { kind: 'router', connect: false });
    await expect(outline(page)).toContainText(['Rectangle Router']);
    await expect(page.locator('#diagramScene [data-object-id="n1"] path')).toBeVisible();
  });

  test('pins connector waypoints and announces a fallback when a pin is inside an obstacle', async ({ page }) => {
    await openBoard(page);
    await openDiagrams(page);
    const document = JSON.parse(CHECKOUT);
    document.pages.p1.objects.blocker = { kind: 'rect', box: [180, 0, 40, 60], text: 'Obstacle' };
    document.pages.p1.order.push('blocker');
    await reopen(page, 'route.ledger.json', JSON.stringify(document));
    await outline(page).last().press('Enter');
    await page.getByLabel('Avoid obstacles').press('Space');
    const pins = page.getByLabel('Pinned waypoints');
    await pins.fill('160, 30\n240, 30');
    const apply = page.getByRole('button', { name: 'Apply routing' });
    await apply.press('Enter');
    const edge = page.locator('#diagramScene [data-object-id="e"]');
    await expect(edge).not.toHaveAttribute('data-route-fallback');
    await expect(page.locator('#diagramOverlay circle')).toHaveCount(2);
    await expect(edge.locator('polyline:not(.diagram-hit)')).toHaveAttribute('points', /160,30.*,-8.*240,30|160,30.*,68.*240,30/);
    await pins.fill('200, 30');
    await apply.press('Enter');
    await expect(edge).toHaveAttribute('data-route-fallback', 'true');
    await expect(page.locator('#diagramAnnouncer')).toContainText('Could not avoid every obstacle.');
    await page.getByRole('button', { name: 'Save', exact: true }).press('Enter');
    await expect(page.locator('#diagramFileState')).toContainText('All changes saved');
    const saved = await savedDiagram(page, 'route.ledger.json');
    expect(JSON.parse(saved).pages.p1.objects.e.bends).toEqual([[200, 30]]);
    await reopen(page, 'route.ledger.json', saved);
    await expect(edge).toHaveAttribute('data-route-fallback', 'true');
  });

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

  test('previews Mermaid, reports unsupported lines, and only updates explicitly mapped nodes', async ({ page }) => {
    await openBoard(page);
    await openDiagrams(page);
    const trigger = page.getByRole('button', { name: 'Paste Mermaid' });
    await trigger.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Paste Mermaid' });
    const source = dialog.getByLabel('Mermaid flowchart');
    await expect(source).toBeFocused();
    await source.fill('flowchart LR\nA["Order"] --> B["Mail"]\nclick A "https://example.test/"');
    await dialog.getByRole('button', { name: 'Preview' }).press('Enter');
    await expect(dialog.getByRole('status')).toContainText('Line 3');
    await expect(dialog.getByRole('button', { name: 'Apply' })).toBeDisabled();
    await expect(page.locator('#diagramEmpty')).toBeVisible();
    await source.fill('flowchart LR\nA["Order"] -->|"send"| B["Mail"]');
    await dialog.getByRole('button', { name: 'Preview' }).press('Enter');
    await expect(dialog.getByRole('img', { name: 'Proposed diagram' })).toBeVisible();
    await expect(dialog.getByText('Add A', { exact: true })).toBeVisible();
    await expect(outline(page)).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Apply' }).press('Enter');
    await expect(trigger).toBeFocused();
    await expect(outline(page)).toHaveCount(3);

    await trigger.press('Enter');
    await source.fill('flowchart LR\nA("Order v2") -->|"send"| B["Mail"]');
    await dialog.locator('summary').press('Enter');
    const mapping = dialog.getByLabel('Existing node ID mapping');
    await mapping.fill('A A\nB B');
    await dialog.getByRole('button', { name: 'Preview' }).press('Enter');
    await expect(dialog.getByText('Change A', { exact: true })).toBeVisible();
    await expect(outline(page).first()).toHaveText('Rectangle Order, connected to Mail (send)');
    await mapping.fill('A B');
    await expect(dialog.getByRole('button', { name: 'Apply' })).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();
    await expect(outline(page)).toHaveCount(3);

    await trigger.press('Enter');
    await source.fill('flowchart LR\nA("Order v2") -->|"send"| B["Mail"]');
    await dialog.locator('summary').press('Enter');
    await mapping.fill('A A\nB B');
    await dialog.getByRole('button', { name: 'Preview' }).press('Enter');
    await dialog.getByRole('button', { name: 'Apply' }).press('Enter');
    await expect(outline(page).first()).toHaveText('Rounded rectangle Order v2, connected to Mail (send)');
    await expect(outline(page)).toHaveCount(3);
    await page.keyboard.press('Control+z');
    await expect(outline(page).first()).toHaveText('Rectangle Order, connected to Mail (send)');
    await page.keyboard.press('Control+z');
    await expect(outline(page)).toHaveCount(0);
  });

  test('reviews a pasted queue proposal including its removed arrow, then undoes the entire edit', async ({ page }) => {
    const before = checkoutDiagram();
    const { objects, order } = before.pages.p1;
    objects.pay = { kind: 'diamond', text: 'Payment', box: [180, 160, 120, 60] };
    objects.payEdge = { kind: 'arrow', from: ['a', 'south'], to: ['pay', 'north'] };
    order.push('payEdge', 'pay');
    const proposal = await makeProposal(before, 'p1', queueOperations(), { protectedIds: ['pay'] });

    await openBoard(page);
    await openDiagrams(page);
    await reopen(page, 'queue.ledger.json', JSON.stringify(before));
    const trigger = page.getByRole('button', { name: 'Paste proposal' });
    await trigger.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Paste proposal' });
    const source = dialog.getByLabel('Proposal JSON');
    await expect(source).toBeFocused();
    await source.fill(JSON.stringify(proposal));
    await dialog.getByRole('button', { name: 'Preview' }).press('Enter');
    const removal = dialog.getByRole('listitem').filter({ hasText: 'Remove e' });
    await expect(removal).toContainText('Before: Arrow');
    await expect(removal).toContainText('After: Not present');
    await expect(dialog.getByText('Add q', { exact: true })).toBeVisible();
    await expect(outline(page)).toHaveCount(5);
    await dialog.getByRole('button', { name: 'Apply' }).press('Enter');
    await expect(trigger).toBeFocused();
    await expect(outline(page).filter({ hasText: 'Rectangle Queue,' })).toHaveCount(1);
    expect(await boxOf(page, 'a')).toEqual([0, 0, 140, 60]);
    await expect(outline(page).filter({ hasText: 'Diamond Payment' })).toHaveText('Diamond Payment, connected from Checkout');
    await expect(page.locator('#diagramScene [data-object-id="pay"] polygon')).toHaveAttribute('points', '240,160 300,190 240,220 180,190');
    await expect(page.locator('#diagramScene [data-object-id="e"]')).toHaveCount(0);
    await trigger.press('Enter');
    await source.fill(JSON.stringify(proposal));
    await dialog.getByRole('button', { name: 'Preview' }).press('Enter');
    await expect(dialog.getByRole('status')).toContainText('Stale proposal base');
    await expect(dialog.getByRole('button', { name: 'Apply' })).toBeDisabled();
    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+z');
    await expect(outline(page)).toHaveCount(5);
    await expect(page.locator('#diagramScene [data-object-id="e"]')).toHaveCount(1);
    await expect(page.locator('#diagramsView')).toHaveAttribute('data-dirty', 'false');
    expect(await savedDiagram(page, 'queue.ledger.json')).toBe(JSON.stringify(before));
  });

  test('will not preview a proposal that changes a locked layer', async ({ page }) => {
    const checkout = checkoutDiagram();
    const operations = layerEdit(checkout, 'p1', 'lock', 'base').operations;
    const locked = applyTransaction(checkout, operations).document;
    const proposal = await makeProposal(locked, 'p1', queueOperations());
    await openBoard(page);
    await openDiagrams(page);
    await reopen(page, 'locked.ledger.json', JSON.stringify(locked));
    await page.getByRole('button', { name: 'Paste proposal' }).press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Paste proposal' });
    await dialog.getByLabel('Proposal JSON').fill(JSON.stringify(proposal));
    await dialog.getByRole('button', { name: 'Preview' }).press('Enter');
    await expect(dialog.getByRole('status')).toContainText('hidden or locked object');
    await expect(dialog.getByRole('button', { name: 'Apply' })).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(outline(page)).toHaveCount(3);
    await expect(page.locator('#diagramsView')).toHaveAttribute('data-dirty', 'false');
  });

  test('requires confirmation of Mermaid losses and exports a scaled transparent PNG through the host', async ({ page }) => {
    await openBoard(page);
    await openDiagrams(page);
    await reopen(page, 'checkout.ledger.json', CHECKOUT);

    const mermaid = page.getByRole('button', { name: 'Export Mermaid' });
    await mermaid.click();
    const review = page.getByRole('dialog', { name: 'Export Mermaid' });
    await expect(review.getByText('Node positions, sizes and paint order')).toBeVisible();
    await review.getByRole('button', { name: 'Cancel' }).click();
    expect(await page.evaluate(() => window.ledgerboardHarness.diagramExports)).toEqual([]);
    await mermaid.click();
    await review.getByRole('button', { name: 'Export with losses' }).click();
    await expect.poll(() => page.evaluate(() => window.ledgerboardHarness.diagramExports.length)).toBe(1);
    expect(await page.evaluate(() => window.ledgerboardHarness.diagramExports[0])).toMatchObject({
      name: 'checkout.mmd', format: 'mermaid', source: expect.stringContaining('a -->|"send"| b'),
    });

    await page.getByRole('button', { name: 'Export PNG' }).click();
    const png = page.getByRole('dialog', { name: 'Export PNG' });
    await png.getByLabel('Background').selectOption('transparent');
    await png.getByLabel('Scale').selectOption('2');
    await png.getByRole('button', { name: 'Export PNG' }).click();
    await expect.poll(() => page.evaluate(() => window.ledgerboardHarness.diagramExports.length)).toBe(2);
    const exported = await page.evaluate(() => window.ledgerboardHarness.diagramExports[1]);
    expect(exported).toMatchObject({ name: 'checkout.png', format: 'png' });
    const result = await page.evaluate(async (source) => {
      const image = document.createElement('img');
      image.src = `data:image/png;base64,${source}`;
      await image.decode();
      const canvas = document.createElement('canvas');
      const context = canvas.getContext('2d');
      context.drawImage(image, 0, 0);
      return { width: image.width, height: image.height, alpha: context.getImageData(0, 0, 1, 1).data[3] };
    }, exported.source);
    expect(result).toEqual({ width: 880, height: 200, alpha: 0 });
    expect(await savedDiagram(page, 'checkout.ledger.json')).toBe(CHECKOUT);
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

  test('downloads a PNG locally without a file picker or saving the diagram', async ({ page }) => {
    await page.goto('/?standalone');
    await newDiagram(page);
    await addShape(page, 'PNG sample');
    await page.getByRole('button', { name: 'Export PNG' }).click();
    const dialog = page.getByRole('dialog', { name: 'Export PNG' });
    const download = page.waitForEvent('download');
    await dialog.getByRole('button', { name: 'Export PNG' }).click();
    const file = await download;
    expect(file.suggestedFilename()).toBe('untitled-diagram.png');
    const bytes = await readFile(await file.path());
    expect(bytes.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    await expect(page.locator('#diagramsView')).toHaveAttribute('data-dirty', 'true');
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
