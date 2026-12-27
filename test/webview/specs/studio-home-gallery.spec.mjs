import { expect, test } from '@playwright/test';

import {
  diagramSource, dialog, homeBlank, homeOpen, hostPaths, hostSource, libraryEntries, lowContrastText, menuCheckbox, menuItem, openDiagrams, openFromTree,
  openPath, tree, treeItem, watchErrors,
} from './studio-chrome-fixture.mjs';

function home(page) {
  return page.locator('#studioHome');
}

function card(page, path) {
  return home(page).locator(`[data-testid="home-card"][data-path="${path}"]`);
}

function cardNames(page) {
  return home(page).locator('.studio-home__card-name').allTextContents();
}

/** Returns to Home from an open diagram and waits for the gallery. */
async function goHome(page) {
  await page.locator('[data-testid="topbar-home"]').click();
  await expect(home(page)).toBeVisible();
  expect(await openPath(page)).toBeNull();
}

test.describe('Studio Home gallery', () => {
  test('shows every diagram as a card with a live preview, grouped by folder', async ({ page }) => {
    const errors = await openDiagrams(page, { seed: libraryEntries() });
    await expect(home(page)).toBeVisible();
    await expect(home(page).locator('#studioHomeTitle')).toHaveText('Diagrams');
    await expect(home(page).getByTestId('home-card')).toHaveCount(5);
    await expect(home(page).locator('.studio-home__section-title')).toHaveText(['Top level', 'Architecture', 'Onboarding']);
    await expect.poll(() => cardNames(page)).toEqual(['Checkout flow', 'Old sketch', 'Data model', 'Services', 'Signup']);
    await expect(home(page).locator('[data-testid="home-new-tile"]')).toHaveCount(0);

    const checkout = card(page, 'Checkout flow.ledgerdraw');
    await expect(checkout).toHaveAttribute('data-thumb', 'drawing');
    await expect(checkout.locator('svg.studio-home__thumb-svg')).toContainText('Alpha');
    const legacy = card(page, 'Old sketch.ledger.json');
    await expect(legacy).toHaveAttribute('data-legacy', 'true');
    await expect(legacy).toContainText('Older format');
    await expect(legacy).not.toHaveAttribute('data-thumb', /drawing|loading/);
    await expect(legacy).toContainText('Preview unavailable');

    await home(page).getByRole('button', { name: /^Checkout flow Not on a ticket$/ }).click();
    await expect(home(page)).toBeHidden();
    await expect(page.locator('[data-testid="topbar-title"]')).toHaveText('Checkout flow');
    expect(await openPath(page)).toBe('Checkout flow.ledgerdraw');
    expect(errors).toEqual([]);
  });

  test('redraws a preview after the diagram changes', async ({ page }) => {
    const errors = await openDiagrams(page, { seed: libraryEntries() });
    const preview = card(page, 'Checkout flow.ledgerdraw').locator('svg.studio-home__thumb-svg');
    await expect(preview).toBeVisible();
    const before = await preview.innerHTML();

    const original = await hostSource(page, 'Checkout flow.ledgerdraw');
    await home(page).getByRole('button', { name: /^Checkout flow Not on a ticket$/ }).click();
    await expect(home(page)).toBeHidden();
    await page.evaluate(() => window.LedgerBoardStudio.store.move(0, 240, ['a']));
    await expect.poll(() => hostSource(page, 'Checkout flow.ledgerdraw')).not.toBe(original);
    await expect(page.locator('#studioSaveChip')).toHaveAttribute('data-status', 'saved');
    await goHome(page);
    await expect.poll(() => preview.innerHTML()).not.toBe(before);
    expect(errors).toEqual([]);
  });

  test('renames, duplicates, moves and deletes from a card', async ({ page }) => {
    const errors = await openDiagrams(page, { seed: libraryEntries() });
    const services = home(page).getByRole('button', { name: /^Services Not on a ticket$/ });
    await services.focus();
    await services.press('F2');
    await expect(dialog(page)).toContainText('Rename diagram');
    const name = dialog(page).getByRole('textbox', { name: 'Name' });
    await expect(name).toHaveValue('Services');
    await name.fill('Data model');
    await expect(dialog(page).getByRole('alert')).toContainText('already');
    await name.fill('Platform services');
    await expect(dialog(page).getByRole('alert')).toHaveText('');
    await name.press('Enter');
    await expect.poll(() => hostPaths(page)).toContain('Architecture/Platform services.ledgerdraw');
    await expect(card(page, 'Architecture/Platform services.ledgerdraw')).toBeVisible();
    await expect(home(page).getByRole('button', { name: /^Platform services Not on a ticket$/ })).toBeFocused();

    await home(page).getByRole('button', { name: 'Actions for Checkout flow', exact: true }).click();
    await menuItem(page, 'Duplicate').click();
    await expect.poll(() => hostPaths(page)).toContain('Checkout flow copy.ledgerdraw');
    await expect(card(page, 'Checkout flow copy.ledgerdraw')).toHaveAttribute('data-thumb', 'drawing');

    const copy = home(page).getByRole('button', { name: /^Checkout flow copy Not on a ticket$/ });
    await copy.focus();
    await copy.press('Shift+F10');
    await menuItem(page, 'Move to').click();
    await menuCheckbox(page, /Onboarding$/).click();
    await expect.poll(() => hostPaths(page)).toContain('Onboarding/Checkout flow copy.ledgerdraw');
    await expect(card(page, 'Onboarding/Checkout flow copy.ledgerdraw')).toBeVisible();

    const moved = home(page).getByRole('button', { name: /^Checkout flow copy Not on a ticket$/ });
    await moved.focus();
    await moved.press('Delete');
    await expect(dialog(page)).toContainText('This moves “Checkout flow copy” to the trash.');
    await dialog(page).getByRole('button', { name: 'Cancel' }).click();
    expect(await hostPaths(page)).toContain('Onboarding/Checkout flow copy.ledgerdraw');
    await moved.press('Delete');
    await dialog(page).getByRole('button', { name: 'Move to trash' }).click();
    await expect.poll(() => hostPaths(page)).not.toContain('Onboarding/Checkout flow copy.ledgerdraw');
    await expect(card(page, 'Onboarding/Checkout flow copy.ledgerdraw')).toHaveCount(0);

    await home(page).getByRole('button', { name: 'Actions for Signup', exact: true }).click();
    await menuItem(page, 'Show in sidebar').click();
    await expect(treeItem(page, 'Signup')).toBeFocused();
    expect(errors).toEqual([]);
  });

  test('renames an older-format diagram and shows the same shortcuts as the tree', async ({ page }) => {
    const errors = await openDiagrams(page, { seed: libraryEntries() });
    await home(page).getByRole('button', { name: 'Actions for Checkout flow', exact: true }).click();
    await expect(menuItem(page, 'Duplicate').locator('.studio-menu-shortcut')).toHaveText('Ctrl+D');
    await expect(menuItem(page, 'Move to trash…').locator('.studio-menu-shortcut')).toHaveText('Del');
    await page.keyboard.press('Escape');

    const checkout = card(page, 'Checkout flow.ledgerdraw').getByTestId('home-card-open');
    await checkout.focus();
    await checkout.press('Control+Backspace');
    await expect(dialog(page)).toContainText('This moves “Checkout flow” to the trash.');
    await dialog(page).getByRole('button', { name: 'Cancel' }).click();

    await home(page).getByRole('button', { name: 'Actions for Old sketch', exact: true }).click();
    await expect(menuItem(page, 'Rename…')).toBeEnabled();
    await page.keyboard.press('Escape');
    const legacy = card(page, 'Old sketch.ledger.json').getByTestId('home-card-open');
    await expect(legacy).toHaveAccessibleName(/^Old sketch/);
    await legacy.focus();
    await legacy.press('F2');
    const name = dialog(page).getByRole('textbox', { name: 'Name' });
    await expect(name).toHaveValue('Old sketch');
    await name.fill('First sketch');
    await name.press('Enter');
    await expect.poll(() => hostPaths(page)).toContain('First sketch.ledger.json');
    await expect(card(page, 'First sketch.ledger.json')).toContainText('Older format');
    expect(errors).toEqual([]);
  });

  test('searches by name and clears the search', async ({ page }) => {
    const errors = await openDiagrams(page, { seed: libraryEntries() });
    const search = home(page).locator('#studioHomeSearch');
    await search.fill('serv');
    await expect.poll(() => cardNames(page)).toEqual(['Services']);
    await expect(home(page).locator('.studio-home__section-title')).toHaveText('Results for “serv”');
    await expect(home(page).getByRole('button', { name: /^Services Architecture Not on a ticket$/ })).toBeVisible();
    await expect(page.locator('#studioAnnouncer')).toHaveText('1 diagram matches.');

    await search.fill('zzz');
    await expect(home(page).locator('[data-testid="home-state-no-match"]')).toContainText('No diagram matches “zzz”.');
    await home(page).locator('[data-testid="home-clear-search"]').click();
    await expect(search).toBeFocused();
    await expect(search).toHaveValue('');
    await expect.poll(() => cardNames(page)).toHaveLength(5);

    await search.fill('sign');
    await search.press('ArrowDown');
    await expect(home(page).getByRole('button', { name: /^Signup Onboarding Not on a ticket$/ })).toBeFocused();
    await search.press('Escape');
    await expect(search).toHaveValue('');
    expect(errors).toEqual([]);
  });

  test('invites the first diagram in an empty folder', async ({ page }) => {
    const errors = await openDiagrams(page);
    await expect(home(page).locator('#studioHomeTitle')).toHaveText('Draw your first diagram');
    await expect(home(page).locator('[data-testid="home-search"]')).toBeHidden();
    // The toolbar offers New diagram; the tree and gallery stay quiet.
    await expect(page.locator('#diagramsView .studio-btn--primary:visible')).toHaveCount(1);
    await expect(home(page).locator('[data-testid="home-new"]')).toHaveClass(/studio-btn--primary/);
    await expect(home(page).locator('[data-testid="home-create-first"]')).toHaveCount(0);
    await expect(home(page).locator('[data-testid="home-new-tile"]')).toHaveCount(0);
    await expect(tree(page).locator('.studio-tree__state button')).toHaveCount(0);
    await expect(page.locator('#diagramsView').getByText(/saves?\b.*\b(as you|automatically)/i)).toHaveCount(0);
    await expect(home(page).locator('.studio-start-card')).toHaveCount(12);
    await homeBlank(page);
    await expect.poll(() => hostPaths(page)).toEqual(['Untitled diagram.ledgerdraw']);
    await expect(home(page)).toBeHidden();
    await expect(page.locator('[data-testid="topbar-title-input"]')).toBeFocused();
    expect(errors).toEqual([]);
  });

  test('opens a file from this device from the quiet Open menu', async ({ page }) => {
    const errors = await openDiagrams(page, { seed: libraryEntries() });
    await page.evaluate((source) => window.ledgerboardHarness.queueDiagramOpen('From disk.ledgerdraw', source), diagramSource('disk', 'From disk'));
    await homeOpen(page, 'Open a file…');
    await expect(home(page)).toBeHidden();
    await expect(page.locator('#studioTitle')).toHaveText('From disk');
    expect(await openPath(page)).toBeNull();
    expect(errors).toEqual([]);
  });

  test('imports a Mermaid flowchart from the quiet Open menu as a new diagram', async ({ page }) => {
    const errors = await openDiagrams(page, { seed: libraryEntries() });
    await homeOpen(page, 'Import Mermaid…');
    const transfer = page.locator('#diagramTransfer');
    const source = transfer.getByLabel('Mermaid flowchart');
    await expect(source).toBeFocused();
    await source.fill('flowchart LR\nA["Order"] --> B["Mail"]');
    await transfer.getByRole('button', { name: 'Preview' }).click();
    await transfer.getByRole('button', { name: 'Apply' }).click();
    await expect(transfer).toBeHidden();
    await expect.poll(() => hostPaths(page)).toContain('Imported flowchart.ledgerdraw');
    await expect(home(page)).toBeHidden();
    expect(errors).toEqual([]);
  });

  test('offers a draft when VS Code has no folder and recovers from a read error', async ({ page }) => {
    const errors = await openDiagrams(page, {
      prepare: (target) => target.evaluate(() => window.ledgerboardHarness.setDiagramTreeAvailable(false)),
    });
    await expect(home(page).locator('#studioHomeTitle')).toHaveText('Draw your first diagram');
    await expect(home(page).locator('[data-testid="home-new"]')).toBeVisible();
    await expect(home(page).locator('[data-testid="home-choose-folder"]')).toHaveCount(0);
    await expect(home(page).getByRole('button', { name: 'Open', exact: true })).toBeVisible();
    await expect(page.locator('#diagramsView .studio-btn--primary:visible')).toHaveCount(1);
    await expect(page.locator('#diagramsView').getByText(/without saving|not saved/i)).toHaveCount(0);
    await expect(page.locator('#diagramsView')).not.toContainText('written to disk');
    await homeBlank(page);
    await expect(page.locator('#studioSaveChip')).toHaveAttribute('data-status', 'draft');
    expect(errors).toEqual([]);

    await openDiagrams(page, {
      seed: libraryEntries(),
      prepare: (target) => target.evaluate(() => window.ledgerboardHarness.queueDiagramFailure('diagramTree', { message: 'The disk is not ready.' })),
    });
    await expect(home(page).locator('[data-testid="home-state-error"]')).toContainText('The disk is not ready.');
    await home(page).locator('[data-testid="home-retry"]').click();
    await expect.poll(() => cardNames(page)).toHaveLength(5);
  });

  test('stays usable at a narrow width with the sidebar as an overlay', async ({ page }) => {
    const errors = await openDiagrams(page, { seed: libraryEntries(), viewport: { width: 640, height: 820 } });
    await expect(page.locator('#diagramsView')).toHaveAttribute('data-narrow', 'true');
    await expect(tree(page)).toBeHidden();
    await expect(home(page).locator('[data-testid="home-new"]')).toBeVisible();
    const box = await card(page, 'Checkout flow.ledgerdraw').boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(640);
    await home(page).getByRole('button', { name: 'Folders', exact: true }).click();
    await expect(tree(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(tree(page)).toBeHidden();
    await home(page).getByRole('button', { name: /^Checkout flow Not on a ticket$/ }).click();
    await expect(page.locator('[data-testid="topbar-title"]')).toHaveText('Checkout flow');
    expect(errors).toEqual([]);
  });

  test('starts a new diagram with a shape picked on Home', async ({ page }) => {
    const errors = await openDiagrams(page, { seed: libraryEntries() });
    await page.locator('[data-testid="sidebar-tab-shapes"]').click();
    const note = page.locator('#studioShapesNote');
    await expect(note).toBeVisible();
    await expect(note).toHaveText('Pick a shape to start a new diagram with it.');
    const library = page.locator('#studioLibraryPanel');
    await expect(library).toHaveAttribute('aria-describedby', 'studioShapesNote');
    const rectangle = library.getByRole('button', { name: /^Rectangle\b/ }).first();
    await rectangle.click();

    await expect(home(page)).toBeHidden();
    await expect(page.locator('#studioTitleInput')).toBeFocused();
    await expect.poll(() => hostPaths(page)).toContain('Untitled diagram.ledgerdraw');
    const shapes = () => page.evaluate(() => {
      const state = window.LedgerBoardStudio.store.getState();
      return Object.values(state.document?.pages[state.pageId].objects ?? {}).map((object) => object.shape ?? object.kind);
    });
    await expect.poll(shapes).toEqual([expect.stringMatching(/rect/)]);
    await expect(note).toBeHidden();
    await expect.poll(async () => (await hostSource(page, 'Untitled diagram.ledgerdraw')) ?? '').toMatch(/rect/);
    await page.locator('#studioTitleInput').press('Enter');

    // On Home again, the keyboard path does the same with a different shape.
    await goHome(page);
    await page.locator('[data-testid="sidebar-tab-shapes"]').click();
    const ellipse = library.getByRole('button', { name: /^Ellipse\b/ }).first();
    await ellipse.focus();
    await page.keyboard.press('Enter');
    await expect(home(page)).toBeHidden();
    await expect.poll(() => hostPaths(page)).toContain('Untitled diagram 2.ledgerdraw');
    await expect.poll(shapes).toEqual([expect.stringMatching(/ellipse/)]);
    expect(errors).toEqual([]);
  });

  test('keeps the tree, top bar and Home text readable in the light and dark themes', async ({ page }) => {
    const errors = await openDiagrams(page, { seed: libraryEntries() });
    const chrome = '#studioSidebarTabs, #studioTreePanel, #studioTopbar, #studioHome';
    const readable = () => lowContrastText(page, chrome);
    await expect(card(page, 'Old sketch.ledger.json')).toBeVisible();
    for (const dark of [false, true]) {
      await page.evaluate((on) => document.body.classList.toggle('vscode-dark', on), dark);
      await expect.poll(readable).toEqual([]);
    }
    await openFromTree(page, 'Checkout flow');
    for (const dark of [false, true]) {
      await page.evaluate((on) => document.body.classList.toggle('vscode-dark', on), dark);
      await expect.poll(readable).toEqual([]);
    }
    expect(errors).toEqual([]);
  });
});

test.describe('Studio Home grouped diagrams', () => {
  test('groups the drawings by folder instead of replacing the gallery with a recent list', async ({ page }) => {
    const now = Date.UTC(2025, 2, 14, 12, 0, 0);
    const minute = 60_000;
    const hour = 60 * minute;
    await page.clock.setFixedTime(now);
    const entry = (path, name, modified) => ({ path, source: diagramSource(name.toLowerCase(), name), modified });
    const errors = await openDiagrams(page, { seed: [
      entry('Alpha.ledgerdraw', 'Alpha', now - 30 * 24 * hour),
      entry('Beta.ledgerdraw', 'Beta', now - 2 * hour),
      entry('Plans/Gamma.ledgerdraw', 'Gamma', now - 5 * minute),
      entry('Plans/Delta.ledgerdraw', 'Delta', now - 26 * hour),
      entry('Plans/Later/Epsilon.ledgerdraw', 'Epsilon', now - 3 * 24 * hour),
      entry('Zeta.ledgerdraw', 'Zeta', now - 20_000),
    ] });
    await expect(home(page).getByTestId('home-card')).toHaveCount(6);
    await expect(home(page).locator('[data-section="recent"]')).toHaveCount(0);
    await expect(home(page).locator('.studio-home__section-title')).toHaveText(['Top level', 'Plans', 'Plans/Later']);
    await expect(home(page).locator('[data-section="top"] .studio-home__card-name')).toHaveText(['Alpha', 'Beta', 'Zeta']);
    await home(page).getByRole('button', { name: /^Gamma Not on a ticket$/ }).click();
    await expect(home(page)).toBeHidden();
    expect(await openPath(page)).toBe('Plans/Gamma.ledgerdraw');
    expect(errors).toEqual([]);
  });

  test('keeps a small folder grouped without a recent section', async ({ page }) => {
    const errors = await openDiagrams(page, { seed: libraryEntries().slice(0, 4).map((item, index) => ({ ...item, modified: Date.UTC(2025, 0, 1 + index) })) });
    await expect(home(page).getByTestId('home-card')).toHaveCount(4);
    await expect(home(page).locator('[data-section="recent"]')).toHaveCount(0);
    expect(errors).toEqual([]);
  });
});

test.describe('Studio Home in the web app', () => {
  test('chooses a folder, lists its diagrams and deletes one permanently', async ({ page }) => {
    const errors = watchErrors(page);
    await page.addInitScript((source) => {
      window.FileSystemDirectoryHandle.prototype.queryPermission = async () => 'granted';
      window.FileSystemDirectoryHandle.prototype.requestPermission = async () => 'granted';
      window.showDirectoryPicker = async () => {
        const origin = await navigator.storage.getDirectory();
        const root = await origin.getDirectoryHandle('chosen', { create: true });
        const folder = await root.getDirectoryHandle('diagrams', { create: true });
        const handle = await folder.getFileHandle('Roadmap.ledgerdraw', { create: true });
        const writable = await handle.createWritable();
        await writable.write(source);
        await writable.close();
        return root;
      };
    }, diagramSource('roadmap', 'Roadmap'));
    await page.goto('/?standalone#diagrams');
    await page.locator('#startDiagramsLink').click();
    await expect(home(page).locator('#studioHomeTitle')).toHaveText('Draw your first diagram');
    await expect(home(page).locator('[data-testid="home-try-draft"]')).toHaveCount(0);
    await expect(page.locator('#diagramsView .studio-btn--primary:visible')).toHaveCount(1);
    await expect(home(page).locator('[data-testid="home-new"]')).toHaveClass(/studio-btn--primary/);
    await expect(page.locator('#diagramsView').getByText(/without saving|not saved/i)).toHaveCount(0);
    await expect(page.locator('#diagramsView')).not.toContainText('written to disk');
    await expect(page.locator('#diagramsView').getByText(/saves?\b.*\b(as you|automatically)/i)).toHaveCount(0);
    await homeOpen(page, 'Open a project', '#projectPlaceComputer');
    await expect.poll(() => cardNames(page)).toEqual(['Roadmap']);
    await expect(card(page, 'Roadmap.ledgerdraw')).toHaveAttribute('data-thumb', 'drawing');

    await home(page).getByRole('button', { name: 'Actions for Roadmap', exact: true }).click();
    await menuItem(page, 'Delete…').click();
    await expect(dialog(page)).toContainText('This permanently deletes “Roadmap” from your folder. This cannot be undone.');
    await dialog(page).getByRole('button', { name: 'Delete permanently' }).click();
    await expect(home(page).locator('#studioHomeTitle')).toHaveText('Draw your first diagram');
    expect(await page.evaluate(async () => {
      const origin = await navigator.storage.getDirectory();
      const folder = await (await origin.getDirectoryHandle('chosen')).getDirectoryHandle('diagrams');
      const names = [];
      for await (const name of folder.keys()) names.push(name);
      return names;
    })).toEqual([]);
    expect(errors).toEqual([]);
  });
});
