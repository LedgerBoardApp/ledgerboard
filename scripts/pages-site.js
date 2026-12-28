#!/usr/bin/env node
'use strict';

const childProcess = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const buildInfoContract = require('../src/webview/build-info.js');

const REPOSITORY_ROOT = path.resolve(__dirname, '..');
const SOURCE_PATH = path.join('media', 'index.html');
const CANONICAL_URL = 'https://ledgerboard.app/';
const FULL_COMMIT_PATTERN = /^[0-9a-f]{40}$/;
const RELEASE_TAG_PATTERN = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const PREVIEW_ROBOTS_META = '<meta name="robots" content="noindex">';
const INLINE_NONCE = 'bGVkZ2VyYm9hcmQ';
const PAGES_ASSET_ROOT = path.join('.github', 'pages');
const STATIC_ASSETS = [
  '404.html',
  'icon-192.png',
  'icon-512.png',
  'manifest.webmanifest',
  'social.png',
];
const OPTIONAL_STATIC_ASSETS = new Set(['404.html', 'social.png']);

function validatePagesHtml(html, canonicalUrl = CANONICAL_URL) {
  const findings = [];
  if (!/^<!doctype html>/i.test(html)) {
    findings.push('Pages document must start with <!doctype html>.');
  }
  if (!html.includes(`<link rel="canonical" href="${canonicalUrl}">`)) {
    findings.push(`Pages document must declare ${canonicalUrl} as its canonical URL.`);
  }
  const csp = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)"/i)?.[1] ?? '';
  const cloud = !csp.includes("connect-src 'none'");
  if (cloud && !csp.includes("connect-src https://graph.microsoft.com https://login.microsoftonline.com https://*.1drv.com https://*.sharepoint.com https://my.microsoftpersonalcontent.com https://www.googleapis.com https://api.ledgerboard.app;")) {
    findings.push('Pages CSP must allow only the reviewed diagram cloud origins or keep connect-src none.');
  }
  if (!csp.includes('form-action') || !csp.includes('object-src')) {
    findings.push('Pages CSP must retain form-action and object-src restrictions.');
  }
  if (/\brel="manifest"/.test(html)
      && (!csp.includes("manifest-src 'self'") || !csp.includes("worker-src 'self'"))) {
    findings.push("Pages PWA CSP must allow manifest-src and worker-src only from 'self'.");
  }
  if (/<script\b[^>]*\bsrc=/i.test(html)) {
    findings.push('Pages artifact contains a remote script reference.');
  }
  if (/<link\b[^>]*\brel=["']stylesheet["'][^>]*\bhref=/i.test(html)) {
    findings.push('Pages artifact contains a remote stylesheet reference.');
  }
  if (/<(?:img|source|audio|video|iframe|embed|object)\b[^>]*\b(?:src|data)=["'](?:https?:)?\/\//i.test(html)) {
    findings.push('Pages artifact contains a remote application asset.');
  }
  if (/\b(?:fetch|XMLHttpRequest|WebSocket|EventSource)\s*\(/.test(html)) {
    findings.push('Pages artifact contains an application network client.');
  }
  if (/data-ledgerboard-module=["']google-drive-storage["']/.test(html)) {
    findings.push('Pages artifact contains the board Google Drive connector.');
  }
  if (/id=["']diagramDriveVersions["']|data-ledgerboard-module=["']diagram-drive-(?:auth|panel)["']/.test(html)) {
    findings.push('Pages artifact contains Google Drive diagram controls.');
  }
  if (cloud) {
    if (!/data-board-cloud=["']false["']/.test(html)) {
      findings.push('Pages must disable the board cloud connector while retaining diagram opt-in.');
    }
    if (!/data-ledgerboard-module=["']project-onedrive["']/.test(html) || !/data-ledgerboard-module=["']onedrive-storage["']/.test(html)) {
      findings.push('Pages artifact is missing whole-project OneDrive storage.');
    }
    if (/id=["']diagramOneDriveVersions["']|data-ledgerboard-module=["']diagram-onedrive-(?:versions|transport|panel)["']/.test(html)) {
      findings.push('Pages artifact contains separate OneDrive diagram versions.');
    }
    if (!/data-ledgerboard-module=["']project-github["']/.test(html) || !/data-ledgerboard-module=["']diagram-github-auth["']/.test(html)) {
      findings.push('Pages artifact is missing whole-project GitHub storage.');
    }
    if (/id=["']diagramGithubVersions["']|data-ledgerboard-module=["']diagram-github-panel["']/.test(html)) {
      findings.push('Pages artifact contains separate GitHub diagram controls.');
    }
  } else if (/data-ledgerboard-module=["'](?:onedrive-storage|diagram-drive-panel|diagram-onedrive-panel)["']/.test(html)) {
    findings.push('Legacy local-only Pages artifact contains a cloud connector.');
  }
  if (/\bcoming soon\b/i.test(html)) {
    findings.push('Pages artifact is still the placeholder shell.');
  }
  const build = buildInfoContract.readBuildInfoDocument(html);
  if (!build || !['release', 'preview'].includes(build.channel)) {
    findings.push('Pages document must carry valid release or preview build metadata.');
  } else if (build.channel === 'preview' && !html.includes(PREVIEW_ROBOTS_META)) {
    findings.push('A preview Pages document must be marked noindex.');
  } else if (build.channel === 'release' && html.includes(PREVIEW_ROBOTS_META)) {
    findings.push('A release Pages document must not carry the preview noindex marker.');
  }
  return findings;
}

function validateSourceRef(sourceRef) {
  if (sourceRef === undefined) return;
  if (!FULL_COMMIT_PATTERN.test(sourceRef)) {
    throw new Error('sourceRef must be a full 40-character commit ID.');
  }
}

// The generated application document is several megabytes, well past the 1 MiB default buffer.
const GIT_OUTPUT_LIMIT = 64 * 1024 * 1024;

function git(args, root = REPOSITORY_ROOT) {
  return childProcess.execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: GIT_OUTPUT_LIMIT,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function headCommit(root = REPOSITORY_ROOT) {
  return git(['rev-parse', 'HEAD'], root);
}

// A production build is identified by its release tag. The tag must resolve to
// the requested commit and that commit's package version must be the tag's
// version; otherwise the shell would describe a release it is not.
function resolveReleaseIdentity({ releaseTag, sourceRef, root = REPOSITORY_ROOT }) {
  if (!RELEASE_TAG_PATTERN.test(releaseTag ?? '')) {
    throw new Error('releaseTag must use the vX.Y.Z format.');
  }
  validateSourceRef(sourceRef);
  let tagCommit;
  try {
    tagCommit = git(['rev-parse', '--verify', '--quiet', `refs/tags/${releaseTag}^{commit}`], root);
  } catch {
    throw new Error(`Release tag ${releaseTag} does not exist in this repository.`);
  }
  if (sourceRef !== undefined && sourceRef !== tagCommit) {
    throw new Error(`Release tag ${releaseTag} points to ${tagCommit}, not the requested commit ${sourceRef}.`);
  }
  let version;
  try {
    version = JSON.parse(git(['show', `${tagCommit}:package.json`], root)).version;
  } catch {
    throw new Error(`Release tag ${releaseTag} has no readable package.json.`);
  }
  if (`v${version}` !== releaseTag) {
    throw new Error(`Release tag ${releaseTag} does not match package version ${version} at ${tagCommit}.`);
  }
  return {
    buildInfo: buildInfoContract.createReleaseBuildInfo({
      tag: releaseTag,
      version,
      revision: tagCommit,
    }),
    sourceRef: tagCommit,
  };
}

function readSourceFile(relativePath, sourceRef) {
  validateSourceRef(sourceRef);
  if (sourceRef === undefined) {
    return fs.readFileSync(path.join(REPOSITORY_ROOT, relativePath));
  }
  return childProcess.execFileSync(
    'git',
    ['show', `${sourceRef}:${relativePath.replaceAll(path.sep, '/')}`],
    { cwd: REPOSITORY_ROOT, maxBuffer: GIT_OUTPUT_LIMIT },
  );
}

function readPagesHtml(sourceRef) {
  return readSourceFile(SOURCE_PATH, sourceRef).toString('utf8');
}

function readPagesAsset(fileName, sourceRef) {
  return readSourceFile(path.join(PAGES_ASSET_ROOT, fileName), sourceRef);
}

function hasPagesAsset(fileName, sourceRef) {
  if (sourceRef === undefined) return fs.existsSync(path.join(REPOSITORY_ROOT, PAGES_ASSET_ROOT, fileName));
  const relative = path.join(PAGES_ASSET_ROOT, fileName).replaceAll(path.sep, '/');
  return Boolean(git(['ls-tree', '--name-only', sourceRef, '--', relative]));
}

function inlineStyle(source) {
  return `    <style nonce="${INLINE_NONCE}">${source}</style>`;
}

function inlineScript(source) {
  return `<script nonce="${INLINE_NONCE}">${source.replaceAll('</script', '<\\/script')}</script>`;
}

function resolveBuildInfo(sourceRef, buildInfo) {
  const revision = sourceRef ?? headCommit();
  const build = buildInfo
    ? buildInfoContract.assertBuildInfo(buildInfo)
    : buildInfoContract.createPreviewBuildInfo({ revision });
  if (!['release', 'preview'].includes(build.channel)) {
    throw new Error('A Pages artifact must be a release or preview build.');
  }
  if (build.revision !== revision) {
    throw new Error(`Build metadata revision ${build.revision} does not match the artifact source ${revision}.`);
  }
  return build;
}

function buildPagesHtml(sourceRef, buildInfo) {
  const build = resolveBuildInfo(sourceRef, buildInfo);
  const source = readPagesHtml(sourceRef);
  const cloudDiagrams = source.includes('id="diagramDriveVersions"') && source.includes('data-ledgerboard-module="diagram-drive-auth"');
  let baseHtml = source
    .replace(
      /\s*<script nonce="[^"]+" data-ledgerboard-module="google-drive-storage">[\s\S]*?<\/script>/,
      '',
    )
    .replace(/\s*<script nonce="[^"]+" data-ledgerboard-module="diagram-drive-(?:auth|panel)">[\s\S]*?<\/script>/g, '')
    .replace(/\s*<details class="diagram-panel" id="diagramDriveVersions" hidden>[\s\S]*?<\/details>/, '')
    .replace(
      /value="https:\/\/api\.ledgerboard\.app\/google-drive"/,
      'value=""',
    );
  if (cloudDiagrams) {
    baseHtml = baseHtml.replace('data-board-cloud="true"', 'data-board-cloud="false"');
  } else {
    baseHtml = baseHtml
      .replace(/\s*<script nonce="[^"]+" data-ledgerboard-module="onedrive-storage">[\s\S]*?<\/script>/, '')
      .replace(/connect-src [^;"]*;/, "connect-src 'none';");
  }
  baseHtml = baseHtml
    .replace(/\s*<script nonce="[^"]+" data-ledgerboard-module="diagram-onedrive-(?:versions|transport|panel)">[\s\S]*?<\/script>/g, '')
    .replace(/\s*<details class="diagram-panel" id="diagramOneDriveVersions" hidden>[\s\S]*?<\/details>/, '');
  const pwaCss = readPagesAsset('pwa.css', sourceRef).toString('utf8');
  const pwaScript = readPagesAsset('pwa.js', sourceRef).toString('utf8');
  const icon = readPagesAsset('icon-192.png', sourceRef).toString('base64');
  const tags = [
    '    <link rel="manifest" href="./manifest.webmanifest">',
    '    <meta name="mobile-web-app-capable" content="yes">',
    '    <meta name="apple-mobile-web-app-capable" content="yes">',
  ].join('\n');
  const touchIcon = `    <link rel="apple-touch-icon" sizes="192x192" href="data:image/png;base64,${icon}">`;
  let html = buildInfoContract.stampBuildInfoDocument(baseHtml, build)
    .replace("img-src data:;", "img-src data:; manifest-src 'self'; worker-src 'self';")
    .replace('    <meta http-equiv="Content-Security-Policy"', `${tags}\n    <meta http-equiv="Content-Security-Policy"`)
    .replace('  </head>', `${touchIcon}\n${inlineStyle(pwaCss)}\n  </head>`);
  const appStart = html.search(/    <script nonce="[^"]+" data-ledgerboard-module="app">/);
  const pwa = `    ${inlineScript(pwaScript)}\n`;
  html = appStart >= 0 ? `${html.slice(0, appStart)}${pwa}${html.slice(appStart)}`
    : html.replace('  </body>', `${pwa}  </body>`);
  if (build.channel === 'preview') {
    html = html.replace('    <meta http-equiv="Content-Security-Policy"', `    ${PREVIEW_ROBOTS_META}\n    <meta http-equiv="Content-Security-Policy"`);
  }
  const findings = validatePagesHtml(html);
  if (findings.length > 0) {
    throw new Error(`Pages document validation failed:\n- ${findings.join('\n- ')}`);
  }
  return html;
}

function createPagesArtifact({ sourceRef, buildInfo } = {}) {
  validateSourceRef(sourceRef);
  const build = resolveBuildInfo(sourceRef, buildInfo);
  const html = buildPagesHtml(sourceRef, build);
  const files = [
    {
      name: 'index.html',
      content: Buffer.from(html, 'utf8'),
    },
    ...STATIC_ASSETS.filter((name) => !OPTIONAL_STATIC_ASSETS.has(name) || hasPagesAsset(name, sourceRef)).map((name) => ({
      name,
      content: readPagesAsset(name, sourceRef),
    })),
  ];
  const serviceWorker = readPagesAsset('sw.js', sourceRef).toString('utf8');
  // An older rollback source can predate the diagram route.
  if (serviceWorker.includes("'./diagram/index.html'")) {
    const diagramCanonical = `${CANONICAL_URL}diagram/`;
    const diagramHtml = html
      .replace(`rel="canonical" href="${CANONICAL_URL}"`, `rel="canonical" href="${diagramCanonical}"`)
      .replace(`property="og:url" content="${CANONICAL_URL}"`, `property="og:url" content="${diagramCanonical}"`)
      .replace('href="./manifest.webmanifest"', 'href="../manifest.webmanifest"')
      .replace('href="./" data-entry-home', 'href="../" data-entry-home')
      .replace(/(<body[^>]*data-ledgerboard-host="site")/, '$1 data-start-view="diagrams"');
    const findings = validatePagesHtml(diagramHtml, diagramCanonical);
    if (findings.length) throw new Error(`Diagram Pages document validation failed:\n- ${findings.join('\n- ')}`);
    files.push({ name: 'diagram/index.html', content: Buffer.from(diagramHtml, 'utf8') });
  }
  if (serviceWorker.includes("'./about/index.html'")) {
    const aboutCanonical = html.includes('id="landingHero"') ? CANONICAL_URL : `${CANONICAL_URL}about/`;
    const aboutHtml = html
      .replace(`rel="canonical" href="${CANONICAL_URL}"`, `rel="canonical" href="${aboutCanonical}"`)
      .replace('href="./manifest.webmanifest"', 'href="../manifest.webmanifest"');
    const findings = validatePagesHtml(aboutHtml, aboutCanonical);
    if (findings.length) throw new Error(`About Pages document validation failed:\n- ${findings.join('\n- ')}`);
    files.push({ name: 'about/index.html', content: Buffer.from(aboutHtml, 'utf8') });
  }
  if (!serviceWorker.includes('__LEDGERBOARD_CACHE_VERSION__')) {
    throw new Error('The service worker has no cache version placeholder to stamp.');
  }
  files.push({
    name: 'sw.js',
    content: Buffer.from(
      buildInfoContract.stampBuildInfoServiceWorker(
        serviceWorker.replace('__LEDGERBOARD_CACHE_VERSION__', build.revision),
        build,
      ),
      'utf8',
    ),
  });
  return files;
}

function buildPagesSite({
  sourceRef,
  releaseTag,
  outputDirectory = path.join(REPOSITORY_ROOT, '.pages-site'),
} = {}) {
  const output = path.resolve(outputDirectory);
  if (fs.existsSync(output)) {
    throw new Error(`Pages output already exists: ${output}`);
  }
  let identity;
  if (releaseTag !== undefined) {
    identity = resolveReleaseIdentity({ releaseTag, sourceRef });
  } else {
    identity = {
      buildInfo: buildInfoContract.createPreviewBuildInfo({ revision: sourceRef ?? headCommit() }),
      sourceRef,
    };
  }
  const files = createPagesArtifact(identity);
  fs.mkdirSync(output, { recursive: true });
  for (const file of files) {
    const target = path.join(output, ...file.name.split('/'));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, file.content);
  }
  return {
    buildInfo: identity.buildInfo,
    files: files.map((file) => file.name),
    outputDirectory: output,
  };
}

function parseArguments(args) {
  let sourceRef;
  let releaseTag;
  let preview = false;
  let outputDirectory = path.join(REPOSITORY_ROOT, '.pages-site');
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--source-ref') {
      sourceRef = args[index + 1];
      index += 1;
    } else if (argument === '--release-tag') {
      releaseTag = args[index + 1];
      index += 1;
    } else if (argument === '--preview') {
      preview = true;
    } else if (argument === '--output') {
      outputDirectory = args[index + 1];
      index += 1;
    } else {
      throw new Error(`Unknown argument: ${argument}`);
    }
  }
  if (preview && releaseTag !== undefined) {
    throw new Error('Choose either --release-tag or --preview, not both.');
  }
  if (releaseTag !== undefined && !RELEASE_TAG_PATTERN.test(releaseTag)) {
    throw new Error('--release-tag must use the vX.Y.Z format.');
  }
  if (releaseTag === undefined) {
    sourceRef ??= headCommit();
  }
  return { outputDirectory, releaseTag, sourceRef };
}

function main() {
  try {
    const result = buildPagesSite(parseArguments(process.argv.slice(2)));
    const build = result.buildInfo;
    console.log(`Pages artifact ready: ${result.files.join(', ')}`);
    console.log(
      `Build identity: ${build.channel}, version ${build.version ?? 'none'}, revision ${build.revision}`,
    );
    return 0;
  } catch (error) {
    console.error(`Pages artifact failed: ${error.message}`);
    return 1;
  }
}

if (require.main === module) {
  process.exitCode = main();
}

module.exports = {
  CANONICAL_URL,
  FULL_COMMIT_PATTERN,
  RELEASE_TAG_PATTERN,
  REPOSITORY_ROOT,
  SOURCE_PATH,
  buildPagesSite,
  buildPagesHtml,
  createPagesArtifact,
  parseArguments,
  readPagesHtml,
  resolveReleaseIdentity,
  validatePagesHtml,
};
