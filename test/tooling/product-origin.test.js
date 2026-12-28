const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { REPOSITORY_ROOT, repositoryPath } = require('../helpers/repository.js');
const {
  EXPECTED_POLICY,
  POLICY_FILE,
  checkCredentialMaterial,
  checkFiles,
  checkRuntimeOrigin,
  comparePolicy,
  isEnvironmentFile,
  isRuntimeFile,
  main,
  readPolicy,
  readTrackedFile,
  reportProblems,
  trackedFiles,
} = require('../../scripts/check-product-origin.js');

function read(...segments) {
  return fs.readFileSync(path.join(REPOSITORY_ROOT, ...segments), 'utf8');
}

test('the browser app documents its permanent origin and sends readers to that address', () => {
  const readme = read('README.md');
  assert.match(readme, /\[LedgerBoard\]\(https:\/\/ledgerboard\.app\/\)/);
  assert.doesNotMatch(readme, /canonical application URL|product-origin runbook/);
  const appUrls = [...readme.matchAll(/https?:\/\/(?:www\.)?ledgerboard\.app(?:\/[^\s)`]*)?/g)].map((match) => match[0]);
  assert.ok(appUrls.length);
  assert.ok(appUrls.every((url) => url === 'https://ledgerboard.app/'));
  assert.doesNotMatch(readme, /https?:\/\/[^/\s)]+\.github\.io\//);

  const policy = read('docs', 'product-origin.md');
  assert.match(policy, /canonical application URL is `https:\/\/ledgerboard\.app\/`/);
  assert.match(policy, /`https:\/\/www\.ledgerboard\.app\/` is redirect-only/);
  assert.match(policy, /clouddev\.blog.*blog/);
  assert.match(policy, /ricky-g\.com.*maintainer/);
  assert.match(policy, /hosting provider changes must preserve the origin/);
  assert.match(policy, /product repository publishes through the manual `Pages` Actions workflow/);
});

test('the origin runbook gates DNS publication on ownership and keeps recovery evidence private', () => {
  const policy = read('docs', 'product-origin.md');
  assert.match(policy, /Private ownership and recovery record/);
  assert.match(policy, /multi-factor authentication/);
  assert.match(policy, /expiry date.*renewal/);
  assert.match(policy, /outside public source control/);
  assert.match(policy, /GitHub Pages domain verification.*LedgerBoardApp/);
  assert.match(policy, /organization profile.*not.*Pages domain verification/);
  assert.match(policy, /before publishing.*A\/AAAA.*CNAME/);
  assert.match(policy, /Do not publish wildcard DNS records/);
  assert.match(policy, /CAA.*0 issue "letsencrypt\.org"/);
  assert.match(policy, /two independent networks/);
  assert.match(policy, /Two public resolvers.*not.*two independent networks/);
  assert.match(policy, /mixed-content/);
  assert.match(policy, /remove.*Pages DNS.*before.*unlinking/);
});

test('registration evidence supersedes the old lookup failure without certifying account control or launch', () => {
  const section = read('docs', 'product-origin.md')
    .split('## Public preparation evidence\n')[1]
    .split('## References')[0];
  const evidence = section.replace(/\s+/g, ' ');

  assert.match(evidence, /Registry RDAP.*HTTP 200.*Cloudflare/);
  assert.match(evidence, /NS.*martin\.ns\.cloudflare\.com.*opal\.ns\.cloudflare\.com/);
  for (const resolver of ['Google', 'Cloudflare']) {
    const rows = section.split(/\r?\n/);
    const apex = rows.find((row) => row.startsWith(`| ${resolver} DNS-over-HTTPS: apex A/AAAA |`));
    const www = rows.find((row) => row.startsWith(`| ${resolver} DNS-over-HTTPS: \`www\` CNAME |`));
    assert.ok(apex, `The evidence must include ${resolver}'s apex address lookup.`);
    assert.ok(www, `The evidence must include ${resolver}'s redirect-host lookup.`);
    assert.match(apex, /Status: 0.*no answers \(NODATA\)/);
    assert.match(www, /Status: 3.*NXDOMAIN/);
  }
  assert.match(evidence, /Registration does not verify account control/);
  assert.match(evidence, /Cloudflare account MFA, privacy, recovery, expiry\/renewal evidence.*remain pending/);
  assert.match(evidence, /2026-12-08 live cutover check/);
  assert.match(evidence, /custom domain `ledgerboard\.app` as verified with HTTPS enforcement/);
  assert.match(evidence, /serves a 1 KB.*coming soon.*placeholder/);
  assert.match(evidence, /two-network launch checks.*remain pending/);
  assert.doesNotMatch(evidence, /domain not found|before registration|NXDOMAIN\) for both/);
});

test('the committed policy exactly preserves the approved canonical origin design', () => {
  assert.deepEqual(readPolicy(), EXPECTED_POLICY);
  assert.deepEqual(comparePolicy(readPolicy(), EXPECTED_POLICY), []);
});

test('the policy rejects a changed scheme, Pages target, or unreviewed credential field', () => {
  const changed = structuredClone(EXPECTED_POLICY);
  changed.canonical.origin = 'http://ledgerboard.app';
  changed.github.pagesHost = 'example.github.io';
  changed.registrar = { apiToken: 'not committed' };

  const problems = comparePolicy(changed, EXPECTED_POLICY);

  assert.ok(problems.some((problem) => /canonical\.origin/.test(problem)));
  assert.ok(problems.some((problem) => /github\.pagesHost/.test(problem)));
  assert.ok(problems.some((problem) => /policy\.registrar/.test(problem)));
  assert.deepEqual(comparePolicy({}, []), ['policy must be an array.']);
  assert.deepEqual(
    comparePolicy([], ['approved']),
    ['policy must contain 1 approved values.', 'policy[0] must equal "approved".'],
  );
  assert.deepEqual(comparePolicy([], {}), ['policy must be an object.']);
});

test('the policy rejects malformed or incomplete DNS sets and canonical objects', () => {
  for (const [mutate, expected] of [
    [(policy) => { policy.dns.apex.A = null; }, /policy\.dns\.apex\.A must be an array/],
    [(policy) => { policy.dns.apex.A.pop(); }, /policy\.dns\.apex\.A must contain 4 approved values/],
    [(policy) => { policy.canonical = []; }, /policy\.canonical must be an object/],
  ]) {
    const changed = structuredClone(EXPECTED_POLICY);
    mutate(changed);
    assert.ok(comparePolicy(changed, EXPECTED_POLICY).some((problem) => expected.test(problem)));
  }
});

test('runtime checks allow the canonical and explicitly approved HTTPS origins', () => {
  const userinfoOrigin = ['https://user', 'ledgerboard.app'].join('@');
  const spoofedUserinfoOrigin = ['https://ledgerboard.app', 'evil.example'].join('@');
  assert.deepEqual(
    checkRuntimeOrigin('src/webview/app.js', 'const origin = "https://ledgerboard.app/app";'),
    [],
  );
  assert.deepEqual(
    checkRuntimeOrigin('src/webview/app.js', 'const host = "ledgerboard.app";'),
    [],
  );
  assert.deepEqual(
    checkRuntimeOrigin('src/webview/app.js', 'const origin = "https://cdn.example/app";'),
    [],
  );
  assert.deepEqual(
    checkRuntimeOrigin('src/webview/app.js', 'const origin = "//%";'),
    [],
  );
  assert.deepEqual(
    checkRuntimeOrigin(
      'src/webview/google-drive-storage.js',
      'const origin = "https://api.ledgerboard.app/google-drive";',
    ),
    [],
  );
  assert.deepEqual(
    checkRuntimeOrigin('src/webview/app.js', 'const host = "api.ledgerboard.app";'),
    [],
  );

  for (const [content, expected] of [
    ['const origin = "http://ledgerboard.app";', /must use https:\/\/ledgerboard\.app/],
    ['const origin = "https://www.ledgerboard.app";', /must use https:\/\/ledgerboard\.app/],
    ['const host = "www.ledgerboard.app";', /must use https:\/\/ledgerboard\.app/],
    ['const origin = "//ledgerboard.app";', /must use https:\/\/ledgerboard\.app/],
    ['const origin = "https://ledgerboard.app.evil.example";', /must use https:\/\/ledgerboard\.app/],
    [`const origin = "${userinfoOrigin}";`, /must use https:\/\/ledgerboard\.app/],
    [`const origin = "${spoofedUserinfoOrigin}";`, /must use https:\/\/ledgerboard\.app/],
    ['const origin = "http://api.ledgerboard.app";', /must use https:\/\/api\.ledgerboard\.app/],
    ['const origin = "https://api.ledgerboard.app:8443";', /must use https:\/\/api\.ledgerboard\.app/],
    ['const origin = "https://oauth.ledgerboard.app";', /must use https:\/\/ledgerboard\.app/],
    ['const origin = "https://clouddev.blog";', /outside the product runtime role/],
    ['const host = "clouddev.blog";', /outside the product runtime role/],
    ['const origin = "https://ricky-g.com";', /outside the product runtime role/],
  ]) {
    assert.ok(
      checkRuntimeOrigin('media/index.html', content).some((problem) => expected.test(problem)),
      `The runtime must reject ${content}.`,
    );
  }
});

test('runtime origin checks handle schemes, ports, and domain boundaries without rejecting unrelated links', () => {
  for (const reference of [
    'https://ledgerboard.app:8443/',
    'ftp://ledgerboard.app/',
    '//www.ledgerboard.app/',
    'https://docs.clouddev.blog/',
    'https://docs.ricky-g.com/',
  ]) {
    assert.equal(checkRuntimeOrigin('src/webview/app.js', `"${reference}"`).length, 1);
  }
  for (const reference of [
    'HTTPS://LEDGERBOARD.APP/path?query=1#top',
    'https://example.com/',
    'https://clouddev.blog.example.com/',
    'http://[invalid',
  ]) {
    assert.deepEqual(checkRuntimeOrigin('src/webview/app.js', `"${reference}"`), []);
  }
});

test('documentation may discuss non-runtime domains without assigning them a product role', () => {
  assert.deepEqual(
    checkRuntimeOrigin(
      'docs/product-origin.md',
      'The blog and maintainer sites remain outside the product runtime.',
    ),
    [],
  );
});

test('runtime paths are explicit and exclude operations documentation', () => {
  assert.equal(isRuntimeFile('package.json'), true);
  assert.equal(isRuntimeFile('src/webview/app.js'), true);
  assert.equal(isRuntimeFile('media/index.html'), true);
  assert.equal(isRuntimeFile('docs/product-origin.md'), false);
  assert.equal(isRuntimeFile('src\\webview\\app.js'), true);
  assert.equal(isRuntimeFile('package.json.backup'), false);
});

test('the origin check detects credential material without reporting its value', () => {
  const privateKey = ['-----BEGIN ', 'PRIVATE KEY-----'].join('');
  const githubToken = ['github_', 'pat_', '1234567890abcdefghij'].join('');
  const providerToken = ['CLOUDFLARE_', 'API_TOKEN=', 'abcd1234efgh5678ijkl'].join('');
  const cases = [
    ['private key material', privateKey],
    ['GitHub credential', githubToken],
    ['provider credential assignment', providerToken],
  ];

  for (const [label, credential] of cases) {
    const problems = checkCredentialMaterial('docs/private.md', credential);
    assert.ok(problems.some((problem) => problem.includes(label)));
    assert.ok(
      problems.every((problem) => !problem.includes(credential)),
      'A failure must identify the file and credential class without echoing it.',
    );
  }
});

test('environment files are forbidden and a deleted file is harmless', () => {
  assert.equal(isEnvironmentFile('.env'), true);
  assert.equal(isEnvironmentFile('config/.env.production'), true);
  assert.equal(isEnvironmentFile('docs/.environment.md'), false);
  assert.equal(isEnvironmentFile('config\\.env.production'), true);
  assert.deepEqual(
    checkCredentialMaterial('.env', ['DNS_', 'API_TOKEN=', 'abcd1234efgh5678ijkl'].join('')),
    ['.env: environment files cannot be committed.'],
  );
  assert.equal(readTrackedFile('docs/this-file-was-deleted.md'), null);
  assert.deepEqual(checkFiles(EXPECTED_POLICY, ['docs/deleted.md'], () => null), []);
});

test('the tracked working tree satisfies the origin and credential policy', () => {
  const files = trackedFiles();
  assert.ok(files.includes(POLICY_FILE), 'The scan must include untracked policy work in progress.');
  assert.deepEqual(checkFiles(readPolicy(), files, readTrackedFile), []);
});

test('CI and preflight run the origin check', () => {
  const packageJson = JSON.parse(fs.readFileSync(repositoryPath('package.json'), 'utf8'));
  const staticChecks = fs.readFileSync(
    repositoryPath('.github', 'workflows', 'ci.yml'),
    'utf8',
  ).match(/^  static-checks:\n([\s\S]*?)(?=\n  unit-tests:)/m)[1];

  assert.equal(
    packageJson.scripts['check:origin'],
    'node scripts/check-product-origin.js',
  );
  assert.match(packageJson.scripts.static, /check:origin/);
  assert.match(staticChecks, /run: npm run check:origin/);
});

test('the check reports sanitized failures and a successful repository count', () => {
  const errors = [];
  const logs = [];
  const out = { error: (line) => errors.push(line), log: (line) => logs.push(line) };

  assert.equal(reportProblems(['a: contains provider credential assignment.'], 2, out), 1);
  assert.deepEqual(errors, [
    'Canonical origin check failed:',
    '- a: contains provider credential assignment.',
  ]);
  assert.equal(reportProblems([], 2, out), 0);
  assert.deepEqual(logs, ['Canonical origin check passed: 2 repository files checked.']);
});

test('the command succeeds against the current working tree', () => {
  const output = [];
  const { log, error } = console;
  console.log = (line) => output.push(line);
  console.error = (line) => output.push(line);

  try {
    assert.equal(main(), 0);
    assert.match(output.join('\n'), /Canonical origin check passed/);
  } finally {
    console.log = log;
    console.error = error;
  }
});

test('the command reports an operational failure without leaking it as a success', () => {
  const output = [];
  const { log, error } = console;
  console.log = (line) => output.push(line);
  console.error = (line) => output.push(line);

  try {
    assert.equal(main({
      listFiles() {
        throw new Error('fixture git failure');
      },
    }), 1);
    assert.match(output.join('\n'), /Canonical origin check could not run:/);
    assert.doesNotMatch(output.join('\n'), /fixture git failure/);
  } finally {
    console.log = log;
    console.error = error;
  }
});

test('the command fails without echoing sensitive read or parse error messages', (t) => {
  const errors = [];
  const sensitiveValue = ['private', 'account', 'material'].join('-');
  t.mock.method(fs, 'readFileSync', () => { throw new Error(sensitiveValue); });
  t.mock.method(console, 'error', (line) => errors.push(line));

  assert.equal(main(), 1);
  assert.match(errors.join('\n'), /Canonical origin check could not run/);
  assert.ok(errors.every((line) => !line.includes(sensitiveValue)));
});
