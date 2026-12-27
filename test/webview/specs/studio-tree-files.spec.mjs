import { expect, test } from '@playwright/test';

import {
  authorizeDiagramFolder, installDiagramFolder, readDiagramFolder, seedDiagramFolder,
} from '../../fixtures/diagram-folder-fixture.mjs';
import {
  blankFromDialog, diagramSource, dialog, homeBlank, hostPaths, hostSource, libraryEntries, menuCheckbox, menuItem, openDiagrams, openFromTree as openTree, openPath,
  parseDiagram, tree, treeItem, treeNames,
} from './studio-chrome-fixture.mjs';

const ALL_ROWS = ['Architecture, folder', 'Data model', 'Services', 'Onboarding, folder', 'Signup', 'Checkout flow', 'Old sketch'];

async function showFolders(page) {
  if (await tree(page).isVisible()) return;
  await page.getByTestId('topbar-more').click();
  await menuItem(page, 'Folders').click();
}

async function openFromTree(page, name) {
  await openTree(page, name);
  await showFolders(page);
}

/** Drags a tree row with the pointer and drops it over `target`, which may only appear once the drag starts. */
async function dragRow(page, source, target) {
  const box = await source.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 12, { steps: 3 });
  await expect(tree(page).locator('[data-testid="studio-tree"]')).toHaveAttribute('data-dragging', /file|folder/);
  const end = await target.boundingBox();
  await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, { steps: 4 });
  await page.mouse.up();
}

test.describe('Studio diagram tree', () => {
  test('lists folders before diagrams, opens a diagram with one click and marks it current', async ({ page }) => {
    const errors = await openDiagrams(page, { seed: libraryEntries() });
    await expect.poll(() => treeNames(page)).toEqual(ALL_ROWS);
    await expect(tree(page).locator('#studioTreeTitle')).toContainText('Diagrams');
    await expect(treeItem(page, 'Old sketch').locator('.studio-tree__badge')).toHaveText('Older format');
    await expect(treeItem(page, 'Old sketch').locator('.studio-tree__badge')).toHaveAttribute('title', /\.ledger\.json.*new format/);
    await expect(tree(page).getByRole('treeitem')).toHaveCount(7);
    await expect(tree(page).locator('[role="treeitem"][tabindex="0"]')).toHaveCount(1);
    await expect(treeItem(page, 'Services')).toHaveAttribute('aria-level', '2');

    await openFromTree(page, 'Services');
    await expect(treeItem(page, 'Services')).toHaveAttribute('aria-current', 'page');
    await expect(page.locator('[data-testid="topbar-crumbs"]')).toHaveText('Architecture');
    expect(await openPath(page)).toBe('Architecture/Services.ledgerdraw');

    await openFromTree(page, 'Checkout flow');
    await expect(treeItem(page, 'Services')).not.toHaveAttribute('aria-current', 'page');
    await expect(treeItem(page, 'Checkout flow')).toHaveAttribute('aria-current', 'page');
    expect(errors).toEqual([]);
  });

  test('creates diagrams and folders from the header and renames them in place', async ({ page }) => {
    const errors = await openDiagrams(page, { seed: libraryEntries() });
    await tree(page).locator('[data-testid="tree-new-diagram"]').click();
    await blankFromDialog(page);
    const title = page.locator('[data-testid="topbar-title-input"]');
    await expect(title).toBeFocused();
    await expect(title).toHaveValue('Untitled diagram');
    await expect.poll(() => hostPaths(page)).toContain('Untitled diagram.ledgerdraw');
    await title.fill('Payments');
    await title.press('Enter');
    await expect(page.locator('[data-testid="topbar-title"]')).toHaveText('Payments');
    await expect.poll(() => hostPaths(page)).toContain('Payments.ledgerdraw');
    await showFolders(page);
    await expect(treeItem(page, 'Payments')).toHaveAttribute('aria-current', 'page');
    expect(await hostPaths(page)).not.toContain('Untitled diagram.ledgerdraw');

    await tree(page).locator('[data-testid="tree-new-folder"]').click();
    const rename = tree(page).locator('[data-testid="tree-rename-input"]');
    await expect(rename).toBeFocused();
    await expect(rename).toHaveValue('New folder');
    await rename.fill('Billing');
    await rename.press('Enter');
    await expect(treeItem(page, 'Billing, folder')).toBeFocused();
    await expect.poll(() => hostPaths(page)).toContain('Billing');

    await treeItem(page, 'Signup').focus();
    await page.keyboard.press('F2');
    await expect(rename).toHaveValue('Signup');
    await rename.fill('Sign/up');
    await rename.press('Enter');
    await expect(tree(page).locator('.studio-tree__rename-error')).toBeVisible();
    await expect(rename).toHaveAttribute('aria-invalid', 'true');
    await rename.fill('Sign up');
    await expect(tree(page).locator('.studio-tree__rename-error')).toHaveCount(0);
    await rename.press('Enter');
    await expect(treeItem(page, 'Sign up')).toBeFocused();
    expect(await hostPaths(page)).toContain('Onboarding/Sign up.ledgerdraw');

    await page.keyboard.press('F2');
    await rename.fill('Discarded');
    await rename.press('Escape');
    await expect(treeItem(page, 'Sign up')).toBeFocused();
    expect(await hostPaths(page)).not.toContain('Onboarding/Discarded.ledgerdraw');
    expect(errors).toEqual([]);
  });

  test('refuses a name that already exists beside the renamed diagram', async ({ page }) => {
    await openDiagrams(page, { seed: libraryEntries() });
    await treeItem(page, 'Services').focus();
    await page.keyboard.press('F2');
    const rename = tree(page).locator('[data-testid="tree-rename-input"]');
    await rename.fill('data MODEL');
    await rename.press('Enter');
    await expect(tree(page).locator('.studio-tree__rename-error')).toHaveText('A diagram with this name already exists in this folder.');
    await rename.press('Escape');
    expect(await hostPaths(page)).toContain('Architecture/Services.ledgerdraw');
  });

  test('moves diagrams by dragging and from the menu, keeping the open diagram on its new path', async ({ page }) => {
    const errors = await openDiagrams(page, { seed: libraryEntries() });
    await openFromTree(page, 'Checkout flow');

    await dragRow(page, treeItem(page, 'Checkout flow'), treeItem(page, 'Onboarding, folder'));
    await expect.poll(() => hostPaths(page)).toContain('Onboarding/Checkout flow.ledgerdraw');
    await expect.poll(() => openPath(page)).toBe('Onboarding/Checkout flow.ledgerdraw');
    await expect(page.locator('[data-testid="topbar-crumbs"]')).toHaveText('Onboarding');
    await expect(treeItem(page, 'Checkout flow')).toHaveAttribute('aria-level', '2');
    await expect(tree(page).locator('.is-drop-target')).toHaveCount(0);

    await dragRow(page, treeItem(page, 'Checkout flow'), tree(page).locator('[data-testid="tree-root-drop"]'));
    await expect.poll(() => openPath(page)).toBe('Checkout flow.ledgerdraw');

    await treeItem(page, 'Data model').click({ button: 'right' });
    await menuItem(page, 'Move to').click();
    await menuCheckbox(page, 'Onboarding').click();
    await expect.poll(() => hostPaths(page)).toContain('Onboarding/Data model.ledgerdraw');

    await treeItem(page, 'Onboarding, folder').focus();
    await page.keyboard.press('Shift+F10');
    await menuItem(page, 'Move to').click();
    await menuCheckbox(page, 'Architecture').click();
    await expect.poll(() => hostPaths(page)).toContain('Architecture/Onboarding/Signup.ledgerdraw');
    expect(await openPath(page)).toBe('Checkout flow.ledgerdraw');
    expect(errors).toEqual([]);
  });

  test('duplicates with Ctrl+D and deletes only after confirmation', async ({ page }) => {
    const errors = await openDiagrams(page, { seed: libraryEntries() });
    await treeItem(page, 'Services').focus();
    await page.keyboard.press('Control+d');
    await expect(treeItem(page, 'Services copy')).toBeFocused();
    const copy = parseDiagram(await hostSource(page, 'Architecture/Services copy.ledgerdraw'));
    const original = parseDiagram(await hostSource(page, 'Architecture/Services.ledgerdraw'));
    expect(copy.title).toBe('Services copy');
    expect(copy.id).not.toBe(original.id);
    expect(copy.pages).toEqual(original.pages);

    await page.keyboard.press('Delete');
    await expect(dialog(page)).toContainText('This moves the diagram “Services copy” to the trash.');
    await dialog(page).getByRole('button', { name: 'Cancel' }).click();
    await expect(treeItem(page, 'Services copy')).toBeFocused();
    expect(await hostPaths(page)).toContain('Architecture/Services copy.ledgerdraw');

    await page.keyboard.press('Delete');
    await dialog(page).getByRole('button', { name: 'Move to trash' }).click();
    await expect(treeItem(page, 'Services copy')).toHaveCount(0);
    expect(await hostPaths(page)).not.toContain('Architecture/Services copy.ledgerdraw');
    await expect(tree(page).locator('[role="treeitem"]:focus')).toHaveCount(1);
    await expect(page.locator('#studioAnnouncer')).toHaveText('Services copy moved to the trash.');

    await openFromTree(page, 'Signup');
    await treeItem(page, 'Onboarding, folder').click({ button: 'right' });
    await menuItem(page, 'Move to trash…').click();
    await expect(dialog(page)).toContainText('This moves the folder “Onboarding” and its 1 diagram to the trash.');
    await dialog(page).getByRole('button', { name: 'Move to trash' }).click();
    await expect(page.locator('#studioHome')).toBeVisible();
    await expect(treeItem(page, 'Onboarding, folder')).toHaveCount(0);
    expect(await hostPaths(page)).not.toContain('Onboarding/Signup.ledgerdraw');
    expect(errors).toEqual([]);
  });

  test('deletes with Delete or Ctrl+Backspace and shows both shortcuts in the row menu', async ({ page }) => {
    const errors = await openDiagrams(page, { seed: libraryEntries() });
    await treeItem(page, 'Signup').click({ button: 'right' });
    await expect(menuItem(page, 'Duplicate').locator('.studio-menu-shortcut')).toHaveText('Ctrl+D');
    await expect(menuItem(page, 'Move to trash…').locator('.studio-menu-shortcut')).toHaveText('Del');
    await page.keyboard.press('Escape');

    await treeItem(page, 'Signup').focus();
    await page.keyboard.press('Control+Backspace');
    await expect(dialog(page)).toContainText('This moves the diagram “Signup” to the trash.');
    await dialog(page).getByRole('button', { name: 'Cancel' }).click();
    await expect(treeItem(page, 'Signup')).toBeFocused();
    await page.keyboard.press('Backspace');
    await expect(dialog(page)).toHaveCount(0);
    expect(await hostPaths(page)).toContain('Onboarding/Signup.ledgerdraw');
    expect(errors).toEqual([]);
  });

  test('renames and moves a folder together with files LedgerBoard does not manage', async ({ page }) => {
    const errors = await openDiagrams(page, {
      seed: [
        { path: 'Notes/Plan.ledgerdraw', source: diagramSource('plan', 'Plan') },
        { path: 'Notes/readme.txt', source: 'keep me', unmanaged: true },
        { path: 'Projects' },
      ],
    });
    const others = () => page.evaluate(() => window.ledgerboardHarness.diagramTree()
      .filter((entry) => entry.type === 'other').map((entry) => [entry.path, entry.source]));
    await expect.poll(others).toEqual([['Notes/readme.txt', 'keep me']]);

    await treeItem(page, 'Notes, folder').focus();
    await page.keyboard.press('F2');
    const rename = tree(page).locator('[data-testid="tree-rename-input"]');
    await rename.fill('Archive');
    await rename.press('Enter');
    await expect(treeItem(page, 'Archive, folder')).toBeFocused();
    await expect.poll(others).toEqual([['Archive/readme.txt', 'keep me']]);
    expect(await hostPaths(page)).toEqual(expect.arrayContaining(['Archive', 'Archive/Plan.ledgerdraw', 'Projects']));
    expect((await hostPaths(page)).filter((path) => path.startsWith('Notes'))).toEqual([]);

    await page.keyboard.press('Shift+F10');
    await menuItem(page, 'Move to').click();
    await menuCheckbox(page, 'Projects').click();
    await expect.poll(others).toEqual([['Projects/Archive/readme.txt', 'keep me']]);
    await expect.poll(() => hostPaths(page)).toContain('Projects/Archive/Plan.ledgerdraw');
    expect((await hostPaths(page)).filter((path) => path.startsWith('Archive') || path.startsWith('Notes'))).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('never calls a folder without diagrams empty and keeps it when the host refuses to delete it', async ({ page }) => {
    const errors = await openDiagrams(page, { seed: [...libraryEntries(), { path: 'Notes' }, { path: 'Archive/2024' }] });
    await treeItem(page, 'Notes, folder').focus();
    await page.keyboard.press('Delete');
    await expect(dialog(page)).toContainText('This moves the folder “Notes” to the trash. It has no diagrams. '
      + 'If it holds other files, LedgerBoard will not delete it.');
    await expect(dialog(page)).not.toContainText(/empty/i);

    const refusal = 'Notes holds files that are not diagrams, so nothing was deleted.';
    await page.evaluate((message) => window.ledgerboardHarness.queueDiagramFailure('diagramDelete', { code: 'unmanaged', message }), refusal);
    await dialog(page).getByRole('button', { name: 'Move to trash' }).click();
    await expect(page.locator('#toastRegion .toast[data-tone="error"]')).toHaveText(refusal);
    await expect(treeItem(page, 'Notes, folder')).toBeFocused();
    expect(await hostPaths(page)).toContain('Notes');

    await treeItem(page, 'Archive, folder').focus();
    await page.keyboard.press('Delete');
    await expect(dialog(page)).toContainText('This moves the folder “Archive” and its 1 subfolder to the trash. It has no diagrams.');
    await dialog(page).getByRole('button', { name: 'Cancel' }).click();
    // The dialog hands focus back to its row; wait for that before moving on.
    await expect(treeItem(page, 'Archive, folder')).toBeFocused();
    await treeItem(page, 'Architecture, folder').focus();
    await page.keyboard.press('Delete');
    await expect(dialog(page)).toContainText('and its 2 diagrams to the trash. If it also holds other files, LedgerBoard will not delete it.');
    await dialog(page).getByRole('button', { name: 'Cancel' }).click();
    expect(errors).toEqual([]);
  });

  test('filters by name and moves through rows with the keyboard', async ({ page }) => {
    const errors = await openDiagrams(page, { seed: libraryEntries() });
    const search = tree(page).getByRole('searchbox', { name: 'Search diagrams' });
    await search.fill('serv');
    await expect.poll(() => treeNames(page)).toEqual(['Architecture, folder', 'Services']);
    await search.fill('zzz');
    await expect(tree(page)).toContainText('No matches');
    await tree(page).locator('[data-testid="tree-clear-search"]').click();
    await expect(search).toHaveValue('');
    await expect(search).toBeFocused();
    await expect.poll(() => treeNames(page)).toEqual(ALL_ROWS);
    await search.fill('sign');
    await search.press('Escape');
    await expect(search).toHaveValue('');

    await treeItem(page, 'Architecture, folder').focus();
    await page.keyboard.press('ArrowDown');
    await expect(treeItem(page, 'Data model')).toBeFocused();
    await page.keyboard.press('End');
    await expect(treeItem(page, 'Old sketch')).toBeFocused();
    await page.keyboard.press('Home');
    await expect(treeItem(page, 'Architecture, folder')).toBeFocused();
    await page.keyboard.press('ArrowLeft');
    await expect(treeItem(page, 'Architecture, folder')).toHaveAttribute('aria-expanded', 'false');
    await expect(treeItem(page, 'Services')).toHaveCount(0);
    await page.keyboard.press('ArrowRight');
    await expect(treeItem(page, 'Services')).toBeVisible();
    await page.keyboard.press('ArrowRight');
    await expect(treeItem(page, 'Data model')).toBeFocused();
    await page.keyboard.press('ArrowLeft');
    await expect(treeItem(page, 'Architecture, folder')).toBeFocused();
    await page.keyboard.press('c');
    await expect(treeItem(page, 'Checkout flow')).toBeFocused();
    await expect(tree(page).locator('[role="treeitem"][tabindex="0"]')).toHaveCount(1);
    await page.keyboard.press('Enter');
    await expect(page.locator('[data-testid="topbar-title"]')).toHaveText('Checkout flow');
    expect(errors).toEqual([]);
  });

  test('remembers collapsed folders after a reload', async ({ page }) => {
    await openDiagrams(page, { seed: libraryEntries() });
    await treeItem(page, 'Architecture, folder').locator('[data-role="twisty"]').click();
    await expect(treeItem(page, 'Architecture, folder')).toHaveAttribute('aria-expanded', 'false');
    await openDiagrams(page, { seed: libraryEntries() });
    await expect.poll(() => treeNames(page)).toEqual(['Architecture, folder', 'Onboarding, folder', 'Signup', 'Checkout flow', 'Old sketch']);
  });

  test('follows files that change on disk while the view is open', async ({ page }) => {
    await openDiagrams(page, { seed: libraryEntries() });
    await page.evaluate((source) => window.ledgerboardHarness.writeDiagramTreeExternally('Later.ledgerdraw', source),
      diagramSource('later', 'Later'));
    await expect(treeItem(page, 'Later')).toBeVisible();
    await page.evaluate(() => window.ledgerboardHarness.removeDiagramTreeExternally('Architecture'));
    await expect(treeItem(page, 'Architecture, folder')).toHaveCount(0);
  });

  test('shortens long names with an ellipsis instead of scrolling the tree sideways', async ({ page }) => {
    const long = 'Payments gateway with a rather long descriptive name';
    await openDiagrams(page, { seed: [...libraryEntries(), { path: `Architecture/${long}.ledgerdraw`, source: diagramSource('pay', long) }] });
    await openFromTree(page, long);
    const row = treeItem(page, long);
    const fits = () => row.evaluate((node) => {
      const body = node.closest('.studio-tree__body');
      const label = node.querySelector('.studio-tree__label');
      return {
        rowInside: node.getBoundingClientRect().right <= body.getBoundingClientRect().right,
        scrolled: body.scrollLeft,
        truncated: label.scrollWidth > label.clientWidth,
      };
    });
    await expect.poll(fits).toEqual({ rowInside: true, scrolled: 0, truncated: true });
    await row.hover();
    await expect.poll(fits).toEqual({ rowInside: true, scrolled: 0, truncated: true });
    await expect(row).toHaveAttribute('title', new RegExp(long));
  });
});

test.describe('Studio diagram tree states', () => {
  test('stays quiet in an empty folder beside Home and creates from its header', async ({ page }) => {
    const errors = await openDiagrams(page);
    await expect(tree(page)).toContainText('No diagrams yet');
    // Home owns the call to action, so the tree does not repeat it.
    await expect(tree(page).locator('.studio-tree__state button')).toHaveCount(0);
    await expect(tree(page).locator('.studio-tree__state')).toHaveText('No diagrams yetDiagrams you create appear here.');
    await tree(page).locator('[data-testid="tree-new-diagram"]').click();
    await blankFromDialog(page);
    await expect.poll(() => hostPaths(page)).toEqual(['Untitled diagram.ledgerdraw']);
    await expect(page.locator('[data-testid="topbar-title-input"]')).toBeFocused();
    expect(errors).toEqual([]);
  });

  test('explains the missing VS Code folder while Home offers the draft', async ({ page }) => {
    const errors = await openDiagrams(page, {
      prepare: (target) => target.evaluate(() => window.ledgerboardHarness.setDiagramTreeAvailable(false)),
    });
    await expect(tree(page)).toContainText('Open a folder to keep diagrams');
    await expect(tree(page).locator('[data-testid="tree-new-folder"]')).toBeDisabled();
    await expect(tree(page).locator('.studio-tree__state button')).toHaveCount(0);
    await expect(tree(page).locator('.studio-tree__state')).not.toContainText('null');
    await homeBlank(page);
    await expect(page.locator('#studioSaveChip')).toHaveAttribute('data-status', 'draft');
    await expect(page.locator('#studioSaveChip')).toContainText('Draft — not saved yet');
    await expect(tree(page)).toContainText('Open a folder to keep diagrams');
    await expect(tree(page).locator('.studio-tree__state button')).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('reports a folder that cannot be read and recovers on retry', async ({ page }) => {
    await openDiagrams(page, {
      seed: libraryEntries(),
      prepare: (target) => target.evaluate(() => window.ledgerboardHarness.queueDiagramFailure('diagramTree', { message: 'The disk is not ready.' })),
    });
    await expect(tree(page)).toContainText('Couldn’t read your diagrams');
    await expect(tree(page)).toContainText('The disk is not ready.');
    await tree(page).locator('[data-testid="tree-retry"]').click();
    await expect.poll(() => treeNames(page)).toEqual(ALL_ROWS);
  });

  test('says when the folder holds more diagrams than it can list', async ({ page }) => {
    await openDiagrams(page, {
      seed: libraryEntries(),
      prepare: (target) => target.evaluate(() => window.ledgerboardHarness.setDiagramTreeEntryLimit(3)),
    });
    await expect(tree(page).locator('.studio-tree__notice')).toContainText('Some diagrams are not listed');
  });

  test('offers a project place after a standalone diagram is saved in this browser', async ({ page }) => {
    await page.goto('/?standalone#diagrams');
    await page.locator('#startDiagramsLink').click();
    await expect(tree(page)).toContainText('Choose a folder to keep your diagrams');
    await expect(tree(page).locator('.studio-tree__state button')).toHaveCount(0);
    await expect(tree(page).locator('.studio-tree__state')).not.toContainText('null');
    await homeBlank(page);
    await expect(page.locator('#studioSaveChip')).toHaveAttribute('data-status', 'saved');
    await expect(page.locator('#draftSaveShortcut')).toBeVisible();
    await showFolders(page);
    await expect(tree(page).getByRole('treeitem', { name: 'Untitled diagram', exact: true })).toBeVisible();
    await expect(tree(page).locator('[data-testid="tree-choose-folder"]')).toHaveCount(0);
    await expect(tree(page).locator('[data-testid="tree-try-draft"]')).toHaveCount(0);
  });
});

test.describe('Studio diagram tree on the web app’s real folder', () => {
  for (const move of [true, false]) {
    test(`carries other files when a folder is renamed and moved${move ? '' : ' without FileSystemHandle.move()'}`, async ({ page }) => {
      await installDiagramFolder(page, { move });
      await page.goto('/?standalone');
      await seedDiagramFolder(page, [
        { path: 'Notes/Plan.ledgerdraw', source: diagramSource('plan', 'Plan') },
        { path: 'Notes/readme.txt', source: 'keep me' },
        { path: 'Projects' },
      ]);
      await authorizeDiagramFolder(page);
      // Without move() the host copies and then removes, so a snapshot taken mid-way can miss an entry.
      const snapshot = () => readDiagramFolder(page).catch((error) => {
        if (/NotFoundError/.test(error.message)) return 'changing';
        throw error;
      });
      await page.evaluate(() => { window.location.hash = 'diagrams'; });
      const home = page.locator('#studioHome');
      await expect(home).toBeVisible();
      await home.getByRole('button', { name: 'Folders', exact: true }).click();
      await treeItem(page, 'Notes, folder').focus();
      await page.keyboard.press('F2');
      const rename = tree(page).locator('[data-testid="tree-rename-input"]');
      await rename.fill('Archive');
      await rename.press('Enter');
      await expect(treeItem(page, 'Archive, folder')).toBeFocused();
      await expect.poll(snapshot).toEqual([
        ['Archive', null],
        ['Archive/Plan.ledgerdraw', diagramSource('plan', 'Plan')],
        ['Archive/readme.txt', 'keep me'],
        ['Projects', null],
      ]);

      await page.keyboard.press('Shift+F10');
      await menuItem(page, 'Move to').click();
      await menuCheckbox(page, 'Projects').click();
      await expect.poll(snapshot).toEqual([
        ['Projects', null],
        ['Projects/Archive', null],
        ['Projects/Archive/Plan.ledgerdraw', diagramSource('plan', 'Plan')],
        ['Projects/Archive/readme.txt', 'keep me'],
      ]);
      await expect(page.locator('#toastRegion .toast[data-tone="error"]')).toHaveCount(0);
    });
  }
});
