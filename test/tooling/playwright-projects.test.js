const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { REPOSITORY_ROOT } = require('../helpers/repository.js');

test('cross-browser regressions run once in Chromium and once in Firefox and WebKit', async () => {
  const { default: config } = await import('../../playwright.config.mjs');
  const pattern = '**/browser-compat.spec.mjs';
  const selected = config.projects.filter((project) => [project.testMatch ?? []].flat().includes(pattern));
  assert.deepEqual(selected.map((project) => project.name), [
    'chromium-smoke-1280-light', 'firefox-smoke', 'webkit-smoke',
  ]);
  const chromium = config.projects.find((project) => project.name === 'chromium-dark');
  assert.ok(chromium.testIgnore.includes(pattern));
  const standard = fs.readFileSync(path.join(REPOSITORY_ROOT, 'docs', 'testing.md'), 'utf8');
  assert.ok(standard.includes('test/webview/specs/browser-compat.spec.mjs'));
});
