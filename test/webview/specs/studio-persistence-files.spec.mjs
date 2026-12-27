import { expect, test } from '@playwright/test';

import { blankFromDialog, homeBlank } from './studio-chrome-fixture.mjs';
import {
  announcements, announcer, banner, checkoutSource, chooseFromMenu, clickObject, drawRectangle, editor, exports, legacySource, nudgeDown,
  openFromTree, openSeeded, openStudio, parse, posted, recordAnnouncements, refreshTree, saveStatus, seed, showFolders, showOnCanvas, STUDIO_VIEWPORT,
  studioState, treeItem, treePaths, treeSource,
} from './studio-persistence-helpers.mjs';

function recordEvents(page) {
  return page.evaluate(() => {
    window.__studioEvents = [];
    for (const name of ['rename-focus', 'tree-changed']) {
      window.LedgerBoardStudio.store.on(name, (payload) => window.__studioEvents.push({ name, payload }));
    }
  });
}

function recordedEvents(page) {
  return page.evaluate(() => window.__studioEvents);
}

function titleOf(source) {
  return parse(source).title;
}

function titleInput(page) {
  return page.getByTestId('topbar-title-input');
}

function home(page) {
  return page.locator('#studioHome');
}

function treeRename(page) {
  return page.locator('#studioTreePanel [data-testid="tree-rename-input"]');
}

function confirmDialog(page) {
  return page.locator('dialog.studio-dialog[open]');
}

test.describe('Studio files', () => {
  test.beforeEach(async ({ page }) => {
    await openStudio(page);
  });

  test('creates named diagrams with unique file names and asks for a name for the new one', async ({ page }) => {
    await recordEvents(page);
    await page.locator('#studioTreePanel [data-testid="tree-new-diagram"]').click();
    await blankFromDialog(page);
    await expect(titleInput(page)).toBeFocused();
    await expect(titleInput(page)).toHaveValue('Untitled diagram');
    await titleInput(page).press('Escape');
    expect(await studioState(page)).toMatchObject({ open: true, title: 'Untitled diagram', version: 2, file: { path: 'Untitled diagram.ledgerdraw', gallery: true } });
    expect(await saveStatus(page)).toBe('saved');
    await expect(page.getByTestId('topbar-save')).toHaveText('Saved');
    expect(titleOf(await treeSource(page, 'Untitled diagram.ledgerdraw'))).toBe('Untitled diagram');
    await expect(announcer(page)).toContainText('Created Untitled diagram.');
    const { fileId } = (await studioState(page)).file;
    expect(await recordedEvents(page)).toEqual([
      { name: 'tree-changed', payload: { path: 'Untitled diagram.ledgerdraw' } },
      { name: 'rename-focus', payload: { path: 'Untitled diagram.ledgerdraw', fileId } },
    ]);

    // The host picks a free name; the stored title follows the name it chose.
    await chooseFromMenu(page, 'topbar-more', 'New diagram');
    await blankFromDialog(page);
    await expect(titleInput(page)).toBeFocused();
    const stem = await titleInput(page).inputValue();
    expect(stem).not.toBe('Untitled diagram');
    await titleInput(page).press('Escape');
    const second = (await studioState(page)).file;
    expect(second.path).toBe(`${stem}.ledgerdraw`);
    expect((await studioState(page)).title).toBe(stem);
    await expect.poll(async () => titleOf(await treeSource(page, second.path))).toBe(stem);
    await expect.poll(() => saveStatus(page)).toBe('saved');
    await showFolders(page);
    await expect(treeItem(page, stem)).toHaveAttribute('aria-current', 'page');

    // Options without a control of their own: a folder, a name, a linked ticket and a template.
    const linked = await editor(page, 'createNew', { folder: 'Flows', name: '  Checkout flow ', ticket: 'AO-001', template: 'launch-flow' });
    expect(linked.file.path).toBe('Flows/Checkout flow.ledgerdraw');
    const created = parse(await treeSource(page, 'Flows/Checkout flow.ledgerdraw'));
    expect(created).toMatchObject({ title: 'Checkout flow', tickets: ['AO-001'] });
    expect(Object.keys(created.pages[created.pageOrder[0]].objects).length).toBeGreaterThan(0);

    expect(await editor(page, 'createNew', { name: 'bad/name' })).toMatchObject({ ok: false, reason: 'invalid' });
    expect((await studioState(page)).title).toBe('Checkout flow');
  });

  test('keeps a new diagram as a draft when no diagrams folder is available', async ({ page }) => {
    await page.evaluate(() => window.ledgerboardHarness.setDiagramTreeAvailable(false));
    await refreshTree(page);
    await homeBlank(page);
    await expect(page.getByTestId('topbar-save')).toHaveText('Draft — not saved yet');
    expect(await studioState(page)).toMatchObject({ open: true, file: { path: null, fileId: null, name: 'Untitled diagram.ledgerdraw' } });
    expect(await saveStatus(page)).toBe('draft');
    expect((await studioState(page)).save.message).toContain('Download or save a copy');
    await expect(announcer(page)).toHaveText('New diagram Untitled diagram. It is a draft until you download or save a copy.');
    await showOnCanvas(page);
    await drawRectangle(page, [0, 0], [120, 60], 'Draft shape');
    await page.waitForTimeout(400);
    expect(await editor(page, 'flush')).toMatchObject({ ok: false, reason: 'draft' });
    expect(await posted(page, 'diagramSave')).toEqual([]);
    expect(await editor(page, 'hasUnsavedWork')).toBe(true);
  });

  test('renames the open diagram from the top bar so its title follows the file name', async ({ page }) => {
    await openSeeded(page, 'Flows/Checkout.ledgerdraw', checkoutSource());
    await recordEvents(page);
    await page.getByTestId('topbar-title').click();
    await expect(titleInput(page)).toBeFocused();
    await titleInput(page).fill(' Payment ');
    await titleInput(page).press('Enter');
    await expect(page.getByTestId('topbar-title')).toHaveText('Payment');
    await expect.poll(async () => (await studioState(page)).file?.path).toBe('Flows/Payment.ledgerdraw');
    expect(await studioState(page)).toMatchObject({ title: 'Payment', file: { name: 'Payment.ledgerdraw' } });
    await expect.poll(async () => titleOf(await treeSource(page, 'Flows/Payment.ledgerdraw'))).toBe('Payment');
    expect(await treePaths(page)).not.toContain('Flows/Checkout.ledgerdraw');
    await expect(treeItem(page, 'Payment')).toHaveAttribute('aria-current', 'page');
    expect(await recordedEvents(page)).toEqual([{ name: 'tree-changed', payload: { path: 'Flows/Payment.ledgerdraw' } }]);
    await expect(announcer(page)).toContainText('Renamed to Payment.');
    // The title change is not an undo step of its own.
    await expect(page.getByTestId('topbar-undo')).toBeDisabled();

    // Edge cases the title field filters before they reach the controller.
    expect(await editor(page, 'renameOpen', 'Payment')).toEqual({ ok: true, unchanged: true, path: 'Flows/Payment.ledgerdraw' });
    expect(await editor(page, 'renameOpen', '   ')).toMatchObject({ ok: false, reason: 'invalid' });
    await seed(page, [{ path: 'Flows/Taken.ledgerdraw', source: checkoutSource() }]);
    expect(await editor(page, 'renameOpen', 'Taken')).toMatchObject({ ok: false });
    expect((await studioState(page)).title).toBe('Payment');
  });

  test('follows a rename made in the tree and closes a diagram whose folder is deleted', async ({ page }) => {
    await openSeeded(page, 'Flows/Checkout.ledgerdraw', checkoutSource());
    await treeItem(page, 'Flows, folder').focus();
    await page.keyboard.press('F2');
    await treeRename(page).fill('Archive');
    await treeRename(page).press('Enter');
    await expect.poll(async () => (await studioState(page)).file?.path).toBe('Archive/Checkout.ledgerdraw');
    expect((await studioState(page)).title).toBe('Checkout');
    expect(await editor(page, 'notePathChange', 'Elsewhere', 'Other')).toBe(false);

    await treeItem(page, 'Checkout').focus();
    await page.keyboard.press('F2');
    await treeRename(page).fill('Orders');
    await treeRename(page).press('Enter');
    await expect.poll(async () => (await studioState(page)).file?.path).toBe('Archive/Orders.ledgerdraw');
    expect((await studioState(page)).title).toBe('Orders');
    await expect(page.getByTestId('topbar-title')).toHaveText('Orders');
    await expect.poll(async () => titleOf(await treeSource(page, 'Archive/Orders.ledgerdraw'))).toBe('Orders');
    await expect.poll(() => saveStatus(page)).toBe('saved');

    expect(await editor(page, 'noteDeleted', 'Flows')).toBe(false);
    await recordAnnouncements(page);
    await treeItem(page, 'Archive, folder').focus();
    await page.keyboard.press('Delete');
    await confirmDialog(page).getByRole('button', { name: 'Move to trash' }).click();
    await expect(home(page)).toBeVisible();
    expect((await studioState(page)).open).toBe(false);
    await expect.poll(() => announcements(page)).toContain('Orders was deleted and closed.');
    await expect(announcer(page)).toHaveText('Orders was deleted and closed.');
    expect(await treePaths(page)).toEqual([]);
  });

  test('saves pending edits before switching to another diagram or closing', async ({ page }) => {
    await seed(page, [
      { path: 'Alpha.ledgerdraw', source: checkoutSource((document) => ({ ...document, title: 'Alpha' })) },
      { path: 'Beta.ledgerdraw', source: checkoutSource((document) => ({ ...document, title: 'Beta' })) },
    ]);
    await refreshTree(page);
    await openFromTree(page, 'Alpha.ledgerdraw');
    await showOnCanvas(page);

    // Each switch happens inside the 300 ms pause, so only the flush before opening can have saved it.
    await nudgeDown(page, 'b', 20);
    await treeItem(page, 'Beta').click();
    await expect.poll(async () => (await studioState(page)).title).toBe('Beta');
    expect(parse(await treeSource(page, 'Alpha.ledgerdraw')).pages.p1.objects.b.box).toEqual([260, 20, 140, 60]);
    await expect(announcer(page)).toContainText('Opened Beta.');
    await expect(page.getByTestId('topbar-title')).toHaveText('Beta');

    await showOnCanvas(page);
    await nudgeDown(page, 'b', 30);
    await page.getByTestId('topbar-home').click();
    await expect(home(page)).toBeVisible();
    expect(parse(await treeSource(page, 'Beta.ledgerdraw')).pages.p1.objects.b.box).toEqual([260, 30, 140, 60]);
    expect(await studioState(page)).toMatchObject({ open: false, file: null });
  });

  test('asks before discarding a draft that has not been saved anywhere', async ({ page }) => {
    // VS Code always has a diagrams folder here, so a draft has no button of its own.
    await editor(page, 'createNew', { draft: true });
    await showOnCanvas(page);
    await drawRectangle(page, [0, 0], [120, 60], 'Only in memory');
    const ask = page.getByRole('dialog', { name: 'Discard unsaved changes?' });

    await page.getByTestId('topbar-home').click();
    await expect(ask).toContainText('has not been saved to a file');
    await ask.getByRole('button', { name: 'Keep editing' }).click();
    await expect(ask).toBeHidden();
    expect((await studioState(page)).open).toBe(true);
    await expect(home(page)).toBeHidden();

    await page.getByTestId('topbar-home').click();
    await ask.getByRole('button', { name: 'Discard changes' }).click();
    await expect(home(page)).toBeVisible();
    expect((await studioState(page)).open).toBe(false);
  });

  test('opens an earlier-format diagram read-only and upgrades a copy beside the original', async ({ page }) => {
    const legacy = legacySource();
    await openSeeded(page, 'Flows/checkout.ledger.json', legacy);
    expect((await studioState(page)).file).toMatchObject({ legacy: true, readOnly: true });
    expect((await studioState(page)).save.message).toBe('Read-only');
    await expect(page.getByTestId('topbar-save')).toHaveText('Read-only');
    await expect(banner(page, 'legacy')).toContainText('earlier diagram format, so it opens read-only');

    await clickObject(page, 'b');
    await page.keyboard.press('Shift+ArrowDown');
    await expect(announcer(page)).toContainText('read-only');
    expect((await studioState(page)).objects.b.box).toEqual([260, 0, 140, 60]);
    expect(await editor(page, 'save')).toBe(false);
    expect(await page.evaluate(() => window.LedgerBoardStudio.editor.transfers.available.proposal)).toBe(false);

    // The LedgerBoard file is a copy in the new format; the original is untouched.
    await chooseFromMenu(page, 'topbar-share', 'LedgerBoard file');
    await expect.poll(async () => (await exports(page)).length).toBe(1);
    const [copy] = await exports(page);
    expect(copy).toMatchObject({ name: 'checkout.ledgerdraw', format: 'json' });
    expect(copy.source).toMatch(/^\["ledgerdraw",2,/);
    expect(parse(copy.source)).toMatchObject({ version: 2, id: parse(legacy).id });
    expect(parse(copy.source).pages.p1.objects.b.text).toBe(parse(legacy).pages.p1.objects.b.text);
    expect(await treeSource(page, 'Flows/checkout.ledger.json')).toBe(legacy);
    expect((await studioState(page)).file).toMatchObject({ legacy: true, readOnly: true });
    const upgrade = banner(page, 'legacy').getByRole('button', { name: 'Upgrade to the new format' });
    await expect(upgrade).toHaveAttribute('title', 'Writes an editable .ledgerdraw copy beside the original');
    await upgrade.click();
    await expect.poll(async () => (await studioState(page)).file?.path).toBe('Flows/checkout.ledgerdraw');
    expect(await studioState(page)).toMatchObject({ version: 2, title: 'checkout', file: { readOnly: false } });
    await expect(banner(page, 'legacy')).toHaveCount(0);
    await expect(announcer(page)).toContainText('The original checkout.ledger.json was kept unchanged.');
    expect(await treeSource(page, 'Flows/checkout.ledger.json')).toBe(legacy);
    await expect.poll(async () => titleOf(await treeSource(page, 'Flows/checkout.ledgerdraw'))).toBe('checkout');

    await showOnCanvas(page);
    await nudgeDown(page, 'b', 20);
    await expect.poll(async () => parse(await treeSource(page, 'Flows/checkout.ledgerdraw')).pages.p1.objects.b.box).toEqual([260, 20, 140, 60]);
    expect(await treeSource(page, 'Flows/checkout.ledger.json')).toBe(legacy);
  });

  test('reports a newer format without opening or changing it', async ({ page }) => {
    await openSeeded(page, 'Checkout.ledgerdraw', checkoutSource());
    const future = '["ledgerdraw",9,{"id":"future","title":"Future"}]\n';
    await seed(page, [{ path: 'Future.ledgerdraw', source: future }]);
    await refreshTree(page);
    await treeItem(page, 'Future').click();
    await expect(banner(page, 'unsupported')).toContainText('Future.ledgerdraw uses diagram format version 9');
    expect(await studioState(page)).toMatchObject({ open: true, title: 'Checkout' });
    await expect(page.getByTestId('topbar-title')).toHaveText('Checkout');
    expect(await treeSource(page, 'Future.ledgerdraw')).toBe(future);
    expect(await posted(page, 'diagramSave')).toEqual([]);
    await banner(page, 'unsupported').getByRole('button', { name: 'Dismiss' }).click();
    await expect(banner(page, 'unsupported')).toHaveCount(0);
  });

  test('opens a file from the device and keeps saving to it', async ({ page }) => {
    const openFile = async () => {
      await home(page).getByRole('button', { name: 'Open', exact: true }).click();
      await page.getByRole('menuitem', { name: 'Open a file…' }).click();
    };
    await openFile();
    await expect.poll(() => posted(page, 'diagramOpen')).toHaveLength(1);
    await expect(home(page)).toBeVisible();
    expect((await studioState(page)).open).toBe(false);

    await page.evaluate((source) => window.ledgerboardHarness.queueDiagramOpen('picked.ledgerdraw', source), checkoutSource());
    await openFile();
    await expect(page.getByTestId('topbar-title')).toHaveText('picked');
    expect(await studioState(page)).toMatchObject({ title: 'picked', file: { name: 'picked.ledgerdraw', path: null, gallery: false } });
    await showOnCanvas(page);
    await nudgeDown(page, 'b', 20);
    await expect.poll(() => saveStatus(page)).toBe('saved');
    const source = await page.evaluate(() => window.ledgerboardHarness.diagramSource('picked.ledgerdraw'));
    expect(parse(source)).toMatchObject({ title: 'picked', pages: { p1: { objects: { b: { box: [260, 20, 140, 60] } } } } });
  });

  test('opens an earlier version as a local copy that must be saved separately', async ({ page }) => {
    // Version history comes from the OneDrive and Google Drive panels, which the harness does not load.
    await openSeeded(page, 'Checkout.ledgerdraw', checkoutSource());
    expect(await editor(page, 'versionSnapshot')).toBe(checkoutSource());
    const { sequence } = await editor(page, 'current');
    const earlier = checkoutSource((document) => {
      document.pages.p1.objects.a.text = 'Earlier';
      return document;
    });
    expect(await editor(page, 'openVersion', { name: 'Checkout (earlier).ledgerdraw', source: earlier }, sequence + 1)).toBe(false);
    expect(await editor(page, 'openVersion', { name: 'Checkout (earlier).ledgerdraw', source: earlier }, sequence)).toBe(true);
    expect(await studioState(page)).toMatchObject({ file: { fileId: null }, objects: { a: { text: 'Earlier' } } });
    expect(await saveStatus(page)).toBe('draft');
    await expect(page.getByTestId('topbar-save')).toHaveText('Draft — not saved yet');
    expect(await editor(page, 'hasUnsavedWork')).toBe(true);
    expect(await treeSource(page, 'Checkout.ledgerdraw')).toBe(checkoutSource());
  });
});

test('the VS Code command reveals Diagrams with the chosen file without console errors', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  await page.setViewportSize(STUDIO_VIEWPORT);
  await page.goto('/');
  await expect(page.locator('#welcomePanel')).toBeHidden();
  const [entry] = await seed(page, [{ path: 'checkout.ledgerdraw', source: checkoutSource() }]);
  await page.evaluate(({ fileId, source }) => window.ledgerboardHarness.showDiagrams({ fileId, name: 'checkout.ledgerdraw', source }),
    { fileId: entry.fileId, source: checkoutSource() });
  await expect(page.locator('#diagramsView')).toBeVisible();
  await expect(page.getByTestId('topbar-title')).toHaveText('checkout');
  const state = await studioState(page);
  expect(Object.keys(state.objects)).toHaveLength(3);
  expect(state.title).toBe('checkout');
  expect(await saveStatus(page)).toBe('saved');
  await expect(banner(page, 'recovery')).toHaveCount(0);
  await showOnCanvas(page);
  await nudgeDown(page, 'b', 20);
  await expect.poll(async () => parse(await treeSource(page, 'checkout.ledgerdraw')).pages.p1.objects.b.box).toEqual([260, 20, 140, 60]);
  expect(errors).toEqual([]);
});
