/**
 * Packaging verification.
 *
 * Runs against the VSIX produced by `npm run vsix` (the `pretest:packaging`
 * hook). These tests exist because a broken package cannot be detected by any
 * other layer: the extension compiles, the tests pass, and the published
 * artifact is still unusable if an asset is missing or a private file leaks.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { inflateRawSync } = require('node:zlib');

const { REPOSITORY_ROOT, repositoryPath } = require('../helpers/repository.js');
const { checkoutDiagram } = require('../fixtures/diagram-fixtures.js');
const { THUMBNAIL_MODULES } = require('../../scripts/build-webview.js');

const manifest = JSON.parse(fs.readFileSync(repositoryPath('package.json'), 'utf8'));

function locateVsix() {
  const candidates = fs.readdirSync(REPOSITORY_ROOT)
    .filter((name) => name.endsWith('.vsix'))
    .map((name) => path.join(REPOSITORY_ROOT, name));
  assert.ok(
    candidates.length > 0,
    'No .vsix found. Run `npm run vsix` (or `npm run test:packaging`) first.',
  );
  return candidates
    .map((file) => ({ file, mtime: fs.statSync(file).mtimeMs }))
    .sort((left, right) => right.mtime - left.mtime)[0].file;
}

const vsixPath = locateVsix();

/** List the archive entries without unpacking, using PowerShell-free Node APIs. */
function listEntries(archive) {
  const buffer = fs.readFileSync(archive);
  const entries = [];
  // Walk the central directory, which is the authoritative entry list.
  const signature = Buffer.from([0x50, 0x4b, 0x01, 0x02]);
  let offset = buffer.indexOf(signature);
  while (offset !== -1) {
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const uncompressedSize = buffer.readUInt32LE(offset + 24);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const compressionMethod = buffer.readUInt16LE(offset + 10);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.toString('utf8', offset + 46, offset + 46 + nameLength);
    entries.push({ name, uncompressedSize, compressedSize, compressionMethod, localOffset });
    offset = buffer.indexOf(signature, offset + 46 + nameLength + extraLength + commentLength);
  }
  return entries;
}

const entries = listEntries(vsixPath);
const names = new Set(entries.map((entry) => entry.name));

function readEntry(name) {
  const entry = entries.find((candidate) => candidate.name === name);
  assert.ok(entry, `${name} is missing from the VSIX.`);
  const buffer = fs.readFileSync(vsixPath);
  assert.equal(buffer.readUInt32LE(entry.localOffset), 0x04034b50);
  const start = entry.localOffset + 30
    + buffer.readUInt16LE(entry.localOffset + 26)
    + buffer.readUInt16LE(entry.localOffset + 28);
  const compressed = buffer.subarray(start, start + entry.compressedSize);
  assert.ok([0, 8].includes(entry.compressionMethod), 'Unsupported ZIP compression method.');
  const content = entry.compressionMethod === 8 ? inflateRawSync(compressed) : compressed;
  assert.equal(content.length, entry.uncompressedSize);
  return content.toString('utf8');
}

function diagramCatalogue(html) {
  const context = vm.createContext({ window: {} });
  for (const name of ['diagram-keyboard', ...THUMBNAIL_MODULES.map(([module]) => module), 'diagram-modules']) {
    const script = html.match(new RegExp(`<script nonce="[^"]+" data-ledgerboard-module="${name}">([\\s\\S]*?)<\\/script>`))?.[1];
    assert.ok(script, `The ${name} diagram catalogue chunk must be bundled`);
    vm.runInContext(script, context, { timeout: 1000, contextCodeGeneration: { strings: false, wasm: false } });
  }
  context.window.LedgerBoardDiagram.registerBuiltInShapePacks();
  return context.window.LedgerBoardDiagram;
}

test('preserves the installed Marketplace identity across repository transfers', () => {
  const packaged = JSON.parse(readEntry('extension/package.json'));
  for (const candidate of [manifest, packaged]) {
    assert.equal(candidate.publisher, 'ricky-g');
    assert.equal(candidate.name, 'ledgerboard');
    assert.equal(candidate.version, manifest.version);
    assert.equal(candidate.repository.url, 'https://github.com/LedgerBoardApp/ledgerboard.git');
    assert.equal(candidate.homepage, 'https://github.com/LedgerBoardApp/ledgerboard#readme');
    assert.equal(candidate.bugs.url, 'https://github.com/LedgerBoardApp/ledgerboard/issues');
  }
  const identity = readEntry('extension.vsixmanifest').match(/<Identity\b[^>]*>/)?.[0];
  assert.ok(identity, 'The VSIX must declare its installation identity.');
  assert.match(identity, /\bPublisher="ricky-g"/);
  assert.match(identity, /\bId="ledgerboard"/);
  assert.ok(identity.includes(`Version="${manifest.version}"`));
});

test('produces a VSIX named for the current version', () => {
  assert.match(path.basename(vsixPath), /\.vsix$/);
  assert.ok(
    path.basename(vsixPath).includes(manifest.version),
    `Expected ${path.basename(vsixPath)} to contain version ${manifest.version}.`,
  );
});

test('ships the bundled extension entry point', () => {
  assert.ok(names.has('extension/dist/extension.js'), 'dist/extension.js is missing from the VSIX.');
  const bundle = entries.find((entry) => entry.name === 'extension/dist/extension.js');
  assert.ok(bundle.uncompressedSize > 1024, 'The bundled entry point looks empty.');
  assert.equal(manifest.main, './dist/extension.js');
});

test('ships every webview asset the panel loads', () => {
  assert.ok(names.has('extension/media/index.html'), 'media/index.html is missing from the VSIX.');
  const extraMedia = [...names].filter((name) => (
    name.startsWith('extension/media/') && name !== 'extension/media/index.html'
  ));
  assert.deepEqual(extraMedia, [], `The self-contained webview has unexpected companion files: ${extraMedia}`);
  assert.ok(!names.has('extension/manifest.webmanifest'));
  assert.ok(!names.has('extension/sw.js'));
  assert.ok(![...names].some((name) => name.startsWith('extension/.github/pages/')));
  assert.ok(names.has('extension/images/icon.png'));
  for (const name of ['board.png', 'diagram.png', 'ticket-diagram.png']) {
    assert.ok(!names.has(`extension/images/${name}`), `${name} is a public picture, not an installed asset.`);
  }
});

test('ships both font licences and their provenance with the embedded fonts', () => {
  for (const file of ['SchibstedGrotesk-OFL.txt', 'AtkinsonHyperlegibleMono-OFL.txt', 'README.md']) {
    assert.equal(readEntry(`extension/fonts/${file}`), fs.readFileSync(repositoryPath('fonts', file), 'utf8'));
  }
  const html = readEntry('extension/media/index.html');
  assert.match(html, /font-src data:;/);
  assert.match(html, /font-family: "Schibsted"/);
  assert.match(html, /font-family: "Atkinson Mono"/);
  assert.match(html, /SIL OPEN FONT LICENSE Version 1\.1/);
});

test('ships no retired Draw editor, note store, sample or review script', () => {
  const html = readEntry('extension/media/index.html');
  assert.doesNotMatch(html, /LedgerBoardDraw|data-ledgerboard-module="draw-sample"|id="drawView"/);
  assert.doesNotMatch(html, /Decision note|Try an example|Open LedgerBoard Draw/);
  const bundle = readEntry('extension/dist/extension.js');
  assert.doesNotMatch(bundle, /planNoteSave|DrawNoteStore|drawOpenTicket|ledgerboard-draw-note/);
  assert.ok(![...names].some((name) => /draw/i.test(name)), 'The VSIX must not package Draw files.');
  assert.equal(manifest.scripts['review:draw'], undefined);
});

test('packages the OneDrive diagram bridge and live Graph transport without runtime dependencies', () => {
  const html = readEntry('extension/media/index.html');
  assert.match(html, /id="diagramOneDriveVersions" hidden/);
  for (const module of ['diagram-onedrive-versions', 'diagram-onedrive-transport', 'diagram-onedrive-panel']) {
    assert.ok(html.includes(`data-ledgerboard-module="${module}"`));
  }
  const bundle = readEntry('extension/dist/extension.js');
  assert.ok(bundle.includes('diagramOneDriveStatus'));
  assert.match(bundle, /OneDrive did not start the upload|OneDrive returned an unexpected endpoint/);
  assert.match(html, /OneDrive did not start the upload|OneDrive returned an unexpected endpoint/);
  assert.ok(![...names].some((name) => name.includes('diagram-onedrive-transport')));
  assert.equal(manifest.contributes.configuration.properties['ledgerBoard.oneDriveClientId'].type, 'string');
});

test('packages the GitHub broker boundary without GitHub buttons or credentials', () => {
  const html = readEntry('extension/media/index.html');
  assert.doesNotMatch(html, /id="diagramGithubVersions"/);
  assert.doesNotMatch(html, /data-ledgerboard-module="diagram-github-panel"/);
  assert.match(html, /data-ledgerboard-module="diagram-github-auth"/);
  assert.match(html, /data-ledgerboard-module="project-github"/);
  const bundle = readEntry('extension/dist/extension.js');
  assert.ok(!bundle.includes('diagramGithubStatus'));
  const auth = html.split('data-ledgerboard-module="diagram-github-auth"')[1]?.split('</script>')[0] || '';
  assert.match(auth, /https:\/\/api\.ledgerboard\.app/);
  assert.match(auth, /const defaultBroker = `\$\{brokerOrigin\}\/github`/);
  const installation = html.split(/["']/).find((part) => part.endsWith('/installations/new'));
  assert.ok(installation, 'The VSIX must include the public GitHub App installation URL.');
  const installationUrl = new URL(installation);
  assert.equal(installationUrl.origin, 'https://github.com');
  assert.equal(installationUrl.pathname, '/apps/ledgerboard-diagrams/installations/new');
  assert.equal(installationUrl.search, '');
  assert.equal(installationUrl.hash, '');
  assert.equal(manifest.contributes.configuration.properties['ledgerBoard.githubBrokerUrl'].type, 'string');
  assert.doesNotMatch(bundle, /LEDGERBOARD_GITHUB_CLIENT_SECRET|synthetic-test-value/);
  assert.ok(![...names].some((name) => name.includes('diagram-github-broker')));
  assert.ok(!names.has('extension/wrangler.github.jsonc'));
});

test('ships the diagram editor inside the one webview file and contributes Open Diagrams', () => {
  const html = readEntry('extension/media/index.html');
  assert.match(html, /<script nonce="[^"]+" data-ledgerboard-module="diagram-modules">/);
  assert.match(html, /<script nonce="[^"]+" data-ledgerboard-module="diagram-editor">/);
  assert.match(html, /<script nonce="[^"]+" data-ledgerboard-module="diagram-gallery">/);
  const context = vm.createContext({ window: {} });
  for (const name of ['diagram-editor', 'diagram-gallery']) {
    const script = html.match(new RegExp(`<script nonce="[^"]+" data-ledgerboard-module="${name}">([\\s\\S]*?)<\\/script>`))?.[1];
    assert.ok(script, `The ${name} script must be bundled.`);
    vm.runInContext(script, context, { timeout: 1000, contextCodeGeneration: { strings: false, wasm: false } });
  }
  for (const name of ['LedgerBoardDiagramEditor', 'LedgerBoardDiagramGallery']) {
    const api = context.window[name];
    assert.ok(Object.isFrozen(api), `${name} must be frozen.`);
    assert.deepEqual(Object.keys(api), ['create']);
    assert.equal(typeof api.create, 'function');
  }
  assert.match(html, /id="diagramsView"/);
  assert.match(html, /script-src 'nonce-[^']+';">/);
  assert.match(html, /<script nonce="[^"]+" data-ledgerboard-module="diagram-tree-rules">/);
  assert.match(html, /root\.LedgerBoardDiagramTreeRules = /);
  assert.ok(![...names].some((name) => name.endsWith('.mjs')), 'Diagram modules must ship bundled, not as files.');
  const bundle = readEntry('extension/dist/extension.js');
  for (const message of [
    'diagramOpen', 'diagramSave', 'diagramSaveAs', 'diagramExport', 'diagramResult', 'showDiagrams',
    'diagramList', 'diagramRead', 'diagramCreate', 'diagramWatch', 'diagramChanged',
    'diagramTree', 'diagramNewFolder', 'diagramRename', 'diagramMove', 'diagramDelete', 'diagramTreeChanged',
  ]) {
    assert.ok(bundle.includes(`'${message}'`) || bundle.includes(`"${message}"`), `${message} is not handled by the host.`);
  }
  const command = manifest.contributes.commands.find((entry) => entry.command === 'ledgerBoard.openDiagrams');
  assert.equal(command?.title, 'Open Diagrams');
  const explorer = manifest.contributes.menus['explorer/context'].filter((entry) => entry.command === 'ledgerBoard.openDiagrams');
  assert.deepEqual(explorer.map(({ when }) => when).sort(), [
    'resourceFilename =~ /\\.ledger\\.json$/',
    'resourceFilename =~ /\\.ledgerdraw$/',
  ]);
});

test('ships shared keyboard detection before the deferred diagram editor', () => {
  const html = readEntry('extension/media/index.html');
  const keyboard = html.indexOf('data-ledgerboard-module="diagram-keyboard"');
  const editor = html.indexOf('data-ledgerboard-module="diagram-modules"');
  assert.ok(keyboard >= 0 && keyboard < editor, 'The keyboard helper must be available before Studio loads.');
  const { inspectorIsMac } = diagramCatalogue(html);
  assert.equal(inspectorIsMac({ platform: 'MacIntel' }), true);
  assert.equal(inspectorIsMac({ platform: 'Win32' }), false);
});

test('packages the VS Code model bridge only in the extension host, with no external runtime provider', () => {
  const html = readEntry('extension/media/index.html');
  assert.ok(html.includes('Propose with VS Code…'), 'The Share menu must offer the VS Code model proposal.');
  assert.doesNotMatch(html, /id="diagramModelProposal"/, 'The model action lives in the Share menu, not in fixed markup.');
  assert.doesNotMatch(html, /selectChatModels|LanguageModelChatMessage|sendRequest\(/);
  const host = readEntry('extension/dist/extension.js');
  for (const marker of ['diagramModelPropose', 'diagramModelCancel', 'selectChatModels', 'LanguageModelChatMessage.User']) {
    assert.ok(host.includes(marker), `${marker} must be shipped in the extension host`);
  }
  assert.deepEqual(JSON.parse(readEntry('extension/package.json')).dependencies ?? {}, {});
});

test('ships Google Drive diagram controls and the per-file broker without a runtime dependency', () => {
  const html = readEntry('extension/media/index.html');
  const extension = readEntry('extension/dist/extension.js');
  assert.match(html, /id="diagramDriveVersions"/);
  assert.match(html, /diagram-drive-panel/);
  assert.match(html, /ledgerboard-diagram-version-v1/);
  assert.match(extension, /ledgerboard-diagram-version-v1|https:\/\/www\.googleapis\.com\/auth\/drive\.file/);
  assert.equal(manifest.contributes.configuration.properties['ledgerBoard.googleDriveBrokerUrl'].default, 'https://api.ledgerboard.app/google-drive');
});

test('every shipped diagram symbol has original geometry and a matching provenance record', () => {
  const html = readEntry('extension/media/index.html');
  const { diagramSymbols, sceneSvg } = diagramCatalogue(html);
  const documented = fs.readFileSync(repositoryPath('docs', 'diagrams', 'README.md'), 'utf8');
  const provenance = [...documented.matchAll(/^\| `([a-z]+)` \| (Process|Systems|Wireframe) \| Original LedgerBoard geometry \| MIT \|$/gm)];
  assert.deepEqual(Object.keys(diagramSymbols).sort(), provenance.map(([, id]) => id).sort());
  assert.ok(provenance.length >= 6, 'The initial packs must ship with the editor');
  const glyphs = new Set();
  const diagram = checkoutDiagram();
  for (const [index, [id, symbol]] of Object.entries(diagramSymbols).entries()) {
    diagram.pages.p1.objects[id] = { kind: symbol.kind, box: [index * 150, 100, 140, 60], extensions: { 'app.ledgerboard.symbol': id } };
    diagram.pages.p1.order.push(id);
  }
  const svg = sceneSvg(diagram, 'p1');
  for (const [, id, pack] of provenance) {
    const symbol = diagramSymbols[id];
    assert.equal(symbol.pack, pack);
    assert.equal(symbol.origin, 'Original LedgerBoard geometry');
    assert.equal(symbol.license, 'MIT');
    assert.match(symbol.path, /^M[0-9MLHVZmlhvz .-]+$/);
    assert.ok(!glyphs.has(symbol.path), `${id} must have its own geometry`);
    glyphs.add(symbol.path);
    assert.ok(svg.includes(`d="${symbol.path}"`), `${id} must actually render in the shipped editor`);
  }
});

test('ships Azure boundaries and AWS groups without bundling vendor artwork', () => {
  const html = readEntry('extension/media/index.html');
  const { builtInShapePacks, listPacks, validatePack } = diagramCatalogue(html);
  const pack = listPacks().find(entry => entry.id === 'azure-groups');
  assert.ok(pack, 'Azure boundaries must ship without an icon download');
  assert.equal(validatePack(builtInShapePacks.find(entry => entry.id === 'azure-groups')).ok, true);
  assert.deepEqual(Array.from(pack.shapes, shape => shape.id), ['subscription', 'resource-group', 'virtual-network', 'subnet', 'region', 'availability-zone']);
  assert.ok(pack.shapes.every(shape => shape.container && shape.geometry.every(path => !path.icon)));
  const aws = listPacks().find(entry => entry.id === 'aws-groups');
  assert.ok(aws, 'AWS groups must ship without an icon download');
  assert.equal(validatePack(builtInShapePacks.find(entry => entry.id === 'aws-groups')).ok, true);
  assert.deepEqual(Array.from(aws.shapes, shape => shape.id), ['aws-cloud', 'region', 'availability-zone', 'vpc', 'public-subnet', 'private-subnet', 'security-group', 'auto-scaling-group']);
  assert.ok(aws.shapes.every(shape => shape.container && shape.geometry.every(path => !path.icon)));
  const svgFiles = [...names].filter(name => /\.svg$/i.test(name));
  const services = JSON.parse(readEntry('extension/images/service-icons/services.ledgerpack.json'));
  const expected = ['extension/images/icon.svg', ...services.shapes.map(shape => `extension/images/service-icons/${shape.id}.svg`)];
  assert.deepEqual(svgFiles.sort(), expected.sort(), 'Only the original logo and Services SVGs ship with the extension');
  assert.doesNotMatch(html, /Azure_Public_Service_Icons|arch-center\.azureedge\.net|Icon-package_07312026/);
});

test('ships original cloud boundaries for Azure, AWS and Google Cloud', () => {
  const html = readEntry('extension/media/index.html');
  const { builtInShapePacks, listPacks, validatePack } = diagramCatalogue(html);
  const pack = listPacks().find(entry => entry.id === 'cloud-boundaries');
  assert.ok(pack, 'Cloud boundaries must ship without an icon download');
  assert.equal(pack.origin, 'Original LedgerBoard geometry');
  assert.equal(pack.license, 'MIT');
  assert.equal(validatePack(builtInShapePacks.find(entry => entry.id === 'cloud-boundaries')).ok, true);
  assert.deepEqual(Array.from(pack.categories, category => category.id), ['azure', 'aws', 'google']);
  assert.deepEqual(Array.from(pack.shapes, shape => shape.id), ['azure-resource-group', 'azure-virtual-network', 'azure-subnet',
    'aws-cloud', 'aws-vpc', 'aws-public-subnet', 'aws-private-subnet', 'google-project', 'google-region', 'google-vpc', 'google-subnet']);
  assert.ok(pack.shapes.every(shape => shape.container && shape.geometry.every(path => !path.icon)
    && shape.geometry[0].fill === 'fill' && shape.geometry[0].stroke === 'none' && shape.geometry.at(-1).fill === 'none'));
});

test('ships the original Services pack and every original SVG', () => {
  const pack = JSON.parse(readEntry('extension/images/service-icons/services.ledgerpack.json'));
  assert.equal(pack.id, 'services');
  assert.equal(pack.origin, 'Original LedgerBoard artwork');
  assert.equal(pack.license, 'MIT');
  assert.equal(pack.shapes.length, 20);
  for (const shape of pack.shapes) {
    const svg = readEntry(`extension/images/service-icons/${shape.id}.svg`);
    assert.match(svg, /<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
    assert.doesNotMatch(svg, /<image|<script|href=/);
  }
});

test('ships a resolvable collaboration link in the installed board standard', () => {
  const standard = readEntry('extension/BOARD-STANDARDS.md');
  assert.match(
    standard,
    /\[Git-backed collaboration workflow\]\(https:\/\/github\.com\/LedgerBoardApp\/ledgerboard\/blob\/main\/docs\/git-collaboration\.md\)/,
    'The installed board standard must link to the collaboration guide in the repository.',
  );
});

test('ships the marketplace metadata files', () => {
  // `vsce` lowercases the readme and changelog when it packages them.
  const lowercased = new Set([...names].map((name) => name.toLowerCase()));
  for (const file of ['package.json', 'readme.md', 'changelog.md', 'license.txt']) {
    assert.ok(lowercased.has(`extension/${file}`), `${file} is missing from the VSIX.`);
  }
  assert.ok(names.has('extension.vsixmanifest'));
});

test('excludes source, tests, tooling, and CI configuration', () => {
  const leaked = [...names].filter((name) => (
    name.startsWith('extension/src/')
    || name.startsWith('extension/test/')
    || name.startsWith('extension/scripts/')
    || name.startsWith('extension/docs/')
    || name.startsWith('extension/.github/')
    || name === 'extension/.gitleaksignore'
    || name.startsWith('extension/node_modules/')
    || name.endsWith('.ts')
    || name.endsWith('.map')
    || name.endsWith('.vsix')
  ));
  assert.deepEqual(leaked, [], `The VSIX leaks files that belong in the repository only: ${leaked}`);
});

test('excludes the test artifacts produced by the other layers', () => {
  const artifacts = [...names].filter((name) => (
    name.includes('/coverage/')
    || name.includes('/playwright-report/')
    || name.includes('/test-results/')
    || name.includes('/.vscode-ui-test/')
    || name.includes('playwright.config')
  ));
  assert.deepEqual(artifacts, [], `The VSIX contains test artifacts: ${artifacts}`);
});

test('excludes release checksum sidecars', () => {
  const vscodeIgnore = fs.readFileSync(repositoryPath('.vscodeignore'), 'utf8')
    .replace(/\r\n/g, '\n');
  assert.match(
    vscodeIgnore,
    /^\*\.vsix\.sha256$/m,
    'Checksum sidecars must stay out of VSIX packages.',
  );
  assert.ok(
    [...names].every((name) => !name.endsWith('.vsix.sha256')),
    'The VSIX contains a release checksum sidecar.',
  );
});

test('stays within a reasonable size budget', () => {
  const bytes = fs.statSync(vsixPath).size;
  assert.ok(bytes > 20_000, `The VSIX is suspiciously small at ${bytes} bytes.`);
  assert.ok(bytes < 5_000_000, `The VSIX grew to ${bytes} bytes, over the 5 MB budget.`);
});

test('declares every contributed command in activation-safe form', () => {
  const commands = manifest.contributes.commands.map((command) => command.command);
  assert.ok(commands.length > 0, 'The extension contributes no commands.');
  for (const command of commands) {
    assert.match(command, /^ledgerBoard\./, `${command} is outside the ledgerBoard namespace.`);
  }
  const menuCommands = (manifest.contributes.menus?.commandPalette ?? [])
    .map((item) => item.command);
  for (const command of menuCommands) {
    assert.ok(commands.includes(command), `${command} appears in a menu but is not contributed.`);
  }
});

test('uses ticket terminology without changing the automation command identifier', () => {
  const command = manifest.contributes.commands.find((entry) => entry.command === 'ledgerBoard.addOutcome');
  assert.ok(command, 'The ticket command is missing from the manifest.');
  assert.equal(command.title, 'Add Ticket');
});

test('ships the repair and backup-recovery commands', () => {
  const commands = manifest.contributes.commands;
  assert.equal(
    commands.find((entry) => entry.command === 'ledgerBoard.repairBoard')?.title,
    'Repair Board Bundle',
  );
  assert.equal(
    commands.find((entry) => entry.command === 'ledgerBoard.restoreRepairBackup')?.title,
    'Restore Latest Board Repair Backup',
  );
});

test('declares the engine range the CI matrix validates', () => {
  assert.ok(manifest.engines.vscode, 'The manifest must declare a VS Code engine range.');
  assert.match(manifest.engines.vscode, /^\^1\.\d+\.\d+$/);
});

test('installs into a clean extensions directory', (t) => {
  const cli = process.env.VSCODE_CLI_PATH;
  if (!cli || !fs.existsSync(cli)) {
    t.skip('Set VSCODE_CLI_PATH to run the install smoke check.');
    return;
  }
  const extensionsDir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'ledgerboard-vsix-'));
  try {
    const output = execFileSync(
      cli,
      ['--install-extension', vsixPath, '--extensions-dir', extensionsDir, '--force'],
      { encoding: 'utf8' },
    );
    assert.match(output, /successfully installed/i);
    assert.ok(fs.readdirSync(extensionsDir).length > 0);
  } finally {
    fs.rmSync(extensionsDir, { force: true, recursive: true });
  }
});
