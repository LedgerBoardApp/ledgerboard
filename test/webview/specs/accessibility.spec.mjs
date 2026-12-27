import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

import { openBoard, openCardDialog, openSettings, setHarnessTheme } from './helpers.mjs';

const wcag = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

async function expectAccessible(page, selector) {
  const builder = new AxeBuilder({ page }).withTags(wcag);
  if (selector) builder.include(selector);
  const { violations } = await builder.analyze();
  expect(violations.map(({ id, description, nodes }) => ({
    id,
    description,
    nodes: nodes.map(({ target, failureSummary }) => ({ target, failureSummary })),
  }))).toEqual([]);
}

test.describe('accessibility and keyboard use', () => {
  test('gives every card a descriptive accessible name', async ({ page }) => {
    await openBoard(page);

    await expect(page.locator('[data-card-id="AO-004"]')).toHaveAccessibleName(
      'LedgerBoard, AO-004, Ship assignment history, Add people, assignment controls, and audit values., P1, Alex Smith',
    );
    await expect(page.locator('[data-card-id="AO-002"]')).toHaveAccessibleName(
      'LedgerBoard, AO-002, Define reporting signal, Decide which assignee metrics belong in analytics., P3, No one yet',
    );
    await expect(page.locator('#boardMembers')).toHaveAccessibleName('Filter by person');
    await expect(page.locator('#boardMembers')).toHaveAccessibleDescription('Alex Smith, Maya Chen, Jordan Lee, Priya Shah');
    await expect(page.getByRole('button', { name: 'Filter by Alex Smith' })).toBeVisible();
  });

  test('exposes exactly one main landmark and a labelled board region', async ({ page }) => {
    await openBoard(page);

    await expect(page.getByRole('main')).toHaveCount(1);
    await expect(page.locator('#kanbanBoard')).toHaveAttribute('aria-label', /board/i);
  });

  test('marks the active view tab with aria-pressed', async ({ page }) => {
    await openBoard(page);

    const board = page.locator('.view-tab[data-view="board"]');
    const analytics = page.locator('#boardAnalyticsButton');
    await expect(board).toHaveAttribute('aria-pressed', 'true');
    await expect(analytics).toHaveAttribute('aria-pressed', 'false');

    await analytics.click();
    await expect(analytics).toHaveAttribute('aria-pressed', 'true');
    await expect(board).toHaveAttribute('aria-pressed', 'false');
  });

  test('reaches a card with the keyboard and opens its editor with Enter', async ({ page }) => {
    await openBoard(page);
    const card = page.locator('[data-card-id="AO-001"]');
    await card.focus();
    await page.keyboard.press('Enter');

    await expect(page.locator('#cardDialog')).toBeVisible();
    await expect(page.locator('#cardDialogEyebrow')).toHaveText('AO-001');
  });

  test('supports keyboard context-menu keys, arrow keys, and Escape', async ({ page }) => {
    await openBoard(page);
    const card = page.locator('[data-card-id="AO-001"]');
    await card.focus();
    const cardBounds = await card.boundingBox();
    if (!cardBounds) {
      throw new Error('AO-001 was not rendered for the keyboard context-menu test.');
    }
    await page.keyboard.press('Shift+F10');
    const menu = page.locator('#cardActionMenu');
    await expect(menu).toBeVisible();
    const menuBounds = await menu.boundingBox();
    if (!menuBounds) {
      throw new Error('The visible keyboard action menu did not expose its viewport bounds.');
    }
    expect(Math.abs(menuBounds.x - cardBounds.x)).toBeLessThanOrEqual(1);
    const viewportHeight = await page.evaluate(() => window.innerHeight);
    const expectedTop = Math.max(12, Math.min(cardBounds.y + cardBounds.height + 8, viewportHeight - menuBounds.height - 12));
    expect(Math.abs(menuBounds.y - expectedTop)).toBeLessThanOrEqual(1);
    await expect(page.locator('#editCardActionButton')).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(page.locator('#duplicateCardActionButton')).toBeFocused();
    await page.keyboard.press('Home');
    await expect(page.locator('#editCardActionButton')).toBeFocused();

    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await expect(card).toBeFocused();
  });

  test('duplicates the focused card through the keyboard context menu', async ({ page }) => {
    await openBoard(page);
    const card = page.locator('[data-card-id="AO-001"]');
    await card.focus();
    await page.keyboard.press('Shift+F10');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');

    await expect(page.locator('[data-card-id="AO-007"]')).toBeVisible();
    await expect(page.locator('#cardDialog')).toBeVisible();
    await expect(page.locator('#cardTitle')).toHaveValue('Confirm research themes (Copy)');
  });

  test('keeps deletion confirmation keyboard accessible and restores edit focus on cancel', async ({ page }) => {
    await openBoard(page);
    await page.locator('[data-card-id="AO-001"]').focus();
    await page.keyboard.press('Enter');
    await page.locator('#cardPanelMore').click();
    await page.locator('#deleteCardButton').click();

    const confirmation = page.locator('#deleteConfirmationDialog');
    await expect(confirmation).toBeVisible();
    await expect(confirmation).toHaveAccessibleName('Delete this ticket?');
    await expect(page.locator('#cancelDeleteCardButton')).toBeFocused();

    await page.keyboard.press('Escape');
    await expect(confirmation).toBeHidden();
    await expect(page.locator('#cardDialog')).toBeVisible();
    await expect(page.locator('#cardPanelMore')).toBeFocused();
  });

  test('announces status changes in a live region', async ({ page }) => {
    await openBoard(page);

    await expect(page.locator('#toastRegion')).toHaveAttribute('aria-live', /polite|assertive/);
    await expect(page.locator('#statusMessage')).toBeVisible();
  });

  test('labels every card form control', async ({ page }) => {
    await openBoard(page);
    await openCardDialog(page, 'AO-001');
    await expect(page.locator('#cardDialog')).toBeVisible();

    for (const id of ['cardTitle', 'cardDescription', 'cardArea', 'cardAssignee', 'cardColumn', 'cardPriority']) {
      const labelled = await page.evaluate((controlId) => {
        const control = document.getElementById(controlId);
        if (control.getAttribute('aria-label')) {return true;}
        return [...(control.labels ?? [])].some((label) => label.textContent.trim().length > 0);
      }, id);
      expect(labelled, `${id} needs an accessible name`).toBe(true);
    }
  });

  test('keeps toolbar controls reachable in tab order', async ({ page }) => {
    await openBoard(page);
    const reachable = await page.evaluate(() =>
      [...document.querySelectorAll('#addCardButton, #reloadButton, #searchInput')]
        .every((element) => element.tabIndex >= 0 && !element.hasAttribute('aria-hidden')));
    expect(reachable).toBe(true);
  });

  for (const theme of ['light', 'dark']) {
    test.describe(`${theme} WCAG A/AA scans`, () => {
      test.beforeEach(async ({ page }) => {
        await setHarnessTheme(page, theme);
      });

      test('renders the board without violations', async ({ page }) => {
        await openBoard(page);
        await expectAccessible(page);
      });

      test('renders the project menu and People settings without violations', async ({ page }) => {
        await openBoard(page);
        await page.locator('#boardActionsToggle').click();
        const menu = page.getByRole('menu', { name: 'Project menu' });
        const settings = menu.getByRole('menuitem', { name: 'Board settings' });
        await expect(menu).toBeVisible();
        await expect(settings).toHaveRole('menuitem');
        expect(await settings.getAttribute('aria-pressed')).toBeNull();
        await expect(menu.getByRole('menuitem', { name: 'Reload from disk' })).toBeVisible();
        await expectAccessible(page, '#boardActionsMenu');
        await settings.click();
        await page.locator('#settingsPeopleTab').click();
        await expect(page.locator('#settingsPeoplePane')).toBeVisible();
        await expectAccessible(page, '#settingsView');
      });

      test('renders the ticket panel and interactive board without violations', async ({ page }) => {
        await openBoard(page);
        await openCardDialog(page, 'AO-004');
        await expectAccessible(page, '#cardDialog');
        await expectAccessible(page);
      });

      for (const pane of ['general', 'people', 'columns']) {
        test(`renders the ${pane} settings pane without violations`, async ({ page }) => {
          await openBoard(page);
          await openSettings(page, pane);
          await expectAccessible(page, '#settingsView');
        });
      }

      test('renders the analytics overview without violations', async ({ page }) => {
        await openBoard(page);
        await page.locator('#boardAnalyticsButton').click();
        await expect(page.locator('#analyticsOverview')).toBeVisible();
        await expectAccessible(page, '#analyticsView');
      });

      test('renders detailed analytics without violations', async ({ page }) => {
        await openBoard(page);
        await page.locator('#boardAnalyticsButton').click();
        await page.locator('#analyticsDetailedToggle').click();
        await expect(page.locator('#analyticsDetails')).toBeVisible();
        await expectAccessible(page, '#analyticsView');
      });
    });
  }
});
