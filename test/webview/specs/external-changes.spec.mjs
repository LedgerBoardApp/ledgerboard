import { expect, test } from '@playwright/test';

import {
  addDrawNode, boardSource, columnCardIds, dragCardTo, finishDrag,
  openBoard, openCardDialog, openDecisionNote, saveNow, startDrag,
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
        await page.locator('#submitCardButton').click();
      }
      await page.evaluate(() => window.ledgerboardHarness.releaseExternalReloads());

      expect(await columnCardIds(page, target)).toContain('AO-001');
      await expect(page.locator('#externalChangeNotice')).toHaveAttribute('data-kind', 'conflict');
      await expect(page.locator('#unsavedIndicator')).toBeVisible();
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
    await expect(page.locator('#externalChangeNotice')).toHaveAttribute('data-kind', 'conflict');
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
    await saveNow(page);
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
    await page.locator('#replaceReviewedButton').click();
    await expect(page.locator('#saveState')).toHaveAttribute('data-state', 'saving');
    await page.evaluate(() => window.ledgerboardHarness.releaseExternalReloads());
    expect(await columnCardIds(page, 'done')).toContain('AO-001');
    await expect(page.locator('#saveState')).toHaveAttribute('data-state', 'saving');
    await page.evaluate(() => window.ledgerboardHarness.releaseConfirmedSave());
    await expect(page.locator('#saveState')).toHaveAttribute('data-state', 'saved');
    expect(await boardSource(page)).toContain('- [x] AO-001');
  });

  test('refreshes a clean board in place and keeps filters and focus', async ({ page }) => {
    await openBoard(page);
    await page.locator('#priorityFilter').selectOption('P2');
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
    await page.locator('.view-tab[data-view="analytics"]').click();
    await expect(page.locator('#entityChart')).toContainText('Northstar programme');
  });

  test('keeps unsaved edits and offers a decision when the files change underneath them', async ({ page }) => {
    await openBoard(page);
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardTitle').fill('Local work in progress');
    await page.locator('#submitCardButton').click();
    const reloadsBefore = await externalReloads(page);

    await externalWrite(page, { board: RENAME_AO_002 });

    const notice = page.locator('#externalChangeNotice');
    await expect(notice).toBeVisible();
    await expect(notice).toHaveAttribute('data-kind', 'conflict');
    await expect(notice).toContainText('while you have unsaved changes. Nothing was overwritten.');
    await expect(page.locator('#saveStateLabel')).toHaveText('External change');
    await expect(page.locator('#statusMessage')).toContainText('Your unsaved changes are kept');
    await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Local work in progress');
    await expect(page.locator('[data-card-id="AO-002"]')).not.toContainText('externally');
    expect(await boardSource(page)).toContain('Define reporting signal externally');
    expect(await externalReloads(page)).toBe(reloadsBefore);

    await page.locator('#externalCompareButton').click();
    await expect(page.locator('#saveReviewDialog')).toBeVisible();
    await expect(page.locator('#saveReviewComparison')).toContainText('Define reporting signal externally');
    await expect(page.locator('#saveReviewComparison')).toContainText('Local work in progress');
    await page.locator('#keepLocalButton').click();
    await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Local work in progress');

    page.once('dialog', (dialog) => dialog.accept());
    await page.locator('#externalLoadButton').click();

    await expect(page.locator('[data-card-id="AO-002"]')).toContainText('Define reporting signal externally');
    await expect(page.locator('[data-card-id="AO-001"]')).not.toContainText('Local work in progress');
    await expect(notice).toBeHidden();
  });

  test('keeps the conflict visible when the user chooses to keep editing', async ({ page }) => {
    await openBoard(page);
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardTitle').fill('Still editing locally');
    await page.locator('#submitCardButton').click();
    await externalWrite(page, { board: RENAME_AO_002 });

    await page.locator('#externalDismissButton').click();

    await expect(page.locator('#externalChangeNotice')).toBeHidden();
    await expect(page.locator('#searchInput')).toBeFocused();
    await expect(page.locator('#saveStateLabel')).toHaveText('External change');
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

  test('turns a deferred refresh into a conflict when the open dialog creates local edits', async ({ page }) => {
    await openBoard(page);
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardTitle').fill('Applied after the external write');

    await externalWrite(page, { board: RENAME_AO_002 });
    await page.locator('#submitCardButton').click();

    await expect(page.locator('#externalChangeNotice')).toHaveAttribute('data-kind', 'conflict');
    await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Applied after the external write');
    expect(await externalReloads(page)).toBe(0);
  });

  test('keeps the last valid board when an external write is malformed, then recovers', async ({ page }) => {
    await openBoard(page);
    const original = await boardSource(page);

    await externalWrite(page, { boardSource: '# Harness Board\n\n---\n\n## Inbox\n\n- [ ] broken ticket line\n' });

    const notice = page.locator('#externalChangeNotice');
    await expect(notice).toHaveAttribute('data-kind', 'invalid');
    await expect(notice).toContainText('BOARD.md changed outside LedgerBoard but cannot be loaded');
    await expect(notice).toContainText('The board still shows the last valid version');
    await expect(page.locator('#externalRepairButton')).toBeVisible();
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

    await expect(page.locator('#externalChangeNotice')).toHaveAttribute('data-kind', 'invalid');
    await expect(page.locator('.kanban-card')).toHaveCount(6);
    await expect(page.locator('#welcomePanel')).toBeHidden();
  });

  test('treats unsaved Draw note edits as local work and never refreshes over them', async ({ page }) => {
    await openBoard(page);
    await openDecisionNote(page, 'AO-001');
    await addDrawNode(page, 'kept_step', 'Kept step');
    await page.locator('#drawBackButton').click();
    await expect(page.locator('#drawResumeText')).toContainText('has unsaved changes');
    const reloadsBefore = await externalReloads(page);

    await externalWrite(page, { board: RENAME_AO_002 });

    const notice = page.locator('#externalChangeNotice');
    await expect(notice).toHaveAttribute('data-kind', 'conflict');
    await expect(page.locator('[data-card-id="AO-002"]')).not.toContainText('externally');
    expect(await externalReloads(page)).toBe(reloadsBefore);
    await page.locator('#drawResumeButton').click();
    await expect(page.getByRole('region', { name: 'Flow outline', exact: true })).toContainText('Kept step');
    await expect(page.locator('#drawView')).toHaveAttribute('data-unsaved', 'true');

    await page.locator('#drawSaveButton').click();
    await expect(page.locator('#drawSaveState')).toHaveText('Saved draw/ao-001.md.');
    await page.locator('#drawBackButton').click();
    await externalWrite(page, { board: [RENAME_AO_002[1], 'Define reporting signal after the note was saved'] });

    await expect(page.locator('[data-card-id="AO-002"]')).toContainText('Define reporting signal after the note was saved');
    await expect(notice).toBeHidden();
  });

  test('keeps Draw note edits made while an external refresh is in flight', async ({ page }) => {
    await openBoard(page);
    await page.evaluate(() => window.ledgerboardHarness.holdExternalReloads());
    await externalWrite(page, { board: RENAME_AO_002 });
    await openDecisionNote(page, 'AO-001');
    await addDrawNode(page, 'late_step', 'Late step');

    await page.evaluate(() => window.ledgerboardHarness.releaseExternalReloads());

    await expect(page.locator('#externalChangeNotice')).toHaveAttribute('data-kind', 'conflict');
    await expect(page.locator('[data-card-id="AO-002"]')).not.toContainText('externally');
    await expect(page.getByRole('region', { name: 'Flow outline', exact: true })).toContainText('Late step');
    await expect(page.locator('#drawView')).toHaveAttribute('data-unsaved', 'true');
  });
});
