const assert = require('node:assert/strict');
const test = require('node:test');
const { makeZip } = require('../fixtures/project-files.js');
const projectFiles = require('../../src/webview/project-files.js');

const sets = import('../../src/webview/diagram-icon-sets.mjs');
const store = import('../../src/webview/diagram-icon-store.mjs');
const packs = import('../../src/webview/diagram-packs.mjs');

function file(name, entries) {
  const data = makeZip(entries);
  return { name, size: data.length, slice: (start, end) => ({ arrayBuffer: async () => Uint8Array.from(data.subarray(start, end)).buffer }) };
}

function svg(colour = '#123456', extra = '') {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 18"><title>A &amp;amp; B</title><defs><linearGradient id="g"><stop stop-color="${colour}"/></linearGradient><clipPath id="c"><path d="M0 0h18v18H0z"/></clipPath><mask id="m"><path d="M0 0h18v18H0z"/></mask></defs><style>.same{fill:url(#g)}</style><path class="same" clip-path="url(#c)" mask="url(#m)" d="M0 0h18v18H0z"/><use href="#c"/>${extra}</svg>`;
}

test('Azure imports exact artwork, deduplicates copies and keeps all folder search terms', async t => {
  const { readIconSet } = await sets;
  const api = await packs;
  const art = svg();
  const archive = file('azure.zip', [
    { name: 'Icons/security/10245-icon-service-Key-Vaults.svg', source: art },
    { name: 'Icons/other/10245-icon-service-Key-Vaults.svg', source: art },
    { name: 'Icons/ai + machine learning/10044-icon-service-Cognitive-Search.svg', source: svg('#654321') },
  ]);
  const pack = await readIconSet('azure', [{ file: archive }], { files: projectFiles });
  assert.equal(pack.shapes.length, 2);
  const key = pack.shapes.find(shape => shape.id === 'key-vault');
  assert.equal(key.name, 'Key Vault');
  assert.equal(key.geometry[0].svg, art);
  assert.equal(key.geometry[0].tile, true);
  assert.ok(key.keywords.includes('security'));
  assert.ok(key.keywords.includes('other'));
  assert.equal(key.category, 'security');
  assert.equal(pack.shapes.find(shape => shape.id === 'ai-search').name, 'Azure AI Search');
  assert.deepEqual(api.validatePack(pack), { ok: true, errors: [] });
  api.registerDeviceIconPack(pack);
  t.after(() => api.unregisterDeviceIconPack(pack.id));
  const normal = api.shapeGeometry('azure-icons.key-vault', 112, 104);
  assert.deepEqual(normal.paths[0].image, { x: 24, y: 0, width: 64, height: 64 });
  assert.deepEqual(normal.ports.map(({ x, y }) => [x, y]), [[56, 0], [88, 32], [56, 104], [24, 32]]);
  const large = api.shapeGeometry('azure-icons.key-vault', 224, 208);
  assert.deepEqual(large.paths[0].image, { x: 48, y: 0, width: 128, height: 128 });
  assert.deepEqual(large.ports.map(({ x, y }) => [x, y]), [[112, 0], [176, 64], [112, 208], [48, 64]]);
  assert.deepEqual(large.textBox, { x: 2, y: 130, width: 220, height: 78 });
  assert.equal(key.ports.find(port => port.id === 'south').y, 'h');
});

test('dark Azure and Google artwork gets a light tile without changing bright artwork or AWS dark partners', async () => {
  const { readIconSet } = await sets;
  for (const provider of ['azure', 'google']) {
    const pack = await readIconSet(provider, [{ files: [
      { path: `${provider}/dark.svg`, source: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 18"><path style="fill:#111;stroke:#0078d4" d="M0 0h18v18H0z"/></svg>' },
      { path: `${provider}/bright.svg`, source: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 18"><path fill="#ffcc00" d="M0 0h18v18H0z"/></svg>' },
      { path: `${provider}/stroke.svg`, source: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 18"><path fill="none" stroke="rgb(10%,10%,10%)" d="M0 0h18v18H0z"/></svg>' },
      { path: `${provider}/transparent.svg`, source: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 18"><path fill="rgba(0,0,0,0)" d="M0 0h18v18H0z"/></svg>' },
    ] }], { files: projectFiles });
    assert.equal(pack.shapes.find(shape => shape.id === 'dark').geometry[0].tile, true);
    assert.equal(pack.shapes.find(shape => shape.id === 'bright').geometry[0].tile, false);
    assert.equal(pack.shapes.find(shape => shape.id === 'stroke').geometry[0].tile, true);
    assert.equal(pack.shapes.find(shape => shape.id === 'transparent').geometry[0].tile, false);
  }
});

test('icon colours distinguish transparency, invalid channels and primary paint from stroke', async () => {
  const { readIconSet } = await sets;
  const paint = (id, body) => ({ path: `Icons/${id}.svg`, source: `<svg viewBox="0 0 18 18"><path ${body} d="M0 0h18v18H0z"/></svg>` });
  const pack = await readIconSet('azure', { files: [
    paint('short', 'fill="#000f"'),
    paint('transparent', 'fill="#00000040"'),
    paint('opaque', 'fill="#000000ff"'),
    paint('invalid', 'fill="#12"'),
    paint('invalid-channel', 'fill="rgb(no, 2, 3)"'),
    paint('white', 'fill="white"'),
    paint('white-stroke', 'fill="white" stroke="black"'),
    paint('grey', 'fill="gray"'),
    paint('bright', 'fill="#e0e0e0" stroke="#111"'),
    paint('mixed', 'fill="#111" stroke="#eee"'),
    paint('percent', 'stroke="rgb(10%,10%,10%)"'),
    paint('rgba', 'stroke="rgba(0,0,0,0.2)"'),
  ] }, { files: projectFiles });
  const tiles = Object.fromEntries(pack.shapes.map(shape => [shape.id, shape.geometry[0].tile]));
  assert.deepEqual(tiles, { short: true, transparent: false, opaque: true, invalid: false, 'invalid-channel': false,
    white: false, 'white-stroke': true, grey: false, bright: false, mixed: true, percent: true, rgba: false });
});

test('AWS preserves identical variants and keeps distinct unmarked variants apart', async () => {
  const { readIconSet } = await sets;
  const pack = await readIconSet('aws', { files: [
    { path: 'Resource-Icons/Res_General-Icons/Res_48_Dark/Res_Mirror_48_Dark.svg', source: svg('#123456') },
    { path: 'Resource-Icons/Res_General-Icons/Res_48_Light/Res_Mirror_48_Light.svg', source: svg('#123456') },
    { path: 'Resource-Icons/Res_General-Icons/Res_48_Dark/Res_Split_48.svg', source: svg('#654321') },
    { path: 'Resource-Icons/Res_General-Icons/Res_48_Light/Res_Split_48.svg', source: svg('#abcdef') },
    { path: 'Res_Unfiled_48.svg', source: svg('#112233') },
  ] }, { files: projectFiles });
  assert.equal(pack.shapes.filter(shape => shape.id === 'mirror').length, 1);
  assert.equal(pack.shapes.filter(shape => shape.name.startsWith('Split')).length, 2);
  assert.equal(pack.shapes.find(shape => shape.id === 'unfiled').name, 'Unfiled');
});

test('an archive with no skip count still yields safely when browser timing is absent', async t => {
  const { readIconSet } = await sets;
  const timing = Object.getOwnPropertyDescriptor(globalThis, 'performance');
  const scheduler = Object.getOwnPropertyDescriptor(globalThis, 'scheduler');
  t.after(() => {
    if (timing) Object.defineProperty(globalThis, 'performance', timing); else delete globalThis.performance;
    if (scheduler) Object.defineProperty(globalThis, 'scheduler', scheduler); else delete globalThis.scheduler;
  });
  let yields = 0;
  Object.defineProperty(globalThis, 'performance', { configurable: true, value: undefined });
  Object.defineProperty(globalThis, 'scheduler', { configurable: true, value: { yield: async () => { yields++; } } });
  const files = { iconArchive: async () => ({ entries: [{ path: 'Icons/security/example.svg', source: svg() }],
    read: async entry => entry.source }) };
  const pack = await readIconSet('azure', { file: 'archive' }, { files });
  assert.equal(pack.shapes[0].id, 'example');
  assert.equal(yields, 1);
  await assert.rejects(readIconSet('azure', { files: [{ path: 'Icons/example.svg', source: svg() }] }, { files }),
    /No Azure SVG icons were found/);
});

test('AWS selects 64px services and keeps resource variants and group artwork', async () => {
  const { readIconSet } = await sets;
  const art = svg();
  const archive = file('aws.zip', [
    { name: 'Architecture-Service-Icons/Arch_Compute/48/Arch_AWS-Lambda_48.svg', source: svg('#aaaaaa') },
    { name: 'Architecture-Service-Icons/Arch_Compute/64/Arch_AWS-Lambda_64.svg', source: art },
    { name: 'Resource-Icons/Res_General-Icons/Res_48_Dark/Res_Arrow_48_Dark.svg', source: svg('#abcdef') },
    { name: 'Resource-Icons/Res_General-Icons/Res_48_Light/Res_Arrow_48_Light.svg', source: art },
    { name: 'Architecture-Group-Icons/Group.svg', source: art },
    { name: '__MACOSX/._Arch_AWS-Lambda_64.svg', source: 'not SVG' },
  ]);
  const pack = await readIconSet('aws', [{ file: archive }], { files: projectFiles });
  assert.equal(pack.shapes.length, 3);
  assert.equal(pack.shapes.find(shape => shape.id === 'lambda').geometry[0].svg, art);
  const arrow = pack.shapes.find(shape => shape.id === 'arrow');
  assert.equal(arrow.name, 'Arrow');
  assert.equal(arrow.geometry[0].svg, art);
  assert.equal(arrow.geometry[0].darkSvg, svg('#abcdef'));
  assert.equal(arrow.geometry[0].tile, false);
  assert.ok(pack.shapes.every(shape => shape.container !== true));
});

test('AWS IDs stay valid and follow filenames rather than archive order', async () => {
  const { readIconSet } = await sets;
  const inputs = [
    { path: 'Architecture-Service-Icons/Arch_Compute/64/Arch_Amazon-Simple-Storage-Service-Glacier-Archive_64.svg', source: svg('#123456') },
    { path: 'Resource-Icons/Res_Storage/Res_Amazon-Simple-Storage-Service-Glacier-Archive_48.svg', source: svg('#654321') },
    { path: 'Resource-Icons/Res_General-Icons/Res_3D-Arrow_48.svg', source: svg('#abcdef') },
  ];
  const forward = await readIconSet('aws', [{ files: inputs }], { files: projectFiles });
  const reverse = await readIconSet('aws', [{ files: [...inputs].reverse() }], { files: projectFiles });
  assert.equal(forward.shapes.length, 3);
  assert.deepEqual(forward.shapes.map(shape => [shape.id, shape.geometry[0].svg]).sort(),
    reverse.shapes.map(shape => [shape.id, shape.geometry[0].svg]).sort());
  assert.ok(forward.shapes.every(shape => /^[a-z][a-z0-9-]{0,31}$/.test(shape.id)));
  assert.ok(forward.shapes.some(shape => shape.id.startsWith('icon-3d')));
  assert.deepEqual((await packs).validatePack(forward), { ok: true, errors: [] });
});

test('AWS resources use short distinctive names and preserve their full names for tooltips and search', async () => {
  const { readIconSet } = await sets;
  const paths = {
    'AWS-Identity-Access-Management_MFA-Token': 'IAM MFA Token',
    'AWS-Identity-Access-Management_IAM-Access-Analyzer': 'IAM Access Analyzer',
    'Amazon-Braket_Simulator-1': 'Braket Simulator 1',
    'Amazon-VPC_Flow-Logs': 'VPC Flow Logs',
    'AWS-App-Mesh_Virtual-Node': 'App Mesh Virtual Node',
    'AWS-IoT_Thing_Bicycle': 'IoT Bicycle',
    'Elastic-Load-Balancing_Classic-Load-Balancer': 'Classic Load Balancer',
    'AWS-Transfer-Family_AWS-FTP': 'Transfer Family FTP',
    'Amazon-Elastic-Container-Registry_Repository': 'ECR Repository',
    'Amazon-Route-53_Route-Table': 'Route 53 Table',
    'AWS-Systems-Manager_Patch-Manager': 'Systems Manager Patch Manager',
  };
  const data = await readIconSet('aws', [{ files: Object.keys(paths).map((stem, index) => ({
    path: `Resource-Icons/Res_Other/Res_${stem}_48.svg`, source: svg(`#${String(index + 1).padStart(6, '0')}`),
  })) }], { files: projectFiles });
  for (const [stem, name] of Object.entries(paths)) {
    const shape = data.shapes.find(entry => entry.name === name);
    assert.ok(shape, name);
    assert.equal(shape.fullName, stem.replace(/[-_]/g, ' '));
    assert.ok(shape.keywords.some(keyword => keyword.length && stem.replace(/[-_]/g, ' ').includes(keyword)));
  }
  assert.deepEqual((await packs).validatePack(data), { ok: true, errors: [] });
  const api = await packs;
  const ref = data.shapes.find(shape => shape.name === 'IAM MFA Token').id;
  assert.ok(api.searchShapes('AWS Identity Access Management MFA Token', { packs: [{ ...data, shapes: data.shapes.map(shape => ({ ...shape, ref: `${data.id}.${shape.id}` })) }] })
    .includes(`${data.id}.${ref}`));
});

test('icon import reports skipped pictures with a full stop and yields while processing a large set', async () => {
  const { readIconSet, iconMessage } = await sets;
  assert.equal(iconMessage({ provider: 'azure', count: 1, skipped: 9 }), 'Added 1 Azure icon. 9 pictures could not be used.');
  assert.equal(iconMessage({ provider: 'aws', count: 2, skipped: 1 }), 'Added 2 AWS icons. One picture could not be used.');
  assert.equal(iconMessage({ provider: 'azure', count: 634, stored: false, browser: true }),
    'Added 634 Azure icons for now. This browser could not keep them, so add the ZIP again next time.');
  assert.equal(iconMessage({ provider: 'aws', count: 1, skipped: 1, stored: false, browser: true }),
    'Added 1 AWS icon for now. This browser could not keep it, so add the ZIP again next time. One picture could not be used.');
  assert.equal(iconMessage({ provider: 'google', count: 2, stored: false, browser: false }),
    'Added 2 Google Cloud icons for now. This device could not keep them, so add the ZIP again next time.');
  const yields = [];
  const previous = globalThis.performance;
  const scheduler = globalThis.scheduler;
  let time = 0;
  Object.defineProperty(globalThis, 'performance', { configurable: true, value: { now: () => time } });
  Object.defineProperty(globalThis, 'scheduler', { configurable: true, value: { yield: async () => yields.push(time) } });
  try {
    const data = await readIconSet('azure', [{ files: Array.from({ length: 35 }, (_, index) => ({
      path: `Icons/security/${index}-icon-service-Icon-${index}.svg`,
      get source() { time += 9; return svg(`#${String(index + 1).padStart(6, '0')}`); },
    })) }], { files: projectFiles });
    assert.equal(data.shapes.length, 35);
    assert.ok(yields.length >= 3);
  } finally {
    Object.defineProperty(globalThis, 'performance', { configurable: true, value: previous });
    Object.defineProperty(globalThis, 'scheduler', { configurable: true, value: scheduler });
  }
});

test('Azure keeps distinct artwork under the same filename and corrects product names', async () => {
  const { readIconSet } = await sets;
  const pack = await readIconSet('azure', [{ files: [
    { path: 'Icons/compute/00330-icon-service-Workspaces.svg', source: svg('#123456') },
    { path: 'Icons/compute/00400-icon-service-Workspaces.svg', source: svg('#654321') },
    { path: 'Icons/networking/02302-icon-service-Load-Balancer-Hub.svg', source: svg('#112233') },
    { path: 'Icons/networking/029029174-icon-service-Load-Balancer-Hub.svg', source: svg('#445566') },
    { path: 'Icons/integration/02987-icon-service-pubsub.svg', source: svg('#abcdef') },
    { path: 'Icons/other/033112809-icon-service-promethus.svg', source: svg('#fedcba') },
  ] }], { files: projectFiles });
  assert.equal(pack.shapes.find(shape => shape.id === 'workspaces-00330').name, 'Workspaces (00330)');
  assert.equal(pack.shapes.find(shape => shape.id === 'workspaces-00400').name, 'Workspaces (00400)');
  assert.equal(pack.shapes.find(shape => shape.id === 'load-balancer-hub-classic').name, 'Load Balancer Hub (classic)');
  assert.equal(pack.shapes.find(shape => shape.id === 'load-balancer-hub').name, 'Load Balancer Hub');
  assert.equal(pack.shapes.find(shape => shape.id === 'pubsub').name, 'Web PubSub');
  assert.equal(pack.shapes.find(shape => shape.id === 'prometheus').name, 'Prometheus');
});

test('a bad picture is skipped while usable pictures are added and reported', async () => {
  const { readIconSet } = await sets;
  const progress = [];
  const pack = await readIconSet('azure', [{ files: [
    { path: 'Icons/security/10245-icon-service-Key-Vaults.svg', source: svg() },
    { path: 'Icons/security/evil.svg', source: svg('#123456', '<script>alert(1)</script>') },
    { path: 'Icons/security/other.svg', source: svg('#abcdef') },
  ] }], { files: projectFiles, progress: value => progress.push(value) });
  assert.equal(pack.shapes.length, 2);
  assert.equal(progress.at(-1).skipped, 1);
  await assert.rejects(readIconSet('azure', [{ files: [
    { path: 'Icons/security/evil.svg', source: svg('#123456', '<script>alert(1)</script>') },
  ] }], { files: projectFiles }), /No Azure SVG icons could be used/);
});

test('Google merges all three sets in either order and keeps modern artwork for overlaps', async () => {
  const { readIconSet } = await sets;
  const { mergeIconPacks } = await store;
  const modern = svg('#abcdef').replace('0 0 18 18', '0 0 512 512');
  const legacy = svg('#123456');
  const core = await readIconSet('google', [{ file: file('gcp-core.zip', [
    { name: 'Google Cloud Icons/Unique Icons/Cloud Run/SVG/Cloud_Run-512-color.svg', source: modern },
  ]) }], { files: projectFiles });
  const categories = await readIconSet('google', [{ file: file('gcp-category.zip', [
    { name: 'Google Cloud Icons/Category Icons/Compute/SVG/Compute-512-color.svg', source: modern },
  ]) }], { files: projectFiles });
  const old = await readIconSet('google', [{ file: file('gcp-legacy.zip', [
    { name: 'cloud_run/cloud_run.svg', source: legacy },
    { name: 'pubsub/pubsub.svg', source: legacy },
    { name: 'cloud_domains/cloud_domains.svg', source: legacy },
    { name: 'cloud_natural_language_api/cloud_natural_language_api.svg', source: legacy },
    { name: 'cloud_vpn/cloud_vpn.svg', source: legacy },
    { name: 'cloud_nat/cloud_nat.svg', source: legacy },
    { name: 'gke_on-prem/gke_on-prem.svg', source: legacy },
    { name: 'ai_platform/ai_platform.svg', source: legacy },
    { name: 'local_ssd/local_ssd.svg', source: legacy },
    { name: 'vmware_engine/vmware_engine.svg', source: legacy },
  ]) }], { files: projectFiles });
  const named = (stem) => old.shapes.find(shape => shape.id === stem);
  assert.equal(named('cloud-domains').category, 'networking');
  assert.equal(named('cloud-natural-language-api').category, 'ai');
  assert.ok(old.categories.some(category => category.id === 'networking' && category.name === 'Networking'));
  assert.ok(old.categories.some(category => category.id === 'ai' && category.name === 'AI'));
  assert.equal(named('cloud-vpn').name, 'Cloud VPN');
  assert.equal(named('cloud-nat').name, 'Cloud NAT');
  assert.equal(named('gke-on-prem').name, 'GKE on-prem');
  assert.equal(named('ai-platform').name, 'AI Platform');
  assert.equal(named('local-ssd').name, 'Local SSD');
  assert.equal(named('vmware-engine').name, 'VMware Engine');
  for (const merged of [mergeIconPacks(mergeIconPacks(core, categories), old), mergeIconPacks(mergeIconPacks(old, categories), core)]) {
    assert.equal(merged.shapes.length, 11);
    assert.equal(merged.shapes.find(shape => shape.id === 'cloud-run').geometry[0].svg, modern);
    assert.equal(merged.shapes.find(shape => shape.id === 'pub-sub').name, 'Pub/Sub');
  }
});

test('hostile icon files are refused and an existing project icon wins under the same ref', async t => {
  const { readIconSet } = await sets;
  const { ensureIconFragments } = await store;
  const api = await packs;
  const art = svg();
  await assert.rejects(readIconSet('azure', [{ file: file('azure.zip', [
    { name: 'Icons/security/key.svg', source: svg('#123456', '<script>alert(1)</script>') },
  ]) }], { files: projectFiles }), /No Azure SVG icons could be used/);
  await assert.rejects(readIconSet('azure', [{ file: file('azure.zip', [
    { name: 'Icons/security/key.svg', source: art },
    { name: 'Icons/security/key.svg', source: art },
  ]) }], { files: projectFiles }), /duplicate/);
  const device = await readIconSet('azure', [{ file: file('azure.zip', [
    { name: 'Icons/security/10245-icon-service-Key-Vaults.svg', source: art },
  ]) }], { files: projectFiles });
  api.registerDeviceIconPack(device);
  t.after(() => { api.unregisterDeviceIconPack(device.id); api.unregisterProjectIconPack(device.id); });
  const old = JSON.parse(JSON.stringify(device));
  old.iconSet.fragment = true;
  old.shapes[0].geometry[0].svg = svg('#abcdef');
  const reads = [];
  const request = async (type, payload) => {
    if (type === 'diagramPackWrite') return { ok: true, file: { name: payload.name, existing: true } };
    if (type === 'diagramPackRead') { reads.push(payload.name); return { ok: true, file: { source: JSON.stringify(old) } }; }
    throw new Error(type);
  };
  await ensureIconFragments(['azure-icons.key-vault'], { request });
  assert.deepEqual(reads, ['azure-icons-key-vault.ledgerpack.json']);
  assert.equal(api.resolveShape('azure-icons.key-vault').geometry[0].svg, old.shapes[0].geometry[0].svg);
});

test('gallery fragment listing and reads are reused until the folder changes', async t => {
  const { readIconSet } = await sets;
  const { loadProjectIconFragments, invalidateProjectIconFragments } = await store;
  const api = await packs;
  const pack = await readIconSet('azure', [{ file: file('azure.zip', [
    { name: 'Icons/security/10245-icon-service-Key-Vaults.svg', source: svg() },
  ]) }], { files: projectFiles });
  pack.iconSet.fragment = true;
  const calls = [];
  const request = async (type, payload) => {
    calls.push([type, payload.name]);
    if (type === 'diagramPackList') return { ok: true, entries: [{ name: 'azure-icons-key-vault.ledgerpack.json', size: 100, modified: 1 }] };
    return { ok: true, file: { source: JSON.stringify(pack) } };
  };
  t.after(() => { invalidateProjectIconFragments(); api.unregisterProjectIconPack(pack.id); });
  await loadProjectIconFragments(request, ['azure-icons.key-vault'], 'gallery');
  const version = api.packRegistryVersion();
  await loadProjectIconFragments(request, ['azure-icons.key-vault'], 'gallery');
  assert.equal(api.packRegistryVersion(), version);
  assert.deepEqual(calls, [['diagramPackList', undefined], ['diagramPackRead', 'azure-icons-key-vault.ledgerpack.json']]);
  invalidateProjectIconFragments();
  await loadProjectIconFragments(request, ['azure-icons.key-vault'], 'gallery');
  assert.equal(calls.length, 4);
});

test('gallery loading keeps all project fragments and shares in-flight reads with the manager', async t => {
  const { readIconSet } = await sets;
  const model = await store;
  const api = await packs;
  const pack = await readIconSet('azure', [{ files: [
    { path: 'Icons/security/10245-icon-service-Key-Vaults.svg', source: svg() },
    { path: 'Icons/ai/10044-icon-service-Cognitive-Search.svg', source: svg('#abcdef') },
  ] }], { files: projectFiles });
  pack.iconSet.fragment = true;
  model.invalidateProjectIconFragments();
  t.after(() => model.invalidateProjectIconFragments());
  const one = { ...pack, shapes: [pack.shapes[0]] };
  const calls = [];
  const request = async (type, payload) => {
    calls.push([type, payload.name]);
    if (type === 'diagramPackList') return { ok: true, entries: [{ name: 'azure-icons-key-vault.ledgerpack.json', size: 100, modified: 1 }] };
    return { ok: true, file: { source: JSON.stringify(one) } };
  };
  const entry = { name: 'azure-icons-key-vault.ledgerpack.json', size: 100, modified: 1 };
  await model.loadProjectIconFragments(request, ['azure-icons.key-vault'], 'shared');
  api.registerProjectIconPack(pack, { stored: true });
  model.invalidateProjectIconFragments({ clearRegistry: false });
  calls.length = 0;
  const version = api.packRegistryVersion();
  await Promise.all([model.readProjectIconFragment(request, entry.name, entry), model.readProjectIconFragment(request, entry.name, entry)]);
  await model.loadProjectIconFragments(request, ['azure-icons.key-vault'], 'shared');
  assert.deepEqual(calls, [['diagramPackRead', entry.name], ['diagramPackList', undefined]]);
  assert.equal(api.packRegistryVersion(), version);
  assert.ok(api.resolveShape('azure-icons.ai-search'));
  assert.ok(api.resolveShape('azure-icons.key-vault'));
});

test('a later failed icon write still registers earlier shared fragments', async t => {
  const { readIconSet } = await sets;
  const model = await store;
  const api = await packs;
  const art = svg();
  const pack = await readIconSet('azure', [{ file: file('azure.zip', [
    { name: 'Icons/security/10245-icon-service-Key-Vaults.svg', source: art },
    { name: 'Icons/ai/10044-icon-service-Cognitive-Search.svg', source: svg('#abcdef') },
  ]) }], { files: projectFiles });
  model.invalidateProjectIconFragments();
  api.registerDeviceIconPack(pack);
  t.after(() => { model.invalidateProjectIconFragments(); api.unregisterDeviceIconPack(pack.id); });
  const written = [];
  await assert.rejects(model.ensureIconFragments(['azure-icons.key-vault', 'azure-icons.ai-search'], {
    request: async (type, payload) => {
      if (type !== 'diagramPackWrite') throw new Error(`Unexpected ${type}`);
      written.push(payload.name);
      return payload.name.includes('ai-search') ? { ok: false, message: 'Folder is full.' } : { ok: true };
    },
  }), /Folder is full/);
  assert.deepEqual(written, ['azure-icons-key-vault.ledgerpack.json', 'azure-icons-ai-search.ledgerpack.json']);
  api.unregisterDeviceIconPack(pack.id);
  assert.equal(api.resolveShape('azure-icons.key-vault').geometry[0].svg, art);
  assert.equal(api.resolveShape('azure-icons.ai-search'), undefined);
});

test('unknown Google filenames receive useful groups and AWS resources keep short service names', async () => {
  const { readIconSet } = await sets;
  const google = await readIconSet('google', [{ files: [
    ['cloud_secret_probe', 'Security'], ['cloud_database_probe', 'Databases'], ['cloud_bucket_probe', 'Storage'],
    ['cloud_network_probe', 'Networking'], ['cloud_eventarc_probe', 'Messaging'], ['cloud_dataflow_probe', 'Data analytics'],
    ['cloud_kubernetes_probe', 'Containers'], ['cloud_compute_probe', 'Compute'], ['cloud_ai_probe', 'AI'],
    ['cloud_monitor_probe', 'Observability'], ['cloud_deploy_probe', 'DevOps'], ['cloud_map_probe', 'Maps'],
    ['cloud_video_probe', 'Media'], ['cloud_mystery_probe', 'Other'],
  ].map(([name], index) => ({ path: `${name}/${name}.svg`, source: svg(`#${index.toString(16).padStart(6, '0')}`) })) }], { files: projectFiles });
  const groups = ['Security', 'Databases', 'Storage', 'Networking', 'Messaging', 'Data analytics', 'Containers', 'Compute', 'AI',
    'Observability', 'DevOps', 'Maps', 'Media', 'Other'];
  for (const name of groups) assert.ok(google.categories.some(category => category.name === name), name);
  const aws = await readIconSet('aws', [{ files: [
    { path: 'Resource-Icons/Res_Storage/Res_Amazon-Simple-Storage-Service_S3-One-Zone-IA_48.svg', source: svg('#123456') },
    { path: 'Resource-Icons/Res_Containers/Res_Amazon-Elastic-Container-Service_Container-2_48.svg', source: svg('#654321') },
    { path: 'Resource-Icons/Res_Compute/Res_Unknown-Service_Something_48.svg', source: svg('#abcdef') },
    { path: 'Category-Icons/Arch-Category_Compute_64.svg', source: svg('#fedcba') },
  ] }], { files: projectFiles });
  assert.equal(aws.shapes.find(shape => shape.name === 'S3 One Zone-IA').category, 'storage');
  assert.equal(aws.shapes.find(shape => shape.name === 'ECS Container 2').category, 'containers');
  assert.equal(aws.shapes.find(shape => shape.name === 'Unknown Service Something').category, 'compute');
  assert.equal(aws.shapes.find(shape => shape.name === 'Compute').category, 'categories');
  const modern = await readIconSet('google', [{ files: [
    { path: 'Google Cloud Icons/Unique Icons/Business Intelligence/SVG/Unknown.svg', source: svg() },
    { path: 'Google Cloud Icons/Unique Icons/Mystery/SVG/Unknown.svg', source: svg('#654321') },
  ] }], { files: projectFiles });
  assert.equal(modern.shapes.find(shape => shape.name === 'Business Intelligence').category, 'data-analytics');
  assert.equal(modern.shapes.find(shape => shape.name === 'Mystery').category, 'mystery');
});

test('AWS pairs a base and dark icon in either order and disambiguates names across folders', async () => {
  const { readIconSet } = await sets;
  const base = svg('#123456');
  const dark = svg('#654321');
  const pairs = [
    { path: 'Resource-Icons/Res_General-Icons/Res_Arrow_48.svg', source: base },
    { path: 'Resource-Icons/Res_General-Icons/Res_Arrow_48_Dark.svg', source: dark },
    { path: 'Resource-Icons/Res_Compute/Res_Arrow_48.svg', source: svg('#abcdef') },
    { path: 'Resource-Icons/Res_General-Icons/Res_Check_48.svg', source: base },
    { path: 'Resource-Icons/Res_General-Icons/Res_Check_48_Dark.svg', source: base },
    { path: 'Resource-Icons/Res_General-Icons/Res_Light_Light_48.svg', source: base },
    { path: 'Resource-Icons/Res_General-Icons/Res_Light_48_Light.svg', source: dark },
  ];
  const pack = await readIconSet('aws', [{ files: pairs }], { files: projectFiles });
  assert.equal(pack.shapes.length, 5);
  assert.deepEqual(pack.shapes.map(shape => shape.name).sort(), ['Arrow (Compute)', 'Arrow (General Icons)', 'Check', 'Light', 'Light (2)']);
  assert.equal(pack.shapes.find(shape => shape.name === 'Arrow (General Icons)').geometry[0].darkSvg, dark);
  assert.equal(pack.shapes.find(shape => shape.name === 'Check').geometry[0].darkSvg, undefined);
});

test('folder imports read bytes, skip invalid or oversized pictures and refuse bad inputs with one clear error', async () => {
  const { readIconSet } = await sets;
  const api = await packs;
  const good = { path: 'Icons/security/key.svg', file: { size: 100, arrayBuffer: async () => new TextEncoder().encode(svg()) } };
  const bad = { path: 'Icons/security/bad.svg', file: { size: 1, arrayBuffer: async () => new Uint8Array([0xff]) } };
  const large = { path: 'Icons/security/large.svg', file: { size: api.packLimits.svg + 1 } };
  const progress = [];
  const pack = await readIconSet('azure', { files: [good, bad, large] }, { files: projectFiles, progress: value => progress.push(value) });
  assert.equal(pack.shapes.length, 1);
  assert.equal(progress.at(-1).skipped, 2);
  await assert.rejects(readIconSet('azure', [{ files: [large] }], { files: projectFiles }), /No Azure SVG icons could be used/);
  await assert.rejects(readIconSet('missing', [], { files: projectFiles }), /Choose Azure/);
  await assert.rejects(readIconSet('azure', [], { files: {} }), /reader could not be loaded/);
  await assert.rejects(readIconSet('azure', [{ files: [{ path: 'README.txt', source: 'text' }] }], { files: projectFiles }), /No Azure SVG/);
  await assert.rejects(readIconSet('azure', [{ files: Array.from({ length: api.packLimits.shapes + 1 }, (_, index) => ({ path: `Icons/${index}.svg`, source: '' })) }], { files: projectFiles }), /too many pictures/);
  await assert.rejects(readIconSet('azure', [{ files: [{ path: 'Icons/security/broken.svg', file: { size: 1, arrayBuffer: async () => { throw new Error('Cannot read'); } } }] }], { files: projectFiles }), /Cannot read/);
  await assert.rejects(readIconSet('azure', [{ files: Array.from({ length: api.packLimits.categories }, (_, index) => ({
    path: `Icons/folder${index}/icon.svg`, source: svg(`#${index.toString(16).padStart(6, '0')}`),
  })) }], { files: projectFiles }), /too many groups/);
  const fallback = await readIconSet('azure', [{ files: [{ path: 'Icons/security/---.svg', source: svg() }] }], { files: projectFiles });
  assert.equal(fallback.shapes[0].name, 'Icon');
  assert.equal(fallback.shapes[0].id, 'icon');
});

test('folder imports preserve decoder failures and skipped input counts without hiding usable artwork', async () => {
  const { readIconSet, iconMessage } = await sets;
  const decoder = Object.getOwnPropertyDescriptor(globalThis, 'TextDecoder');
  const entry = { path: 'root.svg', file: { size: 10, arrayBuffer: async () => new Uint8Array([1]) } };
  const failure = new Error('The picture decoder is unavailable.');
  Object.defineProperty(globalThis, 'TextDecoder', { configurable: true, value: class { decode() { throw failure; } } });
  try {
    await assert.rejects(readIconSet('azure', { files: [entry] }, { files: projectFiles }), error => error === failure);
  } finally {
    if (decoder) Object.defineProperty(globalThis, 'TextDecoder', decoder);
    else delete globalThis.TextDecoder;
  }
  const progress = [];
  const data = await readIconSet('azure', { skipped: 2, files: [{ path: 'root.svg', source: svg() }] },
    { files: projectFiles, progress: value => progress.push(value) });
  assert.equal(data.shapes[0].category, 'other');
  assert.equal(progress.at(-1).skipped, 2);
  assert.equal(iconMessage({ provider: 'custom', count: 1 }), 'Added 1 custom icon.');
  const archive = await readIconSet('azure', [{ file: 'azure.zip' }], {
    files: { iconArchive: async () => ({ skipped: 3, entries: [{ path: 'key.svg' }], read: async () => svg() }) },
  });
  assert.equal(archive.shapes[0].id, 'key');
  await assert.rejects(readIconSet('azure', { skipped: 1, files: [] }, { files: projectFiles }), /could be used/);
});

test('direct archives and repeated filenames keep one deterministic artwork choice', async () => {
  const { readIconSet } = await sets;
  const archive = file('azure.zip', [{ name: 'Icons/security/key.svg', source: svg() }]);
  const direct = await readIconSet('azure', archive, { files: projectFiles });
  assert.equal(direct.shapes[0].id, 'key');
  const inputs = [
    { files: [{ path: 'Icons/security/same.svg', source: svg('#123456') }] },
    { files: [{ path: 'Icons/security/same.svg', source: svg('#abcdef') }] },
  ];
  const forward = await readIconSet('azure', inputs, { files: projectFiles });
  const reverse = await readIconSet('azure', [...inputs].reverse(), { files: projectFiles });
  assert.equal(forward.shapes.length, 1);
  assert.equal(forward.shapes[0].geometry[0].svg, svg('#abcdef'));
  assert.deepEqual(reverse, forward);
  const google = await readIconSet('google', { files: [{ path: 'Google Cloud Icons/Unique Icons/---/SVG/---.svg', source: svg() }] },
    { files: projectFiles });
  assert.equal(google.shapes[0].id, 'icon');
  assert.equal(google.shapes[0].category, 'other');
});

test('AWS root artwork and boundary folder variants stay in their own categories', async () => {
  const { readIconSet } = await sets;
  const pack = await readIconSet('aws', { files: [
    { path: 'Architecture-Service-Icons/Arch_/64/Arch_Root_64.svg', source: svg() },
    { path: 'SomeArchitecture-GroupIcons/Boundary.svg', source: svg('#654321') },
  ] }, { files: projectFiles });
  assert.equal(pack.shapes.find(shape => shape.id === 'root').category, 'other');
  assert.equal(pack.shapes.find(shape => shape.id === 'boundary').category, 'groups');
});

test('an oversized project fragment refuses to write even when its artwork fits the device cap', async t => {
  const model = await store;
  const api = await packs;
  const prefix = '<svg viewBox="0 0 18 18"><!--';
  const suffix = '--></svg>';
  const art = prefix + 'x'.repeat(api.packLimits.svg - prefix.length - suffix.length) + suffix;
  const pack = { format: 1, id: 'azure-icons', name: 'Azure icons', version: '1.0.0', license: 'Vendor', origin: 'Fixture',
    iconSet: { provider: 'azure' }, categories: [{ id: 'security', name: 'Security' }],
    shapes: [{ id: 'large', name: 'Large', category: 'security', size: [112, 104],
      geometry: Array.from({ length: 9 }, () => ({ svg: art, darkSvg: art })) }] };
  api.registerDeviceIconPack(pack);
  t.after(() => api.unregisterDeviceIconPack(pack.id));
  assert.ok(api.packByteLength(JSON.stringify(model.projectIconFragment('azure-icons.large').pack)) > api.packLimits.bytes);
  const requests = [];
  await assert.rejects(model.ensureIconFragments(['azure-icons.large'], { request: async (...args) => requests.push(args) }),
    /too large for the project/);
  assert.deepEqual(requests, []);
});

test('device icon sets use the artwork cap while project pack files keep their 4 MiB limit', async () => {
  const { readIconSet } = await sets;
  const api = await packs;
  const art = `<svg><!--${'x'.repeat(255 * 1024)}--></svg>`;
  const batch = count => [{ files: Array.from({ length: count }, (_, index) => ({
    path: `Architecture-Service-Icons/Arch_Compute/64/Arch_Test-${index}_64.svg`, source: art,
  })) }];
  const data = await readIconSet('aws', batch(17), { files: projectFiles });
  assert.equal(data.shapes.length, 17);
  assert.ok(JSON.stringify(data).length > api.packLimits.bytes);
  assert.equal(api.registerDeviceIconPack(data).shapes.length, 17);
  assert.match(api.parsePackSource(JSON.stringify(data)).errors[0], /4 MiB/);
  api.unregisterDeviceIconPack(data.id);
  await assert.rejects(readIconSet('aws', batch(33), { files: projectFiles }), /too large.*bytes/);
  assert.equal(api.packLimits.svgTotal, 8 * 1024 * 1024);
});

test('ZIP imports skip oversized and invalid UTF-8 pictures without dropping usable artwork', async () => {
  const { readIconSet } = await sets;
  const api = await packs;
  const entries = [
    { name: 'Icons/security/good.svg', source: svg() },
    { name: 'Icons/security/large.svg', source: '', size: api.packLimits.svg + 1 },
    { name: 'Icons/security/bad.svg', source: Buffer.from([0xff]) },
  ];
  const progress = [];
  const data = await readIconSet('azure', [{ file: file('azure.zip', entries) }], { files: projectFiles, progress: value => progress.push(value) });
  assert.equal(data.shapes.length, 1);
  assert.equal(progress.at(-1).skipped, 2);
});

test('adding sets groups providers, merges stored artwork and exposes device loading', async t => {
  const model = await sets;
  const iconStore = await store;
  const api = await packs;
  const memory = new Map();
  const device = { read: async key => memory.get(key), write: async (key, pack) => memory.set(key, pack) };
  const input = (provider, path, art) => ({ provider, files: [{ path, source: art }] });
  const progress = [];
  const first = await model.addIconSets({ provider: 'azure', inputs: [input(undefined, 'Icons/security/10245-icon-service-Key-Vaults.svg', svg())],
    device, files: projectFiles, progress: value => progress.push(value) });
  const second = await model.addIconSets({ inputs: [input('azure', 'Icons/ai/10044-icon-service-Cognitive-Search.svg', svg('#abcdef'))], device, files: projectFiles });
  assert.deepEqual(first, [{ provider: 'azure', count: 1, skipped: 0 }]);
  assert.deepEqual(second, [{ provider: 'azure', count: 2, skipped: 0 }]);
  assert.equal(progress.at(-1).added, 1);
  assert.equal(api.listDeviceIconPacks().find(pack => pack.id === 'azure-icons').shapes.length, 2);
  t.after(() => { api.unregisterDeviceIconPack('azure-icons'); iconStore.markIconDeviceLoaded('azure', false); });
  assert.deepEqual(await model.addIconSets({ inputs: [], device }), []);
  await assert.rejects(model.addIconSets({ inputs: [{}], device }), /Choose Azure/);
});

test('failed device reads and writes keep usable icons for the visit and merge in-memory artwork', async t => {
  const model = await sets;
  const iconStore = await store;
  const api = await packs;
  const input = (path, art) => ({ files: [{ path, source: art }] });
  let writes = 0;
  const failingRead = {
    browser: true,
    read: async () => { throw new Error('Encountered full disk while opening backing store'); },
    write: async () => { writes++; },
  };
  t.after(() => { api.unregisterDeviceIconPack('azure-icons'); iconStore.markIconDeviceLoaded('azure', false); });
  const first = await model.addIconSets({ provider: 'azure', inputs: [input('Icons/security/10245-icon-service-Key-Vaults.svg', svg())],
    device: failingRead, files: projectFiles });
  assert.deepEqual(first, [{ provider: 'azure', count: 1, skipped: 0, stored: false, browser: true }]);
  assert.equal(writes, 0);
  assert.equal(api.resolveShape('azure-icons.key-vault').name, 'Key Vault');
  const second = await model.addIconSets({ provider: 'azure', inputs: [input('Icons/ai/10044-icon-service-Cognitive-Search.svg', svg('#abcdef'))],
    device: failingRead, files: projectFiles });
  assert.equal(second[0].count, 2);
  assert.equal(api.resolveShape('azure-icons.key-vault').name, 'Key Vault');
  assert.equal(api.resolveShape('azure-icons.ai-search').name, 'Azure AI Search');
  const failingWrite = { browser: true, read: async () => null, write: async () => { throw new Error('Quota exceeded'); } };
  const third = await model.addIconSets({ provider: 'azure', inputs: [input('Icons/security/other.svg', svg('#654321'))],
    device: failingWrite, files: projectFiles });
  assert.equal(third[0].count, 3);
  assert.equal(third[0].stored, false);
  assert.equal(api.resolveShape('azure-icons.other').name, 'Other');
  assert.equal(api.resolveShape('azure-icons.key-vault').name, 'Key Vault');
  const saved = await model.readIconSet('azure', [input('Icons/security/persisted.svg', svg('#abcdef'))], { files: projectFiles });
  const fourth = await model.addIconSets({ provider: 'azure', inputs: [input('Icons/security/latest.svg', svg('#fedcba'))],
    device: { read: async () => saved, write: async () => undefined }, files: projectFiles });
  assert.equal(fourth[0].count, 5);
  assert.equal(api.resolveShape('azure-icons.persisted').name, 'Persisted');
  assert.equal(api.resolveShape('azure-icons.latest').name, 'Latest');
  assert.equal(api.resolveShape('azure-icons.key-vault').name, 'Key Vault');
});

test('the device host protocol and browser storage keep packs local and report failures', async t => {
  const model = await store;
  const api = await packs;
  const requests = [];
  const host = model.createIconDeviceStore({ request: async (type, payload) => {
    requests.push([type, payload]);
    if (type === 'diagramIconList') return { ok: true, providers: ['azure'] };
    if (type === 'diagramIconRead') return { ok: true, pack: { id: 'azure-icons' } };
    return { ok: true };
  } });
  assert.deepEqual(await host.list(), ['azure']);
  assert.deepEqual(await host.read('azure'), { id: 'azure-icons' });
  await host.write('azure', { id: 'azure-icons' });
  await host.remove('azure');
  assert.deepEqual(requests.map(([type]) => type), ['diagramIconList', 'diagramIconRead', 'diagramIconWrite', 'diagramIconDelete']);
  const hostFailure = model.createIconDeviceStore({ request: async () => ({ ok: false, message: 'Encountered full disk while opening backing store' }) });
  for (const [operation, message] of [
    [() => hostFailure.list(), /icon sets on this device could not be read/],
    [() => hostFailure.read('azure'), /Azure icons on this device could not be read/],
    [() => hostFailure.write('azure', {}), /Azure icons could not be kept on this device/],
    [() => hostFailure.remove('azure'), /Azure icons could not be removed from this device/],
  ]) await assert.rejects(operation(), error => message.test(error.message) && !error.message.includes('backing store'));
  const empty = model.createIconDeviceStore({ request: async () => ({ ok: true }) });
  assert.deepEqual(await empty.list(), []);
  assert.equal(await empty.read('azure'), null);

  const original = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  t.after(() => { if (original) Object.defineProperty(globalThis, 'indexedDB', original); else delete globalThis.indexedDB; });
  delete globalThis.indexedDB;
  const browser = model.createIconDeviceStore({ standalone: true });
  await assert.rejects(browser.list(), /cannot keep icon sets/);
  const values = new Map();
  let closed = 0;
  let failure = '';
  const database = () => ({
    open() {
      const open = {};
      Promise.resolve().then(() => {
        if (failure === 'open' || failure === 'open-empty') { if (failure === 'open') open.error = new Error('Storage failed'); open.onerror?.(); return; }
        open.result = { createObjectStore: () => undefined, close: () => { closed++; }, transaction: (_name, _mode) => {
          const transaction = {};
          const request = (value) => {
            Promise.resolve().then(() => {
              if (failure.startsWith('transaction')) { if (failure === 'transaction') transaction.error = new Error('Storage failed'); transaction.onerror?.(); }
              else if (failure.startsWith('abort')) { if (failure === 'abort') transaction.error = new Error('Storage failed'); transaction.onabort?.(); }
              else transaction.oncomplete?.();
            });
            return { result: value };
          };
          transaction.objectStore = () => ({
            getAllKeys: () => request([...values.keys()]),
            get: key => request(values.get(key)),
            put: (value, key) => { values.set(key, value); return request(key); },
            delete: key => { values.delete(key); return request(undefined); },
          });
          return transaction;
        } };
        open.onupgradeneeded?.();
        open.onsuccess?.();
      });
      return open;
    },
  });
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: database() });
  await browser.write('azure', { id: 'azure-icons' });
  assert.deepEqual(await browser.list(), ['azure']);
  assert.deepEqual(await browser.read('azure'), { id: 'azure-icons' });
  await browser.remove('azure');
  assert.deepEqual(await browser.list(), []);
  assert.equal(closed, 5);
  failure = 'transaction';
  await assert.rejects(browser.read('azure'), /Azure icons on this device could not be read/);
  failure = 'abort';
  await assert.rejects(browser.remove('azure'), /Azure icons could not be removed from this device/);
  failure = 'open';
  await assert.rejects(browser.list(), /icon sets on this device could not be read/);
  for (const kind of ['transaction-empty', 'abort-empty', 'open-empty']) {
    failure = kind;
    await assert.rejects(browser.read('azure'), /Azure icons on this device could not be read/);
  }
  assert.equal(api.listDeviceIconPacks().length, 0);
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: { open() { throw new Error('Encountered full disk while opening backing store'); } } });
  await assert.rejects(browser.write('azure', {}), error => /Azure icons could not be kept on this device/.test(error.message) && !error.message.includes('backing store'));
});

test('device loading is lazy, validates metadata and project fragments handle invalid and changed files', async t => {
  const model = await store;
  const api = await packs;
  const art = svg();
  const pack = { format: 1, id: 'azure-icons', name: 'Azure icons', version: '1.0.0', license: 'Vendor', origin: 'Fixture',
    iconSet: { provider: 'azure' }, categories: [{ id: 'security', name: 'Security' }],
    shapes: [{ id: 'key-vault', name: 'Key Vault', category: 'security', size: [112, 104], geometry: [{ svg: art }] }] };
  model.markIconDeviceLoaded('azure', false);
  const data = new Map([['azure', pack], ['aws', { id: 'wrong' }], ['google', null]]);
  const device = { list: async () => [...data.keys()], read: async key => data.get(key) };
  await model.loadDeviceIconPacks(device, ['azure', 'aws', 'google']);
  assert.equal(api.resolveShape('azure-icons.key-vault').id, 'key-vault');
  await model.loadDeviceIconPacks(device, ['azure']);
  assert.equal(api.listDeviceIconPacks().length, 1);
  t.after(() => { for (const provider of ['azure', 'aws', 'google']) model.markIconDeviceLoaded(provider, false);
    api.unregisterDeviceIconPack('azure-icons'); model.invalidateProjectIconFragments(); });
  for (const provider of ['aws', 'google']) model.markIconDeviceLoaded(provider);
  await model.loadDeviceIconPacks({ list: async () => { throw new Error('Already loaded'); } });
  model.markIconDeviceLoaded('azure', false);
  await model.loadDeviceIconPacks({ list: async () => [] });
  assert.equal(model.iconPackId('missing'), null);
  assert.equal(model.projectIconFragment('azure-icons.missing'), null);
  assert.equal(model.projectIconFragment('not-icons.key-vault'), null);
  assert.equal(model.mergeIconPacks(null, pack), pack);
  assert.equal(model.mergeIconPacks(pack, null), pack);
  assert.throws(() => model.mergeIconPacks(pack, { ...pack, id: 'aws-icons' }), /same vendor/);
  assert.deepEqual(await model.loadProjectIconFragments(async () => ({ ok: false }), ['basic.rect'], 'other'), []);
  assert.deepEqual(await model.loadProjectIconFragments(async () => ({ ok: false }), ['azure-icons.key-vault'], 'other'), []);
  assert.deepEqual(await model.loadProjectIconFragments(async () => ({ ok: true, rootAvailable: false }), ['azure-icons.key-vault'], 'other'), []);
  assert.deepEqual(await model.loadDocumentIconFragments({ pageOrder: ['main'], pages: { main: { objects: {
    icon: { kind: 'shape', shape: 'azure-icons.key-vault' },
  } } } }, undefined, 'missing-request'), []);
  assert.deepEqual(await model.ensureIconFragments(['azure-icons.key-vault']), []);
  assert.equal(await model.readProjectIconFragment(async () => ({ ok: false }), 'bad.ledgerpack.json', {}), null);
  assert.equal(await model.readProjectIconFragment(async () => ({ ok: true, file: {} }), 'bad.ledgerpack.json', {}), null);
});

test('replacing project fragments removes artwork from the previous gallery', async t => {
  const model = await store;
  const api = await packs;
  const fragment = (id, colour) => ({ format: 1, id: 'azure-icons', name: 'Azure icons', version: '1.0.0', license: 'Vendor', origin: 'Fixture',
    iconSet: { provider: 'azure', fragment: true }, categories: [{ id: 'security', name: 'Security' }],
    shapes: [{ id, name: id, category: 'security', size: [112, 104],
      geometry: [{ svg: `<svg viewBox="0 0 8 8"><path fill="${colour}" d="M0 0h8v8H0z"/></svg>` }] }] });
  t.after(() => model.invalidateProjectIconFragments());
  model.invalidateProjectIconFragments();
  model.registerProjectIconFragments([fragment('first', '#123456')], { replace: true });
  assert.equal(api.resolveShape('azure-icons.first').id, 'first');
  model.registerProjectIconFragments([fragment('second', '#654321')], { replace: true });
  assert.equal(api.resolveShape('azure-icons.first'), undefined);
  assert.equal(api.resolveShape('azure-icons.second').id, 'second');
});

test('project sharing handles host errors, existing files and gallery invalidation without losing art', async t => {
  const model = await store;
  const api = await packs;
  const pack = { format: 1, id: 'azure-icons', name: 'Azure icons', version: '1.0.0', license: 'Vendor', origin: 'Fixture',
    iconSet: { provider: 'azure' }, categories: [{ id: 'security', name: 'Security' }],
    shapes: [{ id: 'key-vault', name: 'Key Vault', category: 'security', size: [112, 104], geometry: [{ svg: svg() }] }] };
  api.registerDeviceIconPack(pack);
  t.after(() => { api.unregisterDeviceIconPack(pack.id); model.invalidateProjectIconFragments(); });
  const fragment = model.projectIconFragment('azure-icons.key-vault');
  assert.equal(fragment.name, 'azure-icons-key-vault.ledgerpack.json');
  let refresh = 0;
  const manager = { refresh: async () => { refresh++; } };
  assert.equal((await model.ensureIconFragments(['azure-icons.key-vault'], { manager, request: async () => ({ ok: true }) })).length, 1);
  assert.equal(refresh, 1);
  await assert.rejects(model.ensureIconFragments(['azure-icons.key-vault'], { request: async () => undefined }), /could not be shared/);
  await assert.rejects(model.ensureIconFragments(['azure-icons.key-vault'], { request: async type => type === 'diagramPackWrite'
    ? { ok: false, code: 'exists' } : { ok: false } }), /could not be shared/);
  assert.equal((await model.ensureIconFragments(['azure-icons.key-vault'], { request: async type => type === 'diagramPackWrite'
    ? { ok: false, code: 'exists' } : { ok: true, file: { source: JSON.stringify(fragment.pack) } } })).length, 1);
  assert.equal((await model.ensureIconFragments(['azure-icons.key-vault'], { request: async type => type === 'diagramPackWrite'
    ? { ok: true, file: { existing: true } } : { ok: true, file: { source: JSON.stringify(fragment.pack) } } })).length, 1);
  await assert.rejects(model.ensureIconFragments(['azure-icons.key-vault'], { request: async type => type === 'diagramPackWrite'
    ? { ok: false, code: 'exists', message: 'Project refused' } : { ok: true, file: { source: '{' } } }), /Project refused/);
  const listing = [{ name: fragment.name, size: 10, error: 'unreadable' }, { name: 'other.ledgerpack.json' }];
  assert.deepEqual(await model.loadProjectIconFragments(async type => type === 'diagramPackList'
    ? { ok: true, entries: listing } : { ok: false }, ['azure-icons.key-vault'], 'gallery-errors'), []);
  let release;
  const pending = model.loadProjectIconFragments(type => type === 'diagramPackList'
    ? new Promise(resolve => { release = resolve; }) : Promise.resolve({ ok: false }), ['azure-icons.key-vault'], 'gallery-race');
  await Promise.resolve();
  model.invalidateProjectIconFragments();
  release({ ok: true, entries: [{ name: fragment.name }] });
  assert.deepEqual(await pending, []);
});

test('gallery batches and caches nine fragments and invalidation does not erase an open project registry', async t => {
  const model = await store;
  const api = await packs;
  const fragments = new Map();
  for (let index = 0; index < 9; index++) {
    const id = `icon-${index}`;
    fragments.set(`azure-icons-${id}.ledgerpack.json`, { format: 1, id: 'azure-icons', name: 'Azure icons', version: '1.0.0',
      license: 'Vendor', origin: 'Fixture', iconSet: { provider: 'azure', fragment: true }, categories: [{ id: 'security', name: 'Security' }],
      shapes: [{ id, name: `Icon ${index}`, category: 'security', size: [112, 104], geometry: [{ svg: svg(`#${index.toString(16).padStart(6, '0')}`) }] }] });
  }
  const requests = [];
  const request = async (type, payload) => {
    requests.push([type, payload]);
    if (type === 'diagramPackList') return { ok: true, entries: [...fragments].map(([name, pack]) => ({ name, size: JSON.stringify(pack).length })) };
    return { ok: true, file: { source: JSON.stringify(fragments.get(payload.name)) } };
  };
  t.after(() => model.invalidateProjectIconFragments());
  const refs = [...fragments].map(([, pack]) => `azure-icons.${pack.shapes[0].id}`);
  assert.equal((await model.loadProjectIconFragments(request, refs, 'gallery-batched')).length, 1);
  assert.equal(api.resolveShape('azure-icons.icon-8').name, 'Icon 8');
  assert.equal(requests.filter(([type]) => type === 'diagramPackRead').length, 9);
  await model.loadProjectIconFragments(request, refs, 'gallery-batched');
  assert.equal(requests.filter(([type]) => type === 'diagramPackList').length, 1);
  model.invalidateProjectIconFragments({ clearRegistry: false });
  assert.equal(api.resolveShape('azure-icons.icon-8').name, 'Icon 8');
  await model.loadProjectIconFragments(request, refs, 'gallery-batched');
  assert.equal(requests.filter(([type]) => type === 'diagramPackRead').length, 18);
  model.registerProjectIconFragments([], { replace: true });
  assert.equal(api.resolveShape('azure-icons.icon-8'), undefined);
});

test('document fragments read only the first page and picture repaint skips missing artwork', async t => {
  const model = await store;
  const api = await packs;
  const pack = { format: 1, id: 'azure-icons', name: 'Azure icons', version: '1.0.0', license: 'Vendor', origin: 'Fixture',
    iconSet: { provider: 'azure', fragment: true }, categories: [{ id: 'security', name: 'Security' }],
    shapes: [{ id: 'key-vault', name: 'Key Vault', category: 'security', size: [112, 104], geometry: [{ svg: svg() }] }] };
  const name = 'azure-icons-key-vault.ledgerpack.json';
  const calls = [];
  const request = async (type, payload) => {
    calls.push([type, payload]);
    if (type === 'diagramPackList') return { ok: true, entries: [{ name, size: 100 }] };
    return { ok: true, file: { source: JSON.stringify(pack) } };
  };
  t.after(() => model.invalidateProjectIconFragments());
  const document = { pageOrder: ['main', 'other'], pages: {
    main: { objects: { key: { kind: 'shape', shape: 'azure-icons.key-vault' }, ignored: { kind: 'rect', shape: 'aws-icons.other' } } },
    other: { objects: { other: { kind: 'shape', shape: 'google-icons.other' } } },
  } };
  assert.equal((await model.loadDocumentIconFragments(document, request, 'document-fragments')).length, 1);
  assert.deepEqual(calls, [['diagramPackList', { boardOnly: true }], ['diagramPackRead', { name, boardOnly: true }]]);
  assert.equal(api.resolveShape('azure-icons.key-vault').name, 'Key Vault');
  const pictures = [{ dataset: { diagramFile: 'first' } }, { dataset: { diagramFile: 'missing' } }, { dataset: { diagramFile: 'last' } }];
  const painted = [];
  model.repaintIconPictures(new Map([['first', 'one'], ['last', 'two']]), (art, file) => painted.push([art, file]),
    { querySelectorAll: selector => { assert.equal(selector, '[data-diagram-file]'); return pictures; } });
  assert.deepEqual(painted, [[pictures[0], 'one'], [pictures[2], 'two']]);
  assert.deepEqual(await model.loadDocumentIconFragments({}, undefined, 'empty-document'), []);
});

test('icon device errors retain their public code and malformed project art is cached without registration', async t => {
  const model = await store;
  const api = await packs;
  const publicError = Object.assign(new Error('The device is unavailable.'), { code: 'icon-storage' });
  const host = model.createIconDeviceStore({ request: async () => { throw publicError; } });
  await assert.rejects(host.list(), error => error === publicError);
  const badDevice = { list: async () => { throw new Error('private detail'); } };
  await assert.rejects(model.loadDeviceIconPacks(badDevice, ['azure']), error => error.code === 'icon-storage' && !error.message.includes('private'));
  const badPack = { format: 1, id: 'azure-icons', iconSet: { provider: 'azure' }, shapes: [] };
  const broken = { list: async () => ['azure'], read: async () => badPack };
  model.markIconDeviceLoaded('azure', false);
  t.after(() => { model.markIconDeviceLoaded('azure', false); model.invalidateProjectIconFragments(); });
  await assert.rejects(model.loadDeviceIconPacks(broken, ['azure']), /Azure icons on this device could not be read/);
  assert.equal(api.listDeviceIconPacks().length, 0);
  const failedRead = { list: async () => ['azure'], read: async () => { throw new Error('private storage detail'); } };
  await assert.rejects(model.loadDeviceIconPacks(failedRead, ['azure']), error =>
    error.code === 'icon-storage' && !error.message.includes('private'));
  model.markIconDeviceLoaded('azure');
  const skipped = [];
  await model.loadDeviceIconPacks({ list: async () => ['azure', 'aws'], read: async provider => { skipped.push(provider); return null; } },
    ['azure', 'aws']);
  assert.deepEqual(skipped, ['aws']);
  model.markIconDeviceLoaded('azure', false);
  await model.loadDeviceIconPacks({ list: async () => ['azure'], read: async () => null });
  assert.deepEqual(await model.ensureIconFragments(['basic.rect', 'aws-icons.absent'], { request: async () => { assert.fail('No file should be written'); } }), []);
  const name = 'azure-icons-broken.ledgerpack.json';
  const entry = { name, size: 1 };
  let reads = 0;
  const request = async () => { reads++; return { ok: true, file: { source: '{' } }; };
  const bad = await model.readProjectIconFragment(request, name, entry, false, 'invalid-fragment');
  assert.equal(bad.parsed.ok, false);
  assert.equal(bad.pack, null);
  assert.equal(await model.readProjectIconFragment(request, name, entry, false, 'invalid-fragment'), bad);
  assert.equal(reads, 1);
});

test('fragment listing failures and a project change during a read never leak an old gallery', async t => {
  const model = await store;
  const api = await packs;
  const name = 'azure-icons-key-vault.ledgerpack.json';
  const entry = { name, size: 100, modified: 1 };
  const art = { format: 1, id: 'azure-icons', name: 'Azure icons', version: '1.0.0', license: 'Vendor', origin: 'Fixture',
    iconSet: { provider: 'azure', fragment: true }, categories: [{ id: 'security', name: 'Security' }],
    shapes: [{ id: 'key-vault', name: 'Key Vault', category: 'security', size: [112, 104], geometry: [{ svg: svg() }] }] };
  model.invalidateProjectIconFragments();
  t.after(() => model.invalidateProjectIconFragments());
  assert.deepEqual(await model.loadProjectIconFragments(async () => ({ ok: true }), ['azure-icons.key-vault'], 'empty-list'), []);
  assert.equal(await model.readProjectIconFragment(async () => ({ ok: false, message: 'Folder is full.' }), name, entry, false, 'failed-list').then(value => value.message), 'Folder is full.');
  let release;
  const read = model.loadProjectIconFragments(type => type === 'diagramPackList'
    ? Promise.resolve({ ok: true, entries: [entry] })
    : new Promise(resolve => { release = resolve; }), ['azure-icons.key-vault'], 'old-gallery');
  await new Promise(resolve => globalThis.setImmediate(resolve));
  model.invalidateProjectIconFragments();
  release({ ok: true, file: { source: JSON.stringify(art) } });
  assert.deepEqual(await read, []);
  assert.equal(api.resolveShape('azure-icons.key-vault'), undefined);
  const failure = Object.assign(new Error('The device is unavailable.'), { code: 'icon-storage' });
  await assert.rejects(model.loadDeviceIconPacks({ list: async () => { throw failure; } }, ['azure']), error => error === failure);
  const device = { list: async () => ['azure'], read: async () => { throw failure; } };
  await assert.rejects(model.loadDeviceIconPacks(device, ['azure']), error => error === failure);
});
