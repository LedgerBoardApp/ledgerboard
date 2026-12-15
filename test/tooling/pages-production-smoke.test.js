const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const {
  canonicalShellPaths,
  compareBuildInfo,
  parseArguments,
  validateObservedRequests,
} = require('../../scripts/check-pages-production.js');
const { repositoryPath } = require('../helpers/repository.js');

test('production smoke accepts only an explicit URL or artifact directory', () => {
  const url = parseArguments([
    '--url',
    'https://ledgerboard.app/',
    '--expected-sha',
    'a'.repeat(40),
    '--release-tag',
    'v1.2.3',
    '--require-canonical',
    '--report',
    'served.json',
  ]);
  assert.equal(url.url.href, 'https://ledgerboard.app/');
  assert.equal(url.requireCanonical, true);
  assert.equal(url.reportPath, path.resolve('served.json'));
  assert.deepEqual({ ...url.expectedBuild }, {
    schema: 1,
    channel: 'release',
    version: '1.2.3',
    revision: 'a'.repeat(40),
    releaseUrl: 'https://github.com/LedgerBoardApp/ledgerboard/releases/tag/v1.2.3',
  });

  const preview = parseArguments([
    '--directory',
    path.join('output', 'pages'),
    '--expected-sha',
    'b'.repeat(40),
    '--preview',
  ]);
  assert.equal(preview.directory, path.resolve('output', 'pages'));
  assert.equal(preview.requireCanonical, false);
  assert.equal(preview.expectedBuild.channel, 'preview');
  assert.equal(preview.expectedBuild.version, null);

  assert.throws(
    () => parseArguments([
      '--url',
      'http://ledgerboard.app/',
      '--expected-sha',
      'c'.repeat(40),
      '--preview',
    ]),
    /HTTPS/,
  );
  assert.throws(
    () => parseArguments(['--url', 'https://ledgerboard.app/', '--expected-sha', 'short', '--preview']),
    /40-character/,
  );
  assert.throws(
    () => parseArguments([
      '--url',
      'https://ledgerboard.app/',
      '--directory',
      '.pages-site',
      '--expected-sha',
      'd'.repeat(40),
      '--preview',
    ]),
    /exactly one of --url or --directory/,
  );
});

test('production smoke requires an explicit build identity and never promotes a preview', () => {
  const base = ['--url', 'https://ledgerboard.app/', '--expected-sha', 'e'.repeat(40)];
  assert.throws(() => parseArguments(base), /exactly one of --release-tag or --preview/);
  assert.throws(
    () => parseArguments([...base, '--preview', '--release-tag', 'v1.2.3']),
    /exactly one of --release-tag or --preview/,
  );
  assert.throws(() => parseArguments([...base, '--release-tag', 'latest']), /vX\.Y\.Z/);
  assert.throws(
    () => parseArguments([...base, '--preview', '--require-canonical']),
    /preview build cannot be promoted/,
  );
});

test('production smoke names every field where the served build differs', () => {
  const { expectedBuild } = parseArguments([
    '--directory',
    '.pages-site',
    '--expected-sha',
    'a'.repeat(40),
    '--release-tag',
    'v1.2.3',
  ]);

  assert.deepEqual(compareBuildInfo('The served document', { ...expectedBuild }, expectedBuild), []);
  assert.deepEqual(
    compareBuildInfo('The active service worker', {
      ...expectedBuild,
      version: '1.2.2',
      revision: 'b'.repeat(40),
      releaseUrl: 'https://github.com/LedgerBoardApp/ledgerboard/releases/tag/v1.2.2',
    }, expectedBuild),
    [
      'The active service worker reports version "1.2.2", expected "1.2.3".',
      `The active service worker reports revision "${'b'.repeat(40)}", expected "${'a'.repeat(40)}".`,
      'The active service worker reports releaseUrl '
        + '"https://github.com/LedgerBoardApp/ledgerboard/releases/tag/v1.2.2", expected '
        + '"https://github.com/LedgerBoardApp/ledgerboard/releases/tag/v1.2.3".',
    ],
  );
  assert.deepEqual(
    compareBuildInfo('The served document', null, expectedBuild),
    ['The served document did not report valid build metadata.'],
  );
});

test('production smoke allowlists only Pages shell requests', () => {
  const baseUrl = new URL('https://ledgerboard.app/');
  const allowed = [
    new URL('./', baseUrl),
    new URL('./index.html', baseUrl),
    new URL('./manifest.webmanifest', baseUrl),
    new URL('./sw.js', baseUrl),
    new URL('./icon-192.png', baseUrl),
    new URL('./icon-512.png', baseUrl),
  ].map((url) => ({ method: 'GET', postData: null, url: url.href }));

  assert.deepEqual(canonicalShellPaths(baseUrl), new Set([
    '/',
    '/index.html',
    '/diagram/',
    '/diagram/index.html',
    '/manifest.webmanifest',
    '/sw.js',
    '/icon-192.png',
    '/icon-512.png',
  ]));
  assert.deepEqual(validateObservedRequests(baseUrl, allowed), []);
  assert.ok(validateObservedRequests(baseUrl, [
    { method: 'GET', postData: null, url: 'https://ledgerboard.app/draw/index.html' },
  ]).some((finding) => /unexpected path/.test(finding)), 'The retired Draw entry page is not part of the shell.');
  assert.ok(validateObservedRequests(baseUrl, [
    { method: 'POST', postData: 'board text', url: 'https://ledgerboard.app/api' },
  ]).some((finding) => /method POST|unexpected origin|unexpected path/.test(finding)));
  assert.ok(validateObservedRequests(baseUrl, [
    { method: 'GET', postData: null, url: 'https://analytics.example/collect' },
  ]).some((finding) => /unexpected origin/.test(finding)));
});

test('production smoke uses isolated synthetic browser contexts without content capture', () => {
  const source = fs.readFileSync(
    repositoryPath('scripts', 'check-pages-production.js'),
    'utf8',
  );

  assert.match(source, /serviceWorkers: 'allow'/);
  assert.match(source, /type: 'ledgerboard:build-info'/, 'The smoke must ask the active worker for its build.');
  assert.match(source, /compareBuildInfo\('The active service worker'/);
  assert.match(source, /syntheticBundle/);
  assert.match(source, /webview.*harness.*bundle\.mjs/s);
  assert.match(source, /await context\.close\(\)/);
  assert.match(
    source,
    /saveButton.*saveReviewDialog.*replaceReviewedButton/s,
    'The fallback smoke must complete the reviewed-save flow before checking Saved.',
  );
  assert.doesNotMatch(source, /screenshot|tracing|recordVideo|page\.content\(/);
  assert.doesNotMatch(source, /console\.(?:log|error)\([^)]*(?:body|archive|bundle)/);
});
