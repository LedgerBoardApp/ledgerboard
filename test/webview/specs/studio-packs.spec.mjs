import { createRequire } from 'node:module';

import { expect, test } from '@playwright/test';

import { authorizeDiagramFolder, installDiagramFolder, seedDiagramFolder } from '../../fixtures/diagram-folder-fixture.mjs';
import { writeDiagram } from '../../../src/webview/diagram-codec.mjs';
import { convertSvg } from '../../../scripts/diagram-svg-pack.mjs';
import { emptyDiagram } from './studio-panels-fixture.mjs';
import { openDiagrams, treeItem } from './studio-chrome-fixture.mjs';

const require = createRequire(import.meta.url);
const { shapePackFixture } = require('../../fixtures/diagram-fixtures.js');
const source = (id = 'sample', overrides) => JSON.stringify(shapePackFixture(id, overrides));
const manager = (page) => page.getByRole('dialog', { name: 'Shape packs' });
const button = (page) => page.getByRole('button', { name: 'Packs…', exact: true });
const palette = (page) => page.locator('#studioLibraryPanel');
const search = (page) => page.getByRole('searchbox', { name: 'Search shapes' });

async function shapes(page) {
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
    await expect(page.getByRole('button', { name: 'Add pack…' })).toBeFocused();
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
    await expect(page.locator('#studioScene [data-unknown-shape="network.box"] title')).toHaveText('Shape network.box is not available');
    expect(errors).toEqual([]);
  });

  test('the Azure import guide appears only while no Azure icon pack is installed', async ({ page }) => {
    const errors = await openDiagrams(page, { seed: [{ path: 'Quick.ledgerdraw', source: writeDiagram(emptyDiagram()) }] });
    await treeItem(page, 'Quick').click();
    await openManager(page);
    const guide = manager(page).getByRole('link', { name: 'Azure icon import guide' });
    await expect(guide).toBeVisible();
    await expect(guide).toHaveAttribute('href', 'https://github.com/LedgerBoardApp/ledgerboard/blob/main/docs/diagrams/packs/azure.md');
    await expect(guide).toHaveAttribute('target', '_blank');
    await expect(guide).toHaveAttribute('rel', 'noopener noreferrer');
    await expect(manager(page)).toContainText('No Azure icon pack is installed');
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
    await expect(guide).toHaveCount(0);
    await expect(manager(page).getByRole('button', { name: 'Add pack…' })).toBeFocused();
    await manager(page).locator('[data-pack="azure-networking"]').getByRole('checkbox').check();
    await expect(guide).toHaveCount(0);
    await manager(page).locator('[data-pack="azure-networking"]').getByRole('button', { name: 'Remove Pack azure-networking' }).click();
    await page.getByRole('dialog', { name: 'Remove shape pack?' }).getByRole('button', { name: 'Remove' }).click();
    await expect(guide).toBeVisible();
    await page.evaluate((text) => {
      window.ledgerboardHarness.seedDiagramPacks([{ name: 'azure.ledgerpack.json', source: text }]);
      window.ledgerboardHarness.signalDiagramTreeChange();
    }, source('azure'));
    await expect(manager(page).locator('[data-pack="azure"]')).toContainText('Installed');
    await expect(guide).toHaveCount(0);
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

  test('the AWS import guide appears only while no AWS icon pack is installed and stays independent of Azure', async ({ page }) => {
    const errors = await openDiagrams(page, { seed: [{ path: 'Quick.ledgerdraw', source: writeDiagram(emptyDiagram()) }] });
    await treeItem(page, 'Quick').click();
    await openManager(page);
    const guide = manager(page).getByRole('link', { name: 'AWS icon import guide' });
    const azure = manager(page).getByRole('link', { name: 'Azure icon import guide' });
    await expect(guide).toBeVisible();
    await expect(guide).toHaveAttribute('href', 'https://github.com/LedgerBoardApp/ledgerboard/blob/main/docs/diagrams/packs/aws.md');
    await expect(guide).toHaveAttribute('target', '_blank');
    await expect(guide).toHaveAttribute('rel', 'noopener noreferrer');
    await expect(manager(page)).toContainText('No AWS icon pack is installed');
    await expect(manager(page).locator('[data-pack="aws-groups"]')).toContainText('Built-in');
    await guide.focus();
    await expect(guide).toBeFocused();
    await page.evaluate((text) => {
      window.ledgerboardHarness.seedDiagramPacks([{ name: 'azure-networking.ledgerpack.json', source: text }]);
      window.ledgerboardHarness.signalDiagramTreeChange();
    }, source('azure-networking'));
    await expect(manager(page).locator('[data-pack="azure-networking"]')).toContainText('Installed');
    await expect(azure).toHaveCount(0);
    await expect(guide).toBeVisible();
    await expect(guide).toBeFocused();
    await page.evaluate((text) => {
      window.ledgerboardHarness.seedDiagramPacks([{ name: 'aws-networking.ledgerpack.json', source: text }]);
      window.ledgerboardHarness.signalDiagramTreeChange();
    }, source('aws-networking'));
    await expect(manager(page).locator('[data-pack="aws-networking"]')).toContainText('Installed');
    await expect(guide).toHaveCount(0);
    await expect(manager(page).getByRole('button', { name: 'Add pack…' })).toBeFocused();
    await manager(page).locator('[data-pack="aws-networking"]').getByRole('checkbox').check();
    await expect(guide).toHaveCount(0);
    await manager(page).locator('[data-pack="aws-networking"]').getByRole('button', { name: 'Remove Pack aws-networking' }).click();
    await page.getByRole('dialog', { name: 'Remove shape pack?' }).getByRole('button', { name: 'Remove' }).click();
    await expect(guide).toBeVisible();
    await page.evaluate((text) => {
      window.ledgerboardHarness.seedDiagramPacks([{ name: 'aws.ledgerpack.json', source: text }]);
      window.ledgerboardHarness.signalDiagramTreeChange();
    }, source('aws'));
    await expect(manager(page).locator('[data-pack="aws"]')).toContainText('Installed');
    await expect(guide).toHaveCount(0);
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
    const checkbox = manager(page).locator('[data-pack="sample"]').getByRole('checkbox', { name: 'Hide from palette' });
    await checkbox.focus();
    await page.keyboard.press('Space');
    await expect(checkbox).toBeChecked();
    await manager(page).getByRole('button', { name: 'Close' }).click();
    await expect(palette(page).locator('[data-section="pack:sample"]')).toHaveCount(0);
    await expect(page.locator('#studioScene [data-unknown-shape]')).toHaveCount(0);
    await search(page).fill('fixture');
    await expect(palette(page).locator('[data-section="results"]')).toContainText('No shapes match');
    await openManager(page);
    await expect(checkbox).toBeChecked();
    expect(errors).toEqual([]);
  });

  test('a generated icon keeps fixed colours and evenodd holes when its object is recoloured', async ({ page }) => {
    const artwork = convertSvg('<svg viewBox="0 0 24 24"><path fill="#123456" stroke="#abcdef" fill-rule="evenodd" d="M0 0h24v24H0z M4 4h16v16H4z"/></svg>',
      { id: 'hole', name: 'Hole', category: 'items' });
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
