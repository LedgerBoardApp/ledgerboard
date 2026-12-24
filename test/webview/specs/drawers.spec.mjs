import { expect, test } from '@playwright/test';

import { boardSource, openBoard, openCardDialog, saveNow } from './helpers.mjs';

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
  const address = page.url();
  await openCardDialog(page, 'AO-002');
  const drawer = page.getByRole('dialog', { name: 'Edit AO-002' });
  await expect(drawer).toBeVisible();
  await expect(drawer.getByRole('button', { name: 'Save changes' })).toBeVisible();
  await drawer.getByRole('button', { name: 'Linked diagrams' }).click();
  await expect(drawer).toBeHidden();
  await expect(page).toHaveURL(address);
  await expect(page.locator('#diagramsView')).toBeVisible();
  await expect(page.locator('[data-testid="tree-ticket-filter"]')).toContainText('AO-002');
  await page.locator('[data-testid="tree-back-to-ticket"]').click();
  await expect(page.getByRole('dialog', { name: 'Edit AO-002' })).toBeVisible();
  await expect(page.locator('#cardTitle')).toHaveValue('Define reporting signal');
  await expect(page).toHaveURL(address);
});

const editableFields = [
  { name: 'title', selector: '#cardTitle', value: 'Unsaved revision', next: 'Confirm research themes' },
  { name: 'description', selector: '#cardDescription', value: 'Unsubmitted editing', next: 'Consolidate interview findings into three launch themes.' },
  { name: 'status', selector: '#cardColumn', value: 'doing', next: 'inbox', select: true },
  { name: 'priority', selector: '#cardPriority', value: 'P1', next: 'P2', select: true },
  { name: 'label', selector: '#cardArea', value: 'internal', next: 'northstar', select: true },
  { name: 'assignee', selector: '#cardAssignee', value: 'alex-smith', next: 'maya-chen', select: true },
];

for (const field of editableFields) {
  test(`guards an unsaved ${field.name} before linked diagrams and does not leak it to another ticket`, async ({ page }) => {
    await openBoard(page);
    const persisted = await boardSource(page);
    await openCardDialog(page, 'AO-002');
    const drawer = page.locator('#cardDialog');
    const control = drawer.locator(field.selector);
    const original = await control.inputValue();
    const set = (value) => field.select ? control.selectOption(value) : control.fill(value);
    await set(field.value);
    await drawer.locator('#cardLinkedDiagrams').click();
    await expect(drawer).toBeVisible();
    await expect(drawer.getByRole('alert')).toHaveText('Save changes or Cancel before opening linked diagrams.');
    await expect(control).toHaveValue(field.value);
    await expect(page.locator('#diagramsView')).toBeHidden();
    await expect(page.locator('#unsavedIndicator')).toBeHidden();
    expect(await boardSource(page)).toBe(persisted);
    await set(original);
    await expect(drawer.getByRole('alert')).toBeHidden();
    await drawer.locator('#cardLinkedDiagrams').click();
    await expect(page.locator('#diagramsView')).toBeVisible();
    await expect(page.locator('[data-testid="tree-ticket-filter"]')).toContainText('AO-002');
    await page.locator('[data-testid="tree-back-to-ticket"]').click();
    await expect(drawer).toBeVisible();
    await expect(control).toHaveValue(original);
    await set(field.value);
    await drawer.getByRole('button', { name: 'Cancel' }).click();
    await openCardDialog(page, 'AO-001');
    await expect(control).toHaveValue(field.next);
    await expect(drawer.getByRole('alert')).toBeHidden();
  });
}

test('saving a guarded ticket keeps its submitted edits and clears the warning for linked diagrams', async ({ page }) => {
  await openBoard(page);
  await openCardDialog(page, 'AO-002');
  const drawer = page.locator('#cardDialog');
  await drawer.locator('#cardTitle').fill('Unsaved revision');
  await drawer.locator('#cardDescription').fill('Submitted description');
  await drawer.locator('#cardLinkedDiagrams').click();
  await expect(drawer.getByRole('alert')).toBeVisible();
  await drawer.locator('#cardTitle').fill('Define reporting signal');
  await expect(drawer.getByRole('alert')).toBeVisible();
  await drawer.getByRole('button', { name: 'Save changes' }).click();
  await expect(drawer).toBeHidden();
  await saveNow(page);
  expect(await boardSource(page)).toContain('**Description:** Submitted description');
  await openCardDialog(page, 'AO-002');
  await expect(drawer.locator('#cardTitle')).toHaveValue('Define reporting signal');
  await expect(drawer.locator('#cardDescription')).toHaveValue('Submitted description');
  await expect(drawer.getByRole('alert')).toBeHidden();
  await drawer.locator('#cardLinkedDiagrams').click();
  await expect(page.locator('#diagramsView')).toBeVisible();
});

for (const route of [
  { entry: '/?standalone', diagrams: /#diagrams$/, board: /#board$/ },
  { entry: '/pwa/', diagrams: /\/pwa\/diagram\/$/, board: /\/pwa\/#board$/ },
]) {
  test(`linked ticket navigation enters ${route.entry} diagrams and preserves back and forward`, async ({ page }) => {
    await page.goto(route.entry);
    await page.locator('#startNewBoardButton').click();
    await page.locator('#addCardButton').click();
    await page.locator('#cardTitle').fill('Original ticket');
    await page.locator('#submitCardButton').click();
    await expect(page.locator('[data-card-id="AO-001"]')).toBeVisible();
    await expect(page).toHaveURL(route.board);
    await openCardDialog(page, 'AO-001');
    const drawer = page.locator('#cardDialog');
    await expect(drawer.locator('#cardDescription')).toHaveValue('');
    await drawer.locator('#cardTitle').fill('Unsaved revision');
    await drawer.locator('#cardDescription').fill('Unsubmitted editing');
    await drawer.locator('#cardLinkedDiagrams').click();
    await expect(drawer).toBeVisible();
    await expect(drawer.getByRole('alert')).toHaveText('Save changes or Cancel before opening linked diagrams.');
    await expect(drawer.locator('#cardTitle')).toHaveValue('Unsaved revision');
    await expect(drawer.locator('#cardDescription')).toHaveValue('Unsubmitted editing');
    await expect(page).toHaveURL(route.board);
    await drawer.getByRole('button', { name: 'Cancel' }).click();
    await openCardDialog(page, 'AO-001');
    await expect(drawer.locator('#cardTitle')).toHaveValue('Original ticket');
    await expect(drawer.locator('#cardDescription')).toHaveValue('');
    await drawer.locator('#cardLinkedDiagrams').click();
    await expect(page).toHaveURL(route.diagrams);
    await expect(page.locator('#diagramsView')).toBeVisible();
    await expect(page.locator('[data-testid="tree-ticket-filter"]')).toContainText('AO-001');
    await page.locator('[data-testid="tree-back-to-ticket"]').click();
    await expect(page).toHaveURL(route.board);
    await expect(drawer).toBeVisible();
    await expect(drawer.locator('#cardTitle')).toHaveValue('Original ticket');
    await expect(drawer.locator('#cardDescription')).toHaveValue('');
    await drawer.getByRole('button', { name: 'Cancel' }).click();
    await openCardDialog(page, 'AO-001');
    await drawer.locator('#cardLinkedDiagrams').click();
    await expect(page).toHaveURL(route.diagrams);
    await page.goBack();
    await expect(page).toHaveURL(route.board);
    await expect(page.locator('#boardView')).toBeVisible();
    await page.goForward();
    await expect(page).toHaveURL(route.diagrams);
    await expect(page.locator('#diagramsView')).toBeVisible();
  });
}

test('an unchanged ticket enters the Pages diagrams address immediately', async ({ page }) => {
  await page.goto('/pwa/');
  await page.locator('#startNewBoardButton').click();
  await page.locator('#addCardButton').click();
  await page.locator('#cardTitle').fill('Original ticket');
  await page.locator('#submitCardButton').click();
  await openCardDialog(page, 'AO-001');
  await page.locator('#cardLinkedDiagrams').click();
  await expect(page).toHaveURL(/\/pwa\/diagram\/$/);
  await expect(page.locator('#diagramsView')).toBeVisible();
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
  await expect(drawer).toHaveCSS('background-color', 'oklch(0.252 0.018 290)');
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
