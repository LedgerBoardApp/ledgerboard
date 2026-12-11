'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');

const { repositoryPath } = require('../helpers/repository.js');
const { buildWebviewHtml } = require('../../scripts/build-webview.js');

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
  assert.match(
    html,
    /default-src 'none'; base-uri 'none'; connect-src 'none'; form-action 'none'/,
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

test('standalone storage never serializes board content for permission recovery', () => {
  const standalone = fs.readFileSync(
    repositoryPath('src', 'webview', 'standalone.js'),
    'utf8',
  ).replace(/\r\n/g, '\n');

  assert.doesNotMatch(standalone, /\b(?:localStorage|sessionStorage)\b/);
  assert.doesNotMatch(
    standalone,
    /\b(?:put|setItem|set)\s*\([^)]*(?:boardSource|configSource|historySource)/s,
  );
  assert.match(standalone, /STORE\.put\(\{ handle \}, DIRECTORY_KEY\)/);
  assert.match(standalone, /requestPermission\(\{ mode: "readwrite" \}\)/);
  assert.match(standalone, /STORE\.delete\(DIRECTORY_KEY\)/);
  assert.match(standalone, /type: "directoryState"/);
  assert.match(standalone, /type: "disconnected"/);
  assert.match(standalone, /case "importBoardFiles":/);
  assert.match(standalone, /createBundleArchive/);
  assert.match(standalone, /planBundleSave/);
  assert.match(standalone, /commitReviewedBundle/);
  assert.match(standalone, /serializeError/);
  assert.match(standalone, /storageMode: "imported"/);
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
  assert.match(documentation, /browser-import/);
});

test('web privacy note states the hosting, folder, connector, and analytics boundaries', () => {
  const privacy = fs.readFileSync(repositoryPath('docs', 'web-privacy.md'), 'utf8');

  assert.match(privacy, /GitHub Pages.*ordinary HTTP\s+request metadata/s);
  assert.match(privacy, /local mode makes no application network requests/);
  assert.match(privacy, /selected directory.*including files and subdirectories/s);
  assert.match(privacy, /dedicated folder for each board/);
  assert.match(privacy, /handle alone in\s+IndexedDB/);
  assert.match(privacy, /contains the handle and no board or history text/);
  assert.match(privacy, /separate reviewed origin/);
  assert.match(privacy, /never receive a File System Access API handle/);
  assert.match(privacy, /Telemetry and product analytics remain disabled/);
  assert.match(privacy, /fallback import workflow stores a validated bundle only in JavaScript memory/);
  assert.match(privacy, /Storage adapters/);
  const browserSupport = fs.readFileSync(repositoryPath('docs', 'browser-support.md'), 'utf8');
  assert.match(browserSupport, /detects browser capabilities and secure context support/);
  assert.match(browserSupport, /Import\/edit\/export fallback/);
  assert.match(browserSupport, /not live filesystem synchronization/);
});
