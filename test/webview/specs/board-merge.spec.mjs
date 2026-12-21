import { expect, test } from '@playwright/test';

import { boardSource, columnCardIds, finishDrag, historySource, openBoard, openCardDialog, selectFilter, startDrag, waitForSaved } from './helpers.mjs';

function external(page, edits) {
  return page.evaluate((edits) => {
    const harness = window.ledgerboardHarness;
    const sources = {};
    if (edits.board) sources.boardSource = harness.boardSource().replace(edits.board[0], edits.board[1]);
    if (edits.history) sources.historySource = harness.historySource() + edits.history;
    harness.externalWrite(sources);
  }, edits);
}

test.describe('semantic board changes', () => {
  test('autosaves ordinary ticket edits without a dialog and reports Saved', async ({ page }) => {
    await openBoard(page);
    await openCardDialog(page, 'AO-002');
    await page.locator('#cardTitle').fill('An ordinary local edit');
    await page.locator('#submitCardButton').click();

    await waitForSaved(page);
    await expect(page.locator('#saveStateLabel')).toHaveText('Saved');
    await expect(page.locator('#saveReviewDialog')).toBeHidden();
    expect(await boardSource(page)).toContain('An ordinary local edit');
  });

  test('merges disjoint edits without a dialog and shows a quiet clickable external summary', async ({ page }) => {
    await openBoard(page);
    await selectFilter(page, '#priorityFilter', 'P2');
    await page.locator('[data-card-id="AO-003"]').focus();
    await external(page, { board: ['Define reporting signal', 'Define reporting signal externally'] });

    await expect(page.locator('#externalChangeSummary')).toContainText('AO-002');
    await expect(page.locator('#externalChangeSummary')).toContainText('title changed');
    await expect(page.locator('#externalChangeViewButton')).toBeVisible();
    await expect(page.locator('#priorityFilter')).toHaveValue('P2');
    await expect(page.locator('[data-card-id="AO-003"]')).toBeFocused();
    await expect(page.locator('#saveReviewDialog')).toBeHidden();
  });

  test('merges different fields on the same ticket and saves without interruption', async ({ page }) => {
    await openBoard(page);
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardAssignee').selectOption('jordan-lee');
    await page.locator('#submitCardButton').click();
    await external(page, { board: ['Confirm research themes', 'External title'] });

    await waitForSaved(page);
    await expect(page.locator('#saveReviewDialog')).toBeHidden();
    const source = await boardSource(page);
    expect(source).toContain('External title');
    expect(source).toContain('**Assignee:** jordan-lee');
    await expect(page.locator('[data-card-id="AO-001"]')).toContainText('External title');
    await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Jordan Lee');
  });

  test('keeps a same-field conflict nonmodal and saves unrelated edits before its decision', async ({ page }) => {
    await openBoard(page);
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardTitle').fill('Local title');
    await page.locator('#submitCardButton').click();
    await external(page, { board: ['Confirm research themes', 'External title'] });

    const panel = page.locator('#mergeConflictPanel');
    await expect(panel).toBeVisible();
    await expect(panel).toContainText('AO-001');
    await expect(panel).toContainText('Local title');
    await expect(panel).toContainText('External title');
    await expect(page.locator('#saveStateLabel')).toHaveText('1 change needs a decision');
    await expect(page.locator('#saveReviewDialog')).toBeHidden();
    await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Local title');

    await panel.getByRole('button', { name: 'Keep mine' }).click();
    await waitForSaved(page);
    await expect(panel).toBeHidden();
    expect(await boardSource(page)).toContain('Local title');
  });

  test('saves an unrelated edit while a field conflict remains and does not duplicate history', async ({ page }) => {
    await openBoard(page);
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardTitle').fill('Local title');
    await page.locator('#submitCardButton').click();
    await openCardDialog(page, 'AO-002');
    await page.locator('#cardTitle').fill('Unrelated local edit');
    await page.locator('#submitCardButton').click();
    await external(page, { board: ['Confirm research themes', 'External title'] });

    const panel = page.locator('#mergeConflictPanel');
    await expect(panel).toBeVisible();
    await expect.poll(() => boardSource(page)).toContain('Unrelated local edit');
    expect(await boardSource(page)).toContain('External title');
    await expect(page.locator('#saveStateLabel')).toHaveText('1 change needs a decision');
    await page.evaluate(() => {
      window.ledgerboardHarness.externalChange('BOARD.md');
      window.ledgerboardHarness.externalChange('KANBAN-HISTORY.md');
    });
    const history = await historySource(page);
    expect(history.match(/"card":"AO-002","event":"updated"/g)).toHaveLength(1);
    await panel.getByRole('button', { name: 'Use on-disk' }).click();
    await expect(panel).toBeHidden();
    await expect(page.locator('[data-card-id="AO-001"]')).toContainText('External title');
  });

  test('keeps typing in an open ticket editor while showing the external notice there', async ({ page }) => {
    await openBoard(page);
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardTitle').fill('Typing locally');
    await external(page, { board: ['Confirm research themes', 'External title'] });

    await expect(page.locator('#cardTitle')).toHaveValue('Typing locally');
    await expect(page.locator('#cardExternalNotice')).toContainText('outside LedgerBoard');
    await expect(page.locator('#cardTitle')).toBeFocused();
    await expect(page.locator('#saveReviewDialog')).toBeHidden();
  });

  test('rebases an automatic save when another write arrives after the stage', async ({ page }) => {
    await openBoard(page);
    await page.evaluate(() => window.ledgerboardHarness.holdConfirmedSave());
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardTitle').fill('Local title');
    await page.locator('#submitCardButton').click();
    await expect.poll(() => page.evaluate(() => window.ledgerboardHarness.posted
      .filter((item) => item.type === 'confirmSave').length)).toBe(1);
    await page.evaluate(() => window.ledgerboardHarness.replaceSources({
      boardSource: window.ledgerboardHarness.boardSource().replace('Define reporting signal', 'External beta'),
    }));
    await page.evaluate(() => window.ledgerboardHarness.releaseConfirmedSave());

    await waitForSaved(page);
    const source = await boardSource(page);
    expect(source).toContain('Local title');
    expect(source).toContain('External beta');
    await expect(page.locator('#saveReviewDialog')).toBeHidden();
  });

  test('retains a competing move as a field decision', async ({ page }) => {
    await openBoard(page);
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardColumn').selectOption('doing');
    await page.locator('#submitCardButton').click();
    await page.evaluate(() => {
      const harness = window.ledgerboardHarness;
      const document = window.LedgerBoardModel.parseBoard(harness.boardSource());
      window.LedgerBoardModel.moveCard(document, 'AO-001', 'next');
      harness.externalWrite({ boardSource: window.LedgerBoardModel.serializeBoard(document) });
    });

    await expect(page.locator('#mergeConflictPanel')).toContainText('column');
    await expect(page.locator('#mergeConflictPanel')).toContainText('Doing');
    await expect(page.locator('#mergeConflictPanel')).toContainText('Next');
    await page.locator('#mergeConflictPanel').getByRole('button', { name: 'Use on-disk' }).click();
    await expect.poll(() => columnCardIds(page, 'next')).toContain('AO-001');
  });

  test('keeps delete versus edit explicit and exports unresolved work without claiming Saved', async ({ page }) => {
    await openBoard(page);
    await openCardDialog(page, 'AO-001');
    await page.locator('#deleteCardButton').click();
    await page.locator('#confirmDeleteCardButton').click();
    await external(page, { board: ['Confirm research themes', 'External edit'] });

    const panel = page.locator('#mergeConflictPanel');
    await expect(panel).toContainText('delete versus edit');
    await expect(panel.getByRole('button', { name: 'Keep the edited ticket' })).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Delete it' })).toBeVisible();
    await expect(page.locator('#saveStateLabel')).toHaveText('1 change needs a decision');
    const download = page.waitForEvent('download');
    await panel.getByRole('button', { name: 'Export recovery' }).click();
    expect((await download).suggestedFilename()).toBe('ledgerboard-recovery.json');
    await panel.getByRole('button', { name: 'Keep the edited ticket' }).click();
    await expect(page.locator('[data-card-id="AO-001"]')).toContainText('External edit');
    await expect(panel).toBeHidden();
  });

  test('offers explicit combination for overlapping descriptions', async ({ page }) => {
    await openBoard(page);
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardDescription').fill('Local description');
    await page.locator('#submitCardButton').click();
    await external(page, { board: ['Consolidate interview findings into three launch themes.', 'External description'] });

    const panel = page.locator('#mergeConflictPanel');
    await expect(panel).toContainText('description');
    await panel.getByRole('button', { name: 'Combine' }).click();
    await panel.getByRole('textbox', { name: 'Combined description' }).fill('Combined explicitly');
    await panel.getByRole('button', { name: 'Apply combined value' }).click();
    await waitForSaved(page);
    expect(await boardSource(page)).toContain('Combined explicitly');
    await expect(panel).toBeHidden();
  });

  test('resolves one overlapping field without blocking another decision', async ({ page }) => {
    await openBoard(page);
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardTitle').fill('Local alpha');
    await page.locator('#submitCardButton').click();
    await openCardDialog(page, 'AO-002');
    await page.locator('#cardTitle').fill('Local beta');
    await page.locator('#submitCardButton').click();
    await page.evaluate(() => {
      const harness = window.ledgerboardHarness;
      harness.externalWrite({ boardSource: harness.boardSource()
        .replace('Confirm research themes', 'External alpha')
        .replace('Define reporting signal', 'External beta') });
    });
    const panel = page.locator('#mergeConflictPanel');
    await expect(page.locator('#saveStateLabel')).toHaveText('2 changes need a decision');
    await panel.locator('[data-conflict-id="ticket:AO-001:title"]').getByRole('button', { name: 'Keep mine' }).click();
    await expect.poll(() => boardSource(page)).toContain('Local alpha');
    await expect(page.locator('#saveStateLabel')).toHaveText('1 change needs a decision');
    await expect(page.locator('#saveReviewDialog')).toBeHidden();
    await panel.locator('[data-conflict-id="ticket:AO-002:title"]').getByRole('button', { name: 'Use on-disk' }).click();
    await waitForSaved(page);
    expect(await boardSource(page)).toContain('External beta');
  });

  test('preserves concurrent ticket proposals until Keep both explicitly assigns a new ID', async ({ page }) => {
    await openBoard(page);
    await openCardDialog(page, null);
    await page.locator('#cardTitle').fill('Local proposal');
    await page.locator('#cardArea').selectOption('internal');
    await page.locator('#submitCardButton').click();
    await page.evaluate(() => {
      const harness = window.ledgerboardHarness;
      const document = window.LedgerBoardModel.parseBoard(harness.boardSource());
      const card = window.LedgerBoardModel.createCard(document, { title: 'External proposal', area: 'internal', columnId: 'inbox' });
      document.columns[0].cards.push(card);
      harness.externalWrite({ boardSource: window.LedgerBoardModel.serializeBoard(document) });
    });
    const panel = page.locator('#mergeConflictPanel');
    await expect(panel).toContainText('the same ID was proposed twice');
    await expect(panel).toContainText('Local proposal');
    await expect(panel).toContainText('External proposal');
    await panel.getByRole('button', { name: 'Keep both' }).click();
    await waitForSaved(page);
    const source = await boardSource(page);
    expect(source).toContain('AO-007 — External proposal');
    expect(source).toContain('AO-008 — Local proposal');
    await expect(panel).toBeHidden();
  });

  test('does not interrupt a drag when an earlier automatic edit finishes saving', async ({ page }) => {
    await openBoard(page);
    await page.evaluate(() => window.ledgerboardHarness.holdConfirmedSave());
    await openCardDialog(page, 'AO-002');
    await page.locator('#cardTitle').fill('Saved while dragging');
    await page.locator('#submitCardButton').click();
    await expect.poll(() => page.evaluate(() => window.ledgerboardHarness.posted
      .filter((item) => item.type === 'confirmSave').length)).toBe(1);
    await startDrag(page, 'AO-001', 'doing');
    await page.evaluate(() => window.ledgerboardHarness.releaseConfirmedSave());
    await expect(page.locator('[data-card-id="AO-001"]')).toHaveClass(/is-dragging/);
    await finishDrag(page, 'AO-001', 'doing');
    await waitForSaved(page);
    expect(await columnCardIds(page, 'doing')).toContain('AO-001');
    expect(await boardSource(page)).toContain('Saved while dragging');
  });

  test('reports a clean external history rewrite without silently refreshing it', async ({ page }) => {
    await openBoard(page);
    const original = await historySource(page);
    await page.evaluate(() => {
      const harness = window.ledgerboardHarness;
      harness.externalWrite({ historySource: harness.historySource().replace('Ship assignment history', 'Rewritten history title') });
    });
    await expect(page.locator('#mergeConflictPanel')).toContainText('rewritten or truncated');
    await expect(page.locator('#saveStateLabel')).toHaveText('1 change needs a decision');
    expect(await historySource(page)).not.toBe(original);
    await expect(page.locator('#mergeConflictExport')).toBeVisible();
    await expect(page.locator('#saveReviewDialog')).toBeHidden();
  });
});
