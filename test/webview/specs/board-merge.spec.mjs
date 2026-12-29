import { expect, test } from '@playwright/test';

import { boardSource, closeSettings, columnCardIds, finishDrag, historySource, holdOrdinaryAutosave, openBoard, openCardDialog, openSettings, quickAdd, selectFilter, startDrag, waitForSaved } from './helpers.mjs';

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
    await page.locator('#cardPanelClose').click();

    await waitForSaved(page);
    await expect(page.locator('#saveStateLabel')).toHaveText('Saved');
    await expect(page.locator('#saveReviewDialog')).toBeHidden();
    expect(await boardSource(page)).toContain('An ordinary local edit');
  });

  test('an unsaved VS Code editor keeps local work and resumes when it is saved', async ({ page }) => {
    await openBoard(page);
    await page.evaluate(() => window.ledgerboardHarness.queueStageFailures([{
      code: 'stale-conflict', documentDiskDivergence: true, editorDirty: true, changedFiles: ['BOARD.md'],
      message: 'An open VS Code editor has unsaved changes to the board files. Save or revert that editor to refresh the board.',
    }]));
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardTitle').fill('Kept while the editor is dirty');
    await page.locator('#cardPanelClose').click();
    await expect(page.locator('#saveStateLabel')).toHaveText('Unsaved changes');
    await expect(page.locator('#statusMessage')).toContainText('An open VS Code editor has unsaved changes');
    await expect(page.locator('#saveReviewDialog')).toBeHidden();
    await expect(page.locator('#projectConflictDialog')).toBeHidden();
    await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Kept while the editor is dirty');
    await page.evaluate(() => window.ledgerboardHarness.externalChange('BOARD.md'));
    await expect.poll(() => boardSource(page)).toContain('Kept while the editor is dirty');
    await waitForSaved(page);
    await expect(page.locator('#saveReviewDialog')).toBeHidden();
  });

  test('merges disjoint edits without a dialog or box and keeps the visible change and focus', async ({ page }) => {
    await openBoard(page);
    await selectFilter(page, '#priorityFilter', 'P2');
    await page.locator('[data-card-id="AO-003"]').focus();
    await external(page, { board: ['Define reporting signal', 'Define reporting signal externally'] });

    await expect(page.locator('[data-card-id="AO-002"]')).toContainText('Define reporting signal externally');
    await expect(page.locator('#externalChangeSummary')).toHaveCount(0);
    await expect(page.locator('#priorityFilter')).toHaveValue('P2');
    await expect(page.locator('[data-card-id="AO-003"]')).toBeFocused();
    await expect(page.locator('#saveReviewDialog')).toBeHidden();
  });

  test('merges different fields on the same ticket and saves without interruption', async ({ page }) => {
    await openBoard(page);
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardAssignee').selectOption('jordan-lee');
    await page.locator('#cardPanelClose').click();
    await external(page, { board: ['Confirm research themes', 'External title'] });

    await waitForSaved(page);
    await expect(page.locator('#saveReviewDialog')).toBeHidden();
    const source = await boardSource(page);
    expect(source).toContain('External title');
    expect(source).toContain('**Assignee:** jordan-lee');
    await expect(page.locator('[data-card-id="AO-001"]')).toContainText('External title');
    await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Jordan Lee');
  });

  test('opens a same-field choice, keeps the board usable and saves unrelated edits', async ({ page }) => {
    await openBoard(page);
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardTitle').fill('Local title');
    await page.locator('#cardPanelClose').click();
    await external(page, { board: ['Confirm research themes', 'External title'] });

    const dialog = page.locator('#projectConflictDialog');
    await expect(dialog).toBeVisible();
    await expect(page.locator('#projectConflictTitle')).toHaveText('“Confirm research themes” has two different titles');
    await expect(page.locator('#projectConflictTitle')).toBeFocused();
    await expect(dialog).toContainText('Local title');
    await expect(dialog).toContainText('External title');
    await expect(page.locator('#saveStateLabel')).toHaveText('Changed in both places');
    await expect(page.locator('#saveReviewDialog')).toBeHidden();
    await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Local title');

    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(page.locator('#saveStateAction')).toHaveText('Choose');
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.locator('#saveStateAction')).toHaveAttribute('data-short', 'Choose');
    expect(await page.locator('#saveStateAction').evaluate((button) => getComputedStyle(button, '::after').content)).toBe('"Choose"');
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.locator('#saveStateAction').click();
    await page.locator('#projectConflictMine').click();
    await waitForSaved(page);
    await expect(dialog).toBeHidden();
    expect(await boardSource(page)).toContain('Local title');
  });

  test('a second contradiction keeps unfinished VS Code typing and saves an unrelated edit', async ({ page }) => {
    await openBoard(page);
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardTitle').fill('Mine first');
    await page.locator('#cardPanelClose').click();
    await external(page, { board: ['Confirm research themes', 'Theirs first'] });
    const dialog = page.locator('#projectConflictDialog');
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardTitle').fill('Mine while typing');
    await external(page, { board: ['Theirs first', 'Theirs second'] });
    await expect(page.locator('#cardTitle')).toHaveValue('Mine while typing');
    await expect(page.locator('#saveStateLabel')).toHaveText('Changed in both places');
    await page.locator('#cardPanelClose').click();
    await expect.poll(() => boardSource(page)).toContain('Theirs second');
    await quickAdd(page, 'Another VS Code ticket');
    await expect.poll(() => boardSource(page)).toContain('Another VS Code ticket');
    await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Mine while typing');
    await page.locator('#saveStateAction').click();
    await expect(dialog).toContainText('Theirs second');
    await expect(dialog).toContainText('Mine while typing');
    await dialog.getByRole('button', { name: 'Mine', exact: true }).click();
    await expect.poll(() => boardSource(page)).toContain('Mine while typing');
  });

  test('a new VS Code contradiction while another waits keeps unfinished typing', async ({ page }) => {
    await openBoard(page);
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardTitle').fill('Mine first');
    await page.locator('#cardPanelClose').click();
    await external(page, { board: ['Confirm research themes', 'Theirs first'] });
    const dialog = page.locator('#projectConflictDialog');
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await openCardDialog(page, 'AO-002');
    await page.locator('#cardTitle').fill('My second');
    await external(page, { board: ['Define reporting signal', 'Their second'] });
    await expect.poll(() => page.evaluate(() => window.ledgerboardHarness.posted.some((item) =>
      item.type === 'boardQuestions' && item.questions?.some((question) => question.id === 'ticket:AO-002:title')))).toBe(true);
    await expect(page.locator('#cardTitle')).toHaveValue('My second');
    await page.locator('#cardTitle').pressSequentially(' one');
    await page.locator('#cardPanelClose').click();
    await expect.poll(() => boardSource(page)).toContain('Their second');
    await expect(page.locator('[data-card-id="AO-002"]')).toContainText('My second one');
    await expect(dialog).toContainText('My second one');
    await page.keyboard.press('Escape');
    await page.locator('#saveStateAction').click();
    await expect(dialog).toContainText('Mine first');
    await dialog.getByRole('button', { name: 'Mine', exact: true }).click();
    await expect(dialog).toContainText('My second one');
    await expect(dialog).toContainText('Their second');
  });

  test('an empty VS Code title while another question waits keeps the external title until mine is valid', async ({ page }) => {
    await openBoard(page);
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardTitle').fill('Mine first');
    await page.locator('#cardPanelClose').click();
    await external(page, { board: ['Confirm research themes', 'Theirs first'] });
    const dialog = page.locator('#projectConflictDialog');
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await openCardDialog(page, 'AO-002');
    await page.locator('#cardTitle').fill('');
    await external(page, { board: ['Define reporting signal', 'Their second'] });
    await expect(page.locator('#cardTitle')).toHaveValue('');
    await expect(page.locator('#cardTitle')).toBeFocused();
    await page.locator('#cardTitle').pressSequentially('My second');
    await expect(page.locator('#cardTitle')).toHaveValue('My second');
    await page.locator('#cardPanelClose').click();
    await expect.poll(() => boardSource(page)).toContain('Their second');
    await expect(page.locator('[data-card-id="AO-002"]')).toContainText('My second');
    await expect.poll(() => page.evaluate(() => window.ledgerboardHarness.posted.some((item) =>
      item.type === 'boardQuestions' && item.questions?.some((question) => question.id === 'ticket:AO-002:title')))).toBe(true);
    await expect(dialog).toContainText('My second');
    await expect(dialog).toContainText('Their second');
    await page.keyboard.press('Escape');
    await page.locator('#saveStateAction').click();
    await expect(dialog).toContainText('Mine first');
    await dialog.getByRole('button', { name: 'Mine', exact: true }).click();
    await expect(dialog).toContainText('My second');
    await expect(dialog).toContainText('Their second');
  });

  test('two VS Code changes while typing keep every letter and the cursor in the active field', async ({ page }) => {
    await openBoard(page);
    await page.evaluate(() => {
      window.__typingExternal = 0;
      window.addEventListener('message', (event) => { if (event.data?.type === 'externalChange') window.__typingExternal++; });
    });
    await openCardDialog(page, 'AO-002');
    const field = page.locator('#cardDescription');
    await field.fill('');
    await field.pressSequentially('first ');
    await external(page, { board: ['Ship assignment history', 'Their third'] });
    await expect.poll(() => page.evaluate(() => window.__typingExternal)).toBe(1);
    await expect(field).toHaveValue('first ');
    await field.pressSequentially('second ');
    await external(page, { board: ['Define reporting signal', 'Their second'] });
    await expect.poll(() => page.evaluate(() => window.__typingExternal)).toBe(2);
    await expect(field).toHaveValue('first second ');
    await expect(field).toBeFocused();
    expect(await field.evaluate((input) => [input.selectionStart, input.selectionEnd])).toEqual([13, 13]);
    await field.pressSequentially('third');
    await page.locator('#cardPanelClose').click();
    await expect.poll(() => boardSource(page)).toContain('first second third');
    expect(await boardSource(page)).toContain('Their third');
    expect(await boardSource(page)).toContain('Their second');
    await expect(page.locator('#projectConflictDialog')).toBeHidden();
  });

  test('saves an unrelated edit while a field conflict remains and does not duplicate history', async ({ page }) => {
    await openBoard(page);
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardTitle').fill('Local title');
    await page.locator('#cardPanelClose').click();
    await openCardDialog(page, 'AO-002');
    await page.locator('#cardTitle').fill('Unrelated local edit');
    await page.locator('#cardPanelClose').click();
    await external(page, { board: ['Confirm research themes', 'External title'] });

    const dialog = page.locator('#projectConflictDialog');
    await expect(dialog).toBeVisible();
    await expect.poll(() => boardSource(page)).toContain('Unrelated local edit');
    expect(await boardSource(page)).toContain('External title');
    await expect(page.locator('#saveStateLabel')).toHaveText('Changed in both places');
    await page.evaluate(() => {
      window.ledgerboardHarness.externalChange('BOARD.md');
      window.ledgerboardHarness.externalChange('KANBAN-HISTORY.md');
    });
    const history = await historySource(page);
    expect(history.match(/"card":"AO-002","event":"updated"/g)).toHaveLength(1);
    await page.locator('#projectConflictOther').click();
    await expect(dialog).toBeHidden();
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
    await page.locator('#cardPanelClose').click();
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

  test('a VS Code field-only review takes over outside tickets and settings without losing mine', async ({ page }) => {
    await openBoard(page);
    await page.evaluate(() => { window.__ordinaryTimeout = window.setTimeout; });
    await holdOrdinaryAutosave(page);
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardTitle').fill('My title');
    await page.locator('#cardPanelClose').click();
    await page.evaluate(() => {
      const harness = window.ledgerboardHarness;
      const model = window.LedgerBoardModel;
      const board = model.parseBoard(harness.boardSource());
      model.findCard(board, 'AO-001').card.title = 'Their first title';
      model.findCard(board, 'AO-002').card.title = 'Their second title';
      board.columns[0].cards.reverse();
      const blocked = board.columns.find((column) => column.id === 'blocked');
      blocked.cards = blocked.cards.filter((card) => card.id !== 'AO-005');
      board.columns[0].cards.push(model.createCard(board, { title: 'Their new ticket', area: 'northstar', columnId: 'inbox' }));
      const config = model.parseConfig(harness.configSource());
      config.entities.find((entry) => entry.id === 'northstar').name = 'Outside label';
      harness.replaceSources({ boardSource: model.serializeBoard(board),
        configSource: model.serializeConfig(harness.configSource(), config) });
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true }));
    });
    const dialog = page.locator('#projectConflictDialog');
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await page.evaluate(() => window.ledgerboardHarness.externalChange('BOARD.md'));
    await expect(page.locator('[data-card-id="AO-002"]')).toContainText('Their second title');
    await expect(page.locator('[data-card-id="AO-007"]')).toContainText('Their new ticket');
    await expect(page.locator('[data-card-id="AO-005"]')).toHaveCount(0);
    await expect(page.locator('[data-card-id="AO-003"]')).toContainText('Outside label');
    await page.evaluate(() => { window.setTimeout = window.__ordinaryTimeout; });
    await quickAdd(page, 'My unrelated edit');
    await expect.poll(() => boardSource(page)).toContain('My unrelated edit');
    const saved = await boardSource(page);
    expect(saved).toContain('Their first title');
    expect(saved).toContain('Their second title');
    expect(saved).toContain('Their new ticket');
    expect(saved).not.toContain('AO-005');
  });

  test('retains a competing move as a field decision', async ({ page }) => {
    await openBoard(page);
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardColumn').selectOption('doing');
    await page.locator('#cardPanelClose').click();
    await page.evaluate(() => {
      const harness = window.ledgerboardHarness;
      const document = window.LedgerBoardModel.parseBoard(harness.boardSource());
      window.LedgerBoardModel.moveCard(document, 'AO-001', 'next');
      harness.externalWrite({ boardSource: window.LedgerBoardModel.serializeBoard(document) });
    });

    await expect(page.locator('#projectConflictDialog')).toContainText('columns');
    await expect(page.locator('#projectConflictDialog')).toContainText('Doing');
    await expect(page.locator('#projectConflictDialog')).toContainText('Next');
    await page.locator('#projectConflictOther').click();
    await expect.poll(() => columnCardIds(page, 'next')).toContain('AO-001');
  });

  test('keeps delete versus edit explicit and exports unresolved work without claiming Saved', async ({ page }) => {
    await openBoard(page);
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardPanelMore').click();
    await page.locator('#deleteCardButton').click();
    await page.locator('#confirmDeleteCardButton').click();
    await external(page, { board: ['Confirm research themes', 'External edit'] });

    const dialog = page.locator('#projectConflictDialog');
    await expect(dialog).toContainText('You deleted “Confirm research themes”');
    await expect(dialog.getByRole('button', { name: 'Keep the ticket' })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Delete it there too' })).toBeVisible();
    await expect(page.locator('#saveStateLabel')).toHaveText('Changed in both places');
    await dialog.getByText('Details', { exact: true }).click();
    const download = page.waitForEvent('download');
    await dialog.getByRole('button', { name: 'Download both versions' }).click();
    expect((await download).suggestedFilename()).toBe('ledgerboard-recovery.json');
    await dialog.getByRole('button', { name: 'Keep the ticket' }).click();
    await expect(page.locator('[data-card-id="AO-001"]')).toContainText('External edit');
    await expect(dialog).toBeHidden();
  });

  test('offers explicit combination for overlapping descriptions', async ({ page }) => {
    await openBoard(page);
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardDescription').fill('Local description');
    await page.locator('#cardPanelClose').click();
    await external(page, { board: ['Consolidate interview findings into three launch themes.', 'External description'] });

    const dialog = page.locator('#projectConflictDialog');
    await expect(dialog).toContainText('two different texts');
    await expect(dialog.locator('mark')).not.toHaveCount(0);
    await dialog.getByRole('button', { name: 'Keep both texts' }).click();
    await waitForSaved(page);
    expect(await page.evaluate(() => window.LedgerBoardModel.findCard(
      window.LedgerBoardModel.parseBoard(window.ledgerboardHarness.boardSource()), 'AO-001',
    ).card.detailValues.description)).toBe('Local description\n\nExternal description');
    await expect(dialog).toBeHidden();
  });

  test('resolves one overlapping field without blocking another decision', async ({ page }) => {
    await openBoard(page);
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardTitle').fill('Local alpha');
    await page.locator('#cardPanelClose').click();
    await openCardDialog(page, 'AO-002');
    await page.locator('#cardTitle').fill('Local beta');
    await page.locator('#cardPanelClose').click();
    await page.evaluate(() => {
      const harness = window.ledgerboardHarness;
      harness.externalWrite({ boardSource: harness.boardSource()
        .replace('Confirm research themes', 'External alpha')
        .replace('Define reporting signal', 'External beta') });
    });
    const dialog = page.locator('#projectConflictDialog');
    await expect(page.locator('#saveStateLabel')).toHaveText('Changed in both places');
    await expect(page.locator('#projectConflictCount')).toHaveText('1 of 2');
    await expect(page.locator('#projectConflictAllMine')).toHaveText('Use mine for both');
    const top = (await dialog.boundingBox()).y;
    await dialog.getByRole('button', { name: 'Mine', exact: true }).click();
    await expect.poll(() => boardSource(page)).toContain('Local alpha');
    await expect(page.locator('#projectConflictTitle')).toContainText('Define reporting signal');
    await expect(page.locator('#projectConflictCount')).toHaveText('2 of 2');
    expect((await dialog.boundingBox()).y).toBe(top);
    await expect(page.locator('#saveStateLabel')).toHaveText('Changed in both places');
    await expect(page.locator('#saveReviewDialog')).toBeHidden();
    await dialog.getByRole('button', { name: 'The other one', exact: true }).click();
    await waitForSaved(page);
    expect(await boardSource(page)).toContain('External beta');
  });

  test('ignores a double click and holds every open question for later', async ({ page }) => {
    await openBoard(page);
    for (const [id, title] of [['AO-001', 'Mine alpha'], ['AO-002', 'Mine beta'], ['AO-003', 'Mine gamma']]) {
      await openCardDialog(page, id);
      await page.locator('#cardTitle').fill(title);
      await page.locator('#cardPanelClose').click();
    }
    await page.evaluate(() => {
      const harness = window.ledgerboardHarness;
      harness.externalWrite({ boardSource: harness.boardSource()
        .replace('Confirm research themes', 'Their alpha')
        .replace('Define reporting signal', 'Their beta')
        .replace('Finalize readiness checklist', 'Their gamma') });
    });
    const dialog = page.locator('#projectConflictDialog');
    await expect(page.locator('#projectConflictCount')).toHaveText('1 of 3');
    await expect(page.locator('#projectConflictAllMine')).toHaveText('Use mine for all three');
    await page.locator('#projectConflictMine').dblclick({ delay: 25 });
    await expect(page.locator('#projectConflictCount')).toHaveText('2 of 3');
    await expect(page.locator('#projectConflictTitle')).toContainText('Define reporting signal');
    await expect(page.locator('#projectConflictAllMine')).toHaveText('Use mine for the rest');
    expect(await boardSource(page)).toContain('Their beta');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await quickAdd(page, 'While choices wait');
    await expect.poll(() => boardSource(page)).toContain('While choices wait');
    await expect(dialog).toBeHidden();
    await expect(page.locator('#saveStateAction')).toHaveText('Choose');
    await page.locator('#saveStateAction').click();
    await expect(page.locator('#projectConflictTitle')).toContainText('Define reporting signal');
    await expect(page.locator('#projectConflictCount')).toHaveText('1 of 2');
  });

  test('marks neighboring changed words once and compares repeated words in order', async ({ page }) => {
    await openBoard(page);
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardDescription').fill('At the tap, old faded words follow');
    await page.locator('#cardPanelClose').click();
    await external(page, { board: ['Consolidate interview findings into three launch themes.', 'At a tap, new bright words follow the path.'] });
    const dialog = page.locator('#projectConflictDialog');
    await expect(dialog).toBeVisible();
    const mine = dialog.locator('#projectConflictMinePicture');
    const other = dialog.locator('#projectConflictOtherPicture');
    await expect(mine.locator('mark')).toHaveText(['the', 'old faded']);
    await expect(other.locator('mark')).toHaveText(['a', 'new bright', 'the path.']);
    await expect(mine).toHaveCSS('align-items', 'start');
    await expect(mine).toHaveCSS('justify-items', 'start');
    await expect(mine.locator('mark').first()).toHaveCSS('box-shadow', 'none');
  });

  test('a reopened VS Code board refreshes a waiting file value before choosing it', async ({ page }) => {
    await openBoard(page);
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardTitle').fill('Mine in VS Code');
    await page.locator('#cardPanelClose').click();
    await external(page, { board: ['Confirm research themes', 'Theirs in the file'] });
    const dialog = page.locator('#projectConflictDialog');
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await page.evaluate(() => {
      const harness = window.ledgerboardHarness;
      const questions = harness.lastPosted('boardQuestions').questions;
      const boardSource = harness.boardSource().replace('Theirs in the file', 'Newer in the file');
      harness.externalWrite({ boardSource });
      window.dispatchEvent(new MessageEvent('message', { data: { type: 'load', bundle: {
        boardSource, configSource: harness.configSource(), historySource: harness.historySource(),
        storage: { adapterId: 'vscode-workspace', capabilities: { externalChangeDetection: true } }, questions,
      } } }));
    });
    await expect(page.locator('[data-card-id="AO-001"]')).toContainText('Mine in VS Code');
    await expect(page.locator('#saveStateAction')).toHaveText('Choose');
    if (await dialog.isHidden()) await page.locator('#saveStateAction').click();
    await expect(dialog).toContainText('Newer in the file');
    await page.locator('#projectConflictOther').click();
    await expect.poll(() => boardSource(page)).toContain('Newer in the file');
  });

  test('an older waiting question never replaces a newer ticket value, even while its dialog is open', async ({ page }) => {
    await openBoard(page);
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardTitle').fill('Mine first');
    await page.locator('#cardPanelClose').click();
    await external(page, { board: ['Confirm research themes', 'Theirs first'] });
    const dialog = page.locator('#projectConflictDialog');
    await expect(dialog).toBeVisible();
    const old = await page.evaluate(() => window.ledgerboardHarness.lastPosted('boardQuestions').questions.find((item) => item.id === 'ticket:AO-001:title'));
    await page.keyboard.press('Escape');
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardTitle').fill('Mine newest');
    await page.locator('#cardPanelClose').click();
    await page.locator('#saveStateAction').click();
    await expect(dialog.locator('#projectConflictMinePicture')).toHaveText('Mine newest');
    await page.evaluate((question) => {
      const harness = window.ledgerboardHarness;
      window.dispatchEvent(new MessageEvent('message', { data: {
        type: 'externalChange', status: 'valid', projectConflict: true, fileNames: ['BOARD.md'],
        bundle: { boardSource: harness.boardSource(), configSource: harness.configSource(), historySource: harness.historySource() },
        conflicts: [question],
      } }));
    }, old);
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('#projectConflictMinePicture')).toHaveText('Mine newest');
    await expect(dialog.locator('#projectConflictOtherPicture')).toHaveText('Theirs first');
    await page.evaluate((question) => {
      window.dispatchEvent(new MessageEvent('message', { data: {
        type: 'projectState', project: { id: 'test-project', kind: 'board', name: 'Test', place: 'onedrive', persistent: true },
        state: { state: 'conflict', conflicts: [question.id] },
      } }));
      window.dispatchEvent(new MessageEvent('message', { data: {
        type: 'projectRemote', id: 'test-project', kind: 'field-conflict', path: question.id, conflict: question,
      } }));
    }, old);
    await expect(dialog.locator('#projectConflictMinePicture')).toHaveText('Mine newest');
    await page.keyboard.press('Escape');
    await page.locator('#saveStateAction').click();
    await expect(dialog.locator('#projectConflictMinePicture')).toHaveText('Mine newest');
    await expect(dialog.locator('#projectConflictOtherPicture')).toHaveText('Theirs first');
  });

  test('settings and ticket fields in a waiting question use their current values and disappear when they agree', async ({ page }) => {
    const fields = [
      ['columns.inbox.name', 'Newest column', 'Inbox', 'columns', '.column-row[data-column-id="inbox"] .column-name-input'],
      ['entities.internal.name', 'Newest label', 'Internal', 'people', '.entity-row[data-directory-id="internal"] input[aria-label="Label name"]'],
      ['people.jordan-lee.name', 'Newest person', 'Jordan Lee', 'people', '.person-row[data-directory-id="jordan-lee"] input[aria-label="Person name"]'],
      ['workspace.name', 'Newest board', 'Harness workspace', 'general', '#configBoardTitle'],
      ['workspace.boardTitle', 'Newest board title', 'Harness board', 'general', '#configBoardTitle'],
    ];
    for (const [field, local, external, pane, selector] of fields) {
      await openBoard(page);
      await openSettings(page, pane);
      const input = page.locator(selector);
      if (field === 'workspace.name') {
        await closeSettings(page);
        await page.evaluate((local) => {
          const harness = window.ledgerboardHarness;
          const model = window.LedgerBoardModel;
          const config = model.parseConfig(harness.configSource());
          config.workspace.name = local;
          const configSource = model.serializeConfig(harness.configSource(), config);
          harness.replaceSources({ configSource });
          window.dispatchEvent(new MessageEvent('message', { data: { type: 'load', bundle: {
            boardSource: harness.boardSource(), configSource, historySource: harness.historySource(),
            storage: { adapterId: 'vscode-workspace', capabilities: { externalChangeDetection: true } },
          } } }));
        }, local);
      } else {
        await input.fill(local);
        await closeSettings(page);
      }
      const send = (external) => page.evaluate(({ field, external }) => {
        const harness = window.ledgerboardHarness;
        const model = window.LedgerBoardModel;
        const config = model.parseConfig(harness.configSource());
        const [list, id, name] = field.split('.');
        if (name) config[list].find((item) => item.id === id)[name] = external;
        else config[list][id] = external;
        const configSource = model.serializeConfig(harness.configSource(), config);
        let boardSource = harness.boardSource();
        if (list === 'columns') {
          const board = model.parseBoard(boardSource);
          boardSource = model.serializeBoard(model.reconfigureColumns(board, config.columns));
        }
        window.dispatchEvent(new MessageEvent('message', { data: {
          type: 'externalChange', status: 'valid', projectConflict: true, fileNames: ['KANBAN-CONFIG.md'],
          bundle: { boardSource, configSource, historySource: harness.historySource() },
          conflicts: [{ id: `config:${field}`, scope: 'config', kind: 'field', field, base: external, local: 'An old local value', external }],
        } }));
      }, { field, external });
      await send(external);
      const dialog = page.locator('#projectConflictDialog');
      if (await dialog.isHidden()) await page.locator('#saveStateAction').click();
      await expect(dialog.locator('#projectConflictMinePicture')).toHaveText(local);
      await expect(dialog.locator('#projectConflictOtherPicture')).toHaveText(external);
      await send(local);
      await expect(dialog).toBeHidden();
    }
  });

  test('a host settings conflict cannot write a prototype field', async ({ page }) => {
    await openBoard(page);
    await page.evaluate(() => {
      const harness = window.ledgerboardHarness;
      window.dispatchEvent(new MessageEvent('message', { data: {
        type: 'externalChange', status: 'valid', projectConflict: true, fileNames: ['KANBAN-CONFIG.md'],
        bundle: { boardSource: harness.boardSource(), configSource: harness.configSource(), historySource: harness.historySource() },
        conflicts: [{ id: 'config:__proto__.polluted', scope: 'config', kind: 'field', field: '__proto__.polluted', local: null, external: true }],
      } }));
    });
    await expect(page.locator('#projectConflictDialog')).toBeVisible();
    await page.locator('#projectConflictOther').click();
    await expect(page.locator('#toastRegion .toast')).toContainText('This settings field cannot be changed.');
    expect(await page.evaluate(() => ({}).polluted)).toBeUndefined();
    await expect(page.locator('#projectConflictDialog')).toBeVisible();
  });

  for (const field of ['title', 'description']) {
    test(`a same-ticket external change keeps the focused ${field} and its trailing space`, async ({ page }) => {
      await page.clock.install();
      await openBoard(page);
      await openCardDialog(page, 'AO-001');
      const selector = field === 'title' ? '#cardTitle' : '#cardDescription';
      const input = page.locator(selector);
      const value = field === 'title' ? 'A title with a space ' : 'Half a sentence, and the rest ';
      await input.fill(value);
      await page.clock.fastForward(1100);
      await expect(input).toHaveValue(value);
      await external(page, { board: field === 'title'
        ? ['Consolidate interview findings into three launch themes.', 'A new external description']
        : ['Confirm research themes', 'A new external title'] });
      await page.clock.fastForward(1600);
      await expect.poll(() => boardSource(page)).toContain(field === 'title' ? 'A new external description' : 'A new external title');
      await expect(input).toHaveValue(value);
      await expect(input).toBeFocused();
      await input.press('End');
      await input.pressSequentially('more');
      await expect(input).toHaveValue(`${value}more`);
    });
  }

  test('the field dialog stays readable in light, dark and both VS Code high contrast themes', async ({ page }) => {
    await openBoard(page);
    await openCardDialog(page, 'AO-001');
    await page.locator('#cardTitle').fill('Mine');
    await page.locator('#cardPanelClose').click();
    await external(page, { board: ['Confirm research themes', 'Theirs'] });
    const dialog = page.locator('#projectConflictDialog');
    await expect(dialog).toBeVisible();
    for (const theme of ['light', 'dark', 'high-contrast', 'high-contrast-light']) {
      await page.evaluate((theme) => {
        document.body.classList.remove('vscode-light', 'vscode-dark', 'vscode-high-contrast', 'vscode-high-contrast-light');
        document.body.classList.add(`vscode-${theme}`);
        if (theme === 'high-contrast-light') document.body.classList.add('vscode-high-contrast');
      }, theme);
      await page.keyboard.press('Tab');
      await page.locator('#projectConflictMine').focus();
      await expect(page.locator('#projectConflictMine')).toHaveCSS('outline-style', 'solid');
      const colors = await dialog.evaluate((node) => {
        const style = getComputedStyle(node);
        return [style.color, style.backgroundColor];
      });
      expect(colors[0]).not.toBe(colors[1]);
      await expect(page.locator('#projectConflictTitle')).toBeVisible();
    }
    await page.emulateMedia({ forcedColors: 'active' });
    await expect(page.locator('#projectConflictMine')).toHaveCSS('border-style', 'solid');
  });

  test('keeps concurrent ticket proposals and assigns a new ID without asking', async ({ page }) => {
    await openBoard(page);
    await quickAdd(page, 'Local proposal', { area: 'internal' });
    await page.evaluate(() => {
      const harness = window.ledgerboardHarness;
      const document = window.LedgerBoardModel.parseBoard(harness.boardSource());
      const card = window.LedgerBoardModel.createCard(document, { title: 'External proposal', area: 'internal', columnId: 'inbox' });
      document.columns[0].cards.push(card);
      harness.externalWrite({ boardSource: window.LedgerBoardModel.serializeBoard(document) });
    });
    await waitForSaved(page);
    const source = await boardSource(page);
    expect(source).toContain('AO-007 — External proposal');
    expect(source).toContain('AO-008 — Local proposal');
    await expect(page.locator('[data-card-id="AO-008"]')).toContainText('Local proposal');
    await expect(page.locator('.kanban-card').filter({ hasText: 'Local proposal' })).toHaveCount(1);
    await expect(page.locator('#projectConflictDialog')).toBeHidden();
  });

  test('a VS Code save follows the assigned ticket number without duplicating an open ticket', async ({ page }) => {
    await openBoard(page);
    await holdOrdinaryAutosave(page);
    await quickAdd(page, 'Local proposal');
    await openCardDialog(page, 'AO-007');
    await page.locator('#cardColumn').selectOption('next');
    await page.locator('#cardTitle').focus();
    await page.locator('#cardTitle').evaluate((input) => input.setSelectionRange(4, 4));
    await page.evaluate(() => {
      const harness = window.ledgerboardHarness;
      const model = window.LedgerBoardModel;
      const board = model.parseBoard(harness.boardSource());
      const done = board.columns.find((column) => column.id === 'done');
      const external = model.createCard(board, { title: 'External proposal', area: 'internal', columnId: 'done' });
      external.checked = true;
      done.cards.push(external);
      harness.replaceSources({ boardSource: model.serializeBoard(board) });
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true }));
    });
    await expect.poll(() => boardSource(page)).toContain('AO-008 — Local proposal');
    expect(await boardSource(page)).toContain('AO-007 — External proposal');
    await expect(page.locator('[data-card-id="AO-008"]')).toContainText('Local proposal');
    await expect(page.locator('.kanban-card').filter({ hasText: 'Local proposal' })).toHaveCount(1);
    expect(await columnCardIds(page, 'next')).toContain('AO-008');
    expect(await columnCardIds(page, 'done')).toContain('AO-007');
    await expect(page.locator('#cardId')).toHaveValue('AO-008');
    await expect(page.locator('#cardColumn')).toHaveValue('next');
    await expect(page.locator('#cardTitle')).toBeFocused();
    expect(await page.locator('#cardTitle').evaluate((input) => input.selectionStart)).toBe(4);
  });

  test('does not interrupt a drag when an earlier automatic edit finishes saving', async ({ page }) => {
    await openBoard(page);
    await page.evaluate(() => window.ledgerboardHarness.holdConfirmedSave());
    await openCardDialog(page, 'AO-002');
    await page.locator('#cardTitle').fill('Saved while dragging');
    await page.locator('#cardPanelClose').click();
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

  test('accepts an external history rewrite without a question', async ({ page }) => {
    await openBoard(page);
    const original = await historySource(page);
    await page.evaluate(() => {
      const harness = window.ledgerboardHarness;
      harness.externalWrite({ historySource: harness.historySource().replace('Ship assignment history', 'Rewritten history title') });
    });
    await expect.poll(() => historySource(page)).toContain('Rewritten history title');
    expect(await historySource(page)).not.toBe(original);
    await expect(page.locator('#projectConflictDialog')).toBeHidden();
    await expect(page.locator('#saveReviewDialog')).toBeHidden();
  });
});
