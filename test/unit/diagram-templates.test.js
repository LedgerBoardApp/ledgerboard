'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const modules = Promise.all([
  import('../../src/webview/diagram-catalog.mjs'),
  import('../../src/webview/diagram-examples.mjs'),
  import('../../src/webview/diagram-document.mjs'),
  import('../../src/webview/diagram-codec.mjs'),
  import('../../src/webview/diagram-layout.mjs'),
  import('../../src/webview/diagram-tidy.mjs'),
  import('../../src/webview/diagram-edits.mjs'),
  import('../../src/webview/diagram-transaction.mjs'),
  import('../../src/webview/diagram-render.mjs'),
  import('../../src/webview/diagram-studio-store.mjs'),
]).then(entries => Object.assign({}, ...entries));

function document(page, version = 2) {
  return { version, id: 'dtemplates', title: page.name, tickets: [], pages: { p1: page }, pageOrder: ['p1'] };
}

function legacy(name, objects, order = Object.keys(objects)) {
  return { name, objects, order };
}

function oldPages(version) {
  const symbol = (id, kind, box, text) => ({ kind: version === 2 ? 'shape' : kind, box, text,
    ...(version === 2 ? { shape: `symbols.${id}` } : { extensions: { 'app.ledgerboard.symbol': id } }) });
  const rect = (box, text) => ({ kind: 'rect', box, text });
  const line = (from, to, text, kind = 'arrow', style) => ({ kind, from, to, ...(text ? { text } : {}), ...(style ? { style } : {}) });
  return {
    process: legacy('Process flow', {
      edge1: line(['start', 'east'], ['check', 'west']), edge2: line(['check', 'east'], ['done', 'west'], 'Yes'),
      edge3: line(['check', 'south'], ['review', 'north'], 'No'), start: { kind: 'ellipse', box: [0, 0, 140, 60], text: 'Start' },
      check: { kind: 'diamond', box: [220, 0, 140, 60], text: 'Ready?' },
      done: { kind: 'roundedRect', box: [440, 0, 140, 60], text: 'Complete' }, review: rect([220, 130, 140, 60], 'Review'),
    }),
    service: legacy('Service map', {
      edge1: line(['client', 'east'], ['api', 'west']), edge2: line(['api', 'east'], ['data', 'west']),
      edge3: line(['api', 'south'], ['queue', 'north']), client: rect([0, 0, 140, 60], 'Client'),
      api: symbol('service', 'roundedRect', [240, 0, 140, 60], 'API service'), data: symbol('store', 'rect', [480, 0, 140, 60], 'Data store'),
      queue: symbol('service', 'roundedRect', [240, 140, 140, 60], 'Worker'),
    }),
    network: legacy('Network sketch', {
      edge1: line(['gateway', 'west'], ['office', 'north'], '', 'line'), edge2: line(['gateway', 'east'], ['guest', 'north'], '', 'line'),
      gateway: symbol('router', 'rect', [210, 0, 140, 60], 'Gateway'), office: rect([0, 140, 140, 60], 'Office subnet'),
      guest: rect([420, 140, 140, 60], 'Guest subnet'),
    }),
    sequence: legacy('Simple sequence', {
      edge1: line(['client', 'south'], [70, 260], '', 'line', { dash: 'dashed' }),
      edge2: line(['service', 'south'], [370, 260], '', 'line', { dash: 'dashed' }),
      edge3: line([70, 110], [370, 110], 'Request'), edge4: line([370, 185], [70, 185], 'Response'),
      client: rect([0, 0, 140, 60], 'Client'), service: symbol('service', 'roundedRect', [300, 0, 140, 60], 'Service'),
    }),
    wireframe: legacy('Low-fidelity wireframe', {
      frame: rect([0, 0, 320, 260], ''), header: { kind: 'text', box: [40, 20, 240, 36], text: 'Sign in' },
      email: symbol('input', 'rect', [40, 75, 240, 40], 'Email'), password: symbol('input', 'rect', [40, 135, 240, 40], 'Password'),
      submit: symbol('button', 'roundedRect', [110, 195, 170, 40], 'Continue'),
    }),
  };
}

test('the one starting-point list gives fresh, editable, renderable pages', async () => {
  const { diagramStartingPoints, diagramStartingPage, validateDiagram, writeDiagram, readDiagram, renderPage } = await modules;
  assert.equal(diagramStartingPoints.length, 16);
  assert.deepEqual(diagramStartingPage('blank'), { name: 'Page 1', objects: {}, order: [] });
  for (const choice of diagramStartingPoints) {
    const page = diagramStartingPage(choice.id);
    assert.equal(page.name, choice.name);
    assert.ok(page.order.length >= 5, choice.id);
    assert.deepEqual(page.order, [...new Set(page.order)], choice.id);
    assert.deepEqual(diagramStartingPage(choice.id), page, choice.id);
    const drawing = document(page);
    assert.deepEqual(validateDiagram(drawing), ['p1']);
    assert.deepEqual(readDiagram(writeDiagram(drawing)).document, drawing, choice.id);
    assert.ok(renderPage(page, { version: 2 }).length, choice.id);
    assert.equal(Object.values(page.objects).some(object => object.locked), false, choice.id);
    const first = page.order[0];
    page.objects[first].text = 'changed';
    assert.notEqual(diagramStartingPage(choice.id).objects[first].text, 'changed', choice.id);
  }
  assert.throws(() => diagramStartingPage('toString'), /Unknown diagram template or starting point/);
});

test('starting points also produce valid legacy pages without a cycle or version-two fields', async () => {
  const { diagramStartingPoints, diagramStartingPage, validateDiagram } = await modules;
  for (const choice of diagramStartingPoints) {
    const page = diagramStartingPage(choice.id, { version: 1 });
    assert.deepEqual(validateDiagram(document(page, 1)), ['p1'], choice.id);
    assert.ok(Object.values(page.objects).every(object => !object.shape && !object.style?.routing && !object.style?.cornerRadius), choice.id);
  }
  const flow = diagramStartingPage('launch-flow', { version: 1 });
  assert.equal(flow.objects['refine-start'].kind, 'line');
  assert.equal(flow.objects['refine-start'].style.arrowhead, 'end');
});

test('untouched legacy template files retain their exact geometry in both versions', async () => {
  const { isDiagramStarterPage, tidyDiagram, diagramLayout, readDiagram, writeDiagram } = await modules;
  for (const version of [1, 2]) {
    for (const [id, page] of Object.entries(oldPages(version))) {
      const drawing = document(page, version);
      const restored = readDiagram(writeDiagram(drawing)).document;
      assert.deepEqual(restored, drawing, `${id} v${version}`);
      assert.equal(isDiagramStarterPage(restored.pages.p1, version), true, `${id} v${version}`);
      assert.equal(isDiagramStarterPage({ ...page, objects: Object.fromEntries(Object.entries(page.objects).reverse()) }, version), true);
      assert.deepEqual(tidyDiagram(restored, 'p1', [], { snap: true }).operations, [], `${id} v${version}`);
      assert.deepEqual(diagramLayout(restored, 'p1').operations, [], `${id} v${version}`);
      assert.equal(isDiagramStarterPage({ ...page, name: 'Renamed' }, version), false);
    }
  }
  assert.equal(isDiagramStarterPage(null), false);
  assert.equal(isDiagramStarterPage({ name: 'Process flow' }), false);
  const wireframe = oldPages(1).wireframe;
  const changed = { ...wireframe, objects: { ...wireframe.objects, email: { ...wireframe.objects.email, text: 'Work email' } } };
  assert.equal(isDiagramStarterPage(changed, 1), false);
  assert.ok(tidyDiagram(document(changed, 1), 'p1').operations.length, 'an edited legacy page uses normal tidy rules');
});

test('a new drawing and a new page use the chosen starting point without renaming the document', async () => {
  const { studioNewDocument, diagramStartingPage, addPageEdit, applyTransaction } = await modules;
  const first = studioNewDocument({ id: 'dfirst', stem: 'Swimlanes', template: 'swimlanes', ticket: 'AO-123' });
  const second = studioNewDocument({ id: 'dsecond', stem: 'Swimlanes', template: 'swimlanes' });
  assert.equal(first.id, 'dfirst');
  assert.equal(second.id, 'dsecond');
  assert.equal(first.title, 'Swimlanes');
  assert.deepEqual(first.tickets, ['AO-123']);
  assert.deepEqual(first.pages.p1, diagramStartingPage('swimlanes'));
  const next = applyTransaction(first, addPageEdit(first, 'decision-tree').operations).document;
  assert.deepEqual(next.pageOrder, ['p1', 'p2']);
  assert.equal(next.title, 'Swimlanes');
  assert.deepEqual(next.pages.p2, diagramStartingPage('decision-tree'));
  assert.deepEqual(first.pageOrder, ['p1']);
  assert.deepEqual(applyTransaction(next, addPageEdit(next, 'blank').operations).document.pages.p3,
    { name: 'Page 3', objects: {}, order: [] });
});
