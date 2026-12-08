#!/usr/bin/env node
'use strict';

const { CANONICAL_URL, validatePagesHtml } = require('./pages-site.js');

const DEADLINE_MS = 90_000;
const RETRY_DELAY_MS = 2_000;

function parseArguments(args) {
  if (args.length !== 2 || args[0] !== '--url' || !args[1]) {
    throw new Error('Usage: node scripts/check-pages-live.js --url <url>');
  }
  const url = new URL(args[1]);
  if (url.protocol !== 'https:') {
    throw new Error('The Pages smoke URL must use HTTPS.');
  }
  return url;
}

async function checkLivePage(url, {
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
        if (findings.length === 0) {
          return {
            canonical: CANONICAL_URL,
            finalUrl: response.url || url.href,
            status: response.status,
          };
        }
        lastStatus = `invalid application shell (${findings.length} validation errors)`;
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
    const result = await checkLivePage(parseArguments(process.argv.slice(2)));
    console.log(
      `Pages smoke check passed: HTTP ${result.status}, canonical ${result.canonical}`,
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
