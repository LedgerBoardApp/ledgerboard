import { expect, test } from '@playwright/test';

import { openBoard, openCardDialog, saveNow } from './helpers.mjs';

test('opens a full-height ticket drawer and returns focus to its opener', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openBoard(page);
  const opener = page.locator('#addCardButton');
  await opener.click();
  const drawer = page.getByRole('dialog', { name: 'New ticket' });
  await expect(drawer).toBeVisible();
  await expect(page.locator('#cardTitle')).toBeFocused();
  await expect(drawer.getByRole('button', { name: 'Create ticket' })).toBeVisible();
  await expect(drawer.getByRole('combobox', { name: 'Status' })).toBeVisible();
  await expect(drawer.getByRole('combobox', { name: 'Priority' })).toBeVisible();
  await expect(drawer.getByRole('combobox', { name: 'Label' })).toBeVisible();
  await expect(drawer.getByRole('combobox', { name: 'Assignee' })).toBeVisible();
  await expect(page.locator('#cardLinkedDiagrams')).toBeDisabled();
  await expect(page.locator('#cardLinkedText')).toHaveText('No diagram');
  const bounds = await drawer.boundingBox();
  expect(bounds).toMatchObject({ x: 945, y: 0, width: 495, height: 900 });
  await expect(drawer.locator('.dialog-footer')).toHaveCSS('position', 'sticky');
  await page.keyboard.press('Escape');
  await expect(drawer).toBeHidden();
  await expect(opener).toBeFocused();
});

test('uses the existing linked diagrams workflow for an edited ticket', async ({ page }) => {
  await openBoard(page);
  await openCardDialog(page, 'AO-002');
  const drawer = page.getByRole('dialog', { name: 'Edit AO-002' });
  await expect(drawer).toBeVisible();
  await expect(drawer.getByRole('button', { name: 'Save changes' })).toBeVisible();
  await drawer.getByRole('button', { name: 'Linked diagrams' }).click();
  await expect(drawer).toBeHidden();
  await expect(page.locator('#diagramsView')).toBeVisible();
  await expect(page.locator('[data-testid="tree-ticket-filter"]')).toContainText('AO-002');
  await page.locator('[data-testid="tree-back-to-ticket"]').click();
  await expect(page.getByRole('dialog', { name: 'Edit AO-002' })).toBeVisible();
});

test('opens General, People & labels and Columns without replacing the board', async ({ page }) => {
  await openBoard(page);
  const opener = page.locator('#boardSettingsButton');
  await opener.click();
  const drawer = page.getByRole('dialog', { name: 'Board settings' });
  await expect(drawer).toBeVisible();
  await expect(page.locator('#settingsCloseIcon')).toBeFocused();
  await expect(page.locator('#boardView')).toBeVisible();
  await expect(page.locator('#settingsGeneralTab')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#configBoardTitle')).toHaveValue('Harness board');
  await expect(page.locator('#configWorkspaceName')).toHaveValue('Harness workspace');
  await expect(page.locator('#configTimezone')).toHaveValue('Etc/UTC');
  await expect(page.locator('#configAccent')).toHaveValue('#e24a35');
  await expect(page.locator('#peopleList')).toBeHidden();
  await expect(page.locator('#columnList')).toBeHidden();

  await page.locator('#settingsGeneralTab').focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#settingsPeopleTab')).toBeFocused();
  await expect(page.locator('#settingsPeopleTab')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#peopleList > *')).toHaveCount(4);
  await expect(page.locator('#entityList > *')).toHaveCount(3);
  await expect(page.locator('#configBoardTitle')).toBeHidden();
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#settingsColumnsTab')).toBeFocused();
  await expect(page.locator('#columnList .column-row')).toHaveCount(5);
  await page.keyboard.press('Home');
  await expect(page.locator('#settingsGeneralTab')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(drawer).toBeHidden();
  await expect(opener).toBeFocused();
});

test('rename selects the board name and avatars open the People & labels section', async ({ page }) => {
  await openBoard(page);
  await page.locator('#boardRenameButton').click();
  await expect(page.locator('#configBoardTitle')).toBeFocused();
  expect(await page.locator('#configBoardTitle').evaluate((input) => [input.selectionStart, input.selectionEnd]))
    .toEqual([0, 'Harness board'.length]);
  await page.keyboard.press('Escape');
  await expect(page.locator('#boardRenameButton')).toBeFocused();
  await page.locator('#boardMembers').click();
  await expect(page.locator('#settingsPeopleTab')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#addPersonButton')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('#boardMembers')).toBeFocused();
});

test('keeps analytics behind settings and autosaved writes when closing', async ({ page }) => {
  await openBoard(page);
  const analytics = page.locator('.view-tab[data-view="analytics"]');
  await analytics.click();
  await page.locator('#boardSettingsButton').click();
  await expect(page.locator('#analyticsView')).toBeVisible();
  await expect(page.locator('#boardView')).toBeHidden();
  await page.locator('#configBoardTitle').fill('Renamed in a drawer');
  await page.locator('#configBoardTitle').blur();
  await expect(page.locator('#settingsSaveButton')).toHaveText('Save now');
  await expect(page.locator('#settingsCloseButton')).toHaveText('Close');
  await saveNow(page);
  await page.locator('#settingsCloseButton').click();
  await expect(page.locator('#settingsView')).toBeHidden();
  await expect(page.locator('#analyticsView')).toBeVisible();
  await expect(analytics).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#boardTitle')).toHaveText('Renamed in a drawer');
  expect(await page.evaluate(() => window.ledgerboardHarness.configSource())).toContain('"boardTitle": "Renamed in a drawer"');
});

test('fits a mobile dark drawer and keeps actions visible while scrolling', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/?standalone');
  await page.locator('#startThemeButton').click();
  await page.locator('#startNewBoardButton').click();
  await page.locator('#boardSettingsButton').click();
  await page.locator('#settingsPeopleTab').click();
  for (let index = 0; index < 4; index += 1) await page.locator('#addPersonButton').click();
  const drawer = page.locator('#settingsView');
  await expect(drawer).toBeVisible();
  const bounds = await drawer.boundingBox();
  expect(bounds).toMatchObject({ x: 38, y: 0, width: 352, height: 844 });
  await expect(drawer).toHaveCSS('background-color', 'rgb(32, 33, 38)');
  const footer = drawer.locator('.dialog-footer');
  await expect(footer).toHaveCSS('position', 'sticky');
  await drawer.evaluate((element) => { element.scrollTop = element.scrollHeight; });
  const footerBounds = await footer.boundingBox();
  expect(footerBounds.y + footerBounds.height).toBeLessThanOrEqual(844);
  expect(footerBounds.y).toBeGreaterThanOrEqual(0);
  await expect(page.locator('#settingsCloseButton')).toBeInViewport();
});

test('traps keyboard focus in each drawer and closes from the backdrop', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openBoard(page);
  await page.locator('#addCardButton').click();
  await page.locator('#submitCardButton').focus();
  await page.keyboard.press('Tab');
  await expect(page.locator('#cardDialog .close-dialog-button')).toBeFocused();
  await page.mouse.click(10, 10);
  await expect(page.locator('#cardDialog')).toBeHidden();
  await expect(page.locator('#addCardButton')).toBeFocused();

  await page.locator('#boardSettingsButton').click();
  await page.locator('#settingsCloseButton').focus();
  await page.keyboard.press('Tab');
  await expect(page.locator('#settingsCloseIcon')).toBeFocused();
  await page.mouse.click(10, 10);
  await expect(page.locator('#settingsView')).toBeHidden();
  await expect(page.locator('#boardSettingsButton')).toBeFocused();
});

test('keeps validation and external notices accessible inside the active drawer', async ({ page }) => {
  await openBoard(page);
  await page.locator('#boardSettingsButton').click();
  await page.locator('#settingsPeopleTab').click();
  const name = page.locator('#entityList').getByLabel('Label name').first();
  await name.fill('Northstar launch');
  await name.blur();
  await expect(page.locator('#settingsView .toast[data-tone="error"]')).toBeVisible();
  await expect(page.locator('#settingsView .toast[data-tone="error"]')).toContainText('already exists');

  await page.evaluate(() => window.ledgerboardHarness.externalWrite({
    boardSource: '# Harness Board\n\n---\n\n## Inbox\n\n- [ ] broken ticket line\n',
  }));
  await expect(page.locator('#settingsNoticeSlot #externalChangeNotice')).toBeVisible();
  await expect(page.locator('#settingsNoticeSlot #externalChangeNotice')).toContainText('cannot be loaded');
  await page.locator('#externalDismissButton').click();
  await expect(page.locator('#settingsPeopleTab')).toBeFocused();
  await page.locator('#settingsCloseButton').click();
  await expect(page.locator('#settingsNoticeSlot #externalChangeNotice')).toHaveCount(0);
});
