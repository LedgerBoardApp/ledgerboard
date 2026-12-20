'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const modules = Promise.all([
  import('../../src/webview/diagram-catalog.mjs'),
  import('../../src/webview/diagram-document.mjs'),
  import('../../src/webview/diagram-codec.mjs'),
  import('../../src/webview/diagram-layout.mjs'),
  import('../../src/webview/diagram-tidy.mjs'),
  import('../../src/webview/diagram-edits.mjs'),
  import('../../src/webview/diagram-transaction.mjs'),
  import('../../src/webview/diagram-render.mjs'),
  import('../../src/webview/diagram-studio-store.mjs'),
]).then(entries => Object.assign({}, ...entries));

const starters = ['process', 'service', 'network', 'sequence', 'wireframe'];
const references = ['flowchart', 'swimlane', 'three-tier', 'network-zones', 'org-chart', 'decision-tree'];

function document(page, version = 2) {
  return { version, id: 'dtemplates', title: page.name, tickets: [], pages: { p1: page }, pageOrder: ['p1'] };
}

test('the template catalog groups the five starters and six searchable reference examples', async () => {
  const { diagramTemplates, diagramTemplateCatalog, searchDiagramTemplates } = await modules;
  assert.deepEqual(Object.keys(diagramTemplates), [...starters, ...references]);
  assert.deepEqual(diagramTemplateCatalog.map(item => item.id), [...starters, ...references]);
  assert.deepEqual(diagramTemplateCatalog.filter(item => item.starter).map(item => item.id), starters);
  assert.equal(new Set(diagramTemplateCatalog.filter(item => !item.starter).map(item => item.group)).size, 3);
  assert.deepEqual(searchDiagramTemplates('  DECISIONS  ').map(item => item.id), ['flowchart', 'decision-tree']);
  assert.deepEqual(searchDiagramTemplates('architecture').map(item => item.id), ['three-tier', 'network-zones']);
  assert.deepEqual(searchDiagramTemplates('swimlane').map(item => item.id), ['swimlane']);
  assert.deepEqual(searchDiagramTemplates('does not exist'), []);
  assert.deepEqual(searchDiagramTemplates(''), diagramTemplateCatalog);
  assert.throws(() => searchDiagramTemplates(null), /search/i);
});

test('each template has fixed editable objects, validates and round-trips in both versions', async () => {
  const { diagramTemplates, diagramTemplatePage, validateDiagram, writeDiagram, readDiagram, renderPage } = await modules;
  for (const id of Object.keys(diagramTemplates)) {
    for (const version of [1, 2]) {
      const page = diagramTemplatePage(id, { version });
      assert.equal(page.name, diagramTemplates[id]);
      assert.ok(page.order.length >= 5, `${id} v${version} has content`);
      assert.deepEqual(page.order, Object.keys(page.objects), `${id} v${version} has deterministic paint order`);
      assert.deepEqual(diagramTemplatePage(id, { version }), page, `${id} v${version} repeats`);
      const drawing = document(page, version);
      assert.deepEqual(validateDiagram(drawing), ['p1']);
      assert.deepEqual(readDiagram(writeDiagram(drawing)).document, drawing, `${id} v${version} round-trips`);
      assert.ok(renderPage(page, { version }).length, `${id} v${version} renders`);
      assert.equal(Object.values(page.objects).some(object => object.locked), false, `${id} stays editable`);
      if (references.includes(id)) {
        assert.ok(Object.values(page.objects).some(object => object.kind === 'arrow'), `${id} illustrates relationships`);
        if (version === 2) {
          assert.ok(Object.values(page.objects).some(object => object.kind === 'shape' && object.shape.startsWith('flowchart.')
            || object.kind === 'shape' && object.shape.startsWith('basic.')), `${id} uses a built-in pack`);
        }
      }
      page.objects[page.order[0]].text = 'changed';
      assert.notEqual(diagramTemplatePage(id, { version }).objects[page.order[0]].text, 'changed', `${id} returns fresh data`);
    }
  }
  assert.throws(() => diagramTemplatePage('toString'), /Unknown diagram template/);
});

test('the original starters keep their exact data and intentional geometry', async () => {
  const { diagramTemplatePage, isDiagramStarterPage, tidyDiagram } = await modules;
  const process = diagramTemplatePage('process');
  assert.deepEqual(process.order, ['edge1', 'edge2', 'edge3', 'start', 'check', 'done', 'review']);
  assert.deepEqual(process.objects.check, { kind: 'diamond', text: 'Ready?', box: [220, 0, 140, 60] });
  assert.deepEqual(process.objects.edge2, { kind: 'arrow', from: ['check', 'east'], to: ['done', 'west'], text: 'Yes' });
  const wireframe = diagramTemplatePage('wireframe');
  assert.deepEqual(wireframe.objects.frame, { kind: 'rect', text: '', box: [0, 0, 320, 260] });
  assert.deepEqual(wireframe.objects.submit, { kind: 'roundedRect', text: 'Continue', box: [110, 195, 170, 40],
    extensions: { 'app.ledgerboard.symbol': 'button' } });
  assert.deepEqual(diagramTemplatePage('service', { version: 2 }).objects.api, {
    kind: 'shape', shape: 'symbols.service', text: 'API service', box: [240, 0, 140, 60],
  });
  assert.equal(isDiagramStarterPage(process, 1), true);
  assert.equal(isDiagramStarterPage({ ...process, objects: Object.fromEntries(Object.entries(process.objects).reverse()) }, 1), true);
  assert.equal(isDiagramStarterPage({ ...process, name: 'Renamed' }, 1), false);
  assert.equal(isDiagramStarterPage({ ...process, objects: {} }, 1), false);
  assert.equal(isDiagramStarterPage(null), false);
  assert.equal(isDiagramStarterPage({ name: 'Process flow' }), false);
  assert.equal(isDiagramStarterPage({ name: 'Process flow', objects: {} }), false);
  const changed = { ...wireframe, objects: { ...wireframe.objects, email: { ...wireframe.objects.email, text: 'Work email' } } };
  assert.equal(isDiagramStarterPage(changed, 1), false);
  assert.ok(tidyDiagram(document(changed, 1), 'p1').operations.length, 'an edited starter uses normal tidy rules');
});

test('automatic layout and tidy leave every template unchanged, including after codec round-trips', async () => {
  const { diagramTemplates, diagramTemplatePage, diagramLayout, tidyDiagram, writeDiagram, readDiagram } = await modules;
  for (const id of Object.keys(diagramTemplates)) {
    for (const version of [1, 2]) {
      const original = document(diagramTemplatePage(id, { version }), version);
      const drawing = readDiagram(writeDiagram(original)).document;
      for (const snap of [false, true]) {
        assert.deepEqual(tidyDiagram(drawing, 'p1', [], { snap, gridSize: 20 }).operations, [], `${id} v${version}: tidy snap=${snap}`);
      }
      assert.deepEqual(diagramLayout(drawing, 'p1').operations, [], `${id} v${version}: default layout`);
      if (references.includes(id)) {
        const renamed = { ...drawing, pages: { p1: { ...drawing.pages.p1, name: 'Edited copy' } } };
        assert.deepEqual(diagramLayout(renamed, 'p1').operations, [], `${id} v${version}: geometry is naturally tidy`);
        assert.deepEqual(tidyDiagram(renamed, 'p1', [], { snap: true, gridSize: 20 }).operations, [],
          `${id} v${version}: geometry is naturally grid-aligned`);
      }
    }
  }
});

test('new diagrams get fresh IDs and template titles, and adding a page reuses the template without renaming the drawing', async () => {
  const { studioNewDocument, diagramTemplatePage, addPageEdit, applyTransaction } = await modules;
  const first = studioNewDocument({ id: 'dfirst', stem: 'Swimlane process', template: 'swimlane', ticket: 'AO-123' });
  const second = studioNewDocument({ id: 'dsecond', stem: 'Swimlane process', template: 'swimlane' });
  assert.equal(first.id, 'dfirst');
  assert.equal(second.id, 'dsecond');
  assert.equal(first.title, 'Swimlane process');
  assert.deepEqual(first.tickets, ['AO-123']);
  assert.deepEqual(first.pages.p1, diagramTemplatePage('swimlane', { version: 2 }));
  const edit = addPageEdit(first, 'decision-tree');
  const next = applyTransaction(first, edit.operations).document;
  assert.deepEqual(next.pageOrder, ['p1', 'p2']);
  assert.equal(next.title, 'Swimlane process');
  assert.deepEqual(next.pages.p2, diagramTemplatePage('decision-tree', { version: 2 }));
  assert.deepEqual(first.pageOrder, ['p1']);
});
