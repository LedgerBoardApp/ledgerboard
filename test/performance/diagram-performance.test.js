const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const test = require('node:test');
const { chainDiagram } = require('../fixtures/diagram-fixtures.js');

test('folder enumeration stays bounded without opening files or traversing directories', async () => {
  const { collectDiagramEntries } = await import('../../src/webview/diagram-gallery-model.mjs');
  let visited = 0;
  const noRead = () => assert.fail('Listing must not read file contents or descend into another directory.');
  function* folder(kind) {
    for (let index = 0; index < 100_000; index += 1) {
      visited += 1;
      yield { kind, name: `${index}.ledger.json`, getFile: noRead, values: noRead };
    }
  }
  const listed = await collectDiagramEntries(folder('file'), (handle) => `f${handle.name}`);
  assert.equal(listed.entries.length, 200);
  assert.equal(listed.truncated, true);
  assert.equal(visited, 201);
  visited = 0;
  assert.deepEqual(await collectDiagramEntries(folder('directory'), noRead), { entries: [], truncated: true });
  assert.equal(visited, 2001, 'Even a directory with no approved files must have a bounded listing.');
});

test('a near-limit scene can be opened, edited, compared and undone within a bounded time', async t => {
  const [{ readDiagram, writeDiagram }, { applyTransaction }, { diffDiagrams }] = await Promise.all([
    import('../../src/webview/diagram-document.mjs'),
    import('../../src/webview/diagram-transaction.mjs'),
    import('../../src/webview/diagram-diff.mjs'),
  ]);
  const scene = chainDiagram(2500);
  assert.equal(scene.pages.p1.order.length, 4999);
  const start = performance.now();
  const before = writeDiagram(scene);
  const document = readDiagram(before).document;
  const edit = { op: 'putObject', page: 'p1', id: 'n1200', object: { kind: 'rect', box: [1, 1200, 60, 40] } };
  const next = applyTransaction(document, [edit]);
  const diff = diffDiagrams(document, next.document);
  assert.equal(diff.topology.length, 0);
  assert.deepEqual(diff.movement.map(({ id }) => id), ['n1200']);
  assert.equal(writeDiagram(applyTransaction(next.document, next.inverse).document), before);
  const elapsed = performance.now() - start;
  t.diagnostic(`4,999-object canonical round trip, edit, diff and undo: ${elapsed.toFixed(1)} ms`);
  assert.ok(elapsed < 2500, 'Near-limit scene exceeded the 2.5 s end-to-end budget');
});

test('the editor outlines, renders, moves and undoes a near-limit scene within a bounded time', async t => {
  const [{ writeDiagram }, editor] = await Promise.all([
    import('../../src/webview/diagram-document.mjs'),
    import('../../src/webview/diagram-editor-model.mjs'),
  ]);
  const scene = chainDiagram(2500);
  const page = scene.pages.p1;
  const before = writeDiagram(scene);
  const start = performance.now();
  const entries = editor.outlineEntries(page);
  assert.equal(entries.length, 4999);
  assert.equal(editor.describeEntry(entries[0]), 'Rectangle n0, connected to Rectangle n1');
  assert.equal(editor.sceneElements(page, editor.lightTheme, { interactive: true }).length, 4999);
  assert.match(editor.sceneSvg(scene, 'p1'), /<\/svg>\n$/);
  const history = editor.createHistory();
  const moved = editor.commitEdit(history, scene, editor.moveEdit(scene, 'p1', ['n1200', 'n1201'], 10, 10).operations);
  assert.deepEqual(moved.pages.p1.objects.n1200.box, [10, 1210, 60, 40]);
  assert.equal(writeDiagram(editor.undoEdit(history, moved)), before);
  const elapsed = performance.now() - start;
  t.diagnostic(`4,999-object outline, render, SVG export, move and undo: ${elapsed.toFixed(1)} ms`);
  assert.ok(elapsed < 2500, 'Near-limit editor work exceeded the 2.5 s budget');
});