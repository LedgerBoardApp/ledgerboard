'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const model = require('../../src/webview/board-model.js');
const { column, externalTicket, installedIdentity } = require('../fixtures/vscode-ui-fixture.js');

const runner = import('../../scripts/run-vscode-ui.mjs');
const id = 'ricky-g.ledgerboard';
const version = '1.2.0';

function temporary(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ledgerboard-ui-tooling-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function project(directory) {
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({ name: 'ledgerboard', version }));
  return directory;
}

function install(directory, options = {}) {
  const extensions = path.join(directory, 'extensions');
  const target = options.target ?? path.join(extensions, `${id}-${version}`);
  fs.mkdirSync(path.join(target, 'dist'), { recursive: true });
  fs.mkdirSync(path.join(target, 'media'), { recursive: true });
  fs.writeFileSync(path.join(target, 'dist', 'extension.js'), '');
  fs.writeFileSync(path.join(target, 'media', 'index.html'), '');
  fs.writeFileSync(path.join(target, 'package.json'), JSON.stringify({
    publisher: 'ricky-g',
    name: 'ledgerboard',
    version: options.manifestVersion ?? version,
    main: options.main ?? './dist/extension.js',
  }));
  const entry = { identifier: { id }, version: options.version ?? version };
  if (options.location) {
    entry.location = options.location;
  } else {
    entry.relativeLocation = path.relative(extensions, target);
  }
  fs.writeFileSync(path.join(extensions, 'extensions.json'), JSON.stringify(options.entries ?? [entry]));
  return { extensions, target };
}

test('the UI runner uses a single current VSIX and the same isolated editor paths across steps', async (t) => {
  const directory = temporary(t);
  const root = project(path.join(directory, 'checkout'));
  const storage = path.join(directory, 'storage');
  const vsix = path.join(root, 'ledgerboard-1.2.0.vsix');
  fs.writeFileSync(vsix, '');
  const { uiEnvironment, assertVsix, exTesterArguments } = await runner;
  const environment = uiEnvironment({ CODE_VERSION: 'stable', TEST_RESOURCES: storage }, root, directory);
  assert.equal(environment.CODE_VERSION, 'latest');
  assert.equal(environment.TEST_RESOURCES, storage);
  assert.equal(environment.EXTENSIONS_FOLDER, path.join(storage, 'extensions'));
  assert.equal(assertVsix(environment.LEDGERBOARD_UI_VSIX), vsix);
  const explicit = path.join(directory, 'artifacts', 'exact.vsix');
  fs.mkdirSync(path.dirname(explicit), { recursive: true });
  fs.writeFileSync(explicit, '');
  environment.LEDGERBOARD_UI_VSIX = explicit;
  environment.LEDGERBOARD_UI_WORKSPACE = path.join(storage, 'workspace');
  const get = exTesterArguments('get-vscode', environment);
  const driver = exTesterArguments('get-chromedriver', environment);
  const installVsix = exTesterArguments('install-vsix', environment);
  const run = exTesterArguments('run-tests', environment);
  for (const step of [get, driver, installVsix, run]) {
    assert.equal(step[step.indexOf('--storage') + 1], storage);
  }
  for (const step of [get, driver, run]) {
    assert.equal(step[step.indexOf('--code_version') + 1], 'latest');
  }
  for (const step of [installVsix, run]) {
    assert.equal(step[step.indexOf('--extensions_dir') + 1], environment.EXTENSIONS_FOLDER);
  }
  assert.deepEqual(installVsix.slice(1, 3), ['-f', explicit]);
  assert.equal(run[1], 'out/ui-test/board.spec.js');
  assert.equal(run[run.indexOf('--open_resource') + 1], environment.LEDGERBOARD_UI_WORKSPACE);
  assert.ok(!run.includes('--hidden_window'));
  assert.ok(!run.some((argument) => argument.includes('setup-and-run')));
  assert.throws(() => uiEnvironment({ EXTENSION_DEV_PATH: root }, root), /must load the installed VSIX, not source/);
});

test('the UI runner fails loudly for a missing or ambiguous artifact instead of repackaging', async (t) => {
  const directory = temporary(t);
  const root = project(path.join(directory, 'checkout'));
  const { uiEnvironment, assertVsix } = await runner;
  const missing = uiEnvironment({}, root, directory).LEDGERBOARD_UI_VSIX;
  assert.throws(() => assertVsix(missing), /Run npm run test:packaging first/);
  assert.throws(() => assertVsix(path.join(directory, '*.vsix')), /one literal VSIX path/);
  assert.throws(() => assertVsix(path.join(directory, '[one].vsix')), /one literal VSIX path/);
  const artifact = path.join(directory, 'artifact.vsix');
  fs.writeFileSync(artifact, '');
  assert.equal(uiEnvironment({ LEDGERBOARD_UI_VSIX: artifact }, root).LEDGERBOARD_UI_VSIX, artifact);
});

test('UI workspaces are empty and disposable, and an explicit nonempty workspace is never overwritten', async (t) => {
  const directory = temporary(t);
  const { prepareWorkspace } = await runner;
  const first = prepareWorkspace(directory);
  const second = prepareWorkspace(directory);
  assert.notEqual(first.directory, second.directory);
  assert.equal(first.temporary, true);
  assert.deepEqual(fs.readdirSync(first.directory), []);
  const explicit = path.join(directory, 'explicit');
  assert.deepEqual(prepareWorkspace(directory, explicit), { directory: explicit, temporary: false });
  fs.writeFileSync(path.join(explicit, 'keep'), '');
  assert.throws(() => prepareWorkspace(directory, explicit), /must be empty and disposable/);
  assert.equal(fs.readFileSync(path.join(explicit, 'keep'), 'utf8'), '');
});

test('the installed identity must match the packaged version and live outside the checkout', (t) => {
  const directory = temporary(t);
  const checkout = project(path.join(directory, 'checkout'));
  const { extensions, target } = install(directory);
  assert.equal(installedIdentity(extensions, id, version, checkout), target);
  assert.throws(() => installedIdentity(extensions, id, '9.0.0', checkout), /exactly one installed/);
  assert.throws(() => installedIdentity(extensions, id, version, directory), /not the checkout/);
  assert.throws(() => installedIdentity(path.join(directory, 'missing'), id, version, checkout), /registry was not found/);
});

test('a duplicate, wrong manifest or missing packaged asset cannot masquerade as the installed extension', (t) => {
  const directory = temporary(t);
  const checkout = project(path.join(directory, 'checkout'));
  let { extensions } = install(directory, { entries: [
    { identifier: { id }, version, relativeLocation: `${id}-${version}` },
    { identifier: { id }, version, relativeLocation: `${id}-${version}` },
  ] });
  assert.throws(() => installedIdentity(extensions, id, version, checkout), /exactly one installed/);
  ({ extensions } = install(directory, { manifestVersion: '9.0.0' }));
  assert.throws(() => installedIdentity(extensions, id, version, checkout), /manifest does not match/);
  ({ extensions } = install(directory, { main: './src/extension.ts' }));
  assert.throws(() => installedIdentity(extensions, id, version, checkout), /missing its packaged host or webview/);
});

test('the external UI fixture preserves all columns and fails when its Inbox anchor is missing', () => {
  const source = model.createDraftBundle().boardSource;
  const changed = externalTicket(source, 'Watcher ticket');
  assert.match(column(changed, 'inbox'), /AO-002 — Watcher ticket · P2 · area:meta/);
  assert.doesNotMatch(column(changed, 'inbox'), /<!-- empty -->/);
  assert.equal(column(changed, 'doing'), column(source, 'doing'));
  assert.throws(() => externalTicket(source.replace('<!-- empty -->', 'occupied'), 'Watcher ticket'), /empty Inbox anchor/);
  assert.throws(() => column(source.replace('ledgerboard-column:inbox', 'ledgerboard-column:other'), 'inbox'), /missing column inbox/);
});
