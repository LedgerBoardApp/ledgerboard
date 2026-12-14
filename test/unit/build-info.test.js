const assert = require('node:assert/strict');
const test = require('node:test');

const buildInfo = require('../../src/webview/build-info.js');

const REVISION = '0123456789abcdef0123456789abcdef01234567';
const RELEASE_URL = 'https://github.com/LedgerBoardApp/ledgerboard/releases/tag/v1.2.3';

function documentWith(json) {
  return `<head><script type="application/json" id="ledgerboardBuildInfo">${json}</script></head>`;
}

test('a release build identifies its version, revision, and own GitHub Release', () => {
  const release = buildInfo.createReleaseBuildInfo({ tag: 'v1.2.3', version: '1.2.3', revision: REVISION });

  assert.deepEqual({ ...release }, {
    schema: 1,
    channel: 'release',
    version: '1.2.3',
    revision: REVISION,
    releaseUrl: RELEASE_URL,
  });
  assert.equal(Object.isFrozen(release), true);
  assert.equal(buildInfo.describeBuild(release), 'LedgerBoard 1.2.3');
});

test('a release tag that does not match its version is rejected', () => {
  assert.throws(
    () => buildInfo.createReleaseBuildInfo({ tag: 'v1.2.4', version: '1.2.3', revision: REVISION }),
    /v1\.2\.4 does not match version 1\.2\.3/,
  );
  assert.throws(() => buildInfo.createReleaseBuildInfo({ version: 'latest' }), /semantic version/);
});

test('previews and development builds never claim a release version or notes', () => {
  const preview = buildInfo.createPreviewBuildInfo({ revision: REVISION });
  assert.equal(preview.version, null);
  assert.equal(preview.releaseUrl, null);
  assert.equal(buildInfo.describeBuild(preview), 'LedgerBoard preview 0123456');
  assert.throws(() => buildInfo.createPreviewBuildInfo({ revision: null }), /source revision/);

  assert.deepEqual(
    buildInfo.validateBuildInfo({ ...preview, version: '1.2.3' }),
    ['A preview build must not claim a release version.'],
  );
  assert.deepEqual(
    buildInfo.validateBuildInfo({ ...preview, channel: 'development', releaseUrl: RELEASE_URL }),
    ['Only a release build may link a GitHub Release.'],
  );
  assert.deepEqual(
    buildInfo.validateBuildInfo({
      schema: 1,
      channel: 'release',
      version: '1.2.3',
      revision: null,
      releaseUrl: 'https://github.com/LedgerBoardApp/ledgerboard/releases/latest',
    }),
    ['A release build must link the GitHub Release for its own version.'],
  );
  assert.equal(
    buildInfo.describeBuild(buildInfo.createDevelopmentBuildInfo({ version: '1.2.3' })),
    'LedgerBoard 1.2.3 (development build)',
  );
});

test('stamping writes one escaped metadata block that reads back identically', () => {
  const release = buildInfo.createReleaseBuildInfo({ version: '1.2.3', revision: REVISION });
  const stamped = buildInfo.stampBuildInfoDocument(
    documentWith(JSON.stringify(buildInfo.UNKNOWN_BUILD)),
    release,
  );

  assert.deepEqual(buildInfo.readBuildInfoDocument(stamped), release);
  assert.equal(stamped.match(/ledgerboardBuildInfo/g).length, 1);
  assert.throws(() => buildInfo.stampBuildInfoDocument('<head></head>', release), /no #ledgerboardBuildInfo/);
  assert.throws(
    () => buildInfo.stampBuildInfoDocument(documentWith('{}'), { ...release, releaseUrl: '</script>' }),
    /Invalid build metadata/,
  );

  const worker = buildInfo.stampBuildInfoServiceWorker(
    `const BUILD_INFO = Object.freeze(${buildInfo.SERVICE_WORKER_PLACEHOLDER});`,
    release,
  );
  assert.equal(worker, `const BUILD_INFO = Object.freeze(${JSON.stringify(release)});`);
});

test('an unstamped or damaged copy reports an unknown development build', () => {
  const fakeDocument = (text) => ({
    getElementById: (id) => (id === buildInfo.ELEMENT_ID && text !== null ? { textContent: text } : null),
  });

  assert.equal(buildInfo.readCurrentBuildInfo(fakeDocument(null)), buildInfo.UNKNOWN_BUILD);
  assert.equal(buildInfo.readCurrentBuildInfo(fakeDocument('{not json')), buildInfo.UNKNOWN_BUILD);
  assert.equal(
    buildInfo.readCurrentBuildInfo(fakeDocument('{"schema":1,"channel":"release","version":"9.9.9"}')),
    buildInfo.UNKNOWN_BUILD,
  );
  assert.equal(buildInfo.readBuildInfoDocument('<head></head>'), null);
  assert.equal(buildInfo.describeBuild(buildInfo.UNKNOWN_BUILD), 'LedgerBoard development build');
});

test('version comparison recognizes a rollback to a lower release', () => {
  assert.equal(buildInfo.compareVersions('0.12.0', '0.11.1'), 1);
  assert.equal(buildInfo.compareVersions('0.9.0', '0.10.0'), -1);
  assert.equal(buildInfo.compareVersions('1.0.0', '1.0.0'), 0);
  assert.equal(buildInfo.compareVersions(null, '1.0.0'), null);
});

test('malformed metadata is rejected field by field', () => {
  assert.deepEqual(buildInfo.validateBuildInfo(null), ['Build metadata must be an object.']);
  assert.deepEqual(buildInfo.validateBuildInfo([]), ['Build metadata must be an object.']);
  assert.deepEqual(
    buildInfo.validateBuildInfo({
      schema: 2,
      channel: 'beta',
      version: 'v1',
      revision: 'abc',
      releaseUrl: 7,
      latest: true,
    }),
    [
      'Build metadata has an unexpected field: latest.',
      'Build metadata schema must be 1.',
      'Build channel must be one of: release, preview, development.',
      'Build version must be a semantic version or null.',
      'Build revision must be a full 40-character commit ID or null.',
      'Build release URL must be a string or null.',
      'Only a release build may link a GitHub Release.',
    ],
  );
  assert.throws(() => buildInfo.releaseUrlFor('latest'), /needs a semantic version, received "latest"/);
  assert.throws(
    () => buildInfo.stampBuildInfoServiceWorker('const BUILD_INFO = null;', buildInfo.UNKNOWN_BUILD),
    /no __LEDGERBOARD_BUILD_INFO__ placeholder/,
  );
  assert.equal(buildInfo.shortRevision('abc'), null);
});

test('the running build outside a browser document is an unknown development build', () => {
  assert.equal(buildInfo.current, buildInfo.UNKNOWN_BUILD);
  assert.equal(buildInfo.current, buildInfo.current);
  assert.equal(buildInfo.readCurrentBuildInfo({}), buildInfo.UNKNOWN_BUILD);
  assert.equal(buildInfo.readCurrentBuildInfo(null), buildInfo.UNKNOWN_BUILD);
  assert.deepEqual({ ...buildInfo.createDevelopmentBuildInfo() }, { ...buildInfo.UNKNOWN_BUILD });
  assert.equal(
    buildInfo.describeBuild({ channel: 'release', version: '9.9.9' }),
    'LedgerBoard development build',
    'Invalid metadata must not be described as a release.',
  );
  assert.equal(buildInfo.compareVersions('1.0.0', 'latest'), null);
  assert.throws(() => buildInfo.createReleaseBuildInfo({ tag: 'v1.0.0' }), /does not match version undefined/);
});
