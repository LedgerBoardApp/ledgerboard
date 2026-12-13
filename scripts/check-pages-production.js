#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const REPOSITORY_ROOT = path.resolve(__dirname, '..');
const CANONICAL_ORIGIN = 'https://ledgerboard.app';
const EXPECTED_SHA_PATTERN = /^[0-9a-f]{40}$/;
const SHELL_FILES = [
  '',
  'index.html',
  'draw/',
  'draw/index.html',
  'manifest.webmanifest',
  'sw.js',
  'icon-192.png',
  'icon-512.png',
];

function parseArguments(args) {
  let url;
  let directory;
  let expectedSha;
  let requireCanonical = false;
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--url') {
      url = args[index + 1];
      index += 1;
    } else if (argument === '--directory') {
      directory = args[index + 1];
      index += 1;
    } else if (argument === '--expected-sha') {
      expectedSha = args[index + 1];
      index += 1;
    } else if (argument === '--require-canonical') {
      requireCanonical = true;
    } else {
      throw new Error(`Unknown argument: ${argument}`);
    }
  }
  if (Number(Boolean(url)) + Number(Boolean(directory)) !== 1) {
    throw new Error('Provide exactly one of --url or --directory.');
  }
  if (!EXPECTED_SHA_PATTERN.test(expectedSha ?? '')) {
    throw new Error('--expected-sha must be a full 40-character commit ID.');
  }
  if (directory && requireCanonical) {
    throw new Error('Canonical promotion checks cannot run against a local directory.');
  }
  const parsedUrl = url ? new URL(url) : null;
  if (parsedUrl && parsedUrl.protocol !== 'https:') {
    throw new Error('The deployed Pages URL must use HTTPS.');
  }
  return {
    directory: directory ? path.resolve(directory) : null,
    expectedSha,
    requireCanonical,
    url: parsedUrl,
  };
}

function canonicalShellPaths(baseUrl) {
  return new Set(SHELL_FILES.map((file) => new URL(file, baseUrl).pathname));
}

function cachedShellPaths(baseUrl) {
  return new Set(
    SHELL_FILES
      .filter((file) => file !== 'sw.js')
      .map((file) => new URL(file, baseUrl).pathname),
  );
}

function validateObservedRequests(baseUrl, observed) {
  const allowedPaths = canonicalShellPaths(baseUrl);
  return observed.flatMap(({ method, postData, url }) => {
    let requestUrl;
    try {
      requestUrl = new URL(url);
    } catch {
      return [`invalid request URL`];
    }
    const findings = [];
    if (requestUrl.origin !== baseUrl.origin) {
      findings.push('unexpected origin request');
    }
    if (method !== 'GET' && method !== 'HEAD') {
      findings.push(`unexpected method ${method}`);
    }
    if (postData !== null && postData !== undefined && postData !== '') {
      findings.push('request body sent by the Pages app');
    }
    if (!allowedPaths.has(requestUrl.pathname)) {
      findings.push('unexpected path request');
    }
    return findings;
  });
}

function loadChromium() {
  try {
    return require('@playwright/test').chromium;
  } catch (error) {
    if (error?.code !== 'MODULE_NOT_FOUND' || !process.env.LEDGERBOARD_PLAYWRIGHT_MODULE) {
      throw error;
    }
    return require(process.env.LEDGERBOARD_PLAYWRIGHT_MODULE).chromium;
  }
}

function contentType(fileName) {
  if (fileName.endsWith('.html') || fileName === '') return 'text/html; charset=utf-8';
  if (fileName.endsWith('.webmanifest')) return 'application/manifest+json; charset=utf-8';
  if (fileName.endsWith('.js')) return 'text/javascript; charset=utf-8';
  if (fileName.endsWith('.png')) return 'image/png';
  return 'application/octet-stream';
}

async function startPreviewServer(directory) {
  const root = path.resolve(directory);
  if (!fs.existsSync(path.join(root, 'index.html'))) {
    throw new Error('Pages preview directory does not contain index.html.');
  }
  const server = http.createServer((request, response) => {
    try {
      const requestUrl = new URL(request.url ?? '/', 'http://127.0.0.1');
      if (requestUrl.pathname === '/draw') {
        response.writeHead(301, { Location: '/draw/' });
        response.end();
        return;
      }
      const pathname = requestUrl.pathname.endsWith('/') ? `${requestUrl.pathname}index.html` : requestUrl.pathname;
      const relativeName = decodeURIComponent(pathname.replace(/^\/+/, '')) || 'index.html';
      const absolutePath = path.resolve(root, relativeName);
      if (!absolutePath.startsWith(`${root}${path.sep}`)) {
        response.writeHead(404);
        response.end();
        return;
      }
      const data = fs.readFileSync(absolutePath);
      response.writeHead(200, {
        'Cache-Control': 'no-store',
        'Content-Type': contentType(relativeName),
        'X-Content-Type-Options': 'nosniff',
      });
      response.end(data);
    } catch {
      response.writeHead(404);
      response.end();
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  return {
    close: () => new Promise((resolve) => server.close(resolve)),
    url: new URL(`http://127.0.0.1:${address.port}/`),
  };
}

async function syntheticBundle() {
  const { createRequire } = require('node:module');
  const requireFromFixture = createRequire(
    path.join(REPOSITORY_ROOT, 'test', 'webview', 'harness', 'bundle.mjs'),
  );
  const model = requireFromFixture('../../../src/webview/board-model.js');
  const fixture = await import(pathToFileURL(
    path.join(REPOSITORY_ROOT, 'test', 'webview', 'harness', 'bundle.mjs'),
  ));
  return fixture.createBundle(model);
}

async function assertCanonicalRedirects() {
  const cases = [
    [
      'http://ledgerboard.app/production-smoke?source=gate',
      'https://ledgerboard.app/production-smoke?source=gate',
    ],
    [
      'https://www.ledgerboard.app/production-smoke?source=gate',
      'https://ledgerboard.app/production-smoke?source=gate',
    ],
  ];
  for (const [source, target] of cases) {
    const response = await fetch(source, { redirect: 'manual' });
    assert.ok([301, 308].includes(response.status), `Expected a permanent redirect from ${source}.`);
    assert.equal(new URL(response.headers.get('location'), source).href, target);
  }
}

async function checkDocument(page, expectedSha) {
  const state = await page.evaluate(() => {
    const csp = globalThis.document
      .querySelector('meta[http-equiv="Content-Security-Policy"]')?.content ?? '';
    return {
      canonical: globalThis.document.querySelector('link[rel="canonical"]')?.href ?? '',
      csp,
      externalResources: [...globalThis.document
        .querySelectorAll('script[src], link[rel="stylesheet"][href]')]
        .map((element) => element.getAttribute('src') || element.getAttribute('href')),
      manifest: globalThis.document
        .querySelector('link[rel="manifest"]')?.getAttribute('href') ?? '',
    };
  });
  assert.equal(state.canonical, `${CANONICAL_ORIGIN}/`);
  assert.match(state.csp, /connect-src 'none'/);
  assert.match(state.csp, /manifest-src 'self'/);
  assert.match(state.csp, /worker-src 'self'/);
  assert.deepEqual(state.externalResources, []);
  assert.equal(state.manifest, './manifest.webmanifest');
  await page.evaluate(() => globalThis.navigator.serviceWorker.ready);
  await page.waitForFunction(() => globalThis.navigator.serviceWorker.controller !== null, null, {
    timeout: 20_000,
  });
  const cacheState = await page.evaluate(async () => {
    const names = (await globalThis.caches.keys()).sort();
    const cache = await globalThis.caches.open(names[0]);
    return {
      names,
      paths: (await cache.keys()).map((request) => new URL(request.url).pathname).sort(),
    };
  });
  assert.equal(cacheState.names.length, 1);
  assert.equal(cacheState.names[0], `ledgerboard-app-v1-${expectedSha}`);
  assert.deepEqual(new Set(cacheState.paths), cachedShellPaths(new URL(page.url())));
}

async function smokePrimaryContext(browser, url, expectedSha) {
  const context = await browser.newContext({ serviceWorkers: 'allow' });
  const observed = [];
  context.on('request', (request) => {
    observed.push({
      method: request.method(),
      postData: request.postData(),
      url: request.url(),
    });
  });
  try {
    const page = await context.newPage();
    const response = await page.goto(url.href, { waitUntil: 'load' });
    assert.ok(response && response.ok(), `Pages returned HTTP ${response?.status() ?? 'none'}.`);
    await checkDocument(page, expectedSha);
    await context.setOffline(true);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('#welcomePanel').waitFor({ state: 'visible' });
    await page.locator('#ledgerboardOfflineNotice').waitFor({ state: 'visible' });
    await page.goto(new URL('./draw/', url).href, { waitUntil: 'domcontentloaded' });
    await page.locator('#drawLanding').waitFor({ state: 'visible' });
    await context.setOffline(false);
    return validateObservedRequests(url, observed);
  } finally {
    await context.close();
  }
}

async function smokeFallbackContext(browser, url) {
  const bundle = await syntheticBundle();
  const context = await browser.newContext({ serviceWorkers: 'allow' });
  const observed = [];
  context.on('request', (request) => {
    observed.push({
      method: request.method(),
      postData: request.postData(),
      url: request.url(),
    });
  });
  await context.addInitScript(() => {
    Object.defineProperty(
      globalThis.window,
      'showDirectoryPicker',
      { configurable: true, value: undefined },
    );
  });
  try {
    const page = await context.newPage();
    await page.goto(url.href, { waitUntil: 'load' });
    await page.locator('#fallbackImportActions').waitFor({ state: 'visible' });
    await page.locator('#importBoardFilesInput').setInputFiles([
      { name: 'BOARD.md', mimeType: 'text/markdown', buffer: Buffer.from(bundle.boardSource) },
      { name: 'KANBAN-CONFIG.md', mimeType: 'text/markdown', buffer: Buffer.from(bundle.configSource) },
      { name: 'KANBAN-HISTORY.md', mimeType: 'text/markdown', buffer: Buffer.from(bundle.historySource) },
    ]);
    await page.locator('[data-card-id="AO-001"]').click();
    await page.locator('#cardTitle').fill('Synthetic production smoke');
    await page.locator('#submitCardButton').click();
    await page.locator('#saveButton').click();
    await page.locator('#saveReviewDialog').waitFor({ state: 'visible' });
    await page.locator('#replaceReviewedButton').click();
    await page.waitForFunction(() => {
      const label = globalThis.document.querySelector('#saveStateLabel');
      return label?.textContent === 'Saved in this tab';
    });
    const downloadPromise = page.waitForEvent('download');
    await page.locator('#exportBundleButton').click();
    const download = await downloadPromise;
    assert.equal(download.suggestedFilename(), 'ledgerboard-board-bundle.zip');
    return validateObservedRequests(url, observed);
  } finally {
    await context.close();
  }
}

async function runProductionSmoke({
  directory,
  expectedSha,
  requireCanonical,
  url,
}) {
  const preview = directory ? await startPreviewServer(directory) : null;
  const targetUrl = preview?.url ?? url;
  const launchOptions = {};
  if (process.env.LEDGERBOARD_CHROMIUM_EXECUTABLE_PATH) {
    launchOptions.executablePath = process.env.LEDGERBOARD_CHROMIUM_EXECUTABLE_PATH;
  }
  const chromium = loadChromium();
  const browser = await chromium.launch({ headless: true, ...launchOptions });
  try {
    if (requireCanonical) {
      assert.equal(targetUrl.origin, CANONICAL_ORIGIN);
      assert.equal(targetUrl.pathname, '/');
      await assertCanonicalRedirects();
    }
    const primaryFindings = await smokePrimaryContext(browser, targetUrl, expectedSha);
    const fallbackFindings = await smokeFallbackContext(browser, targetUrl);
    assert.deepEqual([...primaryFindings, ...fallbackFindings], []);
    return {
      expectedSha,
      shellRequestCount: primaryFindings.length + fallbackFindings.length,
      url: targetUrl.href,
    };
  } finally {
    await browser.close();
    await preview?.close();
  }
}

async function main() {
  try {
    const options = parseArguments(process.argv.slice(2));
    const result = await runProductionSmoke(options);
    console.log(
      `Pages production smoke passed: commit ${result.expectedSha}, URL ${result.url}, isolated browser contexts.`,
    );
    return 0;
  } catch (error) {
    console.error(`Pages production smoke failed: ${error.message}`);
    return 1;
  }
}

if (require.main === module) {
  main().then((exitCode) => {
    process.exitCode = exitCode;
  });
}

module.exports = {
  canonicalShellPaths,
  parseArguments,
  runProductionSmoke,
  startPreviewServer,
  validateObservedRequests,
};
