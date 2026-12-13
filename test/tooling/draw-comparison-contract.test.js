'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');

test('the shared comparison stays in the coverage ratchet and documents its caller contract', () => {
  const root = path.resolve(__dirname, '../..');
  const policy = JSON.parse(fs.readFileSync(path.join(root, 'scripts/coverage-policy.json'), 'utf8'));
  assert.ok(policy.include.includes('src/webview/draw-comparison.js'));
  const docs = fs.readFileSync(path.join(root, 'docs/draw-notes.md'), 'utf8');
  for (const term of ['compareNotes', 'renderComparisonText', 'renderComparison', '262,144', 'observedBase', 'expectedBase']) {
    assert.ok(docs.includes(term), `Missing comparison contract: ${term}`);
  }
});
