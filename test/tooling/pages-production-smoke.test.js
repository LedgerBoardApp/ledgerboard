const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const {
  canonicalShellPaths,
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
    '--require-canonical',
  ]);
  assert.equal(url.url.href, 'https://ledgerboard.app/');
  assert.equal(url.requireCanonical, true);

  const preview = parseArguments([
    '--directory',
    path.join('output', 'pages'),
    '--expected-sha',
    'b'.repeat(40),
  ]);
  assert.equal(preview.directory, path.resolve('output', 'pages'));
  assert.equal(preview.requireCanonical, false);

  assert.throws(
    () => parseArguments([
      '--url',
      'http://ledgerboard.app/',
      '--expected-sha',
      'c'.repeat(40),
    ]),
    /HTTPS/,
  );
  assert.throws(
    () => parseArguments(['--url', 'https://ledgerboard.app/', '--expected-sha', 'short']),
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
    ]),
    /exactly one/,
  );
});

test('production smoke allowlists only Pages shell requests', () => {
  const baseUrl = new URL('https://ledgerboard.app/');
  const allowed = [
    new URL('./', baseUrl),
    new URL('./index.html', baseUrl),
    new URL('./draw/', baseUrl),
    new URL('./draw/index.html', baseUrl),
    new URL('./manifest.webmanifest', baseUrl),
    new URL('./sw.js', baseUrl),
    new URL('./icon-192.png', baseUrl),
    new URL('./icon-512.png', baseUrl),
  ].map((url) => ({ method: 'GET', postData: null, url: url.href }));

  assert.deepEqual(canonicalShellPaths(baseUrl), new Set([
    '/',
    '/index.html',
    '/draw/',
    '/draw/index.html',
    '/manifest.webmanifest',
    '/sw.js',
    '/icon-192.png',
    '/icon-512.png',
  ]));
  assert.deepEqual(validateObservedRequests(baseUrl, allowed), []);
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
