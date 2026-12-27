import { expect } from '@playwright/test';

export async function slowProcessor(page) {
  const rate = Number(process.env.LEDGERBOARD_TEST_CPU_RATE || 1);
  if (rate === 1) return;
  if (!Number.isFinite(rate) || rate < 1) throw new Error('LEDGERBOARD_TEST_CPU_RATE must be at least 1.');
  const session = await page.context().newCDPSession(page);
  await session.send('Emulation.setCPUThrottlingRate', { rate });
}

/** Mirror the host theme that the standalone harness cannot set itself. */
export async function setHarnessTheme(page, colorScheme) {
  await page.emulateMedia({ colorScheme });
  await page.addInitScript((scheme) => {
    const applyTheme = () => {
      document.body.classList.remove('vscode-light', 'vscode-dark');
      document.body.classList.add(`vscode-${scheme}`);
    };
    if (document.body) applyTheme();
    else document.addEventListener('DOMContentLoaded', applyTheme, { once: true });
  }, colorScheme);
}

/** Navigate to the harness and wait for the board to finish its first render. */
export async function openBoard(page, { scenario = 'default' } = {}) {
  const query = scenario === 'default' ? '' : `?scenario=${scenario}`;
  await page.goto(`/${query}`);
  if ([
    'invalid',
    'duplicate-labels',
    'missing-directory',
    'future-version',
  ].includes(scenario)) {
    await expect(page.locator('#welcomePanel')).toHaveAttribute('data-state', 'error');
    return;
  }
  await expect(page.locator('#welcomePanel')).toBeHidden();
  await expect(page.locator('.kanban-column')).toHaveCount(5);
}

export async function openOwn(page, id) {
  if (id === 'startOpenFileButton') {
    if (await page.locator('#startHome').isVisible()) await page.locator('#landingOpenApp').click();
    await page.locator('#startDiagramsLink').click();
    await expect(page.locator('#diagramsView')).toBeVisible();
    if (await page.locator('#studioHome').isVisible()) await page.locator('#studioHome').getByRole('button', { name: 'Open', exact: true }).click();
    else await page.getByTestId('topbar-more').click();
    await page.getByRole('menuitem', { name: 'Open a file…' }).click();
    return;
  }
  if (await page.locator('#startHome').isHidden()) await page.locator('#startHomeLink').click();
  await page.locator('#landingOpenMenuButton').click();
  await expect(page.locator('#projectPlaceDialog')).toBeVisible();
  if (id !== 'startOpenFolderButton') await page.locator(`#${id}`).click();
}

export async function chooseBoardFolder(page, { remembered = true } = {}) {
  const routes = page.locator('#welcomeConnectButton:visible, #boardOpenProjectButton:visible, #boardActionsToggle:visible');
  await expect(routes.first()).toBeVisible();
  if (await page.locator('#welcomeConnectButton').isVisible()) await page.locator('#welcomeConnectButton').click();
  else if (await page.locator('#boardOpenProjectButton').isVisible()) await page.locator('#boardOpenProjectButton').click();
  else {
    await expect(page.locator('#boardActionsToggle')).toBeVisible();
    await boardAction(page, '#connectButton');
  }
  const dialog = page.locator('#projectPlaceDialog');
  await expect(dialog).toBeVisible();
  if (!remembered) {
    await page.locator('#projectPlaceComputer').click();
    return;
  }
  const local = page.locator('#projectOpenLocal');
  await expect.poll(async () => await local.evaluate((node) => node.hidden || Boolean(node.querySelector('button, p')))
    || await page.locator('#projectPlaceMessage').isVisible()).toBe(true);
  const savedRow = local.getByRole('button').filter({ has: page.getByText('This computer', { exact: false }) });
  if (await savedRow.count()) await savedRow.first().click();
  else await page.locator('#projectPlaceComputer').click();
}

/** The persisted BOARD.md the harness currently holds. */
export function boardSource(page) {
  return page.evaluate(() => window.ledgerboardHarness.boardSource());
}

/** The persisted KANBAN-HISTORY.md the harness currently holds. */
export function historySource(page) {
  return page.evaluate(() => window.ledgerboardHarness.historySource());
}

/** Wait until the webview reports that all pending edits are persisted. */
export async function waitForSaved(page) {
  await expect(page.locator('#saveState')).toHaveAttribute('data-state', 'saved');
  await expect(page.locator('#unsavedIndicator')).toBeHidden();
}

/**
 * Persist pending edits and wait for the write to land.
 *
 * The keyboard shortcut opens a review, and the explicit confirmation commits it.
 */
export async function saveNow(page) {
  if (await page.locator('#unsavedIndicator').isHidden()) return;
  await page.evaluate(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true }));
  });
  await expect.poll(() => page.evaluate(() => (
    document.getElementById('saveReviewDialog').open
    || document.getElementById('unsavedIndicator').hidden
  ))).toBe(true);
  if (await page.locator('#saveReviewDialog').isVisible()) {
    await page.locator('#replaceReviewedButton').click();
  }
  await waitForSaved(page);
}

export async function holdAutosave(page) {
  await page.clock.install({ time: new Date('2026-04-03T12:00:00.000Z') });
  await page.clock.pauseAt(new Date('2026-04-03T12:00:01.000Z'));
}

export async function holdOrdinaryAutosave(page) {
  await page.evaluate(() => {
    const original = window.setTimeout.bind(window);
    window.setTimeout = (callback, delay, ...args) => original(callback, delay === 1500 ? 60_000 : delay, ...args);
  });
}

/** Open the editor for an existing ticket. */
export async function openCardDialog(page, cardId) {
  if (!cardId) throw new Error('Use quickAdd for a new ticket and openCardDialog for an existing ticket.');
  await page.locator(`[data-card-id="${cardId}"]`).click();
  await expect(page.locator('#cardDialog')).toBeVisible();
}

export async function quickAdd(page, title, { description = '', column = 'inbox', area, priority, assignee, moveTo } = {}) {
  const composer = page.locator('#quickAddComposer');
  if (await composer.isHidden() || await composer.getAttribute('data-column') !== column) {
    const columnButton = page.locator(`.kanban-column[data-column="${column}"] .column-add-button`);
    if (await columnButton.isVisible()) await columnButton.click();
    else await page.locator('#addCardButton').click();
  }
  await composer.locator('textarea').fill(description ? `${title}\n${description}` : title);
  await composer.locator('textarea').press('Enter');
  const card = page.locator('.kanban-card').filter({ has: page.locator('h3').and(page.getByText(title, { exact: true })) });
  await expect(card).toHaveCount(1);
  const id = await card.getAttribute('data-card-id');
  if (area || priority || assignee || moveTo) {
    await openCardDialog(page, id);
    if (area) await page.locator('#cardArea').selectOption(area);
    if (priority) await page.locator('#cardPriority').selectOption(priority);
    if (assignee) await page.locator('#cardAssignee').selectOption(assignee);
    if (moveTo) await page.locator('#cardColumn').selectOption(moveTo);
    await page.locator('#cardPanelClose').click();
  }
  return id;
}

export async function openSettings(page, pane = 'general') {
  const drawer = page.locator('#settingsView');
  if (await drawer.isHidden()) await boardAction(page, '#boardSettingsButton');
  const tab = page.locator(`#settings${pane[0].toUpperCase()}${pane.slice(1)}Tab`);
  if (await tab.getAttribute('aria-selected') !== 'true') await tab.click();
  await expect(drawer).toBeVisible();
}

export async function closeSettings(page) {
  const drawer = page.locator('#settingsView');
  if (await drawer.isVisible()) await page.locator('#settingsCloseButton').click();
  await expect(drawer).toBeHidden();
}

export async function showBoardAction(page, selector) {
  const action = page.locator(selector);
  const toggle = page.locator('#boardActionsToggle');
  if (await action.isHidden() && await toggle.isVisible()) await toggle.click();
}

export async function boardAction(page, selector) {
  await showBoardAction(page, selector);
  await page.locator(selector).click();
}

export async function returnFromSample(page) {
  const button = page.locator('#sampleReturn');
  if (await button.evaluate((element) => element.hidden)) await page.locator('#startHomeLink').click();
  else await boardAction(page, '#sampleReturn');
}

export async function selectFilter(page, selector, value) {
  const filter = page.locator(selector);
  if (await filter.isHidden()) await page.locator('#filtersToggle').click();
  await filter.selectOption(value);
}

/** Card ids in DOM order for a column. */
export function columnCardIds(page, column) {
  return page.locator(`.card-list[data-column="${column}"] .kanban-card`).evaluateAll(
    (cards) => cards.map((card) => card.dataset.cardId),
  );
}

/**
 * Drive an HTML5 drag between two elements.
 *
 * Playwright's `dragTo` does not emit a `DataTransfer` payload that the board's
 * drop handler can read, so the sequence is built explicitly.
 */
export async function dragCardTo(page, cardId, targetColumn, { position = 'end' } = {}) {
  await page.evaluate(
    ({ cardId: id, targetColumn: column, position: where }) => {
      const card = document.querySelector(`[data-card-id="${id}"]`);
      const list = document.querySelector(`.card-list[data-column="${column}"]`);
      if (!card || !list) {
        throw new Error(`Missing drag source ${id} or drop target ${column}.`);
      }
      const transfer = new DataTransfer();
      card.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: transfer }));

      const bounds = list.getBoundingClientRect();
      const first = list.querySelector('.kanban-card:not(.is-filtered-out)');
      const clientY = where === 'start' && first
        ? first.getBoundingClientRect().top + 1
        : bounds.bottom + 1000;

      list.dispatchEvent(new DragEvent('dragover', { bubbles: true, clientY, dataTransfer: transfer }));
      list.dispatchEvent(new DragEvent('drop', { bubbles: true, clientY, dataTransfer: transfer }));
      card.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: transfer }));
    },
    { cardId, targetColumn, position },
  );
}

/** Begin a drag without dropping, so hover feedback can be asserted. */
export async function startDrag(page, cardId, targetColumn, { position = 'end', beforeCardId = null } = {}) {
  await page.evaluate(
    ({
      cardId: id, targetColumn: column, position: where, beforeCardId: beforeId,
    }) => {
      const card = document.querySelector(`[data-card-id="${id}"]`);
      const list = document.querySelector(`.card-list[data-column="${column}"]`);
      if (!card || !list) {
        throw new Error(`Missing drag source ${id} or drop target ${column}.`);
      }
      const transfer = new DataTransfer();
      window.__harnessTransfer = transfer;
      const cards = [...list.querySelectorAll('.kanban-card:not(.is-filtered-out)')];
      const beforeCard = beforeId
        ? cards.find((candidate) => candidate.dataset.cardId === beforeId)
        : null;
      if (beforeId && !beforeCard) {
        throw new Error(`Missing insertion anchor ${beforeId}.`);
      }
      const bounds = list.getBoundingClientRect();
      window.__harnessDragClientY = beforeCard
        ? beforeCard.getBoundingClientRect().top + 1
        : (where === 'start' && cards[0] ? cards[0].getBoundingClientRect().top + 1 : bounds.bottom + 1000);
      card.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: transfer }));
      list.dispatchEvent(new DragEvent('dragover', {
        bubbles: true,
        clientY: window.__harnessDragClientY,
        dataTransfer: transfer,
      }));
    },
    {
      cardId, targetColumn, position, beforeCardId,
    },
  );
}

/** Complete the in-flight drag at the same position used to show its indicator. */
export async function finishDrag(page, cardId, targetColumn) {
  await page.evaluate(
    ({ cardId: id, targetColumn: column }) => {
      const card = document.querySelector(`[data-card-id="${id}"]`);
      const list = document.querySelector(`.card-list[data-column="${column}"]`);
      const clientY = window.__harnessDragClientY;
      if (!card || !list || typeof clientY !== 'number') {
        throw new Error(`Cannot finish drag for ${id} into ${column}.`);
      }
      const transfer = window.__harnessTransfer ?? new DataTransfer();
      list.dispatchEvent(new DragEvent('drop', {
        bubbles: true,
        clientY,
        dataTransfer: transfer,
      }));
      card.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: transfer }));
    },
    { cardId, targetColumn },
  );
}

/** Abandon an in-flight drag the way pressing Escape or releasing outside does. */
export async function cancelDrag(page, cardId) {
  await page.evaluate((id) => {
    const card = document.querySelector(`[data-card-id="${id}"]`);
    card.dispatchEvent(new DragEvent('dragend', {
      bubbles: true,
      dataTransfer: window.__harnessTransfer ?? new DataTransfer(),
    }));
  }, cardId);
}
