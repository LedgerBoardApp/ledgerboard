import { expect } from '@playwright/test';

export async function tabAndEnter(page, locator) {
  for (let index = 0; index < 120; index += 1) {
    if (await locator.evaluate((item) => item === document.activeElement)) {
      await page.keyboard.press('Enter');
      return;
    }
    await page.keyboard.press('Tab');
  }
  throw new Error(`Keyboard could not reach ${await locator.textContent() || locator}`);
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
  await page.evaluate(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true }));
  });
  await expect(page.locator('#saveReviewDialog')).toBeVisible();
  await page.locator('#replaceReviewedButton').click();
  await waitForSaved(page);
}

/** Open the create/edit dialog for a card, or the create dialog when id is null. */
export async function openCardDialog(page, cardId) {
  if (cardId) {
    await page.locator(`[data-card-id="${cardId}"]`).click();
  } else {
    await page.locator('#addCardButton').click();
  }
  await expect(page.locator('#cardDialog')).toBeVisible();
}

/** Open a ticket's decision note in Draw from its card dialog. */
export async function openDecisionNote(page, cardId) {
  await openCardDialog(page, cardId);
  await page.locator('#cardDrawNoteButton').click();
  await expect(page.locator('#drawView')).toBeVisible();
  await expect(page.locator('#drawHostTitle')).toBeFocused();
}

/** Apply a new node in the open Draw editor, which leaves the note with unsaved work. */
export async function addDrawNode(page, id, label) {
  await page.getByRole('button', { name: 'Add node', exact: true }).click();
  await page.getByRole('textbox', { name: 'Node ID', exact: true }).fill(id);
  await page.getByRole('textbox', { name: 'Node label', exact: true }).fill(label);
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Flow outline', exact: true })).toContainText(label);
  await expect(page.locator('#drawView')).toHaveAttribute('data-unsaved', 'true');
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
