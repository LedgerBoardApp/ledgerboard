'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { checkoutDiagram, containerDiagram, shapePackFixture } = require('../fixtures/diagram-fixtures.js');

const modules = Promise.all([
  import('../../src/webview/diagram-find.mjs'),
  import('../../src/webview/diagram-routing.mjs'),
  import('../../src/webview/diagram-packs.mjs'),
  import('../../src/webview/diagram-pack-basic.mjs'),
]).then(([find, routing, packs]) => ({ ...find, ...routing, ...packs }));

const layerKey = 'app.ledgerboard.layers';

function diagram() {
  const doc = checkoutDiagram();
  doc.version = 2;
  const page = doc.pages.p1;
  page.objects.a.name = 'Gateway';
  page.objects.a.description = 'Private Key Vault backup';
  page.objects.b.description = 'MAIL processing';
  page.objects.e.description = 'Delivery link';
  page.objects.hidden = { kind: 'rect', text: 'Key Vault', box: [600, 0, 80, 40], extensions: { [layerKey]: 'hidden' } };
  page.objects.locked = { kind: 'rect', text: 'Key Vault', box: [700, 0, 80, 40], locked: true };
  page.objects.shape = { kind: 'shape', shape: 'sample.vm', box: [800, 0, 80, 40] };
  page.order.push('hidden', 'locked', 'shape');
  page.extensions = { [layerKey]: [{ id: 'base', name: 'Base' }, { id: 'hidden', name: 'Hidden', hidden: true }] };
  doc.pages.p2 = {
    name: 'Second',
    objects: {
      d: { kind: 'rect', text: 'KEY VAULT', box: [0, 0, 80, 40] },
      f: { kind: 'line', from: [100, 0], to: [160, 0], text: 'Key Vault label' },
    },
    order: ['d', 'f'],
  };
  doc.pageOrder.push('p2');
  return doc;
}

test('find matches each own field, connector labels, pack names and the text shared with Outline', async () => {
  const api = await modules;
  api.registerPack(shapePackFixture('sample', { shapes: [{
    id: 'vm', name: 'Virtual machine', category: 'items', keywords: [], size: [80, 40],
    geometry: [{ d: [['M', 0, 0], ['H', 'w'], ['V', 'h'], ['H', 0], ['Z']] }],
  }] }));
  try {
    const doc = diagram();
    const ids = (query, options) => api.diagramFindMatches(doc, query, options).matches.map(({ pageId, id }) => `${pageId}:${id}`);
    assert.deepEqual(ids('key vault'), ['p1:a', 'p1:locked', 'p2:d', 'p2:f']);
    assert.deepEqual(ids('key vault', { matchCase: true }), []);
    assert.deepEqual(ids('Key Vault', { matchCase: true }), ['p1:a', 'p1:locked', 'p2:f']);
    assert.deepEqual(ids('KEY VAULT', { matchCase: true }), ['p2:d']);
    assert.deepEqual(ids('  MAIL  '), ['p1:b']);
    assert.deepEqual(ids('delivery'), ['p1:e']);
    assert.deepEqual(ids('send'), ['p1:e']);
    assert.deepEqual(ids('GATEWAY'), ['p1:a']);
    assert.deepEqual(ids('Rectangle'), ['p1:a', 'p1:b', 'p1:locked', 'p2:d']);
    assert.deepEqual(ids('Virtual MACHINE'), ['p1:shape']);
    assert.deepEqual(ids('virtual machine', { matchCase: true }), []);
    assert.deepEqual(ids('Virtual machine', { matchCase: true }), ['p1:shape']);
    assert.deepEqual(ids('sample.vm'), [], 'the reference is not a human shape name');
    assert.deepEqual(ids(''), []);
    assert.deepEqual(ids('   '), []);
    assert.deepEqual(ids('not there'), []);
    const entry = api.outlineEntries(doc.pages.p1).find(({ id }) => id === 'shape');
    assert.deepEqual(entry.searchText, api.outlineText(doc.pages.p1.objects.shape));
    assert.ok(entry.searchText.includes('Virtual machine'));
    assert.deepEqual(ids('Key Vault', { scope: 'page', pageId: 'p2' }), ['p2:d', 'p2:f']);
    assert.deepEqual(ids('Key Vault', { scope: 'page', pageId: 'p1' }), ['p1:a', 'p1:locked']);
    assert.deepEqual(ids('Key Vault', { scope: 'page', pageId: 'missing' }), []);
    assert.deepEqual(ids('Key Vault', { scope: 'page' }), ['p1:a', 'p1:locked']);
    assert.deepEqual(ids('Key Vault', { pageId: 'p2' }), ['p2:d', 'p2:f', 'p1:a', 'p1:locked']);
    assert.deepEqual(api.diagramFindMatches(null, 'Key').matches, []);
    assert.deepEqual(api.diagramFindMatches({ ...doc, pageOrder: ['missing', ...doc.pageOrder] }, 'Key Vault').matches.map(({ pageId }) => pageId), ['p1', 'p1', 'p2', 'p2']);
    assert.deepEqual(api.diagramFindMatches(doc, null).matches, []);
    assert.deepEqual(api.diagramFindMatches(doc, 'Key Vault', { pageId: 'missing' }).matches.map(({ pageId }) => pageId), ['p1', 'p1', 'p2', 'p2']);
    assert.equal(api.diagramFindMatches(doc, 'Key Vault', { limit: -1 }).matches.length, 4);
    assert.equal(api.diagramFindMatches(doc, 'Key Vault', { limit: NaN }).matches.length, 4);
    assert.deepEqual(api.outlineText(null), []);
    assert.deepEqual(api.outlineText({ kind: 'rect', name: 4, text: '', description: ' ' }), ['Rectangle']);
  } finally {
    api.unregisterPack('sample');
  }
  assert.deepEqual(api.diagramFindMatches(diagram(), 'Virtual machine').matches, [], 'the index invalidates when a pack is removed');
});

test('find excludes hidden objects and connectors to them, includes locked layers, and does not duplicate container frames', async () => {
  const api = await modules;
  const doc = diagram();
  const page = doc.pages.p1;
  page.objects.hiddenEdge = { kind: 'arrow', from: ['hidden', 'east'], to: ['b', 'west'], text: 'Key Vault' };
  page.order.push('hiddenEdge');
  page.extensions[layerKey][0].locked = true;
  const ids = api.diagramFindMatches(doc, 'Key Vault').matches.map(({ id }) => id);
  assert.ok(!ids.includes('hidden'));
  assert.ok(!ids.includes('hiddenEdge'));
  assert.ok(ids.includes('a') && ids.includes('locked'));

  const container = containerDiagram();
  const containerPage = container.pages.p1;
  containerPage.objects.outer.name = 'Boundary';
  containerPage.objects.outer.description = 'Container description';
  containerPage.objects.frame.name = 'Frame name';
  assert.deepEqual(api.diagramFindMatches(container, 'Boundary').matches.map(({ id }) => id), ['outer']);
  assert.deepEqual(api.diagramFindMatches(container, 'Container description').matches.map(({ id }) => id), ['outer']);
  assert.deepEqual(api.diagramFindMatches(container, 'Frame name').matches.map(({ id }) => id), ['outer']);
});

test('the find list is capped, reports truncation, and wraps next and previous without a duplicate match', async () => {
  const api = await modules;
  const doc = { pageOrder: ['p1', 'p2'], pages: {} };
  for (const id of doc.pageOrder) {
    const objects = {};
    for (let index = 0; index < 5100; index++) {
      objects[`n${index}`] = { kind: 'rect', text: 'Needle', box: [index % 100 * 10, Math.floor(index / 100) * 10, 8, 8] };
    }
    doc.pages[id] = { name: id, objects, order: Object.keys(objects) };
  }
  const capped = api.diagramFindMatches(doc, 'Needle');
  assert.equal(capped.matches.length, 10000);
  assert.equal(capped.capped, true);
  assert.equal(capped.matches.at(-1).pageId, 'p2');
  assert.equal(api.diagramFindMatches(doc, 'Needle', { limit: 2 }).matches.length, 2);
  assert.equal(api.diagramFindMatches(doc, 'Needle', { limit: 2 }).capped, true);
  assert.equal(api.diagramFindMatches(doc, 'Needle', { limit: 0 }).matches.length, 0);
  assert.equal(api.diagramFindMatches(doc, 'Needle', { limit: 20000 }).matches.length, 10000);
  assert.equal(api.diagramFindMatches(diagram(), 'Key Vault').capped, false);
  assert.equal(api.diagramFindMatches(diagram(), 'Key Vault', { limit: 4 }).capped, false);
  assert.equal(api.diagramFindMatches(diagram(), 'Key Vault', { limit: 0 }).capped, true);
  assert.equal(api.diagramFindIndex([{ pageId: 'p1', id: 'a' }, { pageId: 'p2', id: 'b' }], 'p2', 'b'), 1);
  assert.equal(api.diagramFindIndex([], 'p1', 'a'), -1);
  assert.equal(api.diagramFindStep(2, 0, 1), 1);
  assert.equal(api.diagramFindStep(2, 0), 1);
  assert.equal(api.diagramFindStep(2, 0, -1), 1);
  assert.equal(api.diagramFindStep(2, -1, -1), 1);
  assert.equal(api.diagramFindStep(2, -1, 1), 0);
  assert.equal(api.diagramFindStep(0, -1, 1), -1);
  assert.equal(api.diagramFindCount(0, 0, false), '0 of 0');
  assert.equal(api.diagramFindCount(-1, 3, false), '0 of 3');
  assert.equal(api.diagramFindCount(2, 3, false), '3 of 3');
  assert.equal(api.diagramFindCount(2, 3, true), '3 of 3+');
});
