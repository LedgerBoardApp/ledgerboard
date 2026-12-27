import { expect, test } from '@playwright/test';

import { homeBlank, homeOpen, homeUnsaved, menuItem } from './studio-chrome-fixture.mjs';

/** Starts an editable diagram: a draft in the web app without a folder, a file in VS Code. */
async function startDiagram(page, { standalone, draft = false }) {
  await page.locator(standalone ? '#startDiagramsLink' : '.view-tab[data-view="diagrams"]').click();
  if (standalone && draft) await homeUnsaved(page);
  else await homeBlank(page);
  await expect(page.locator('#studioHome')).toBeHidden();
  if (!standalone || !draft) await expect(page.locator('[data-testid="topbar-title-input"]')).toBeFocused();
}

async function rename(page, name) {
  const title = page.locator('[data-testid="topbar-title"]');
  const input = page.locator('[data-testid="topbar-title-input"]');
  if (!await input.isVisible()) await title.click();
  await expect(input).toBeFocused();
  await input.fill(name);
  await input.press('Enter');
  await expect(title).toHaveText(name);
}

/** Opens Version history from Home or the drawing's More menu and returns its dialog. */
async function openVersions(page) {
  if (await page.locator('#studioHome').isVisible()) await homeOpen(page, 'Version history…');
  else {
    await page.locator('[data-testid="topbar-more"]').click();
    await menuItem(page, 'Version history…').click();
  }
  const versions = page.locator('[data-testid="topbar-versions"]');
  await expect(versions).toBeVisible();
  return versions;
}

async function closeVersions(page) {
  await page.locator('dialog.studio-dialog[open]').getByRole('button', { name: 'Done', exact: true }).click();
  await expect(page.locator('[data-testid="topbar-versions"]')).toBeHidden();
}

async function answerDiscard(page, keep) {
  const dialog = page.locator('#appConfirmDialog');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: keep ? 'Keep editing' : 'Discard changes', exact: true }).click();
  await expect(dialog).toBeHidden();
}

for (const host of ['web app', 'VS Code']) {
  test(`${host}: explicitly saves, reconciles, compares and reopens Drive copies`, async ({ page }) => {
    const standalone = host === 'web app';
    await page.goto(`/?driveVersions${standalone ? '&standalone#diagrams' : ''}`);
    expect(await page.evaluate(() => window.ledgerboardDriveHarness.events)).toEqual([]);
    await startDiagram(page, { standalone, draft: standalone });
    const title = page.locator('[data-testid="topbar-title"]');
    await rename(page, 'First draft');

    await openVersions(page);
    const panel = page.locator('#diagramDriveVersions');
    const status = panel.locator('#diagramDriveStatus');
    await panel.getByRole('button', { name: /review consent/i }).click();
    await expect(status).toHaveText('Connected for diagram versions only.');
    await panel.getByRole('button', { name: 'Create version' }).click();
    await expect(status).toContainText('Verified first-draft-file-1.ledgerdraw');
    await closeVersions(page);

    await rename(page, 'Second draft');
    await openVersions(page);
    await page.evaluate(() => { window.ledgerboardDriveHarness.state.ambiguous = 'after'; });
    await panel.getByRole('button', { name: 'Create version' }).click();
    await expect(status).toContainText('has not verified');
    await page.evaluate(() => { window.ledgerboardDriveHarness.state.offline = true; });
    await panel.getByRole('button', { name: 'Check pending version' }).click();
    await expect(status).toContainText('Try again when online');
    await expect(title).toHaveText('Second draft');
    await page.evaluate(() => { window.ledgerboardDriveHarness.state.offline = false; });
    await panel.getByRole('button', { name: 'Check pending version' }).click();
    await expect(status).toContainText('Verified second-draft-file-2.ledgerdraw');

    await panel.getByRole('button', { name: 'Refresh Drive versions' }).click();
    await expect(status).toHaveText('2 Drive diagram versions.');
    await panel.getByLabel('Drive version', { exact: true }).selectOption('file-2');
    await panel.getByLabel('Sibling version').selectOption('file-1');
    await panel.getByRole('button', { name: 'Compare versions' }).click();
    const diff = panel.getByLabel('Google Drive version comparison');
    await expect(diff).toContainText('"First draft"');
    await expect(diff).toContainText('"Second draft"');
    await expect(diff).toBeFocused();

    // A draft without a folder is unsaved work, so replacing it asks first; a saved file does not.
    await panel.getByRole('button', { name: 'Open as local copy' }).click();
    if (standalone) await answerDiscard(page, false);
    await expect(status).toContainText('as a local copy');
    await expect(title).toHaveText('second-draft-file-2');
    // A local copy of a version always counts as unsaved work.
    await panel.getByLabel('Drive version', { exact: true }).selectOption('file-1');
    await panel.getByRole('button', { name: 'Open as local copy' }).click();
    await answerDiscard(page, true);
    await expect(status).toContainText('Did not open');
    await expect(title).toHaveText('second-draft-file-2');
    await panel.getByRole('button', { name: 'Open as local copy' }).click();
    await answerDiscard(page, false);
    await expect(status).toContainText('as a local copy');
    await expect(title).toHaveText('first-draft-file-1');

    await panel.getByRole('button', { name: 'Disconnect Google Drive' }).click();
    await expect(status).toContainText('revoked broker access');
    await closeVersions(page);
    await expect(page.locator('[data-testid="topbar-more"]')).toBeFocused();
    expect(await page.evaluate(() => window.ledgerboardDriveHarness.events)).toEqual([
      ['connect'], ['create', 'file-1'], ['create', 'file-2'], ['revoke', 'grant-1'],
    ]);
  });
}

test('public Pages keeps OneDrive project actions without separate diagram versions', async ({ page }) => {
  const requests = [];
  page.on('request', (request) => {
    if (/^https:\/\/(?:graph\.microsoft\.com|login\.microsoftonline\.com|www\.googleapis\.com|api\.ledgerboard\.app)/.test(request.url())) {
      requests.push(request.url());
    }
  });
  await page.goto('/pwa/diagram/');
  await startDiagram(page, { standalone: true });
  await expect(page.locator('#diagramDriveVersions')).toHaveCount(0);
  await expect(page.locator('#diagramOneDriveVersions')).toHaveCount(0);
  await page.getByTestId('topbar-more').click();
  await menuItem(page, 'Save to OneDrive…').click();
  const place = page.getByRole('dialog', { name: 'Where should this project live?' });
  await expect(place.locator('#projectPlaceOneDrive')).toBeVisible();
  await place.getByRole('button', { name: 'Close' }).click();
  await rename(page, 'Local only');
  expect(requests).toEqual([]);
  await page.locator('#startBoardLink').click();
  await expect(page.locator('#connectOneDriveButton')).toBeHidden();
  await expect(page.locator('#connectGoogleDriveButton')).toBeHidden();
});

test('denied diagram scope leaves local editing available', async ({ page }) => {
  await page.goto('/?driveVersions&standalone#diagrams');
  await page.evaluate(() => { window.ledgerboardDriveHarness.state.access = 'app-data'; });
  await startDiagram(page, { standalone: true });
  await openVersions(page);
  await page.getByRole('button', { name: /review consent/i }).click();
  await expect(page.locator('#diagramDriveStatus')).toContainText('did not grant separate per-file');
  await expect(page.getByRole('button', { name: 'Create version' })).toBeHidden();
  await closeVersions(page);
  await rename(page, 'Still editable');
  expect(await page.evaluate(() => window.ledgerboardDriveHarness.events)).toEqual([
    ['connect'], ['revoke', 'grant-1'],
  ]);
});

test('reopens a Drive version from Home without a diagram open', async ({ page }) => {
  await page.goto('/?driveVersions');
  await startDiagram(page, { standalone: false });
  await rename(page, 'Kept draft');
  const versions = await openVersions(page);
  const panel = versions.locator('#diagramDriveVersions');
  const status = panel.getByRole('status');
  await panel.getByRole('button', { name: /review consent/i }).click();
  await expect(status).toHaveText('Connected for diagram versions only.');
  await panel.getByRole('button', { name: 'Create version' }).click();
  await expect(status).toContainText('Verified kept-draft-file-1.ledgerdraw');
  await closeVersions(page);

  await page.locator('[data-testid="topbar-home"]').click();
  const home = page.locator('#studioHome');
  await expect(home).toBeVisible();
  await openVersions(page);
  await expect(page.locator('dialog.studio-dialog[open]')).toContainText('open one as a local copy');
  await panel.getByRole('button', { name: 'Refresh Drive versions' }).click();
  await expect(status).toContainText('1 Drive diagram version');
  await panel.getByRole('button', { name: 'Open as local copy' }).click();
  await expect(status).toContainText('as a local copy');
  await expect(home).toBeHidden();
  await expect(page.locator('[data-testid="topbar-title"]')).toHaveText('kept-draft-file-1');
  await closeVersions(page);
  expect(await page.evaluate(() => window.ledgerboardDriveHarness.events)).toEqual([['connect'], ['create', 'file-1']]);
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
  await page.goto('/?driveVersions');
  await startDiagram(page, { standalone: false });
  const versions = await openVersions(page);
  const drive = versions.locator('#diagramDriveVersions');
  const oneDrive = versions.locator('#diagramOneDriveVersions');
  await expect(drive).toBeVisible();
  await expect(oneDrive).toBeVisible();

  await drive.getByRole('button', { name: /review consent/i }).click();
  await expect(drive.getByRole('status')).toContainText('Connected for diagram versions only.');
  expect(await page.evaluate(() => window.__diagramOneDriveMock.connections)).toBe(0);
  await drive.getByRole('button', { name: 'Create version' }).click();
  await expect(drive.getByRole('status')).toContainText('Verified');
  expect(await page.evaluate(() => window.__diagramOneDriveMock.files.size)).toBe(0);

  await oneDrive.getByRole('button', { name: 'Connect to OneDrive' }).click();
  await expect(oneDrive.getByRole('status')).toContainText('No OneDrive diagram versions');
  await oneDrive.locator('#diagramOneDriveSave').click();
  const confirm = page.locator('dialog.studio-dialog[open]').last();
  await confirm.getByRole('button', { name: 'Save version' }).click();
  await expect(oneDrive.getByRole('status')).toContainText('saved and verified');
  expect(await page.evaluate(() => window.ledgerboardDriveHarness.files.size)).toBe(1);
  expect(await page.evaluate(() => window.__diagramOneDriveMock.files.size)).toBe(1);

  await drive.getByRole('button', { name: 'Disconnect Google Drive' }).click();
  await expect(drive.getByRole('status')).toContainText('revoked broker access');
  expect(await page.evaluate(() => window.__diagramOneDriveMock.disconnects)).toBe(0);
  await oneDrive.getByRole('button', { name: 'Disconnect diagram versions' }).click();
  await expect(oneDrive.getByRole('status')).toContainText('No OneDrive files were deleted');
  expect(await page.evaluate(() => window.__diagramOneDriveMock.disconnects)).toBe(1);
  await closeVersions(page);
  await expect(page.locator('#studioVersionPanels #diagramDriveVersions')).toBeAttached();
  expect(await page.evaluate(() => window.ledgerboardDriveHarness.events)).toEqual([
    ['connect'], ['create', 'file-1'], ['revoke', 'grant-1'],
  ]);
});

for (const host of ['web app', 'VS Code']) {
  test(`${host}: chooses a Drive folder and opens an existing file without replacing it`, async ({ page }) => {
    const standalone = host === 'web app';
    await page.goto(`/?driveVersions${standalone ? '&standalone#diagrams' : ''}`);
    await startDiagram(page, { standalone });
    const versions = await openVersions(page);
    const panel = versions.locator('#diagramDriveVersions');
    await panel.getByRole('button', { name: /review consent/i }).click();
    await panel.getByRole('button', { name: 'Choose Drive folder…' }).click();
    await expect(panel.getByText('Selected folder: Projects')).toBeVisible();
    await panel.getByRole('button', { name: 'Create version' }).click();
    await expect(panel.getByRole('status').first()).toContainText('Verified');
    expect(await page.evaluate(() => [...window.ledgerboardDriveHarness.files.values()][0].parents)).toEqual(['folder-1']);
    // A draft without a folder is unsaved work, so replacing it asks first; a saved file does not.
    if (standalone) page.once('dialog', (dialog) => dialog.accept());
    await panel.getByRole('button', { name: 'Open existing Drive file…' }).click();
    await closeVersions(page);
    // A diagram opened from a file is named after the file.
    await expect(page.locator('[data-testid="topbar-title"]')).toHaveText('existing');
    expect(await page.evaluate(() => window.ledgerboardDriveHarness.files.size)).toBe(1);
  });

  if (host === 'VS Code') {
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
      const standalone = host === 'web app';
      await page.goto(`/?driveVersions${standalone ? '&standalone#diagrams' : ''}`);
      await startDiagram(page, { standalone });
      const versions = await openVersions(page);
      const panel = versions.locator('#diagramOneDriveVersions');
      await panel.getByRole('button', { name: 'Connect to OneDrive' }).click();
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
      if (standalone) page.once('dialog', (dialog) => dialog.accept());
      await panel.getByRole('button', { name: 'Open file existing.ledger.json' }).click();
      await closeVersions(page);
      // A diagram opened from a file is named after the file.
      await expect(page.locator('[data-testid="topbar-title"]')).toHaveText('existing');
      expect(await page.evaluate(() => window.__diagramOneDriveMock.files.size)).toBe(1);
    });
  }
}
