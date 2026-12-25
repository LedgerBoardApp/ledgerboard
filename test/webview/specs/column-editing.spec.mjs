import { expect, test } from '@playwright/test';

import { boardSource, openBoard, saveNow, showBoardAction } from './helpers.mjs';

const configSource = (page) => page.evaluate(() => window.ledgerboardHarness.configSource());

test.describe('direct column header editing', () => {
  test('renames a column from the board with keyboard confirmation and persists both sources', async ({ page }) => {
    await openBoard(page);

    const title = page.getByRole('button', { name: 'Edit Inbox column name' });
    await expect(title.locator('.column-edit-cue')).toBeVisible();
    await expect(title.locator('.column-edit-cue')).toHaveAttribute('aria-hidden', 'true');
    await expect(title.locator('.column-edit-cue')).toHaveText('');
    await title.focus();
    await page.keyboard.press('Enter');

    const editor = page.getByRole('textbox', { name: 'Edit Inbox column name' });
    await expect(editor).toBeFocused();
    await expect(editor).toHaveValue('Inbox');
    await expect(page.getByRole('button', { name: 'Save column name' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Cancel column name edit' })).toBeVisible();
    await expect(page.locator('.column-edit-shortcut')).toHaveText('Enter to save · Esc to cancel');
    await editor.fill('Capture');
    await page.keyboard.press('Enter');

    await expect(page.locator('.kanban-column[data-column="inbox"] h2')).toHaveText('Capture');
    await expect(page.locator('.kanban-column[data-column="inbox"] .kanban-card')).toHaveCount(2);
    await showBoardAction(page, '#boardSettingsButton');
    await expect(page.locator('#boardSettingsButton')).toBeVisible();
    await page.keyboard.press('Escape');
    await saveNow(page);

    expect(await boardSource(page)).toContain('## Capture <!-- ledgerboard-column:inbox -->');
    expect(await configSource(page)).toContain('"name": "Capture"');

    await page.evaluate(() => window.ledgerboardHarness.externalChange('KANBAN-CONFIG.md'));
    await expect(page.locator('.kanban-column[data-column="inbox"] h2')).toHaveText('Capture');
    await expect(page.locator('[data-card-id="AO-001"]')).toBeVisible();
  });

  test('confirms a mouse edit when focus leaves the field and keeps mobile labels in sync', async ({ page }) => {
    await openBoard(page);

    await page.getByRole('button', { name: 'Edit Doing column name' }).click();
    const editor = page.getByRole('textbox', { name: 'Edit Doing column name' });
    await editor.fill('In progress');
    await editor.blur();

    await expect(page.locator('.kanban-column[data-column="doing"] h2')).toHaveText('In progress');
    await expect(page.locator('.mobile-column-tab').filter({ hasText: 'In progress' })).toHaveCount(1);
    await expect(page.locator('.kanban-column[data-column="doing"] .kanban-card')).toHaveCount(1);
  });

  for (const width of [1280, 1024, 390]) {
    test(`the column editor stays inside its lane without moving cards at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 720 });
      await openBoard(page);
      const column = page.locator('.kanban-column[data-column="next"]');
      const title = column.getByRole('button', { name: 'Edit Next column name' });
      if (width === 390) await page.locator('.mobile-column-tab[data-column="next"]').click();
      await title.scrollIntoViewIfNeeded();
      const before = await column.evaluate((node) => {
        const rect = node.getBoundingClientRect();
        return {
          width: rect.width, left: rect.left, right: rect.right,
          header: node.querySelector('.column-header').getBoundingClientRect().height,
          title: node.querySelector('.column-title-edit').getBoundingClientRect().height,
          cards: node.querySelector('.card-list').getBoundingClientRect().top,
        };
      });
      await title.focus();
      await page.keyboard.press('Enter');
      const input = column.getByRole('textbox', { name: 'Edit Next column name' });
      await expect(input).toBeFocused();
      const after = await column.evaluate((node) => {
        const rect = node.getBoundingClientRect();
        const field = node.querySelector('.column-header-edit').getBoundingClientRect();
        const actions = node.querySelector('.column-edit-actions').getBoundingClientRect();
        const editor = node.querySelector('.column-title-editor').getBoundingClientRect();
        const status = node.querySelector('.column-status').getBoundingClientRect();
        const header = node.querySelector('.column-header').getBoundingClientRect();
        const cards = node.querySelector('.card-list').getBoundingClientRect();
        return {
          width: rect.width, left: rect.left, right: rect.right,
          header: header.height, title: field.height, cards: cards.top,
          field: { left: field.left, right: field.right, width: field.width },
          actions: { left: actions.left, right: actions.right },
          editor: { left: editor.left, right: editor.right },
          status: { right: status.right },
          edge: rect.right, headerEdge: header.right, cardsEdge: cards.right,
        };
      });
      expect(after.width).toBeCloseTo(before.width, 0);
      expect(after.left).toBeCloseTo(before.left, 0);
      expect(after.right).toBeCloseTo(before.right, 0);
      expect(after.headerEdge).toBeLessThanOrEqual(after.edge);
      expect(after.cardsEdge).toBeLessThanOrEqual(after.edge);
      expect(after.field.width).toBeGreaterThan(75);
      expect(after.field.left).toBeGreaterThan(after.status.right);
      expect(after.field.right).toBeLessThan(after.actions.left);
      expect(after.actions.right).toBeLessThanOrEqual(after.edge);
      expect(after.actions.right).toBeGreaterThan(after.edge - 20);
      expect(after.editor.right).toBeLessThanOrEqual(after.edge);
      expect(after.editor.left).toBeGreaterThan(after.status.right);
      expect(after.header).toBeCloseTo(before.header, 0);
      expect(after.title).toBeCloseTo(before.title, 0);
      expect(after.cards).toBeCloseTo(before.cards, 0);
      await expect(input).toHaveAttribute('title', 'Enter to save · Esc to cancel');
      await expect(column.locator('.column-edit-shortcut')).toBeHidden();
      await expect(column.locator('.column-count')).toBeHidden();
      await expect(column.locator('.column-add-button')).toBeHidden();
      await expect(column.locator('.column-status')).toBeVisible();
    });
  }

  test('a redraw preserves the focused column name and its selection', async ({ page }) => {
    await openBoard(page);
    await page.getByRole('button', { name: 'Edit Inbox column name' }).click();
    const editor = page.getByRole('textbox', { name: 'Edit Inbox column name' });
    await editor.fill('Capture queue');
    await editor.evaluate((input) => input.setSelectionRange(2, 8, 'backward'));
    await page.evaluate(() => {
      const filter = document.getElementById('priorityFilter');
      filter.value = 'P2';
      filter.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await expect(page.locator('#filterSummary')).toContainText('P2');
    await expect(editor).toBeFocused();
    expect(await editor.evaluate((input) => [input.selectionStart, input.selectionEnd, input.selectionDirection])).toEqual([2, 8, 'backward']);
    await page.keyboard.type('X');
    await expect(editor).toHaveValue('CaXqueue');
    await page.keyboard.press('Escape');
    await expect(page.locator('.kanban-column[data-column="inbox"] h2')).toHaveText('Inbox');
  });

  test('cancels without dirtying the board and recovers from an invalid name', async ({ page }) => {
    await openBoard(page);

    await page.getByRole('button', { name: 'Edit Inbox column name' }).click();
    let editor = page.getByRole('textbox', { name: 'Edit Inbox column name' });
    await editor.fill('Temporary');
    await page.keyboard.press('Escape');

    await expect(page.locator('.kanban-column[data-column="inbox"] h2')).toHaveText('Inbox');
    await expect(page.locator('#unsavedIndicator')).toBeHidden();
    await expect(page.getByRole('button', { name: 'Edit Inbox column name' })).toBeFocused();

    await page.getByRole('button', { name: 'Edit Inbox column name' }).click();
    editor = page.getByRole('textbox', { name: 'Edit Inbox column name' });
    await editor.fill('Next');
    await page.keyboard.press('Enter');

    await expect(editor).toHaveAttribute('aria-invalid', 'true');
    await expect(page.locator('#columnEditValidationMessage')).toContainText(
      'Column names must be unique without regard to case.',
    );
    await expect(page.locator('.toast[data-tone="error"]').last()).toContainText(
      'Column names must be unique without regard to case.',
    );
    await expect(editor).toHaveValue('Next');

    await editor.fill('Capture');
    await page.keyboard.press('Enter');
    await expect(page.locator('.kanban-column[data-column="inbox"] h2')).toHaveText('Capture');
  });
});
