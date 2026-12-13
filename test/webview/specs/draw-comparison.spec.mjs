import { test, expect } from '@playwright/test';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { loadReceiptExample, loadIncorrectReceiptProposal } = require('../../fixtures/draw-fixtures.js');
const sourcePath = (name) => fileURLToPath(new URL(`../../../src/webview/${name}`, import.meta.url));

test.beforeEach(async ({ page }) => {
  await page.setContent('<main><h1>Proposal review</h1><div id="review"></div></main>');
  await page.addScriptTag({ path: sourcePath('draw-note.js') });
  await page.addScriptTag({ path: sourcePath('draw-comparison.js') });
});

async function show(page, overrides = {}) {
  const fixture = loadReceiptExample();
  await page.evaluate((input) => {
    const api = globalThis.LedgerBoardDrawComparison;
    api.renderComparison(document.querySelector('#review'), api.compareNotes(input));
  }, {
    baseSource: fixture.baseSource,
    proposedSource: fixture.proposedSource,
    expectedBase: fixture.expectedChanges.base,
    observedBase: fixture.expectedChanges.base,
    ...overrides,
  });
  return page.getByLabel('Draw proposal comparison');
}

test('shared read-only review names connections, exposes author context and supports keyboard focus', async ({ page }) => {
  const review = await show(page);
  await expect(review).toContainText('Base: current');
  await expect(review).toContainText('Connection removed: checkout --> mailer');
  await expect(review).toContainText('Connection added: checkout --> receipt_queue');
  await expect(review).toContainText('Connection added: receipt_queue --> receipt_worker');
  await expect(review).toContainText('Connection added: receipt_worker --> mailer');
  await expect(review).toContainText('Connection unchanged: checkout --> payments');
  await expect(review).toContainText('Stated unchanged (author context, not verified)');
  await expect(review).toContainText('not proof that the design matches code');
  await page.keyboard.press('Tab');
  await expect(review).toBeFocused();
  await expect(page.locator('input,textarea,button,[contenteditable=true]')).toHaveCount(0);
});

test('stale, unavailable, unsupported and invalid reviews cannot look current', async ({ page }) => {
  const fixture = loadReceiptExample();
  for (const [overrides, status] of [
    [{ observedBase: { ...fixture.expectedChanges.base, sha256: `sha256:${'0'.repeat(64)}` } }, 'stale'],
    [{ observedBase: null }, 'unverified'],
    [{ baseSource: null }, 'unverified'],
    [{ proposedSource: 'ordinary markdown' }, 'unsupported'],
    [{ proposedSource: '' }, 'unsupported'],
    [{ proposedSource: fixture.proposedSource.replace('## Reason', '## Missing') }, 'invalid'],
  ]) {
    const review = await show(page, overrides);
    await expect(review).toContainText(`Draw comparison: ${status}`);
    if (status === 'stale' || status === 'unverified') {
      await expect(review).not.toContainText('Base: current');
    }
    if (status === 'unsupported' || status === 'invalid' || overrides.baseSource === null) {
      await expect(review).toContainText('Changes: unavailable');
      await expect(review).not.toContainText('Connection added:');
    }
    await expect(page.getByLabel('Draw proposal comparison')).toHaveCount(1);
  }
});

test('prose and links stay inert and actual payment edits are visible', async ({ page }) => {
  const requests = [];
  page.on('request', (request) => requests.push(request.url()));
  const source = loadIncorrectReceiptProposal().source;
  const review = await show(page, {
    proposedSource: source.replace('## Reason\n', '## Reason\n\n<img src="https://example.com/image" onerror="globalThis.injected=true">\n[click](https://example.com)\n'),
  });
  await expect(review).toContainText('Connection removed: checkout --> payments');
  await expect(review).toContainText('<img src=');
  await expect(page.locator('#review img, #review a, #review svg, #review script')).toHaveCount(0);
  expect(await page.evaluate(() => globalThis.injected)).toBeUndefined();
  expect(requests).toEqual([]);
});
