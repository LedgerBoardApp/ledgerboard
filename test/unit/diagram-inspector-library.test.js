const assert = require('node:assert/strict');
const test = require('node:test');

const load = () => Promise.all([
  // Importing the basic pack registers the built-in shapes the library lists.
  import('../../src/webview/diagram-pack-basic.mjs').then(() => import('../../src/webview/diagram-inspector-library.mjs')),
  import('../../src/webview/diagram-packs.mjs'),
  import('../../src/webview/diagram-render.mjs'),
  import('../../src/webview/diagram-pack-basic.mjs'),
]);

const testPack = {
  format: 1,
  id: 'testcloud', name: 'Test cloud', version: '1.0.0', license: 'MIT', origin: 'Test fixture',
  categories: [{ id: 'compute', name: 'Compute' }, { id: 'empty', name: 'Empty' }],
  shapes: [
    { id: 'server', name: 'Server', category: 'compute', size: [80, 60], keywords: ['vm'], geometry: [{ d: [['M', 0, 0], ['H', 'w'], ['V', 'h'], ['H', 0], ['Z']] }] },
    { id: 'queue', name: 'Queue', category: 'compute', size: [120, 40], geometry: [{ d: [['M', 0, 0], ['H', 'w'], ['V', 'h'], ['H', 0], ['Z']] }] },
  ],
};

test('sections follow pack registration and category order and skip empty categories', async () => {
  const [{ librarySections, librarySignature }, { listPacks }] = await load();
  const sections = librarySections();
  assert.deepEqual(sections.map(section => section.id), listPacks().map(pack => pack.id));
  const basic = sections[0];
  assert.equal(basic.count, listPacks()[0].shapes.length);
  assert.deepEqual(basic.groups.map(group => group.id), listPacks()[0].categories.map(category => category.id)
    .filter(id => listPacks()[0].shapes.some(shape => shape.category === id)));
  assert.equal(basic.groups[0].shapes[0].packName, basic.name);
  assert.equal(basic.groups[0].shapes[0].ref, 'rect');
  assert.match(librarySignature(), /^basic@/);
});

test('shapes with an undeclared category go under Other and a broken pack becomes an error row', async () => {
  const [{ librarySections, librarySignature }] = await load();
  const [odd, broken, nameless] = librarySections([
    { id: 'odd', name: 'Odd', categories: [{ id: 'a', name: 'A' }], shapes: [
      { ref: 'odd.one', id: 'one', name: 'One', pack: 'odd', category: 'a', size: [10, 10] },
      { ref: 'odd.two', id: 'two', name: 'Two', pack: 'odd', category: 'zzz', size: [10, 10], keywords: ['x'] },
    ] },
    { id: 'broken', name: 'Broken', categories: [], shapes: [{ id: 'nope' }] },
    { categories: null },
  ]);
  assert.deepEqual(odd.groups.map(group => group.name), ['A', 'Other']);
  assert.deepEqual(odd.groups[1].shapes[0].keywords, ['x']);
  assert.equal(odd.count, 2);
  assert.match(broken.error, /could not be shown: Shape without a ref or name/);
  assert.equal(broken.count, 0);
  assert.equal(nameless.id, 'pack-3');
  assert.equal(nameless.name, 'pack-3');
  assert.ok(nameless.error);
  assert.equal(librarySignature([{ id: 'x', version: '1', shapes: [1, 2] }, null]), 'x@1:2|undefined@undefined:0');
});

test('a pack registered at runtime appears in sections, search and the signature', async () => {
  const [{ librarySections, librarySignature, libraryResults }, { registerPack, unregisterPack }] = await load();
  const before = librarySignature();
  registerPack(testPack);
  try {
    assert.notEqual(librarySignature(), before);
    const section = librarySections().at(-1);
    assert.equal(section.name, 'Test cloud');
    assert.deepEqual(section.groups.map(group => group.id), ['compute']);
    assert.deepEqual(libraryResults('vm').map(entry => [entry.ref, entry.packName]),
      [['services.server', 'Services'], ['testcloud.server', 'Test cloud']]);
  } finally {
    unregisterPack('testcloud');
  }
  assert.equal(librarySignature(), before);
});

test('the palette signature includes hidden packs without depending on their order', async () => {
  const [{ librarySignature }, { listPacks }] = await load();
  const packs = listPacks();
  const visible = librarySignature(packs);
  assert.equal(librarySignature(packs, []), visible);
  assert.notEqual(librarySignature(packs, ['basic']), visible);
  assert.equal(librarySignature(packs, ['basic', 'services']), librarySignature(packs, ['services', 'basic', 'basic']));
});

test('search results and recents resolve to library entries', async () => {
  const [{ libraryResults, libraryRecents, libraryEntryLabel }] = await load();
  assert.deepEqual(libraryResults('   '), []);
  assert.deepEqual(libraryResults(null), []);
  const cylinder = libraryResults('database');
  assert.ok(cylinder.length >= 1);
  assert.equal(libraryResults('a', { limit: 3 }).length, 3);
  assert.equal(libraryResults('server', { packs: [] }).every(entry => entry.packName === entry.pack), true);
  const recents = libraryRecents(['ellipse', 'missing.shape', 'ellipse', 42, 'basic.ellipse', 'flowchart.document', 'rect'], { limit: 2 });
  assert.deepEqual(recents.map(entry => entry.ref), ['ellipse', 'flowchart.document']);
  assert.deepEqual(libraryRecents(null), []);
  assert.deepEqual(libraryRecents(['rect'], { packs: [] }), []);
  assert.equal(libraryEntryLabel(recents[1]), 'Document, Flowchart pack');
});

test('previews keep the shape aspect ratio inside the cell and render with the preview theme', async () => {
  const [{ libraryPreview, libraryPreviewTheme }, , { renderObject }] = await load();
  const wide = libraryPreview('basic.rect', { cell: 40, padding: 4 });
  const [x, y, width, height] = wide.page.objects.preview.box;
  assert.equal(wide.viewBox, '0 0 40 40');
  assert.equal(wide.page.objects.preview.kind, 'rect');
  assert.equal(width, 32);
  assert.ok(height < width);
  assert.equal(x, 4);
  assert.ok(Math.abs(y - (40 - height) / 2) <= 0.01);
  const document = libraryPreview('flowchart.document');
  assert.equal(document.page.objects.preview.kind, 'shape');
  assert.equal(document.page.objects.preview.shape, 'flowchart.document');
  assert.equal(libraryPreview('missing.shape'), null);
  const record = renderObject(wide.page, 'preview', { theme: libraryPreviewTheme });
  assert.equal(record.children[0].attrs.fill, libraryPreviewTheme.fill);
  assert.equal(record.children[0].attrs.stroke, libraryPreviewTheme.stroke);
  const thin = libraryPreview('flowchart.document', { cell: 10, padding: 4.9 });
  assert.ok(thin.page.objects.preview.box[2] >= 4 && thin.page.objects.preview.box[3] >= 4);
  assert.equal(libraryPreview('rect', { fill: '#ddd5ff' }).page.objects.preview.style.fill, '#ddd5ff');
});

test('cloud sections keep boundaries and provider services in order and recents retain named aliases', async () => {
  const [{ cloudLibraryEntry, cloudLibrarySections, libraryResults, libraryRecents, libraryEntryLabel }, { listPacks, registerPack, unregisterPack }, , { builtInShapePacks }] = await load();
  const packs = listPacks();
  assert.equal(cloudLibraryEntry('azure.missing'), null);
  assert.deepEqual(cloudLibrarySections('missing'), []);
  assert.deepEqual(cloudLibrarySections('azure').map(group => group.name),
    ['Boundaries', 'Web and API', 'Compute', 'Data', 'Messaging and AI', 'Security and network', 'More boundaries']);
  assert.deepEqual(cloudLibrarySections('aws', packs)[0].shapes.map(shape => shape.name),
    ['AWS Cloud', 'VPC', 'Private subnet', 'Public subnet']);
  assert.deepEqual(cloudLibrarySections('google', packs)[0].shapes.map(shape => shape.name), ['Project', 'Region', 'Subnet']);
  assert.deepEqual(cloudLibrarySections('azure', [{ id: 'cloud-boundaries', name: 'Boundaries' }]).map(group => group.name), ['Boundaries']);
  assert.deepEqual(cloudLibrarySections('azure', []), []);
  assert.equal(cloudLibraryEntry('azure.front-door').ref, 'services.internet');
  assert.equal(libraryEntryLabel(cloudLibraryEntry('azure.front-door')), 'Front Door');
  assert.equal(libraryEntryLabel(cloudLibrarySections('azure')[0].shapes[0]), 'Resource group');
  assert.equal(libraryEntryLabel({ name: 'Box', quick: true }), 'Box');
  assert.deepEqual(libraryResults('Front Door').map(entry => entry.key), ['azure.front-door']);
  assert.deepEqual(libraryRecents(['services.internet', 'azure.front-door', 'azure.front-door', 'aws.cloudfront']).map(entry => entry.key),
    ['azure.front-door', 'aws.cloudfront']);
  assert.deepEqual(libraryRecents(['azure.front-door'], { packs: [] }), []);
  const services = builtInShapePacks.find(pack => pack.id === 'services');
  unregisterPack('services');
  try {
    assert.equal(cloudLibraryEntry('azure.front-door'), null);
    assert.deepEqual(libraryResults('Front Door', { packs: [services] }), []);
    assert.deepEqual(cloudLibrarySections('azure', [services]), []);
  } finally {
    registerPack(services);
  }
});

test('hidden official icons preserve the original cloud service aliases in the palette', async () => {
  const [{ cloudLibraryEntry, cloudLibrarySections, libraryResults, libraryRecents }, { listPacks, registerPack, unregisterPack }] = await load();
  const pack = { format: 1, id: 'azure-icons', name: 'Azure icons', version: '1.0.0', license: 'Vendor', origin: 'Fixture',
    categories: [{ id: 'other', name: 'Other' }], shapes: [{ id: 'key-vault', name: 'Key Vault', category: 'other',
      size: [112, 104], geometry: [{ svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><path d="M0 0h8v8H0z"/></svg>' }] }] };
  registerPack(pack);
  try {
    const all = listPacks();
    assert.equal(cloudLibraryEntry('azure.key-vault').ref, 'azure-icons.key-vault');
    const visible = all.filter(entry => entry.id !== 'azure-icons');
    assert.equal(cloudLibrarySections('azure', visible).flatMap(group => group.shapes)
      .find(entry => entry.key === 'azure.key-vault').ref, 'services.secret');
    assert.equal(libraryResults('Key Vault', { packs: visible }).find(entry => entry.key === 'azure.key-vault').ref, 'services.secret');
    assert.equal(libraryRecents(['azure.key-vault'], { packs: visible })[0].ref, 'services.secret');
  } finally { unregisterPack('azure-icons'); }
});

test('extra official groups are alphabetical, closed and never repeat an everyday heading', async () => {
  const [{ cloudLibrarySections }, { listPacks, registerPack, unregisterPack }] = await load();
  const art = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><path d="M0 0h8v8H0z"/></svg>';
  const shape = (id, category) => ({ id, name: id, category, size: [112, 104], geometry: [{ svg: art }] });
  const pack = { format: 1, id: 'azure-icons', name: 'Azure icons', version: '1.0.0', license: 'Vendor', origin: 'Fixture',
    categories: ['Compute', 'Security', 'General', 'Other'].map(name => ({ id: name.toLowerCase(), name })),
    shapes: [shape('aks', 'compute'), shape('extra-compute', 'compute'), shape('extra-security', 'security'),
      shape('extra-general', 'general'), shape('extra-other', 'other')] };
  registerPack(pack);
  try {
    const sections = cloudLibrarySections('azure', listPacks());
    assert.equal(sections.find(group => group.name === 'Compute').shapes.find(entry => entry.ref === 'azure-icons.aks').ref, 'azure-icons.aks');
    const all = sections.at(-1);
    assert.equal(all.name, 'All Azure icons');
    assert.deepEqual(all.groups.map(group => group.name), ['More Compute', 'Security', 'General', 'Other']);
    assert.ok(all.groups.every(group => group.closed));
  } finally { unregisterPack('azure-icons'); }
});

test('cloud tabs finish with only their additional named boundaries', async () => {
  const [{ cloudLibrarySections }, { listPacks }] = await load();
  const packs = listPacks();
  const extra = (provider) => cloudLibrarySections(provider, packs).at(-1);
  assert.deepEqual(extra('azure'), {
    name: 'More boundaries', shapes: extra('azure').shapes,
  });
  assert.deepEqual(extra('azure').shapes.map(shape => [shape.ref, shape.name]), [
    ['azure-groups.subscription', 'Subscription'], ['azure-groups.region', 'Region'], ['azure-groups.availability-zone', 'Availability zone'],
  ]);
  assert.deepEqual(extra('aws').shapes.map(shape => [shape.ref, shape.name]), [
    ['aws-groups.region', 'Region'], ['aws-groups.availability-zone', 'Availability Zone'],
    ['aws-groups.security-group', 'Security group'], ['aws-groups.auto-scaling-group', 'Auto Scaling group'],
  ]);
  assert.deepEqual(extra('google').shapes.map(shape => [shape.ref, shape.name]), [['cloud-boundaries.google-vpc', 'VPC network']]);
  assert.equal(cloudLibrarySections('azure', packs.filter(pack => pack.id !== 'azure-groups')).at(-1).name, 'Security and network');
  assert.equal(cloudLibrarySections('aws', packs.filter(pack => pack.id !== 'aws-groups')).at(-1).name, 'Security and logs');
  assert.equal(cloudLibrarySections('google', packs.filter(pack => pack.id !== 'cloud-boundaries')).at(-1).name, 'Network and security');
});

test('roving focus moves through the grid and stops at its edges', async () => {
  const [{ libraryRovingIndex }] = await load();
  const grid = { count: 10, columns: 4 };
  assert.equal(libraryRovingIndex(0, 'ArrowRight', grid), 1);
  assert.equal(libraryRovingIndex(0, 'ArrowLeft', grid), 0);
  assert.equal(libraryRovingIndex(1, 'ArrowDown', grid), 5);
  assert.equal(libraryRovingIndex(8, 'ArrowDown', grid), 8);
  assert.equal(libraryRovingIndex(5, 'ArrowUp', grid), 1);
  assert.equal(libraryRovingIndex(5, 'Home', grid), 0);
  assert.equal(libraryRovingIndex(5, 'End', grid), 9);
  assert.equal(libraryRovingIndex(1, 'PageDown', grid), 9);
  assert.equal(libraryRovingIndex(9, 'PageUp', grid), 0);
  assert.equal(libraryRovingIndex(3, 'Enter', grid), 3);
  assert.equal(libraryRovingIndex(30, 'ArrowLeft', grid), 8);
  assert.equal(libraryRovingIndex(-4, 'ArrowRight', { count: 3, columns: 0 }), 1);
  assert.equal(libraryRovingIndex(0, 'ArrowDown', { count: 3 }), 1);
  assert.equal(libraryRovingIndex(0, 'ArrowRight', { count: 0 }), -1);
});
