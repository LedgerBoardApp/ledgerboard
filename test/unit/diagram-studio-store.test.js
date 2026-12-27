'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { checkoutDiagram, drawingDiagram } = require('../fixtures/diagram-fixtures.js');

const modules = Promise.all([
  import('../../src/webview/diagram-studio-store.mjs'),
  import('../../src/webview/diagram-editor-model.mjs'),
  import('../../src/webview/diagram-transaction.mjs'),
  import('../../src/webview/diagram-layers.mjs'),
  import('../../src/webview/diagram-codec.mjs'),
  import('../../src/webview/diagram-diff.mjs'),
  import('../../src/webview/diagram-edits.mjs'),
  import('../../src/webview/diagram-document.mjs'),
]).then(([studio, editorModel, transaction, layers, codec, diff, edits, documentModel]) => ({
  ...studio, ...editorModel, ...transaction, ...layers, ...codec, ...diff, ...edits, ...documentModel,
}));

const v2Checkout = () => ({ ...checkoutDiagram(), version: 2 });

function withLayers(document, pageId, list) {
  const page = document.pages[pageId];
  return {
    ...document,
    pages: { ...document.pages, [pageId]: { ...page, extensions: { ...page.extensions, 'app.ledgerboard.layers': list } } },
  };
}

test('settings keep valid values and ignore unknown keys or out-of-range numbers', async () => {
  const { normalizeStudioSettings, studioDefaultSettings } = await modules;
  assert.deepEqual(normalizeStudioSettings(null), studioDefaultSettings);
  const next = normalizeStudioSettings({ grid: false, snap: 'yes', guides: false, gridSize: 8, theme: 'dark', other: 1 });
  assert.deepEqual(next, { grid: false, snap: true, guides: false, gridSize: 8, theme: 'dark', facingPorts: false, minimap: false });
  assert.equal(normalizeStudioSettings({ facingPorts: true }, next).facingPorts, true);
  assert.equal(normalizeStudioSettings({ facingPorts: 'true' }, next).facingPorts, false);
  assert.equal(normalizeStudioSettings({ minimap: true }, next).minimap, true);
  assert.equal(normalizeStudioSettings({ minimap: 'true' }, next).minimap, false);
  assert.ok(Object.isFrozen(next));
  assert.equal(normalizeStudioSettings({ gridSize: 2 }, next).gridSize, 8);
  assert.equal(normalizeStudioSettings({ gridSize: 201 }, next).gridSize, 8);
  assert.equal(normalizeStudioSettings({ gridSize: 7.5 }, next).gridSize, 8);
  assert.equal(normalizeStudioSettings({ theme: 'sepia' }, next).theme, 'dark');
});

test('remembered styles keep known keys, drop cleared ones and apply only where a kind uses them', async () => {
  const { studioRememberStyle, studioStyleFor } = await modules;
  const defaults = studioRememberStyle({ fill: '#fff' }, {
    stroke: '#111', fill: null, routing: 'elbow', fontSize: 20, cornerRadius: 6, unknown: 1, strokeWidth: undefined,
  });
  assert.deepEqual(defaults, { stroke: '#111', routing: 'elbow', fontSize: 20, cornerRadius: 6 });
  assert.ok(Object.isFrozen(defaults));
  assert.deepEqual(studioRememberStyle(defaults, undefined), defaults);

  assert.deepEqual(studioStyleFor('rect', defaults), { stroke: '#111', fontSize: 20, cornerRadius: 6 });
  assert.deepEqual(studioStyleFor('arrow', defaults, { stroke: null, arrowEnd: 'none' }),
    { routing: 'elbow', fontSize: 20, arrowEnd: 'none' });
  assert.deepEqual(studioStyleFor('line', { fill: '#fff', dash: 'dotted' }), { dash: 'dotted' });
  assert.deepEqual(studioStyleFor('ink', { ...defaults, textColor: '#000', fill: '#eee' }), { stroke: '#111' });
  assert.deepEqual(studioStyleFor('text', { ...defaults, textColor: '#000', opacity: 0.5 }),
    { fontSize: 20, textColor: '#000', opacity: 0.5 });
  assert.equal(studioStyleFor('rect', { routing: 'curve', stroke: null }), undefined);
  assert.equal(studioStyleFor('rect', undefined, undefined), undefined);
});

test('new shapes and arrows use modern styles without changing plain pages or chosen defaults', async () => {
  const { studioStyleFor } = await modules;
  const modern = { objects: {} };
  const plain = { objects: { old: { kind: 'rect', box: [0, 0, 120, 60], style: { stroke: '#111', fill: '#fff' } } } };
  assert.deepEqual(studioStyleFor('rect', {}, undefined, modern), {
    fill: '#ffffff', stroke: '#2c2941', strokeWidth: 2, textColor: '#272437', fontSize: 16, fontWeight: 'bold', cornerRadius: 8,
  });
  assert.deepEqual(studioStyleFor('arrow', {}, undefined, modern), { strokeWidth: 2, arrowEnd: 'arrow', routing: 'elbow', cornerRadius: 8 });
  assert.equal(studioStyleFor('rect', {}, undefined, plain), undefined);
  assert.equal(studioStyleFor('arrow', {}, undefined, plain), undefined);
  assert.equal(studioStyleFor('rect', { strokeWidth: 4, fontWeight: 'normal' }, undefined, modern).strokeWidth, 4);
  assert.equal(studioStyleFor('rect', { strokeWidth: 4, fontWeight: 'normal' }, undefined, modern).fontWeight, 'normal');
  assert.equal(studioStyleFor('rect', {}, { fill: '#123456' }, modern).fill, '#123456');
  assert.equal(studioStyleFor('shape', {}, undefined, modern, 'services.container').fontSize, 12);
  assert.deepEqual(studioStyleFor('shape', {}, undefined, modern, 'cloud-boundaries.azure-virtual-network'), {
    strokeWidth: 1.5, fontSize: 13, fontWeight: 'bold',
  });
  assert.deepEqual(studioStyleFor('shape', {}, undefined, modern, 'basic.frame'), { fontWeight: 'bold' });
  assert.equal(studioStyleFor('shape', {}, undefined, modern, 'diamond').fill, '#ddd5ff');
  assert.equal(studioStyleFor('shape', {}, undefined, modern, 'annotation.note').fill, '#ffe298');
  assert.deepEqual(studioStyleFor('line', {}, undefined, modern), { strokeWidth: 2 });
  assert.equal(studioStyleFor('ink', {}, undefined, modern), undefined);
  assert.equal(studioStyleFor('text', {}, undefined, modern), undefined);
  assert.equal(studioStyleFor('rect', {}, undefined, { objects: { service: { kind: 'shape', shape: 'services.container' } } }).strokeWidth, 2);
  assert.equal(studioStyleFor('rect', {}, undefined, { objects: { label: { kind: 'text' } } }).strokeWidth, 2);
  assert.equal(studioStyleFor('rect', {}, undefined, { objects: { frame: { kind: 'shape', shape: 'basic.frame' } } }).strokeWidth, 2);
  assert.equal(studioStyleFor('rect', {}, undefined, { objects: { line: { kind: 'arrow' } } }).strokeWidth, 2);
  assert.equal(studioStyleFor('rect', {}, undefined, { objects: { missing: { kind: 'shape', shape: 'missing.pack' } } }), undefined);
  assert.equal(studioStyleFor('rect', {}, undefined, { objects: { missing: { kind: 'shape', style: { strokeWidth: 2, fontSize: 16, fontWeight: 'bold' } } } }).strokeWidth, 2);
  assert.equal(studioStyleFor('rect', {}, undefined, {}).strokeWidth, 2, 'an empty page record has the same modern baseline');
});

test('a page is plain only when most ordinary shapes lack their own outline width', async () => {
  const { studioStyleFor } = await modules;
  const plain = { kind: 'rect', style: {} };
  const explicit = { kind: 'rect', style: { strokeWidth: 2, fontSize: 16, fontWeight: 'bold' } };
  const small = { kind: 'rect', style: { strokeWidth: 2, fontSize: 12 } };
  const wide = { kind: 'rect', style: { strokeWidth: 4 } };
  const page = (...objects) => ({ objects: Object.fromEntries(objects.map((object, index) => [index, object])) });
  assert.equal(studioStyleFor('rect', {}, undefined, page(explicit, small)).strokeWidth, 2);
  assert.equal(studioStyleFor('arrow', {}, undefined, page(explicit, small)).arrowEnd, 'arrow');
  assert.equal(studioStyleFor('rect', {}, undefined, page(plain, explicit, small)).strokeWidth, 2);
  assert.equal(studioStyleFor('rect', {}, undefined, page(plain, wide, small)).strokeWidth, 2);
  assert.equal(studioStyleFor('rect', {}, undefined, page(plain, plain, small)), undefined);
  assert.equal(studioStyleFor('arrow', {}, undefined, page(plain, plain, small)), undefined);
  assert.equal(studioStyleFor('rect', {}, undefined, page(plain, explicit)).strokeWidth, 2);
});

test('dot copies preserve the source style unless the person explicitly chose a default', async () => {
  const { studioCloneStyle } = await modules;
  const source = { fill: '#123456', strokeWidth: 3, fontWeight: 'normal', cornerRadius: 12 };
  assert.deepEqual(studioCloneStyle('rect', source, {}), source);
  assert.deepEqual(studioCloneStyle('rect', source, { strokeWidth: 4, fill: null }), { ...source, strokeWidth: 4 });
  assert.deepEqual(studioCloneStyle('rect', undefined, { fill: '#ffffff' }), { fill: '#ffffff' });
});

test('recent shapes stay unique, newest first and within the limit, and stored lists are sanitised', async () => {
  const { studioPushRecent, studioReadRecent, studioRecentLimit } = await modules;
  let list = Object.freeze([]);
  for (let index = 0; index < studioRecentLimit + 3; index++) list = studioPushRecent(list, `shape.${index}`);
  assert.equal(list.length, studioRecentLimit);
  assert.equal(list[0], `shape.${studioRecentLimit + 2}`);
  list = studioPushRecent(list, 'shape.5');
  assert.equal(list[0], 'shape.5');
  assert.equal(list.filter(item => item === 'shape.5').length, 1);
  assert.equal(studioPushRecent(list, ''), list);
  assert.equal(studioPushRecent(list, 3), list);
  assert.deepEqual(studioPushRecent([], 'a', 1), ['a']);

  assert.deepEqual(studioReadRecent('["rect","rect",4,"","ellipse","' + 'x'.repeat(201) + '"]'), ['rect', 'ellipse']);
  assert.deepEqual(studioReadRecent('{"rect":1}'), []);
  assert.deepEqual(studioReadRecent('not json'), []);
  assert.equal(studioReadRecent(JSON.stringify(Array.from({ length: 20 }, (_, index) => `s${index}`))).length, studioRecentLimit);
});

test('selection upkeep drops missing, hidden and duplicate IDs and compares order', async () => {
  const { studioPruneSelection, studioSameSelection } = await modules;
  const document = withLayers(v2Checkout(), 'p1', [{ id: 'base', name: 'Base' }, { id: 'hidden', name: 'Hidden', hidden: true }]);
  document.pages.p1.objects.b = { ...document.pages.p1.objects.b, extensions: { 'app.ledgerboard.layers': 'hidden' } };
  const page = document.pages.p1;
  assert.deepEqual(studioPruneSelection(page, ['a', 'a', 'gone', 'b', 7, 'e']), ['a']);
  assert.deepEqual(studioPruneSelection(null, ['a']), []);
  assert.deepEqual(studioPruneSelection(page, 'a'), []);
  const grouped = drawingDiagram().pages.main;
  assert.deepEqual(studioPruneSelection(grouped, ['a', 'pen', 'inner', 'note', 'frame', 'e1']), ['frame', 'pen', 'e1'],
    'group members reduce to their outermost group');
  const hiddenFrame = withLayers(drawingDiagram(), 'main', [{ id: 'base', name: 'Base' }, { id: 'off', name: 'Off', hidden: true }])
    .pages.main;
  hiddenFrame.objects.frame = { ...hiddenFrame.objects.frame, extensions: { 'app.ledgerboard.layers': 'off' } };
  assert.deepEqual(studioPruneSelection(hiddenFrame, ['a', 'note']), ['inner', 'note'],
    'a hidden group does not hold its visible members');
  assert.equal(studioSameSelection(['a', 'b'], ['a', 'b']), true);
  assert.equal(studioSameSelection(['a', 'b'], ['b', 'a']), false);
  assert.equal(studioSameSelection(['a'], ['a', 'b']), false);
});

test('only top-level visible objects are selectable on their own', async () => {
  const { studioSelectableIds } = await modules;
  const page = drawingDiagram().pages.main;
  const selectable = studioSelectableIds(page);
  for (const member of ['inner', 'note', 'a', 'b']) assert.equal(selectable.includes(member), false, member);
  assert.ok(selectable.includes('frame'));
  assert.ok(selectable.includes('e1'));
  assert.ok(selectable.includes('c'), 'a locked layer still shows its objects');
});

test('stepping the selection walks shapes in reading order, then other objects, and wraps', async () => {
  const { studioStepSelection } = await modules;
  const page = v2Checkout().pages.p1;
  assert.deepEqual(studioStepSelection(page, [], 1), ['a']);
  assert.deepEqual(studioStepSelection(page, [], -1), ['e']);
  assert.deepEqual(studioStepSelection(page, ['a'], 1), ['b']);
  assert.deepEqual(studioStepSelection(page, ['b'], 1), ['e']);
  assert.deepEqual(studioStepSelection(page, ['e'], 1), ['a']);
  assert.deepEqual(studioStepSelection(page, ['a'], -1), ['e']);
  assert.deepEqual(studioStepSelection(page, ['gone'], 1), ['a']);
  assert.deepEqual(studioStepSelection({ name: 'Empty', objects: {}, order: [] }, [], 1), []);
  const grouped = drawingDiagram().pages.main;
  const walk = [];
  let selection = [];
  for (let index = 0; index < 12; index++) walk.push((selection = studioStepSelection(grouped, selection, 1))[0]);
  assert.deepEqual(walk, ['frame', 'c', 'd', 'r', 'e1', 'e2', 'e3', 'e4', 'e5', 'pen', 'frame', 'c'],
    'a group is one stop, reached at its first shape, and its members are never selected alone');
  assert.deepEqual(studioStepSelection(grouped, ['frame'], -1), ['pen']);
  assert.deepEqual(studioStepSelection(grouped, ['note'], 1), ['c'], 'a member steps on from its group');
});

test('history records selection meta beside each step, follows undo and redo and trims with the edit history', async () => {
  const { createStudioHistory, studioCommit, studioUndo, studioRedo, studioHistoryState, historyLimit } = await modules;
  const history = createStudioHistory();
  const start = v2Checkout();
  assert.deepEqual(studioHistoryState(history), { canUndo: false, canRedo: false });
  assert.equal(studioUndo(history, start), null);
  assert.equal(studioRedo(history, start), null);

  const meta = { before: { pageId: 'p1', selection: ['a'] }, after: { pageId: 'p1', selection: ['a'] } };
  const renamed = studioCommit(history, start, [{ op: 'putObject', page: 'p1', id: 'a', object: { ...start.pages.p1.objects.a, text: 'Pay' } }], meta);
  assert.equal(renamed.pages.p1.objects.a.text, 'Pay');
  assert.deepEqual(studioHistoryState(history), { canUndo: true, canRedo: false });

  const undone = studioUndo(history, renamed);
  assert.equal(undone.document.pages.p1.objects.a.text, 'Checkout');
  assert.equal(undone.meta, meta);
  assert.deepEqual(studioHistoryState(history), { canUndo: false, canRedo: true });
  const redone = studioRedo(history, undone.document);
  assert.equal(redone.document.pages.p1.objects.a.text, 'Pay');
  assert.equal(redone.meta, meta);

  studioUndo(history, redone.document);
  studioCommit(history, start, [{ op: 'setMetadata', metadata: { title: 'Other', tickets: [] } }], meta);
  assert.deepEqual(studioHistoryState(history), { canUndo: true, canRedo: false });

  let document = start;
  for (let index = 0; index <= historyLimit + 1; index++) {
    document = studioCommit(history, document, [{ op: 'setMetadata', metadata: { title: `T${index}`, tickets: [] } }], { index });
  }
  assert.equal(history.undoMeta.length, history.edits.undo.length);
  assert.equal(history.undoMeta.at(-1).index, historyLimit + 1);
});

test('duplicating a page copies its objects and layers right after it with a unique name', async () => {
  const { studioDuplicatePageEdit, applyTransaction, limitsV2 } = await modules;
  const document = drawingDiagram();
  const first = studioDuplicatePageEdit(document, 'main');
  assert.equal(first.pageId, 'p1');
  assert.deepEqual(first.select, []);
  const once = applyTransaction(document, first.operations).document;
  assert.deepEqual(once.pageOrder, ['main', 'p1', 'second']);
  assert.equal(once.pages.p1.name, 'Main copy');
  assert.deepEqual(once.pages.p1.objects, document.pages.main.objects);
  assert.deepEqual(once.pages.p1.extensions, document.pages.main.extensions);

  const twice = applyTransaction(once, studioDuplicatePageEdit(once, 'main').operations).document;
  assert.equal(twice.pages.p2.name, 'Main copy 2');
  const thrice = applyTransaction(twice, studioDuplicatePageEdit(twice, 'main').operations).document;
  assert.equal(thrice.pages.p3.name, 'Main copy 3');

  assert.throws(() => studioDuplicatePageEdit(document, 'missing'), /Unknown page missing/);
  const full = { ...document, pages: {}, pageOrder: [] };
  for (let index = 0; index < limitsV2.pages; index++) {
    full.pages[`x${index}`] = { name: `Page ${index}`, objects: {}, order: [] };
    full.pageOrder.push(`x${index}`);
  }
  assert.throws(() => studioDuplicatePageEdit(full, 'x0'), new RegExp(`at most ${limitsV2.pages} pages`));
  const legacy = { ...checkoutDiagram(), pageOrder: ['p1'] };
  assert.equal(studioDuplicatePageEdit(legacy, 'p1').pageId, 'p2');
});

test('new objects go on the active layer unless it is the base layer, and blocked layers are reported', async () => {
  const { studioLayerBlocker, studioPlaceOnLayer, studioCreatesObjects } = await modules;
  const document = withLayers(v2Checkout(), 'p1', [
    { id: 'base', name: 'Base' }, { id: 'top', name: 'Top' }, { id: 'off', name: 'Off', hidden: true },
    { id: 'shut', name: 'Shut', locked: true },
  ]);
  const page = document.pages.p1;
  assert.equal(studioLayerBlocker(page, 'top'), undefined);
  assert.equal(studioLayerBlocker(page, 'off'), 'layer-hidden');
  assert.equal(studioLayerBlocker(page, 'shut'), 'layer-locked');
  assert.equal(studioLayerBlocker(page, 'missing'), undefined);

  const add = { op: 'putObject', page: 'p1', id: 'n', object: { kind: 'rect', box: [0, 0, 10, 10] } };
  const change = { op: 'putObject', page: 'p1', id: 'a', object: { ...page.objects.a, text: 'Pay' } };
  const order = { op: 'setOrder', page: 'p1', order: [...page.order, 'n'] };
  const placed = studioPlaceOnLayer(document, 'p1', [add, change, order], 'top');
  assert.deepEqual(placed[0].object.extensions, { 'app.ledgerboard.layers': 'top' });
  assert.equal(placed[1], change);
  assert.equal(placed[2], order);
  const operations = [add];
  assert.equal(studioPlaceOnLayer(document, 'p1', operations, 'base'), operations);
  assert.equal(studioPlaceOnLayer(document, 'p1', operations, null), operations);
  assert.equal(studioPlaceOnLayer(document, 'p1', operations, 'missing'), operations);
  assert.equal(studioPlaceOnLayer(document, 'p9', operations, 'top'), operations);
  assert.deepEqual(studioPlaceOnLayer(document, 'p1', [{ ...add, page: 'p2' }], 'top'), [{ ...add, page: 'p2' }]);

  assert.equal(studioCreatesObjects(document, 'p1', [add]), true);
  assert.equal(studioCreatesObjects(document, 'p1', [change, order]), false);
  assert.equal(studioCreatesObjects(document, 'p1', [{ ...add, page: 'p2' }]), false);
  assert.equal(studioCreatesObjects(document, 'p9', [add]), false);
});

test('layer commands add, rename, hide, lock, move and remove layers, keeping removed objects on Base', async () => {
  const { studioLayerEdit, applyTransaction, pageLayers, objectLayer } = await modules;
  const start = v2Checkout();
  const apply = (document, edit) => applyTransaction(document, edit.operations).document;

  const plain = studioLayerEdit(start, 'p1', 'add');
  assert.equal(plain.layerId, 'layer1');
  const named = studioLayerEdit(start, 'p1', 'add', undefined, '  Notes  ');
  const withNotes = apply(start, named);
  assert.deepEqual(pageLayers(withNotes.pages.p1).map(layer => layer.name), ['Base', 'Notes']);
  assert.equal(named.layerId, 'layer1');
  assert.deepEqual(pageLayers(apply(start, studioLayerEdit(start, 'p1', 'add', undefined, '   ')).pages.p1).map(layer => layer.name),
    ['Base', 'Layer 1']);
  const tooLong = 'n'.repeat(4097);
  assert.deepEqual(studioLayerEdit(start, 'p1', 'add', undefined, tooLong), { operations: [], reason: 'too-long' },
    'a layer whose name is refused is not added at all');
  assert.equal(studioLayerEdit(withNotes, 'p1', 'rename', 'layer1', tooLong).reason, 'too-long');
  assert.deepEqual(studioLayerEdit(withNotes, 'p1', 'rename', 'layer1', tooLong).operations, []);
  const longest = apply(start, studioLayerEdit(start, 'p1', 'add', undefined, ` ${'n'.repeat(4096)} `));
  assert.equal(pageLayers(longest.pages.p1)[1].name, 'n'.repeat(4096), 'a name at the limit is kept whole');

  const renamed = apply(withNotes, studioLayerEdit(withNotes, 'p1', 'rename', 'layer1', 'Callouts'));
  assert.equal(pageLayers(renamed.pages.p1)[1].name, 'Callouts');
  const hidden = apply(renamed, studioLayerEdit(renamed, 'p1', 'toggleVisible', 'layer1'));
  assert.equal(pageLayers(hidden.pages.p1)[1].hidden, true);
  const locked = apply(renamed, studioLayerEdit(renamed, 'p1', 'toggleLocked', 'layer1'));
  assert.equal(pageLayers(locked.pages.p1)[1].locked, true);
  const moved = apply(renamed, studioLayerEdit(renamed, 'p1', 'move', 'layer1', -1));
  assert.deepEqual(pageLayers(moved.pages.p1).map(layer => layer.id), ['layer1', 'base']);
  assert.throws(() => studioLayerEdit(renamed, 'p1', 'explode', 'layer1'), /Unknown layer action explode/);
  assert.throws(() => studioLayerEdit(renamed, 'p9', 'add'), /Unknown page p9/);

  const object = { ...renamed.pages.p1.objects.a, extensions: { 'app.ledgerboard.layers': 'layer1' } };
  const populated = applyTransaction(renamed, [{ op: 'putObject', page: 'p1', id: 'a', object }]).document;
  const removal = studioLayerEdit(populated, 'p1', 'remove', 'layer1');
  assert.equal(removal.layerId, 'base');
  const removed = apply(populated, removal);
  assert.deepEqual(pageLayers(removed.pages.p1).map(layer => layer.id), ['base']);
  assert.equal(removed.pages.p1.extensions, undefined);
  assert.equal(objectLayer(removed.pages.p1, removed.pages.p1.objects.a).id, 'base');
  assert.deepEqual(studioLayerEdit(populated, 'p1', 'remove', 'base'), { operations: [], reason: 'base' });
  assert.throws(() => studioLayerEdit(populated, 'p1', 'remove', 'missing'), /Unknown layer missing/);

  const three = apply(withNotes, studioLayerEdit(withNotes, 'p1', 'add', undefined, 'Third'));
  const kept = apply(three, studioLayerEdit(three, 'p1', 'remove', 'layer1'));
  assert.deepEqual(pageLayers(kept.pages.p1).map(layer => layer.name), ['Base', 'Third']);

  const custom = withLayers(v2Checkout(), 'p1', [{ id: 'base', name: 'Base', locked: true }, { id: 'x', name: 'X' }]);
  custom.pages.p1.extensions['com.example.tool'] = { keep: true };
  const trimmed = apply(custom, studioLayerEdit(custom, 'p1', 'remove', 'x'));
  assert.deepEqual(trimmed.pages.p1.extensions['app.ledgerboard.layers'], [{ id: 'base', name: 'Base', hidden: false, locked: true }]);
  const tooled = withLayers(v2Checkout(), 'p1', [{ id: 'base', name: 'Base' }, { id: 'x', name: 'X' }]);
  tooled.pages.p1.extensions['com.example.tool'] = { keep: true };
  const tidy = apply(tooled, studioLayerEdit(tooled, 'p1', 'remove', 'x'));
  assert.deepEqual(tidy.pages.p1.extensions, { 'com.example.tool': { keep: true } });
});

test('blocked edits and thrown edit errors read as sentences', async () => {
  const { studioBlockedMessage, studioErrorMessage } = await modules;
  assert.equal(studioBlockedMessage('layer-locked'), 'Unlock the layer to draw on it, or choose another layer.');
  assert.equal(studioBlockedMessage('hidden'), 'Show the layer to change objects on it.');
  assert.equal(studioBlockedMessage('mystery'), 'That change is not possible here.');
  assert.match(studioErrorMessage(new Error('pages.p1.connections: cycle a -> b')), /would create a cycle/);
  assert.equal(studioErrorMessage(new Error('Connect two different shapes')), 'Connect two different shapes.');
  assert.equal(studioErrorMessage(new Error('page has too many objects')), 'The diagram has reached its object limit.');
  assert.equal(studioErrorMessage(new Error('Invalid transaction length')), 'That change is too large to apply at once.');
  assert.equal(studioErrorMessage('Plain text'), 'Plain text');
  assert.equal(studioErrorMessage(null), 'That change could not be applied.');
  assert.equal(studioErrorMessage(new Error('')), 'That change could not be applied.');
});

test('tree paths split, join and follow renames case-insensitively', async () => {
  const { studioPathParts, studioJoinPath, studioPathWithin, studioMovedPath } = await modules;
  assert.deepEqual(studioPathParts('Teams/Payments/flow.ledgerdraw'), { folder: 'Teams/Payments', name: 'flow.ledgerdraw' });
  assert.deepEqual(studioPathParts('flow.ledgerdraw'), { folder: '', name: 'flow.ledgerdraw' });
  assert.deepEqual(studioPathParts(undefined), { folder: '', name: '' });
  assert.equal(studioJoinPath('', 'a.ledgerdraw'), 'a.ledgerdraw');
  assert.equal(studioJoinPath('Teams', 'a.ledgerdraw'), 'Teams/a.ledgerdraw');

  assert.equal(studioPathWithin('Teams/a.ledgerdraw', 'teams'), true);
  assert.equal(studioPathWithin('Teams/a.ledgerdraw', 'Teams/A.LEDGERDRAW'), true);
  assert.equal(studioPathWithin('Teamsters/a.ledgerdraw', 'Teams'), false);
  assert.equal(studioPathWithin('Teams/a.ledgerdraw', ''), false);
  assert.equal(studioPathWithin(null, 'Teams'), false);
  assert.equal(studioPathWithin('Teams', 7), false);

  assert.equal(studioMovedPath('Teams/Pay/a.ledgerdraw', 'teams', 'Groups'), 'Groups/Pay/a.ledgerdraw');
  assert.equal(studioMovedPath('Teams/a.ledgerdraw', 'Teams/a.ledgerdraw', 'Teams/b.ledgerdraw'), 'Teams/b.ledgerdraw');
  assert.equal(studioMovedPath('Other/a.ledgerdraw', 'Teams', 'Groups'), null);
  assert.equal(studioMovedPath('Teams/a.ledgerdraw', 'Teams', ''), null);
});

test('diagram names are checked, trimmed and stripped of their extension', async () => {
  const { studioDiagramName, studioFileFormat } = await modules;
  assert.equal(studioFileFormat('flow.LEDGER.JSON'), 'ledger.json');
  assert.equal(studioFileFormat('flow.ledgerdraw'), 'ledgerdraw');
  assert.equal(studioFileFormat(null), 'ledgerdraw');
  assert.deepEqual(studioDiagramName('  Payments flow.ledgerdraw '), { ok: true, stem: 'Payments flow' });
  assert.deepEqual(studioDiagramName('Old.ledger.json'), { ok: true, stem: 'Old' });
  assert.deepEqual(studioDiagramName('   '), { ok: false, reason: 'Enter a name.' });
  assert.deepEqual(studioDiagramName(undefined), { ok: false, reason: 'Enter a name.' });
  assert.equal(studioDiagramName('a/b').ok, false);
  assert.match(studioDiagramName('.hidden').reason, /does not start or end with a dot/);
});

test('the file description marks legacy files read-only and links tree files to the gallery', async () => {
  const { studioFileState } = await modules;
  assert.equal(studioFileState(null, v2Checkout()), null);
  const tree = studioFileState({ fileId: 'f1', path: 'Teams/Flow.ledgerdraw', name: 'Flow.ledgerdraw' }, v2Checkout());
  assert.deepEqual(tree, {
    fileId: 'f1', path: 'Teams/Flow.ledgerdraw', name: 'Flow.ledgerdraw', stem: 'Flow', format: 'ledgerdraw',
    readOnly: false, legacy: false, newInGallery: false, gallery: true, tickets: ['AO-002'],
  });
  assert.ok(Object.isFrozen(tree) && Object.isFrozen(tree.tickets));
  assert.equal(studioFileState({ name: 'Launch flow.ledgerdraw', sample: true }, v2Checkout()).sample, true);
  const legacy = studioFileState({ fileId: 'f2', name: 'old.ledger.json', gallery: true }, checkoutDiagram());
  assert.equal(legacy.readOnly, true);
  assert.equal(legacy.legacy, true);
  assert.equal(legacy.path, null);
  assert.equal(legacy.gallery, true);
  const upgradedName = studioFileState({ name: 'copy.ledgerdraw' }, checkoutDiagram());
  assert.equal(upgradedName.legacy, true, 'version 1 content stays read-only whatever its name');
  const fromPath = studioFileState({ path: 'Flow.ledgerdraw', readOnly: true, newInGallery: true }, null);
  assert.equal(fromPath.name, 'Flow.ledgerdraw');
  assert.equal(fromPath.fileId, null);
  assert.equal(fromPath.readOnly, true);
  assert.equal(fromPath.newInGallery, true);
  assert.deepEqual(fromPath.tickets, []);
  const nameless = studioFileState({ fileId: 'f3', name: null }, v2Checkout());
  assert.equal(nameless.name, '');
  assert.equal(nameless.stem, '');
});

test('save statuses read as people expect, with attention and drafts explained', async () => {
  const { studioSaveStatus, studioSaveMessage, studioSaveLabel } = await modules;
  const at = new Date(2026, 0, 2, 9, 5).getTime();
  assert.deepEqual(studioSaveStatus({ fileId: 'f', at }), { status: 'saved', label: 'Saved', message: 'Saved at 09:05', at });
  assert.deepEqual(studioSaveStatus({ fileId: 'f' }), { status: 'saved', label: 'Saved', message: 'All changes saved', at: null });
  assert.equal(studioSaveStatus({ fileId: 'f', readOnly: true }).message, 'Read-only');
  assert.equal(studioSaveStatus({ fileId: 'f', readOnly: true }).label, 'Read-only');
  assert.deepEqual(studioSaveStatus({ fileId: 'f', dirty: true }),
    { status: 'dirty', label: 'Unsaved changes', message: 'Unsaved changes', at: null });
  assert.deepEqual(studioSaveStatus({ fileId: 'f', dirty: true, saving: true }),
    { status: 'saving', label: 'Saving…', message: 'Saving…', at: null });
  assert.deepEqual(studioSaveStatus({ fileId: 'f', saving: true, external: 'x.ledgerdraw changed outside LedgerBoard.' }), {
    status: 'attention', label: 'Needs attention',
    message: 'Not saving automatically: x.ledgerdraw changed outside LedgerBoard.', at: null,
  });
  assert.deepEqual(studioSaveStatus({}), { status: 'draft', label: 'Draft — not saved yet',
    message: 'Draft: not saved to a folder yet. Download or save a copy to keep it.', at: null });
  assert.deepEqual(studioSaveStatus({ backup: true }), { status: 'draft', label: 'Downloaded',
    message: 'Downloaded: the copy you kept has every change. It is not saved to a folder.', at: null });
  assert.equal(studioSaveStatus({ versionCopy: true, name: 'flow.ledgerdraw' }).message,
    'A local copy of flow.ledgerdraw. Save a copy to keep it.');
  assert.equal(studioSaveStatus({ versionCopy: true, backup: true }).label, 'Downloaded');
  assert.equal(studioSaveStatus({ versionCopy: true }).message, 'A local copy of an earlier version. Save a copy to keep it.');
  assert.equal(studioSaveStatus({ versionCopy: true }).label, 'Draft — not saved yet');
  assert.equal(studioSaveStatus().status, 'draft');
  assert.equal(studioSaveMessage('attention'), 'Not saving automatically right now.');
  assert.equal(studioSaveMessage('draft', { detail: 'Detail' }), 'Detail');
  assert.equal(studioSaveLabel('saved'), 'Saved');
  assert.equal(studioSaveLabel('draft'), 'Draft — not saved yet');
});

test('new diagrams are blank, templated, read from text or a reviewed document, titled and linked', async () => {
  const { studioNewDocument, writeDiagram, createDiagram } = await modules;
  const blank = studioNewDocument({ id: 'd1', stem: 'Payments' });
  assert.equal(blank.version, 2);
  assert.equal(blank.id, 'd1');
  assert.equal(blank.title, 'Payments');
  assert.deepEqual(blank.tickets, []);
  assert.deepEqual(blank.pages.p1.order, []);

  const linked = studioNewDocument({ id: 'd2', stem: 'Linked', ticket: 'AO-007' });
  assert.deepEqual(linked.tickets, ['AO-007']);

  const templated = studioNewDocument({ id: 'd3', stem: 'Flow', template: 'launch-flow' });
  assert.ok(templated.pages.p1.order.length > 0);
  assert.equal(templated.pages.p1.name, 'Flowchart');

  const fromText = studioNewDocument({ id: 'ignored', stem: 'From text', source: `${JSON.stringify(checkoutDiagram())}\n`, ticket: 'AO-002' });
  assert.equal(fromText.version, 2);
  assert.equal(fromText.id, 'checkout');
  assert.equal(fromText.title, 'From text');
  assert.deepEqual(fromText.tickets, ['AO-002']);
  assert.throws(() => studioNewDocument({ stem: 'Future', source: '["ledgerdraw",9,{"id":"x"}]\n' }), /format version 9/);

  const described = { ...v2Checkout(), title: 'Same', description: 'Kept', extensions: { 'com.example.tool': { a: 1 } } };
  const fromDocument = studioNewDocument({ stem: 'Renamed', document: described, ticket: 'AO-009' });
  assert.equal(fromDocument.title, 'Renamed');
  assert.equal(fromDocument.description, 'Kept');
  assert.deepEqual(fromDocument.extensions, { 'com.example.tool': { a: 1 } });
  assert.deepEqual(fromDocument.tickets, ['AO-002', 'AO-009']);

  const unchanged = createDiagram({ id: 'd4', title: 'Same' });
  assert.equal(studioNewDocument({ stem: 'Same', document: unchanged, template: 'launch-flow' }), unchanged,
    'a template applies only to blank diagrams');
  assert.equal(writeDiagram(studioNewDocument({ stem: 'Same', document: unchanged, ticket: 'AO-007' })),
    writeDiagram({ ...unchanged, tickets: ['AO-007'] }));
});

test('a version 2 diagram adopts its file stem as title; others stay as they are', async () => {
  const { studioAdoptStem } = await modules;
  const document = v2Checkout();
  assert.equal(studioAdoptStem(document, 'Payment flow.ledgerdraw').title, 'Payment flow');
  assert.equal(studioAdoptStem(document, 'Checkout.ledgerdraw'), document);
  assert.equal(studioAdoptStem(document, '  .ledgerdraw'), document);
  assert.equal(studioAdoptStem(document, null), document);
  const legacy = checkoutDiagram();
  assert.equal(studioAdoptStem(legacy, 'Other.ledgerdraw'), legacy);
  assert.equal(studioAdoptStem(null, 'x.ledgerdraw'), null);
});

test('the Mermaid ID mapping reads one pair per line and rejects malformed input', async () => {
  const { studioReadMapping } = await modules;
  assert.deepEqual(studioReadMapping('  A a\n\nB   b  \r'), { A: 'a', B: 'b' });
  assert.deepEqual(studioReadMapping(undefined), {});
  assert.throws(() => studioReadMapping('A'), /Mapping line 1/);
  assert.throws(() => studioReadMapping('A a\nA b'), /Mapping line 2/);
  assert.throws(() => studioReadMapping('A a extra'), /Mapping line 1/);
  assert.throws(() => studioReadMapping('A !bad'), /Mapping line 1/);
  assert.throws(() => studioReadMapping('x'.repeat(1_000_000)), /too large/);
});

test('proposal records and comparisons are described in plain lines', async () => {
  const { studioDescribeRecord, studioCompareText, diffDiagrams, applyTransaction } = await modules;
  const page = v2Checkout().pages.p1;
  assert.equal(studioDescribeRecord(null, 'a'), 'Not present');
  assert.equal(studioDescribeRecord(page.objects.a, 'a'), 'Rectangle a; box 0, 0, 140, 60; text: "Checkout"');
  assert.equal(studioDescribeRecord(page.objects.e, 'e'), 'Arrow e; from a, east to b, west; text: "send"');
  assert.equal(studioDescribeRecord({ kind: 'mystery' }, 'm'), 'mystery m');
  assert.equal(studioDescribeRecord({ kind: 'arrow', from: ['a', 'east'] }, 'h'), 'Arrow h');

  const local = v2Checkout();
  assert.equal(studioCompareText(diffDiagrams(local, local)), 'The diagram on disk has the same content.');
  const disk = applyTransaction(local, [
    { op: 'putObject', page: 'p1', id: 'a', object: { ...local.pages.p1.objects.a, text: 'Pay' } },
    { op: 'setMetadata', metadata: { title: 'Disk', tickets: [] } },
  ]).document;
  const text = studioCompareText(diffDiagrams(local, disk));
  assert.match(text, /^Your diagram → file on disk\n/);
  assert.match(text, /"Checkout" → "Pay"|Checkout/);
  assert.match(text, /title/);
  const many = studioCompareText({ objects: Array.from({ length: 12 }, (_, index) => ({ page: 'p1', id: `n${index}`, action: 'added' })), empty: [] });
  assert.equal(many.split('\n').length, 1 + 1 + 10);
  assert.match(many, /objects: 12/);
  assert.match(studioCompareText({ meta: [{ field: 'title', before: undefined, after: 'x'.repeat(300) }] }), /title: {2}→ "x+/);
});

test('pending inputs commit in registration order on flush, and failures stay pending with their labels', async () => {
  const { createStudioPending } = await modules;
  const changes = [];
  const errors = [];
  const flushed = [];
  const pending = createStudioPending({ onChange: (value) => changes.push(value), onError: (error) => errors.push(error.message) });
  assert.throws(() => pending.register({ label: 'No id', flush() {} }), /needs an id/);
  assert.throws(() => pending.register({ id: 'x' }), /needs a flush function/);

  const text = pending.register({ id: 'text', label: 'Text', flush: () => flushed.push('text') });
  const width = pending.register({ id: 'width', label: 'Width', flush: () => { flushed.push('width'); return { ok: true }; } });
  const idle = pending.register({ id: 'idle', flush: () => flushed.push('idle') });
  assert.equal(pending.hasPending(), false);
  assert.deepEqual(pending.flushAll(), { ok: true, flushed: 0, failed: [] });
  width.set(true);
  text.set(true);
  text.set(true);
  assert.equal(pending.hasPending(), true);
  assert.deepEqual(changes, [true], 'only a change of the pending state is reported');
  assert.deepEqual(pending.labels(), ['Text', 'Width']);
  assert.deepEqual(pending.flushAll(), { ok: true, flushed: 2, failed: [] });
  assert.deepEqual(flushed, ['text', 'width'], 'registration order; clean inputs are not flushed');
  assert.equal(pending.hasPending(), false);
  assert.deepEqual(changes, [true, false]);

  idle.set(true);
  idle.set(false);
  assert.equal(pending.hasPending(), false);
  assert.deepEqual(changes, [true, false, true, false]);

  const refused = pending.register({ id: 'refused', label: 'Label', flush: () => ({ ok: false, reason: 'too-long' }) });
  const thrown = pending.register({ id: 'thrown', label: 'Size', flush: () => { throw new Error('boom'); } });
  const vetoed = pending.register({ id: 'vetoed', label: 'Colour', flush: () => false });
  const same = pending.register({ id: 'same', label: 'Same', flush: () => ({ ok: false, reason: 'unchanged' }) });
  for (const handle of [refused, thrown, vetoed, same]) handle.set(true);
  assert.deepEqual(pending.flushAll(), { ok: false, flushed: 1, failed: ['Label', 'Size', 'Colour'] });
  assert.deepEqual(errors, ['boom']);
  assert.equal(pending.hasPending(), true, 'a value that could not be committed is still unsaved work');
  refused.clear();
  thrown.clear();
  vetoed.clear();
  vetoed.set(true);
  assert.equal(pending.hasPending(), false, 'a cleared input is forgotten and its handle is inert');
});

test('a pending input that flushes itself, re-registers or flushes again during a flush is handled once', async () => {
  const { createStudioPending } = await modules;
  let calls = 0;
  let nested;
  const pending = createStudioPending();
  const self = pending.register({
    id: 'self',
    label: 'Self',
    flush() {
      calls++;
      nested = pending.flushAll();
      self.set(false);
    },
  });
  self.set(true);
  assert.deepEqual(pending.flushAll(), { ok: true, flushed: 1, failed: [] });
  assert.equal(calls, 1);
  assert.deepEqual(nested, { ok: false, flushed: 0, failed: ['Self'] }, 'a nested flush reports what is still pending');

  const first = pending.register({ id: 'field', label: 'Old field', flush: () => assert.fail('replaced inputs are not flushed') });
  first.set(true);
  const second = pending.register({ id: 'field', label: 'New field', flush() {} });
  assert.equal(pending.hasPending(), false, 'registering the same id again replaces the old input');
  first.set(true);
  first.clear();
  assert.equal(pending.hasPending(), false);
  second.set(true);
  assert.deepEqual(pending.labels(), ['New field']);

  const later = pending.register({
    id: 'later',
    label: 'Later',
    flush() {
      pending.register({ id: 'late', label: 'Late', flush() {} }).set(true);
    },
  });
  later.set(true);
  const result = pending.flushAll();
  assert.deepEqual(result, { ok: false, flushed: 2, failed: ['Late'] }, 'an input dirtied during a flush waits for the next one');
  const unnamed = createStudioPending();
  unnamed.register({ id: 'plain', flush: () => false }).set(true);
  assert.deepEqual(unnamed.flushAll().failed, ['plain'], 'an input without a label is named by its id');

  const order = [];
  const linked = createStudioPending();
  const handles = {};
  const one = linked.register({ id: 'one', flush() { order.push('one'); handles.two.set(false); } });
  handles.two = linked.register({ id: 'two', flush: () => order.push('two') });
  const three = linked.register({
    id: 'three',
    flush() {
      order.push('three');
      linked.register({ id: 'three', label: 'Three again', flush() {} }).set(true);
    },
  });
  for (const handle of [one, handles.two, three]) handle.set(true);
  assert.deepEqual(linked.flushAll(), { ok: false, flushed: 2, failed: ['Three again'] });
  assert.deepEqual(order, ['one', 'three'], 'an input committed by an earlier flush is not flushed again');
  assert.deepEqual(linked.flushAll(), { ok: true, flushed: 1, failed: [] });
});

test('discarding pending inputs forgets them all, once, and leaves their handles inert', async () => {
  const { createStudioPending } = await modules;
  const changes = [];
  const pending = createStudioPending({ onChange: (value) => changes.push(value) });
  const text = pending.register({ id: 'text', label: 'Text', flush: () => assert.fail('discarded inputs are not flushed') });
  pending.register({ id: 'width', label: 'Width', flush() {} });
  pending.discard();
  assert.deepEqual(changes, [], 'discarding clean inputs changes nothing');
  text.set(true);
  assert.equal(pending.hasPending(), false, 'a discarded input is forgotten');
  const fresh = pending.register({ id: 'text', label: 'Text', flush: () => assert.fail('discarded inputs are not flushed') });
  fresh.set(true);
  assert.equal(pending.hasPending(), true);
  pending.discard();
  assert.equal(pending.hasPending(), false);
  assert.deepEqual(changes, [true, false]);
  fresh.set(true);
  assert.deepEqual(pending.flushAll(), { ok: true, flushed: 0, failed: [] });
});

test('over-long text is refused with one clear sentence instead of being shortened', async () => {
  const { studioLimits, studioTooLong, studioPasteTooLong, studioBlockedMessage, copyPayload } = await modules;
  assert.equal(studioLimits.text, 4096);
  assert.ok(Object.isFrozen(studioLimits));
  assert.equal(studioBlockedMessage('too-long'), 'Text can be up to 4,096 characters. The edit was not applied.');
  const longest = 'x'.repeat(4096);
  assert.equal(studioTooLong(longest), false);
  assert.equal(studioTooLong(`${longest}y`), true);
  assert.equal(studioTooLong('short', undefined, null, 7, `${longest}y`), true, 'any of several values');
  assert.equal(studioTooLong(), false);
  assert.equal(studioTooLong({ length: 9000 }), false, 'only text is measured');
  assert.equal(studioPasteTooLong(`${longest}y`), true);
  assert.equal(studioPasteTooLong(longest), false);
  assert.equal(studioPasteTooLong(null), false);
  const clip = copyPayload(v2Checkout(), 'p1', ['a', 'b', 'e']);
  const padded = clip.replace('"Checkout"', `"${'x'.repeat(4000)}"`);
  assert.ok(padded.length > 4096);
  assert.equal(studioPasteTooLong(padded), false, 'a copied selection is checked object by object when it is pasted');
  assert.equal(studioPasteTooLong(`{"ledgerdraw":"other",${'"k":1,'.repeat(700)}"z":0}`), true, 'other JSON is plain text');
});

test('the over-long refusal says how far over the limit the text is', async () => {
  const { studioBlockedMessage, studioLongestText } = await modules;
  assert.equal(studioBlockedMessage('too-long', { length: 4113 }),
    'Text can be up to 4,096 characters; this is 17 over. The edit was not applied.');
  assert.equal(studioBlockedMessage('too-long', { length: 14096 }),
    'Text can be up to 4,096 characters; this is 10,000 over. The edit was not applied.');
  for (const detail of [undefined, {}, { length: 4096 }, { length: 4097.5 }, { length: '4113' }]) {
    assert.equal(studioBlockedMessage('too-long', detail), 'Text can be up to 4,096 characters. The edit was not applied.',
      `without a usable length: ${JSON.stringify(detail)}`);
  }
  assert.equal(studioBlockedMessage('empty', { length: 9000 }), 'Select something first.', 'only the length refusal counts');
  assert.equal(studioLongestText('ab', undefined, 'abcd', 7, null, 'abc'), 4);
  assert.equal(studioLongestText({ length: 9000 }), 0, 'only text is measured');
  assert.equal(studioLongestText(), 0);
});

test('the notice gate lets an identical notice through once per window', async () => {
  const { createStudioNoticeGate, studioNoticeWindow } = await modules;
  assert.equal(studioNoticeWindow, 1500);
  let clock = 1000;
  const gate = createStudioNoticeGate({ now: () => clock });
  assert.equal(gate.admit('Too long.', 'warning'), true);
  assert.equal(gate.admit('Too long.', 'warning'), false, 'the same message and tone at once');
  assert.equal(gate.admit('Too long.', 'error'), true, 'another tone is another notice');
  assert.equal(gate.admit('Too long.'), true, 'no tone is its own notice');
  assert.equal(gate.admit('Something else.', 'warning'), true);
  clock += 1499;
  assert.equal(gate.admit('Too long.', 'warning'), false, 'still inside the window');
  clock += 1;
  assert.equal(gate.admit('Too long.', 'warning'), true, 'the window has passed');
  assert.equal(gate.admit('Too long.', 'warning'), false, 'and starts again from the notice shown');
  clock -= 5000;
  assert.equal(gate.admit('Too long.', 'warning'), true, 'a clock that went back does not silence notices');
  assert.equal(gate.admit('', 'warning'), false, 'an empty message is never shown');
  assert.equal(gate.admit(undefined), false);

  const short = createStudioNoticeGate({ now: () => clock, window: 10 });
  assert.equal(short.admit('A'), true);
  clock += 10;
  assert.equal(short.admit('A'), true);
  const defaults = createStudioNoticeGate();
  assert.equal(defaults.admit('B'), true);
  assert.equal(defaults.admit('B'), false, 'the real clock is the default');
});