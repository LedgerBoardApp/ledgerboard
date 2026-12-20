const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const test = require('node:test');
const { chainDiagram, containerMemberDiagram } = require('../fixtures/diagram-fixtures.js');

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
    import('../../src/webview/diagram-codec.mjs'),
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
  const [{ writeDiagram }, edits, routing, render] = await Promise.all([
    import('../../src/webview/diagram-codec.mjs'),
    import('../../src/webview/diagram-edits.mjs'),
    import('../../src/webview/diagram-routing.mjs'),
    import('../../src/webview/diagram-render.mjs'),
  ]);
  const editor = { ...edits, ...routing };
  const scene = chainDiagram(2500);
  const page = scene.pages.p1;
  const before = writeDiagram(scene);
  const start = performance.now();
  const entries = editor.outlineEntries(page);
  assert.equal(entries.length, 4999);
  assert.equal(editor.describeEntry(entries[0]), 'Rectangle n0, connected to Rectangle n1');
  assert.equal(render.renderPage(page, { interactive: true }).length, 4999);
  assert.match(render.sceneSvg(scene, 'p1'), /<\/svg>\n$/);
  const history = editor.createHistory();
  const moved = editor.commitEdit(history, scene, editor.moveEdit(scene, 'p1', ['n1200', 'n1201'], 10, 10).operations);
  assert.deepEqual(moved.pages.p1.objects.n1200.box, [10, 1210, 60, 40]);
  assert.equal(writeDiagram(editor.undoEdit(history, moved)), before);
  const elapsed = performance.now() - start;
  t.diagnostic(`4,999-object outline, render, SVG export, move and undo: ${elapsed.toFixed(1)} ms`);
  assert.ok(elapsed < 2500, 'Near-limit editor work exceeded the 2.5 s budget');
});

test('a near-limit Mermaid flow previews once and oversized input is refused within budget', async t => {
  const { parseMermaid, previewMermaidImport, exportMermaid, mermaidLimits } = await import('../../src/webview/diagram-mermaid.mjs');
  const { createDiagram } = await import('../../src/webview/diagram-editor-model.mjs');
  const nodeCount = Math.floor((mermaidLimits.objects + 1) / 2);
  const source = `flowchart LR\n${Array.from({ length: nodeCount - 1 }, (_, index) =>
    `n${index} -->|"send"| n${index + 1}\n`).join('')}`;
  const start = performance.now();
  const parsed = parseMermaid(source);
  assert.deepEqual(parsed.diagnostics, []);
  const preview = previewMermaidImport(createDiagram({ id: 'scale' }), 'p1', parsed.graph);
  assert.equal(preview.changes.length, nodeCount * 2 - 1);
  assert.equal(parseMermaid(exportMermaid(preview.document, 'p1').source).graph.edges.length, nodeCount - 1);
  assert.match(parseMermaid(`${source}n${nodeCount - 1} --> overflow`).diagnostics[0].message, /at most/);
  assert.match(parseMermaid('x'.repeat(mermaidLimits.bytes + 1)).diagnostics[0].message, /limit/);
  const elapsed = performance.now() - start;
  t.diagnostic(`Near-limit Mermaid parse, placement, export and refusal: ${elapsed.toFixed(1)} ms`);
  assert.ok(elapsed < 1000, 'Mermaid interchange exceeded its 1 s budget');
});

test('routing an opted-in near-limit page stays bounded and renders every connector', async t => {
  const [{ isConnector }, { connectorRoutes, withConnectorRoute }, render] = await Promise.all([
    import('../../src/webview/diagram-geometry.mjs'),
    import('../../src/webview/diagram-routing.mjs'),
    import('../../src/webview/diagram-render.mjs'),
  ]);
  const diagram = chainDiagram(2500);
  const page = diagram.pages.p1;
  for (const [id, object] of Object.entries(page.objects)) {
    if (isConnector(object)) page.objects[id] = withConnectorRoute(object, true, [[80, 20]]);
  }
  const start = performance.now();
  const routes = connectorRoutes(page);
  const records = render.renderPage(page);
  const elapsed = performance.now() - start;
  assert.equal(routes.size, 2499);
  assert.equal(records.length, 4999);
  assert.equal(routes.get('e1').fallback, false, 'A clear pinned route should still be generated');
  assert.equal(routes.get('e2499').fallback, true, 'An exhausted page budget still renders the connector');
  assert.ok(records.some(record => record.attrs['data-object-id'] === 'e2499' && record.attrs['data-route-fallback'] === 'true'));
  assert.deepEqual(page.objects.e2499.bends, [[80, 20]]);
  t.diagnostic(`4,999-object opted-in route and render: ${elapsed.toFixed(1)} ms`);
  assert.ok(elapsed < 500, 'Near-limit routing and render exceeded the 500 ms budget');
});

test('moving a member of a 2,000-member container stays within 750 ms including commit and undo', async t => {
  const [{ moveEdit }, { applyTransaction }, { writeDiagram }] = await Promise.all([
    import('../../src/webview/diagram-edits.mjs'),
    import('../../src/webview/diagram-transaction.mjs'),
    import('../../src/webview/diagram-codec.mjs'),
  ]);
  const scene = containerMemberDiagram(2000);
  assert.equal(scene.pages.p1.objects.zone.members.length, 2001, '2,000 shapes plus the frame');
  const before = writeDiagram(scene);
  const start = performance.now();
  const edit = moveEdit(scene, 'p1', ['n1000'], 10, 5);
  const { document, inverse } = applyTransaction(scene, edit.operations);
  const restored = applyTransaction(document, inverse).document;
  const elapsed = performance.now() - start;
  assert.deepEqual(document.pages.p1.objects.n1000.box, [10, 2005, 60, 40]);
  assert.equal(writeDiagram(restored), before);
  t.diagnostic(`2,000-member move, transaction and undo: ${elapsed.toFixed(1)} ms (750 ms budget)`);
  assert.ok(elapsed < 750, 'Moving a member of a 2,000-member container exceeded the 750 ms budget');
});