#!/usr/bin/env node
'use strict';

const childProcess = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const REPOSITORY_ROOT = path.resolve(__dirname, '..');
const POLICY_FILE = 'scripts/product-origin-policy.json';
const EXPECTED_POLICY = {
  schemaVersion: 1,
  canonical: {
    origin: 'https://ledgerboard.app',
    host: 'ledgerboard.app',
  },
  redirect: {
    origin: 'https://www.ledgerboard.app',
    host: 'www.ledgerboard.app',
    target: 'https://ledgerboard.app',
  },
  approvedServiceOrigins: [
    'https://api.ledgerboard.app',
  ],
  github: {
    organization: 'LedgerBoardApp',
    pagesHost: 'ledgerboardapp.github.io',
    verificationRecord: '_github-pages-challenge-LedgerBoardApp',
  },
  dns: {
    apex: {
      A: [
        '185.199.108.153',
        '185.199.109.153',
        '185.199.110.153',
        '185.199.111.153',
      ],
      AAAA: [
        '2606:50c0:8000::153',
        '2606:50c0:8001::153',
        '2606:50c0:8002::153',
        '2606:50c0:8003::153',
      ],
    },
    www: {
      CNAME: 'ledgerboardapp.github.io',
    },
    caa: {
      issue: ['letsencrypt.org'],
      issuewild: [';'],
    },
  },
  excludedProductOrigins: [
    'https://clouddev.blog',
    'https://ricky-g.com',
  ],
  runtimeFiles: [
    'package.json',
    'src',
    'media',
  ],
  credentialPolicy: {
    repositoryCopies: false,
  },
};

const CREDENTIAL_CHECKS = [
  {
    label: 'private key material',
    pattern: /-----BEGIN (?:RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----/,
  },
  {
    label: 'GitHub credential',
    pattern: /\b(?:github_pat_[A-Za-z0-9_]{20,}|gh[pousr]_[A-Za-z0-9]{20,})\b/,
  },
  {
    label: 'provider credential assignment',
    pattern: /\b(?:[A-Z][A-Z0-9_]+_)?(?:API_KEY|API_TOKEN|ACCESS_TOKEN|ACCESS_KEY_ID|SECRET_ACCESS_KEY|CLIENT_SECRET|AUTH_TOKEN|PASSWORD)\s*[:=]\s*["']?[A-Za-z0-9][A-Za-z0-9_./+=:-]{11,}/,
  },
];

function comparePolicy(actual, expected, location = 'policy') {
  const problems = [];
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual)) {
      return [`${location} must be an array.`];
    }
    if (actual.length !== expected.length) {
      problems.push(`${location} must contain ${expected.length} approved values.`);
    }
    expected.forEach((value, index) => {
      problems.push(...comparePolicy(actual[index], value, `${location}[${index}]`));
    });
    return problems;
  }

  if (expected && typeof expected === 'object') {
    if (!actual || typeof actual !== 'object' || Array.isArray(actual)) {
      return [`${location} must be an object.`];
    }
    for (const key of Object.keys(actual)) {
      if (!Object.hasOwn(expected, key)) {
        problems.push(`${location}.${key} is not part of the approved origin policy.`);
      }
    }
    for (const [key, value] of Object.entries(expected)) {
      problems.push(...comparePolicy(actual[key], value, `${location}.${key}`));
    }
    return problems;
  }

  if (actual !== expected) {
    problems.push(`${location} must equal ${JSON.stringify(expected)}.`);
  }
  return problems;
}

function normalizePath(relativePath) {
  return relativePath.replace(/\\/g, '/');
}

function isRuntimeFile(relativePath) {
  const normalized = normalizePath(relativePath);
  return EXPECTED_POLICY.runtimeFiles.some((entry) => {
    const normalizedEntry = normalizePath(entry).replace(/\/+$/, '');
    return normalized === normalizedEntry || normalized.startsWith(`${normalizedEntry}/`);
  });
}

function isHostOrSubdomain(host, domain) {
  return host === domain || host.endsWith(`.${domain}`);
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function approvedProductOrigins() {
  return [
    EXPECTED_POLICY.canonical.origin,
    ...EXPECTED_POLICY.approvedServiceOrigins,
  ].map((origin) => {
    const parsed = new URL(origin);
    return { host: parsed.hostname.toLowerCase(), origin: parsed.origin };
  });
}

function checkRuntimeOrigin(relativePath, content) {
  if (!isRuntimeFile(relativePath)) return [];

  const problems = [];
  const approvedOrigins = approvedProductOrigins();
  const originByHost = new Map(
    approvedOrigins.map(({ host, origin }) => [host, origin]),
  );
  const excludedHosts = EXPECTED_POLICY.excludedProductOrigins
    .map((origin) => new URL(origin).hostname);
  for (const host of excludedHosts) {
    const bareHostPattern = new RegExp(
      `(?:^|[^a-z0-9.-])(?:[a-z0-9-]+\\.)*${escapeRegExp(host)}(?=$|[^a-z0-9.-])`,
      'i',
    );
    if (bareHostPattern.test(content)) {
      problems.push(`${relativePath}: ${host} is outside the product runtime role.`);
    }
  }

  const productHostReferences = content.matchAll(
    /(?:[a-z0-9-]+\.)*ledgerboard\.app(?:\.[a-z0-9-]+)*/gi,
  );
  for (const match of productHostReferences) {
    if (!originByHost.has(match[0].toLowerCase())) {
      problems.push(
        `${relativePath}: product runtime URLs must use ${EXPECTED_POLICY.canonical.origin}.`,
      );
    }
  }

  const originReferences = content.matchAll(/(?:[a-z][a-z0-9+.-]*:)?\/\/[^\s"'<>`]+/gi);
  for (const match of originReferences) {
    const reference = match[0];
    let parsed;
    try {
      parsed = new URL(reference, EXPECTED_POLICY.canonical.origin);
    } catch {
      continue;
    }

    const host = parsed.hostname.toLowerCase();
    const excludedHost = excludedHosts.find((candidate) => isHostOrSubdomain(host, candidate));
    if (excludedHost) {
      continue;
    }

    const referencesProductDomain = host.startsWith(`${EXPECTED_POLICY.canonical.host}.`)
      || isHostOrSubdomain(host, EXPECTED_POLICY.canonical.host);
    if (!referencesProductDomain && !parsed.username && !parsed.password) continue;

    const approvedOrigin = originByHost.get(host);
    if (!reference.toLowerCase().startsWith('https://')
        || !approvedOrigin
        || parsed.origin !== approvedOrigin
        || parsed.username
        || parsed.password
        || parsed.port) {
      problems.push(
        `${relativePath}: product runtime URLs must use ${approvedOrigin ?? EXPECTED_POLICY.canonical.origin}.`,
      );
    }
  }

  return [...new Set(problems)];
}

function isEnvironmentFile(relativePath) {
  return /(?:^|\/)\.env(?:\..*)?$/i.test(normalizePath(relativePath));
}

function checkCredentialMaterial(relativePath, content) {
  const problems = [];
  if (isEnvironmentFile(relativePath)) {
    problems.push(`${relativePath}: environment files cannot be committed.`);
    return problems;
  }
  for (const { label, pattern } of CREDENTIAL_CHECKS) {
    if (pattern.test(content)) {
      problems.push(`${relativePath}: contains ${label}.`);
    }
  }
  return problems;
}

function checkFiles(policy, files, readFile) {
  const problems = comparePolicy(policy, EXPECTED_POLICY);
  for (const relativePath of files) {
    const content = readFile(relativePath);
    if (content === null) continue;
    problems.push(
      ...checkCredentialMaterial(relativePath, content),
      ...checkRuntimeOrigin(relativePath, content),
    );
  }
  return problems;
}

function trackedFiles(root = REPOSITORY_ROOT) {
  return childProcess.execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], {
    cwd: root,
    encoding: 'utf8',
  }).split(/\r?\n/).filter(Boolean);
}

function readTrackedFile(relativePath, root = REPOSITORY_ROOT) {
  const absolutePath = path.join(root, ...relativePath.split('/'));
  return fs.existsSync(absolutePath) ? fs.readFileSync(absolutePath, 'utf8') : null;
}

function readPolicy(root = REPOSITORY_ROOT) {
  return JSON.parse(fs.readFileSync(path.join(root, ...POLICY_FILE.split('/')), 'utf8'));
}

function reportProblems(problems, fileCount, out = console) {
  if (problems.length > 0) {
    out.error('Canonical origin check failed:');
    for (const problem of problems) {
      out.error(`- ${problem}`);
    }
    return 1;
  }
  out.log(`Canonical origin check passed: ${fileCount} repository files checked.`);
  return 0;
}

function main({
  listFiles = trackedFiles,
  loadPolicy = readPolicy,
  readFile = readTrackedFile,
} = {}) {
  try {
    const files = listFiles();
    return reportProblems(checkFiles(loadPolicy(), files, readFile), files.length);
  } catch {
    console.error(
      'Canonical origin check could not run: repository files or origin policy are unreadable or invalid.',
    );
    return 1;
  }
}

if (require.main === module) {
  process.exitCode = main();
}

module.exports = {
  CREDENTIAL_CHECKS,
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
};
