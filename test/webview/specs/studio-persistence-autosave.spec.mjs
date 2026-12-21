import { expect, test } from '@playwright/test';

import { writeDiagram } from '../../../src/webview/diagram-codec.mjs';
import {
  announcer, banner, checkoutSource, chooseFromMenu, clickObject, dragWorld, drawRectangle, editor, nudgeDown, objectPoint,
  openSeeded, openStudio, parse, posted, saveStatus, selection, showOnCanvas, studioState, textInput, treeSource, typeText,
  writeExternally, writeSilently,
} from './studio-persistence-helpers.mjs';
import { holdOrdinaryAutosave, openBoard, openCardDialog } from './helpers.mjs';

const PATH = 'Checkout.ledgerdraw';

function moved(y) {
  return checkoutSource((document) => {
    document.pages.p1.objects.b.box = [260, y, 140, 60];
    return document;
  });
}

function relabelled(text) {
  return checkoutSource((document) => {
    document.pages.p1.objects.a.text = text;
    return document;
  });
}

function heldSaves(page) {
  return page.evaluate(() => window.ledgerboardHarness.heldDiagramSaveCount());
}

function saveChip(page) {
  return page.getByTestId('topbar-save');
}

async function chooseInBanner(page, id, label) {
  await banner(page, id).getByRole('button', { name: label, exact: true }).click();
}

/** Holds the mouse button down on object `id` and drags it by `[dx, dy]` without releasing. */
async function holdDrag(page, id, [dx, dy]) {
  const box = await page.evaluate((target) => window.LedgerBoardStudio.store.getState().page.objects[target].box, id);
  await objectPoint(page, id);
  const centre = [box[0] + box[2] / 2, box[1] + box[3] / 2];
  await dragWorld(page, centre, [centre[0] + dx, centre[1] + dy], { release: false });
  await expect(page.locator('#studioCanvasHost')).toHaveAttribute('data-gesture', /.+/);
}

test.describe('Studio autosave', () => {
  test.beforeEach(async ({ page }) => {
    await openStudio(page);
  });

  test('saves a committed edit after a short pause and shows each save state', async ({ page }) => {
    await openSeeded(page, PATH, checkoutSource());
    await expect(saveChip(page)).toHaveText('Saved');
    await clickObject(page, 'b');
    await page.evaluate(() => {
      window.__saveLog = [];
      window.LedgerBoardStudio.store.subscribe(
        (state) => window.__saveLog.push({ status: state.save.status, at: performance.now() }), ['save']);
    });
    await page.keyboard.press('Shift+ArrowDown');
    await expect.poll(() => saveStatus(page)).toBe('saved');
    await expect(saveChip(page)).toHaveText('Saved');
    const log = await page.evaluate(() => window.__saveLog);
    expect(log.map((entry) => entry.status)).toEqual(['dirty', 'saving', 'saved']);
    const waited = log[1].at - log[0].at;
    // The write waits for a 300 ms pause in editing, then starts without further delay.
    expect(waited).toBeGreaterThanOrEqual(250);
    expect(waited).toBeLessThan(1000);
    expect(await treeSource(page, PATH)).toBe(moved(10));
    expect((await studioState(page)).save.message).toMatch(/saved/i);
    expect(await editor(page, 'hasUnsavedWork')).toBe(false);
  });

  test('writes a burst of edits once, and flushes at once when the window loses focus', async ({ page }) => {
    await openSeeded(page, PATH, checkoutSource());
    await nudgeDown(page, 'b', 30);
    await expect.poll(() => saveStatus(page)).toBe('saved');
    expect(await posted(page, 'diagramSave')).toHaveLength(1);
    expect(await treeSource(page, PATH)).toBe(moved(30));

    // The edit and the blur run in one task so the 300 ms timer cannot fire first; only the blur can write.
    const writesBeforeBlur = await page.evaluate(() => {
      window.LedgerBoardStudio.store.move(0, 10, ['b']);
      window.dispatchEvent(new Event('blur'));
      return window.ledgerboardHarness.posted.filter((message) => message.type === 'diagramSave').length;
    });
    expect(writesBeforeBlur).toBe(2);
    await expect.poll(() => treeSource(page, PATH)).toBe(moved(40));
  });

  test('serialises writes and advances only the generation the file confirmed', async ({ page }) => {
    await openSeeded(page, PATH, checkoutSource());
    await page.evaluate(() => window.ledgerboardHarness.holdDiagramSaves());
    await nudgeDown(page, 'b', 10);
    await expect.poll(() => heldSaves(page)).toBe(1);
    await page.keyboard.press('Shift+ArrowDown');
    await expect.poll(async () => (await studioState(page)).objects.b.box).toEqual([260, 20, 140, 60]);
    await page.waitForTimeout(400);
    expect(await heldSaves(page)).toBe(1);
    expect(await saveStatus(page)).toBe('saving');
    await expect(saveChip(page)).toHaveText('Saving…');
    await page.evaluate(() => window.ledgerboardHarness.releaseDiagramSaves());
    await expect.poll(() => treeSource(page, PATH)).toBe(moved(20));
    await expect.poll(() => saveStatus(page)).toBe('saved');
    const writes = await posted(page, 'diagramSave');
    expect(writes).toHaveLength(2);
    expect(writes[0].source).toBe(moved(10));
    expect(writes[1].expectedSource).toBe(moved(10));
  });

  test('keeps the queued draft when the file changes before the write lands', async ({ page }) => {
    await openSeeded(page, PATH, checkoutSource());
    await page.evaluate(() => window.ledgerboardHarness.holdDiagramSaves());
    await nudgeDown(page, 'b', 20);
    await expect.poll(() => heldSaves(page)).toBe(1);
    const external = relabelled('Disk edit');
    await page.evaluate(({ name, source }) => {
      window.ledgerboardHarness.writeDiagramExternally(name, source);
      window.ledgerboardHarness.signalDiagramChange(name);
      window.ledgerboardHarness.releaseDiagramSaves();
    }, { name: PATH, source: external });
    await expect(banner(page, 'recovery')).toContainText('Nothing was overwritten');
    await expect.poll(() => saveStatus(page)).toBe('attention');
    await expect(saveChip(page)).toHaveText('Needs attention');
    const state = await studioState(page);
    expect(state.objects.b.box).toEqual([260, 20, 140, 60]);
    expect(state.objects.a.text).toBe('Checkout');
    expect(await treeSource(page, PATH)).toBe(external);
    expect(await editor(page, 'hasUnsavedWork')).toBe(true);
  });

  test('refuses a stale write, compares with the file and reloads only after confirmation', async ({ page }) => {
    await openSeeded(page, PATH, checkoutSource());
    const external = checkoutSource((document) => {
      document.pages.p1.objects.b.text = 'Mail service';
      return document;
    });
    await writeSilently(page, PATH, external);
    await nudgeDown(page, 'b', 20);
    await expect(banner(page, 'recovery')).toContainText('changed outside LedgerBoard. Nothing was overwritten.');
    await expect.poll(() => saveStatus(page)).toBe('attention');
    expect(await treeSource(page, PATH)).toBe(external);
    expect((await studioState(page)).externalChange).toMatchObject({ code: 'stale' });

    // Further edits stay in the draft; nothing is written while the file needs attention.
    await nudgeDown(page, 'b', 20);
    await page.waitForTimeout(400);
    expect(await posted(page, 'diagramSave')).toHaveLength(1);

    await chooseInBanner(page, 'recovery', 'Compare');
    const compare = page.getByRole('dialog', { name: `Compare ${PATH} with the file on disk` });
    await expect(compare.getByTestId('diagram-compare')).toContainText('"Mail" → "Mail service"');
    await expect(compare.getByTestId('diagram-compare')).toContainText('[260,40,140,60] → [260,0,140,60]');
    await compare.getByRole('button', { name: 'Close' }).click();
    await expect(compare).toBeHidden();

    await chooseInBanner(page, 'recovery', 'Reload from disk');
    const confirm = page.getByRole('dialog', { name: 'Reload from disk?' });
    await confirm.getByRole('button', { name: 'Keep my changes' }).click();
    expect((await studioState(page)).objects.b.box).toEqual([260, 40, 140, 60]);

    await chooseInBanner(page, 'recovery', 'Reload from disk');
    await confirm.getByRole('button', { name: 'Discard and reload' }).click();
    await expect.poll(async () => (await studioState(page)).objects.b.text).toBe('Mail service');
    await expect(banner(page, 'recovery')).toHaveCount(0);
    await expect.poll(() => saveStatus(page)).toBe('saved');
    await expect(announcer(page)).toContainText(`Reloaded ${PATH} from disk.`);
    expect(await treeSource(page, PATH)).toBe(external);
  });

  test('saves a copy of a draft the file refused, then keeps saving to the copy', async ({ page }) => {
    await openSeeded(page, PATH, checkoutSource());
    await writeSilently(page, PATH, relabelled('Disk edit'));
    await nudgeDown(page, 'b', 20);
    await expect(banner(page, 'recovery')).toBeVisible();
    await chooseInBanner(page, 'recovery', 'Save a copy');
    await expect(banner(page, 'recovery')).toHaveCount(0);
    await expect.poll(() => saveStatus(page)).toBe('saved');
    const [copy] = await posted(page, 'diagramSaveAs');
    expect(copy).toMatchObject({ suggestedName: PATH, source: moved(20) });
    await expect(announcer(page)).toContainText('Saved a copy as');
    expect((await studioState(page)).file).toMatchObject({ path: null, gallery: false });
  });

  test('tries a failed write again once the file is unchanged', async ({ page }) => {
    await openSeeded(page, PATH, checkoutSource());
    await page.evaluate(() => window.ledgerboardHarness.queueDiagramFailure('diagramSave', { message: 'The disk is full.' }));
    await nudgeDown(page, 'b', 20);
    await expect(banner(page, 'recovery')).toContainText('The disk is full.');
    await expect.poll(() => saveStatus(page)).toBe('attention');
    await chooseInBanner(page, 'recovery', 'Try again');
    await expect.poll(() => treeSource(page, PATH)).toBe(moved(20));
    await expect(banner(page, 'recovery')).toHaveCount(0);
    await expect.poll(() => saveStatus(page)).toBe('saved');
  });

  test('reloads a clean external edit with the selection, but pauses on one during a drag', async ({ page }) => {
    await openSeeded(page, PATH, checkoutSource());
    await clickObject(page, 'a');
    await writeExternally(page, PATH, relabelled('Paid'));
    await expect.poll(async () => (await studioState(page)).objects.a.text).toBe('Paid');
    expect(await selection(page)).toEqual(['a']);
    await expect(announcer(page)).toContainText(`Reloaded ${PATH} after an external change.`);
    expect(await posted(page, 'diagramSave')).toHaveLength(0);

    await holdDrag(page, 'a', [0, 80]);
    await writeExternally(page, PATH, relabelled('Changed on disk'));
    await expect(banner(page, 'recovery')).toContainText(`${PATH} changed outside LedgerBoard. Your draft was kept.`);
    // Esc cancels the drag, so releasing the button changes nothing.
    await page.keyboard.press('Escape');
    await page.mouse.up();
    const kept = await studioState(page);
    expect(kept.objects.a).toMatchObject({ text: 'Paid', box: [0, 0, 140, 60] });
    await expect.poll(() => saveStatus(page)).toBe('attention');

    await chooseInBanner(page, 'recovery', 'Compare');
    const compare = page.getByRole('dialog', { name: `Compare ${PATH} with the file on disk` });
    await expect(compare.getByTestId('diagram-compare')).toContainText('"Paid" → "Changed on disk"');
    await compare.getByRole('button', { name: 'Reload from disk' }).click();
    await page.getByRole('dialog', { name: 'Reload from disk?' }).getByRole('button', { name: 'Discard and reload' }).click();
    await expect.poll(async () => (await studioState(page)).objects.a.text).toBe('Changed on disk');
    expect(await selection(page)).toEqual(['a']);
    await expect(banner(page, 'recovery')).toHaveCount(0);
  });

  test('autosaves page and layer edits, then reloads without losing the active page, layer or unsubmitted text', async ({ page }) => {
    await openSeeded(page, PATH, checkoutSource());
    const activeTab = page.getByRole('tablist', { name: 'Pages' }).getByRole('tab', { selected: true });
    await page.getByRole('button', { name: 'Add page' }).click();
    await expect.poll(async () => (await studioState(page)).pageId).not.toBe('p1');
    const { pageId } = await studioState(page);
    const pageName = await page.evaluate(() => window.LedgerBoardStudio.store.getState().page.name);
    await expect(activeTab).toHaveText(pageName);

    await page.getByRole('tab', { name: 'Layers' }).click();
    await page.getByRole('button', { name: 'Add layer' }).click();
    const rename = page.getByRole('textbox', { name: /^Rename layer / });
    await rename.fill('Active services');
    await rename.press('Enter');
    const layerRow = (name, count) => page.getByRole('list', { name: `Layers on ${name}, top first` })
      .getByRole('button', { name: `Active services, ${count}, active` });
    await expect(layerRow(pageName, '0 objects')).toBeVisible();

    // A shape drawn now goes on the new layer of the new page.
    await showOnCanvas(page);
    const shape = await drawRectangle(page, [0, 0], [120, 60], 'Service');
    await expect(layerRow(pageName, '1 object')).toBeVisible();
    await expect.poll(async () => parse(await treeSource(page, PATH)).pages[pageId]?.objects[shape]?.text).toBe('Service');
    await expect.poll(() => saveStatus(page)).toBe('saved');
    await expect(saveChip(page)).toHaveText('Saved');
    const saved = parse(await treeSource(page, PATH));
    expect(saved.pageOrder).toEqual(['p1', pageId]);
    expect(await treeSource(page, PATH)).toContain('Active services');

    // A clean change on disk reloads in place: the same page, active layer and selection.
    saved.pages[pageId].name = 'Service map on disk';
    await writeExternally(page, PATH, writeDiagram(saved));
    await expect(activeTab).toHaveText('Service map on disk');
    await expect(layerRow('Service map on disk', '1 object')).toBeVisible();
    expect(await selection(page)).toEqual([shape]);

    // Text being typed holds the next reload until the person decides.
    await typeText(page, shape, 'Not submitted', { commit: false });
    saved.pages[pageId].name = 'Another disk edit';
    await writeExternally(page, PATH, writeDiagram(saved));
    await expect(banner(page, 'recovery')).toContainText('Your draft was kept.');
    await expect(activeTab).toHaveText('Service map on disk');
    await expect(textInput(page)).toHaveValue('Not submitted');

    await chooseInBanner(page, 'recovery', 'Reload from disk');
    await page.getByRole('dialog', { name: 'Reload from disk?' }).getByRole('button', { name: 'Discard and reload' }).click();
    await expect(activeTab).toHaveText('Another disk edit');
    await expect(textInput(page)).toBeHidden();
    expect((await studioState(page)).objects[shape].text).toBe('Service');
    await expect(layerRow('Another disk edit', '1 object')).toBeVisible();
    await expect(banner(page, 'recovery')).toHaveCount(0);
    await expect.poll(() => saveStatus(page)).toBe('saved');

    // When the open page is deleted on disk, the first page opens with nothing selected.
    delete saved.pages[pageId];
    saved.pageOrder = ['p1'];
    await writeExternally(page, PATH, writeDiagram(saved));
    await expect(activeTab).toHaveText('Overview');
    expect((await studioState(page)).pageId).toBe('p1');
    expect(await selection(page)).toEqual([]);
  });
});

test.describe('Studio unsaved-work guards', () => {
  test('blocks reloads and updates while a draft is unsaved, and clears once a copy is saved', async ({ page }) => {
    await openStudio(page);
    const unloadBlocked = () => page.evaluate(() => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    });
    expect(await unloadBlocked()).toBe(false);
    // VS Code always has a diagrams folder here, so a draft has no button of its own.
    expect(await editor(page, 'createNew', { draft: true })).toMatchObject({ ok: true });
    expect(await saveStatus(page)).toBe('draft');
    await expect(saveChip(page)).toHaveText('Draft — not saved yet');
    await showOnCanvas(page);
    await drawRectangle(page, [0, 0], [120, 60], 'Unsaved');
    expect(await unloadBlocked()).toBe(true);
    expect(await page.evaluate(() => window.LedgerBoardSession.updateSafety())).toMatchObject({ status: 'diagram' });
    expect(await page.evaluate(() => window.LedgerBoardSession.saveBeforeUpdate())).toMatchObject({ ok: false, status: 'diagram' });
    expect(await editor(page, 'flush')).toEqual({ ok: false, reason: 'draft' });

    await chooseFromMenu(page, 'topbar-more', 'Save a copy as…');
    await expect.poll(() => saveStatus(page)).toBe('saved');
    await expect(saveChip(page)).toHaveText('Saved');
    expect((await posted(page, 'diagramSaveAs'))[0]).toMatchObject({ suggestedName: 'Untitled diagram.ledgerdraw' });
    expect(await unloadBlocked()).toBe(false);
    expect(await page.evaluate(() => window.LedgerBoardSession.updateSafety())).toMatchObject({ status: 'clean' });
  });

  test('reports an open drag as editing and a file needing attention as unsaved', async ({ page }) => {
    await openStudio(page);
    await openSeeded(page, PATH, checkoutSource());
    await holdDrag(page, 'b', [0, 60]);
    expect(await editor(page, 'updateSafety')).toMatchObject({ status: 'editing' });
    expect(await editor(page, 'hasOpenGesture')).toBe(true);
    expect(await editor(page, 'confirmDiscard')).toBe(false);
    await page.keyboard.press('Escape');
    await page.mouse.up();
    expect(await editor(page, 'updateSafety')).toEqual({ status: 'clean', message: '' });

    await writeSilently(page, PATH, relabelled('Disk edit'));
    await nudgeDown(page, 'b', 20);
    await expect.poll(() => saveStatus(page)).toBe('attention');
    expect(await editor(page, 'updateSafety')).toMatchObject({ status: 'diagram', message: expect.stringContaining('needs recovery') });
    expect(await editor(page, 'flush')).toEqual({ ok: false, reason: 'attention' });
  });

  test('switches between Board and Diagrams without reloading or losing either draft', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openBoard(page);
    await holdOrdinaryAutosave(page);
    await page.evaluate(() => {
      window.__sameDocument = true;
    });
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardTitle').fill('Unsaved board title');
    await page.locator('#submitCardButton').click();
    await expect(page.locator('#unsavedIndicator')).toBeVisible();

    await page.locator('.view-tab[data-view="diagrams"]').click();
    await expect(page.locator('#boardView')).toBeHidden();
    expect(await editor(page, 'createNew', { draft: true })).toMatchObject({ ok: true });
    await showOnCanvas(page);
    await drawRectangle(page, [0, 0], [120, 60], 'Kept across views');

    await page.locator('.view-tab[data-view="board"]').click();
    await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Unsaved board title');
    await page.locator('.view-tab[data-view="diagrams"]').click();
    await expect(page.locator('#diagramsView')).toBeVisible();
    const objects = Object.values((await studioState(page)).objects);
    expect(objects.map((object) => object.text)).toEqual(['Kept across views']);
    await expect(page.locator('#studioScene')).toContainText(/Kept across\s*views/);
    expect(await page.evaluate(() => window.__sameDocument)).toBe(true);
    const types = await page.evaluate(() => window.ledgerboardHarness.posted.map((message) => message.type));
    expect(types.filter((type) => ['stageSave', 'confirmSave', 'normalize', 'repair'].includes(type))).toEqual([]);
  });
});
