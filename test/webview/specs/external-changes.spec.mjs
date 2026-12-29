import { expect, test } from '@playwright/test';

import {
  boardSource, columnCardIds, dragCardTo, finishDrag,
  holdOrdinaryAutosave, openBoard, openCardDialog, saveNow, selectFilter, startDrag, waitForSaved,
} from './helpers.mjs';

function externalWrite(page, edit) {
  return page.evaluate(({ edit }) => {
    const harness = window.ledgerboardHarness;
    const sources = {};
    if (edit.board) sources.boardSource = harness.boardSource().replace(edit.board[0], edit.board[1]);
    if (edit.config) sources.configSource = harness.configSource().replace(edit.config[0], edit.config[1]);
    if (edit.boardSource !== undefined) sources.boardSource = edit.boardSource;
    harness.externalWrite(sources);
  }, { edit });
}

function externalReloads(page) {
  return page.evaluate(() => window.ledgerboardHarness.posted
    .filter((message) => message.type === 'reload' && message.external).length);
}

const RENAME_AO_002 = ['Define reporting signal', 'Define reporting signal externally'];

test.describe('external Markdown changes', () => {
  test('keeps every ticket through repeated moves, saves, and delayed watcher refreshes', async ({ page }) => {
    await page.clock.install({ time: new Date('2026-04-03T12:00:00.000Z') });
    await openBoard(page);
    page.on('dialog', (dialog) => dialog.accept());
    const ids = await page.locator('.kanban-card').evaluateAll((cards) =>
      cards.map((card) => card.dataset.cardId).sort());

    for (let cycle = 0; cycle < 24; cycle += 1) {
      await page.clock.fastForward(60 * 60 * 1000);
      await page.evaluate(() => window.ledgerboardHarness.holdExternalReloads({ snapshot: true }));
      await externalWrite(page, { board: ['Define reporting signal', `Define reporting signal ${cycle}`] });
      expect(await boardSource(page)).toContain(`Define reporting signal ${cycle}`);
      const target = cycle % 2 === 0 ? 'doing' : 'inbox';
      if (cycle % 2 === 0) {
        await dragCardTo(page, 'AO-001', target);
      } else {
        await openCardDialog(page, 'AO-001');
        await page.locator('#cardColumn').selectOption(target);
        await page.locator('#cardPanelClose').click();
      }
      await page.evaluate(() => window.ledgerboardHarness.releaseExternalReloads());

      expect(await columnCardIds(page, target)).toContain('AO-001');
      await expect(page.locator('#externalChangeNotice')).toBeHidden();
      await saveNow(page);
      // Repeated watcher notifications for our own save must not undo the move.
      await page.evaluate(() => {
        window.ledgerboardHarness.externalChange('BOARD.md');
        window.ledgerboardHarness.externalChange('KANBAN-HISTORY.md');
      });
      await expect(page.locator('#saveState')).toHaveAttribute('data-state', 'saved');
      expect(await columnCardIds(page, target)).toContain('AO-001');
      expect(await page.locator('.kanban-card').evaluateAll((cards) =>
        cards.map((card) => card.dataset.cardId).sort())).toEqual(ids);
      const stored = await boardSource(page);
      for (const id of ids) expect(stored.match(new RegExp(`- \\[[ x]\\] ${id} `, 'g'))).toHaveLength(1);
    }
    const events = await page.evaluate(() => window.LedgerBoardModel
      .parseHistory(window.ledgerboardHarness.historySource()).events
      .filter((event) => event.event === 'moved' && event.card === 'AO-001'));
    expect(events).toHaveLength(24);
    events.forEach((event, index) => {
      expect(event.from).toBe(index % 2 === 0 ? 'inbox' : 'doing');
      expect(event.to).toBe(index % 2 === 0 ? 'doing' : 'inbox');
    });
  });

  test('does not replace a drag with an external response that arrives after dragstart', async ({ page }) => {
    await openBoard(page);
    await page.evaluate(() => window.ledgerboardHarness.holdExternalReloads());
    await externalWrite(page, { board: RENAME_AO_002 });
    await startDrag(page, 'AO-001', 'doing');
    await page.evaluate(() => window.ledgerboardHarness.releaseExternalReloads());
    await expect(page.locator('[data-card-id="AO-001"]')).toHaveClass(/is-dragging/);
    await finishDrag(page, 'AO-001', 'doing');
    expect(await columnCardIds(page, 'doing')).toContain('AO-001');
    await expect(page.locator('#externalChangeNotice')).toBeHidden();
    await waitForSaved(page);
    expect(await boardSource(page)).toContain('Define reporting signal externally');
    expect(await columnCardIds(page, 'doing')).toContain('AO-001');
  });

  test('ignores a stale refresh snapshot when a move has already been saved', async ({ page }) => {
    await openBoard(page);
    page.on('dialog', (dialog) => dialog.accept());
    await page.evaluate(() => window.ledgerboardHarness.holdExternalReloads({ snapshot: true }));
    await externalWrite(page, { board: RENAME_AO_002 });
    await dragCardTo(page, 'AO-001', 'doing');
    await saveNow(page);
    await page.evaluate(() => window.ledgerboardHarness.releaseExternalReloads());
    expect(await columnCardIds(page, 'doing')).toContain('AO-001');
    await expect(page.locator('#saveState')).toHaveAttribute('data-state', 'saved');
    await dragCardTo(page, 'AO-001', 'done');
    await waitForSaved(page);
    expect(await boardSource(page)).toContain('- [x] AO-001');
  });

  test('keeps an in-flight reviewed save when an older refresh response arrives', async ({ page }) => {
    await openBoard(page);
    page.on('dialog', (dialog) => dialog.accept());
    await page.evaluate(() => {
      window.ledgerboardHarness.holdExternalReloads({ snapshot: true });
      window.ledgerboardHarness.holdConfirmedSave();
    });
    await externalWrite(page, { board: RENAME_AO_002 });
    await dragCardTo(page, 'AO-001', 'done');
    await page.locator('#saveButton').click();
    await expect(page.locator('#saveState')).toHaveAttribute('data-state', 'saving');
    await expect(page.locator('#saveReviewDialog')).toBeHidden();
    await page.evaluate(() => window.ledgerboardHarness.releaseExternalReloads());
    expect(await columnCardIds(page, 'done')).toContain('AO-001');
    await expect(page.locator('#saveState')).toHaveAttribute('data-state', 'saving');
    await page.evaluate(() => window.ledgerboardHarness.releaseConfirmedSave());
    await expect(page.locator('#saveState')).toHaveAttribute('data-state', 'saved');
    expect(await boardSource(page)).toContain('- [x] AO-001');
  });

  test('refreshes a clean board in place and keeps filters and focus', async ({ page }) => {
    await openBoard(page);
    await selectFilter(page, '#priorityFilter', 'P2');
    await page.locator('[data-card-id="AO-003"]').focus();

    await externalWrite(page, { board: RENAME_AO_002 });

    await expect(page.locator('[data-card-id="AO-002"]')).toContainText('Define reporting signal externally');
    await expect(page.locator('#priorityFilter')).toHaveValue('P2');
    await expect(page.locator('[data-card-id="AO-002"]')).toHaveClass(/is-filtered-out/);
    await expect(page.locator('[data-card-id="AO-003"]')).toBeFocused();
    await expect(page.locator('#statusMessage')).toContainText('BOARD.md changed outside LedgerBoard. The board was refreshed.');
    await expect(page.locator('#saveState')).toHaveAttribute('data-state', 'saved');
    await expect(page.locator('#externalChangeNotice')).toBeHidden();
    expect(await externalReloads(page)).toBe(1);
  });

  test('coalesces repeated notifications into a single refresh', async ({ page }) => {
    await openBoard(page);
    await page.evaluate(() => window.ledgerboardHarness.holdExternalReloads());

    await externalWrite(page, { board: ['Define reporting signal', 'Draft one'] });
    await externalWrite(page, { board: ['Draft one', 'Draft two'] });
    await externalWrite(page, { board: ['Draft two', 'Final reporting signal'] });
    expect(await externalReloads(page)).toBe(1);

    await page.evaluate(() => window.ledgerboardHarness.releaseExternalReloads());

    await expect(page.locator('[data-card-id="AO-002"]')).toContainText('Final reporting signal');
    await expect(page.locator('#statusMessage')).toContainText('BOARD.md changed outside LedgerBoard');
    expect(await externalReloads(page)).toBe(1);
  });

  test('refreshes labels, filters, and analytics after an external configuration change', async ({ page }) => {
    await openBoard(page);

    await externalWrite(page, { config: ['Northstar launch', 'Northstar programme'] });

    await expect(page.locator('[data-card-id="AO-001"] .card-entity')).toHaveText('Northstar programme');
    await expect(page.locator('#areaFilter option[value="northstar"]')).toHaveText('Northstar programme');
    await expect(page.locator('#statusMessage')).toContainText('KANBAN-CONFIG.md changed outside LedgerBoard');
    await page.locator('#boardAnalyticsButton').click();
    await page.locator('#analyticsDetailedToggle').click();
    await expect(page.locator('#entityChart')).toContainText('Northstar programme');
  });

  test('keeps overlapping unsaved edits and offers a field decision when the files change underneath them', async ({ page }) => {
    await openBoard(page);
    await holdOrdinaryAutosave(page);
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardTitle').fill('Local work in progress');
    await page.locator('#cardPanelClose').click();
    const reloadsBefore = await externalReloads(page);

    await externalWrite(page, { board: ['Confirm research themes', 'External work'] });

    const notice = page.locator('#projectConflictDialog');
    await expect(notice).toBeVisible();
    await expect(notice).toContainText('here and in the file');
    await expect(page.locator('#saveStateLabel')).toHaveText('Changed in both places');
    await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Local work in progress');
    expect(await boardSource(page)).toContain('External work');
    expect(await externalReloads(page)).toBe(reloadsBefore);

    await notice.getByText('Details', { exact: true }).click();
    await page.locator('#projectConflictReview').click();
    await expect(page.locator('#saveReviewDialog')).toBeVisible();
    await expect(page.locator('#saveReviewComparison')).toContainText('External work');
    await expect(page.locator('#saveReviewComparison')).toContainText('Local work in progress');
    await page.locator('#keepLocalButton').click();
    await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Local work in progress');

    await page.locator('#projectConflictOther').click();

    await expect(page.locator('[data-card-id="AO-001"]')).toContainText('External work');
    await expect(page.locator('[data-card-id="AO-001"]')).not.toContainText('Local work in progress');
    await expect(notice).toBeHidden();
  });

  test('keeps a persistent indicator when the user hides a conflict to keep editing', async ({ page }) => {
    await openBoard(page);
    await holdOrdinaryAutosave(page);
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardTitle').fill('Still editing locally');
    await page.locator('#cardPanelClose').click();
    await externalWrite(page, { board: ['Confirm research themes', 'External work'] });

    await page.locator('#projectConflictClose').click();

    await expect(page.locator('#projectConflictDialog')).toBeHidden();
    await expect(page.locator('#saveStateAction')).toBeFocused();
    await expect(page.locator('#saveStateAction')).toHaveText('Choose');
    await expect(page.locator('#saveStateLabel')).toHaveText('Changed in both places');
    await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Still editing locally');
  });

  test('defers the refresh while a ticket dialog is open and applies it on close', async ({ page }) => {
    await openBoard(page);
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardTitle').fill('Typed but not applied');

    await externalWrite(page, { board: RENAME_AO_002 });

    await expect(page.locator('#externalChangeNotice')).toHaveAttribute('data-kind', 'deferred');
    await expect(page.locator('#cardDialog')).toBeVisible();
    await expect(page.locator('#cardTitle')).toHaveValue('Typed but not applied');
    expect(await externalReloads(page)).toBe(0);

    await page.keyboard.press('Escape');

    await expect(page.locator('#cardDialog')).toBeHidden();
    await expect(page.locator('[data-card-id="AO-002"]')).toContainText('Define reporting signal externally');
    await expect(page.locator('#externalChangeNotice')).toBeHidden();
  });

  test('merges a deferred refresh when the open dialog edits a different ticket', async ({ page }) => {
    await openBoard(page);
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardTitle').fill('Applied after the external write');

    await externalWrite(page, { board: RENAME_AO_002 });
    await page.locator('#cardPanelClose').click();

    await expect(page.locator('#externalChangeNotice')).toBeHidden();
    await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Applied after the external write');
    await waitForSaved(page);
    expect(await boardSource(page)).toContain('Define reporting signal externally');
  });

  test('keeps the last valid board when an external write is malformed, then recovers', async ({ page }) => {
    await openBoard(page);
    const original = await boardSource(page);

    await externalWrite(page, { boardSource: '# Harness Board\n\n---\n\n## Inbox\n\n- [ ] broken ticket line\n' });

    const notice = page.locator('#projectConflictDialog');
    await expect(notice).toBeVisible();
    await expect(notice).toContainText('BOARD.md cannot be read.');
    await expect(notice).toContainText('Your version is still here.');
    await expect(notice.getByRole('button', { name: 'Save mine again' })).toBeVisible();
    await expect(notice.getByRole('button', { name: 'Look again' })).toBeVisible();
    await expect(page.locator('#saveStateLabel')).toHaveText('External file invalid');
    await expect(page.locator('.kanban-card')).toHaveCount(6);
    await expect(page.locator('#welcomePanel')).toBeHidden();

    await externalWrite(page, { boardSource: original.replace(RENAME_AO_002[0], RENAME_AO_002[1]) });

    await expect(notice).toBeHidden();
    await expect(page.locator('[data-card-id="AO-002"]')).toContainText('Define reporting signal externally');
    await expect(page.locator('#saveState')).toHaveAttribute('data-state', 'saved');
  });

  test('reports a file that turns malformed during the refresh without replacing the board', async ({ page }) => {
    await openBoard(page);
    await page.evaluate(() => window.ledgerboardHarness.holdExternalReloads());
    await externalWrite(page, { board: RENAME_AO_002 });
    await page.evaluate(() => window.ledgerboardHarness.corruptDisk('# Rewritten mid-refresh\n'));

    await page.evaluate(() => window.ledgerboardHarness.releaseExternalReloads());

    await expect(page.locator('#projectConflictDialog')).toContainText('BOARD.md cannot be read.');
    await expect(page.locator('.kanban-card')).toHaveCount(6);
    await expect(page.locator('#welcomePanel')).toBeHidden();
  });

  test('keeps a ticket edit open and adopts disjoint data while an external refresh is in flight', async ({ page }) => {
    await openBoard(page);
    await page.evaluate(() => window.ledgerboardHarness.holdExternalReloads());
    await externalWrite(page, { board: RENAME_AO_002 });
    await expect(page.locator('[data-card-id="AO-002"]')).toContainText('externally');
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardTitle').fill('Typed during the refresh');

    await page.evaluate(() => window.ledgerboardHarness.releaseExternalReloads());

    await expect(page.locator('#externalChangeNotice')).toBeVisible();
    await expect(page.locator('#cardDialog')).toBeVisible();
    await expect(page.locator('#cardTitle')).toHaveValue('Typed during the refresh');
    await expect(page.locator('[data-card-id="AO-002"]')).toContainText('externally');
  });
});
