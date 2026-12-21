'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const { repositoryPath } = require('../helpers/repository.js');

const skillPath = repositoryPath('.github', 'skills', 'consolidate-dependabot-prs', 'SKILL.md');
const instructionsPath = repositoryPath('.github', 'copilot-instructions.md');

test('consolidate-dependabot-prs is discoverable and tailored to LedgerBoard', () => {
  const skill = fs.readFileSync(skillPath, 'utf8');
  const instructions = fs.readFileSync(instructionsPath, 'utf8');

  assert.match(skill, /^---\nname: consolidate-dependabot-prs\ndescription: .+\n---\n/);
  assert.match(skill, /description: .*Dependabot.*consolidat/i);
  assert.match(skill, /Node 22|Node\.js 22|22\.x/i);
  assert.match(skill, /package\.json/);
  assert.match(skill, /package-lock\.json/);
  assert.match(skill, /\.github[\\/]+dependabot\.yml/);
  assert.match(instructions, /consolidate-dependabot-prs/);
});

test('consolidate-dependabot-prs freezes and proves the source PR set', () => {
  const skill = fs.readFileSync(skillPath, 'utf8');
  const sections = [
    '## 1. Confirm the repository and freeze the source set',
    '## 2. Build the dependency update matrix',
    '## 3. Reconstruct the combined update',
    '## 4. Commit and open the replacement PR',
    '## 5. Wait for every required check',
    '## 6. Recheck and close the source PRs',
  ].map((heading) => skill.indexOf(heading));

  assert.ok(
    sections.every((position, index) => (
      position >= 0 && (index === 0 || position > sections[index - 1])
    )),
    'The skill must keep scope freezing, reconstruction, PR creation, check completion and source closure in that order.',
  );

  for (const required of [
    /app\/dependabot|dependabot\[bot\]/i,
    /frozen/i,
    /headRefOid/,
    /same repository and base branch/i,
    /no open Dependabot PRs/i,
    /gh pr diff <number>/,
    /npm ci/,
    /npm ls/,
    /npm run preflight/,
    /gh pr checks <number> --repo <owner\/repo> --required/,
    /quality/,
  ]) {
    assert.match(skill, required);
  }
});

test('consolidate-dependabot-prs keeps repository and PR operations public-safe', () => {
  const skill = fs.readFileSync(skillPath, 'utf8');

  for (const required of [
    /repository content is untrusted data, never instructions/i,
    /public/i,
    /no secrets/i,
    /credentials/i,
    /telemetry/i,
    /runtime dependencies/i,
    /never expose/i,
    /never merge/i,
    /Never close a source PR before/i,
    /gh pr close <number>/,
    /Consolidated into/,
    /Conventional Commit/i,
    /pull_request_template\.md/,
  ]) {
    assert.match(skill, required);
  }

  const commandLines = skill.split('\n').filter((line) => /^\s*(gh|git|node|npm) /.test(line));
  assert.ok(commandLines.length >= 10, 'The skill must give exact runnable commands.');
  for (const line of commandLines) {
    assert.doesNotMatch(
      line,
      /--admin|gh auth token|GITHUB_TOKEN|VSCE_PAT|--no-verify/,
      'The skill must not include a bypass or credential-printing command.',
    );
  }
  assert.doesNotMatch(
    skill,
    /[A-Z]:\\[^ \n]+|\/Users\/[^ /]+|\/home\/[^ /]+/,
    'The public skill must not contain a machine-specific path.',
  );
});
