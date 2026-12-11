'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const model = require('../../src/webview/board-model.js');
const {
  CURRENT_CONFIG,
  FUTURE_FIELDS_CONFIG,
  FUTURE_VERSION_CONFIG,
  HISTORY,
  LEGACY_CONFIG,
  boardWith,
  card,
} = require('../fixtures/board-fixtures.js');
const { REPOSITORY_ROOT } = require('../helpers/repository.js');

function read(...segments) {
  return fs.readFileSync(path.join(REPOSITORY_ROOT, ...segments), 'utf8');
}

const policy = JSON.parse(read('scripts', 'board-contract-policy.json'));

test('the committed bundle policy stays aligned with runtime version capabilities', () => {
  assert.equal(policy.bundleVersion, model.BUNDLE_FORMAT_VERSION);
  assert.deepEqual(policy.supportedBundleVersions, [...model.SUPPORTED_BUNDLE_VERSIONS]);
  assert.equal(policy.legacyUnversionedBundleVersion, model.BUNDLE_FORMAT_VERSION);
  assert.equal(model.createDefaultConfig().version, policy.bundleVersion);
});

test('parser, serializer, validator, standard, and agent prompt describe the same contract', () => {
  const standard = read('BOARD-STANDARDS.md');
  const validator = read('scripts', 'validate-board.js');
  const prompt = standard.split('## Copy/paste prompt for another agent')[1]
    ?.split('## Validation')[0] || '';

  assert.match(
    standard,
    new RegExp(`Current bundle format: \\*\\*v${policy.bundleVersion}\\*\\*`),
  );
  assert.match(validator, /bundleVersion/);
  assert.match(validator, /declaredBundleVersion/);
  assert.match(prompt, new RegExp(`"version"\\\\?":?\\\\?\\s*${policy.bundleVersion}|version ${policy.bundleVersion}`, 'i'));
  assert.match(prompt, /unsupported|newer bundle version/i);
  assert.match(prompt, /preserve unknown fields/i);

  const boardSource = boardWith(card({ id: 'AO-001', title: 'Policy fixture' }));
  const validation = model.validateBundleSources(boardSource, CURRENT_CONFIG, HISTORY);
  assert.equal(validation.bundleVersion, policy.bundleVersion);
  assert.equal(model.parseConfig(
    model.serializeConfig(CURRENT_CONFIG, model.parseConfig(CURRENT_CONFIG)),
  ).version, policy.bundleVersion);
});

test('compatibility fixtures cover current, legacy, future fields, and future versions', () => {
  const boardSource = boardWith(card({ id: 'AO-001', title: 'Compatibility fixture' }));

  assert.doesNotThrow(() => model.validateBundleSources(boardSource, CURRENT_CONFIG, HISTORY));
  assert.equal(model.validateBundleSources(
    boardSource,
    LEGACY_CONFIG,
    HISTORY,
  ).requiresMigration, true);
  assert.doesNotThrow(() => model.validateBundleSources(
    boardSource,
    FUTURE_FIELDS_CONFIG,
    HISTORY,
  ));
  assert.throws(
    () => model.validateBundleSources(boardSource, FUTURE_VERSION_CONFIG, HISTORY),
    (error) => error.code === 'unsupported-bundle-version',
  );

  for (const surface of policy.requiredSurfaces) {
    assert.ok(
      fs.existsSync(path.join(REPOSITORY_ROOT, surface)),
      `Required bundle compatibility surface is missing: ${surface}`,
    );
  }
});
