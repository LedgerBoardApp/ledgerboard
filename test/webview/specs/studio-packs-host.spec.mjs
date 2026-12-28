import { createRequire } from 'node:module';

import { expect, test } from '@playwright/test';

import {
  authorizeDiagramFolder, diagramHost, injectDiagramFailures, installDiagramFolder, readDiagramFolder, seedDiagramFolder,
} from '../../fixtures/diagram-folder-fixture.mjs';

const require = createRequire(import.meta.url);
const { shapePackFixture } = require('../../fixtures/diagram-fixtures.js');
const source = (id = 'sample', overrides) => JSON.stringify(shapePackFixture(id, overrides));

async function open(page) {
  await installDiagramFolder(page);
  await page.goto('/?standalone');
  await authorizeDiagramFolder(page);
}

async function link(page, folder) {
  await page.evaluate((target) => {
    window.__diagramPackLinkAccess = 0;
    const values = window.FileSystemDirectoryHandle.prototype.values;
    window.FileSystemDirectoryHandle.prototype.values = function linkedValues(...args) {
      const directory = this;
      return (async function* entries() {
        if (directory.name === target) {
          yield {
            name: target === 'diagrams' ? 'packs' : 'linked.ledgerpack.json', kind: 'link',
            getFile() { window.__diagramPackLinkAccess++; throw new Error('A link was followed'); },
            getDirectoryHandle() { window.__diagramPackLinkAccess++; throw new Error('A link was followed'); },
          };
        }
        for await (const entry of values.apply(directory, args)) {
          if (directory.name === 'diagrams' && target === 'diagrams' && entry.name === 'packs') continue;
          yield entry;
        }
      })();
    };
  }, folder);
}

test.describe('shape pack folder-handle host', () => {
  test('lists, reads, writes and deletes pack files while keeping ordinary packs folders usable', async ({ page }) => {
    await open(page);
    expect(await diagramHost(page, { type: 'diagramPackList' })).toEqual({ ok: true, entries: [], count: 0, total: 0, truncated: false, rootAvailable: true });
    expect(await readDiagramFolder(page)).toBeNull();
    await seedDiagramFolder(page, [
      { path: 'packs/Existing.ledgerdraw', source: 'old' },
      { path: 'Team/packs/Nested.ledgerdraw', source: 'nested' },
    ]);
    const text = source();
    expect(await diagramHost(page, { type: 'diagramPackWrite', name: 'sample.ledgerpack.json', source: text }))
      .toEqual({ ok: true, file: { name: 'sample.ledgerpack.json' } });
    expect(await diagramHost(page, { type: 'diagramPackRead', name: 'SAMPLE.LEDGERPACK.JSON' }))
      .toEqual({ ok: true, file: { name: 'sample.ledgerpack.json', source: text } });
    const listing = await diagramHost(page, { type: 'diagramPackList' });
    expect(listing.entries).toEqual([{ name: 'sample.ledgerpack.json', size: new TextEncoder().encode(text).length }]);
    expect((await diagramHost(page, { type: 'diagramTree' })).entries.map(({ path }) => path)).toEqual([
      'packs', 'packs/Existing.ledgerdraw', 'Team', 'Team/packs', 'Team/packs/Nested.ledgerdraw',
    ]);
    expect(await diagramHost(page, { type: 'diagramPackWrite', name: 'sample.ledgerpack.json', source: text }))
      .toMatchObject({ ok: false, code: 'exists' });
    expect(await diagramHost(page, { type: 'diagramPackWrite', name: 'alias.ledgerpack.json', source: text }))
      .toMatchObject({ ok: false, code: 'exists', message: /already registered/ });
    expect(await diagramHost(page, { type: 'diagramPackWrite', name: 'basic.ledgerpack.json', source: source('basic') }))
      .toMatchObject({ ok: false, code: 'exists', message: /built.in/ });
    expect(await diagramHost(page, { type: 'diagramPackWrite', name: 'invalid.ledgerpack.json', source: '{' }))
      .toMatchObject({ ok: false, code: 'invalid', message: /valid JSON/ });
    for (const name of ['../escape.ledgerpack.json', 'packs/sample.ledgerpack.json', 'sample\\evil.ledgerpack.json', 'sample.json']) {
      expect(await diagramHost(page, { type: 'diagramPackRead', name })).toMatchObject({ ok: false, code: 'invalid' });
      expect(await diagramHost(page, { type: 'diagramPackDelete', name })).toMatchObject({ ok: false, code: 'invalid' });
    }
    expect(await diagramHost(page, { type: 'diagramRename', path: 'packs', name: 'Renamed' }))
      .toMatchObject({ ok: false, code: 'unmanaged', message: /shape packs/ });
    expect(await diagramHost(page, { type: 'diagramMove', path: 'packs', folder: 'Team' }))
      .toMatchObject({ ok: false, code: 'unmanaged', message: /shape packs/ });
    expect(await diagramHost(page, { type: 'diagramDelete', path: 'packs' }))
      .toMatchObject({ ok: false, code: 'unmanaged', message: /shape packs/ });
    expect(await diagramHost(page, { type: 'diagramPackDelete', name: 'sample.ledgerpack.json' })).toEqual({ ok: true });
    expect(await diagramHost(page, { type: 'diagramPackRead', name: 'sample.ledgerpack.json' })).toMatchObject({ ok: false, code: 'stale' });
    expect(await readDiagramFolder(page)).toEqual([['Team', null], ['Team/packs', null], ['Team/packs/Nested.ledgerdraw', 'nested'], ['packs', null], ['packs/Existing.ledgerdraw', 'old']]);
  });

  test('refuses linked folders and pack files without following them', async ({ page }) => {
    await open(page);
    await seedDiagramFolder(page, [{ path: 'packs/ordinary.ledgerdraw', source: 'ordinary' }]);
    await link(page, 'packs');
    expect(await diagramHost(page, { type: 'diagramPackList' })).toMatchObject({
      ok: true, entries: [{ name: 'linked.ledgerpack.json', error: /link/ }],
    });
    expect(await diagramHost(page, { type: 'diagramPackRead', name: 'linked.ledgerpack.json' })).toMatchObject({ ok: false, code: 'invalid', message: /link/ });
    expect(await diagramHost(page, { type: 'diagramPackDelete', name: 'linked.ledgerpack.json' })).toMatchObject({ ok: false, code: 'invalid', message: /link/ });
    expect(await page.evaluate(() => window.__diagramPackLinkAccess)).toBe(0);
    await page.reload();
    await authorizeDiagramFolder(page);
    await link(page, 'diagrams');
    expect(await diagramHost(page, { type: 'diagramPackList' })).toMatchObject({ ok: false, code: 'invalid', message: /link/ });
    expect(await page.evaluate(() => window.__diagramPackLinkAccess)).toBe(0);
  });

  test('enforces count and total caps and cleans up failed writes', async ({ page }) => {
    await open(page);
    await injectDiagramFailures(page, { writes: ['failed.ledgerpack.json'] });
    expect(await diagramHost(page, { type: 'diagramPackWrite', name: 'failed.ledgerpack.json', source: source('failed') }))
      .toMatchObject({ ok: false, code: 'error', message: /write failure/ });
    expect((await diagramHost(page, { type: 'diagramPackList' })).entries).toEqual([]);
    await injectDiagramFailures(page);
    await page.evaluate(async () => {
      const root = await (await navigator.storage.getDirectory()).getDirectoryHandle('workspace');
      const folder = await (await root.getDirectoryHandle('diagrams')).getDirectoryHandle('packs');
      for (let index = 0; index < 2048; index++) {
        const handle = await folder.getFileHandle(`pack${index}.ledgerpack.json`, { create: true });
        const writable = await handle.createWritable();
        await writable.write('{}');
        await writable.close();
      }
    });
    expect(await diagramHost(page, { type: 'diagramPackWrite', name: 'overflow.ledgerpack.json', source: source('overflow') }))
      .toMatchObject({ ok: false, code: 'invalid', message: /at most 2048/ });
    expect((await diagramHost(page, { type: 'diagramPackList' })).entries).toHaveLength(2048);
    await page.evaluate(async () => {
      const root = await (await navigator.storage.getDirectory()).getDirectoryHandle('workspace');
      const folder = await (await root.getDirectoryHandle('diagrams')).getDirectoryHandle('packs');
      for await (const handle of folder.values()) await folder.removeEntry(handle.name);
      for (let index = 0; index < 16; index++) {
        const handle = await folder.getFileHandle(`size${index}.ledgerpack.json`, { create: true });
        const writable = await handle.createWritable();
        await writable.write(new Uint8Array(4 * 1024 * 1024));
        await writable.close();
      }
    });
    expect(await diagramHost(page, { type: 'diagramPackWrite', name: 'extra.ledgerpack.json', source: source('extra') }))
      .toMatchObject({ ok: false, code: 'invalid', message: /64 MiB/ });
    expect((await diagramHost(page, { type: 'diagramPackList' })).total).toBe(64 * 1024 * 1024);
  });
});
