import { expect, test } from '@playwright/test';

for (const host of ['web app', 'VS Code']) {
  test(`${host}: explicitly saves, reconciles, compares and reopens Drive copies`, async ({ page }) => {
    await page.goto(`/?driveVersions${host === 'web app' ? '&standalone' : ''}`);
    expect(await page.evaluate(() => window.ledgerboardDriveHarness.events)).toEqual([]);
    await page.getByRole('button', { name: 'Diagrams', exact: true }).click();
    await page.getByText('Google Drive diagram versions', { exact: true }).click();
    const panel = page.locator('#diagramDriveVersions');
    const status = panel.getByRole('status');
    await panel.getByRole('button', { name: /review consent/i }).click();
    await expect(status).toHaveText('Connected for diagram versions only.');

    await page.getByRole('button', { name: 'New diagram', exact: true }).click();
    const title = page.locator('#diagramTitleInput');
    await title.fill('First draft');
    await title.press('Tab');
    await panel.getByRole('button', { name: 'Create version' }).click();
    await expect(status).toContainText('Verified first-draft-file-1.ledger.json');

    await title.fill('Second draft');
    await title.press('Tab');
    await page.evaluate(() => { window.ledgerboardDriveHarness.state.ambiguous = 'after'; });
    await panel.getByRole('button', { name: 'Create version' }).click();
    await expect(status).toContainText('has not verified');
    await page.evaluate(() => { window.ledgerboardDriveHarness.state.offline = true; });
    await panel.getByRole('button', { name: 'Check pending version' }).click();
    await expect(status).toContainText('Try again when online');
    await expect(title).toHaveValue('Second draft');
    await page.evaluate(() => { window.ledgerboardDriveHarness.state.offline = false; });
    await panel.getByRole('button', { name: 'Check pending version' }).click();
    await expect(status).toContainText('Verified second-draft-file-2.ledger.json');

    await panel.getByRole('button', { name: 'Refresh Drive versions' }).click();
    await expect(status).toHaveText('2 Drive diagram versions.');
    await panel.getByLabel('Drive version', { exact: true }).selectOption('file-1');
    await panel.getByLabel('Sibling version').selectOption('file-2');
    await panel.getByRole('button', { name: 'Compare versions' }).click();
    const diff = panel.getByLabel('Google Drive version comparison');
    await expect(diff).toContainText('"First draft"');
    await expect(diff).toContainText('"Second draft"');
    await expect(diff).toBeFocused();
    await expect(title).toHaveValue('Second draft');

    page.once('dialog', (dialog) => dialog.dismiss());
    await panel.getByRole('button', { name: 'Open as local copy' }).click();
    await expect(status).toContainText('Did not open');
    await expect(title).toHaveValue('Second draft');
    page.once('dialog', (dialog) => dialog.accept());
    await panel.getByRole('button', { name: 'Open as local copy' }).click();
    await expect(title).toHaveValue('First draft');
    await expect(status).toContainText('as a local copy');
    await expect(page.locator('#diagramSaveButton')).toBeEnabled();

    await panel.getByRole('button', { name: 'Disconnect Google Drive' }).click();
    await expect(status).toContainText('revoked broker access');
    expect(await page.evaluate(() => window.ledgerboardDriveHarness.events)).toEqual([
      ['connect'], ['create', 'file-1'], ['create', 'file-2'], ['revoke', 'grant-1'],
    ]);
  });
}

test('denied diagram scope leaves local editing available', async ({ page }) => {
  await page.goto('/?driveVersions&standalone');
  await page.evaluate(() => { window.ledgerboardDriveHarness.state.access = 'app-data'; });
  await page.getByRole('button', { name: 'Diagrams', exact: true }).click();
  await page.getByText('Google Drive diagram versions', { exact: true }).click();
  await page.getByRole('button', { name: /review consent/i }).click();
  await expect(page.locator('#diagramDriveStatus')).toContainText('did not grant separate per-file');
  await expect(page.getByRole('button', { name: 'Create version' })).toBeHidden();
  await page.getByRole('button', { name: 'New diagram', exact: true }).click();
  await expect(page.locator('#diagramTitleInput')).toHaveValue('Untitled diagram');
  expect(await page.evaluate(() => window.ledgerboardDriveHarness.events)).toEqual([
    ['connect'], ['revoke', 'grant-1'],
  ]);
});
