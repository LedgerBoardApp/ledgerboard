const assert = require('node:assert/strict');
const test = require('node:test');

const load = () => Promise.all([
  import('../../src/webview/diagram-studio-tree.mjs'),
  import('../../src/webview/diagram-gallery-model.mjs'),
]);

const entries = [
  { path: 'Archive', type: 'folder', name: 'Archive' },
  { path: 'Archive/Old', type: 'folder', name: 'Old' },
  { path: 'Archive/Old/legacy.ledger.json', type: 'file', name: 'legacy.ledger.json', fileId: 'f1', modified: 1_700_000_000_000 },
  { path: 'Archive/Empty', type: 'folder', name: 'Empty' },
  { path: 'Flows', type: 'folder', name: 'Flows' },
  { path: 'Flows/Checkout flow.ledgerdraw', type: 'file', name: 'Checkout flow.ledgerdraw', fileId: 'f2', modified: 1_700_000_300_000 },
  { path: 'Flows/Refund flow.ledgerdraw', type: 'file', name: 'Refund flow.ledgerdraw', fileId: 'f3', modified: 1_700_000_300_000 },
  { path: 'Overview.ledgerdraw', type: 'file', name: 'Overview.ledgerdraw', fileId: 'f4', modified: 3 },
];

test('tree rows flatten only expanded folders and carry ARIA level, position and set size', async () => {
  const [tree, gallery] = await load();
  const root = gallery.buildDiagramTree(entries);
  const collapsed = tree.studioTreeRows(root, new Set());
  assert.deepEqual(collapsed.map(row => [row.label, row.level, row.position, row.size, row.expanded]),
    [['Archive', 1, 1, 3, false], ['Flows', 1, 2, 3, false], ['Overview', 1, 3, 3, undefined]]);
  const open = tree.studioTreeRows(root, new Set(['Archive', 'Archive/Old']));
  assert.deepEqual(open.map(row => `${row.level}:${row.label}`),
    ['1:Archive', '2:Empty', '2:Old', '3:legacy', '1:Flows', '1:Overview']);
  assert.equal(open[1].empty, true);
  assert.equal(open[2].empty, false);
  assert.equal(open[3].parent, 'Archive/Old');
  assert.equal(open[3].empty, undefined);
  assert.equal(tree.studioTreeRows(root, new Set(), { expandAll: true }).length, entries.length);
});

test('filtering keeps matching diagrams, their folders and whole folders whose name matches', async () => {
  const [tree, gallery] = await load();
  const root = gallery.buildDiagramTree(entries);
  assert.deepEqual(tree.studioTreeFilter(root), { tree: root, matches: 4, total: 4 });
  const flow = tree.studioTreeFilter(root, { text: '  FLOW  checkout ' });
  assert.equal(flow.matches, 1);
  assert.deepEqual(tree.studioTreeRows(flow.tree, new Set(), { expandAll: true }).map(row => row.path),
    ['Flows', 'Flows/Checkout flow.ledgerdraw']);
  const archive = tree.studioTreeFilter(root, { text: 'archive' });
  assert.equal(archive.matches, 1);
  assert.deepEqual(tree.studioTreeRows(archive.tree, new Set(), { expandAll: true }).map(row => row.label),
    ['Archive', 'Empty', 'Old', 'legacy']);
  const empty = tree.studioTreeFilter(root, { text: 'empty' });
  assert.equal(empty.matches, 0);
  assert.deepEqual(tree.studioTreeRows(empty.tree, new Set(), { expandAll: true }).map(row => row.label), ['Archive', 'Empty']);
  assert.equal(tree.studioTreeFilter(root, { text: 'ledgerdraw' }).matches, 0, 'extensions are not part of the label');
  const linked = tree.studioTreeFilter(root, { only: new Set(['Overview.ledgerdraw', 'Flows/Refund flow.ledgerdraw']) });
  assert.deepEqual(tree.studioTreeFiles(linked.tree).map(node => node.path), ['Flows/Refund flow.ledgerdraw', 'Overview.ledgerdraw']);
  assert.equal(linked.total, 4);
  const linkedArchive = tree.studioTreeFilter(root, { text: 'archive', only: new Set(['Overview.ledgerdraw']) });
  assert.equal(linkedArchive.matches, 0);
  assert.deepEqual(linkedArchive.tree.children, [], 'a ticket filter never keeps unrelated folders');
});

test('paths remap through renames and moves without regard to letter case and drop on deletion', async () => {
  const [tree] = await load();
  assert.equal(tree.studioTreeParent('a/b/c.ledgerdraw'), 'a/b');
  assert.equal(tree.studioTreeParent('c.ledgerdraw'), '');
  assert.equal(tree.studioTreeWithin('Flows/x', 'flows'), true);
  assert.equal(tree.studioTreeWithin('Flowsheet/x', 'Flows'), false);
  assert.equal(tree.studioTreeRemap('flows/Sub/x.ledgerdraw', 'Flows', 'Archive/Flows'), 'Archive/Flows/Sub/x.ledgerdraw');
  assert.equal(tree.studioTreeRemap('Flows', 'Flows', 'Renamed'), 'Renamed');
  assert.equal(tree.studioTreeRemap('Flows/x', 'Flows', ''), 'x');
  assert.equal(tree.studioTreeRemap('Other/x', 'Flows', 'Renamed'), null);
  assert.equal(tree.studioTreeRemap('Flows/x', 'Flows', null), null);
  assert.equal(tree.studioTreeRemap(null, 'Flows', 'x'), null);
  const paths = new Set(['Flows', 'Flows/Sub', 'Other']);
  assert.deepEqual([...tree.studioTreeRemapPaths(paths, 'flows', 'Archive/Flows')], ['Archive/Flows', 'Archive/Flows/Sub', 'Other']);
  assert.deepEqual([...tree.studioTreeRemapPaths(paths, 'Flows', null)], ['Other']);
});

test('type-ahead cycles on one character, stays on a longer matching prefix and wraps around', async () => {
  const [tree] = await load();
  const rows = ['Alpha', 'beta', 'Apple', 'Banana'].map(label => ({ label }));
  assert.equal(tree.studioTreeTypeAhead(rows, 'a', 0), 2);
  assert.equal(tree.studioTreeTypeAhead(rows, 'a', 2), 0);
  assert.equal(tree.studioTreeTypeAhead(rows, 'ba', 3), 3);
  assert.equal(tree.studioTreeTypeAhead(rows, 'BE', 3), 1);
  assert.equal(tree.studioTreeTypeAhead(rows, 'b', -1), 1);
  assert.equal(tree.studioTreeTypeAhead(rows, 'al', -1), 0);
  assert.equal(tree.studioTreeTypeAhead(rows, 'z', 0), -1);
  assert.equal(tree.studioTreeTypeAhead(rows, '', 0), -1);
  assert.equal(tree.studioTreeTypeAhead([], 'a', 0), -1);
});

test('copy names keep the extension and the host name length limit', async () => {
  const [tree, gallery] = await load();
  assert.equal(tree.studioTreeCopyName('Flow.ledgerdraw'), 'Flow copy.ledgerdraw');
  assert.equal(tree.studioTreeCopyName('Old.LEDGER.json'), 'Old copy.LEDGER.json');
  const long = `${'x'.repeat(114)}\ud83d\ude00.ledgerdraw`;
  const copy = tree.studioTreeCopyName(long);
  assert.ok(copy.length <= gallery.diagramTreeLimits.name);
  assert.equal(gallery.isValidDiagramName(copy), true);
  assert.equal(copy, `${'x'.repeat(104)} copy.ledgerdraw`);
});

test('move problems and targets refuse no-op moves and moves into a folder itself', async () => {
  const [tree, gallery] = await load();
  const root = gallery.buildDiagramTree(entries);
  assert.equal(tree.studioTreeMoveProblem('Flows/a.ledgerdraw', 'file', 'flows'), 'It is already in that folder.');
  assert.equal(tree.studioTreeMoveProblem('Overview.ledgerdraw', 'file', ''), 'It is already in that folder.');
  assert.equal(tree.studioTreeMoveProblem('Archive', 'folder', 'Archive/Old'), 'A folder cannot move into itself.');
  assert.equal(tree.studioTreeMoveProblem('Archive', 'folder', 'Flows'), null);
  assert.equal(tree.studioTreeMoveProblem('Flows/a.ledgerdraw', 'file', ''), null);
  assert.deepEqual(tree.studioTreeMoveTargets(root, 'Archive', 'folder').map(target => [target.path, target.depth, target.current]),
    [['', 0, true], ['Flows', 1, false]]);
  assert.deepEqual(tree.studioTreeMoveTargets(root, 'Archive/Old/legacy.ledger.json', 'file').map(target => [target.path, target.current]),
    [['', false], ['Archive', false], ['Archive/Empty', false], ['Archive/Old', true], ['Flows', false]]);
  assert.deepEqual(tree.studioTreeFolders(root).map(({ node, depth }) => `${depth}:${node.name}`),
    ['1:Archive', '2:Empty', '2:Old', '1:Flows']);
});

test('home sections group diagrams by folder and recent diagrams ignore placeholder times', async () => {
  const [tree, gallery] = await load();
  const root = gallery.buildDiagramTree(entries);
  assert.deepEqual(tree.studioTreeSections(root).map(section => [section.path, section.files.map(file => file.name)]), [
    ['', ['Overview.ledgerdraw']],
    ['Archive/Old', ['legacy.ledger.json']],
    ['Flows', ['Checkout flow.ledgerdraw', 'Refund flow.ledgerdraw']],
  ]);
  assert.deepEqual(tree.studioTreeRecent(root).map(node => node.name),
    ['Checkout flow.ledgerdraw', 'Refund flow.ledgerdraw', 'legacy.ledger.json']);
  assert.deepEqual(tree.studioTreeRecent(root, 1).map(node => node.name), ['Checkout flow.ledgerdraw']);
  assert.equal(tree.studioTreeLabel({ type: 'folder', name: 'A.ledgerdraw' }), 'A.ledgerdraw');
});

test('linked paths come from metadata that names the ticket', async () => {
  const [tree] = await load();
  const metadata = new Map([['a', { tickets: ['AO-001', 'AO-002'] }], ['b', { tickets: [] }], ['c', null]]);
  assert.deepEqual([...tree.studioTreeLinked(metadata, 'AO-001')], ['a']);
  assert.deepEqual([...tree.studioTreeLinked(metadata, null)], []);
});

test('delete confirmations count what the listing shows and never call a folder empty', async () => {
  const [tree, gallery] = await load();
  const root = gallery.buildDiagramTree(entries);
  const archive = root.children.find(node => node.path === 'Archive');
  const empty = archive.children.find(node => node.path === 'Archive/Empty');
  const flows = root.children.find(node => node.path === 'Flows');
  assert.deepEqual(tree.studioTreeCounts(archive), { diagrams: 1, folders: 2 });
  assert.deepEqual(tree.studioTreeCounts(empty), { diagrams: 0, folders: 0 });
  assert.deepEqual(tree.studioTreeCounts(null), { diagrams: 0, folders: 0 });

  const message = (node, standalone, type = 'folder') =>
    tree.studioTreeDeleteMessage({ type, label: node.name, ...tree.studioTreeCounts(node), standalone });
  assert.equal(message(empty, false),
    'This moves the folder “Empty” to the trash. It has no diagrams. If it holds other files, LedgerBoard will not delete it. '
    + 'You can restore it from the trash.');
  assert.equal(message(empty, true),
    'This permanently deletes the folder “Empty”. It has no diagrams. If it holds other files, LedgerBoard will not delete it. '
    + 'This cannot be undone.');
  assert.equal(message(archive, true),
    'This permanently deletes the folder “Archive” and its 1 diagram and 2 subfolders. '
    + 'If it also holds other files, LedgerBoard will not delete it. This cannot be undone.');
  assert.equal(message(flows, false),
    'This moves the folder “Flows” and its 2 diagrams to the trash. '
    + 'If it also holds other files, LedgerBoard will not delete it. You can restore it from the trash.');
  assert.equal(tree.studioTreeDeleteMessage({ type: 'folder', label: 'Nest', diagrams: 0, folders: 1, standalone: false }),
    'This moves the folder “Nest” and its 1 subfolder to the trash. It has no diagrams. '
    + 'If it also holds other files, LedgerBoard will not delete it. You can restore it from the trash.');
  for (const text of [message(empty, false), message(archive, true), message(flows, false)]) assert.doesNotMatch(text, /empty\./i);
  assert.equal(message({ name: 'Overview' }, false, 'file'), 'This moves the diagram “Overview” to the trash. You can restore it from the trash.');
  assert.equal(message({ name: 'Overview' }, true, 'file'), 'This permanently deletes the diagram “Overview”. This cannot be undone.');
});

test('ages and sizes read naturally and hide placeholder values', async () => {
  const [tree] = await load();
  const now = Date.UTC(2026, 5, 15, 12);
  const minute = 60_000;
  const age = (elapsed) => tree.studioTreeAge(now - elapsed, now, { timeZone: 'UTC' });
  assert.equal(age(5_000), 'Just now');
  assert.equal(age(-5_000), 'Just now');
  assert.equal(age(5 * minute), '5 min ago');
  assert.equal(age(3 * 60 * minute), '3 h ago');
  assert.equal(age(30 * 60 * minute), 'Yesterday');
  assert.equal(age(4 * 24 * 60 * minute), '4 days ago');
  assert.equal(age(20 * 24 * 60 * minute), 'May 26');
  assert.equal(tree.studioTreeAge(Date.UTC(2025, 11, 31), now, { timeZone: 'UTC' }), 'Dec 31, 2025');
  assert.equal(tree.studioTreeAge(42, now), '');
  assert.equal(tree.studioTreeAge(undefined, now), '');
  assert.equal(tree.studioTreeAge(now, Number.NaN), '');
  assert.equal(typeof tree.studioTreeAge(now - 30 * 24 * 60 * minute, now), 'string');
  assert.equal(tree.studioTreeBytes(512), '512 B');
  assert.equal(tree.studioTreeBytes(1024), '1 KB');
  assert.equal(tree.studioTreeBytes(1536), '1.5 KB');
  assert.equal(tree.studioTreeBytes(200 * 1024), '200 KB');
  assert.equal(tree.studioTreeBytes(2.3 * 1024 * 1024), '2.3 MB');
  assert.equal(tree.studioTreeBytes(5 * 1024 ** 4), '5120 GB');
  assert.equal(tree.studioTreeBytes(-1), '');
  assert.equal(tree.studioTreeBytes(undefined), '');
  assert.equal(tree.studioTreeNewDiagram, 'Untitled diagram.ledgerdraw');
  assert.equal(tree.studioTreeNewFolder, 'New folder');
});
