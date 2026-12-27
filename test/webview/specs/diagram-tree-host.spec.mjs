import { createRequire } from 'node:module';

import { expect, test } from '@playwright/test';

import {
  authorizeDiagramFolder,
  diagramHost,
  injectDiagramFailures,
  installDiagramFolder,
  nativeMoveCount,
  readDiagramFolder,
  seedDiagramFolder,
  setDiagramFolderPermission,
} from '../../fixtures/diagram-folder-fixture.mjs';

const require = createRequire(import.meta.url);
const { DIAGRAM_NAME_RULES } = require('../../fixtures/diagram-name-rules.js');

// The diagrams folder tree protocol, driven against the web app host over real
// File System Access handles and against the harness fake host that board UI
// specs use, so the fake cannot drift from the host it stands in for.
const HOSTS = {
  web: {
    async open(page, options) {
      await installDiagramFolder(page, options);
      await page.goto('/?standalone');
      await authorizeDiagramFolder(page);
    },
    seed: seedDiagramFolder,
    snapshot: readDiagramFolder,
  },
  fake: {
    async open(page) {
      await page.goto('/');
    },
    seed: (page, entries) => page.evaluate((list) => window.ledgerboardHarness.seedDiagramTree(list), entries),
    snapshot: (page) => page.evaluate(() => window.ledgerboardHarness.diagramTree()
      .map((entry) => [entry.path, entry.type === 'folder' ? null : entry.source ?? null])
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))),
  },
};

const TREE_CONTRACTS = [
  ['web app host with FileSystemHandle.move()', HOSTS.web, { move: true }],
  ['web app host without FileSystemHandle.move()', HOSTS.web, { move: false }],
  ['harness fake host', HOSTS.fake, {}],
];

function fileIds(tree) {
  return Object.fromEntries(tree.entries.filter((entry) => entry.type === 'file').map((entry) => [entry.path, entry.fileId]));
}

function shape(tree) {
  return tree.entries.map(({ path, type }) => `${type} ${path}`);
}

function save(page, fileId, expectedSource, source) {
  return diagramHost(page, { type: 'diagramSave', fileId, expectedSource, source });
}

for (const [label, host, options] of TREE_CONTRACTS) {
  test.describe(`diagram tree protocol on the ${label}`, () => {
    test('creates nested diagrams, numbers taken names and never overwrites', async ({ page }) => {
      await host.open(page, options);
      await host.seed(page, [{ path: 'Archive' }]);

      const first = await diagramHost(page, { type: 'diagramCreate', path: 'Plans/Q3/Roadmap.ledgerdraw', source: 'v1' });
      expect(first).toMatchObject({ ok: true, file: { name: 'Roadmap.ledgerdraw', path: 'Plans/Q3/Roadmap.ledgerdraw', source: 'v1' } });
      expect(first.file.fileId).toEqual(expect.any(String));
      expect(await diagramHost(page, { type: 'diagramCreate', path: 'Plans/Q3/Roadmap.ledgerdraw', source: 'v2' }))
        .toMatchObject({ ok: false, code: 'exists' });
      expect(await diagramHost(page, { type: 'diagramCreate', path: 'Plans/Q3/Roadmap.ledgerdraw', source: 'v3', unique: true }))
        .toMatchObject({ ok: true, file: { name: 'Roadmap 2.ledgerdraw', path: 'Plans/Q3/Roadmap 2.ledgerdraw' } });
      expect(await diagramHost(page, { type: 'diagramCreate', path: 'plans/q3/roadmap.ledgerdraw', source: 'v4', unique: true }))
        .toMatchObject({ ok: true, file: { name: 'roadmap 3.ledgerdraw', path: 'Plans/Q3/roadmap 3.ledgerdraw' } });
      expect(await diagramHost(page, { type: 'diagramCreate', path: 'Legacy.ledger.json', source: 'old', unique: true }))
        .toMatchObject({ ok: true, file: { path: 'Legacy.ledger.json' } });

      expect(await diagramHost(page, { type: 'diagramNewFolder', path: 'Plans/Drafts' })).toEqual({ ok: true, path: 'Plans/Drafts' });
      expect(await diagramHost(page, { type: 'diagramNewFolder', path: 'plans/drafts' })).toEqual({ ok: true, path: 'Plans/Drafts' });
      expect(await diagramHost(page, { type: 'diagramNewFolder', path: 'Plans/Q3/Roadmap.ledgerdraw' }))
        .toMatchObject({ ok: false, code: 'exists' });
      expect(await diagramHost(page, { type: 'diagramCreate', path: 'Plans/Q3/Roadmap.ledgerdraw/Inner.ledgerdraw', source: 'x' }))
        .toMatchObject({ ok: false, code: 'exists' });

      const tree = await diagramHost(page, { type: 'diagramTree' });
      expect(tree).toMatchObject({ ok: true, truncated: false, rootAvailable: true });
      expect(shape(tree)).toEqual([
        'folder Archive',
        'folder Plans',
        'folder Plans/Drafts',
        'folder Plans/Q3',
        'file Plans/Q3/Roadmap 2.ledgerdraw',
        'file Plans/Q3/roadmap 3.ledgerdraw',
        'file Plans/Q3/Roadmap.ledgerdraw',
        'file Legacy.ledger.json',
      ]);
      expect(fileIds(tree)['Plans/Q3/Roadmap.ledgerdraw']).toBe(first.file.fileId);
      expect(await host.snapshot(page)).toEqual([
        ['Archive', null],
        ['Legacy.ledger.json', 'old'],
        ['Plans', null],
        ['Plans/Drafts', null],
        ['Plans/Q3', null],
        ['Plans/Q3/Roadmap 2.ledgerdraw', 'v3'],
        ['Plans/Q3/Roadmap.ledgerdraw', 'v1'],
        ['Plans/Q3/roadmap 3.ledgerdraw', 'v4'],
      ]);
    });

    test('renames and moves an open diagram and its folders without breaking any fileId', async ({ page }) => {
      await host.open(page, options);
      await host.seed(page, [
        { path: 'Team/Flow.ledgerdraw', source: 'v1' },
        { path: 'Team/Notes/Idea.ledgerdraw', source: 'idea' },
        { path: 'Other.ledgerdraw', source: 'other' },
        { path: 'Archive' },
      ]);
      const ids = fileIds(await diagramHost(page, { type: 'diagramTree' }));
      const flow = ids['Team/Flow.ledgerdraw'];
      const idea = ids['Team/Notes/Idea.ledgerdraw'];
      expect(await diagramHost(page, { type: 'diagramRead', fileId: flow })).toMatchObject({ ok: true, file: { source: 'v1' } });

      expect(await diagramHost(page, { type: 'diagramRename', path: 'Team/Flow.ledgerdraw', name: 'Checkout' }))
        .toEqual({ ok: true, path: 'Team/Checkout.ledgerdraw', fileId: flow });
      expect(await save(page, flow, 'v1', 'v2')).toMatchObject({ ok: true, file: { fileId: flow, name: 'Checkout.ledgerdraw' } });

      expect(await diagramHost(page, { type: 'diagramRename', path: 'Team', name: 'Product' })).toEqual({ ok: true, path: 'Product' });
      expect(await save(page, flow, 'v2', 'v3')).toMatchObject({ ok: true });
      expect(await save(page, idea, 'idea', 'idea 2')).toMatchObject({ ok: true });

      expect(await diagramHost(page, { type: 'diagramMove', path: 'Product', folder: 'Archive' }))
        .toEqual({ ok: true, path: 'Archive/Product' });
      expect(await save(page, flow, 'v3', 'v4')).toMatchObject({ ok: true });
      expect(await diagramHost(page, { type: 'diagramRead', fileId: idea })).toMatchObject({ ok: true, file: { source: 'idea 2' } });

      expect(await diagramHost(page, { type: 'diagramMove', path: 'Archive/Product/Checkout.ledgerdraw', folder: '' }))
        .toEqual({ ok: true, path: 'Checkout.ledgerdraw', fileId: flow });
      expect(await diagramHost(page, { type: 'diagramMove', path: 'Checkout.ledgerdraw', folder: '' }))
        .toEqual({ ok: true, path: 'Checkout.ledgerdraw', fileId: flow });
      expect(await save(page, flow, 'v4', 'v5')).toMatchObject({ ok: true });

      expect(await diagramHost(page, { type: 'diagramRename', path: 'Checkout.ledgerdraw', name: 'other.ledgerdraw' }))
        .toMatchObject({ ok: false, code: 'exists' });
      expect(await diagramHost(page, { type: 'diagramMove', path: 'Other.ledgerdraw', folder: 'Archive/Product/Notes' }))
        .toMatchObject({ ok: true, path: 'Archive/Product/Notes/Other.ledgerdraw' });
      expect(await diagramHost(page, { type: 'diagramMove', path: 'Archive', folder: 'Archive/Product' }))
        .toMatchObject({ ok: false, code: 'invalid' });
      expect(await diagramHost(page, { type: 'diagramMove', path: 'Archive/Product', folder: 'Checkout.ledgerdraw' }))
        .toMatchObject({ ok: false, code: 'invalid' });
      expect(await diagramHost(page, { type: 'diagramRename', path: 'Checkout.ledgerdraw', name: 'Checkout.ledger.json' }))
        .toMatchObject({ ok: false, code: 'invalid' });

      expect(await host.snapshot(page)).toEqual([
        ['Archive', null],
        ['Archive/Product', null],
        ['Archive/Product/Notes', null],
        ['Archive/Product/Notes/Idea.ledgerdraw', 'idea 2'],
        ['Archive/Product/Notes/Other.ledgerdraw', 'other'],
        ['Checkout.ledgerdraw', 'v5'],
      ]);
      const tree = await diagramHost(page, { type: 'diagramTree' });
      expect(fileIds(tree)).toMatchObject({ 'Checkout.ledgerdraw': flow, 'Archive/Product/Notes/Idea.ledgerdraw': idea });
      if (host === HOSTS.web) expect(await nativeMoveCount(page) > 0).toBe(options.move);
    });

    test('deletes diagrams and folders and reports their open files as moved or deleted', async ({ page }) => {
      await host.open(page, options);
      await host.seed(page, [
        { path: 'Old/One.ledgerdraw', source: 'one' },
        { path: 'Two.ledgerdraw', source: 'two' },
      ]);
      const ids = fileIds(await diagramHost(page, { type: 'diagramTree' }));

      expect(await diagramHost(page, { type: 'diagramDelete', path: 'Two.ledgerdraw' })).toEqual({ ok: true });
      expect(await save(page, ids['Two.ledgerdraw'], 'two', 'changed')).toEqual({
        ok: false,
        code: 'stale',
        message: 'Two.ledgerdraw was moved or deleted. Use Save as to keep your diagram.',
      });
      expect(await diagramHost(page, { type: 'diagramDelete', path: 'old' })).toEqual({ ok: true });
      expect(await diagramHost(page, { type: 'diagramRead', fileId: ids['Old/One.ledgerdraw'] }))
        .toMatchObject({ ok: false, code: 'stale' });
      expect(await diagramHost(page, { type: 'diagramDelete', path: 'Old' })).toMatchObject({ ok: false, code: 'stale' });

      const recreated = await diagramHost(page, { type: 'diagramCreate', path: 'Two.ledgerdraw', source: 'new' });
      expect(recreated.file.fileId).not.toBe(ids['Two.ledgerdraw']);
      expect(await save(page, ids['Two.ledgerdraw'], 'new', 'lost')).toMatchObject({ ok: false, code: 'stale' });
      expect(await host.snapshot(page)).toEqual([['Two.ledgerdraw', 'new']]);
    });

    test('never deletes a folder that holds anything LedgerBoard does not manage', async ({ page }) => {
      await host.open(page, options);
      await host.seed(page, [
        { path: 'Notes/Important.txt', source: 'keep me', unmanaged: true },
        { path: 'Mixed/Flow.ledgerdraw', source: 'flow' },
        { path: 'Mixed/Notes.txt', source: 'notes', unmanaged: true },
        { path: 'Nested/Plans/Plan.ledgerdraw', source: 'plan' },
        { path: 'Nested/Plans/photo.png', source: 'png', unmanaged: true },
        { path: 'Nested/Plans/scan.pdf', source: 'pdf', unmanaged: true },
        { path: 'Hidden/.cache', unmanaged: true },
        { path: 'Hidden/.cache/blob.ledgerdraw', source: 'blob', unmanaged: true },
        { path: 'Empty' },
        { path: 'Diagrams only/Inner/Kept.ledgerdraw', source: 'kept' },
      ]);
      const ids = fileIds(await diagramHost(page, { type: 'diagramTree' }));
      const before = await host.snapshot(page);
      const refusal = (path, contents, pronoun) => ({
        ok: false,
        code: 'unmanaged',
        message: `${path} also contains ${contents} that LedgerBoard does not manage, so nothing was deleted. `
          + `Remove ${pronoun} in your file manager first.`,
      });

      expect(await diagramHost(page, { type: 'diagramDelete', path: 'Notes' })).toEqual(refusal('Notes', '1 file', 'it'));
      expect(await diagramHost(page, { type: 'diagramDelete', path: 'mixed' })).toEqual(refusal('Mixed', '1 file', 'it'));
      expect(await diagramHost(page, { type: 'diagramDelete', path: 'Nested' })).toEqual(refusal('Nested', '2 files', 'them'));
      expect(await diagramHost(page, { type: 'diagramDelete', path: 'Hidden' })).toEqual(refusal('Hidden', '1 item', 'it'));
      expect(await host.snapshot(page)).toEqual(before);
      expect(await save(page, ids['Mixed/Flow.ledgerdraw'], 'flow', 'flow 2')).toMatchObject({ ok: true });

      expect(await diagramHost(page, { type: 'diagramDelete', path: 'Empty' })).toEqual({ ok: true });
      expect(await diagramHost(page, { type: 'diagramDelete', path: 'Diagrams only' })).toEqual({ ok: true });
      expect(await diagramHost(page, { type: 'diagramRead', fileId: ids['Diagrams only/Inner/Kept.ledgerdraw'] }))
        .toMatchObject({ ok: false, code: 'stale' });
      expect(await host.snapshot(page)).toEqual(before
        .filter(([path]) => !path.startsWith('Empty') && !path.startsWith('Diagrams only'))
        .map(([path, source]) => [path, path === 'Mixed/Flow.ledgerdraw' ? 'flow 2' : source]));
    });

    test('rejects every name and path that the shared rules refuse', async ({ page }) => {
      await host.open(page, options);
      await host.seed(page, [{ path: 'Folder' }]);

      for (const rule of DIAGRAM_NAME_RULES) {
        const renamed = await diagramHost(page, { type: 'diagramRename', path: 'Folder', name: rule.name });
        expect(renamed.ok, `rename a folder to ${JSON.stringify(rule.name)}`).toBe(rule.folder);
        if (renamed.ok) {
          expect(await diagramHost(page, { type: 'diagramRename', path: renamed.path, name: 'Folder' })).toMatchObject({ ok: true });
        } else {
          expect(renamed.code).toBe('invalid');
        }
        if (rule.name.includes('/')) continue;
        const created = await diagramHost(page, { type: 'diagramCreate', path: rule.name, source: 'rule' });
        expect(created.ok, `create ${JSON.stringify(rule.name)}`).toBe(rule.diagram);
        if (!created.ok) expect(created.code).toBe('invalid');
      }
      const valid = DIAGRAM_NAME_RULES.filter((rule) => rule.diagram).map((rule) => [rule.name, 'rule']);
      for (const path of ['../escape.ledgerdraw', '/absolute.ledgerdraw', 'a//b.ledgerdraw', 'a/./b.ledgerdraw',
        'Folder\\inner.ledgerdraw', '1/2/3/4/5/6/7.ledgerdraw', 'Folder/notes.txt']) {
        expect(await diagramHost(page, { type: 'diagramCreate', path, source: 'x' }), path)
          .toMatchObject({ ok: false, code: 'invalid' });
      }
      expect(await diagramHost(page, { type: 'diagramCreate', path: 42, source: 'x' })).toMatchObject({ ok: false, code: 'invalid' });
      expect(await diagramHost(page, { type: 'diagramNewFolder', path: 'Folder/../..' })).toMatchObject({ ok: false, code: 'invalid' });
      expect(await diagramHost(page, { type: 'diagramMove', path: 'Folder', folder: '..' })).toMatchObject({ ok: false, code: 'invalid' });
      expect(await host.snapshot(page)).toEqual([['Folder', null], ...valid]
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)));
    });
  });
}

test.describe('diagram tree protocol on the web app host', () => {
  test('reports the root as unavailable until a folder is authorized and after access is revoked', async ({ page }) => {
    await installDiagramFolder(page);
    await page.goto('/?standalone');
    expect(await diagramHost(page, { type: 'diagramTree' }))
      .toEqual({ ok: true, entries: [], truncated: false, rootAvailable: false, rootLabel: '' });
    expect(await diagramHost(page, { type: 'diagramCreate', path: 'First.ledgerdraw', source: 'one' }))
      .toMatchObject({ ok: false, code: 'permission' });

    await authorizeDiagramFolder(page);
    expect(await diagramHost(page, { type: 'diagramTree' }))
      .toEqual({ ok: true, entries: [], truncated: false, rootAvailable: true, rootLabel: 'workspace/diagrams' });
    expect(await readDiagramFolder(page)).toBeNull();
    expect(await diagramHost(page, { type: 'diagramCreate', path: 'First.ledgerdraw', source: 'one' })).toMatchObject({ ok: true });

    await setDiagramFolderPermission(page, 'prompt');
    expect(await diagramHost(page, { type: 'diagramTree' }))
      .toEqual({ ok: true, entries: [], truncated: false, rootAvailable: false, rootLabel: 'workspace/diagrams' });
    for (const request of [
      { type: 'diagramCreate', path: 'Second.ledgerdraw', source: 'two' },
      { type: 'diagramNewFolder', path: 'Folder' },
      { type: 'diagramRename', path: 'First.ledgerdraw', name: 'Renamed' },
      { type: 'diagramMove', path: 'First.ledgerdraw', folder: '' },
      { type: 'diagramDelete', path: 'First.ledgerdraw' },
    ]) {
      expect(await diagramHost(page, request), request.type).toMatchObject({ ok: false, code: 'permission' });
    }
    expect(await readDiagramFolder(page)).toEqual([['First.ledgerdraw', 'one']]);
  });

  test('lists new and legacy diagrams in natural order with metadata and ignores other files', async ({ page }) => {
    await installDiagramFolder(page);
    await page.goto('/?standalone');
    await seedDiagramFolder(page, [
      { path: 'Zeta' },
      { path: 'alpha/Step 10.ledgerdraw', source: 'ten' },
      { path: 'alpha/Step 2.ledgerdraw', source: 'two' },
      { path: 'legacy.ledger.json', source: 'legacy' },
      { path: 'Readme.LEDGERDRAW', source: 'upper' },
      { path: 'notes.txt', source: 'ignored' },
      { path: '.hidden.ledgerdraw', source: 'ignored' },
      { path: '.git/config.ledgerdraw', source: 'ignored' },
    ]);
    await authorizeDiagramFolder(page);

    const tree = await diagramHost(page, { type: 'diagramTree' });
    expect(tree).toMatchObject({ ok: true, truncated: false, rootAvailable: true, rootLabel: 'workspace/diagrams' });
    expect(tree.entries.map(({ fileId: _fileId, modified: _modified, ...entry }) => entry)).toEqual([
      { path: 'alpha', type: 'folder', name: 'alpha' },
      { path: 'alpha/Step 2.ledgerdraw', type: 'file', name: 'Step 2.ledgerdraw', size: 3 },
      { path: 'alpha/Step 10.ledgerdraw', type: 'file', name: 'Step 10.ledgerdraw', size: 3 },
      { path: 'Zeta', type: 'folder', name: 'Zeta' },
      { path: 'legacy.ledger.json', type: 'file', name: 'legacy.ledger.json', size: 6 },
      { path: 'Readme.LEDGERDRAW', type: 'file', name: 'Readme.LEDGERDRAW', size: 5 },
    ]);
    for (const entry of tree.entries.filter((item) => item.type === 'file')) {
      expect(entry.modified).toBeGreaterThan(0);
    }
    const ids = fileIds(tree);
    expect(new Set(Object.values(ids)).size).toBe(4);
    expect(await diagramHost(page, { type: 'diagramRead', fileId: ids['alpha/Step 10.ledgerdraw'] }))
      .toEqual({ ok: true, file: { fileId: ids['alpha/Step 10.ledgerdraw'], name: 'Step 10.ledgerdraw', source: 'ten' } });
    expect(fileIds(await diagramHost(page, { type: 'diagramTree' }))).toEqual(ids);
  });

  test('caps deep and very large trees and reports the listing as truncated', async ({ page }) => {
    await installDiagramFolder(page);
    await page.goto('/?standalone');
    await seedDiagramFolder(page, [
      { path: 'l1/l2/l3/l4/l5/l6.ledgerdraw', source: 'six levels' },
      { path: 'l1/l2/l3/l4/l5/l6/l7.ledgerdraw', source: 'seven levels' },
      { path: 'm1/m2/m3/m4.ledgerdraw', source: 'four levels' },
    ]);
    await authorizeDiagramFolder(page);

    const deep = await diagramHost(page, { type: 'diagramTree' });
    expect(deep.truncated).toBe(true);
    expect(deep.entries.map((entry) => entry.path)).toContain('l1/l2/l3/l4/l5/l6.ledgerdraw');
    expect(deep.entries.map((entry) => entry.path)).toContain('l1/l2/l3/l4/l5/l6');
    expect(deep.entries.map((entry) => entry.path)).not.toContain('l1/l2/l3/l4/l5/l6/l7.ledgerdraw');
    expect(await diagramHost(page, { type: 'diagramCreate', path: 'l1/l2/l3/l4/l5/l6/x.ledgerdraw', source: 'x' }))
      .toMatchObject({ ok: false, code: 'invalid' });
    expect(await diagramHost(page, { type: 'diagramMove', path: 'm1', folder: 'l1/l2/l3' }))
      .toMatchObject({ ok: false, code: 'invalid' });
    expect(await diagramHost(page, { type: 'diagramMove', path: 'm1', folder: 'l1/l2' }))
      .toEqual({ ok: true, path: 'l1/l2/m1' });
    const deepBefore = await readDiagramFolder(page);
    expect(await diagramHost(page, { type: 'diagramDelete', path: 'l1' })).toEqual({
      ok: false,
      code: 'unmanaged',
      message: 'l1 holds more than LedgerBoard can check (over 5,000 items, or items nested more than 6 levels deep), '
        + 'so nothing was deleted. Delete it in your file manager instead.',
    });
    expect(await readDiagramFolder(page)).toEqual(deepBefore);

    await seedDiagramFolder(page, Array.from({ length: 5001 }, (_, index) => ({
      path: `bulk/${String(index).padStart(4, '0')}.ledgerdraw`,
      source: '',
    })));
    const large = await diagramHost(page, { type: 'diagramTree' });
    expect(large.truncated).toBe(true);
    expect(large.entries).toHaveLength(5000);
    expect(await diagramHost(page, { type: 'diagramDelete', path: 'bulk' }))
      .toMatchObject({ ok: false, code: 'unmanaged', message: expect.stringContaining('bulk holds more than LedgerBoard can check') });
    expect((await readDiagramFolder(page, { sources: false })).filter(([path]) => path.startsWith('bulk/'))).toHaveLength(5001);
  });

  test('deletes nothing it has not just checked when a folder changes during a delete', async ({ page }) => {
    await installDiagramFolder(page);
    await page.goto('/?standalone');
    await seedDiagramFolder(page, [
      { path: 'Shared/Flow.ledgerdraw', source: 'flow' },
      { path: 'Shared/Sub/Deep.ledgerdraw', source: 'deep' },
    ]);
    await authorizeDiagramFolder(page);
    const before = await readDiagramFolder(page);

    await injectDiagramFailures(page, { appear: [{ folder: 'Shared', before: 'listing', at: 2, name: 'Late.ledgerdraw' }] });
    expect(await diagramHost(page, { type: 'diagramDelete', path: 'Shared' })).toEqual({
      ok: false,
      code: 'stale',
      message: 'Shared changed while it was being deleted, so nothing was deleted. Refresh the list and try again.',
    });
    expect(await readDiagramFolder(page)).toEqual([...before, ['Shared/Late.ledgerdraw', '']]
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)));

    await injectDiagramFailures(page, { appear: [{ folder: 'Shared', before: 'removal', at: 1, name: 'Report.txt' }] });
    const partial = await diagramHost(page, { type: 'diagramDelete', path: 'Shared' });
    expect(partial).toMatchObject({ ok: false, code: 'error' });
    expect(partial.message).toMatch(/^Only part of Shared was deleted because Shared could not be removed\. Refresh the list/);
    expect(await readDiagramFolder(page)).toEqual([['Shared', null], ['Shared/Report.txt', '']]);

    await injectDiagramFailures(page, { removals: ['Deep.ledgerdraw'] });
    await seedDiagramFolder(page, [{ path: 'Again/Sub/Deep.ledgerdraw', source: 'deep' }, { path: 'Again/Top.ledgerdraw', source: 'top' }]);
    const blocked = await diagramHost(page, { type: 'diagramDelete', path: 'Again' });
    expect(blocked).toMatchObject({ ok: false, code: 'error' });
    expect(blocked.message).toMatch(/^Again could not be deleted, so nothing was removed\./);
    expect((await readDiagramFolder(page)).filter(([path]) => path.startsWith('Again'))).toEqual([
      ['Again', null],
      ['Again/Sub', null],
      ['Again/Sub/Deep.ledgerdraw', 'deep'],
      ['Again/Top.ledgerdraw', 'top'],
    ]);
  });

  test('keeps the original when a browser without move() cannot finish a copy', async ({ page }) => {
    await installDiagramFolder(page, { move: false });
    await page.goto('/?standalone');
    await seedDiagramFolder(page, [
      { path: 'Source/Flow.ledgerdraw', source: 'flow' },
      { path: 'Source/Sub/Deep.ledgerdraw', source: 'deep' },
      { path: 'Source/Sub/attachment.png', source: 'bytes' },
      { path: 'Target' },
    ]);
    await authorizeDiagramFolder(page);
    const flow = fileIds(await diagramHost(page, { type: 'diagramTree' }))['Source/Flow.ledgerdraw'];
    const before = await readDiagramFolder(page);

    await injectDiagramFailures(page, { writes: ['Deep.ledgerdraw'] });
    const copyFailure = await diagramHost(page, { type: 'diagramMove', path: 'Source', folder: 'Target' });
    expect(copyFailure).toMatchObject({ ok: false, code: 'error' });
    expect(copyFailure.message).toContain('so nothing was moved');
    expect(await readDiagramFolder(page)).toEqual(before);
    expect(await save(page, flow, 'flow', 'flow 2')).toMatchObject({ ok: true });

    // The original is removed deepest entry first, so failing the first removal must keep all of it.
    await injectDiagramFailures(page, { removals: ['attachment.png'] });
    const removalFailure = await diagramHost(page, { type: 'diagramMove', path: 'Source', folder: 'Target' });
    expect(removalFailure).toMatchObject({ ok: false, code: 'error' });
    expect(removalFailure.message).toContain('Both are kept');
    const after = await readDiagramFolder(page);
    expect(after).toEqual(expect.arrayContaining([
      ['Source/Flow.ledgerdraw', 'flow 2'],
      ['Source/Sub/Deep.ledgerdraw', 'deep'],
      ['Source/Sub/attachment.png', 'bytes'],
      ['Target/Source/Flow.ledgerdraw', 'flow 2'],
      ['Target/Source/Sub/Deep.ledgerdraw', 'deep'],
      ['Target/Source/Sub/attachment.png', 'bytes'],
    ]));

    await injectDiagramFailures(page);
    expect(await diagramHost(page, { type: 'diagramRename', path: 'Source/Flow.ledgerdraw', name: 'flow' }))
      .toMatchObject({ ok: false, code: 'unsupported' });
    expect(await readDiagramFolder(page)).toEqual(after);
  });

  test('removes the original of a copied folder only as it was copied and never more', async ({ page }) => {
    await installDiagramFolder(page, { move: false });
    await page.goto('/?standalone');
    await seedDiagramFolder(page, [
      { path: 'Source/Flow.ledgerdraw', source: 'flow' },
      { path: 'Source/Sub/Deep.ledgerdraw', source: 'deep' },
      { path: 'Source/Sub/attachment.png', source: 'bytes' },
    ]);
    await authorizeDiagramFolder(page);
    const flow = fileIds(await diagramHost(page, { type: 'diagramTree' }))['Source/Flow.ledgerdraw'];
    const original = await readDiagramFolder(page);
    const copyOf = (folder) => original.map(([path, source]) => [path.replace(/^Source/, folder), source]);
    const sorted = (entries) => entries.sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));

    await injectDiagramFailures(page, { appear: [{ folder: 'Source', before: 'listing', at: 2, name: 'Late.txt' }] });
    const changed = await diagramHost(page, { type: 'diagramRename', path: 'Source', name: 'Changed' });
    expect(changed).toMatchObject({ ok: false, code: 'error' });
    expect(changed.message).toBe('Source was copied to Changed, but the original could not be removed. '
      + 'Both are kept; delete the one you do not need. Source changed while it was being copied.');
    expect(await readDiagramFolder(page)).toEqual(sorted([...original, ['Source/Late.txt', ''], ...copyOf('Changed')]));

    await injectDiagramFailures(page, { removals: ['Source'] });
    const partial = await diagramHost(page, { type: 'diagramRename', path: 'Source', name: 'Moved' });
    expect(partial).toMatchObject({ ok: false, code: 'error' });
    expect(partial.message).toMatch(/^Source was copied to Moved, but only part of the original could be removed\. Everything is in Moved; delete what is left of Source\./);
    expect(await readDiagramFolder(page)).toEqual(
      sorted([['Source', null], ...copyOf('Changed'), ...copyOf('Moved'), ['Moved/Late.txt', '']]));
    expect(await save(page, flow, 'flow', 'flow 2')).toMatchObject({ ok: true });
    expect((await readDiagramFolder(page)).find(([path]) => path === 'Moved/Flow.ledgerdraw')).toEqual(['Moved/Flow.ledgerdraw', 'flow 2']);
  });

  test('changes only the capitalization of a name when the browser can move handles', async ({ page }) => {
    await installDiagramFolder(page);
    await page.goto('/?standalone');
    await seedDiagramFolder(page, [{ path: 'Flow.ledgerdraw', source: 'flow' }]);
    await authorizeDiagramFolder(page);
    const flow = fileIds(await diagramHost(page, { type: 'diagramTree' }))['Flow.ledgerdraw'];

    expect(await diagramHost(page, { type: 'diagramRename', path: 'Flow.ledgerdraw', name: 'flow' }))
      .toEqual({ ok: true, path: 'flow.ledgerdraw', fileId: flow });
    expect(await save(page, flow, 'flow', 'renamed')).toMatchObject({ ok: true, file: { name: 'flow.ledgerdraw' } });
    expect(await readDiagramFolder(page)).toEqual([['flow.ledgerdraw', 'renamed']]);
  });

  test('runs concurrent tree changes one at a time so they never collide', async ({ page }) => {
    await installDiagramFolder(page);
    await page.goto('/?standalone');
    await authorizeDiagramFolder(page);

    const unique = await Promise.all([1, 2, 3].map((number) => diagramHost(page, {
      type: 'diagramCreate', path: 'Shared/Same.ledgerdraw', source: `unique ${number}`, unique: true,
    })));
    expect(unique.map((result) => result.file.name).sort())
      .toEqual(['Same 2.ledgerdraw', 'Same 3.ledgerdraw', 'Same.ledgerdraw']);
    const plain = await Promise.all([1, 2].map((number) => diagramHost(page, {
      type: 'diagramCreate', path: 'Shared/Plain.ledgerdraw', source: `plain ${number}`,
    })));
    expect(plain.map((result) => result.ok).sort()).toEqual([false, true]);
    expect(plain.find((result) => !result.ok).code).toBe('exists');
    expect((await readDiagramFolder(page)).filter(([path]) => path.startsWith('Shared/'))).toHaveLength(4);
  });
});

test.describe('diagram tree protocol on the harness fake host', () => {
  test('signals tree changes and reports an unavailable root and queued failures', async ({ page }) => {
    await page.goto('/');
    await page.evaluate(() => {
      window.__treeEvents = 0;
      window.addEventListener('message', (event) => {
        if (event.data?.type === 'diagramTreeChanged') window.__treeEvents += 1;
      });
    });
    await diagramHost(page, { type: 'diagramNewFolder', path: 'Folder' });
    expect(await page.evaluate(() => window.__treeEvents)).toBe(1);

    await page.evaluate(() => window.ledgerboardHarness.queueDiagramFailure('diagramRename', { message: 'Disk full.' }));
    expect(await diagramHost(page, { type: 'diagramRename', path: 'Folder', name: 'Renamed' }))
      .toEqual({ ok: false, code: 'error', message: 'Disk full.' });
    expect(await page.evaluate(() => window.__treeEvents)).toBe(1);

    await page.evaluate(() => window.ledgerboardHarness.setDiagramTreeAvailable(false));
    expect(await diagramHost(page, { type: 'diagramTree' }))
      .toEqual({ ok: true, entries: [], truncated: false, rootAvailable: false, rootLabel: '' });
    expect(await diagramHost(page, { type: 'diagramDelete', path: 'Folder' })).toMatchObject({ ok: false, code: 'permission' });
  });
});
