const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { REPOSITORY_ROOT } = require('../helpers/repository.js');
const {
  collectActiveExceptions,
  evaluateAuditReport,
  loadActiveExceptions,
} = require('../../scripts/audit-dependencies');

const dependencySecurityWorkflow = fs.readFileSync(
  path.join(REPOSITORY_ROOT, '.github', 'workflows', 'dependency-security.yml'),
  'utf8',
);
const dependencyReviewWorkflow = fs.readFileSync(
  path.join(REPOSITORY_ROOT, '.github', 'workflows', 'dependency-review.yml'),
  'utf8',
);
const lockfile = JSON.parse(fs.readFileSync(
  path.join(REPOSITORY_ROOT, 'package-lock.json'),
  'utf8',
));

function auditReport(vulnerabilities) {
  return { vulnerabilities };
}

test('dependency audit exceptions only allow the documented advisory IDs', () => {
  const advisory = 'https://github.com/advisories/GHSA-mh99-v99m-4gvg';
  const exceptions = collectActiveExceptions([{
    advisory,
    owner: 'Ricky-G',
    expires: '2027-01-01',
    remediation: 'docs/dependency-security-exceptions.md#test',
    reason: 'Synthetic exception for audit policy coverage.',
  }], new Date('2026-07-25T00:00:00Z'));
  const report = auditReport({
    tool: {
      severity: 'high',
      via: ['transitive'],
    },
    transitive: {
      severity: 'high',
      via: [
        {
          url: advisory,
        },
      ],
    },
    unknown: {
      severity: 'critical',
      via: [{
        url: 'https://github.com/advisories/GHSA-unknown',
      }],
    },
    unresolved: {
      severity: 'high',
      via: ['missing'],
    },
  });

  assert.deepEqual(evaluateAuditReport(report, exceptions), [{
    name: 'unknown',
    advisories: ['https://github.com/advisories/GHSA-unknown'],
  }, {
    name: 'unresolved',
    advisories: ['unresolved:missing'],
  }]);
});

test('dependency audit exceptions expire', () => {
  assert.throws(
    () => collectActiveExceptions([{
      advisory: 'https://github.com/advisories/GHSA-expired',
      owner: 'Ricky-G',
      expires: '2026-10-31',
      remediation: 'docs/dependency-security-exceptions.md#test',
      reason: 'Synthetic expired exception for audit policy coverage.',
    }], new Date('2026-11-01T00:00:00Z')),
    /Dependency audit exception expired/,
  );
});

test('dependency security runs the strict exception-aware audit command', () => {
  assert.match(dependencySecurityWorkflow, /run: npm run audit:dependencies/);
  assert.doesNotMatch(dependencySecurityWorkflow, /run: npm audit --audit-level=high/);
});

test('dependency review allowlists only the documented advisory IDs', () => {
  const exceptions = loadActiveExceptions(new Date('2026-12-06T00:00:00Z'));
  const configuredAllowlist = dependencyReviewWorkflow.match(/allow-ghsas: ([^\r\n]+)/);
  const configuredAdvisories = configuredAllowlist ? configuredAllowlist[1].split(',').sort() : [];
  const documentedAdvisories = [...exceptions.keys()]
    .map((advisory) => advisory.slice(advisory.lastIndexOf('/') + 1))
    .sort();

  assert.match(dependencyReviewWorkflow, /fail-on-scopes: runtime,development,unknown/);
  assert.deepEqual(configuredAdvisories, documentedAdvisories);
});

test('every resolved minimatch copy includes the published security fixes', () => {
  const minimumPatchedVersion = [11, 0, 8];
  const versions = Object.entries(lockfile.packages)
    .filter(([location]) => /(^|\/)node_modules\/minimatch$/.test(location))
    .map(([location, metadata]) => ({
      location,
      version: metadata.version,
      parts: metadata.version.split('.').map(Number),
    }));
  const vulnerable = versions.filter(({ parts }) => {
    for (let index = 0; index < minimumPatchedVersion.length; index += 1) {
      if (parts[index] !== minimumPatchedVersion[index]) {
        return parts[index] < minimumPatchedVersion[index];
      }
    }
    return false;
  });

  assert.ok(versions.length > 0, 'the lockfile must contain the minimatch dependency graph');
  assert.deepEqual(
    vulnerable.map(({ location, version }) => ({ location, version })),
    [],
    'all minimatch copies must be at least 11.0.8',
  );
});
