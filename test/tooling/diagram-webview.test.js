'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');

const { repositoryPath } = require('../helpers/repository.js');
const { checkoutDiagram } = require('../fixtures/diagram-fixtures.js');
const { DIAGRAM_MODULES, THUMBNAIL_MODULES, bundleModules, buildWebviewHtml } = require('../../scripts/build-webview.js');
const { buildPagesHtml, validatePagesHtml } = require('../../scripts/pages-site.js');

const VS_CODE_POLICY = "default-src 'none'; base-uri 'none'; connect-src https://graph.microsoft.com https://login.microsoftonline.com https://*.1drv.com https://*.sharepoint.com https://my.microsoftpersonalcontent.com https://www.googleapis.com https://api.ledgerboard.app; form-action 'none'; font-src data:; img-src data:; object-src 'none'; style-src 'nonce-bGVkZ2VyYm9hcmQ'; script-src 'nonce-bGVkZ2VyYm9hcmQ';";

function policyOf(html) {
  return html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)"/)?.[1];
}

function moduleScript(html, name) {
  const match = html.match(new RegExp(`<script nonce="[^"]+" data-ledgerboard-module="${name}">\\n([\\s\\S]*?)\\n    </script>`));
  assert.ok(match, `${name} script is present`);
  return match[1];
}

test('the shared build bundles the diagram ES modules into one script that matches the modules', async () => {
  const window = {};
  vm.runInThisContext(`(function (window) {
${bundleModules(DIAGRAM_MODULES, 'LedgerBoardDiagram')}
})`)(window);
  const bundled = window.LedgerBoardDiagram;
  const [documentModule, codec, editor, diff, transaction, render, edits, layout, tidy, find, minimap, model] = await Promise.all([
    import('../../src/webview/diagram-document.mjs'),
    import('../../src/webview/diagram-codec.mjs'),
    import('../../src/webview/diagram-editor-model.mjs'),
    import('../../src/webview/diagram-diff.mjs'),
    import('../../src/webview/diagram-transaction.mjs'),
    import('../../src/webview/diagram-render.mjs'),
    import('../../src/webview/diagram-edits.mjs'),
    import('../../src/webview/diagram-layout.mjs'),
    import('../../src/webview/diagram-tidy.mjs'),
    import('../../src/webview/diagram-find.mjs'),
    import('../../src/webview/diagram-minimap.mjs'),
    import('../../src/webview/diagram-model-proposal.mjs'),
  ]);
  for (const module of [documentModule, codec, editor, diff, transaction, render, edits, layout, tidy, find, minimap, model]) {
    for (const name of Object.keys(module)) assert.equal(typeof bundled[name], typeof module[name], name);
  }
  assert.equal(Object.isFrozen(bundled), true);
  assert.equal(bundled.limits.text, documentModule.limits.text, 'editors read the text limit from the namespace');
  assert.equal(typeof bundled.findFreeSpot, 'function');
  assert.ok(DIAGRAM_MODULES.indexOf('diagram-layout.mjs') > DIAGRAM_MODULES.indexOf('diagram-routing.mjs'));
  assert.ok(DIAGRAM_MODULES.indexOf('diagram-layout.mjs') < DIAGRAM_MODULES.indexOf('diagram-edits.mjs'));
  assert.ok(DIAGRAM_MODULES.indexOf('diagram-tidy.mjs') > DIAGRAM_MODULES.indexOf('diagram-routing.mjs'));
  assert.ok(DIAGRAM_MODULES.indexOf('diagram-tidy.mjs') < DIAGRAM_MODULES.indexOf('diagram-edits.mjs'));
  assert.ok(DIAGRAM_MODULES.indexOf('diagram-model-proposal.mjs') > DIAGRAM_MODULES.indexOf('diagram-edits.mjs'));
  const local = checkoutDiagram();
  const diagram = checkoutDiagram();
  assert.equal(bundled.writeDiagram(diagram), codec.writeDiagram(local));
  assert.equal(bundled.sceneSvg(diagram, 'p1'), render.sceneSvg(local, 'p1'));
  const moved = bundled.applyTransaction(diagram, bundled.moveEdit(diagram, 'p1', ['a'], 5, 0).operations).document;
  const expected = transaction.applyTransaction(local, edits.moveEdit(local, 'p1', ['a'], 5, 0).operations).document;
  assert.equal(bundled.writeDiagram(moved), codec.writeDiagram(expected));
  assert.equal(JSON.stringify(bundled.diffDiagrams(diagram, moved)), JSON.stringify(diff.diffDiagrams(local, expected)));
  assert.deepEqual(bundled.layoutEdit(diagram, 'p1', []), edits.layoutEdit(local, 'p1', []));
  assert.deepEqual(bundled.tidyEdit(diagram, 'p1', []), edits.tidyEdit(local, 'p1', []));
  assert.deepEqual(bundled.cleanConnectorsEdit(diagram, 'p1', []), edits.cleanConnectorsEdit(local, 'p1', []));
  assert.deepEqual(bundled.buildModelLayoutPayload(diagram, 'p1', [], ''), model.buildModelLayoutPayload(local, 'p1', [], ''));
});

test('the bundle refuses out-of-order imports and duplicate export names', () => {
  assert.throws(() => bundleModules(['diagram-transaction.mjs'], 'X'), /imports diagram-document\.mjs, which is not bundled before it/);
  assert.throws(() => bundleModules(['diagram-document.mjs', 'diagram-document.mjs'], 'X'), /both export/);
});

test('picture loading follows the generated bundle order including the starting point dependency', () => {
  const loader = fs.readFileSync(repositoryPath('src', 'webview', 'diagram-loader.js'), 'utf8');
  const order = THUMBNAIL_MODULES.filter(([name]) => !['diagram-thumbnails-iconstore', 'diagram-thumbnails-iconsets'].includes(name))
    .map(([name]) => name.replace('diagram-thumbnails-', ''));
  const lists = [...loader.matchAll(/for \(const name of (\["model"[^\]]+\])\)/g)]
    .map((match) => JSON.parse(match[1]));
  assert.equal(lists.length, 2);
  assert.deepEqual(lists, [order, order]);
  assert.ok(order.indexOf('geometry') < order.indexOf('catalog'));
  assert.match(loader, /function loadIconStore\(\)[\s\S]*?activate\(thumbnailScript\("diagram-thumbnails-iconstore"\)\)/);
  assert.match(loader, /function loadIconSets\(\)[\s\S]*?loadIconStore\(\);[\s\S]*?activate\(thumbnailScript\("diagram-thumbnails-iconsets"\)\)/);
});

test('the shipped webview loads the diagram modules before the editor and the app, under the unchanged policy', () => {
  const html = buildWebviewHtml();
  assert.equal(policyOf(html), VS_CODE_POLICY);
  const modules = html.indexOf('data-ledgerboard-module="diagram-modules"');
  const editor = html.search(/\.LedgerBoardDiagramEditor\s*=/);
  const app = html.indexOf('function hasUnsavedLocalWork');
  assert.ok(modules > 0 && editor > modules && app > editor);
  assert.match(html, /id="diagramsView"[^>]*hidden/);
  assert.match(html, /class="view-tab" type="button" data-view="diagrams"/);
  const bundle = moduleScript(html, 'diagram-modules');
  assert.doesNotMatch(bundle, /^\s*(?:import|export)\b/m);
  const editorSource = fs.readFileSync(repositoryPath('src', 'webview', 'diagram-editor.js'), 'utf8');
  for (const source of [bundle, editorSource]) {
    assert.doesNotMatch(source, /\b(?:fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon|importScripts)\s*\(/);
    assert.doesNotMatch(source, /\.(?:innerHTML|outerHTML)\s*=|insertAdjacentHTML|document\.write|\beval\s*\(|new Function\b/);
    assert.doesNotMatch(source, /https?:\/\/(?!www\.w3\.org\/(?:2000\/svg|1999\/xlink))/);
  }
});

test('the deferred Studio bundle stays compact without changing its shared exports', () => {
  const html = buildWebviewHtml();
  const thumbnails = THUMBNAIL_MODULES.flatMap(([, files]) => files);
  const files = DIAGRAM_MODULES.filter((file) => !thumbnails.includes(file) && file !== 'diagram-keyboard.mjs');
  const raw = bundleModules(files, 'LedgerBoardDiagram', [...thumbnails, 'diagram-keyboard.mjs']);
  const bundled = moduleScript(html, 'diagram-modules');
  assert.ok(Buffer.byteLength(bundled) < Buffer.byteLength(raw) * 0.75, 'Deferred Studio whitespace must not grow the offline file.');
  const window = {};
  for (const name of ['diagram-keyboard', ...THUMBNAIL_MODULES.map(([name]) => name), 'diagram-modules']) {
    vm.runInThisContext(`(function (window) {\n${moduleScript(html, name)}\n})`)(window);
  }
  assert.equal(window.LedgerBoardDiagram.inspectorIsMac({ platform: 'MacIntel' }), true);
  assert.equal(window.LedgerBoardDiagram.inspectorIsMac({ platform: 'Win32' }), false);
  assert.equal(Object.isFrozen(window.LedgerBoardDiagram), true);
});

test('optional Studio scripts and styles remain inert in the offline shell until their nonce-bearing loader runs', () => {
  const html = buildWebviewHtml();
  const scripts = html.match(/<template id="ledgerboardDiagramScripts">([\s\S]*?)<\/template>/)?.[1];
  const styles = html.match(/<template id="ledgerboardDiagramStyles">([\s\S]*?)<\/template>/)?.[1];
  assert.ok(scripts);
  assert.ok(styles);
  for (const name of ['diagram-tree-rules', 'diagram-modules', 'studio-dom', 'studio-canvas', 'diagram-editor', 'studio-home', 'diagram-gallery', 'diagram-drive-auth', 'diagram-drive-panel', 'diagram-onedrive-panel', 'diagram-github-auth']) {
    assert.match(scripts, new RegExp(`<script nonce="[^"]+" data-ledgerboard-module="${name}">`));
  }
  assert.doesNotMatch(scripts, /data-ledgerboard-module="diagram-github-panel"/);
  assert.ok(scripts.indexOf('data-ledgerboard-module="diagram-modules"') < scripts.indexOf('data-ledgerboard-module="diagram-editor"'));
  assert.ok(scripts.indexOf('data-ledgerboard-module="diagram-editor"') < scripts.indexOf('data-ledgerboard-module="diagram-gallery"'));
  assert.equal([...styles.matchAll(/<style nonce="[^"]+">/g)].length, 3);
  const loader = fs.readFileSync(repositoryPath('src', 'webview', 'diagram-loader.js'), 'utf8');
  assert.match(loader, /document\.currentScript\?\.nonce/);
  assert.match(loader, /script\.nonce = nonce/);
  assert.match(loader, /style\.nonce = nonce/);
  assert.match(loader, /loadTreeRules/);
  assert.doesNotMatch(loader, /\beval\s*\(|new Function\b|\bfetch\s*\(/);
  assert.ok(html.indexOf('function defineDiagramAssets') < html.indexOf('function startKanbanApp'));
});

test('the template gallery is bundled after the shared UI and Home, before the Studio shell', () => {
  const html = buildWebviewHtml();
  const gallery = moduleScript(html, 'studio-templates');
  assert.doesNotThrow(() => new vm.Script(gallery), 'the gallery is valid classic-script JavaScript');
  assert.ok(html.indexOf('data-ledgerboard-module="studio-ui"') < html.indexOf('data-ledgerboard-module="studio-templates"'));
  assert.ok(html.indexOf('data-ledgerboard-module="studio-home"') < html.indexOf('data-ledgerboard-module="studio-templates"'));
  assert.ok(html.indexOf('data-ledgerboard-module="studio-templates"') < html.indexOf('function defineDiagramGallery'));
  assert.match(gallery, /diagramStartingPoints/);
  assert.match(gallery, /describeThumbnail/);
  assert.doesNotMatch(gallery, /\b(?:fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon)\s*\(/);
  assert.doesNotMatch(gallery, /\.(?:innerHTML|outerHTML)\s*=|insertAdjacentHTML|\beval\s*\(/);
});

test('model provider calls are absent from both HTML builds and the standalone host', () => {
  const providerCalls = /\b(?:selectChatModels|LanguageModelChatMessage|sendRequest)\b/;
  assert.match(fs.readFileSync(repositoryPath('src', 'diagramModel.ts'), 'utf8'), providerCalls);
  for (const html of [buildWebviewHtml(), buildPagesHtml()]) {
    assert.doesNotMatch(html, providerCalls);
  }
  const topbar = fs.readFileSync(repositoryPath('src', 'webview', 'studio-topbar.js'), 'utf8');
  assert.match(topbar, /!ctx\.standalone && available\("model", "proposeWithModel"\)/);
  assert.match(topbar, /!ctx\.standalone && available\("tidy", "tidyWithCopilot"\)/);
  const standalone = fs.readFileSync(repositoryPath('src', 'webview', 'standalone.js'), 'utf8');
  assert.doesNotMatch(standalone, /diagramModelPropose|diagramModelCancel/);
});

test('the Pages app ships whole-project OneDrive and GitHub without separate diagram versions', () => {
  const html = buildPagesHtml();
  assert.deepEqual(validatePagesHtml(html), []);
  const policy = policyOf(html);
  assert.equal(policy, "default-src 'none'; base-uri 'none'; connect-src https://graph.microsoft.com https://login.microsoftonline.com https://*.1drv.com https://*.sharepoint.com https://my.microsoftpersonalcontent.com https://www.googleapis.com https://api.ledgerboard.app; form-action 'none'; font-src data:; img-src data:; manifest-src 'self'; worker-src 'self'; object-src 'none'; style-src 'nonce-bGVkZ2VyYm9hcmQ'; script-src 'nonce-bGVkZ2VyYm9hcmQ';");
  assert.match(html, /data-ledgerboard-module="diagram-modules"/);
  assert.match(html, /id="diagramsView"/);
  assert.match(html, /data-board-cloud="false"/);
  assert.doesNotMatch(html, /id="diagramDriveVersions"/);
  assert.doesNotMatch(html, /data-ledgerboard-module="diagram-drive-auth"/);
  assert.doesNotMatch(html, /data-ledgerboard-module="diagram-drive-panel"/);
  assert.doesNotMatch(html, /id="diagramOneDriveVersions"/);
  assert.doesNotMatch(html, /data-ledgerboard-module="diagram-onedrive-panel"/);
  assert.match(html, /data-ledgerboard-module="project-onedrive"/);
  assert.match(html, /data-ledgerboard-module="project-github"/);
  assert.match(html, /data-ledgerboard-module="diagram-github-auth"/);
  assert.doesNotMatch(html, /id="diagramGithubVersions"/);
  assert.doesNotMatch(html, /id="boardCloudDialog"/);
  assert.doesNotMatch(html, /data-ledgerboard-module="google-drive-storage"/);
});

test('both diagram hosts expose the same local pack protocol and only built-ins are bundled', () => {
  assert.ok(DIAGRAM_MODULES.includes('diagram-pack-store.mjs'));
  const board = fs.readFileSync(repositoryPath('src', 'boardPanel.ts'), 'utf8');
  const store = fs.readFileSync(repositoryPath('src', 'diagramFiles.ts'), 'utf8');
  const standalone = fs.readFileSync(repositoryPath('src', 'webview', 'standalone.js'), 'utf8');
  const protocol = fs.readFileSync(repositoryPath('docs', 'diagrams', 'host-protocol.md'), 'utf8');
  const guide = fs.readFileSync(repositoryPath('docs', 'diagrams', 'README.md'), 'utf8');
  const packs = fs.readFileSync(repositoryPath('docs', 'diagrams', 'packs.md'), 'utf8');
  for (const name of ['diagramPackList', 'diagramPackRead', 'diagramPackWrite', 'diagramPackDelete', 'diagramPackOpen']) {
    assert.match(board, new RegExp(name), `VS Code routes ${name}`);
    assert.match(standalone, new RegExp(name), `The web host routes ${name}`);
    assert.match(protocol, new RegExp(name), `The protocol documents ${name}`);
    assert.match(guide, new RegExp(name), `The message table documents ${name}`);
  }
  assert.match(store, /watcher\.onDidChange\(contentChanged\)/);
  assert.match(store, /isPackFolderName\(segments\.at\(-2\)\)/);
  assert.match(standalone, /folder-changed|packFolder/);
  assert.match(packs, /## Installing a pack/);
  assert.match(guide, /### Install and manage shape packs/);
  assert.match(protocol, /2,?048 files and 64 MiB/);
  assert.equal(Object.keys(require('../../package.json').dependencies ?? {}).length, 0);
  const window = {};
  vm.runInThisContext(`(function (window) {
${bundleModules(DIAGRAM_MODULES, 'LedgerBoardDiagram')}
})`)(window);
  assert.deepEqual(window.LedgerBoardDiagram.listPacks().map(pack => pack.id), ['basic', 'flowchart', 'symbols', 'annotation', 'azure-groups', 'aws-groups', 'cloud-boundaries', 'services']);
});
