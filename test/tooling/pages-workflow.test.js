const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { REPOSITORY_ROOT, repositoryPath } = require('../helpers/repository.js');
const {
  DRAW_CANONICAL_URL,
  buildPagesHtml,
  buildPagesSite,
  parseArguments,
  validatePagesHtml,
} = require('../../scripts/pages-site.js');
const { checkLivePage } = require('../../scripts/check-pages-live.js');

const workflow = fs.readFileSync(
  repositoryPath('.github', 'workflows', 'pages.yml'),
  'utf8',
).replace(/\r\n/g, '\n');

test('Pages deployment is manual, main-only, pinned, and rollback capable', () => {
  assert.match(workflow, /^on:\n  workflow_dispatch:/m);
  assert.doesNotMatch(workflow, /^ {2}push:/m);
  assert.match(workflow, /commit:\s*$/m);
  assert.match(workflow, /production:\s*$/m);
  assert.match(workflow, /github\.ref == 'refs\/heads\/main'/);
  assert.match(workflow, /git merge-base --is-ancestor "\$DEPLOY_SHA" origin\/main/);
  assert.match(workflow, /\^\[0-9a-f\]\{40\}\$/);

  for (const [action, sha] of [
    ['actions/configure-pages', '983d7736d9b0ae728b81ab479565c72886d7745b'],
    ['actions/upload-artifact', 'cf430e030ddbb5b0abf93d22962f4752f3646cd9'],
    ['actions/deploy-pages', 'd6db90164ac5ed86f2b6aed7e0febac5b3c0c03e'],
  ]) {
    assert.match(workflow, new RegExp(`${action}@${sha}`));
  }

  assert.match(workflow, /^permissions:\n  contents: read\n  pages: write\n  id-token: write$/m);
  assert.match(workflow, /group: pages-production/);
  assert.match(workflow, /cancel-in-progress: false/);
  assert.match(workflow, /REQUIRED_CHECKS=\(/);
  assert.match(workflow, /"quality"/);
  assert.match(workflow, /"dependency-security"/);
  assert.match(workflow, /"secret-scan"/);
  assert.match(workflow, /"analyze"/);
  assert.match(workflow, /npm run build:pages -- --source-ref "\$DEPLOY_SHA"/);
  assert.doesNotMatch(workflow, /actions\/upload-pages-artifact/);
  assert.match(workflow, /tar --directory \.pages-site --create --file "\$RUNNER_TEMP\/artifact.tar" \./);
  assert.match(workflow, /name: github-pages/);
  assert.match(workflow, /path: \$\{\{ runner\.temp \}\}\/artifact\.tar/);
  assert.match(workflow, /if-no-files-found: error/);
  assert.match(workflow, /retention-days: 1/);
  assert.match(workflow, /environment:\n\s+name: github-pages/m);
  assert.match(workflow, /node scripts\/check-pages-live\.js --url "\$DEPLOYED_URL"/);
  assert.match(
    workflow,
    /node scripts\/check-pages-production\.js --directory \.pages-site --expected-sha "\$DEPLOY_SHA"/,
  );
  assert.match(
    workflow,
    /node scripts\/check-pages-production\.js "\$\{PRODUCTION_ARGS\[@\]\}"/,
  );
  assert.match(workflow, /--require-canonical/);
  assert.doesNotMatch(workflow, /VSCE_PAT|marketplace/);
});

test('Pages artifact contains only the validated self-contained application', (t) => {
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ledgerboard-pages-'));
  t.after(() => fs.rmSync(temporaryRoot, { force: true, recursive: true }));
  const outputDirectory = path.join(temporaryRoot, 'site');

  buildPagesSite({ outputDirectory });

  assert.deepEqual(fs.readdirSync(outputDirectory).sort(), [
    'draw',
    'icon-192.png',
    'icon-512.png',
    'index.html',
    'manifest.webmanifest',
    'sw.js',
  ]);
  assert.deepEqual(fs.readdirSync(path.join(outputDirectory, 'draw')), ['index.html']);
  const drawHtml = fs.readFileSync(path.join(outputDirectory, 'draw', 'index.html'), 'utf8');
  assert.deepEqual(validatePagesHtml(drawHtml, DRAW_CANONICAL_URL), []);
  assert.match(drawHtml, /rel="canonical" href="https:\/\/ledgerboard\.app\/draw\/"/);
  assert.match(drawHtml, /rel="manifest" href="\.\.\/manifest\.webmanifest"/);
  assert.match(drawHtml, /id="openDrawLink"[^>]*href="\.\/"|href="\.\/"[^>]*id="openDrawLink"/);
  assert.match(drawHtml, /LedgerBoardDrawHost/);
  const html = fs.readFileSync(path.join(outputDirectory, 'index.html'), 'utf8');
  const baseHtml = fs.readFileSync(path.join(REPOSITORY_ROOT, 'media', 'index.html'), 'utf8');
  assert.notEqual(html, baseHtml);
  assert.match(html, /rel="manifest" href="\.\/manifest\.webmanifest"/);
  assert.match(html, /serviceWorker\.register/);
  assert.match(html, /connect-src 'none'/);
  assert.doesNotMatch(html, /data-ledgerboard-module=["']onedrive-storage["']/);
  assert.doesNotMatch(html, /data-ledgerboard-module=["']google-drive-storage["']/);
  assert.doesNotMatch(html, /data-ledgerboard-module=["'](?:onedrive-storage|google-drive-storage)["']/);
  assert.doesNotMatch(
    html,
    /https:\/\/(?:graph\.microsoft\.com|login\.microsoftonline\.com|\*\.1drv\.com|\*\.sharepoint\.com)/,
  );
  assert.doesNotMatch(
    html,
    /https:\/\/(?:api\.ledgerboard\.app|www\.googleapis\.com)/,
    'Pages must not retain the Google Drive broker or API origin.',
  );
  assert.deepEqual(validatePagesHtml(html), []);

  const manifest = JSON.parse(
    fs.readFileSync(path.join(outputDirectory, 'manifest.webmanifest'), 'utf8'),
  );
  assert.equal(manifest.name, 'LedgerBoard');
  assert.equal(manifest.start_url, './');
  assert.equal(manifest.scope, './');
  assert.deepEqual(manifest.icons.map((icon) => icon.sizes), ['192x192', '512x512']);
  const serviceWorker = fs.readFileSync(path.join(outputDirectory, 'sw.js'), 'utf8');
  assert.match(serviceWorker, /CACHE_NAME = 'ledgerboard-app-v1-[0-9a-f]{40}'/);
  assert.match(serviceWorker, /APP_SHELL/);
  assert.doesNotMatch(serviceWorker, /boardSource|BOARD\.md|KANBAN-HISTORY\.md/);
  assert.match(serviceWorker, /request\.method !== ['"]GET['"]/);
  assert.match(serviceWorker, /responseToCache/);
});

test('Pages build defaults to the exact current commit when no rollback is supplied', () => {
  const parsed = parseArguments([]);
  assert.match(parsed.sourceRef, /^[0-9a-f]{40}$/);
  assert.match(parsed.outputDirectory, /[/\\]\.pages-site$/);
});

test('Pages validator rejects remote app assets and network-capable policy', () => {
  const valid = buildPagesHtml();
  assert.deepEqual(validatePagesHtml(valid), []);

  const findings = validatePagesHtml(
    valid
      .replace("connect-src 'none'", "connect-src https://example.com")
      .replace('</head>', '<script src="https://example.com/app.js"></script></head>'),
  );

  assert.ok(findings.some((finding) => /connect-src 'none'/.test(finding)));
  assert.ok(findings.some((finding) => /remote script/.test(finding)));
});

test('production Pages smoke check retries an unavailable deployment without exposing content', async () => {
  const valid = buildPagesHtml();
  let attempts = 0;
  const result = await checkLivePage(new URL('https://ledgerboard.app/'), {
    deadline: Date.now() + 10_000,
    delay: async () => undefined,
    fetchImplementation: async () => {
      attempts += 1;
      if (attempts === 1) {
        return new globalThis.Response('private diagnostic body', { status: 503 });
      }
      return new globalThis.Response(valid, {
        headers: { 'content-type': 'text/html; charset=utf-8' },
        status: 200,
      });
    },
  });

  assert.equal(attempts, 2);
  assert.equal(result.canonical, 'https://ledgerboard.app/');
  assert.equal(result.status, 200);
});
