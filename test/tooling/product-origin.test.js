const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { REPOSITORY_ROOT } = require('../helpers/repository.js');

function read(...segments) {
  return fs.readFileSync(path.join(REPOSITORY_ROOT, ...segments), 'utf8');
}

test('the browser app documents its permanent origin without advertising an unverified launch', () => {
  const readme = read('README.md');
  assert.match(readme, /canonical application URL is `https:\/\/ledgerboard\.app\/`/);
  assert.match(readme, /\[product-origin runbook\]\(docs\/product-origin\.md\)/);
  assert.match(readme, /not a hosted-launch announcement/);

  const policy = read('docs', 'product-origin.md');
  assert.match(policy, /`https:\/\/www\.ledgerboard\.app\/` is redirect-only/);
  assert.match(policy, /clouddev\.blog.*blog/);
  assert.match(policy, /ricky-g\.com.*maintainer/);
  assert.match(policy, /hosting provider changes must preserve the origin/);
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
  assert.match(evidence, /Cloudflare MFA, privacy, recovery, expiry\/renewal.*remain pending/);
  assert.match(evidence, /Pages domain verification.*DNS binding.*TLS.*redirect.*mixed-content.*two-network.*remain pending/);
  assert.doesNotMatch(evidence, /domain not found|before registration|NXDOMAIN\) for both/);
});
