'use strict';

// Landing a batch of pull requests is finished only when every change is on
// `main` and `main` still passes. GitHub's "Merged" label is not evidence of
// that: a stacked pull request merged into its parent's branch after the
// parent has already landed shows as merged, yet its change never reaches
// `main`. This script reads GitHub's own records instead of trusting a summary.
//
//   plan    checks that each pull request is safe to land without a human in
//           the loop and prints the order that lands parents before children.
//   verify  proves, per pull request, that its merge commit is on `main` and
//           that `quality` passed on the head that was merged, then proves
//           that every push workflow passed on the current `main` commit.
//
// This repository is public, so anyone can write pull request titles, bodies,
// comments and branch names. None of that text is copied into the output. The
// report contains only numbers, commit SHAs, fixed status words and links, so
// an agent reading it cannot be steered by text an outsider wrote.

const childProcess = require('node:child_process');
const fs = require('node:fs');

const DEFAULT_REPOSITORY = 'LedgerBoardApp/ledgerboard';
const MAIN_BRANCH = 'main';
const REQUIRED_CHECK = 'quality';
const REQUIRED_CHECK_APP = 'github-actions';

// Push workflows that must exist and succeed on the final `main` commit. Any
// other push workflow on that commit must also succeed or be skipped.
const REQUIRED_MAIN_WORKFLOWS = ['CI', 'CodeQL'];
const ACCEPTED_RUN_CONCLUSIONS = new Set(['success', 'skipped']);

const WRITE_PERMISSIONS = new Set(['admin', 'maintain', 'write']);

// Paths that change what runs with repository credentials, how merges are
// gated, what this tooling enforces, or which dependencies execute. A pull
// request touching them is landed only when the maintainer names it.
const SENSITIVE_PATH_PATTERNS = [
  /^\.github\/workflows\//,
  /^\.github\/actions\//,
  /^\.github\/skills\//,
  /^\.github\/copilot-instructions\.md$/,
  /^\.github\/CODEOWNERS$/,
  /^\.github\/dependabot\.yml$/,
  /^\.npmrc$/,
  /^package\.json$/,
  /^package-lock\.json$/,
  /^\.release-please-config\.json$/,
  /^\.release-please-manifest\.json$/,
  /^scripts\/pr-batch\.js$/,
  /^scripts\/coverage-policy\.json$/,
  /^scripts\/dependency-audit-exceptions\.json$/,
  /^scripts\/privacy-scan\.js$/,
  /^scripts\/privacy-deny-hashes\.json$/,
];

const FINDINGS = {
  'already-merged': { blocking: false, text: 'Already merged. Run verify instead of landing it again.' },
  closed: { blocking: true, text: 'Closed without merging.' },
  draft: { blocking: true, text: 'Still a draft.' },
  fork: { blocking: true, text: 'Opened from a fork. Fork pull requests are never landed automatically.' },
  'author-permission': {
    blocking: true,
    text: 'The author does not have write access. Name the author with --allow-author to permit it.',
  },
  'sensitive-paths': {
    blocking: true,
    text: 'Changes a sensitive path. Name the pull request with --allow-sensitive to permit it.',
  },
  'base-outside-batch': {
    blocking: true,
    text: 'Targets a branch that is neither main nor the head of another pull request in this batch.',
  },
  stacked: {
    blocking: false,
    text: 'Stacked. Land its parent first, then rebase it onto main and retarget it to main before merging.',
  },
  'files-truncated': {
    blocking: true,
    text: 'GitHub returned an incomplete file list, so its paths cannot be checked.',
  },
  cycle: { blocking: true, text: 'Part of a base-branch cycle, so no landing order exists.' },
};

const SHA_PATTERN = /^[0-9a-f]{40}$/;
const SAFE_PATH = /^[A-Za-z0-9._\-/ ]+$/;
const SAFE_LABEL = /^[A-Za-z0-9 ._()-]+$/;
const LOGIN_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})(?:\[bot\])?$/;
const REPOSITORY_PATTERN = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;

class UsageError extends Error {}

function parsePullRequestNumber(value) {
  if (!/^[1-9][0-9]{0,8}$/.test(String(value))) {
    throw new UsageError(`"${value}" is not a pull request number.`);
  }
  return Number(value);
}

function parseNumberList(value) {
  return String(value)
    .split(',')
    .filter((item) => item !== '')
    .map(parsePullRequestNumber);
}

/** Parse command-line arguments into a validated options object. */
function parseArguments(argv) {
  const [command, ...rest] = argv;
  if (command !== 'plan' && command !== 'verify') {
    throw new UsageError('Usage: pr-batch.js <plan|verify> <number>... [options]');
  }
  const options = {
    command,
    repository: DEFAULT_REPOSITORY,
    numbers: [],
    allowSensitive: [],
    allowAuthors: [],
    json: false,
    pullRequestsOnly: false,
    waitMinutes: 0,
    output: null,
  };
  for (let index = 0; index < rest.length; index += 1) {
    const argument = rest[index];
    const takeValue = () => {
      index += 1;
      if (index >= rest.length) {
        throw new UsageError(`${argument} needs a value.`);
      }
      return rest[index];
    };
    switch (argument) {
      case '--repo': {
        const repository = takeValue();
        if (!REPOSITORY_PATTERN.test(repository)) {
          throw new UsageError(`"${repository}" is not an owner/name repository.`);
        }
        options.repository = repository;
        break;
      }
      case '--allow-sensitive':
        options.allowSensitive.push(...parseNumberList(takeValue()));
        break;
      case '--allow-author': {
        const login = takeValue();
        if (!LOGIN_PATTERN.test(login)) {
          throw new UsageError(`"${login}" is not a GitHub login.`);
        }
        options.allowAuthors.push(login);
        break;
      }
      case '--json':
        options.json = true;
        break;
      case '--pull-requests-only':
        options.pullRequestsOnly = true;
        break;
      case '--wait-minutes': {
        const minutes = takeValue();
        if (!/^[0-9]{1,3}$/.test(minutes)) {
          throw new UsageError(`"${minutes}" is not a whole number of minutes up to 999.`);
        }
        options.waitMinutes = Number(minutes);
        break;
      }
      case '--output':
        options.output = takeValue();
        break;
      default:
        options.numbers.push(parsePullRequestNumber(argument));
    }
  }
  if (options.numbers.length === 0) {
    throw new UsageError('Name at least one pull request number.');
  }
  if (new Set(options.numbers).size !== options.numbers.length) {
    throw new UsageError('Each pull request number may appear only once.');
  }
  return options;
}

/**
 * A GitHub API client backed by the authenticated `gh` CLI. Arguments are
 * passed as an array without a shell, so nothing in a path is interpreted.
 */
function createGitHubClient({ execFile = childProcess.execFileSync } = {}) {
  return {
    get(apiPath) {
      const output = execFile('gh', ['api', '--method', 'GET', apiPath], {
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      return JSON.parse(output);
    },
  };
}

function safePath(filename) {
  return SAFE_PATH.test(filename) ? filename : '(path with unusual characters)';
}

function safeLabel(label) {
  return SAFE_LABEL.test(label) ? label : '(unnamed)';
}

function isSensitivePath(filename) {
  return SENSITIVE_PATH_PATTERNS.some((pattern) => pattern.test(filename));
}

function listFiles(client, repository, number) {
  const files = [];
  for (let page = 1; page <= 30; page += 1) {
    const batch = client.get(`repos/${repository}/pulls/${number}/files?per_page=100&page=${page}`);
    files.push(...batch.map((file) => file.filename));
    if (batch.length < 100) {
      break;
    }
  }
  return files;
}

function readPermission(client, repository, login) {
  if (!LOGIN_PATTERN.test(login)) {
    return 'none';
  }
  try {
    return client.get(`repos/${repository}/collaborators/${login}/permission`).permission ?? 'none';
  } catch {
    // GitHub answers 404 for accounts that are not collaborators, such as bots.
    return 'none';
  }
}

/** Read the fields the plan needs, reducing free text to what is checked. */
function readPullRequest(client, repository, number) {
  const pull = client.get(`repos/${repository}/pulls/${number}`);
  const files = pull.state === 'open' ? listFiles(client, repository, number) : [];
  return {
    number: pull.number,
    state: pull.state,
    draft: Boolean(pull.draft),
    merged: Boolean(pull.merged),
    baseRef: pull.base.ref,
    headRef: pull.head.ref,
    headSha: pull.head.sha,
    sameRepository: pull.head.repo?.full_name === pull.base.repo.full_name,
    author: pull.user.login,
    authorPermission: pull.state === 'open' ? readPermission(client, repository, pull.user.login) : 'none',
    changedFiles: pull.changed_files,
    files,
  };
}

function orderBatch(pulls) {
  const byHead = new Map(pulls.filter((pull) => pull.sameRepository).map((pull) => [pull.headRef, pull]));
  const parentOf = (pull) => (pull.baseRef === MAIN_BRANCH ? null : byHead.get(pull.baseRef) ?? null);
  const order = [];
  const placed = new Set();
  const cyclic = new Set();
  const visit = (pull, trail) => {
    if (placed.has(pull.number) || cyclic.has(pull.number)) {
      return;
    }
    if (trail.has(pull.number)) {
      trail.forEach((number) => cyclic.add(number));
      return;
    }
    trail.add(pull.number);
    const parent = parentOf(pull);
    if (parent) {
      visit(parent, trail);
    }
    trail.delete(pull.number);
    if (!cyclic.has(pull.number) && (!parent || placed.has(parent.number))) {
      placed.add(pull.number);
      order.push(pull.number);
    } else {
      cyclic.add(pull.number);
    }
  };
  [...pulls].sort((left, right) => left.number - right.number).forEach((pull) => visit(pull, new Set()));
  return { order, cyclic, parentOf };
}

/** Decide whether a batch can land without a human and in which order. */
function planBatch(pulls, { allowSensitive = [], allowAuthors = [] } = {}) {
  const { order, cyclic, parentOf } = orderBatch(pulls);
  const results = pulls.map((pull) => {
    const findings = [];
    const sensitivePaths = pull.files.filter(isSensitivePath).map(safePath);
    if (pull.merged) {
      findings.push('already-merged');
    } else if (pull.state !== 'open') {
      findings.push('closed');
    } else {
      if (pull.draft) findings.push('draft');
      if (!pull.sameRepository) findings.push('fork');
      if (!WRITE_PERMISSIONS.has(pull.authorPermission) && !allowAuthors.includes(pull.author)) {
        findings.push('author-permission');
      }
      if (pull.files.length < pull.changedFiles) findings.push('files-truncated');
      if (sensitivePaths.length > 0 && !allowSensitive.includes(pull.number)) findings.push('sensitive-paths');
      const parent = parentOf(pull);
      if (pull.baseRef !== MAIN_BRANCH && !parent) findings.push('base-outside-batch');
      if (parent) findings.push('stacked');
      if (cyclic.has(pull.number)) findings.push('cycle');
    }
    const parent = parentOf(pull);
    return {
      number: pull.number,
      headSha: SHA_PATTERN.test(pull.headSha) ? pull.headSha : null,
      base: pull.baseRef === MAIN_BRANCH ? MAIN_BRANCH : parent ? `#${parent.number}` : 'other',
      findings,
      blocked: findings.some((code) => FINDINGS[code].blocking),
      sensitivePaths,
    };
  });
  const finished = (number) => results.find((result) => result.number === number).findings.some((code) => code === 'already-merged' || code === 'closed');
  const toLand = order.filter((number) => !finished(number));
  const rank = (number) => (toLand.includes(number) ? toLand.indexOf(number) : toLand.length + number);
  return {
    ready: results.every((result) => !result.blocked),
    order: toLand,
    pullRequests: results.sort((left, right) => rank(left.number) - rank(right.number)),
  };
}

function latestBy(items, keyOf) {
  const latest = new Map();
  for (const item of items) {
    const key = keyOf(item);
    if (!latest.has(key) || latest.get(key).id < item.id) {
      latest.set(key, item);
    }
  }
  return [...latest.values()];
}

function readQualityCheck(client, repository, sha) {
  if (!SHA_PATTERN.test(sha)) {
    return { status: 'missing', url: null };
  }
  const response = client.get(`repos/${repository}/commits/${sha}/check-runs?check_name=${REQUIRED_CHECK}&per_page=100`);
  const runs = response.check_runs.filter((run) => run.name === REQUIRED_CHECK && run.app?.slug === REQUIRED_CHECK_APP);
  if (runs.length === 0) {
    return { status: 'missing', url: null };
  }
  const [latest] = latestBy(runs, () => REQUIRED_CHECK);
  return {
    status: latest.status === 'completed' ? latest.conclusion : 'pending',
    url: latest.html_url,
  };
}

function isOnBranch(client, repository, sha, branch) {
  const comparison = client.get(`repos/${repository}/compare/${sha}...${branch}?per_page=1`);
  return comparison.status === 'ahead' || comparison.status === 'identical';
}

/** Collect what GitHub records about each pull request's merge. */
function readMergeEvidence(client, repository, number) {
  const pull = client.get(`repos/${repository}/pulls/${number}`);
  const mergeSha = pull.merged && SHA_PATTERN.test(pull.merge_commit_sha ?? '') ? pull.merge_commit_sha : null;
  return {
    number: pull.number,
    merged: Boolean(pull.merged),
    mergedIntoMain: Boolean(pull.merged) && pull.base.ref === MAIN_BRANCH,
    mergeSha,
    onMain: mergeSha ? isOnBranch(client, repository, mergeSha, MAIN_BRANCH) : false,
    headSha: pull.head.sha,
    quality: readQualityCheck(client, repository, pull.head.sha),
  };
}

/** Collect the push workflow results for the commit `main` points to now. */
function readMainEvidence(client, repository) {
  const sha = client.get(`repos/${repository}/branches/${MAIN_BRANCH}`).commit.sha;
  const response = client.get(`repos/${repository}/actions/runs?head_sha=${sha}&event=push&per_page=100`);
  const runs = latestBy(response.workflow_runs, (run) => run.name).map((run) => ({
    name: safeLabel(run.name),
    status: run.status === 'completed' ? run.conclusion : 'pending',
    url: run.html_url,
  }));
  return { sha, runs: runs.sort((left, right) => left.name.localeCompare(right.name)) };
}

function assessPullRequest(evidence) {
  const problems = [];
  if (!evidence.merged) problems.push('not merged');
  else if (!evidence.mergedIntoMain) problems.push('merged into a branch other than main');
  if (evidence.merged && !evidence.onMain) problems.push('merge commit is not on main');
  if (evidence.quality.status !== 'success') problems.push(`quality is ${evidence.quality.status} on the merged head`);
  return problems;
}

function assessMain(main) {
  const problems = [];
  let pending = false;
  for (const name of REQUIRED_MAIN_WORKFLOWS) {
    if (!main.runs.some((run) => run.name === name)) problems.push(`no ${name} push run`);
  }
  for (const run of main.runs) {
    if (run.status === 'pending') pending = true;
    else if (!ACCEPTED_RUN_CONCLUSIONS.has(run.status)) problems.push(`${run.name} is ${run.status}`);
  }
  return { problems, pending };
}

/** Combine the evidence into one verdict: pass, fail or pending. */
function verdictFor(pullRequests, main) {
  const pullProblems = pullRequests.map((evidence) => ({ number: evidence.number, problems: assessPullRequest(evidence) }));
  const mainAssessment = main ? assessMain(main) : { problems: [], pending: false };
  const failed = pullProblems.some((entry) => entry.problems.length > 0) || mainAssessment.problems.length > 0;
  return {
    result: failed ? 'fail' : mainAssessment.pending ? 'pending' : 'pass',
    pullRequests: pullProblems,
    main: mainAssessment,
  };
}

function link(url, label) {
  return typeof url === 'string' && url.startsWith('https://github.com/') ? `[${label}](${url})` : label;
}

function shortSha(sha) {
  return sha ? sha.slice(0, 7) : 'none';
}

/** Render the verification as Markdown built only from structured fields. */
function renderVerification(repository, pullRequests, main, verdict) {
  const base = `https://github.com/${repository}`;
  const lines = [
    `## Batch landing evidence: ${verdict.result.toUpperCase()}`,
    '',
    'Generated by `scripts/pr-batch.js verify` from GitHub records. Every row links to the record it is based on.',
    '',
    '| Pull request | Merged into main | Merge commit | Merge commit on main | `quality` on merged head | Result |',
    '| --- | --- | --- | --- | --- | --- |',
  ];
  for (const evidence of pullRequests) {
    const problems = verdict.pullRequests.find((entry) => entry.number === evidence.number).problems;
    lines.push(
      [
        '',
        `[#${evidence.number}](${base}/pull/${evidence.number})`,
        evidence.mergedIntoMain ? 'yes' : 'no',
        evidence.mergeSha ? `[${shortSha(evidence.mergeSha)}](${base}/commit/${evidence.mergeSha})` : 'none',
        evidence.onMain ? 'yes' : 'no',
        link(evidence.quality.url, evidence.quality.status),
        problems.length === 0 ? 'pass' : `fail: ${problems.join('; ')}`,
        '',
      ].join(' | ').trim(),
    );
  }
  if (main) {
    lines.push(
      '',
      `### \`main\` at [${shortSha(main.sha)}](${base}/commit/${main.sha})`,
      '',
      '| Push workflow | Result |',
      '| --- | --- |',
      ...main.runs.map((run) => `| ${run.name} | ${link(run.url, run.status)} |`),
    );
    for (const problem of verdict.main.problems) lines.push('', `- Problem: ${problem}`);
    if (verdict.main.pending) lines.push('', '- Some push workflows have not finished. Run verify again with `--wait-minutes`.');
  }
  return `${lines.join('\n')}\n`;
}

function renderPlan(plan) {
  const lines = [
    `## Batch plan: ${plan.ready ? 'READY' : 'BLOCKED'}`,
    '',
    `Landing order: ${plan.order.map((number) => `#${number}`).join(', ') || 'nothing to land'}`,
    '',
    '| Pull request | Head | Base | Findings |',
    '| --- | --- | --- | --- |',
  ];
  for (const pull of plan.pullRequests) {
    const findings = pull.findings.map((code) => `${FINDINGS[code].blocking ? 'BLOCKING' : 'note'}: ${FINDINGS[code].text}`);
    if (pull.sensitivePaths.length > 0) findings.push(`sensitive paths: ${pull.sensitivePaths.join(', ')}`);
    lines.push(`| #${pull.number} | ${shortSha(pull.headSha)} | ${pull.base} | ${findings.join('<br>') || 'none'} |`);
  }
  return `${lines.join('\n')}\n`;
}

function defaultSleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

/** Run verify, polling `main` until its push workflows finish or time runs out. */
async function runVerify(client, options, { sleep = defaultSleep, now = Date.now } = {}) {
  const deadline = now() + options.waitMinutes * 60 * 1000;
  for (;;) {
    const pullRequests = options.numbers.map((number) => readMergeEvidence(client, options.repository, number));
    const main = options.pullRequestsOnly ? null : readMainEvidence(client, options.repository);
    const verdict = verdictFor(pullRequests, main);
    if (verdict.result !== 'pending' || now() >= deadline) {
      return { pullRequests, main, verdict };
    }
    await sleep(30 * 1000);
  }
}

const EXIT_CODES = { pass: 0, ready: 0, fail: 1, blocked: 1, pending: 2 };

async function main(argv, { client = createGitHubClient(), write = (text) => process.stdout.write(text), writeFile = fs.writeFileSync, sleep, now } = {}) {
  let options;
  try {
    options = parseArguments(argv);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    return 64;
  }
  let text;
  let outcome;
  if (options.command === 'plan') {
    const pulls = options.numbers.map((number) => readPullRequest(client, options.repository, number));
    const plan = planBatch(pulls, options);
    outcome = plan.ready ? 'ready' : 'blocked';
    text = options.json ? `${JSON.stringify(plan, null, 2)}\n` : renderPlan(plan);
  } else {
    const { pullRequests, main: mainEvidence, verdict } = await runVerify(client, options, { sleep, now });
    outcome = verdict.result;
    text = options.json
      ? `${JSON.stringify({ result: verdict.result, pullRequests, main: mainEvidence, problems: verdict }, null, 2)}\n`
      : renderVerification(options.repository, pullRequests, mainEvidence, verdict);
  }
  if (options.output) {
    writeFile(options.output, text);
  }
  write(text);
  return EXIT_CODES[outcome];
}

/** Run the command line and record its exit code on the given process. */
function runCli(argv, proc = process, dependencies = {}) {
  return main(argv, dependencies).then(
    (code) => {
      proc.exitCode = code;
    },
    (error) => {
      proc.stderr.write(`${error.message}\n`);
      proc.exitCode = 1;
    },
  );
}

if (require.main === module) {
  runCli(process.argv.slice(2));
}

module.exports = {
  DEFAULT_REPOSITORY,
  FINDINGS,
  REQUIRED_MAIN_WORKFLOWS,
  SENSITIVE_PATH_PATTERNS,
  UsageError,
  createGitHubClient,
  defaultSleep,
  isSensitivePath,
  main,
  parseArguments,
  planBatch,
  readMainEvidence,
  readMergeEvidence,
  readPullRequest,
  renderPlan,
  renderVerification,
  runCli,
  runVerify,
  verdictFor,
};
