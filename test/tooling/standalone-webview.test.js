'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const net = require('node:net');
const test = require('node:test');
const vm = require('node:vm');
const { transformSync } = require('esbuild');

const { repositoryPath } = require('../helpers/repository.js');
const { buildWebviewHtml, scriptWrapper } = require('../../scripts/build-webview.js');

test('the hosted harness closes an incomplete request without waiting for the browser', { timeout: 5000 }, async () => {
  const { startHarness } = await import('../webview/harness/server.mjs');
  const hosted = await startHarness(0, { pagesRoot: true });
  const socket = net.connect(new URL(hosted.url).port, '127.0.0.1');
  try {
    await once(socket, 'connect');
    const response = once(socket, 'data');
    socket.write('GET / HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\nGET / HTTP/1.1\r\nHost: 127.0.0.1\r\n');
    const [chunk] = await response;
    assert.match(chunk.toString(), /^HTTP\/1\.1 200/);
    let timer;
    const closed = await Promise.race([
      hosted.close().then(() => true),
      new Promise((resolve) => { timer = setTimeout(() => resolve(false), 1000); }),
    ]);
    clearTimeout(timer);
    assert.equal(closed, true);
  } finally {
    socket.destroy();
    await hosted.close();
  }
});

test('media contains one self-contained offline HTML application', () => {
  const mediaRoot = repositoryPath('media');
  const entries = fs.readdirSync(mediaRoot).sort();
  // Tolerate a clone made before .gitattributes pinned the working tree to LF.
  const html = fs.readFileSync(repositoryPath('media', 'index.html'), 'utf8').replace(/\r\n/g, '\n');

  assert.deepEqual(entries, ['index.html']);
  assert.match(html, /<style nonce="[^"]+">[\s\S]+<\/style>/);
  assert.doesNotMatch(html, /<link\b[^>]*\brel=["']stylesheet["']/i);
  assert.doesNotMatch(html, /<script\b[^>]*\bsrc=/i);
  assert.match(html, /showDirectoryPicker/);
  assert.match(html, /LedgerBoardStorage/);
  assert.match(html, /partial-save/);
  assert.match(html, /getFileHandle/);
  assert.match(html, /id="importBoardFilesInput"[^>]*multiple/);
  assert.match(html, /id="importBoardFolderInput"[^>]*webkitdirectory/);
  assert.match(html, /id="welcomeDropzone"/);
  assert.match(html, /id="exportBundleButton"/);
  assert.match(html, /id="welcomeNewBoardButton"/);
  assert.doesNotMatch(html, /id="draftSaveDialog"/);
  assert.match(html, /id="projectPlaceDialog"/);
  assert.match(html, /id="freshBoardDialog"/);
  assert.doesNotMatch(html, /id="(?:connectOneDriveButton|oneDriveConnectDialog)"/);
  assert.match(html, /id="connectGoogleDriveButton"/);
  assert.match(html, /LedgerBoardOneDrive/);
  assert.match(html, /LedgerBoardGoogleDrive/);
  assert.doesNotMatch(html, /LedgerBoardDraw|data-ledgerboard-module="draw-sample"|id="drawView"|\.draw-editor/);
  assert.doesNotMatch(html, /id="(?:tryExampleButton|openDrawLink|sampleBanner|cardDrawNoteButton|drawNoteCardActionButton)"/);
  assert.match(
    html,
    /default-src 'none'; base-uri 'none'; connect-src https:\/\/graph\.microsoft\.com https:\/\/login\.microsoftonline\.com https:\/\/\*\.1drv\.com https:\/\/\*\.sharepoint\.com https:\/\/my\.microsoftpersonalcontent\.com https:\/\/www\.googleapis\.com https:\/\/api\.ledgerboard\.app; form-action 'none'/,
  );
  assert.match(html, /img-src data:; object-src 'none'/);
  assert.doesNotMatch(html, /\b(?:fetch|XMLHttpRequest|WebSocket|EventSource)\s*\(/);
  assert.doesNotMatch(html, /\.innerHTML\s*=/);
  assert.doesNotMatch(html, /<script\b[^>]*\bsrc=["']https?:\/\//i);
  assert.doesNotMatch(
    html,
    /<link\b[^>]*\brel=["'](?:stylesheet|preload|modulepreload)["'][^>]*\bhref=["']https?:\/\//i,
  );
  assert.doesNotMatch(html, /<(?:img|iframe|source|audio|video)\b[^>]*\bsrc=["']https?:\/\//i);
  assert.equal(
    html,
    buildWebviewHtml().replace(/\r\n/g, '\n'),
    'media/index.html must match its maintainable sources.',
  );
});

test('the standalone build includes the landing shell before the host app', () => {
  const html = buildWebviewHtml();
  const shell = html.indexOf('id="startHome"');
  const styles = html.indexOf('--paper: var(--bg)');
  const controller = html.indexOf('data-ledgerboard-module="landing"');
  const app = html.indexOf('function hasUnsavedLocalWork');
  assert.ok(styles > 0 && shell > styles && controller > shell && app > controller);
  assert.doesNotMatch(html, /id="startHeader"[^>]* hidden/);
  assert.doesNotMatch(html, /id="startHome"[^>]* hidden/);
  assert.match(html, /<body[^>]*data-ledgerboard-host="site"/);
  assert.match(html, /id="entryWaiting"[^>]*aria-label="Loading LedgerBoard"/);
  assert.match(html, /id="welcomePanel"[^>]*hidden/);
  const entry = html.indexOf('function defineLedgerBoardEntry');
  const icon = html.indexOf('<link rel="icon"');
  const general = html.slice(html.indexOf('</main>')).search(/\.app-shell\s*\{/);
  const board = html.search(/--board-pad:\s*clamp\(/);
  const ticket = html.search(/\.ticket-panel\s*\{/);
  const studio = html.indexOf('/* Studio layout.');
  const end = html.indexOf('</main>');
  assert.ok(entry > 0 && entry < shell && end > shell && icon > 0 && icon < html.indexOf('</head>') && general > 0 && board > end && ticket > end && studio > end);
  assert.match(html, /id="startNewBoardButton" type="button"/);
  assert.match(html, /id="startNewDiagramButton" type="button"/);
  assert.match(html, /id="landingOpenMenuButton" type="button"/);
  assert.match(html, /id="landingSample" href="#example" data-landing-sample/);
  assert.match(html, /id="startTogetherLink"/);
  assert.match(html, /id="landingHero"/);
  assert.match(html, /<template id="ledgerboardLandingScript">[\s\S]*?data-ledgerboard-module="landing"[\s\S]*?<\/template>/);
  const gate = html.match(/(?:if\s*\(([A-Za-z_$][\w$]*)\)|([A-Za-z_$][\w$]*)&&)\s*[\({]?\s*window\.LedgerBoardDiagramAssets\.loadLanding\(\)/);
  assert.ok(gate);
  const standalone = (gate[1] || gate[2]).replaceAll('$', '\\$');
  assert.match(html, new RegExp(`\\b${standalone}=[A-Za-z_$][\\w$]*\\.mode==="standalone"`));
  assert.doesNotMatch(html, /id="marketing"|id="start-flow-art"/);
  assert.doesNotMatch(html, /id="start[^"]+"[^>]*(?:src|href)="https?:\/\//i);
});

test('the built start page has no inline style attributes', () => {
  const html = buildWebviewHtml();
  assert.equal([...html.matchAll(/\sstyle="/gi)].length, 0);
});

test('the generated board bundles its scoped styles and real workspace controls', () => {
  const html = buildWebviewHtml();
  const boardStyles = html.search(/--board-pad:\s*clamp\(/);
  const studioStyles = html.indexOf('/* Studio layout.');
  assert.ok(boardStyles > 0 && studioStyles > boardStyles);
  for (const id of ['boardWorkspace', 'boardActionsMenu', 'filtersPopover', 'boardMembers', 'boardGuideButton']) {
    assert.match(html, new RegExp(`id="${id}"`));
  }
  assert.match(html, /id="board-inbox"/);
  assert.match(html, /id="board-done"/);
  assert.doesNotMatch(html, /id="(?:sampleBanner|tryExampleButton)"/);
  assert.match(html, /\n\(function startKanbanApp\(\)\s*\{\s*"use strict";/);
});

test('the generated webview does not inject HTML indentation into classic script sources', () => {
  const html = buildWebviewHtml();
  const scripts = [...html.matchAll(/<script nonce="[^"]+"(?: data-ledgerboard-module="([^"]+)")?>([\s\S]*?)<\/script>/g)]
    .map((match) => ({ name: match[1], source: match[2].replace(/^\n|\n {4}$/g, '') }));
  for (const [name, start] of Object.entries({
    'board-model': 'function initBoardModel',
    'diagram-links': 'function metadata',
    sample: 'function drawing',
    standalone: 'function initializeStandaloneHost',
    landing: 'function defineLanding',
    app: 'function startKanbanApp',
  })) {
    const source = fs.readFileSync(repositoryPath('src', 'webview', `${name}.js`), 'utf8')
      .replace(/\r\n/g, '\n').replaceAll('</script', '<\\/script').trimEnd();
    const compact = ['app', 'board-model', 'diagram-links', 'sample', 'standalone', 'landing'].includes(name);
    const syntax = ['app', 'board-model', 'diagram-links', 'sample', 'standalone'].includes(name);
    let expected = compact ? transformSync(source, {
      charset: 'utf8', legalComments: ['app', 'standalone'].includes(name) ? 'inline' : 'none', minifyWhitespace: true,
      minifyIdentifiers: ['app', 'board-model', 'diagram-links', 'sample', 'standalone'].includes(name),
      minifySyntax: syntax,
    }).code.trimEnd() : source;
    const wrapper = { app: 'startKanbanApp', 'board-model': 'initBoardModel', standalone: 'initializeStandaloneHost' }[name];
    if (wrapper) {
      expected = expected.replace(/\(function(?:\s+[A-Za-z_$][\w$]*)?\s*\(/,
        `(function ${wrapper}(`);
    }
    if (name === 'app' || name === 'standalone') {
      const debug = name === 'app' ? 'hasUnsavedLocalWork' : 'resumeProject';
      const binding = expected.match(new RegExp(`/\\*! @ledgerboard-name:${debug} \\*/\\s*(?:async\\s+)?function\\s+([A-Za-z_$][\\w$]*)`))?.[1];
      assert.ok(binding);
      expected = expected.replace(`/*! @ledgerboard-name:${debug} */`, '')
        .replace(new RegExp(`\\b${binding.replaceAll('$', '\\$')}\\b`, 'g'), debug);
    }
    const script = scripts.find((item) => item.name === name || item.source.includes(start));
    assert.ok(script?.source === expected, name);
    assert.doesNotThrow(() => new vm.Script(script.source), name);
    if (name === 'app') {
      assert.ok(script?.source.startsWith('(function startKanbanApp()'), name);
      assert.ok(script.source.includes('function hasUnsavedLocalWork'), name);
    }
    if (name === 'standalone') {
      assert.ok(script?.source.includes('(function initializeStandaloneHost()'), name);
      assert.ok(script.source.includes('function resumeProject'), name);
    }
  }
});

test('the compact diagram links retain their public API', () => {
  const html = buildWebviewHtml();
  const script = [...html.matchAll(/<script nonce="[^"]+" data-ledgerboard-module="diagram-links">([\s\S]*?)<\/script>/g)][0]?.[1];
  assert.ok(script);
  const window = {};
  vm.runInNewContext(script, { window });
  assert.equal(window.LedgerBoardDiagramLinks.metadata('["ledgerdraw",2,{"id":"p1","title":"Plan","tickets":["AO-001"]}]').title, 'Plan');
  assert.equal(window.LedgerBoardDiagramLinks.nameOf({ name: 'Plan.ledgerdraw' }), 'Plan');
  assert.equal(typeof window.LedgerBoardDiagramLinks.create, 'function');
});

test('the compact board model retains its public API and can merge a board', () => {
  const html = buildWebviewHtml();
  const scripts = [...html.matchAll(/<script nonce="[^"]+"(?: data-ledgerboard-module="([^"]+)")?>([\s\S]*?)<\/script>/g)]
    .map((match) => ({ name: match[1], source: match[2] }));
  const storage = scripts.find(({ source }) => source.includes('function initStorageContract'));
  const model = scripts.find(({ source }) => source.includes('function initBoardModel'));
  assert.ok(storage);
  assert.ok(model);
  const window = {};
  const context = vm.createContext({ window });
  vm.runInContext(storage.source, context);
  vm.runInContext(model.source, context);
  const api = context.LedgerBoardModel;
  const bundle = api.createDraftBundle();
  const board = api.parseBoard(bundle.boardSource);
  assert.equal(api.serializeBoard(board), bundle.boardSource);
  assert.equal(typeof api.mergeBoardBundles, 'function');
});

test('the compact standalone host returns before touching storage or cloud services inside VS Code', () => {
  const html = buildWebviewHtml();
  const script = [...html.matchAll(/<script nonce="[^"]+">([\s\S]*?)<\/script>/g)]
    .map((match) => match[1])
    .find((source) => source.includes('function initializeStandaloneHost'));
  assert.ok(script, 'The standalone host must be present in the generated webview.');
  const touched = [];
  const window = {
    acquireVsCodeApi: () => ({}),
    get LedgerBoardStorage() { touched.push('storage'); throw new Error('Standalone storage must not be selected.'); },
    get LedgerBoardOneDrive() { touched.push('onedrive'); throw new Error('Standalone OneDrive must not be initialized.'); },
    get LedgerBoardGoogleDrive() { touched.push('google-drive'); throw new Error('Standalone Google Drive must not be initialized.'); },
  };
  vm.runInNewContext(script, { window });
  assert.deepEqual(touched, []);
});

test('the cold board compacts its app script without changing names or user-facing strings', () => {
  const source = fs.readFileSync(repositoryPath('src', 'webview', 'app.js'), 'utf8');
  const html = buildWebviewHtml();
  const script = [...html.matchAll(/<script nonce="[^"]+"(?: data-ledgerboard-module="app")?>([\s\S]*?)<\/script>/g)]
    .map((match) => match[1]).find((value) => value.includes('function startKanbanApp'));
  assert.ok(script);
  assert.ok(Buffer.byteLength(script) < Buffer.byteLength(source) * 0.9);
  const standalone = fs.readFileSync(repositoryPath('src', 'webview', 'standalone.js'), 'utf8');
  const host = [...html.matchAll(/<script nonce="[^"]+">([\s\S]*?)<\/script>/g)]
    .map((match) => match[1]).find((value) => value.includes('function initializeStandaloneHost'));
  assert.ok(Buffer.byteLength(host) < Buffer.byteLength(standalone) * 0.55);
  for (const value of ['function startKanbanApp', 'function hasUnsavedLocalWork', 'No further column to the ', 'Ticket title', 'Filter by person']) {
    assert.ok(script.includes(value), value);
  }
  assert.doesNotThrow(() => new vm.Script(script));
});

test('the cold board compacts the sample and press helpers without changing their public names', () => {
  const html = buildWebviewHtml();
  for (const [name, publicName] of [['sample', 'LedgerBoardSample'], ['press', 'defineLedgerBoardPress'], ['context-menu-position', 'calculateContextMenuPosition']]) {
    const source = fs.readFileSync(repositoryPath('src', 'webview', `${name}.js`), 'utf8');
    const script = [...html.matchAll(/<script nonce="[^"]+"(?: data-ledgerboard-module="[^"]+")?>([\s\S]*?)<\/script>/g)]
      .map((match) => match[1]).find((value) => value.includes(publicName));
    assert.ok(script?.includes(publicName), name);
    assert.ok(Buffer.byteLength(script) < Buffer.byteLength(source) * 0.75, name);
    assert.doesNotThrow(() => new vm.Script(script), name);
  }
});

test('the cold keyboard helper shares its public API with deferred diagram modules', () => {
  const html = buildWebviewHtml();
  const script = [...html.matchAll(/<script nonce="[^"]+" data-ledgerboard-module="diagram-keyboard">([\s\S]*?)<\/script>/g)][0]?.[1];
  assert.ok(script);
  assert.ok(Buffer.byteLength(script) < 300);
  const window = {};
  vm.runInNewContext(script, { window });
  assert.equal(window.LedgerBoardKeyboard.keyboardIsMac({ platform: 'MacIntel' }), true);
  assert.equal(window.LedgerBoardKeyboard.keyboardIsMac({ platform: 'Win32' }), false);
  assert.match(html, /LedgerBoardKeyboard/);
});

test('critical wrapper names skip comments without backtracking on repeated endings', () => {
  assert.equal(scriptWrapper('/** header */\n// another comment\n(function defineExample(root) {'), 'defineExample');
  assert.equal(scriptWrapper('/* (function ignored(root) {} */\n(function defineReal(root) {'), 'defineReal');
  assert.equal(scriptWrapper('/* unfinished'), undefined);
  const source = `/*${'*//*'.repeat(32)}x`;
  const child = spawnSync(process.execPath, ['-e',
    'const { scriptWrapper } = require("./scripts/build-webview.js"); process.stdout.write(String(scriptWrapper(process.argv[1])));',
    source], { cwd: repositoryPath(), encoding: 'utf8', timeout: 2000 });
  assert.equal(child.error, undefined);
  assert.equal(child.status, 0);
  assert.equal(child.stdout, 'undefined');
});

test('standalone storage never serializes board content for permission recovery', () => {
  const standalone = fs.readFileSync(
    repositoryPath('src', 'webview', 'standalone.js'),
    'utf8',
  ).replace(/\r\n/g, '\n');

  assert.doesNotMatch(standalone, /\blocalStorage\b/);
  assert.match(standalone, /const TAB_PROJECT_KEY = "ledgerboard-tab-project"/);
  assert.match(standalone, /sessionStorage\.setItem\(TAB_PROJECT_KEY, JSON\.stringify\(\{ token: tabToken, value \}\)\)/);
  assert.doesNotMatch(standalone, /sessionStorage\.(?:setItem|getItem)\([^)]*(?:boardSource|configSource|historySource)/);
  assert.doesNotMatch(
    standalone,
    /\b(?:put|setItem|set)\s*\([^)]*(?:boardSource|configSource|historySource)/s,
  );
  assert.match(standalone, /rememberDirectory\(handle, key = DIRECTORY_KEY, kind = "board"\)/);
  assert.match(standalone, /STORE\.put\(\{ handle, kind,/);
  assert.match(standalone, /requestPermission\(\{ mode: "readwrite" \}\)/);
  assert.match(standalone, /STORE\.delete\(DIRECTORY_KEY\)/);
  assert.match(standalone, /type: "directoryState"/);
  assert.match(standalone, /type: "disconnected"/);
  assert.match(standalone, /case "importBoardFiles":/);
  assert.match(standalone, /createBundleArchive/);
  assert.match(standalone, /planBundleSave/);
  assert.match(standalone, /commitReviewedBundle/);
  assert.match(standalone, /serializeError/);
  assert.match(standalone, /storageMode: draftBundle \? "draft" : "imported"/);
  assert.match(standalone, /case "saveDraftToFolder":/);
  assert.match(standalone, /did not match after readback/);
});

test('the generated webview model creates a valid standalone draft', () => {
  const html = buildWebviewHtml();
  const scripts = [...html.matchAll(/<script nonce="[^"]+">([\s\S]*?)<\/script>/g)].map((match) => match[1]);
  const storage = scripts.find((source) => source.includes('function initStorageContract'));
  const model = scripts.find((source) => source.includes('function initBoardModel'));
  assert.ok(storage);
  assert.ok(model);
  const context = {};
  context.window = context;
  vm.runInNewContext(storage, context);
  vm.runInNewContext(model, context);
  const bundle = context.LedgerBoardModel.createDraftBundle();
  const validation = context.LedgerBoardModel.validateBundleSources(bundle.boardSource, bundle.configSource, bundle.historySource);
  assert.equal(validation.cardCount, 0);
  assert.deepEqual(Array.from(validation.board.columns, (column) => column.id), ['inbox', 'next', 'doing', 'blocked', 'done']);
  assert.equal(validation.config.workspace.boardTitle, 'Untitled board');
  assert.equal(validation.historyEvents.length, 0);
});

test('the host-neutral storage contract owns capabilities and save recovery', () => {
  const storageContract = fs.readFileSync(
    repositoryPath('src', 'webview', 'storage-contract.js'),
    'utf8',
  );
  const typeContract = fs.readFileSync(
    repositoryPath('src', 'storageAdapter.ts'),
    'utf8',
  );
  const documentation = fs.readFileSync(
    repositoryPath('docs', 'storage-adapters.md'),
    'utf8',
  );

  assert.doesNotMatch(storageContract, /\b(?:vscode|Document|Window|FileSystemDirectoryHandle)\b/);
  for (const capability of [
    'directoryPersistence',
    'externalChangeDetection',
    'revisions',
    'offlineQueueing',
    'deletion',
    'multiFileTransactions',
    'conditionalWrite',
  ]) {
    assert.match(storageContract, new RegExp(`["']${capability}["']`));
    assert.match(typeContract, new RegExp(`\\b${capability}\\b`));
    assert.match(documentation, new RegExp(`\\b${capability}\\b`));
  }
  assert.match(storageContract, /persistedFiles/);
  assert.match(storageContract, /persistBundleChanges/);
  assert.match(storageContract, /commitReviewedBundle/);
  assert.match(storageContract, /failedFile/);
  assert.match(storageContract, /stale-bundle/);
  assert.match(storageContract, /write-ambiguous/);
  assert.match(storageContract, /expected: snapshot/);
  assert.match(storageContract, /canRetry: false/);
  assert.match(typeContract, /StorageAdapterContract/);
  assert.match(typeContract, /observationUnavailable/);
  assert.match(documentation, /vscode-workspace/);
  assert.match(documentation, /browser-folder/);
  assert.match(documentation, /browser-draft/);
  assert.match(documentation, /browser-import/);
  assert.match(documentation, /browser-project/);
});

test('OneDrive stays opt-in, least privilege, and credential-free in board state', () => {
  const connector = fs.readFileSync(
    repositoryPath('src', 'webview', 'onedrive-storage.js'),
    'utf8',
  );
  const host = fs.readFileSync(
    repositoryPath('src', 'webview', 'standalone.js'),
    'utf8',
  );
  const app = fs.readFileSync(
    repositoryPath('src', 'webview', 'app.js'),
    'utf8',
  );
  const documentation = fs.readFileSync(
    repositoryPath('docs', 'onedrive-storage.md'),
    'utf8',
  );

  assert.match(connector, /Files\.ReadWrite\.AppFolder/);
  assert.match(connector, /code_challenge_method:\s*"S256"/);
  assert.match(connector, /@microsoft\.graph\.downloadUrl/);
  assert.match(connector, /redirect = "manual"/);
  assert.match(connector, /response\.type === "opaqueredirect"/);
  assert.match(connector, /redirect: "follow"/);
  assert.match(connector, /downloadUrl\(new URL\(location, target\)\.href\)/);
  assert.match(connector, /microsoftHost/);
  assert.doesNotMatch(connector, /graphRequest\(\s*`\/me\/drive\/items\/.*\/content`/);
  assert.doesNotMatch(connector, /client_secret|refresh_token[^)]*boardSource|accessToken[^}]*boardSource/s);
  assert.match(connector, /"If-Match": expectedEtag/);
  assert.match(connector, /revision-mismatch/);
  assert.match(connector, /writeFile:.*replaceFile/s);
  assert.doesNotMatch(host, /case "connectOneDrive":/);
  assert.match(host, /projectSyncHost\(\)\.save/);
  assert.match(host, /oneDrive && oneDrive\.captureOAuthCallback/);
  assert.doesNotMatch(app, /oneDriveAvailable/);
  assert.match(app, /openProjectPlace/);
  assert.match(documentation, /public client/);
  assert.match(documentation, /Files\.ReadWrite\.AppFolder/);
  assert.match(documentation, /current-tab JavaScript memory/);
  assert.match(documentation, /three-file transaction/);
  assert.match(documentation, /Files On-Demand/);
  assert.match(documentation, /Pages build/);
});

test('Google Drive uses app data and a reviewed token broker without claiming conditional writes', () => {
  const googleDrive = fs.readFileSync(
    repositoryPath('src', 'webview', 'google-drive-storage.js'),
    'utf8',
  );
  const host = fs.readFileSync(
    repositoryPath('src', 'webview', 'standalone.js'),
    'utf8',
  );
  const typeFacade = fs.readFileSync(
    repositoryPath('src', 'googleDriveAdapter.ts'),
    'utf8',
  );
  const documentation = fs.readFileSync(
    repositoryPath('docs', 'google-drive-storage.md'),
    'utf8',
  );

  assert.match(googleDrive, /drive\.appdata/);
  assert.match(googleDrive, /conditionalWrite: false/);
  assert.match(googleDrive, /reviewed LedgerBoard Google Drive token broker/);
  assert.doesNotMatch(googleDrive, /client_secret|clientSecret/);
  assert.match(googleDrive, /unsafe-provider-write/);
  assert.doesNotMatch(googleDrive, /uploadType=resumable/);
  assert.match(googleDrive, /params\.get\("openerOrigin"\)/);
  assert.doesNotMatch(googleDrive, /opener\.location/);
  assert.match(host, /case "connectGoogleDrive":/);
  assert.match(host, /providerAdapter\.stageSave/);
  assert.match(host, /providerAdapter\.saveReviewed/);
  assert.match(host, /providerAdapter\?\.stagedRecovery/);
  assert.match(host, /retainedIncompleteAdapter/);
  assert.doesNotMatch(typeFacade, /class GoogleDriveAdapter/);
  assert.match(typeFacade, /GoogleDriveBrokerSessionRequest/);
  assert.match(typeFacade, /GoogleDriveBrokerToken/);
  assert.match(documentation, /drive\.appdata/);
  assert.match(documentation, /token broker/);
  assert.match(documentation, /`POST \/sessions\/\{sessionId\}\/revoke`/);
  assert.match(documentation, /conditional|reviewed replacement/i);
  assert.match(documentation, /client secret/);
  assert.match(documentation, /Pages/);
});

test('Google Drive has an explicit environment-gated synthetic broker E2E hook', () => {
  const source = fs.readFileSync(
    repositoryPath('test', 'tooling', 'google-drive-e2e.test.js'),
    'utf8',
  );
  assert.match(source, /LEDGERBOARD_GOOGLE_DRIVE_E2E/);
  assert.match(source, /LEDGERBOARD_GOOGLE_DRIVE_E2E_ACCESS_TOKEN/);
  assert.match(source, /skip:/);
  assert.doesNotMatch(source, /ghp_|AIza|client_secret/i);
});

test('web privacy note states the hosting, folder, connector, and analytics boundaries', () => {
  const privacy = fs.readFileSync(repositoryPath('docs', 'web-privacy.md'), 'utf8');

  assert.match(privacy, /GitHub Pages.*ordinary HTTP\s+request metadata/s);
  assert.match(privacy, /local mode makes no application network requests/);
  assert.match(privacy, /selected directory.*including files and subdirectories/s);
  assert.match(privacy, /dedicated folder for each board/);
  assert.match(privacy, /stores that handle in IndexedDB/);
  assert.match(privacy, /field question is still open, a separate record keeps only the values/);
  assert.match(privacy, /separate reviewed origin/);
  assert.match(privacy, /never receive a File System Access API handle/);
  assert.match(privacy, /Telemetry and product analytics remain disabled/);
  assert.match(privacy, /fallback import workflow stores a validated bundle only in JavaScript memory/);
  assert.match(privacy, /Storage adapters/);
  assert.match(privacy, /Microsoft identity\/Graph\s+origins/);
  assert.match(privacy, /OneDrive storage/);
  assert.match(privacy, /Google Drive storage/);
  assert.match(privacy, /working copy in this browser's IndexedDB/);
  assert.match(privacy, /tokens stay in the current tab's memory, never in the working copy/);
  assert.match(privacy, /Google Drive is not\s+offered on public Pages/);
  const browserSupport = fs.readFileSync(repositoryPath('docs', 'browser-support.md'), 'utf8');
  assert.match(browserSupport, /detects browser capabilities and secure context support/);
  assert.match(browserSupport, /Import\/edit\/export fallback/);
  assert.match(browserSupport, /not live filesystem synchronization/);
});
