const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { REPOSITORY_ROOT } = require('../helpers/repository.js');

const WORKFLOW_DIRECTORY = path.join(REPOSITORY_ROOT, '.github', 'workflows');

function readWorkflow(name) {
  // Tolerate a clone made before .gitattributes pinned the working tree to LF.
  return fs.readFileSync(path.join(WORKFLOW_DIRECTORY, name), 'utf8').replace(/\r\n/g, '\n');
}

const workflowNames = fs.readdirSync(WORKFLOW_DIRECTORY).filter((name) => name.endsWith('.yml'));
const ciWorkflow = readWorkflow('ci.yml');
const codeqlWorkflow = readWorkflow('codeql.yml');
const dependabotConfig = fs.readFileSync(
  path.join(REPOSITORY_ROOT, '.github', 'dependabot.yml'),
  'utf8',
).replace(/\r\n/g, '\n');
const secretScanWorkflow = readWorkflow('secret-scan.yml');

test('every workflow action is pinned to an immutable commit SHA', () => {
  const floating = [];
  for (const name of workflowNames) {
    const source = readWorkflow(name);
    for (const line of source.split('\n')) {
      const match = line.match(/uses:\s*([^\s]+)/);
      if (!match || match[1].startsWith('./')) {
        continue;
      }
      const reference = match[1].split('@')[1];
      if (!/^[0-9a-f]{40}$/.test(reference ?? '')) {
        floating.push(`${name}: ${match[1]}`);
      }
    }
  }

  assert.deepEqual(
    floating,
    [],
    'A mutable tag lets an upstream owner change what runs in CI. Pin to a SHA '
    + `and keep the version in a trailing comment: ${floating.join(', ')}`,
  );
});

test('every workflow declares least-privilege permissions', () => {
  const missing = workflowNames.filter((name) => !/^permissions:/m.test(readWorkflow(name)));
  assert.deepEqual(missing, [], `Workflows without an explicit permissions block: ${missing}`);
});

test('Dependabot keeps the paired CodeQL actions on one version', () => {
  const refs = [...codeqlWorkflow.matchAll(
    /uses: github\/codeql-action\/(?:init|analyze)@([0-9a-f]{40})/g,
  )].map((match) => match[1]);

  assert.equal(refs.length, 2, 'the CodeQL workflow must initialize and analyze with the same action');
  assert.equal(new Set(refs).size, 1, 'CodeQL init and analyze must use the same commit');
  assert.match(
    dependabotConfig,
    /codeql-actions:\n\s+patterns:\n\s+- ["']github\/codeql-action\/init["']\n\s+- ["']github\/codeql-action\/analyze["']/,
  );
});

test('no workflow uses the pull_request_target trigger', () => {
  // pull_request_target runs untrusted code with write-scoped secrets.
  const unsafe = workflowNames.filter((name) => /pull_request_target/.test(readWorkflow(name)));
  assert.deepEqual(unsafe, [], `Workflows using pull_request_target: ${unsafe}`);
});

test('only the publish workflow can reach the marketplace credential', () => {
  const leaking = workflowNames.filter(
    (name) => name !== 'publish.yml'
      && name !== 'marketplace-credential-health.yml'
      && /VSCE_PAT/.test(readWorkflow(name)),
  );
  assert.deepEqual(leaking, [], `Workflows referencing VSCE_PAT outside publishing: ${leaking}`);
  assert.match(readWorkflow('publish.yml'), /environment: marketplace/);
});

test('secret scanning uses a pinned checksum-verified CLI without an organization license', () => {
  assert.doesNotMatch(secretScanWorkflow, /gitleaks\/gitleaks-action/);
  assert.doesNotMatch(secretScanWorkflow, /GITLEAKS_LICENSE/);
  assert.doesNotMatch(secretScanWorkflow, /GITHUB_TOKEN/);
  assert.match(secretScanWorkflow, /GITLEAKS_VERSION: "8\.30\.1"/);
  assert.match(
    secretScanWorkflow,
    /GITLEAKS_SHA256: "551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb"/,
  );
  assert.match(secretScanWorkflow, /sha256sum --check -/);
  assert.match(secretScanWorkflow, /gitleaks_.*_linux_x64\.tar\.gz/);
  assert.match(secretScanWorkflow, /--log-opts="\$LOG_OPTS"/);
  assert.match(secretScanWorkflow, /--redact=100/);
  assert.match(secretScanWorkflow, /github\.event\.pull_request\.base\.sha/);
  assert.match(secretScanWorkflow, /github\.event\.pull_request\.head\.sha/);
});

test('a push to a protected branch is never cancelled by a newer run', () => {
  // The release gate reads the check results for one specific merge commit, so
  // cancelling a push run would strand the release.
  const offenders = [];
  for (const name of workflowNames) {
    const source = readWorkflow(name);
    if (!/^on:\n(?:.*\n)*?\s{2}push:/m.test(source)) {
      continue;
    }
    if (/cancel-in-progress:\s*true/.test(source)) {
      offenders.push(name);
    }
  }
  assert.deepEqual(offenders, [], `Workflows that cancel push runs: ${offenders}`);
});

test('CI runs each test layer as an independent job', () => {
  for (const job of [
    'static-checks',
    'unit-tests',
    'webview-tests',
    'browser-compatibility',
    'integration-tests',
    'performance',
    'packaging',
    'vscode-ui-smoke',
  ]) {
    assert.match(
      ciWorkflow,
      new RegExp(`^  ${job}:$`, 'm'),
      `CI must expose ${job} as its own job so a failure names the layer that broke.`,
    );
  }
});

test('the VS Code smoke matrix keeps macOS coverage on a supported pinned runner', () => {
  const smoke = ciWorkflow.match(/^ {2}vscode-ui-smoke:\n([\s\S]*?)(?=\n {2}quality:)/m)[1];
  assert.match(smoke, /os: \[ubuntu-latest, windows-latest, macos-15-intel\]/);
  assert.doesNotMatch(smoke, /macos-latest/);
});

test('the aggregate quality gate depends on every test layer', () => {
  const quality = ciWorkflow.match(/^ {2}quality:\n([\s\S]*)$/m)[1];
  const needs = quality.match(/needs:\n((?: {6}- [a-z-]+\n)+)/)[1]
    .split('\n')
    .map((line) => line.replace(/^\s*-\s*/, '').trim())
    .filter(Boolean);

  assert.deepEqual(needs.sort(), [
    'browser-compatibility',
    'integration-tests',
    'packaging',
    'performance',
    'static-checks',
    'unit-tests',
    'vscode-ui-smoke',
    'webview-tests',
  ]);
  // `if: always()` makes the job run even when a layer failed, so the gate must
  // inspect each result explicitly rather than relying on job dependencies.
  assert.match(quality, /if: \$\{\{ always\(\) \}\}/);
  assert.match(quality, /The quality gate failed because these layers did not succeed/);
  assert.match(quality, /BROWSER_COMPATIBILITY: \$\{\{ needs\.browser-compatibility\.result \}\}/);
  assert.match(quality, /\| Browser compatibility \| \$BROWSER_COMPATIBILITY \|/);
  assert.match(quality, /"browser-compatibility:\$BROWSER_COMPATIBILITY"/);
  assert.match(quality, /VSCODE_UI_SMOKE: \$\{\{ needs\.vscode-ui-smoke\.result \}\}/);
  assert.match(quality, /"vscode-ui-smoke:\$VSCODE_UI_SMOKE"/);
});

test('the pull request body reaches the release notes check without shell interpolation', () => {
  const staticChecks = ciWorkflow.match(/^ {2}static-checks:\n([\s\S]*?)(?=\n {2}unit-tests:)/m)[1];

  assert.match(staticChecks, /run: npm run check:release-notes/);
  assert.match(staticChecks, /PULL_REQUEST_BODY: \$\{\{ github\.event\.pull_request\.body \}\}/);
  assert.doesNotMatch(
    staticChecks,
    /run:[^\n]*github\.event\.pull_request\.body/,
    'Interpolating a pull request body into a run block executes author supplied text as shell.',
  );
});

test('the required check name the release gate waits for still exists in CI', () => {
  const releaseWorkflow = readWorkflow('release.yml');
  const requiredChecks = releaseWorkflow
    .match(/REQUIRED_CHECKS=\(\s*([\s\S]*?)\)/)[1]
    .match(/"([^"]+)"/g)
    .map((check) => check.slice(1, -1));

  assert.ok(
    requiredChecks.includes('quality'),
    'Renaming the aggregate job without updating the release gate would stall every release.',
  );
  assert.match(ciWorkflow, /^ {4}name: quality$/m);
});

test('CI validates the exact commit that landed on the protected branch', () => {
  assert.match(
    ciWorkflow,
    /VALIDATED_REF: \$\{\{ github\.event_name == 'push' && github\.sha \|\| '' \}\}/,
  );
  const jobs = ciWorkflow.match(/^jobs:\n([\s\S]*)$/m)[1].split(/^ {2}([a-z][a-z-]*):$/m);
  const checkoutJobs = [];
  for (let index = 1; index < jobs.length; index += 2) {
    const name = jobs[index];
    if (name === 'quality') {
      continue;
    }
    assert.match(
      jobs[index + 1],
      /uses: actions\/checkout@[^\n]*\n\s*with:\n\s*ref: \$\{\{ env\.VALIDATED_REF \}\}/,
      `${name} must check out the validated ref so every layer agrees on one tree.`,
    );
    checkoutJobs.push(name);
  }
  assert.ok(checkoutJobs.includes('vscode-ui-smoke'));
});

test('the UI smoke job installs the packaging artifact and runs the explicit ExTester steps', () => {
  const job = ciWorkflow.match(/^ {2}vscode-ui-smoke:\n([\s\S]*?)(?=\n {2}quality:)/m)?.[1] ?? '';
  assert.match(job, /needs: packaging/);
  assert.match(job, /fail-fast: false/);
  assert.match(job, /os: \[ubuntu-latest, windows-latest, macos-15-intel\]/);
  assert.match(job, /vscode: \[stable\]/);
  assert.match(job, /- os: ubuntu-latest\n\s+vscode: 1\.103\.0/);
  assert.match(job, /uses: actions\/download-artifact@37930b1c2abaa49bbe596cd826c3c89aef350131 # v7/);
  assert.match(job, /name: ledgerboard-vsix\n\s+path: artifacts/);
  assert.match(job, /vsix=\(artifacts\/\*\.vsix\)/);
  assert.match(job, /"\$\{#vsix\[@\]\}" -ne 1/);
  assert.match(job, /LEDGERBOARD_UI_VSIX=\$\{vsix\[0\]\}/);
  for (const name of ['CODE_VERSION', 'TEST_RESOURCES', 'EXTENSIONS_FOLDER']) {
    assert.match(job, new RegExp(`^ {6}${name}:`, 'm'));
  }
  assert.match(job, /CODE_VERSION: \$\{\{ matrix\.vscode == 'stable' && 'latest' \|\| matrix\.vscode \}\}/);
  const jobEnvironment = job.match(/^ {4}env:\n([\s\S]*?)(?=\n {4}steps:)/m)?.[1] ?? '';
  assert.doesNotMatch(jobEnvironment, /runner\./, 'The runner context is unavailable in job-level env.');
  assert.match(jobEnvironment, /TEST_RESOURCES: \$\{\{ github\.workspace \}\}\/\.\.\/ledgerboard-ui/);
  assert.match(jobEnvironment, /EXTENSIONS_FOLDER: \$\{\{ github\.workspace \}\}\/\.\.\/ledgerboard-ui\/extensions/);
  const commands = [...job.matchAll(/npx --no-install extest (get-vscode|get-chromedriver|install-vsix|run-tests)/g)]
    .map(([, step]) => step);
  assert.deepEqual([...new Set(commands)], ['get-vscode', 'get-chromedriver', 'install-vsix', 'run-tests']);
  assert.equal(commands.filter((step) => step === 'run-tests').length, 2);
  assert.match(job, /install-vsix -f "\$LEDGERBOARD_UI_VSIX"/);
  assert.match(job, /xvfb-run -a/);
  assert.match(job, /xvfb-run -a -s '-screen 0 1024x768x24' npx --no-install extest run-tests/);
  assert.match(job, /if: runner\.os == 'Linux'/);
  assert.match(job, /if: runner\.os != 'Linux'/);
  assert.doesNotMatch(job, /setup-and-run|EXTENSION_DEV_PATH/);
  assert.match(job, /name: vscode-ui-smoke-\$\{\{ matrix\.os \}\}-\$\{\{ matrix\.vscode \}\}/);
  assert.match(job, /if: \$\{\{ failure\(\) \}\}/);
  assert.match(job, /screenshots\/[\s\S]*reports\/[\s\S]*settings\/logs\/[\s\S]*crashes\/[\s\S]*\*\.log/);
  assert.match(job, /include-hidden-files: true/);
});

test('extension host integration also enforces stable and minimum VS Code on distinct artifacts', () => {
  const job = ciWorkflow.match(/^ {2}integration-tests:\n([\s\S]*?)(?=\n {2}performance:)/m)?.[1] ?? '';
  assert.match(job, /strategy:\n\s+fail-fast: false\n\s+matrix:\n\s+vscode: \[stable, 1\.103\.0\]/);
  assert.match(job, /LEDGERBOARD_VSCODE_VERSION: \$\{\{ matrix\.vscode \}\}/);
  assert.match(job, /name: integration-diagnostics-\$\{\{ matrix\.vscode \}\}/);
});

test('the webview job installs only the browser binary on the hosted runner', () => {
  const webview = ciWorkflow.match(/^ {2}webview-tests:\n([\s\S]*?)(?=\n {2}browser-compatibility:)/m)[1];

  assert.match(webview, /run: npx playwright install chromium/);
  assert.doesNotMatch(
    webview,
    /playwright install(?: --with-deps|-deps)/,
    'The hosted runner provides Chromium system libraries, so apt-based dependency '
      + 'installation can hang on an unavailable mirror.',
  );
});

test('the existing webview job runs the default suite and no extra browser engines', () => {
  const webview = ciWorkflow.match(/^ {2}webview-tests:\n([\s\S]*?)(?=\n {2}browser-compatibility:)/m)[1];

  assert.match(webview, /run: npx playwright test\s*$/m);
  assert.match(webview, /run: npx playwright install chromium\s*$/m);
  assert.doesNotMatch(webview, /playwright (?:install|test)[^\n]*(?:firefox|webkit|--project=(?!chromium-visual(?:\s|$)))/i);
  assert.match(webview, /if: \$\{\{ github\.event_name == 'workflow_dispatch' && inputs\.update-visual-baselines \}\}\n\s+run: npx playwright test --project=chromium-visual --update-snapshots/);
});

test('the browser compatibility job installs and runs only the two opt-in engines', () => {
  const webview = ciWorkflow.match(/^ {2}webview-tests:\n([\s\S]*?)(?=\n {2}browser-compatibility:)/m)?.[1] ?? '';
  const browser = ciWorkflow.match(/^ {2}browser-compatibility:\n([\s\S]*?)(?=\n {2}integration-tests:)/m)?.[1] ?? '';
  assert.match(webview, /run: npx playwright install chromium\s*$/m);
  assert.match(webview, /run: npx playwright test\s*$/m);
  assert.doesNotMatch(webview, /playwright (?:install|test)[^\n]*(?:firefox|webkit|--project=(?!chromium-visual(?:\s|$)))/i);
  assert.match(browser, /runs-on: ubuntu-latest/);
  assert.match(browser, /run: npx playwright install --with-deps firefox webkit\s*$/m);
  assert.match(browser, /run: npx playwright test --project=firefox-smoke --project=webkit-smoke\s*$/m);
  assert.doesNotMatch(browser, /playwright (?:install|test)[^\n]*chromium/i);
  assert.match(browser, /name: browser-compatibility-report/);
  assert.match(browser, /if: \$\{\{ !cancelled\(\) \}\}/);
  assert.match(browser, /playwright-report\/[\s\S]*test-results\//);
  assert.match(browser, /continue-on-error: true/);
  assert.match(browser, /if: steps\.browser-install\.outcome == 'failure'/);
  assert.match(browser, /--user "\$\(id -u\):\$\(id -g\)"/);
  assert.match(browser, /-e CI=true -e GITHUB_ACTIONS=true/);
  assert.match(browser, /mcr\.microsoft\.com\/playwright:v1\.66\.0-noble/);
  assert.match(browser, /npm ci && npx playwright test --project=firefox-smoke --project=webkit-smoke/);
  const lock = JSON.parse(fs.readFileSync(path.join(REPOSITORY_ROOT, 'package-lock.json'), 'utf8'));
  const version = lock.packages['node_modules/@playwright/test'].version;
  assert.ok(browser.includes(`mcr.microsoft.com/playwright:v${version}-noble`));
});

test('Firefox and WebKit target smoke, browser input, project storage and startup without leaking into other specs', async () => {
  const { default: config } = await import('../../playwright.config.mjs');
  const projects = new Map(config.projects.map((project) => [project.name, project]));
  for (const [name, engine, descriptor] of [
    ['firefox-smoke', 'firefox', 'Desktop Firefox'],
    ['webkit-smoke', 'webkit', 'Desktop Safari'],
  ]) {
    const project = projects.get(name);
    assert.ok(project, `Missing ${name}`);
    const { devices } = await import('@playwright/test');
    assert.equal(project.default, false);
    assert.deepEqual(project.testMatch, ['**/smoke.spec.mjs', '**/browser-compat.spec.mjs', '**/project-onedrive.spec.mjs', '**/first-paint.spec.mjs']);
    assert.equal(project.testIgnore, undefined);
    assert.equal(project.use.browserName, engine);
    assert.equal(project.use.defaultBrowserType, devices[descriptor].defaultBrowserType);
    assert.equal(project.use.userAgent, devices[descriptor].userAgent);
    assert.equal(project.use.isMobile, false);
    assert.equal(project.use.hasTouch, false);
    assert.deepEqual(project.use.viewport, { width: 1280, height: 720 });
  }
  const smoke = fs.readFileSync(path.join(REPOSITORY_ROOT, 'test/webview/specs/smoke.spec.mjs'), 'utf8');
  assert.doesNotMatch(smoke, /newCDPSession|CDPSession|connectOverCDP|chromium/i);
});

test('visual baselines are Chromium-only, Linux-only and project independent', async () => {
  const { default: config } = await import('../../playwright.config.mjs');
  const projects = new Map(config.projects.map((project) => [project.name, project]));
  const visual = projects.get('chromium-visual');
  assert.ok(visual, 'Missing the dedicated visual project.');
  assert.notEqual(visual.default, false);
  assert.equal(visual.testMatch, '**/visual-baselines.spec.mjs');
  assert.equal(visual.use.browserName, 'chromium');
  assert.equal(visual.use.colorScheme, 'light');
  assert.deepEqual(visual.use.viewport, { width: 1280, height: 720 });
  assert.equal(visual.snapshotPathTemplate, '{testDir}/{testFileDir}/{testFileName}-snapshots/{arg}{ext}');
  const dark = projects.get('chromium-dark');
  assert.ok(dark.testIgnore.includes('**/visual-baselines.spec.mjs'));
  for (const name of ['firefox-smoke', 'webkit-smoke']) {
    assert.deepEqual(projects.get(name)?.testMatch, ['**/smoke.spec.mjs', '**/browser-compat.spec.mjs', '**/project-onedrive.spec.mjs', '**/first-paint.spec.mjs']);
  }
  const spec = fs.readFileSync(path.join(REPOSITORY_ROOT, 'test/webview/specs/visual-baselines.spec.mjs'), 'utf8');
  assert.match(spec, /process\.platform !== 'linux'/);
  assert.match(spec, /browserName !== 'chromium'/);
  assert.match(spec, /animations: 'disabled'/);
  assert.match(spec, /caret: 'hide'/);
  assert.match(spec, /document\.fonts\.ready/);
  assert.doesNotMatch(spec, /Liberation Sans/);
  assert.match(spec, /page\.locator\('#appShell > main'\)/);
  for (const surface of ['board-desktop', 'board-narrow', 'ticket-dialog']) {
    assert.ok(spec.includes(`${surface}-linux.png`), `Missing ${surface} snapshot.`);
  }
  const snapshots = path.join(REPOSITORY_ROOT, 'test/webview/specs/visual-baselines.spec.mjs-snapshots');
  for (const surface of ['board-desktop', 'board-narrow', 'ticket-dialog']) {
    const snapshot = fs.readFileSync(path.join(snapshots, `${surface}-linux.png`));
    assert.equal(snapshot.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  }
  const webview = ciWorkflow.match(/^ {2}webview-tests:\n([\s\S]*?)(?=\n {2}browser-compatibility:)/m)?.[1] ?? '';
  assert.match(webview, /run: npx playwright test\s*$/m);
  assert.match(webview, /fc-match -f '%\{family\}\\n' 'Liberation Sans'/);
  assert.match(webview, /fc-match -f '%\{family\}\\n' 'Liberation Mono'/);
  assert.match(webview, /name: visual-baselines/);
  assert.match(webview, /test\/webview\/specs\/visual-baselines\.spec\.mjs-snapshots\//);
  assert.match(webview, /npx playwright test --project=chromium-visual --update-snapshots --workers=1 --repeat-each=3/);
  assert.match(ciWorkflow, /update-visual-baselines:/);
});

test('the dedicated Chromium smoke matrix is isolated from the existing projects', async () => {
  const { default: config } = await import('../../playwright.config.mjs');
  const projects = new Map(config.projects.map((project) => [project.name, project]));
  const sizes = [
    [390, 844],
    [768, 1024],
    [1280, 720],
    [1920, 1080],
  ];
  const smokeNames = sizes.flatMap(([width]) => (
    ['light', 'dark'].map((theme) => `chromium-smoke-${width}-${theme}`)
  ));
  const smokeFile = 'test/webview/specs/smoke.spec.mjs';
  const matches = (patterns) => (Array.isArray(patterns) ? patterns : [patterns])
    .filter(Boolean).some((pattern) => path.matchesGlob(smokeFile, pattern));

  assert.deepEqual([...projects.keys()].filter((name) => name.startsWith('chromium-smoke-')), smokeNames);
  assert.equal(config.testMatch, '**/*.spec.mjs');
  assert.equal(config.retries, process.env.CI ? 1 : 0);
  assert.equal(projects.get('chromium-dark').use.colorScheme, 'dark');
  assert.equal(projects.get('chromium-dark').testMatch, undefined);
  assert.deepEqual(projects.get('chromium-dark').testIgnore, [
    '**/responsive.spec.mjs', '**/smoke.spec.mjs', '**/browser-compat.spec.mjs', '**/visual-baselines.spec.mjs',
  ]);
  assert.deepEqual(projects.get('chromium-light').testMatch, [
    '**/rendering.spec.mjs', '**/label-colors.spec.mjs',
  ]);
  assert.equal(projects.get('chromium-light').use.colorScheme, 'light');
  assert.equal(projects.get('chromium-narrow').testMatch, '**/responsive.spec.mjs');
  assert.deepEqual(projects.get('chromium-narrow').use.viewport, { width: 620, height: 900 });

  for (const [width, height] of sizes) {
    for (const colorScheme of ['light', 'dark']) {
      const project = projects.get(`chromium-smoke-${width}-${colorScheme}`);
      if (width === 1280 && colorScheme === 'light') {
        assert.deepEqual(project.testMatch, ['**/smoke.spec.mjs', '**/browser-compat.spec.mjs']);
      } else {
        assert.equal(project.testMatch, '**/smoke.spec.mjs');
      }
      assert.equal(project.testIgnore, undefined);
      assert.equal(project.use.browserName, 'chromium');
      assert.equal(project.use.defaultBrowserType, 'chromium');
      assert.deepEqual(project.use.viewport, { width, height });
      assert.equal(project.use.colorScheme, colorScheme);
      assert.equal(project.use.isMobile, false);
      assert.equal(project.use.hasTouch, false);
    }
  }
  for (const [name, project] of projects) {
    if (smokeNames.includes(name) || name === 'firefox-smoke' || name === 'webkit-smoke') continue;
    assert.ok(matches(project.testIgnore) || !matches(project.testMatch ?? config.testMatch),
      `${name} must not duplicate the dedicated smoke spec`);
  }
  const smokeSource = fs.readFileSync(path.join(REPOSITORY_ROOT, smokeFile), 'utf8');
  assert.match(smokeSource, /test\.describe\.configure\(\{\s*retries:\s*0\s*\}\)/);
});

test('every CI checkout refuses to persist the workflow credential', () => {
  const checkouts = ciWorkflow.match(/uses: actions\/checkout@[0-9a-f]{40}/g) ?? [];
  const persistFlags = ciWorkflow.match(/persist-credentials: false/g) ?? [];
  assert.equal(
    checkouts.length,
    persistFlags.length,
    'A checkout that persists credentials leaves a push-capable token on disk for later steps.',
  );
});

test('every CI job declares a timeout so a hung run cannot block the queue', () => {
  const jobsSection = ciWorkflow.match(/^jobs:\n([\s\S]*)$/m)[1];
  const jobs = jobsSection.match(/^ {2}[a-z][a-z-]*:$/gm) ?? [];
  const timeouts = jobsSection.match(/^ {4}timeout-minutes: \d+$/gm) ?? [];
  assert.equal(jobs.length, timeouts.length, 'Each CI job needs a timeout-minutes value.');
});

test('every npm script CI runs is reachable from preflight', () => {
  // A check that only exists in the workflow cannot be reproduced locally, so it
  // fails for the first time in CI. `npm run preflight` must be the whole gate.
  const { scripts } = JSON.parse(
    fs.readFileSync(path.join(REPOSITORY_ROOT, 'package.json'), 'utf8'),
  );

  const referenced = (command) => {
    const names = new Set();
    for (const [, name] of command.matchAll(/npm run ([\w:@./-]+)/g)) {
      names.add(name);
    }
    for (const [, list] of command.matchAll(/npm-run-all2\s+-[sp]\s+([^&|\n]+)/g)) {
      for (const token of list.trim().split(/\s+/)) {
        if (token.startsWith('-')) {
          continue;
        }
        if (token.includes('*')) {
          const prefix = token.slice(0, token.indexOf('*'));
          Object.keys(scripts)
            .filter((candidate) => candidate.startsWith(prefix))
            .forEach((candidate) => names.add(candidate));
        } else {
          names.add(token);
        }
      }
    }
    return names;
  };

  const reachable = new Set();
  const pending = ['preflight'];
  while (pending.length > 0) {
    const name = pending.pop();
    if (reachable.has(name) || !(name in scripts)) {
      continue;
    }
    reachable.add(name);
    pending.push(`pre${name}`, `post${name}`, ...referenced(scripts[name]));
  }

  const missing = [...ciWorkflow.matchAll(/npm run ([\w:@./-]+)/g)]
    .map(([, name]) => name)
    .filter((name) => !reachable.has(name));

  assert.deepEqual(
    [...new Set(missing)],
    [],
    'CI runs scripts that `npm run preflight` never reaches, so a contributor '
    + `cannot reproduce the failure before pushing: ${missing.join(', ')}`,
  );
});
