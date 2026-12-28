const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const test = require('node:test');

const art = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 18"><defs><linearGradient id="g"><stop stop-color="#123456"/></linearGradient></defs><path fill="url(#g)" d="M0 0h18v18H0z"/></svg>';
const ids = { azure: 'azure-icons', aws: 'aws-icons', google: 'google-icons' };

function pack(provider, count) {
  return { format: 1, id: ids[provider], name: `${provider} icons`, version: '1.0.0', license: 'Fixture', origin: 'Original test artwork',
    iconSet: { provider }, categories: [{ id: 'items', name: 'Items' }], shapes: Array.from({ length: count }, (_, index) => ({
      id: `icon-${index}`, name: `Icon ${index}`, category: 'items', size: [112, 104], geometry: [{ svg: art }],
    })) };
}

test('200 icon writes share once and 30 gallery drawings reuse the same folder listing', async t => {
  const model = await import('../../src/webview/diagram-icon-store.mjs');
  const packs = await import('../../src/webview/diagram-packs.mjs');
  model.invalidateProjectIconFragments();
  for (const [provider, count] of [['azure', 70], ['aws', 70], ['google', 60]]) packs.registerDeviceIconPack(pack(provider, count), { stored: true });
  t.after(() => {
    model.invalidateProjectIconFragments();
    for (const id of Object.values(ids)) packs.unregisterDeviceIconPack(id);
  });
  const refs = Object.entries(ids).flatMap(([provider, id]) => Array.from({ length: provider === 'google' ? 60 : 70 }, (_, index) => `${id}.icon-${index}`));
  const stored = new Map();
  const requests = [];
  const request = async (type, payload) => {
    requests.push(type);
    if (type === 'diagramPackWrite') { stored.set(payload.name, payload.source); return { ok: true }; }
    if (type === 'diagramPackList') return { ok: true, entries: [...stored.keys()].map(name => ({ name, size: stored.get(name).length })) };
    if (type === 'diagramPackRead') return { ok: true, file: { source: stored.get(payload.name) } };
    throw new Error(`Unexpected request ${type}`);
  };
  const start = performance.now();
  assert.equal((await model.ensureIconFragments([...refs, refs[0]], { request })).length, 200);
  const shared = performance.now() - start;
  assert.equal(requests.filter(type => type === 'diagramPackWrite').length, 200);
  assert.equal(requests.filter(type => type === 'diagramPackRead').length, 0);
  assert.equal(packs.listPacks().filter(pack => pack.iconSet).length, 3);
  model.invalidateProjectIconFragments();
  requests.length = 0;
  const gallery = performance.now();
  for (let index = 0; index < 30; index++) await model.loadProjectIconFragments(request, [refs[index]], 'gallery');
  const listed = performance.now() - gallery;
  assert.equal(requests.filter(type => type === 'diagramPackList').length, 1);
  assert.equal(requests.filter(type => type === 'diagramPackRead').length, 30);
  t.diagnostic(`200 distinct icon fragments: ${shared.toFixed(1)} ms; 30 gallery drawings: ${listed.toFixed(1)} ms`);
  assert.ok(shared < 2500, 'Sharing 200 icons exceeded 2.5 s');
  assert.ok(listed < 1500, 'Loading 30 gallery icon pictures exceeded 1.5 s');
});
