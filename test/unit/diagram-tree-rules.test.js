'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const modulePath = path.resolve(__dirname, '../../src/webview/diagram-tree-rules.js');
const rules = require(modulePath);
const { DIAGRAM_NAME_RULES } = require('../fixtures/diagram-name-rules');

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
