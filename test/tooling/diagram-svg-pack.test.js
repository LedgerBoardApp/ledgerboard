const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const fsPromises = require('node:fs/promises');
const { syncBuiltinESMExports } = require('node:module');
const ts = require('typescript');
const { svgFixture, svgPath } = require('../fixtures/diagram-svg-fixtures.js');
const { repositoryPath } = require('../helpers/repository.js');

const cli = repositoryPath('scripts', 'diagram.js');
const options = ['--id', 'svg-test', '--name', 'SVG test', '--license', 'MIT', '--origin', 'Original synthetic test artwork'];
const azureGuide = () => fs.readFileSync(repositoryPath('docs', 'diagrams', 'packs', 'azure.md'), 'utf8');
const azureMap = () => json(repositoryPath('docs', 'diagrams', 'packs', 'azure.map.json'));
const azureServices = {
  'ai + machine learning/03438-icon-service-Azure-OpenAI.svg': ['openai', 'Azure OpenAI', 'AI'],
  'analytics/00606-icon-service-Azure-Synapse-Analytics.svg': ['synapse', 'Azure Synapse Analytics', 'Analytics'],
  'compute/10021-icon-service-Virtual-Machine.svg': ['virtual-machine', 'Virtual machine', 'Compute'],
  'containers/10023-icon-service-Kubernetes-Services.svg': ['aks', 'Azure Kubernetes Service', 'Containers'],
  'databases/10121-icon-service-Azure-Cosmos-DB.svg': ['cosmos-db', 'Azure Cosmos DB', 'Databases'],
  'general/10007-icon-service-Resource-Groups.svg': ['resource-group', 'Resource groups', 'General'],
  'identity/10227-icon-service-Entra-Managed-Identities.svg': ['managed-identity', 'Microsoft Entra managed identities', 'Identity'],
  'integration/10836-icon-service-Azure-Service-Bus.svg': ['service-bus', 'Azure Service Bus', 'Integration'],
  'iot/10162-icon-service-IoT-Hub.svg': ['iot-hub', 'IoT Hub', 'IoT'],
  'monitor/00001-icon-service-Monitor.svg': ['monitor', 'Azure Monitor', 'Monitoring'],
  'networking/10061-icon-service-Virtual-Networks.svg': ['virtual-network', 'Virtual network', 'Networking'],
  'other/00327-icon-service-Azure-Virtual-Desktop.svg': ['virtual-desktop', 'Azure Virtual Desktop', 'Other'],
  'security/10245-icon-service-Key-Vaults.svg': ['key-vault', 'Key Vault', 'Security'],
  'storage/10086-icon-service-Storage-Accounts.svg': ['storage-account', 'Blob Storage', 'Storage'],
  'web/10035-icon-service-App-Services.svg': ['app-service', 'App Service', 'Web'],
};

function workspace(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-svg-pack-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function put(directory, name, data) {
  const target = path.join(directory, name);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, data);
  return target;
}

function run(input, output, extra = [], nodeOptions = [], original = false) {
  const keys = new Set(extra.filter(value => value.startsWith('--')).map(value => value.split('=')[0]));
  const filtered = [];
  for (let index = 0; index < options.length; index += 2) if (!keys.has(options[index])) filtered.push(options[index], options[index + 1]);
  const result = spawnSync(process.execPath, [...nodeOptions, cli, 'pack-from-svg', input, output, ...filtered, ...(!original && !extra.includes('--paths') ? ['--paths'] : []), ...extra], { encoding: 'utf8' });
  assert.ifError(result.error);
  return result;
}

function json(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  return value;
}

test('the SVG command is offline, dependency-free and only imports local pack and filesystem modules', () => {
  const manifest = require('../../package.json');
  assert.equal(manifest.scripts.diagram, 'node scripts/diagram.js');
  assert.deepEqual(Object.keys(manifest.dependencies ?? {}), []);
  const source = fs.readFileSync(repositoryPath('scripts', 'diagram-svg-pack.mjs'), 'utf8');
  const cliSource = fs.readFileSync(cli, 'utf8');
  const file = ts.createSourceFile('diagram-svg-pack.mjs', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const imports = [];
  function visit(node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier) imports.push(node.moduleSpecifier.text);
    }
    if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword
      || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) imports.push(node.arguments[0]?.text);
    ts.forEachChild(node, visit);
  }
  visit(file);
  assert.ok(imports.includes('../src/webview/diagram-packs.mjs'));
  assert.ok(imports.every(name => ['node:fs/promises', 'node:fs', 'node:path', '../src/webview/diagram-packs.mjs',
    '../src/webview/diagram-document.mjs', '../src/webview/diagram-pack-basic.mjs'].includes(name)), imports.join(', '));
  assert.doesNotMatch(source, /\b(?:fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon|https?\.request|https?\.get)\s*\(/);
  assert.doesNotMatch(cliSource, /\b(?:fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon|https?\.request|https?\.get)\s*\(|(?:node:)?(?:http|https|net|tls|dns)['"]/);
});

test('a generated pack validates, installs through the pack manager and renders with fixed artwork colours', async t => {
  const root = workspace(t);
  const input = path.join(root, 'input');
  fs.mkdirSync(input);
  const artwork = put(input, 'network-router.svg', svgFixture('elements'));
  const result = run(input, path.join(root, 'output'), [], ['--require', repositoryPath('test', 'fixtures', 'diagram-svg-network-guard.js')]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /1 exact/i);
  const output = path.join(root, 'output');
  const filename = 'svg-test.ledgerpack.json';
  const bytes = fs.readFileSync(path.join(output, filename), 'utf8');
  const pack = json(path.join(output, filename));
  assert.equal(bytes.endsWith('\n'), true);
  assert.doesNotMatch(bytes, /\r/);
  assert.equal(bytes, JSON.stringify(canonical(pack)) + '\n');
  const { validatePack, shapeGeometry } = await import('../../src/webview/diagram-packs.mjs');
  assert.deepEqual(validatePack(pack), { ok: true, errors: [] });
  assert.equal(pack.shapes[0].name, 'Network Router');
  const { createDiagramPackManager } = await import('../../src/webview/diagram-pack-store.mjs');
  const files = new Map();
  const registry = await import('../../src/webview/diagram-packs.mjs');
  const manager = createDiagramPackManager({ registry, request: async (type, payload) => {
    if (type === 'diagramPackList') return { ok: true, entries: [...files].map(([name, source]) => ({ name, size: source.length })) };
    if (type === 'diagramPackRead') return { ok: true, file: { name: payload.name, source: files.get(payload.name) } };
    if (type === 'diagramPackWrite') { files.set(payload.name, payload.source); return { ok: true, file: { name: payload.name } }; }
    throw new Error(type);
  } });
  t.after(() => registry.unregisterPack(pack.id));
  assert.equal((await manager.add(filename, bytes)).ok, true);
  assert.equal(registry.resolveShape('svg-test.network-router').name, 'Network Router');
  const geometry = shapeGeometry('svg-test.network-router', 64, 88);
  assert.deepEqual(geometry.ports.map(port => port.id), ['north', 'east', 'south', 'west']);
  assert.ok(geometry.textBox.y >= 64);
  const { sceneSvg } = await import('../../src/webview/diagram-render.mjs');
  const drawing = { version: 2, id: 'svg', title: 'SVG', tickets: [], pageOrder: ['p1'], pages: { p1: { name: 'Page', objects: {
    a: { kind: 'shape', shape: 'svg-test.network-router', text: 'Router', box: [0, 0, 64, 88], style: { fill: '#ff0000', stroke: '#00ff00' } },
  }, order: ['a'] } } };
  const rendered = sceneSvg(drawing, 'p1');
  assert.match(rendered, /fill="#123456"/);
  assert.match(rendered, /stroke="#abcdef"/);
  assert.match(rendered, /Router/);
  assert.equal(fs.readFileSync(artwork, 'utf8'), svgFixture('elements'));
  assert.deepEqual(json(path.join(output, 'report.json')).summary, { total: 1, exact: 1, approximated: 0, skipped: 0 });
});

test('the converter preserves original artwork by default and flattens only when explicitly requested', async t => {
  const root = workspace(t);
  const input = path.join(root, 'input');
  fs.mkdirSync(input);
  const artwork = svgFixture('elements');
  put(input, 'network-router.svg', artwork);
  const output = path.join(root, 'output');
  const result = run(input, output, [], [], true);
  assert.equal(result.status, 0, result.stderr);
  const pack = json(path.join(output, 'svg-test.ledgerpack.json'));
  assert.equal(pack.shapes[0].geometry[0].svg, artwork);
  assert.equal(pack.shapes[0].geometry[0].d, undefined);
  assert.deepEqual(json(path.join(output, 'report.json')).summary, { total: 1, exact: 1, approximated: 0, skipped: 0 });
});

test('the Azure mapping is valid, versioned and uses only unique service and generated pack IDs', () => {
  const map = azureMap();
  assert.equal(map.version, 'V25');
  assert.equal(map.packId, 'azure');
  assert.match(map.packId, /^[a-z][a-z0-9-]{0,31}$/);
  const entries = Object.entries(map.mapping);
  assert.ok(entries.length >= 30);
  const ids = new Set();
  const categories = new Set();
  for (const [pattern, fields] of entries) {
    assert.match(pattern, /^\*\*\/(?:[^/]+\/)?[^/]*\.svg$/);
    assert.ok(fields.category && fields.keywords?.length, `${pattern} needs a category and search keywords`);
    assert.match(fields.category, /^[A-Za-z][A-Za-z ]{0,79}$/);
    categories.add(fields.category);
    const slug = fields.category.toLowerCase().replace(/ /g, '-');
    assert.match(`${map.packId}-${slug}`, /^[a-z][a-z0-9-]{0,31}$/);
    if (fields.id) {
      assert.match(fields.id, /^[a-z][a-z0-9-]{0,31}$/);
      assert.ok(!ids.has(fields.id), `${fields.id} is repeated`);
      ids.add(fields.id);
      assert.ok(fields.name);
      assert.match(pattern, /\/\d+-icon-service-[^/]+\.svg$/);
    }
  }
  for (const [file, [id, name, category]] of Object.entries(azureServices)) {
    assert.deepEqual([map.mapping[`**/${file}`].id, map.mapping[`**/${file}`].name, map.mapping[`**/${file}`].category], [id, name, category]);
  }
  assert.deepEqual([...categories].sort(), ['AI', 'Analytics', 'Compute', 'Containers', 'Databases', 'General', 'Identity', 'Integration', 'IoT',
    'Monitoring', 'Networking', 'Other', 'Security', 'Storage', 'Web']);
});

test('the Azure guide command converts official filename shapes, installs its packs and renders them', async t => {
  const root = workspace(t);
  const input = path.join(root, 'input');
  const output = path.join(root, 'output');
  fs.mkdirSync(input);
  const map = azureMap();
  for (const [pattern, fields] of Object.entries(map.mapping)) {
    if (!fields.id) continue;
    const file = pattern.slice(3);
    put(input, file, svgPath('M1 1L23 1L23 23L1 23Z', 'fill="#123456"'));
  }
  put(input, 'compute/10023-icon-service-Kubernetes-Services.svg', svgPath());
  put(input, 'networking/10063-icon-service-Virtual-Network-Gateways.svg', svgPath());
  put(input, 'management + governance/00001-icon-service-Monitor.svg', svgPath());
  const guide = azureGuide();
  const command = guide.match(/^npm run diagram -- pack-from-svg .+$/m)?.[0];
  assert.ok(command, 'The guide must contain an exact copyable converter command');
  const parts = [...command.matchAll(/"([^"]*)"|(\S+)/g)].map(match => match[1] ?? match[2]);
  assert.deepEqual(parts.slice(0, 4), ['npm', 'run', 'diagram', '--']);
  const args = parts.slice(4);
  assert.equal(args[1], '../Azure_Public_Service_Icons/Icons');
  assert.equal(args[2], '../azure-packs');
  assert.equal(args[args.indexOf('--id') + 1], map.packId);
  assert.equal(args[args.indexOf('--map') + 1], 'docs/diagrams/packs/azure.map.json');
  assert.equal(args[args.indexOf('--split') + 1], 'category');
  args[1] = input;
  args[2] = output;
  const npm = process.env.npm_execpath;
  const result = npm
    ? spawnSync(process.execPath, [npm, 'run', 'diagram', '--', ...args], { cwd: repositoryPath(), encoding: 'utf8' })
    : spawnSync(process.execPath, [cli, ...args], { cwd: repositoryPath(), encoding: 'utf8' });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  const report = json(path.join(output, 'report.json'));
  assert.deepEqual(report.summary, { total: Object.values(map.mapping).filter(fields => fields.id).length + 3,
    exact: Object.values(map.mapping).filter(fields => fields.id).length + 3, approximated: 0, skipped: 0 });
  const packs = report.packs.map(entry => ({ ...entry, data: json(path.join(output, entry.file)) }));
  const shapes = packs.flatMap(pack => pack.data.shapes);
  for (const [file, [id, name, category]] of Object.entries(azureServices)) {
    const shape = shapes.find(item => item.id === id);
    assert.ok(shape, `${file} must produce ${id}`);
    assert.equal(shape.name, name);
    assert.equal(shape.category, category.toLowerCase());
    assert.deepEqual(shape.keywords, [...new Set(map.mapping[`**/${file}`].keywords)].sort());
  }
  assert.deepEqual(new Set(shapes.map(shape => shape.category)), new Set(Object.values(map.mapping).map(fields => fields.category.toLowerCase())));
  const fallback = shapes.find(shape => shape.id === 'virtual-network-gateways');
  assert.equal(fallback.name, 'Virtual Network Gateways');
  assert.equal(fallback.category, 'networking');
  const duplicate = shapes.find(shape => shape.id === 'kubernetes-services');
  assert.equal(duplicate.name, 'Kubernetes Services');
  assert.equal(duplicate.category, 'compute');
  const colliding = shapes.find(shape => shape.id === 'monitor-2');
  assert.equal(colliding.name, 'Monitor');
  assert.equal(colliding.category, 'other');
  assert.ok(packs.every(pack => /^[a-z][a-z0-9-]{0,31}$/.test(pack.id)));
  assert.ok(packs.some(pack => pack.id === 'azure-networking'));
  assert.ok(packs.some(pack => pack.id === 'azure-containers'));
  const { validatePack, shapeGeometry } = await import('../../src/webview/diagram-packs.mjs');
  const registry = await import('../../src/webview/diagram-packs.mjs');
  const { createDiagramPackManager } = await import('../../src/webview/diagram-pack-store.mjs');
  const files = new Map();
  const manager = createDiagramPackManager({ registry, request: async (type, payload) => {
    if (type === 'diagramPackList') return { ok: true, entries: [...files].map(([name, source]) => ({ name, size: source.length })) };
    if (type === 'diagramPackRead') return { ok: true, file: { name: payload.name, source: files.get(payload.name) } };
    if (type === 'diagramPackWrite') { files.set(payload.name, payload.source); return { ok: true, file: { name: payload.name } }; }
    throw new Error(type);
  } });
  t.after(() => { for (const pack of packs) registry.unregisterPack(pack.id); });
  for (const pack of packs) {
    assert.deepEqual(validatePack(pack.data), { ok: true, errors: [] });
    assert.equal((await manager.add(pack.file, fs.readFileSync(path.join(output, pack.file), 'utf8'))).ok, true);
  }
  assert.equal(registry.resolveShape('azure-networking.virtual-network').name, 'Virtual network');
  assert.ok(shapeGeometry('azure-networking.virtual-network', 64, 88).paths[0].image);
  const { sceneSvg } = await import('../../src/webview/diagram-render.mjs');
  const drawing = { version: 2, id: 'azure', title: 'Azure', tickets: [], pageOrder: ['p1'], pages: { p1: { name: 'Page', objects: {
    a: { kind: 'shape', shape: 'azure-networking.virtual-network', text: 'Virtual network', box: [0, 0, 64, 88] },
  }, order: ['a'] } } };
  const rendered = sceneSvg(drawing, 'p1');
  assert.match(rendered, /<image [^>]*href="data:image\/svg\+xml;base64,/);
  const encoded = rendered.match(/href="data:image\/svg\+xml;base64,([^"]+)"/)[1];
  assert.match(Buffer.from(encoded, 'base64').toString('utf8'), /fill="#123456"/);
  assert.match(rendered, /Virtual<\/tspan><tspan[^>]*>network/);
  assert.doesNotMatch(rendered, /not available/);
  assert.match(guide, /gradients/i);
  assert.match(guide, /nothing\s+is\s+uploaded|nothing[^\n]*upload/i);
  assert.match(guide, /diagrams\/packs\//);
  assert.match(guide, /Azure_Public_Service_Icons_V25\.zip/);
});

test('the committed Azure sample uses only original boundaries and basic shapes and renders without missing packs', async () => {
  const source = fs.readFileSync(repositoryPath('docs', 'diagrams', 'packs', 'azure-sample.ledgerdraw'), 'utf8');
  const { readDiagram, writeDiagram } = await import('../../src/webview/diagram-codec.mjs');
  const { resolveShape } = await import('../../src/webview/diagram-packs.mjs');
  await import('../../src/webview/diagram-pack-basic.mjs');
  const { sceneSvg } = await import('../../src/webview/diagram-render.mjs');
  const sample = readDiagram(source);
  assert.equal(sample.kind, 'editable');
  assert.equal(source, writeDiagram(sample.document), 'The committed sample must be canonical');
  const objects = Object.values(sample.document.pages.p1.objects);
  const refs = new Set(objects.filter(object => object.kind === 'shape').map(object => object.shape));
  for (const ref of refs) assert.ok(resolveShape(ref), `${ref} must render without downloaded icons`);
  assert.deepEqual([...refs].sort(), ['azure-groups.availability-zone', 'azure-groups.region', 'azure-groups.resource-group',
    'azure-groups.subnet', 'azure-groups.subscription', 'azure-groups.virtual-network']);
  assert.ok(objects.some(object => object.kind === 'rect'));
  assert.ok(objects.some(object => object.kind === 'ellipse'));
  assert.ok(objects.some(object => object.kind === 'arrow'));
  assert.ok(objects.some(object => object.kind === 'group'));
  assert.doesNotMatch(sceneSvg(sample.document, 'p1'), /not available/);
});

test('classification, strict refusal, input preservation and overwrite refusal are deterministic', t => {
  const root = workspace(t);
  const input = path.join(root, 'input');
  fs.mkdirSync(input);
  const exact = put(input, 'a.svg', svgFixture('elements'));
  put(input, 'b.svg', svgFixture('paint'));
  put(input, 'c.svg', svgFixture('unsupported'));
  put(input, 'notes.txt', 'do not touch');
  const first = path.join(root, 'first');
  const second = path.join(root, 'second');
  const strict = path.join(root, 'strict');
  const strictResult = run(input, strict, ['--strict']);
  assert.equal(strictResult.status, 1);
  assert.match(strictResult.stderr, /strict/i);
  assert.equal(fs.existsSync(strict), false);
  for (const output of [first, second]) {
    const result = run(input, output);
    assert.equal(result.status, 0, result.stderr);
  }
  assert.deepEqual(fs.readdirSync(first), fs.readdirSync(second));
  for (const name of fs.readdirSync(first)) assert.equal(fs.readFileSync(path.join(first, name), 'utf8'), fs.readFileSync(path.join(second, name), 'utf8'));
  const report = json(path.join(first, 'report.json'));
  assert.deepEqual(report.icons.map(icon => [icon.file, icon.status]), [['a.svg', 'exact'], ['b.svg', 'approximated'], ['c.svg', 'skipped']]);
  assert.equal(json(path.join(first, 'svg-test.ledgerpack.json')).shapes.length, 2);
  const before = fs.readFileSync(exact, 'utf8');
  const overwrite = run(input, first);
  assert.equal(overwrite.status, 1);
  assert.match(overwrite.stderr, /exist|overwrite/i);
  assert.equal(fs.readFileSync(exact, 'utf8'), before);
  const inside = run(input, path.join(input, 'output'));
  assert.equal(inside.status, 1);
  assert.match(inside.stderr, /input|inside/i);
  const same = run(input, input);
  assert.equal(same.status, 1);
});

test('mapping patterns assign friendly metadata and split deterministically by category or count', t => {
  const root = workspace(t);
  const input = path.join(root, 'input');
  fs.mkdirSync(input);
  for (let index = 0; index < 514; index++) {
    put(input, `item-${String(index).padStart(3, '0')}.svg`, svgPath());
  }
  const mapping = put(root, 'map.json', JSON.stringify({
    'item-000.svg': { id: 'first', name: 'Friendly first', category: 'Compute', keywords: ['fast', 'cloud'] },
    'item-*.svg': { category: 'storage' },
  }));
  const count = path.join(root, 'count');
  const byCategory = path.join(root, 'categories');
  assert.equal(run(input, count, ['--map', mapping, '--split', 'count']).status, 0);
  assert.equal(run(input, byCategory, ['--map', mapping, '--split', 'category']).status, 0);
  const countFiles = fs.readdirSync(count).filter(name => name.endsWith('.ledgerpack.json'));
  const categoryFiles = fs.readdirSync(byCategory).filter(name => name.endsWith('.ledgerpack.json'));
  assert.deepEqual(countFiles, ['svg-test-1.ledgerpack.json', 'svg-test-2.ledgerpack.json']);
  assert.deepEqual(categoryFiles, ['svg-test-compute.ledgerpack.json', 'svg-test-storage-1.ledgerpack.json', 'svg-test-storage-2.ledgerpack.json']);
  const first = json(path.join(count, countFiles[0]));
  assert.equal(first.shapes.length, 512);
  assert.deepEqual(first.shapes[0].keywords, ['cloud', 'fast']);
  assert.equal(first.shapes[0].name, 'Friendly first');
  assert.equal(json(path.join(count, countFiles[1])).shapes.length, 2);
  assert.equal(json(path.join(byCategory, categoryFiles[0])).shapes[0].category, 'compute');
  const single = put(root, 'single.json', JSON.stringify({ '*.svg': { category: 'compute' } }));
  const singleOutput = path.join(root, 'single');
  assert.equal(run(input, singleOutput, ['--map', single, '--split', 'category']).status, 0);
  assert.deepEqual(fs.readdirSync(singleOutput).filter(name => name.endsWith('.ledgerpack.json')), ['svg-test-compute-1.ledgerpack.json', 'svg-test-compute-2.ledgerpack.json']);
  const defaultOutput = path.join(root, 'default');
  assert.equal(run(input, defaultOutput, ['--split', 'category']).status, 0);
  assert.deepEqual(fs.readdirSync(defaultOutput).filter(name => name.endsWith('.ledgerpack.json')), ['svg-test-1.ledgerpack.json', 'svg-test-2.ledgerpack.json']);
});

test('generated packs refuse invalid data instead of writing a broken pack', async () => {
  const { makePacks } = await import('../../scripts/diagram-svg-pack.mjs');
  const shape = {
    id: 'broken', category: 'icons', size: [64, 64],
    geometry: [{ icon: { viewBox: [0, 0, 10, 10], d: 'M0 0L10 10' } }],
  };
  assert.throws(() => makePacks([shape], new Map([['icons', 'Icons']]), {
    id: 'svg-test', name: 'SVG test', license: 'MIT', origin: 'Synthetic artwork', split: 'count',
  }), /Invalid generated shape pack "svg-test": shapes\[0\]\.name: must be text/);
});

test('an exact filename outranks a longer folder wildcard and ties retain mapping order', t => {
  const root = workspace(t);
  const input = path.join(root, 'input');
  const output = path.join(root, 'output');
  put(input, 'very-long-category/folder/service.svg', svgPath());
  const mapping = put(root, 'map.json', JSON.stringify([
    { pattern: '**/very-long-category/**/*.svg', name: 'Folder fallback', category: 'folder' },
    { pattern: '**/service.svg', id: 'service', name: 'Exact service', category: 'service' },
    { pattern: '**/service.svg', name: 'Later tie' },
  ]));
  const result = run(input, output, ['--map', mapping]);
  assert.equal(result.status, 0, result.stderr);
  const shape = json(path.join(output, 'svg-test.ledgerpack.json')).shapes[0];
  assert.deepEqual([shape.id, shape.name, shape.category], ['service', 'Exact service', 'service']);
});

test('invalid flags, unsafe input, symlinks and file caps refuse without writing', t => {
  const root = workspace(t);
  const input = path.join(root, 'input');
  fs.mkdirSync(input);
  put(input, 'good.svg', svgPath());
  const output = path.join(root, 'output');
  for (const extra of [
    ['--id', 'Bad'], ['--license', ' '], ['--origin', ''], ['--size', '0'], ['--split', 'unknown'], ['--map', path.join(root, 'missing')],
    ['--strict', 'yes'], ['--unknown'],
  ]) {
    const result = run(input, output, extra);
    assert.equal(result.status, 1, extra.join(' '));
    assert.notEqual(result.stderr, '');
    assert.equal(fs.existsSync(output), false);
  }
  const unsafe = put(input, 'unsafe.svg', '<!DOCTYPE svg><svg/>');
  assert.equal(run(input, output).status, 1);
  assert.equal(fs.existsSync(output), false);
  fs.unlinkSync(unsafe);
  const large = put(input, 'large.svg', 'x'.repeat(256 * 1024 + 1));
  assert.equal(run(input, output).status, 1);
  assert.equal(fs.existsSync(output), false);
  fs.unlinkSync(large);
  const target = put(root, 'target.svg', svgPath());
  if (process.platform === 'win32') {
    try { fs.symlinkSync(target, path.join(input, 'linked.svg'), 'file'); } catch (error) { if (error.code !== 'EPERM') throw error; }
  } else fs.symlinkSync(target, path.join(input, 'linked.svg'));
  assert.equal(run(input, output).status, 0);
  assert.equal(json(path.join(output, 'report.json')).summary.total, 1);
});

test('mapping forms, collisions, invalid metadata and output paths fail explicitly', t => {
  const root = workspace(t);
  const input = path.join(root, 'input');
  fs.mkdirSync(input);
  put(input, 'a.svg', svgPath());
  put(input, 'nested/a.svg', svgPath());
  for (const [index, [mapping, diagnostic]] of [
    [{ '*.svg': { id: 'same' } }, /duplicate/i],
    [{ '*.svg': { id: 'Bad' } }, /mapping id/i],
    [{ '*.svg': { name: ' ' } }, /mapping name/i],
    [{ '*.svg': { category: '' } }, /mapping category/i],
    [{ '*.svg': { keywords: [''] } }, /keywords/i],
    [{ '*.svg': { unknown: true } }, /unknown/i],
    [{ '[bad': {} }, /pattern/i],
    [{ '../a.svg': {} }, /pattern/i],
    [[], null],
    [[42], /mapping entries/i],
    [42, /mapping must/i],
  ].entries()) {
    const map = put(root, `map${index}.json`, JSON.stringify(mapping));
    const result = run(input, path.join(root, `bad${index}`), ['--map', map]);
    if (diagnostic === null) assert.equal(result.status, 0, result.stderr);
    else assert.equal(result.status, 1, result.stderr);
    if (diagnostic) assert.match(result.stderr, diagnostic);
  }
  const wrapped = put(root, 'wrapped.json', JSON.stringify({ mapping: { 'a': { name: 'Friendly' } } }));
  const output = path.join(root, 'new', 'nested', 'output');
  assert.equal(run(input, output, ['--map', wrapped]).status, 0);
  const pack = json(path.join(output, 'svg-test.ledgerpack.json'));
  assert.deepEqual(pack.shapes.map(shape => shape.id), ['a', 'a-2']);
  assert.equal(pack.shapes[0].name, 'Friendly');
  for (const [index, [metadata, diagnostic]] of [
    [{ version: 42 }, /mapping version/i], [{ packId: 'Bad' }, /mapping pack ID/i],
  ].entries()) {
    const file = put(root, `metadata${index}.json`, JSON.stringify({ ...metadata, mapping: { 'a.svg': {} } }));
    assert.match(run(input, path.join(root, `metadata${index}`), ['--map', file]).stderr, diagnostic);
  }
  for (const extra of [
    ['--strict=yes'], ['--id', 'basic'], ['--id', 'azure-groups'], ['--id', 'aws-groups'], ['--size', '4097'], ['--name', 'x'.repeat(81)],
    ['--license', 'x'.repeat(81)], ['--origin', 'x'.repeat(81)],
  ]) assert.equal(run(input, path.join(root, `invalid-${extra[0]}`), extra).status, 1);
  const map = put(root, 'array.json', JSON.stringify([{ pattern: '**/*.svg', name: 'Array' }]));
  assert.equal(run(input, path.join(root, 'array'), ['--map', map]).status, 0);
  assert.equal(json(path.join(root, 'array', 'svg-test.ledgerpack.json')).shapes[0].name, 'Array');
});

test('count splitting also bounds the icon data budget and category count', t => {
  const root = workspace(t);
  const input = path.join(root, 'input');
  fs.mkdirSync(input);
  for (let index = 0; index < 111; index++) put(input, `item-${index}.svg`, svgPath(`M0 0${' L1 1'.repeat(1900)}`));
  const output = path.join(root, 'output');
  const result = run(input, output);
  assert.equal(result.status, 0, result.stderr);
  const names = fs.readdirSync(output).filter(name => name.endsWith('.ledgerpack.json'));
  assert.equal(names.length, 2);
  assert.equal(json(path.join(output, names[0])).shapes.length, 110);
  assert.equal(json(path.join(output, names[1])).shapes.length, 1);
  const categories = path.join(root, 'categories');
  fs.mkdirSync(categories);
  const mapping = {};
  for (let index = 0; index < 33; index++) {
    put(categories, `item-${index}.svg`, svgPath());
    mapping[`item-${index}.svg`] = { category: `category-${index}` };
  }
  const map = put(root, 'map.json', JSON.stringify(mapping));
  const split = path.join(root, 'split');
  assert.equal(run(categories, split, ['--map', map]).status, 0);
  assert.equal(fs.readdirSync(split).filter(name => name.endsWith('.ledgerpack.json')).length, 2);
});

test('empty, all-skipped and exactly convertible inputs report clearly; file count is bounded', async t => {
  const root = workspace(t);
  const empty = path.join(root, 'empty');
  fs.mkdirSync(empty);
  assert.match(run(empty, path.join(root, 'empty-output')).stderr, /no svg/i);
  const skipped = path.join(root, 'skipped');
  fs.mkdirSync(skipped);
  put(skipped, 'unsupported.svg', svgFixture('unsupported'));
  const skippedOutput = path.join(root, 'skipped-output');
  const reportOnly = run(skipped, skippedOutput);
  assert.equal(reportOnly.status, 0, reportOnly.stderr);
  assert.deepEqual(fs.readdirSync(skippedOutput), ['report.json']);
  assert.equal(json(path.join(skippedOutput, 'report.json')).summary.skipped, 1);
  const exact = path.join(root, 'exact');
  fs.mkdirSync(exact);
  put(exact, 'exact.svg', svgPath());
  const exactOutput = path.join(root, 'exact-output');
  assert.equal(run(exact, exactOutput, ['--strict', '--split', 'category']).status, 0);
  assert.equal(fs.existsSync(path.join(exactOutput, 'svg-test.ledgerpack.json')), true);
  const many = path.join(root, 'many');
  fs.mkdirSync(many);
  const { svgLimits } = await import('../../scripts/diagram-svg-pack.mjs');
  for (let index = 0; index <= svgLimits.files; index++) put(many, `file-${index}.svg`, '');
  assert.match(run(many, path.join(root, 'many-output')).stderr, /4096 files/i);
});

test('a failed exclusive write removes only outputs created by this invocation', async t => {
  const root = workspace(t);
  const input = path.join(root, 'input');
  fs.mkdirSync(input);
  put(input, 'a.svg', svgPath());
  const original = fsPromises.writeFile;
  const { packFromSvg } = await import('../../scripts/diagram-svg-pack.mjs');
  fsPromises.writeFile = async (file, source, options) => {
    if (path.basename(file) === 'report.json') throw new Error('simulated write failure');
    return original(file, source, options);
  };
  syncBuiltinESMExports();
  try {
    await assert.rejects(packFromSvg([input, path.join(root, 'output'), ...options]), /simulated write failure/);
  } finally {
    fsPromises.writeFile = original;
    syncBuiltinESMExports();
  }
  assert.equal(fs.existsSync(path.join(root, 'output')), false);
  assert.equal(fs.readFileSync(path.join(input, 'a.svg'), 'utf8'), svgPath());
});

test('mapping forms, long names and invalid IDs remain portable across split strategies', t => {
  const root = workspace(t);
  const input = path.join(root, 'input');
  fs.mkdirSync(input);
  put(input, '---.svg', svgPath());
  put(input, '123.svg', svgPath());
  put(input, 'a.svg', svgPath());
  const variants = [
    [{ file: '?.svg', name: 'Question' }],
    [{ match: 'a.svg', name: 'Match' }],
    { pattern: '*.svg', name: 'Single' },
    { '*': { name: 'Any' } },
  ];
  for (const [index, variant] of variants.entries()) {
    const map = put(root, `variant-${index}.json`, JSON.stringify(variant));
    assert.equal(run(input, path.join(root, `variant-${index}`), ['--map', map]).status, 0);
  }
  const invalid = put(root, 'invalid.json', JSON.stringify({ 'a.svg': null }));
  assert.match(run(input, path.join(root, 'invalid'), ['--map', invalid]).stderr, /mapping/i);
  const many = put(root, 'many.json', JSON.stringify(Object.fromEntries(Array.from({ length: 4097 }, (_, index) => [`${index}.svg`, {}]))));
  assert.match(run(input, path.join(root, 'many'), ['--map', many]).stderr, /4096 patterns/i);
  const missing = spawnSync(process.execPath, [cli, 'pack-from-svg'], { encoding: 'utf8' });
  assert.match(missing.stderr, /requires INPUT_DIR/i);
  const required = spawnSync(process.execPath, [cli, 'pack-from-svg', input, path.join(root, 'required')], { encoding: 'utf8' });
  assert.match(required.stderr, /--id is required/i);
  assert.match(run(input, path.join(root, 'duplicate'), ['--id', 'one', '--id', 'two']).stderr, /duplicate/i);
  assert.match(run(input, path.join(root, 'size'), ['--size', 'nope']).stderr, /integer/i);
  assert.equal(run(input, path.join(root, 'equals'), ['--size=8']).status, 0);
  const long = 'x'.repeat(80);
  const map = put(root, 'long.json', JSON.stringify({ 'a.svg': { category: `Compute${'!'.repeat(73)}` }, '123.svg': { category: `Storage${'!'.repeat(65)}` } }));
  assert.equal(run(input, path.join(root, 'long'), ['--map', map, '--split', 'category', '--name', long]).status, 0);
  const output = path.join(root, 'long');
  for (const name of fs.readdirSync(output).filter(name => name.endsWith('.ledgerpack.json'))) assert.ok(json(path.join(output, name)).name.length <= 80);
  const split = put(root, 'split.json', JSON.stringify({ 'a.svg': { category: 'compute' }, '123.svg': { category: 'storage' } }));
  assert.match(run(input, path.join(root, 'long-id'), ['--id', 'a'.repeat(32), '--map', split, '--split', 'category']).stderr, /shorter --id/i);
});

test('directory and symlink boundaries and file races are reported without writing', async t => {
  const root = workspace(t);
  const input = path.join(root, 'input');
  fs.mkdirSync(input);
  const file = put(input, 'a.svg', svgPath());
  const output = path.join(root, 'output');
  assert.match(run(file, output).stderr, /regular directory/i);
  assert.match(run(input, output, ['--map', input]).stderr, /regular file/i);
  const parentFile = put(root, 'file', 'not a directory');
  assert.match(run(input, path.join(parentFile, 'output')).stderr, /parent.*directory/i);
  let link = false;
  try {
    fs.symlinkSync(input, path.join(root, 'linked'), 'junction');
    link = true;
  } catch (error) { if (error.code !== 'EPERM') throw error; }
  if (link) {
    assert.match(run(path.join(root, 'linked'), output).stderr, /symbolic link/i);
    assert.match(run(input, output, ['--map', path.join(root, 'linked')]).stderr, /symbolic link/i);
    assert.match(run(input, path.join(root, 'linked', 'output')).stderr, /symbolic link|input/i);
    fs.mkdirSync(path.join(input, 'sub'));
    assert.match(run(path.join(root, 'linked', 'sub'), path.join(input, 'sub', 'output')).stderr, /input/i);
    fs.rmdirSync(path.join(input, 'sub'));
  }
  let nested = input;
  for (let index = 0; index < 33; index++) { nested = path.join(nested, `d${index}`); fs.mkdirSync(nested); }
  assert.match(run(input, output).stderr, /directory levels/i);
  fs.rmSync(path.join(input, 'd0'), { recursive: true });
  const original = fsPromises.open;
  const { packFromSvg } = await import('../../scripts/diagram-svg-pack.mjs');
  fsPromises.open = async (...args) => {
    const handle = await original(...args);
    const stat = handle.stat.bind(handle);
    handle.stat = async () => {
      const actual = await stat();
      return { ...actual, isFile: () => actual.isFile(), size: 999999 };
    };
    return handle;
  };
  syncBuiltinESMExports();
  try { await assert.rejects(packFromSvg([input, output, ...options]), /file changed|file limit/i); }
  finally { fsPromises.open = original; syncBuiltinESMExports(); }
  fsPromises.open = async (...args) => {
    const handle = await original(...args);
    handle.read = async () => ({ bytesRead: 0 });
    return handle;
  };
  syncBuiltinESMExports();
  try { await assert.rejects(packFromSvg([input, output, ...options]), /size changed/i); }
  finally { fsPromises.open = original; syncBuiltinESMExports(); }
  assert.equal(fs.existsSync(output), false);
});

test('an ENOTDIR output probe still reports the non-directory parent', async t => {
  const root = workspace(t);
  const input = path.join(root, 'input');
  fs.mkdirSync(input);
  put(input, 'a.svg', svgPath());
  const parentFile = put(root, 'file', 'not a directory');
  const output = path.join(parentFile, 'output');
  const original = fsPromises.lstat;
  const { packFromSvg } = await import('../../scripts/diagram-svg-pack.mjs');
  fsPromises.lstat = async (target, ...args) => {
    if (path.resolve(String(target)) === output) throw Object.assign(new Error('ENOTDIR: not a directory, lstat'), { code: 'ENOTDIR' });
    return original(target, ...args);
  };
  syncBuiltinESMExports();
  try {
    await assert.rejects(packFromSvg([input, output, ...options]), /parent.*directory/i);
  } finally {
    fsPromises.lstat = original;
    syncBuiltinESMExports();
  }
  assert.equal(fs.existsSync(output), false);
});

test('rollback tolerates missing outputs and reports cleanup failures', async t => {
  const root = workspace(t);
  const input = path.join(root, 'input');
  fs.mkdirSync(input);
  put(input, 'a.svg', svgPath());
  const originals = { writeFile: fsPromises.writeFile, unlink: fsPromises.unlink, rmdir: fsPromises.rmdir };
  const { packFromSvg } = await import('../../scripts/diagram-svg-pack.mjs');
  const failure = (code) => Object.assign(new Error(code), { code });
  fsPromises.writeFile = async (file, source, options) => {
    if (path.basename(file) === 'report.json') throw failure('EIO');
    return originals.writeFile(file, source, options);
  };
  for (const [index, unlinkCode, rmdirCode] of [[0, 'ENOENT', 'ENOTEMPTY'], [1, 'ENOENT', 'EEXIST'], [2, 'EACCES', 'EIO'], [3, 'ENOENT', 'EACCES']]) {
    fsPromises.unlink = async () => { throw failure(unlinkCode); };
    fsPromises.rmdir = async () => { throw failure(rmdirCode); };
    syncBuiltinESMExports();
    try {
      await assert.rejects(packFromSvg([input, path.join(root, `output-${index}`), ...options]), index >= 2 ? /EACCES/ : /EIO/);
    } finally {
      fsPromises.unlink = originals.unlink;
      fsPromises.rmdir = originals.rmdir;
      syncBuiltinESMExports();
    }
  }
  fsPromises.writeFile = originals.writeFile;
  syncBuiltinESMExports();
});
