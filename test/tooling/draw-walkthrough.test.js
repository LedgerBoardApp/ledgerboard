'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');

const {
  checkWalkthrough,
  extractCopyableReview,
  runExampleReview,
  walkthroughPath,
} = require('../../scripts/check-draw-walkthrough.js');

const walkthrough = readFileSync(walkthroughPath, 'utf8');

test('the walkthrough copyable review is exactly the review CLI output for the example', () => {
  const reviewOutput = runExampleReview();
  assert.ok(reviewOutput.length > 0, 'The review CLI must print a copyable review.');
  assert.equal(extractCopyableReview(walkthrough), reviewOutput);
  assert.doesNotThrow(() => checkWalkthrough({ walkthrough, reviewOutput }));
});

test('the walkthrough check fails when the documented review drifts from the CLI', () => {
  const reviewOutput = runExampleReview();
  const documented = extractCopyableReview(walkthrough);
  const lines = documented.split('\n');
  const index = lines.findIndex((line) => line.trim().length > 0);
  lines[index] = `${lines[index]} (edited)`;
  const drifted = walkthrough.replace(documented, lines.join('\n'));
  assert.notEqual(drifted, walkthrough, 'The drift fixture must change the documented review.');
  assert.throws(
    () => checkWalkthrough({ walkthrough: drifted, reviewOutput }),
    /Copy the exact example CLI stdout into the walkthrough/,
  );
  assert.throws(
    () => checkWalkthrough({ walkthrough, reviewOutput: `${reviewOutput}extra\n` }),
    /Copy the exact example CLI stdout into the walkthrough/,
  );
});

test('the walkthrough check fails when the copyable review block is missing', () => {
  const withoutFence = walkthrough.replaceAll('````markdown', '```text');
  assert.notEqual(withoutFence, walkthrough, 'The fixture must remove the copyable review fence.');
  assert.throws(
    () => checkWalkthrough({ walkthrough: withoutFence, reviewOutput: '' }),
    /four-backtick Markdown fence/,
  );
});
