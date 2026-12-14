#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const reader = require('../src/webview/draw-note.js');
const comparison = require('../src/webview/draw-comparison.js');

const HELP = `Usage:
  node scripts/review-draw.js --repo <directory> --note <relative-path> --base-ref <revision> [--target-ref <revision>] [--new] [--format markdown|json]
  node scripts/review-draw.js --base-file <file> --proposed-file <file> [--repo <directory> --note <relative-path> --target-ref <revision>] [--format markdown|json]

Git mode reads the proposed working-tree note and the explicitly selected local base.
--target-ref observes the actual review target; otherwise Git mode observes --base-ref.
--new confirms an absent note at the selected Git base, never a failed read.
Two files without a Git target are freshness-unverified. Nothing is written or fetched.
Exit: 0 current graph edits; 2 current, no graph edits; 3 unverified or new; 4 blocked.
`;
const MAX_BYTES = reader.MAX_NOTE_LENGTH * 4;
const sha256 = (bytes) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;

function fail(message) {
  throw new Error(message);
}

function parseArgs(args) {
  const options = {};
  const valued = ['repo', 'note', 'base-ref', 'target-ref', 'base-file', 'proposed-file', 'format'];
  for (let index = 0; index < args.length; index++) {
    const flag = args[index];
    if (flag === '--help' && args.length === 1) return { help: true };
    const key = flag.slice(2);
    if (!flag.startsWith('--') || (!valued.includes(key) && key !== 'new')) {
      fail('Unknown option. Use --help for the input contract.');
    }
    if (Object.hasOwn(options, key)) fail('Duplicate option.');
    if (key === 'new') {
      options[key] = true;
    } else {
      const value = args[++index];
      if (!value || value.startsWith('--') || /[\u0000-\u001f\u007f]/u.test(value)) fail('An option requires a non-empty value without control characters.');
      options[key] = value;
    }
  }
  options.format ??= 'markdown';
  if (!['markdown', 'json'].includes(options.format)) fail('Format must be markdown or json.');
  const files = options['base-file'] !== undefined || options['proposed-file'] !== undefined;
  if (files) {
    if (!options['base-file'] || !options['proposed-file'] || options['base-ref'] || options.new) {
      fail('File mode requires both files and cannot use --base-ref or --new.');
    }
    const target = [options.repo, options.note, options['target-ref']];
    if (target.some(Boolean) && !target.every(Boolean)) fail('A file-mode Git target requires --repo, --note and --target-ref together.');
  } else if (!options.repo || !options.note || !options['base-ref']) {
    fail('Git mode requires --repo, --note and --base-ref.');
  }
  if (options.note) {
    options.note = options.note.replace(/\\/gu, '/');
    if (path.posix.isAbsolute(options.note) || /^[a-z]:/iu.test(options.note) ||
        options.note.split('/').some((part) => !part || part === '.' || part === '..')) {
      fail('The note must be a repository-relative path without traversal.');
    }
  }
  return options;
}

function decode(bytes) {
  if (bytes.length > MAX_BYTES) fail('Selected note exceeds the input byte limit.');
  try {
    // Preserve a tolerated BOM; hashing always happens before decoding.
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    fail('Selected note is not valid UTF-8.');
  }
}

function readFile(file, side) {
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile()) fail('not a regular file');
    if (stat.size > MAX_BYTES) fail('too large');
    return fs.readFileSync(file);
  } catch {
    fail(`Cannot read ${side} file as a regular file within the input byte limit.`);
  }
}

function git(repo, args) {
  try {
    return execFileSync('git', ['-C', repo, ...args], {
      encoding: null, maxBuffer: MAX_BYTES + 4096, timeout: 10000,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, GIT_NO_REPLACE_OBJECTS: '1', GIT_LITERAL_PATHSPECS: '1', GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1' },
    });
  } catch {
    fail('Cannot resolve or read the selected local Git object. No fetch was attempted.');
  }
}

function resolveCommit(repo, revision) {
  return git(repo, ['rev-parse', '--verify', '--end-of-options', `${revision}^{commit}`]).toString('ascii').trim();
}

function atCommit(repo, revision, note) {
  const entries = git(repo, ['ls-tree', '-z', '--full-tree', revision, '--', note]).toString('utf8');
  if (!entries) return { source: null, reference: { kind: 'new', path: note, revision } };
  const match = /^100(?:644|755) blob ([a-f0-9]+)\t/u.exec(entries);
  if (!match) fail('The selected Git note is not a regular file.');
  const bytes = git(repo, ['cat-file', 'blob', match[1]]);
  return { source: decode(bytes), reference: { kind: 'file', path: note, revision, sha256: sha256(bytes) } };
}

function run(options) {
  let base;
  let proposedBytes;
  const identityPath = options.note || 'selected-note';
  if (options.repo) {
    const prefix = git(options.repo, ['rev-parse', '--show-prefix']).toString('utf8').trim();
    if (prefix) fail('--repo must select the Git repository root.');
  }
  if (options['base-file']) {
    const bytes = readFile(options['base-file'], 'base');
    base = { source: decode(bytes), reference: { kind: 'file', path: identityPath, sha256: sha256(bytes) } };
    proposedBytes = readFile(options['proposed-file'], 'proposed');
  } else {
    base = atCommit(options.repo, resolveCommit(options.repo, options['base-ref']), options.note);
    if (base.reference.kind === 'new' && !options.new) fail('The note is absent at the selected base. Use --new only to confirm an intended new note.');
    if (base.reference.kind === 'file' && options.new) fail('--new cannot be used for an existing base note.');
    const file = path.resolve(options.repo, ...options.note.split('/'));
    let realRoot;
    let realFile;
    try {
      realRoot = fs.realpathSync(options.repo);
      realFile = fs.realpathSync(file);
    } catch {
      fail('Cannot read proposed file.');
    }
    const relative = path.relative(realRoot, realFile);
    if (relative.startsWith(`..${path.sep}`) || relative === '..' || path.isAbsolute(relative)) fail('The proposed note resolves outside the selected repository.');
    proposedBytes = readFile(file, 'proposed');
  }
  let observed = { kind: 'unknown', path: identityPath, reason: 'No current Git review target was supplied.' };
  const targetRef = options['target-ref'] || options['base-ref'];
  if (targetRef) {
    observed = atCommit(options.repo, resolveCommit(options.repo, targetRef), options.note).reference;
  }
  const proposedSource = decode(proposedBytes);
  const result = comparison.compareNotes({
    baseSource: base.source, proposedSource, expectedBase: base.reference, observedBase: observed,
  });
  const graphChanged = result.changes !== null && [result.changes.nodes, result.changes.edges]
    .some((group) => group.added.length || group.removed.length || group.relabeled.length);
  const blocked = ['invalid', 'unsupported', 'stale'].includes(result.status);
  const outcome = blocked ? 'blocked'
    : result.status !== 'current' || base.reference.kind === 'new' ? 'unverified'
      : graphChanged ? 'current' : 'no-graph-change';
  const exitCode = { current: 0, 'no-graph-change': 2, unverified: 3, blocked: 4 }[outcome];
  const note = reader.parseNote(proposedSource);
  return {
    version: 1, outcome, exitCode,
    proposed: { sha256: sha256(proposedBytes), title: note.title, ticket: note.ticket, reason: note.reason, statedUnchanged: note.unchanged },
    comparison: result,
  };
}

function markdown(review) {
  const author = review.proposed;
  const text = [
    `Outcome: ${review.outcome} (exit ${review.exitCode})`,
    'Read-only review, not approval. Verify the design against code before deciding.',
    ...(author ? [
      `Proposed SHA-256: ${author.sha256}`,
      `Title (author): ${JSON.stringify(author.title)}`,
      `Ticket (author, not resolved): ${JSON.stringify(author.ticket)}`,
      `Reason (author): ${JSON.stringify(author.reason)}`,
      `Stated unchanged (author, not verified): ${JSON.stringify(author.statedUnchanged)}`,
    ] : []),
    comparison.renderComparisonText(review.comparison).trimEnd(),
  ].join('\n');
  // Fence every author-controlled value, including embedded fences and HTML.
  const longest = Array.from(text.matchAll(/`+/gu), (match) => match[0].length)
    .reduce((maximum, length) => Math.max(maximum, length), 2);
  const fence = '`'.repeat(longest + 1);
  return `## Draw PR review\n\n${fence}text\n${text}\n${fence}\n`;
}

const args = process.argv.slice(2);
let review;
const formatIndex = args.lastIndexOf('--format');
let format = formatIndex >= 0 && args[formatIndex + 1] === 'json' ? 'json' : 'markdown';
try {
  const options = parseArgs(args);
  if (options.help) {
    process.stdout.write(HELP);
  } else {
    format = options.format;
    review = run(options);
  }
} catch (error) {
  const diagnostic = { code: 'command-input', severity: 'error', side: 'command', line: null, message: error.message };
  review = {
    version: 1, outcome: 'blocked', exitCode: 4, proposed: null,
    comparison: {
      version: 1, status: 'invalid', base: { status: 'unverified', expected: null, observed: null },
      changeStatus: 'unavailable', changes: null, context: null, diagnostics: [diagnostic],
    },
  };
}
if (review) {
  process.stdout.write(format === 'json' ? `${JSON.stringify(review, null, 2)}\n` : markdown(review));
  if (review.exitCode !== 0) {
    process.stderr.write(`Draw review: ${review.outcome} (exit ${review.exitCode}). Inspect stdout diagnostics and base identity; this is not approval.\n`);
  }
  process.exitCode = review.exitCode;
}
