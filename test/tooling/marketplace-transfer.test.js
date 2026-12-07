const assert = require('node:assert/strict');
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

test('preserves the installed Marketplace identity in source and Extension Host tests', () => {
  assert.equal(manifest.publisher, 'ricky-g');
  assert.equal(manifest.name, 'ledgerboard');
  assert.equal(`${manifest.publisher}.${manifest.name}`, 'ricky-g.ledgerboard');
  assert.equal(manifest.repository.url, 'https://github.com/Ricky-G/ledgerboard.git');
  assert.equal(manifest.homepage, 'https://github.com/Ricky-G/ledgerboard#readme');
  assert.equal(manifest.bugs.url, 'https://github.com/Ricky-G/ledgerboard/issues');
  assert.match(read('src/test/extension.test.ts'), /getExtension\('ricky-g\.ledgerboard'\)/);
});

test('keeps package version and Release Please state aligned', () => {
  assert.equal(lockfile.version, manifest.version);
  assert.equal(lockfile.packages[''].version, manifest.version);
  assert.equal(releaseManifest['.'], manifest.version);
  assert.equal(releaseConfig.packages['.']['package-name'], manifest.name);
  assert.match(releaseWorkflow, /test "\$RELEASE_TAG" = "v\$PACKAGE_VERSION"/);
});

test('documents the pre-transfer baseline and owner-only transfer checks', () => {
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
    auditDocs,
    /ledgerboard\.app/,
    'The transfer audit must not select a website owned by an independent workstream.',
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
