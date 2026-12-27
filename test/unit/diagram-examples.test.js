'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const modules = Promise.all([
  import('../../src/webview/diagram-examples.mjs'),
  import('../../src/webview/diagram-transaction.mjs'),
  import('../../src/webview/diagram-codec.mjs'),
  import('../../src/webview/diagram-routing.mjs'),
  import('../../src/webview/diagram-layout.mjs'),
  import('../../src/webview/diagram-tidy.mjs'),
  import('../../src/webview/diagram-catalog.mjs'),
]).then(entries => Object.assign({}, ...entries));

test('the starting points are ordered and each drawing uses rounded elbows even when aligned', async () => {
  const D = await modules;
  assert.deepEqual(D.diagramStartingPoints.map(item => item.id), [
    'launch-flow', 'swimlanes', 'decision-tree', 'sequence', 'org-chart', 'site-map', 'screen-sketch',
    'hosting-on-azure', 'company-network', 'aks-baseline', 'chat-with-data', 'hosting-on-aws',
    'three-tier', 'newsletter-on-aws', 'hosting-on-gcp', 'signup-reporting',
  ]);
  for (const { id } of D.diagramStartingPoints) {
    const drawing = D.exampleDiagram(id);
    const page = drawing.pages.p1;
    const arrows = Object.entries(page.objects).filter(([, object]) => object.kind === 'arrow' || object.kind === 'line');
    assert.ok(arrows.length, `${id} has arrows`);
    for (const [key, arrow] of arrows) {
      assert.equal(arrow.style.routing, 'elbow', `${id}: ${key}`);
      assert.equal(arrow.style.cornerRadius, 8, `${id}: ${key}`);
    }
    assert.deepEqual(D.readDiagram(D.writeDiagram(drawing)).document, drawing, `${id} round-trips`);
  }
});

test('moving an aligned cloud or flow shape keeps its line orthogonal without changing existing drawings', async () => {
  const D = await modules;
  for (const [id, edge, shape] of [['hosting-on-azure', 'visitors-edge', 'edge'], ['launch-flow', 'start-ready', 'ready'],
    ['sequence', 'm1', 'api-line']]) {
    const document = D.exampleDiagram(id);
    const original = document.pages.p1;
    const { x, y } = D.connectorGeometry(original, edge).end;
    assert.ok(Number.isFinite(x) && Number.isFinite(y), `${id}: ${edge} renders`);
    const object = original.objects[shape];
    const moved = D.applyTransaction(document, [{ op: 'putObject', page: 'p1', id: shape,
      object: { ...object, box: [object.box[0], object.box[1] + 31, ...object.box.slice(2)] } }]).document;
    const geometry = D.connectorGeometry(moved.pages.p1, edge);
    assert.ok(geometry.points.every((point, index) => !index || point.x === geometry.points[index - 1].x
      || point.y === geometry.points[index - 1].y), `${id}: ${edge} stays orthogonal`);
    assert.equal(D.connectorGeometry(original, edge).routing, 'elbow');
  }
  const existing = D.exampleDiagram('launch-flow');
  existing.pages.p1.objects['start-ready'].style.routing = 'straight';
  assert.equal(D.connectorGeometry(existing.pages.p1, 'start-ready').routing, 'straight');
});

test('the hand-drawn sequence, swimlanes and sketch hold together under tidy and automatic layout', async () => {
  const D = await modules;
  for (const id of ['sequence', 'swimlanes', 'screen-sketch']) {
    const drawing = D.exampleDiagram(id);
    assert.deepEqual(D.tidyDiagram(drawing, 'p1').operations, [], id);
    assert.deepEqual(D.diagramLayout(drawing, 'p1').operations, [], id);
    const groups = Object.values(drawing.pages.p1.objects).filter(object => object.kind === 'group');
    assert.ok(groups.length, `${id} has a group`);
  }
});
