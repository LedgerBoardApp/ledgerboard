'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const modulePath = path.resolve(__dirname, '../../src/webview/diagram-tree-rules.js');
const rules = require(modulePath);
const { DIAGRAM_NAME_RULES } = require('../fixtures/diagram-name-rules');
const { shapePackFixture } = require('../fixtures/diagram-fixtures');

test('applies the shared diagram name rule table', () => {
  for (const rule of DIAGRAM_NAME_RULES) {
    assert.equal(rules.isValidFolderName(rule.name), rule.folder, `folder ${JSON.stringify(rule.name)}`);
    assert.equal(rules.isValidDiagramName(rule.name), rule.diagram, `diagram ${JSON.stringify(rule.name)}`);
  }
});

test('agrees with the webview gallery model on every shared name rule', async () => {
  const gallery = await import('../../src/webview/diagram-gallery-model.mjs');
  for (const rule of DIAGRAM_NAME_RULES) {
    const label = JSON.stringify(rule.name);
    assert.equal(gallery.isValidFolderName(rule.name), rule.folder, `gallery folder ${label}`);
    assert.equal(gallery.isValidDiagramName(rule.name), rule.diagram, `gallery diagram ${label}`);
    if (rule.diagram) assert.equal(gallery.diagramStem(rule.name), rules.diagramStem(rule.name), `stem ${label}`);
  }
  assert.equal(gallery.diagramTreeLimits.depth, rules.TREE_DEPTH_LIMIT);
  assert.equal(gallery.diagramTreeLimits.entries, rules.TREE_ENTRY_LIMIT);
  assert.equal(gallery.diagramTreeLimits.name, rules.NAME_LENGTH_LIMIT);
  const taken = ['Flow.ledgerdraw', 'Flow 2.ledgerdraw', 'Step 9.ledgerdraw', 'Hub', 'Cafe\u0301.ledgerdraw'];
  const takenKeys = new Set(taken.map(rules.nameKey));
  const wantedNames = ['Fresh.ledgerdraw', 'flow.ledgerdraw', 'Step 9.ledger.json', 'hub', 'CAF\u00c9.ledgerdraw',
    `${'d'.repeat(108)}.ledgerdraw`];
  for (const wanted of wantedNames) {
    const keys = new Set([...takenKeys, rules.nameKey(wanted)]);
    assert.equal(rules.uniqueTreeName(wanted, takenKeys), gallery.uniqueDiagramName(taken, wanted), `free ${wanted}`);
    assert.equal(rules.uniqueTreeName(wanted, keys), gallery.uniqueDiagramName([...taken, wanted], wanted), `taken ${wanted}`);
  }
  const deepest = '1/2/3/4/5/deep.ledgerdraw';
  const tooDeep = '1/2/3/4/5/6/x.ledgerdraw';
  const tree = gallery.buildDiagramTree([
    { path: deepest, type: 'file', name: 'deep.ledgerdraw' },
    { path: tooDeep, type: 'file', name: 'x.ledgerdraw' },
  ]);
  const paths = [];
  const walk = (node) => node.children.forEach((child) => { paths.push(child.path); walk(child); });
  walk(tree);
  assert.equal(paths.includes(deepest), rules.parseTreePath(deepest).problem === null);
  assert.equal(paths.includes(tooDeep), rules.parseTreePath(tooDeep).problem === null);
});

test('explains why a name is rejected', () => {
  assert.equal(rules.nameProblem(undefined), 'Enter a name.');
  assert.match(rules.nameProblem('x'.repeat(121)), /at most 120 characters/);
  assert.match(rules.nameProblem('a:b'), /cannot contain/);
  assert.match(rules.nameProblem('a.'), /start or end with a dot or a space/);
  assert.match(rules.nameProblem('lpt1.txt'), /reserved name on Windows/);
  assert.equal(rules.nameProblem('notes'), null);
  assert.match(rules.diagramNameProblem('notes'), /must end in \.ledgerdraw or \.ledger\.json/);
  assert.match(rules.diagramNameProblem('a|b.ledgerdraw'), /cannot contain/);
  assert.equal(rules.diagramNameProblem('notes.ledgerdraw'), null);
});

test('recognizes diagram extensions without regard to case', () => {
  assert.equal(rules.diagramExtension('Flow.LedgerDraw'), '.ledgerdraw');
  assert.equal(rules.diagramExtension('flow.Ledger.JSON'), '.ledger.json');
  assert.equal(rules.diagramExtension('flow.json'), '');
  assert.equal(rules.diagramExtension('.ledgerdraw'), '');
  assert.equal(rules.diagramExtension(42), '');
  assert.equal(rules.diagramStem('Flow.LedgerDraw'), 'Flow');
  assert.equal(rules.diagramStem('flow.ledger.json'), 'flow');
  assert.equal(rules.diagramStem('Azure'), 'Azure');
});

test('parses relative tree paths and rejects escapes', () => {
  assert.deepEqual(rules.parseTreePath('Azure/landing.ledgerdraw'), {
    segments: ['Azure', 'landing.ledgerdraw'],
    problem: null,
  });
  assert.deepEqual(rules.parseTreePath('', { allowRoot: true }), { segments: [], problem: null });
  assert.match(rules.parseTreePath('').problem, /Choose a diagram or folder/);
  assert.match(rules.parseTreePath(7).problem, /must be text/);
  assert.match(rules.parseTreePath('/etc/passwd').problem, /relative to the diagrams folder/);
  assert.match(rules.parseTreePath('a\\b').problem, /relative to the diagrams folder/);
  for (const escape of ['..', '../outside.ledgerdraw', 'a/../b', 'a/./b', 'a//b', 'a/']) {
    assert.match(rules.parseTreePath(escape).problem, /empty, \. or \.\. parts/, escape);
  }
  assert.match(rules.parseTreePath('a/con/b').problem, /reserved name/);
  assert.equal(rules.parseTreePath('1/2/3/4/5/6.ledgerdraw').problem, null);
  assert.match(rules.parseTreePath('1/2/3/4/5/6/7.ledgerdraw').problem, /at most 6 levels/);
  assert.equal(rules.parseTreePath('1/2/3/4/5/6/7.ledgerdraw').segments, null);
});

test('joins, splits and compares tree paths', () => {
  assert.equal(rules.joinTreePath('', 'a.ledgerdraw'), 'a.ledgerdraw');
  assert.equal(rules.joinTreePath('Azure/Hub', 'a.ledgerdraw'), 'Azure/Hub/a.ledgerdraw');
  assert.equal(rules.parentTreePath('Azure/Hub/a.ledgerdraw'), 'Azure/Hub');
  assert.equal(rules.parentTreePath('a.ledgerdraw'), '');
  assert.equal(rules.treeLeafName('Azure/Hub/a.ledgerdraw'), 'a.ledgerdraw');
  assert.equal(rules.treeLeafName('a.ledgerdraw'), 'a.ledgerdraw');
  assert.equal(rules.isWithinTreePath('azure/hub', 'Azure'), true);
  assert.equal(rules.isWithinTreePath('Azure', 'AZURE'), true);
  assert.equal(rules.isWithinTreePath('Azure Hub', 'Azure'), false);
  assert.equal(rules.isWithinTreePath('anything', ''), true);
  assert.equal(rules.nameKey('Cafe\u0301'), rules.nameKey('CAF\u00c9'));
});

test('orders names naturally and deterministically', () => {
  const names = ['Step 10', 'step 2', 'Step 2', 'Alpha', 'Step 1'];
  assert.deepEqual([...names].sort(rules.compareNames), ['Alpha', 'Step 1', 'Step 2', 'step 2', 'Step 10']);
  assert.equal(rules.compareNames('same', 'same'), 0);
  assert.ok(rules.compareNames('b', 'B') > 0);
});

test('sorts a flat entry list into folders-first tree order', () => {
  const entries = [
    { path: 'z.ledgerdraw', type: 'file', name: 'z.ledgerdraw' },
    { path: 'Beta/Inner/deep.ledgerdraw', type: 'file', name: 'deep.ledgerdraw' },
    { path: 'Alpha/Step 10.ledgerdraw', type: 'file', name: 'Step 10.ledgerdraw' },
    { path: 'Beta', type: 'folder', name: 'Beta' },
    { path: 'Alpha/Step 2.ledgerdraw', type: 'file', name: 'Step 2.ledgerdraw' },
    { path: 'Alpha', type: 'folder', name: 'Alpha' },
    { path: 'Beta/Inner', type: 'folder', name: 'Inner' },
    { path: 'a.ledger.json', type: 'file', name: 'a.ledger.json' },
    { path: 'Orphan/Lost/x.ledgerdraw', type: 'file', name: 'x.ledgerdraw' },
    { path: 'Gone/y.ledgerdraw', type: 'file', name: 'y.ledgerdraw' },
  ];
  assert.deepEqual(rules.sortTreeEntries(entries).map((entry) => entry.path), [
    'Alpha',
    'Alpha/Step 2.ledgerdraw',
    'Alpha/Step 10.ledgerdraw',
    'Beta',
    'Beta/Inner',
    'Beta/Inner/deep.ledgerdraw',
    'a.ledger.json',
    'z.ledgerdraw',
    'Gone/y.ledgerdraw',
    'Orphan/Lost/x.ledgerdraw',
  ]);
  assert.deepEqual(rules.sortTreeEntries([]), []);
});

test('finds the first free name and keeps the diagram extension', () => {
  const taken = (...names) => new Set(names.map(rules.nameKey));
  assert.equal(rules.uniqueTreeName('Flow.ledgerdraw', taken()), 'Flow.ledgerdraw');
  assert.equal(rules.uniqueTreeName('Flow.ledgerdraw', taken('flow.LEDGERDRAW')), 'Flow 2.ledgerdraw');
  assert.equal(
    rules.uniqueTreeName('Flow.ledgerdraw', taken('Flow.ledgerdraw', 'Flow 2.ledgerdraw')),
    'Flow 3.ledgerdraw',
  );
  assert.equal(rules.uniqueTreeName('Flow 7.ledger.json', taken('Flow 7.ledger.json')), 'Flow 8.ledger.json');
  assert.equal(rules.uniqueTreeName('Hub', taken('hub')), 'Hub 2');

  const long = `${'b'.repeat(105)} \u{1F600}.ledgerdraw`;
  assert.equal(long.length, 119);
  const renamed = rules.uniqueTreeName(long, taken(long));
  assert.equal(renamed, `${'b'.repeat(105)} 2.ledgerdraw`);
  assert.ok(renamed.length <= rules.NAME_LENGTH_LIMIT);

  const surrogate = `${'c'.repeat(106)}\u{1F600}.ledgerdraw`;
  assert.equal(rules.uniqueTreeName(surrogate, taken(surrogate)), `${'c'.repeat(106)} 2.ledgerdraw`);

  const full = new Set(Array.from({ length: 10001 }, (_, index) => rules.nameKey(index ? `x ${index + 1}` : 'x')));
  assert.equal(rules.uniqueTreeName('x', full), null);
});

test('completes a renamed file name with its current extension', () => {
  assert.deepEqual(rules.renamedEntryName('a.ledgerdraw', 'Checkout', 'file'), {
    name: 'Checkout.ledgerdraw',
    problem: null,
  });
  assert.deepEqual(rules.renamedEntryName('a.ledger.json', 'Checkout', 'file'), {
    name: 'Checkout.ledger.json',
    problem: null,
  });
  assert.deepEqual(rules.renamedEntryName('a.ledger.json', 'Checkout.LEDGER.json', 'file'), {
    name: 'Checkout.LEDGER.json',
    problem: null,
  });
  assert.match(rules.renamedEntryName('a.ledger.json', 'Checkout.ledgerdraw', 'file').problem, /cannot change the diagram file type/);
  assert.match(rules.renamedEntryName('a.ledgerdraw', 'bad/name', 'file').problem, /cannot contain/);
  assert.match(rules.renamedEntryName('a.ledgerdraw', 42, 'file').problem, /Enter a name/);
  assert.match(rules.renamedEntryName('notes', 'Checkout', 'file').problem, /must end in/);
  assert.deepEqual(rules.renamedEntryName('notes', 'Checkout.ledgerdraw', 'file'), {
    name: 'Checkout.ledgerdraw',
    problem: null,
  });
  assert.deepEqual(rules.renamedEntryName('Azure', 'Cloud', 'folder'), { name: 'Cloud', problem: null });
  assert.match(rules.renamedEntryName('Azure', 'nul', 'folder').problem, /reserved name/);
});

/** Lists an in-memory folder: a string value is a file or "link", an object is a folder. */
async function listFolder(folder) {
  return Object.entries(folder).map(([name, value]) => ({
    name,
    kind: typeof value === 'object' ? 'directory' : value === 'link' ? 'link' : 'file',
    ref: value,
  }));
}

test('surveys everything inside a folder before it is deleted', async () => {
  const sub = { 'Deep.ledgerdraw': 'file', 'photo.png': 'file' };
  const mixed = { 'Flow.ledgerdraw': 'file', 'notes.txt': 'file', Sub: sub, '.cache': { 'blob.ledgerdraw': 'file' }, shortcut: 'link' };
  const survey = await rules.surveyTreeFolder('Mixed', mixed, listFolder);
  assert.deepEqual(survey.folders.map(({ path: entry, name, ref, parent }) => [entry, name, ref === sub, parent === mixed]),
    [['Mixed/Sub', 'Sub', true, true]]);
  assert.deepEqual(survey.files.map(({ path: entry, parent }) => [entry, parent === mixed || parent === sub]),
    [['Mixed/Flow.ledgerdraw', true], ['Mixed/Sub/Deep.ledgerdraw', true]]);
  assert.deepEqual({ unmanaged: survey.unmanaged, unmanagedFiles: survey.unmanagedFiles, incomplete: survey.incomplete },
    { unmanaged: 4, unmanagedFiles: 2, incomplete: false });
  assert.equal(survey.signature, 'file Mixed/Flow.ledgerdraw\nfile Mixed/Sub/Deep.ledgerdraw\nfolder Mixed/Sub');

  const reordered = await rules.surveyTreeFolder('Mixed', mixed, async (folder) => (await listFolder(folder)).reverse());
  assert.equal(reordered.signature, survey.signature, 'Listing order must not change the signature.');

  const empty = await rules.surveyTreeFolder('Empty', {}, listFolder);
  assert.deepEqual({ ...empty }, { folders: [], files: [], unmanaged: 0, unmanagedFiles: 0, incomplete: false, signature: '' });
});

test('marks a folder survey incomplete beyond the listing limits', async () => {
  const sixDeep = { b: { c: { d: { e: { 'six.ledgerdraw': 'file' } } } } };
  assert.equal((await rules.surveyTreeFolder('a', sixDeep, listFolder)).incomplete, false);
  const sevenDeep = { b: { c: { d: { e: { f: { 'seven.ledgerdraw': 'file' } } } } } };
  assert.equal((await rules.surveyTreeFolder('a', sevenDeep, listFolder)).incomplete, true);
  const emptySixth = { b: { c: { d: { e: { f: {} } } } } };
  assert.equal((await rules.surveyTreeFolder('a', emptySixth, listFolder)).incomplete, false);

  const full = Object.fromEntries(Array.from({ length: rules.TREE_ENTRY_LIMIT }, (_, index) => [`${index}.ledgerdraw`, 'file']));
  assert.equal((await rules.surveyTreeFolder('Bulk', full, listFolder)).incomplete, false);
  const over = { ...full, 'extra.txt': 'file' };
  const survey = await rules.surveyTreeFolder('Bulk', over, listFolder);
  assert.equal(survey.incomplete, true);
  assert.equal(survey.unmanaged, 0, 'The walk stops at the limit instead of reading on.');
});

test('explains why a folder delete is refused', () => {
  const survey = (unmanaged, unmanagedFiles, incomplete = false) => ({ unmanaged, unmanagedFiles, incomplete });
  assert.equal(rules.folderDeleteProblem('Plans', survey(0, 0)), null);
  assert.equal(rules.folderDeleteProblem('Notes', survey(1, 1)),
    'Notes also contains 1 file that LedgerBoard does not manage, so nothing was deleted. Remove it in your file manager first.');
  assert.equal(rules.folderDeleteProblem('Team/Mixed', survey(2, 2)),
    'Team/Mixed also contains 2 files that LedgerBoard does not manage, so nothing was deleted. '
    + 'Remove them in your file manager first.');
  assert.equal(rules.folderDeleteProblem('Kept', survey(1, 0)),
    'Kept also contains 1 item that LedgerBoard does not manage, so nothing was deleted. Remove it in your file manager first.');
  assert.match(rules.folderDeleteProblem('Kept', survey(3, 2)), /^Kept also contains 3 items that/);
  assert.equal(rules.folderDeleteProblem('Bulk', survey(0, 0, true)),
    'Bulk holds more than LedgerBoard can check (over 5,000 items, or items nested more than 6 levels deep), '
    + 'so nothing was deleted. Delete it in your file manager instead.');
});

test('exposes the limits the hosts share', () => {
  assert.equal(rules.DIAGRAMS_FOLDER, 'diagrams');
  assert.deepEqual(rules.DIAGRAM_EXTENSIONS, [rules.DIAGRAM_EXTENSION, rules.LEGACY_DIAGRAM_EXTENSION]);
  assert.equal(rules.TREE_DEPTH_LIMIT, 6);
  assert.equal(rules.TREE_ENTRY_LIMIT, 5000);
});

test('publishes the same rules to a browser global', () => {
  const sandbox = {};
  sandbox.globalThis = sandbox;
  vm.runInNewContext(fs.readFileSync(modulePath, 'utf8'), sandbox);
  assert.equal(sandbox.LedgerBoardDiagramTreeRules.isValidDiagramName('ok.ledgerdraw'), true);
  assert.equal(sandbox.LedgerBoardDiagramTreeRules.isValidDiagramName('con.ledgerdraw'), false);
});

function packAdapter(initial = []) {
  const files = new Map(initial.map((entry) => [entry.name, entry]));
  const writes = [];
  const removals = [];
  const adapter = {
    files, writes, removals,
    async *entries() {
      for (const entry of files.values()) yield { name: entry.name, kind: entry.kind ?? 'file', ref: entry.name };
    },
    async stat(name) {
      const entry = files.get(name);
      if (entry.statError) throw new Error(entry.statError);
      return { kind: entry.statKind ?? entry.kind ?? 'file', size: entry.size ?? new TextEncoder().encode(entry.source ?? '').length };
    },
    async read(name) {
      const entry = files.get(name);
      if (entry.readError) throw new Error(entry.readError);
      return entry.source ?? '';
    },
    async write(_folder, name, source) {
      writes.push(name);
      if (adapter.writeError) throw new Error(adapter.writeError);
      files.set(name, { name, source: adapter.mismatch ? 'partial' : source });
    },
    async remove(_folder, entry) {
      removals.push(entry.name);
      files.delete(entry.name);
    },
  };
  return adapter;
}

test('pack file operations reject paths, links, special files and invalid byte limits without following anything', async () => {
  const { parsePackSource } = await import('../../src/webview/diagram-packs.mjs');
  const adapter = packAdapter([
    { name: 'valid.ledgerpack.json', source: JSON.stringify(shapePackFixture()) },
    { name: 'linked.ledgerpack.json', kind: 'link' },
    { name: 'folder.ledgerpack.json', kind: 'directory' },
    { name: '.hidden.ledgerpack.json', source: '{}' },
    { name: 'stat.ledgerpack.json', statError: 'stat failed' },
    { name: 'large.ledgerpack.json', size: rules.PACK_BYTE_LIMIT + 1 },
    { name: 'changed.ledgerpack.json', statKind: 'link' },
    { name: 'notes.txt', source: 'ordinary' },
  ]);
  const listed = await rules.listPackFiles({}, adapter);
  assert.equal(listed.entries.length, 7);
  assert.match(listed.entries.find(entry => entry.name === 'linked.ledgerpack.json').error, /link/);
  assert.match(listed.entries.find(entry => entry.name === 'folder.ledgerpack.json').error, /regular/);
  assert.match(listed.entries.find(entry => entry.name === '.hidden.ledgerpack.json').error, /dot/);
  assert.match(listed.entries.find(entry => entry.name === 'stat.ledgerpack.json').error, /stat failed/);
  assert.match(listed.entries.find(entry => entry.name === 'large.ledgerpack.json').error, /4 MiB/);
  assert.match(listed.entries.find(entry => entry.name === 'changed.ledgerpack.json').error, /link/);
  assert.deepEqual(await rules.listPackFiles(null, adapter), { entries: [], count: 0, total: 0, truncated: false });
  for (const name of ['../escape.ledgerpack.json', 'packs/a.ledgerpack.json', 'a\\b.ledgerpack.json', 'a.json']) {
    await assert.rejects(rules.readPackFile({}, name, adapter), /filename|path|cannot contain/);
    await assert.rejects(rules.deletePackFile({}, name, adapter), /filename|path|cannot contain/);
  }
  await assert.rejects(rules.readPackFile(null, 'valid.ledgerpack.json', adapter), /moved or deleted/);
  await assert.rejects(rules.readPackFile({}, 'missing.ledgerpack.json', adapter), /moved or deleted/);
  await assert.rejects(rules.readPackFile({}, 'linked.ledgerpack.json', adapter), /link/);
  await assert.rejects(rules.readPackFile({}, 'folder.ledgerpack.json', adapter), /regular/);
  await assert.rejects(rules.readPackFile({}, 'large.ledgerpack.json', adapter), /4 MiB/);
  adapter.files.set('utf.ledgerpack.json', { name: 'utf.ledgerpack.json', source: '\uFEFF{}' });
  await assert.rejects(rules.readPackFile({}, 'utf.ledgerpack.json', adapter), /byte-order mark/);
  adapter.files.set('mismatch.ledgerpack.json', { name: 'mismatch.ledgerpack.json', size: 1, source: 'x'.repeat(rules.PACK_BYTE_LIMIT + 1) });
  await assert.rejects(rules.readPackFile({}, 'mismatch.ledgerpack.json', adapter), /4 MiB/);
  const file = await rules.readPackFile({}, 'VALID.LEDGERPACK.JSON', adapter);
  assert.equal(file.name, 'valid.ledgerpack.json');
  assert.equal(parsePackSource(file.source).ok, true);
  await rules.deletePackFile({}, 'valid.ledgerpack.json', adapter);
  assert.deepEqual(adapter.removals, ['valid.ledgerpack.json']);
  await assert.rejects(rules.deletePackFile(null, 'valid.ledgerpack.json', adapter), /moved or deleted/);
});

test('pack writes validate before creation, reject collisions and caps, and check readback', async () => {
  const { parsePackSource } = await import('../../src/webview/diagram-packs.mjs');
  const adapter = packAdapter();
  const source = JSON.stringify(shapePackFixture());
  await assert.rejects(rules.writePackFile({}, 'bad.json', source, adapter, parsePackSource), /filename/);
  await assert.rejects(rules.writePackFile({}, 'bad.ledgerpack.json', '{', adapter, parsePackSource), /valid JSON/);
  await assert.rejects(rules.writePackFile({}, 'basic.ledgerpack.json', JSON.stringify(shapePackFixture('basic')), adapter, parsePackSource), /built.in/);
  await assert.rejects(rules.writePackFile({}, 'azure-groups.ledgerpack.json', JSON.stringify(shapePackFixture('azure-groups')), adapter, parsePackSource), /built.in/);
  await assert.rejects(rules.writePackFile({}, 'aws-groups.ledgerpack.json', JSON.stringify(shapePackFixture('aws-groups')), adapter, parsePackSource), /built.in/);
  assert.deepEqual(adapter.writes, []);
  assert.deepEqual(await rules.writePackFile({}, 'sample.ledgerpack.json', source, adapter, parsePackSource), { name: 'sample.ledgerpack.json' });
  await assert.rejects(rules.writePackFile({}, 'SAMPLE.LEDGERPACK.JSON', source, adapter, parsePackSource), /already exists/);
  await assert.rejects(rules.writePackFile({}, 'alias.ledgerpack.json', source, adapter, parsePackSource), /already registered/);
  adapter.files.set('invalid.ledgerpack.json', { name: 'invalid.ledgerpack.json', source: '{' });
  assert.deepEqual(await rules.writePackFile({}, 'other.ledgerpack.json', JSON.stringify(shapePackFixture('other')), adapter, parsePackSource),
    { name: 'other.ledgerpack.json' });
  adapter.files.set('DUP.ledgerpack.json', { name: 'DUP.ledgerpack.json', source: '{}' });
  adapter.files.set('dup.ledgerpack.json', { name: 'dup.ledgerpack.json', source: '{}' });
  await assert.rejects(rules.readPackFile({}, 'dup.ledgerpack.json', adapter), /More than one/);
  adapter.mismatch = true;
  await assert.rejects(rules.writePackFile({}, 'mismatch.ledgerpack.json', JSON.stringify(shapePackFixture('mismatch')), adapter, parsePackSource), /read back/);
  adapter.mismatch = false;
  adapter.writeError = 'write failed';
  await assert.rejects(rules.writePackFile({}, 'failed.ledgerpack.json', JSON.stringify(shapePackFixture('failed')), adapter, parsePackSource), /write failed/);
});

test('icon fragments can share distinct filenames without colliding or replacing project artwork', async () => {
  const { parsePackSource } = await import('../../src/webview/diagram-packs.mjs');
  const fragment = (id, art = '#123456') => JSON.stringify(shapePackFixture('azure-icons', { iconSet: { provider: 'azure', fragment: true },
    shapes: [{ id, name: id, category: 'icons', size: [112, 104],
      geometry: [{ svg: `<svg viewBox="0 0 8 8"><path fill="${art}" d="M0 0h8v8H0z"/></svg>` }] }],
    categories: [{ id: 'icons', name: 'Icons' }] }));
  const name = 'azure-icons-key-vault.ledgerpack.json';
  const adapter = packAdapter([{ name, source: fragment('key-vault') }]);
  assert.deepEqual(await rules.writePackFile({}, name, fragment('key-vault', '#654321'), adapter, parsePackSource), { name, existing: true });
  assert.equal(adapter.writes.length, 0);
  assert.match(adapter.files.get(name).source, /#123456/);
  const second = 'azure-icons-ai-search.ledgerpack.json';
  assert.deepEqual(await rules.writePackFile({}, second, fragment('ai-search'), adapter, parsePackSource), { name: second });
  assert.deepEqual(adapter.writes, [second]);
  adapter.files.set(name, { name, source: '{' });
  await assert.rejects(rules.writePackFile({}, name, fragment('key-vault'), adapter, parsePackSource), /already exists/);
  adapter.files.set(name, { name, source: fragment('different') });
  await assert.rejects(rules.writePackFile({}, name, fragment('key-vault'), adapter, parsePackSource), /already exists/);
  adapter.files.set(name, { name, source: fragment('key-vault') });
  const manual = 'manual.ledgerpack.json';
  adapter.files.set(manual, { name: manual, source: fragment('manual') });
  assert.deepEqual(await rules.writePackFile({}, 'azure-icons-new.ledgerpack.json', fragment('new'), adapter, parsePackSource),
    { name: 'azure-icons-new.ledgerpack.json' });
  await assert.rejects(rules.writePackFile({}, 'azure-icons-manual.ledgerpack.json', fragment('manual'), adapter, parsePackSource), /already registered/);
});

test('pack counts, total bytes and directory scans are bounded without reading or writing beyond the caps', async () => {
  const { parsePackSource } = await import('../../src/webview/diagram-packs.mjs');
  const count = packAdapter(Array.from({ length: rules.PACK_COUNT_LIMIT + 1 }, (_, index) => ({ name: `p${index}.ledgerpack.json`, source: '{' })));
  const listing = await rules.listPackFiles({}, count);
  assert.equal(listing.count, rules.PACK_COUNT_LIMIT + 1);
  assert.equal(listing.entries.length, rules.PACK_COUNT_LIMIT);
  assert.equal(listing.truncated, true);
  assert.match(listing.error, /at most 2048/);
  await assert.rejects(rules.writePackFile({}, 'new.ledgerpack.json', JSON.stringify(shapePackFixture()), count, parsePackSource), /at most 2048/);
  const total = packAdapter(Array.from({ length: 16 }, (_, index) => ({ name: `p${index}.ledgerpack.json`, source: '{', size: rules.PACK_BYTE_LIMIT })));
  assert.equal((await rules.listPackFiles({}, total)).total, rules.PACK_TOTAL_BYTE_LIMIT);
  await assert.rejects(rules.writePackFile({}, 'new.ledgerpack.json', JSON.stringify(shapePackFixture()), total, parsePackSource), /64 MiB/);
  const scan = packAdapter(Array.from({ length: rules.PACK_SCAN_LIMIT + 1 }, (_, index) => ({ name: `ordinary${index}.txt`, source: '' })));
  assert.match((await rules.listPackFiles({}, scan)).error, /5,000/);
  await assert.rejects(rules.readPackFile({}, 'missing.ledgerpack.json', scan), /5,000/);
  assert.deepEqual(total.writes, []);
  assert.equal(rules.PACK_SCAN_LIMIT, 5000);
});
