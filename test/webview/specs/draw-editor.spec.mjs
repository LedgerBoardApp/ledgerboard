import { test, expect } from '@playwright/test';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { loadReceiptExample } = require('../../fixtures/draw-fixtures.js');
const sourcePath = (name) => fileURLToPath(new URL(`../../../src/webview/${name}`, import.meta.url));
const receipt = loadReceiptExample().baseSource;

async function load(page, source = receipt) {
  await page.setContent('<main><h1>Local flow editor</h1><div id="editor"></div></main>');
  await page.addStyleTag({ path: sourcePath('draw-editor.css') });
  for (const name of ['draw-note.js', 'draw-comparison.js', 'draw-editor-model.js', 'draw-editor.js']) {
    await page.addScriptTag({ path: sourcePath(name) });
  }
  await page.evaluate((text) => {
    globalThis.changes = [];
    globalThis.editor = globalThis.LedgerBoardDrawEditor.createEditor(document.querySelector('#editor'), {
      onChange: (state) => globalThis.changes.push(state),
    });
    globalThis.editor.load(text);
  }, source);
}
async function exported(page) { return page.evaluate(() => globalThis.editor.getSource()); }
async function enter(page, locator) {
  // Reach every action through actual Tab navigation rather than programmatic focus.
  for (let index = 0; index < 120; index += 1) {
    if (await locator.evaluate((item) => item === document.activeElement)) {
      await page.keyboard.press('Enter');
      return;
    }
    await page.keyboard.press('Tab');
  }
  throw new Error(`Keyboard could not reach ${await locator.textContent()}`);
}

test('visual and keyboard receipt edits export the same flow and preserve payment authorization', async ({ page }) => {
  const outputs = [];
  for (const keyboard of [false, true]) {
    await load(page);
    const action = async (locator) => keyboard ? enter(page, locator) : locator.click();
    await action(page.getByRole('button', { name: 'Add node', exact: true }));
    await expect(page.getByRole('textbox', { name: 'Node ID', exact: true })).toBeFocused();
    if (keyboard) {
      await page.keyboard.type('worker');
      await page.keyboard.press('Tab');
      await page.keyboard.type('Receipt worker');
    } else {
      await page.getByRole('textbox', { name: 'Node ID', exact: true }).fill('worker');
      await page.getByRole('textbox', { name: 'Node label', exact: true }).fill('Receipt worker');
    }
    await action(page.getByRole('button', { name: 'Create', exact: true }));
    const connection = keyboard
      ? page.getByRole('region', { name: 'Flow outline', exact: true }).getByRole('button', { name: 'checkout --> mailer: send receipt', exact: true })
      : page.getByRole('region', { name: 'Visual flowchart', exact: true }).getByRole('button', { name: 'Edit connection checkout --> mailer: send receipt', exact: true });
    await action(keyboard ? connection : connection.locator('text'));
    if (keyboard) {
      await page.keyboard.press('End');
    } else {
      await page.getByRole('combobox', { name: 'From node', exact: true }).selectOption('worker');
    }
    await action(page.getByRole('button', { name: 'Apply', exact: true }));
    await action(page.getByRole('button', { name: 'Add connection', exact: true }));
    if (keyboard) {
      await page.keyboard.press('Tab');
      await page.keyboard.press('End');
      await page.keyboard.press('Tab');
      await page.keyboard.type('enqueue');
    } else {
      await page.getByRole('combobox', { name: 'To node', exact: true }).selectOption('worker');
      await page.getByRole('textbox', { name: 'Connection label (optional)', exact: true }).fill('enqueue');
    }
    await action(page.getByRole('button', { name: 'Create', exact: true }));
    await expect(page.getByLabel('Draw proposal comparison')).toContainText('Connection unchanged: checkout --> payments');
    await expect(page.getByLabel('Draw proposal comparison')).toContainText('Connection added: worker --> mailer');
    outputs.push(await exported(page));
    expect(await page.evaluate(() => globalThis.editor.dirty)).toBe(true);
  }
  expect(outputs[0]).toBe(outputs[1]);
  expect(outputs[0]).toContain('checkout -->|"authorize payment"| payments');
  const outside = (text) => text.split('```mermaid')[0] + text.split('```')[2];
  expect(outside(outputs[0])).toBe(outside(receipt));
});

test('visual rename keeps IDs, deletion discloses edges, cancellation and focus are predictable', async ({ page }) => {
  await load(page);
  await page.getByRole('button', { name: 'Edit node checkout: Checkout service', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Node label', exact: true })).toBeFocused();
  await page.getByRole('textbox', { name: 'Node label', exact: true }).fill('Checkout renamed');
  await page.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Flow outline', exact: true }).getByRole('button', { name: 'checkout: Checkout renamed', exact: true })).toBeFocused();
  expect(await exported(page)).toContain('checkout["Checkout renamed"]');
  await page.getByRole('button', { name: 'Edit node checkout: Checkout renamed', exact: true }).click();
  await page.getByRole('button', { name: 'Remove node', exact: true }).click();
  const confirmation = page.getByRole('region', { name: 'Confirm removal', exact: true });
  await expect(confirmation).toContainText('checkout --> payments: authorize payment');
  await expect(confirmation).toContainText('checkout --> mailer: send receipt');
  await expect(page.getByRole('button', { name: 'Cancel removal', exact: true })).toBeFocused();
  const before = await exported(page);
  await page.keyboard.press('Enter');
  expect(await exported(page)).toBe(before);
  await page.getByRole('button', { name: 'Remove node', exact: true }).click();
  await enter(page, page.getByRole('button', { name: 'Confirm removal', exact: true }));
  await expect(page.getByRole('button', { name: 'Add node', exact: true })).toBeFocused();
  expect(await exported(page)).not.toContain('checkout -->');
  await expect(page.getByLabel('Draw proposal comparison')).toContainText('Connection removed: checkout --> payments');
});

test('invalid drafts survive errors and selection attempts until corrected or cancelled', async ({ page }) => {
  await load(page);
  await page.getByRole('button', { name: 'Add node', exact: true }).click();
  await page.getByRole('textbox', { name: 'Node label', exact: true }).fill('Draft label');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page.getByRole('alert')).not.toBeEmpty();
  expect(await exported(page)).toBe(receipt);
  await page.getByRole('textbox', { name: 'Node ID', exact: true }).fill('checkout');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('more than once');
  await page.getByRole('button', { name: 'Add connection', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Node label', exact: true })).toHaveValue('Draft label');
  expect(await page.evaluate(() => globalThis.editor.getDraftState().fields.label)).toBe('Draft label');
  expect(await page.evaluate(() => {
    try { globalThis.editor.load('another source'); } catch (error) { return error.message; }
  })).toContain('draft');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Add node', exact: true })).toBeFocused();
  expect(await page.evaluate(() => globalThis.editor.dirty)).toBe(false);
  await page.getByRole('button', { name: 'Add connection', exact: true }).click();
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('more than once');
  await page.getByRole('combobox', { name: 'To node', exact: true }).selectOption('mailer');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('more than once');
  await page.keyboard.press('Escape');
  expect(await exported(page)).toBe(receipt);
});

test('keyboard connection relabel and remove support cancel and restore focus', async ({ page }) => {
  await load(page);
  const outline = page.getByRole('region', { name: 'Flow outline', exact: true });
  await enter(page, outline.getByRole('button', { name: 'checkout --> mailer: send receipt', exact: true }));
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Control+a');
  await page.keyboard.type('deliver receipt');
  await enter(page, page.getByRole('button', { name: 'Apply', exact: true }));
  await expect(outline.getByRole('button', { name: 'checkout --> mailer: deliver receipt', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await enter(page, page.getByRole('button', { name: 'Remove connection', exact: true }));
  await page.keyboard.press('Escape');
  await expect(page.getByRole('combobox', { name: 'From node', exact: true })).toBeFocused();
  await enter(page, page.getByRole('button', { name: 'Remove connection', exact: true }));
  await enter(page, page.getByRole('button', { name: 'Confirm removal', exact: true }));
  await expect(page.getByRole('button', { name: 'Add connection', exact: true })).toBeFocused();
  expect(await exported(page)).not.toContain('checkout -->|"deliver receipt"| mailer');
});

test('narrow editor has visible keyboard focus, contained diagram scrolling and source fidelity', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  const original = '\uFEFF' + receipt.replace('    checkout[', ' checkout[').replaceAll('\n', '\r\n');
  await load(page, original);
  expect(await exported(page)).toBe(original);
  expect(await page.evaluate(() => globalThis.editor.dirty)).toBe(false);
  await enter(page, page.getByRole('button', { name: 'Add node', exact: true }));
  const input = page.getByRole('textbox', { name: 'Node ID', exact: true });
  await expect(input).toBeFocused();
  expect(await input.evaluate((item) => getComputedStyle(item).outlineStyle)).toBe('solid');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Add node', exact: true })).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.getByText('Resulting Markdown', { exact: true }).click();
  await expect(page.getByLabel('Resulting Markdown source')).toBeVisible();
  await page.evaluate(() => globalThis.editor.markSaved());
  expect(await exported(page)).toBe(original);
});

test('unsupported and invalid notes stay source-readable and inert with no network requests', async ({ page }) => {
  const requests = [];
  page.on('request', (request) => requests.push(request.url()));
  for (const source of [
    receipt.replace('flowchart LR', 'sequenceDiagram'),
    receipt.replace('## Reason', '## Missing'),
    '<img src="https://example.com/image" onerror="globalThis.injected=true">\n<script>globalThis.injected=true</script>',
  ]) {
    await load(page, source);
    await expect(page.getByRole('status')).toContainText('read-only');
    await expect(page.getByRole('button', { name: 'Add node', exact: true })).toBeDisabled();
    await expect(page.getByLabel('Resulting Markdown source')).toBeVisible();
    expect(await exported(page)).toBe(source);
    expect(await page.evaluate(() => globalThis.injected)).toBeUndefined();
    await expect(page.locator('#editor img, #editor script, #editor a')).toHaveCount(0);
  }
  expect(requests).toEqual([]);
});

test('keyboard diagram selection, node rename, and host save boundaries retain unapplied drafts', async ({ page }) => {
  await load(page);
  const node = page.getByRole('button', { name: 'Edit node mailer: Receipt mailer', exact: true });
  await enter(page, node);
  await expect(node).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Control+a');
  await page.keyboard.type('Mail delivery');
  expect(await page.evaluate(() => globalThis.changes.at(-1).hasDraft)).toBe(true);
  expect(await page.evaluate(() => {
    try { globalThis.editor.markSaved(); } catch (error) { return error.message; }
  })).toContain('draft');
  await enter(page, page.getByRole('button', { name: 'Apply', exact: true }));
  expect(await exported(page)).toContain('mailer["Mail delivery"]');
  expect(await page.evaluate(() => {
    try { globalThis.editor.load('different'); } catch (error) { return error.message; }
  })).toContain('Unsaved');
  await page.evaluate(() => globalThis.editor.markSaved());
  expect(await page.evaluate(() => globalThis.editor.dirty)).toBe(false);
  const connector = page.getByRole('button', { name: 'Edit connection checkout --> mailer: send receipt', exact: true });
  await enter(page, connector);
  await expect(page.getByRole('combobox', { name: 'From node', exact: true })).toBeFocused();
  await enter(page, page.getByRole('button', { name: 'Remove connection', exact: true }));
  expect(await page.evaluate(() => globalThis.changes.at(-1).hasDraft)).toBe(true);
  await page.keyboard.press('Escape');
  expect(await page.evaluate(() => globalThis.changes.at(-1).hasDraft)).toBe(false);
  await page.keyboard.press('Escape');
  await expect(connector).toBeFocused();
  await enter(page, page.getByRole('button', { name: 'Edit node mailer: Mail delivery', exact: true }));
  await enter(page, page.getByRole('button', { name: 'Remove node', exact: true }));
  await expect(page.getByRole('region', { name: 'Confirm removal', exact: true })).toContainText('checkout --> mailer: send receipt');
  await enter(page, page.getByRole('button', { name: 'Confirm removal', exact: true }));
  await expect(page.getByRole('button', { name: 'Add node', exact: true })).toBeFocused();
  expect(await exported(page)).toContain('checkout -->|"authorize payment"| payments');
  expect(await exported(page)).not.toContain('mailer["');
  await page.evaluate((source) => globalThis.editor.load(source, { discard: true }), receipt);
  expect(await exported(page)).toBe(receipt);
  await page.evaluate(() => { globalThis.editor.focus(); });
  await expect(page.getByRole('heading', { name: 'Draw flowchart', exact: true })).toBeFocused();
});
