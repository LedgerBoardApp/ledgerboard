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
  assert.deepEqual(initial.filter((entry) => entry.tickets.length).map((entry) => [entry.id, entry.tickets]), [
    ['launch-flow', ['AO-007']], ['hosting-on-azure', ['AO-004']], ['signup-reporting', ['AO-008']],
  ]);
  assert.equal(initial.filter((entry) => !entry.tickets.length).length, 3);
  for (const entry of initial) {
    const document = sample.diagram(D, entry.id);
    assert.equal(codec.readDiagram(codec.writeDiagram(document)).kind, 'editable');
    const page = document.pages[document.pageOrder[0]];
    assert.ok(render.renderPage(page, { version: 2 }).length);
    if (entry.id === 'hosting-on-azure' || entry.id === 'signup-reporting' || entry.id === 'newsletter-on-aws') {
      assert.ok(Object.values(page.objects).some((object) => object.shape?.startsWith('services.') && packs.resolveShape(object.shape)));
      if (entry.id !== 'signup-reporting') assert.ok(Object.values(page.objects).some((object) => object.shape?.startsWith(entry.id === 'newsletter-on-aws' ? 'aws-groups.' : 'azure-groups.')));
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
