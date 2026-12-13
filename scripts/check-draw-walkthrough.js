'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { readFileSync } = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const example = 'docs/draw/examples/receipt-delivery';
const review = spawnSync(process.execPath, [
  path.join(__dirname, 'review-draw.js'),
  '--base-file', `${example}/base/receipt-delivery.md`,
  '--proposed-file', `${example}/proposed/receipt-delivery.md`,
], { cwd: root, encoding: 'utf8' });

if (review.error) throw review.error;
assert.equal(review.status, 3, `Expected an unverified two-file review (exit 3): ${review.stderr}`);
const walkthrough = readFileSync(path.join(root, 'docs', 'board-draw-walkthrough.md'), 'utf8');
const summary = /^````markdown\r?\n([\s\S]*?)^````\r?$/m.exec(walkthrough);
assert.ok(summary, 'The walkthrough must contain the complete copyable review in a four-backtick Markdown fence.');
assert.equal(summary[1].replace(/\r\n/g, '\n'), review.stdout, 'Copy the exact example CLI stdout into the walkthrough.');
console.log('The walkthrough matches the CLI review output exactly.');
