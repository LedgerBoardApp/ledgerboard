'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const { repositoryPath } = require('../helpers/repository.js');

function profile(args) {
  return spawnSync(process.execPath, ['scripts/profile-startup.mjs', ...args], {
    cwd: repositoryPath(),
    encoding: 'utf8',
  });
}

test('the standalone startup profiler documents its bounded options without opening a browser', () => {
  const result = profile(['--help']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /--repeat=5/);
  assert.match(result.stdout, /--cards=100/);
  assert.match(result.stdout, /--cpu=1/);
});

test('the startup profiler rejects invalid repeat, fixture, and CPU options', () => {
  for (const option of ['--repeat=0', '--cards=-1', '--cpu=21']) {
    const result = profile([option]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Use --repeat=1\.\.50, --cards=0\.\.10000 and --cpu=1\.\.20/);
  }
});
