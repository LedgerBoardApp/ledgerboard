import { expect, test } from '@playwright/test';

import { boardAction, boardSource, columnCardIds, historySource, openBoard, openCardDialog, saveNow, waitForSaved } from './helpers.mjs';

test.describe('card editing', () => {
  test('places the first pointer-invoked action menu beside the pointer', async ({ page }) => {
    await page.setViewportSize({ width: 1100, height: 900 });
    await openBoard(page);
    const scrollLeft = await page.locator('#boardCanvas').evaluate((canvas) => {
      canvas.scrollLeft = canvas.scrollWidth;
      return canvas.scrollLeft;
    });
    expect(scrollLeft).toBeGreaterThan(0);

    const card = page.locator('[data-card-id="AO-006"]');
    const cardBounds = await card.boundingBox();
    if (!cardBounds) {
      throw new Error('AO-006 was not rendered for the context-menu positioning test.');
    }
    const pointer = {
      x: Math.round(cardBounds.x + cardBounds.width / 2),
      y: Math.round(cardBounds.y + cardBounds.height / 2),
    };

    await card.click({
      button: 'right',
      position: {
        x: Math.round(cardBounds.width / 2),
        y: Math.round(cardBounds.height / 2),
      },
    });

    const menu = page.locator('#cardActionMenu');
    await expect(menu).toBeVisible();
    const menuBounds = await menu.boundingBox();
    if (!menuBounds) {
      throw new Error('The visible action menu did not expose its viewport bounds.');
    }
    const viewport = await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
    const expectedLeft = Math.max(12, Math.min(pointer.x, viewport.width - menuBounds.width - 12));
    const expectedTop = Math.max(12, Math.min(pointer.y, viewport.height - menuBounds.height - 12));
    expect(Math.abs(menuBounds.x - expectedLeft)).toBeLessThanOrEqual(1);
    expect(Math.abs(menuBounds.y - expectedTop)).toBeLessThanOrEqual(1);
  });

  test('places an action menu in the visible area after a viewport resize', async ({ page }) => {
    await openBoard(page);
    for (const width of [320, 360]) {
      await page.setViewportSize({ width, height: 400 });
      await expect(page.locator('.kanban-column[data-column="doing"]')).toBeInViewport();
      await expect.poll(() => page.evaluate(() => {
        const canvas = document.getElementById('boardCanvas').getBoundingClientRect();
        const lane = document.querySelector('.kanban-column[data-column="doing"]').getBoundingClientRect();
        return Math.abs(lane.left - canvas.left);
      })).toBeLessThan(2);
      const card = page.locator('[data-card-id="AO-004"]');
      await card.scrollIntoViewIfNeeded();
      await expect(card).toBeInViewport({ ratio: 1 });
      const cardBounds = await card.boundingBox();
      if (!cardBounds) {
        throw new Error('AO-004 was not rendered for the viewport resize positioning test.');
      }
      await page.mouse.click(
        Math.round(cardBounds.x + cardBounds.width / 2),
        Math.round(cardBounds.y + 20),
        { button: 'right' },
      );

      const menu = page.locator('#cardActionMenu');
      await expect(menu).toBeVisible();
      const menuBounds = await menu.boundingBox();
      if (!menuBounds) {
        throw new Error('The resized action menu did not expose its viewport bounds.');
      }
      expect(menuBounds.x).toBeGreaterThanOrEqual(12);
      expect(menuBounds.y).toBeGreaterThanOrEqual(12);
      expect(menuBounds.x + menuBounds.width).toBeLessThanOrEqual(width - 12);
      expect(menuBounds.y + menuBounds.height).toBeLessThanOrEqual(388);
      await page.keyboard.press('Escape');
    }
  });

  test('opens a themed card action menu on right-click with edit, duplicate, ordering, and delete actions', async ({ page }) => {
    await openBoard(page);
    const card = page.locator('[data-card-id="AO-005"]');
    await card.click({ button: 'right' });

    const menu = page.locator('#cardActionMenu');
    await expect(menu).toBeVisible();
    await expect(card).toHaveAttribute('aria-expanded', 'true');
    await expect(menu).toHaveAccessibleName('Actions for AO-005: Approve the visual system');
    await expect(page.locator('#cardActionMenuCardId')).toHaveText('AO-005');
    await expect(page.locator('#cardActionMenuEntityName')).toHaveText('Northstar launch');
    await expect(page.locator('#cardActionMenuEntitySwatch')).toHaveCSS('background-color', 'rgb(114, 87, 181)');
    await expect(page.locator('#cardActionMenuAvatar')).toHaveText('JL');
    await expect(page.locator('#cardActionMenuAssigneeName')).toHaveText('Jordan Lee');
    await expect(menu.getByRole('menuitem')).toHaveText(['Edit', 'Duplicate', 'Move to top', 'Move to bottom', 'Linked diagrams', 'Delete']);
    await expect(menu.locator('svg')).toHaveCount(5);
    await expect(page.locator('#editCardActionButton')).toBeFocused();
  });

  test('duplicates a card after its source, opens it for editing, and persists its provenance', async ({ page }) => {
    await openBoard(page);
    const source = page.locator('[data-card-id="AO-001"]');
    await source.click({ button: 'right' });
    await page.locator('#duplicateCardActionButton').click();

    const duplicate = page.locator('[data-card-id="AO-007"]');
    await expect(duplicate).toBeVisible();
    await expect(duplicate).toContainText('Confirm research themes (Copy)');
    await expect(duplicate).toContainText('Consolidate interview findings into three launch themes.');
    await expect(duplicate).toContainText('Maya Chen');
    expect(await columnCardIds(page, 'inbox')).toEqual(['AO-001', 'AO-007', 'AO-002']);
    await expect(page.locator('#cardDialog')).toBeVisible();
    await expect(page.locator('#cardDialogEyebrow')).toHaveText('AO-007');
    await expect(page.locator('#cardTitle')).toHaveValue('Confirm research themes (Copy)');

    await saveNow(page);
    const markdown = await boardSource(page);
    expect(markdown.indexOf('AO-001')).toBeLessThan(markdown.indexOf('AO-007'));
    expect(markdown.indexOf('AO-007')).toBeLessThan(markdown.indexOf('AO-002'));
    const history = await historySource(page);
    expect(history).toContain('"card":"AO-007"');
    expect(history).toContain('"event":"created"');
    expect(history).toContain('"duplicatedFrom":"AO-001"');

    await page.keyboard.press('Escape');
    await boardAction(page, '#reloadButton');
    await expect(page.locator('[data-card-id="AO-007"]')).toContainText('Confirm research themes (Copy)');
  });

  test('creates a card and persists it to BOARD.md and history', async ({ page }) => {
    await openBoard(page);
    await openCardDialog(page, null);

    await expect(page.locator('#cardDialogTitle')).toHaveText('New ticket');
    await expect(page.locator('#deleteCardButton')).toBeHidden();

    await page.locator('#cardTitle').fill('Harden the release gate');
    await page.locator('#cardDescription').fill('Require every layer to pass before publishing.');
    await page.locator('#cardArea').selectOption('internal');
    await page.locator('#cardPriority').selectOption('P1');
    await page.locator('#cardColumn').selectOption('next');
    await page.locator('#cardAssignee').selectOption('priya-shah');
    await page.locator('#submitCardButton').click();

    await expect(page.locator('#cardDialog')).toBeHidden();
    const created = page.locator('[data-card-id="AO-007"]');
    await expect(created).toBeVisible();
    await expect(created).toContainText('Harden the release gate');
    await expect(page.locator('.card-list[data-column="next"] .kanban-card')).toHaveCount(2);

    await saveNow(page);
    const markdown = await boardSource(page);
    expect(markdown).toContain('- [ ] AO-007 — Harden the release gate · P1 · area:internal');
    expect(markdown).toContain('    - **Description:** Require every layer to pass before publishing.');
    expect(markdown).toContain('    - **Assignee:** priya-shah');

    const history = await historySource(page);
    expect(history).toContain('"card":"AO-007"');
    expect(history).toContain('"event":"created"');
  });

  test('persists multiline descriptions as canonical continuation lines', async ({ page }) => {
    await openBoard(page);
    await openCardDialog(page, null);

    await page.locator('#cardTitle').fill('Capture release evidence');
    await page.locator('#cardDescription').fill('Record the decision.\nKeep the supporting evidence.');
    await page.locator('#cardArea').selectOption('internal');
    await page.locator('#submitCardButton').click();

    const created = page.locator('[data-card-id="AO-007"]');
    await expect(created).toContainText('Keep the supporting evidence.');
    await expect(created.locator('.card-description')).toHaveCSS('white-space', 'pre-line');
    await saveNow(page);
    const markdown = await boardSource(page);
    expect(markdown).toContain(
      '    - **Description:** Record the decision.\n      Keep the supporting evidence.',
    );

    await boardAction(page, '#reloadButton');
    await openCardDialog(page, 'AO-007');
    await expect(page.locator('#cardDescription')).toHaveValue(
      'Record the decision.\nKeep the supporting evidence.',
    );
  });

  test('edits an existing card and records the change', async ({ page }) => {
    await openBoard(page);
    await openCardDialog(page, 'AO-002');

    await expect(page.locator('#cardDialogTitle')).toHaveText('Edit AO-002');
    await expect(page.locator('#cardDialogEyebrow')).toHaveText('AO-002');
    await expect(page.locator('#cardTitle')).toHaveValue('Define reporting signal');
    await expect(page.locator('#deleteCardButton')).toBeVisible();

    await page.locator('#cardTitle').fill('Define reporting signals');
    await page.locator('#cardPriority').selectOption('P1');
    await page.locator('#cardAssignee').selectOption('maya-chen');
    await page.locator('#submitCardButton').click();

    await expect(page.locator('[data-card-id="AO-002"]')).toContainText('Define reporting signals');
    await expect(page.locator('[data-card-id="AO-002"]')).toContainText('Maya Chen');

    await saveNow(page);
    const markdown = await boardSource(page);
    expect(markdown).toContain('- [ ] AO-002 — Define reporting signals · P1 · area:ledgerboard');

    const history = await historySource(page);
    expect(history).toContain('"event":"updated"');
    expect(history).toContain('"changes":["title","priority","assignee"]');
    expect(history).toContain('"previousAssignee":null');
    expect(history).toContain('"assignee":"maya-chen"');
  });

  test('cancels card deletion and keeps the card open for editing', async ({ page }) => {
    await openBoard(page);
    await openCardDialog(page, 'AO-005');
    await page.locator('#deleteCardButton').click();

    await expect(page.locator('#deleteConfirmationDialog')).toBeVisible();
    await expect(page.locator('#deleteConfirmationMessage')).toHaveText(
      'Delete AO-005: Approve the visual system? This cannot be undone.',
    );
    await page.locator('#cancelDeleteCardButton').click();

    await expect(page.locator('#deleteConfirmationDialog')).toBeHidden();
    await expect(page.locator('#cardDialog')).toBeVisible();
    await expect(page.locator('[data-card-id="AO-005"]')).toBeVisible();
    await expect(page.locator('#unsavedIndicator')).toBeHidden();
  });

  test('deletes a card after explicit confirmation and persists it', async ({ page }) => {
    await openBoard(page);
    await openCardDialog(page, 'AO-005');
    await page.locator('#deleteCardButton').click();
    await expect(page.locator('#deleteConfirmationDialog')).toBeVisible();
    await page.locator('#confirmDeleteCardButton').click();

    await expect(page.locator('[data-card-id="AO-005"]')).toHaveCount(0);
    await expect(page.locator('.kanban-card')).toHaveCount(5);

    await saveNow(page);
    const markdown = await boardSource(page);
    expect(markdown).not.toContain('AO-005');
    expect(await historySource(page)).toContain('"event":"deleted"');
  });

  test('deletes a card from its action menu and moves focus to the next card', async ({ page }) => {
    await openBoard(page);
    const card = page.locator('[data-card-id="AO-001"]');
    await card.click({ button: 'right' });
    await page.locator('#deleteCardActionButton').click();
    await expect(page.locator('#deleteConfirmationDialog')).toBeVisible();
    await page.locator('#confirmDeleteCardButton').click();

    await expect(card).toHaveCount(0);
    await expect(page.locator('[data-card-id="AO-002"]')).toBeFocused();
    await saveNow(page);
    expect(await boardSource(page)).not.toContain('AO-001');
    expect(await historySource(page)).toContain('"card":"AO-001","event":"deleted"');
  });

  test('cancels deletion from the action menu without changing the card', async ({ page }) => {
    await openBoard(page);
    const card = page.locator('[data-card-id="AO-005"]');
    await card.click({ button: 'right' });
    await page.locator('#deleteCardActionButton').click();
    await expect(page.locator('#deleteConfirmationDialog')).toBeVisible();

    await page.keyboard.press('Escape');

    await expect(page.locator('#deleteConfirmationDialog')).toBeHidden();
    await expect(card).toBeVisible();
    await expect(card).toBeFocused();
    await expect(page.locator('#unsavedIndicator')).toBeHidden();
  });

  test('rejects a card with no title and keeps the dialog open', async ({ page }) => {
    await openBoard(page);
    await openCardDialog(page, null);

    await page.locator('#cardTitle').fill('   ');
    await page.locator('#submitCardButton').click();

    await expect(page.locator('#toastRegion')).toContainText('Ticket title is required.');
    await expect(page.locator('#cardDialog')).toBeVisible();
    await expect(page.locator('.kanban-card')).toHaveCount(6);
  });

  test('discards edits when the dialog is dismissed', async ({ page }) => {
    await openBoard(page);
    await openCardDialog(page, 'AO-001');

    await page.locator('#cardTitle').fill('Abandoned edit');
    await page.keyboard.press('Escape');

    await expect(page.locator('#cardDialog')).toBeHidden();
    await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Confirm research themes');
    await expect(page.locator('#unsavedIndicator')).toBeHidden();
  });

  test('moves a card between columns from the dialog', async ({ page }) => {
    await openBoard(page);
    await openCardDialog(page, 'AO-001');

    await page.locator('#cardColumn').selectOption('done');
    await page.locator('#submitCardButton').click();

    await expect(page.locator('.card-list[data-column="done"] [data-card-id="AO-001"]')).toBeVisible();
    await waitForSaved(page);
    expect(await boardSource(page)).toContain('- [x] AO-001 — Confirm research themes');
    await expect(page.locator('#saveReviewDialog')).toBeHidden();
  });

  test('opens the create dialog when the host requests a new card', async ({ page }) => {
    await openBoard(page);
    await page.evaluate(() => window.ledgerboardHarness.openNewCard());

    await expect(page.locator('#cardDialog')).toBeVisible();
    await expect(page.locator('#cardColumn')).toHaveValue('inbox');
  });
});
