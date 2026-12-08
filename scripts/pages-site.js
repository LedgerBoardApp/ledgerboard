#!/usr/bin/env node
'use strict';

const childProcess = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const REPOSITORY_ROOT = path.resolve(__dirname, '..');
const SOURCE_PATH = path.join('media', 'index.html');
const CANONICAL_URL = 'https://ledgerboard.app/';
const FULL_COMMIT_PATTERN = /^[0-9a-f]{40}$/;

function validatePagesHtml(html) {
  const findings = [];
  if (!/^<!doctype html>/i.test(html)) {
    findings.push('Pages document must start with <!doctype html>.');
  }
  if (!new RegExp(`<link rel="canonical" href="${CANONICAL_URL.replaceAll('/', '\\/')}">`).test(html)) {
    findings.push(`Pages document must declare ${CANONICAL_URL} as its canonical URL.`);
  }
  const csp = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)"/i)?.[1] ?? '';
  if (!csp.includes("connect-src 'none'")) {
    findings.push("Pages CSP must keep connect-src 'none'.");
  }
  if (!csp.includes('form-action') || !csp.includes('object-src')) {
    findings.push('Pages CSP must retain form-action and object-src restrictions.');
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
  if (/\bcoming soon\b/i.test(html)) {
    findings.push('Pages artifact is still the placeholder shell.');
  }
  return findings;
}

function readPagesHtml(sourceRef) {
  if (sourceRef === undefined) {
    return fs.readFileSync(path.join(REPOSITORY_ROOT, SOURCE_PATH), 'utf8');
  }
  if (!FULL_COMMIT_PATTERN.test(sourceRef)) {
    throw new Error('sourceRef must be a full 40-character commit ID.');
  }
  return childProcess.execFileSync(
    'git',
    ['show', `${sourceRef}:${SOURCE_PATH.replaceAll(path.sep, '/')}`],
    { cwd: REPOSITORY_ROOT, encoding: 'utf8' },
  );
}

function buildPagesSite({
  sourceRef,
  outputDirectory = path.join(REPOSITORY_ROOT, '.pages-site'),
} = {}) {
  const output = path.resolve(outputDirectory);
  if (fs.existsSync(output)) {
    throw new Error(`Pages output already exists: ${output}`);
  }
  const html = readPagesHtml(sourceRef);
  const findings = validatePagesHtml(html);
  if (findings.length > 0) {
    throw new Error(`Pages artifact validation failed:\n- ${findings.join('\n- ')}`);
  }
  fs.mkdirSync(output, { recursive: true });
  fs.writeFileSync(path.join(output, 'index.html'), html, 'utf8');
  return { files: ['index.html'], outputDirectory: output };
}

function parseArguments(args) {
  let sourceRef;
  let outputDirectory = path.join(REPOSITORY_ROOT, '.pages-site');
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--source-ref') {
      sourceRef = args[index + 1];
      index += 1;
    } else if (argument === '--output') {
      outputDirectory = args[index + 1];
      index += 1;
    } else {
      throw new Error(`Unknown argument: ${argument}`);
    }
  }
  sourceRef ??= childProcess.execFileSync(
    'git',
    ['rev-parse', 'HEAD'],
    { cwd: REPOSITORY_ROOT, encoding: 'utf8' },
  ).trim();
  return { outputDirectory, sourceRef };
}

function main() {
  try {
    const result = buildPagesSite(parseArguments(process.argv.slice(2)));
    console.log(`Pages artifact ready: ${result.files.join(', ')}`);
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
  REPOSITORY_ROOT,
  SOURCE_PATH,
  buildPagesSite,
  parseArguments,
  readPagesHtml,
  validatePagesHtml,
};
