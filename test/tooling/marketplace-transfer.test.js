const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { REPOSITORY_ROOT } = require('../helpers/repository.js');

function read(relativePath) {
  return fs.readFileSync(path.join(REPOSITORY_ROOT, relativePath), 'utf8')
    .replace(/\r\n/g, '\n');
}

const manifest = JSON.parse(read('package.json'));
const lockfile = JSON.parse(read('package-lock.json'));
const releaseManifest = JSON.parse(read('.release-please-manifest.json'));
const releaseConfig = JSON.parse(read('.release-please-config.json'));
const publishWorkflow = read('.github/workflows/publish.yml');
const credentialWorkflow = read('.github/workflows/marketplace-credential-health.yml');
const releaseWorkflow = read('.github/workflows/release.yml');

function trackedFiles() {
  return childProcess.execFileSync('git', ['ls-files'], {
    cwd: REPOSITORY_ROOT,
    encoding: 'utf8',
  }).split(/\r?\n/).filter(Boolean);
}

test('preserves the installed Marketplace identity with transferred repository metadata', () => {
  assert.equal(manifest.publisher, 'ricky-g');
  assert.equal(manifest.name, 'ledgerboard');
  assert.equal(`${manifest.publisher}.${manifest.name}`, 'ricky-g.ledgerboard');
  assert.equal(manifest.repository.url, 'https://github.com/LedgerBoardApp/ledgerboard.git');
  assert.equal(manifest.homepage, 'https://github.com/LedgerBoardApp/ledgerboard#readme');
  assert.equal(manifest.bugs.url, 'https://github.com/LedgerBoardApp/ledgerboard/issues');
  assert.match(read('src/test/extension.test.ts'), /getExtension\('ricky-g\.ledgerboard'\)/);
});

test('keeps active public surfaces on the transferred repository', () => {
  const historicalReferenceFiles = new Set([
    'CHANGELOG.md',
    'docs/marketplace-transfer.md',
  ]);
  const publicTextExtensions = new Set([
    '.js',
    '.json',
    '.md',
    '.mjs',
    '.ts',
    '.yml',
    '.yaml',
  ]);
  const staleReferences = [];

  for (const relativePath of trackedFiles()) {
    if (relativePath.startsWith('test/')
        || historicalReferenceFiles.has(relativePath)
        || !publicTextExtensions.has(path.extname(relativePath).toLowerCase())) {
      continue;
    }
    if (/\bRicky-G\/ledgerboard\b/i.test(read(relativePath))) {
      staleReferences.push(relativePath);
    }
  }

  assert.deepEqual(
    staleReferences,
    [],
    `Active public surfaces still reference the retired repository owner: ${staleReferences.join(', ')}`,
  );
});

test('README links users to every canonical project surface', () => {
  const readme = read('README.md');
  for (const url of [
    'https://github.com/LedgerBoardApp/ledgerboard',
    'https://github.com/LedgerBoardApp/ledgerboard/issues',
    'https://github.com/LedgerBoardApp/ledgerboard/discussions',
    'https://github.com/LedgerBoardApp/ledgerboard/security/advisories/new',
    'https://marketplace.visualstudio.com/items?itemName=ricky-g.ledgerboard',
    'https://ledgerboard.app/',
  ]) {
    assert.ok(readme.includes(url), `README is missing the canonical project URL ${url}`);
  }
});

test('keeps package version and Release Please state aligned', () => {
  assert.equal(lockfile.version, manifest.version);
  assert.equal(lockfile.packages[''].version, manifest.version);
  assert.equal(releaseManifest['.'], manifest.version);
  assert.equal(releaseConfig.packages['.']['package-name'], manifest.name);
  assert.match(releaseWorkflow, /test "\$RELEASE_TAG" = "v\$PACKAGE_VERSION"/);
});

test('documents the completed transfer and owner-only publishing checks', () => {
  const runbook = read('docs/marketplace-transfer.md');
  const auditDocs = `${runbook}\n${read('docs/releasing.md')}`;
  assert.match(read('docs/releasing.md'), /\[Marketplace transfer runbook\]\(marketplace-transfer\.md\)/);
  for (const invariant of [
    'ricky-g.ledgerboard',
    '`publisher: ricky-g`',
    '`name: ledgerboard`',
    '`Ricky-G/ledgerboard`',
    '`LedgerBoardApp/ledgerboard`',
    '`RELEASE_PLEASE_TOKEN`',
    '`VSCE_PAT`',
    '`VSCE_PAT_VALID_TO`',
    '`VSCE_GLOBAL_PAT_RETIREMENT`',
    'Owner-only',
    'Stop conditions',
    'Transfer completed: 2026-12-08',
    'No separate canonical website is established by this audit.',
  ]) {
    assert.ok(runbook.includes(invariant), `The Marketplace transfer runbook is missing ${invariant}.`);
  }
  assert.doesNotMatch(
    auditDocs,
    /VSCE_PAT(?:_VALID_TO|_GLOBAL_PAT_RETIREMENT)?\s*[:=]\s*[^\s`$<{][^\s`]*/,
    'Credential or credential-date values must not be documented.',
  );
  assert.doesNotMatch(
    runbook,
    /ledgerboard\.app/,
    'The transfer audit must not select a website owned by an independent workstream.',
  );
  assert.match(
    read('docs/releasing.md'),
    /`Pages` workflow never creates a tag, GitHub Release, package version, or Marketplace update,\nand it never uses the Marketplace credential/,
  );
  assert.match(
    read('docs/releasing.md'),
    /Keep `publisher: ricky-g` and `name: ledgerboard` unchanged for Marketplace releases/,
  );
});

test('documents the resolved main branch policy without a stale required-check discrepancy', () => {
  const gates = read('docs/pull-request-gates.md');
  const runbook = read('docs/marketplace-transfer.md');

  assert.match(gates, /`CI \/ quality` is the aggregate status check selected in the/);
  assert.match(gates, /CodeQL is enforced separately through the ruleset's code-scanning/);
  assert.match(gates, /The dependency and secret workflows provide independent security evidence/);
  assert.match(gates, /CodeQL errors and high-or-higher security alerts/);
  assert.match(gates, /no required approving review/);
  assert.doesNotMatch(gates, /one independent approving review/);
  assert.match(gates, /direct pushes, force pushes, and branch deletion blocked/);
  assert.doesNotMatch(
    runbook,
    /required-check discrepancy|main ruleset and documented required-check policy remain unresolved/i,
  );
});

test('retains the trusted Marketplace release boundary', () => {
  assert.match(publishWorkflow, /^ {4}environment: marketplace$/m);
  assert.match(publishWorkflow, /npm run test:packaging/);
  assert.match(publishWorkflow, /require\('\.\/package\.json'\)\.publisher \+ '\.' \+ require\('\.\/package\.json'\)\.name/);
  assert.match(credentialWorkflow, /environment: marketplace/);
  assert.match(credentialWorkflow, /npx vsce verify-pat ricky-g/);
  assert.match(releaseWorkflow, /^ {4}secrets: inherit$/m);
  assert.match(releaseWorkflow, /"quality"/);
  assert.match(releaseWorkflow, /"dependency-security"/);
  assert.match(releaseWorkflow, /"secret-scan"/);
  assert.match(releaseWorkflow, /"analyze"/);
});
