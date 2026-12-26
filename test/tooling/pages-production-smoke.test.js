const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const {
  canonicalShellPaths,
  cachedShellPaths,
  compareBuildInfo,
  parseArguments,
  smokeFallbackContext,
  smokePrimaryContext,
  validateObservedRequests,
} = require('../../scripts/check-pages-production.js');
const { repositoryPath } = require('../helpers/repository.js');
const buildInfo = require('../../src/webview/build-info.js');

function fakeSmoke({ home = true, diagramEntry = true, aboutEntry = home && diagramEntry, lazyDiagram = home, landing = home, menu = true, folderAction = true, directImport = false, projectDialog = false } = {}) {
  const url = new URL('https://ledgerboard.app/');
  const expectedSha = 'a'.repeat(40);
  const expectedBuild = buildInfo.createPreviewBuildInfo({ revision: expectedSha });
  const exists = new Set([
    '#appShell', '#welcomePanel', '#fallbackImportActions', '#importBoardFilesButton',
    '#importBoardFilesInput', '#boardView', '#ledgerboardOfflineNotice', '#diagramsView',
    '#studioHome', '#cardDialog', '#cardTitle', '#cardPanelClose', '#saveButton',
    '#saveReviewDialog', '#replaceReviewedButton', '#saveStateLabel', '#exportBundleButton',
    '#quickAddComposer textarea', '[data-card-id="AO-001"]', 'link[rel="canonical"]',
  ]);
  const visible = new Set(home ? [] : ['#appShell', '#welcomePanel', '#fallbackImportActions', '#importBoardFilesButton']);
  const homeSelectors = [
    '#startHome', '#startNewBoardButton', '#startHomeLink', '#startBoardLink',
    '#startGuideDialog', '#startFolderPane', '#startFolderUnavailable', '#startImportFilesButton',
    '#draftBoardHeading',
  ];
  if (home) {
    homeSelectors.forEach((selector) => exists.add(selector));
    exists.add('#boardActionsToggle');
    exists.add('#boardActionsMenu');
    visible.add('#startHome');
    visible.add('#startNewBoardButton');
    if (menu) {
      exists.add('#landingOpenApp');
      visible.add('#landingOpenApp');
    } else visible.add('#startBoardLink');
    if (folderAction) {
      exists.add('#startOpenFolderButton');
      if (!menu) visible.add('#startOpenFolderButton');
    }
    if (directImport) visible.add('#startImportFilesButton');
    if (menu) {
      exists.add('#landingOpenMenuButton');
      exists.add('#landingOpenMenu');
      visible.add('#landingOpenMenuButton');
    }
    if (projectDialog) {
      for (const selector of ['#projectPlaceDialog', '#projectPlaceTitle', '#projectPlaceComputer', '#projectPlaceMessage', '#projectPlaceClose']) exists.add(selector);
    }
  }
  if (aboutEntry) {
    exists.add(landing ? '#landingHero' : '#marketing');
    exists.add(landing ? '#startWelcome' : '#site-title');
  }
  const calls = [];
  const events = new Map();
  const listeners = new Map();
  const pendingRequests = [];
  let closed = false;
  let offline = false;
  let draft = false;
  let saved = false;
  let title = '';
  let draftTitle = '';
  let selectedFiles = null;
  const card = '[data-card-id="AO-001"]';
  const context = {
    on: (name, listener) => {
      assert.equal(name, 'request');
      listeners.set(name, listener);
      pendingRequests.splice(0).forEach((request) => listener(request));
    },
    addInitScript: async () => undefined,
    setOffline: async (value) => {
      offline = value;
      if (value) visible.add('#ledgerboardOfflineNotice');
      else visible.delete('#ledgerboardOfflineNotice');
    },
    newPage: async () => page,
    close: async () => { closed = true; },
  };
  const page = {
    url: () => url.href,
    title: async () => visible.has('#landingHero') ? 'LedgerBoard · Put the diagram on the ticket.' : visible.has('#marketing') ? 'LedgerBoard · Why LedgerBoard' : 'LedgerBoard',
    goto: async (target) => {
      calls.push(['goto', target]);
      if (target.endsWith('/diagram/')) {
        visible.add('#diagramsView');
        visible.add('#studioHome');
      }
      if (target.endsWith('/about/')) {
        visible.add(landing ? '#landingHero' : '#marketing');
        visible.add(landing ? '#startWelcome' : '#site-title');
      }
      return { ok: () => true, status: () => 200 };
    },
    reload: async () => {
      calls.push(['reload', offline]);
      assert.equal(offline, true);
    },
    evaluate: async (callback) => {
      const source = callback.toString();
      if (source.includes('externalResources')) {
        return {
          canonical: 'https://ledgerboard.app/',
          csp: "connect-src 'none'; manifest-src 'self'; worker-src 'self';",
          externalResources: [],
          manifest: './manifest.webmanifest',
          diagramEntry: diagramEntry && (!lazyDiagram || source.includes('ledgerboardDiagramScripts')),
          aboutEntry: aboutEntry && (landing ? source.includes('landingHero') : source.includes('marketing')),
          landing: landing && source.includes('landingHero'),
        };
      }
      if (source.includes('navigator.serviceWorker.ready')) return undefined;
      if (source.includes('caches.keys')) {
        return { names: [`ledgerboard-app-v1-${expectedSha}`], paths: [...cachedShellPaths(url, diagramEntry, aboutEntry)].sort() };
      }
      if (source.includes('ledgerboardBuildInfo')) return { documentBuild: expectedBuild, workerBuild: expectedBuild };
      assert.fail(`Unexpected page evaluation: ${source}`);
    },
    waitForFunction: async (callback) => {
      if (callback.toString().includes('serviceWorker.controller')) return;
      assert.match(callback.toString(), /saveStateLabel/);
      assert.equal(saved, true, 'The reviewed save must finish before export.');
    },
    waitForEvent: (type) => {
      calls.push(['event', type]);
      return new Promise((resolve) => events.set(type, resolve));
    },
    locator: (selector) => ({
      count: async () => Number(exists.has(selector)),
      isVisible: async () => visible.has(selector),
      getAttribute: async (name) => {
        assert.equal(selector, 'link[rel="canonical"]');
        assert.equal(name, 'href');
        return `https://ledgerboard.app/${visible.has('#landingHero') ? '' : visible.has('#marketing') ? 'about/' : 'diagram/'}`;
      },
      textContent: async () => selector === card ? title || draftTitle
        : selector === '#projectPlaceTitle' ? 'Open a project'
          : selector === '#projectPlaceMessage' ? 'Works in Chrome and Edge. You can open a project from OneDrive or GitHub here.' : '',
      waitFor: async ({ state = 'visible' } = {}) => {
        calls.push(['wait', selector, state]);
        assert.equal(visible.has(selector), state === 'visible', `${selector} must be ${state}`);
      },
      click: async () => {
        calls.push(['click', selector]);
        assert.ok(visible.has(selector), `${selector} must be visible when clicked`);
        if (selector === '#startNewBoardButton') {
          draft = true;
          visible.delete('#startHome');
          visible.add('#appShell');
          visible.add('#boardView');
          visible.add('#draftBoardHeading');
          visible.add('#startHomeLink');
          visible.add('#quickAddComposer textarea');
        } else if (selector === '#startHomeLink') {
          assert.equal(draft, true);
          visible.delete('#appShell');
          visible.delete('#boardView');
          visible.delete('#draftBoardHeading');
          visible.delete('#startHomeLink');
          visible.add('#startHome');
        } else if (selector === '#landingOpenMenuButton') {
          if (projectDialog) {
            for (const element of ['#projectPlaceDialog', '#projectPlaceTitle', '#projectPlaceComputer', '#projectPlaceClose']) visible.add(element);
          } else {
            visible.add('#landingOpenMenu');
            visible.add('#startOpenFolderButton');
          }
        } else if (selector === '#projectPlaceComputer') {
          visible.add('#projectPlaceMessage');
        } else if (selector === '#projectPlaceClose') {
          for (const element of ['#projectPlaceDialog', '#projectPlaceTitle', '#projectPlaceComputer', '#projectPlaceMessage', '#projectPlaceClose']) visible.delete(element);
        } else if (selector === '#startBoardLink' || selector === '#landingOpenApp') {
          visible.delete('#startHome');
          visible.add('#appShell');
          visible.add('#welcomePanel');
          visible.add('#fallbackImportActions');
          visible.add('#importBoardFilesButton');
        } else if (selector === '#startOpenFolderButton') {
          visible.add('#startGuideDialog');
          visible.add('#startFolderPane');
          visible.add('#startFolderUnavailable');
          visible.add('#startImportFilesButton');
        } else if (selector === '#boardActionsToggle') {
          visible.add('#boardActionsMenu');
          visible.add('#exportBundleButton');
        } else if (['#startImportFilesButton', '#importBoardFilesButton'].includes(selector)) {
          const resolve = events.get('filechooser');
          assert.ok(resolve, 'The explicit import action must open a file chooser.');
          resolve({ setFiles: async (files) => {
            selectedFiles = files;
            visible.delete('#startHome');
            visible.delete('#startGuideDialog');
            visible.delete('#startFolderPane');
            visible.delete('#startFolderUnavailable');
            visible.delete('#startImportFilesButton');
            visible.delete('#welcomePanel');
            visible.delete('#fallbackImportActions');
            visible.add('#appShell');
            visible.add('#boardView');
            visible.add(card);
            visible.add('#saveButton');
            if (home) visible.add('#boardActionsToggle');
            else visible.add('#exportBundleButton');
          } });
        } else if (selector === card) {
          visible.add('#cardDialog');
          visible.add('#cardTitle');
          visible.add('#cardPanelClose');
        } else if (selector === '#cardPanelClose') {
          visible.delete('#cardDialog');
        } else if (selector === '#saveButton') {
          assert.equal(title, 'Synthetic production smoke');
          visible.add('#saveReviewDialog');
          visible.add('#replaceReviewedButton');
        } else if (selector === '#replaceReviewedButton') {
          saved = true;
          visible.delete('#saveReviewDialog');
        } else if (selector === '#exportBundleButton') {
          assert.equal(saved, true);
          if (home) assert.ok(visible.has('#boardActionsMenu'), 'Export must be opened from the board actions menu.');
          events.get('download')({ suggestedFilename: () => 'ledgerboard-board-bundle.zip', failure: async () => null });
        }
      },
      fill: async (value) => {
        calls.push(['fill', selector, value]);
        if (selector === '#quickAddComposer textarea') {
          assert.ok(visible.has(selector));
          draftTitle = value;
        } else {
          assert.equal(selector, '#cardTitle');
          assert.ok(visible.has('#cardDialog'));
          title = value;
        }
      },
      press: async (key) => {
        calls.push(['press', selector, key]);
        assert.equal(selector, '#quickAddComposer textarea');
        assert.equal(key, 'Enter');
        assert.equal(draftTitle, 'Offline production ticket');
        visible.add(card);
      },
    }),
  };
  return {
    browser: { newContext: async () => context },
    calls,
    expectedBuild,
    expectedSha,
    url,
    selectedFiles: () => selectedFiles,
    closed: () => closed,
    request: (value) => {
      const request = {
        method: () => value.method,
        postData: () => value.postData,
        url: () => value.url,
      };
      const listener = listeners.get('request');
      if (listener) listener(request);
      else pendingRequests.push(request);
    },
  };
}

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
    '/about/',
    '/about/index.html',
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
  assert.deepEqual(validateObservedRequests(baseUrl, [
    { method: 'GET', postData: 'private board', url: 'https://ledgerboard.app/' },
  ]), ['request body sent by the Pages app']);
});

test('production smoke caches diagram routes only when the rollback build supplied that entry', () => {
  const baseUrl = new URL('https://ledgerboard.app/');
  assert.deepEqual(cachedShellPaths(baseUrl, false), new Set([
    '/', '/index.html', '/manifest.webmanifest', '/icon-192.png', '/icon-512.png',
  ]));
  assert.deepEqual(cachedShellPaths(baseUrl, true, true), new Set([
    '/', '/index.html', '/about/', '/about/index.html', '/diagram/', '/diagram/index.html', '/manifest.webmanifest', '/icon-192.png', '/icon-512.png',
  ]));
  assert.deepEqual(cachedShellPaths(baseUrl, true, false), new Set([
    '/', '/index.html', '/diagram/', '/diagram/index.html', '/manifest.webmanifest', '/icon-192.png', '/icon-512.png',
  ]));
});

test('production smoke reaches current Home and a real Board action while offline', async () => {
  const fake = fakeSmoke();
  const result = await smokePrimaryContext(fake.browser, fake.url, fake.expectedSha, fake.expectedBuild);
  assert.deepEqual(result.findings, []);
  assert.equal(result.served.diagramEntry, true);
  assert.deepEqual(fake.calls.filter(([action]) => action === 'wait'), [
    ['wait', '#startHome', 'visible'],
    ['wait', '#appShell', 'hidden'],
    ['wait', '#ledgerboardOfflineNotice', 'visible'],
    ['wait', '#draftBoardHeading', 'visible'],
    ['wait', '#quickAddComposer textarea', 'visible'],
    ['wait', '[data-card-id="AO-001"]', 'visible'],
    ['wait', '#startHome', 'visible'],
    ['wait', '#diagramsView', 'visible'],
    ['wait', '#startHome', 'visible'],
    ['wait', '#startWelcome', 'visible'],
  ]);
  assert.ok(fake.calls.some(([action, target]) => action === 'click' && target === '#startNewBoardButton'));
  assert.ok(fake.calls.some(([action, target, value]) => action === 'fill' && target === '#quickAddComposer textarea' && value === 'Offline production ticket'));
  assert.ok(fake.calls.some(([action, target, value]) => action === 'press' && target === '#quickAddComposer textarea' && value === 'Enter'));
  assert.ok(fake.calls.some(([action, target]) => action === 'click' && target === '#startHomeLink'));
  assert.ok(fake.calls.some(([action, target]) => action === 'goto' && target === 'https://ledgerboard.app/diagram/'));
  assert.ok(fake.calls.some(([action, target]) => action === 'goto' && target === 'https://ledgerboard.app/about/'));
  assert.equal(fake.closed(), true);
});

test('production smoke recognizes a lazy diagram route before Studio is opened', async () => {
  const fake = fakeSmoke({ lazyDiagram: true });
  await smokePrimaryContext(fake.browser, fake.url, fake.expectedSha, fake.expectedBuild);
  assert.ok(fake.calls.some(([action, target]) => action === 'goto' && target === 'https://ledgerboard.app/diagram/'));
});

test('production smoke keeps the old About route and canonical for rollback builds', async () => {
  const fake = fakeSmoke({ landing: false });
  const result = await smokePrimaryContext(fake.browser, fake.url, fake.expectedSha, fake.expectedBuild);
  assert.equal(result.served.landing, false);
  assert.ok(fake.calls.some(([action, target]) => action === 'wait' && target === '#marketing'));
  assert.ok(fake.calls.some(([action, target]) => action === 'wait' && target === '#site-title'));
});

test('production smoke skips the about shell when rolling back to a release that predates it', async () => {
  const fake = fakeSmoke({ home: true, diagramEntry: true, aboutEntry: false });
  const result = await smokePrimaryContext(fake.browser, fake.url, fake.expectedSha, fake.expectedBuild);
  assert.equal(result.served.aboutEntry, false);
  assert.equal(fake.calls.some(([action, target]) => action === 'goto' && target === 'https://ledgerboard.app/about/'), false);
});

test('production smoke keeps legacy welcome and optional diagram entry for rollback builds', async () => {
  for (const diagramEntry of [true, false]) {
    const fake = fakeSmoke({ home: false, diagramEntry });
    const result = await smokePrimaryContext(fake.browser, fake.url, fake.expectedSha, fake.expectedBuild);
    assert.deepEqual(result.findings, []);
    assert.equal(result.served.diagramEntry, diagramEntry);
    assert.ok(fake.calls.some(([action, target, state]) => action === 'wait' && target === '#welcomePanel' && state === 'visible'));
    assert.ok(fake.calls.some(([action, target]) => action === 'wait' && target === '#ledgerboardOfflineNotice'));
    assert.equal(fake.calls.some(([action, target]) => action === 'goto' && target === 'https://ledgerboard.app/diagram/'), diagramEntry);
    assert.equal(fake.closed(), true);
  }
});

test('production smoke reports forbidden requests from each isolated context', async () => {
  for (const fallback of [false, true]) {
    const fake = fakeSmoke({ home: false });
    const request = { method: 'GET', postData: 'private board', url: 'https://analytics.example/collect' };
    const run = fallback
      ? smokeFallbackContext(fake.browser, fake.url)
      : smokePrimaryContext(fake.browser, fake.url, fake.expectedSha, fake.expectedBuild);
    fake.request(request);
    const result = await run;
    assert.deepEqual(fallback ? result : result.findings, [
      'unexpected origin request', 'request body sent by the Pages app', 'unexpected path request',
    ]);
    assert.equal(fake.closed(), true);
  }
});

test('production fallback imports through the visible current or legacy action and explicitly edits and exports', async () => {
  for (const { home, menu, folderAction, directImport } of [
    { home: true, menu: true, folderAction: true },
    { home: true, menu: false, folderAction: true },
    { home: true, menu: true, folderAction: false },
    { home: true, menu: false, folderAction: false },
    { home: true, menu: true, folderAction: false, directImport: true },
    { home: false },
  ]) {
    const fake = fakeSmoke({ home, menu, folderAction, directImport });
    assert.deepEqual(await smokeFallbackContext(fake.browser, fake.url), []);
    assert.deepEqual(fake.selectedFiles().map(({ name, mimeType, buffer }) => [name, mimeType, Buffer.isBuffer(buffer)]), [
      ['BOARD.md', 'text/markdown', true],
      ['KANBAN-CONFIG.md', 'text/markdown', true],
      ['KANBAN-HISTORY.md', 'text/markdown', true],
    ]);
    assert.match(fake.selectedFiles()[0].buffer.toString(), /AO-001/);
    const importAction = home && (folderAction || directImport) ? '#startImportFilesButton' : '#importBoardFilesButton';
    const importIndex = fake.calls.findIndex(([action, target]) => action === 'click' && target === importAction);
    assert.ok(importIndex >= 0);
    assert.deepEqual(fake.calls[importIndex - 1], ['event', 'filechooser']);
    if (home && folderAction) {
      if (menu) {
        const menuIndex = fake.calls.findIndex(([action, target]) => action === 'click' && target === '#landingOpenMenuButton');
        const folderIndex = fake.calls.findIndex(([action, target]) => action === 'click' && target === '#startOpenFolderButton');
        assert.ok(menuIndex >= 0 && folderIndex > menuIndex, 'Folder must be chosen after opening Open your own.');
      } else {
        assert.equal(fake.calls.some(([action, target]) => action === 'click' && target === '#landingOpenMenuButton'), false);
      }
      assert.ok(fake.calls.some(([action, target]) => action === 'click' && target === '#startOpenFolderButton'));
      assert.ok(fake.calls.some(([action, target, state]) => action === 'wait' && target === '#startFolderUnavailable' && state === 'visible'));
      assert.ok(fake.calls.some(([action, target, state]) => action === 'wait' && target === '#startHome' && state === 'hidden'));
      const actions = fake.calls.findIndex(([action, target]) => action === 'click' && target === '#boardActionsToggle');
      const exportIndex = fake.calls.findIndex(([action, target]) => action === 'click' && target === '#exportBundleButton');
      assert.ok(actions >= 0 && exportIndex > actions);
    } else if (directImport) {
      assert.equal(fake.calls.some(([action, target]) => action === 'click' && target === '#landingOpenApp'), false);
      assert.ok(fake.calls.some(([action, target, state]) => action === 'wait' && target === '#startHome' && state === 'hidden'));
      assert.ok(fake.calls.some(([action, target]) => action === 'click' && target === '#boardActionsToggle'));
    } else {
      if (home) assert.ok(fake.calls.some(([action, target]) => action === 'click' && target === (menu ? '#landingOpenApp' : '#startBoardLink')));
      assert.ok(fake.calls.some(([action, target, state]) => action === 'wait' && target === '#fallbackImportActions' && state === 'visible'));
    }
    assert.ok(fake.calls.some(([action, target, state]) => action === 'wait' && target === '#welcomePanel' && state === 'hidden'));
    assert.ok(fake.calls.some(([action, target, state]) => action === 'wait' && target === '#boardView' && state === 'visible'));
    assert.ok(fake.calls.some(([action, target, value]) => action === 'fill' && target === '#cardTitle' && value === 'Synthetic production smoke'));
    assert.ok(fake.calls.some(([action, target, state]) => action === 'wait' && target === '#saveReviewDialog' && state === 'visible'));
    assert.ok(fake.calls.some(([action, target]) => action === 'click' && target === '#replaceReviewedButton'));
    assert.ok(fake.calls.some(([action, target]) => action === 'click' && target === '#exportBundleButton'));
    assert.ok(fake.calls.some(([action, target]) => action === 'event' && target === 'download'));
    assert.equal(fake.closed(), true);
  }
});

test('production fallback opens the project dialog and imports from the board when folder access is unavailable', async () => {
  const fake = fakeSmoke({ projectDialog: true });
  assert.deepEqual(await smokeFallbackContext(fake.browser, fake.url), []);
  const clicked = fake.calls.filter(([action]) => action === 'click').map(([, target]) => target);
  assert.deepEqual(clicked.slice(0, 5), ['#landingOpenMenuButton', '#projectPlaceComputer', '#projectPlaceClose', '#landingOpenApp', '#importBoardFilesButton']);
  assert.equal(clicked.includes('#startOpenFolderButton'), false);
  assert.ok(fake.calls.some(([action, target, state]) => action === 'wait' && target === '#projectPlaceDialog' && state === 'hidden'));
  assert.ok(fake.calls.some(([action, target, state]) => action === 'wait' && target === '#fallbackImportActions' && state === 'visible'));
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
