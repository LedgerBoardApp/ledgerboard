import { expect, test } from '@playwright/test';

import { queueOperations } from '../../fixtures/diagram-fixtures.js';
import { layerEdit } from '../../../src/webview/diagram-layers.mjs';
import { makeProposal } from '../../../src/webview/diagram-proposal.mjs';
import { applyTransaction } from '../../../src/webview/diagram-transaction.mjs';
import { writeDiagram } from '../../../src/webview/diagram-codec.mjs';

import {
  banner, checkoutSource, chooseFromMenu, drawRectangle, editor, exports, legacySource, openSeeded, openStudio, parse, posted, saveStatus,
  showOnCanvas, studioState,
  treePaths, treeSource, writeExternally,
} from './studio-persistence-helpers.mjs';

const PATH = 'Checkout.ledgerdraw';

function transferDialog(page, name) {
  return page.getByRole('dialog', { name, exact: true });
}

async function showMapping(dialog) {
  const details = dialog.locator('details').filter({ hasText: 'Map source IDs to existing nodes' });
  if (!(await details.evaluate((element) => element.open))) await details.getByText('Map source IDs to existing nodes').click();
}

/** Chooses an interchange action from its top-bar menu and returns that button, where focus returns. */
async function fromShare(page, label) {
  const button = /^(Import Mermaid|Paste changes|Propose with VS Code|Tidy with Copilot)/.test(label) ? 'topbar-more' : 'topbar-share';
  await chooseFromMenu(page, button, label);
  return page.getByTestId(button);
}

function undo(page) {
  return page.getByTestId('topbar-undo').click();
}

function modelRequests(page) {
  return posted(page, 'diagramModelPropose');
}

function modelReply(page, requestId, result) {
  return page.evaluate(({ id, reply }) => window.ledgerboardHarness.replyToDiagramModel(id, reply), { id: requestId, reply: result });
}

function objectsOf(source) {
  return parse(source).pages.p1.objects;
}

test.describe('Studio interchange in VS Code', () => {
  test.beforeEach(async ({ page }) => {
    await openStudio(page);
  });

  test('exports SVG, every page and a canonical copy through the host without linking them', async ({ page }) => {
    await openSeeded(page, PATH, checkoutSource());
    await fromShare(page, 'SVG');
    await expect.poll(async () => (await exports(page)).length).toBe(1);
    await fromShare(page, 'LedgerBoard file');
    await expect.poll(async () => (await exports(page)).length).toBe(2);

    const [svg, copy] = await exports(page);
    expect(svg).toMatchObject({ name: 'Checkout.svg', format: 'svg' });
    expect(svg.source).toContain('<svg xmlns="http://www.w3.org/2000/svg"');
    expect(svg.source).toContain('>Mail</tspan>');
    expect(svg.source).not.toMatch(/<script|href=|<foreignObject/i);
    expect(copy).toEqual({ name: PATH, format: 'json', source: checkoutSource() });
    expect(await studioState(page)).toMatchObject({ file: { path: PATH }, save: { status: 'saved' } });

    await page.getByRole('button', { name: 'Add page' }).click();
    const activeTab = page.getByRole('tablist', { name: 'Pages' }).getByRole('tab', { selected: true });
    await expect.poll(async () => (await studioState(page)).pageId).not.toBe('p1');
    await activeTab.dblclick();
    const rename = page.getByRole('textbox', { name: /^Rename page / });
    await rename.fill('Payments');
    await rename.press('Enter');
    await expect(activeTab).toHaveText('Payments');
    await showOnCanvas(page);
    await drawRectangle(page, [0, 0], [120, 60], 'Card');
    await fromShare(page, 'SVG — this page');
    await expect.poll(async () => (await exports(page)).length).toBe(3);
    await fromShare(page, 'SVG — all pages');
    await expect.poll(async () => (await exports(page)).length).toBe(4);
    const [, , page2, all] = await exports(page);
    expect(page2.name).toBe('Checkout - Payments.svg');
    expect(page2.source).toContain('>Card</tspan>');
    expect(page2.source).not.toContain('>Mail</tspan>');
    expect(all.name).toBe('Checkout - all pages.svg');
    expect(all.source).toContain('>Card</tspan>');
    expect(all.source).toContain('>Mail</tspan>');
  });

  test('exports labels as text, never markup', async ({ page }) => {
    const label = '<img src=x onerror="window.__injected=1">';
    await page.getByTestId('tree-new-diagram').click();
    await page.getByRole('dialog', { name: 'New diagram', exact: true }).getByRole('button', { name: 'Empty page', exact: true }).click();
    await expect(page.getByTestId('topbar-title-input')).toBeFocused();
    await page.getByTestId('topbar-title-input').press('Escape');
    await showOnCanvas(page);
    const shape = await drawRectangle(page, [0, 0], [480, 80], label);
    expect((await studioState(page)).objects[shape].text).toBe(label);
    await expect(page.locator('#studioScene img')).toHaveCount(0);
    await fromShare(page, 'SVG');
    await expect.poll(async () => (await exports(page)).length).toBe(1);
    const [svg] = await exports(page);
    expect(svg.source).toContain('&lt;img src=x');
    expect(svg.source).toContain('onerror=&quot;');
    expect(svg.source).not.toMatch(/<img|<script|href=|<foreignObject/i);
    await expect(page.locator('#studioScene img, #diagramTransfer img[src^="x"]')).toHaveCount(0);
    expect(await page.evaluate(() => window.__injected)).toBeUndefined();
  });

  test('previews Mermaid, reports unsupported lines, and only updates explicitly mapped nodes', async ({ page }) => {
    await page.locator('#studioHome').getByRole('button', { name: 'Open', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Import Mermaid…' }).click();
    const dialog = transferDialog(page, 'Import Mermaid');
    const source = dialog.getByLabel('Mermaid flowchart');
    await expect(source).toBeFocused();
    await expect(dialog.getByText('Existing node ID mapping')).toBeHidden();
    await source.fill('flowchart LR\nA["Order"] --> B["Mail"]\nclick A "https://example.test/"');
    await dialog.getByRole('button', { name: 'Preview' }).press('Enter');
    await expect(dialog.getByRole('status')).toContainText('Line 3');
    await expect(dialog.getByRole('button', { name: 'Apply' })).toBeDisabled();
    await source.fill('flowchart LR\nA["Order"] -->|"send"| B["Mail"]');
    await dialog.getByRole('button', { name: 'Preview' }).press('Enter');
    await expect(dialog.getByRole('img', { name: 'Proposed diagram' })).toBeVisible();
    await expect(dialog.getByText('Add A', { exact: true })).toBeVisible();
    expect((await studioState(page)).open).toBe(false);
    await dialog.getByRole('button', { name: 'Apply' }).press('Enter');
    await expect(dialog).toBeHidden();

    // With nothing open, the import becomes a new diagram in the folder.
    await expect.poll(() => treePaths(page)).toContain('Imported flowchart.ledgerdraw');
    const imported = await studioState(page);
    expect(imported).toMatchObject({ open: true, title: 'Imported flowchart', file: { path: 'Imported flowchart.ledgerdraw' } });
    expect(Object.keys(imported.objects)).toHaveLength(3);
    expect(imported.objects.A.text).toBe('Order');
    await expect.poll(() => saveStatus(page)).toBe('saved');

    const share = await fromShare(page, 'Import Mermaid…');
    await source.fill('flowchart LR\nA("Order v2") -->|"send"| B["Mail"]');
    await showMapping(dialog);
    await expect(dialog.getByRole('listitem').filter({ hasText: 'A: Order' })).toBeVisible();
    const mapping = dialog.getByLabel('Existing node ID mapping');
    await mapping.fill('A A\nB B');
    await dialog.getByRole('button', { name: 'Preview' }).press('Enter');
    await expect(dialog.getByText('Change A', { exact: true })).toBeVisible();
    expect((await studioState(page)).objects.A.text).toBe('Order');
    await mapping.fill('A B');
    await expect(dialog.getByRole('button', { name: 'Apply' })).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(share).toBeFocused();
    expect(Object.keys((await studioState(page)).objects)).toHaveLength(3);

    await fromShare(page, 'Import Mermaid…');
    await expect(source).toHaveValue('');
    await source.fill('flowchart LR\nA("Order v2") -->|"send"| B["Mail"]');
    await showMapping(dialog);
    await mapping.fill('A A\nB B');
    await dialog.getByRole('button', { name: 'Preview' }).press('Enter');
    await dialog.getByRole('button', { name: 'Apply' }).press('Enter');
    await expect(dialog).toBeHidden();
    await expect(share).toBeFocused();
    const changed = await studioState(page);
    expect(Object.keys(changed.objects)).toHaveLength(3);
    expect(changed.objects.A.text).toBe('Order v2');
    await expect.poll(async () => objectsOf(await treeSource(page, 'Imported flowchart.ledgerdraw')).A.text).toBe('Order v2');

    // The whole import is one undo step.
    await undo(page);
    expect((await studioState(page)).objects.A.text).toBe('Order');
    await expect.poll(async () => objectsOf(await treeSource(page, 'Imported flowchart.ledgerdraw')).A.text).toBe('Order');
  });

  test('keeps a Mermaid review local when its file changes and refuses the stale preview', async ({ page }) => {
    await openSeeded(page, PATH, checkoutSource());
    await fromShare(page, 'Import Mermaid…');
    const dialog = transferDialog(page, 'Import Mermaid');
    await dialog.getByLabel('Mermaid flowchart').fill('flowchart LR\nReceipt["Proposed receipt"]');
    await dialog.getByRole('button', { name: 'Preview' }).press('Enter');
    await expect(dialog.getByText('Add Receipt', { exact: true })).toBeVisible();
    expect(await treeSource(page, PATH)).toBe(checkoutSource());

    const external = checkoutSource((document) => {
      document.pages.p1.objects.a.text = 'Changed on disk';
      return document;
    });
    await writeExternally(page, PATH, external);
    await expect(banner(page, 'recovery')).toContainText('Your draft was kept');
    await dialog.getByRole('button', { name: 'Apply' }).press('Enter');
    await expect(dialog.getByRole('status')).toContainText('The open diagram changed');
    await dialog.getByRole('button', { name: 'Cancel' }).press('Enter');
    const state = await studioState(page);
    expect(state.objects.a.text).toBe('Checkout');
    expect(Object.values(state.objects).map(({ text }) => text)).not.toContain('Proposed receipt');
    expect(await treeSource(page, PATH)).toBe(external);
  });

  test('reviews a pasted proposal including its removed arrow, then undoes the entire edit', async ({ page }) => {
    const beforeSource = checkoutSource((document) => {
      const { objects, order } = document.pages.p1;
      objects.pay = { kind: 'diamond', text: 'Payment', box: [180, 160, 120, 60] };
      objects.payEdge = { kind: 'arrow', from: ['a', 'south'], to: ['pay', 'north'] };
      order.push('payEdge', 'pay');
      return document;
    });
    const before = parse(beforeSource);
    const proposal = await makeProposal(before, 'p1', queueOperations(), { protectedIds: ['pay'] });
    await openSeeded(page, PATH, beforeSource);

    const share = await fromShare(page, 'Paste changes (JSON)…');
    const dialog = transferDialog(page, 'Paste changes (JSON)');
    await expect(dialog.getByText('Paste a JSON object that describes the changes to this diagram.')).toBeVisible();
    const source = dialog.getByLabel('Changes (JSON)');
    await expect(source).toBeFocused();
    await source.fill(JSON.stringify(proposal));
    await dialog.getByRole('button', { name: 'Preview' }).press('Enter');
    const removal = dialog.getByRole('listitem').filter({ hasText: 'Remove e' });
    await expect(removal).toContainText('Before: Arrow');
    await expect(removal).toContainText('After: Not present');
    await expect(dialog.getByText('Add q', { exact: true })).toBeVisible();
    await expect(dialog.getByRole('status')).toContainText('Once applied, changes save automatically as you work.');
    expect(Object.keys((await studioState(page)).objects)).toHaveLength(5);
    expect(await treeSource(page, PATH)).toBe(beforeSource);

    await dialog.getByRole('button', { name: 'Apply' }).press('Enter');
    await expect(dialog).toBeHidden();
    await expect(share).toBeFocused();
    const applied = (await studioState(page)).objects;
    expect(applied.q.text).toBe('Queue');
    expect(applied.e).toBeUndefined();
    expect(applied.a.box).toEqual([0, 0, 140, 60]);
    expect(applied.pay.box).toEqual([180, 160, 120, 60]);
    expect(applied.payEdge).toMatchObject({ from: ['a', 'south'], to: ['pay', 'north'] });
    await expect.poll(async () => objectsOf(await treeSource(page, PATH)).q?.text).toBe('Queue');
    await expect.poll(() => saveStatus(page)).toBe('saved');

    await fromShare(page, 'Paste changes (JSON)…');
    await source.fill(JSON.stringify(proposal));
    await dialog.getByRole('button', { name: 'Preview' }).press('Enter');
    await expect(dialog.getByRole('status')).toContainText('Stale proposal base');
    await expect(dialog.getByRole('button', { name: 'Apply' })).toBeDisabled();
    await page.keyboard.press('Escape');

    await undo(page);
    const undone = (await studioState(page)).objects;
    expect(Object.keys(undone)).toHaveLength(5);
    expect(undone.e).toBeDefined();
    expect(undone.q).toBeUndefined();
    await expect.poll(() => treeSource(page, PATH)).toBe(beforeSource);
    await expect.poll(() => saveStatus(page)).toBe('saved');
  });

  test('will not preview a proposal that changes a locked layer', async ({ page }) => {
    const checkout = parse(checkoutSource());
    const locked = applyTransaction(checkout, layerEdit(checkout, 'p1', 'lock', 'base').operations).document;
    const proposal = await makeProposal(locked, 'p1', queueOperations());
    await openSeeded(page, PATH, writeDiagram(locked));
    await fromShare(page, 'Paste changes (JSON)…');
    const dialog = transferDialog(page, 'Paste changes (JSON)');
    await dialog.getByLabel('Changes (JSON)').fill(JSON.stringify(proposal));
    await dialog.getByRole('button', { name: 'Preview' }).press('Enter');
    await expect(dialog.getByRole('status')).toContainText('hidden or locked object');
    await expect(dialog.getByRole('button', { name: 'Apply' })).toBeDisabled();
    await page.keyboard.press('Escape');
    expect(Object.keys((await studioState(page)).objects)).toHaveLength(3);
    expect(await saveStatus(page)).toBe('saved');
    expect(await treeSource(page, PATH)).toBe(writeDiagram(locked));
  });

  test('sends only an explicitly approved payload, then reviews and undoes the entire model edit', async ({ page }) => {
    await openSeeded(page, PATH, checkoutSource());
    const share = await fromShare(page, 'Propose with VS Code…');
    const dialog = transferDialog(page, 'Propose with VS Code');
    const description = dialog.getByLabel('Describe the edit');
    const review = dialog.getByRole('button', { name: 'Review payload' });
    const outgoing = dialog.getByLabel('Exact payload to send');
    const send = dialog.getByRole('button', { name: 'Approve and send' });
    await expect(description).toBeFocused();
    await expect(dialog.getByRole('status')).toContainText('Scope: editable shapes and their connectors on the current page.');
    await description.fill('Add a queue');
    await review.press('Enter');
    await expect(outgoing).toBeFocused();
    await expect(outgoing).toHaveValue(/Add a queue/);
    expect(await modelRequests(page)).toEqual([]);
    await description.fill('Insert a queue between Checkout and Mail');
    await expect(send).toBeHidden();
    await review.press('Enter');
    const approved = await outgoing.inputValue();
    await send.press('Enter');
    const [request] = await modelRequests(page);
    expect(request.payload).toBe(approved);
    expect(approved).not.toContain('AO-002');
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();

    await modelReply(page, request.requestId, { ok: true, source: JSON.stringify({ ops: queueOperations() }) });
    const diff = dialog.getByRole('region', { name: 'Review' });
    await expect(diff).toBeFocused();
    await expect(diff.getByRole('listitem').filter({ hasText: 'Remove e' })).toContainText('After: Not present');
    await expect(diff.getByRole('listitem').filter({ hasText: 'Add q' })).toContainText('After: Rectangle q');
    expect(Object.keys((await studioState(page)).objects)).toHaveLength(3);
    expect(await treeSource(page, PATH)).toBe(checkoutSource());
    await dialog.getByRole('button', { name: 'Apply' }).press('Enter');
    await expect(dialog).toBeHidden();
    await expect(share).toBeFocused();
    expect((await studioState(page)).objects.q.text).toBe('Queue');
    await expect.poll(async () => objectsOf(await treeSource(page, PATH)).q?.text).toBe('Queue');

    await undo(page);
    expect(Object.keys((await studioState(page)).objects)).toHaveLength(3);
    await expect.poll(() => treeSource(page, PATH)).toBe(checkoutSource());
    await expect.poll(() => saveStatus(page)).toBe('saved');

    await fromShare(page, 'Propose with VS Code…');
    await expect(description).toHaveValue('');
    await expect(outgoing).toBeHidden();
  });

  test('recovers from unavailable models and quota, cancelling or rejecting replies for stale requests', async ({ page }) => {
    await openSeeded(page, PATH, checkoutSource());
    const dialog = transferDialog(page, 'Propose with VS Code');
    const review = dialog.getByRole('button', { name: 'Review payload' });
    const send = dialog.getByRole('button', { name: 'Approve and send' });
    const result = { ok: true, source: JSON.stringify({ ops: queueOperations() }) };
    async function approve() {
      await review.press('Enter');
      await send.press('Enter');
      return (await modelRequests(page)).at(-1).requestId;
    }

    const share = await fromShare(page, 'Propose with VS Code…');
    await dialog.getByLabel('Describe the edit').fill('Insert a queue');
    for (const [code, message] of [
      ['unavailable', 'No VS Code Copilot model is available.'],
      ['quota', 'Check your quota or access, retry later, or use Paste changes (JSON).'],
    ]) {
      const requestId = await approve();
      await modelReply(page, requestId, { ok: false, code, message });
      await expect(dialog.getByRole('status')).toHaveText(message);
      await expect(send).toBeHidden();
      await expect(review).toBeFocused();
    }
    const cancelled = await approve();
    await page.keyboard.press('Escape');
    await expect(share).toBeFocused();
    await expect.poll(async () => (await posted(page, 'diagramModelCancel')).map((message) => message.requestId)).toEqual([cancelled]);

    await fromShare(page, 'Propose with VS Code…');
    await dialog.getByLabel('Describe the edit').fill('Insert a queue');
    const stale = await approve();
    await modelReply(page, cancelled, result);
    await expect(dialog.getByRole('status')).toContainText('Waiting for');
    const changed = checkoutSource((document) => ({ ...document, title: 'Checkout', tickets: ['AO-003'] }));
    await writeExternally(page, PATH, changed);
    await expect(dialog.getByRole('status')).toContainText('The open diagram changed.');
    await modelReply(page, stale, result);
    await expect(dialog.getByRole('button', { name: 'Apply' })).toBeHidden();
    await page.keyboard.press('Escape');
    expect(Object.keys((await studioState(page)).objects)).toHaveLength(3);
    expect(await treeSource(page, PATH)).toBe(changed);
    await fromShare(page, 'Propose with VS Code…');
    await expect(dialog.getByLabel('Describe the edit')).toHaveValue('');
  });

  test('tidy reviews the exact optional instruction, applies named local containers and undoes after autosave', async ({ page }) => {
    await openSeeded(page, PATH, checkoutSource());
    const share = await fromShare(page, 'Tidy with Copilot…');
    const dialog = transferDialog(page, 'Tidy with Copilot');
    const instruction = dialog.getByLabel('Describe the layout instruction (optional)');
    const review = dialog.getByRole('button', { name: 'Review payload' });
    const outgoing = dialog.getByLabel('Exact payload to send');
    const send = dialog.getByRole('button', { name: 'Approve and send' });
    await expect(instruction).toBeFocused();
    await expect(dialog.getByRole('status')).toContainText('editable shapes');
    await review.press('Enter');
    await expect(outgoing).toBeFocused();
    expect(await modelRequests(page)).toEqual([]);
    const empty = await outgoing.inputValue();
    expect(JSON.parse(empty.slice(empty.indexOf('{"request":'))).request).toBe('');
    await instruction.fill('Group the frontend and put Mail below Checkout');
    await expect(send).toBeHidden();
    await review.press('Enter');
    const approved = await outgoing.inputValue();
    expect(approved).toContain('Group the frontend and put Mail below Checkout');
    expect(approved).not.toContain('AO-002');
    await send.press('Enter');
    const [request] = await modelRequests(page);
    expect(request.payload).toBe(approved);
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
    const plan = { direction: 'TB', groups: [{ name: 'Frontend', members: ['a', 'b'] }], rank: { a: 0, b: 1 }, labels: [{ id: 'e', text: 'Orders API' }] };
    const expected = await page.evaluate(({ input }) => {
      const model = window.LedgerBoardDiagram;
      const { document } = window.LedgerBoardStudio.store.getState();
      const edit = model.modelLayoutEdit(document, 'p1', ['e', 'a', 'b'], input);
      return model.applyTransaction(document, edit.operations).document.pages.p1.objects;
    }, { input: plan });
    await modelReply(page, request.requestId, { ok: true, source: JSON.stringify(plan) });
    const diff = dialog.getByRole('region', { name: 'Review' });
    await expect(diff).toBeFocused();
    await expect(diff.getByRole('listitem').filter({ hasText: 'Change e' })).toContainText('Orders API');
    await expect(diff.getByRole('listitem').filter({ hasText: 'Frontend' })).toHaveCount(2);
    await expect(dialog.getByRole('img', { name: 'Proposed diagram' })).toBeVisible();
    expect(await treeSource(page, PATH)).toBe(checkoutSource());
    await dialog.getByRole('button', { name: 'Apply' }).press('Enter');
    await expect(dialog).toBeHidden();
    await expect(share).toBeFocused();
    await expect.poll(() => saveStatus(page)).toBe('saved');
    const after = parse(await treeSource(page, PATH));
    expect(after.pages.p1.objects.a.box).toEqual(expected.a.box);
    expect(after.pages.p1.objects.b.box).toEqual(expected.b.box);
    expect(after.pages.p1.objects.e.text).toBe('Orders API');
    await undo(page);
    await expect.poll(() => treeSource(page, PATH)).toBe(checkoutSource());
    await expect.poll(() => saveStatus(page)).toBe('saved');
    await fromShare(page, 'Tidy with Copilot…');
    await expect(instruction).toHaveValue('');
    await expect(outgoing).toBeHidden();
  });

  test('tidy cancels late replies and discards a reply when the page changes and changes back', async ({ page }) => {
    const source = checkoutSource((document) => {
      document.pages.p2 = { name: 'Other', objects: {}, order: [] };
      document.pageOrder.push('p2');
      return document;
    });
    await openSeeded(page, PATH, source);
    const share = await fromShare(page, 'Tidy with Copilot…');
    const dialog = transferDialog(page, 'Tidy with Copilot');
    const review = dialog.getByRole('button', { name: 'Review payload' });
    const send = dialog.getByRole('button', { name: 'Approve and send' });
    const reply = { ok: true, source: JSON.stringify({ labels: [{ id: 'a', text: 'Late label' }] }) };
    async function request() {
      await review.press('Enter');
      await send.press('Enter');
      return (await modelRequests(page)).at(-1).requestId;
    }
    const cancelled = await request();
    await page.keyboard.press('Escape');
    await expect(share).toBeFocused();
    await expect.poll(async () => (await posted(page, 'diagramModelCancel')).map(({ requestId }) => requestId)).toEqual([cancelled]);
    await fromShare(page, 'Tidy with Copilot…');
    const stale = await request();
    await modelReply(page, cancelled, reply);
    await expect(dialog.getByRole('status')).toContainText('Waiting for');
    await page.evaluate(() => { window.LedgerBoardStudio.store.switchPage('p2'); window.LedgerBoardStudio.store.switchPage('p1'); });
    await expect(dialog.getByRole('status')).toContainText('page changed');
    await modelReply(page, stale, reply);
    await expect(dialog.getByRole('button', { name: 'Apply' })).toBeHidden();
    await page.keyboard.press('Escape');
    expect(await treeSource(page, PATH)).toBe(source);
    expect((await studioState(page)).objects.a.text).toBe('Checkout');

    await fromShare(page, 'Tidy with Copilot…');
    const externalRequest = await request();
    const changed = checkoutSource((document) => {
      document.pages.p2 = { name: 'Other', objects: {}, order: [] };
      document.pageOrder.push('p2');
      document.tickets = ['AO-003'];
      return document;
    });
    await writeExternally(page, PATH, changed);
    await expect(dialog.getByRole('status')).toContainText('diagram changed');
    await modelReply(page, externalRequest, reply);
    await expect(dialog.getByRole('button', { name: 'Apply' })).toBeHidden();
    await page.keyboard.press('Escape');
    expect(await treeSource(page, PATH)).toBe(changed);
  });

  test('tidy reports unavailable models and invalid plans without applying any edits', async ({ page }) => {
    await openSeeded(page, PATH, checkoutSource());
    await fromShare(page, 'Tidy with Copilot…');
    const dialog = transferDialog(page, 'Tidy with Copilot');
    const review = dialog.getByRole('button', { name: 'Review payload' });
    const send = dialog.getByRole('button', { name: 'Approve and send' });
    async function request() {
      await review.press('Enter');
      await send.press('Enter');
      return (await modelRequests(page)).at(-1).requestId;
    }
    for (const [code, message] of [
      ['unavailable', 'No VS Code Copilot model is available.'],
      ['quota', 'VS Code blocked this model request.'],
    ]) {
      const unavailable = await request();
      await modelReply(page, unavailable, { ok: false, code, message });
      await expect(dialog.getByRole('status')).toHaveText(message);
      await expect(review).toBeFocused();
    }
    const invalid = await request();
    await modelReply(page, invalid, { ok: true, source: JSON.stringify({ direction: 'LR', labels: [{ id: 'missing', text: 'No' }] }) });
    await expect(dialog.getByRole('status')).toContainText('scope');
    await expect(dialog.getByRole('button', { name: 'Apply' })).toBeHidden();
    await expect(review).toBeFocused();
    expect(await treeSource(page, PATH)).toBe(checkoutSource());
    expect((await studioState(page)).objects.a.text).toBe('Checkout');
    await page.keyboard.press('Escape');
  });

  test('requires confirmation of Mermaid losses and exports a scaled transparent PNG through the host', async ({ page }) => {
    await openSeeded(page, PATH, checkoutSource());
    await fromShare(page, 'Mermaid text');
    const review = transferDialog(page, 'Export Mermaid');
    await expect(review.getByText('Node positions, sizes and paint order')).toBeVisible();
    await review.getByRole('button', { name: 'Cancel' }).click();
    expect(await exports(page)).toEqual([]);
    await fromShare(page, 'Mermaid text');
    await review.getByRole('button', { name: 'Export with losses' }).click();
    await expect.poll(async () => (await exports(page)).length).toBe(1);
    expect((await exports(page))[0]).toMatchObject({
      name: 'Checkout.mmd', format: 'mermaid', source: expect.stringContaining('a -->|"send"| b'),
    });

    await fromShare(page, 'PNG image');
    const png = transferDialog(page, 'Export PNG');
    await expect(png.getByLabel('Background')).toBeFocused();
    await png.getByLabel('Background').selectOption('transparent');
    await png.getByLabel('Scale').selectOption('2');
    await png.getByRole('button', { name: 'Export PNG' }).click();
    await expect.poll(async () => (await exports(page)).length).toBe(2);
    const exported = (await exports(page))[1];
    expect(exported).toMatchObject({ name: 'Checkout.png', format: 'png' });
    const decoded = await page.evaluate(async (source) => {
      const image = document.createElement('img');
      image.src = `data:image/png;base64,${source}`;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext('2d');
      context.drawImage(image, 0, 0);
      return { width: image.width, height: image.height, alpha: context.getImageData(0, 0, 1, 1).data[3] };
    }, exported.source);
    const plan = await page.evaluate(() => {
      const { document, pageId } = window.LedgerBoardStudio.store.getState();
      const { width, height } = window.LedgerBoardDiagram.scenePngPlan(document, pageId, { scale: 2, background: 'transparent' });
      return { width, height };
    });
    expect(decoded).toEqual({ ...plan, alpha: 0 });
    expect(plan.width).toBeGreaterThanOrEqual(800);
    expect(await treeSource(page, PATH)).toBe(checkoutSource());
    expect(await saveStatus(page)).toBe('saved');
  });

  test('blocks edits through interchange while the diagram is read-only', async ({ page }) => {
    await openSeeded(page, 'Legacy.ledger.json', legacySource());
    expect((await studioState(page)).file.readOnly).toBe(true);
    const available = await page.evaluate(() => ({ ...window.LedgerBoardStudio.editor.transfers.available }));
    expect(available).toMatchObject({ proposal: false, pasteProposal: false, model: false, tidy: false, import: false, mermaid: true, png: true, svg: true });
    await page.getByTestId('topbar-more').click();
    const menu = page.locator('.studio-menu').last();
    await expect(menu.getByRole('menuitem', { name: 'Import Mermaid…' })).toBeDisabled();
    await expect(menu.getByRole('menuitem', { name: 'Paste changes (JSON)…' })).toBeDisabled();
    await expect(menu.getByRole('menuitem', { name: 'Propose with VS Code…' })).toHaveCount(0);
    await expect(menu.getByRole('menuitem', { name: 'Tidy with Copilot…' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.getByTestId('topbar-share').click();
    await expect(menu.getByRole('menuitem', { name: 'PNG image' })).toBeEnabled();
    await page.keyboard.press('Escape');

    // Shortcuts and other callers reach the controller directly, so it refuses as well.
    expect(await editor(page, 'pasteProposal')).toBe(false);
    expect(await editor(page, 'importMermaid')).toBe(false);
    await expect(page.locator('#studioAnnouncer')).toContainText('read-only');
    await fromShare(page, 'Mermaid text');
    await expect(transferDialog(page, 'Export Mermaid')).toBeVisible();
  });
});
