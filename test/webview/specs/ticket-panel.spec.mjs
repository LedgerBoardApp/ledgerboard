import { expect, test } from '@playwright/test';

import { boardSource, columnCardIds, dragCardTo, holdOrdinaryAutosave, historySource, openBoard, openCardDialog, openSettings, quickAdd, saveNow } from './helpers.mjs';

const card = (page, id) => page.locator(`[data-card-id="${id}"]`);
const panel = (page) => page.locator('#cardDialog');

test('keeps the board interactive beside a named ticket panel and restores keyboard focus', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1280, height: 720 });
  await openBoard(page);
  await card(page, 'AO-001').focus();
  await page.keyboard.press('Enter');
  await expect(panel(page)).toHaveAccessibleName('AO-001, Confirm research themes');
  await expect(panel(page)).toHaveAttribute('aria-modal', 'false');
  await expect(page.locator('#cardTitle')).toBeFocused();
  await expect(page.locator('#cardTitle')).toHaveCSS('outline-style', 'solid');
  await page.keyboard.press('Tab');
  await expect(page.locator('#cardDescription')).toBeFocused();
  await expect(page.locator('#cardDescription')).toHaveCSS('outline-style', 'solid');
  await page.keyboard.press('Shift+Tab');
  await expect(card(page, 'AO-001')).toHaveClass(/is-open/);
  const bounds = await panel(page).boundingBox();
  expect(bounds).toMatchObject({ x: 864, y: 112, width: 416, height: 608 });
  await expect(panel(page).getByRole('button', { name: 'Save changes' })).toHaveCount(0);
  await expect(panel(page).getByRole('button', { name: 'Cancel' })).toHaveCount(0);
  await expect(page.locator('#boardCanvas')).toHaveCSS('overflow-x', 'auto');
  await page.locator('#searchInput').fill('assignment');
  await expect(card(page, 'AO-004')).not.toHaveClass(/is-filtered-out/);
  await expect(card(page, 'AO-001')).toHaveClass(/is-filtered-out/);
  await page.locator('#searchInput').fill('');
  await card(page, 'AO-002').click();
  await expect(panel(page)).toHaveAccessibleName('AO-002, Define reporting signal');
  await expect(panel(page)).toBeFocused();
  await expect(page.locator('#cardTitle')).not.toBeFocused();
  await expect(page.locator('#cardTitle')).toHaveCSS('outline-style', 'none');
  await expect(card(page, 'AO-001')).not.toHaveClass(/is-open/);
  await expect(card(page, 'AO-002')).toHaveClass(/is-open/);
  await page.keyboard.press('Escape');
  await expect(panel(page)).toBeHidden();
  await expect(card(page, 'AO-002')).toBeFocused();
  expect(errors).toEqual([]);
});

test('reveals a far ticket without moving the toolbar or jumping when the panel closes', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1280, height: 720 });
  await openBoard(page);
  const toolbar = await page.locator('#addCardButton').boundingBox();
  await openCardDialog(page, 'AO-006');
  const side = await panel(page).boundingBox();
  const ticket = await card(page, 'AO-006').boundingBox();
  expect(ticket.x + ticket.width).toBeLessThanOrEqual(side.x);
  expect((await page.locator('#addCardButton').boundingBox()).x).toBe(toolbar.x);
  const scroll = await page.locator('#boardCanvas').evaluate((canvas) => canvas.scrollLeft);
  expect(scroll).toBeGreaterThan(0);
  await page.keyboard.press('Escape');
  await expect(panel(page)).toBeHidden();
  await expect(card(page, 'AO-006')).toBeFocused();
  expect(await page.locator('#boardCanvas').evaluate((canvas) => canvas.scrollLeft)).toBe(scroll);
  expect(errors).toEqual([]);
});

test('returns from the top-level Diagrams view to the board with applied text', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await openBoard(page);
  await openCardDialog(page, 'AO-001');
  await page.locator('#cardTitle').fill('Applied before Diagrams');
  await page.locator('#boardTab').evaluate((button) => button.click());
  await page.locator('#diagramsTab').click();
  await expect(panel(page)).toBeHidden();
  await expect(page.locator('#diagramsView')).toBeVisible();
  await page.locator('#boardTab').click();
  await expect(page.locator('#boardView')).toBeVisible();
  await expect(card(page, 'AO-001')).toContainText('Applied before Diagrams');
  expect(errors).toEqual([]);
});

test('debounces text without losing it on redraw and applies selects immediately', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-04-03T12:00:00.000Z') });
  await page.clock.pauseAt(new Date('2026-04-03T12:00:10.000Z'));
  await openBoard(page);
  await holdOrdinaryAutosave(page);
  await openCardDialog(page, 'AO-001');
  const title = page.locator('#cardTitle');
  await title.fill('First draft');
  await title.fill('Final title');
  await expect(card(page, 'AO-001')).toContainText('Confirm research themes');
  await expect(page.locator('#unsavedIndicator')).toBeVisible();
  await page.clock.fastForward(950);
  await expect(card(page, 'AO-001')).toContainText('Confirm research themes');
  await page.clock.fastForward(60);
  await expect(card(page, 'AO-001')).toContainText('Final title');
  await expect(title).toBeFocused();
  await page.locator('#cardPriority').selectOption('P1');
  await expect(card(page, 'AO-001').locator('.card-priority')).toContainText('P1');
  await expect(page.locator('#cardPriority')).toHaveValue('P1');
  await expect(panel(page)).toBeVisible();
  await saveNow(page);
  await title.fill('Title while a save redraws');
  await title.evaluate((input) => input.setSelectionRange(4, 9));
  await page.evaluate(() => document.querySelector('#searchInput').dispatchEvent(new Event('input', { bubbles: true })));
  await expect(title).toBeFocused();
  expect(await title.evaluate((input) => [input.selectionStart, input.selectionEnd])).toEqual([4, 9]);
  await title.blur();
  await saveNow(page);
  expect(await boardSource(page)).toContain('AO-001 — Title while a save redraws · P1');
  const events = await page.evaluate((source) => window.LedgerBoardModel.parseHistory(source).events
    .filter((event) => event.card === 'AO-001' && event.event === 'updated'), await historySource(page));
  expect(events).toHaveLength(2);
  expect(events[0].changes).toEqual(['title', 'priority']);
  expect(events[1].changes).toEqual(['title']);
});

test('keeps a multiline title on one Markdown line', async ({ page }) => {
  await openBoard(page);
  await openCardDialog(page, 'AO-001');
  const title = page.locator('#cardTitle');
  await title.fill('A title that wraps\nbut stays on one Markdown line');
  await expect(title).toHaveValue('A title that wraps but stays on one Markdown line');
  await title.press('End');
  await title.press('Enter');
  await expect(title).toHaveValue('A title that wraps but stays on one Markdown line ');
  await title.press('Backspace');
  await page.locator('#cardPanelClose').click();
  await expect.poll(() => boardSource(page)).toContain('A title that wraps but stays on one Markdown line');
  const source = await boardSource(page);
  expect(source).toContain('AO-001 — A title that wraps but stays on one Markdown line ·');
  expect(source).not.toContain('A title that wraps\nbut stays');
});

test('reports oversized titles and Details without cutting the paste, and keeps 10,000 details characters', async ({ page }) => {
  await openBoard(page);
  await openCardDialog(page, 'AO-001');
  const title = page.locator('#cardTitle');
  const details = page.locator('#cardDescription');
  const error = page.locator('#cardDescriptionError');
  const titleText = `Title ${'x'.repeat(155)}`;
  await title.fill(titleText);
  await expect(title).toHaveValue(titleText);
  await expect(page.locator('#cardTitleError')).toHaveText('Ticket titles can contain at most 140 characters. Shorten it to save.');
  await title.fill('A title');
  await expect(page.locator('#cardTitleError')).toBeHidden();
  await details.fill('x'.repeat(10_000));
  await expect(details).toHaveValue('x'.repeat(10_000));
  await expect(error).toBeHidden();
  await details.blur();
  await saveNow(page);
  expect((await boardSource(page)).includes('A title')).toBe(true);
  expect((await boardSource(page)).includes('x'.repeat(10_000))).toBe(true);

  await openCardDialog(page, 'AO-001');
  await details.fill(`${'x'.repeat(10_000)}y`);
  await expect(details).toHaveValue(`${'x'.repeat(10_000)}y`);
  await expect(details).toHaveAttribute('aria-invalid', 'true');
  await expect(error).toHaveText('Details can contain at most 10,000 characters. Shorten it to save.');
  await details.blur();
  await expect(error).toBeVisible();
  await page.locator('#cardPanelClose').click();
  await expect(panel(page)).toBeVisible();
  await expect(details).toBeFocused();
  await details.fill('Shortened');
  await expect(error).toBeHidden();
  await details.blur();
  await saveNow(page);
  await expect.poll(() => boardSource(page)).toContain('Shortened');
});

test('a ticket-specific save refusal names the field without moving focus, and the bar leads back to it', async ({ page }) => {
  await openBoard(page);
  await openCardDialog(page, 'AO-001');
  await page.locator('#cardDescription').fill('Kept while saving');
  await page.locator('#cardPanelClose').click();
  await page.locator('#searchInput').focus();
  await page.evaluate(() => window.ledgerboardHarness.queueStageFailures([{
    code: 'validation-failure',
    message: 'Description for AO-001 must use exactly six spaces before its continuation on line 49.',
  }]));
  await page.locator('#saveButton').dispatchEvent('click');
  await expect(page.locator('#saveStateDetail')).toHaveText('Could not save AO-001: check its Details field.');
  await expect(page.locator('#saveStateDetail')).not.toContainText('line 49');
  await expect(panel(page)).toBeHidden();
  await expect(page.locator('#searchInput')).toBeFocused();
  await page.locator('#saveStateAction').click();
  await expect(panel(page)).toBeVisible();
  await expect(page.locator('#cardDescription')).toBeFocused();
  await expect(page.locator('#cardDescription')).toHaveValue('Kept while saving');
});

test('the debounce applies tidied text without eating a trailing space or newline while typing', async ({ page }) => {
  await page.clock.install();
  await openBoard(page);
  await holdOrdinaryAutosave(page);
  await openCardDialog(page, 'AO-001');
  const title = page.locator('#cardTitle');
  const details = page.locator('#cardDescription');
  await title.fill('buy milk ');
  await page.clock.fastForward(1100);
  await expect(title).toHaveValue('buy milk ');
  await expect(card(page, 'AO-001').locator('h3')).toHaveText('buy milk');
  await title.press('End');
  await title.pressSequentially('and bread');
  await expect(title).toHaveValue('buy milk and bread');
  await title.press('Enter');
  await page.clock.fastForward(1100);
  await expect(title).toHaveValue('buy milk and bread ');
  await title.pressSequentially('next');
  await expect(title).toHaveValue('buy milk and bread next');
  await title.blur();
  await expect(title).toHaveValue('buy milk and bread next');
  await details.fill('first  \n');
  await page.clock.fastForward(1100);
  await expect(details).toHaveValue('first  \n');
  await details.press('End');
  await details.pressSequentially('second');
  await expect(details).toHaveValue('first  \nsecond');
  await details.blur();
  await expect(details).toHaveValue('first\nsecond');
});

test('keeps only the first name on cards and the full name in a tooltip', async ({ page }) => {
  await openBoard(page);
  const ticket = card(page, 'AO-001');
  const visibleName = ticket.locator('.person-short-name');
  const assignee = ticket.locator('.card-assignee');
  await expect(visibleName).toHaveText('Maya');
  await expect(visibleName).toBeVisible();
  await expect(assignee).toHaveAttribute('title', 'Maya Chen');
  await expect(ticket).toContainText('Maya Chen');
  await expect(ticket.locator('.person-name .visually-hidden')).toHaveText('Maya Chen');
  const longName = 'Alexandra Marianne Verylong Familyname';
  await page.evaluate((name) => {
    const model = window.LedgerBoardModel;
    const harness = window.ledgerboardHarness;
    const config = model.parseConfig(harness.configSource());
    config.people.find((person) => person.id === 'maya-chen').name = name;
    harness.externalWrite({ configSource: model.serializeConfig(harness.configSource(), config) });
  }, longName);
  await expect(visibleName).toHaveText('Alexandra');
  await expect(visibleName).toBeVisible();
  await expect(assignee).toHaveAttribute('title', longName);
  await expect(ticket.locator('.person-name .visually-hidden')).toHaveText(longName);
  await expect(ticket.locator('.person-name')).toHaveCSS('text-overflow', 'ellipsis');
});

test('hand-written long names and ticket text open intact and stay within card edges', async ({ page }) => {
  await openBoard(page);
  const values = { title: 'T'.repeat(160), details: 'D'.repeat(10_010), label: 'L'.repeat(95), person: 'P'.repeat(95),
    workspace: 'W'.repeat(90), board: 'B'.repeat(90) };
  await page.evaluate((values) => {
    const model = window.LedgerBoardModel;
    const harness = window.ledgerboardHarness;
    const board = model.parseBoard(harness.boardSource());
    const config = model.parseConfig(harness.configSource());
    const card = model.findCard(board, 'AO-001').card;
    card.title = values.title;
    card.detailValues.description = values.details;
    card.detailValues.assignee = config.people[0].id;
    card.area = config.entities[0].id;
    config.entities[0].name = values.label;
    config.people[0].name = values.person;
    config.workspace.name = values.workspace;
    config.workspace.boardTitle = values.board;
    harness.externalWrite({ boardSource: model.serializeBoard(board), configSource: model.serializeConfig(harness.configSource(), config) });
  }, values);
  const ticket = card(page, 'AO-001');
  await expect(ticket.locator('h3')).toHaveText(values.title);
  await expect(ticket.locator('.card-entity')).toHaveAttribute('title', values.label);
  await expect(ticket.locator('.card-assignee')).toHaveAttribute('title', values.person);
  await expect(ticket.locator('.person-short-name')).toHaveText(values.person);
  await expect(ticket.locator('.person-name .visually-hidden')).toHaveText(values.person);
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 720 });
    const geometry = await ticket.evaluate((element) => {
      const title = element.querySelector('h3');
      const label = element.querySelector('.card-entity span:last-child');
      const person = element.querySelector('.person-name');
      const priority = element.querySelector('.card-priority');
      const priorityText = priority.querySelector('span:last-child');
      const assignee = element.querySelector('.card-assignee');
      const box = (node) => {
        const rect = node.getBoundingClientRect();
        return { left: rect.left, right: rect.right, width: rect.width };
      };
      return { width: element.clientWidth, scroll: element.scrollWidth, title: getComputedStyle(title).overflowWrap,
        label: [getComputedStyle(label).whiteSpace, getComputedStyle(label).textOverflow],
        person: [getComputedStyle(person).whiteSpace, getComputedStyle(person).textOverflow],
        personScroll: person.scrollWidth, priority: box(priority), priorityText: box(priorityText),
        assignee: box(assignee), personBox: box(person) };
    });
    expect(geometry.scroll).toBeLessThanOrEqual(geometry.width + 1);
    expect(geometry.title).toBe('anywhere');
    expect(geometry.label).toEqual(['nowrap', 'ellipsis']);
    expect(geometry.person).toEqual(['nowrap', 'ellipsis']);
    expect(geometry.personScroll).toBeGreaterThan(geometry.personBox.width + 1);
    expect(geometry.priority.width).toBeGreaterThanOrEqual(geometry.priorityText.width + 12);
    expect(geometry.priority.right).toBeLessThanOrEqual(geometry.assignee.left);
    expect(geometry.priorityText.right).toBeLessThanOrEqual(geometry.personBox.left);
  }
  await page.setViewportSize({ width: 1280, height: 720 });
  await openCardDialog(page, 'AO-001');
  await expect(page.locator('#cardTitle')).toHaveValue(values.title);
  await expect(page.locator('#cardTitleError')).toBeHidden();
  await expect(page.locator('#cardDescription')).toHaveValue(values.details);
  await expect(page.locator('#cardDescriptionError')).toBeHidden();
  await page.locator('#cardPanelClose').click();
  await openSettings(page);
  await expect(page.locator('#configWorkspaceName')).toHaveCount(0);
  expect(await page.evaluate(() => window.ledgerboardHarness.configSource())).toContain(values.workspace);
  await expect(page.locator('#configBoardTitle')).toHaveValue(values.board);
  await expect(page.locator('#configBoardTitle')).toHaveAttribute('maxlength', '80');
  await openSettings(page, 'people');
  await expect(page.locator('#peopleList input[aria-label="Person name"]').first()).toHaveValue(values.person);
  await expect(page.locator('#peopleList input[aria-label="Person name"]').first()).toHaveAttribute('maxlength', '80');
  await expect(page.locator('#entityList input[aria-label="Label name"]').first()).toHaveValue(values.label);
  await expect(page.locator('#entityList input[aria-label="Label name"]').first()).toHaveAttribute('maxlength', '80');
});

test('flushes both text fields before switching tickets, leaving the view, saving and closing', async ({ page }) => {
  await openBoard(page);
  await holdOrdinaryAutosave(page);
  await openCardDialog(page, 'AO-001');
  await page.locator('#cardTitle').fill('Applied on switch');
  await card(page, 'AO-002').click();
  await expect(card(page, 'AO-001')).toContainText('Applied on switch');
  await expect(page.locator('#cardTitle')).toHaveValue('Define reporting signal');
  await page.locator('#cardDescription').fill('Applied on view change');
  await page.locator('#boardAnalyticsButton').click();
  await expect(panel(page)).toBeHidden();
  await expect(page.locator('#analyticsView')).toBeVisible();
  await page.locator('#boardTab').click();
  await expect(card(page, 'AO-002')).toContainText('Applied on view change');
  await openCardDialog(page, 'AO-002');
  await page.locator('#cardTitle').fill('Applied on manual save');
  await page.keyboard.press('Control+s');
  await expect(page.locator('#saveReviewDialog')).toBeVisible();
  await page.locator('#replaceReviewedButton').click();
  await expect.poll(() => boardSource(page)).toContain('Applied on manual save');
  await expect.poll(() => boardSource(page)).toContain('Applied on view change');
  await page.locator('#cardDescription').fill('Applied on close');
  await panel(page).getByRole('button', { name: 'Close' }).click();
  await expect(card(page, 'AO-002')).toContainText('Applied on close');
  await saveNow(page);
  expect(await boardSource(page)).toContain('Applied on close');
});

test('persists an open edit before a different board replaces the current one', async ({ page }) => {
  await openBoard(page);
  await page.evaluate(() => window.ledgerboardHarness.holdConfirmedSave());
  await openCardDialog(page, 'AO-001');
  await page.locator('#cardTitle').fill('Saved before switching boards');
  await page.evaluate(() => {
    const model = window.LedgerBoardModel;
    const bundle = model.createDraftBundle();
    const config = model.parseConfig(bundle.configSource);
    config.workspace.boardTitle = 'Next board';
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'load', bundle: {
      ...bundle, rootName: 'Next board', configSource: model.serializeConfig(bundle.configSource, config),
      storage: { adapterId: 'vscode-workspace', capabilities: { conditionalWrite: false } },
    } } }));
  });
  await expect(card(page, 'AO-001')).toContainText('Saved before switching boards');
  await expect(page.locator('#boardTitle')).toHaveText('Harness board');
  await expect.poll(() => page.evaluate(() => Boolean(window.ledgerboardHarness.lastPosted('confirmSave')))).toBe(true);
  await page.evaluate(() => window.ledgerboardHarness.releaseConfirmedSave());
  await expect(page.locator('#boardTitle')).toHaveText('Next board');
  await expect(panel(page)).toBeHidden();
  await expect.poll(() => boardSource(page)).toContain('Saved before switching boards');
});

test('flushes a pending edit before reload without asking when the edit is already saved', async ({ page }) => {
  await openBoard(page);
  await holdOrdinaryAutosave(page);
  await page.evaluate(() => window.ledgerboardHarness.holdConfirmedSave());
  await openCardDialog(page, 'AO-001');
  await page.locator('#cardTitle').fill('Applied before reload');
  await page.locator('#reloadButton').evaluate((button) => button.click());
  await expect(card(page, 'AO-001')).toContainText('Applied before reload');
  await expect.poll(() => page.evaluate(() => Boolean(window.ledgerboardHarness.lastPosted('confirmSave')))).toBe(true);
  await expect(page.locator('#saveReviewDialog')).toBeHidden();
  await page.evaluate(() => window.ledgerboardHarness.releaseConfirmedSave());
  await expect.poll(() => boardSource(page)).toContain('Applied before reload');
  await expect(card(page, 'AO-001')).toContainText('Applied before reload');
  await expect.poll(() => page.evaluate(() => Boolean(window.ledgerboardHarness.lastPosted('reload')))).toBe(true);
});

test('guards leave-page and update safety while applying pending text before a page reload', async ({ page }) => {
  await openBoard(page);
  await holdOrdinaryAutosave(page);
  await openCardDialog(page, 'AO-001');
  await page.locator('#cardTitle').fill('Pending at page reload');
  expect(await page.evaluate(() => window.LedgerBoardSession.updateSafety().status)).toBe('editing');
  expect(await page.evaluate(() => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  })).toBe(true);
  await expect(card(page, 'AO-001')).toContainText('Pending at page reload');
  expect(await page.evaluate(() => window.LedgerBoardSession.updateSafety().status)).toBe('unsaved');
  await saveNow(page);
  expect(await page.evaluate(() => window.LedgerBoardSession.updateSafety().status)).toBe('clean');
});

test('edits five tickets in a row without a confirmation and keeps board shortcuts working', async ({ page }) => {
  await openBoard(page);
  await holdOrdinaryAutosave(page);
  const ids = ['AO-001', 'AO-002', 'AO-003', 'AO-004', 'AO-005'];
  for (const [index, id] of ids.entries()) {
    await openCardDialog(page, id);
    await page.locator('#cardTitle').fill(`Immediate edit ${index + 1}`);
    await expect(panel(page)).toBeVisible();
    await expect(page.locator('#saveReviewDialog')).toBeHidden();
  }
  await page.keyboard.press('Escape');
  for (const [index, id] of ids.entries()) await expect(card(page, id)).toContainText(`Immediate edit ${index + 1}`);
  await openCardDialog(page, 'AO-001');
  await page.locator('#cardColumn').focus();
  await page.keyboard.press('Escape');
  await expect(panel(page)).toBeHidden();
  await openCardDialog(page, 'AO-001');
  await page.locator('#cardColumn').selectOption('doing');
  await expect(page.locator('#statusMessage')).toHaveText('AO-001 moved to Doing');
  await expect(page.locator('.card-list[data-column="doing"] [data-card-id="AO-001"]')).toHaveCount(1);
  await expect(panel(page)).toBeVisible();
  await card(page, 'AO-001').focus();
  await page.keyboard.press('Alt+ArrowRight');
  await expect(page.locator('.card-list[data-column="blocked"] [data-card-id="AO-001"]')).toHaveCount(1);
  await expect(page.locator('#cardColumn')).toHaveValue('blocked');
  await expect(panel(page)).toBeVisible();
  await page.keyboard.press('n');
  await expect(page.locator('#quickAddComposer textarea')).toBeFocused();
  await page.keyboard.press('Escape');
  await quickAdd(page, 'Added beside an open ticket');
  await expect(panel(page)).toBeVisible();
  await expect(page.locator('#cardTitle')).toHaveValue('Immediate edit 1');
  expect(await columnCardIds(page, 'blocked')).toContain('AO-001');
});

test('closes an open select before the panel and closes a closed select panel in one Escape', async ({ page }) => {
  await openBoard(page);
  await openCardDialog(page, 'AO-001');
  const select = page.locator('#cardColumn');
  await select.focus();
  await page.keyboard.press('Escape');
  await expect(panel(page)).toBeHidden();
  await openCardDialog(page, 'AO-001');
  await select.click();
  await expect.poll(() => select.evaluate((element) => element.matches(':open'))).toBe(true);
  await page.keyboard.press('Escape');
  await expect(panel(page)).toBeVisible();
  await expect.poll(() => select.evaluate((element) => element.matches(':open'))).toBe(false);
  await page.keyboard.press('Escape');
  await expect(panel(page)).toBeHidden();
});

test('keeps dragging and the selected column in sync while a panel is open', async ({ page }) => {
  await openBoard(page);
  await openCardDialog(page, 'AO-001');
  await dragCardTo(page, 'AO-001', 'doing');
  await expect(page.locator('.card-list[data-column="doing"] [data-card-id="AO-001"]')).toHaveCount(1);
  await expect(page.locator('#cardColumn')).toHaveValue('doing');
  await expect(card(page, 'AO-001')).toHaveClass(/is-open/);
  await expect(panel(page)).toBeVisible();
  await expect(panel(page)).toBeFocused();
});

test('fills a phone and grows the title without hiding the other fields', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openBoard(page);
  await openCardDialog(page, 'AO-001');
  const bounds = await panel(page).boundingBox();
  expect(bounds).toMatchObject({ x: 0, y: 112, width: 390, height: 732 });
  const title = page.locator('#cardTitle');
  const initial = await title.boundingBox();
  await title.fill('A longer title that grows across several lines on a phone without losing the ticket details');
  await expect.poll(async () => (await title.boundingBox()).height).toBeGreaterThan(initial.height);
  const details = page.locator('#cardDescription');
  await expect(details).toBeVisible();
  await expect(details).toHaveAttribute('placeholder', 'Add details');
  await expect(details).toHaveCSS('resize', 'none');
  await expect(page.locator('.ticket-description-field > span.visually-hidden')).toHaveText('Details');
  await details.fill('');
  const detailsHeight = (await details.boundingBox()).height;
  await details.fill('A longer description that grows in place across several lines on a phone.\nIt keeps the next fields visible without a resize handle.');
  await expect.poll(async () => (await details.boundingBox()).height).toBeGreaterThan(detailsHeight);
  await expect(page.locator('#cardColumn')).toBeVisible();
  await expect(page.locator('#cardPanelClose')).toBeVisible();
});

test('refuses an empty title beside the field without replacing the old title', async ({ page }) => {
  await openBoard(page);
  await openCardDialog(page, 'AO-001');
  const title = page.locator('#cardTitle');
  const details = page.locator('#cardDescription');
  await title.fill('   ');
  await page.keyboard.press('Tab');
  await expect(title).toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator('#cardTitleError')).toHaveText('Ticket title is required.');
  await expect(details).toBeFocused();
  await expect(details).toHaveCSS('outline-style', 'solid');
  const error = await page.locator('#cardTitleError').boundingBox();
  const detailsBounds = await details.boundingBox();
  expect(detailsBounds.y - (error.y + error.height)).toBeGreaterThanOrEqual(6);
  await expect(card(page, 'AO-001')).toContainText('Confirm research themes');
  expect(await boardSource(page)).toContain('Confirm research themes');
  await panel(page).getByRole('button', { name: 'Close' }).click();
  await expect(panel(page)).toBeVisible();
  await expect(title).toBeFocused();
  await title.fill('A valid title');
  await title.blur();
  await expect(title).toHaveAttribute('aria-invalid', 'false');
  await expect(page.locator('#cardTitleError')).toBeHidden();
  await expect(card(page, 'AO-001')).toContainText('A valid title');
});

test('updates a clean open panel externally and keeps a deleted ticket copyable', async ({ page }) => {
  await openBoard(page);
  await openCardDialog(page, 'AO-002');
  await page.evaluate(() => {
    const harness = window.ledgerboardHarness;
    harness.externalWrite({ boardSource: harness.boardSource().replace('Define reporting signal', 'External panel title') });
  });
  await expect(page.locator('#cardTitle')).toHaveValue('External panel title');
  await expect(panel(page)).toHaveAccessibleName('AO-002, External panel title');
  await expect(panel(page)).toBeFocused();
  await page.evaluate(() => {
    const harness = window.ledgerboardHarness;
    const board = window.LedgerBoardModel.parseBoard(harness.boardSource());
    const found = window.LedgerBoardModel.findCard(board, 'AO-002');
    found.column.cards.splice(found.cardIndex, 1);
    harness.externalWrite({ boardSource: window.LedgerBoardModel.serializeBoard(board) });
  });
  await expect(page.locator('#cardExternalNotice')).toContainText('deleted outside LedgerBoard');
  await expect(page.locator('#cardTitle')).toHaveValue('External panel title');
  await expect(page.locator('#cardTitle')).toHaveJSProperty('readOnly', false);
  await page.locator('#cardTitle').evaluate((input) => input.setSelectionRange(0, input.value.length));
  expect(await page.locator('#cardTitle').evaluate((input) => input.value.slice(input.selectionStart, input.selectionEnd))).toBe('External panel title');
  await expect(panel(page)).toBeVisible();
  await expect(card(page, 'AO-002')).toHaveCount(0);
  await panel(page).getByRole('button', { name: 'Close' }).click();
  await expect(panel(page)).toBeHidden();
});

test.describe('touch', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('opens on the panel without raising the on-screen keyboard until a field is tapped', async ({ page }) => {
    await openBoard(page);
    await card(page, 'AO-001').tap();
    await expect(panel(page)).toBeFocused();
    await expect(page.locator('#cardTitle')).not.toBeFocused();
    await page.locator('#cardTitle').tap();
    await expect(page.locator('#cardTitle')).toBeFocused();
    await expect(page.locator('#cardTitle')).toHaveCSS('outline-style', 'solid');
  });
});

test('exposes ordering and confirmed deletion in More actions without trapping Tab', async ({ page }) => {
  await openBoard(page);
  await openCardDialog(page, 'AO-001');
  await page.locator('#cardPanelMore').click();
  const menu = panel(page).getByRole('menu', { name: 'More actions' });
  await expect(menu.getByRole('menuitem')).toHaveText(['Duplicate', 'Move to top', 'Move to bottom', 'Delete']);
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(panel(page)).toBeVisible();
  await expect(page.locator('#cardPanelMore')).toBeFocused();
  await page.locator('#cardPanelMore').click();
  await menu.getByRole('menuitem', { name: 'Move to bottom' }).click();
  await expect(page.locator('.card-list[data-column="inbox"] .kanban-card').last()).toHaveAttribute('data-card-id', 'AO-001');
  await expect(panel(page)).toBeVisible();
  await page.locator('#cardDiagramDraw').focus();
  await page.keyboard.press('Tab');
  await expect(page.locator('#cardDiagramDraw')).not.toBeFocused();
  await page.locator('#cardPanelMore').click();
  await menu.getByRole('menuitem', { name: 'Delete' }).click();
  await expect(page.locator('#deleteConfirmationDialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(panel(page)).toBeVisible();
  await expect(page.locator('#cardPanelMore')).toBeFocused();
});
