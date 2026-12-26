#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const buildInfoContract = require('../src/webview/build-info.js');

const REPOSITORY_ROOT = path.resolve(__dirname, '..');
const CANONICAL_ORIGIN = 'https://ledgerboard.app';
const EXPECTED_SHA_PATTERN = /^[0-9a-f]{40}$/;
const RELEASE_TAG_PATTERN = /^v((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))$/;
const SHELL_FILES = [
  '',
  'index.html',
  'diagram/',
  'diagram/index.html',
  'about/',
  'about/index.html',
  'manifest.webmanifest',
  'sw.js',
  'icon-192.png',
  'icon-512.png',
];

function parseArguments(args) {
  let url;
  let directory;
  let expectedSha;
  let releaseTag;
  let preview = false;
  let reportPath;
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
    } else if (argument === '--release-tag') {
      releaseTag = args[index + 1];
      index += 1;
    } else if (argument === '--preview') {
      preview = true;
    } else if (argument === '--report') {
      reportPath = args[index + 1];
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
  if (Number(Boolean(releaseTag)) + Number(preview) !== 1) {
    throw new Error('Provide exactly one of --release-tag or --preview.');
  }
  if (releaseTag && !RELEASE_TAG_PATTERN.test(releaseTag)) {
    throw new Error('--release-tag must use the vX.Y.Z format.');
  }
  if (preview && requireCanonical) {
    throw new Error('A preview build cannot be promoted to the canonical origin.');
  }
  if (reportPath === '') {
    throw new Error('--report needs a file path.');
  }
  const expectedBuild = releaseTag
    ? buildInfoContract.createReleaseBuildInfo({
      tag: releaseTag,
      version: RELEASE_TAG_PATTERN.exec(releaseTag)[1],
      revision: expectedSha,
    })
    : buildInfoContract.createPreviewBuildInfo({ revision: expectedSha });
  const parsedUrl = url ? new URL(url) : null;
  if (parsedUrl && parsedUrl.protocol !== 'https:') {
    throw new Error('The deployed Pages URL must use HTTPS.');
  }
  return {
    directory: directory ? path.resolve(directory) : null,
    expectedBuild,
    expectedSha,
    reportPath: reportPath ? path.resolve(reportPath) : null,
    requireCanonical,
    url: parsedUrl,
  };
}

function canonicalShellPaths(baseUrl) {
  return new Set(SHELL_FILES.map((file) => new URL(file, baseUrl).pathname));
}

function cachedShellPaths(baseUrl, diagramEntry, aboutEntry = false) {
  return new Set(
    SHELL_FILES
      .filter((file) => file !== 'sw.js')
      .filter((file) => diagramEntry || !file.startsWith('diagram/'))
      .filter((file) => aboutEntry || !file.startsWith('about/'))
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

// Compares a build reported by the served shell or worker with the build the
// promotion expected, and names every field that differs.
function compareBuildInfo(source, actual, expected) {
  if (!actual) return [`${source} did not report valid build metadata.`];
  return Object.keys(expected)
    .filter((key) => actual[key] !== expected[key])
    .map((key) => `${source} reports ${key} ${JSON.stringify(actual[key])}, expected ${JSON.stringify(expected[key])}.`);
}

async function readServedBuild(page) {
  return page.evaluate(async () => {
    const documentBuild = (() => {
      const element = globalThis.document.getElementById('ledgerboardBuildInfo');
      try {
        return element ? JSON.parse(element.textContent) : null;
      } catch {
        return null;
      }
    })();
    const worker = globalThis.navigator.serviceWorker.controller;
    const workerBuild = worker
      ? await new Promise((resolve) => {
        const channel = new globalThis.MessageChannel();
        const timer = globalThis.setTimeout(() => resolve(null), 5_000);
        channel.port1.onmessage = (event) => {
          globalThis.clearTimeout(timer);
          resolve(event.data?.type === 'ledgerboard:build-info' ? event.data.build : null);
        };
        worker.postMessage({ type: 'ledgerboard:build-info' }, [channel.port2]);
      })
      : null;
    return { documentBuild, workerBuild };
  });
}

async function checkDocument(page, expectedSha, expectedBuild) {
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
      diagramEntry: Boolean(globalThis.LedgerBoardDiagramGallery
        || globalThis.document.querySelector('#ledgerboardDiagramScripts')?.content
          .querySelector('[data-ledgerboard-module="diagram-gallery"]')),
      aboutEntry: Boolean(globalThis.document.getElementById('marketing') || globalThis.document.getElementById('landingHero')),
      landing: Boolean(globalThis.document.getElementById('landingHero')),
    };
  });
  assert.equal(state.canonical, `${CANONICAL_ORIGIN}/`);
  assert.ok(state.csp.includes("connect-src 'none'")
    || state.csp.includes('connect-src https://graph.microsoft.com https://login.microsoftonline.com https://*.1drv.com https://*.sharepoint.com https://my.microsoftpersonalcontent.com https://www.googleapis.com https://api.ledgerboard.app;'));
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
  assert.deepEqual(new Set(cacheState.paths), cachedShellPaths(new URL(page.url()), state.diagramEntry, state.aboutEntry));
  const served = await readServedBuild(page);
  const validDocument = served.documentBuild
    && buildInfoContract.validateBuildInfo(served.documentBuild).length === 0
    ? served.documentBuild
    : null;
  const validWorker = served.workerBuild
    && buildInfoContract.validateBuildInfo(served.workerBuild).length === 0
    ? served.workerBuild
    : null;
  const mismatches = [
    ...compareBuildInfo('The served document', validDocument, expectedBuild),
    ...compareBuildInfo('The active service worker', validWorker, expectedBuild),
  ];
  assert.deepEqual(mismatches, [], mismatches.join(' '));
  return { document: validDocument, serviceWorker: validWorker, diagramEntry: state.diagramEntry, aboutEntry: state.aboutEntry, landing: state.landing };
}

async function smokePrimaryContext(browser, url, expectedSha, expectedBuild) {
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
    const served = await checkDocument(page, expectedSha, expectedBuild);
    await context.setOffline(true);
    await page.reload({ waitUntil: 'domcontentloaded' });
    const home = await page.locator('#startHome').count() > 0;
    if (home) {
      await page.locator('#startHome').waitFor({ state: 'visible' });
      await page.locator('#appShell').waitFor({ state: 'hidden' });
    } else {
      await page.locator('#welcomePanel').waitFor({ state: 'visible' });
    }
    await page.locator('#ledgerboardOfflineNotice').waitFor({ state: 'visible' });
    if (home) {
      await page.locator('#startNewBoardButton').click();
      await page.locator('#draftBoardHeading').waitFor({ state: 'visible' });
      await page.locator('#quickAddComposer textarea').waitFor({ state: 'visible' });
      await page.locator('#quickAddComposer textarea').fill('Offline production ticket');
      await page.locator('#quickAddComposer textarea').press('Enter');
      await page.locator('[data-card-id="AO-001"]').waitFor({ state: 'visible' });
      assert.ok((await page.locator('[data-card-id="AO-001"]').textContent()).includes('Offline production ticket'));
      await page.locator('#startHomeLink').click();
      await page.locator('#startHome').waitFor({ state: 'visible' });
    }
    if (served.diagramEntry) {
      await page.goto(new URL('diagram/', url).href, { waitUntil: 'domcontentloaded' });
      await page.locator('#diagramsView').waitFor({ state: 'visible' });
      assert.equal(await page.locator('link[rel="canonical"]').getAttribute('href'), `${CANONICAL_ORIGIN}/diagram/`);
    }
    if (served.aboutEntry) {
      await page.goto(new URL('about/', url).href, { waitUntil: 'domcontentloaded' });
      if (served.landing) {
        await page.locator('#startHome').waitFor({ state: 'visible' });
        await page.locator('#startWelcome').waitFor({ state: 'visible' });
        assert.equal(await page.title(), 'LedgerBoard · Put the diagram on the ticket.');
        assert.equal(await page.locator('link[rel="canonical"]').getAttribute('href'), `${CANONICAL_ORIGIN}/`);
      } else {
        await page.locator('#marketing').waitFor({ state: 'visible' });
        await page.locator('#site-title').waitFor({ state: 'visible' });
        assert.equal(await page.title(), 'LedgerBoard · Why LedgerBoard');
        assert.equal(await page.locator('link[rel="canonical"]').getAttribute('href'), `${CANONICAL_ORIGIN}/about/`);
      }
    }
    await context.setOffline(false);
    return { findings: validateObservedRequests(url, observed), served };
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
    const home = await page.locator('#startHome').count() > 0;
    let importAction = '#importBoardFilesButton';
    if (home) {
      await page.locator('#startHome').waitFor({ state: 'visible' });
      const folder = page.locator('#startOpenFolderButton');
      const project = page.locator('#projectPlaceDialog');
      if (await project.count()) {
        await page.locator('#landingOpenMenuButton').click();
        await project.waitFor({ state: 'visible' });
        assert.equal(await page.locator('#projectPlaceTitle').textContent(), 'Open a project');
        await page.locator('#projectPlaceComputer').click();
        await page.locator('#projectPlaceMessage').waitFor({ state: 'visible' });
        assert.match(await page.locator('#projectPlaceMessage').textContent(), /Works in Chrome and Edge/);
        await page.locator('#projectPlaceClose').click();
        await project.waitFor({ state: 'hidden' });
        const board = page.locator('#startBoardLink');
        const app = page.locator('#landingOpenApp');
        if (await board.isVisible()) await board.click();
        else if (await app.isVisible()) await app.click();
      } else if (await folder.count()) {
        const menu = page.locator('#landingOpenMenuButton');
        if (await menu.count() && !await folder.isVisible()) await menu.click();
        await folder.click();
        await page.locator('#startFolderPane').waitFor({ state: 'visible' });
        await page.locator('#startFolderUnavailable').waitFor({ state: 'visible' });
        await page.locator('#startImportFilesButton').waitFor({ state: 'visible' });
        importAction = '#startImportFilesButton';
      } else if (await page.locator('#startImportFilesButton').isVisible()) {
        importAction = '#startImportFilesButton';
      } else {
        const board = page.locator('#startBoardLink');
        const app = page.locator('#landingOpenApp');
        if (await board.isVisible()) await board.click();
        else if (await app.isVisible()) await app.click();
      }
    }
    if (importAction === '#importBoardFilesButton') await page.locator('#fallbackImportActions').waitFor({ state: 'visible' });
    const chooserPromise = page.waitForEvent('filechooser');
    await page.locator(importAction).click();
    const chooser = await chooserPromise;
    await chooser.setFiles([
      { name: 'BOARD.md', mimeType: 'text/markdown', buffer: Buffer.from(bundle.boardSource) },
      { name: 'KANBAN-CONFIG.md', mimeType: 'text/markdown', buffer: Buffer.from(bundle.configSource) },
      { name: 'KANBAN-HISTORY.md', mimeType: 'text/markdown', buffer: Buffer.from(bundle.historySource) },
    ]);
    await page.locator('#welcomePanel').waitFor({ state: 'hidden' });
    await page.locator('#boardView').waitFor({ state: 'visible' });
    if (home) await page.locator('#startHome').waitFor({ state: 'hidden' });
    await page.locator('[data-card-id="AO-001"]').click();
    await page.locator('#cardTitle').fill('Synthetic production smoke');
    await page.locator('#cardPanelClose').click();
    assert.ok((await page.locator('[data-card-id="AO-001"]').textContent()).includes('Synthetic production smoke'));
    await page.locator('#saveButton').click();
    await page.locator('#saveReviewDialog').waitFor({ state: 'visible' });
    await page.locator('#replaceReviewedButton').click();
    await page.waitForFunction(() => {
      const label = globalThis.document.querySelector('#saveStateLabel');
      return label?.textContent === 'Saved in this tab';
    });
    if (await page.locator('#boardActionsToggle').count()) {
      await page.locator('#boardActionsToggle').click();
      await page.locator('#boardActionsMenu').waitFor({ state: 'visible' });
    }
    const downloadPromise = page.waitForEvent('download');
    await page.locator('#exportBundleButton').click();
    const download = await downloadPromise;
    assert.equal(download.suggestedFilename(), 'ledgerboard-board-bundle.zip');
    assert.equal(await download.failure(), null);
    return validateObservedRequests(url, observed);
  } finally {
    await context.close();
  }
}

async function runProductionSmoke({
  directory,
  expectedBuild,
  expectedSha,
  reportPath,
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
    const primary = await smokePrimaryContext(browser, targetUrl, expectedSha, expectedBuild);
    const fallbackFindings = await smokeFallbackContext(browser, targetUrl);
    assert.deepEqual([...primary.findings, ...fallbackFindings], []);
    const result = {
      expectedSha,
      served: primary.served,
      url: targetUrl.href,
    };
    if (reportPath) {
      fs.writeFileSync(reportPath, `${JSON.stringify({
        channel: primary.served.document.channel,
        releaseUrl: primary.served.document.releaseUrl,
        revision: primary.served.document.revision,
        serviceWorker: primary.served.serviceWorker,
        url: targetUrl.href,
        version: primary.served.document.version,
      }, null, 2)}\n`);
    }
    return result;
  } finally {
    await browser.close();
    await preview?.close();
  }
}

async function main() {
  try {
    const options = parseArguments(process.argv.slice(2));
    const result = await runProductionSmoke(options);
    const build = result.served.document;
    console.log(
      `Pages production smoke passed: ${buildInfoContract.describeBuild(build)} `
        + `(${build.channel}, revision ${build.revision}), URL ${result.url}, isolated browser contexts.`,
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
  cachedShellPaths,
  compareBuildInfo,
  parseArguments,
  runProductionSmoke,
  smokeFallbackContext,
  smokePrimaryContext,
  startPreviewServer,
  validateObservedRequests,
};
