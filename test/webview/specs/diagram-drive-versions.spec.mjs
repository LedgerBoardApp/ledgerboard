import { expect, test } from '@playwright/test';

for (const host of ['web app', 'VS Code']) {
  test(`${host}: explicitly saves, reconciles, compares and reopens Drive copies`, async ({ page }) => {
    await page.goto(`/?driveVersions${host === 'web app' ? '&standalone' : ''}`);
    expect(await page.evaluate(() => window.ledgerboardDriveHarness.events)).toEqual([]);
    await page.getByRole('button', { name: 'Diagrams', exact: true }).click();
    await page.getByText('Google Drive diagram versions', { exact: true }).click();
    const panel = page.locator('#diagramDriveVersions');
    const status = panel.locator('#diagramDriveStatus');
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

test('public Pages exposes diagram opt-in without contacting providers during local editing', async ({ page }) => {
  const requests = [];
  page.on('request', (request) => {
    if (/^https:\/\/(?:graph\.microsoft\.com|login\.microsoftonline\.com|www\.googleapis\.com|api\.ledgerboard\.app)/.test(request.url())) {
      requests.push(request.url());
    }
  });
  await page.goto('/pwa/');
  await page.getByRole('button', { name: 'Diagrams', exact: true }).click();
  await expect(page.locator('#diagramDriveVersions')).toBeVisible();
  await expect(page.locator('#diagramOneDriveVersions')).toBeVisible();
  await page.getByRole('button', { name: 'New diagram', exact: true }).click();
  await page.locator('#diagramTitleInput').fill('Local only');
  await page.locator('#diagramTitleInput').press('Tab');
  expect(requests).toEqual([]);
  await page.getByRole('button', { name: 'Board', exact: true }).click();
  await expect(page.locator('#connectOneDriveButton')).toBeHidden();
  await expect(page.locator('#connectGoogleDriveButton')).toBeHidden();
});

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

test('Google Drive and OneDrive opt-ins, versions and disconnects stay independent', async ({ page }) => {
  await page.addInitScript(() => {
    const files = new Map();
    window.__diagramOneDriveMock = { files, connections: 0, disconnects: 0 };
    window.__ledgerboardDiagramOneDriveConnect = async () => {
      window.__diagramOneDriveMock.connections += 1;
      return {
        list: async () => [...files.values()],
        find: async (name) => files.get(name) ?? null,
        read: async (item) => item.bytes,
        upload: async (name, bytes) => {
          if (files.has(name)) throw new Error('Remote version replacement');
          files.set(name, { id: name, name, eTag: '"1"', bytes });
        },
        disconnect: async () => { window.__diagramOneDriveMock.disconnects += 1; },
      };
    };
  });
  await page.goto('/?driveVersions&standalone');
  await page.getByRole('button', { name: 'Diagrams', exact: true }).click();
  await page.getByRole('button', { name: 'New diagram', exact: true }).click();
  await page.locator('#diagramDriveVersions summary').click();
  await page.locator('#diagramOneDriveVersions summary').click();
  const drive = page.locator('#diagramDriveVersions');
  const oneDrive = page.locator('#diagramOneDriveVersions');

  await drive.getByRole('button', { name: /review consent/i }).click();
  await expect(drive.getByRole('status')).toContainText('Connected for diagram versions only.');
  expect(await page.evaluate(() => window.__diagramOneDriveMock.connections)).toBe(0);
  await drive.getByRole('button', { name: 'Create version' }).click();
  await expect(drive.getByRole('status')).toContainText('Verified');
  expect(await page.evaluate(() => window.__diagramOneDriveMock.files.size)).toBe(0);

  await oneDrive.getByRole('button', { name: 'Connect for diagram versions' }).click();
  await expect(oneDrive.getByRole('status')).toContainText('No OneDrive diagram versions');
  page.once('dialog', (dialog) => dialog.accept());
  await oneDrive.locator('#diagramOneDriveSave').click();
  await expect(oneDrive.getByRole('status')).toContainText('saved and verified');
  expect(await page.evaluate(() => window.ledgerboardDriveHarness.files.size)).toBe(1);
  expect(await page.evaluate(() => window.__diagramOneDriveMock.files.size)).toBe(1);

  await drive.getByRole('button', { name: 'Disconnect Google Drive' }).click();
  await expect(drive.getByRole('status')).toContainText('revoked broker access');
  expect(await page.evaluate(() => window.__diagramOneDriveMock.disconnects)).toBe(0);
  await oneDrive.getByRole('button', { name: 'Disconnect diagram versions' }).click();
  await expect(oneDrive.getByRole('status')).toContainText('No OneDrive files were deleted');
  expect(await page.evaluate(() => window.__diagramOneDriveMock.disconnects)).toBe(1);
  expect(await page.evaluate(() => window.ledgerboardDriveHarness.events)).toEqual([
    ['connect'], ['create', 'file-1'], ['revoke', 'grant-1'],
  ]);
});

for (const host of ['web app', 'VS Code']) {
  test(`${host}: chooses a Drive folder and opens an existing file without replacing it`, async ({ page }) => {
    await page.goto(`/?driveVersions${host === 'web app' ? '&standalone' : ''}`);
    await page.getByRole('button', { name: 'Diagrams', exact: true }).click();
    await page.locator('#diagramDriveVersions summary').click();
    const panel = page.locator('#diagramDriveVersions');
    await panel.getByRole('button', { name: /review consent/i }).click();
    await panel.getByRole('button', { name: 'Choose Drive folder…' }).click();
    await expect(panel.getByText('Selected folder: Projects')).toBeVisible();
    await page.getByRole('button', { name: 'New diagram', exact: true }).click();
    await panel.getByRole('button', { name: 'Create version' }).click();
    await expect(panel.getByRole('status').first()).toContainText('Verified');
    expect(await page.evaluate(() => [...window.ledgerboardDriveHarness.files.values()][0].parents)).toEqual(['folder-1']);
    await panel.getByRole('button', { name: 'Open existing Drive file…' }).click();
    await expect(page.locator('#diagramTitleInput')).toHaveValue('Existing diagram');
    expect(await page.evaluate(() => window.ledgerboardDriveHarness.files.size)).toBe(1);
  });

  test(`${host}: OneDrive folder selection reuses an existing folder and opens an ordinary file`, async ({ page }) => {
    await page.addInitScript(() => {
      const files = new Map();
      const folders = new Set(['Projects']);
      window.__diagramOneDriveMock = { files, folders };
      window.__ledgerboardDiagramOneDriveConnect = async () => ({
        folder: async (path, create) => {
          if (folders.has(path)) return { id: path, name: path };
          if (!create) return null;
          folders.add(path);
          return { id: path, name: path };
        },
        list: async (path) => [...files.values()].filter((file) => file.path === path),
        find: async (name, path) => [...files.values()].find((file) => file.name === name && file.path === path) ?? null,
        read: async (item) => item.bytes,
        upload: async (name, bytes, path) => {
          files.set(name, { id: name, name, path, eTag: '"1"', bytes });
        },
        disconnect: async () => {},
      });
    });
    await page.goto(`/?driveVersions${host === 'web app' ? '&standalone' : ''}`);
    await page.getByRole('button', { name: 'Diagrams', exact: true }).click();
    await page.locator('#diagramOneDriveVersions summary').click();
    const panel = page.locator('#diagramOneDriveVersions');
    await panel.getByRole('button', { name: 'Connect for diagram versions' }).click();
    await expect(panel.getByRole('status').first()).toContainText('No OneDrive diagram versions');
    await panel.getByRole('textbox', { name: 'Folder path (empty for root)' }).fill('Projects');
    await panel.getByRole('button', { name: 'Use folder' }).click();
    await expect(panel.getByText('Selected folder: Projects')).toBeVisible();
    await page.evaluate(() => {
      const source = JSON.stringify({ version: 1, id: 'existing', title: 'Existing diagram', tickets: [],
        pages: { p1: { name: 'Page 1', objects: {}, order: [] } }, pageOrder: ['p1'] });
      window.__diagramOneDriveMock.files.set('existing.ledger.json', { id: 'existing', name: 'existing.ledger.json',
        path: 'Projects', eTag: '"1"', bytes: new TextEncoder().encode(source) });
    });
    await panel.getByRole('button', { name: 'Refresh versions' }).click();
    await panel.getByRole('button', { name: 'Open file existing.ledger.json' }).click();
    await expect(page.locator('#diagramTitleInput')).toHaveValue('Existing diagram');
    expect(await page.evaluate(() => window.__diagramOneDriveMock.files.size)).toBe(1);
  });
}
