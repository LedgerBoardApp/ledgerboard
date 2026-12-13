'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { test } = require('node:test');
const { loadReceiptExample, loadIncorrectReceiptProposal } = require('../fixtures/draw-fixtures.js');

const root = path.resolve(__dirname, '..', '..');
const script = path.join(root, 'scripts', 'review-draw.js');
const fixture = loadReceiptExample();
const hash = (bytes) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;

function setup(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ledgerboard-review-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const emptyConfig = path.join(directory, 'empty.gitconfig');
  fs.writeFileSync(emptyConfig, '');
  const git = (...args) => execFileSync('git', ['-C', directory, ...args], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: emptyConfig,
      GIT_AUTHOR_DATE: '2026-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z',
    },
  }).trim();
  git('init', '--quiet');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'fixture.invalid');
  git('config', 'core.autocrlf', 'false');
  git('config', 'commit.gpgsign', 'false');
  fs.writeFileSync(path.join(directory, 'note.md'), fixture.baseSource);
  git('add', '--', 'note.md');
  git('commit', '--quiet', '-m', 'fixture base');
  const revision = git('rev-parse', 'HEAD');
  fs.writeFileSync(path.join(directory, 'note.md'), fixture.proposedSource);
  fs.writeFileSync(path.join(directory, 'base.md'), fixture.baseSource);
  const run = (args = [], format = 'json') => {
    const result = spawnSync(process.execPath, [script, ...args, '--format', format], {
      cwd: root, encoding: 'utf8', timeout: 15000,
      env: { ...process.env, HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: emptyConfig },
    });
    assert.ifError(result.error);
    assert.equal(result.signal, null);
    return { ...result, review: format === 'json' ? JSON.parse(result.stdout) : null };
  };
  const gitArgs = ['--repo', directory, '--note', 'note.md', '--base-ref', revision];
  const fileArgs = ['--base-file', path.join(directory, 'base.md'), '--proposed-file', path.join(directory, 'note.md')];
  return { directory, git, revision, run, gitArgs, fileArgs };
}

test('an offline process reports exact local revisions and computed edits without modifying inputs', (t) => {
  const { directory, run, gitArgs, revision, git } = setup(t);
  git('remote', 'add', 'origin', 'https://example.invalid/never-fetch');
  const before = ['base.md', 'note.md', '.git/index', '.git/HEAD'].map((file) => fs.readFileSync(path.join(directory, file)));
  const statusBefore = git('status', '--porcelain');
  const result = run(gitArgs);
  assert.equal(result.status, 0);
  assert.equal(result.stderr, '');
  assert.equal(result.review.outcome, 'current');
  assert.deepEqual(result.review.comparison.base.expected, {
    kind: 'file', path: 'note.md', sha256: hash(Buffer.from(fixture.baseSource)), revision,
  });
  assert.deepEqual(result.review.comparison.base.observed, result.review.comparison.base.expected);
  assert.equal(result.review.proposed.sha256, hash(Buffer.from(fixture.proposedSource)));
  assert.equal(result.review.proposed.reason, 'Checkout stops calling the mailer directly. It puts the receipt on a queue and a worker delivers\nit, so a slow or unavailable mail provider no longer delays or fails the order confirmation.');
  assert.ok(result.review.comparison.changes.edges.removed.some((edge) => edge.from === 'checkout' && edge.to === 'mailer'));
  assert.ok(result.review.comparison.changes.edges.unchanged.some((edge) => edge.from === 'checkout' && edge.to === 'payments'));
  assert.equal(run(gitArgs).stdout, result.stdout);
  const markdown = run(gitArgs, 'markdown');
  assert.equal(markdown.status, 0);
  assert.match(markdown.stdout, /Reason \(author\):/u);
  assert.match(markdown.stdout, /Ticket \(author, not resolved\):/u);
  assert.match(markdown.stdout, /Connection removed: checkout --> mailer/u);
  assert.match(markdown.stdout, /Connection unchanged: checkout --> payments/u);
  assert.equal(run(gitArgs, 'markdown').stdout, markdown.stdout);
  ['base.md', 'note.md', '.git/index', '.git/HEAD'].forEach((file, index) => {
    assert.deepEqual(fs.readFileSync(path.join(directory, file)), before[index]);
  });
  assert.equal(git('status', '--porcelain'), statusBefore);
  assert.equal(fs.existsSync(path.join(directory, '.git', 'FETCH_HEAD')), false);
});

test('file comparisons are unverified, deterministic and retain the incorrect proposal evidence', (t) => {
  const { directory, run, fileArgs } = setup(t);
  fs.writeFileSync(path.join(directory, 'note.md'), loadIncorrectReceiptProposal().source);
  const result = run(fileArgs);
  assert.equal(result.status, 3);
  assert.match(result.stderr, /unverified/u);
  assert.equal(result.review.comparison.base.status, 'unverified');
  assert.equal(result.review.comparison.base.observed.kind, 'unknown');
  assert.ok(result.review.comparison.changes.edges.removed.some((edge) => edge.to === 'payments'));
  assert.ok(result.review.comparison.changes.edges.added.some((edge) => edge.from === 'receipt_worker' && edge.to === 'payments'));
  assert.equal(run(fileArgs).stdout, result.stdout);
});

test('a moved target blocks an old base even when the selected old graph can be compared', (t) => {
  const { git, run, gitArgs, fileArgs, directory } = setup(t);
  git('branch', 'review-target');
  git('add', 'note.md');
  git('commit', '--quiet', '-m', 'move target');
  git('branch', '--force', 'review-target', 'HEAD');
  const result = run([...gitArgs, '--target-ref', 'review-target']);
  assert.equal(result.status, 4);
  assert.equal(result.review.outcome, 'blocked');
  assert.equal(result.review.comparison.base.status, 'stale');
  assert.equal(result.review.comparison.base.observed.revision, git('rev-parse', 'HEAD'));
  assert.ok(result.review.comparison.diagnostics.some((item) => item.code === 'stale-base'));
  assert.equal(run([...fileArgs, '--repo', directory, '--note', 'note.md', '--target-ref', 'review-target']).status, 4);
});

test('current identical graphs have a separate exit code, including author-only edits', (t) => {
  const { directory, run, gitArgs } = setup(t);
  fs.writeFileSync(path.join(directory, 'note.md'), fixture.baseSource);
  const result = run(gitArgs);
  assert.equal(result.status, 2);
  assert.equal(result.review.outcome, 'no-graph-change');
  assert.equal(result.review.comparison.changeStatus, 'unchanged');
  fs.writeFileSync(path.join(directory, 'note.md'), fixture.baseSource.replace('# Checkout sends the receipt directly', '# Renamed design'));
  const authorOnly = run(gitArgs);
  assert.equal(authorOnly.status, 2);
  assert.equal(authorOnly.review.comparison.changeStatus, 'changed');
});

test('only explicit, verified absence permits a new-file comparison and it is never a clean result', (t) => {
  const { directory, run, gitArgs } = setup(t);
  fs.writeFileSync(path.join(directory, 'new.md'), fixture.proposedSource);
  const args = gitArgs.map((value) => value === 'note.md' ? 'new.md' : value);
  assert.equal(run(args).status, 4);
  const result = run([...args, '--new']);
  assert.equal(result.status, 3);
  assert.equal(result.review.comparison.base.expected.kind, 'new');
  assert.equal(result.review.comparison.changes.edges.removed.length, 0);
  assert.ok(result.review.comparison.changes.edges.added.length > 0);
  assert.equal(run([...gitArgs, '--new']).status, 4);
  assert.equal(run([...args, '--new', '--target-ref', 'missing-ref']).status, 4);
});

test('malformed, unsupported, unreadable and invalid UTF-8 inputs cannot yield clean reviews', (t) => {
  const { directory, run, gitArgs, fileArgs } = setup(t);
  for (const source of ['not a note', fixture.proposedSource.replace('## Reason', '## Missing'), fixture.proposedSource.replace('flowchart LR', 'sequenceDiagram')]) {
    fs.writeFileSync(path.join(directory, 'note.md'), source);
    const result = run(gitArgs);
    assert.equal(result.status, 4);
    assert.equal(result.review.outcome, 'blocked');
    assert.equal(result.review.comparison.changes, null);
    assert.match(result.stderr, /not approval/u);
  }
  fs.writeFileSync(path.join(directory, 'note.md'), Buffer.from([0xff]));
  assert.match(run(gitArgs).review.comparison.diagnostics[0].message, /UTF-8/u);
  fs.unlinkSync(path.join(directory, 'base.md'));
  assert.equal(run(fileArgs).status, 4);
  fs.writeFileSync(path.join(directory, 'note.md'), 'x'.repeat(1048577));
  assert.equal(run(gitArgs).status, 4);
});

test('Markdown fences keep adversarial author prose inert and show unchanged author context', (t) => {
  const { directory, run, gitArgs } = setup(t);
  const prose = '\n````text\n<script>alert(1)</script>\n````\n[click](https://example.invalid)\n';
  fs.writeFileSync(path.join(directory, 'note.md'), fixture.proposedSource.replace('## Reason\n', `## Reason\n${prose}`));
  const result = run(gitArgs, 'markdown');
  assert.equal(result.status, 0);
  assert.ok(result.stdout.startsWith('## Draw PR review\n\n`````text\n'));
  assert.ok(result.stdout.endsWith('\n`````\n'));
  assert.match(result.stdout, /Stated unchanged \(author, not verified\)/u);
  assert.match(result.stdout, /Read-only review, not approval/u);
});

test('exact-byte file identity includes BOM and line endings, and warns without normalizing', (t) => {
  const { directory, git, run, gitArgs } = setup(t);
  const bytes = Buffer.from(`\ufeff${fixture.baseSource.replace(/\n/gu, '\r\n')}`);
  fs.writeFileSync(path.join(directory, 'note.md'), bytes);
  git('add', 'note.md');
  git('commit', '--quiet', '-m', 'exact byte fixture');
  const args = gitArgs.map((value, index) => gitArgs[index - 1] === '--base-ref' ? 'HEAD' : value);
  const result = run(args);
  assert.equal(result.status, 2);
  assert.equal(result.review.comparison.base.expected.sha256, hash(bytes));
  assert.equal(result.review.proposed.sha256, hash(bytes));
  assert.ok(result.review.comparison.diagnostics.some((item) => item.code === 'non-canonical-line-endings'));
  assert.deepEqual(fs.readFileSync(path.join(directory, 'note.md')), bytes);
});

test('only the explicit repository root and in-repository regular note can be reviewed', (t) => {
  const { directory, run, gitArgs, revision } = setup(t);
  fs.mkdirSync(path.join(directory, 'subdirectory'));
  const subdirectory = gitArgs.map((value) => value === directory ? path.join(directory, 'subdirectory') : value);
  assert.match(run(subdirectory).review.comparison.diagnostics[0].message, /repository root/u);
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'ledgerboard-review-outside-'));
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  fs.writeFileSync(path.join(outside, 'note.md'), fixture.proposedSource);
  fs.symlinkSync(outside, path.join(directory, 'external'), process.platform === 'win32' ? 'junction' : 'dir');
  const result = run(['--repo', directory, '--note', 'external/note.md', '--base-ref', revision, '--new']);
  assert.equal(result.status, 4);
  assert.match(result.review.comparison.diagnostics[0].message, /outside the selected repository/u);
});

test('usage rejects ambiguous inputs, traversal and unknown Git refs with structured diagnostics', (t) => {
  const { run, gitArgs, fileArgs } = setup(t);
  for (const args of [
    [], ['--wat'], [...gitArgs, '--base-ref', 'HEAD'], [...gitArgs, ...fileArgs],
    gitArgs.map((value) => value === 'note.md' ? '../note.md' : value),
    gitArgs.map((value) => value === 'note.md' ? '/note.md' : value),
    [...fileArgs, '--target-ref', 'HEAD'],
    gitArgs.map((value, index) => gitArgs[index - 1] === '--base-ref' ? 'missing-ref' : value),
    ['--format', 'xml'], ['--repo'],
  ]) {
    const result = run(args);
    assert.equal(result.status, 4);
    assert.equal(result.review.outcome, 'blocked');
    assert.ok(result.review.comparison.diagnostics.length);
    assert.match(result.stderr, /blocked/u);
  }
  const help = spawnSync(process.execPath, [script, '--help'], { encoding: 'utf8' });
  assert.equal(help.status, 0);
  assert.equal(help.stderr, '');
  assert.match(help.stdout, /Exit: 0 current graph edits/u);
});

test('the npm alias and product docs expose the same dependency-free command', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.equal(manifest.scripts['review:draw'], 'node scripts/review-draw.js');
  assert.equal(manifest.dependencies, undefined);
  assert.match(fs.readFileSync(path.join(root, 'README.md'), 'utf8'), /draw-review\.md/u);
  assert.match(fs.readFileSync(path.join(root, 'docs', 'draw-review.md'), 'utf8'), /node scripts\/review-draw\.js --base-file/u);
});
