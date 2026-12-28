const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const { REPOSITORY_ROOT, repositoryPath } = require('../helpers/repository.js');
const {
  buildPagesHtml,
  buildPagesSite,
  createPagesArtifact,
  parseArguments,
  resolveReleaseIdentity,
  validatePagesHtml,
} = require('../../scripts/pages-site.js');
const {
  checkLivePage,
  parseArguments: parseLiveArguments,
} = require('../../scripts/check-pages-live.js');
const buildInfo = require('../../src/webview/build-info.js');

const workflow = fs.readFileSync(
  repositoryPath('.github', 'workflows', 'pages.yml'),
  'utf8',
).replace(/\r\n/g, '\n');

const HEAD = childProcess.execFileSync('git', ['rev-parse', 'HEAD'], {
  cwd: REPOSITORY_ROOT,
  encoding: 'utf8',
}).trim();

function artifactFiles(options) {
  return new Map(createPagesArtifact(options).map((file) => [file.name, file.content.toString('utf8')]));
}

function assertTouchIcon(html, icon) {
  const href = html.match(/<link rel="apple-touch-icon"[^>]+href="([^"]+)"/)?.[1];
  assert.match(href ?? '', /^data:image\/png;base64,/);
  assert.ok(href === `data:image/png;base64,${icon.toString('base64')}`, 'The inline icon must contain every byte of the real 192px PNG.');
  assert.ok(html.indexOf('rel="apple-touch-icon"') < html.indexOf('</head>'));
  assert.ok(html.indexOf('rel="icon"') < html.indexOf('</head>'));
  assert.ok(html.indexOf('</head>') < html.indexOf('id="startHome"'));
  assert.match(html, /img-src data:; manifest-src 'self'; worker-src 'self';/);
}

// Loads the built service worker with only the registration surface it needs at
// startup, then asks it to describe itself the way a page asks an active or
// waiting worker.
function askServiceWorkerForBuild(source) {
  const handlers = {};
  vm.runInNewContext(source, {
    Object,
    URL,
    caches: {},
    self: {
      addEventListener: (type, handler) => {
        handlers[type] = handler;
      },
      registration: { scope: 'https://ledgerboard.app/' },
    },
  });
  const replies = [];
  handlers.message({
    data: { type: 'ledgerboard:build-info' },
    ports: [{ postMessage: (message) => replies.push(message) }],
  });
  assert.equal(replies.length, 1);
  assert.equal(replies[0].type, 'ledgerboard:build-info');
  return JSON.parse(JSON.stringify(replies[0].build));
}

function git(root, ...args) {
  return childProcess.execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_DATE: '2026-01-01T00:00:00Z',
      GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z',
    },
  }).trim();
}

function createReleaseRepository(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ledgerboard-release-identity-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  git(root, 'init', '--quiet', '--initial-branch=main');
  git(root, 'config', 'user.name', 'Release Fixture');
  git(root, 'config', 'user.email', '');
  git(root, 'config', 'commit.gpgsign', 'false');
  git(root, 'config', 'tag.gpgsign', 'false');
  const commits = {};
  for (const version of ['1.1.0', '1.2.0']) {
    fs.writeFileSync(path.join(root, 'package.json'), `${JSON.stringify({ version })}\n`);
    git(root, 'add', 'package.json');
    git(root, 'commit', '--quiet', '-m', `chore(main): release ${version}`);
    git(root, 'tag', '--annotate', `v${version}`, '-m', `Release v${version}`);
    commits[version] = git(root, 'rev-parse', 'HEAD');
  }
  // A tag whose name disagrees with the package version at its commit.
  git(root, 'tag', '--annotate', 'v1.3.0', commits['1.2.0'], '-m', 'Mislabelled release');
  return { commits, root };
}

test('Pages promotes only release tags and isolates untagged previews', () => {
  assert.match(workflow, /^on:\n  workflow_call:\n    inputs:\n      release_tag:\n[^\n]+\n        required: true/m);
  assert.match(workflow, /^ {2}workflow_dispatch:\n    inputs:\n      release_tag:/m);
  assert.doesNotMatch(workflow, /^ {2}push:/m);
  assert.doesNotMatch(workflow, /^ {6}production:/m, 'Promotion is decided by the release tag, not a flag.');
  assert.match(workflow, /commit:\s*$/m);
  assert.match(workflow, /gh release view "\$RELEASE_TAG" --repo "\$GITHUB_REPOSITORY" \\\n\s+--json isDraft,isPrerelease/);
  assert.match(workflow, /\[ "\$RELEASE_STATE" = "false:false" \]/);
  assert.match(workflow, /DEPLOY_SHA="\$\(git rev-parse --verify --quiet "refs\/tags\/\$RELEASE_TAG\^\{commit\}"\)"/);
  assert.match(workflow, /A release promotion builds the tag's own commit; leave commit blank/);
  assert.match(workflow, /BUILD_ARGS=\(--release-tag "\$RELEASE_TAG"\)/);
  assert.match(workflow, /BUILD_ARGS=\(--preview\)/);
  assert.match(workflow, /npm run build:pages -- --source-ref "\$DEPLOY_SHA" "\$\{BUILD_ARGS\[@\]\}"/);

  const deploy = workflow.match(/^ {2}deploy:\n[\s\S]*$/m)[0];
  assert.match(deploy, /^ {4}if: needs\.build\.outputs\.channel == 'release'$/m);
  assert.match(workflow, /name: ledgerboard-web-preview-\$\{\{ steps\.resolve\.outputs\.deploy_sha \}\}/);
  for (const step of ['Configure Pages', 'Archive the reviewed application shell', 'Upload the reviewed application shell']) {
    assert.match(
      workflow,
      new RegExp(`- name: ${step}\\n\\s+if: steps\\.resolve\\.outputs\\.channel == 'release'`),
      `${step} must not run for a preview.`,
    );
  }
  assert.match(workflow, /github\.ref == 'refs\/heads\/main'/);
  assert.match(workflow, /git merge-base --is-ancestor "\$DEPLOY_SHA" origin\/main/);
  assert.match(workflow, /\^\[0-9a-f\]\{40\}\$/);

  for (const [action, sha] of [
    ['actions/configure-pages', '45bfe0192ca1faeb007ade9deae92b16b8254a0d'],
    ['actions/upload-artifact', 'cf430e030ddbb5b0abf93d22962f4752f3646cd9'],
    ['actions/deploy-pages', '368f82528645a54fb793d4d04e342629a3f51346'],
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
  assert.doesNotMatch(workflow, /actions\/upload-pages-artifact/);
  assert.match(workflow, /tar --directory \.pages-site --create --file "\$RUNNER_TEMP\/artifact.tar" \./);
  assert.match(workflow, /name: github-pages/);
  assert.match(workflow, /path: \$\{\{ runner\.temp \}\}\/artifact\.tar/);
  assert.match(workflow, /if-no-files-found: error/);
  assert.match(workflow, /retention-days: 1/);
  assert.match(workflow, /environment:\n\s+name: github-pages/m);
  assert.match(workflow, /node scripts\/check-pages-live\.js --url "\$DEPLOYED_URL" --expected-sha "\$DEPLOY_SHA"/);
  assert.match(
    workflow,
    /node scripts\/check-pages-production\.js --directory \.pages-site --expected-sha "\$DEPLOY_SHA" "\$\{BUILD_ARGS\[@\]\}"/,
  );
  assert.match(
    deploy,
    /node scripts\/check-pages-production\.js --url "\$DEPLOYED_URL" --expected-sha "\$DEPLOY_SHA" \\\n\s+--release-tag "\$RELEASE_TAG" --require-canonical --report "\$RUNNER_TEMP\/served-build\.json"/,
  );
  assert.match(deploy, /Served version: .*jq -r '\.version'/);
  assert.match(deploy, /Served revision: .*jq -r '\.revision'/);
  assert.match(deploy, /Service worker revision: .*jq -r '\.serviceWorker\.revision'/);
  assert.doesNotMatch(workflow, /VSCE_PAT|marketplace/);
});

test('Pages artifact contains only the validated self-contained application', (t) => {
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ledgerboard-pages-'));
  t.after(() => fs.rmSync(temporaryRoot, { force: true, recursive: true }));
  const outputDirectory = path.join(temporaryRoot, 'site');

  buildPagesSite({ outputDirectory });

  assert.deepEqual(fs.readdirSync(outputDirectory).sort(), [
    '404.html',
    'about',
    'diagram',
    'icon-192.png',
    'icon-512.png',
    'index.html',
    'manifest.webmanifest',
    'social.png',
    'sw.js',
  ]);
  const html = fs.readFileSync(path.join(outputDirectory, 'index.html'), 'utf8');
  const icon = fs.readFileSync(path.join(outputDirectory, 'icon-192.png'));
  assert.deepEqual(icon, fs.readFileSync(repositoryPath('.github', 'pages', 'icon-192.png')));
  assertTouchIcon(html, icon);
  assert.doesNotMatch(html, /LedgerBoardDraw|href="\.\/draw\/"/);
  const baseHtml = fs.readFileSync(path.join(REPOSITORY_ROOT, 'media', 'index.html'), 'utf8');
  assert.notEqual(html, baseHtml);
  assert.match(html, /rel="manifest" href="\.\/manifest\.webmanifest"/);
  assert.match(html, /serviceWorker\.register/);
  assert.ok(html.indexOf('function configureInstallablePagesApp') < html.indexOf('data-ledgerboard-module="app"'));
  assert.match(html, /connect-src https:\/\/graph\.microsoft\.com/);
  assert.match(html, /data-board-cloud="false"/);
  assert.match(html, /data-ledgerboard-module=["']onedrive-storage["']/);
  assert.doesNotMatch(html, /data-ledgerboard-module=["']google-drive-storage["']/);
  assert.doesNotMatch(html, /data-ledgerboard-module=["']diagram-onedrive-panel["']/);
  assert.doesNotMatch(html, /id="diagramOneDriveVersions"/);
  assert.match(html, /data-ledgerboard-module=["']project-onedrive["']/);
  assert.doesNotMatch(html, /id="diagramDriveVersions"/);
  assert.doesNotMatch(html, /data-ledgerboard-module="diagram-drive-panel"/);
  assert.doesNotMatch(html, /data-ledgerboard-module="diagram-drive-auth"/);
  assert.match(html, /data-ledgerboard-module="project-github"/);
  assert.match(html, /data-ledgerboard-module="diagram-github-auth"/);
  assert.doesNotMatch(html, /data-ledgerboard-module="diagram-github-panel"/);
  assert.match(html, /ledgerboard-diagram-version-v1/);
  assert.deepEqual(validatePagesHtml(html), []);
  const missingOneDrive = html.replace(/<script nonce="[^"]+" data-ledgerboard-module="project-onedrive">[\s\S]*?<\/script>/, '');
  assert.deepEqual(validatePagesHtml(missingOneDrive), [
    'Pages artifact is missing whole-project OneDrive storage.',
  ]);
  const missingGithubProject = html.replace(/<script nonce="[^"]+" data-ledgerboard-module="project-github">[\s\S]*?<\/script>/, '');
  assert.deepEqual(validatePagesHtml(missingGithubProject), [
    'Pages artifact is missing whole-project GitHub storage.',
  ]);
  const diagramHtml = fs.readFileSync(path.join(outputDirectory, 'diagram', 'index.html'), 'utf8');
  assert.doesNotMatch(diagramHtml, /id="diagramOneDriveVersions"/);
  assert.deepEqual(validatePagesHtml(diagramHtml, 'https://ledgerboard.app/diagram/'), []);
  assert.match(diagramHtml, /rel="manifest" href="\.\.\/manifest\.webmanifest"/);
  assert.match(diagramHtml, /<noscript><p class="entry-waiting-fallback">The editor needs JavaScript\. <a href="\.\.\/" data-entry-home>See what LedgerBoard does<\/a>\.<\/p><\/noscript>/);
  assert.match(html, /href="\.\/" data-entry-home/);
  assertTouchIcon(diagramHtml, icon);
  assert.match(diagramHtml, new RegExp(HEAD));
  const aboutHtml = fs.readFileSync(path.join(outputDirectory, 'about', 'index.html'), 'utf8');
  assert.deepEqual(validatePagesHtml(aboutHtml), []);
  assert.match(aboutHtml, /rel="manifest" href="\.\.\/manifest\.webmanifest"/);
  assertTouchIcon(aboutHtml, icon);
  assert.match(aboutHtml, /id="landingHero"/);
  assert.match(aboutHtml, /rel="canonical" href="https:\/\/ledgerboard\.app\/"/);
  assert.match(aboutHtml, new RegExp(HEAD));

  const manifest = JSON.parse(
    fs.readFileSync(path.join(outputDirectory, 'manifest.webmanifest'), 'utf8'),
  );
  assert.equal(manifest.name, 'LedgerBoard');
  assert.equal(manifest.start_url, './');
  assert.equal(manifest.scope, './');
  assert.equal(manifest.background_color, '#ffffff');
  assert.equal(manifest.theme_color, '#ffffff');
  assert.match(html, /name="theme-color" content="#fff" media="\(prefers-color-scheme: light\)"/);
  assert.match(html, /name="theme-color" content="#121118" media="\(prefers-color-scheme: dark\)"/);
  assert.match(html, /font-src data:;/);
  assert.match(html, /SIL OPEN FONT LICENSE Version 1\.1/);
  assert.match(aboutHtml, /SIL OPEN FONT LICENSE Version 1\.1/);
  assert.deepEqual(manifest.icons.map((icon) => icon.sizes), ['192x192', '512x512']);
  assert.deepEqual(manifest.icons.map((icon) => icon.src), ['./icon-192.png', './icon-512.png']);
  assert.deepEqual(fs.readFileSync(path.join(outputDirectory, 'icon-512.png')), fs.readFileSync(repositoryPath('.github', 'pages', 'icon-512.png')));
  const serviceWorker = fs.readFileSync(path.join(outputDirectory, 'sw.js'), 'utf8');
  assert.match(serviceWorker, new RegExp(`CACHE_NAME = 'ledgerboard-app-v1-${HEAD}'`));
  assert.doesNotMatch(serviceWorker, /__LEDGERBOARD_[A-Z_]+__/);
  assert.match(serviceWorker, /APP_SHELL/);
  assert.doesNotMatch(serviceWorker, /boardSource|BOARD\.md|KANBAN-HISTORY\.md/);
  assert.match(serviceWorker, /request\.method !== ['"]GET['"]/);
  assert.match(serviceWorker, /responseToCache/);
});

test('Pages builds from a committed source ref even when the application document is larger than 1 MiB', () => {
  const committed = childProcess.execFileSync('git', ['cat-file', '-s', `${HEAD}:media/index.html`], {
    cwd: REPOSITORY_ROOT,
    encoding: 'utf8',
  });
  assert.ok(Number(committed) > 1024 * 1024, 'The generated application document must exceed the default 1 MiB subprocess buffer.');
  const files = new Map(createPagesArtifact({
    sourceRef: HEAD,
    buildInfo: buildInfo.createPreviewBuildInfo({ revision: HEAD }),
  }).map((file) => [file.name, file.content]));
  const html = files.get('index.html').toString('utf8');
  assert.ok(html.length > 1024 * 1024);
  assert.doesNotMatch(html, /id="diagramDriveVersions"/);
  for (const name of ['icon-192.png', 'icon-512.png']) {
    const committedIcon = childProcess.execFileSync('git', ['show', `${HEAD}:.github/pages/${name}`], { cwd: REPOSITORY_ROOT });
    assert.deepEqual(files.get(name), committedIcon);
    if (name === 'icon-192.png') {
      for (const shell of ['index.html', 'diagram/index.html', 'about/index.html']) {
        if (files.has(shell)) assertTouchIcon(files.get(shell).toString('utf8'), committedIcon);
      }
    }
  }
});

test('the service worker caches no Draw page and serves the board shell to an old Draw URL', async () => {
  const handlers = {};
  const cached = [];
  const matched = [];
  vm.runInNewContext(artifactFiles().get('sw.js').toString('utf8'), {
    Object,
    URL,
    Promise,
    caches: {
      open: async () => ({ addAll: async (urls) => { cached.push(...urls); } }),
      match: async (url) => {
        matched.push(url);
        return url.endsWith('/diagram/index.html') ? 'diagram shell' : url.endsWith('/about/index.html') ? 'about shell' : 'board shell';
      },
    },
    fetch: async () => assert.fail('A cached shell navigation must not reach the network.'),
    self: {
      addEventListener: (type, handler) => {
        handlers[type] = handler;
      },
      registration: { scope: 'https://ledgerboard.app/' },
    },
  });
  let installing;
  handlers.install({ waitUntil: (promise) => { installing = promise; } });
  await installing;
  assert.deepEqual(cached, [
    'https://ledgerboard.app/',
    'https://ledgerboard.app/index.html',
    'https://ledgerboard.app/diagram/',
    'https://ledgerboard.app/diagram/index.html',
    'https://ledgerboard.app/about/',
    'https://ledgerboard.app/about/index.html',
    'https://ledgerboard.app/404.html',
    'https://ledgerboard.app/manifest.webmanifest',
    'https://ledgerboard.app/icon-192.png',
    'https://ledgerboard.app/icon-512.png',
    'https://ledgerboard.app/social.png',
  ]);

  for (const url of ['https://ledgerboard.app/draw', 'https://ledgerboard.app/draw/', 'https://ledgerboard.app/draw/index.html']) {
    let response;
    handlers.fetch({
      request: { method: 'GET', mode: 'navigate', url },
      respondWith: (promise) => { response = promise; },
    });
    assert.equal(await response, 'board shell');
  }
  assert.deepEqual([...new Set(matched)], ['https://ledgerboard.app/index.html']);
  for (const path of ['diagram', 'diagram/', 'diagram/index.html']) {
    let response;
    handlers.fetch({
      request: { method: 'GET', mode: 'navigate', url: `https://ledgerboard.app/${path}` },
      respondWith: (promise) => { response = promise; },
    });
    assert.equal(await response, 'diagram shell');
  }
  for (const path of ['about', 'about/', 'about/index.html']) {
    let response;
    handlers.fetch({
      request: { method: 'GET', mode: 'navigate', url: `https://ledgerboard.app/${path}` },
      respondWith: (promise) => { response = promise; },
    });
    assert.equal(await response, 'about shell');
  }
  assert.deepEqual([...new Set(matched)], [
    'https://ledgerboard.app/index.html',
    'https://ledgerboard.app/diagram/index.html',
    'https://ledgerboard.app/about/index.html',
  ]);
});

test('Pages build defaults to the exact current commit when no rollback is supplied', () => {
  const parsed = parseArguments([]);
  assert.match(parsed.sourceRef, /^[0-9a-f]{40}$/);
  assert.match(parsed.outputDirectory, /[/\\]\.pages-site$/);
});

test('Pages validator rejects remote app assets and unreviewed network origins', () => {
  const valid = buildPagesHtml();
  assert.deepEqual(validatePagesHtml(valid), []);

  const findings = validatePagesHtml(
    valid
      .replace('connect-src https://graph.microsoft.com', 'connect-src https://example.com')
      .replace('</head>', '<script src="https://example.com/app.js"></script></head>'),
  );

  assert.ok(findings.some((finding) => /reviewed diagram cloud origins/.test(finding)));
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

test('the document and service worker describe the same verified preview build', () => {
  const files = artifactFiles();
  const html = files.get('index.html');
  const expected = { ...buildInfo.createPreviewBuildInfo({ revision: HEAD }) };

  assert.deepEqual({ ...buildInfo.readBuildInfoDocument(html) }, expected);
  assert.deepEqual(askServiceWorkerForBuild(files.get('sw.js')), expected);
  assert.match(html, /<meta name="robots" content="noindex">/);
});

test('a release artifact describes its own version and release notes in both shell files', () => {
  const release = buildInfo.createReleaseBuildInfo({ version: '7.8.9', revision: HEAD });
  const files = artifactFiles({ buildInfo: release });
  const html = files.get('index.html');

  assert.deepEqual(buildInfo.readBuildInfoDocument(html), release);
  assert.deepEqual(askServiceWorkerForBuild(files.get('sw.js')), { ...release });
  assert.equal(release.releaseUrl, 'https://github.com/LedgerBoardApp/ledgerboard/releases/tag/v7.8.9');
  assert.doesNotMatch(html, /noindex/);
  assert.deepEqual(validatePagesHtml(html), []);
});

test('an artifact cannot describe a revision other than the one it was built from', () => {
  const other = 'f'.repeat(40);
  assert.throws(
    () => createPagesArtifact({ buildInfo: buildInfo.createReleaseBuildInfo({ version: '1.0.0', revision: other }) }),
    new RegExp(`revision ${other} does not match the artifact source ${HEAD}`),
  );
  assert.throws(
    () => createPagesArtifact({ buildInfo: buildInfo.createDevelopmentBuildInfo({ revision: HEAD }) }),
    /must be a release or preview build/,
  );
});

test('the Pages validator requires honest build metadata', () => {
  const preview = buildPagesHtml();
  const unstamped = preview.replace(
    /(<script type="application\/json" id="ledgerboardBuildInfo">)[\s\S]*?(<\/script>)/,
    `$1${JSON.stringify(buildInfo.UNKNOWN_BUILD)}$2`,
  );
  assert.ok(validatePagesHtml(unstamped).some((finding) => /release or preview build metadata/.test(finding)));
  assert.ok(
    validatePagesHtml(preview.replace('<meta name="robots" content="noindex">', ''))
      .some((finding) => /preview Pages document must be marked noindex/.test(finding)),
  );
});

test('release identity rejects tag, version, and commit mismatches', (t) => {
  const { commits, root } = createReleaseRepository(t);

  const current = resolveReleaseIdentity({ releaseTag: 'v1.2.0', root });
  assert.equal(current.sourceRef, commits['1.2.0']);
  assert.deepEqual(current.buildInfo, buildInfo.createReleaseBuildInfo({
    tag: 'v1.2.0',
    version: '1.2.0',
    revision: commits['1.2.0'],
  }));

  assert.throws(
    () => resolveReleaseIdentity({ releaseTag: 'v1.3.0', root }),
    new RegExp(`v1\\.3\\.0 does not match package version 1\\.2\\.0 at ${commits['1.2.0']}`),
  );
  assert.throws(
    () => resolveReleaseIdentity({ releaseTag: 'v1.2.0', sourceRef: commits['1.1.0'], root }),
    new RegExp(`v1\\.2\\.0 points to ${commits['1.2.0']}, not the requested commit ${commits['1.1.0']}`),
  );
  assert.throws(() => resolveReleaseIdentity({ releaseTag: 'v9.9.9', root }), /v9\.9\.9 does not exist/);
  assert.throws(() => resolveReleaseIdentity({ releaseTag: 'latest', root }), /vX\.Y\.Z/);
});

test('rolling back to an earlier tag describes the lower version that will be served', (t) => {
  const { commits, root } = createReleaseRepository(t);

  const rollback = resolveReleaseIdentity({ releaseTag: 'v1.1.0', root }).buildInfo;
  const current = resolveReleaseIdentity({ releaseTag: 'v1.2.0', root }).buildInfo;

  assert.equal(rollback.version, '1.1.0');
  assert.equal(rollback.revision, commits['1.1.0']);
  assert.equal(rollback.releaseUrl, 'https://github.com/LedgerBoardApp/ledgerboard/releases/tag/v1.1.0');
  assert.equal(buildInfo.compareVersions(rollback.version, current.version), -1);
});

test('the Pages build command chooses exactly one identity', () => {
  assert.equal(parseArguments(['--release-tag', 'v1.2.3']).releaseTag, 'v1.2.3');
  assert.equal(parseArguments(['--release-tag', 'v1.2.3']).sourceRef, undefined);
  assert.equal(parseArguments(['--preview']).sourceRef, HEAD);
  assert.throws(() => parseArguments(['--preview', '--release-tag', 'v1.2.3']), /either --release-tag or --preview/);
  assert.throws(() => parseArguments(['--release-tag', 'latest']), /vX\.Y\.Z/);
});

test('the live check waits for the promoted revision instead of accepting a stale shell', async () => {
  const promoted = buildPagesHtml();
  const stale = buildInfo.stampBuildInfoDocument(
    promoted,
    buildInfo.createPreviewBuildInfo({ revision: 'e'.repeat(40) }),
  );
  const responses = [stale, stale, promoted];
  const result = await checkLivePage(new URL('https://ledgerboard.app/'), {
    deadline: Date.now() + 10_000,
    delay: async () => undefined,
    expectedRevision: HEAD,
    fetchImplementation: async () => new globalThis.Response(responses.shift(), {
      headers: { 'content-type': 'text/html; charset=utf-8' },
      status: 200,
    }),
  });

  assert.equal(responses.length, 0);
  assert.equal(result.build.revision, HEAD);
  await assert.rejects(
    checkLivePage(new URL('https://ledgerboard.app/'), {
      deadline: Date.now() + 50,
      delay: async () => new Promise((resolve) => setTimeout(resolve, 10)),
      expectedRevision: HEAD,
      fetchImplementation: async () => new globalThis.Response(stale, {
        headers: { 'content-type': 'text/html; charset=utf-8' },
        status: 200,
      }),
    }),
    /still serving revision e{40}/,
  );
  assert.deepEqual(
    parseLiveArguments(['--url', 'https://ledgerboard.app/', '--expected-sha', HEAD]),
    { expectedRevision: HEAD, url: new URL('https://ledgerboard.app/') },
  );
  assert.throws(() => parseLiveArguments(['--url', 'https://ledgerboard.app/', '--expected-sha', 'abc']), /40-character/);
});
