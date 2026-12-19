const assert = require('node:assert/strict');
const test = require('node:test');
const { checkoutDiagram, queueOperations } = require('../fixtures/diagram-fixtures.js');

const interchange = import('../../src/webview/diagram-mermaid.mjs');
const codecModule = import('../../src/webview/diagram-codec.mjs');
const editor = import('../../src/webview/diagram-editor-model.mjs');
const render = import('../../src/webview/diagram-render.mjs');

const flow = `flowchart LR
A["Checkout"] -->|"send #quot;mail#quot; #124; #35;quot; & notify"| B("Mail")
A -- "retry" --> C(("Retry"))
C --> D{"Deliver?"}
E["Independent"]
`;

function topology(graph) {
  const sort = records => records.map(record => JSON.stringify(record)).sort();
  return { nodes: sort(graph.nodes), edges: sort(graph.edges) };
}

test('supported nodes, labelled arrows and parallel edges round-trip as a graph', async () => {
  const { parseMermaid, previewMermaidImport, exportMermaid } = await interchange;
  const { createDiagram } = await editor;
  const { applyTransaction } = await import('../../src/webview/diagram-transaction.mjs');
  for (const direction of ['LR', 'TD', 'RL', 'BT']) {
    const source = `${flow.replace('LR', direction)}A -->|"again"| B\n`;
    const parsed = parseMermaid(source);
    assert.deepEqual(parsed.diagnostics, []);
    assert.equal(parsed.graph.edges[0].text, 'send "mail" | #quot; & notify');
    assert.deepEqual(parsed.graph.nodes.map(({ kind }) => kind), ['rect', 'roundedRect', 'ellipse', 'diamond', 'rect']);
    const document = createDiagram({ id: 'sample' });
    const review = previewMermaidImport(document, 'p1', parsed.graph);
    assert.deepEqual(review.document, applyTransaction(document, review.operations).document);
    const { A, B } = review.document.pages.p1.objects;
    const axis = ['LR', 'RL'].includes(direction) ? 0 : 1;
    assert.equal(Math.sign(B.box[axis] - A.box[axis]), ['LR', 'TD'].includes(direction) ? 1 : -1);
    const exported = exportMermaid(review.document, 'p1');
    assert.ok(exported.losses.includes('Node positions, sizes and paint order'));
    assert.match(exported.source, /#quot;.*#124;.*#35;/);
    assert.deepEqual(topology(parseMermaid(exported.source).graph), topology(parsed.graph));
  }
});

test('unsupported, ambiguous and cyclic input cannot yield a partial graph', async () => {
  const { parseMermaid } = await interchange;
  const rejected = [
    ['graph LR\nA --> B', [1]],
    ['flowchart LR\nA --> B\n%%{init: {}}%%\nclick A "https://example.test/"\nsubgraph s\nB["<br>"]\nB["#60;br#62;"]\nA --> B --> C', [3, 4, 5, 6, 7, 8]],
    ['flowchart LR\nA["First"]\nA("Conflicting")', [3]],
    ['flowchart LR\nA --> B\nB --> A\nB --> C', [3]],
    ['flowchart LR\nA --> A', [2]],
    ['flowchart LR\nA[Unquoted]', [2]],
    ['flowchart LR\nA["No close"\nA -->|"Missing pipe" B\nA -- "Missing arrow" B\nA --- B', [2, 3, 4, 5]],
    ['flowchart LR\nA ==> B', [2]],
    ['flowchart LR\nA["#9999999;"]', [2]],
    ['flowchart LR\nend --> B', [2]],
    ['flowchart LR\n\n', [1]],
  ];
  for (const [source, lines] of rejected) {
    const result = parseMermaid(source);
    assert.equal(result.graph, null, source);
    assert.deepEqual(result.diagnostics.map(({ line }) => line), lines, source);
    assert.ok(result.diagnostics.every(({ message }) => message.length > 0));
  }
});

test('input limits and unsupported syntax refuse the whole flow with bounded diagnostics', async () => {
  const { parseMermaid, mermaidLimits } = await interchange;
  const tooLarge = [
    'é'.repeat(mermaidLimits.bytes / 2 + 1),
    'x'.repeat(mermaidLimits.bytes + 1),
    null,
  ];
  for (const source of tooLarge) assert.match(parseMermaid(source).diagnostics[0].message, /limit|not text/);
  const manyNodes = Array.from({ length: mermaidLimits.objects + 1 }, (_, index) => `A${index}`).join('\n');
  assert.match(parseMermaid(`flowchart LR\n${manyNodes}`).diagnostics[0].message, /at most/);
  const manyErrors = 'subgraph invalid\n'.repeat(mermaidLimits.diagnostics + 2);
  assert.equal(parseMermaid(`flowchart LR\n${manyErrors}`).diagnostics.length, mermaidLimits.diagnostics);
  const { graph } = parseMermaid('\r\nflowchart BT\r\nA["Again"]-->B\r\n\r\nA["Again"]\r\n');
  assert.deepEqual(graph, {
    direction: 'BT', nodes: [{ id: 'A', kind: 'rect', text: 'Again' }, { id: 'B', kind: 'rect' }],
    edges: [{ from: 'A', to: 'B' }],
  });
});

test('re-import maps only explicitly named nodes, preserves geometry, and never removes existing objects', async () => {
  const { parseMermaid, previewMermaidImport } = await interchange;
  const document = checkoutDiagram();
  const graph = parseMermaid('flowchart LR\na("Checkout v2") -->|"send"| b["Mail"]\nb --> e["Receipt"]').graph;
  const withoutMapping = previewMermaidImport(document, 'p1', graph);
  assert.notEqual(withoutMapping.nodeIds.a, 'a', 'A matching source ID does not imply permission to replace');
  const merged = previewMermaidImport(document, 'p1', graph, { a: 'a', b: 'b' });
  const original = document.pages.p1.objects;
  const updated = merged.document.pages.p1.objects;
  assert.deepEqual(updated.a, { ...original.a, kind: 'roundedRect', text: 'Checkout v2' });
  assert.deepEqual(updated.b, original.b);
  assert.deepEqual(updated.e, original.e);
  assert.equal(merged.changes.filter(({ before, after }) => before && after).length, 1);
  assert.equal(merged.changes.filter(({ after }) => !after).length, 0);
  assert.equal(merged.changes.filter(({ before }) => !before).length, 2);
  const { applyTransaction } = await import('../../src/webview/diagram-transaction.mjs');
  const { writeDiagram } = await codecModule;
  const accepted = applyTransaction(document, merged.operations);
  assert.equal(writeDiagram(applyTransaction(accepted.document, accepted.inverse).document), writeDiagram(document));
  for (const mapping of [{ unused: 'a' }, { a: 'e' }, { a: 'b', b: 'b' }]) {
    assert.throws(() => previewMermaidImport(document, 'p1', graph, mapping), /mapping|map/i);
  }
  const reverse = parseMermaid('flowchart LR\nb --> a').graph;
  assert.throws(() => previewMermaidImport(document, 'p1', reverse, { a: 'a', b: 'b' }), /cycle/);
  const unchanged = parseMermaid('flowchart LR\na["Checkout"] -->|"send"| b["Mail"]').graph;
  assert.deepEqual(previewMermaidImport(document, 'p1', unchanged, { a: 'a', b: 'b' }).changes, []);
  assert.throws(() => previewMermaidImport(document, 'missing', unchanged), /Unknown page/);
});

test('new objects are placed beside existing content without exceeding scene bounds', async () => {
  const { parseMermaid, previewMermaidImport } = await interchange;
  const document = checkoutDiagram();
  const graph = parseMermaid('flowchart LR\nnewNode["New"]').graph;
  const existing = document.pages.p1.objects;
  existing.b.box = [99860, 0, 140, 60];
  const preview = previewMermaidImport(document, 'p1', graph);
  assert.deepEqual(preview.document.pages.p1.objects.newNode.box, [0, 140, 140, 60]);
  // The scene spans both coordinate axes, so there is no space beside its bounds.
  existing.a.box = [-100000, -100000, 140, 60];
  existing.b.box[1] = 99940;
  assert.throws(() => previewMermaidImport(document, 'p1', graph), /no room/);
});

test('import places new records on a writable layer and exports omit hidden content', async () => {
  const { parseMermaid, previewMermaidImport, exportMermaid } = await interchange;
  const { scenePngPlan } = await render;
  const { layerEdit, objectLayer } = await import('../../src/webview/diagram-layers.mjs');
  const { applyTransaction } = await import('../../src/webview/diagram-transaction.mjs');
  const base = checkoutDiagram();
  const added = layerEdit(base, 'p1', 'add', 'base');
  const document = applyTransaction(base, added.operations).document;
  const graph = parseMermaid('flowchart LR\nb["Mail"] --> hidden["Editor only"]').graph;
  const preview = previewMermaidImport(document, 'p1', graph, { b: 'b' }, { layerId: added.layerId });
  const imported = preview.document.pages.p1;
  const newIds = preview.changes.filter(change => !change.before).map(({ id }) => id);
  assert.equal(newIds.length, 2);
  assert.ok(newIds.every(id => objectLayer(imported, imported.objects[id]).id === added.layerId));

  const applyLayer = (doc, action) => applyTransaction(doc, layerEdit(doc, 'p1', action, added.layerId).operations).document;
  const locked = applyLayer(preview.document, 'lock');
  assert.throws(() => previewMermaidImport(locked, 'p1', graph, { hidden: 'hidden' }), /unlocked supported shape/);
  assert.throws(() => previewMermaidImport(locked, 'p1', graph, {}, { layerId: added.layerId }), /unlocked layer/);
  const hidden = applyLayer(preview.document, 'hide');
  const exported = exportMermaid(hidden, 'p1');
  assert.ok(exported.losses.includes('Hidden objects and their connections are omitted'));
  assert.doesNotMatch(exported.source, /hidden|Editor only/);
  assert.doesNotMatch(scenePngPlan(hidden, 'p1').svg, /hidden|Editor only/);
});

test('export discloses non-topology losses and refuses topology it cannot represent', async () => {
  const { exportMermaid } = await interchange;
  const document = checkoutDiagram();
  const page = document.pages.p1;
  page.objects.a.style = { fill: '#112233' };
  page.objects.a.name = 'Checkout control';
  page.objects.ink = { kind: 'ink', chunks: [[[2, 2]]] };
  page.order.push('ink');
  document.pages.p2 = { name: 'Blank', objects: {}, order: [] };
  document.pageOrder.push('p2');
  const result = exportMermaid(document, 'p1');
  for (const loss of ['Node positions, sizes and paint order', 'Connector IDs, ports and waypoints',
    'Custom style', 'Pen stroke ink is omitted', 'Other pages are omitted',
    'Object names, descriptions and extensions']) assert.ok(result.losses.includes(loss), loss);
  assert.throws(() => exportMermaid(document, 'p2'), /no exportable nodes/);
  for (const edge of [
    { kind: 'line', from: ['a', 'east'], to: ['b', 'west'] },
    { kind: 'arrow', from: [0, 0], to: ['b', 'west'] },
    { kind: 'arrow', from: ['a', 'east'], to: ['b', 'west'], style: { arrowhead: 'none' } },
  ]) {
    page.objects.e = edge;
    assert.throws(() => exportMermaid(document, 'p1'), /e:.*arrow/);
  }
  page.objects.a.kind = 'text';
  assert.throws(() => exportMermaid(document, 'p1'), /a:.*node shape/);
  page.objects.a.kind = 'rect';
  page.objects.a.text = '<img src=x>';
  assert.throws(() => exportMermaid(document, 'p1'), /a:.*label/);
  page.objects.a.kind = 'ellipse';
  delete page.objects.a.text;
  assert.throws(() => exportMermaid(document, 'p1'), /a:.*add a label/);
  page.objects.a.kind = 'rect';
  page.objects.e = { kind: 'arrow', from: ['a', 'east'], to: ['b', 'west'] };
  assert.match(exportMermaid(document, 'p1').source, /a --> b/);
});

test('Mermaid export and import respect version 2 shapes, heads, rotation and locks', async () => {
  const { exportMermaid, parseMermaid, previewMermaidImport } = await interchange;
  const { upgradeDocument, writeDiagram } = await codecModule;
  const document = upgradeDocument(checkoutDiagram());
  const page = document.pages.p1;
  Object.assign(page.objects, { a: { ...page.objects.a, rotation: 30 }, b: { ...page.objects.b, locked: true } });
  const graph = parseMermaid('flowchart LR\na["Renamed"] --> n["New"]\nb["Mail v2"]').graph;
  assert.throws(() => previewMermaidImport(document, 'p1', graph, { b: 'b' }), /unlocked supported shape/);
  const preview = previewMermaidImport(document, 'p1', graph, { a: 'a' });
  assert.deepEqual(preview.document.pages.p1.objects.a, { ...page.objects.a, text: 'Renamed' });
  assert.match(writeDiagram(preview.document), /^\["ledgerdraw",2,/);

  Object.assign(page.objects, {
    s: { kind: 'shape', shape: 'flowchart.process', box: [0, 200, 140, 60], text: 'Pack' },
    e: { kind: 'line', from: ['a', 'south'], to: ['s', 'north'], style: { arrowEnd: 'triangle' } },
    back: { kind: 'arrow', from: ['b', 'south'], to: ['s', 'east'], style: { arrowhead: 'none', arrowEnd: 'diamond' } },
  });
  page.order.push('s', 'back');
  assert.throws(() => previewMermaidImport(document, 'p1', graph, { a: 's' }), /unlocked supported shape/);
  const exported = exportMermaid(document, 'p1');
  assert.equal(exported.source, 'flowchart LR\n  a["Checkout"]\n  b["Mail"]\n  s["Pack"]\n  b --> s\n  a --> s\n');
  for (const loss of ['Pack shapes are exported as rectangles', 'Rotation', 'Locked objects']) {
    assert.ok(exported.losses.includes(loss), loss);
  }
  page.objects.back = { ...page.objects.back, style: { arrowEnd: 'none' } };
  assert.throws(() => exportMermaid(document, 'p1'), /back:.*directed arrow/);
  delete page.objects.s.text;
  page.objects.back = { kind: 'arrow', from: ['b', 'south'], to: ['s', 'east'] };
  assert.match(exportMermaid(document, 'p1').source, /^ {2}s$/m);
});

test('Mermaid export refuses a cyclic draft instead of returning source the importer rejects', async () => {
  const { exportMermaid, parseMermaid, previewMermaidImport } = await interchange;
  const { readDiagram, upgradeDocument, writeDiagram } = await codecModule;
  const document = checkoutDiagram();
  const page = document.pages.p1;
  page.objects.returnArrow = { kind: 'arrow', from: ['b', 'west'], to: ['a', 'east'] };
  page.order.push('returnArrow');
  assert.throws(() => writeDiagram(document), /connections: cycle/);
  assert.throws(() => exportMermaid(document, 'p1'), /Mermaid.*directed cycle/);
  // Version 2 drawings may contain the loop; only the Mermaid conversion refuses it.
  const drawing = { ...document, version: 2 };
  assert.deepEqual(readDiagram(writeDiagram(drawing)).document, drawing);
  assert.throws(() => exportMermaid(drawing, 'p1'), /directed cycle; Mermaid import supports only acyclic flowcharts/);
  const reverse = parseMermaid('flowchart LR\nb --> a').graph;
  const upgraded = upgradeDocument(checkoutDiagram());
  const imported = previewMermaidImport(upgraded, 'p1', reverse, { a: 'a', b: 'b' });
  const added = imported.changes.filter(({ before }) => !before).map(({ after }) => [after.kind, after.from[0], after.to[0]]);
  assert.deepEqual(added, [['arrow', 'b', 'a']]);
  assert.match(parseMermaid('flowchart LR\nA --> A').diagnostics[0].message, /Mermaid import supports only acyclic/);
});

test('a queue proposal review shows deletions and preserves payment through apply and one undo', async () => {
  const base = checkoutDiagram();
  const page = base.pages.p1;
  page.objects.pay = { kind: 'diamond', text: 'Payment', box: [180, 160, 120, 60] };
  page.objects.payEdge = { kind: 'arrow', from: ['a', 'south'], to: ['pay', 'north'] };
  page.order.push('payEdge', 'pay');
  const { makeProposal, reviewProposal } = await import('../../src/webview/diagram-proposal.mjs');
  const { commitEdit, createHistory, undoEdit } = await import('../../src/webview/diagram-edits.mjs');
  const { writeDiagram } = await codecModule;
  const options = { protectedIds: ['pay'] };
  const proposal = await makeProposal(base, 'p1', queueOperations(), options);
  const review = await reviewProposal(base, proposal, options);
  assert.deepEqual(review.changes.map(({ id }) => id), ['e', 'q', 'e1', 'e2']);
  const removed = review.changes[0];
  assert.deepEqual([removed.before, removed.after], [page.objects.e, null]);
  const history = createHistory();
  const applied = commitEdit(history, base, review.operations);
  assert.equal(writeDiagram(applied), writeDiagram(review.document));
  assert.deepEqual(applied.pages.p1.objects.pay, page.objects.pay);
  assert.deepEqual(applied.pages.p1.objects.payEdge, page.objects.payEdge);
  assert.equal(writeDiagram(undoEdit(history, applied)), writeDiagram(base));
  const reorder = await makeProposal(base, 'p1', [
    { op: 'removeObject', id: 'a' }, { op: 'addObject', id: 'a', object: page.objects.a },
  ]);
  const orderReview = await reviewProposal(base, reorder);
  assert.deepEqual(orderReview.changes, []);
  assert.deepEqual(orderReview.orderChange, {
    before: page.order, after: [...page.order.filter(id => id !== 'a'), 'a'],
  });
  await assert.rejects(reviewProposal(applied, proposal), /Stale proposal base/);
  await assert.rejects(reviewProposal(base, await makeProposal(base, 'p1', [
    { op: 'replaceObject', id: 'pay', object: { ...page.objects.pay, text: 'Changed' } },
  ]), options), /Protected object pay/);
});

test('PNG preparation bounds both dimensions and pixel count before returning an inert SVG', async () => {
  const { scenePngPlan } = await render;
  const document = checkoutDiagram();
  const transparent = scenePngPlan(document, 'p1', { scale: 2, background: 'transparent' });
  assert.deepEqual([transparent.width, transparent.height], [880, 200]);
  assert.match(transparent.svg, /<rect [^>]+fill="none"/);
  assert.match(scenePngPlan(document, 'p1').svg, /fill="#ffffff"/);
  assert.throws(() => scenePngPlan(document, 'p1', { scale: 999 }), /scale/);
  assert.throws(() => scenePngPlan(document, 'p1', { background: 'url(example)' }), /background/);
  document.description = '<script>plain data</script>';
  assert.match(scenePngPlan(document, 'p1').svg, /<desc>&lt;script&gt;plain data&lt;\/script&gt;<\/desc>/);
  document.pages.p1.objects.b.box = [3990, 0, 140, 60];
  assert.throws(() => scenePngPlan(document, 'p1'), /too large/);
  document.pages.p1.objects.b.box = [3000, 3000, 140, 60];
  assert.throws(() => scenePngPlan(document, 'p1'), /too large/);
  assert.ok(scenePngPlan(document, 'p1', { scale: 0.5 }).width < 4096);
});
