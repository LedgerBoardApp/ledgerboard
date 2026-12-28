import { createRequire } from 'node:module';

import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

import { authorizeDiagramFolder, installDiagramFolder, seedDiagramFolder } from '../../fixtures/diagram-folder-fixture.mjs';
import { makeZip } from '../../fixtures/project-files.js';
import { writeDiagram } from '../../../src/webview/diagram-codec.mjs';
import { convertSvg } from '../../../scripts/diagram-svg-pack.mjs';
import { emptyDiagram } from './studio-panels-fixture.mjs';
import { openDiagrams, treeItem } from './studio-chrome-fixture.mjs';
import { chooseFromMenu } from './studio-persistence-helpers.mjs';

const require = createRequire(import.meta.url);
const { shapePackFixture } = require('../../fixtures/diagram-fixtures.js');
const source = (id = 'sample', overrides) => JSON.stringify(shapePackFixture(id, overrides));
const manager = (page) => page.getByRole('dialog', { name: 'Shapes and icons' });
const button = (page) => page.getByRole('button', { name: 'Shapes and icons', exact: true });
const palette = (page) => page.locator('#studioLibraryPanel');
const search = (page) => page.getByRole('searchbox', { name: 'Search shapes' });
const art = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 18"><defs><linearGradient id="g"><stop stop-color="#123456"/></linearGradient><clipPath id="c"><path d="M0 0h18v18H0z"/></clipPath></defs><style>.same{fill:url(#g)}</style><path class="same" clip-path="url(#c)" d="M0 0h18v18H0z"/></svg>';
const archive = () => makeZip([
  { name: 'Icons/security/10245-icon-service-Key-Vaults.svg', source: art },
  { name: 'Icons/other/10245-icon-service-Key-Vaults.svg', source: art },
]);
const iconPack = () => shapePackFixture('azure-icons', { name: 'Azure icons', iconSet: { provider: 'azure' },
  categories: [{ id: 'security', name: 'Security' }], shapes: [{ id: 'key-vault', name: 'Key Vault', category: 'security',
    keywords: ['key', 'vault'], size: [112, 104], geometry: [{ svg: art, frame: { x: 0, y: 0, width: 'w', height: 'min(w,h*64/104)' } }] }] });
const awsIconPack = () => shapePackFixture('aws-icons', { name: 'AWS icons', iconSet: { provider: 'aws' },
  categories: [{ id: 'security', name: 'Security' }], shapes: [{ ...iconPack().shapes[0], id: 'secrets-manager', name: 'Secrets Manager' }] });

async function shapes(page) {
  if (await palette(page).isVisible()) return;
  const home = page.locator('#studioHome');
  if (await home.isVisible()) {
    const folders = home.getByRole('button', { name: 'Folders', exact: true });
    if (await folders.isVisible() && await folders.getAttribute('aria-expanded') !== 'true') await folders.click();
    await page.locator('[data-testid="sidebar-tab-shapes"]').click();
  } else if (!await palette(page).isVisible()) {
    await page.getByTestId('topbar-more').click();
    await page.locator('.studio-menu').last().getByRole('menuitem', { name: 'Shapes', exact: true }).click();
  }
}

async function openManager(page) {
  await shapes(page);
  await button(page).focus();
  await page.keyboard.press('Enter');
  await expect(manager(page)).toBeVisible();
}

function drawing(refs = ['network.box', 'other.box']) {
  const document = emptyDiagram();
  document.id = 'missing';
  document.title = 'Missing';
  document.pages.p1.objects = Object.fromEntries(refs.map((ref, index) => [`s${index}`, {
    kind: 'shape', shape: ref, box: [index * 140, 0, 100, 60], text: `Shape ${index}`,
  }]));
  document.pages.p1.order = Object.keys(document.pages.p1.objects);
  return writeDiagram(document);
}

test.describe('Studio shape pack manager', () => {
  test('the cloud invitation includes visible words in accessible names and gives Terms a 24px target', async ({ page }) => {
    const errors = await openDiagrams(page);
    await shapes(page);
    await palette(page).getByRole('tab', { name: 'Azure', exact: true }).click();
    const invitation = palette(page).locator('.studio-lib-cloud-actions');
    await expect(invitation.getByRole('link', { name: /Download them.*Azure/i })).toBeVisible();
    await expect(invitation.getByRole('button', { name: 'or a folder', exact: true })).toBeVisible();
    const terms = invitation.locator('summary');
    const box = await terms.boundingBox();
    expect(box?.width).toBeGreaterThanOrEqual(24);
    expect(box?.height).toBeGreaterThanOrEqual(24);
    const violations = await new AxeBuilder({ page }).include('#studioLibraryPanel .studio-lib-cloud-actions')
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
    expect(violations.violations.map(({ id, nodes }) => ({ id, nodes: nodes.map(({ target }) => target) }))).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('adds an Azure ZIP in the app, places and shares just that icon, and exports its original art', async ({ page }) => {
    const errors = await openDiagrams(page, { seed: [{ path: 'Quick.ledgerdraw', source: writeDiagram(emptyDiagram()) }] });
    await treeItem(page, 'Quick').click();
    await shapes(page);
    await palette(page).getByRole('tab', { name: 'Azure', exact: true }).click();
    const chooser = page.waitForEvent('filechooser');
    await palette(page).getByRole('button', { name: 'Add icons', exact: true }).click();
    await (await chooser).setFiles({ name: 'azure.zip', mimeType: 'application/zip', buffer: archive() });
    await expect(page.locator('#toastRegion')).toContainText('Added 1 Azure icon');
    await expect(palette(page)).toContainText('1 official Azure icon');
    await search(page).fill('Key Vault');
    const item = palette(page).locator('[data-section="results"] [data-ref="azure-icons.key-vault"]');
    await expect(item).toBeVisible();
    const holder = await item.locator('.studio-lib-preview').boundingBox();
    const picture = await item.locator('image').boundingBox();
    expect(picture.height).toBeCloseTo(36, 0);
    expect(picture.y).toBeGreaterThanOrEqual(holder.y);
    expect(picture.y + picture.height).toBeLessThanOrEqual(holder.y + holder.height + 1);
    await item.click();
    await expect(page.locator('#studioScene image')).toHaveCount(1);
    await expect(page.locator('#studioScene image')).toHaveAttribute('href', `data:image/svg+xml;base64,${Buffer.from(art).toString('base64')}`);
    await expect(page.locator('#studioScene')).toContainText('Key Vault');
    await page.evaluate(() => window.LedgerBoardStudio.store.setSettings({ theme: 'dark' }));
    await expect(page.locator('#studioScene [data-icon-tile]')).toHaveCount(1);
    await page.evaluate(() => window.LedgerBoardStudio.store.setSettings({ theme: 'light' }));
    await expect.poll(() => page.evaluate(() => window.ledgerboardHarness.diagramPacks().map(entry => entry.name)))
      .toEqual(['azure-icons-key-vault.ledgerpack.json']);
    const fragment = await page.evaluate(() => window.ledgerboardHarness.diagramPacks()[0].source);
    expect(JSON.parse(fragment).shapes[0].geometry[0].svg).toBe(art);
    await chooseFromMenu(page, 'topbar-share', 'SVG');
    await expect.poll(() => page.evaluate(() => window.ledgerboardHarness.diagramExports.length)).toBe(1);
    const exported = await page.evaluate(() => window.ledgerboardHarness.diagramExports[0].source);
    expect(exported).toContain(`data:image/svg+xml;base64,${Buffer.from(art).toString('base64')}`);
    expect(errors).toEqual([]);
  });

  test('browser storage refusal keeps a set usable for the visit and gives plain words', async ({ page }) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => {
      const open = window.IDBFactory.prototype.open;
      window.IDBFactory.prototype.open = function (name, version) {
        if (name === 'ledgerboard-diagram-icons') throw new window.DOMException('Encountered full disk while opening backing store', 'UnknownError');
        return open.call(this, name, version);
      };
    });
    await page.goto('/?standalone');
    await page.locator('#landingOpenApp').click();
    await page.locator('#startDiagramsLink').click();
    await page.locator('#studioHome').getByRole('button', { name: 'New diagram', exact: true }).click();
    await page.getByRole('dialog', { name: 'New diagram', exact: true }).getByRole('button', { name: 'Empty page', exact: true }).click();
    await expect(page.locator('#studioCanvas')).toBeVisible();
    await page.keyboard.press('Escape');
    await shapes(page);
    await palette(page).getByRole('tab', { name: 'Azure', exact: true }).click();
    await expect(palette(page).getByRole('tab', { name: 'Azure', exact: true })).toHaveAttribute('aria-selected', 'true');
    const chooser = page.waitForEvent('filechooser');
    await palette(page).getByRole('button', { name: 'Add icons', exact: true }).click();
    await (await chooser).setFiles({ name: 'azure.zip', mimeType: 'application/zip', buffer: archive() });
    await expect(page.locator('#toastRegion')).toContainText('Added 1 Azure icon for now. This browser could not keep it, so add the ZIP again next time.');
    await expect(page.locator('body')).not.toContainText('backing store');
    await search(page).fill('Key Vault');
    await palette(page).locator('[data-section="results"] [data-ref="azure-icons.key-vault"]').click();
    await expect(page.locator('#studioScene image')).toHaveCount(1);
    expect(errors).toEqual([]);
  });

  test('saves the drawing before a failed icon share, warns once and retries after the next edit', async ({ page }) => {
    const document = emptyDiagram();
    document.pages.p1.objects = { s: { kind: 'shape', shape: 'azure-icons.key-vault', box: [0, 0, 64, 88], text: 'Key Vault' } };
    document.pages.p1.order = ['s'];
    const errors = await openDiagrams(page, { seed: [{ path: 'Quick.ledgerdraw', source: writeDiagram(document) }],
      prepare: async () => page.evaluate((pack) => {
        window.ledgerboardHarness.seedDiagramIcons('azure', pack);
        window.ledgerboardHarness.queueDiagramFailure('diagramPackWrite', { message: 'Folder is full.' });
      }, iconPack()) });
    await treeItem(page, 'Quick').click();
    await expect(page.locator('#studioScene image')).toHaveCount(1);
    await expect(page.locator('#toastRegion')).toContainText('The drawing is saved, but an icon could not be shared.');
    await page.evaluate(() => window.LedgerBoardStudio.store.setText('s', 'Changed'));
    await expect.poll(() => page.evaluate(() => window.ledgerboardHarness.diagramTreeSource('Quick.ledgerdraw'))).toContain('Changed');
    await expect.poll(() => page.evaluate(() => window.ledgerboardHarness.diagramPacks().map(entry => entry.name)))
      .toEqual(['azure-icons-key-vault.ledgerpack.json']);
    expect(errors).toEqual([]);
  });

  test('a missing official icon has a named placeholder and Add icons shares it back to the project', async ({ page }) => {
    const document = emptyDiagram();
    document.pages.p1.objects = { s: { kind: 'shape', shape: 'azure-icons.key-vault', box: [0, 0, 112, 104] } };
    document.pages.p1.order = ['s'];
    const errors = await openDiagrams(page, { seed: [{ path: 'Missing.ledgerdraw', source: writeDiagram(document) }] });
    await treeItem(page, 'Missing').click();
    const banner = page.locator('[data-banner="missing-packs"]');
    await expect(banner).toContainText('1 Azure icon is missing on this computer. Add Microsoft’s icons to see it.');
    await expect(page.locator('#studioScene [data-unknown-shape="azure-icons.key-vault"]')).toContainText('Key Vault');
    await page.evaluate((svg) => window.ledgerboardHarness.queueDiagramIconOpen([
      { provider: 'azure', files: [{ path: 'Icons/security/10245-icon-service-Key-Vaults.svg', source: svg }] },
    ]), art);
    await banner.getByRole('button', { name: 'Add icons', exact: true }).click();
    await expect(page.locator('#studioScene image')).toHaveCount(1);
    await expect(banner).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => window.ledgerboardHarness.diagramPacks().map(entry => entry.name)))
      .toEqual(['azure-icons-key-vault.ledgerpack.json']);
    expect(errors).toEqual([]);
  });

  test('the gallery loads project icons in drawings without tickets', async ({ page }) => {
    const document = emptyDiagram();
    document.id = 'gallery-icons';
    document.title = 'Gallery icons';
    document.tickets = [];
    document.pages.p1.objects = { s: { kind: 'shape', shape: 'azure-icons.key-vault', box: [0, 0, 112, 104] } };
    document.pages.p1.order = ['s'];
    const fragment = iconPack();
    fragment.iconSet.fragment = true;
    const errors = await openDiagrams(page, { seed: [{ path: 'Gallery icons.ledgerdraw', source: writeDiagram(document) }],
      prepare: async () => page.evaluate((pack) => {
        window.ledgerboardHarness.seedDiagramPacks([{ name: 'azure-icons-key-vault.ledgerpack.json', source: JSON.stringify(pack) }]);
        window.ledgerboardHarness.setDiagramPackListOnlyBoard(true);
      }, fragment) });
    const card = page.locator('.studio-home__card').filter({ hasText: 'Gallery icons' });
    await expect(card.locator('image')).toHaveCount(1);
    await expect(card.locator('[data-unknown-shape]')).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('the gallery repaints a named placeholder when an icon set is added', async ({ page }) => {
    const document = emptyDiagram();
    document.id = 'gallery-missing';
    document.title = 'Gallery missing';
    document.tickets = [];
    document.pages.p1.objects = { s: { kind: 'shape', shape: 'azure-icons.key-vault', box: [0, 0, 112, 104] } };
    document.pages.p1.order = ['s'];
    const errors = await openDiagrams(page, { seed: [{ path: 'Gallery missing.ledgerdraw', source: writeDiagram(document) }] });
    const card = page.locator('.studio-home__card').filter({ hasText: 'Gallery missing' });
    await expect(card.locator('[data-unknown-shape]')).toHaveCount(1);
    await shapes(page);
    await palette(page).getByRole('tab', { name: 'Azure', exact: true }).click();
    const chooser = page.waitForEvent('filechooser');
    await palette(page).getByRole('button', { name: 'Add icons', exact: true }).click();
    await (await chooser).setFiles({ name: 'azure.zip', mimeType: 'application/zip', buffer: archive() });
    await expect(page.locator('#toastRegion')).toContainText('Added 1 Azure icon');
    await expect(card.locator('image')).toHaveCount(1);
    await expect(card.locator('[data-unknown-shape]')).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('the cloud panel requests separate native ZIP and folder pickers', async ({ page }) => {
    const errors = await openDiagrams(page);
    await shapes(page);
    await palette(page).getByRole('tab', { name: 'Azure', exact: true }).click();
    await page.evaluate(() => { window.ledgerboardHarness.queueDiagramIconOpen([]); window.ledgerboardHarness.queueDiagramIconOpen([]); });
    await palette(page).getByRole('button', { name: 'Add icons', exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.ledgerboardHarness.lastPosted('diagramIconOpen')?.provider)).toBe('azure');
    expect(await page.evaluate(() => window.ledgerboardHarness.lastPosted('diagramIconOpen')?.folder)).toBeUndefined();
    await palette(page).getByRole('button', { name: 'or a folder', exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.ledgerboardHarness.lastPosted('diagramIconOpen')?.folder)).toBe(true);
    expect(errors).toEqual([]);
  });

  test('an opened single file uses device icons but does not write a pack beside it', async ({ page }) => {
    const document = emptyDiagram();
    document.pages.p1.objects = { s: { kind: 'shape', shape: 'azure-icons.key-vault', box: [0, 0, 112, 104] } };
    document.pages.p1.order = ['s'];
    const errors = await openDiagrams(page, { prepare: async () => page.evaluate((pack) => window.ledgerboardHarness.seedDiagramIcons('azure', pack), iconPack()) });
    await page.evaluate((source) => window.ledgerboardHarness.queueDiagramOpen('Single.ledgerdraw', source), writeDiagram(document));
    await page.locator('#studioHome').getByRole('button', { name: 'Open', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Open a file…' }).click();
    await expect(page.getByTestId('topbar-title')).toHaveText('Single');
    await expect(page.locator('#studioScene image')).toHaveCount(1);
    await expect(page.locator('[data-banner="missing-packs"]')).toHaveCount(0);
    expect(await page.evaluate(() => window.ledgerboardHarness.diagramPacks())).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('removing a device icon set is one press and leaves the used project icon and drawing intact', async ({ page }) => {
    const document = emptyDiagram();
    document.pages.p1.objects = { s: { kind: 'shape', shape: 'azure-icons.key-vault', box: [0, 0, 112, 104] } };
    document.pages.p1.order = ['s'];
    const errors = await openDiagrams(page, { seed: [{ path: 'Quick.ledgerdraw', source: writeDiagram(document) }],
      prepare: async () => page.evaluate((pack) => window.ledgerboardHarness.seedDiagramIcons('azure', pack), iconPack()) });
    await treeItem(page, 'Quick').click();
    await expect.poll(() => page.evaluate(() => window.ledgerboardHarness.diagramPacks().map(entry => entry.name)))
      .toEqual(['azure-icons-key-vault.ledgerpack.json']);
    await openManager(page);
    await manager(page).getByRole('button', { name: 'Remove icons from this device: Azure icons' }).click();
    await expect.poll(() => page.evaluate(() => window.ledgerboardHarness.diagramIcons())).toEqual([]);
    await expect(manager(page)).toContainText('Shared in project');
    await expect(manager(page).locator('[data-pack="azure-icons"]').getByRole('switch', { name: 'Show' })).toBeFocused();
    await expect(page.locator('#studioAnnouncer')).toContainText('Drawings are unchanged');
    await expect(page.locator('#studioScene image')).toHaveCount(1);
    expect(await page.evaluate(() => window.ledgerboardHarness.diagramPacks().map(entry => entry.name)))
      .toEqual(['azure-icons-key-vault.ledgerpack.json']);
    expect(errors).toEqual([]);
  });

  test('removing device sets focuses the next row switch and never the next Remove', async ({ page }) => {
    const errors = await openDiagrams(page, { prepare: async () => page.evaluate(({ azure, aws }) => {
      window.ledgerboardHarness.seedDiagramIcons('azure', azure);
      window.ledgerboardHarness.seedDiagramIcons('aws', aws);
    }, { azure: iconPack(), aws: awsIconPack() }) });
    await openManager(page);
    const azure = manager(page).locator('[data-pack="azure-icons"]');
    const awsRow = manager(page).locator('[data-pack="aws-icons"]');
    await expect(azure.getByRole('switch', { name: 'Show' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(azure.getByRole('switch', { name: 'Show' })).toBeChecked();
    expect(await page.evaluate(() => window.ledgerboardHarness.diagramIcons().map(([provider]) => provider))).toEqual(['azure', 'aws']);
    await azure.getByRole('button', { name: 'Remove icons from this device: Azure icons' }).click();
    await expect(awsRow.getByRole('switch', { name: 'Show' })).toBeFocused();
    await expect(awsRow.getByRole('button', { name: 'Remove icons from this device: AWS icons' })).not.toBeFocused();
    await awsRow.getByRole('button', { name: 'Remove icons from this device: AWS icons' }).click();
    await expect(manager(page).locator('[data-pack="basic"]').getByRole('switch', { name: 'Show' })).toBeFocused();
    expect(await page.evaluate(() => window.ledgerboardHarness.diagramIcons())).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('the first Show switch stays safe while device sets load and later focus is not stolen', async ({ page }) => {
    const errors = await openDiagrams(page, { prepare: async () => page.evaluate((pack) => window.ledgerboardHarness.seedDiagramIcons('azure', pack), iconPack()) });
    await page.evaluate(() => {
      const model = window.LedgerBoardDiagramAssets.loadIconStore();
      const load = model.loadDeviceIconPacks;
      window.LedgerBoardDiagram = { ...model, loadDeviceIconPacks: async (...args) => {
        await new Promise(resolve => { window.__releaseIconLoad = resolve; });
        return load(...args);
      } };
    });
    await openManager(page);
    await expect(manager(page).locator('[data-pack="basic"]').getByRole('switch', { name: 'Show' })).toBeFocused();
    await expect.poll(() => page.evaluate(() => typeof window.__releaseIconLoad)).toBe('function');
    await page.evaluate(() => window.__releaseIconLoad());
    const azure = manager(page).locator('[data-pack="azure-icons"]').getByRole('switch', { name: 'Show' });
    await expect(azure).toBeFocused();
    await manager(page).getByRole('button', { name: 'Close' }).click();
    await page.evaluate((pack) => {
      window.ledgerboardHarness.seedDiagramIcons('aws', pack);
      window.__releaseIconLoad = null;
    }, awsIconPack());
    await openManager(page);
    await expect(azure).toBeFocused();
    await expect.poll(() => page.evaluate(() => typeof window.__releaseIconLoad)).toBe('function');
    const add = manager(page).getByRole('button', { name: 'Add pack…' });
    await add.focus();
    await page.evaluate(() => window.__releaseIconLoad());
    await expect(manager(page).locator('[data-pack="aws-icons"]')).toBeVisible();
    await expect(add).toBeFocused();
    expect(errors).toEqual([]);
  });

  test('the manager focuses Close when no Show switch exists', async ({ page }) => {
    const errors = await openDiagrams(page);
    await page.evaluate(() => {
      const model = {
        state: () => ({ rootAvailable: true }),
        builtIns: () => [],
        entries: () => [],
        subscribe: () => () => undefined,
        request: async () => { window.__iconListRequested = true; return { ok: true, providers: [] }; },
      };
      window.LedgerBoardStudio.packsUi.open({ manager: model });
    });
    await expect.poll(() => page.evaluate(() => window.__iconListRequested)).toBe(true);
    await expect(manager(page).getByRole('button', { name: 'Close' })).toBeFocused();
    expect(errors).toEqual([]);
  });

  test('a failed device removal keeps the icons and says so without exposing the host error', async ({ page }) => {
    const document = emptyDiagram();
    document.pages.p1.objects = { s: { kind: 'shape', shape: 'azure-icons.key-vault', box: [0, 0, 112, 104] } };
    document.pages.p1.order = ['s'];
    const errors = await openDiagrams(page, { seed: [{ path: 'Quick.ledgerdraw', source: writeDiagram(document) }],
      prepare: async () => page.evaluate((pack) => window.ledgerboardHarness.seedDiagramIcons('azure', pack), iconPack()) });
    await treeItem(page, 'Quick').click();
    await expect(page.locator('#studioScene image')).toHaveCount(1);
    await openManager(page);
    await page.evaluate(() => window.ledgerboardHarness.queueDiagramFailure('diagramIconDelete', { message: 'Encountered full disk while opening backing store' }));
    await manager(page).getByRole('button', { name: 'Remove icons from this device: Azure icons' }).click();
    await expect(manager(page)).toContainText('The Azure icons could not be removed from this device. Try again.');
    await expect(manager(page)).not.toContainText('backing store');
    await expect(manager(page).locator('[data-pack="azure-icons"]')).toContainText('On this device');
    await expect(page.locator('#studioScene image')).toHaveCount(1);
    expect(await page.evaluate(() => window.ledgerboardHarness.diagramIcons().map(([provider]) => provider))).toEqual(['azure']);
    expect(errors).toEqual([]);
  });

  test('added sets come before built-ins with a quiet Add pack and one guide line', async ({ page }) => {
    const errors = await openDiagrams(page, { prepare: async () => page.evaluate(({ pack, source }) => {
      window.ledgerboardHarness.seedDiagramIcons('azure', pack);
      window.ledgerboardHarness.seedDiagramPacks([{ name: 'sample.ledgerpack.json', source }]);
    }, { pack: iconPack(), source: source() }) });
    await openManager(page);
    const rows = manager(page).locator('.studio-pack-list > [data-pack]');
    await expect(manager(page).locator('[data-pack="sample"]')).toBeVisible();
    const ids = await rows.evaluateAll(entries => entries.map(entry => entry.dataset.pack));
    expect(ids.slice(0, 2)).toEqual(['azure-icons', 'sample']);
    expect(ids.indexOf('basic')).toBeGreaterThan(1);
    await expect(manager(page).locator('[data-pack="azure-icons"]').getByRole('switch', { name: 'Show' })).toBeFocused();
    await expect(manager(page)).toContainText('Removing a set never changes a drawing.');
    await expect(manager(page).locator('.studio-pack-guide')).toHaveText('Add Azure, AWS and Google Cloud icons from their tabs. Guides: Azure, AWS, Google Cloud.');
    await expect(manager(page).getByRole('link', { name: 'Google Cloud icon import guide' })).toBeVisible();
    const add = manager(page).getByRole('button', { name: 'Add pack…' });
    await expect(add).toHaveClass(/studio-btn--ghost/);
    await expect(add).not.toHaveClass(/studio-btn--primary/);
    expect(errors).toEqual([]);
  });

  test('a project fragment keeps Add icons visible when the full set is not on this device', async ({ page }) => {
    const document = emptyDiagram();
    document.pages.p1.objects = { s: { kind: 'shape', shape: 'azure-icons.key-vault', box: [0, 0, 112, 104] } };
    document.pages.p1.order = ['s'];
    const fragment = iconPack();
    fragment.iconSet.fragment = true;
    const errors = await openDiagrams(page, { seed: [{ path: 'Quick.ledgerdraw', source: writeDiagram(document) }],
      prepare: async () => page.evaluate((pack) => window.ledgerboardHarness.seedDiagramPacks([
        { name: 'azure-icons-key-vault.ledgerpack.json', source: JSON.stringify(pack) },
      ]), fragment) });
    await treeItem(page, 'Quick').click();
    await shapes(page);
    await palette(page).getByRole('tab', { name: 'Azure', exact: true }).click();
    await expect(palette(page).getByRole('button', { name: 'Add icons', exact: true })).toBeVisible();
    await expect(palette(page).locator('.studio-lib-cloud-note')).toBeHidden();
    await expect(palette(page)).not.toContainText('Uses built-in service icons until official icons are added.');
    expect(errors).toEqual([]);
  });

  test('a new cloud diagram offers official icons without changing the built-in starting point', async ({ page }) => {
    const errors = await openDiagrams(page, { prepare: async () => page.evaluate((pack) => window.ledgerboardHarness.seedDiagramIcons('azure', pack), iconPack()) });
    await page.locator('#studioHome').getByRole('button', { name: 'New diagram', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'New diagram', exact: true });
    const option = dialog.getByRole('checkbox', { name: 'Use official icons', exact: true });
    await expect(option).toBeVisible();
    await expect(option).toBeChecked();
    await dialog.getByRole('button', { name: 'Web app on Azure', exact: true }).click();
    await expect(page.locator('#studioScene image')).toHaveCount(1);
    await expect(page.locator('#studioScene [data-object-id="secrets"] image')).toHaveCount(1);
    await expect(page.locator('#studioScene [data-object-id="secrets"]')).toContainText('Secrets');
    expect(errors).toEqual([]);
  });

  test('the starting points offer every stored cloud set even when only Azure is loaded', async ({ page }) => {
    const aws = shapePackFixture('aws-icons', { name: 'AWS icons', iconSet: { provider: 'aws' },
      categories: [{ id: 'security', name: 'Security' }], shapes: [{ id: 'secrets-manager', name: 'Secrets Manager', category: 'security',
        keywords: ['secrets', 'manager'], size: [64, 88], geometry: [{ svg: art }] }] });
    const errors = await openDiagrams(page, { prepare: async () => page.evaluate(({ azure, aws }) => {
      window.ledgerboardHarness.seedDiagramIcons('azure', azure);
      window.ledgerboardHarness.seedDiagramIcons('aws', aws);
    }, { azure: iconPack(), aws }) });
    await shapes(page);
    await palette(page).getByRole('tab', { name: 'Azure', exact: true }).click();
    await expect(palette(page)).toContainText('1 official Azure icon');
    expect(await page.evaluate(() => window.LedgerBoardDiagram.listDeviceIconPacks().some(pack => pack.id === 'aws-icons'))).toBe(false);
    await page.locator('#studioHome').getByRole('button', { name: 'New diagram', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'New diagram', exact: true });
    const option = dialog.getByRole('checkbox', { name: 'Use official icons', exact: true });
    await expect(option).toBeVisible();
    await expect(option).toBeChecked();
    await expect(dialog.getByRole('checkbox')).toHaveCount(1);
    await dialog.getByRole('button', { name: 'Web app on AWS', exact: true }).click();
    await expect(page.locator('#studioScene [data-object-id="secrets"] image')).toHaveCount(1);
    expect(await page.evaluate(() => window.LedgerBoardDiagram.listDeviceIconPacks().some(pack => pack.id === 'aws-icons'))).toBe(true);
    expect(errors).toEqual([]);
  });

  test('the official template choice remembers an opt-out across dialogs', async ({ page }) => {
    const errors = await openDiagrams(page, { prepare: async () => page.evaluate((pack) => window.ledgerboardHarness.seedDiagramIcons('azure', pack), iconPack()) });
    const trigger = page.locator('#studioHome').getByRole('button', { name: 'New diagram', exact: true });
    await trigger.click();
    const dialog = page.getByRole('dialog', { name: 'New diagram', exact: true });
    const option = dialog.getByRole('checkbox', { name: 'Use official icons', exact: true });
    await expect(option).toBeChecked();
    await option.uncheck();
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await trigger.click();
    await expect(option).not.toBeChecked();
    await dialog.getByRole('button', { name: 'Web app on Azure', exact: true }).click();
    await expect(page.locator('#studioScene [data-object-id="secrets"] image')).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('large cloud groups stay collapsed until opened while their icons remain searchable', async ({ page }) => {
    const pack = iconPack();
    pack.shapes = Array.from({ length: 50 }, (_, index) => ({ ...pack.shapes[0], id: `icon-${index}`, name: `Icon ${index}` }));
    const errors = await openDiagrams(page, { prepare: async () => page.evaluate((pack) => window.ledgerboardHarness.seedDiagramIcons('azure', pack), pack) });
    await shapes(page);
    await palette(page).getByRole('tab', { name: 'Azure', exact: true }).click();
    const group = palette(page).locator('[data-section="cloud:azure:Security"]');
    await expect(group.getByRole('button', { name: 'Security 50 shapes' })).toHaveAttribute('aria-expanded', 'false');
    await expect(group.locator('[data-nav="item"]')).toHaveCount(0);
    await search(page).fill('Icon 49');
    await expect(palette(page).locator('[data-section="results"] [data-ref="azure-icons.icon-49"]')).toBeVisible();
    await search(page).fill('');
    await group.getByRole('button', { name: 'Security 50 shapes' }).click();
    await expect(group.locator('[data-nav="item"]')).toHaveCount(50);
    expect(errors).toEqual([]);
  });

  test('an icon ZIP dropped on the landing page is kept on the device and available in the Studio', async ({ page }) => {
    await page.goto('/?standalone');
    const accepted = await page.evaluate((base64) => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([Uint8Array.from(window.atob(base64), char => char.charCodeAt(0))], 'azure.zip', { type: 'application/zip' }));
      return document.querySelector('#startHome').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
    }, archive().toString('base64'));
    expect(accepted).toBe(false);
    await expect(page.locator('#toastRegion')).toContainText('Added 1 Azure icon');
    await page.locator('#landingOpenApp').click();
    await page.locator('#startDiagramsLink').click();
    await page.locator('#studioHome').getByRole('button', { name: 'New diagram', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'New diagram', exact: true });
    await expect(dialog.getByRole('checkbox', { name: 'Use official icons', exact: true })).toBeChecked();
    await dialog.getByRole('button', { name: 'Empty page', exact: true }).click();
    await expect(palette(page)).toBeVisible();
    await shapes(page);
    await palette(page).getByRole('tab', { name: 'Azure', exact: true }).click();
    await search(page).fill('Key Vault');
    await expect(palette(page).locator('[data-section="results"] [data-ref="azure-icons.key-vault"]')).toBeVisible();
  });

  test('lists provenance and invalid files, and adds only after keyboard confirmation', async ({ page }) => {
    const errors = await openDiagrams(page, { seed: [{ path: 'Quick.ledgerdraw', source: writeDiagram(emptyDiagram()) }], prepare: async () => {
      await page.evaluate(() => window.ledgerboardHarness.seedDiagramPacks([
        { name: 'invalid.ledgerpack.json', source: JSON.stringify({ format: 2, id: 'bad', name: '', version: '', license: '', origin: '', extra: true }) },
      ]));
    } });
    await treeItem(page, 'Quick').click();
    await openManager(page);
    await expect(manager(page).locator('[data-pack="basic"]')).toContainText('Original LedgerBoard geometry');
    await expect(manager(page).locator('[data-pack="basic"]')).toContainText('Built-in');
    const invalid = manager(page).locator('[data-pack="bad"]');
    await expect(invalid).toContainText('Invalid');
    await expect(invalid.locator('li')).toHaveCount(5);
    await expect(manager(page).locator('[data-pack="basic"]').getByRole('switch', { name: 'Show' })).toBeFocused();
    await page.getByRole('button', { name: 'Add pack…' }).focus();
    await page.evaluate((text) => window.ledgerboardHarness.queueDiagramPackOpen('sample.ledgerpack.json', text), source());
    await page.keyboard.press('Enter');
    const preview = page.getByRole('dialog', { name: 'Add shape pack' });
    await expect(preview).toBeVisible();
    await expect(preview).toContainText('Fixture geometry');
    await expect(preview).toContainText('diagrams/packs/sample.ledgerpack.json');
    expect(await page.evaluate(() => window.ledgerboardHarness.diagramPacks().some((entry) => entry.name === 'sample.ledgerpack.json'))).toBe(false);
    await preview.getByRole('button', { name: 'Install pack' }).focus();
    await page.keyboard.press('Enter');
    await expect(preview).toBeHidden();
    await expect(manager(page).locator('[data-pack="sample"]')).toContainText('Installed');
    expect(await page.evaluate(() => window.ledgerboardHarness.diagramPacks().some((entry) => entry.name === 'sample.ledgerpack.json'))).toBe(true);
    await manager(page).getByRole('button', { name: 'Close' }).click();
    await expect(button(page)).toBeFocused();
    await expect(palette(page).locator('[data-section="pack:sample"]')).toContainText('Pack sample');
    await search(page).fill('fixture');
    await expect(palette(page).locator('[data-section="results"]')).toContainText('Box');
    await search(page).fill('');
    await page.locator('#studioCanvas').focus();
    await page.keyboard.press('/');
    const quick = page.locator('#studioQuickCreateInput');
    await expect(quick).toBeVisible();
    await quick.fill('fixture');
    await expect(page.getByRole('option', { name: /Box/ })).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('missing packs are named without blocking and their tooltip stays; removal asks for confirmation', async ({ page }) => {
    const errors = await openDiagrams(page, { seed: [{ path: 'Missing.ledgerdraw', source: drawing() }] });
    await treeItem(page, 'Missing').click();
    const banner = page.locator('[data-banner="missing-packs"]');
    await expect(banner).toContainText('network, other');
    await expect(page.locator('#studioScene [data-unknown-shape="network.box"] title')).toHaveText('Shape network.box is not available');
    await banner.getByRole('button', { name: 'Manage packs…' }).focus();
    await page.keyboard.press('Enter');
    await expect(manager(page)).toBeVisible();
    await expect(manager(page)).toContainText('Missing: network, other.');
    await page.keyboard.press('Escape');
    await expect(manager(page)).toBeHidden();
    await expect(banner.getByRole('button', { name: 'Manage packs…' })).toBeFocused();

    await page.evaluate((text) => {
      window.ledgerboardHarness.seedDiagramPacks([{ name: 'network.ledgerpack.json', source: text }]);
      window.ledgerboardHarness.signalDiagramTreeChange();
    }, source('network'));
    await expect(banner).toContainText('other');
    await expect(banner).not.toContainText('network');
    await expect(page.locator('#studioScene [data-unknown-shape="network.box"]')).toHaveCount(0);
    await openManager(page);
    const row = manager(page).locator('[data-pack="network"]');
    await row.getByRole('button', { name: 'Remove Pack network' }).focus();
    await page.keyboard.press('Enter');
    const confirmation = page.getByRole('dialog', { name: 'Remove shape pack?' });
    await expect(confirmation).toBeVisible();
    await confirmation.getByRole('button', { name: 'Cancel' }).click();
    await expect(row).toBeVisible();
    await row.getByRole('button', { name: 'Remove Pack network' }).click();
    await confirmation.getByRole('button', { name: 'Remove' }).click();
    await expect(row).toHaveCount(0);
    await expect(manager(page).locator('[data-pack="basic"]').getByRole('switch', { name: 'Show' })).toBeFocused();
    await expect(page.locator('#studioScene [data-unknown-shape="network.box"] title')).toHaveText('Shape network.box is not available');
    expect(errors).toEqual([]);
  });

  test('the Azure import guide stays available when an Azure icon pack is installed', async ({ page }) => {
    const errors = await openDiagrams(page, { seed: [{ path: 'Quick.ledgerdraw', source: writeDiagram(emptyDiagram()) }] });
    await treeItem(page, 'Quick').click();
    await openManager(page);
    const guide = manager(page).getByRole('link', { name: 'Azure icon import guide' });
    await expect(guide).toBeVisible();
    await expect(guide).toHaveAttribute('href', 'https://github.com/LedgerBoardApp/ledgerboard/blob/main/docs/diagrams/packs/azure.md');
    await expect(guide).toHaveAttribute('target', '_blank');
    await expect(guide).toHaveAttribute('rel', 'noopener noreferrer');
    await expect(manager(page)).not.toContainText('No Azure icon pack is installed');
    await expect(manager(page)).toContainText('Add Azure, AWS and Google Cloud icons from their tabs. Guides: Azure, AWS, Google Cloud.');
    await guide.focus();
    await expect(guide).toBeFocused();
    await expect(manager(page).locator('[data-pack="azure-groups"]')).toContainText('Built-in');
    await page.evaluate((text) => {
      window.ledgerboardHarness.seedDiagramPacks([{ name: 'other.ledgerpack.json', source: text }]);
      window.ledgerboardHarness.signalDiagramTreeChange();
    }, source('other'));
    await expect(manager(page).locator('[data-pack="other"]')).toContainText('Installed');
    await expect(guide).toBeVisible();
    await expect(guide).toBeFocused();
    await page.evaluate((text) => {
      window.ledgerboardHarness.seedDiagramPacks([{ name: 'azure-networking.ledgerpack.json', source: text }]);
      window.ledgerboardHarness.signalDiagramTreeChange();
    }, source('azure-networking'));
    await expect(manager(page).locator('[data-pack="azure-networking"]')).toContainText('Installed');
    await expect(guide).toBeVisible();
    await expect(guide).toBeFocused();
    await manager(page).locator('[data-pack="azure-networking"]').getByRole('switch').uncheck();
    await expect(guide).toBeVisible();
    await manager(page).locator('[data-pack="azure-networking"]').getByRole('button', { name: 'Remove Pack azure-networking' }).click();
    await page.getByRole('dialog', { name: 'Remove shape pack?' }).getByRole('button', { name: 'Remove' }).click();
    await expect(guide).toBeVisible();
    await page.evaluate((text) => {
      window.ledgerboardHarness.seedDiagramPacks([{ name: 'azure.ledgerpack.json', source: text }]);
      window.ledgerboardHarness.signalDiagramTreeChange();
    }, source('azure'));
    await expect(manager(page).locator('[data-pack="azure"]')).toContainText('Installed');
    await expect(guide).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('Azure boundaries are searchable and insert a container with a dashed frame', async ({ page }) => {
    const errors = await openDiagrams(page, { seed: [{ path: 'Quick.ledgerdraw', source: writeDiagram(emptyDiagram()) }] });
    await treeItem(page, 'Quick').click();
    await shapes(page);
    await search(page).fill('Azure virtual network');
    const item = palette(page).locator('[data-section="results"] [data-ref="azure-groups.virtual-network"]');
    await expect(item).toBeVisible();
    await item.click();
    await expect.poll(() => page.evaluate(() => {
      const state = window.LedgerBoardStudio.store.getState();
      const group = state.page.objects[state.selection[0]];
      return group?.kind === 'group' ? state.page.objects[group.extensions['app.ledgerboard.container'].frame]?.shape : null;
    })).toBe('azure-groups.virtual-network');
    const frame = await page.evaluate(() => {
      const state = window.LedgerBoardStudio.store.getState();
      return state.page.objects[state.selection[0]].extensions['app.ledgerboard.container'].frame;
    });
    await expect(page.locator(`#studioScene [data-object-id="${frame}"] path[stroke-dasharray="8 5"]`).first()).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('the AWS import guide stays available and independent of Azure icon packs', async ({ page }) => {
    const errors = await openDiagrams(page, { seed: [{ path: 'Quick.ledgerdraw', source: writeDiagram(emptyDiagram()) }] });
    await treeItem(page, 'Quick').click();
    await openManager(page);
    const guide = manager(page).getByRole('link', { name: 'AWS icon import guide' });
    const azure = manager(page).getByRole('link', { name: 'Azure icon import guide' });
    await expect(guide).toBeVisible();
    await expect(guide).toHaveAttribute('href', 'https://github.com/LedgerBoardApp/ledgerboard/blob/main/docs/diagrams/packs/aws.md');
    await expect(guide).toHaveAttribute('target', '_blank');
    await expect(guide).toHaveAttribute('rel', 'noopener noreferrer');
    await expect(manager(page)).not.toContainText('No AWS icon pack is installed');
    await expect(manager(page).locator('[data-pack="aws-groups"]')).toContainText('Built-in');
    await guide.focus();
    await expect(guide).toBeFocused();
    await page.evaluate((text) => {
      window.ledgerboardHarness.seedDiagramPacks([{ name: 'azure-networking.ledgerpack.json', source: text }]);
      window.ledgerboardHarness.signalDiagramTreeChange();
    }, source('azure-networking'));
    await expect(manager(page).locator('[data-pack="azure-networking"]')).toContainText('Installed');
    await expect(azure).toBeVisible();
    await expect(guide).toBeVisible();
    await expect(guide).toBeFocused();
    await page.evaluate((text) => {
      window.ledgerboardHarness.seedDiagramPacks([{ name: 'aws-networking.ledgerpack.json', source: text }]);
      window.ledgerboardHarness.signalDiagramTreeChange();
    }, source('aws-networking'));
    await expect(manager(page).locator('[data-pack="aws-networking"]')).toContainText('Installed');
    await expect(guide).toBeVisible();
    await expect(guide).toBeFocused();
    await manager(page).locator('[data-pack="aws-networking"]').getByRole('switch').uncheck();
    await expect(guide).toBeVisible();
    await manager(page).locator('[data-pack="aws-networking"]').getByRole('button', { name: 'Remove Pack aws-networking' }).click();
    await page.getByRole('dialog', { name: 'Remove shape pack?' }).getByRole('button', { name: 'Remove' }).click();
    await expect(guide).toBeVisible();
    await page.evaluate((text) => {
      window.ledgerboardHarness.seedDiagramPacks([{ name: 'aws.ledgerpack.json', source: text }]);
      window.ledgerboardHarness.signalDiagramTreeChange();
    }, source('aws'));
    await expect(manager(page).locator('[data-pack="aws"]')).toContainText('Installed');
    await expect(guide).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('AWS groups are searchable and insert a container with the selected border style', async ({ page }) => {
    const errors = await openDiagrams(page, { seed: [{ path: 'Quick.ledgerdraw', source: writeDiagram(emptyDiagram()) }] });
    await treeItem(page, 'Quick').click();
    await shapes(page);
    for (const [query, ref, dashed] of [
      ['AWS VPC', 'aws-groups.vpc', false],
      ['AWS Availability Zone', 'aws-groups.availability-zone', true],
    ]) {
      await search(page).fill(query);
      const item = palette(page).locator(`[data-section="results"] [data-ref="${ref}"]`);
      await expect(item).toBeVisible();
      await item.click();
      await expect.poll(() => page.evaluate(() => {
        const state = window.LedgerBoardStudio.store.getState();
        const group = state.page.objects[state.selection[0]];
        return group?.kind === 'group' ? state.page.objects[group.extensions['app.ledgerboard.container'].frame]?.shape : null;
      })).toBe(ref);
      const frame = await page.evaluate(() => {
        const state = window.LedgerBoardStudio.store.getState();
        return state.page.objects[state.selection[0]].extensions['app.ledgerboard.container'].frame;
      });
      const outline = page.locator(`#studioScene [data-object-id="${frame}"] path`).first();
      if (dashed) await expect(outline).toHaveAttribute('stroke-dasharray', '8 5');
      else await expect(outline).not.toHaveAttribute('stroke-dasharray');
      await page.locator('#studioCanvas').focus();
      await page.keyboard.press('Escape');
    }
    expect(errors).toEqual([]);
  });

  test('hiding a pack is a keyboard preference and does not change drawing rendering', async ({ page }) => {
    const errors = await openDiagrams(page, {
      seed: [{ path: 'Drawing.ledgerdraw', source: drawing(['sample.box']) }],
      prepare: async () => page.evaluate((text) => window.ledgerboardHarness.seedDiagramPacks([{ name: 'sample.ledgerpack.json', source: text }]), source()),
    });
    await treeItem(page, 'Drawing').click();
    await expect(page.locator('[data-banner="missing-packs"]')).toHaveCount(0);
    await openManager(page);
    const checkbox = manager(page).locator('[data-pack="sample"]').getByRole('switch', { name: 'Show' });
    await checkbox.focus();
    await page.keyboard.press('Space');
    await expect(checkbox).not.toBeChecked();
    await manager(page).getByRole('button', { name: 'Close' }).click();
    await expect(palette(page).locator('[data-section="pack:sample"]')).toHaveCount(0);
    await expect(page.locator('#studioScene [data-unknown-shape]')).toHaveCount(0);
    await search(page).fill('fixture');
    await expect(palette(page).locator('[data-section="results"]')).toContainText('No shapes match');
    await openManager(page);
    await expect(checkbox).not.toBeChecked();
    expect(errors).toEqual([]);
  });

  test('a generated icon keeps fixed colours and evenodd holes when its object is recoloured', async ({ page }) => {
    const artwork = convertSvg('<svg viewBox="0 0 24 24"><path fill="#123456" stroke="#abcdef" fill-rule="evenodd" d="M0 0h24v24H0z M4 4h16v16H4z"/></svg>',
      { id: 'hole', name: 'Hole', category: 'items', paths: true });
    const pack = shapePackFixture('svg-render', { shapes: [artwork.shape] });
    const document = emptyDiagram();
    document.pages.p1.objects.a = { kind: 'shape', shape: 'svg-render.hole', box: [0, 0, 64, 88], text: 'Hole',
      style: { fill: '#ff0000', stroke: '#00ff00' } };
    document.pages.p1.order = ['a'];
    const errors = await openDiagrams(page, {
      seed: [{ path: 'Artwork.ledgerdraw', source: writeDiagram(document) }],
      prepare: async () => page.evaluate((text) => window.ledgerboardHarness.seedDiagramPacks([{ name: 'svg-render.ledgerpack.json', source: text }]), JSON.stringify(pack)),
    });
    await treeItem(page, 'Artwork').click();
    const path = page.locator('#studioScene path[fill-rule="evenodd"]');
    await expect(path).toHaveCount(1);
    await expect(path).toHaveAttribute('fill', '#123456');
    await expect(path).toHaveAttribute('stroke', '#abcdef');
    await expect(path).toHaveAttribute('d', /M4 4/);
    expect(errors).toEqual([]);
  });

  test('a pack persists in the real web folder across reload and registers without writing', async ({ page }) => {
    await installDiagramFolder(page);
    await page.goto('/?standalone');
    await authorizeDiagramFolder(page);
    await seedDiagramFolder(page, [{ path: 'packs/sample.ledgerpack.json', source: source() }]);
    await page.evaluate(() => { window.location.hash = 'diagrams'; });
    await shapes(page);
    await expect(palette(page).locator('[data-section="pack:sample"]')).toContainText('Pack sample');
    await page.reload();
    await page.locator('#startDiagramsLink').click();
    await shapes(page);
    await expect(palette(page).locator('[data-section="pack:sample"]')).toContainText('Pack sample');
    await expect.poll(() => page.evaluate(() => window.LedgerBoardDiagram.resolveShape('sample.box')?.name)).toBe('Box');
  });
});
