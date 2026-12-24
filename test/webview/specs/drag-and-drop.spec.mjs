import { expect, test } from '@playwright/test';

import {
  boardSource,
  cancelDrag,
  columnCardIds,
  dragCardTo,
  finishDrag,
  historySource,
  openBoard,
  openCardDialog,
  startDrag,
  waitForSaved,
} from './helpers.mjs';

async function physicalDrag(page, id, column) {
  const ticket = page.locator(`[data-card-id="${id}"]`);
  const source = await ticket.boundingBox();
  const target = await page.locator(`.card-list[data-column="${column}"]`).boundingBox();
  if (!source || !target) throw new Error('The physical drag needs visible source and target lanes.');
  await page.mouse.move(source.x + 35, source.y + 25);
  await page.mouse.down();
  await page.mouse.move(source.x + 55, source.y + 35, { steps: 5 });
  await page.mouse.move(target.x + target.width / 2, target.y + 240, { steps: 15 });
  await page.mouse.up();
  await expect(page.locator(`.card-list[data-column="${column}"] [data-card-id="${id}"]`)).toHaveCount(1);
  return ticket;
}

test.describe('drag and drop', () => {
  test('a physical drag ignores its trailing click and the next intentional click opens the ticket', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openBoard(page);
    const ticket = await physicalDrag(page, 'AO-001', 'doing');
    await ticket.dispatchEvent('click', { detail: 1 });
    await expect(page.locator('#cardDialog')).toBeHidden();
    await ticket.click();
    await expect(page.locator('#cardDialog')).toBeVisible();
  });

  test('Enter opens AO-002 after a drag without another pointer press', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openBoard(page);
    const ticket = await physicalDrag(page, 'AO-002', 'doing');
    await ticket.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#cardDialog')).toBeVisible();
    await expect(page.locator('#cardTitle')).toHaveValue('Define reporting signal');
  });

  test('autosaves ticket moves without opening the bundle review', async ({ page }) => {
    await page.clock.install();
    await openBoard(page);
    await dragCardTo(page, 'AO-001', 'doing');

    await expect(page.locator('#saveStateLabel')).toHaveText('Unsaved changes');
    expect(await boardSource(page)).not.toMatch(/## Doing[\s\S]*AO-004[\s\S]*AO-001[\s\S]*## Review/);
    await page.clock.fastForward(1001);
    await waitForSaved(page);

    expect(await columnCardIds(page, 'doing')).toEqual(['AO-004', 'AO-001']);
    const markdown = await boardSource(page);
    expect(markdown).toMatch(/## Doing[\s\S]*AO-004[\s\S]*AO-001[\s\S]*## Review/);
    const events = await page.evaluate(() => window.LedgerBoardModel
      .parseHistory(window.ledgerboardHarness.historySource()).events
      .filter((event) => event.card === 'AO-001' && event.event === 'moved'));
    expect(events).toMatchObject([{ from: 'inbox', to: 'doing' }]);
    await expect(page.locator('#saveReviewDialog')).toBeHidden();
    await expect(page.locator('#externalChangeNotice')).toBeHidden();
    await expect(page.locator('#saveButton')).toBeDisabled();
  });

  test('autosaves a ticket moved through its editor and keeps subsequent moves', async ({ page }) => {
    await page.clock.install();
    await openBoard(page);
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardColumn').selectOption('done');
    await page.locator('#submitCardButton').click();

    await page.clock.fastForward(1001);
    await waitForSaved(page);
    expect(await boardSource(page)).toContain('- [x] AO-001 —');
    await expect(page.locator('#saveReviewDialog')).toBeHidden();

    await dragCardTo(page, 'AO-001', 'inbox');
    await page.clock.fastForward(1001);
    await waitForSaved(page);
    expect(await boardSource(page)).toContain('- [ ] AO-001 —');
    const events = await page.evaluate(() => window.LedgerBoardModel
      .parseHistory(window.ledgerboardHarness.historySource()).events
      .filter((event) => event.card === 'AO-001' && event.event === 'moved'));
    expect(events).toMatchObject([{ from: 'inbox', to: 'done' }, { from: 'done', to: 'inbox' }]);
    await expect(page.locator('#saveReviewDialog')).toBeHidden();
  });

  test('expedites an unchanged local move from Save now without opening review', async ({ page }) => {
    await page.clock.install();
    await openBoard(page);
    await dragCardTo(page, 'AO-001', 'doing');

    await page.locator('#saveButton').click();
    await waitForSaved(page);

    expect(await boardSource(page)).toMatch(/## Doing[\s\S]*AO-004[\s\S]*AO-001[\s\S]*## Review/);
    await expect(page.locator('#saveReviewDialog')).toBeHidden();
  });

  test('does not save a ticket dropped back into its existing position', async ({ page }) => {
    await page.clock.install();
    await openBoard(page);
    await startDrag(page, 'AO-001', 'inbox', { position: 'start' });
    await finishDrag(page, 'AO-001', 'inbox');
    await page.clock.fastForward(3000);

    await expect(page.locator('#unsavedIndicator')).toBeHidden();
    expect(await page.evaluate(() => window.ledgerboardHarness.lastPosted('stageSave'))).toBeNull();
  });

  test('merges a move when another source changes a different ticket', async ({ page }) => {
    await page.clock.install();
    await openBoard(page);
    await dragCardTo(page, 'AO-001', 'doing');
    await page.evaluate(() => {
      const harness = window.ledgerboardHarness;
      harness.externalWrite({ boardSource: harness.boardSource().replace(
        'Define reporting signal', 'Define reporting signal externally',
      ) });
    });

    await page.clock.fastForward(3000);

    await waitForSaved(page);
    await expect(page.locator('#externalChangeNotice')).toBeHidden();
    await expect(page.locator('#unsavedIndicator')).toBeHidden();
    await expect(page.locator('#saveReviewDialog')).toBeHidden();
    expect(await boardSource(page)).toContain('Define reporting signal externally');
    expect(await boardSource(page)).toMatch(/## Doing[\s\S]*AO-004[\s\S]*AO-001[\s\S]*## Review/);
    expect(await columnCardIds(page, 'doing')).toContain('AO-001');
  });

  test('rebases a disjoint change that arrives after an automatic review', async ({ page }) => {
    await page.clock.install();
    await openBoard(page);
    await page.evaluate(() => window.ledgerboardHarness.holdStageSave());
    await dragCardTo(page, 'AO-001', 'doing');
    await page.clock.fastForward(1001);
    expect(await page.evaluate(() => window.ledgerboardHarness.lastPosted('stageSave'))).not.toBeNull();
    await page.evaluate(() => {
      const harness = window.ledgerboardHarness;
      harness.externalWrite({ boardSource: harness.boardSource().replace(
        'Define reporting signal', 'Define reporting signal externally',
      ) });
      harness.releaseStageSave();
    });

    await waitForSaved(page);
    await expect(page.locator('#saveReviewDialog')).toBeHidden();
    expect(await boardSource(page)).toContain('Define reporting signal externally');
    expect(await boardSource(page)).toMatch(/## Doing[\s\S]*AO-004[\s\S]*AO-001[\s\S]*## Review/);
    expect(await columnCardIds(page, 'doing')).toContain('AO-001');
  });

  test('saves an earlier ticket edit together with a subsequent move', async ({ page }) => {
    await page.clock.install();
    await openBoard(page);
    await openCardDialog(page, 'AO-002');
    await page.locator('#cardTitle').fill('Manual title edit');
    await page.locator('#submitCardButton').click();
    await dragCardTo(page, 'AO-001', 'doing');

    await page.clock.fastForward(3000);

    await waitForSaved(page);
    await expect(page.locator('#saveReviewDialog')).toBeHidden();
    expect(await page.evaluate(() => window.ledgerboardHarness.posted.filter((message) => message.type === 'stageSave').length)).toBe(1);
    expect(await boardSource(page)).toContain('Manual title edit');
    expect(await boardSource(page)).toMatch(/## Doing[\s\S]*AO-004[\s\S]*AO-001[\s\S]*## Review/);
  });

  test('moves a card to another column and records the move', async ({ page }) => {
    await openBoard(page);
    await dragCardTo(page, 'AO-001', 'doing');

    expect(await columnCardIds(page, 'doing')).toEqual(['AO-004', 'AO-001']);
    expect(await columnCardIds(page, 'inbox')).toEqual(['AO-002']);

    await waitForSaved(page);
    const history = await historySource(page);
    expect(history).toContain('"card":"AO-001"');
    expect(history).toContain('"from":"inbox"');
    expect(history).toContain('"to":"doing"');
  });

  test('reorders a card within its own column', async ({ page }) => {
    await openBoard(page);
    expect(await columnCardIds(page, 'inbox')).toEqual(['AO-001', 'AO-002']);

    await startDrag(page, 'AO-001', 'inbox', { position: 'end' });
    await expect(page.locator('.card-list[data-column="inbox"] .drop-indicator'))
      .toHaveAttribute('data-drop-index', '2');
    await finishDrag(page, 'AO-001', 'inbox');
    expect(await columnCardIds(page, 'inbox')).toEqual(['AO-002', 'AO-001']);

    await waitForSaved(page);
    const markdown = await boardSource(page);
    expect(markdown.indexOf('AO-002')).toBeLessThan(markdown.indexOf('AO-001'));
    const history = await historySource(page);
    expect(history).toContain('"card":"AO-001","event":"moved","from":"inbox","to":"inbox"');
  });

  test('drops a card onto an empty column', async ({ page }) => {
    await openBoard(page);
    await dragCardTo(page, 'AO-004', 'next');
    await dragCardTo(page, 'AO-003', 'inbox');
    expect(await columnCardIds(page, 'doing')).toEqual([]);

    await startDrag(page, 'AO-005', 'doing');
    await expect(page.locator('.card-list[data-column="doing"] .empty-column')).toHaveClass(/is-drop-target/);
    await finishDrag(page, 'AO-005', 'doing');
    expect(await columnCardIds(page, 'doing')).toEqual(['AO-005']);
    await expect(page.locator('.card-list[data-column="doing"] .empty-column')).toHaveCount(0);
  });

  test('checks the card when it lands in Done and unchecks it when it leaves', async ({ page }) => {
    await openBoard(page);
    await dragCardTo(page, 'AO-001', 'done');
    await waitForSaved(page);
    expect(await boardSource(page)).toContain('- [x] AO-001 —');

    await dragCardTo(page, 'AO-006', 'inbox');
    await waitForSaved(page);
    expect(await boardSource(page)).toContain('- [ ] AO-006 —');
  });

  test('highlights the hovered column and clears the highlight on cancel', async ({ page }) => {
    await openBoard(page);
    await startDrag(page, 'AO-001', 'done');

    await expect(page.locator('.kanban-column[data-column="done"]')).toHaveClass(/is-drag-target/);
    await expect(page.locator('[data-card-id="AO-001"]')).toHaveClass(/is-dragging/);
    await expect(page.locator('.card-list[data-column="done"] .drop-indicator')).toHaveCount(1);

    await cancelDrag(page, 'AO-001');

    await expect(page.locator('.kanban-column[data-column="done"]')).not.toHaveClass(/is-drag-target/);
    await expect(page.locator('[data-card-id="AO-001"]')).not.toHaveClass(/is-dragging/);
    await expect(page.locator('.drop-indicator')).toHaveCount(0);
    expect(await columnCardIds(page, 'inbox')).toEqual(['AO-001', 'AO-002']);
    await expect(page.locator('#unsavedIndicator')).toBeHidden();
  });

  test('shows the displayed insertion slot for first, middle, and last placements', async ({ page }) => {
    await openBoard(page);

    await startDrag(page, 'AO-003', 'inbox', { position: 'start' });
    await expect(page.locator('.kanban-column[data-column="inbox"]')).toHaveClass(/is-drag-target/);
    await expect(page.locator('.card-list[data-column="inbox"] .drop-indicator'))
      .toHaveAttribute('data-drop-index', '0');
    await expect(page.locator('.card-list[data-column="inbox"] .drop-indicator'))
      .toHaveCSS('min-height', '42px');
    await expect(page.locator('.card-list[data-column="inbox"] .drop-indicator-label'))
      .toHaveText('Drop ticket here');
    await expect(page.locator('.card-list[data-column="inbox"] .drop-indicator'))
      .toHaveAttribute('aria-hidden', 'true');
    await cancelDrag(page, 'AO-003');

    await startDrag(page, 'AO-004', 'inbox', { beforeCardId: 'AO-002' });
    await expect(page.locator('.card-list[data-column="inbox"] .drop-indicator'))
      .toHaveAttribute('data-drop-index', '1');
    await finishDrag(page, 'AO-004', 'inbox');
    expect(await columnCardIds(page, 'inbox')).toEqual(['AO-001', 'AO-004', 'AO-002']);

    await startDrag(page, 'AO-003', 'inbox', { position: 'end' });
    await expect(page.locator('.card-list[data-column="inbox"] .drop-indicator'))
      .toHaveAttribute('data-drop-index', '3');
    await finishDrag(page, 'AO-003', 'inbox');
    expect(await columnCardIds(page, 'inbox')).toEqual(['AO-001', 'AO-004', 'AO-002', 'AO-003']);
  });

  test('keeps a long column stable across repeated moves', async ({ page }) => {
    await openBoard(page);
    for (const cardId of ['AO-002', 'AO-003', 'AO-005', 'AO-006']) {
      await dragCardTo(page, cardId, 'inbox');
    }

    expect(await columnCardIds(page, 'inbox'))
      .toEqual(['AO-001', 'AO-002', 'AO-003', 'AO-005', 'AO-006']);
    await expect(page.locator('.kanban-card')).toHaveCount(6);

    await waitForSaved(page);
    const markdown = await boardSource(page);
    for (const cardId of ['AO-001', 'AO-002', 'AO-003', 'AO-004', 'AO-005', 'AO-006']) {
      expect(markdown).toContain(cardId);
    }
  });
});
