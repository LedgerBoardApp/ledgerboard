/**
 * Static webview harness.
 *
 * Serves the generated self-contained `media/index.html` with an in-browser
 * `acquireVsCodeApi` stub injected. Every page
 * load gets its own fresh copy of the fixture bundle held in browser memory,
 * so specs never share state and can run in parallel.
 */

import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { SCENARIOS, createBundle } from './bundle.mjs';
import { mockDiagramDrive } from '../../fixtures/diagram-drive-fixture.mjs';
import { diagramDriveKind } from '../../../src/webview/diagram-drive-versions.mjs';

const harnessRoot = dirname(fileURLToPath(import.meta.url));
const repositoryRoot = join(harnessRoot, '..', '..', '..');
const mediaRoot = join(repositoryRoot, 'media');
const require = createRequire(import.meta.url);
const model = require(join(repositoryRoot, 'src', 'webview', 'board-model.js'));
const { createPagesArtifact } = require(join(repositoryRoot, 'scripts', 'pages-site.js'));
const { buildWebviewHtml } = require(join(repositoryRoot, 'scripts', 'build-webview.js'));
const buildInfo = require(join(repositoryRoot, 'src', 'webview', 'build-info.js'));
const headRevision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repositoryRoot, encoding: 'utf8' }).trim();
const packageVersion = JSON.parse(readFileSync(join(repositoryRoot, 'package.json'), 'utf8')).version;

function artifactMap(options) {
  return new Map(createPagesArtifact(options).map((asset) => [asset.name, asset.content]));
}

// /pwa/ serves the default untagged preview; /pwa-release/ serves the same
// shell stamped as a synthetic release, so specs see both identities.
const pagesArtifacts = new Map([
  ['/pwa/', artifactMap()],
  ['/pwa-release/', artifactMap({
    buildInfo: buildInfo.createReleaseBuildInfo({ version: '9.8.7', revision: headRevision }),
  })],
]);

// /pwa-swap/<id>/ is a two-build fixture: a spec chooses which build the scope
// serves, then swaps it to install a real replacement service worker. Each
// build gets its own cache name, as distinct deployed commits would.
const SWAP_PREFIX = '/pwa-swap/';
const SWAP_BUILDS = new Map([
  ['release-9.8.6', () => buildInfo.createReleaseBuildInfo({ version: '9.8.6', revision: headRevision })],
  ['release-9.8.7', () => buildInfo.createReleaseBuildInfo({ version: '9.8.7', revision: headRevision })],
  ['release-9.8.7-rebuilt', () => buildInfo.createReleaseBuildInfo({ version: '9.8.7', revision: headRevision })],
  ['release-9.9.0', () => buildInfo.createReleaseBuildInfo({ version: '9.9.0', revision: headRevision })],
  ['preview', () => buildInfo.createPreviewBuildInfo({ revision: headRevision })],
  ['legacy', () => buildInfo.createReleaseBuildInfo({ version: '9.9.1', revision: headRevision })],
  ['draw-era', () => buildInfo.createReleaseBuildInfo({ version: '9.8.5', revision: headRevision })],
]);
// A worker shaped like the releases that served the retired Draw entry page:
// it precaches /draw/ and /draw/index.html beside the board shell.
const BOARD_SHELL_ENTRY = "  './index.html',\n";
const DRAW_ERA_SHELL_ENTRIES = `${BOARD_SHELL_ENTRY}  './draw/',\n  './draw/index.html',\n`;
const LEGACY_BUILD_REPLY = "event.ports[0]?.postMessage({ type: 'ledgerboard:build-info', build: BUILD_INFO });";
const swapArtifacts = new Map();
const swapSelections = new Map();

function swapArtifact(key) {
  if (!swapArtifacts.has(key)) {
    const create = SWAP_BUILDS.get(key);
    if (!create) throw new Error(`Unknown swap build: ${key}`);
    const artifact = artifactMap({ buildInfo: create() });
    let worker = artifact.get('sw.js').toString('utf8');
    const cacheName = `ledgerboard-app-v1-${headRevision}`;
    if (!worker.includes(cacheName)) throw new Error('The swap fixture could not find the worker cache name.');
    worker = worker.replace(cacheName, `${cacheName}-${key}`);
    if (key === 'legacy') {
      // A worker deployed before build metadata existed never answers the request.
      if (!worker.includes(LEGACY_BUILD_REPLY)) throw new Error('The swap fixture could not strip the build reply.');
      worker = worker.replace(LEGACY_BUILD_REPLY, '');
    }
    if (key === 'draw-era') {
      if (!worker.includes(BOARD_SHELL_ENTRY)) throw new Error('The swap fixture could not find the board shell entry.');
      worker = worker.replace(BOARD_SHELL_ENTRY, DRAW_ERA_SHELL_ENTRIES);
      artifact.set('draw/', artifact.get('index.html'));
      artifact.set('draw/index.html', artifact.get('index.html'));
    }
    artifact.set('sw.js', Buffer.from(worker, 'utf8'));
    swapArtifacts.set(key, artifact);
  }
  return swapArtifacts.get(key);
}

function selectSwapBuild(url) {
  const id = url.searchParams.get('id') ?? '';
  const key = url.searchParams.get('build') ?? '';
  if (!/^[\w-]{1,80}$/.test(id) || !SWAP_BUILDS.has(key)) {
    return false;
  }
  swapArtifact(key);
  swapSelections.set(id, key);
  return true;
}

const NONCE = 'ledgerboard-webview-harness';
const INLINE_NONCE = 'bGVkZ2VyYm9hcmQ';

function renderHtml(scenario, { installedExtension = false, driveVersions = false, cardCount = 0 } = {}) {
  let template = readFileSync(join(mediaRoot, 'index.html'), 'utf8');
  if (driveVersions) {
    const markup = buildWebviewHtml({ mockDiagramDrive: true });
    const broker = `<script nonce="${INLINE_NONCE}">
      (() => {
        const diagramDriveKind = ${JSON.stringify(diagramDriveKind)};
        class DiagramDriveError {
          constructor(code) { return new window.LedgerBoardDiagram.DiagramDriveError(code); }
        }
        const mock = (${mockDiagramDrive.toString()})();
        window.ledgerboardDriveHarness = mock;
        let host;
        Object.defineProperty(window, 'LedgerBoardDiagramDriveHost', {
          configurable: true,
          get() {
            if (!window.LedgerBoardDiagram) return undefined;
            return host ??= window.LedgerBoardDiagram.createDiagramDriveHost(mock.broker);
          },
        });
      })();
    </script>`;
    template = markup.replace(/(<template id="ledgerboardDiagramScripts">)/, `${broker}$1`);
  }
  if (scenario === 'standalone') {
    return template;
  }
  const bundle = createBundle(model, scenario, { cardCount });
  const bundleTag = `<script type="application/json" id="harnessBundle" nonce="${NONCE}">`
    + `${JSON.stringify(bundle).replaceAll('<', '\\u003c')}</script>`;
  const clientSource = readFileSync(join(harnessRoot, 'client.js'), 'utf8')
    .replaceAll('</script', '<\\/script');
  const clientTag = `<script nonce="${NONCE}">\n${clientSource}\n</script>`;

  const html = template
    .replaceAll(INLINE_NONCE, NONCE)
    .replace(/(<body[^>]*data-ledgerboard-host=")site(")/, '$1vscode$2')
    .replace('<!-- LEDGERBOARD_HOST -->', `${bundleTag}\n    ${clientTag}`);
  // Mirrors src/buildInfo.ts for a Marketplace or VSIX installation.
  return installedExtension
    ? buildInfo.stampBuildInfoDocument(html, buildInfo.createReleaseBuildInfo({ version: packageVersion }))
    : html;
}

function send(res, status, contentType, body) {
  res.writeHead(status, {
    'Cache-Control': 'no-store',
    'Content-Type': contentType,
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function sendPagesArtifact(res, artifacts, prefix, pathname) {
  const relative = pathname.slice(prefix.length);
  const requested = artifacts.has(relative) ? relative : pathname.endsWith('/') ? `${relative}index.html` : relative;
  const content = artifacts.get(requested);
  if (!content) {
    const errorPage = artifacts.get('404.html');
    send(res, 404, errorPage ? 'text/html; charset=utf-8' : 'text/plain; charset=utf-8', errorPage ?? 'Not found');
    return;
  }
  const contentTypes = new Map([
    ['index.html', 'text/html; charset=utf-8'],
    ['manifest.webmanifest', 'application/manifest+json; charset=utf-8'],
    ['sw.js', 'text/javascript; charset=utf-8'],
    ['icon-192.png', 'image/png'],
    ['icon-512.png', 'image/png'],
    ['social.png', 'image/png'],
  ]);
  const html = requested.endsWith('/') || requested.endsWith('.html');
  send(res, 200, contentTypes.get(requested) ?? (html ? 'text/html; charset=utf-8' : 'application/octet-stream'), content);
}

function handleRequest(req, res, pagesRoot = false) {
  try {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (pagesRoot) {
      const pathname = ['/about', '/diagram'].includes(url.pathname) ? `${url.pathname}/` : url.pathname;
      sendPagesArtifact(res, pagesArtifacts.get('/pwa/'), '/', pathname);
      return;
    }
    if (url.pathname === '/__harness/pwa-swap') {
      if (req.method !== 'POST' || !selectSwapBuild(url)) {
        send(res, 400, 'text/plain; charset=utf-8', 'Choose a known swap id and build');
        return;
      }
      send(res, 204, 'text/plain; charset=utf-8', '');
      return;
    }
    if (url.pathname.startsWith(SWAP_PREFIX)) {
      const id = url.pathname.slice(SWAP_PREFIX.length).split('/')[0];
      const selected = swapSelections.get(id);
      if (!selected) {
        send(res, 404, 'text/plain; charset=utf-8', 'Not found');
        return;
      }
      sendPagesArtifact(res, swapArtifact(selected), `${SWAP_PREFIX}${id}/`, url.pathname);
      return;
    }
    const pagesPrefix = [...pagesArtifacts.keys()].find((prefix) => url.pathname.startsWith(prefix));
    if (pagesPrefix) {
      sendPagesArtifact(res, pagesArtifacts.get(pagesPrefix), pagesPrefix, url.pathname);
      return;
    }
    if (url.pathname === '/' || url.pathname === '/index.html') {
      const requested = url.searchParams.has('standalone')
        ? 'standalone'
        : (url.searchParams.get('scenario') ?? 'default');
      const scenario = SCENARIOS.includes(requested) ? requested : 'default';
      const cardCount = Number(url.searchParams.get('cards') ?? 0);
      if (!Number.isInteger(cardCount) || cardCount < 0 || cardCount > 10_000) {
        send(res, 400, 'text/plain; charset=utf-8', 'Choose a card count between 0 and 10000');
        return;
      }
      send(res, 200, 'text/html; charset=utf-8', renderHtml(
        requested === 'standalone' ? requested : scenario,
        { installedExtension: url.searchParams.has('installedExtension'), driveVersions: url.searchParams.has('driveVersions'), cardCount },
      ));
      return;
    }
    send(res, 404, 'text/plain; charset=utf-8', 'Not found');
  } catch (error) {
    console.error('Harness request failed:', error?.stack ?? error);
    send(res, 500, 'text/plain; charset=utf-8', 'Internal server error');
  }
}

/** Start the harness on `port` (0 picks a free port) and resolve its base URL. */
export async function startHarness(port = 0, { pagesRoot = false } = {}) {
  const server = createServer((request, response) => handleRequest(request, response, pagesRoot));
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  const address = server.address();
  const boundPort = typeof address === 'object' && address ? address.port : port;
  return {
    url: `http://127.0.0.1:${boundPort}/`,
    close: () => new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    }),
  };
}
