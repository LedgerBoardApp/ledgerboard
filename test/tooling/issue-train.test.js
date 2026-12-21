'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const { repositoryPath } = require('../helpers/repository.js');

const skillPath = repositoryPath('.github', 'skills', 'issue-train', 'SKILL.md');
const gatesPath = repositoryPath('docs', 'pull-request-gates.md');

test('issue-train is discoverable and linked from the contributor merge guide', () => {
  const skill = fs.readFileSync(skillPath, 'utf8');
  const gates = fs.readFileSync(gatesPath, 'utf8');

  assert.match(skill, /^---\nname: issue-train\ndescription: .+\n---\n/);
  assert.match(skill, /description: .*GitHub issues.*sequentially.*child session.*pull request.*merge.*verify/i);
  assert.match(skill, /\/issue-train/);
  assert.match(gates, /\[issue-train\]\(\.\.\/\.github\/skills\/issue-train\/SKILL\.md\)/);
});

test('issue-train keeps the parent as coordinator and starts the next issue only after verification', () => {
  const skill = fs.readFileSync(skillPath, 'utf8');
  const sections = [
    '## 1. Confirm the issue list',
    '## 2. Start one issue child',
    '## 3. Review and land its pull request',
    '## 4. Verify before starting the next',
    '## 5. Prove the complete sequence',
  ].map((heading) => skill.indexOf(heading));

  assert.ok(sections.every((position, index) => position >= 0 && (index === 0 || position > sections[index - 1])),
    'The skill must put intake, child delivery, parent review, verification and aggregate evidence in that order.');
  for (const required of [
    /preserve the supplied order/i,
    /never start.*next.*until.*verify.*exits? 0/i,
    /at most one active implementation child/i,
    /never implement the issue in the parent/i,
    /reuse.*child.*pull request/i,
    /open_issue_session/,
    /coordinate_with_creator/,
    /notify_on_idle/,
    /kickoff\.model/,
    /kickoff\.reasoning_effort/,
    /node scripts\/pr-batch\.js verify <pr> --pull-requests-only/,
  ]) {
    assert.match(skill, required);
  }
});

test('issue-train delegates landing guardrails and requires final GitHub evidence', () => {
  const skill = fs.readFileSync(skillPath, 'utf8');

  for (const required of [
    /land-pr-batch/,
    /explicitly.*merge/i,
    /--allow-sensitive/,
    /explicitly authorizes that PR's sensitive paths/,
    /gh pr diff <pr>/,
    /gh pr merge <pr> --squash --auto --match-head-commit <reviewed-head>/,
    /review.*new.*head/i,
    /never bypass/i,
    /never run code\s+from a fork/i,
    /never.*release/i,
    /node scripts\/pr-batch\.js verify <every-pr> --wait-minutes 60 --output/,
    /exit 0/i,
    /exit 2/i,
    /exit 1/i,
    /tracking issue.*explicitly/i,
  ]) {
    assert.match(skill, required);
  }
  const commandLines = skill.split('\n').filter((line) => /^\s*(gh|git|node) /.test(line));
  assert.ok(commandLines.length >= 5, 'The skill must give runnable commands for review and verification.');
  for (const line of commandLines) assert.doesNotMatch(line, /--admin|--force(?!-with-lease)|--no-verify/, line);
});
