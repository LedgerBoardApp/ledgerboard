import { expect, test } from '@playwright/test';

import { boardSource, openBoard, openCardDialog, saveNow, quickAdd, boardAction, waitForSaved } from './helpers.mjs';
import { diagramSource } from './studio-chrome-fixture.mjs';

async function availableDiagram(page) {
  await page.evaluate((source) => window.ledgerboardHarness.seedDiagramTree([{ path: 'Available.ledgerdraw', source }]), diagramSource('available', 'Available'));
}

test('opens a ticket panel beside the board and returns focus to its opener', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openBoard(page);
  const opener = page.locator('[data-card-id="AO-001"]');
  await opener.click();
  const drawer = page.getByRole('dialog', { name: 'AO-001, Confirm research themes' });
  await expect(drawer).toBeVisible();
  await expect(drawer).toBeFocused();
  await expect(drawer.getByRole('button', { name: 'Save changes' })).toHaveCount(0);
  await expect(drawer.getByRole('combobox', { name: 'Column' })).toBeVisible();
  await expect(drawer.getByRole('combobox', { name: 'Priority' })).toBeVisible();
  await expect(drawer.getByRole('combobox', { name: 'Label' })).toBeVisible();
  await expect(drawer.getByRole('combobox', { name: 'Person' })).toBeVisible();
  await expect(page.locator('#cardLinkedDiagrams')).toHaveCount(0);
  await expect(drawer.getByRole('button', { name: 'Choose a diagram' })).toBeHidden();
  await expect(drawer.getByRole('button', { name: 'Draw a new one' })).toBeVisible();
  const bounds = await drawer.boundingBox();
  expect(bounds).toMatchObject({ x: 1024, y: 112, width: 416, height: 788 });
  await page.keyboard.press('Escape');
  await expect(drawer).toBeHidden();
  await expect(opener).toBeFocused();
});

test('chooses a diagram inside an edited ticket without leaving the board', async ({ page }) => {
  await openBoard(page);
  await availableDiagram(page);
  const address = page.url();
  await openCardDialog(page, 'AO-002');
  const drawer = page.getByRole('dialog', { name: 'AO-002, Define reporting signal' });
  await expect(drawer).toBeVisible();
  await expect(drawer.getByRole('button', { name: 'More actions' })).toBeVisible();
  await drawer.getByRole('button', { name: 'Choose a diagram' }).click();
  await expect(drawer.getByRole('searchbox', { name: 'Find a diagram' })).toBeFocused();
  await expect(drawer.getByRole('button', { name: 'Link Available' })).toBeVisible();
  await expect(page).toHaveURL(address);
  await expect(page.locator('#diagramsView')).toBeHidden();
  await drawer.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('dialog', { name: 'AO-002, Define reporting signal' })).toBeVisible();
  await expect(drawer.getByRole('button', { name: 'Choose a diagram' })).toBeFocused();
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
  test(`applies a pending ${field.name} before choosing a diagram and does not leak it to another ticket`, async ({ page }) => {
    await openBoard(page);
    await availableDiagram(page);
    await openCardDialog(page, 'AO-002');
    const drawer = page.locator('#cardDialog');
    const control = drawer.locator(field.selector);
    const original = await control.inputValue();
    const set = (value) => field.select ? control.selectOption(value) : control.fill(value);
    expect(original).not.toBe(field.value);
    await set(field.value);
    await drawer.locator('#cardDiagramChoose').click();
    await expect(drawer.locator('#cardDiagramPicker')).toBeVisible();
    await drawer.getByRole('button', { name: 'Cancel' }).click();
    await expect(control).toHaveValue(field.value);
    await expect(drawer.getByRole('alert')).toBeHidden();
    await drawer.getByRole('button', { name: 'Close' }).click();
    await openCardDialog(page, 'AO-001');
    await expect(control).toHaveValue(field.next);
    await expect(drawer.getByRole('alert')).toBeHidden();
  });
}

test('an invalid title guards diagram choices and drawing without losing the other field', async ({ page }) => {
  await openBoard(page);
  await availableDiagram(page);
  await openCardDialog(page, 'AO-002');
  const drawer = page.locator('#cardDialog');
  await drawer.locator('#cardTitle').fill('   ');
  await drawer.locator('#cardDescription').fill('Submitted description');
  await drawer.locator('#cardDiagramChoose').click();
  await expect(drawer.locator('#cardTitleError')).toHaveText('Ticket title is required.');
  await expect(drawer.locator('#cardTitle')).toBeFocused();
  await expect(drawer.locator('#cardDiagramPicker')).toBeHidden();
  await drawer.locator('#cardDiagramDraw').click();
  await expect(drawer.locator('#cardTitleError')).toHaveText('Ticket title is required.');
  await expect(page.locator('#diagramsView')).toBeHidden();
  await expect(drawer.locator('#cardDraftNotice')).toHaveCount(0);
  await drawer.locator('#cardTitle').fill('Define reporting signal');
  await drawer.getByRole('button', { name: 'Close' }).click();
  await expect(drawer).toBeHidden();
  await saveNow(page);
  expect(await boardSource(page)).toContain('**Description:** Submitted description');
  await openCardDialog(page, 'AO-002');
  await expect(drawer.locator('#cardTitle')).toHaveValue('Define reporting signal');
  await expect(drawer.locator('#cardDescription')).toHaveValue('Submitted description');
  await expect(drawer.getByRole('alert')).toBeHidden();
  await drawer.locator('#cardDiagramChoose').click();
  await expect(drawer.locator('#cardDiagramPicker')).toBeVisible();
});

for (const route of [
  { entry: '/?standalone', diagrams: /#d=[\w-]+$/, board: /#board$/ },
  { entry: '/pwa/', diagrams: /\/pwa\/diagram\/#d=[\w-]+$/, board: /\/pwa\/#board$/ },
]) {
  test(`linked ticket navigation enters ${route.entry} diagrams and preserves back and forward`, async ({ page }) => {
    await page.goto(route.entry);
    await page.locator('#startNewBoardButton').click();
    await quickAdd(page, 'Original ticket');
    await expect(page.locator('[data-card-id="AO-001"]')).toBeVisible();
    await expect(page).toHaveURL(route.board);
    await openCardDialog(page, 'AO-001');
    const drawer = page.locator('#cardDialog');
    await expect(drawer.locator('#cardDescription')).toHaveValue('');
    await drawer.locator('#cardTitle').fill('Unsaved revision');
    await drawer.locator('#cardDescription').fill('Unsubmitted editing');
    await drawer.locator('#cardDiagramDraw').click();
    await expect(page).toHaveURL(route.diagrams);
    await expect(page.locator('#diagramsView')).toBeVisible();
    await expect(page.locator('#studioCanvas')).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.LedgerBoardStudio.store.getState().document.tickets)).toEqual(['AO-001']);
    await page.locator('#studioTopbar').getByRole('button', { name: 'Back to ticket AO-001', exact: true }).click();
    await expect(page).toHaveURL(route.board);
    await expect(drawer).toBeVisible();
    await expect(drawer.locator('#cardTitle')).toHaveValue('Unsaved revision');
    await expect(drawer.locator('#cardDescription')).toHaveValue('Unsubmitted editing');
    await drawer.getByRole('button', { name: 'Close' }).click();
    await page.locator('[data-card-id="AO-001"] h3').click();
    await expect(drawer).toBeVisible();
    await drawer.locator('#cardDiagramLinks').getByRole('button', { name: 'Open linked diagram: Unsaved revision' }).click();
    await expect(page).toHaveURL(route.diagrams);
    await expect(page.locator('#studioCanvas')).toBeVisible();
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
  await quickAdd(page, 'Original ticket');
  await openCardDialog(page, 'AO-001');
  await page.locator('#cardDiagramDraw').click();
  await expect(page).toHaveURL(/\/pwa\/diagram\/#d=[\w-]+$/);
  await expect(page.locator('#diagramsView')).toBeVisible();
  await expect(page.locator('#studioCanvas')).toBeVisible();
});

test('opens General, People & labels and Columns without replacing the board', async ({ page }) => {
  await openBoard(page);
  const opener = page.locator('#boardActionsToggle');
  await boardAction(page, '#boardSettingsButton');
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

test('rename selects the board name and the project menu opens People & labels', async ({ page }) => {
  await openBoard(page);
  await boardAction(page, '#boardRenameButton');
  await expect(page.locator('#configBoardTitle')).toBeFocused();
  expect(await page.locator('#configBoardTitle').evaluate((input) => [input.selectionStart, input.selectionEnd]))
    .toEqual([0, 'Harness board'.length]);
  await page.keyboard.press('Escape');
  await expect(page.locator('#boardActionsToggle')).toBeFocused();
  await boardAction(page, '#boardSettingsButton');
  await page.locator('#settingsPeopleTab').click();
  await expect(page.locator('#settingsPeopleTab')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#settingsPeopleTab')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('#boardActionsToggle')).toBeFocused();
});

test('keeps analytics behind settings and autosaved writes when closing', async ({ page }) => {
  await openBoard(page);
  const analytics = page.locator('#boardAnalyticsButton');
  await analytics.click();
  await boardAction(page, '#boardSettingsButton');
  await expect(page.locator('#analyticsView')).toBeVisible();
  await expect(page.locator('#boardView')).toBeHidden();
  await page.locator('#configBoardTitle').fill('Renamed in a drawer');
  await page.locator('#configBoardTitle').blur();
  await expect(page.locator('#settingsSaveButton')).toHaveCount(0);
  await expect(page.locator('#settingsCloseButton')).toHaveText('Close');
  await waitForSaved(page);
  await page.locator('#settingsCloseButton').click();
  await expect(page.locator('#settingsView')).toBeHidden();
  await expect(page.locator('#analyticsView')).toBeVisible();
  await expect(analytics).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#boardTitle')).toHaveText('Renamed in a drawer');
  expect(await page.evaluate(() => window.ledgerboardHarness.configSource())).toContain('"boardTitle": "Renamed in a drawer"');
});

test('fits a mobile dark drawer and keeps actions visible while scrolling', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/?standalone#board');
  await page.locator('#startThemeButton').click();
  await page.locator('#addCardButton').click();
  await expect(page.locator('#quickAddComposer')).toBeVisible();
  await boardAction(page, '#boardSettingsButton');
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

test('lets Tab leave the ticket panel and keeps the settings drawer modal', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openBoard(page);
  await openCardDialog(page, 'AO-001');
  await page.locator('#cardDiagramDraw').focus();
  await page.keyboard.press('Tab');
  await expect(page.locator('#cardDiagramDraw')).not.toBeFocused();
  await page.mouse.click(10, 10);
  await expect(page.locator('#cardDialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#cardDialog')).toBeHidden();

  await boardAction(page, '#boardSettingsButton');
  await page.locator('#settingsCloseButton').focus();
  await page.keyboard.press('Tab');
  await expect(page.locator('#settingsCloseIcon')).toBeFocused();
  await page.mouse.click(10, 10);
  await expect(page.locator('#settingsView')).toBeHidden();
  await expect(page.locator('#boardActionsToggle')).toBeFocused();
});

test('keeps validation and external notices accessible inside the active drawer', async ({ page }) => {
  await openBoard(page);
  await boardAction(page, '#boardSettingsButton');
  await page.locator('#settingsPeopleTab').click();
  const name = page.locator('#entityList').getByLabel('Label name').first();
  await name.fill('Northstar launch');
  await name.blur();
  await expect(page.locator('#settingsView .toast[data-tone="error"]')).toBeVisible();
  await expect(page.locator('#settingsView .toast[data-tone="error"]')).toContainText('already exists');

  await page.evaluate(() => window.ledgerboardHarness.externalWrite({
    boardSource: '# Harness Board\n\n---\n\n## Inbox\n\n- [ ] broken ticket line\n',
  }));
  await expect(page.locator('#projectConflictDialog')).toBeHidden();
  await page.locator('#settingsCloseButton').click();
  await expect(page.locator('#projectConflictDialog')).toContainText('BOARD.md cannot be read.');
  await page.locator('#projectConflictClose').click();
  await expect(page.locator('#settingsNoticeSlot #externalChangeNotice')).toHaveCount(0);
});
