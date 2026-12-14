#!/usr/bin/env node
'use strict';

const { CANONICAL_URL, FULL_COMMIT_PATTERN, validatePagesHtml } = require('./pages-site.js');
const { readBuildInfoDocument } = require('../src/webview/build-info.js');

const DEADLINE_MS = 90_000;
const RETRY_DELAY_MS = 2_000;

const USAGE = 'Usage: node scripts/check-pages-live.js --url <url> [--expected-sha <commit>]';

function parseArguments(args) {
  let url;
  let expectedRevision;
  for (let index = 0; index < args.length; index += 2) {
    const [argument, value] = [args[index], args[index + 1]];
    if (!value) throw new Error(USAGE);
    if (argument === '--url') url = new URL(value);
    else if (argument === '--expected-sha') expectedRevision = value;
    else throw new Error(USAGE);
  }
  if (!url) throw new Error(USAGE);
  if (url.protocol !== 'https:') {
    throw new Error('The Pages smoke URL must use HTTPS.');
  }
  if (expectedRevision !== undefined && !FULL_COMMIT_PATTERN.test(expectedRevision)) {
    throw new Error('--expected-sha must be a full 40-character commit ID.');
  }
  return { expectedRevision, url };
}

// Waits until the URL serves a valid shell. With expectedRevision it also waits
// out CDN propagation until that exact build is served.
async function checkLivePage(url, {
  expectedRevision,
  fetchImplementation = fetch,
  deadline = Date.now() + DEADLINE_MS,
  delay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
} = {}) {
  let lastStatus = 'no response';
  while (Date.now() < deadline) {
    let response;
    try {
      response = await fetchImplementation(url, {
        redirect: 'follow',
        signal: globalThis.AbortSignal.timeout(15_000),
      });
      lastStatus = String(response.status);
      if (response.ok) {
        const contentType = response.headers.get('content-type') ?? '';
        if (!contentType.includes('text/html')) {
          throw new Error(`Expected text/html, received ${contentType || 'no content type'}.`);
        }
        const html = await response.text();
        const findings = validatePagesHtml(html);
        const build = readBuildInfoDocument(html);
        if (findings.length > 0) {
          lastStatus = `invalid application shell (${findings.length} validation errors)`;
        } else if (expectedRevision && build?.revision !== expectedRevision) {
          lastStatus = `still serving revision ${build?.revision ?? 'unknown'}`;
        } else {
          return {
            build,
            canonical: CANONICAL_URL,
            finalUrl: response.url || url.href,
            status: response.status,
          };
        }
      }
    } catch (error) {
      lastStatus = error?.name === 'TimeoutError' ? 'timeout' : 'request failed';
    }
    await delay(RETRY_DELAY_MS);
  }
  throw new Error(`Pages smoke check did not pass before the deadline; last result: ${lastStatus}.`);
}

async function main() {
  try {
    const { expectedRevision, url } = parseArguments(process.argv.slice(2));
    const result = await checkLivePage(url, { expectedRevision });
    console.log(
      `Pages smoke check passed: HTTP ${result.status}, canonical ${result.canonical}, `
        + `${result.build.channel} revision ${result.build.revision}`,
    );
    return 0;
  } catch (error) {
    console.error(`Pages smoke check failed: ${error.message}`);
    return 1;
  }
}

if (require.main === module) {
  main().then((exitCode) => {
    process.exitCode = exitCode;
  });
}

module.exports = { checkLivePage, parseArguments };
