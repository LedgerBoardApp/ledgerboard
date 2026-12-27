const assert = require('node:assert/strict');
const { test } = require('node:test');
const model = require('../../src/webview/board-model');
const sample = require('../../src/webview/sample');

test('the isolated Website launch sample uses the exact board and validates as a Markdown bundle', () => {
  const state = sample.create();
  assert.equal(state.config.workspace.boardTitle, 'Website launch');
  assert.equal(state.config.appearance.accent, '#f56843');
  assert.deepEqual(state.historyEvents, []);
  assert.deepEqual(state.board.columns.map(({ id, label, cards }) => [id, label, cards.length]), [
    ['inbox', 'Inbox', 2], ['next', 'Next', 3], ['doing', 'Doing', 2],
    ['blocked', 'Review / Blocked', 2], ['done', 'Done', 3],
  ]);
  assert.deepEqual(state.board.columns.flatMap(({ cards }) => cards).map(({ id }) => id), [
    'AO-012', 'AO-011', 'AO-009', 'AO-008', 'AO-010', 'AO-007',
    'AO-006', 'AO-004', 'AO-005', 'AO-003', 'AO-002', 'AO-001',
  ]);
  assert.equal(model.nextCardId(state.board, state.historyEvents), 'AO-013');
  assert.deepEqual(model.buildAnalyticsOverview(state.board).critical, ['AO-009', 'AO-006']);
  assert.equal(model.validateBundleSources(state.boardSource, state.configSource, state.historySource).cardCount, 12);
  const linked = model.findCard(state.board, sample.ticketId).card;
  assert.equal(linked.title, 'Map launch flow');
  assert.equal(linked.detailValues.assignee, 'sam-lee');
  assert.equal(state.config.people.find(({ id }) => id === 'sam-lee').name, 'Sam Lee');
  assert.equal(model.findCard(state.board, 'AO-008').card.area, 'engineering');
  assert.equal(model.findCard(state.board, 'AO-004').card.detailValues.assignee, 'alex-morgan');
  assert.equal(state.boardSource.includes('Launch flow'), false);
  linked.title = 'Edited locally';
  assert.equal(model.findCard(sample.create().board, sample.ticketId).card.title, 'Map launch flow');
});

test('sample palette aliases only the original owners and never changes stored custom colors', () => {
  assert.equal(sample.color('#d65330', 'product'), 'var(--sample-amber, #d65330)');
  assert.equal(sample.color('#d65330', 'sam-lee'), 'var(--sample-warm, #d65330)');
  assert.equal(sample.color('#7857c7', 'design'), 'var(--sample-pink, #7857c7)');
  assert.equal(sample.color('#7857c7', 'alex-morgan'), 'var(--sample-purple, #7857c7)');
  assert.equal(sample.color('#3570c8', 'engineering'), 'var(--sample-blue, #3570c8)');
  assert.equal(sample.color('#1e8668', 'content'), 'var(--sample-green, #1e8668)');
  assert.equal(sample.color('#c57820', 'research'), 'var(--sample-teal, #c57820)');
  assert.equal(sample.color('#d65330', 'general'), '#d65330');
  assert.equal(sample.color('#123456', 'product'), '#123456');
  assert.equal(sample.avatar('#7857c7', 'alex-morgan'), 'var(--sample-face-lilac, #7857c7)');
  assert.equal(sample.avatar('#d65330', 'sam-lee'), 'var(--sample-face-coral, #d65330)');
  assert.equal(sample.avatar('#1e8668', 'jo-chen'), 'var(--sample-face-mint, #1e8668)');
  assert.equal(sample.avatar('#3570c8', 'mia-reyes'), 'var(--sample-face-sky, #3570c8)');
  assert.equal(sample.avatar('#123456', 'alex-morgan'), null);
  assert.equal(sample.labelFill('#d65330', 'product'), 'var(--sample-fill-amber, #d65330)');
  assert.equal(sample.labelFill('#123456', 'product'), null);
  assert.equal(sample.create().config.entities.find(({ id }) => id === 'product').color, '#d65330');
});

test('the Launch flow is an editable v2 diagram linked only to the sample ticket', async () => {
  const editor = await import('../../src/webview/diagram-editor-model.mjs');
  const transaction = await import('../../src/webview/diagram-transaction.mjs');
  const codec = await import('../../src/webview/diagram-codec.mjs');
  const routing = await import('../../src/webview/diagram-routing.mjs');
  const render = await import('../../src/webview/diagram-render.mjs');
  const diagram = sample.diagram({ ...editor, ...transaction });
  assert.equal(diagram.version, 2);
  assert.equal(diagram.id, 'launch-flow');
  assert.equal(diagram.title, 'Launch flow');
  assert.equal(sample.linkedTitle, 'Launch flow');
  assert.deepEqual(diagram.tickets, ['AO-007']);
  const page = diagram.pages[diagram.pageOrder[0]];
  assert.deepEqual(page.order, ['start', 'ready', 'launch', 'refine', 'start-ready', 'ready-launch', 'ready-refine', 'refine-start']);
  assert.deepEqual(page.objects['ready-launch'].from, ['ready', 'east']);
  assert.deepEqual(page.objects['ready-refine'].from, ['ready', 'south']);
  assert.deepEqual(page.objects['refine-start'].to, ['start', 'south']);
  assert.deepEqual(page.objects.start.box, [37, 60, 104, 52]);
  assert.equal(page.objects['ready-launch'].text, 'Yes');
  assert.equal(page.objects['ready-refine'].text, 'No');
  for (const id of ['start-ready', 'ready-launch', 'ready-refine', 'refine-start']) {
    assert.equal(page.objects[id].style.stroke, undefined, `${id} uses the canvas theme wire`);
    assert.equal(page.objects[id].style.textColor, undefined, `${id} uses the canvas theme ink`);
  }
  const downward = routing.connectorGeometry(page, 'ready-refine');
  const label = render.connectorLabelBox(page, 'ready-refine');
  assert.equal(downward.points.length, 2, 'the downward connector stays straight');
  assert.ok(label.x > downward.label.x, 'No sits beside the downward connector');
  assert.ok(label.y + label.height / 2 > page.objects.ready.box[1] + page.objects.ready.box[3]
    && label.y + label.height / 2 < page.objects.refine.box[1], 'No is between Ready and Refine');
  assert.equal(codec.readDiagram(codec.writeDiagram(diagram)).kind, 'editable');
  const edited = transaction.applyTransaction(diagram, [
    { op: 'putObject', page: diagram.pageOrder[0], id: 'extra', object: { kind: 'rect', box: [0, 0, 60, 40], text: 'Editable' } },
    { op: 'setOrder', page: diagram.pageOrder[0], order: [...page.order, 'extra'] },
  ]).document;
  assert.equal(edited.pages[diagram.pageOrder[0]].objects.extra.text, 'Editable');
  assert.equal(sample.diagram({ ...editor, ...transaction }).pages[diagram.pageOrder[0]].objects.extra, undefined);
});

test('sample diagrams are real, use original services and keep edits and links in the preview', async () => {
  const editor = await import('../../src/webview/diagram-editor-model.mjs');
  const transaction = await import('../../src/webview/diagram-transaction.mjs');
  const codec = await import('../../src/webview/diagram-codec.mjs');
  const packs = await import('../../src/webview/diagram-packs.mjs');
  const render = await import('../../src/webview/diagram-render.mjs');
  const D = { ...editor, ...transaction };
  const initial = sample.diagrams();
  assert.deepEqual(initial.map((entry) => entry.id), ['launch-flow', 'hosting-on-azure', 'signup-flow', 'signup-reporting',
    'newsletter-on-aws', 'company-network', 'site-map']);
  assert.deepEqual(initial.filter((entry) => entry.tickets.length).map((entry) => [entry.id, entry.tickets]), [
    ['launch-flow', ['AO-007']], ['hosting-on-azure', ['AO-004']], ['signup-reporting', ['AO-008']],
  ]);
  assert.equal(initial.filter((entry) => !entry.tickets.length).length, 4);
  for (const entry of initial) {
    const document = sample.diagram(D, entry.id);
    assert.equal(codec.readDiagram(codec.writeDiagram(document)).kind, 'editable');
    const page = document.pages[document.pageOrder[0]];
    assert.ok(render.renderPage(page, { version: 2 }).length);
    if (entry.id === 'hosting-on-azure' || entry.id === 'signup-reporting' || entry.id === 'newsletter-on-aws') {
      assert.ok(Object.values(page.objects).some((object) => object.shape?.startsWith('services.') && packs.resolveShape(object.shape)));
      if (entry.id !== 'signup-reporting') assert.ok(Object.values(page.objects).some((object) => object.shape?.startsWith('cloud-boundaries.')));
    }
  }
  const newFile = sample.newDiagram('A new ticket picture', 'AO-010');
  assert.deepEqual(sample.diagrams().find((entry) => entry.id === newFile.id).tickets, ['AO-010']);
  sample.setTickets(newFile.id, ['AO-010', 'AO-011']);
  const next = sample.diagram(D, newFile.id);
  assert.deepEqual(next.tickets, ['AO-010', 'AO-011']);
  sample.remember({ ...next, title: 'Edited in the preview' });
  assert.equal(sample.diagram(D, newFile.id).title, 'Edited in the preview');
});

test('new sample diagrams clone starting points into independent editable documents', async () => {
  const editor = await import('../../src/webview/diagram-editor-model.mjs');
  const transaction = await import('../../src/webview/diagram-transaction.mjs');
  const examples = await import('../../src/webview/diagram-examples.mjs');
  const D = { ...editor, ...transaction };
  const original = examples.exampleDiagram('hosting-on-gcp');
  const file = sample.newDiagram('A copied Google drawing', 'AO-010', { document: original });
  const copied = sample.diagram(D, file.id);
  assert.notEqual(copied.id, original.id);
  assert.equal(copied.title, 'A copied Google drawing');
  assert.deepEqual(copied.tickets, ['AO-010']);
  assert.deepEqual(copied.pages, original.pages);
  copied.pages.p1.objects.visitors.text = 'Changed';
  assert.equal(sample.diagram(D, file.id).pages.p1.objects.visitors.text, 'Visitors');
  assert.equal(original.pages.p1.objects.visitors.text, 'Visitors');
  assert.equal(sample.diagrams().find((entry) => entry.id === file.id).name, 'A copied Google drawing.ledgerdraw');
  const first = sample.newDiagram('Empty one');
  const second = sample.newDiagram('Empty two');
  const empty = sample.diagram(D, first.id);
  empty.pages.p1.order.push('local');
  assert.deepEqual(sample.diagram(D, second.id).pages.p1, { name: 'Page 1', objects: {}, order: [] });
});

test('the sample, landing and starters share every approved drawing and aligned service labels', async () => {
  const examples = await import('../../src/webview/diagram-examples.mjs');
  const transaction = await import('../../src/webview/diagram-transaction.mjs');
  const packs = await import('../../src/webview/diagram-packs.mjs');
  const basic = await import('../../src/webview/diagram-pack-basic.mjs');
  const render = await import('../../src/webview/diagram-render.mjs');
  const geometry = await import('../../src/webview/diagram-geometry.mjs');
  const D = { ...transaction, ...examples, ...packs, ...basic, ...render, ...geometry };
  assert.deepEqual(examples.exampleIds(), ['launch-flow', 'signup-flow', 'site-map', 'hosting-on-azure', 'hosting-on-aws',
    'hosting-on-gcp', 'signup-reporting', 'newsletter-on-aws', 'company-network', 'aks-baseline', 'chat-with-data', 'three-tier']);
  for (const id of ['missing', 'toString']) {
    assert.equal(examples.exampleTitle(id), undefined);
    assert.equal(examples.exampleObjects(id), undefined);
    assert.equal(examples.exampleDiagram(id), undefined);
  }
  assert.deepEqual(examples.exampleDiagram('site-map'), sample.diagram(D, 'site-map'));
  for (const id of examples.exampleIds()) {
    const document = sample.diagram(D, id);
    const page = document.pages.p1;
    assert.deepEqual(page.objects, examples.exampleObjects(id).objects);
    assert.deepEqual(page.order, examples.exampleObjects(id).order ?? Object.keys(page.objects));
    assert.equal(document.title, examples.exampleTitle(id));
    assert.ok(render.renderPage(page, { version: 2 }).length);
    for (const object of Object.values(page.objects)) {
      if (object.kind !== 'shape' || !object.shape.startsWith('services.')) continue;
      assert.deepEqual(object.box.slice(2), [object.text.split('\n')[1]?.length > 19 ? 136 : 112, 104]);
      assert.ok(object.text.split('\n').length <= 2);
      const box = packs.shapeGeometry(object.shape, ...object.box.slice(2)).textBox;
      const layout = render.layoutText(object.text, { width: box.width, height: box.height, fontSize: object.style.fontSize, fontWeight: object.style.fontWeight });
      assert.deepEqual(layout.lines.map(({ text }) => text), object.text.split('\n'), `${id}: ${object.text}`);
      assert.equal(layout.overflow, false);
    }
  }
  const azure = sample.diagram(D, 'hosting-on-azure').pages.p1;
  assert.deepEqual(azure.objects.api.box, [558, 190, 112, 104]);
  assert.deepEqual(azure.objects.gateway.text.split('\n'), ['Public API', 'API Management']);
  assert.equal(azure.objects.net.shape, 'cloud-boundaries.azure-virtual-network');
  assert.equal(packs.resolveShape(azure.objects.net.shape).style.stroke, '#2b88d8');
  assert.equal(packs.resolveShape(azure.objects.net.shape).style.dash, 'dashed');
  assert.equal(azure.objects['net-secrets'].style.dash, 'dashed');
  assert.equal(azure.objects['net-monitor'].style.dash, 'dashed');
  assert.equal(azure.objects['net-secrets'].style.stroke, '#85808f');
  assert.equal(azure.objects.all.kind, 'shape');
  assert.equal(azure.objects.all.shape, 'cloud-boundaries.azure-resource-group');
  assert.equal(packs.resolveShape(azure.objects.all.shape).style.fill, undefined);
  assert.equal(azure.objects.all.style.strokeWidth, 1.5);
  assert.equal(azure.objects.all.style.cornerRadius, undefined);
  assert.equal(azure.objects.all.style.fontSize, 13);
  const signup = sample.diagram(D, 'signup-flow').pages.p1.objects;
  assert.equal(signup['email-ok'].bends, undefined);
  assert.equal(signup['ok-hello'].bends, undefined);
  for (const id of ['ok-hello', 'ok-fix']) {
    assert.equal(signup[id].style.fontSize, 14);
    assert.equal(signup[id].style.fontFamily, 'sans');
    assert.equal(signup[id].style.fontStyle, undefined);
  }
  for (const id of ['hosting-on-azure', 'hosting-on-aws', 'hosting-on-gcp']) {
    const drawing = sample.diagram(D, id).pages.p1.objects;
    const gateway = D.nodeEndpoint(drawing.gateway, 'east');
    const pages = D.nodeEndpoint(drawing.pages, 'west');
    const midpoint = Math.round((gateway.x + drawing.net.box[0]) / 2);
    assert.deepEqual([gateway.x, gateway.y, pages.x, pages.y, midpoint], [442, 222, 578, 80, 480]);
    assert.deepEqual(drawing['gateway-pages'].bends, [[midpoint, gateway.y], [midpoint, pages.y]]);
    assert.ok(midpoint < drawing.net.box[0]);
    assert.equal(drawing['gateway-pages'].style.routing, 'elbow');
  }
  const aws = sample.diagram(D, 'hosting-on-aws').pages.p1.objects;
  const gcp = sample.diagram(D, 'hosting-on-gcp').pages.p1.objects;
  assert.equal(packs.resolveShape(aws.app.shape).style.stroke, '#00a4a6');
  assert.equal(packs.resolveShape(aws.data.shape).style.stroke, '#00a4a6');
  assert.equal(packs.resolveShape(gcp.net.shape).style.stroke, '#4285f4');
  assert.equal(packs.resolveShape(gcp.app.shape).style.stroke, '#34a853');
  assert.equal(packs.resolveShape(gcp.data.shape).style.stroke, '#34a853');
});
