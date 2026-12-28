const assert = require('node:assert/strict');
const test = require('node:test');

const rules = require('../../src/webview/diagram-tree-rules.js');
const { shapePackFixture } = require('../fixtures/diagram-fixtures.js');
const modules = Promise.all([
  import('../../src/webview/diagram-packs.mjs'),
  import('../../src/webview/diagram-pack-basic.mjs'),
  import('../../src/webview/diagram-pack-store.mjs'),
]);

function pack(id = 'sample', overrides = {}) {
  return shapePackFixture(id, overrides);
}

function source(id, overrides) {
  return JSON.stringify(pack(id, overrides));
}

async function setup(t, initial = [], { builtIns = true, project } = {}) {
  const [registry, basic, store] = await modules;
  const files = new Map(initial.map(([name, value]) => [name, value]));
  const events = [];
  const requests = [];
  const preference = new Map();
  const manager = store.createDiagramPackManager({
    registry,
    builtIns: builtIns ? basic.builtInShapePacks : [],
    project,
    request: async (type, payload) => {
      requests.push([type, payload]);
      if (type === 'diagramPackList') return { ok: true, rootAvailable: true, entries: [...files].map(([name, value]) => ({ name, size: value.length })) };
      if (type === 'diagramPackRead') {
        return files.has(payload.name)
          ? { ok: true, file: { name: payload.name, source: files.get(payload.name) } }
          : { ok: false, code: 'stale', message: 'The pack was removed.' };
      }
      if (type === 'diagramPackWrite') {
        if (files.has(payload.name)) {return { ok: false, code: 'exists', message: 'Already exists.' };}
        files.set(payload.name, payload.source);
        return { ok: true, file: { name: payload.name } };
      }
      if (type === 'diagramPackDelete') {
        files.delete(payload.name);
        return { ok: true };
      }
      if (type === 'diagramPackOpen') return { ok: false, cancelled: true };
      if (type === 'diagramIconOpen') return { ok: true, files: [] };
      if (type === 'diagramChooseFolder') return { ok: true };
      throw new Error(`Unexpected ${type}`);
    },
    storage: { getItem: (key) => preference.get(key) ?? null, setItem: (key, value) => preference.set(key, value) },
    notify: (event) => events.push(event),
  });
  t.after(() => {
    for (const entry of manager.entries()) if (entry.status === 'Installed') registry.unregisterPack(entry.id);
  });
  return { manager, files, events, requests, registry, preference, store };
}

test('pack sources are strict bounded UTF-8 JSON and only the first five validation errors are shown', async () => {
  const [registry] = await modules;
  assert.deepEqual(registry.parsePackSource(source('sample')).errors, []);
  assert.equal(registry.parsePackSource(source('sample')).id, 'sample');
  assert.match(registry.parsePackSource('{').errors[0], /valid JSON/);
  assert.match(registry.parsePackSource('\uFEFF{}').errors[0], /byte-order mark/);
  assert.match(registry.parsePackSource('é'.repeat(2 * 1024 * 1024 + 1)).errors[0], /4 MiB/);
  assert.match(registry.parsePackSource(null).errors[0], /text/);
  assert.equal(registry.parsePackSource('{"id":"UPPER"}').id, undefined);
  assert.equal(registry.parsePackSource(JSON.stringify({ id: 'a'.repeat(33) })).id, undefined);
  const result = registry.parsePackSource(source('sample', { format: 2, name: '', version: '', license: '', origin: '', description: 3, extra: true }));
  assert.equal(result.errors.length, 5);
  assert.equal(result.totalErrors, 7);
  assert.equal(result.ok, false);
});

test('the same fragment filename in a different project reloads its own artwork', async t => {
  let project = 'first';
  const icon = colour => JSON.stringify(shapePackFixture('azure-icons', { iconSet: { provider: 'azure', fragment: true },
    shapes: [{ id: 'key-vault', name: 'Key Vault', category: 'icons', size: [112, 104],
      geometry: [{ svg: `<svg viewBox="0 0 8 8"><path fill="${colour}" d="M0 0h8v8H0z"/></svg>` }] }],
    categories: [{ id: 'icons', name: 'Icons' }] }));
  const name = 'azure-icons-key-vault.ledgerpack.json';
  const { manager, files, registry, requests } = await setup(t, [[name, icon('#123456')]], { project: () => project });
  t.after(() => registry.unregisterProjectIconPack('azure-icons'));
  await manager.refresh();
  assert.match(registry.resolveShape('azure-icons.key-vault').geometry[0].svg, /#123456/);
  project = 'second';
  files.set(name, icon('#654321'));
  await manager.refresh();
  assert.match(registry.resolveShape('azure-icons.key-vault').geometry[0].svg, /#654321/);
  assert.equal(requests.filter(([type]) => type === 'diagramPackRead').length, 2);
});

test('fragment host errors and registration failures are shown and never silently replace art', async () => {
  const [registry, , store] = await modules;
  const fragment = shapePackFixture('azure-icons', { iconSet: { provider: 'azure', fragment: true },
    shapes: [{ id: 'key-vault', name: 'Key Vault', category: 'icons', size: [112, 104],
      geometry: [{ svg: '<svg viewBox="0 0 8 8"><path d="M0 0h8v8H0z"/></svg>' }] }],
    categories: [{ id: 'icons', name: 'Icons' }] });
  const name = 'azure-icons-key-vault.ledgerpack.json';
  const failure = store.createDiagramPackManager({ registry: { ...registry, registerProjectIconPack: () => { throw new Error('Registration refused'); } },
    request: async type => type === 'diagramPackList' ? { ok: true, entries: [{ name, size: 100 }] }
      : { ok: true, file: { source: JSON.stringify(fragment) } } });
  await failure.refresh();
  assert.equal(failure.entries()[0].status, 'Invalid');
  assert.match(failure.entries()[0].errors[0], /Registration refused/);
  const unreadable = store.createDiagramPackManager({ registry, request: async type => type === 'diagramPackList'
    ? { ok: true, entries: [{ name, size: 101 }] } : { ok: false, message: 'Host refused' } });
  await unreadable.refresh();
  assert.match(unreadable.entries()[0].errors[0], /Host refused/);
  const missing = store.createDiagramPackManager({ registry, request: async type => type === 'diagramPackList'
    ? { ok: true, entries: [{ name, size: 102 }] } : { ok: false } });
  await missing.refresh();
  assert.match(missing.entries()[0].errors[0], /could not be read/);
  const cap = store.createDiagramPackManager({ registry, request: async () => ({ ok: true, entries: [{ name, size: 103 }], error: 'Folder full' }) });
  await cap.refresh();
  assert.equal(cap.entries()[0].status, 'Not loaded');
  assert.match(cap.entries()[0].errors[0], /Folder full/);
});

test('a shared fragment is reused by the manager and ordinary registration failures stay visible', async t => {
  const [registry, , store] = await modules;
  const iconStore = await import('../../src/webview/diagram-icon-store.mjs');
  const pack = shapePackFixture('azure-icons', { iconSet: { provider: 'azure', fragment: true },
    shapes: [{ id: 'key-vault', name: 'Key Vault', category: 'icons', size: [112, 104],
      geometry: [{ svg: '<svg viewBox="0 0 8 8"><path d="M0 0h8v8H0z"/></svg>' }] }],
    categories: [{ id: 'icons', name: 'Icons' }] });
  const name = 'azure-icons-key-vault.ledgerpack.json';
  const source = JSON.stringify(pack);
  const entry = { name, size: source.length, modified: 1 };
  let reads = 0;
  const request = async type => {
    if (type === 'diagramPackList') return { ok: true, entries: [entry] };
    reads++;
    return { ok: true, file: { source } };
  };
  t.after(() => { iconStore.invalidateProjectIconFragments(); registry.unregisterProjectIconPack('azure-icons'); });
  const shared = await iconStore.readProjectIconFragment(request, name, entry, false, 'shared-manager');
  assert.equal(shared.parsed.ok, true);
  const manager = store.createDiagramPackManager({ registry, request, project: () => 'shared-manager' });
  await manager.refresh();
  await manager.refresh();
  assert.equal(reads, 1);
  assert.equal(manager.entries()[0].status, 'Installed');
  assert.equal(registry.resolveShape('azure-icons.key-vault').name, 'Key Vault');

  const failed = store.createDiagramPackManager({
    registry: { ...registry, registerPack: () => { throw new Error('The project refused this pack.'); } },
    request: async type => type === 'diagramPackList' ? { ok: true, entries: [{ name: 'failed.ledgerpack.json', size: 100 }] }
      : { ok: true, file: { source: JSON.stringify(shapePackFixture('failed-install')) } },
  });
  await failed.refresh();
  assert.equal(failed.entries()[0].status, 'Invalid');
  assert.deepEqual(failed.entries()[0].errors, ['The project refused this pack.']);
  assert.equal(registry.resolveShape('failed-install.box'), undefined);
});

test('a registered vendor set still reports absent shapes and folder icon picking is explicit', async t => {
  const [registry, , store] = await modules;
  const fixture = shapePackFixture('azure-icons', { iconSet: { provider: 'azure' } });
  registry.registerDeviceIconPack(fixture);
  t.after(() => registry.unregisterDeviceIconPack(fixture.id));
  const document = { pages: { main: { objects: {
    absent: { kind: 'shape', shape: 'azure-icons.absent' }, present: { kind: 'shape', shape: 'azure-icons.box' },
    invalid: { kind: 'shape', shape: 'not a ref' }, plain: { kind: 'rect', shape: 'another.absent' },
  } } } };
  assert.deepEqual(store.missingShapePacks(document, registry), ['azure-icons']);
  const { manager, requests } = await setup(t);
  assert.deepEqual(await manager.pickIcons('azure', true), { ok: true, files: [] });
  assert.deepEqual(requests.at(-1), ['diagramIconOpen', { provider: 'azure', folder: true }]);
  assert.deepEqual(await manager.pickIcons('aws'), { ok: true, files: [] });
  assert.deepEqual(requests.at(-1), ['diagramIconOpen', { provider: 'aws' }]);
});

test('a project icon fragment registration failure is shown for its file', async () => {
  const [registry, basic, store] = await modules;
  const fragment = { format: 1, id: 'azure-icons', name: 'Azure icons', version: '1.0.0', license: 'Vendor', origin: 'Fixture',
    iconSet: { provider: 'azure', fragment: true }, categories: [{ id: 'security', name: 'Security' }],
    shapes: [{ id: 'box', name: 'Box', category: 'security', size: [112, 104], geometry: [{ svg: '<svg viewBox="0 0 18 18"><path d="M0 0h18v18H0z"/></svg>' }] }] };
  const manager = store.createDiagramPackManager({
    registry: { ...registry, registerProjectIconPack: () => { const error = new Error(); error.message = undefined; error.toString = () => 'Fragment refused'; throw error; } },
    builtIns: basic.builtInShapePacks, request: async type => type === 'diagramPackList'
      ? { ok: true, entries: [{ name: 'azure-icons-box.ledgerpack.json', size: 100 }] }
      : { ok: true, file: { source: JSON.stringify(fragment) } },
  });
  await manager.refresh();
  assert.equal(manager.entries()[0].status, 'Invalid');
  assert.deepEqual(manager.entries()[0].errors, ['Fragment refused']);
});

test('pack byte counts match UTF-8 for ASCII, multibyte and surrogate data in both shared modules', async () => {
  const [registry] = await modules;
  for (const bytes of [registry.packByteLength, rules.packByteLength]) {
    assert.equal(bytes('abc'), 3);
    assert.equal(bytes('é'), 2);
    assert.equal(bytes('€'), 3);
    assert.equal(bytes('😀'), 4);
    assert.equal(bytes('\ud800'), 3);
    assert.equal(bytes('\udc00'), 3);
    assert.equal(bytes('\ud800x\udc00'), 7);
    assert.equal(bytes('x'.repeat(4 * 1024 * 1024 + 1)), 4 * 1024 * 1024 + 1);
  }
});

test('loading validates without writes, keeps built-ins, refuses collisions and unregisters removed packs', async (t) => {
  const { manager, files, requests, registry } = await setup(t, [
    ['a.ledgerpack.json', source('sample')],
    ['b.ledgerpack.json', source('sample', { name: 'Collision' })],
    ['basic.ledgerpack.json', source('basic')],
    ['invalid.ledgerpack.json', source('invalid', { format: 7 })],
  ]);
  await manager.refresh();
  assert.equal(registry.resolveShape('sample.box').name, 'Box');
  assert.equal(registry.resolveShape('basic.rect').name, 'Rectangle');
  assert.deepEqual(manager.entries().map(({ name, status }) => [name, status]), [
    ['a.ledgerpack.json', 'Installed'], ['b.ledgerpack.json', 'Conflict'], ['basic.ledgerpack.json', 'Conflict'], ['invalid.ledgerpack.json', 'Invalid'],
  ]);
  assert.match(manager.entries()[1].errors[0], /already registered/);
  assert.match(manager.entries()[2].errors[0], /built.in/i);
  assert.match(manager.entries()[3].errors[0], /format/);
  assert.ok(requests.every(([type]) => type === 'diagramPackList' || type === 'diagramPackRead'));
  assert.equal(manager.preview('copy.ledgerpack.json', source('sample')).ok, false);
  files.delete('a.ledgerpack.json');
  await manager.refresh();
  assert.equal(registry.resolveShape('sample.box').name, 'Box', 'The other valid file takes ownership after the original is removed');
  assert.equal(manager.entries()[0].status, 'Installed');
  files.delete('b.ledgerpack.json');
  await manager.refresh();
  assert.equal(registry.resolveShape('sample.box'), undefined);
  assert.equal(registry.resolveShape('basic.rect').name, 'Rectangle');
});

test('a changed or invalidated file is unregistered and no file change ever writes on load', async (t) => {
  const { manager, files, requests, registry } = await setup(t, [['first.ledgerpack.json', source('sample')]]);
  await manager.refresh();
  files.set('first.ledgerpack.json', source('replacement'));
  await manager.refresh();
  assert.equal(registry.resolveShape('sample.box'), undefined);
  assert.equal(registry.resolveShape('replacement.box').name, 'Box');
  files.set('first.ledgerpack.json', '{');
  await manager.refresh();
  assert.equal(registry.resolveShape('replacement.box'), undefined);
  assert.equal(manager.entries()[0].status, 'Invalid');
  assert.ok(requests.every(([type]) => type !== 'diagramPackWrite'));
  assert.equal(manager.preview('wrong.json', source('sample')).ok, false);
});

test('hiding is a device preference, never unregisters shapes and is included in palette filtering', async (t) => {
  const { manager, registry, preference } = await setup(t, [['sample.ledgerpack.json', source('sample')]]);
  await manager.refresh();
  assert.equal(manager.hidden('sample'), false);
  manager.hide('sample', true);
  assert.equal(manager.hidden('sample'), true);
  assert.equal(registry.resolveShape('sample.box').name, 'Box');
  assert.ok(!manager.palette().some((entry) => entry.id === 'sample'));
  assert.ok(manager.palette().some((entry) => entry.id === 'basic'));
  assert.ok([...preference.values()][0].includes('sample'));
  manager.hide('sample', false);
  assert.ok(manager.palette().some((entry) => entry.id === 'sample'));
});

test('global caps do not read a new oversized batch or partially register it', async (t) => {
  const { manager, files, requests, registry } = await setup(t, [['known.ledgerpack.json', source('known')]]);
  await manager.refresh();
  requests.length = 0;
  for (let index = 0; index < 4; index++) files.set(`bulk${index}.ledgerpack.json`, source(`bulk${index}`));
  const original = manager.registry();
  const request = async (type, payload) => {
    requests.push([type, payload]);
    if (type === 'diagramPackList') {
      return { ok: true, rootAvailable: true, entries: [
        { name: 'known.ledgerpack.json', size: files.get('known.ledgerpack.json').length },
        ...[0, 1, 2, 3].map(index => ({ name: `bulk${index}.ledgerpack.json`, size: 4 * 1024 * 1024 })),
      ], total: 64 * 1024 * 1024 + 1, count: 5 };
    }
    return { ok: true, file: { name: payload.name, source: files.get(payload.name) } };
  };
  const [,, store] = await modules;
  const capped = store.createDiagramPackManager({ registry: original, builtIns: [], request });
  await capped.refresh();
  assert.equal(requests.filter(([type]) => type === 'diagramPackRead').length, 0);
  assert.equal(registry.resolveShape('bulk0.box'), undefined);
  assert.equal(capped.entries().filter(entry => entry.status === 'Not loaded').length, 5);
  assert.match(capped.state().error, /64 MiB/);
});

test('confirmed adds and removals use the host, and failed requests preserve the registry', async (t) => {
  const { manager, files, requests, registry } = await setup(t);
  await manager.refresh();
  assert.equal(manager.preview('../bad.ledgerpack.json', source('sample')).ok, false);
  assert.equal(manager.preview('bad.json', source('sample')).ok, false);
  assert.equal((await manager.add('bad.ledgerpack.json', '{')).ok, false);
  assert.ok(requests.every(([type]) => type !== 'diagramPackWrite'));
  assert.equal((await manager.add('sample.ledgerpack.json', source('sample'))).ok, true);
  assert.equal(registry.resolveShape('sample.box').name, 'Box');
  assert.equal(files.get('sample.ledgerpack.json'), source('sample'));
  assert.equal((await manager.pick()).cancelled, true);
  assert.equal((await manager.chooseFolder()).ok, true);
  assert.equal((await manager.remove('bad.json')).ok, false);
  assert.equal((await manager.remove('sample.ledgerpack.json')).ok, true);
  assert.equal(registry.resolveShape('sample.box'), undefined);
});

test('removing an invalid file never unregisters a built-in or another owner', async (t) => {
  const { manager, registry } = await setup(t, [['invalid.ledgerpack.json', '{']]);
  await manager.refresh();
  assert.equal(manager.entries()[0].status, 'Invalid');
  assert.equal((await manager.remove('invalid.ledgerpack.json')).ok, true);
  assert.equal(registry.resolveShape('basic.rect').name, 'Rectangle');
});

test('a failed refresh preserves installed packs; an unavailable folder and an external collision do not unregister another owner', async (t) => {
  const [registry, basic, store] = await modules;
  let listing = { ok: true, rootAvailable: true, entries: [{ name: 'a.ledgerpack.json', size: 100 }] };
  let read = source('sample');
  let failure = false;
  const manager = store.createDiagramPackManager({
    registry, builtIns: basic.builtInShapePacks,
    request: async (type) => {
      if (failure) throw new Error('Host unavailable');
      if (type === 'diagramPackList') return listing;
      return { ok: true, file: { name: 'a.ledgerpack.json', source: read } };
    },
  });
  t.after(() => registry.unregisterPack('sample'));
  await manager.refresh();
  failure = true;
  await manager.refresh();
  assert.equal(manager.state().error, 'Host unavailable');
  assert.equal(registry.resolveShape('sample.box').name, 'Box');
  failure = false;
  listing = { ok: false, message: 'Permission lost', rootAvailable: false };
  await manager.refresh();
  assert.equal(registry.resolveShape('sample.box'), undefined);
  assert.equal(manager.state().rootAvailable, false);
  listing = { ok: true, rootAvailable: true, entries: [{ name: 'a.ledgerpack.json', size: 100 }] };
  registry.registerPack(pack('sample'));
  read = source('sample');
  await manager.refresh();
  assert.equal(manager.entries()[0].status, 'Conflict');
  assert.equal(registry.resolveShape('sample.box').name, 'Box');
});

test('device preference failures are session-only and the filename fallback is portable', async () => {
  const [registry, basic, store] = await modules;
  const manager = store.createDiagramPackManager({ registry, builtIns: basic.builtInShapePacks,
    request: async () => ({ ok: true, rootAvailable: true, entries: [] }),
    storage: { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } },
  });
  assert.equal(manager.hide('bad/id', true), false);
  assert.equal(manager.hide('sample', true), false);
  assert.equal(manager.hidden('sample'), true);
  const shared = globalThis.LedgerBoardDiagramTreeRules;
  try {
    globalThis.LedgerBoardDiagramTreeRules = undefined;
    assert.equal(manager.preview('sample.ledgerpack.json', source('sample')).ok, true);
    assert.equal(manager.preview('sample.json', source('sample')).ok, false);
    assert.equal(manager.preview('.hidden.ledgerpack.json', source('sample')).ok, false);
    assert.equal(manager.preview('con.ledgerpack.json', source('sample')).ok, false);
    assert.equal(manager.preview('', source('sample')).ok, false);
  } finally {
    globalThis.LedgerBoardDiagramTreeRules = shared;
  }
});

test('missing refs name only unregistered packs across all pages and never name a hidden pack', async (t) => {
  const { manager, store } = await setup(t, [['sample.ledgerpack.json', source('sample')]]);
  await manager.refresh();
  const document = { pages: {
    p1: { objects: { a: { kind: 'shape', shape: 'sample.box' }, b: { kind: 'shape', shape: 'gone.box' } } },
    p2: { objects: { c: { kind: 'shape', shape: 'gone.other' }, d: { kind: 'shape', shape: 'another.box' }, e: { kind: 'rect' } } },
  } };
  manager.hide('sample', true);
  assert.deepEqual(store.missingShapePacks(document, manager.registry()), ['another', 'gone']);
  assert.deepEqual(store.missingShapePacks(null, manager.registry()), []);
});

test('the pack folder naming and cap rules are shared and distinct from diagrams', () => {
  assert.equal(rules.PACK_FOLDER, 'packs');
  assert.equal(rules.PACK_EXTENSION, '.ledgerpack.json');
  assert.equal(rules.PACK_COUNT_LIMIT, 2048);
  assert.equal(rules.PACK_TOTAL_BYTE_LIMIT, 64 * 1024 * 1024);
  assert.equal(rules.PACK_SCAN_LIMIT, 5000);
  assert.equal(rules.PACK_BYTE_LIMIT, 4 * 1024 * 1024);
  assert.equal(rules.isPackFolderName('PaCkS'), true);
  assert.equal(rules.isPackFolderName('nested/packs'), false);
  assert.equal(rules.isPackFileName('cloud.LEDGERPACK.JSON'), true);
  assert.equal(rules.packFileNameProblem('cloud.ledgerpack.json'), null);
  assert.equal(rules.isValidDiagramName('cloud.ledgerpack.json'), false);
  for (const name of ['../cloud.ledgerpack.json', 'packs/cloud.ledgerpack.json', 'cloud\\evil.ledgerpack.json', '.ledgerpack.json', 'cloud.json']) {
    assert.ok(rules.packFileNameProblem(name), name);
  }
  assert.equal(rules.packFolderVisible('packs', []), false);
  assert.equal(rules.packFolderVisible('packs', [{ name: 'a.ledgerpack.json' }]), false);
  assert.equal(rules.packFolderVisible('packs', [{ name: 'a.ledgerpack.json' }, { name: 'Flow.ledgerdraw' }]), true);
  assert.equal(rules.packFolderVisible('packs', [{ name: 'notes.txt' }]), true);
  assert.equal(rules.packFolderVisible('other', []), true);
});

test('registry revisions invalidate geometry for the same drawing object when a pack changes', async (t) => {
  const [registry, , store] = await modules;
  const geometry = await import('../../src/webview/diagram-geometry.mjs');
  const routing = await import('../../src/webview/diagram-routing.mjs');
  const object = { kind: 'shape', shape: 'sample.box', box: [0, 0, 80, 40] };
  const page = { name: 'Page', objects: { a: object, b: { kind: 'rect', box: [200, 0, 80, 40] },
    e: { kind: 'arrow', from: ['a', 'east'], to: ['b', 'west'] } }, order: ['a', 'b', 'e'] };
  const before = registry.packRegistryVersion();
  const initial = geometry.nodeOutline(object);
  const route = routing.connectorGeometry(page, 'e');
  registry.registerPack(pack('sample'));
  t.after(() => registry.unregisterPack('sample'));
  assert.ok(registry.packRegistryVersion() > before);
  assert.notEqual(geometry.nodeOutline(object), initial);
  assert.notEqual(routing.connectorGeometry(page, 'e'), route);
  assert.deepEqual(store.missingShapePacks({ pages: { p1: page } }, registry), []);
});

test('the preview rejects built-ins, existing filenames and external registrations without changing them', async (t) => {
  const { manager, registry } = await setup(t, [['sample.ledgerpack.json', source('sample')]]);
  await manager.refresh();
  assert.match(manager.preview('builtin.ledgerpack.json', source('basic')).errors[0], /built.in/);
  assert.match(manager.preview('aws-groups.ledgerpack.json', source('aws-groups')).errors[0], /built.in/);
  assert.match(manager.preview('SAMPLE.LEDGERPACK.JSON', source('other')).errors[0], /already exists/);
  registry.registerPack(pack('external'));
  t.after(() => registry.unregisterPack('external'));
  assert.match(manager.preview('external.ledgerpack.json', source('external')).errors[0], /already registered/);
  assert.equal(registry.resolveShape('external.box').name, 'Box');
});

test('host listing errors, oversized files and failed reads are shown and never registered', async () => {
  const [registry, basic, store] = await modules;
  const manager = store.createDiagramPackManager({
    registry, builtIns: basic.builtInShapePacks,
    request: async (type, payload) => type === 'diagramPackList'
      ? { ok: true, entries: [
        { name: 'linked.ledgerpack.json', error: 'Linked file' },
        { name: 'large.ledgerpack.json', size: 4 * 1024 * 1024 + 1 },
        { name: 'unreadable.ledgerpack.json', size: 10 },
        { name: 'missing.ledgerpack.json' },
        { name: 'bad/name.ledgerpack.json', size: 10 },
        null,
      ] }
      : payload.name === 'unreadable.ledgerpack.json'
        ? { ok: false, message: 'Cannot read' }
        : { ok: true, file: { name: payload.name } },
  });
  await manager.refresh();
  assert.deepEqual(manager.entries().map(entry => entry.status), ['Invalid', 'Invalid', 'Invalid', 'Invalid', 'Invalid']);
  assert.match(manager.entries().find(entry => entry.name === 'linked.ledgerpack.json').errors[0], /Linked/);
  assert.match(manager.entries().find(entry => entry.name === 'large.ledgerpack.json').errors[0], /4 MiB/);
  assert.match(manager.entries().find(entry => entry.name === 'unreadable.ledgerpack.json').errors[0], /Cannot read/);
  assert.match(manager.entries().find(entry => entry.name === 'missing.ledgerpack.json').errors[0], /could not be read/);
  assert.ok(manager.entries().find(entry => entry.name === 'bad/name.ledgerpack.json').errors.length);
});

test('duplicate filenames and registration failures are reported; subscribers can unsubscribe', async () => {
  const [registry, basic, store] = await modules;
  let calls = 0;
  const manager = store.createDiagramPackManager({
    registry: { ...registry, registerPack: () => { throw new Error('Registration refused'); } },
    builtIns: basic.builtInShapePacks,
    request: async (type) => type === 'diagramPackList'
      ? { ok: true, entries: [{ name: 'same.ledgerpack.json' }, { name: 'SAME.LEDGERPACK.JSON' }, { name: 'other.ledgerpack.json' }] }
      : { ok: true, file: { source: source('sample') } },
  });
  const off = manager.subscribe(() => { calls += 1; });
  await manager.refresh();
  assert.equal(calls, 1);
  assert.equal(manager.entries().find(entry => entry.name === 'SAME.LEDGERPACK.JSON').status, 'Conflict');
  assert.equal(manager.entries().find(entry => entry.name === 'other.ledgerpack.json').status, 'Invalid');
  assert.match(manager.entries().find(entry => entry.name === 'other.ledgerpack.json').errors[0], /Registration refused|already registered/);
  off();
  await manager.refresh();
  assert.equal(calls, 1);
});

test('refreshes coalesce, surface generic failures and do not register a changed ID under a folder cap', async (t) => {
  const [registry, basic, store] = await modules;
  let release;
  let attempts = 0;
  const deferred = store.createDiagramPackManager({
    registry, builtIns: basic.builtInShapePacks,
    request: () => {
      attempts += 1;
      return attempts === 1 ? new Promise(resolve => { release = resolve; }) : Promise.resolve({ ok: false });
    },
  });
  const first = deferred.refresh();
  const second = deferred.refresh();
  assert.equal(first, second);
  release({ ok: true, entries: [] });
  await first;
  assert.equal(attempts, 2);
  assert.match(deferred.state().error, /could not be listed/);

  let capped = false;
  let text = source('old');
  const manager = store.createDiagramPackManager({
    registry, builtIns: basic.builtInShapePacks,
    request: async (type) => type === 'diagramPackList'
      ? { ok: true, entries: [{ name: 'known.ledgerpack.json', size: 100 }], ...(capped ? { total: 64 * 1024 * 1024 + 1 } : {}) }
      : { ok: true, file: { source: text } },
  });
  t.after(() => registry.unregisterPack('old'));
  await manager.refresh();
  assert.equal(registry.resolveShape('old.box').name, 'Box');
  capped = true;
  text = source('new');
  await manager.refresh();
  assert.equal(registry.resolveShape('old.box'), undefined);
  assert.equal(registry.resolveShape('new.box'), undefined);
  assert.equal(manager.entries()[0].status, 'Not loaded');
});

test('manager fallbacks report host failures and do not claim an unlisted write succeeded', async () => {
  const [registry, basic, store] = await modules;
  const manager = store.createDiagramPackManager({
    registry, builtIns: basic.builtInShapePacks,
    request: async (type) => type === 'diagramPackList' ? { ok: true, entries: [] } : type === 'diagramPackWrite' ? { ok: true } : undefined,
  });
  assert.deepEqual(manager.builtIns().map(pack => pack.id), ['basic', 'flowchart', 'symbols', 'annotation', 'azure-groups', 'aws-groups', 'cloud-boundaries', 'services']);
  assert.deepEqual(manager.hiddenIds(), []);
  assert.match((await manager.add('sample.ledgerpack.json', source('sample'))).message, /could not be listed/);
  assert.match((await manager.remove('sample.ledgerpack.json')).message, /could not be removed/);
  const invalid = store.createDiagramPackManager({
    registry, builtIns: basic.builtInShapePacks,
    request: async (type) => type === 'diagramPackList'
      ? { ok: true, entries: [{ name: 'sample.ledgerpack.json', error: 'Host refused it' }] }
      : { ok: true },
  });
  assert.match((await invalid.add('sample.ledgerpack.json', source('sample'))).message, /Host refused/);
  const absent = store.createDiagramPackManager({ registry, builtIns: basic.builtInShapePacks,
    request: async () => undefined });
  assert.match((await absent.add('sample.ledgerpack.json', source('sample'))).message, /could not be added/);
  assert.match((await absent.remove('sample.ledgerpack.json')).message, /could not be removed/);
});

test('the native icon picker and host request are forwarded without project writes', async () => {
  const [registry, , store] = await modules;
  const requests = [];
  const manager = store.createDiagramPackManager({ registry, request: async (type, payload) => {
    requests.push([type, payload]);
    return { ok: true, files: [] };
  } });
  assert.deepEqual(await manager.pickIcons('azure'), { ok: true, files: [] });
  assert.deepEqual(await manager.request('diagramIconRead', { provider: 'azure' }), { ok: true, files: [] });
  assert.deepEqual(requests, [['diagramIconOpen', { provider: 'azure' }], ['diagramIconRead', { provider: 'azure' }]]);
});

test('storage, listing caps, sort ties and thrown strings have safe fallback paths', async (t) => {
  const [registry, basic, store] = await modules;
  const manager = store.createDiagramPackManager({
    registry, builtIns: basic.builtInShapePacks,
    storage: { getItem: () => '{}' },
    request: async () => ({ ok: true, entries: null }),
  });
  assert.deepEqual(manager.hiddenIds(), []);
  await manager.refresh();
  assert.deepEqual(manager.entries(), []);
  const filtered = store.createDiagramPackManager({
    registry, builtIns: basic.builtInShapePacks, storage: { getItem: () => '["sample","bad/id",42]' },
    request: async () => ({ ok: true, entries: [] }),
  });
  assert.deepEqual(filtered.hiddenIds(), ['sample']);
  const cap = store.createDiagramPackManager({
    registry, builtIns: basic.builtInShapePacks,
    request: async () => ({ ok: true, error: 'Explicit cap', truncated: true, entries: [{ name: 'a.ledgerpack.json' }] }),
  });
  await cap.refresh();
  assert.equal(cap.entries()[0].status, 'Not loaded');
  assert.equal(cap.state().error, 'Explicit cap');
  const count = store.createDiagramPackManager({
    registry, builtIns: basic.builtInShapePacks,
    request: async () => ({ ok: true, count: 2049, entries: [] }),
  });
  await count.refresh();
  assert.match(count.state().error, /2048/);
  const failure = store.createDiagramPackManager({
    registry, builtIns: basic.builtInShapePacks,
    request: async () => {
      const error = new Error();
      error.message = undefined;
      error.toString = () => 'host failed';
      throw error;
    },
  });
  await failure.refresh();
  assert.equal(failure.state().error, 'host failed');
  const tied = store.createDiagramPackManager({
    registry, builtIns: basic.builtInShapePacks,
    request: async (type) => type === 'diagramPackList'
      ? { ok: true, entries: [{ name: 'SAME.ledgerpack.json' }, { name: 'same.ledgerpack.json' }] }
      : { ok: true, file: { source: source('sample') } },
  });
  await tied.refresh();
  assert.equal(tied.entries().filter(entry => entry.status === 'Conflict').length, 1);
  registry.unregisterPack('sample');
  const bad = store.createDiagramPackManager({
    registry: { ...registry, registerPack: () => {
      const error = new Error();
      error.message = undefined;
      error.toString = () => 'registration failed';
      throw error;
    } }, builtIns: basic.builtInShapePacks,
    request: async (type) => type === 'diagramPackList'
      ? { ok: true, entries: [{ name: 'sample.ledgerpack.json' }] }
      : { ok: true, file: { source: source('sample') } },
  });
  await bad.refresh();
  assert.equal(bad.entries()[0].errors[0], 'registration failed');
  let version = '1.0.0';
  const same = store.createDiagramPackManager({
    registry, builtIns: basic.builtInShapePacks,
    request: async (type) => type === 'diagramPackList'
      ? { ok: true, entries: [{ name: 'sample.ledgerpack.json' }] }
      : { ok: true, file: { source: source('sample', { version }) } },
  });
  await same.refresh();
  t.after(() => registry.unregisterPack('sample'));
  assert.equal(registry.resolveShape('sample.box').name, 'Box');
  version = '2.0.0';
  await same.refresh();
  assert.equal(registry.listPacks().find(pack => pack.id === 'sample').version, '2.0.0');
  assert.deepEqual(store.missingShapePacks({ pages: { empty: null } }, registry), []);
});
