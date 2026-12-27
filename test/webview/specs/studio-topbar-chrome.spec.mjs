import { expect, test } from '@playwright/test';

import {
  blankFromDialog, diagramSource, dialog, homeBlank, homeUnsaved, hostPaths, libraryEntries, lowContrastText, menuCheckbox, menuItem, openDiagrams, openFromTree, treeItem,
  watchErrors,
} from './studio-chrome-fixture.mjs';
import { banner, drawRectangle, legacySource } from './studio-persistence-helpers.mjs';

function topbar(page) {
  return page.locator('#studioTopbar');
}

async function zoomMenu(page) {
  await page.getByTestId('topbar-more').click();
  await menuItem(page, 'Zoom levels').click();
}

async function viewMenu(page) {
  await page.getByTestId('topbar-more').click();
  await menuItem(page, 'View options').click();
}

async function showFolders(page) {
  await page.getByTestId('topbar-more').click();
  await menuItem(page, 'Folders').click();
}

function chip(page) {
  return page.locator('#studioSaveChip');
}

function storeState(page, pick) {
  return page.evaluate((key) => {
    const state = window.LedgerBoardStudio.store.getState();
    return JSON.parse(JSON.stringify(state[key] ?? null));
  }, pick);
}

function moveBeta(page, dx = 10) {
  return page.evaluate((step) => window.LedgerBoardStudio.store.move(step, 0, ['b']), dx);
}

function betaBox(page) {
  return page.evaluate(() => {
    const state = window.LedgerBoardStudio.store.getState();
    return state.document.pages[state.pageId].objects.b.box;
  });
}

test.describe('Studio top bar', () => {
  test('renames the open diagram from its title and keeps the folder in step', async ({ page }) => {
    const errors = await openDiagrams(page, { seed: libraryEntries() });
    await openFromTree(page, 'Checkout flow');
    const title = page.locator('#studioTitle');
    const input = page.locator('#studioTitleInput');
    const back = page.getByRole('button', { name: 'Diagrams, back to all', exact: true });
    await expect(back).toHaveText('Diagrams');
    await title.click();
    await expect(input).toBeFocused();
    await expect(input).toHaveValue('Checkout flow');

    await input.fill('Check/out');
    await expect(page.locator('#studioTitleError')).toBeVisible();
    await expect(input).toHaveAttribute('aria-invalid', 'true');
    await input.press('Enter');
    await expect(input).toBeFocused();
    await input.fill('Nothing kept');
    await expect(page.locator('#studioTitleError')).toBeHidden();
    await input.press('Escape');
    await expect(title).toHaveText('Checkout flow');
    await expect(page.locator('#studioCanvas')).toBeFocused();
    expect(await hostPaths(page)).toContain('Checkout flow.ledgerdraw');

    await title.focus();
    await title.press('F2');
    await input.fill('Checkout journey');
    await input.press('Enter');
    await expect(title).toHaveText('Checkout journey');
    await expect(page.locator('#studioCanvas')).toBeFocused();
    await expect.poll(() => hostPaths(page)).toContain('Checkout journey.ledgerdraw');
    expect(await hostPaths(page)).not.toContain('Checkout flow.ledgerdraw');
    await showFolders(page);
    await expect(treeItem(page, 'Checkout journey')).toHaveAttribute('aria-current', 'page');
    expect(errors).toEqual([]);
  });

  test('hands the keyboard to the canvas once a new diagram is named', async ({ page }) => {
    const errors = await openDiagrams(page, { seed: libraryEntries() });
    await page.locator('#studioTreePanel [data-testid="tree-new-diagram"]').click();
    await blankFromDialog(page);
    const input = page.locator('#studioTitleInput');
    await expect(input).toBeFocused();
    await input.fill('First drawing');
    await input.press('Enter');
    await expect(page.locator('#studioTitle')).toHaveText('First drawing');
    await expect(page.locator('#studioCanvas')).toBeFocused();
    await expect.poll(() => hostPaths(page)).toContain('First drawing.ledgerdraw');

    await page.keyboard.press('r');
    await expect.poll(() => storeState(page, 'tool')).toBe('rect');
    await page.keyboard.press('v');
    await page.keyboard.press('/');
    await expect(page.locator('#studioQuickCreateInput')).toBeFocused();
    await page.keyboard.press('Escape');

    // Escaping the title of an existing diagram also returns to the drawing.
    await page.locator('#studioTitle').click();
    await expect(input).toBeFocused();
    await input.press('Escape');
    await expect(page.locator('#studioCanvas')).toBeFocused();
    expect(errors).toEqual([]);
  });

  test('renames an older-format diagram from its title and offers the upgrade in one wording', async ({ page }) => {
    const errors = await openDiagrams(page, { seed: [...libraryEntries(), { path: 'Legacy flow.ledger.json', source: legacySource() }] });
    await openFromTree(page, 'Legacy flow');
    await expect(chip(page)).toHaveAttribute('data-status', 'readonly');
    await expect(chip(page)).toHaveAttribute('title', /new format.*\.ledgerdraw/);
    await page.locator('[data-testid="topbar-more"]').click();
    await expect(menuItem(page, 'Upgrade to the new format')).toBeEnabled();
    await expect(menuItem(page, 'Upgrade to the new format')).toHaveAttribute('title', /\.ledgerdraw copy/);
    await expect(menuItem(page, /Upgrade to \.ledgerdraw/)).toHaveCount(0);
    await expect(menuItem(page, 'Rename')).toBeEnabled();
    await page.keyboard.press('Escape');

    const title = page.locator('#studioTitle');
    await expect(title).toHaveAttribute('data-editable', 'true');
    await title.click();
    const input = page.locator('#studioTitleInput');
    await expect(input).toHaveValue('Legacy flow');
    await input.fill('First flow');
    await input.press('Enter');
    await expect(title).toHaveText('First flow');
    await expect.poll(() => hostPaths(page)).toContain('First flow.ledger.json');
    expect(await hostPaths(page)).not.toContain('Legacy flow.ledger.json');
    await showFolders(page);
    await expect(treeItem(page, 'First flow')).toHaveAttribute('aria-current', 'page');
    await expect(chip(page)).toHaveAttribute('data-status', 'readonly');
    expect(errors).toEqual([]);
  });

  test('keeps the title open with a message when the name is taken', async ({ page }) => {
    await openDiagrams(page, { seed: libraryEntries() });
    await openFromTree(page, 'Data model');
    await expect(page.locator('[data-testid="topbar-crumbs"]')).toContainText('Architecture');
    await page.locator('#studioTitle').click();
    const input = page.locator('#studioTitleInput');
    await input.fill('Services');
    await input.press('Enter');
    await expect(page.locator('#studioTitleError')).toContainText('already exists');
    await expect(input).toBeFocused();
    await input.press('Escape');
    await expect(page.locator('#studioTitle')).toHaveText('Data model');
    expect(await hostPaths(page)).toEqual(expect.arrayContaining(['Architecture/Data model.ledgerdraw', 'Architecture/Services.ledgerdraw']));
  });

  test('shows saving, saved and needs-attention states on the save chip', async ({ page }) => {
    await openDiagrams(page, { seed: libraryEntries() });
    await openFromTree(page, 'Checkout flow');
    await expect(chip(page)).toHaveAttribute('data-status', 'saved');
    await expect(chip(page)).toHaveText('Saved');
    await expect(chip(page)).toHaveAttribute('title', /^All changes saved/);

    await page.evaluate(() => window.ledgerboardHarness.holdDiagramSaves());
    await moveBeta(page);
    await expect(chip(page)).toHaveAttribute('data-status', 'saving');
    await expect(chip(page)).toHaveText('Saving…');
    await page.evaluate(() => window.ledgerboardHarness.releaseDiagramSaves());
    await expect(chip(page)).toHaveAttribute('data-status', 'saved');

    await page.evaluate(() => window.ledgerboardHarness.queueDiagramFailure('diagramSave', { message: 'The disk is full.' }));
    await moveBeta(page);
    await expect(chip(page)).toHaveAttribute('data-status', 'attention');
    await expect(chip(page)).toHaveText('Needs attention');
    await expect(page.locator('#studioAnnouncer')).toContainText('Needs attention');
  });

  test('offers to keep a draft from the chip when there is no folder', async ({ page }) => {
    await openDiagrams(page, {
      prepare: (target) => target.evaluate(() => window.ledgerboardHarness.setDiagramTreeAvailable(false)),
    });
    await homeBlank(page);
    await expect(chip(page)).toHaveAttribute('data-status', 'draft');
    await expect(chip(page)).toHaveText('Draft — not saved yet');
    await chip(page).click();
    await expect(menuItem(page, 'Save a copy as…')).toBeEnabled();
    await expect(menuItem(page, 'Download .ledgerdraw copy')).toBeEnabled();
    await page.keyboard.press('Escape');
    await expect(chip(page)).toBeFocused();
  });

  test('says a web draft was downloaded once the copy is kept, until the next change', async ({ page }) => {
    const errors = watchErrors(page);
    await page.goto('/?standalone#diagrams');
    await page.locator('#startDiagramsLink').click();
    await homeUnsaved(page);
    await expect(chip(page)).toHaveText('Draft — not saved yet');
    await drawRectangle(page, [0, 0], [160, 90]);

    const download = page.waitForEvent('download');
    await chip(page).click();
    await menuItem(page, 'Download .ledgerdraw copy').click();
    await download;
    await expect(chip(page)).toHaveText('Draft — not saved yet');
    await banner(page, 'download').getByRole('button', { name: 'I kept the file' }).click();
    await expect(chip(page)).toHaveText('Downloaded');
    await expect(chip(page)).toHaveAttribute('data-status', 'draft');
    await expect(chip(page)).toHaveAttribute('title', /^Downloaded: the copy you kept has every change/);

    await drawRectangle(page, [240, 0], [400, 90]);
    await expect(chip(page)).toHaveText('Draft — not saved yet');
    expect(errors).toEqual([]);
  });

  test('undoes and redoes from the bar', async ({ page }) => {
    await openDiagrams(page, { seed: libraryEntries() });
    await openFromTree(page, 'Checkout flow');
    const undo = page.locator('[data-testid="topbar-undo"]');
    const redo = page.locator('[data-testid="topbar-redo"]');
    await expect(undo).toBeDisabled();
    await expect(redo).toBeDisabled();
    const before = await betaBox(page);
    await moveBeta(page, 40);
    await expect(undo).toBeEnabled();
    await undo.click();
    await expect.poll(() => betaBox(page)).toEqual(before);
    await expect(redo).toBeEnabled();
    await redo.click();
    await expect.poll(() => betaBox(page)).toEqual([before[0] + 40, ...before.slice(1)]);
    await expect(redo).toBeDisabled();
  });

  test('zooms from the percentage menu', async ({ page }) => {
    await openDiagrams(page, { seed: libraryEntries() });
    await openFromTree(page, 'Checkout flow');
    const zoom = page.locator('[data-testid="topbar-zoom"]');
    const more = page.getByTestId('topbar-more');
    await zoomMenu(page);
    await menuItem(page, 'Zoom to 100%').click();
    await expect(zoom).toHaveText('100%');
    await expect(more).toBeFocused();
    await zoomMenu(page);
    await expect(menuItem(page, 'Zoom to selection')).toBeDisabled();
    await menuItem(page, 'Zoom in').click();
    await expect.poll(async () => (await storeState(page, 'view')).zoom).toBeGreaterThan(1);
    await expect(zoom).not.toHaveText('100%');
    await zoomMenu(page);
    await menuItem(page, 'Zoom out').click();
    await zoomMenu(page);
    await menuItem(page, 'Zoom out').click();
    await expect.poll(async () => (await storeState(page, 'view')).zoom).toBeLessThan(1);
  });

  test('shows the keys the canvas answers in the zoom menu, and each one works', async ({ page }) => {
    // Without motion every zoom lands at once, so each view can be read right after the action.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const errors = await openDiagrams(page, { seed: libraryEntries() });
    await openFromTree(page, 'Checkout flow');
    const more = page.getByTestId('topbar-more');
    const rows = {
      'Zoom in': ['+', 'Also Ctrl++'],
      'Zoom out': ['-', 'Also Ctrl+-'],
      'Zoom to 100%': ['1', 'Also Shift+0 or Ctrl+0'],
      'Zoom to fit': ['0', 'Also Shift+1'],
      'Zoom to selection': ['2', 'Also Shift+2'],
    };
    await zoomMenu(page);
    for (const [label, [shortcut, hint]] of Object.entries(rows)) {
      await expect(menuItem(page, label).locator('.studio-menu-shortcut')).toHaveText(shortcut);
      await expect(menuItem(page, label)).toHaveAttribute('title', hint);
    }
    await expect(page.locator('.studio-menu').last().locator('.studio-menu-shortcut', { hasText: /Mod|⇧|⌘/ })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(menuItem(page, 'Zoom levels')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(more).toBeFocused();

    const viewNow = async () => {
      const { zoom: level, x, y } = await storeState(page, 'view');
      return [level, x, y].map((value) => Math.round(value * 100) / 100);
    };
    const elsewhere = [2.5, -400, 300];
    const moveAway = () => page.evaluate(([level, x, y]) => window.LedgerBoardStudio.store.view.set({ zoom: level, x, y }), elsewhere);
    const fromMenu = async (label) => {
      await zoomMenu(page);
      await menuItem(page, label).click();
      await expect(more).toBeFocused();
      return viewNow();
    };
    const canvas = page.locator('#studioCanvas');
    await canvas.focus();
    // A zoom key pressed while the opening fit is fresh wins over the fit.
    await page.keyboard.press('+');
    await expect.poll(async () => (await viewNow())[0]).toBeGreaterThan(1);
    await page.keyboard.press('1');
    await expect.poll(async () => (await viewNow())[0]).toBe(1);
    await page.keyboard.press('-');
    await expect.poll(async () => (await viewNow())[0]).toBeLessThan(1);

    const fitted = await fromMenu('Zoom to fit');
    await moveAway();
    await expect.poll(viewNow).toEqual(elsewhere);
    await canvas.focus();
    await page.keyboard.press('0');
    await expect.poll(viewNow).toEqual(fitted);

    await page.evaluate(() => window.LedgerBoardStudio.store.setSelection(['b']));
    const selected = await fromMenu('Zoom to selection');
    expect(selected).not.toEqual(fitted);
    await moveAway();
    await canvas.focus();
    await page.keyboard.press('2');
    await expect.poll(viewNow).toEqual(selected);
    await page.keyboard.press('1');
    await expect.poll(async () => (await viewNow())[0]).toBe(1);
    expect(errors).toEqual([]);
  });

  test('writes the zoom shortcuts with macOS symbols on a Mac', async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(globalThis.Navigator.prototype, 'platform', { configurable: true, get: () => 'MacIntel' });
    });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const errors = await openDiagrams(page, { seed: libraryEntries() });
    await openFromTree(page, 'Checkout flow');
    const more = page.getByTestId('topbar-more');
    await zoomMenu(page);
    await expect(menuItem(page, 'Zoom in')).toHaveAttribute('title', 'Also ⌘+');
    await expect(menuItem(page, 'Zoom out')).toHaveAttribute('title', 'Also ⌘-');
    await expect(menuItem(page, 'Zoom to 100%').locator('.studio-menu-shortcut')).toHaveText('1');
    await expect(menuItem(page, 'Zoom to 100%')).toHaveAttribute('title', 'Also ⇧0 or ⌘0');
    await expect(menuItem(page, 'Zoom to fit')).toHaveAttribute('title', 'Also ⇧1');
    await page.keyboard.press('Escape');
    await expect(menuItem(page, 'Zoom levels')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(more).toBeFocused();

    const level = async () => (await storeState(page, 'view')).zoom;
    await page.locator('#studioCanvas').focus();
    // The canvas fits the diagram once its panels settle; a key pressed before that can be overtaken.
    await expect(async () => {
      await page.keyboard.press('+');
      expect(await level()).toBeGreaterThan(1);
    }).toPass();
    await page.keyboard.press('Meta+0');
    await expect.poll(level).toBe(1);
    expect(errors).toEqual([]);
  });

  test('switches grid, snapping, guides and the canvas theme from the View menu', async ({ page }) => {
    await openDiagrams(page, { seed: libraryEntries() });
    await openFromTree(page, 'Checkout flow');
    const initial = await storeState(page, 'settings');
    await viewMenu(page);
    await expect(menuCheckbox(page, 'Show grid')).toHaveAttribute('aria-checked', initial.grid === false ? 'false' : 'true');
    await menuCheckbox(page, 'Show grid').click();
    await expect.poll(async () => (await storeState(page, 'settings')).grid).toBe(initial.grid === false);
    await viewMenu(page);
    await menuCheckbox(page, 'Snap to grid').click();
    await expect.poll(async () => (await storeState(page, 'settings')).snap).toBe(initial.snap === false);
    await viewMenu(page);
    await menuCheckbox(page, 'Smart guides').click();
    await expect.poll(async () => (await storeState(page, 'settings')).guides).toBe(initial.guides === false);
    await viewMenu(page);
    await menuCheckbox(page, 'Dark').click();
    await expect.poll(async () => (await storeState(page, 'settings')).theme).toBe('dark');
    await viewMenu(page);
    await expect(menuCheckbox(page, 'Dark')).toHaveAttribute('aria-checked', 'true');
    await expect(menuCheckbox(page, 'Match editor')).toHaveAttribute('aria-checked', 'false');
    await menuCheckbox(page, 'Match editor').click();
    await expect.poll(async () => (await storeState(page, 'settings')).theme).toBe('auto');
  });

  test('exports from the Share menu', async ({ page }) => {
    await openDiagrams(page, { seed: libraryEntries() });
    await openFromTree(page, 'Checkout flow');
    await page.locator('[data-testid="topbar-share"]').click();
    const names = await page.locator('.studio-menu').last().getByRole('menuitem').evaluateAll((items) => items.map((item) => item.querySelector('.studio-menu-label').textContent));
    expect(names).toEqual([
      'PNG image', 'SVG', 'Print', 'Mermaid text', 'LedgerBoard file',
    ]);
    await menuItem(page, 'SVG').click();
    await expect.poll(() => page.evaluate(() => window.ledgerboardHarness.diagramExports.map((entry) => entry.format)))
      .toContain('svg');
  });

  test('collapses the sidebar and inspector and remembers them after a reload', async ({ page }) => {
    await openDiagrams(page, { seed: libraryEntries() });
    await openFromTree(page, 'Checkout flow');
    const section = page.locator('#diagramsView');
    await expect(section).toHaveAttribute('data-sidebar', 'expanded');
    await expect(section).toHaveAttribute('data-inspector', 'collapsed');

    await viewMenu(page);
    await menuCheckbox(page, 'Show sidebar').click();
    await expect(section).toHaveAttribute('data-sidebar', 'collapsed');
    await expect(page.locator('#studioSidebarToggle')).toHaveAttribute('aria-expanded', 'false');
    await expect(page.locator('#studioTreePanel')).toBeHidden();
    await page.getByTestId('topbar-more').click();
    await menuItem(page, 'Format').click();
    await expect(section).toHaveAttribute('data-inspector', 'expanded');
    await page.getByRole('button', { name: 'Close Format', exact: true }).click();
    await expect(page.locator('#studioInspector')).toBeHidden();

    // A new page load starts the fake host empty, so the folder is seeded again; the layout comes from storage.
    await openDiagrams(page, { seed: libraryEntries(), sidebar: false });
    await expect(section).toHaveAttribute('data-sidebar', 'collapsed');
    await page.keyboard.press('Control+Backslash');
    await expect(section).toHaveAttribute('data-sidebar', 'expanded');
    await expect(page.locator('#studioTreePanel')).toBeVisible();
    await openFromTree(page, 'Checkout flow');
    await expect(section).toHaveAttribute('data-inspector', 'collapsed');
    await viewMenu(page);
    await menuCheckbox(page, 'Show inspector').click();
    await expect(section).toHaveAttribute('data-inspector', 'expanded');
  });

  test('opens the shortcut sheet and returns to Home', async ({ page }) => {
    const errors = await openDiagrams(page, { seed: libraryEntries() });
    await openFromTree(page, 'Checkout flow');
    const more = page.getByTestId('topbar-more');
    await more.click();
    await menuItem(page, 'Keyboard shortcuts').click();
    const sheet = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
    await expect(sheet).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(sheet).toBeHidden();
    await expect(more).toBeFocused();

    await page.locator('[data-testid="topbar-home"]').click();
    await expect(page.locator('#studioHome')).toBeVisible();
    await expect(page.locator('[data-testid="topbar-home-title"]')).toHaveText('Home');
    await expect(page.locator('#studioTitle')).toBeHidden();
    await expect(page.locator('#diagramsView')).toHaveAttribute('data-home', 'true');
    expect(errors).toEqual([]);
  });

  test('moves, duplicates and deletes the open diagram from the More menu', async ({ page }) => {
    const errors = await openDiagrams(page, { seed: libraryEntries() });
    await openFromTree(page, 'Checkout flow');
    const more = page.locator('[data-testid="topbar-more"]');
    await more.click();
    await menuItem(page, 'Move to').click();
    await menuCheckbox(page, 'Onboarding').click();
    await expect.poll(() => hostPaths(page)).toContain('Onboarding/Checkout flow.ledgerdraw');
    await expect(page.locator('[data-testid="topbar-crumbs"]')).toContainText('Onboarding');
    await expect(page.locator('#studioTitle')).toHaveText('Checkout flow');

    await more.click();
    await menuItem(page, 'Duplicate').click();
    await expect.poll(() => hostPaths(page)).toContain('Onboarding/Checkout flow copy.ledgerdraw');

    await more.click();
    await menuItem(page, 'Move to trash…').click();
    await expect(dialog(page)).toContainText('This moves “Checkout flow” to the trash.');
    await dialog(page).getByRole('button', { name: 'Move to trash' }).click();
    await expect(page.locator('#studioHome')).toBeVisible();
    await expect.poll(() => hostPaths(page)).not.toContain('Onboarding/Checkout flow.ledgerdraw');
    expect(errors).toEqual([]);
  });

  test('opens a file from the Home Open menu and from More over an open diagram', async ({ page }) => {
    const errors = await openDiagrams(page, { seed: libraryEntries() });
    const more = page.locator('[data-testid="topbar-more"]');
    const title = page.locator('#studioTitle');
    const pick = (name, id) => page.evaluate(({ file, source }) => window.ledgerboardHarness.queueDiagramOpen(file, source),
      { file: `${name}.ledgerdraw`, source: diagramSource(id, name) });

    await expect(more).toBeHidden();
    const open = page.locator('#studioHome').getByRole('button', { name: 'Open', exact: true });
    await open.click();
    await expect(menuItem(page, 'Open a file…')).toBeVisible();
    // An empty fake picker answers as if the person cancelled it.
    await menuItem(page, 'Open a file…').click();
    await expect(page.locator('#studioHome')).toBeVisible();

    await pick('Picked', 'picked');
    await open.click();
    await menuItem(page, 'Open a file…').click();
    await expect(page.locator('#studioHome')).toBeHidden();
    await expect(title).toHaveText('Picked');

    await pick('Second pick', 'second');
    await expect(more).toBeVisible();
    await more.click();
    await menuItem(page, 'Open a file…').click();
    await expect(title).toHaveText('Second pick');
    expect(await hostPaths(page)).not.toContain('Second pick.ledgerdraw');
    expect(errors).toEqual([]);
  });

  test('collapses its labels at narrow widths without losing a control', async ({ page }) => {
    await openDiagrams(page, { seed: libraryEntries(), viewport: { width: 720, height: 800 } });
    await expect(page.locator('#diagramsView')).toHaveAttribute('data-narrow', 'true');
    await page.getByRole('button', { name: /^Checkout flow(?: |$)/ }).click();
    await expect(page.locator('#studioTitle')).toHaveText('Checkout flow');
    const bar = topbar(page);
    const box = await bar.boundingBox();
    expect(box.width).toBeLessThanOrEqual(720);
    for (const id of ['topbar-undo', 'topbar-zoom-out', 'topbar-fit', 'topbar-zoom-in', 'topbar-share', 'topbar-more']) {
      const control = bar.locator(`[data-testid="${id}"]`);
      await expect(control).toBeVisible();
      const rect = await control.boundingBox();
      expect(rect.x + rect.width).toBeLessThanOrEqual(720);
    }
    await expect(page.locator('#studioTitle')).toBeVisible();
  });

  test('keeps every top bar control on screen at phone width', async ({ page }) => {
    await openDiagrams(page, { seed: libraryEntries(), viewport: { width: 480, height: 800 } });
    await page.getByRole('button', { name: /^Checkout flow(?: |$)/ }).click();
    await expect(page.locator('#studioTitle')).toHaveText('Checkout flow');
    const offscreen = () => page.evaluate(() => [...document.querySelectorAll('#studioTopbar button')]
      .filter((button) => button.getClientRects().length && button.getBoundingClientRect().right > window.innerWidth)
      .map((button) => button.dataset.testid || button.id));
    await expect.poll(offscreen).toEqual([]);
    const box = await topbar(page).boundingBox();
    expect(box.x + box.width).toBeLessThanOrEqual(480);
  });

  test('fits the window under an app header that wraps at narrow widths', async ({ page }) => {
    await openDiagrams(page, { seed: libraryEntries(), viewport: { width: 700, height: 860 } });
    await page.getByRole('button', { name: /^Checkout flow(?: |$)/ }).click();
    await expect(page.locator('#studioTitle')).toHaveText('Checkout flow');
    const layout = () => page.evaluate(() => ({
      pageScrolls: document.documentElement.scrollHeight > window.innerHeight,
      barBelowHeader: document.querySelector('#studioTopbar').getBoundingClientRect().top
        >= Math.floor(document.querySelector('.app-shell > .topbar').getBoundingClientRect().bottom),
    }));
    await expect.poll(layout).toEqual({ pageScrolls: false, barBelowHeader: true });
    await page.setViewportSize({ width: 1440, height: 860 });
    await expect.poll(layout).toEqual({ pageScrolls: false, barBelowHeader: true });
  });

  test('labels the board’s own save status while a diagram is open', async ({ page }) => {
    const errors = await openDiagrams(page, { seed: libraryEntries() });
    await openFromTree(page, 'Checkout flow');
    await expect(page.locator('#studioSaveChip')).toContainText('Saved');
    await expect(page.locator('#saveStateScope')).toBeVisible();
    await expect(page.locator('#saveStateScope')).toHaveText('Board');
    await expect(page.locator('#saveButton')).toHaveText('Save board');
    await expect(page.locator('#saveButton')).toHaveAttribute('title', /Diagrams save on their own/);

    await page.locator('.view-tab[data-view="board"]').click();
    await expect(page.locator('#saveStateScope')).toBeHidden();
    await expect(page.locator('#saveButton')).toHaveText('Save now');
    expect(errors).toEqual([]);
  });

  test('keeps every kind of toast readable in light, dark and forced colours', async ({ page }) => {
    const errors = await openDiagrams(page, { seed: libraryEntries() });
    await page.evaluate(() => {
      const region = document.getElementById('toastRegion');
      for (const tone of ['info', 'success', 'warning', 'error']) {
        const toast = document.createElement('div');
        toast.className = 'toast';
        toast.dataset.tone = tone;
        toast.textContent = `This is the ${tone} message about the diagram.`;
        region.append(toast);
      }
    });
    const toasts = page.locator('#toastRegion .toast');
    await expect(toasts).toHaveCount(4);
    const readable = () => lowContrastText(page, '#toastRegion');
    for (const dark of [false, true]) {
      await page.evaluate((on) => document.body.classList.toggle('vscode-dark', on), dark);
      await expect.poll(readable).toEqual([]);
    }
    // Each tone keeps its own accent, so the tone is not carried by the text alone.
    const accents = await toasts.evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).borderLeftColor));
    expect(new Set(accents).size).toBe(4);

    await page.emulateMedia({ forcedColors: 'active' });
    await expect.poll(readable).toEqual([]);
    const edges = await toasts.evaluateAll((nodes) => nodes.map((node) => parseFloat(getComputedStyle(node).borderTopWidth)));
    expect(edges.every((width) => width >= 1)).toBe(true);
    expect(errors).toEqual([]);
  });
});
