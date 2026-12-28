import { expect, test } from '@playwright/test';
import { createRequire } from 'node:module';

import { writeDiagram } from '../../../src/webview/diagram-codec.mjs';
import { installDiagramFolder, seedDiagramFolder } from '../../fixtures/diagram-folder-fixture.mjs';
import { createBundle } from '../harness/bundle.mjs';
import { diagramSource, hostSource, parseDiagram, watchErrors } from './studio-chrome-fixture.mjs';
import { drawRectangle, legacySource } from './studio-persistence-helpers.mjs';

const require = createRequire(import.meta.url);
const model = require('../../../src/webview/board-model.js');

async function board(page, diagrams = []) {
  const errors = watchErrors(page);
  await page.goto('/');
  await expect(page.locator('#welcomePanel')).toBeHidden();
  if (diagrams.length) await page.evaluate((items) => window.ledgerboardHarness.seedDiagramTree(items), diagrams);
  return errors;
}

test('discovers real links after the board paints and refreshes an outside edit without opening Diagrams', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#welcomePanel')).toBeHidden();
  const errors = watchErrors(page);
  await page.evaluate(() => {
    window.__unlinkedCard = document.querySelector('[data-card-id="AO-002"]');
    window.__linkedCard = document.querySelector('[data-card-id="AO-001"]');
  });
  await page.evaluate((items) => window.ledgerboardHarness.seedDiagramTree(items), [
    { path: 'Launch.ledgerdraw', source: diagramSource('launch', 'Launch', { tickets: ['AO-001'] }) },
    { path: 'Other.ledgerdraw', source: diagramSource('other', 'Other', { tickets: ['AO-001'] }) },
  ]);
  const card = page.locator('[data-card-id="AO-001"]');
  const picture = card.locator('..').locator('.card-linked-preview');
  await expect(picture).toHaveAccessibleName(/^Launch/);
  expect(await page.evaluate(() => window.__unlinkedCard === document.querySelector('[data-card-id="AO-002"]'))).toBe(true);
  expect(await page.evaluate(() => window.__linkedCard === document.querySelector('[data-card-id="AO-001"]'))).toBe(true);
  await expect(picture.locator('svg[viewBox]')).toBeVisible();
  await expect(picture).toContainText('+1');
  await expect(page.locator('#diagramsView')).toBeHidden();
  expect(await page.evaluate(() => typeof window.LedgerBoardDiagramEditor)).toBe('undefined');
  expect(await page.evaluate(() => typeof window.LedgerBoardDiagramGallery)).toBe('undefined');
  expect(await page.evaluate(() => window.LedgerBoardDiagram.listPacks().map((pack) => pack.id))).toEqual(['basic']);
  await expect(picture.locator('[data-label-halo]')).toHaveCount(1);
  const outside = parseDiagram(diagramSource('launch', 'Launch', { tickets: ['AO-001'] }));
  outside.pages.p1.objects.a.text = 'Outside edit';
  await page.evaluate((source) => window.ledgerboardHarness.writeDiagramTreeExternally('Launch.ledgerdraw', source), writeDiagram(outside));
  await expect(picture.locator('svg[viewBox]')).toContainText('Outside edit');
  await expect(picture).toHaveAccessibleName(/^Launch/);
  await picture.click();
  await expect(page.locator('[data-testid="topbar-title"]')).toHaveText('Launch');
  expect(await page.evaluate(() => window.LedgerBoardStudio.store.getState().document.pages.p1.objects.a.text)).toBe('Outside edit');
  await page.locator('.view-tab[data-view="board"]').click();
  await expect(card).toBeVisible();
  await expect(card).toBeFocused();
  expect(errors).toEqual([]);
});

test('the ticket picker links once, supports Undo, and stores the picture preference only when off', async ({ page }) => {
  const errors = await board(page, [
    { path: 'Launch.ledgerdraw', source: diagramSource('launch', 'Launch') },
  ]);
  const card = page.locator('[data-card-id="AO-001"]');
  await card.locator('h3').click();
  await expect(page.getByText('If a picture would help, link one.')).toBeVisible();
  await expect(page.locator('#cardLinkedDiagrams')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Pick a file' })).toBeHidden();
  await page.getByRole('button', { name: 'Choose a diagram' }).click();
  await expect(page.getByRole('button', { name: 'Pick a file' })).toBeHidden();
  await page.getByRole('searchbox', { name: 'Find a diagram' }).fill('Launch');
  await page.getByRole('button', { name: 'Link Launch' }).click();
  await expect.poll(async () => parseDiagram(await hostSource(page, 'Launch.ledgerdraw')).tickets).toEqual(['AO-001']);
  await expect(page.getByRole('button', { name: 'Undo' })).toBeVisible();
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(async () => parseDiagram(await hostSource(page, 'Launch.ledgerdraw')).tickets).toEqual([]);
  await page.getByRole('button', { name: 'Choose a diagram' }).click();
  await page.getByRole('button', { name: 'Link Launch' }).click();
  await expect(page.getByRole('button', { name: 'Remove the link' })).toBeVisible();
  await page.getByRole('checkbox', { name: 'Show the picture on the card' }).uncheck();
  await expect.poll(() => page.evaluate(() => window.ledgerboardHarness.boardSource())).toMatch(/Diagram picture:\*\* off/);
  await page.getByRole('checkbox', { name: 'Show the picture on the card' }).check();
  await expect.poll(() => page.evaluate(() => window.ledgerboardHarness.boardSource())).not.toMatch(/Diagram picture/);
  await page.getByRole('button', { name: 'Remove the link' }).click();
  await expect.poll(async () => parseDiagram(await hostSource(page, 'Launch.ledgerdraw')).tickets).toEqual([]);
  await expect(page.getByRole('checkbox', { name: 'Show the picture on the card' })).toBeHidden();
  expect(errors).toEqual([]);
});

test('drawing from a ticket saves its pending title and links the new file', async ({ page }) => {
  const errors = await board(page);
  await page.locator('[data-card-id="AO-001"] h3').click();
  await expect(page.getByRole('button', { name: 'Pick a file' })).toBeHidden();
  await page.locator('#cardTitle').fill('Pending drawing title');
  await page.getByRole('button', { name: 'Draw a new one' }).click();
  await expect(page.locator('[data-testid="topbar-title"]')).toHaveText('Pending drawing title');
  await expect.poll(() => hostSource(page, 'Pending drawing title.ledgerdraw')).not.toBeNull();
  const diagram = parseDiagram(await hostSource(page, 'Pending drawing title.ledgerdraw'));
  expect(diagram.title).toBe('Pending drawing title');
  expect(diagram.tickets).toEqual(['AO-001']);
  expect(errors).toEqual([]);
});

test('a second picker press for an in-flight link is ignored', async ({ page }) => {
  const errors = await board(page, [{ path: 'Launch.ledgerdraw', source: diagramSource('launch', 'Launch') }]);
  await page.locator('[data-card-id="AO-001"] h3').click();
  await page.getByRole('button', { name: 'Choose a diagram' }).click();
  await page.evaluate(() => window.ledgerboardHarness.holdDiagramSaves());
  const choice = page.getByRole('button', { name: 'Link Launch' });
  await choice.click();
  await expect.poll(() => page.evaluate(() => window.ledgerboardHarness.heldDiagramSaveCount())).toBe(1);
  await choice.click();
  expect(await page.evaluate(() => window.ledgerboardHarness.heldDiagramSaveCount())).toBe(1);
  await page.evaluate(() => window.ledgerboardHarness.releaseDiagramSaves());
  await expect.poll(async () => parseDiagram(await hostSource(page, 'Launch.ledgerdraw')).tickets).toEqual(['AO-001']);
  await expect(page.getByRole('button', { name: 'Remove the link' })).toBeVisible();
  await expect(page.locator('#toastRegion')).toContainText('Linked Launch to AO-001.');
  await expect(page.locator('#toastRegion')).not.toContainText('changed outside LedgerBoard');
  expect(await page.evaluate(() => window.ledgerboardHarness.heldDiagramSaveCount())).toBe(0);
  expect(errors).toEqual([]);
});

test('different ticket links to one diagram run in order without a false outside conflict', async ({ page }) => {
  const errors = await board(page, [{ path: 'Launch.ledgerdraw', source: diagramSource('launch', 'Launch') }]);
  await page.locator('.view-tab[data-view="diagrams"]').click();
  await page.getByRole('button', { name: 'Link Launch to tickets' }).click();
  await page.evaluate(() => window.ledgerboardHarness.holdDiagramSaves());
  await page.getByRole('checkbox', { name: 'AO-001: Confirm research themes' }).check();
  await expect.poll(() => page.evaluate(() => window.ledgerboardHarness.heldDiagramSaveCount())).toBe(1);
  await page.getByRole('checkbox', { name: 'AO-002: Define reporting signal' }).check();
  expect(await page.evaluate(() => window.ledgerboardHarness.heldDiagramSaveCount())).toBe(1);
  await page.evaluate(() => window.ledgerboardHarness.releaseDiagramSaves());
  await expect.poll(async () => parseDiagram(await hostSource(page, 'Launch.ledgerdraw')).tickets).toEqual(['AO-001', 'AO-002']);
  await expect(page.getByRole('checkbox', { name: 'AO-002: Define reporting signal' })).toBeChecked();
  await expect(page.locator('#toastRegion')).not.toContainText('changed outside LedgerBoard');
  expect(errors).toEqual([]);
});

test('tick, untick, then tick again queues the newest state for the same ticket', async ({ page }) => {
  const errors = await board(page, [{ path: 'Launch.ledgerdraw', source: diagramSource('launch', 'Launch') }]);
  await page.locator('.view-tab[data-view="diagrams"]').click();
  await page.getByRole('button', { name: 'Link Launch to tickets' }).click();
  const checkbox = page.getByRole('checkbox', { name: 'AO-001: Confirm research themes' });
  await page.evaluate(() => window.ledgerboardHarness.holdDiagramSaves());
  await checkbox.check();
  await expect.poll(() => page.evaluate(() => window.ledgerboardHarness.heldDiagramSaveCount())).toBe(1);
  await checkbox.uncheck();
  await checkbox.check();
  expect(await page.evaluate(() => window.ledgerboardHarness.heldDiagramSaveCount())).toBe(1);
  await page.evaluate(() => window.ledgerboardHarness.releaseDiagramSaves());
  await expect.poll(() => page.evaluate(() => window.ledgerboardHarness.posted.filter((message) => message.type === 'diagramSave').length)).toBe(3);
  await expect.poll(async () => parseDiagram(await hostSource(page, 'Launch.ledgerdraw')).tickets).toEqual(['AO-001']);
  await expect(checkbox).toBeChecked();
  await expect(page.locator('#toastRegion')).not.toContainText('changed outside LedgerBoard');
  expect(errors).toEqual([]);
});

test('an older failed toggle cannot roll back a newer checkbox choice', async ({ page }) => {
  const errors = await board(page, [{ path: 'Launch.ledgerdraw', source: diagramSource('launch', 'Launch') }]);
  await page.locator('.view-tab[data-view="diagrams"]').click();
  await page.getByRole('button', { name: 'Link Launch to tickets' }).click();
  const checkbox = page.getByRole('checkbox', { name: 'AO-001: Confirm research themes' });
  await page.evaluate(() => window.ledgerboardHarness.holdDiagramSaves());
  await checkbox.check();
  await expect.poll(() => page.evaluate(() => window.ledgerboardHarness.heldDiagramSaveCount())).toBe(1);
  await checkbox.uncheck();
  await checkbox.check();
  await page.evaluate(() => window.ledgerboardHarness.queueDiagramFailure('diagramSave', { message: 'The disk is full.' }));
  await page.evaluate(() => window.ledgerboardHarness.releaseDiagramSaves());
  await expect(page.locator('#toastRegion')).toContainText('The disk is full.');
  await expect.poll(async () => parseDiagram(await hostSource(page, 'Launch.ledgerdraw')).tickets).toEqual(['AO-001']);
  await expect(checkbox).toBeChecked();
  expect(errors).toEqual([]);
});

test('the diagram ticket list uses the same status glyphs and colors as board headings', async ({ page }) => {
  const errors = await board(page, [{ path: 'Launch.ledgerdraw', source: diagramSource('launch', 'Launch') }]);
  await page.evaluate(() => {
    const source = window.ledgerboardHarness.configSource();
    const config = window.LedgerBoardModel.parseConfig(source);
    config.appearance.accent = '#3570c8';
    window.ledgerboardHarness.externalWrite({ configSource: window.LedgerBoardModel.serializeConfig(source, config) });
  });
  await expect(page.locator('.kanban-column[data-column="doing"] .column-status')).toHaveCSS('color', 'rgb(53, 112, 200)');
  const headings = await page.locator('.kanban-column').evaluateAll((columns) => Object.fromEntries(columns.map((column) => {
    const icon = column.querySelector('.column-status');
    return [column.dataset.column, { icon: icon.querySelector('use').getAttribute('href'), color: getComputedStyle(icon).color }];
  })));
  await page.locator('.view-tab[data-view="diagrams"]').click();
  await page.getByRole('button', { name: 'Link Launch to tickets' }).click();
  const rows = page.locator('.studio-ticket-links label');
  for (const [ticket, column] of [['AO-001', 'inbox'], ['AO-002', 'inbox'], ['AO-003', 'next'], ['AO-004', 'doing'], ['AO-005', 'blocked']]) {
    const icon = rows.filter({ hasText: ticket }).locator('.studio-ticket-status');
    await expect(icon.locator('use')).toHaveAttribute('href', headings[column].icon);
    await expect(icon).toHaveCSS('color', headings[column].color);
  }
  expect(errors).toEqual([]);
});

for (const [width, height] of [[320, 640], [820, 700], [900, 700]]) {
  test(`site notices leave the ticket panel buttons and last picker choice reachable at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto('/pwa-release/#example');
    await expect(page.locator('#boardTitle')).toHaveText('Website launch');
    await page.evaluate(() => {
      const event = new Event('beforeinstallprompt');
      event.prompt = async () => undefined;
      event.userChoice = Promise.resolve({ outcome: 'dismissed', platform: 'web' });
      window.dispatchEvent(event);
    });
    const notice = page.locator('#ledgerboardInstallButton').locator('..');
    await expect(notice).toBeVisible();
    await expect.poll(() => page.evaluate(() => parseFloat(document.body.style.getPropertyValue('--ledgerboard-pwa-notice-space')))).toBeGreaterThan(0);
    await page.locator('[data-card-id="AO-012"] h3').click();
    const panel = page.locator('#cardDialog');
    const choose = page.locator('#cardDiagramChoose');
    const draw = page.locator('#cardDiagramDraw');
    const scrollToEnd = () => panel.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    const topmost = (target) => target.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      return element === hit || element.contains(hit);
    });
    await scrollToEnd();
    const buttons = { choose: await topmost(choose), draw: await topmost(draw) };
    await choose.evaluate((button) => button.click());
    const choices = page.locator('#cardDiagramChoices .card-diagram-choice');
    await expect(choices).toHaveCount(7);
    const last = choices.last();
    await scrollToEnd();
    await last.focus();
    const picker = await topmost(last);
    const geometry = await panel.evaluate((element) => ({
      bottom: element.getBoundingClientRect().bottom,
      scrollPadding: parseFloat(getComputedStyle(element).scrollPaddingBottom),
      noticeTop: document.querySelector('#ledgerboardInstallButton').parentElement.getBoundingClientRect().top,
      noticeSpace: parseFloat(document.body.style.getPropertyValue('--ledgerboard-pwa-notice-space')),
    }));
    expect(buttons).toEqual({ choose: true, draw: true });
    expect(picker).toBe(true);
    expect(geometry.bottom).toBeLessThanOrEqual(geometry.noticeTop);
    expect(geometry.scrollPadding).toBeGreaterThanOrEqual(geometry.noticeSpace);
  });
}

test('the gallery and open diagram use ticket checkboxes and a failed write keeps the board truthful', async ({ page }) => {
  const errors = await board(page, [{ path: 'Launch.ledgerdraw', source: diagramSource('launch', 'Launch') }]);
  await page.locator('.view-tab[data-view="diagrams"]').click();
  await page.getByRole('button', { name: 'Link Launch to tickets' }).click();
  const checkbox = page.getByRole('checkbox', { name: 'AO-001: Confirm research themes' });
  await checkbox.check();
  await expect.poll(async () => parseDiagram(await hostSource(page, 'Launch.ledgerdraw')).tickets).toEqual(['AO-001']);
  await checkbox.uncheck();
  await expect.poll(async () => parseDiagram(await hostSource(page, 'Launch.ledgerdraw')).tickets).toEqual([]);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: /^Launch(?: |$)/ }).click();
  await page.getByRole('button', { name: 'Link to a ticket', exact: true }).click();
  await page.evaluate(() => window.ledgerboardHarness.queueDiagramFailure('diagramSave', { message: 'The disk is full.' }));
  await page.getByRole('checkbox', { name: 'AO-001: Confirm research themes' }).click();
  await expect(page.locator('#toastRegion')).toContainText('The disk is full.');
  await expect(page.getByRole('checkbox', { name: 'AO-001: Confirm research themes' })).not.toBeChecked();
  expect(parseDiagram(await hostSource(page, 'Launch.ledgerdraw')).tickets).toEqual([]);
  await page.locator('.view-tab[data-view="board"]').click();
  await expect(page.locator('[data-linked-ticket="AO-001"]')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('the tray links by dragging and a Done ticket uses only a small icon', async ({ page }) => {
  const errors = await board(page, [
    { path: 'Tray.ledgerdraw', source: diagramSource('tray', 'Tray') },
    { path: 'Done.ledgerdraw', source: diagramSource('done', 'Done', { tickets: ['AO-006'] }) },
  ]);
  const done = page.locator('[data-linked-ticket="AO-006"]');
  await expect(done).toHaveClass(/card-linked-done/);
  await expect(done.locator('svg use')).toHaveAttribute('href', '#board-diagram');
  await expect(done.locator('.diagram-picture-art')).toHaveCount(0);
  await page.getByRole('button', { name: 'Link diagrams' }).click();
  const tray = page.locator('#boardDiagramTray');
  await expect(tray).toBeVisible();
  await tray.getByRole('button', { name: 'Link Tray', exact: true }).dragTo(page.locator('[data-card-id="AO-002"]'));
  await expect.poll(async () => parseDiagram(await hostSource(page, 'Tray.ledgerdraw')).tickets).toEqual(['AO-002']);
  await expect(page.locator('[data-linked-ticket="AO-002"]')).toHaveAccessibleName('Tray');
  expect(errors).toEqual([]);
});

test('a link preserves unsaved drawing edits and an outside conflict never overwrites either copy', async ({ page }) => {
  const errors = await board(page, [{ path: 'Launch.ledgerdraw', source: diagramSource('launch', 'Launch') }]);
  await page.locator('.view-tab[data-view="diagrams"]').click();
  await page.getByRole('button', { name: /^Launch(?: |$)/ }).click();
  await page.evaluate(() => window.ledgerboardHarness.holdDiagramSaves());
  await drawRectangle(page, [0, 0], [100, 60], 'Unsaved link edit');
  await page.getByRole('button', { name: 'Link to a ticket', exact: true }).click();
  await page.getByRole('checkbox', { name: 'AO-001: Confirm research themes' }).check();
  await page.evaluate(() => window.ledgerboardHarness.releaseDiagramSaves());
  await expect.poll(async () => parseDiagram(await hostSource(page, 'Launch.ledgerdraw')).tickets).toEqual(['AO-001']);
  expect(Object.values(parseDiagram(await hostSource(page, 'Launch.ledgerdraw')).pages.p1.objects).some((object) => object.text === 'Unsaved link edit')).toBe(true);
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.ledgerboardHarness.holdDiagramSaves());
  await drawRectangle(page, [140, 0], [240, 60], 'Still unsaved');
  const outside = parseDiagram(await hostSource(page, 'Launch.ledgerdraw'));
  outside.pages.p1.objects.a.text = 'Outside while editing';
  const external = writeDiagram(outside);
  await page.evaluate((source) => window.ledgerboardHarness.writeDiagramTreeExternally('Launch.ledgerdraw', source), external);
  await expect(page.locator('#studioBanners')).toContainText('changed outside LedgerBoard');
  await page.getByRole('button', { name: 'Link to tickets', exact: true }).click();
  await page.getByRole('checkbox', { name: 'AO-002: Define reporting signal' }).click();
  await expect(page.locator('#toastRegion')).toContainText('changed outside LedgerBoard');
  expect(await hostSource(page, 'Launch.ledgerdraw')).toBe(external);
  expect(await page.evaluate(() => Object.values(window.LedgerBoardStudio.store.getState().page.objects).some((object) => object.text === 'Still unsaved'))).toBe(true);
  await page.evaluate(() => window.ledgerboardHarness.releaseDiagramSaves());
  expect(errors).toEqual([]);
});

test('older diagrams upgrade to a linked copy and unavailable folders offer only a calm start', async ({ page }) => {
  const legacy = legacySource();
  const errors = await board(page, [{ path: 'Legacy.ledger.json', source: legacy }]);
  await page.locator('[data-card-id="AO-001"] h3').click();
  await page.getByRole('button', { name: 'Choose a diagram' }).click();
  await page.getByRole('button', { name: 'Link Checkout' }).click();
  await expect.poll(async () => parseDiagram(await hostSource(page, 'Legacy.ledgerdraw')).tickets).toEqual(['AO-002', 'AO-001']);
  expect(await hostSource(page, 'Legacy.ledger.json')).toBe(legacy);
  await page.evaluate(() => {
    window.ledgerboardHarness.setDiagramTreeAvailable(false);
    window.ledgerboardHarness.signalDiagramTreeChange();
  });
  await page.locator('.view-tab[data-view="board"]').click();
  await expect(page.locator('[data-linked-ticket]')).toHaveCount(0);
  await expect(page.locator('#boardLinkDiagramsButton')).toBeVisible();
  await page.locator('[data-card-id="AO-002"] h3').click();
  await expect(page.getByRole('button', { name: 'Draw a new one' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Choose a diagram' })).toBeHidden();
  await expect(page.getByRole('checkbox', { name: 'Show the picture on the card' })).toBeHidden();
  expect(errors).toEqual([]);
});

test('sample pictures and gallery stay inside the sample', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const errors = watchErrors(page);
  await page.goto('/?standalone#example');
  await expect(page.locator('#boardTitle')).toHaveText('Website launch');
  for (const [id, name] of [['AO-007', 'Launch flow'], ['AO-004', 'Hosting on Azure'], ['AO-008', 'Sign-up reporting']]) {
    const link = page.locator(`[data-linked-ticket="${id}"]`);
    await expect(link).toHaveAccessibleName(name);
    await expect(link.locator('svg[viewBox]')).toBeVisible();
  }
  await page.locator('#startDiagramsLink').click();
  await expect(page.locator('[data-testid="home-card"]')).toHaveCount(7);
  await page.locator('[data-testid="home-card-open"]').filter({ hasText: 'Hosting on Azure' }).click();
  await expect(page.locator('[data-testid="topbar-title"]')).toHaveText('Hosting on Azure');
  const back = page.getByRole('button', { name: 'Diagrams, back to all', exact: true });
  await expect(back).toHaveText('Diagrams');
  await back.click();
  await expect(page.locator('[data-testid="home-card"]')).toHaveCount(7);
  await page.locator('[data-testid="home-card-open"]').filter({ hasText: 'Hosting on Azure' }).click();
  await page.locator('#startBoardLink').click();
  await page.locator('[data-linked-ticket="AO-004"]').click();
  await page.getByRole('button', { name: 'AO-004, back to ticket' }).click();
  await expect(page.locator('#boardTitle')).toHaveText('Website launch');
  await expect(page.locator('[data-linked-ticket="AO-004"]')).toBeFocused();
  expect(errors).toEqual([]);
});

test('200 tickets render only nearby linked pictures', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const errors = watchErrors(page);
  await page.addInitScript(() => {
    window.ledgerboardStartupProfile = true;
    window.__diagramLongTasks = [];
    window.__diagramCardAnimations = 0;
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (...args) {
      if (this.matches('.kanban-card')) window.__diagramCardAnimations += 1;
      return animate.apply(this, args);
    };
    if (window.PerformanceObserver?.supportedEntryTypes.includes('longtask')) {
      new window.PerformanceObserver((list) => {
        for (const entry of list.getEntries()) window.__diagramLongTasks.push({ start: entry.startTime, duration: entry.duration });
      }).observe({ type: 'longtask', buffered: true });
    }
  });
  await page.goto('/?scenario=cold-start&cards=194');
  await expect(page.locator('#welcomePanel')).toBeHidden();
  const links = Array.from({ length: 50 }, (_, index) => {
    const ticket = `AO-${String(index + 1).padStart(3, '0')}`;
    return { path: `Diagram-${index}.ledgerdraw`, source: diagramSource(`d${index}`, `Diagram ${index}`, { tickets: [ticket] }) };
  });
  await page.evaluate((entries) => window.ledgerboardHarness.seedDiagramTree(entries), links);
  await expect(page.locator('[data-card-id]')).toHaveCount(200);
  await expect(page.locator('[data-linked-ticket]')).toHaveCount(50);
  expect(await page.evaluate(() => window.__diagramCardAnimations)).toBe(0);
  await expect(page.locator('[data-linked-ticket="AO-001"] .diagram-picture-art svg')).toBeVisible();
  const modules = await page.evaluate(() => performance.getEntriesByType('mark').map((entry) => entry.name)
    .filter((name) => name.startsWith('ledgerboard:diagram-thumbnails-')));
  expect(modules).toEqual(['model', 'packs', 'builtins', 'geometry', 'catalog', 'routing', 'render']
    .map((name) => `ledgerboard:diagram-thumbnails-${name}`));
  expect(await page.evaluate(() => typeof window.LedgerBoardDiagramGallery)).toBe('undefined');
  if (process.env.LEDGERBOARD_PROFILE) {
    console.log('Board picture long tasks:', await page.evaluate(() => {
      const board = performance.getEntriesByName('ledgerboard:board-rendered')[0]?.startTime ?? 0;
      return window.__diagramLongTasks.filter((entry) => entry.start >= board);
    }));
    console.log('Board picture marks:', await page.evaluate(() => performance.getEntriesByType('mark')
      .filter((entry) => entry.name.startsWith('ledgerboard:')).map((entry) => [entry.name, Math.round(entry.startTime)])));
  }
  const far = page.locator('[data-linked-ticket="AO-050"] .diagram-picture-art');
  await expect(far.locator('svg')).toHaveCount(0);
  await far.scrollIntoViewIfNeeded();
  await expect(far).toBeVisible();
  await expect(far.locator('svg')).toBeVisible();
  expect(errors).toEqual([]);
});

test('moving a ticket in a 200-ticket column batches geometry reads and animates only visible cards', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  if (process.env.LEDGERBOARD_PROFILE) {
    await page.addInitScript(() => {
      window.__moveLongTasks = [];
      if (window.PerformanceObserver?.supportedEntryTypes.includes('longtask')) {
        new window.PerformanceObserver((list) => {
          for (const entry of list.getEntries()) window.__moveLongTasks.push({ start: entry.startTime, duration: entry.duration });
        }).observe({ type: 'longtask', buffered: true });
      }
    });
  }
  await page.goto('/?scenario=cold-start&cards=194');
  await expect(page.locator('[data-card-id]')).toHaveCount(200);
  await page.locator('[data-card-id="AO-001"]').focus();
  await page.evaluate(() => {
    window.__visibleCards = () => [...document.querySelectorAll('.kanban-card[data-card-id]')].filter((card) => {
      const rect = card.getBoundingClientRect();
      const list = card.closest('.card-list').getBoundingClientRect();
      return rect.bottom > Math.max(0, list.top) && rect.top < Math.min(window.innerHeight, list.bottom)
        && rect.right > Math.max(0, list.left) && rect.left < Math.min(window.innerWidth, list.right);
    }).map((card) => card.dataset.cardId);
    window.__oldVisible = window.__visibleCards();
    window.__cardGeometry = [];
    window.__trackGeometry = true;
    const rect = Element.prototype.getBoundingClientRect;
    const animate = Element.prototype.animate;
    Element.prototype.getBoundingClientRect = function () {
      if (window.__trackGeometry && this.matches('.kanban-card')) window.__cardGeometry.push('read');
      return rect.call(this);
    };
    Element.prototype.animate = function (...args) {
      if (window.__trackGeometry && this.matches('.kanban-card')) window.__cardGeometry.push(`animate:${this.dataset.cardId}`);
      return animate.apply(this, args);
    };
  });
  await page.evaluate(() => performance.mark('ledgerboard:profile-move-start'));
  await page.keyboard.press('Alt+ArrowRight');
  await page.evaluate(() => performance.mark('ledgerboard:profile-move-end'));
  const geometry = await page.evaluate(() => window.__cardGeometry);
  await expect(page.locator('.kanban-column[data-column="next"] [data-card-id="AO-001"]')).toBeVisible();
  const first = geometry.findIndex((entry) => entry.startsWith('animate:'));
  expect(first).toBeGreaterThan(0);
  expect(geometry.slice(first).filter((entry) => entry === 'read')).toEqual([]);
  const animated = geometry.filter((entry) => entry.startsWith('animate:')).map((entry) => entry.slice(8));
  expect(animated.length).toBeLessThanOrEqual(15);
  const visible = await page.evaluate(async () => {
    window.__trackGeometry = false;
    await Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => {})));
    return [...new Set([...window.__oldVisible, ...window.__visibleCards()])];
  });
  expect(animated.filter((id) => !visible.includes(id))).toEqual([]);
  expect(animated).not.toContain('AO-150');
  if (process.env.LEDGERBOARD_PROFILE) {
    console.log('Board move long tasks:', await page.evaluate(() => {
      const start = performance.getEntriesByName('ledgerboard:profile-move-start')[0].startTime;
      const end = performance.getEntriesByName('ledgerboard:profile-move-end')[0].startTime;
      return window.__moveLongTasks.filter((entry) => entry.start >= start && entry.start < end);
    }));
  }
});

test('ticket diagram controls match the reference sizes and expose the plus and search icons', async ({ page }) => {
  await board(page, [{ path: 'Launch.ledgerdraw', source: diagramSource('launch', 'Launch', { tickets: ['AO-001'] }) }]);
  await page.locator('[data-card-id="AO-001"] h3').click();
  const art = page.locator('.card-diagram-picture .diagram-picture-art');
  await expect(art).toBeVisible();
  const picture = await art.boundingBox();
  expect(picture.width / picture.height).toBeCloseTo(2.04, 2);
  const backgrounds = await page.evaluate(() => [
    getComputedStyle(document.querySelector('.card-linked-preview')).backgroundImage,
    getComputedStyle(document.querySelector('.card-diagram-picture')).backgroundImage,
  ]);
  expect(backgrounds[1]).toContain('radial-gradient');
  expect(backgrounds[1]).toBe(backgrounds[0]);
  await page.locator('.card-diagram-picture').hover();
  await expect(page.locator('.card-diagram-picture')).toHaveCSS('background-image', backgrounds[0]);
  await expect(page.locator('#cardDiagramChoose')).toHaveCSS('font-size', '14px');
  await expect(page.locator('#cardDiagramChoose svg')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Remove the link' })).toHaveCSS('font-size', '14px');
  await expect(page.locator('#cardDiagramPictureLabel')).toHaveCSS('font-size', '16px');
  await page.getByRole('button', { name: 'Add another' }).click();
  await expect(page.locator('.card-diagram-picker-tools label svg')).toBeVisible();
  await expect(page.locator('#cardDiagramSearch')).toHaveCSS('font-size', '16px');
  await page.locator('#cardPanelClose').click();
  await page.getByRole('button', { name: 'Link diagrams' }).click();
  await expect(page.locator('#boardDiagramTray > p')).toHaveCSS('font-size', '14.5px');
});

test('the phone tray stays above notices and the columns reach it', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/pwa/#example');
  await expect(page.locator('#boardTitle')).toHaveText('Website launch');
  const notice = page.locator('#ledgerboardPreviewNotice');
  await expect(notice).toBeVisible();
  const toggle = page.getByRole('button', { name: 'Link diagrams', exact: true });
  await toggle.click();
  const tray = page.locator('#boardDiagramTray');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(tray).toBeVisible();
  const [trayBox, noticeBox, columnBox, tabsBox] = await Promise.all([
    tray.boundingBox(), notice.boundingBox(), page.locator('.kanban-column[data-column="inbox"]').boundingBox(),
    page.locator('#mobileColumnTabs').boundingBox(),
  ]);
  expect(trayBox.y + trayBox.height).toBeLessThan(noticeBox.y);
  expect(Math.abs(columnBox.y + columnBox.height - trayBox.y)).toBeLessThanOrEqual(2);
  expect(tabsBox.y + tabsBox.height).toBeLessThanOrEqual(trayBox.y);
  await tray.getByRole('button', { name: 'Link Sign-up flow', exact: true }).click();
  await tray.getByRole('combobox', { name: 'Choose a ticket for Sign-up flow' }).selectOption('AO-012');
  const undo = page.getByRole('button', { name: 'Undo' });
  await expect(undo).toBeVisible();
  const toastBox = await undo.locator('..').boundingBox();
  expect(toastBox.y + toastBox.height).toBeLessThan(trayBox.y);
  await undo.click();
});

test('the first phone press opens Link diagrams with a wide fallback font, then font readiness remeasures people', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    const style = document.createElement('style');
    style.textContent = '#boardLinkDiagramsButton { font-family: monospace !important; font-size: 18px !important; }';
    document.addEventListener('DOMContentLoaded', () => document.head.append(style), { once: true });
    const measure = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = function () {
      const rect = measure.call(this);
      if (this.id === 'boardToolGroup') {
        if (window.__ledgerboardWatchReads) window.__ledgerboardMemberReads++;
        if (!window.__ledgerboardFontsReady) return new window.DOMRect(rect.x, rect.y, rect.width - 60, rect.height);
      }
      return rect;
    };
    const ready = new Promise((resolve) => { window.__ledgerboardReleaseFonts = resolve; });
    Object.defineProperty(document, 'fonts', { configurable: true, value: {
      load: () => Promise.resolve([]), ready,
    } });
  });
  await page.goto('/pwa/#example');
  await expect(page.locator('#boardTitle')).toHaveText('Website launch');
  const toggle = page.getByRole('button', { name: 'Link diagrams', exact: true });
  await expect(toggle).toBeVisible();
  const before = await page.locator('#boardMembers .board-person-overflow').textContent();
  await page.evaluate(() => { window.__ledgerboardWatchReads = true; window.__ledgerboardMemberReads = 0; });
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('#boardDiagramTray')).toBeVisible();
  expect(await page.evaluate(() => window.__ledgerboardMemberReads)).toBe(0);
  await page.evaluate(() => { window.__ledgerboardFontsReady = true; window.__ledgerboardReleaseFonts(); });
  await expect.poll(() => page.locator('#boardMembers .board-person-overflow').textContent()).not.toBe(before);
});

test('the browser and Studio Back return to the same real ticket and focus its card', async ({ page }) => {
  const errors = watchErrors(page);
  await installDiagramFolder(page);
  await page.goto('/?standalone');
  const bundle = createBundle(model);
  await page.evaluate(async (files) => {
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('workspace', { create: true });
    for (const [name, source] of Object.entries(files)) {
      const file = await folder.getFileHandle(name, { create: true });
      const writable = await file.createWritable();
      await writable.write(source);
      await writable.close();
    }
  }, { 'BOARD.md': bundle.boardSource, 'KANBAN-CONFIG.md': bundle.configSource, 'KANBAN-HISTORY.md': bundle.historySource });
  await seedDiagramFolder(page, [{ path: 'Launch.ledgerdraw', source: diagramSource('launch', 'Launch', { tickets: ['AO-001'] }) }]);
  await page.locator('#landingOpenMenuButton').click();
  await page.locator('#projectPlaceComputer').click();
  const card = page.locator('[data-card-id="AO-001"]');
  const link = page.locator('[data-linked-ticket="AO-001"]');
  await expect(link).toBeVisible();
  await link.click();
  await expect(page.locator('[data-testid="topbar-title"]')).toHaveText('Launch');
  await page.goBack();
  await expect(page.locator('#boardView')).toBeVisible();
  await expect(card).toBeFocused();
  await link.click();
  await page.getByRole('button', { name: 'AO-001, back to ticket' }).click();
  await expect(page.locator('#boardView')).toBeVisible();
  await expect(card).toBeFocused();
  expect(errors).toEqual([]);
});

for (const width of [1280, 390]) {
  for (const colorScheme of ['light', 'dark']) {
    test(`PWA notices never cover Undo at ${width}px in ${colorScheme}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme });
      await page.goto('/pwa/#example');
      await page.locator('[data-card-id="AO-007"] h3').click();
      await page.getByRole('button', { name: 'Remove the link' }).click();
      const undo = page.getByRole('button', { name: 'Undo' });
      const notice = page.locator('#ledgerboardPreviewNotice');
      await expect(undo).toBeVisible();
      await expect(notice).toBeVisible();
      const [toastBox, noticeBox] = await Promise.all([undo.locator('..').boundingBox(), notice.boundingBox()]);
      if (width <= 900) expect(toastBox.y + toastBox.height).toBeLessThan(noticeBox.y);
      else expect(toastBox.x).toBeGreaterThan(noticeBox.x + noticeBox.width);
      await undo.click();
      await expect(page.getByRole('button', { name: 'Remove the link' })).toBeVisible();
    });
  }
}

test('the tray is a violet bottom strip on a phone and the picker names its pictures', async ({ page }) => {
  const errors = await board(page, [
    { path: 'Launch.ledgerdraw', source: diagramSource('launch', 'Launch', { tickets: ['AO-007'] }) },
    { path: 'Other.ledgerdraw', source: diagramSource('other', 'Other') },
  ]);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Link diagrams' }).click();
  const tray = page.locator('#boardDiagramTray');
  await expect(tray.getByRole('heading', { name: 'Diagrams' })).toBeVisible();
  await expect(tray.getByText('Drag one onto a ticket.')).toBeVisible();
  await expect(tray.getByText('On AO-007')).toBeVisible();
  await expect(tray.getByRole('button', { name: 'Link Launch to tickets' })).toBeVisible();
  const geometry = await tray.evaluate((tray) => ({
    tray: tray.getBoundingClientRect().toJSON(),
    list: tray.querySelector('#boardDiagramTrayList').getBoundingClientRect().toJSON(),
    flow: getComputedStyle(tray.querySelector('#boardDiagramTrayList')).gridAutoFlow,
    viewport: window.innerHeight,
  }));
  expect(geometry.tray.bottom).toBe(geometry.viewport);
  expect(geometry.tray.height).toBeLessThan(geometry.viewport / 2);
  expect(geometry.flow).toBe('column');
  await tray.getByRole('button', { name: 'Link Other', exact: true }).focus();
  await page.keyboard.press('Enter');
  await tray.getByRole('combobox', { name: 'Choose a ticket for Other' }).selectOption('AO-001');
  await expect.poll(async () => parseDiagram(await hostSource(page, 'Other.ledgerdraw')).tickets).toEqual(['AO-001']);
  await tray.getByRole('button', { name: 'Close diagram tray' }).click();
  await page.locator('[data-card-id="AO-002"] h3').click();
  await page.getByRole('button', { name: 'Choose a diagram' }).click();
  await expect(page.getByRole('button', { name: 'Draw a new one' })).toBeHidden();
  await expect(page.getByRole('button', { name: 'Choose a diagram' })).toBeHidden();
  const choice = page.getByRole('button', { name: 'Link Launch' });
  const art = await choice.locator('.diagram-picture-art').boundingBox();
  const name = await choice.locator('.card-diagram-choice-name').boundingBox();
  expect(name.y).toBeGreaterThanOrEqual(art.y + art.height);
  await expect(choice).toContainText('Launch');
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('button', { name: 'Choose a diagram' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('unreadable pictures stay calm and unreadably small labels are not drawn', async ({ page }) => {
  const large = parseDiagram(diagramSource('large', 'Large', { tickets: ['AO-001'] }));
  large.pages.p1.objects.a.box = [0, 0, 4000, 2000];
  const errors = await board(page, [
    { path: 'Large.ledgerdraw', source: writeDiagram(large) },
    { path: 'Broken.ledgerdraw', source: 'not a diagram' },
  ]);
  const picture = page.locator('[data-linked-ticket="AO-001"] svg[viewBox]');
  await expect(picture).toBeVisible();
  await expect(picture.locator('text')).toHaveCount(0);
  await expect(picture.locator('[data-label-halo]')).toHaveCount(0);
  await expect(picture).toHaveAttribute('viewBox', / 4200 2200$/);
  await page.locator('[data-card-id="AO-002"] h3').click();
  await page.getByRole('button', { name: 'Choose a diagram' }).click();
  await expect(page.getByRole('button', { name: 'Link Broken' })).toBeVisible();
  const broken = page.getByRole('button', { name: 'Link Broken' }).locator('svg[viewBox]');
  await expect(broken).toHaveAccessibleName('Broken: diagram preview unavailable');
  await expect(page.locator('#toastRegion')).toBeHidden();
  expect(errors).toEqual([]);
});
